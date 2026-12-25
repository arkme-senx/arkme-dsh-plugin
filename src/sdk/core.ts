import { readPriorityHeader, supportsBackgroundRead } from '../read-scheduling.js'
import { runArkmeBrowserRequest } from './browser-request-admission.js'
import { directoryTraceHeader, groupInteractionTrace, isDirectoryTraceId } from '../group-interaction-diagnostics.js'
import { ARKME_PROVIDER_CONTRACT_VERSION } from '../types.js'
import type {
  ArkmePluginErrorBody,
  ArkmePluginOperation,
  ArkmePluginResponse,
  ArkmeProviderCapabilities,
} from '../types.js'
import type { ArkmeArkoExport } from '../arko-history-contract.js'
import type { ArkmeRecordExportProgress } from '../data-management.js'

export const DEFAULT_ROUTE = '/arkme-self/api'

export function expectedUserIdHeaders(expectedUserId: number | undefined): Record<string, string> {
  if (expectedUserId === undefined) return {}
  if (!Number.isSafeInteger(expectedUserId) || expectedUserId <= 0) {
    throw new TypeError('Arkme expected user ID must be a positive safe integer')
  }
  return { 'X-Arkme-Expected-User-Id': String(expectedUserId) }
}

export function expectedUserIdParam(expectedUserId: number | undefined): { expectedUserId: number } | Record<string, never> {
  if (expectedUserId === undefined) return {}
  expectedUserIdHeaders(expectedUserId)
  return { expectedUserId }
}

export class ArkmeClientError extends Error {
  constructor(readonly body: ArkmePluginErrorBody) {
    super(body.message)
    this.name = 'ArkmeClientError'
  }
}

/** Transport scheduling hints; never part of the Host operation payload. */
export interface ArkmeSdkTransportOptions {
  priority?: 'high' | 'low' | 'auto'
  /** Host admission hint for allowlisted reads; does not change authorization or write ordering. */
  readPriority?: 'interactive' | 'background'
  /** @internal Loopback directory timing correlation. */
  directoryTraceId?: string
  historyTrace?: { id: string; response(status: number, serverTiming: string | null): void }
  /** @internal Signals browser queue entry and actual remote transport start (immediately before fetch). */
  transportLifecycle?: { onQueueEnter?(): void; onTransportStart?(): void }
}

export interface ArkmeSdkOptions {
  route?: string
  fetchImpl?: typeof fetch
}

export interface ArkmeSearchOptions {
  limit?: number
  beforeMillis?: number
  syncAll?: boolean
}

export interface ArkmeImageListOptions {
  limit?: number
  cursor?: string
  signal?: AbortSignal
}

export interface ArkmeSubscribeOptions {
  intervalMs?: number
  immediate?: boolean
  onError?: (error: unknown) => void
}

export interface SdkInternals {
  readonly route: string
  readonly fetchImpl: typeof fetch
  readonly requestLifetime: AbortController
}

const sdkInternalsMap = new WeakMap<ArkmeSdkCore, SdkInternals>()

export function getSdkInternals(sdk: ArkmeSdkCore): SdkInternals {
  const internals = sdkInternalsMap.get(sdk)
  if (!internals) throw new Error('ArkmeSdk instance is not initialized')
  return internals
}

export function sdkScopedAccountSignal(sdk: ArkmeSdkCore, signal?: AbortSignal): AbortSignal {
  const { requestLifetime } = getSdkInternals(sdk)
  const scoped = AbortSignal.any([requestLifetime.signal, ...(signal ? [signal] : [])])
  scoped.throwIfAborted()
  return scoped
}

export async function sdkExportWithProgress<T extends ArkmeArkoExport>(
  sdk: ArkmeSdkCore,
  operation: 'arko.export' | 'data.export',
  params: Record<string, unknown>,
  signal?: AbortSignal,
  onProgress?: (value: ArkmeRecordExportProgress) => void,
): Promise<T> {
  if (!onProgress) return sdk.call(operation, params, signal)
  const { route, fetchImpl } = getSdkInternals(sdk)
  const response = await fetchImpl(route, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ operation, params }),
    ...(signal ? { signal } : {}),
  })
  const invalid = () => new ArkmeClientError({ code: 'local-response-invalid', message: '导出响应不完整，请重试', retryable: true })
  if (!response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
    let failure: ArkmePluginResponse<unknown>
    try { failure = await response.json() as ArkmePluginResponse<unknown> } catch { throw invalid() }
    if (!failure.ok) throw new ArkmeClientError(failure.error)
    throw invalid()
  }
  if (!response.body) throw invalid()
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '', wireBytes = 0, count = 0, result: ArkmeArkoExport | undefined
  try {
    while (true) {
      signal?.throwIfAborted()
      const part = await reader.read()
      signal?.throwIfAborted()
      if (part.done) break
      wireBytes += part.value.byteLength
      if (wireBytes > 2 * 1024 * 1024) throw invalid()
      pending += decoder.decode(part.value, { stream: true })
      let newline: number
      while ((newline = pending.indexOf('\n')) >= 0) {
        if (newline > 16 * 1024 || result) throw invalid()
        const line = pending.slice(0, newline); pending = pending.slice(newline + 1)
        const frame = JSON.parse(line) as { kind?: string; count?: number; phase?: ArkmeRecordExportProgress['phase']; value?: ArkmeArkoExport & { kind?: string }; error?: ArkmePluginErrorBody }
        if (frame.kind === 'error' && frame.error) throw new ArkmeClientError(frame.error)
        if (frame.kind === 'progress' && Number.isSafeInteger(frame.count) && frame.count! >= count) {
          count = frame.count!
          if (operation === 'data.export' && frame.phase !== undefined && !['preparing', 'syncing', 'writing', 'confirming'].includes(frame.phase)) throw invalid()
          try { onProgress({ count, ...(operation === 'data.export' && frame.phase !== undefined ? { phase: frame.phase } : {}) }) } catch { /* A view observer cannot disrupt the owner. */ }
        } else if (frame.kind === 'result' && frame.value && Number.isSafeInteger(frame.value.count) && frame.value.count >= 0
          && (frame.value.count >= count || operation === 'data.export' && typeof params.destinationRef === 'string' && frame.value.kind === 'directory')
          && typeof frame.value.fileRef === 'string' && typeof frame.value.fileName === 'string') result = frame.value
        else throw invalid()
      }
      if (pending.length > 16 * 1024) throw invalid()
    }
    if (decoder.decode() !== '' || pending !== '' || !result) throw invalid()
    return result as T
  } catch (error) {
    if (error instanceof ArkmeClientError || signal?.aborted) throw error
    throw invalid()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
}

export function installSdkDomainMethods(
  targetPrototype: object,
  ...domainClasses: Array<{ prototype: object }>
): void {
  for (const domainClass of domainClasses) {
    for (const key of Object.getOwnPropertyNames(domainClass.prototype)) {
      if (key === 'constructor') continue
      const descriptor = Object.getOwnPropertyDescriptor(domainClass.prototype, key)
      if (!descriptor) continue
      Object.defineProperty(targetPrototype, key, {
        ...descriptor,
        enumerable: false,
        writable: true,
        configurable: true,
      })
    }
  }
}

export class ArkmeSdkCore {
  constructor(options: ArkmeSdkOptions = {}) {
    const route = options.route ?? DEFAULT_ROUTE
    if (!/^\/[A-Za-z0-9/_-]+$/.test(route) || route.startsWith('//')) {
      throw new TypeError('Arkme SDK route must be a same-origin absolute path')
    }
    // Browser fetch is a Web IDL method whose receiver must remain the global object.
    // Storing it unbound and later calling fetchImpl(...) makes the SDK instance
    // the receiver and Chrome rejects the call with "Illegal invocation".
    const rawFetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    const fetchImpl: typeof fetch = async (input, init) => {
      try { return await rawFetchImpl(input, init) }
      catch (error) {
        if (init?.signal?.aborted || !(error instanceof TypeError)) throw error
        throw new ArkmeClientError({
          code: 'local-network-unavailable',
          message: '无法连接本机插件，请确认插件正在运行后重试',
          retryable: true,
        })
      }
    }
    sdkInternalsMap.set(this, {
      route,
      fetchImpl,
      requestLifetime: new AbortController(),
    })
  }

  /** Cancels managed exports, storage observations, account model/statistics requests and selected-text requests. Other subscriptions return their own disposers. */
  dispose(): void {
    getSdkInternals(this).requestLifetime.abort()
  }

  async capabilities(signal?: AbortSignal): Promise<ArkmeProviderCapabilities> {
    const capabilities = await this.call<ArkmeProviderCapabilities>('provider.capabilities', undefined, signal)
    if (capabilities.contractVersion !== ARKME_PROVIDER_CONTRACT_VERSION) {
      throw new Error(`Unsupported Arkme provider contract version ${String(capabilities.contractVersion)}`)
    }
    return capabilities
  }

  async call<T>(
    operation: ArkmePluginOperation,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
    transport?: ArkmeSdkTransportOptions,
  ): Promise<T> {
    const { route: baseRoute, fetchImpl } = getSdkInternals(this)
    const traceId = operation === 'private-interaction.directory' && isDirectoryTraceId(transport?.directoryTraceId)
      ? transport.directoryTraceId : undefined
    if (traceId) groupInteractionTrace('directory-fetch-start', { traceId })
    const priority = transport?.priority ?? (['archives.set', 'archives.records.archive', 'archives.records.unarchive', 'files.send', 'source.send-text', 'source.send-rich'].includes(operation) ? 'high'
      : ['source.message-preparing.report', 'source.message-preparing.cancel'].includes(operation) ? 'low' : undefined)
    const trace = transport?.historyTrace
    const route = trace ? `${baseRoute}?historyTrace=${encodeURIComponent(trace.id)}` : baseRoute
    transport?.transportLifecycle?.onQueueEnter?.()
    const unifiedCursor = params?.cursor && typeof params.cursor === 'object'
      ? (params.cursor as { unified?: { cacheOnly?: unknown } }).unified
      : undefined
    const isForegroundLocalCacheRead = transport?.readPriority !== 'background'
      && transport?.priority !== 'low'
      && params?.background !== true
      && (((operation as string) === 'team.app.timeline' && params?.cacheOnly === true)
        || (operation === 'source.timeline' && unifiedCursor?.cacheOnly === true))
    return await runArkmeBrowserRequest(operation, signal, async requestSignal => {
      if (!requestSignal?.aborted) transport?.transportLifecycle?.onTransportStart?.()
      const response = await fetchImpl(route, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(traceId ? { [directoryTraceHeader]: traceId } : {}),
          ...(supportsBackgroundRead(operation, params) && (transport?.readPriority === 'interactive' || transport?.readPriority === 'background')
            ? { [readPriorityHeader]: transport.readPriority } : {}),
        },
        body: JSON.stringify({ operation, ...(params === undefined ? {} : { params }) }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        ...(priority === undefined ? {} : { priority }),
      })
      if (traceId) groupInteractionTrace('directory-fetch-headers', { traceId, status: response.status })
      trace?.response(response.status, response.headers.get('Server-Timing'))
      let body: ArkmePluginResponse<T>
      try { body = await response.json() as ArkmePluginResponse<T> }
      catch {
        throw new ArkmeClientError({ code: 'local-response-invalid', message: 'Arkme 插件返回了无效响应', retryable: true })
      }
      if (!body.ok) throw new ArkmeClientError(body.error)
      return body.value
    }, isForegroundLocalCacheRead ? { localFast: true } : undefined)
  }
}
