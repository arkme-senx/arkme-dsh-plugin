// PARITY_SPEC: docs/feature-parity/arko-activity-ledger.md (跨端对齐必读：个人行为账本批量采集、v2 明细分块、策略同步、30s 去重、账号隔离与零敏感原文红线)
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { securePrivateDirectory, securePrivateFile } from '../private-filesystem.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { ArkmePluginError } from './service-error.js'

export const ACTIVITY_LEDGER_BATCH_PATH = '/api/v1/activity-ledger/events/batch'
export const ACTIVITY_LEDGER_ACTION_CHUNKS_PATH = '/api/v1/activity-ledger/action-chunks'
export const ACTIVITY_LEDGER_POLICY_PATH = '/api/v1/activity-ledger/policy'
export const ACTIVITY_LEDGER_MAX_QUEUE_SIZE = 500
export const ACTIVITY_LEDGER_FLUSH_THRESHOLD = 20
export const ACTIVITY_LEDGER_MAX_BATCH_SIZE = 50
export const ACTIVITY_LEDGER_FLUSH_INTERVAL_MS = 60_000
export const ACTIVITY_LEDGER_DEDUPE_WINDOW_MS = 30_000
export const ACTIVITY_LEDGER_BASE_BACKOFF_MS = 5_000
export const ACTIVITY_LEDGER_MAX_BACKOFF_MS = 300_000
export const ACTIVITY_LEDGER_MAX_QUEUE_BYTES = 512 * 1024
export const ACTIVITY_LEDGER_ACTION_FLUSH_THRESHOLD = 40
export const ACTIVITY_LEDGER_ACTION_FLUSH_INTERVAL_MS = 15_000
export const ACTIVITY_LEDGER_MAX_ACTION_CHUNK_ACTIONS = 100
export const ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES = 64 * 1024
export const ACTIVITY_LEDGER_MAX_CHUNKS_PER_BATCH = 10
export const ACTIVITY_LEDGER_MAX_ACTION_REQUEST_BYTES = 240 * 1024
export const ACTIVITY_LEDGER_MAX_BUFFERED_ACTIONS = 10_000
export const ACTIVITY_LEDGER_MAX_ACTION_QUEUE_BYTES = 8 * 1024 * 1024
export const ACTIVITY_LEDGER_POLICY_TTL_MS = 60_000
const MAX_EVENT_BYTES = 4096

const MAX_TARGET_ID_CHARS = 128
const MAX_TARGET_NAME_CHARS = 120
const MAX_SESSION_ID_CHARS = 128
const MAX_KIND_CHARS = 64
const MAX_MODULE_CHARS = 48
const MAX_ACTIVITY_ID_CHARS = 128
const MAX_OPERATION_ID_CHARS = 128
const MAX_ACTION_KEY_CHARS = 128
const MAX_VERSION_CHARS = 32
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
const SHA256_HEX_RE = /^[a-f0-9]{64}$/
const SCRIPT_BLOCK_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi
const STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?>/g
const UNICODE_SPACE_RE = /^\p{White_Space}$/u
const UNICODE_CONTROL_RE = /^\p{Cc}$/u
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
const VALID_ORIGINS: ReadonlySet<ActivityLedgerOrigin> = new Set(['user', 'agent', 'background', 'sync'])
const VALID_METRIC_AGG_MODES: ReadonlySet<ActivityLedgerMetricAggMode> = new Set(['delta_sum', 'count', 'max', 'last', 'none'])
const VALID_ACTION_STREAM_STATUSES: ReadonlySet<ActivityActionStreamStatus> = new Set(['complete', 'syncing', 'partial', 'expired'])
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
export type ActivityLedgerOrigin = 'user' | 'agent' | 'background' | 'sync'
export type ActivityLedgerAuthority = 'client_confirmed' | 'miniapp_reported'
export type ActivityLedgerMetricAggMode = 'delta_sum' | 'count' | 'max' | 'last' | 'none'
export type ActivityActionStreamStatus = 'complete' | 'syncing' | 'partial' | 'expired'

export interface ActivityActionStreamRef {
  total_actions?: number
  max_seq?: number
  chunk_count?: number
  status?: ActivityActionStreamStatus
}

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
  // v2 optional envelope fields
  schema_version?: 1 | 2
  module?: string
  activity_id?: string
  parent_activity_id?: string
  operation_id?: string
  sequence?: number
  origin?: ActivityLedgerOrigin
  authority?: ActivityLedgerAuthority
  app_version?: string
  manifest_version?: string
  event_spec_version?: number
  policy_epoch?: number
  action_stream_ref?: ActivityActionStreamRef
  metric_agg?: Record<string, ActivityLedgerMetricAggMode>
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
  // v2 optional envelope fields
  schema_version?: 1 | 2
  module?: string
  activity_id?: string
  parent_activity_id?: string
  operation_id?: string
  sequence?: number
  origin?: ActivityLedgerOrigin
  authority?: ActivityLedgerAuthority | (string & {})
  app_version?: string
  manifest_version?: string
  event_spec_version?: number
  policy_epoch?: number
  action_stream_ref?: ActivityActionStreamRef
  metric_agg?: Readonly<Record<string, ActivityLedgerMetricAggMode>>
}

export interface ActivityActionItem {
  seq: number
  action_key?: string
  kind: string
  occurred_at: number
  duration_ms?: number
  summary?: string
  metrics?: Record<string, ActivityLedgerMetricScalar>
  tags?: string[]
}

export interface ActivityActionChunk {
  chunk_id: string
  activity_id: string
  activity_kind: string
  domain: ActivityLedgerDomain
  target_id: string
  target_name?: string
  platform: ActivityLedgerPlatform
  origin: ActivityLedgerOrigin
  authority: ActivityLedgerAuthority
  manifest_version?: string
  event_spec_version?: number
  policy_epoch: number
  content_hash: string
  actions: ActivityActionItem[]
}

export interface ActivityLedgerRejectedDetail {
  index?: number
  event_id?: string
  chunk_id?: string
  activity_id?: string
  reason?: string
}

export interface ActivityLedgerBatchResponse {
  accepted?: number
  deduplicated?: number
  rejected?: number
  rejected_details?: ActivityLedgerRejectedDetail[]
  daily_used?: number
  daily_limit?: number
  policy_epoch?: number
}

export interface ActivityActionChunksResponse {
  accepted_chunks?: number
  deduplicated_chunks?: number
  rejected_chunks?: number
  accepted_actions?: number
  rejected_details?: ActivityLedgerRejectedDetail[]
  daily_actions_used?: number
  daily_actions_limit?: number
  policy_epoch?: number
}

export interface ActivityLedgerPolicy {
  policy_epoch: number
  paused: boolean
  disabled_domains: string[]
  disabled_targets: string[]
  delete_fences_count: number
  updated_at: number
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
  authenticatedMemoryCoreGet?<T>(
    path: string,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<T>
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
  /** Optional explicit private path for offline action chunks (defaults to sibling of stateFilePath). */
  actionChunksFilePath?: string
  maxQueueSize?: number
  flushThreshold?: number
  maxBatchSize?: number
  flushIntervalMs?: number
  actionFlushThreshold?: number
  actionFlushIntervalMs?: number
  maxBufferedActions?: number
  maxActionQueueBytes?: number
  policyTtlMs?: number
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

export interface RecordMiniAppActivityActionInput {
  extensionId: string
  targetName?: string
  activityId: string
  activityKind: string
  seq: number
  kind: string
  actionKey?: string
  occurredAt?: number
  durationMs?: number
  summary?: string
  metrics?: Readonly<Record<string, unknown>>
  tags?: readonly string[]
  manifestVersion?: string
  eventSpecVersion?: number
  origin?: ActivityLedgerOrigin
  userId?: number
  flushImmediately?: boolean
}

export interface RecordMiniAppActivitySummaryInput {
  extensionId: string
  targetName?: string
  sessionId?: string
  launchSource?: string
  activityId: string
  parentActivityId?: string
  operationId?: string
  kind: string
  summary?: string
  durationMs?: number
  occurredAt?: number
  metrics?: Readonly<Record<string, unknown>>
  metricAgg?: Readonly<Record<string, ActivityLedgerMetricAggMode>>
  tags?: readonly string[]
  manifestVersion?: string
  eventSpecVersion?: number
  origin?: ActivityLedgerOrigin
  actionStreamRef?: ActivityActionStreamRef
  dedupeKey?: string
  userId?: number
  flushImmediately?: boolean
}

export interface RecordMiniAppStandaloneEventInput {
  extensionId: string
  targetName?: string
  sessionId?: string
  launchSource?: string
  actionKey?: string
  kind: string
  summary?: string
  durationMs?: number
  occurredAt?: number
  metrics?: Readonly<Record<string, unknown>>
  metricAgg?: Readonly<Record<string, ActivityLedgerMetricAggMode>>
  tags?: readonly string[]
  manifestVersion?: string
  eventSpecVersion?: number
  origin?: ActivityLedgerOrigin
  dedupeKey?: string
  userId?: number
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

function defaultPolicy(): ActivityLedgerPolicy {
  return {
    policy_epoch: 0,
    paused: false,
    disabled_domains: [],
    disabled_targets: [],
    delete_fences_count: 0,
    updated_at: 0,
  }
}

function deriveActionChunksFilePath(stateFilePath: string | undefined, explicitPath: string | undefined): string | undefined {
  if (explicitPath !== undefined) return explicitPath
  if (stateFilePath === undefined) return undefined
  return stateFilePath.endsWith('.json')
    ? `${stateFilePath.slice(0, -5)}.action-chunks.json`
    : `${stateFilePath}.action-chunks.json`
}

/**
 * Mirrors Go `activityledger.SanitizePlainText(raw, maxRunes)` 1:1:
 * strips `<script>`, `<style>`, HTML comments, and HTML tags (replacing with `' '`),
 * collapses Unicode whitespace to single ASCII `' '`, drops control chars & `\uFFFD`,
 * trims, and truncates by Unicode code points (runes).
 */
export function sanitizePlainText(value: unknown, maxRunes: number): string {
  if (typeof value !== 'string') return ''
  const stripped = value
    .replace(SCRIPT_BLOCK_RE, ' ')
    .replace(STYLE_BLOCK_RE, ' ')
    .replace(HTML_COMMENT_RE, ' ')
    .replace(HTML_TAG_RE, ' ')
  let out = ''
  let lastSpace = false
  for (const ch of stripped) {
    if (ch === '\n' || ch === '\r' || ch === '\t' || UNICODE_SPACE_RE.test(ch)) {
      if (!lastSpace) {
        out += ' '
        lastSpace = true
      }
      continue
    }
    if (UNICODE_CONTROL_RE.test(ch) || ch === '\uFFFD') {
      continue
    }
    out += ch
    lastSpace = false
  }
  const trimmed = out.trim()
  if (trimmed === '') return ''
  if (maxRunes <= 0) return trimmed
  const runes = Array.from(trimmed)
  return runes.length > maxRunes ? runes.slice(0, maxRunes).join('') : trimmed
}

function cleanBoundedUtf8Id(value: unknown, maxBytes: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned === '') return ''
  if (Buffer.byteLength(cleaned, 'utf8') <= maxBytes) return cleaned
  let out = ''
  let bytes = 0
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, 'utf8')
    if (bytes + chBytes > maxBytes) break
    out += ch
    bytes += chBytes
  }
  return out.trim()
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

function sanitizeNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.trunc(value)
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
      const cleaned = sanitizePlainText(value, MAX_METRIC_STRING_CHARS)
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

function sanitizeMetricAgg(
  raw: Readonly<Record<string, unknown>> | undefined,
): Record<string, ActivityLedgerMetricAggMode> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, ActivityLedgerMetricAggMode> = {}
  let count = 0
  for (const [rawKey, rawMode] of Object.entries(raw)) {
    if (count >= MAX_METRIC_KEYS) break
    const key = rawKey.trim()
    if (
      key === ''
      || isForbiddenMetricKey(key)
      || key.length > MAX_METRIC_KEY_CHARS
      || !METRIC_KEY_RE.test(key)
    ) {
      continue
    }
    if (typeof rawMode !== 'string' || !VALID_METRIC_AGG_MODES.has(rawMode as ActivityLedgerMetricAggMode)) {
      continue
    }
    out[key] = rawMode as ActivityLedgerMetricAggMode
    count += 1
  }
  return count > 0 ? out : undefined
}

function sanitizeActionStreamRef(raw: ActivityActionStreamRef | undefined): ActivityActionStreamRef | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const totalActions = sanitizeNonNegativeInt(raw.total_actions)
  const maxSeq = sanitizeNonNegativeInt(raw.max_seq)
  const chunkCount = sanitizeNonNegativeInt(raw.chunk_count)
  const status = typeof raw.status === 'string' && VALID_ACTION_STREAM_STATUSES.has(raw.status as ActivityActionStreamStatus)
    ? raw.status as ActivityActionStreamStatus
    : undefined
  if (totalActions === undefined && maxSeq === undefined && chunkCount === undefined && status === undefined) {
    return undefined
  }
  return {
    ...(totalActions === undefined ? {} : { total_actions: totalActions }),
    ...(maxSeq === undefined ? {} : { max_seq: maxSeq }),
    ...(chunkCount === undefined ? {} : { chunk_count: chunkCount }),
    ...(status === undefined ? {} : { status }),
  }
}

function sanitizeAuthority(raw: unknown): ActivityLedgerAuthority | undefined {
  if (raw === 'miniapp_reported') return 'miniapp_reported'
  if (raw === 'client_confirmed') return 'client_confirmed'
  // User-facing APIs MUST NEVER accept self-asserted `platform_confirmed`; downgrade safely.
  if (raw === 'platform_confirmed') return 'client_confirmed'
  return undefined
}

function sanitizeTags(raw: readonly string[] | undefined): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const cleaned = sanitizePlainText(item, MAX_TAG_CHARS)
    if (cleaned === '' || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= MAX_TAG_COUNT) break
  }
  return out.length > 0 ? out : undefined
}

function canonicalizeActionForHash(action: ActivityActionItem): string {
  // Exact Go `canonicalAction` alphabetical key order & `omitempty` rules with compact unescaped JSON:
  // action_key (omit if ""), duration_ms (omit if <= 0), kind, metrics (omit if empty; sorted keys),
  // occurred_at, seq, summary (omit if ""), tags (omit if empty).
  const fields: string[] = []
  const actionKey = typeof action.action_key === 'string' ? action.action_key.trim() : ''
  if (actionKey !== '') {
    fields.push(`"action_key":${JSON.stringify(actionKey)}`)
  }
  const durationMs = sanitizeDurationMs(action.duration_ms)
  if (durationMs !== undefined && durationMs > 0) {
    fields.push(`"duration_ms":${durationMs}`)
  }
  const kind = typeof action.kind === 'string' ? action.kind.trim().toLowerCase() : ''
  fields.push(`"kind":${JSON.stringify(kind)}`)
  if (action.metrics && typeof action.metrics === 'object' && !Array.isArray(action.metrics)) {
    const normalizedEntries: Array<[string, ActivityLedgerMetricScalar]> = []
    const seenKeys = new Set<string>()
    for (const [rawKey, value] of Object.entries(action.metrics)) {
      const key = rawKey.trim()
      if (key === '' || seenKeys.has(key)) continue
      let scalar: ActivityLedgerMetricScalar | undefined
      if (typeof value === 'string') {
        scalar = sanitizePlainText(value, MAX_METRIC_STRING_CHARS)
      } else if (typeof value === 'number') {
        if (Number.isFinite(value)) scalar = value
      } else if (typeof value === 'boolean') {
        scalar = value
      }
      if (scalar === undefined) continue
      seenKeys.add(key)
      normalizedEntries.push([key, scalar])
    }
    if (normalizedEntries.length > 0) {
      normalizedEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      const metricsJson = `{${normalizedEntries.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')}}`
      fields.push(`"metrics":${metricsJson}`)
    }
  }
  const occurredAt = typeof action.occurred_at === 'number' && Number.isFinite(action.occurred_at)
    ? Math.trunc(action.occurred_at)
    : 0
  fields.push(`"occurred_at":${occurredAt}`)
  const seq = typeof action.seq === 'number' && Number.isFinite(action.seq)
    ? Math.trunc(action.seq)
    : 0
  fields.push(`"seq":${seq}`)
  const summary = sanitizePlainText(action.summary, MAX_SUMMARY_CHARS)
  if (summary !== '') {
    fields.push(`"summary":${JSON.stringify(summary)}`)
  }
  const tags = sanitizeTags(action.tags)
  if (tags !== undefined && tags.length > 0) {
    fields.push(`"tags":${JSON.stringify(tags)}`)
  }
  return `{${fields.join(',')}}`
}

export function computeActionChunkContentHash(actions: readonly ActivityActionItem[]): string {
  const canonicalJson = `[${actions.map(canonicalizeActionForHash).join(',')}]`
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex')
}

/**
 * Computes conservative UTF-8 byte length matching Go's `encoding/json.Marshal`,
 * which HTML-escapes `&`, `<`, `>`, `\u2028`, and `\u2029` into 6-byte `\uXXXX` sequences.
 * Used ONLY for the 64 KiB chunk split budget — NOT for `computeActionChunkContentHash`
 * (which stays unescaped per Go `SetEscapeHTML(false)`).
 */
export function goCompatibleJsonByteLength(value: unknown): number {
  const escaped = JSON.stringify(value).replace(/[&<>\u2028\u2029]/g, ch => {
    switch (ch) {
      case '&': return '\\u0026'
      case '<': return '\\u003c'
      case '>': return '\\u003e'
      case '\u2028': return '\\u2028'
      case '\u2029': return '\\u2029'
      default: return ch
    }
  })
  return Buffer.byteLength(escaped, 'utf8')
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

interface OpenActivityActionStream {
  activityId: string
  activityKind: string
  domain: ActivityLedgerDomain
  targetId: string
  targetName?: string
  origin: ActivityLedgerOrigin
  authority: ActivityLedgerAuthority
  manifestVersion?: string
  eventSpecVersion?: number
  policyEpoch: number
  ownerUserId?: number
  lastSeq: number
  actions: ActivityActionItem[]
}

interface QueuedActivityActionChunk {
  chunk: ActivityActionChunk
  ownerUserId?: number
  byteSize: number
}

export class ActivityLedgerClient {
  private readonly maxQueueSize: number
  private readonly flushThreshold: number
  private readonly maxBatchSize: number
  private readonly flushIntervalMs: number
  private readonly actionFlushThreshold: number
  private readonly actionFlushIntervalMs: number
  private readonly maxBufferedActions: number
  private readonly maxActionQueueBytes: number
  private readonly policyTtlMs: number
  private readonly dedupeWindowMs: number
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly now: () => number
  private readonly idGenerator: () => string

  private readonly queue: QueuedActivityLedgerItem[] = []
  private readonly recentDedupeKeys = new Map<string, number>()
  private readonly openActionStreams = new Map<string, OpenActivityActionStream>()
  private readonly sealedActionChunks: QueuedActivityActionChunk[] = []
  private policy: ActivityLedgerPolicy = defaultPolicy()
  private policySyncedAtMs = 0
  private lastPolicyRefreshAttemptMs: number | undefined
  private lastPolicyRefreshAttemptUserId: number | undefined
  private policySyncSeq = 0
  private policyUserId: number | undefined
  private inFlightPolicySync: Promise<ActivityLedgerPolicy> | undefined

  private activeUserId: number | undefined
  private signedOut = false
  private epoch = 0
  private disposed = false
  private consecutiveFailures = 0
  private nextRetryAtMs = 0
  private flushIntervalTimer: ReturnType<typeof setInterval> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private inFlightFlush: Promise<ActivityLedgerFlushResult> | undefined

  private actionConsecutiveFailures = 0
  private actionNextRetryAtMs = 0
  private actionFlushIntervalTimer: ReturnType<typeof setInterval> | undefined
  private actionRetryTimer: ReturnType<typeof setTimeout> | undefined
  private inFlightActionFlush: Promise<ActivityLedgerFlushResult> | undefined

  private unsubscribeAccountScope: (() => void) | undefined
  private readonly stateFilePath: string | undefined
  private readonly actionChunksFilePath: string | undefined
  private storageReady: Promise<void> = Promise.resolve()
  private persistenceTail: Promise<void> = Promise.resolve()
  private actionPersistenceTail: Promise<void> = Promise.resolve()
  private lastPersistedData: string | undefined
  private lastPersistedActionData: string | undefined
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
    this.actionFlushThreshold = clampPositiveInt(options.actionFlushThreshold, ACTIVITY_LEDGER_ACTION_FLUSH_THRESHOLD)
    this.actionFlushIntervalMs = clampPositiveInt(options.actionFlushIntervalMs, ACTIVITY_LEDGER_ACTION_FLUSH_INTERVAL_MS)
    this.maxBufferedActions = clampPositiveInt(options.maxBufferedActions, ACTIVITY_LEDGER_MAX_BUFFERED_ACTIONS)
    this.maxActionQueueBytes = clampPositiveInt(options.maxActionQueueBytes, ACTIVITY_LEDGER_MAX_ACTION_QUEUE_BYTES)
    this.policyTtlMs = clampPositiveInt(options.policyTtlMs, ACTIVITY_LEDGER_POLICY_TTL_MS, 0)
    this.dedupeWindowMs = clampPositiveInt(options.dedupeWindowMs, ACTIVITY_LEDGER_DEDUPE_WINDOW_MS, 0)
    this.baseBackoffMs = clampPositiveInt(options.baseBackoffMs, ACTIVITY_LEDGER_BASE_BACKOFF_MS)
    this.maxBackoffMs = Math.max(
      this.baseBackoffMs,
      clampPositiveInt(options.maxBackoffMs, ACTIVITY_LEDGER_MAX_BACKOFF_MS),
    )
    this.now = options.now ?? (() => Date.now())
    this.idGenerator = options.idGenerator ?? (() => randomUUID())
    this.stateFilePath = options.stateFilePath
    this.actionChunksFilePath = deriveActionChunksFilePath(options.stateFilePath, options.actionChunksFilePath)
    if (this.stateFilePath !== undefined || this.actionChunksFilePath !== undefined) {
      this.storageReady = Promise.all([
        this.stateFilePath !== undefined ? this.restoreQueue() : Promise.resolve(),
        this.actionChunksFilePath !== undefined ? this.restoreActionChunks() : Promise.resolve(),
      ]).then(() => undefined)
      void this.storageReady.then(() => {
        if (this.disposed) return
        if (this.queue.length > 0) void this.flushInternal('interval')
        if (this.pendingActionCount() > 0) void this.flushActionChunksInternal('interval')
      })
    }

    if (typeof runtime.subscribeAccountScope === 'function') {
      let initialNotification = true
      this.unsubscribeAccountScope = runtime.subscribeAccountScope(() => {
        if (initialNotification || ((this.stateFilePath !== undefined || this.actionChunksFilePath !== undefined)
          && !this.accountScopeResolved
          && this.activeUserId === undefined && this.queue.length === 0 && this.pendingActionCount() === 0)) {
          initialNotification = false
          void this.refreshActiveAccountScope()
          return
        }
        // Account switch or sign-out: immediately drop buffered events/chunks/policy so nothing leaks across users.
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

  pendingActionCount(): number {
    let total = 0
    for (const item of this.sealedActionChunks) total += item.chunk.actions.length
    for (const stream of this.openActionStreams.values()) total += stream.actions.length
    return total
  }

  peekPending(): readonly ActivityLedgerEvent[] {
    return this.queue.map(({ event }) => ({
      ...event,
      ...(event.metrics === undefined ? {} : { metrics: { ...event.metrics } }),
      ...(event.tags === undefined ? {} : { tags: [...event.tags] }),
      ...(event.action_stream_ref === undefined ? {} : { action_stream_ref: { ...event.action_stream_ref } }),
      ...(event.metric_agg === undefined ? {} : { metric_agg: { ...event.metric_agg } }),
    }))
  }

  peekPendingActionChunks(): readonly ActivityActionChunk[] {
    return this.sealedActionChunks.map(({ chunk }) => ({
      ...chunk,
      actions: chunk.actions.map(action => ({
        ...action,
        ...(action.metrics === undefined ? {} : { metrics: { ...action.metrics } }),
        ...(action.tags === undefined ? {} : { tags: [...action.tags] }),
      })),
    }))
  }

  getPolicy(): ActivityLedgerPolicy {
    return {
      policy_epoch: this.policy.policy_epoch,
      paused: this.policy.paused,
      disabled_domains: [...this.policy.disabled_domains],
      disabled_targets: [...this.policy.disabled_targets],
      delete_fences_count: this.policy.delete_fences_count,
      updated_at: this.policy.updated_at,
    }
  }

  isRecordingAllowed(domain: ActivityLedgerDomain, targetId?: string): boolean {
    if (this.disposed || this.signedOut) return false
    // Always trigger TTL-bounded deduped policy refresh even while currently paused/disabled
    // so unpausing on another device resumes recording automatically once TTL expires.
    this.maybeRefreshPolicyInBackground()
    if (this.policy.paused) return false
    if (this.policy.disabled_domains.includes(domain)) return false
    const cleanTarget = typeof targetId === 'string' ? targetId.trim() : ''
    if (cleanTarget !== '' && this.policy.disabled_targets.includes(cleanTarget)) return false
    return true
  }

  private maybeRefreshPolicyInBackground(): void {
    if (this.disposed || this.signedOut) return
    if (typeof this.runtime.authenticatedMemoryCoreGet !== 'function') return
    if (this.inFlightPolicySync !== undefined) return
    const nowMs = this.now()
    const scopeChanged = this.activeUserId !== undefined
      && this.lastPolicyRefreshAttemptUserId !== this.activeUserId
    const ttlExpired = this.lastPolicyRefreshAttemptMs === undefined
      || this.policyTtlMs === 0
      || nowMs - this.lastPolicyRefreshAttemptMs >= this.policyTtlMs
    if (!scopeChanged && !ttlExpired) return
    void this.syncPolicy().catch(() => undefined)
  }

  async syncPolicy(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<ActivityLedgerPolicy> {
    if (this.disposed || this.signedOut) return this.getPolicy()
    if (typeof this.runtime.authenticatedMemoryCoreGet !== 'function') {
      return this.getPolicy()
    }
    const nowMs = this.now()
    const scopeChanged = this.activeUserId !== undefined
      && this.lastPolicyRefreshAttemptUserId !== this.activeUserId
    const attemptWithinTtl = this.lastPolicyRefreshAttemptMs !== undefined
      && this.policyTtlMs > 0
      && nowMs - this.lastPolicyRefreshAttemptMs < this.policyTtlMs
    if (
      options.force !== true
      && !scopeChanged
      && (
        (this.policyTtlMs > 0
          && this.policySyncedAtMs > 0
          && this.activeUserId !== undefined
          && this.policyUserId === this.activeUserId
          && nowMs - this.policySyncedAtMs < this.policyTtlMs)
        || (this.activeUserId !== undefined && attemptWithinTtl)
      )
    ) {
      return this.getPolicy()
    }
    if (options.force !== true && this.inFlightPolicySync !== undefined) {
      return await this.inFlightPolicySync
    }

    const startEpoch = this.epoch
    const syncSeq = ++this.policySyncSeq
    this.lastPolicyRefreshAttemptMs = nowMs
    this.lastPolicyRefreshAttemptUserId = this.activeUserId
    const run = (async (): Promise<ActivityLedgerPolicy> => {
      let session: ArkmeSessionCredentials | undefined
      try {
        session = await this.resolveSession()
      } catch {
        return this.getPolicy()
      }
      if (this.disposed || this.epoch !== startEpoch || options.signal?.aborted === true || session === undefined) {
        return this.getPolicy()
      }
      if (this.activeUserId !== undefined && this.activeUserId !== session.userId) {
        return this.getPolicy()
      }
      this.lastPolicyRefreshAttemptUserId = session.userId
      try {
        const raw = await this.runtime.authenticatedMemoryCoreGet!<Partial<ActivityLedgerPolicy>>(
          ACTIVITY_LEDGER_POLICY_PATH,
          session,
          options.signal,
        )
        if (this.disposed || this.epoch !== startEpoch || syncSeq !== this.policySyncSeq) {
          return this.getPolicy()
        }
        const normalized: ActivityLedgerPolicy = {
          policy_epoch: sanitizeNonNegativeInt(raw?.policy_epoch) ?? this.policy.policy_epoch,
          paused: raw?.paused === true,
          disabled_domains: Array.isArray(raw?.disabled_domains)
            ? raw.disabled_domains
              .filter((d): d is string => typeof d === 'string' && d.trim() !== '')
              .map(d => d.trim().toLowerCase())
            : [],
          disabled_targets: Array.isArray(raw?.disabled_targets)
            ? raw.disabled_targets
              .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
              .map(t => t.trim())
            : [],
          delete_fences_count: sanitizeNonNegativeInt(raw?.delete_fences_count) ?? 0,
          updated_at: sanitizeNonNegativeInt(raw?.updated_at) ?? this.now(),
        }
        this.policy = normalized
        this.policyUserId = session.userId
        this.policySyncedAtMs = this.now()
        this.lastPolicyRefreshAttemptMs = this.policySyncedAtMs
        this.lastPolicyRefreshAttemptUserId = session.userId
        this.activeUserId = session.userId
        this.signedOut = false
      } catch {
        // Policy sync failure degrades silently to current cached policy (default enabled).
      }
      return this.getPolicy()
    })()

    this.inFlightPolicySync = run
    try {
      return await run
    } finally {
      if (this.inFlightPolicySync === run) {
        this.inFlightPolicySync = undefined
      }
    }
  }

  /**
   * Explicitly bind or switch the active user scope (owned by auth lifecycle / account scope).
   * Changing or clearing the user discards any buffered events, action chunks, policy, and dedupe state from the previous user.
   */
  setActiveUser(userId: number | undefined): void {
    const normalized = typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0 ? userId : undefined
    if (normalized === undefined) {
      if (this.signedOut && this.activeUserId === undefined && this.queue.length === 0 && this.pendingActionCount() === 0) return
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
      this.pruneActionQueuesForUser(normalized)
      if (
        (this.policyUserId !== undefined && this.policyUserId !== normalized)
        || (this.lastPolicyRefreshAttemptUserId !== undefined && this.lastPolicyRefreshAttemptUserId !== normalized)
      ) {
        this.resetPolicy()
      }
    }
    this.signedOut = false
    this.activeUserId = normalized
    void this.persistQueue()
    void this.persistActionQueue()
    // Avoid unsolicited /policy traffic during cold service init/auth-only flows;
    // refresh eagerly only when persisted activity items are waiting to flush,
    // otherwise policy refreshes lazily on first isRecordingAllowed()/syncPolicy().
    if (this.queue.length > 0 || this.pendingActionCount() > 0) {
      this.maybeRefreshPolicyInBackground()
    }
  }

  clear(): void {
    this.epoch += 1
    this.queue.length = 0
    this.recentDedupeKeys.clear()
    this.openActionStreams.clear()
    this.sealedActionChunks.length = 0
    this.resetPolicy()
    this.consecutiveFailures = 0
    this.nextRetryAtMs = 0
    this.actionConsecutiveFailures = 0
    this.actionNextRetryAtMs = 0
    this.stopTimers()
    this.stopActionTimers()
    void this.persistQueue()
    void this.persistActionQueue()
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeAccountScope?.()
    this.unsubscribeAccountScope = undefined
    this.stopTimers()
    this.stopActionTimers()
    // Disposal is a process shutdown, not a sign-out: retain unacknowledged events and action chunks.
    void this.persistQueue()
    void this.persistActionQueue()
  }

  async persistPending(): Promise<void> {
    await this.storageReady
    await Promise.all([
      this.persistQueue(),
      this.persistActionQueue(),
    ])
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

    if (!this.restoring && !this.isRecordingAllowed(input.domain, targetId)) {
      return false
    }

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
    const summary = sanitizePlainText(input.summary, MAX_SUMMARY_CHARS)
    const durationMs = sanitizeDurationMs(input.duration_ms)
    const metrics = sanitizeMetrics(input.metrics)
    const tags = sanitizeTags(input.tags)
    const dedupeKey = cleanInlineText(input.dedupe_key, MAX_DEDUPE_KEY_CHARS)

    // v2 optional fields
    const schemaVersion = input.schema_version === 2 ? 2 : input.schema_version === 1 ? 1 : undefined
    const moduleName = cleanInlineText(input.module, MAX_MODULE_CHARS)
    const activityId = cleanBoundedUtf8Id(input.activity_id, MAX_ACTIVITY_ID_CHARS)
    const parentActivityId = cleanBoundedUtf8Id(input.parent_activity_id, MAX_ACTIVITY_ID_CHARS)
    const operationId = cleanBoundedUtf8Id(input.operation_id, MAX_OPERATION_ID_CHARS)
    const sequence = sanitizeNonNegativeInt(input.sequence)
    const origin = typeof input.origin === 'string' && VALID_ORIGINS.has(input.origin as ActivityLedgerOrigin)
      ? input.origin as ActivityLedgerOrigin
      : undefined
    const authority = sanitizeAuthority(input.authority)
    const appVersion = cleanInlineText(input.app_version, MAX_VERSION_CHARS)
    const manifestVersion = cleanInlineText(input.manifest_version, MAX_VERSION_CHARS)
    const eventSpecVersion = sanitizeNonNegativeInt(input.event_spec_version)
    const explicitPolicyEpoch = sanitizeNonNegativeInt(input.policy_epoch)
    const effectivePolicyEpoch = explicitPolicyEpoch !== undefined
      ? explicitPolicyEpoch
      : (this.policy.policy_epoch > 0 ? this.policy.policy_epoch : undefined)
    const actionStreamRef = sanitizeActionStreamRef(input.action_stream_ref)
    const metricAgg = sanitizeMetricAgg(input.metric_agg)

    const explicitLocalDedupeKey = cleanInlineText(options.localDedupeKey, MAX_DEDUPE_KEY_CHARS)
    const clientDedupeKey = explicitLocalDedupeKey !== ''
      ? explicitLocalDedupeKey
      : dedupeKey !== ''
        ? dedupeKey
        : `${input.domain}:${kind}:${targetId}:${sessionId}:${activityId}`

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
      ...(schemaVersion === undefined ? {} : { schema_version: schemaVersion }),
      ...(moduleName === '' ? {} : { module: moduleName }),
      ...(activityId === '' ? {} : { activity_id: activityId }),
      ...(parentActivityId === '' ? {} : { parent_activity_id: parentActivityId }),
      ...(operationId === '' ? {} : { operation_id: operationId }),
      ...(sequence === undefined ? {} : { sequence }),
      ...(origin === undefined ? {} : { origin }),
      ...(authority === undefined ? {} : { authority }),
      ...(appVersion === '' ? {} : { app_version: appVersion }),
      ...(manifestVersion === '' ? {} : { manifest_version: manifestVersion }),
      ...(eventSpecVersion === undefined ? {} : { event_spec_version: eventSpecVersion }),
      ...(effectivePolicyEpoch === undefined ? {} : { policy_epoch: effectivePolicyEpoch }),
      ...(actionStreamRef === undefined ? {} : { action_stream_ref: actionStreamRef }),
      ...(metricAgg === undefined ? {} : { metric_agg: metricAgg }),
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

  recordMiniAppActivityAction(input: RecordMiniAppActivityActionInput): boolean {
    if (this.disposed || this.signedOut) return false
    const extensionId = cleanInlineText(input.extensionId, MAX_TARGET_ID_CHARS)
    const activityId = cleanBoundedUtf8Id(input.activityId, MAX_ACTIVITY_ID_CHARS)
    const activityKind = cleanInlineText(input.activityKind, MAX_KIND_CHARS).toLowerCase()
    const kind = cleanInlineText(input.kind, MAX_KIND_CHARS).toLowerCase()
    if (extensionId === '' || activityId === '' || !KIND_RE.test(activityKind) || !KIND_RE.test(kind)) {
      return false
    }
    if (!Number.isSafeInteger(input.seq) || input.seq < 1) {
      return false
    }
    if (!this.isRecordingAllowed('miniapp', extensionId)) {
      return false
    }

    const ownerUserId = typeof input.userId === 'number' && Number.isSafeInteger(input.userId) && input.userId > 0
      ? input.userId
      : undefined
    if (this.activeUserId !== undefined && ownerUserId !== undefined && ownerUserId !== this.activeUserId) {
      return false
    }

    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 0
      ? Math.trunc(input.occurredAt)
      : this.now()
    const targetName = cleanInlineText(input.targetName, MAX_TARGET_NAME_CHARS)
    const actionKey = cleanBoundedUtf8Id(input.actionKey, MAX_ACTION_KEY_CHARS)
    const summary = sanitizePlainText(input.summary, MAX_SUMMARY_CHARS)
    const durationMs = sanitizeDurationMs(input.durationMs)
    const metrics = sanitizeMetrics(input.metrics)
    const tags = sanitizeTags(input.tags)
    const manifestVersion = cleanInlineText(input.manifestVersion, MAX_VERSION_CHARS)
    const eventSpecVersion = sanitizeNonNegativeInt(input.eventSpecVersion)
    const origin = typeof input.origin === 'string' && VALID_ORIGINS.has(input.origin) ? input.origin : 'user'

    const action: ActivityActionItem = {
      seq: input.seq,
      ...(actionKey === '' ? {} : { action_key: actionKey }),
      kind,
      occurred_at: occurredAt,
      ...(durationMs !== undefined && durationMs > 0 ? { duration_ms: durationMs } : {}),
      ...(summary === '' ? {} : { summary }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(tags === undefined ? {} : { tags }),
    }

    const queuedOwnerUserId = ownerUserId ?? this.activeUserId
    let stream = this.openActionStreams.get(activityId)
    if (stream !== undefined) {
      if (stream.ownerUserId !== undefined && queuedOwnerUserId !== undefined && stream.ownerUserId !== queuedOwnerUserId) {
        return false
      }
      if (input.seq <= stream.lastSeq) {
        return false
      }
      const wouldExceedCount = stream.actions.length >= ACTIVITY_LEDGER_MAX_ACTION_CHUNK_ACTIONS
      const policyChanged = stream.policyEpoch !== this.policy.policy_epoch
      const candidateChunkBytes = this.estimateChunkBytes(stream, [...stream.actions, action])
      if (wouldExceedCount || policyChanged || candidateChunkBytes > ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES) {
        this.sealOpenStream(activityId)
        stream = undefined
      }
    }

    if (stream === undefined) {
      const freshStream: OpenActivityActionStream = {
        activityId,
        activityKind,
        domain: 'miniapp',
        targetId: extensionId,
        ...(targetName === '' ? {} : { targetName }),
        origin,
        authority: 'miniapp_reported',
        ...(manifestVersion === '' ? {} : { manifestVersion }),
        ...(eventSpecVersion === undefined ? {} : { eventSpecVersion }),
        policyEpoch: this.policy.policy_epoch,
        ...(queuedOwnerUserId === undefined ? {} : { ownerUserId: queuedOwnerUserId }),
        lastSeq: input.seq,
        actions: [action],
      }
      if (this.estimateChunkBytes(freshStream, freshStream.actions) > ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES) {
        return false
      }
      this.openActionStreams.set(activityId, freshStream)
      stream = freshStream
    } else {
      stream.actions.push(action)
      stream.lastSeq = input.seq
      if (stream.ownerUserId === undefined && queuedOwnerUserId !== undefined) {
        stream.ownerUserId = queuedOwnerUserId
      }
    }

    this.trimActionQueuesToBudget()
    void this.persistActionQueue()
    this.ensureActionFlushInterval()

    if (this.restoring) return true
    if (input.flushImmediately === true) {
      this.sealOpenStream(activityId)
      void this.flushActivityActions(activityId)
    } else if (stream.actions.length >= this.actionFlushThreshold || this.totalOpenActions() >= this.actionFlushThreshold) {
      this.sealOpenStreams()
      void this.flushActionChunksInternal('threshold')
    }
    return true
  }

  recordMiniAppActivitySummary(input: RecordMiniAppActivitySummaryInput): boolean {
    const extensionId = cleanInlineText(input.extensionId, MAX_TARGET_ID_CHARS)
    const activityId = cleanBoundedUtf8Id(input.activityId, MAX_ACTIVITY_ID_CHARS)
    const kind = cleanInlineText(input.kind, MAX_KIND_CHARS).toLowerCase()
    if (extensionId === '' || activityId === '' || !KIND_RE.test(kind)) return false
    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 0
      ? Math.trunc(input.occurredAt)
      : this.now()
    const targetName = cleanInlineText(input.targetName, MAX_TARGET_NAME_CHARS)
    const sessionId = cleanInlineText(input.sessionId, MAX_SESSION_ID_CHARS)
    const launchSource = cleanInlineText(input.launchSource, MAX_LAUNCH_SOURCE_CHARS)
    const explicitDedupeKey = cleanInlineText(input.dedupeKey, MAX_DEDUPE_KEY_CHARS)
    const dedupeKey = explicitDedupeKey || cleanInlineText(`miniapp:${kind}:${extensionId}:${activityId}`, MAX_DEDUPE_KEY_CHARS)
    const enqueued = this.enqueue(
      {
        schema_version: 2,
        module: 'miniapp',
        occurred_at: occurredAt,
        domain: 'miniapp',
        target_id: extensionId,
        ...(targetName === '' ? {} : { target_name: targetName }),
        ...(sessionId === '' ? {} : { session_id: sessionId }),
        ...(launchSource === '' ? {} : { launch_source: launchSource }),
        activity_id: activityId,
        ...(input.parentActivityId === undefined ? {} : { parent_activity_id: input.parentActivityId }),
        ...(input.operationId === undefined ? {} : { operation_id: input.operationId }),
        kind,
        summary: input.summary || `${targetName || extensionId} · ${kind}`,
        ...(input.durationMs === undefined ? {} : { duration_ms: input.durationMs }),
        ...(input.metrics === undefined ? {} : { metrics: input.metrics }),
        ...(input.metricAgg === undefined ? {} : { metric_agg: input.metricAgg }),
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        origin: input.origin ?? 'user',
        authority: 'miniapp_reported',
        ...(input.manifestVersion === undefined ? {} : { manifest_version: input.manifestVersion }),
        ...(input.eventSpecVersion === undefined ? {} : { event_spec_version: input.eventSpecVersion }),
        policy_epoch: this.policy.policy_epoch,
        ...(input.actionStreamRef === undefined ? {} : { action_stream_ref: input.actionStreamRef }),
        dedupe_key: dedupeKey,
      },
      {
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        ...(input.flushImmediately === true ? { flushImmediately: true } : {}),
        localDedupeKey: dedupeKey,
      },
    )
    if (enqueued && input.flushImmediately === true) {
      void this.flushActivityActions(activityId)
    }
    return enqueued
  }

  /**
   * Records a standalone MiniApp semantic event (`mp.activity.emit` with `activity_id` omitted)
   * directly into `user_activity_events` so discrete tool actions flow through one real-time path
   * for both timeline and daily rollups (aligned with iOS `recordMiniAppStandaloneEvent`).
   */
  recordMiniAppStandaloneEvent(input: RecordMiniAppStandaloneEventInput): boolean {
    const extensionId = cleanInlineText(input.extensionId, MAX_TARGET_ID_CHARS)
    const kind = cleanInlineText(input.kind, MAX_KIND_CHARS).toLowerCase()
    if (extensionId === '' || !KIND_RE.test(kind)) return false
    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 0
      ? Math.trunc(input.occurredAt)
      : this.now()
    const targetName = cleanInlineText(input.targetName, MAX_TARGET_NAME_CHARS)
    const sessionId = cleanInlineText(input.sessionId, MAX_SESSION_ID_CHARS)
    const launchSource = cleanInlineText(input.launchSource, MAX_LAUNCH_SOURCE_CHARS)
    const actionKey = cleanBoundedUtf8Id(input.actionKey, MAX_OPERATION_ID_CHARS)
    const explicitDedupeKey = cleanInlineText(input.dedupeKey, MAX_DEDUPE_KEY_CHARS)
    const dedupeKey = explicitDedupeKey || (actionKey !== '' ? cleanInlineText(`miniapp:emit:${extensionId}:${actionKey}`, MAX_DEDUPE_KEY_CHARS) : '')
    const eventId = this.idGenerator()
    // When no explicit dedupe/action key is provided, keep each discrete click distinct so
    // consecutive tool actions within 30s (e.g. switching ranges) are never dropped locally.
    const localDedupeKey = dedupeKey !== ''
      ? dedupeKey
      : cleanInlineText(`miniapp:emit:${extensionId}:${eventId}`, MAX_DEDUPE_KEY_CHARS)
    return this.enqueue(
      {
        event_id: eventId,
        schema_version: 2,
        module: 'miniapp',
        occurred_at: occurredAt,
        domain: 'miniapp',
        target_id: extensionId,
        ...(targetName === '' ? {} : { target_name: targetName }),
        ...(sessionId === '' ? {} : { session_id: sessionId }),
        ...(launchSource === '' ? {} : { launch_source: launchSource }),
        ...(actionKey === '' ? {} : { operation_id: actionKey }),
        kind,
        summary: input.summary || `${targetName || extensionId} · ${kind}`,
        ...(input.durationMs === undefined ? {} : { duration_ms: input.durationMs }),
        ...(input.metrics === undefined ? {} : { metrics: input.metrics }),
        ...(input.metricAgg === undefined ? {} : { metric_agg: input.metricAgg }),
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        origin: input.origin ?? 'user',
        authority: 'miniapp_reported',
        ...(input.manifestVersion === undefined ? {} : { manifest_version: input.manifestVersion }),
        ...(input.eventSpecVersion === undefined ? {} : { event_spec_version: input.eventSpecVersion }),
        policy_epoch: this.policy.policy_epoch,
        ...(dedupeKey === '' ? {} : { dedupe_key: dedupeKey }),
      },
      {
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        flushImmediately: input.flushImmediately !== false,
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
    const eventsResult = await this.flushInternal('explicit', signal)
    if (this.pendingActionCount() > 0 && !this.disposed && signal?.aborted !== true) {
      await this.flushActivityActions(undefined, signal)
    }
    return eventsResult
  }

  async flushActivityActions(activityId?: string, signal?: AbortSignal): Promise<ActivityLedgerFlushResult> {
    await this.storageReady
    if (activityId !== undefined && activityId.trim() !== '') {
      this.sealOpenStream(activityId.trim())
    } else {
      this.sealOpenStreams()
    }
    return await this.flushActionChunksInternal('explicit', signal)
  }

  /**
   * Discards any unsealed local action buffer for an in-flight activity without sealing or transmitting it
   * (e.g. immediately when a user revokes `activity:write` mid-session).
   */
  discardOpenActivityActions(activityId: string): number {
    const cleanId = activityId.trim()
    if (cleanId === '') return 0
    const stream = this.openActionStreams.get(cleanId)
    if (!stream) return 0
    const dropped = stream.actions.length
    this.openActionStreams.delete(cleanId)
    this.stopActionTimersIfIdle()
    void this.persistActionQueue()
    return dropped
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
        const response = await this.runtime.authenticatedMemoryCorePost<ActivityLedgerBatchResponse>(
          ACTIVITY_LEDGER_BATCH_PATH,
          { events: eligibleItems.map(item => item.event) },
          session,
          signal,
          true,
        )
        const rejectedDetails = Array.isArray(response?.rejected_details) ? response.rejected_details : []
        const rejectedCount = rejectedDetails.length > 0
          ? Math.min(eligibleItems.length, rejectedDetails.length)
          : Math.min(eligibleItems.length, sanitizeNonNegativeInt(response?.rejected) ?? 0)
        totalDropped += rejectedCount
        totalSent += Math.max(0, eligibleItems.length - rejectedCount)
        if (this.epoch === startEpoch) {
          this.removeBatch(batchItems)
          this.consecutiveFailures = 0
          this.nextRetryAtMs = 0
          this.clearRetryTimer()
          this.handlePolicySignalsFromResponse(response?.policy_epoch, rejectedDetails)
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

  private async flushActionChunksInternal(
    trigger: 'explicit' | 'threshold' | 'interval' | 'backoff',
    signal?: AbortSignal,
  ): Promise<ActivityLedgerFlushResult> {
    await this.storageReady
    if (this.disposed) {
      return { ok: true, sent: 0, dropped: 0, remaining: 0, retryScheduled: false }
    }

    if (trigger === 'interval') {
      this.sealOpenStreams()
    }

    if (this.inFlightActionFlush !== undefined) {
      const first = await this.inFlightActionFlush
      if (trigger !== 'explicit' || this.sealedActionChunks.length === 0 || this.disposed || signal?.aborted === true) {
        return first
      }
      if (!first.ok && first.retryScheduled) {
        return first
      }
    }

    if (this.sealedActionChunks.length === 0) {
      this.stopActionTimersIfIdle()
      return { ok: true, sent: 0, dropped: 0, remaining: this.pendingActionCount(), retryScheduled: false }
    }

    if (trigger !== 'explicit' && this.actionNextRetryAtMs > this.now()) {
      return {
        ok: false,
        sent: 0,
        dropped: 0,
        remaining: this.pendingActionCount(),
        retryScheduled: true,
      }
    }

    const run = this.executeActionChunkFlushLoop(signal)
    this.inFlightActionFlush = run
    try {
      return await run
    } finally {
      if (this.inFlightActionFlush === run) {
        this.inFlightActionFlush = undefined
      }
    }
  }

  private async executeActionChunkFlushLoop(signal?: AbortSignal): Promise<ActivityLedgerFlushResult> {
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
        const dropped = this.pendingActionCount()
        if (disposition.clearQueue) {
          this.activeUserId = undefined
          this.signedOut = true
          this.clear()
        }
        return { ok: false, sent: 0, dropped, remaining: this.pendingActionCount(), retryScheduled: false }
      }
      this.scheduleActionRetryBackoff(disposition.retryAfterMs)
      return { ok: false, sent: 0, dropped: 0, remaining: this.pendingActionCount(), retryScheduled: true }
    }

    const isAborted = (): boolean => signal?.aborted === true

    if (this.disposed || this.epoch !== startEpoch || isAborted()) {
      return { ok: false, sent: 0, dropped: 0, remaining: this.pendingActionCount(), retryScheduled: false }
    }

    if (session === undefined) {
      const dropped = this.pendingActionCount()
      this.activeUserId = undefined
      this.signedOut = true
      this.clear()
      return { ok: false, sent: 0, dropped, remaining: 0, retryScheduled: false }
    }

    if (this.activeUserId !== undefined && this.activeUserId !== session.userId) {
      const dropped = this.pendingActionCount()
      this.clear()
      this.activeUserId = session.userId
      this.signedOut = false
      return { ok: false, sent: 0, dropped, remaining: 0, retryScheduled: false }
    }
    this.activeUserId = session.userId
    this.signedOut = false

    const prunedStale = this.pruneActionQueuesForUser(session.userId)
    totalDropped += prunedStale
    if (this.sealedActionChunks.length === 0) {
      this.stopActionTimersIfIdle()
      return { ok: prunedStale === 0, sent: 0, dropped: totalDropped, remaining: this.pendingActionCount(), retryScheduled: false }
    }

    let maxChunksForAttempt = ACTIVITY_LEDGER_MAX_CHUNKS_PER_BATCH
    while (this.sealedActionChunks.length > 0 && !this.disposed && this.epoch === startEpoch && !isAborted()) {
      // Keep in-flight chunks sealed and durable with immutable chunk_id & content_hash until server ACK.
      const batchItems = this.sliceActionChunkBatch(maxChunksForAttempt, ACTIVITY_LEDGER_MAX_ACTION_REQUEST_BYTES)
      if (batchItems.length === 0) break
      const eligibleItems: QueuedActivityActionChunk[] = []
      const staleItems: QueuedActivityActionChunk[] = []
      for (const item of batchItems) {
        if (item.ownerUserId !== undefined && item.ownerUserId !== session.userId) {
          totalDropped += item.chunk.actions.length
          staleItems.push(item)
          continue
        }
        eligibleItems.push(item)
      }
      if (staleItems.length > 0) {
        this.removeActionChunkBatch(staleItems)
      }
      if (eligibleItems.length === 0) {
        continue
      }

      try {
        await this.persistActionQueue()
        if (this.disposed || this.epoch !== startEpoch || isAborted()) break
        const response = await this.runtime.authenticatedMemoryCorePost<ActivityActionChunksResponse>(
          ACTIVITY_LEDGER_ACTION_CHUNKS_PATH,
          { chunks: eligibleItems.map(item => item.chunk) },
          session,
          signal,
          true,
        )
        const rejectedDetails = Array.isArray(response?.rejected_details) ? response.rejected_details : []
        const rejectedChunkIds = new Set<string>()
        const rejectedIndices = new Set<number>()
        const staleFencedActivities = new Map<string, number>()
        for (const detail of rejectedDetails) {
          if (typeof detail?.chunk_id === 'string' && detail.chunk_id.trim() !== '') {
            rejectedChunkIds.add(detail.chunk_id.trim())
          }
          if (typeof detail?.index === 'number' && Number.isInteger(detail.index) && detail.index >= 0) {
            rejectedIndices.add(detail.index)
          }
          if (detail?.reason === 'stale_deleted_fence') {
            const matchedChunk = eligibleItems.find((item, idx) =>
              (typeof detail.chunk_id === 'string' && item.chunk.chunk_id === detail.chunk_id)
              || (typeof detail.index === 'number' && idx === detail.index),
            )?.chunk
            const fencedActivityId = (typeof detail.activity_id === 'string' && detail.activity_id.trim() !== '')
              ? detail.activity_id.trim()
              : matchedChunk?.activity_id
            if (fencedActivityId) {
              const prevEpoch = staleFencedActivities.get(fencedActivityId) ?? -1
              const chunkEpoch = matchedChunk?.policy_epoch ?? this.policy.policy_epoch
              staleFencedActivities.set(fencedActivityId, Math.max(prevEpoch, chunkEpoch))
            }
          }
        }

        let batchSentActions = 0
        let batchDroppedActions = 0
        for (let idx = 0; idx < eligibleItems.length; idx += 1) {
          const item = eligibleItems[idx]!
          const isRejected = rejectedChunkIds.has(item.chunk.chunk_id) || rejectedIndices.has(idx)
          if (isRejected) {
            batchDroppedActions += item.chunk.actions.length
          } else {
            batchSentActions += item.chunk.actions.length
          }
        }
        if (rejectedDetails.length === 0 && (sanitizeNonNegativeInt(response?.rejected_chunks) ?? 0) >= eligibleItems.length) {
          batchDroppedActions = eligibleItems.reduce((sum, item) => sum + item.chunk.actions.length, 0)
          batchSentActions = 0
        }

        totalSent += batchSentActions
        totalDropped += batchDroppedActions

        if (this.epoch === startEpoch) {
          this.removeActionChunkBatch(eligibleItems)
          maxChunksForAttempt = ACTIVITY_LEDGER_MAX_CHUNKS_PER_BATCH
          for (const [fencedActivityId, maxEpoch] of staleFencedActivities) {
            totalDropped += this.dropStaleFencedActivityChunks(fencedActivityId, maxEpoch)
          }
          this.actionConsecutiveFailures = 0
          this.actionNextRetryAtMs = 0
          this.clearActionRetryTimer()
          this.handlePolicySignalsFromResponse(response?.policy_epoch, rejectedDetails)
        }
      } catch (error) {
        const disposition = classifyFlushError(error)
        if (disposition.action === 'retry') {
          hadFailure = true
          if (!this.disposed && this.epoch === startEpoch) {
            this.scheduleActionRetryBackoff(disposition.retryAfterMs)
            retryScheduled = true
          }
          break
        }
        if (disposition.clearQueue) {
          hadFailure = true
          totalDropped += eligibleItems.reduce((sum, item) => sum + item.chunk.actions.length, 0)
          if (this.epoch === startEpoch) {
            this.removeActionChunkBatch(eligibleItems)
            totalDropped += this.pendingActionCount()
            this.activeUserId = undefined
            this.signedOut = true
            this.clear()
          }
          break
        }
        // Non-auth 4xx / body-too-large on a multi-chunk batch: split in half and retry
        // while preserving original immutable chunk_id & content_hash instead of dropping all chunks.
        if (eligibleItems.length > 1 && this.epoch === startEpoch) {
          maxChunksForAttempt = Math.max(1, Math.floor(eligibleItems.length / 2))
          continue
        }
        // Single-chunk 4xx / invalid chunk: drop rejected chunk cleanly without retry loop.
        hadFailure = true
        totalDropped += eligibleItems.reduce((sum, item) => sum + item.chunk.actions.length, 0)
        if (this.epoch === startEpoch) this.removeActionChunkBatch(eligibleItems)
        maxChunksForAttempt = ACTIVITY_LEDGER_MAX_CHUNKS_PER_BATCH
      }
    }

    this.stopActionTimersIfIdle()
    await this.persistActionQueue()
    return {
      ok: !hadFailure,
      sent: totalSent,
      dropped: totalDropped,
      remaining: this.pendingActionCount(),
      retryScheduled,
    }
  }

  private handlePolicySignalsFromResponse(
    serverPolicyEpoch: unknown,
    rejectedDetails: readonly ActivityLedgerRejectedDetail[],
  ): void {
    const epochNum = sanitizeNonNegativeInt(serverPolicyEpoch)
    if (epochNum !== undefined && epochNum > this.policy.policy_epoch) {
      this.policy = { ...this.policy, policy_epoch: epochNum }
    }
    const needsSync = rejectedDetails.some(d =>
      d?.reason === 'stale_deleted_fence'
      || d?.reason === 'policy_paused'
      || d?.reason === 'policy_disabled',
    )
    if (needsSync && !this.disposed && !this.signedOut) {
      void this.syncPolicy({ force: true })
    }
  }

  private dropStaleFencedActivityChunks(activityId: string, maxEpoch: number): number {
    let dropped = 0
    for (let i = this.sealedActionChunks.length - 1; i >= 0; i -= 1) {
      const item = this.sealedActionChunks[i]!
      if (item.chunk.activity_id === activityId && item.chunk.policy_epoch <= maxEpoch) {
        dropped += item.chunk.actions.length
        this.sealedActionChunks.splice(i, 1)
      }
    }
    const openStream = this.openActionStreams.get(activityId)
    if (openStream && openStream.policyEpoch <= maxEpoch) {
      dropped += openStream.actions.length
      this.openActionStreams.delete(activityId)
    }
    return dropped
  }

  private sliceActionChunkBatch(maxCount: number, maxBodyBytes: number): QueuedActivityActionChunk[] {
    const limit = Math.max(1, Math.min(ACTIVITY_LEDGER_MAX_CHUNKS_PER_BATCH, Math.trunc(maxCount)))
    const batch: QueuedActivityActionChunk[] = []
    // Exact UTF-8 wrapper overhead of `{"chunks":[...]}` is 13 bytes plus 1 comma per additional chunk.
    let bodyBytes = 13
    for (let i = 0; i < this.sealedActionChunks.length && batch.length < limit; i += 1) {
      const item = this.sealedActionChunks[i]!
      const itemBytes = item.byteSize > 0
        ? item.byteSize
        : Buffer.byteLength(JSON.stringify(item.chunk), 'utf8')
      const nextBytes = bodyBytes + (batch.length > 0 ? 1 : 0) + itemBytes
      if (batch.length > 0 && nextBytes > maxBodyBytes) {
        break
      }
      batch.push(item)
      bodyBytes = nextBytes
    }
    return batch
  }

  private resetPolicy(): void {
    this.policy = defaultPolicy()
    this.policySyncedAtMs = 0
    this.lastPolicyRefreshAttemptMs = undefined
    this.lastPolicyRefreshAttemptUserId = undefined
    this.policySyncSeq += 1
    this.policyUserId = undefined
  }

  private totalOpenActions(): number {
    let total = 0
    for (const stream of this.openActionStreams.values()) total += stream.actions.length
    return total
  }

  private estimateChunkBytes(stream: OpenActivityActionStream, actions: readonly ActivityActionItem[]): number {
    const sample: ActivityActionChunk = {
      chunk_id: 'chk_00000000-0000-0000-0000-000000000000',
      activity_id: stream.activityId,
      activity_kind: stream.activityKind,
      domain: stream.domain,
      target_id: stream.targetId,
      ...(stream.targetName === undefined ? {} : { target_name: stream.targetName }),
      platform: 'dsh',
      origin: stream.origin,
      authority: stream.authority,
      ...(stream.manifestVersion === undefined ? {} : { manifest_version: stream.manifestVersion }),
      ...(stream.eventSpecVersion === undefined ? {} : { event_spec_version: stream.eventSpecVersion }),
      policy_epoch: stream.policyEpoch,
      content_hash: '0'.repeat(64),
      actions: actions as ActivityActionItem[],
    }
    return goCompatibleJsonByteLength(sample)
  }

  private sealOpenStream(activityId: string): void {
    const stream = this.openActionStreams.get(activityId)
    if (!stream) return
    this.openActionStreams.delete(activityId)
    if (stream.actions.length === 0) return
    const chunk: ActivityActionChunk = {
      chunk_id: `chk_${this.idGenerator()}`,
      activity_id: stream.activityId,
      activity_kind: stream.activityKind,
      domain: stream.domain,
      target_id: stream.targetId,
      ...(stream.targetName === undefined ? {} : { target_name: stream.targetName }),
      platform: 'dsh',
      origin: stream.origin,
      authority: stream.authority,
      ...(stream.manifestVersion === undefined ? {} : { manifest_version: stream.manifestVersion }),
      ...(stream.eventSpecVersion === undefined ? {} : { event_spec_version: stream.eventSpecVersion }),
      policy_epoch: stream.policyEpoch,
      content_hash: computeActionChunkContentHash(stream.actions),
      actions: stream.actions,
    }
    const byteSize = Buffer.byteLength(JSON.stringify(chunk), 'utf8')
    this.sealedActionChunks.push({
      chunk,
      ...(stream.ownerUserId === undefined ? {} : { ownerUserId: stream.ownerUserId }),
      byteSize,
    })
    this.trimActionQueuesToBudget()
  }

  private sealOpenStreams(): void {
    for (const activityId of [...this.openActionStreams.keys()]) {
      this.sealOpenStream(activityId)
    }
  }

  private estimateTotalActionQueueBytes(): number {
    let bytes = 64
    for (const item of this.sealedActionChunks) bytes += item.byteSize + 32
    for (const stream of this.openActionStreams.values()) {
      bytes += this.estimateChunkBytes(stream, stream.actions) + 32
    }
    return bytes
  }

  private trimActionQueuesToBudget(): void {
    while (
      this.pendingActionCount() > this.maxBufferedActions
      || this.estimateTotalActionQueueBytes() > this.maxActionQueueBytes
    ) {
      if (this.sealedActionChunks.length > 0) {
        this.sealedActionChunks.shift()
        continue
      }
      const oldestEntry = this.openActionStreams.entries().next().value
      if (!oldestEntry) break
      const [oldestId, oldestStream] = oldestEntry
      if (oldestStream.actions.length > 1) {
        oldestStream.actions.shift()
      } else {
        this.openActionStreams.delete(oldestId)
      }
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
    this.pruneActionQueuesForUser(session.userId)
    void this.persistQueue()
    void this.persistActionQueue()
    if (this.queue.length > 0 || this.pendingActionCount() > 0) {
      this.maybeRefreshPolicyInBackground()
    }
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

  private pruneActionQueuesForUser(userId: number): number {
    let dropped = 0
    let writeIdx = 0
    for (let readIdx = 0; readIdx < this.sealedActionChunks.length; readIdx += 1) {
      const item = this.sealedActionChunks[readIdx]!
      if (item.ownerUserId !== undefined && item.ownerUserId !== userId) {
        dropped += item.chunk.actions.length
        continue
      }
      item.ownerUserId = userId
      this.sealedActionChunks[writeIdx] = item
      writeIdx += 1
    }
    this.sealedActionChunks.length = writeIdx
    for (const [activityId, stream] of [...this.openActionStreams.entries()]) {
      if (stream.ownerUserId !== undefined && stream.ownerUserId !== userId) {
        dropped += stream.actions.length
        this.openActionStreams.delete(activityId)
      } else {
        stream.ownerUserId = userId
      }
    }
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

  private removeActionChunkBatch(batch: readonly QueuedActivityActionChunk[]): void {
    const acknowledged = new Set(batch)
    for (let i = this.sealedActionChunks.length - 1; i >= 0; i -= 1) {
      if (acknowledged.has(this.sealedActionChunks[i]!)) this.sealedActionChunks.splice(i, 1)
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

  private async restoreActionChunks(): Promise<void> {
    const startEpoch = this.epoch
    try {
      const file = await open(this.actionChunksFilePath!, 'r')
      let raw: unknown
      try {
        if ((await file.stat()).size > this.maxActionQueueBytes + 64 * 1024) return
        raw = JSON.parse(await file.readFile('utf8'))
      } finally { await file.close() }
      const saved = raw as { version?: unknown; userId?: unknown; chunks?: unknown; openStreams?: unknown }
      const session = await this.resolveSession()
      if (this.disposed || this.epoch !== startEpoch) return
      if (!saved || saved.version !== 1 || !session || saved.userId !== session.userId) return
      this.activeUserId = session.userId

      const restoredChunks: QueuedActivityActionChunk[] = []
      if (Array.isArray(saved.chunks)) {
        for (const rawEntry of saved.chunks) {
          const entry = rawEntry as Partial<QueuedActivityActionChunk> | null
          const chunk = entry?.chunk
          if (
            !chunk
            || entry?.ownerUserId !== session.userId
            || typeof chunk.chunk_id !== 'string' || chunk.chunk_id === ''
            || typeof chunk.activity_id !== 'string' || chunk.activity_id === ''
            || typeof chunk.activity_kind !== 'string' || !KIND_RE.test(chunk.activity_kind)
            || !VALID_DOMAINS.has(chunk.domain)
            || typeof chunk.target_id !== 'string' || chunk.target_id === ''
            || chunk.platform !== 'dsh'
            || typeof chunk.content_hash !== 'string' || !SHA256_HEX_RE.test(chunk.content_hash)
            || !Array.isArray(chunk.actions) || chunk.actions.length === 0
            || chunk.actions.length > ACTIVITY_LEDGER_MAX_ACTION_CHUNK_ACTIONS
          ) {
            continue
          }
          if (computeActionChunkContentHash(chunk.actions) !== chunk.content_hash) continue
          const byteSize = Buffer.byteLength(JSON.stringify(chunk), 'utf8')
          if (byteSize > ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES) continue
          restoredChunks.push({
            chunk,
            ownerUserId: session.userId,
            byteSize,
          })
        }
      }

      if (Array.isArray(saved.openStreams)) {
        for (const rawStream of saved.openStreams) {
          const s = rawStream as Partial<OpenActivityActionStream> | null
          if (
            !s
            || s.ownerUserId !== session.userId
            || typeof s.activityId !== 'string' || s.activityId === ''
            || typeof s.activityKind !== 'string' || !KIND_RE.test(s.activityKind)
            || !s.domain || !VALID_DOMAINS.has(s.domain)
            || typeof s.targetId !== 'string' || s.targetId === ''
            || !Array.isArray(s.actions) || s.actions.length === 0
            || s.actions.length > ACTIVITY_LEDGER_MAX_ACTION_CHUNK_ACTIONS
          ) {
            continue
          }
          const chunk: ActivityActionChunk = {
            chunk_id: `chk_${this.idGenerator()}`,
            activity_id: s.activityId,
            activity_kind: s.activityKind,
            domain: s.domain,
            target_id: s.targetId,
            ...(typeof s.targetName === 'string' && s.targetName !== '' ? { target_name: s.targetName } : {}),
            platform: 'dsh',
            origin: typeof s.origin === 'string' && VALID_ORIGINS.has(s.origin) ? s.origin : 'user',
            authority: sanitizeAuthority(s.authority) ?? 'miniapp_reported',
            ...(typeof s.manifestVersion === 'string' && s.manifestVersion !== '' ? { manifest_version: s.manifestVersion } : {}),
            ...(typeof s.eventSpecVersion === 'number' && Number.isInteger(s.eventSpecVersion) && s.eventSpecVersion >= 0
              ? { event_spec_version: s.eventSpecVersion }
              : {}),
            policy_epoch: sanitizeNonNegativeInt(s.policyEpoch) ?? 0,
            content_hash: computeActionChunkContentHash(s.actions),
            actions: s.actions,
          }
          const byteSize = Buffer.byteLength(JSON.stringify(chunk), 'utf8')
          if (byteSize > ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES) continue
          restoredChunks.push({ chunk, ownerUserId: session.userId, byteSize })
        }
      }

      if (restoredChunks.length > 0) {
        const existingIds = new Set(this.sealedActionChunks.map(c => c.chunk.chunk_id))
        const newlySealed = this.sealedActionChunks.splice(0)
        this.sealedActionChunks.push(
          ...restoredChunks.filter(c => !existingIds.has(c.chunk.chunk_id)),
          ...newlySealed,
        )
        this.trimActionQueuesToBudget()
      }
    } catch {
      // Missing/corrupt local state or temporarily unavailable session never blocks UI.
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

  private persistActionQueue(): Promise<void> {
    if (this.actionChunksFilePath === undefined || this.restoring) return Promise.resolve()
    const path = this.actionChunksFilePath
    const write = this.actionPersistenceTail.then(async () => {
      await this.storageReady
      const userId = this.activeUserId
      const chunks = this.sealedActionChunks.filter(item => userId !== undefined && item.ownerUserId === userId)
      const openStreams = [...this.openActionStreams.values()].filter(
        stream => userId !== undefined && stream.ownerUserId === userId && stream.actions.length > 0,
      )
      const data = JSON.stringify({ version: 1, userId, chunks, openStreams })
      if (data === this.lastPersistedActionData) return
      const directory = dirname(path)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await securePrivateDirectory(directory)
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, data, { mode: 0o600, flag: 'wx' })
        await securePrivateFile(temporary)
        await rename(temporary, path)
        this.lastPersistedActionData = data
      } finally { await unlink(temporary).catch(() => {}) }
    })
    this.actionPersistenceTail = write.catch(() => {})
    return this.actionPersistenceTail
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

  private scheduleActionRetryBackoff(retryAfterMs?: number): void {
    this.actionConsecutiveFailures += 1
    const exponential = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * (2 ** Math.min(this.actionConsecutiveFailures - 1, 10)),
    )
    const delayMs = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > exponential
      ? Math.min(this.maxBackoffMs, Math.round(retryAfterMs))
      : exponential
    this.actionNextRetryAtMs = this.now() + delayMs
    this.clearActionRetryTimer()
    this.actionRetryTimer = setTimeout(() => {
      this.actionRetryTimer = undefined
      if (!this.disposed && this.sealedActionChunks.length > 0) {
        void this.flushActionChunksInternal('backoff')
      }
    }, delayMs)
    this.actionRetryTimer.unref?.()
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

  private ensureActionFlushInterval(): void {
    if (this.actionFlushIntervalTimer !== undefined || this.disposed) return
    this.actionFlushIntervalTimer = setInterval(() => {
      if (this.disposed || this.pendingActionCount() === 0) {
        this.stopActionTimersIfIdle()
        return
      }
      void this.flushActionChunksInternal('interval')
    }, this.actionFlushIntervalMs)
    this.actionFlushIntervalTimer.unref?.()
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private clearActionRetryTimer(): void {
    if (this.actionRetryTimer !== undefined) {
      clearTimeout(this.actionRetryTimer)
      this.actionRetryTimer = undefined
    }
  }

  private stopTimers(): void {
    if (this.flushIntervalTimer !== undefined) {
      clearInterval(this.flushIntervalTimer)
      this.flushIntervalTimer = undefined
    }
    this.clearRetryTimer()
  }

  private stopActionTimers(): void {
    if (this.actionFlushIntervalTimer !== undefined) {
      clearInterval(this.actionFlushIntervalTimer)
      this.actionFlushIntervalTimer = undefined
    }
    this.clearActionRetryTimer()
  }

  private stopTimersIfIdle(): void {
    if (this.queue.length === 0) {
      this.stopTimers()
    }
  }

  private stopActionTimersIfIdle(): void {
    if (this.pendingActionCount() === 0) {
      this.stopActionTimers()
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
