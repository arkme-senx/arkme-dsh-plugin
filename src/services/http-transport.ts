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
  interactiveMaxSockets?: number
  interactiveMaxFreeSockets?: number
  backgroundMaxSockets?: number
  backgroundMaxFreeSockets?: number
  fallbackFetch?: typeof fetch
  lookup?: LookupFunction
}

const DEFAULT_KEEP_ALIVE_MSECS = 30_000
const DEFAULT_IDLE_SOCKET_TIMEOUT_MS = 75_000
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

export function isArkmePooledFetch(value: unknown): value is ArkmePooledFetch {
  return typeof value === 'function' && (value as { isArkmePooledFetch?: unknown }).isArkmePooledFetch === true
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

function sendOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  agent: http.Agent | https.Agent,
  signal: AbortSignal | undefined,
  lookup: LookupFunction,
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

      const webStream = Readable.toWeb(bodyStream) as ReadableStream<Uint8Array>

      const onBodyAbort = (): void => {
        const abortErr = createAbortError(signal?.reason)
        res.destroy(abortErr)
        if (bodyStream !== res) bodyStream.destroy(abortErr)
      }
      const cleanupBodyAbort = (): void => {
        signal?.removeEventListener('abort', onBodyAbort)
      }
      signal?.removeEventListener('abort', onAbort)
      if (signal) {
        bodyStream.once('end', cleanupBodyAbort)
        bodyStream.once('close', cleanupBodyAbort)
        bodyStream.once('error', cleanupBodyAbort)
        if (signal.aborted) onBodyAbort()
        else signal.addEventListener('abort', onBodyAbort, { once: true })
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

  const pools = {
    interactive: makePair(
      options.interactiveMaxSockets ?? DEFAULT_INTERACTIVE_MAX_SOCKETS,
      options.interactiveMaxFreeSockets ?? DEFAULT_INTERACTIVE_MAX_FREE_SOCKETS,
    ),
    background: makePair(
      options.backgroundMaxSockets ?? DEFAULT_BACKGROUND_MAX_SOCKETS,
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

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const agent = currentUrl.protocol === 'https:' ? pools[pool].https : pools[pool].http
      let attemptResult: SingleAttemptResult
      try {
        attemptResult = await sendOnce(currentUrl, currentMethod, currentHeaders, currentBody, agent, signal, lookup)
      } catch (caught) {
        const failure = caught as SingleAttemptError
        const canRetry = !signal?.aborted
          && !disposed
          && !failure.headersReceived
          && isTransientSocketResetError(failure.error)
          && (allowIdempotentRetry && (failure.reusedSocket || init.retryOnStaleSocket === true))
        if (!canRetry) throw failure.error
        counters[pool].staleRetries += 1
        try {
          attemptResult = await sendOnce(currentUrl, currentMethod, currentHeaders, currentBody, agent, signal, lookup)
        } catch (retryCaught) {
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
        throw new TypeError(`Unexpected redirect response (${response.status})`)
      }
      if (redirects === MAX_REDIRECTS) {
        await response.body?.cancel().catch(() => undefined)
        throw new TypeError('Too many redirects')
      }

      await response.body?.cancel().catch(() => undefined)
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
