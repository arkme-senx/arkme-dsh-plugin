// PARITY_SPEC: docs/feature-parity/miniapp-ai-pipelines-v2.md (跨端对齐必读：Stage 4 SDK、静态校验与桌面预览授权契约)
import {
  ARKME_MINIAPP_LIMITS,
  type MiniAppAICompleteInput,
  type MiniAppAICompleteOutput,
  type MiniAppAIEmbedInput,
  type MiniAppAIEmbedOutput,
  type MiniAppArrangementItem,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeRequestEnvelope,
  type MiniAppBridgeResponseEnvelope,
  type MiniAppCallBatchGetOutput,
  type MiniAppCallQueryOutput,
  type MiniAppCallTranscriptOutput,
  type MiniAppChatBatchGetMessagesOutput,
  type MiniAppChatListConversationsOutput,
  type MiniAppChatListMembersOutput,
  type MiniAppChatListMessageSourcesOutput,
  type MiniAppChatQueryConversationsOutput,
  type MiniAppChatQueryMessagesOutput,
  type MiniAppChatReadContextOutput,
  type MiniAppChatReadMessageChangesOutput,
  type MiniAppChatReadMessageContentOutput,
  type MiniAppChatResolveConversationsOutput,
  type MiniAppChatSearchMessagesOutput,
  type MiniAppCollectionMigrationBeginOutput,
  type MiniAppCollectionMigrationCommitOutput,
  type MiniAppCollectionQueryOutput,
  type MiniAppCollectionSyncOutput,
  type MiniAppCollectionUpsertItem,
  type MiniAppCollectionVectorSearchInput,
  type MiniAppCollectionVectorSearchOutput,
  type MiniAppCollectionWriteOutput,
  type MiniAppOpenEvidenceInput,
  type MiniAppOpenEvidenceOutput,
  type MiniAppPipelineCancelOutput,
  type MiniAppPipelineListOutput,
  type MiniAppPipelineStatusOutput,
  type MiniAppPipelineTriggerInput,
  type MiniAppPipelineTriggerOutput,
  type MiniAppRecordingBatchGetOutput,
  type MiniAppRecordingQueryOutput,
  type MiniAppRecordingResolveSpeakersOutput,
  type MiniAppRecordingSummariesOutput,
  type MiniAppRecordingSummaryReadOutput,
  type MiniAppRecordingTranscriptOutput,
  type MiniAppSemanticSearchInput,
  type MiniAppSemanticSearchOutput,
  type MiniAppThemeTokensV1,
} from './types.js'
import type { MockMiniAppBridge } from './mock-bridge.js'

export class MiniAppSDKError extends Error {
  public readonly code: MiniAppBridgeErrorCode | 'timeout'
  public readonly meta: Record<string, unknown>

  constructor(code: MiniAppBridgeErrorCode | 'timeout', message: string, meta: Record<string, unknown> = {}) {
    super(message)
    this.name = 'MiniAppSDKError'
    this.code = code
    this.meta = meta
  }
}

export interface MiniAppBridgeTransport {
  send(envelope: MiniAppBridgeRequestEnvelope): void
  onReceive(listener: (message: MiniAppBridgeResponseEnvelope) => void): () => void
}

export type MiniAppHostEventHandler = (params: Record<string, unknown>) => void

export interface MiniAppBridgeClientOptions {
  requestTimeoutMs?: number
  maxRateLimitRetries?: number
  maxRetryDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

interface PendingCall {
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const utf8Encoder = new TextEncoder()

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength
}

/**
 * Splits `mp.storage.set` entries into UTF-8 byte-accurate batches staying within
 * both the 20-key and 192 KiB bridge guardrails (works in both Browser & Node).
 */
export function chunkStorageSetEntries(items: Record<string, string>): Array<Record<string, string>> {
  const batches: Array<Record<string, string>> = []
  let current: Record<string, string> = {}
  let currentKeys = 0
  let currentBytes = 2 // "{}"

  for (const [key, value] of Object.entries(items)) {
    const entryBytes = utf8ByteLength(JSON.stringify(key)) + utf8ByteLength(JSON.stringify(value)) + 2
    if (
      currentKeys > 0 &&
      (currentKeys >= ARKME_MINIAPP_LIMITS.maxStorageBatchKeys ||
        currentBytes + entryBytes > ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes)
    ) {
      batches.push(current)
      current = {}
      currentKeys = 0
      currentBytes = 2
    }
    current[key] = value
    currentKeys += 1
    currentBytes += entryBytes
  }
  if (currentKeys > 0) batches.push(current)
  return batches
}

function chunkKeys(keys: string[], maxPerBatch = ARKME_MINIAPP_LIMITS.maxStorageBatchKeys): string[][] {
  const result: string[][] = []
  for (let i = 0; i < keys.length; i += maxPerBatch) {
    result.push(keys.slice(i, i + maxPerBatch))
  }
  return result
}

/**
 * Browser/Node `@arkme/miniapp-sdk` envelope v1 client (Stage 4 / MiniApp 2.0 ready).
 *
 * SDK norm for static permission alignment:
 * Every capability helper MUST invoke `client.request(...)` with a literal
 * method string (never dynamically concatenated), so `verify-bundle` and
 * `jotmo-extension-publish` can statically verify `mp.*` calls against `manifest.json`.
 */
export class MiniAppBridgeClient {
  private readonly transport: MiniAppBridgeTransport
  private readonly requestTimeoutMs: number
  private readonly maxRateLimitRetries: number
  private readonly maxRetryDelayMs: number
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly pending = new Map<string, PendingCall>()
  private readonly eventListeners = new Map<string, Set<MiniAppHostEventHandler>>()
  private readonly pendingDataChangedByCategory = new Map<string, Record<string, unknown>>()
  private disposed = false
  private readonly unsubscribeTransport: () => void
  private seq = 0
  private readonly epoch = Math.random().toString(36).slice(2, 8)

  constructor(transport: MiniAppBridgeTransport, options: MiniAppBridgeClientOptions = {}) {
    this.transport = transport
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 2
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000
    this.sleepFn = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))

    this.unsubscribeTransport = this.transport.onReceive((message) => this.handleIncoming(message))
  }

  public dispose(): void {
    this.disposed = true
    this.unsubscribeTransport()
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new MiniAppSDKError('timeout', `Bridge disposed while request ${id} was in flight`))
    }
    this.pending.clear()
    for (const set of this.eventListeners.values()) {
      set.clear()
    }
    this.eventListeners.clear()
    this.pendingDataChangedByCategory.clear()
  }

  public sendReady(): void {
    this.transport.send({ v: 1, type: 'ready', source: 'web', target: 'host' })
  }

  public onEvent(eventName: string, handler: MiniAppHostEventHandler): () => void {
    if (this.disposed) return () => {}
    let set = this.eventListeners.get(eventName)
    if (!set) {
      set = new Set()
      this.eventListeners.set(eventName, set)
    }
    set.add(handler)
    if (eventName === 'data.changed' && this.pendingDataChangedByCategory.size > 0) {
      const replays = Array.from(this.pendingDataChangedByCategory.values()).map((entry) => ({
        ...entry,
        ...(Array.isArray(entry.entity_uids) ? { entity_uids: entry.entity_uids.slice() } : {}),
        ...(Array.isArray(entry.collections) ? { collections: entry.collections.slice() } : {}),
      }))
      this.pendingDataChangedByCategory.clear()
      Promise.resolve().then(() => {
        if (this.disposed || !set?.has(handler)) return
        for (const replay of replays) {
          if (this.disposed || !set?.has(handler)) return
          try {
            handler(replay)
          } catch {
            // Isolate listener errors
          }
        }
      })
    }
    return () => {
      set?.delete(handler)
    }
  }

  public async request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    let attempt = 0
    while (true) {
      try {
        return await this.requestOnce<T>(method, params)
      } catch (err) {
        if (err instanceof MiniAppSDKError && err.code === 'rate_limited' && attempt < this.maxRateLimitRetries) {
          attempt += 1
          const rawDelay = typeof err.meta.retry_after_ms === 'number' ? err.meta.retry_after_ms : 1_000
          const boundedDelay = Math.max(0, Math.min(rawDelay, this.maxRetryDelayMs))
          await this.sleepFn(boundedDelay)
          continue
        }
        throw err
      }
    }
  }

  private requestOnce<T>(method: string, params: Record<string, unknown>): Promise<T> {
    this.seq += 1
    const id = `mp_${this.epoch}_${this.seq}`
    return new Promise<T>((resolve, reject) => {
      const effectiveTimeoutMs =
        method === 'mp.ai.complete' || method === 'mp.ai.multimodalComplete'
          ? Math.max(this.requestTimeoutMs, 95_000)
          : (
              method === 'mp.ai.embed' ||
              method === 'mp.collection.vectorSearch' ||
              method === 'mp.data.semantic.search'
            )
            ? Math.max(this.requestTimeoutMs, 30_000)
            : (
                method.startsWith('mp.media.') ||
                method === 'mp.data.arrangement.delete' ||
                method === 'mp.data.arrangement.update' ||
                method === 'mp.data.arrangement.transition' ||
                method === 'mp.data.record.create' ||
                method === 'mp.pipeline.trigger'
              )
              ? Math.max(this.requestTimeoutMs, 120_000)
              : this.requestTimeoutMs
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new MiniAppSDKError('timeout', `Bridge request timed out after ${effectiveTimeoutMs}ms: ${method}`))
      }, effectiveTimeoutMs)

      this.pending.set(id, {
        resolve: resolve as (data: unknown) => void,
        reject,
        timer,
      })

      this.transport.send({
        v: 1,
        type: 'request',
        id,
        source: 'web',
        target: 'host',
        method,
        params,
      })
    })
  }

  private handleIncoming(message: MiniAppBridgeResponseEnvelope): void {
    if (!message || message.v !== 1 || message.source !== 'host') return

    if (message.type === 'event' || message.type === 'capabilities') {
      // Canonical iOS/OpenSpec event envelope uses `event` + `payload`;
      // fall back to `method` + `params` for capabilities envelopes & legacy mock events.
      const eventName =
        message.type === 'event'
          ? (message.event ?? message.method ?? '')
          : (message.method ?? 'capabilities.changed')
      if (!eventName) return
      const rawData = message.type === 'event' ? (message.payload ?? message.params) : message.params
      const params =
        rawData && typeof rawData === 'object' && !Array.isArray(rawData)
          ? (rawData as Record<string, unknown>)
          : {}
      const handlers = this.eventListeners.get(eventName)
      if (!handlers || handlers.size === 0) {
        if (message.type === 'event' && eventName === 'data.changed') {
          this.mergePendingDataChanged(params)
        }
        return
      }
      for (const handler of handlers) {
        try {
          handler(params)
        } catch {
          // Isolate listener errors
        }
      }
      return
    }

    if (message.type === 'response' && message.id) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      const result = message.result
      if (result?.ok) {
        pending.resolve(result.data)
      } else {
        const code = result?.error?.code ?? 'upstream_unavailable'
        const msg = result?.error?.message ?? 'Bridge call failed'
        pending.reject(new MiniAppSDKError(code, msg, result?.meta ?? {}))
      }
    }
  }

  private mergePendingDataChanged(next: Record<string, unknown>): void {
    const category = typeof next.category === 'string' && next.category.trim() !== ''
      ? next.category.trim()
      : 'unknown'
    if (category === 'collection') {
      const nextColsRaw = Array.isArray(next.collections)
        ? next.collections
        : Array.isArray(next.entity_uids)
          ? next.entity_uids
          : []
      const nextCols = nextColsRaw.filter((c): c is string => typeof c === 'string')
      const nextSeq = typeof next.latest_seq === 'number' && Number.isFinite(next.latest_seq) ? next.latest_seq : 0
      const nextFull = next.full_resync_required === true
      const existing = this.pendingDataChangedByCategory.get('collection')
      if (!existing) {
        this.pendingDataChangedByCategory.set('collection', {
          ...next,
          category: 'collection',
          collections: nextCols.slice(),
          entity_uids: nextCols.slice(),
          latest_seq: nextSeq,
          ...(nextFull ? { full_resync_required: true } : {}),
        })
        return
      }
      const existingCols = Array.isArray(existing.collections)
        ? existing.collections.filter((c): c is string => typeof c === 'string')
        : []
      const mergedCols = Array.from(new Set([...existingCols, ...nextCols]))
      const mergedFull = existing.full_resync_required === true || nextFull
      const existingSeq = typeof existing.latest_seq === 'number' && Number.isFinite(existing.latest_seq) ? existing.latest_seq : 0
      const mergedSeq = nextFull ? nextSeq : Math.max(existingSeq, nextSeq)
      this.pendingDataChangedByCategory.set('collection', {
        ...existing,
        ...next,
        category: 'collection',
        collections: mergedCols,
        entity_uids: mergedCols.slice(),
        latest_seq: mergedSeq,
        ...(mergedFull ? { full_resync_required: true } : {}),
      })
      return
    }

    const nextUids = Array.isArray(next.entity_uids)
      ? next.entity_uids.filter((u): u is string => typeof u === 'string')
      : []
    const existing = this.pendingDataChangedByCategory.get(category)
    if (!existing) {
      this.pendingDataChangedByCategory.set(category, {
        ...next,
        ...(typeof next.category === 'string' && next.category.trim() !== '' ? { category } : {}),
        ...(Array.isArray(next.entity_uids) ? { entity_uids: nextUids.slice() } : {}),
      })
      return
    }
    const existingUids = Array.isArray(existing.entity_uids)
      ? existing.entity_uids.filter((u): u is string => typeof u === 'string')
      : []
    const mergedUids = Array.from(new Set([...existingUids, ...nextUids]))
    this.pendingDataChangedByCategory.set(category, {
      ...existing,
      ...next,
      ...(typeof next.category === 'string' && next.category.trim() !== '' ? { category } : {}),
      ...(mergedUids.length > 0 || Array.isArray(existing.entity_uids) || Array.isArray(next.entity_uids)
        ? { entity_uids: mergedUids }
        : {}),
    })
  }
}

// --- Tree-shakeable literal-method capability helpers ---

export function queryArrangements(
  client: MiniAppBridgeClient,
  params: {
    statuses?: Array<'identified' | 'following' | 'completed' | 'deleted'>
    arrangement_uids?: string[]
    topic_uid?: string
    record_uid?: string
    due_start_at?: number
    due_end_at?: number
    updated_start_at?: number
    updated_end_at?: number
    limit?: number
    page_cursor?: string
  } = {},
): Promise<{ items: MiniAppArrangementItem[]; has_more: boolean; next_page_cursor?: string }> {
  return client.request('mp.data.arrangement.query', params)
}

export function batchGetArrangements(
  client: MiniAppBridgeClient,
  params: { arrangement_uids: string[] },
): Promise<{ items: Array<{ arrangement_uid: string; found: boolean; arrangement?: MiniAppArrangementItem }> }> {
  return client.request('mp.data.arrangement.batchGet', params)
}

export function createArrangements(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; idempotency_key: string; title: string; description?: string; topic_uid?: string; due_at?: number }> },
): Promise<{ items: Array<{ item_id: string; status: 'succeeded' | 'rejected'; reason?: 'not_found' | 'state_changed' | 'version_changed'; arrangement?: MiniAppArrangementItem }> }> {
  return client.request('mp.data.arrangement.create', params)
}

export function updateArrangements(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; arrangement_uid: string; expected_version: number; title?: string; description?: string; due_at?: number }> },
): Promise<{ items: Array<{ item_id: string; status: 'succeeded' | 'rejected'; reason?: 'not_found' | 'state_changed' | 'version_changed'; arrangement?: MiniAppArrangementItem }> }> {
  return client.request('mp.data.arrangement.update', params)
}

export function transitionArrangements(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; arrangement_uid: string; expected_status: string; target_status: string }> },
): Promise<{ items: Array<{ item_id: string; status: 'succeeded' | 'rejected'; reason?: 'not_found' | 'state_changed' | 'version_changed'; arrangement?: MiniAppArrangementItem }> }> {
  return client.request('mp.data.arrangement.transition', params)
}

export function deleteArrangements(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; arrangement_uid: string; expected_status: string }> },
): Promise<{ items: Array<{ item_id: string; status: 'succeeded' | 'rejected'; reason?: 'not_found' | 'state_changed' | 'version_changed'; arrangement?: MiniAppArrangementItem }> }> {
  return client.request('mp.data.arrangement.delete', params)
}

/**
 * Reads keys from `mp.storage.get`, automatically splitting into <=20-key batches
 * and subdividing recursively if a response exceeds the 192 KiB bridge guardrail.
 */
export async function storageGet(
  client: MiniAppBridgeClient,
  params: { keys: string[] },
): Promise<{ items: Record<string, string | null> }> {
  const merged: Record<string, string | null> = {}
  const fetchChunk = async (keys: string[]): Promise<void> => {
    if (keys.length === 0) return
    try {
      const res = await client.request<{ items: Record<string, string | null> }>('mp.storage.get', { keys })
      Object.assign(merged, res.items)
    } catch (err) {
      if (err instanceof MiniAppSDKError && err.code === 'payload_too_large' && keys.length > 1) {
        const mid = Math.ceil(keys.length / 2)
        await fetchChunk(keys.slice(0, mid))
        await fetchChunk(keys.slice(mid))
        return
      }
      throw err
    }
  }
  for (const batch of chunkKeys(params.keys)) {
    await fetchChunk(batch)
  }
  return { items: merged }
}

/**
 * Writes entries to `mp.storage.set`, automatically chunking into <=20 keys and <=192 KiB batches.
 */
export async function storageSet(
  client: MiniAppBridgeClient,
  params: { items: Record<string, string> },
): Promise<{ bytes_used: number; key_count: number }> {
  let latest = { bytes_used: 0, key_count: 0 }
  for (const batch of chunkStorageSetEntries(params.items)) {
    latest = await client.request<{ bytes_used: number; key_count: number }>('mp.storage.set', { items: batch })
  }
  return latest
}

export async function storageRemove(
  client: MiniAppBridgeClient,
  params: { keys: string[] },
): Promise<{ bytes_used: number; key_count: number }> {
  let latest = { bytes_used: 0, key_count: 0 }
  for (const batch of chunkKeys(params.keys)) {
    latest = await client.request<{ bytes_used: number; key_count: number }>('mp.storage.remove', { keys: batch })
  }
  return latest
}

export function storageListKeys(client: MiniAppBridgeClient, params: { prefix?: string } = {}): Promise<{ keys: string[] }> {
  return client.request('mp.storage.listKeys', params)
}

export function storageGetMeta(client: MiniAppBridgeClient): Promise<{
  schema_version: number
  bytes_used: number
  bytes_limit: number
  key_count: number
  key_limit: number
}> {
  return client.request('mp.storage.getMeta', {})
}

export function storageCommitMigration(
  client: MiniAppBridgeClient,
  params: { from_version: number; to_version: number },
): Promise<{ committed: boolean; stored_schema_version: number }> {
  return client.request('mp.storage.commitMigration', params)
}

export function collectionUpsert(
  client: MiniAppBridgeClient,
  params: { items: MiniAppCollectionUpsertItem[]; client_schema_version?: number; migration_token?: string },
): Promise<MiniAppCollectionWriteOutput> {
  return client.request<MiniAppCollectionWriteOutput>('mp.collection.upsert', params as unknown as Record<string, unknown>)
}

export function collectionDelete(
  client: MiniAppBridgeClient,
  params: { items: Array<{ collection: string; doc_id: string; expected_version?: number; idempotency_key?: string }>; client_schema_version?: number; migration_token?: string },
): Promise<MiniAppCollectionWriteOutput> {
  return client.request<MiniAppCollectionWriteOutput>('mp.collection.delete', params as unknown as Record<string, unknown>)
}

export function collectionQuery(
  client: MiniAppBridgeClient,
  params: { collection: string; sort_start?: string; sort_end?: string; tags?: string[]; order?: 'asc' | 'desc'; limit?: number; cursor?: string },
): Promise<MiniAppCollectionQueryOutput> {
  return client.request<MiniAppCollectionQueryOutput>('mp.collection.query', params as unknown as Record<string, unknown>)
}

export function collectionSync(
  client: MiniAppBridgeClient,
  params: { collection?: string; since_seq: number; limit?: number },
): Promise<MiniAppCollectionSyncOutput> {
  return client.request<MiniAppCollectionSyncOutput>('mp.collection.sync', params as unknown as Record<string, unknown>)
}

export function collectionVectorSearch(
  client: MiniAppBridgeClient,
  params: MiniAppCollectionVectorSearchInput,
): Promise<MiniAppCollectionVectorSearchOutput> {
  return client.request<MiniAppCollectionVectorSearchOutput>('mp.collection.vectorSearch', params as unknown as Record<string, unknown>)
}

export function uiToast(client: MiniAppBridgeClient, params: { message: string }): Promise<{ ok: boolean }> {
  return client.request('mp.ui.toast', params)
}

export function uiSetTitle(client: MiniAppBridgeClient, params: { title: string }): Promise<{ ok: boolean }> {
  return client.request('mp.ui.setTitle', params)
}

export function uiGetTheme(client: MiniAppBridgeClient): Promise<MiniAppThemeTokensV1> {
  return client.request('mp.ui.getTheme', {})
}

export function uiShareMiniApp(client: MiniAppBridgeClient): Promise<{ shared: boolean; extension_id: string; card: string }> {
  return client.request('mp.ui.shareMiniApp', {})
}

export function uiOpenEvidence(
  client: MiniAppBridgeClient,
  params: MiniAppOpenEvidenceInput,
): Promise<MiniAppOpenEvidenceOutput> {
  return client.request<MiniAppOpenEvidenceOutput>('mp.ui.openEvidence', params as unknown as Record<string, unknown>)
}

export function uiClose(client: MiniAppBridgeClient): Promise<{ ok: boolean }> {
  return client.request('mp.ui.close', {})
}

export function aiComplete(
  client: MiniAppBridgeClient,
  params: MiniAppAICompleteInput,
): Promise<MiniAppAICompleteOutput> {
  return client.request<MiniAppAICompleteOutput>('mp.ai.complete', params as unknown as Record<string, unknown>)
}

export function aiMultimodalComplete(
  client: MiniAppBridgeClient,
  params: MiniAppAICompleteInput,
): Promise<MiniAppAICompleteOutput> {
  return client.request<MiniAppAICompleteOutput>('mp.ai.multimodalComplete', params as unknown as Record<string, unknown>)
}

export function aiEmbed(
  client: MiniAppBridgeClient,
  params: MiniAppAIEmbedInput,
): Promise<MiniAppAIEmbedOutput> {
  return client.request<MiniAppAIEmbedOutput>('mp.ai.embed', params as unknown as Record<string, unknown>)
}

export function semanticSearch(
  client: MiniAppBridgeClient,
  params: MiniAppSemanticSearchInput,
): Promise<MiniAppSemanticSearchOutput> {
  return client.request<MiniAppSemanticSearchOutput>('mp.data.semantic.search', params as unknown as Record<string, unknown>)
}

export function queryRecordings(
  client: MiniAppBridgeClient,
  params: { order?: 'asc' | 'desc'; speaker_user_refs?: string[]; speaker_uids?: string[]; start_at?: number; end_at?: number; limit?: number; page_cursor?: string } = {},
): Promise<MiniAppRecordingQueryOutput> {
  return client.request<MiniAppRecordingQueryOutput>('mp.data.recording.query', params)
}

export function batchGetRecordings(
  client: MiniAppBridgeClient,
  params: { recording_uids: string[] },
): Promise<MiniAppRecordingBatchGetOutput> {
  return client.request<MiniAppRecordingBatchGetOutput>('mp.data.recording.batchGet', params)
}

export function queryRecordingTranscript(
  client: MiniAppBridgeClient,
  params: { recording_uid: string; limit?: number; page_cursor?: string; text_mode?: 'bounded' | 'full'; start_at?: number; end_at?: number },
): Promise<MiniAppRecordingTranscriptOutput> {
  return client.request<MiniAppRecordingTranscriptOutput>('mp.data.recording.transcript', params)
}

export function queryRecordingSummaries(
  client: MiniAppBridgeClient,
  params: { kinds?: string[]; generation_states?: string[]; start_at?: number; end_at?: number; order?: 'asc' | 'desc'; limit?: number; page_cursor?: string } = {},
): Promise<MiniAppRecordingSummariesOutput> {
  return client.request<MiniAppRecordingSummariesOutput>('mp.data.recording.summaries', params)
}

export function readRecordingSummary(
  client: MiniAppBridgeClient,
  params: { summary_uid: string; limit?: number; page_cursor?: string },
): Promise<MiniAppRecordingSummaryReadOutput> {
  return client.request<MiniAppRecordingSummaryReadOutput>('mp.data.recording.summaryRead', params)
}

export function resolveRecordingSpeakers(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> },
): Promise<MiniAppRecordingResolveSpeakersOutput> {
  return client.request<MiniAppRecordingResolveSpeakersOutput>('mp.data.recording.resolveSpeakers', params)
}

export function queryCalls(
  client: MiniAppBridgeClient,
  params: { start_at?: number; end_at?: number; directions?: string[]; connection_states?: string[]; media_types?: string[]; results?: string[]; chat_session_uids?: string[]; participant_user_refs?: string[]; limit?: number; page_cursor?: string } = {},
): Promise<MiniAppCallQueryOutput> {
  return client.request<MiniAppCallQueryOutput>('mp.data.call.query', params)
}

export function batchGetCalls(
  client: MiniAppBridgeClient,
  params: { call_uids: string[] },
): Promise<MiniAppCallBatchGetOutput> {
  return client.request<MiniAppCallBatchGetOutput>('mp.data.call.batchGet', params)
}

export function queryCallTranscript(
  client: MiniAppBridgeClient,
  params: { call_uid: string; limit?: number; page_cursor?: string },
): Promise<MiniAppCallTranscriptOutput> {
  return client.request<MiniAppCallTranscriptOutput>('mp.data.call.transcript', params)
}

export function listChatConversations(
  client: MiniAppBridgeClient,
  params: { scopes?: string[]; participant_user_ref?: string; limit?: number; page_cursor?: string } = {},
): Promise<MiniAppChatListConversationsOutput> {
  return client.request<MiniAppChatListConversationsOutput>('mp.data.chat.listConversations', params)
}

export function queryChatConversations(
  client: MiniAppBridgeClient,
  params: { scopes?: string[]; participant_user_ref?: string; last_message_from: number; last_message_before?: number; limit?: number; page_cursor?: string },
): Promise<MiniAppChatQueryConversationsOutput> {
  return client.request<MiniAppChatQueryConversationsOutput>('mp.data.chat.queryConversations', params)
}

export function resolveChatConversations(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; query: string; scopes?: string[]; limit?: number; page_cursor?: string }> },
): Promise<MiniAppChatResolveConversationsOutput> {
  return client.request<MiniAppChatResolveConversationsOutput>('mp.data.chat.resolveConversations', params)
}

export function queryChatMessages(
  client: MiniAppBridgeClient,
  params: { chat_session_uids: string[]; sender_user_refs?: string[]; start_at: number; end_at: number; order: 'asc' | 'desc'; limit?: number; page_cursor?: string },
): Promise<MiniAppChatQueryMessagesOutput> {
  return client.request<MiniAppChatQueryMessagesOutput>('mp.data.chat.queryMessages', params)
}

export function searchChatMessages(
  client: MiniAppBridgeClient,
  params: { keyword: string; chat_session_uids: string[]; sender_user_refs?: string[]; start_at?: number; end_at?: number; limit?: number; page_cursor?: string },
): Promise<MiniAppChatSearchMessagesOutput> {
  return client.request<MiniAppChatSearchMessagesOutput>('mp.data.chat.searchMessages', params)
}

export function batchGetChatMessages(
  client: MiniAppBridgeClient,
  params: { items: Array<{ item_id: string; chat_session_uid: string; sequence: number }> },
): Promise<MiniAppChatBatchGetMessagesOutput> {
  return client.request<MiniAppChatBatchGetMessagesOutput>('mp.data.chat.batchGetMessages', params)
}

export function readChatMessageContext(
  client: MiniAppBridgeClient,
  params: { chat_session_uid: string; sequences: number[]; snapshot_at?: number },
): Promise<MiniAppChatReadContextOutput> {
  return client.request<MiniAppChatReadContextOutput>('mp.data.chat.readContext', params)
}

export function listChatMembers(
  client: MiniAppBridgeClient,
  params: { chat_session_uid: string; limit?: number; page_cursor?: string },
): Promise<MiniAppChatListMembersOutput> {
  return client.request<MiniAppChatListMembersOutput>('mp.data.chat.listMembers', params)
}

export function listChatMessageSources(
  client: MiniAppBridgeClient,
  params: { page_cursor?: string } = {},
): Promise<MiniAppChatListMessageSourcesOutput> {
  return client.request<MiniAppChatListMessageSourcesOutput>('mp.data.chat.listMessageSources', params)
}

export function readChatMessageChanges(
  client: MiniAppBridgeClient,
  params: { chat_session_uid: string; checkpoint?: string; limit?: number; tail_only?: boolean },
): Promise<MiniAppChatReadMessageChangesOutput> {
  return client.request<MiniAppChatReadMessageChangesOutput>('mp.data.chat.readMessageChanges', params)
}

export function readChatMessageContent(
  client: MiniAppBridgeClient,
  params: { chat_session_uid: string; sequence: number; revision?: string; part?: string; offset?: number; limit?: number },
): Promise<MiniAppChatReadMessageContentOutput> {
  return client.request<MiniAppChatReadMessageContentOutput>('mp.data.chat.readMessageContent', params)
}

export function listPipelines(
  client: MiniAppBridgeClient,
): Promise<MiniAppPipelineListOutput> {
  return client.request<MiniAppPipelineListOutput>('mp.pipeline.list', {})
}

export function triggerPipeline(
  client: MiniAppBridgeClient,
  params: MiniAppPipelineTriggerInput,
): Promise<MiniAppPipelineTriggerOutput> {
  return client.request<MiniAppPipelineTriggerOutput>('mp.pipeline.trigger', params as unknown as Record<string, unknown>)
}

export function cancelPipeline(
  client: MiniAppBridgeClient,
  params: { pipeline_id?: string; run_id?: string },
): Promise<MiniAppPipelineCancelOutput> {
  return client.request<MiniAppPipelineCancelOutput>('mp.pipeline.cancel', params)
}

export function getPipelineStatus(
  client: MiniAppBridgeClient,
  params: { pipeline_id?: string; run_id?: string; limit?: number } = {},
): Promise<MiniAppPipelineStatusOutput> {
  return client.request<MiniAppPipelineStatusOutput>('mp.pipeline.getStatus', params)
}

/**
 * Convenience Node/test adapter connecting `MockMiniAppBridge` to `MiniAppBridgeClient`.
 */
export function createNodeMockTransport(bridge: MockMiniAppBridge): MiniAppBridgeTransport & {
  emitHostEvent(method: string, params: Record<string, unknown>): void
} {
  const listeners = new Set<(message: MiniAppBridgeResponseEnvelope) => void>()
  return {
    send(envelope: MiniAppBridgeRequestEnvelope): void {
      const response = bridge.receive(envelope)
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener(response)
        }
      })
    },
    onReceive(listener: (message: MiniAppBridgeResponseEnvelope) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emitHostEvent(eventName: string, payload: Record<string, unknown>): void {
      // Emit canonical OpenSpec / iOS host event envelope (`event` + `payload`).
      const event: MiniAppBridgeResponseEnvelope = {
        v: 1,
        type: 'event',
        source: 'host',
        target: 'web',
        event: eventName,
        payload,
      }
      for (const listener of listeners) {
        listener(event)
      }
    },
  }
}

/**
 * Full `mp` runtime facade for integration tests and host-provided injection (MiniApp 2.0).
 * Note: production mini-app bundles should import only the tree-shakeable helper
 * functions corresponding to their declared `manifest.json` permissions so unused
 * method strings do not trigger static `undeclared_permission` errors.
 */
export function createMiniAppSDK(transport: MiniAppBridgeTransport, options?: MiniAppBridgeClientOptions) {
  const client = new MiniAppBridgeClient(transport, options)
  return {
    client,
    ready: () => client.sendReady(),
    onEvent: (eventName: string, handler: MiniAppHostEventHandler) => client.onEvent(eventName, handler),
    events: {
      on: (eventName: string, handler: MiniAppHostEventHandler) => client.onEvent(eventName, handler),
    },
    ui: {
      toast: (params: { message: string }) => uiToast(client, params),
      setTitle: (params: { title: string }) => uiSetTitle(client, params),
      getTheme: () => uiGetTheme(client),
      shareMiniApp: () => uiShareMiniApp(client),
      saveImage: (params: { data_url: string; filename?: string }) => client.request<{ saved: boolean }>('mp.ui.saveImage', params),
      openEvidence: (params: MiniAppOpenEvidenceInput) => uiOpenEvidence(client, params),
      close: () => uiClose(client),
    },
    ai: {
      complete: (params: MiniAppAICompleteInput) => aiComplete(client, params),
      multimodalComplete: (params: MiniAppAICompleteInput) => aiMultimodalComplete(client, params),
      embed: (params: MiniAppAIEmbedInput) => aiEmbed(client, params),
    },
    storage: {
      get: (params: { keys: string[] }) => storageGet(client, params),
      set: (params: { items: Record<string, string> }) => storageSet(client, params),
      remove: (params: { keys: string[] }) => storageRemove(client, params),
      listKeys: (params?: { prefix?: string }) => storageListKeys(client, params),
      getMeta: () => storageGetMeta(client),
      commitMigration: (params: { from_version: number; to_version: number }) => storageCommitMigration(client, params),
    },
    collection: {
      upsert: (params: Parameters<typeof collectionUpsert>[1]) => collectionUpsert(client, params),
      delete: (params: Parameters<typeof collectionDelete>[1]) => collectionDelete(client, params),
      query: (params: Parameters<typeof collectionQuery>[1]) => collectionQuery(client, params),
      sync: (params: Parameters<typeof collectionSync>[1]) => collectionSync(client, params),
      vectorSearch: (params: MiniAppCollectionVectorSearchInput) => collectionVectorSearch(client, params),
      beginMigration: (params: { from_schema_version: number; to_schema_version: number }) =>
        client.request<MiniAppCollectionMigrationBeginOutput>('mp.collection.beginMigration', params),
      commitMigration: (params: { migration_token: string }) =>
        client.request<MiniAppCollectionMigrationCommitOutput>('mp.collection.commitMigration', params),
      abortMigration: (params: { migration_token: string }) =>
        client.request<{ aborted: boolean }>('mp.collection.abortMigration', params),
    },
    data: {
      arrangement: {
        query: (params?: Parameters<typeof queryArrangements>[1]) => queryArrangements(client, params),
        batchGet: (params: { arrangement_uids: string[] }) => batchGetArrangements(client, params),
        create: (params: Parameters<typeof createArrangements>[1]) => createArrangements(client, params),
        update: (params: Parameters<typeof updateArrangements>[1]) => updateArrangements(client, params),
        transition: (params: Parameters<typeof transitionArrangements>[1]) => transitionArrangements(client, params),
        delete: (params: Parameters<typeof deleteArrangements>[1]) => deleteArrangements(client, params),
      },
      topic: {
        list: (params?: { limit?: number; page_cursor?: string }): Promise<{ items: Array<{ container: { kind: 'topic'; topic_uid: string }; parent_topic_uid?: string; title: string; display_path: string; created_at?: number }>; has_more: boolean; next_page_cursor?: string }> =>
          client.request('mp.data.topic.list', params ?? {}),
        resolve: (params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ container: { kind: 'topic'; topic_uid: string }; title: string; display_path: string }>; has_more: boolean; next_page_cursor?: string }> }> =>
          client.request('mp.data.topic.resolve', params),
      },
      record: {
        query: (params?: { limit?: number; page_cursor?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string }; order?: 'asc' | 'desc'; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number; container?: { kind: string; topic_uid?: string } }>; has_more: boolean; next_page_cursor?: string }> =>
          client.request('mp.data.record.query', params ?? {}),
        search: (params: { query: string; limit?: number; page_cursor?: string; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record: { record_uid: string; state: string; title?: string; text_content?: string }; snippet: string }>; has_more: boolean; next_page_cursor?: string; refinement_required: boolean }> =>
          client.request('mp.data.record.search', params),
        batchGet: (params: { record_uids: string[] }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number }> }> =>
          client.request('mp.data.record.batchGet', params),
        create: (params: { items: Array<{ item_id: string; idempotency_key: string; text_content: string; send_at: number; title?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string } }> }): Promise<{ items: Array<{ item_id: string; record_uid: string; container: { kind: string; topic_uid?: string } }> }> =>
          client.request('mp.data.record.create', params),
      },
      person: {
        resolve: (params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ user_ref: string; display_name: string; jotmo_id?: string; relationships: Array<'self' | 'contact' | 'private_chat' | 'shared_group'> }>; has_more: boolean; next_page_cursor?: string }> }> =>
          client.request('mp.data.person.resolve', params),
      },
      semantic: {
        search: (params: MiniAppSemanticSearchInput) => semanticSearch(client, params),
      },
      recording: {
        query: (params?: Parameters<typeof queryRecordings>[1]) => queryRecordings(client, params),
        batchGet: (params: Parameters<typeof batchGetRecordings>[1]) => batchGetRecordings(client, params),
        transcript: (params: Parameters<typeof queryRecordingTranscript>[1]) => queryRecordingTranscript(client, params),
        summaries: (params?: Parameters<typeof queryRecordingSummaries>[1]) => queryRecordingSummaries(client, params),
        summaryRead: (params: Parameters<typeof readRecordingSummary>[1]) => readRecordingSummary(client, params),
        resolveSpeakers: (params: Parameters<typeof resolveRecordingSpeakers>[1]) => resolveRecordingSpeakers(client, params),
      },
      call: {
        query: (params?: Parameters<typeof queryCalls>[1]) => queryCalls(client, params),
        batchGet: (params: Parameters<typeof batchGetCalls>[1]) => batchGetCalls(client, params),
        transcript: (params: Parameters<typeof queryCallTranscript>[1]) => queryCallTranscript(client, params),
      },
      chat: {
        listConversations: (params?: Parameters<typeof listChatConversations>[1]) => listChatConversations(client, params),
        queryConversations: (params: Parameters<typeof queryChatConversations>[1]) => queryChatConversations(client, params),
        resolveConversations: (params: Parameters<typeof resolveChatConversations>[1]) => resolveChatConversations(client, params),
        queryMessages: (params: Parameters<typeof queryChatMessages>[1]) => queryChatMessages(client, params),
        searchMessages: (params: Parameters<typeof searchChatMessages>[1]) => searchChatMessages(client, params),
        batchGetMessages: (params: Parameters<typeof batchGetChatMessages>[1]) => batchGetChatMessages(client, params),
        readContext: (params: Parameters<typeof readChatMessageContext>[1]) => readChatMessageContext(client, params),
        listMembers: (params: Parameters<typeof listChatMembers>[1]) => listChatMembers(client, params),
        listMessageSources: (params?: Parameters<typeof listChatMessageSources>[1]) => listChatMessageSources(client, params),
        readMessageChanges: (params: Parameters<typeof readChatMessageChanges>[1]) => readChatMessageChanges(client, params),
        readMessageContent: (params: Parameters<typeof readChatMessageContent>[1]) => readChatMessageContent(client, params),
      },
    },
    pipeline: {
      list: () => listPipelines(client),
      trigger: (params: MiniAppPipelineTriggerInput) => triggerPipeline(client, params),
      cancel: (params: Parameters<typeof cancelPipeline>[1]) => cancelPipeline(client, params),
      getStatus: (params?: Parameters<typeof getPipelineStatus>[1]) => getPipelineStatus(client, params),
    },
  }
}
