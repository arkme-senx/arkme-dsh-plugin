// PARITY_SPEC: docs/feature-parity/arko-activity-ledger.md (跨端对齐必读：个人行为账本批量采集、30s 去重、账号隔离与零敏感原文红线)
import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { securePrivateDirectory, securePrivateFile } from '../private-filesystem.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { ArkmePluginError } from './service-error.js'

export const ACTIVITY_LEDGER_BATCH_PATH = '/api/v1/activity-ledger/events/batch'
export const ACTIVITY_LEDGER_MAX_QUEUE_SIZE = 500
export const ACTIVITY_LEDGER_FLUSH_THRESHOLD = 20
export const ACTIVITY_LEDGER_MAX_BATCH_SIZE = 50
export const ACTIVITY_LEDGER_FLUSH_INTERVAL_MS = 60_000
export const ACTIVITY_LEDGER_DEDUPE_WINDOW_MS = 30_000
export const ACTIVITY_LEDGER_BASE_BACKOFF_MS = 5_000
export const ACTIVITY_LEDGER_MAX_BACKOFF_MS = 300_000
export const ACTIVITY_LEDGER_MAX_QUEUE_BYTES = 512 * 1024
const MAX_EVENT_BYTES = 4096

const MAX_TARGET_ID_CHARS = 128
const MAX_TARGET_NAME_CHARS = 120
const MAX_SESSION_ID_CHARS = 128
const MAX_KIND_CHARS = 64
const MAX_LAUNCH_SOURCE_CHARS = 64
const MAX_SUMMARY_CHARS = 240
const MAX_DEDUPE_KEY_CHARS = 160
const MAX_DURATION_MS = 86_400_000
const MAX_TAG_COUNT = 8
const MAX_TAG_CHARS = 32
const MAX_METRIC_KEYS = 16
const MAX_METRIC_KEY_CHARS = 64
const MAX_METRIC_STRING_CHARS = 128
const MAX_METRICS_JSON_BYTES = 1536

const KIND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const METRIC_KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/
const FORBIDDEN_METRIC_TERMS = [
  'password',
  'passwd',
  'pwd',
  'token',
  'secret',
  'authorization',
  'cookie',
  'apikey',
  'privatekey',
] as const
const VALID_DOMAINS: ReadonlySet<ActivityLedgerDomain> = new Set(['miniapp', 'music', 'notification', 'app'])
const SESSION_INVALID_CODES = new Set([
  'login-required',
  'login-expired',
  'account-unavailable',
  'auth-http-401',
  'auth-http-403',
  'login-context-changed',
])

export type ActivityLedgerPlatform = 'dsh'
export type ActivityLedgerDomain = 'miniapp' | 'music' | 'notification' | 'app'
export type ActivityLedgerMetricScalar = string | number | boolean

export interface ActivityLedgerEvent {
  event_id: string
  occurred_at: number
  platform: ActivityLedgerPlatform
  domain: ActivityLedgerDomain
  target_id: string
  target_name?: string
  session_id?: string
  launch_source?: string
  kind: string
  summary?: string
  duration_ms?: number
  metrics?: Record<string, ActivityLedgerMetricScalar>
  tags?: string[]
  dedupe_key?: string
}

export interface ActivityLedgerEventInput {
  event_id?: string
  occurred_at?: number
  platform?: ActivityLedgerPlatform
  domain: ActivityLedgerDomain
  target_id: string
  target_name?: string
  session_id?: string
  launch_source?: string
  kind: string
  summary?: string
  duration_ms?: number
  metrics?: Readonly<Record<string, unknown>>
  tags?: readonly string[]
  dedupe_key?: string
}

export interface ActivityLedgerBatchResponse {
  accepted?: number
  deduplicated?: number
  rejected?: number
  daily_used?: number
  daily_limit?: number
}

export interface ActivityLedgerFlushResult {
  ok: boolean
  sent: number
  dropped: number
  remaining: number
  retryScheduled: boolean
}

export interface ActivityLedgerRuntime {
  accountScopedSession?(): Promise<ArkmeSessionCredentials | undefined>
  requireSession(): Promise<ArkmeSessionCredentials>
  authenticatedMemoryCorePost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    write?: boolean,
  ): Promise<T>
  subscribeAccountScope?(listener: () => void): () => void
}

export interface ActivityLedgerClientOptions {
  /** Environment-scoped private path; credentials are never persisted. */
  stateFilePath?: string
  maxQueueSize?: number
  flushThreshold?: number
  maxBatchSize?: number
  flushIntervalMs?: number
  dedupeWindowMs?: number
  baseBackoffMs?: number
  maxBackoffMs?: number
  now?: () => number
  idGenerator?: () => string
}

export interface RecordMiniAppOpenInput {
  extensionId: string
  targetName?: string
  sessionId?: string
  launchSource?: string
  version?: string
  sourceKind?: 'local' | 'cloud'
  occurredAt?: number
  tags?: readonly string[]
  metrics?: Readonly<Record<string, unknown>>
  dedupeKey?: string
  userId?: number
}

export interface RecordMiniAppCloseInput extends RecordMiniAppOpenInput {
  durationMs?: number
  flushImmediately?: boolean
}

export interface RecordMusicEventInput {
  workId: string
  targetName?: string
  sessionId?: string
  durationMs?: number
  playedMs?: number
  totalMs?: number
  completionRatio?: number
  author?: string
  source?: string
  occurredAt?: number
  tags?: readonly string[]
  metrics?: Readonly<Record<string, unknown>>
  dedupeKey?: string
  userId?: number
}

function cleanInlineText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned === '') return ''
  const chars = [...cleaned]
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') : cleaned
}

function sanitizeDurationMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_DURATION_MS, Math.round(value))
}

function isForbiddenMetricKey(key: string): boolean {
  const lower = key.toLowerCase()
  const compact = lower.replace(/[_-]/g, '')
  return FORBIDDEN_METRIC_TERMS.some(term => lower.includes(term) || compact.includes(term))
}

function sanitizeMetrics(
  raw: Readonly<Record<string, unknown>> | undefined,
): Record<string, ActivityLedgerMetricScalar> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, ActivityLedgerMetricScalar> = {}
  let count = 0
  for (const [rawKey, value] of Object.entries(raw)) {
    if (count >= MAX_METRIC_KEYS) break
    const key = rawKey.trim()
    // Check forbidden secret terms on the full raw key first and strictly reject
    // overlong or invalid keys instead of truncating them into safe-looking keys.
    if (
      key === ''
      || isForbiddenMetricKey(key)
      || key.length > MAX_METRIC_KEY_CHARS
      || !METRIC_KEY_RE.test(key)
    ) {
      continue
    }
    if (Object.prototype.hasOwnProperty.call(out, key)) continue
    let scalar: ActivityLedgerMetricScalar | undefined
    if (typeof value === 'string') {
      const cleaned = cleanInlineText(value, MAX_METRIC_STRING_CHARS)
      if (cleaned === '') continue
      scalar = cleaned
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue
      scalar = value
    } else if (typeof value === 'boolean') {
      scalar = value
    }
    // Nested objects, arrays, null, undefined, and symbols are intentionally dropped.
    if (scalar === undefined) continue
    out[key] = scalar
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') > MAX_METRICS_JSON_BYTES) {
      delete out[key]
      continue
    }
    count += 1
  }
  return count > 0 ? out : undefined
}

function sanitizeTags(raw: readonly string[] | undefined): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const cleaned = cleanInlineText(item, MAX_TAG_CHARS)
    if (cleaned === '' || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= MAX_TAG_COUNT) break
  }
  return out.length > 0 ? out : undefined
}

type FlushErrorDisposition =
  | { action: 'retry'; retryAfterMs?: number }
  | { action: 'drop'; clearQueue: boolean }

function numericStatusFromError(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as Record<string, unknown>
  for (const field of ['upstreamStatus', 'status', 'statusCode', 'httpStatus']) {
    const candidate = record[field]
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 100 && candidate <= 599) {
      return candidate
    }
  }
  return undefined
}

function classifyFlushError(error: unknown): FlushErrorDisposition {
  if (error instanceof ArkmePluginError) {
    if (SESSION_INVALID_CODES.has(error.code)) {
      return { action: 'drop', clearQueue: true }
    }
    const status = error.upstreamStatus
    if (status !== undefined) {
      if (status === 408 || status === 429 || status >= 500) {
        return {
          action: 'retry',
          ...(error.retryAfterMillis === undefined ? {} : { retryAfterMs: error.retryAfterMillis }),
        }
      }
      if (status >= 400 && status < 500) {
        return { action: 'drop', clearQueue: status === 401 || status === 403 }
      }
    }
    const serviceCodeMatch = /^arkme-code-(\d+)$/.exec(error.code)
    if (serviceCodeMatch !== null) {
      const codeNum = Number(serviceCodeMatch[1])
      if (codeNum === 408 || codeNum === 429 || codeNum >= 500) {
        return {
          action: 'retry',
          ...(error.retryAfterMillis === undefined ? {} : { retryAfterMs: error.retryAfterMillis }),
        }
      }
      if (codeNum >= 400 && codeNum < 500) {
        return { action: 'drop', clearQueue: codeNum === 401 || codeNum === 403 }
      }
    }
    if (error.retryable) {
      return {
        action: 'retry',
        ...(error.retryAfterMillis === undefined ? {} : { retryAfterMs: error.retryAfterMillis }),
      }
    }
    return { action: 'drop', clearQueue: error.httpStatus === 401 || error.httpStatus === 403 }
  }

  const status = numericStatusFromError(error)
  if (status !== undefined) {
    if (status === 408 || status === 429 || status >= 500) {
      return { action: 'retry' }
    }
    if (status >= 400 && status < 500) {
      return { action: 'drop', clearQueue: status === 401 || status === 403 }
    }
  }

  // Network / transport errors default to silent retry with backoff.
  return { action: 'retry' }
}

function clampPositiveInt(value: number | undefined, fallback: number, min = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.trunc(value))
}

interface QueuedActivityLedgerItem {
  event: ActivityLedgerEvent
  ownerUserId?: number
}

export class ActivityLedgerClient {
  private readonly maxQueueSize: number
  private readonly flushThreshold: number
  private readonly maxBatchSize: number
  private readonly flushIntervalMs: number
  private readonly dedupeWindowMs: number
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly now: () => number
  private readonly idGenerator: () => string

  private readonly queue: QueuedActivityLedgerItem[] = []
  private readonly recentDedupeKeys = new Map<string, number>()
  private activeUserId: number | undefined
  private signedOut = false
  private epoch = 0
  private disposed = false
  private consecutiveFailures = 0
  private nextRetryAtMs = 0
  private flushIntervalTimer: ReturnType<typeof setInterval> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private inFlightFlush: Promise<ActivityLedgerFlushResult> | undefined
  private unsubscribeAccountScope: (() => void) | undefined
  private readonly stateFilePath: string | undefined
  private storageReady: Promise<void> = Promise.resolve()
  private persistenceTail: Promise<void> = Promise.resolve()
  private lastPersistedData: string | undefined
  private restoring = false
  private accountScopeResolved = false

  constructor(
    private readonly runtime: ActivityLedgerRuntime,
    options: ActivityLedgerClientOptions = {},
  ) {
    this.maxQueueSize = clampPositiveInt(options.maxQueueSize, ACTIVITY_LEDGER_MAX_QUEUE_SIZE)
    this.flushThreshold = clampPositiveInt(options.flushThreshold, ACTIVITY_LEDGER_FLUSH_THRESHOLD)
    this.maxBatchSize = clampPositiveInt(options.maxBatchSize, ACTIVITY_LEDGER_MAX_BATCH_SIZE)
    this.flushIntervalMs = clampPositiveInt(options.flushIntervalMs, ACTIVITY_LEDGER_FLUSH_INTERVAL_MS)
    this.dedupeWindowMs = clampPositiveInt(options.dedupeWindowMs, ACTIVITY_LEDGER_DEDUPE_WINDOW_MS, 0)
    this.baseBackoffMs = clampPositiveInt(options.baseBackoffMs, ACTIVITY_LEDGER_BASE_BACKOFF_MS)
    this.maxBackoffMs = Math.max(
      this.baseBackoffMs,
      clampPositiveInt(options.maxBackoffMs, ACTIVITY_LEDGER_MAX_BACKOFF_MS),
    )
    this.now = options.now ?? (() => Date.now())
    this.idGenerator = options.idGenerator ?? (() => randomUUID())
    this.stateFilePath = options.stateFilePath
    if (this.stateFilePath !== undefined) {
      this.storageReady = this.restoreQueue()
      void this.storageReady.then(() => {
        if (!this.disposed && this.queue.length > 0) void this.flushInternal('interval')
      })
    }

    if (typeof runtime.subscribeAccountScope === 'function') {
      let initialNotification = true
      this.unsubscribeAccountScope = runtime.subscribeAccountScope(() => {
        if (initialNotification || (this.stateFilePath !== undefined && !this.accountScopeResolved
          && this.activeUserId === undefined && this.queue.length === 0)) {
          initialNotification = false
          void this.refreshActiveAccountScope()
          return
        }
        // Account switch or sign-out: immediately drop buffered events so no event leaks across users.
        this.activeUserId = undefined
        this.signedOut = false
        this.clear()
        void this.refreshActiveAccountScope()
      })
    }
  }

  pendingCount(): number {
    return this.queue.length
  }

  peekPending(): readonly ActivityLedgerEvent[] {
    return this.queue.map(({ event }) => ({
      ...event,
      ...(event.metrics === undefined ? {} : { metrics: { ...event.metrics } }),
      ...(event.tags === undefined ? {} : { tags: [...event.tags] }),
    }))
  }

  /**
   * Explicitly bind or switch the active user scope (owned by auth lifecycle / account scope).
   * Changing or clearing the user discards any buffered events and dedupe state from the previous user.
   */
  setActiveUser(userId: number | undefined): void {
    const normalized = typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0 ? userId : undefined
    if (normalized === undefined) {
      if (this.signedOut && this.activeUserId === undefined && this.queue.length === 0) return
      this.signedOut = true
      this.activeUserId = undefined
      this.clear()
      return
    }
    if (this.activeUserId === normalized && !this.signedOut) return
    if (this.activeUserId !== undefined || this.signedOut) {
      this.clear()
    } else {
      this.pruneQueueForUser(normalized)
    }
    this.signedOut = false
    this.activeUserId = normalized
    void this.persistQueue()
  }

  clear(): void {
    this.epoch += 1
    this.queue.length = 0
    this.recentDedupeKeys.clear()
    this.consecutiveFailures = 0
    this.nextRetryAtMs = 0
    this.stopTimers()
    void this.persistQueue()
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeAccountScope?.()
    this.unsubscribeAccountScope = undefined
    this.stopTimers()
    // Disposal is a process shutdown, not a sign-out: retain unacknowledged events.
    void this.persistQueue()
  }

  async persistPending(): Promise<void> {
    await this.storageReady
    await this.persistQueue()
  }

  enqueue(
    input: ActivityLedgerEventInput,
    options: { userId?: number; flushImmediately?: boolean; localDedupeKey?: string } = {},
  ): boolean {
    if (this.disposed || this.signedOut) return false
    if (!VALID_DOMAINS.has(input.domain)) return false

    const targetId = cleanInlineText(input.target_id, MAX_TARGET_ID_CHARS)
    const kind = cleanInlineText(input.kind, MAX_KIND_CHARS).toLowerCase()
    if (targetId === '' || !KIND_RE.test(kind)) return false

    const ownerUserId = typeof options.userId === 'number' && Number.isSafeInteger(options.userId) && options.userId > 0
      ? options.userId
      : undefined
    // Never let a late/stale event mutate activeUserId or wipe the current user's queue.
    if (this.activeUserId !== undefined && ownerUserId !== undefined && ownerUserId !== this.activeUserId) {
      return false
    }

    const nowMs = this.now()
    const occurredAt = typeof input.occurred_at === 'number' && Number.isFinite(input.occurred_at) && input.occurred_at > 0
      ? Math.trunc(input.occurred_at)
      : nowMs

    const eventId = cleanInlineText(input.event_id, MAX_TARGET_ID_CHARS) || this.idGenerator()
    const targetName = cleanInlineText(input.target_name, MAX_TARGET_NAME_CHARS)
    const sessionId = cleanInlineText(input.session_id, MAX_SESSION_ID_CHARS)
    const launchSource = cleanInlineText(input.launch_source, MAX_LAUNCH_SOURCE_CHARS)
    const summary = cleanInlineText(input.summary, MAX_SUMMARY_CHARS)
    const durationMs = sanitizeDurationMs(input.duration_ms)
    const metrics = sanitizeMetrics(input.metrics)
    const tags = sanitizeTags(input.tags)
    const dedupeKey = cleanInlineText(input.dedupe_key, MAX_DEDUPE_KEY_CHARS)

    const explicitLocalDedupeKey = cleanInlineText(options.localDedupeKey, MAX_DEDUPE_KEY_CHARS)
    const clientDedupeKey = explicitLocalDedupeKey !== ''
      ? explicitLocalDedupeKey
      : dedupeKey !== ''
        ? dedupeKey
        : `${input.domain}:${kind}:${targetId}:${sessionId}`

    if (this.dedupeWindowMs > 0) {
      if (this.recentDedupeKeys.size > this.maxQueueSize) {
        this.pruneExpiredDedupeKeys(Math.max(nowMs, occurredAt))
      }
      const lastSeen = this.recentDedupeKeys.get(clientDedupeKey)
      if (lastSeen !== undefined && Math.abs(occurredAt - lastSeen) < this.dedupeWindowMs) {
        return false
      }
      this.recentDedupeKeys.set(clientDedupeKey, occurredAt)
    }

    const event: ActivityLedgerEvent = {
      event_id: eventId,
      occurred_at: occurredAt,
      platform: 'dsh',
      domain: input.domain,
      target_id: targetId,
      ...(targetName === '' ? {} : { target_name: targetName }),
      ...(sessionId === '' ? {} : { session_id: sessionId }),
      ...(launchSource === '' ? {} : { launch_source: launchSource }),
      kind,
      ...(summary === '' ? {} : { summary }),
      ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(tags === undefined ? {} : { tags }),
      ...(dedupeKey === '' ? {} : { dedupe_key: dedupeKey }),
    }
    if (Buffer.byteLength(JSON.stringify(event), 'utf8') > MAX_EVENT_BYTES) return false

    while (this.queue.length >= this.maxQueueSize) {
      this.queue.shift()
    }
    const queuedOwnerUserId = ownerUserId ?? this.activeUserId
    this.queue.push({
      event,
      ...(queuedOwnerUserId === undefined ? {} : { ownerUserId: queuedOwnerUserId }),
    })
    this.trimQueueToBudget()
    void this.persistQueue()
    this.ensureFlushInterval()

    if (this.restoring) return true
    if (options.flushImmediately === true) {
      void this.flush()
    } else if (this.queue.length >= this.flushThreshold) {
      void this.flushInternal('threshold')
    }
    return true
  }

  recordMiniAppOpen(input: RecordMiniAppOpenInput): boolean {
    const extensionId = cleanInlineText(input.extensionId, MAX_TARGET_ID_CHARS)
    if (extensionId === '') return false
    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 0
      ? Math.trunc(input.occurredAt)
      : this.now()
    const targetName = cleanInlineText(input.targetName, MAX_TARGET_NAME_CHARS)
    const sessionId = cleanInlineText(input.sessionId, MAX_SESSION_ID_CHARS)
    const launchSource = cleanInlineText(input.launchSource, MAX_LAUNCH_SOURCE_CHARS)
    const explicitDedupeKey = cleanInlineText(input.dedupeKey, MAX_DEDUPE_KEY_CHARS)
    const dedupeKey = explicitDedupeKey || this.buildDefaultDedupeKey('miniapp.open', extensionId, sessionId, occurredAt)
    const localDedupeKey = explicitDedupeKey || `miniapp:miniapp.open:${extensionId}:${sessionId}`
    const metrics: Record<string, unknown> = {
      ...(launchSource === '' ? {} : { launch_source: launchSource }),
      ...(input.version ? { version: input.version } : {}),
      ...(input.sourceKind ? { source_kind: input.sourceKind } : {}),
      ...(input.metrics ?? {}),
      ...(launchSource === '' ? {} : { launch_source: launchSource }),
      ...(input.version ? { version: input.version } : {}),
      ...(input.sourceKind ? { source_kind: input.sourceKind } : {}),
    }
    return this.enqueue(
      {
        occurred_at: occurredAt,
        domain: 'miniapp',
        target_id: extensionId,
        ...(targetName === '' ? {} : { target_name: targetName }),
        ...(sessionId === '' ? {} : { session_id: sessionId }),
        ...(launchSource === '' ? {} : { launch_source: launchSource }),
        kind: 'miniapp.open',
        summary: `打开小程序「${targetName || extensionId}」`,
        metrics,
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        dedupe_key: dedupeKey,
      },
      {
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        localDedupeKey,
      },
    )
  }

  recordMiniAppClose(input: RecordMiniAppCloseInput): boolean {
    const extensionId = cleanInlineText(input.extensionId, MAX_TARGET_ID_CHARS)
    if (extensionId === '') return false
    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 0
      ? Math.trunc(input.occurredAt)
      : this.now()
    const targetName = cleanInlineText(input.targetName, MAX_TARGET_NAME_CHARS)
    const sessionId = cleanInlineText(input.sessionId, MAX_SESSION_ID_CHARS)
    const launchSource = cleanInlineText(input.launchSource, MAX_LAUNCH_SOURCE_CHARS)
    const durationMs = sanitizeDurationMs(input.durationMs)
    const explicitDedupeKey = cleanInlineText(input.dedupeKey, MAX_DEDUPE_KEY_CHARS)
    const dedupeKey = explicitDedupeKey || this.buildDefaultDedupeKey('miniapp.close', extensionId, sessionId, occurredAt)
    const localDedupeKey = explicitDedupeKey || `miniapp:miniapp.close:${extensionId}:${sessionId}`
    const metrics: Record<string, unknown> = {
      ...(launchSource === '' ? {} : { launch_source: launchSource }),
      ...(input.version ? { version: input.version } : {}),
      ...(input.sourceKind ? { source_kind: input.sourceKind } : {}),
      ...(input.metrics ?? {}),
      ...(launchSource === '' ? {} : { launch_source: launchSource }),
      ...(input.version ? { version: input.version } : {}),
      ...(input.sourceKind ? { source_kind: input.sourceKind } : {}),
    }
    return this.enqueue(
      {
        occurred_at: occurredAt,
        domain: 'miniapp',
        target_id: extensionId,
        ...(targetName === '' ? {} : { target_name: targetName }),
        ...(sessionId === '' ? {} : { session_id: sessionId }),
        ...(launchSource === '' ? {} : { launch_source: launchSource }),
        kind: 'miniapp.close',
        summary: `关闭小程序「${targetName || extensionId}」`,
        ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
        metrics,
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        dedupe_key: dedupeKey,
      },
      {
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        ...(input.flushImmediately === true ? { flushImmediately: true } : {}),
        localDedupeKey,
      },
    )
  }

  recordMusicPlay(input: RecordMusicEventInput): boolean {
    return this.recordMusicEvent('music.play', '播放音乐', input)
  }

  recordMusicComplete(input: RecordMusicEventInput): boolean {
    return this.recordMusicEvent('music.complete', '听完音乐', input)
  }

  recordMusicSkip(input: RecordMusicEventInput): boolean {
    return this.recordMusicEvent('music.skip', '跳过音乐', input)
  }

  private recordMusicEvent(
    kind: 'music.play' | 'music.complete' | 'music.skip',
    actionLabel: string,
    input: RecordMusicEventInput,
  ): boolean {
    const workId = cleanInlineText(input.workId, MAX_TARGET_ID_CHARS)
    if (workId === '') return false
    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 0
      ? Math.trunc(input.occurredAt)
      : this.now()
    const targetName = cleanInlineText(input.targetName, MAX_TARGET_NAME_CHARS)
    const sessionId = cleanInlineText(input.sessionId, MAX_SESSION_ID_CHARS)
    const playedMs = sanitizeDurationMs(input.playedMs)
    const totalMs = sanitizeDurationMs(input.totalMs)
    // Align with iOS: music.play always emits duration_ms: 0 so play + complete/skip never double-count rollup duration.
    const durationMs = kind === 'music.play' ? 0 : sanitizeDurationMs(input.durationMs ?? input.playedMs)
    let completionRatio: number | undefined
    if (typeof input.completionRatio === 'number' && Number.isFinite(input.completionRatio)) {
      completionRatio = Math.round(Math.min(1, Math.max(0, input.completionRatio)) * 10_000) / 10_000
    } else if (playedMs !== undefined && totalMs !== undefined && totalMs > 0) {
      completionRatio = Math.round(Math.min(1, Math.max(0, playedMs / totalMs)) * 10_000) / 10_000
    } else if (kind === 'music.complete') {
      completionRatio = 1
    }

    const explicitDedupeKey = cleanInlineText(input.dedupeKey, MAX_DEDUPE_KEY_CHARS)
    const dedupeKey = explicitDedupeKey || this.buildDefaultDedupeKey(kind, workId, sessionId, occurredAt)
    const localDedupeKey = explicitDedupeKey || `music:${kind}:${workId}:${sessionId}`
    const metrics: Record<string, unknown> = {
      ...(playedMs === undefined ? {} : { played_ms: playedMs }),
      ...(totalMs === undefined ? {} : { total_ms: totalMs }),
      ...(completionRatio === undefined ? {} : { completion_ratio: completionRatio }),
      ...(input.author ? { author: input.author } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.metrics ?? {}),
      ...(playedMs === undefined ? {} : { played_ms: playedMs }),
      ...(totalMs === undefined ? {} : { total_ms: totalMs }),
      ...(completionRatio === undefined ? {} : { completion_ratio: completionRatio }),
      ...(input.author ? { author: input.author } : {}),
      ...(input.source ? { source: input.source } : {}),
    }

    return this.enqueue(
      {
        occurred_at: occurredAt,
        domain: 'music',
        target_id: workId,
        ...(targetName === '' ? {} : { target_name: targetName }),
        ...(sessionId === '' ? {} : { session_id: sessionId }),
        kind,
        summary: `${actionLabel}「${targetName || workId}」`,
        ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
        metrics,
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        dedupe_key: dedupeKey,
      },
      {
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        localDedupeKey,
      },
    )
  }

  async flush(signal?: AbortSignal): Promise<ActivityLedgerFlushResult> {
    return await this.flushInternal('explicit', signal)
  }

  private async flushInternal(
    trigger: 'explicit' | 'threshold' | 'interval' | 'backoff',
    signal?: AbortSignal,
  ): Promise<ActivityLedgerFlushResult> {
    await this.storageReady
    if (this.disposed) {
      return { ok: true, sent: 0, dropped: 0, remaining: 0, retryScheduled: false }
    }

    if (this.inFlightFlush !== undefined) {
      const first = await this.inFlightFlush
      if (trigger !== 'explicit' || this.queue.length === 0 || this.disposed || signal?.aborted === true) {
        return first
      }
      if (!first.ok && first.retryScheduled) {
        return first
      }
    }

    if (this.queue.length === 0) {
      this.stopTimersIfIdle()
      return { ok: true, sent: 0, dropped: 0, remaining: 0, retryScheduled: false }
    }

    if (trigger !== 'explicit' && this.nextRetryAtMs > this.now()) {
      return {
        ok: false,
        sent: 0,
        dropped: 0,
        remaining: this.queue.length,
        retryScheduled: true,
      }
    }

    const run = this.executeFlushLoop(signal)
    this.inFlightFlush = run
    try {
      return await run
    } finally {
      if (this.inFlightFlush === run) {
        this.inFlightFlush = undefined
      }
    }
  }

  private async executeFlushLoop(signal?: AbortSignal): Promise<ActivityLedgerFlushResult> {
    let totalSent = 0
    let totalDropped = 0
    let hadFailure = false
    let retryScheduled = false

    const startEpoch = this.epoch
    let session: ArkmeSessionCredentials | undefined
    try {
      session = await this.resolveSession()
    } catch (error) {
      const disposition = classifyFlushError(error)
      if (disposition.action === 'drop') {
        const dropped = this.queue.length
        if (disposition.clearQueue) {
          this.activeUserId = undefined
          this.signedOut = true
          this.clear()
        }
        return { ok: false, sent: 0, dropped, remaining: this.queue.length, retryScheduled: false }
      }
      this.scheduleRetryBackoff(disposition.retryAfterMs)
      return { ok: false, sent: 0, dropped: 0, remaining: this.queue.length, retryScheduled: true }
    }

    const isAborted = (): boolean => signal?.aborted === true

    if (this.disposed || this.epoch !== startEpoch || isAborted()) {
      return { ok: false, sent: 0, dropped: 0, remaining: this.queue.length, retryScheduled: false }
    }

    if (session === undefined) {
      const dropped = this.queue.length
      this.activeUserId = undefined
      this.signedOut = true
      this.clear()
      return { ok: false, sent: 0, dropped, remaining: 0, retryScheduled: false }
    }

    // Strict user isolation: if active session user changed since events were buffered, drop old user's events.
    if (this.activeUserId !== undefined && this.activeUserId !== session.userId) {
      const dropped = this.queue.length
      this.clear()
      this.activeUserId = session.userId
      this.signedOut = false
      return { ok: false, sent: 0, dropped, remaining: 0, retryScheduled: false }
    }
    this.activeUserId = session.userId
    this.signedOut = false

    // Prune any queued items explicitly tagged with a different userId (e.g. arrived before scope sync finished).
    const prunedStale = this.pruneQueueForUser(session.userId)
    totalDropped += prunedStale
    if (this.queue.length === 0) {
      this.stopTimersIfIdle()
      return { ok: prunedStale === 0, sent: 0, dropped: totalDropped, remaining: 0, retryScheduled: false }
    }

    while (this.queue.length > 0 && !this.disposed && this.epoch === startEpoch && !isAborted()) {
      // Keep in-flight events in the durable queue until the server acknowledges them.
      const batchItems = this.queue.slice(0, this.maxBatchSize)
      if (batchItems.length === 0) break
      const eligibleItems: QueuedActivityLedgerItem[] = []
      for (const item of batchItems) {
        if (item.ownerUserId !== undefined && item.ownerUserId !== session.userId) {
          totalDropped += 1
          continue
        }
        eligibleItems.push(item)
      }
      if (eligibleItems.length === 0) {
        this.removeBatch(batchItems)
        continue
      }

      try {
        await this.persistQueue()
        if (this.disposed || this.epoch !== startEpoch || isAborted()) break
        await this.runtime.authenticatedMemoryCorePost<ActivityLedgerBatchResponse>(
          ACTIVITY_LEDGER_BATCH_PATH,
          { events: eligibleItems.map(item => item.event) },
          session,
          signal,
          true,
        )
        totalSent += eligibleItems.length
        if (this.epoch === startEpoch) {
          this.removeBatch(batchItems)
          this.consecutiveFailures = 0
          this.nextRetryAtMs = 0
          this.clearRetryTimer()
        }
      } catch (error) {
        hadFailure = true
        const disposition = classifyFlushError(error)
        if (disposition.action === 'retry') {
          if (!this.disposed && this.epoch === startEpoch) {
            this.scheduleRetryBackoff(disposition.retryAfterMs)
            retryScheduled = true
          }
          break
        }
        // 4xx / invalid payload / session revoked: drop rejected batch silently.
        totalDropped += eligibleItems.length
        if (this.epoch === startEpoch) this.removeBatch(batchItems)
        if (disposition.clearQueue && this.epoch === startEpoch) {
          totalDropped += this.queue.length
          this.activeUserId = undefined
          this.signedOut = true
          this.clear()
          break
        }
      }
    }

    this.stopTimersIfIdle()
    await this.persistQueue()
    return {
      ok: !hadFailure,
      sent: totalSent,
      dropped: totalDropped,
      remaining: this.queue.length,
      retryScheduled,
    }
  }

  private async refreshActiveAccountScope(): Promise<void> {
    const startEpoch = this.epoch
    let session: ArkmeSessionCredentials | undefined
    try {
      session = await this.resolveSession()
    } catch {
      return
    }
    if (this.disposed || this.epoch !== startEpoch) return
    this.accountScopeResolved = true
    if (session === undefined) {
      this.signedOut = true
      this.activeUserId = undefined
      this.clear()
      return
    }
    this.signedOut = false
    this.activeUserId = session.userId
    this.pruneQueueForUser(session.userId)
    void this.persistQueue()
  }

  private pruneQueueForUser(userId: number): number {
    let dropped = 0
    let writeIdx = 0
    for (let readIdx = 0; readIdx < this.queue.length; readIdx += 1) {
      const item = this.queue[readIdx]!
      if (item.ownerUserId !== undefined && item.ownerUserId !== userId) {
        dropped += 1
        continue
      }
      item.ownerUserId = userId
      this.queue[writeIdx] = item
      writeIdx += 1
    }
    this.queue.length = writeIdx
    return dropped
  }

  private async resolveSession(): Promise<ArkmeSessionCredentials | undefined> {
    if (typeof this.runtime.accountScopedSession === 'function') {
      return await this.runtime.accountScopedSession()
    }
    try {
      return await this.runtime.requireSession()
    } catch (error) {
      if (error instanceof ArkmePluginError && SESSION_INVALID_CODES.has(error.code)) {
        return undefined
      }
      throw error
    }
  }

  private removeBatch(batch: readonly QueuedActivityLedgerItem[]): void {
    const acknowledged = new Set(batch)
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      if (acknowledged.has(this.queue[i]!)) this.queue.splice(i, 1)
    }
  }

  private trimQueueToBudget(): void {
    while (this.queue.length > this.maxQueueSize
      || Buffer.byteLength(JSON.stringify({ version: 1, userId: this.activeUserId, items: this.queue }), 'utf8') > ACTIVITY_LEDGER_MAX_QUEUE_BYTES) {
      this.queue.shift()
    }
  }

  private async restoreQueue(): Promise<void> {
    const startEpoch = this.epoch
    try {
      const file = await open(this.stateFilePath!, 'r')
      let raw: unknown
      try {
        if ((await file.stat()).size > ACTIVITY_LEDGER_MAX_QUEUE_BYTES) return
        raw = JSON.parse(await file.readFile('utf8'))
      } finally { await file.close() }
      const saved = raw as { version?: unknown; userId?: unknown; items?: unknown }
      const session = await this.resolveSession()
      if (this.disposed || this.epoch !== startEpoch) return
      if (!saved || saved.version !== 1 || !session || saved.userId !== session.userId || !Array.isArray(saved.items)) return
      this.activeUserId = session.userId
      const newlyQueued = this.queue.splice(0)
      this.restoring = true
      try {
        for (const rawItem of saved.items.slice(-this.maxQueueSize)) {
          const item = rawItem as Partial<QueuedActivityLedgerItem> | null
          const event = item?.event
          if (!event || item?.ownerUserId !== session.userId || typeof event.event_id !== 'string'
            || event.event_id === '' || event.platform !== 'dsh' || typeof event.occurred_at !== 'number'
            || !Number.isSafeInteger(event.occurred_at) || event.occurred_at <= 0) continue
          this.enqueue(event, { userId: session.userId })
        }
      } finally { this.restoring = false }
      const ids = new Set(this.queue.map(item => item.event.event_id))
      this.queue.push(...newlyQueued.filter(item => !ids.has(item.event.event_id)))
      this.trimQueueToBudget()
    } catch {
      // Missing/corrupt local state or a temporarily unavailable session never blocks UI.
    }
  }

  private persistQueue(): Promise<void> {
    if (this.stateFilePath === undefined || this.restoring) return Promise.resolve()
    const path = this.stateFilePath
    const write = this.persistenceTail.then(async () => {
      await this.storageReady
      const userId = this.activeUserId
      const items = this.queue.filter(item => userId !== undefined && item.ownerUserId === userId)
      const data = JSON.stringify({ version: 1, userId, items })
      if (data === this.lastPersistedData) return
      const directory = dirname(path)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await securePrivateDirectory(directory)
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, data, { mode: 0o600, flag: 'wx' })
        await securePrivateFile(temporary)
        await rename(temporary, path)
        this.lastPersistedData = data
      } finally { await unlink(temporary).catch(() => {}) }
    })
    this.persistenceTail = write.catch(() => {})
    return this.persistenceTail
  }

  private scheduleRetryBackoff(retryAfterMs?: number): void {
    this.consecutiveFailures += 1
    const exponential = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * (2 ** Math.min(this.consecutiveFailures - 1, 10)),
    )
    const delayMs = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > exponential
      ? Math.min(this.maxBackoffMs, Math.round(retryAfterMs))
      : exponential
    this.nextRetryAtMs = this.now() + delayMs
    this.clearRetryTimer()
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (!this.disposed && this.queue.length > 0) {
        void this.flushInternal('backoff')
      }
    }, delayMs)
    this.retryTimer.unref?.()
  }

  private ensureFlushInterval(): void {
    if (this.flushIntervalTimer !== undefined || this.disposed) return
    this.flushIntervalTimer = setInterval(() => {
      if (this.disposed || this.queue.length === 0) {
        this.stopTimersIfIdle()
        return
      }
      void this.flushInternal('interval')
    }, this.flushIntervalMs)
    this.flushIntervalTimer.unref?.()
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private stopTimers(): void {
    if (this.flushIntervalTimer !== undefined) {
      clearInterval(this.flushIntervalTimer)
      this.flushIntervalTimer = undefined
    }
    this.clearRetryTimer()
  }

  private stopTimersIfIdle(): void {
    if (this.queue.length === 0) {
      this.stopTimers()
    }
  }

  private pruneExpiredDedupeKeys(nowMs: number): void {
    for (const [key, seenAt] of this.recentDedupeKeys) {
      if (nowMs - seenAt >= this.dedupeWindowMs) {
        this.recentDedupeKeys.delete(key)
      }
    }
  }

  private buildDefaultDedupeKey(kind: string, targetId: string, sessionId: string, occurredAt: number): string {
    const raw = sessionId !== ''
      ? `${kind}:${targetId}:${sessionId}`
      : `${kind}:${targetId}:${this.dedupeWindowMs > 0 ? Math.floor(occurredAt / this.dedupeWindowMs) : occurredAt}`
    return cleanInlineText(raw, MAX_DEDUPE_KEY_CHARS)
  }
}
