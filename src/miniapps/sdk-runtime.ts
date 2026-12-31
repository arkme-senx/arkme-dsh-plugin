// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type {
  ArkmeMiniAppSDK,
  MiniAppActivityBeginInput,
  MiniAppActivityBeginResult,
  MiniAppActivityCapabilities,
  MiniAppActivityEmitInput,
  MiniAppActivityEmitResult,
  MiniAppActivityEndInput,
  MiniAppActivityEndResult,
  MiniAppDeviceInfo,
  MiniAppDeviceLayoutSnapshot,
} from './sdk-types.generated.js'
import {
  ARKME_MINIAPP_LIMITS,
  type MiniAppArrangementItem,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeRequestEnvelope,
  type MiniAppBridgeResponseEnvelope,
  type MiniAppNotificationPermissionStatus,
  type MiniAppNotificationRecord,
  type MiniAppNotificationRequestPermissionResult,
  type MiniAppNotificationRule,
  type MiniAppNotificationScheduleSpec,
  type MiniAppThemeTokensV1,
} from './types.js'

/** Minimal receiver interface for connecting a mock or in-memory bridge to `createNodeMockTransport`. */
export interface MiniAppMockBridgeReceiver {
  receive(envelope: MiniAppBridgeRequestEnvelope): MiniAppBridgeResponseEnvelope
}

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
 * Browser/Node `@arkme/miniapp-sdk` envelope v1 client.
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
        ['mp.ui.confirm','mp.ui.actionSheet','mp.ui.pickTime','mp.ui.pickDate','mp.ui.pickOption'].includes(method)
          ? Math.max(this.requestTimeoutMs, 600_000)
          : method === 'mp.ai.complete'
          ? Math.max(this.requestTimeoutMs, 70_000)
          : (
              method.startsWith('mp.media.') ||
              method === 'mp.notification.requestPermission' ||
              method === 'mp.data.arrangement.delete' ||
              method === 'mp.data.arrangement.update' ||
              method === 'mp.data.arrangement.transition' ||
              method === 'mp.data.record.create' ||
              method === 'mp.data.event.rule.confirm' ||
              method === 'mp.data.event.rule.delete' ||
              method === 'mp.data.event.process.recalibrate' ||
              method === 'mp.room.inviteToChat' ||
              method === 'mp.room.shareCurrentRoom' ||
              method === 'mp.room.createOpenRoom'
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

export function uiClose(client: MiniAppBridgeClient): Promise<{ ok: boolean }> {
  return client.request('mp.ui.close', {})
}

export function uiOpenTaskForm(
  client: MiniAppBridgeClient,
  params: { code: string },
): Promise<{ opened: boolean; code?: string; url?: string }> {
  return client.request('mp.ui.openTaskForm', params)
}

export function notificationGetPermissionStatus(
  client: MiniAppBridgeClient,
): Promise<MiniAppNotificationPermissionStatus> {
  return client.request('mp.notification.getPermissionStatus', {})
}

export function notificationRequestPermission(
  client: MiniAppBridgeClient,
  params: { reason?: string } = {},
): Promise<MiniAppNotificationRequestPermissionResult> {
  return client.request('mp.notification.requestPermission', params)
}

export function notificationSend(
  client: MiniAppBridgeClient,
  params: { title: string; body?: string; route?: string; dedupe_key?: string },
): Promise<{
  sent: boolean
  deduplicated?: boolean
  notification_uid: string
  notification?: MiniAppNotificationRecord
  daily_sent_today: number
  daily_quota: number
}> {
  return client.request('mp.notification.send', params)
}

export function notificationScheduleUpsert(
  client: MiniAppBridgeClient,
  params: {
    rule_key: string
    title: string
    body?: string
    route?: string
    enabled?: boolean
    schedule: MiniAppNotificationScheduleSpec
  },
): Promise<{ rule: MiniAppNotificationRule }> {
  return client.request('mp.notification.schedule.upsert', params)
}

export function notificationScheduleList(
  client: MiniAppBridgeClient,
): Promise<{ rules: MiniAppNotificationRule[]; daily_sent_today: number; daily_quota: number }> {
  return client.request('mp.notification.schedule.list', {})
}

export function notificationScheduleDelete(
  client: MiniAppBridgeClient,
  params: { rule_key: string },
): Promise<{ deleted: boolean }> {
  return client.request('mp.notification.schedule.delete', params)
}

export function notificationHistory(
  client: MiniAppBridgeClient,
  params: { limit?: number; cursor?: string } = {},
): Promise<{ items: MiniAppNotificationRecord[]; next_cursor: string; unread_count: number }> {
  return client.request('mp.notification.history', params)
}

export function activityCapabilities(
  client: MiniAppBridgeClient,
): Promise<MiniAppActivityCapabilities> {
  return client.request('mp.activity.capabilities', {})
}

export function activityBegin(
  client: MiniAppBridgeClient,
  params: MiniAppActivityBeginInput,
): Promise<MiniAppActivityBeginResult> {
  return client.request('mp.activity.begin', params as unknown as Record<string, unknown>)
}

export function activityEmit(
  client: MiniAppBridgeClient,
  params: MiniAppActivityEmitInput,
): Promise<MiniAppActivityEmitResult> {
  return client.request('mp.activity.emit', params as unknown as Record<string, unknown>)
}

export function activityEnd(
  client: MiniAppBridgeClient,
  params: MiniAppActivityEndInput,
): Promise<MiniAppActivityEndResult> {
  return client.request('mp.activity.end', params as unknown as Record<string, unknown>)
}

export interface MiniAppCompanionStateInput {
  view?: string
  summary?: string
  state?: Record<string, string | number | boolean>
}

export function companionSetState(
  payload: MiniAppCompanionStateInput,
): Promise<{ ok: boolean; reason?: string }> {
  const g = typeof window !== 'undefined' ? (window as unknown as { mp?: { companion?: { setState?: (p: MiniAppCompanionStateInput) => Promise<{ ok: boolean; reason?: string }> } } }) : undefined
  if (g?.mp?.companion && typeof g.mp.companion.setState === 'function') {
    try {
      return Promise.resolve(g.mp.companion.setState(payload))
    } catch {
      return Promise.resolve({ ok: false, reason: 'error' })
    }
  }
  return Promise.resolve({ ok: false, reason: 'unsupported' })
}

export function companionClearState(): Promise<{ ok: boolean; reason?: string }> {
  const g = typeof window !== 'undefined' ? (window as unknown as { mp?: { companion?: { clearState?: () => Promise<{ ok: boolean; reason?: string }> } } }) : undefined
  if (g?.mp?.companion && typeof g.mp.companion.clearState === 'function') {
    try {
      return Promise.resolve(g.mp.companion.clearState())
    } catch {
      return Promise.resolve({ ok: false, reason: 'error' })
    }
  }
  return Promise.resolve({ ok: false, reason: 'unsupported' })
}

export function queryTeamAgent(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.teamAgent.query', params)
}

export function mutateTeamAgent(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.teamAgent.mutate', params)
}

export function manageTeamAgent(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.teamAgent.manage', params)
}

export function queryTeamIntake(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.teamIntake.query', params)
}

export function mutateTeamIntake(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.teamIntake.mutate', params)
}

export function queryDingtalkBind(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.dingtalkArchive.bindQuery', params)
}

export function mutateDingtalkBind(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.dingtalkArchive.bindMutate', params)
}

export function queryDingtalkBound(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.dingtalkArchive.boundQuery', params)
}

export function mutateDingtalkBound(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.dingtalkArchive.boundMutate', params)
}

export function manageTeamIntake(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.teamIntake.manage', params)
}

export function queryContacts(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.contacts.query', params)
}

export function mutateContacts(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.contacts.mutate', params)
}

export function queryMail(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.mail.query', params)
}

export function mutateMail(
  client: MiniAppBridgeClient,
  params: { action: string; payload?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.mail.mutate', params)
}

export function queryWechatImport(
  client: MiniAppBridgeClient,
  params: { action: string; params?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.wechatImport.query', params)
}

export function manageWechatImport(
  client: MiniAppBridgeClient,
  params: { action: string; params?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.wechatImport.manage', params)
}

export function queryDingtalkArchive(
  client: MiniAppBridgeClient,
  params: { action: string; params?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.dingtalkArchive.query', params)
}

export function manageDingtalkArchive(
  client: MiniAppBridgeClient,
  params: { action: string; params?: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  return client.request('mp.data.dingtalkArchive.manage', params)
}

/**
 * Convenience Node/test adapter connecting a mock bridge to `MiniAppBridgeClient`.
 */
export function createNodeMockTransport(bridge: MiniAppMockBridgeReceiver): MiniAppBridgeTransport & {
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
 * Full `mp` runtime facade for integration tests and host-provided injection.
 * Note: production mini-app bundles should import only the tree-shakeable helper
 * functions corresponding to their declared `manifest.json` permissions so unused
 * method strings do not trigger static `undeclared_permission` errors.
 */
export function createMiniAppSDK(transport: MiniAppBridgeTransport, options?: MiniAppBridgeClientOptions) {
  const client = new MiniAppBridgeClient(transport, options)
  return {
    client,
    ready: () => client.sendReady(),
    events: {
      on: (eventName: string, handler: MiniAppHostEventHandler) => client.onEvent(eventName, handler),
    },
    ui: {
      confirm: (params: Parameters<ArkmeMiniAppSDK['ui']['confirm']>[0]) => client.request<Awaited<ReturnType<ArkmeMiniAppSDK['ui']['confirm']>>>('mp.ui.confirm', params),
      actionSheet: (params: Parameters<ArkmeMiniAppSDK['ui']['actionSheet']>[0]) => client.request<Awaited<ReturnType<ArkmeMiniAppSDK['ui']['actionSheet']>>>('mp.ui.actionSheet', params),
      pickTime: (params: Parameters<ArkmeMiniAppSDK['ui']['pickTime']>[0] = {}) => client.request<Awaited<ReturnType<ArkmeMiniAppSDK['ui']['pickTime']>>>('mp.ui.pickTime', params),
      pickDate: (params: Parameters<ArkmeMiniAppSDK['ui']['pickDate']>[0] = {}) => client.request<Awaited<ReturnType<ArkmeMiniAppSDK['ui']['pickDate']>>>('mp.ui.pickDate', params),
      pickOption: (params: Parameters<ArkmeMiniAppSDK['ui']['pickOption']>[0]) => client.request<Awaited<ReturnType<ArkmeMiniAppSDK['ui']['pickOption']>>>('mp.ui.pickOption', params),
      setBackButton: (params: Parameters<ArkmeMiniAppSDK['ui']['setBackButton']>[0]) => client.request<Awaited<ReturnType<ArkmeMiniAppSDK['ui']['setBackButton']>>>('mp.ui.setBackButton', params),
      stopPullRefresh: () => client.request<{ stopped: boolean }>('mp.ui.stopPullRefresh', {}),
      setOrientation: (params: { orientation: 'portrait' | 'landscape' | 'auto' } | 'portrait' | 'landscape' | 'auto') =>
        client.request<{ orientation: 'portrait' | 'landscape' | 'auto'; applied: boolean }>(
          'mp.ui.setOrientation',
          typeof params === 'string' ? { orientation: params } : params,
        ),
      toast: (params: { message: string }) => uiToast(client, params),
      setTitle: (params: { title: string }) => uiSetTitle(client, params),
      getTheme: () => uiGetTheme(client),
      shareMiniApp: () => uiShareMiniApp(client),
      saveImage: (params: { data_url: string; filename?: string }) => client.request<{ saved: boolean }>('mp.ui.saveImage', params),
      openTaskForm: (params: { code: string }) => uiOpenTaskForm(client, params),
      openEvidence: (params: Parameters<NonNullable<ArkmeMiniAppSDK['ui']['openEvidence']>>[0]) =>
        client.request<Awaited<ReturnType<NonNullable<ArkmeMiniAppSDK['ui']['openEvidence']>>>>('mp.ui.openEvidence', params),
      openMiniApp: (params: Parameters<NonNullable<ArkmeMiniAppSDK['ui']['openMiniApp']>>[0]) =>
        client.request<Awaited<ReturnType<NonNullable<ArkmeMiniAppSDK['ui']['openMiniApp']>>>>('mp.ui.openMiniApp', params),
      close: () => uiClose(client),
    },
    ai: {
      complete: (params: {
        system?: string
        prompt?: string
        messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
        max_tokens?: number
        temperature?: number
        response_format?: 'text' | 'json_object'
      }) => client.request<{
        content: string
        model: string
        finish_reason?: string
        usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
      }>('mp.ai.complete', params),
    },
    notification: {
      getPermissionStatus: () => notificationGetPermissionStatus(client),
      requestPermission: (params?: { reason?: string }) => notificationRequestPermission(client, params),
      send: (params: { title: string; body?: string; route?: string; dedupe_key?: string }) => notificationSend(client, params),
      schedule: {
        upsert: (params: Parameters<typeof notificationScheduleUpsert>[1]) => notificationScheduleUpsert(client, params),
        list: () => notificationScheduleList(client),
        delete: (params: { rule_key: string }) => notificationScheduleDelete(client, params),
      },
      history: (params?: { limit?: number; cursor?: string }) => notificationHistory(client, params),
    },
    activity: {
      capabilities: () => activityCapabilities(client),
      begin: (params: MiniAppActivityBeginInput) => activityBegin(client, params),
      emit: (params: MiniAppActivityEmitInput) => activityEmit(client, params),
      end: (params: MiniAppActivityEndInput) => activityEnd(client, params),
    },
    companion: {
      setState: (payload: MiniAppCompanionStateInput) => companionSetState(payload),
      clearState: () => companionClearState(),
    },
    device: {
      haptic: (params?: { style?: 'light' | 'medium' | 'heavy' | 'selection' | 'success' | 'warning' | 'error' } | string) =>
        client.request<{ ok?: boolean; supported?: boolean }>(
          'mp.device.haptic',
          typeof params === 'string' ? { style: params } : (params ?? {}),
        ),
      getLayout: () => client.request<MiniAppDeviceLayoutSnapshot>('mp.device.getLayout', {}),
      getInfo: () => client.request<MiniAppDeviceInfo>('mp.device.getInfo', {}),
    },
    storage: {
      get: (params: { keys: string[] }) => storageGet(client, params),
      set: (params: { items: Record<string, string> }) => storageSet(client, params),
      remove: (params: { keys: string[] }) => storageRemove(client, params),
      listKeys: (params?: { prefix?: string }) => storageListKeys(client, params),
      getMeta: () => storageGetMeta(client),
      commitMigration: (params: { from_version: number; to_version: number }) => storageCommitMigration(client, params),
    },
    teamCollection: {
      upsert: (params: { team_id: number; mount?: string; items: Array<Record<string, unknown>>; client_schema_version?: number }) => client.request('mp.teamCollection.upsert', params),
      delete: (params: { team_id: number; mount?: string; items: Array<Record<string, unknown>>; client_schema_version?: number }) => client.request('mp.teamCollection.delete', params),
      query: (params: { team_id: number; mount?: string; collection: string; sort_start?: string; sort_end?: string; tags?: string[]; order?: 'asc' | 'desc'; limit?: number; cursor?: string }) => client.request('mp.teamCollection.query', params),
      sync: (params: { team_id: number; mount?: string; acl_version?: string; collection?: string; since_seq: number; limit?: number }) => client.request('mp.teamCollection.sync', params),
      listMounts: (params: { team_id: number }) => client.request('mp.teamCollection.listMounts', params),
      attendanceWifiCheck: (params: { team_id: number; mount?: string; wifi_bssid?: string; wifi_ssid?: string }) => client.request('mp.teamCollection.attendanceWifiCheck', params),
      attendancePunch: (params: { team_id: number; mount?: string; punch_type: 'wifi' | 'field'; direction?: 'in' | 'out' | 'auto'; note?: string; field_location_label?: string; native_location?: Record<string, unknown>; wifi_bssid?: string; wifi_ssid?: string; idempotency_key?: string; client_schema_version?: number }) => client.request('mp.teamCollection.attendancePunch', params),
      attendanceRemind: (params: { team_id: number; mount?: string; target_user_id: number; date: string; slot: 'in' | 'out'; kind?: 'punch' | 'makeup' | '' }) => client.request('mp.teamCollection.attendanceRemind', params),
      resync: async (params: { team_id: number; mount?: string; acl_version?: string; collection: string; limit?: number; anchor_seq?: number; stored_schema_version?: number }) => {
        const teamId = typeof params.team_id === 'number' && Number.isSafeInteger(params.team_id) && params.team_id > 0 ? params.team_id : 0
        const col = typeof params.collection === 'string' ? params.collection.trim() : ''
        if (!teamId) throw new MiniAppSDKError('invalid_request', 'team_id is required for mp.teamCollection.resync()')
        if (!col) throw new MiniAppSDKError('invalid_request', 'collection is required for mp.teamCollection.resync()')
        const mountKey = typeof params.mount === 'string' ? params.mount.trim() : ''
        const limit = params.limit || 100
        const initialAnchor = typeof params.anchor_seq === 'number' ? params.anchor_seq : null
        let storedSchemaVersion = typeof params.stored_schema_version === 'number' && params.stored_schema_version > 0 ? params.stored_schema_version : 0
        let currentAclVersion = typeof params.acl_version === 'string' ? params.acl_version.trim() : ''
        const buildSyncParams = (sinceSeq: number, reqLimit: number, aclVer: string) => ({
          team_id: teamId,
          collection: col,
          since_seq: sinceSeq,
          limit: reqLimit,
          ...(mountKey ? { mount: mountKey } : {}),
          ...(aclVer ? { acl_version: aclVer } : {}),
        })
        const runPass = async (attempt: number, explicitAnchor: number | null): Promise<{
          team_id: number
          items: Array<Record<string, unknown>>
          latest_seq: number
          scanned_seq: number
          stored_schema_version: number
          acl_version?: string
        }> => {
          const byId = new Map<string, Record<string, unknown>>()
          let snapshotAclVersion = ''
          const checkAclAndSchema = (res: Record<string, unknown> | null | undefined): boolean => {
            if (res && typeof res.stored_schema_version === 'number' && res.stored_schema_version > 0) {
              storedSchemaVersion = res.stored_schema_version
            }
            const resAcl = res && typeof res.acl_version === 'string' ? res.acl_version.trim() : ''
            if (resAcl) {
              if (!snapshotAclVersion) {
                snapshotAclVersion = resAcl
                currentAclVersion = resAcl
              } else if (resAcl !== snapshotAclVersion) {
                currentAclVersion = resAcl
                return false
              }
            }
            return true
          }
          const headRes = explicitAnchor !== null
            ? { latest_seq: explicitAnchor }
            : await client.request<Record<string, unknown>>('mp.teamCollection.sync', buildSyncParams(0, 1, ''))
          const anchor = typeof headRes?.latest_seq === 'number' ? headRes.latest_seq : 0
          checkAclAndSchema(headRes)
          const seenCursors = new Set<string>()
          let cursor = ''
          for (;;) {
            const qRes = await client.request<Record<string, unknown>>('mp.teamCollection.query', {
              team_id: teamId,
              collection: col,
              limit,
              ...(mountKey ? { mount: mountKey } : {}),
              ...(cursor ? { cursor } : {}),
            })
            if (!checkAclAndSchema(qRes)) {
              if (attempt < 2) {
                const restartAnchor = typeof qRes?.latest_seq === 'number' ? qRes.latest_seq : null
                return await runPass(attempt + 1, restartAnchor)
              }
              throw new MiniAppSDKError('full_resync_required', 'team collection ACL changed during resync; please retry')
            }
            const items = Array.isArray(qRes?.items) ? (qRes.items as Array<Record<string, unknown>>) : []
            for (const doc of items) {
              if (typeof doc.doc_id === 'string') byId.set(doc.doc_id, doc)
            }
            if (qRes?.has_more === true) {
              const nextCursor = typeof qRes.next_cursor === 'string' ? qRes.next_cursor.trim() : ''
              if (!nextCursor || seenCursors.has(nextCursor)) {
                throw new MiniAppSDKError('resync_truncated', 'team collection query returned empty or duplicate next_cursor while has_more=true')
              }
              seenCursors.add(nextCursor)
              cursor = nextCursor
              continue
            }
            break
          }
          let sinceSeq = anchor
          for (;;) {
            const sRes = await client.request<Record<string, unknown>>('mp.teamCollection.sync', buildSyncParams(sinceSeq, limit, snapshotAclVersion || currentAclVersion))
            const aclConsistent = checkAclAndSchema(sRes)
            const latestAfterSync = typeof sRes?.latest_seq === 'number' ? sRes.latest_seq : null
            if (!aclConsistent || sRes?.full_resync_required === true || (latestAfterSync !== null && (latestAfterSync < anchor || latestAfterSync < sinceSeq))) {
              if (attempt < 2) {
                return await runPass(attempt + 1, latestAfterSync)
              }
              throw new MiniAppSDKError('full_resync_required', 'team collection reset during resync; please retry')
            }
            const items = Array.isArray(sRes?.items) ? (sRes.items as Array<Record<string, unknown>>) : []
            let nextSince = sinceSeq
            if (typeof sRes?.scanned_seq === 'number' && sRes.scanned_seq > nextSince) {
              nextSince = sRes.scanned_seq
            }
            for (const doc of items) {
              if (typeof doc.doc_id === 'string') {
                if (doc.deleted === true) byId.delete(doc.doc_id)
                else byId.set(doc.doc_id, doc)
              }
              if (typeof doc.seq === 'number' && doc.seq > nextSince) nextSince = doc.seq
            }
            if (sRes?.has_more === true) {
              if (nextSince > sinceSeq) {
                sinceSeq = nextSince
                continue
              }
              throw new MiniAppSDKError('resync_truncated', 'team collection sync made no progress while has_more=true')
            }
            const finalSeq = typeof sRes?.latest_seq === 'number' ? sRes.latest_seq : nextSince
            const finalScannedSeq = typeof sRes?.scanned_seq === 'number' && sRes.scanned_seq > 0 ? sRes.scanned_seq : finalSeq
            const finalAcl = snapshotAclVersion || currentAclVersion
            return {
              team_id: teamId,
              items: [...byId.values()],
              latest_seq: finalSeq,
              scanned_seq: finalScannedSeq,
              stored_schema_version: storedSchemaVersion,
              ...(finalAcl ? { acl_version: finalAcl } : {}),
            }
          }
        }
        return await runPass(0, initialAnchor)
      },
    },
    location: {
      getPermissionStatus: () => client.request('mp.location.getPermissionStatus', {}),
      requestPermission: (params?: { reason?: string }) => client.request('mp.location.requestPermission', params ?? {}),
      attest: (params?: Record<string, unknown>) => client.request('mp.location.attest', params ?? {}),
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
        list: (params?: { limit?: number; page_cursor?: string }) => client.request('mp.data.topic.list', params ?? {}),
        resolve: (params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }) => client.request('mp.data.topic.resolve', params),
      },
      record: {
        query: (params?: { limit?: number; page_cursor?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string }; order?: 'asc' | 'desc'; start_date?: string; end_date?: string; timezone?: string }) => client.request('mp.data.record.query', params ?? {}),
        search: (params: { query: string; limit?: number; page_cursor?: string; start_date?: string; end_date?: string; timezone?: string }) => client.request('mp.data.record.search', params),
        batchGet: (params: { record_uids: string[] }) => client.request('mp.data.record.batchGet', params),
        create: (params: { items: Array<{ item_id: string; idempotency_key: string; text_content: string; send_at: number; title?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string } }> }) => client.request('mp.data.record.create', params),
      },
      stats: {
        summary: (params?: Record<string, unknown>) => client.request('mp.data.stats.summary', params ?? {}),
        activeTime: (params?: Record<string, unknown>) => client.request('mp.data.stats.activeTime', params ?? {}),
        longRecords: (params?: Record<string, unknown>) => client.request('mp.data.stats.longRecords', params ?? {}),
        keywords: (params?: Record<string, unknown>) => client.request('mp.data.stats.keywords', params ?? {}),
        keywordRecords: (params: { snapshot_id: string; keyword_id: string; from_at?: number; to_at?: number; tz_offset_minutes?: number; cursor?: string; limit?: number }) => client.request('mp.data.stats.keywordRecords', params),
      },
      calendar: {
        buckets: (params: { start_date: string; end_date: string; topic_uid?: string; include_descendants?: boolean; granularity?: 'day' | 'week' | 'month'; timezone?: string }) => client.request('mp.data.calendar.buckets', params),
      },
      person: {
        resolve: (params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }) => client.request('mp.data.person.resolve', params),
      },
      teamAgent: {
        query: (params: { action: string; payload?: Record<string, unknown> }) => queryTeamAgent(client, params),
        mutate: (params: { action: string; payload?: Record<string, unknown> }) => mutateTeamAgent(client, params),
        manage: (params: { action: string; payload?: Record<string, unknown> }) => manageTeamAgent(client, params),
      },
      teamIntake: {
        query: (params: { action: string; payload?: Record<string, unknown> }) => queryTeamIntake(client, params),
        mutate: (params: { action: string; payload?: Record<string, unknown> }) => mutateTeamIntake(client, params),
        manage: (params: { action: string; payload?: Record<string, unknown> }) => manageTeamIntake(client, params),
      },
      contacts: {
        query: (params: { action: string; payload?: Record<string, unknown> }) => queryContacts(client, params),
        mutate: (params: { action: string; payload?: Record<string, unknown> }) => mutateContacts(client, params),
      },
      mail: {
        query: (params: { action: string; payload?: Record<string, unknown> }) => queryMail(client, params),
        mutate: (params: { action: string; payload?: Record<string, unknown> }) => mutateMail(client, params),
      },
      wechatImport: {
        query: (params: { action: string; params?: Record<string, unknown> }) => queryWechatImport(client, params),
        manage: (params: { action: string; params?: Record<string, unknown> }) => manageWechatImport(client, params),
      },
      dingtalkArchive: {
        bindQuery: (params: { action: string; payload?: Record<string, unknown> }) => queryDingtalkBind(client, params),
        bindMutate: (params: { action: string; payload?: Record<string, unknown> }) => mutateDingtalkBind(client, params),
        boundQuery: (params: { action: string; payload?: Record<string, unknown> }) => queryDingtalkBound(client, params),
        boundMutate: (params: { action: string; payload?: Record<string, unknown> }) => mutateDingtalkBound(client, params),
        query: (params: { action: string; params?: Record<string, unknown> }) => queryDingtalkArchive(client, params),
        manage: (params: { action: string; params?: Record<string, unknown> }) => manageDingtalkArchive(client, params),
      },
    },
    host: {
      getSupportedActions: () => client.request('mp.host.getSupportedActions', {}),
      dispatchAction: (params: { action: string; payload?: Record<string, unknown>; dismiss?: boolean }) => client.request('mp.host.dispatchAction', params),
    },
    conversation: {
      getContext: () => client.request('mp.conversation.getContext', {}),
      getMountSettings: () => client.request('mp.conversation.getMountSettings', {}),
      openMountPicker: (params?: Record<string, unknown>) => client.request('mp.conversation.openMountPicker', params ?? {}),
      pickContext: (params?: { kind?: 'direct' | 'group' | 'quick_note' | 'team_channel' | (string & {}) }) => client.request('mp.conversation.pickContext', params ?? {}),
      listSpaces: (params?: { kind?: string; limit?: number }) => client.request('mp.conversation.listSpaces', params ?? {}),
      listMembers: (params?: { space_id?: string; cursor?: string; limit?: number }) => client.request('mp.conversation.listMembers', params ?? {}),
      listCommonGroups: (params?: { after?: string; known_group_tokens?: string[] }) => client.request('mp.conversation.listCommonGroups', params ?? {}),
    },
    room: {
      getContext: () => client.request('mp.room.getContext', {}),
      inviteToChat: (params?: { max_seats?: number; allow_spectators?: boolean; auto_claim_seat?: boolean; seat_labels?: string[] }) => client.request('mp.room.inviteToChat', params ?? {}),
      shareCurrentRoom: (params?: { room_id?: string }) => client.request('mp.room.shareCurrentRoom', params ?? {}),
      createOpenRoom: (params?: { max_seats?: number; allow_spectators?: boolean; auto_claim_seat?: boolean; seat_labels?: string[] }) => client.request('mp.room.createOpenRoom', params ?? {}),
      getSnapshot: (params?: { room_id?: string }) => client.request('mp.room.getSnapshot', params ?? {}),
      claimSeat: (params: { room_id?: string; seat_index?: number; expected_room_version: number }) => client.request('mp.room.claimSeat', params),
      leaveSeat: (params: { room_id?: string; expected_room_version: number }) => client.request('mp.room.leaveSeat', params),
      setReady: (params: { room_id?: string; ready: boolean; expected_room_version: number }) => client.request('mp.room.setReady', params),
      updateStatus: (params: { room_id?: string; target_status: 'waiting' | 'playing' | 'finished'; expected_room_version: number }) => client.request('mp.room.updateStatus', params),
      emitMilestone: (params: { room_id?: string; kind: 'match_result' | 'coop_achievement' | 'group_highlight'; template_key: string; stats?: Record<string, number>; winner_member_token?: string; idempotency_key: string }) => client.request('mp.room.emitMilestone', params),
      host: {
        kick: (params: { room_id?: string; target_member_token: string; expected_room_version: number }) => client.request('mp.room.host.kick', params),
        lock: (params: { room_id?: string; locked: boolean; expected_room_version: number }) => client.request('mp.room.host.lock', params),
      },
      state: {
        upsert: (params: { room_id?: string; items: Array<Record<string, unknown>> }) => client.request('mp.room.state.upsert', params),
        delete: (params: { room_id?: string; items: Array<Record<string, unknown>> }) => client.request('mp.room.state.delete', params),
        query: (params: { room_id?: string; collection: string; sort_start?: string; sort_end?: string; tags?: string[]; order?: 'asc' | 'desc'; limit?: number; cursor?: string }) => client.request('mp.room.state.query', params),
        sync: (params: { room_id?: string; collection?: string; since_seq: number; limit?: number }) => client.request('mp.room.state.sync', params),
      },
      realtime: {
        connect: (params?: { room_id?: string; transport?: 'ws' | 'sse' }) => client.request('mp.room.realtime.connect', params ?? {}),
        send: (params: { kind: 'input' | 'state' | 'event'; target?: 'all' | 'others' | 'authority'; seq?: number; payload: Record<string, unknown> }) => client.request('mp.room.realtime.send', params),
        disconnect: () => client.request('mp.room.realtime.disconnect', {}),
        getStatus: () => client.request('mp.room.realtime.getStatus', {}),
      },
    },
  }
}
