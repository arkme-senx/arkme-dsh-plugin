// PARITY_SPEC: docs/feature-parity/host-error-and-arko-model-catalog.md (跨端对齐必读：Host 边界异常归一化、脱敏日志、Arko 模型目录 1024 护栏与来源作用域错误横幅)
import { executionMetadata } from '../../model-execution.js'
import type { ArkmeLocalFile } from '../../file-transfer-contract.js'
import type { GeneratedArtifacts } from '../../generated-artifacts.js'
import type { EncryptedReferenceCodec } from '../../encrypted-reference.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import { arkoImageInputFromWire } from '../../arko-image-contract.js'
import { extractArkoAvatarAssetUid, normalizeArkoAvatarRef } from '../../contracts/ai-arko-billing.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoConversation,
  ArkmeArkoConversationPage,
  ArkmeArkoConversationSummary,
  ArkmeArkoDelegationOrigin,
  ArkmeArkoDelegatedHandoffMeta,
  ArkmeArkoHistoryItem,
  ArkmeArkoModelCatalog,
  ArkmeArkoModelOption,
  ArkmeArkoProfile,
  ArkmeArkoRunProjection,
  ArkmeArkoSession,
  ArkmeArkoThinkingMode,
  ArkmeArkoWorkroomReportCard,
  ArkmeArkoWorkroomStatus,
  ArkmeContentBlock,
  ArkmeUploadedAsset,
} from '../../types.js'
import type { ArkoLifecycle } from '../arko-lifecycle.js'
import type { ArkoLocalMarks } from '../arko-local-marks.js'
import type { MessageActionService } from '../message-action-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from '../service.js'
import type { ArkmeDesktopClientContext } from '../../arko-product-guide-contract.js'

export interface ArkoImagePorts {
  withReferences?<T>(refs: readonly string[], userId: number, persist: () => Promise<T>): Promise<T>
  read(fileRef: string): Promise<{ file: ArkmeLocalFile }>
  upload(fileRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeUploadedAsset[]>
  project(raw: unknown, userId: number): ArkmeContentBlock[]
  seedAvatarUrl?(userId: number, fileAssetUid: string, signedUrl: string): void
}

export interface ArkoServiceHost {
  readonly runtime: ServiceRuntime
  readonly messageActions?: MessageActionService | undefined
  readonly images?: ArkoImagePorts | undefined
  readonly historyCodec: EncryptedReferenceCodec
  readonly generated: GeneratedArtifacts
  readonly lifecycle: ArkoLifecycle
  readonly localMarks: ArkoLocalMarks
  readonly arkoProfileDisplayNameCache: Map<number, { displayName: string; expiresAtMillis: number }>
  readonly delegatedSessions: Map<string, number>
  projectClientAction(action: Record<string, unknown> | undefined, userId: number): Promise<Record<string, unknown> | undefined>
  historyFacts(rawItems: unknown[], session: ArkmeSessionCredentials, strict?: boolean, maxItems?: number): ArkmeArkoHistoryItem[]
  projectHistory(rawItems: unknown[], session: ArkmeSessionCredentials, strict?: boolean): Promise<ArkmeArkoHistoryItem[]>
  messageRef(userId: number, sessionId: number, messageId: number): Promise<string>
  arkoEnsureSession(signal?: AbortSignal): Promise<ArkmeArkoSession>
  arkoCreateSession(signal?: AbortSignal, options?: { thread?: boolean }): Promise<ArkmeArkoSession>
  arkoModelCatalog(signal?: AbortSignal): Promise<ArkmeArkoModelCatalog>
  arkoRunStatus(sessionId: number, runUid: string, signal?: AbortSignal): Promise<import('../../types.js').ArkmeArkoRunStatus>
  desktopClientContext(runtimeContext?: { selfRuntimeRef?: string | undefined; localEngineState?: string | undefined }): ArkmeDesktopClientContext | undefined
  cacheArkoProfileDisplayName(userId: number, profile: ArkmeArkoProfile): string
  authenticatedIntelligentSseEvents(
    path: string,
    query: Record<string, string | number>,
    waitMillis: number,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ events: string[]; timedOut: boolean }>
  projectArkoStreamEvents(input: {
    sessionId: number
    userMsgId: number
    assistantMsgId: number
    runUid?: string
    initialStatus: string
    events: string[]
    timedOut: boolean
    userId?: number
  }): ArkmeArkoAskResult
}

export const ARKO_AGENT_DIRECT_SESSION_TYPE = 2
export const ARKO_DEFAULT_SESSION_NAME = 'Arko'
export const ARKO_DELEGATED_SESSION_NAME = '本机协同'
export const ARKO_DELEGATED_SESSION_CACHE_LIMIT = 200
export const ARKO_COMPLETED_STATUS = 'completed'
export const ARKO_STREAM_TIMEOUT_STATUS = 'stream_timeout'
export const ARKO_HISTORY_PAGE_LIMIT = 50
export const ARKO_MODEL_ROUTE_MAX_LENGTH = 320
export const ARKO_MODEL_CATALOG_MAX_OPTIONS = 1024
const ARKO_MODEL_ROUTE_PATTERN = /^[a-z0-9][a-z0-9.-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*){1,4}$/

export const ARKO_RUN_STATUSES = new Set([
  'queued', 'running', 'waiting_user', 'waiting_tool', 'completed', 'partial',
  'failed', 'cancelled', 'expired',
])
export const ARKO_PROFILE_DISPLAY_NAME_CACHE_TTL_MS = 10 * 60_000

export const ARKO_TURN_DEFINITIVE_REJECTION_CODES = new Set([
  'arkme-code-1001',
  'arkme-code-1101',
  'arkme-code-1102',
  'arkme-code-1106',
  'arkme-code-1107',
  'arkme-code-1108',
  'arkme-code-1202',
  'arkme-code-1206',
  'arkme-code-1207',
  'arkme-code-1208',
])

export function isValidArkoModelRoute(routeKey: string): boolean {
  if (routeKey === '' || routeKey.length > ARKO_MODEL_ROUTE_MAX_LENGTH || routeKey.trim() !== routeKey) {
    return false
  }
  if (!ARKO_MODEL_ROUTE_PATTERN.test(routeKey)) return false
  return !routeKey.split('/').some(segment => segment === '.' || segment === '..')
}

export function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function booleanValue(value: unknown): boolean { return value === true }
export function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

export function optionalString(value: unknown): string | undefined {
  const text = stringValue(value).trim()
  return text === '' ? undefined : text
}

export function optionalBooleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

export function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  const record = objectValue(value)
  return Object.keys(record).length === 0 ? undefined : record
}

export function normalizedAgentDisplayName(displayName: string | undefined): string | undefined {
  const normalized = displayName?.replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
  if (normalized === undefined || normalized === '') return undefined
  return normalized.length <= 64 ? normalized : normalized.slice(0, 64).trimEnd()
}

export function agentSourceLabel(displayName: string): string {
  const normalized = normalizedAgentDisplayName(displayName)
  const label = !normalized || normalized === 'Agent' ? 'Arko' : normalized
  return `${label}代发`
}

export function normalizeArkoThinkingModeFromWire(raw: unknown): ArkmeArkoThinkingMode {
  const normalized = stringValue(raw).trim().toLowerCase()
  if (normalized === 'fast' || normalized === 'deep') return normalized
  return 'auto'
}

let warnedInvalidArkoAvatarValue = false

export function arkoProfileFromData(data: Record<string, unknown>): ArkmeArkoProfile {
  const displayName = stringValue(data.display_name).trim()
  const version = numberValue(data.version)
  if (displayName === '' || !Number.isSafeInteger(version) || version < 0) {
    throw new ArkmePluginError('arko-profile-contract-invalid', 'Arko 资料响应不完整', true, 502)
  }
  const hasThinkingMode = typeof data.thinking_mode === 'string' && data.thinking_mode.trim() !== ''
  const hasAvatarKey = Object.prototype.hasOwnProperty.call(data, 'avatar')
  const normalizedAvatar = hasAvatarKey ? normalizeArkoAvatarRef(data.avatar) : undefined
  if (hasAvatarKey && normalizedAvatar === undefined && !warnedInvalidArkoAvatarValue) {
    warnedInvalidArkoAvatarValue = true
    console.warn('[ArkmeArko] Ignoring unsupported avatar value in agent profile payload')
  }
  return {
    displayName,
    version,
    ...(hasThinkingMode ? { thinkingMode: normalizeArkoThinkingModeFromWire(data.thinking_mode) } : {}),
    ...(normalizedAvatar !== undefined ? { avatarRef: normalizedAvatar, avatarSpecified: true } : {}),
  }
}

export function seedArkoProfileAvatarHint(
  images: ArkoImagePorts | undefined,
  userId: number,
  data: Record<string, unknown>,
  profile: ArkmeArkoProfile,
): void {
  if (!images?.seedAvatarUrl) return
  const uid = extractArkoAvatarAssetUid(profile.avatarRef)
  if (uid === undefined) return
  const signedUrl = stringValue(data.avatar_url).trim()
  if (signedUrl === '') return
  images.seedAvatarUrl(userId, uid, signedUrl)
}

function arkoModelRouteKey(value: unknown): string {
  const routeKey = stringValue(value)
  if (!isValidArkoModelRoute(routeKey)) {
    throw new ArkmePluginError('arko-model-contract-invalid', 'Arko 模型目录响应无效', true, 502)
  }
  return routeKey
}

function arkoModelOptionFromData(value: unknown): ArkmeArkoModelOption {
  const data = objectValue(value)
  const routeKey = arkoModelRouteKey(data.route_key)
  const displayName = stringValue(data.display_name)
  const provider = stringValue(data.provider)
  const description = stringValue(data.description)
  if (displayName === '' || displayName.trim() !== displayName
    || provider === '' || provider.trim() !== provider
    || description.trim() !== description || routeKey.split('/', 1)[0] !== provider) {
    throw new ArkmePluginError('arko-model-contract-invalid', 'Arko 模型目录响应无效', true, 502)
  }
  const imageInput = arkoImageInputFromWire(data.image_input)
  return {
    routeKey,
    displayName,
    provider,
    description,
    ...executionMetadata({ ...data, available: true }),
    costDescription: stringValue(data.cost_description),
    recommended: booleanValue(data.recommended),
    selected: booleanValue(data.selected),
    ...(imageInput === undefined ? {} : { imageInput }),
  }
}

export function arkoModelCatalogFromData(data: Record<string, unknown>): ArkmeArkoModelCatalog {
  const rawItems = listValue(data.items)
  if (rawItems.length === 0 || rawItems.length > ARKO_MODEL_CATALOG_MAX_OPTIONS) {
    if (rawItems.length > ARKO_MODEL_CATALOG_MAX_OPTIONS) {
      console.warn('dsh-arkme: arko_model_catalog_limit_exceeded', {
        count: rawItems.length,
        limit: ARKO_MODEL_CATALOG_MAX_OPTIONS,
      })
    }
    throw new ArkmePluginError('arko-model-contract-invalid', 'Arko 模型目录响应无效', true, 502)
  }
  const defaultRouteKey = arkoModelRouteKey(data.default_route_key)
  const effectiveRouteKey = arkoModelRouteKey(data.effective_route_key)
  const selectionSource = stringValue(data.selection_source)
  const options = rawItems.map(arkoModelOptionFromData)
  const routeKeys = new Set(options.map(option => option.routeKey))
  const selected = options.filter(option => option.selected)
  if ((selectionSource !== 'default' && selectionSource !== 'personal' && selectionSource !== 'unavailable')
    || routeKeys.size !== options.length
    || !routeKeys.has(defaultRouteKey)
    || (selectionSource === 'unavailable'
      ? routeKeys.has(effectiveRouteKey) || selected.length !== 0
      : !routeKeys.has(effectiveRouteKey) || selected.length !== 1 || selected[0]?.routeKey !== effectiveRouteKey)) {
    throw new ArkmePluginError('arko-model-contract-invalid', 'Arko 模型目录响应无效', true, 502)
  }
  return {
    defaultRouteKey,
    effectiveRouteKey,
    selectionSource,
    cloudWorkspaceSupported: booleanValue(data.cloud_workspace_supported),
    executionModesSupported: booleanValue(data.execution_modes_supported),
    options,
  }
}

function parsedJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || value.trim() === '') return objectValue(value)
  try {
    return objectValue(JSON.parse(value) as unknown)
  } catch {
    return {}
  }
}

function normalizeArkoWorkroomStatus(value: unknown): ArkmeArkoWorkroomStatus {
  switch (stringValue(value).trim().toLowerCase()) {
    case 'running':
    case 'queued':
    case 'waiting_tool':
      return 'running'
    case 'waiting_user':
      return 'waiting_user'
    case 'failed':
    case 'expired':
      return 'failed'
    case 'canceled':
    case 'cancelled':
      return 'canceled'
    case 'desktop_offline':
      return 'desktop_offline'
    default:
      return 'completed'
  }
}

function normalizeEpochMillis(value: unknown): number {
  const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : numberValue(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return 0
  return numeric < 100_000_000_000 ? Math.trunc(numeric * 1000) : Math.trunc(numeric)
}

export function emptyWorkroomSummary(): ArkmeArkoConversationSummary {
  return {
    runningCount: 0,
    waitingUserCount: 0,
    unreadCompletedCount: 0,
    unreadFailedCount: 0,
  }
}

function parseArkoWorkroomReportCard(
  data: Record<string, unknown>,
  extra: Record<string, unknown>,
  fallbackContent: string,
): ArkmeArkoWorkroomReportCard | undefined {
  const isReportType = numberValue(data.type) === 4
  const isReportKind = stringValue(extra.card_kind).trim() === 'workroom_report'
  if (!isReportType && !isReportKind) return undefined
  const report = objectValue(extra.workroom_report)
  const rawKind = stringValue(report.source_kind).trim().toLowerCase()
  const sourceKind = rawKind === 'schedule' ? 'schedule' : 'workroom'
  const rawTargetSessionId = numberValue(report.target_session_id)
  const targetSessionId = Number.isSafeInteger(rawTargetSessionId) && rawTargetSessionId > 0 ? rawTargetSessionId : undefined
  const rawExecutorKind = stringValue(report.executor_kind).trim()
  const executorKind = rawExecutorKind === 'desktop_dsh' || rawExecutorKind === 'cloud_camellia' ? rawExecutorKind : undefined
  const workroomId = optionalString(report.workroom_id)
  const runtimeRef = optionalString(report.runtime_ref)
  const sessionRef = optionalString(report.session_ref)
  const desktopName = optionalString(report.desktop_name)
  const summaryRaw = stringValue(report.summary).trim()
  const summary = summaryRaw !== '' ? summaryRaw : fallbackContent.trim()
  const completedAtMillis = normalizeEpochMillis(report.completed_at ?? data.created_at_ms ?? data.created_at)
  return {
    sourceKind,
    ...(executorKind === undefined ? {} : { executorKind }),
    ...(targetSessionId === undefined ? {} : { targetSessionId }),
    ...(workroomId === undefined ? {} : { workroomId }),
    ...(runtimeRef === undefined ? {} : { runtimeRef }),
    ...(sessionRef === undefined ? {} : { sessionRef }),
    ...(desktopName === undefined ? {} : { desktopName }),
    taskUid: stringValue(report.task_uid).trim(),
    occurrenceUid: stringValue(report.occurrence_uid).trim(),
    sourceRunUid: stringValue(report.source_run_uid).trim(),
    title: stringValue(report.title).trim(),
    status: normalizeArkoWorkroomStatus(report.status),
    summary,
    completedAtMillis,
    targetDeleted: report.target_deleted === true,
  }
}

function parseArkoDelegationOrigin(extra: Record<string, unknown>): ArkmeArkoDelegationOrigin | undefined {
  const rawObj = objectValue(extra.delegation_origin)
  if (Object.keys(rawObj).length > 0) {
    const surface = stringValue(rawObj.surface).trim().toLowerCase() || 'arko_main'
    const label = stringValue(rawObj.label).trim() || 'Arko 主对话'
    const rawSid = numberValue(rawObj.session_id)
    const rawMid = numberValue(rawObj.message_id)
    const runUid = optionalString(rawObj.run_uid)
    const targetUid = optionalString(rawObj.target_uid)
    return {
      surface,
      label,
      ...(Number.isSafeInteger(rawSid) && rawSid > 0 ? { sessionId: rawSid } : {}),
      ...(Number.isSafeInteger(rawMid) && rawMid > 0 ? { messageId: rawMid } : {}),
      ...(runUid !== undefined ? { runUid } : {}),
      ...(targetUid !== undefined ? { targetUid } : {}),
    }
  }
  if (extra.delegated_from_main === true) {
    const parentSid = numberValue(extra.parent_main_session_id)
    return {
      surface: 'arko_main',
      label: 'Arko 主对话',
      ...(Number.isSafeInteger(parentSid) && parentSid > 0 ? { sessionId: parentSid } : {}),
    }
  }
  return undefined
}

function parseArkoDelegatedFromMain(
  extra: Record<string, unknown>,
  fallbackContent: string,
): ArkmeArkoDelegatedHandoffMeta | undefined {
  const origin = parseArkoDelegationOrigin(extra)
  if (extra.delegated_from_main !== true && origin === undefined) return undefined
  return {
    handoffBrief: stringValue(extra.handoff_brief).trim(),
    instruction: fallbackContent.trim(),
    ...(origin === undefined ? {} : { origin }),
  }
}

export function arkoConversationPageFromData(data: Record<string, unknown>, offset: number): ArkmeArkoConversationPage {
  if (!Array.isArray(data.items) || data.items.length > 50) {
    throw new ArkmePluginError('arko-conversations-contract-invalid', 'Arko 分支对话列表响应无效', true, 502)
  }
  const seen = new Set<number>()
  const items: ArkmeArkoConversation[] = []
  for (const raw of data.items) {
    const row = objectValue(raw)
    const sessionId = numberValue(row.session_id)
    const updatedAtMillis = normalizeEpochMillis(row.updated_at)
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0 || seen.has(sessionId) || updatedAtMillis <= 0) {
      throw new ArkmePluginError('arko-conversations-contract-invalid', 'Arko 分支对话条目无效', true, 502)
    }
    seen.add(sessionId)
    const createdAtMillis = normalizeEpochMillis(row.created_at) || updatedAtMillis
    const title = stringValue(row.title).trim().slice(0, 80)
    const runUid = optionalString(row.run_uid)
    const rawAssistantMsgId = numberValue(row.assistant_msg_id)
    const assistantMessageId = Number.isSafeInteger(rawAssistantMsgId) && rawAssistantMsgId > 0 ? rawAssistantMsgId : undefined
    const origin = stringValue(row.origin).trim() || 'user_manual'
    const executorKind = stringValue(row.executor_kind).trim() || 'cloud_camellia'
    items.push({
      sessionId,
      title,
      createdAtMillis,
      updatedAtMillis,
      status: normalizeArkoWorkroomStatus(row.status),
      waitingReason: stringValue(row.waiting_reason).trim(),
      progressHint: stringValue(row.progress_hint).trim(),
      summaryPreview: stringValue(row.summary_preview).trim(),
      ...(runUid === undefined ? {} : { runUid }),
      ...(assistantMessageId === undefined ? {} : { assistantMessageId }),
      unreadInMain: row.unread_in_main === true,
      origin,
      executorKind,
    })
  }
  const hasMore = data.has_more === true
  const rawNextOffset = numberValue(data.next_offset)
  const nextOffset = Number.isSafeInteger(rawNextOffset) && rawNextOffset >= offset + items.length
    ? rawNextOffset
    : offset + items.length
  const summaryObj = objectValue(data.summary)
  const summary: ArkmeArkoConversationSummary = Object.keys(summaryObj).length === 0
    ? emptyWorkroomSummary()
    : {
        runningCount: Math.max(0, Math.trunc(numberValue(summaryObj.running_count))),
        waitingUserCount: Math.max(0, Math.trunc(numberValue(summaryObj.waiting_user_count))),
        unreadCompletedCount: Math.max(0, Math.trunc(numberValue(summaryObj.unread_completed_count))),
        unreadFailedCount: Math.max(0, Math.trunc(numberValue(summaryObj.unread_failed_count))),
      }
  return { items, hasMore, nextOffset, summary }
}

export function arkoHistoryItemFromData(value: unknown): ArkmeArkoHistoryItem | undefined {
  const data = objectValue(value)
  const messageId = numberValue(data.id ?? data.msg_id ?? data.msgId)
  const sessionId = numberValue(data.session_id ?? data.sessionId)
  const roleCode = numberValue(data.role ?? data.sender_role ?? data.senderRole)
  if (!Number.isSafeInteger(messageId) || messageId <= 0
    || !Number.isSafeInteger(sessionId) || sessionId <= 0
    || (roleCode !== 2 && roleCode !== 3)) return undefined
  const extra = parsedJsonRecord(data.extra ?? data.metadata ?? data.meta)
  const extraData = parsedJsonRecord(extra.data)
  const activityAt = [
    data.send_at, data.sendAt, extraData.send_at, extraData.sendAt,
    data.created_at_ms, data.created_at, data.create_at, data.createdAt, data.createAt,
    extraData.create_at, extraData.createAt, extra.create_at, extra.createAt,
    extraData.update_at, extraData.updateAt, data.updated_at, data.updatedAt,
  ].map(numberValue).find(candidate => candidate > 0) ?? 0
  const runUid = optionalString(extra.agent_run_uid)
  const runStatus = optionalString(extra.agent_run_status)
  const retryable = optionalBooleanValue(extra.agent_run_retryable)
  const errorCode = optionalString(extra.agent_run_error_code)
  const retryOfRunUid = optionalString(extra.retry_of_run_uid)
  const entryRecordUid = optionalString(extra.entry_record_uid ?? extraData.entry_record_uid)
  const text = stringValue(data.content ?? data.text_content ?? data.textContent)
  const workroomReport = parseArkoWorkroomReportCard(data, extra, text)
  const delegatedFromMain = parseArkoDelegatedFromMain(extra, text)
  const clientAction = optionalRecord(extra.agent_client_action ?? extra.client_action ?? data.client_action)
  return {
    messageId,
    sessionId,
    lifecycleVersion: numberValue(data.lifecycle_version),
    role: roleCode === 2 ? 'user' : 'assistant',
    text,
    reasoning: stringValue(data.reason_content ?? data.reason_text ?? data.reasonText),
    createdAtMillis: activityAt === data.created_at_ms ? activityAt : activityAt > 0 && activityAt < 100_000_000_000 ? activityAt * 1000 : activityAt,
    status: numberValue(data.status ?? data.msg_status),
    ...(runUid === undefined ? {} : { runUid }),
    ...(runStatus === undefined ? {} : { runStatus }),
    ...(retryable === undefined ? {} : { retryable }),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(retryOfRunUid === undefined ? {} : { retryOfRunUid }),
    ...(entryRecordUid === undefined ? {} : { entryRecordUid }),
    ...(workroomReport === undefined ? {} : { workroomReport }),
    ...(delegatedFromMain === undefined ? {} : { delegatedFromMain }),
    ...(clientAction === undefined ? {} : { clientAction }),
    createdRecordUids: arkoCreatedRecordUids(data.created_record_uids ?? data.createdRecordUids),
  }
}

export function arkoRunProjectionFromData(data: Record<string, unknown>): ArkmeArkoRunProjection | undefined {
  const runUid = stringValue(data.agent_run_uid ?? data.run_uid).trim()
  const status = stringValue(data.agent_run_status ?? data.status).trim()
  if (runUid === '' || status === '') return undefined
  const errorCode = stringValue(data.agent_run_error_code ?? data.error_code).trim()
  const retryOfRunUid = stringValue(data.retry_of_run_uid).trim()
  const clientAction = optionalRecord(data.agent_client_action ?? data.client_action)
  return {
    runUid,
    status,
    retryable: booleanValue(data.agent_run_retryable ?? data.retryable),
    ...(errorCode === '' ? {} : { errorCode }),
    ...(retryOfRunUid === '' ? {} : { retryOfRunUid }),
    ...(clientAction === undefined ? {} : { clientAction }),
  }
}

export function arkoCreatedRecordUids(value: unknown): string[] {
  return listValue(value).map(item => stringValue(item).trim()).filter(item => item !== '')
}

export function arkoStreamFrame(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown
    return optionalRecord(parsed)
  } catch {
    return undefined
  }
}

const COMPANION_SCREEN_MAX_BYTES = 16 * 1024
const COMPANION_SENSITIVE_KEY_EXACT_TOKENS = new Set([
  'password', 'passwd', 'token', 'secret', 'authorization', 'cookie',
  'apikey', 'privatekey', 'session', 'ticket', 'otp', 'auth', 'credential', 'credentials',
])

function isSensitiveCompanionKey(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  // Split camelCase / PascalCase boundaries before lowercasing so accessToken, refreshToken,
  // userPassword, sessionToken, apiKey, privateKey are always caught while authorName/author_name stays intact.
  const lower = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
  if (COMPANION_SENSITIVE_KEY_EXACT_TOKENS.has(lower)) return true
  const segments = lower.split(/[^a-z0-9]+/).filter(Boolean)
  if (segments.some(seg => COMPANION_SENSITIVE_KEY_EXACT_TOKENS.has(seg))) return true
  return lower.includes('api_key') || lower.includes('private_key') || lower.includes('access_token') || lower.includes('refresh_token')
}

function sanitizeCompanionString(raw: unknown, maxRunes: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  const runes = Array.from(cleaned)
  return runes.length <= maxRunes ? cleaned : runes.slice(0, maxRunes).join('')
}

/**
 * Strictly sanitizes desktop/miniapp companion_screen_context to match jotmo-intelligent's
 * 14-field allowlist (DisallowUnknownFields) and <= 16 KiB UTF-8 serialized ceiling.
 */
export function sanitizeDesktopCompanionScreenContext(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, unknown> = {}
  const strFields: Array<[string, number]> = [
    ['domain', 32],
    ['target_id', 128],
    ['target_name', 80],
    ['page_id', 128],
    ['route', 256],
    ['title', 80],
    ['render_mode', 32],
    ['screen_summary', 1400],
    ['modal_summary', 300],
    ['semantic_card_hint', 900],
  ]
  for (const [key, maxRunes] of strFields) {
    const val = sanitizeCompanionString(raw[key], maxRunes)
    if (val !== undefined) out[key] = val
  }
  if (raw.is_puzzle === true) out.is_puzzle = true
  if (Array.isArray(raw.visible_actions)) {
    const seen = new Set<string>()
    const actions: string[] = []
    for (const item of raw.visible_actions) {
      if (actions.length >= 24) break
      const clean = sanitizeCompanionString(item, 48)
      if (!clean || isSensitiveCompanionKey(clean) || seen.has(clean)) continue
      seen.add(clean)
      actions.push(clean)
    }
    if (actions.length > 0) out.visible_actions = actions
  }
  if (raw.state_snapshot && typeof raw.state_snapshot === 'object' && !Array.isArray(raw.state_snapshot)) {
    const src = raw.state_snapshot as Record<string, unknown>
    const state: Record<string, string> = {}
    let count = 0
    for (const key of Object.keys(src).sort()) {
      if (count >= 24) break
      if (isSensitiveCompanionKey(key)) continue
      const ck = sanitizeCompanionString(key, 64)
      if (!ck || isSensitiveCompanionKey(ck)) continue
      const cv = sanitizeCompanionString(src[key], 120)
      if (!cv) continue
      state[ck] = cv
      count++
    }
    if (count > 0) out.state_snapshot = state
  }
  if (Array.isArray(raw.recent_signals)) {
    const sigs: string[] = []
    for (const item of raw.recent_signals) {
      if (sigs.length >= 8) break
      const clean = sanitizeCompanionString(item, 160)
      if (clean) sigs.push(clean)
    }
    if (sigs.length > 0) out.recent_signals = sigs
  }
  if (Object.keys(out).length === 0) return undefined
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > COMPANION_SCREEN_MAX_BYTES) {
    for (const ratio of [0.6, 0.35, 0.15, 0]) {
      if (Buffer.byteLength(JSON.stringify(out), 'utf8') <= COMPANION_SCREEN_MAX_BYTES) break
      for (const field of ['screen_summary', 'semantic_card_hint', 'modal_summary'] as const) {
        const cur = out[field]
        if (typeof cur !== 'string') continue
        const runes = Array.from(cur)
        const nextLen = Math.floor(runes.length * ratio)
        if (nextLen <= 0) delete out[field]
        else out[field] = runes.slice(0, nextLen).join('')
        if (Buffer.byteLength(JSON.stringify(out), 'utf8') <= COMPANION_SCREEN_MAX_BYTES) break
      }
    }
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') > COMPANION_SCREEN_MAX_BYTES) {
      delete out.recent_signals
      delete out.visible_actions
      delete out.state_snapshot
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}
