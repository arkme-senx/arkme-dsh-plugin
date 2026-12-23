import { createHash } from 'node:crypto'
import { ArkmePluginError } from './services/service-error.js'
import type { ArkmeEnvironment } from './types.js'

export const RECORD_MANIFEST_IMPORT_CONTRACT_VERSION = 1 as const
export const RECORD_MANIFEST_IMPORT_MAX_ITEMS = 5_000
export const RECORD_MANIFEST_IMPORT_MAX_LINE_BYTES = 128 * 1024
export const RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES = 32 * 1024 * 1024
export const RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES = 16 * 1024 * 1024
export const RECORD_MANIFEST_IMPORT_MAX_ATTACHMENTS = 9
export const RECORD_MANIFEST_IMPORT_MAX_TITLE_LENGTH = 200
export const RECORD_MANIFEST_IMPORT_MAX_BATCH_ID_LENGTH = 128
export const RECORD_MANIFEST_IMPORT_MAX_ITEM_KEY_LENGTH = 128
export const RECORD_MANIFEST_IMPORT_MAX_CONCURRENT_WRITES = 4
export const RECORD_MANIFEST_IMPORT_MAX_CONCURRENT_UPLOADS = 3
export const RECORD_MANIFEST_IMPORT_PLAN_TTL_MS = 10 * 60_000
export const RECORD_MANIFEST_IMPORT_MAX_ERROR_SAMPLES = 10
export const RECORD_MANIFEST_IMPORT_FUTURE_SKEW_MS = 5 * 60_000

const IMPORT_BATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const ISO_TIMESTAMP_WITH_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/u

export interface RecordManifestImportCapabilities {
  version: 1
  maxItems: number
  maxLineBytes: number
  maxManifestBytes: number
  maxHttpRequestBytes: number
  maxAttachmentsPerItem: number
  /** Whether HTTP/SDK manifest prepare accepts attachments (currently false; use DSH workspace tool). */
  supportsAttachments: boolean
  /** Whether DSH Agent workspace manifest tool supports local media attachments. */
  supportsWorkspaceAttachments?: boolean
}

export interface RecordManifestImportItemInput {
  item_key: string
  title?: string
  text?: string
  text_format?: 'plain' | 'markdown'
  send_at?: number | string
  target_source_ref?: string
  attachments?: string[]
}

export interface RecordManifestNormalizedItem {
  lineNumber: number
  itemKey: string
  title: string
  textContent: string
  textFormat: 'plain' | 'markdown'
  sendAtMillis: number
  targetSourceRef?: string
  attachments: readonly string[]
}

export interface RecordManifestImportTargetSummary {
  kind: 'default' | 'topic'
  displayName: string
  itemCount: number
  sourceRef?: string
}

export interface RecordManifestImportErrorSample {
  line?: number
  itemKey?: string
  code: string
}

export interface RecordManifestResolvedAttachment {
  relativePath: string
  fileName: string
  mimeType: string
  size: number
  sha256: string
  fileKind: 1 | 2 | 3 | 4
}

export interface RecordManifestAttachmentInspectLimits {
  maxUploadBytes: number
  maxImageBytes: number
}

export interface RecordManifestAttachmentSource {
  inspect(
    relativePath: string,
    signal?: AbortSignal,
    limits?: RecordManifestAttachmentInspectLimits,
  ): Promise<RecordManifestResolvedAttachment>
  withVerifiedUploadFile<T>(
    attachment: RecordManifestResolvedAttachment,
    run: (filePath: string) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>
}

export interface RecordManifestImportPreparedPlan {
  contractVersion: 1
  planRef: string
  importBatchId: string
  expectedUserId: number
  expectedAccountScope: string
  manifestSha256: string
  manifestBytes: number
  manifestLabel: string
  expiresAtMillis: number
  ready: boolean
  totalItems: number
  pendingImportCount: number
  alreadySyncedCount: number
  uncertainCount: number
  conflictCount: number
  invalidCount: number
  markdownItemCount: number
  attachmentRefCount?: number
  uniqueAttachmentCount?: number
  uniqueAttachmentBytes?: number
  pendingUploadBytes?: number
  targets: RecordManifestImportTargetSummary[]
  errorCodeCounts: Record<string, number>
  errorSamples: RecordManifestImportErrorSample[]
}

export type RecordManifestBatchStatus =
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'cancelled'
  | 'stopped_account_changed'
  | 'stopped_auth_required'

export type RecordManifestStopReason =
  | 'cancelled'
  | 'account_changed'
  | 'authentication_required'
  | 'manifest_tampered'

export interface RecordManifestImportCounts {
  synced: number
  alreadySynced: number
  failed: number
  conflict: number
  uncertain: number
  pending: number
  cancelled: number
}

export interface RecordManifestImportRunResult {
  contractVersion: 1
  importBatchId: string
  manifestSha256: string
  status: RecordManifestBatchStatus
  totalItems: number
  counts: RecordManifestImportCounts
  errorCodeCounts: Record<string, number>
  errorSamples: RecordManifestImportErrorSample[]
  stopped?: RecordManifestStopReason
}

export interface RecordManifestImportStatus {
  contractVersion: 1
  importBatchId: string
  found: boolean
  active: boolean
  status?: RecordManifestBatchStatus
  manifestSha256?: string
  totalItems?: number
  updatedAtMillis?: number
  counts?: RecordManifestImportCounts
  errorCodeCounts?: Record<string, number>
  errorSamples?: RecordManifestImportErrorSample[]
}

export interface RecordManifestImportCancelResult {
  contractVersion: 1
  importBatchId: string
  found: boolean
  cancelledActiveRun: boolean
  status?: RecordManifestBatchStatus
  counts?: RecordManifestImportCounts
}

export interface RecordManifestPrepareStreamInput {
  importBatchId: string
  stream: AsyncIterable<Uint8Array>
  expectedBytes?: number
  manifestLabel: string
  defaultTargetSourceRef?: string
  expectedAccountScope?: string
  attachmentSource?: RecordManifestAttachmentSource
  verifySourceAfterRead?: (signal?: AbortSignal) => Promise<void>
  signal?: AbortSignal
}

export interface RecordManifestPrepareTextInput {
  importBatchId: string
  manifestJsonl?: string
  items?: readonly RecordManifestImportItemInput[]
  manifestLabel?: string
  defaultTargetSourceRef?: string
  expectedAccountScope?: string
}

export interface RecordManifestRunSdkInput {
  planRef: string
  expectedAccountScope: string
  confirmed: true
}

export interface RecordManifestImportPort {
  recordManifestImportCapabilities(): RecordManifestImportCapabilities | undefined
  prepareRecordManifestImportFromStream(input: RecordManifestPrepareStreamInput): Promise<RecordManifestImportPreparedPlan>
  runPreparedRecordManifestImport(input: {
    planRef: string
    expectedUserId: number
    attachmentSource?: RecordManifestAttachmentSource
    verifyBeforeRun?: (expectedSha256: string, signal?: AbortSignal) => Promise<void>
    signal?: AbortSignal
  }): Promise<RecordManifestImportRunResult>
  recordManifestImportStatus(importBatchId: string, signal?: AbortSignal): Promise<RecordManifestImportStatus>
  cancelRecordManifestImport(importBatchId: string, signal?: AbortSignal): Promise<RecordManifestImportCancelResult>
  discardRecordManifestImportPlan(expectedUserId: number, planRef: string): Promise<boolean>
}

export type RecordManifestCheckpointWriteState =
  | 'pending'
  | 'uncertain'
  | 'synced'
  | 'failed'
  | 'conflict'

export interface RecordManifestUploadedAssetRecord {
  fileAssetUid: string
  fileName: string
  mimeType: string
  size: number
  fileKind: 1 | 2 | 3 | 4
}

export interface RecordManifestCheckpointItem {
  itemKey: string
  recordUid: string
  contentHash: string
  targetKind: 'default' | 'topic'
  targetOwnerRef: string
  sendAtMillis: number
  writeState: RecordManifestCheckpointWriteState
  attempts: number
  lastErrorCode?: string
  updatedAtMillis: number
  uploadedAssets?: Record<string, RecordManifestUploadedAssetRecord>
}

export interface RecordManifestPendingUploadCompletion {
  upload_session_uid: string
  uploaded_size: number
  storage_etag: string
  multipart_parts: Array<{ part_number: number; etag: string }>
}

export interface RecordManifestCheckpoint {
  schemaVersion: 1
  environment: ArkmeEnvironment
  userId: number
  importBatchId: string
  manifestSha256: string
  status: RecordManifestBatchStatus
  createdAtMillis: number
  updatedAtMillis: number
  totalItems: number
  /** Active manifest item keys for the latest run; historical keys stay in `items` for idempotency/conflict protection. */
  currentItemKeys?: string[]
  uploadedAssetsBySha256: Record<string, RecordManifestUploadedAssetRecord>
  pendingUploadCompletions?: Record<string, RecordManifestPendingUploadCompletion>
  items: Record<string, RecordManifestCheckpointItem>
}

export function recordManifestError(
  code: string,
  message: string,
  retryable = false,
  httpStatus = 400,
): ArkmePluginError {
  return new ArkmePluginError(code, message, retryable, httpStatus)
}

export function validateImportBatchId(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw recordManifestError('record-manifest-batch-id-invalid', 'import_batch_id 必须是非空字符串')
  }
  const normalized = raw.trim()
  if (normalized === '' || normalized.length > RECORD_MANIFEST_IMPORT_MAX_BATCH_ID_LENGTH
    || !IMPORT_BATCH_ID_PATTERN.test(normalized)) {
    throw recordManifestError(
      'record-manifest-batch-id-invalid',
      'import_batch_id 只能包含字母、数字与 . _ : -，且以字母或数字开头（1–128 字符）',
    )
  }
  return normalized
}

export function sanitizeManifestLabel(raw: string | undefined, fallback = 'manifest.jsonl'): string {
  const cleaned = typeof raw === 'string'
    ? raw.trim().replace(/[\u0000-\u001F\u007F]/gu, '_').slice(0, 200)
    : ''
  return cleaned === '' ? fallback : cleaned
}

/**
 * Derive a deterministic RFC 4122 UUIDv5-layout record_uid bound strictly to
 * (userId, importBatchId, itemKey) using JSON tuple framing to eliminate delimiter collisions.
 */
export function deriveManifestRecordUid(
  userId: number,
  importBatchId: string,
  itemKey: string,
): string {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw recordManifestError('record-manifest-user-invalid', '无效的用户标识')
  }
  const normalizedBatchId = validateImportBatchId(importBatchId)
  const normalizedItemKey = itemKey.trim()
  if (normalizedItemKey === '' || normalizedItemKey.length > RECORD_MANIFEST_IMPORT_MAX_ITEM_KEY_LENGTH) {
    throw recordManifestError('record-manifest-item-key-invalid', 'item_key 无效')
  }
  const framed = JSON.stringify(['dsh-arkme-manifest-import-v1', userId, normalizedBatchId, normalizedItemKey])
  const bytes = createHash('sha256').update(framed).digest().subarray(0, 16)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function computeManifestItemContentHash(input: {
  targetKind: 'default' | 'topic'
  targetOwnerRef: string
  title: string
  textContent: string
  textFormat: 'plain' | 'markdown'
  sendAtMillis: number
  attachmentHashes?: readonly string[]
}): string {
  const canonical = JSON.stringify([
    'record-manifest-item-v1',
    input.targetKind,
    input.targetOwnerRef,
    input.title,
    input.textContent,
    input.textFormat,
    input.sendAtMillis,
    input.attachmentHashes ?? [],
  ])
  return createHash('sha256').update(canonical).digest('hex')
}

export function parseManifestSendAtMillis(raw: unknown, nowMillis: number): number {
  let millis: number
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw recordManifestError('record-manifest-send-at-invalid', 'send_at 必须是正整数 Unix 毫秒时间戳或带时区的 ISO-8601 字符串')
    }
    millis = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!ISO_TIMESTAMP_WITH_ZONE_PATTERN.test(trimmed)) {
      throw recordManifestError('record-manifest-send-at-invalid', 'ISO-8601 格式的 send_at 必须显式包含 Z 或 ±HH:MM 时区偏移')
    }
    const parsed = Date.parse(trimmed)
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw recordManifestError('record-manifest-send-at-invalid', 'send_at 时间戳无效')
    }
    millis = parsed
  } else {
    throw recordManifestError('record-manifest-send-at-invalid', '每条记录必须提供有效的历史或当前 send_at 时间戳')
  }
  if (millis > nowMillis + RECORD_MANIFEST_IMPORT_FUTURE_SKEW_MS) {
    throw recordManifestError('record-manifest-send-at-future', 'send_at 不能超过当前时间 5 分钟以上')
  }
  return millis
}

export type ParsedManifestLineResult =
  | { ok: true; item: RecordManifestNormalizedItem }
  | { ok: false; code: string; itemKey?: string; lineNumber: number }

export function parseManifestItemLine(
  rawLine: string,
  lineNumber: number,
  options: {
    maxTextLength: number
    markdownEnabled: boolean
    supportsAttachments?: boolean
    nowMillis: number
    defaultTargetSourceRef?: string
  },
): ParsedManifestLineResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return { ok: false, code: 'record-manifest-json-invalid', lineNumber }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'record-manifest-row-not-object', lineNumber }
  }
  const row = parsed as Record<string, unknown>

  const rawItemKey = row.item_key
  if (typeof rawItemKey !== 'string') {
    return { ok: false, code: 'record-manifest-item-key-invalid', lineNumber }
  }
  const itemKey = rawItemKey.trim()
  if (itemKey === '' || itemKey.length > RECORD_MANIFEST_IMPORT_MAX_ITEM_KEY_LENGTH || CONTROL_CHAR_PATTERN.test(itemKey)) {
    return { ok: false, code: 'record-manifest-item-key-invalid', lineNumber }
  }

  let title = ''
  if (row.title !== undefined) {
    if (typeof row.title !== 'string' || CONTROL_CHAR_PATTERN.test(row.title)) {
      return { ok: false, code: 'record-manifest-title-invalid', itemKey, lineNumber }
    }
    title = row.title.trim()
    if (title.length > RECORD_MANIFEST_IMPORT_MAX_TITLE_LENGTH) {
      return { ok: false, code: 'record-manifest-title-too-long', itemKey, lineNumber }
    }
  }

  const rawFormat = row.text_format ?? 'plain'
  if (rawFormat !== 'plain' && rawFormat !== 'markdown') {
    return { ok: false, code: 'record-manifest-text-format-invalid', itemKey, lineNumber }
  }
  if (rawFormat === 'markdown' && !options.markdownEnabled) {
    return { ok: false, code: 'markdown-send-disabled', itemKey, lineNumber }
  }

  let attachments: string[] = []
  if (row.attachments !== undefined) {
    if (!Array.isArray(row.attachments) || row.attachments.some(entry => typeof entry !== 'string' || entry.trim() === '')) {
      return { ok: false, code: 'record-manifest-attachments-invalid', itemKey, lineNumber }
    }
    if (row.attachments.length > RECORD_MANIFEST_IMPORT_MAX_ATTACHMENTS) {
      return { ok: false, code: 'record-manifest-attachments-limit', itemKey, lineNumber }
    }
    if (row.attachments.length > 0 && options.supportsAttachments !== true) {
      return { ok: false, code: 'record-manifest-attachments-unsupported', itemKey, lineNumber }
    }
    attachments = [...(row.attachments as string[])]
  }

  if (row.text !== undefined && typeof row.text !== 'string') {
    return { ok: false, code: 'record-manifest-text-invalid', itemKey, lineNumber }
  }
  const rawText = typeof row.text === 'string' ? row.text : ''
  const textContent = rawFormat === 'markdown' ? rawText : rawText.trim()
  if (textContent.trim() === '' && attachments.length === 0) {
    return { ok: false, code: 'record-manifest-text-empty', itemKey, lineNumber }
  }
  if (textContent.length > options.maxTextLength) {
    return { ok: false, code: 'record-manifest-text-too-long', itemKey, lineNumber }
  }

  let sendAtMillis: number
  try {
    sendAtMillis = parseManifestSendAtMillis(row.send_at, options.nowMillis)
  } catch (error) {
    const code = error instanceof ArkmePluginError ? error.code : 'record-manifest-send-at-invalid'
    return { ok: false, code, itemKey, lineNumber }
  }

  let targetSourceRef: string | undefined
  if (row.target_source_ref !== undefined && row.target_source_ref !== null) {
    if (typeof row.target_source_ref !== 'string' || CONTROL_CHAR_PATTERN.test(row.target_source_ref)) {
      return { ok: false, code: 'record-manifest-target-invalid', itemKey, lineNumber }
    }
    const trimmed = row.target_source_ref.trim()
    if (trimmed !== '' && trimmed !== 'default' && trimmed !== 'uncategorized') {
      targetSourceRef = trimmed
    }
  } else if (options.defaultTargetSourceRef !== undefined) {
    const trimmed = options.defaultTargetSourceRef.trim()
    if (trimmed !== '' && trimmed !== 'default' && trimmed !== 'uncategorized') {
      targetSourceRef = trimmed
    }
  }

  return {
    ok: true,
    item: {
      lineNumber,
      itemKey,
      title,
      textContent,
      textFormat: rawFormat,
      sendAtMillis,
      ...(targetSourceRef === undefined ? {} : { targetSourceRef }),
      attachments,
    },
  }
}

export function sanitizeManifestErrorCode(raw: unknown, fallback = 'record-manifest-write-failed'): string {
  if (typeof raw === 'string' && /^[a-zA-Z][a-zA-Z0-9._:-]{0,127}$/u.test(raw)) {
    return raw
  }
  return fallback
}

function normalizeConfirmationText(raw: string): string {
  return raw
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim()
}

const REPLY_REJECT_PATTERN = /(?:取消|算了|不用|不要|不想|不打算|先别|别(?:导入|保存|执行|传|发|弄|做)?|拒绝|停止|放弃|不行|不可以|不对|不需要|不导入|不确认|不同意|先不|暂不|撤回|停下|\b(?:no|nope|nah|cancel|cancelled|canceled|stop|abort|deny|denied|reject|rejected|decline|skip|never\s*mind|nevermind|don't|do\s+not)\b)/iu
const REPLY_QUESTION_PATTERN = /(?:[?？]|吗|么|什么|哪个|为什么|多大|多少|能否|是不是|\b(?:what|why|which|how|when|where)\b)/iu
const REPLY_CONFIRM_IMPORT_ZH = /^(?:(?:嗯|好(?:的|吧)?|行|可以|没问题|是(?:的)?|对(?:的)?|请)[，,、\s]*)?(?:确认|同意|批准|允许|开始)[，,、\s]*(?:批量)?导入(?:[，,、\s]*(?:吧|呀|到即我|这些记录|这些快记|这些日记|这批记录|这批数据|清单|它们|谢谢))?$/u
const REPLY_CONFIRM_IMPORT_EN = /^(?:(?:yes|yep|yeah|ok|okay|sure|please)[,\s]+)?(?:confirm|confirmed|approve|approved|allow|start)\s+(?:bulk\s+)?(?:importing|import)(?:\s+(?:it|them|this|these|the\s+(?:manifest|records|batch)))?(?:[,\s]+(?:please|thanks|thank\s+you))?$/iu

function formatManifestBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${String(bytes)} B`
}

export function formatRecordManifestConfirmationQuestion(plan: RecordManifestImportPreparedPlan): string {
  const actionable = plan.pendingImportCount + plan.uncertainCount
  const targetSummary = plan.targets
    .map(target => `${target.kind === 'default' ? '默认分类' : `主题「${target.displayName}」`} ${String(target.itemCount)} 条`)
    .join('、')
  const resumeSuffix = plan.alreadySyncedCount > 0 || plan.uncertainCount > 0
    ? `（含断点续传：已同步跳过 ${String(plan.alreadySyncedCount)} 条${plan.uncertainCount > 0 ? `，待核对恢复 ${String(plan.uncertainCount)} 条` : ''}）`
    : ''
  const formatNote = plan.markdownItemCount > 0
    ? `，其中 Markdown ${String(plan.markdownItemCount)} 条`
    : ''
  const uniqueAttachments = plan.uniqueAttachmentCount ?? 0
  const attachmentLine = uniqueAttachments > 0
    ? `- 媒体附件：共引用 ${String(plan.attachmentRefCount ?? uniqueAttachments)} 次，去重文件 ${String(uniqueAttachments)} 个（总计 ${formatManifestBytes(plan.uniqueAttachmentBytes ?? 0)}，本次待上传 ${formatManifestBytes(plan.pendingUploadBytes ?? 0)}）`
    : undefined
  return [
    `是否确认执行即我批量导入任务？`,
    `- 批次 ID：${plan.importBatchId}`,
    `- 清单来源：${plan.manifestLabel}（${String(plan.manifestBytes)} 字节，SHA-256:${plan.manifestSha256.slice(0, 12)}）`,
    `- 写入规模：共 ${String(plan.totalItems)} 条，本次将写入 ${String(actionable)} 条${resumeSuffix}${formatNote}`,
    ...(attachmentLine === undefined ? [] : [attachmentLine]),
    `- 目标位置：${targetSummary || '默认分类'}`,
    `- 账号作用域：${plan.expectedAccountScope}`,
    `确认后将由插件宿主直接写入即我（不经过大模型转写，按确定性幂等标识防止重复）。请回复「确认导入」或「同意导入」继续，或回复「取消」放弃。`,
  ].join('\n')
}

export function verifyRecordManifestPresentedPrompt(
  assistantTexts: readonly string[],
  plan: RecordManifestImportPreparedPlan,
): boolean {
  if (assistantTexts.length !== 1) return false
  const actual = normalizeConfirmationText(assistantTexts[0]!)
  const expected = normalizeConfirmationText(formatRecordManifestConfirmationQuestion(plan))
  return actual !== '' && actual === expected
}

export function classifyRecordManifestUserReply(
  messages: readonly { text: string; hasAttachments?: boolean }[],
): 'approved' | 'rejected' | 'superseded' | 'unrelated' {
  if (messages.length === 0) return 'unrelated'
  for (const message of messages) {
    const trimmed = message.text.trim()
    if (trimmed !== '' && REPLY_REJECT_PATTERN.test(trimmed)) return 'rejected'
  }
  if (messages.some(message => message.hasAttachments === true)) return 'superseded'
  if (messages.length !== 1) return 'unrelated'
  const single = messages[0]!.text.trim()
  if (single === '' || single.length > 64 || /[\r\n]/u.test(single) || REPLY_QUESTION_PATTERN.test(single)) {
    return 'unrelated'
  }
  const stripped = single.replace(/^[\s"'`“”‘’【】[\]()（）!！。.,，~～]+|[\s"'`“”‘’【】[\]()（）!！。.,，~～]+$/gu, '')
  if (stripped === '') return 'unrelated'
  if (REPLY_CONFIRM_IMPORT_ZH.test(stripped) || REPLY_CONFIRM_IMPORT_EN.test(stripped)) return 'approved'
  return 'unrelated'
}
