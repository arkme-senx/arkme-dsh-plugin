// PARITY_SPEC: docs/feature-parity/desktop-proxy-im-latency.md (跨端对齐必读：高延迟/全局代理下的传输连接复用、SSE续传与未读即时消除约定)
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import type { LookupFunction, Socket } from 'node:net'
import { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'

export type ArkmeHttpPool = 'interactive' | 'background'

export interface ArkmePooledRequestInit extends RequestInit {
  /** Allow one immediate fresh-socket retry on pre-response transport reset (reads or explicitly idempotent writes only). */
  retryOnStaleSocket?: boolean
  /**
   * Priority inside the `background` pool:
   * - `'bulk'` (exports, large media streams, background revalidations) is bounded to
   *   `max(1, backgroundMaxSockets - 1)` per origin until body completion/cancel, reserving at least
   *   1 socket per origin for `'short'` reads (visible avatars and thumbnails).
   */
  backgroundPriority?: 'short' | 'bulk'
}

export interface ArkmeHttpPoolCounters {
  requests: number
  reused: number
  staleRetries: number
}

export interface ArkmeHttpTransportStats {
  interactive: ArkmeHttpPoolCounters
  background: ArkmeHttpPoolCounters
}

export interface ArkmePooledFetch {
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  readonly isArkmePooledFetch: true
  fetchPool(pool: ArkmeHttpPool, input: RequestInfo | URL, init?: ArkmePooledRequestInit): Promise<Response>
  stats(): ArkmeHttpTransportStats
  dispose(): void
}

export interface ArkmePooledFetchOptions {
  keepAliveMsecs?: number
  idleSocketTimeoutMs?: number
  unconsumedBodyTimeoutMs?: number
  bodyIdleTimeoutMs?: number
  interactiveMaxSockets?: number
  interactiveMaxFreeSockets?: number
  backgroundMaxSockets?: number
  backgroundMaxFreeSockets?: number
  fallbackFetch?: typeof fetch
  lookup?: LookupFunction
}

const DEFAULT_KEEP_ALIVE_MSECS = 30_000
const DEFAULT_IDLE_SOCKET_TIMEOUT_MS = 75_000
const DEFAULT_UNCONSUMED_BODY_TIMEOUT_MS = 30_000
const DEFAULT_BODY_IDLE_TIMEOUT_MS = 60_000
const DEFAULT_INTERACTIVE_MAX_SOCKETS = 12
const DEFAULT_INTERACTIVE_MAX_FREE_SOCKETS = 8
const DEFAULT_BACKGROUND_MAX_SOCKETS = 4
const DEFAULT_BACKGROUND_MAX_FREE_SOCKETS = 4
const MAX_REDIRECTS = 5
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])
const TRANSIENT_RESET_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ECONNABORTED',
  'UND_ERR_SOCKET',
  'ERR_SOCKET_CLOSED',
])

const unconsumedBodyFinalizer = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry<() => void>(cleanup => {
      try { cleanup() } catch { /* Best-effort GC cleanup for unconsumed responses. */ }
    })
  : undefined

let ipv4FirstConfigured = false

/** Prefer IPv4 ahead of IPv6 (e.g. avoids Clash TUN Fake-IP IPv6 2001:2::x penalty) while keeping IPv6 fallback. */
export function tryConfigureIpv4FirstDns(): void {
  if (ipv4FirstConfigured) return
  ipv4FirstConfigured = true
  try {
    if (typeof dns.setDefaultResultOrder === 'function') {
      dns.setDefaultResultOrder('ipv4first')
    }
  } catch {
    // Ignore on runtimes that disallow changing DNS result order.
  }
}

export const ipv4FirstLookup: LookupFunction = (hostname, options, callback) => {
  const family = typeof options === 'object' && options !== null ? options.family : options
  if (family === 4 || family === 6) {
    dns.lookup(hostname, options, callback)
    return
  }
  const wantsAll = typeof options === 'object' && options !== null && options.all === true
  const baseOptions = typeof options === 'object' && options !== null ? options : {}
  dns.lookup(hostname, { ...baseOptions, all: true }, (error, addresses) => {
    if (error) {
      if (wantsAll) (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(error, [])
      else (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(error, '', 0)
      return
    }
    const sorted = [...addresses].sort((left, right) => {
      const leftRank = left.family === 4 ? 0 : 1
      const rightRank = right.family === 4 ? 0 : 1
      return leftRank - rightRank
    })
    if (wantsAll) {
      ;(callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(null, sorted)
      return
    }
    const chosen = sorted[0]
    if (!chosen) {
      const notFound = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' })
      ;(callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(notFound, '', 0)
      return
    }
    ;(callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(null, chosen.address, chosen.family)
  })
}

export function extractTransportErrorCode(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === 'object') {
      const code = (current as { code?: unknown }).code
      if (typeof code === 'string' && code.trim() !== '') return code.trim()
      current = (current as { cause?: unknown }).cause
    } else {
      break
    }
  }
  return undefined
}

export function isTransientSocketResetError(error: unknown): boolean {
  const code = extractTransportErrorCode(error)
  if (code !== undefined && TRANSIENT_RESET_CODES.has(code)) return true
  if (error instanceof Error && /socket hang up/i.test(error.message)) return true
  return false
}

const OFFLINE_TRANSPORT_ERROR_CODES = new Set<string>([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NETWORK_CHANGED',
])

const OFFLINE_INTERNAL_ERROR_CODES = new Set<string>([
  'arkme-network-error',
  'arkme-timeout',
  'network-unavailable',
  'network-error',
  'upstream-timeout',
  'upstream-unreachable',
])

const ALLOWED_LOCAL_WRAPPER_HTTP_STATUSES = new Set<number>([502, 503, 504])

const TLS_OR_PROXY_ERROR_RE = /\b(?:cert|certificate|ssl|tls|x509|hsts|proxy|407|self[- ]signed|unable to verify|unable_to_verify_leaf_signature|depth_zero_self_signed_cert|err_tls_)\b/i

/**
 * Strict transport/offline classifier shared by MiniApp Local-First fallback and CalendarService.
 * Never classifies AbortError, explicit HTTP 4xx/5xx responses (including upstream 502/503/504 or
 * bare local 503 without a socket/DNS/arkme-network-error transport signal), or TLS/certificate/proxy
 * failures as offline.
 */
export function isOfflineTransportError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as {
    name?: unknown
    code?: unknown
    status?: unknown
    httpStatus?: unknown
    upstreamStatus?: unknown
    message?: unknown
    cause?: unknown
  }
  if (err.name === 'AbortError') return false

  const textParts: string[] = []
  let hasKnownTransportCode = false
  let hasOfflineInternalCode = false
  let hasPureFetchFailure = false
  const visited = new Set<unknown>()
  let current: unknown = error
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current !== 'object' || visited.has(current)) break
    visited.add(current)
    const node = current as {
      name?: unknown
      code?: unknown
      upstreamStatus?: unknown
      message?: unknown
      cause?: unknown
    }
    // Explicit upstream HTTP server responses (4xx/5xx including 401/403/404/410/502/503/504) MUST fail closed.
    if (typeof node.upstreamStatus === 'number' && node.upstreamStatus >= 400 && node.upstreamStatus < 600) {
      return false
    }
    if (typeof node.code === 'string' && node.code.trim() !== '') {
      const trimmed = node.code.trim()
      textParts.push(trimmed)
      if (OFFLINE_TRANSPORT_ERROR_CODES.has(trimmed.toUpperCase())) {
        hasKnownTransportCode = true
      }
      if (OFFLINE_INTERNAL_ERROR_CODES.has(trimmed.toLowerCase())) {
        hasOfflineInternalCode = true
      }
    }
    if (typeof node.message === 'string' && node.message.trim() !== '') {
      const trimmed = node.message.trim()
      textParts.push(trimmed)
      if (node.name === 'TypeError') {
        const lower = trimmed.toLowerCase()
        if (lower === 'fetch failed' || lower === 'failed to fetch' || lower.includes('err_internet_disconnected')) {
          hasPureFetchFailure = true
        }
      }
    }
    current = node.cause
  }

  if (TLS_OR_PROXY_ERROR_RE.test(textParts.join(' | '))) {
    return false
  }

  const effectiveStatus =
    typeof err.httpStatus === 'number'
      ? err.httpStatus
      : typeof err.status === 'number'
        ? err.status
        : undefined
  if (effectiveStatus !== undefined && effectiveStatus >= 400 && effectiveStatus < 600) {
    // Only allow locally synthesized 502/503/504 wrappers (e.g. ArkmePluginError('arkme-network-error', 502)
    // or ArkmePluginError('arkme-timeout', 504)) when backed by an explicit transport/offline signal
    // and no upstream HTTP status.
    if (!ALLOWED_LOCAL_WRAPPER_HTTP_STATUSES.has(effectiveStatus) || !(hasKnownTransportCode || hasOfflineInternalCode || hasPureFetchFailure)) {
      return false
    }
  }

  return hasKnownTransportCode || hasOfflineInternalCode || hasPureFetchFailure
}

export function isArkmePooledFetch(value: unknown): value is ArkmePooledFetch {
  return typeof value === 'function' && (value as { isArkmePooledFetch?: unknown }).isArkmePooledFetch === true
}

/** Route a fetch through the chosen HTTP pool when backed by ArkmePooledFetch, stripping pool-only flags for plain fetch mocks. */
export async function fetchOnArkmePool(
  fetchImpl: typeof fetch,
  pool: ArkmeHttpPool,
  input: RequestInfo | URL,
  init: ArkmePooledRequestInit = {},
): Promise<Response> {
  if (isArkmePooledFetch(fetchImpl)) {
    return await fetchImpl.fetchPool(pool, input, init)
  }
  const { retryOnStaleSocket: _retry, backgroundPriority: _priority, ...standardInit } = init
  return await fetchImpl(input, standardInit)
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  const error = new Error(typeof reason === 'string' && reason.trim() !== '' ? reason : 'The operation was aborted')
  error.name = 'AbortError'
  return error
}

class IdleSocketTracker {
  private readonly idleTimers = new Map<Socket, ReturnType<typeof setTimeout>>()
  private readonly observedClose = new WeakSet<Socket>()
  private readonly idleSocketTimeoutMs: number

  constructor(idleSocketTimeoutMs: number) {
    this.idleSocketTimeoutMs = idleSocketTimeoutMs
  }

  clear(socket: Socket): void {
    const timer = this.idleTimers.get(socket)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.idleTimers.delete(socket)
    }
  }

  track(socket: Socket): void {
    if (socket.destroyed || this.idleSocketTimeoutMs <= 0) return
    this.clear(socket)
    if (!this.observedClose.has(socket)) {
      this.observedClose.add(socket)
      socket.once('close', () => { this.clear(socket) })
    }
    const timer = setTimeout(() => {
      this.clear(socket)
      if (!socket.destroyed) socket.destroy()
    }, this.idleSocketTimeoutMs)
    timer.unref?.()
    this.idleTimers.set(socket, timer)
  }

  destroy(): void {
    for (const timer of this.idleTimers.values()) clearTimeout(timer)
    this.idleTimers.clear()
  }
}

class IdleBoundedHttpAgent extends http.Agent {
  private readonly idleTracker: IdleSocketTracker

  constructor(options: http.AgentOptions, idleSocketTimeoutMs: number) {
    super(options)
    this.idleTracker = new IdleSocketTracker(idleSocketTimeoutMs)
  }

  override keepSocketAlive(socket: Socket): boolean {
    const kept = (super.keepSocketAlive(socket) as unknown as boolean) !== false
    if (!kept) return false
    this.idleTracker.track(socket)
    return true
  }

  override reuseSocket(socket: Socket, request: http.ClientRequest): void {
    this.idleTracker.clear(socket)
    super.reuseSocket(socket, request)
  }

  override destroy(): void {
    this.idleTracker.destroy()
    super.destroy()
  }
}

class IdleBoundedHttpsAgent extends https.Agent {
  private readonly idleTracker: IdleSocketTracker

  constructor(options: https.AgentOptions, idleSocketTimeoutMs: number) {
    super(options)
    this.idleTracker = new IdleSocketTracker(idleSocketTimeoutMs)
  }

  override keepSocketAlive(socket: Socket): boolean {
    const kept = (super.keepSocketAlive(socket) as unknown as boolean) !== false
    if (!kept) return false
    this.idleTracker.track(socket)
    return true
  }

  override reuseSocket(socket: Socket, request: http.ClientRequest): void {
    this.idleTracker.clear(socket)
    super.reuseSocket(socket, request)
  }

  override destroy(): void {
    this.idleTracker.destroy()
    super.destroy()
  }
}

function normalizeHeaders(headersInit?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {}
  if (headersInit === undefined) return headers
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => { headers[key.toLowerCase()] = value })
    return headers
  }
  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) headers[key.toLowerCase()] = value
    return headers
  }
  for (const [key, value] of Object.entries(headersInit)) {
    if (value !== undefined) headers[key.toLowerCase()] = value
  }
  return headers
}

function encodeBufferedBody(body: BodyInit | null | undefined): Buffer | undefined | null {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  // FormData, Blob, URLSearchParams, ReadableStream -> return null to delegate to fallback fetch.
  return null
}

function responseHeadersFromIncoming(
  rawHeaders: http.IncomingHttpHeaders,
  stripEncodingHeaders: boolean,
): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (stripEncodingHeaders && (lower === 'content-encoding' || lower === 'content-length')) continue
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(key, entry)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

interface SingleAttemptResult {
  response: Response
  reusedSocket: boolean
}

interface SingleAttemptError {
  error: unknown
  headersReceived: boolean
  reusedSocket: boolean
}

interface SendOnceTimeouts {
  unconsumedBodyTimeoutMs: number
  bodyIdleTimeoutMs: number
}

function sendOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  agent: http.Agent | https.Agent,
  signal: AbortSignal | undefined,
  lookup: LookupFunction,
  timeouts: SendOnceTimeouts,
  onBodySettled?: () => void,
): Promise<SingleAttemptResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject({ error: createAbortError(signal.reason), headersReceived: false, reusedSocket: false } satisfies SingleAttemptError)
      return
    }
    const isHttps = url.protocol === 'https:'
    const outboundHeaders: Record<string, string | number> = { ...headers }
    if (!('accept-encoding' in outboundHeaders)) {
      outboundHeaders['accept-encoding'] = 'gzip, deflate, br'
    }
    if (body !== undefined && !('content-length' in outboundHeaders) && !('transfer-encoding' in outboundHeaders)) {
      outboundHeaders['content-length'] = body.byteLength
    }

    let settled = false
    let headersReceived = false
    let req: http.ClientRequest

    const finishReject = (error: unknown): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      reject({
        error,
        headersReceived,
        reusedSocket: Boolean(req?.reusedSocket),
      } satisfies SingleAttemptError)
    }

    const onAbort = (): void => {
      const abortErr = createAbortError(signal?.reason)
      req?.destroy(abortErr)
      finishReject(abortErr)
    }

    const requestOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port ? Number(url.port) : (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method,
      headers: outboundHeaders,
      agent,
      lookup,
    }

    const onResponse = (res: http.IncomingMessage): void => {
      if (settled) {
        res.resume()
        return
      }
      headersReceived = true
      settled = true
      const status = res.statusCode ?? 200
      const statusText = res.statusMessage ?? ''
      const reusedSocket = Boolean(req.reusedSocket)

      if (method === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
        signal?.removeEventListener('abort', onAbort)
        res.resume()
        onBodySettled?.()
        resolve({
          response: new Response(null, {
            status,
            statusText,
            headers: responseHeadersFromIncoming(res.headers, false),
          }),
          reusedSocket,
        })
        return
      }

      const encoding = (res.headers['content-encoding'] ?? '').toLowerCase().trim()
      const hasEmptyLength = res.headers['content-length']?.trim() === '0'
      const isEventStreamResponse = (res.headers['content-type'] ?? '').toLowerCase().includes('text/event-stream')
      let bodyStream: Readable = res
      let decompressed = false
      if (!hasEmptyLength && (encoding === 'gzip' || encoding === 'x-gzip')) {
        const gunzip = createGunzip()
        res.on('error', err => gunzip.destroy(err))
        res.pipe(gunzip)
        bodyStream = gunzip
        decompressed = true
      } else if (!hasEmptyLength && encoding === 'deflate') {
        const inflate = createInflate()
        res.on('error', err => inflate.destroy(err))
        res.pipe(inflate)
        bodyStream = inflate
        decompressed = true
      } else if (!hasEmptyLength && encoding === 'br') {
        const brotli = createBrotliDecompress()
        res.on('error', err => brotli.destroy(err))
        res.pipe(brotli)
        bodyStream = brotli
        decompressed = true
      }

      const rawWebStream = Readable.toWeb(bodyStream) as ReadableStream<Uint8Array>
      const swallowStreamError = (): void => {}

      let rawReader: ReadableStreamDefaultReader<Uint8Array> | undefined
      let consumerStarted = false
      let cancelledByConsumer = false
      let bodyFinalized = false
      let unconsumedTimer: ReturnType<typeof setTimeout> | undefined
      let bodyIdleTimer: ReturnType<typeof setTimeout> | undefined
      const finalizerToken = {}

      const clearUnconsumedTimer = (): void => {
        if (unconsumedTimer !== undefined) {
          clearTimeout(unconsumedTimer)
          unconsumedTimer = undefined
        }
      }

      const clearBodyIdleTimer = (): void => {
        if (bodyIdleTimer !== undefined) {
          clearTimeout(bodyIdleTimer)
          bodyIdleTimer = undefined
        }
      }

      const teardownBodyTracking = (): void => {
        if (bodyFinalized) return
        bodyFinalized = true
        clearUnconsumedTimer()
        clearBodyIdleTimer()
        signal?.removeEventListener('abort', onBodyAbort)
        unconsumedBodyFinalizer?.unregister(finalizerToken)
        onBodySettled?.()
      }

      const isUpstreamComplete = (): boolean => (
        res.complete && (res.readableEnded || req.socket === null)
      )

      const destroyUpstream = (error?: Error): void => {
        teardownBodyTracking()
        // Always destroy a distinct decompression transform so AbortSignal / idle timeout
        // still aborts buffered decompressed reads even after raw res finished receiving bytes.
        if (bodyStream !== res) {
          if (bodyStream.listenerCount('error') === 0) bodyStream.on('error', swallowStreamError)
          if (!bodyStream.destroyed) bodyStream.destroy(error)
        }
        if (isUpstreamComplete()) return
        // Prevent Node from emitting an uncaught 'error' event if no consumer ever attached.
        if (res.listenerCount('error') === 0) res.on('error', swallowStreamError)
        if (!res.destroyed) res.destroy(error)
        if (!req.destroyed) req.destroy(error)
      }

      const resetBodyIdleTimer = (): void => {
        clearBodyIdleTimer()
        if (bodyFinalized || isEventStreamResponse || timeouts.bodyIdleTimeoutMs <= 0) return
        bodyIdleTimer = setTimeout(() => {
          destroyUpstream(createAbortError('Response body stalled without progress'))
        }, timeouts.bodyIdleTimeoutMs)
        bodyIdleTimer.unref?.()
      }

      const onBodyAbort = (): void => {
        destroyUpstream(createAbortError(signal?.reason))
      }

      // If a decompression transform closes or errors before the raw IncomingMessage releases
      // its socket (e.g. webStream.cancel() or a corrupt gzip payload), tear down res & req
      // before clearing safety timers so the underlying socket cannot stay pinned in agent.sockets.
      bodyStream.once('end', teardownBodyTracking)
      bodyStream.once('error', err => {
        if (bodyStream !== res && !isUpstreamComplete()) {
          destroyUpstream(err instanceof Error ? err : undefined)
        } else {
          teardownBodyTracking()
        }
      })
      bodyStream.once('close', () => {
        if (bodyStream !== res && !isUpstreamComplete()) {
          destroyUpstream()
        } else {
          teardownBodyTracking()
        }
      })
      res.once('close', () => {
        if (bodyStream === res || bodyStream.destroyed || bodyStream.readableEnded) {
          teardownBodyTracking()
        }
      })

      signal?.removeEventListener('abort', onAbort)
      if (signal) {
        if (signal.aborted) onBodyAbort()
        else signal.addEventListener('abort', onBodyAbort, { once: true })
      }

      // Guard against callers that drop a Response without reading or cancelling its body:
      // 1) highWaterMark: 0 ensures pull() only runs once a consumer actually starts reading.
      // 2) unconsumedTimer reclaims pinned sockets if no consumer starts within unconsumedBodyTimeoutMs.
      // 3) FinalizationRegistry stays registered until teardownBodyTracking() so responses dropped
      //    either before the first read or mid-stream are reclaimed on GC.
      // 4) bodyIdleTimer only bounds an active upstream rawReader.read() call — downstream
      //    backpressure (such as paused audio/video playback) never spends the network idle budget.
      const webStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (signal?.aborted) {
            const abortErr = createAbortError(signal.reason)
            destroyUpstream(abortErr)
            if (!cancelledByConsumer) controller.error(abortErr)
            return
          }
          if (!consumerStarted) {
            consumerStarted = true
            clearUnconsumedTimer()
            rawReader = rawWebStream.getReader()
          }
          resetBodyIdleTimer()
          let next: ReadableStreamReadResult<Uint8Array>
          try {
            next = await rawReader!.read()
          } catch (error) {
            destroyUpstream(error instanceof Error ? error : undefined)
            if (!cancelledByConsumer) controller.error(error)
            return
          } finally {
            clearBodyIdleTimer()
          }
          if (cancelledByConsumer) return
          if (next.done) {
            teardownBodyTracking()
            controller.close()
            return
          }
          controller.enqueue(next.value)
        },
        async cancel(reason) {
          cancelledByConsumer = true
          const cancelErr = reason instanceof Error ? reason : undefined
          teardownBodyTracking()
          try {
            if (rawReader !== undefined) await rawReader.cancel(reason)
            else await rawWebStream.cancel(reason)
          } catch {
            // Ignore secondary stream teardown errors on cancel.
          } finally {
            if (!isUpstreamComplete()) {
              destroyUpstream(cancelErr)
            }
          }
        },
      }, { highWaterMark: 0 })

      if (!bodyFinalized && (!isUpstreamComplete() || bodyStream !== res)) {
        unconsumedBodyFinalizer?.register(webStream, () => {
          if (!bodyFinalized && (!isUpstreamComplete() || bodyStream !== res)) {
            destroyUpstream(createAbortError('Unconsumed response body was garbage collected'))
          }
        }, finalizerToken)

        if (timeouts.unconsumedBodyTimeoutMs > 0 && !isUpstreamComplete()) {
          unconsumedTimer = setTimeout(() => {
            if (!consumerStarted && !bodyFinalized && !isUpstreamComplete()) {
              destroyUpstream(createAbortError('Response body was not consumed within timeout'))
            } else {
              clearUnconsumedTimer()
            }
          }, timeouts.unconsumedBodyTimeoutMs)
          unconsumedTimer.unref?.()
        }
      }

      resolve({
        response: new Response(webStream, {
          status,
          statusText,
          headers: responseHeadersFromIncoming(res.headers, decompressed),
        }),
        reusedSocket,
      })
    }

    req = isHttps
      ? https.request(requestOptions, onResponse)
      : http.request(requestOptions, onResponse)

    req.on('error', error => {
      finishReject(error)
    })

    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    if (body !== undefined && body.byteLength > 0) req.end(body)
    else req.end()
  })
}

export function createArkmePooledFetch(options: ArkmePooledFetchOptions = {}): ArkmePooledFetch {
  const keepAliveMsecs = options.keepAliveMsecs ?? DEFAULT_KEEP_ALIVE_MSECS
  const idleSocketTimeoutMs = options.idleSocketTimeoutMs ?? DEFAULT_IDLE_SOCKET_TIMEOUT_MS
  const bodyTimeouts: SendOnceTimeouts = {
    unconsumedBodyTimeoutMs: options.unconsumedBodyTimeoutMs ?? DEFAULT_UNCONSUMED_BODY_TIMEOUT_MS,
    bodyIdleTimeoutMs: options.bodyIdleTimeoutMs ?? DEFAULT_BODY_IDLE_TIMEOUT_MS,
  }
  const fallbackFetch = options.fallbackFetch ?? fetch
  const lookup = options.lookup ?? ipv4FirstLookup

  const makePair = (maxSockets: number, maxFreeSockets: number) => ({
    http: new IdleBoundedHttpAgent(
      { keepAlive: true, keepAliveMsecs, maxSockets, maxFreeSockets, scheduling: 'lifo' },
      idleSocketTimeoutMs,
    ),
    https: new IdleBoundedHttpsAgent(
      { keepAlive: true, keepAliveMsecs, maxSockets, maxFreeSockets, scheduling: 'lifo' },
      idleSocketTimeoutMs,
    ),
  })

  const backgroundMaxSockets = options.backgroundMaxSockets ?? DEFAULT_BACKGROUND_MAX_SOCKETS
  const bulkOriginLimit = Math.max(1, backgroundMaxSockets - 1)
  type OriginPermitWaiter = {
    resolve: (release: () => void) => void
    reject: (error: unknown) => void
    signal: AbortSignal | undefined
    onAbort?: () => void
  }
  const bulkOriginStates = new Map<string, { active: number; queue: OriginPermitWaiter[] }>()

  const makeOriginRelease = (origin: string): (() => void) => {
    let released = false
    return () => {
      if (released) return
      released = true
      const state = bulkOriginStates.get(origin)
      if (!state) return
      state.active = Math.max(0, state.active - 1)
      while (state.active < bulkOriginLimit && state.queue.length > 0) {
        const next = state.queue.shift()!
        if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort)
        if (next.signal?.aborted) continue
        state.active += 1
        next.resolve(makeOriginRelease(origin))
      }
      if (state.active === 0 && state.queue.length === 0) {
        bulkOriginStates.delete(origin)
      }
    }
  }

  const acquireBulkOriginPermit = (origin: string, signal: AbortSignal | undefined): Promise<() => void> => {
    if (backgroundMaxSockets <= 1) return Promise.resolve(() => {})
    if (disposed) return Promise.reject(createAbortError('HTTP transport disposed'))
    if (signal?.aborted) return Promise.reject(createAbortError(signal.reason))
    let state = bulkOriginStates.get(origin)
    if (!state) {
      state = { active: 0, queue: [] }
      bulkOriginStates.set(origin, state)
    }
    if (state.active < bulkOriginLimit) {
      state.active += 1
      return Promise.resolve(makeOriginRelease(origin))
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: OriginPermitWaiter = { resolve, reject, signal }
      if (signal) {
        const onAbort = () => {
          const index = state!.queue.indexOf(waiter)
          if (index !== -1) state!.queue.splice(index, 1)
          if (state!.active === 0 && state!.queue.length === 0) bulkOriginStates.delete(origin)
          reject(createAbortError(signal.reason))
        }
        waiter.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      state!.queue.push(waiter)
    })
  }

  const pools = {
    interactive: makePair(
      options.interactiveMaxSockets ?? DEFAULT_INTERACTIVE_MAX_SOCKETS,
      options.interactiveMaxFreeSockets ?? DEFAULT_INTERACTIVE_MAX_FREE_SOCKETS,
    ),
    background: makePair(
      backgroundMaxSockets,
      options.backgroundMaxFreeSockets ?? DEFAULT_BACKGROUND_MAX_FREE_SOCKETS,
    ),
  }

  const counters: ArkmeHttpTransportStats = {
    interactive: { requests: 0, reused: 0, staleRetries: 0 },
    background: { requests: 0, reused: 0, staleRetries: 0 },
  }

  let disposed = false

  const fetchPool = async (
    pool: ArkmeHttpPool,
    input: RequestInfo | URL,
    init: ArkmePooledRequestInit = {},
  ): Promise<Response> => {
    if (disposed || process.env.NODE_USE_ENV_PROXY === '1' || input instanceof Request) {
      return await fallbackFetch(input, init)
    }

    let currentUrl: URL
    try {
      currentUrl = input instanceof URL ? new URL(input.href) : new URL(input)
    } catch {
      return await fallbackFetch(input, init)
    }

    if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
      return await fallbackFetch(input, init)
    }

    let currentHeaders = normalizeHeaders(init.headers)
    if ((currentHeaders.accept ?? '').toLowerCase().includes('text/event-stream')) {
      return await fallbackFetch(input, init)
    }

    let currentBody = encodeBufferedBody(init.body)
    if (currentBody === null) {
      return await fallbackFetch(input, init)
    }

    let currentMethod = (init.method ?? 'GET').toUpperCase()
    const signal = init.signal ?? undefined
    const redirectMode = init.redirect ?? 'follow'
    const allowIdempotentRetry = init.retryOnStaleSocket === true
      || currentMethod === 'GET'
      || currentMethod === 'HEAD'

    const isBulkBackground = pool === 'background' && init.backgroundPriority === 'bulk'

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const agent = currentUrl.protocol === 'https:' ? pools[pool].https : pools[pool].http
      const releaseBulkPermit = isBulkBackground
        ? await acquireBulkOriginPermit(currentUrl.origin, signal)
        : undefined
      let attemptResult: SingleAttemptResult
      try {
        attemptResult = await sendOnce(currentUrl, currentMethod, currentHeaders, currentBody, agent, signal, lookup, bodyTimeouts, releaseBulkPermit)
      } catch (caught) {
        const failure = caught as SingleAttemptError
        const canRetry = !signal?.aborted
          && !disposed
          && !failure.headersReceived
          && isTransientSocketResetError(failure.error)
          && (allowIdempotentRetry && (failure.reusedSocket || init.retryOnStaleSocket === true))
        if (!canRetry) {
          releaseBulkPermit?.()
          throw failure.error
        }
        counters[pool].staleRetries += 1
        try {
          attemptResult = await sendOnce(currentUrl, currentMethod, currentHeaders, currentBody, agent, signal, lookup, bodyTimeouts, releaseBulkPermit)
        } catch (retryCaught) {
          releaseBulkPermit?.()
          throw (retryCaught as SingleAttemptError).error
        }
      }

      counters[pool].requests += 1
      if (attemptResult.reusedSocket) counters[pool].reused += 1

      const { response } = attemptResult
      const location = response.headers.get('location')
      const isRedirect = location !== null && [301, 302, 303, 307, 308].includes(response.status)
      if (!isRedirect || redirectMode === 'manual') {
        return response
      }
      if (redirectMode === 'error') {
        await response.body?.cancel().catch(() => undefined)
        releaseBulkPermit?.()
        throw new TypeError(`Unexpected redirect response (${response.status})`)
      }
      if (redirects === MAX_REDIRECTS) {
        await response.body?.cancel().catch(() => undefined)
        releaseBulkPermit?.()
        throw new TypeError('Too many redirects')
      }

      await response.body?.cancel().catch(() => undefined)
      releaseBulkPermit?.()
      const nextUrl = new URL(location, currentUrl)
      if (nextUrl.origin !== currentUrl.origin) {
        const { authorization: _a, cookie: _c, ...rest } = currentHeaders
        currentHeaders = rest
      }
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET'
        currentBody = undefined
        delete currentHeaders['content-length']
        delete currentHeaders['content-type']
      }
      currentUrl = nextUrl
    }

    throw new TypeError('Too many redirects')
  }

  const pooledFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    fetchPool('interactive', input, init)) as ArkmePooledFetch

  Object.defineProperties(pooledFetch, {
    isArkmePooledFetch: { value: true, enumerable: false },
    fetchPool: { value: fetchPool, enumerable: false },
    stats: {
      value: (): ArkmeHttpTransportStats => ({
        interactive: { ...counters.interactive },
        background: { ...counters.background },
      }),
      enumerable: false,
    },
    dispose: {
      value: (): void => {
        if (disposed) return
        disposed = true
        for (const state of bulkOriginStates.values()) {
          for (const waiter of state.queue.splice(0)) {
            if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort)
            waiter.reject(createAbortError('HTTP transport disposed'))
          }
        }
        bulkOriginStates.clear()
        pools.interactive.http.destroy()
        pools.interactive.https.destroy()
        pools.background.http.destroy()
        pools.background.https.destroy()
      },
      enumerable: false,
    },
  })

  return pooledFetch
}
