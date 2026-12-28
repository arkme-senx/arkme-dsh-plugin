import { executionMetadata } from '../model-execution.js'
import { ArkoLifecycle } from './arko-lifecycle.js'
import type { ArkmeArkoLifecycleCommand } from '../arko-lifecycle-contract.js'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { EncryptedReferenceCodec } from '../encrypted-reference.js'
import { GeneratedArtifacts } from '../generated-artifacts.js'
import { consumeArkoExport } from '../arko-history-export.js'
import type { ArkmeArkoHistoryQuery, ArkmeArkoSearchQuery, ArkmeArkoMessagePage, ArkmeArkoSearchPage, ArkmeArkoContextQuery, ArkmeArkoContextWindow, ArkmeArkoExport, ArkmeArkoExportProgress } from '../arko-history-contract.js'
import { randomUUID } from 'node:crypto'
import {
  ARKO_INPUT_FILE_MAX_BYTES,
  isAllowedArkoInputFileMime,
  isValidArkoExecutionMode,
  isValidArkoPendingTurn,
  isValidArkoThinkingMode,
  type ArkmeArkoPendingTurn,
  type ArkmeArkoStoredTurn,
} from '../arko-turn-contract.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoConversation,
  ArkmeArkoConversationPage,
  ArkmeArkoConversationSummary,
  ArkmeArkoDelegationOrigin,
  ArkmeArkoDelegatedHandoffMeta,
  ArkmeArkoExecutionMode,
  ArkmeArkoHistoryItem,
  ArkmeArkoHistoryPage,
  ArkmeArkoLocalEngineState,
  ArkmeArkoModelCatalog,
  ArkmeArkoModelOption,
  ArkmeArkoPersona,
  ArkmeArkoProfile,
  ArkmeArkoRunProjection,
  ArkmeArkoRunStatus,
  ArkmeArkoSession,
  ArkmeArkoThinkingMode,
  ArkmeArkoWorkroomReportCard,
  ArkmeArkoWorkroomStatus,
  ArkmeTimelineItem,
} from '../types.js'
import { ProfileService } from './profile-service.js'
import { ArkmePluginError, ServiceRuntime, clippedText, joinUrl, objectValue, stringValue } from './service.js'
import { MessageActionService } from './message-action-service.js'
import { arkoImageInputFromWire, arkoImageInputError, ARKO_IMAGE_MIME_TYPES } from '../arko-image-contract.js'
import type { ArkmeContentBlock, ArkmeUploadedAsset } from '../types.js'
import type { ArkmeLocalFile } from '../file-transfer-contract.js'
import { ArkoLocalMarks } from './arko-local-marks.js'
import { readInstalledPluginVersion } from '../plugin-update.js'
import {
  buildDesktopClientContext,
  normalizeProductGuideQueryPayload,
  type ArkmeDesktopClientContext,
  type ArkmeProductGuideQuery,
} from '../arko-product-guide-contract.js'

import {
  extractArkoAvatarAssetUid,
  normalizeArkoAvatarRef,
} from '../contracts/ai-arko-billing.js'

export interface ArkoImagePorts {
  withReferences?<T>(refs: readonly string[], userId: number, persist: () => Promise<T>): Promise<T>
  read(fileRef: string): Promise<{ file: ArkmeLocalFile }>
  upload(fileRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeUploadedAsset[]>
  project(raw: unknown, userId: number): ArkmeContentBlock[]
  seedAvatarUrl?(userId: number, fileAssetUid: string, signedUrl: string): void
}

interface CacheEntry<T> { value: T; expiresAtMillis: number }

const ARKO_AGENT_DIRECT_SESSION_TYPE = 2
const ARKO_DEFAULT_SESSION_NAME = 'Arko'
const ARKO_DELEGATED_SESSION_NAME = '本机协同'
const ARKO_DELEGATED_SESSION_CACHE_LIMIT = 200
const ARKO_COMPLETED_STATUS = 'completed'
const ARKO_STREAM_TIMEOUT_STATUS = 'stream_timeout'
const ARKO_HISTORY_PAGE_LIMIT = 50
// Supports managed-ai/<model>, user-api/<modelUID>/<versionUID>,
// platform-key/<platform>/<modelID> (including nested provider/model:tag), and custom-media/<uid>.
const ARKO_MODEL_ROUTE_MAX_LENGTH = 320
const ARKO_MODEL_ROUTE_PATTERN = /^[a-z0-9][a-z0-9.-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*){1,4}$/

function isValidArkoModelRoute(routeKey: string): boolean {
  if (routeKey === '' || routeKey.length > ARKO_MODEL_ROUTE_MAX_LENGTH || routeKey.trim() !== routeKey) {
    return false
  }
  if (!ARKO_MODEL_ROUTE_PATTERN.test(routeKey)) return false
  return !routeKey.split('/').some(segment => segment === '.' || segment === '..')
}
const ARKO_RUN_STATUSES = new Set([
  'queued', 'running', 'waiting_user', 'waiting_tool', 'completed', 'partial',
  'failed', 'cancelled', 'expired',
])
const ARKO_PROFILE_DISPLAY_NAME_CACHE_TTL_MS = 10 * 60_000
const ARKO_MAX_SSE_BUFFER_CHARS = 4 << 20

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function booleanValue(value: unknown): boolean { return value === true }
function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

function optionalString(value: unknown): string | undefined {
  const text = stringValue(value).trim()
  return text === '' ? undefined : text
}

function optionalBooleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  const record = objectValue(value)
  return Object.keys(record).length === 0 ? undefined : record
}

function normalizedAgentDisplayName(displayName: string | undefined): string | undefined {
  const normalized = displayName?.replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
  if (normalized === undefined || normalized === '') return undefined
  return normalized.length <= 64 ? normalized : normalized.slice(0, 64).trimEnd()
}

function agentSourceLabel(displayName: string): string {
  const normalized = normalizedAgentDisplayName(displayName)
  const label = !normalized || normalized === 'Agent' ? 'Arko' : normalized
  return `${label}代发`
}

function joinUrlWithQuery(baseUrl: string, path: string, query: Record<string, string | number>): string {
  const url = new URL(joinUrl(baseUrl, path))
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
  return url.toString()
}

function normalizeArkoThinkingModeFromWire(raw: unknown): ArkmeArkoThinkingMode {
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

function seedArkoProfileAvatarHint(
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
    ...executionMetadata({...data, available:true}),
    costDescription: stringValue(data.cost_description),
    recommended: booleanValue(data.recommended),
    selected: booleanValue(data.selected),
    ...(imageInput === undefined ? {} : { imageInput }),
  }
}

export function arkoModelCatalogFromData(data: Record<string, unknown>): ArkmeArkoModelCatalog {
  const defaultRouteKey = arkoModelRouteKey(data.default_route_key)
  const effectiveRouteKey = arkoModelRouteKey(data.effective_route_key)
  const selectionSource = stringValue(data.selection_source)
  const options = listValue(data.items).map(arkoModelOptionFromData)
  const routeKeys = new Set(options.map(option => option.routeKey))
  const selected = options.filter(option => option.selected)
  if ((selectionSource !== 'default' && selectionSource !== 'personal' && selectionSource !== 'unavailable')
    || options.length === 0 || options.length > 256 || routeKeys.size !== options.length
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

function emptyWorkroomSummary(): ArkmeArkoConversationSummary {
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

function arkoConversationPageFromData(data: Record<string, unknown>, offset: number): ArkmeArkoConversationPage {
  if (!Array.isArray(data.items) || data.items.length > 50) {
    throw new ArkmePluginError('arko-conversations-contract-invalid', 'Arko 分支对话列表响应无效', true, 502)
  }
  const seen = new Set<number>()
  const items: ArkmeArkoConversation[] = []
  for (const raw of data.items) {
    const row = objectValue(raw)
    const sessionId = numberValue(row.session_id)
    const updatedRaw = row.updated_at
    const updatedAtMillis = normalizeEpochMillis(updatedRaw)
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

function arkoHistoryItemFromData(value: unknown): ArkmeArkoHistoryItem | undefined {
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

function arkoRunProjectionFromData(data: Record<string, unknown>): ArkmeArkoRunProjection | undefined {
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

function arkoCreatedRecordUids(value: unknown): string[] {
  return listValue(value).map(item => stringValue(item).trim()).filter(item => item !== '')
}

function arkoStreamFrame(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown
    return optionalRecord(parsed)
  } catch {
    return undefined
  }
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof ArkmePluginError) return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return 'Arkme请求失败'
}

const ARKO_TURN_DEFINITIVE_REJECTION_CODES = new Set([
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

export class ArkoService {
  private readonly historyCodec: EncryptedReferenceCodec
  private readonly generated: GeneratedArtifacts
  readonly lifecycle: ArkoLifecycle
  readonly localMarks: ArkoLocalMarks
  private readonly arkoProfileDisplayNameCache = new Map<number, { displayName: string; expiresAtMillis: number }>()
  private readonly delegatedSessions = new Map<string, number>()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly profile: ProfileService,
    private readonly messageActions?: MessageActionService,
    private readonly images?: ArkoImagePorts,
    private readonly chatDirectorySourceKey?: (userId: number, chatSessionUid: string) => Promise<string>,
  ) {
    this.localMarks = new ArkoLocalMarks(runtime)
    this.historyCodec = new EncryptedReferenceCodec(() => runtime.stateStore.uniqueCode(), () => new ArkmePluginError('arko-message-unavailable', '消息已不可查看，请重新搜索', false, 404))
    this.lifecycle = new ArkoLifecycle(runtime, this.historyCodec, (user, session, message) => this.messageRef(user, session, message), async (raw, user) => {
      const session = await runtime.requireSession()
      if (session.userId !== user) throw new ArkmePluginError('arko-account-changed', '账号已切换', false, 409)
      const facts = this.historyFacts(raw, session, true, 100)
      return await Promise.all(facts.map(async item => {
        if (!item.clientAction) return item
        const mapped = await this.projectClientAction(item.clientAction, session.userId)
        return mapped ? { ...item, clientAction: mapped } : item
      }))
    })
    this.generated = new GeneratedArtifacts(join(runtime.config.fileStateDirectory ?? join(homedir(), '.arkme'), 'generated-downloads'),
      () => runtime.stateStore.uniqueCode(), async () => (await runtime.requireSession()).userId, async signal => (await this.lifecycle.query([], signal)).revision)
  }

  /**
   * Maps raw backend `chat_uid` inside appearance theme client actions to the
   * account-scoped stable `sourceKey` (`arkme-chat-source-v1.<HMAC>`) used by
   * the desktop client UI, so single-chat theme overrides match the active chat.
   */
  private async projectClientAction(
    action: Record<string, unknown> | undefined,
    userId: number,
  ): Promise<Record<string, unknown> | undefined> {
    if (!action || !this.chatDirectorySourceKey) return action
    const payload = optionalRecord(action.payload)
    const targetPolicy = optionalRecord(payload?.policy) ?? optionalRecord(action.policy)
    if (!targetPolicy) return action
    const rawChatUid = typeof targetPolicy.chat_uid === 'string' ? targetPolicy.chat_uid.trim() : ''
    if (!rawChatUid || rawChatUid.startsWith('arkme-chat-source-v1.')) return action
    const sourceKey = await this.chatDirectorySourceKey(userId, rawChatUid)
    const nextPolicy = { ...targetPolicy, chat_uid: sourceKey }
    if (payload && optionalRecord(payload.policy)) {
      return { ...action, payload: { ...payload, policy: nextPolicy } }
    }
    return { ...action, policy: nextPolicy }
  }

  dispose(): void {
    this.arkoProfileDisplayNameCache.clear()
    this.delegatedSessions.clear()
  }

  async arkoProfile(signal?: AbortSignal): Promise<ArkmeArkoProfile> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/profile/query',
      {},
      session,
      signal,
    )
    const profile = arkoProfileFromData(data)
    seedArkoProfileAvatarHint(this.images, session.userId, data, profile)
    this.cacheArkoProfileDisplayName(session.userId, profile)
    return profile
  }

  async arkoUpdateThinkingMode(thinkingMode: ArkmeArkoThinkingMode, signal?: AbortSignal): Promise<ArkmeArkoProfile> {
    if (!isValidArkoThinkingMode(thinkingMode)) {
      throw new ArkmePluginError('arko-thinking-mode-invalid', '思考模式参数无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    let baseRaw = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/profile/query',
      {},
      session,
      signal,
    )
    for (let attempt = 0; ; attempt += 1) {
      const validatedBase = arkoProfileFromData(baseRaw)
      const result = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/agent/profile/update',
        {
          expected_version: validatedBase.version,
          display_name: validatedBase.displayName,
          tone: stringValue(baseRaw.tone),
          tone_note: stringValue(baseRaw.tone_note),
          call_me: stringValue(baseRaw.call_me),
          about_me: stringValue(baseRaw.about_me),
          thinking_mode: thinkingMode,
        },
        session,
        signal,
      )
      const outcome = stringValue(result.outcome).trim().toLowerCase()
      const nestedProfile = optionalRecord(result.profile)
      if (outcome === 'version_conflict') {
        if (nestedProfile && attempt === 0) {
          baseRaw = nestedProfile
          continue
        }
        throw new ArkmePluginError('arko-thinking-mode-version-conflict', '偏好设置已在其他设备更新，请重试', true, 409)
      }
      if (outcome !== '' && outcome !== 'updated') {
        throw new ArkmePluginError('arko-thinking-mode-update-failed', '思考模式保存失败，请重试', false, 400)
      }
      const targetRaw = nestedProfile ?? result
      const profile = arkoProfileFromData(
        targetRaw.thinking_mode !== undefined ? targetRaw : { ...targetRaw, thinking_mode: thinkingMode },
      )
      seedArkoProfileAvatarHint(this.images, session.userId, targetRaw, profile)
      this.cacheArkoProfileDisplayName(session.userId, profile)
      return profile
    }
  }

  /** The profile with the identity and preferences text the cloud renders for this computer. */
  async arkoPersona(signal?: AbortSignal): Promise<ArkmeArkoPersona> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/profile/query',
      { prompt: 'desktop' },
      session,
      signal,
    )
    const profile = arkoProfileFromData(data)
    seedArkoProfileAvatarHint(this.images, session.userId, data, profile)
    this.cacheArkoProfileDisplayName(session.userId, profile)
    return { profile, prompt: stringValue(data.persona_prompt), promptVersion: stringValue(data.persona_version) }
  }

  async arkoEnsureSession(signal?: AbortSignal): Promise<ArkmeArkoSession> {
    const session = await this.runtime.requireSession()
    const latest = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/qa/latest-session',
      { type: ARKO_AGENT_DIRECT_SESSION_TYPE },
      session,
      signal,
    )
    const latestSessionId = numberValue(latest.id)
    if (Number.isSafeInteger(latestSessionId) && latestSessionId > 0) {
      return {
        sessionId: latestSessionId,
        created: false,
        name: stringValue(latest.name).trim() || ARKO_DEFAULT_SESSION_NAME,
      }
    }
    return await this.arkoCreateSession(signal)
  }

  async arkoCreateSession(signal?: AbortSignal, options?: { thread?: boolean }): Promise<ArkmeArkoSession> {
    const session = await this.runtime.requireSession()
    const isThread = options?.thread === true
    const created = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/qa/new-session',
      isThread
        ? { name: '', type: ARKO_AGENT_DIRECT_SESSION_TYPE, lane: 'thread' }
        : { name: ARKO_DEFAULT_SESSION_NAME, type: ARKO_AGENT_DIRECT_SESSION_TYPE },
      session,
      signal,
    )
    const createdSessionId = numberValue(created.session_id)
    if (!Number.isSafeInteger(createdSessionId) || createdSessionId <= 0) {
      throw new ArkmePluginError('arko-session-contract-invalid', 'Arko 会话响应不完整', true, 502)
    }
    return { sessionId: createdSessionId, created: true, name: isThread ? '' : ARKO_DEFAULT_SESSION_NAME }
  }

  async arkoConversationsList(offset = 0, limit = 30, signal?: AbortSignal): Promise<ArkmeArkoConversationPage> {
    const normalizedOffset = Math.trunc(offset)
    const normalizedLimit = Math.trunc(limit)
    if (!Number.isSafeInteger(normalizedOffset) || normalizedOffset < 0
      || !Number.isSafeInteger(normalizedLimit) || normalizedLimit < 1 || normalizedLimit > 50) {
      throw new ArkmePluginError('arko-conversations-invalid', '分支对话查询参数无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    try {
      const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/arko/conversations/list',
        { offset: normalizedOffset, limit: normalizedLimit },
        session,
        signal,
        { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
      )
      return arkoConversationPageFromData(data, normalizedOffset)
    } catch (error) {
      if (error instanceof ArkmePluginError && (error.httpStatus === 404 || error.upstreamStatus === 404)) {
        return {
          items: [],
          hasMore: false,
          nextOffset: normalizedOffset,
          summary: emptyWorkroomSummary(),
          unsupported: true,
        }
      }
      throw error
    }
  }

  async arkoConversationRename(sessionId: number, title: string, signal?: AbortSignal): Promise<{ sessionId: number; title: string }> {
    const normalizedId = Math.trunc(sessionId)
    const trimmed = title.trim()
    if (!Number.isSafeInteger(normalizedId) || normalizedId <= 0 || trimmed === '' || [...trimmed].length > 80) {
      throw new ArkmePluginError('arko-conversation-rename-invalid', '请输入有效的对话名称', false, 400)
    }
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/conversations/rename',
      { session_id: normalizedId, title: trimmed },
      session,
      signal,
    )
    const saved = stringValue(data.title).trim() || trimmed
    return { sessionId: normalizedId, title: saved }
  }

  async arkoConversationDelete(sessionId: number, signal?: AbortSignal): Promise<{ sessionId: number; deleted: true }> {
    const normalizedId = Math.trunc(sessionId)
    if (!Number.isSafeInteger(normalizedId) || normalizedId <= 0) {
      throw new ArkmePluginError('arko-conversation-delete-invalid', '对话标识无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/conversations/delete',
      { session_id: normalizedId },
      session,
      signal,
    )
    return { sessionId: normalizedId, deleted: true }
  }

  async arkoConversationPresence(sessionId: number, viewing: boolean, signal?: AbortSignal): Promise<{ ok: true }> {
    const normalizedId = Math.trunc(sessionId)
    if (!Number.isSafeInteger(normalizedId) || normalizedId <= 0) return { ok: true }
    const session = await this.runtime.requireSession()
    try {
      await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/arko/conversations/presence',
        { session_id: normalizedId, viewing: viewing === true },
        session,
        signal,
      )
    } catch (error) {
      if (error instanceof ArkmePluginError && (error.httpStatus === 404 || error.upstreamStatus === 404)) {
        return { ok: true }
      }
      throw error
    }
    return { ok: true }
  }

  async arkoConversationsMarkRead(sessionIds: readonly number[], signal?: AbortSignal): Promise<{ sessionIds: number[] }> {
    const valid = [...new Set(sessionIds.map(id => Math.trunc(id)).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 50)
    if (valid.length === 0) return { sessionIds: [] }
    const session = await this.runtime.requireSession()
    try {
      await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/arko/conversations/mark-read',
        { session_ids: valid },
        session,
        signal,
      )
    } catch (error) {
      if (error instanceof ArkmePluginError && (error.httpStatus === 404 || error.upstreamStatus === 404)) {
        return { sessionIds: [] }
      }
      throw error
    }
    return { sessionIds: valid }
  }

  /**
   * Opens or reuses an isolated thread session (`lane: "thread"`) for desktop
   * agent delegations so `arkme_arko_ask` never pollutes the user's main Arko
   * conversation or pulls its 128K main history.
   */
  private async arkoEnsureDelegatedSession(
    session: ArkmeSessionCredentials,
    scope: string | undefined,
    name: string | undefined,
    signal?: AbortSignal,
  ): Promise<number> {
    const normalizedScope = scope?.trim()
    const cacheKey = normalizedScope ? `${session.userId}:${normalizedScope}` : undefined
    if (cacheKey !== undefined) {
      const cached = this.delegatedSessions.get(cacheKey)
      if (cached !== undefined) {
        this.delegatedSessions.delete(cacheKey)
        this.delegatedSessions.set(cacheKey, cached)
        return cached
      }
    }
    const sessionName = name?.trim() || ARKO_DELEGATED_SESSION_NAME
    const created = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/qa/new-session',
      { name: sessionName, type: ARKO_AGENT_DIRECT_SESSION_TYPE, lane: 'thread' },
      session,
      signal,
    )
    const createdSessionId = numberValue(created.session_id)
    if (!Number.isSafeInteger(createdSessionId) || createdSessionId <= 0) {
      throw new ArkmePluginError('arko-session-contract-invalid', 'Arko 会话响应不完整', true, 502)
    }
    if (cacheKey !== undefined) {
      const current = await this.runtime.requireSession().catch(() => undefined)
      if (current?.userId === session.userId) {
        if (this.delegatedSessions.size >= ARKO_DELEGATED_SESSION_CACHE_LIMIT) {
          const oldest = this.delegatedSessions.keys().next().value
          if (oldest !== undefined) this.delegatedSessions.delete(oldest)
        }
        this.delegatedSessions.set(cacheKey, createdSessionId)
      }
    }
    return createdSessionId
  }

  async arkoModelCatalog(signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/model/list',
      {},
      session,
      signal,
    )
    return arkoModelCatalogFromData(data)
  }

  async arkoActivateModel(routeKey: string, signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
    const normalized = routeKey.trim()
    if (normalized !== routeKey || !isValidArkoModelRoute(normalized)) {
      throw new ArkmePluginError('arko-model-route-invalid', '请选择有效的 Arko 模型', false)
    }
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/model/activate',
      { route_key: normalized },
      session,
      signal,
    )
    return arkoModelCatalogFromData(data)
  }

  async arkoHistoryPage(
    limit = ARKO_HISTORY_PAGE_LIMIT,
    offset = 0,
    signal?: AbortSignal,
    sessionId?: number,
  ): Promise<ArkmeArkoHistoryPage> {
    const normalizedLimit = Math.min(ARKO_HISTORY_PAGE_LIMIT, Math.max(1, Math.trunc(limit)))
    const normalizedOffset = Math.max(0, Math.trunc(offset))
    const session = await this.runtime.requireSession()
    const payload: Record<string, unknown> = {
      limit: normalizedLimit,
      offset: normalizedOffset,
      session_type: ARKO_AGENT_DIRECT_SESSION_TYPE,
      client_capabilities: ['dsh.arko.images.v1'],
    }
    if (sessionId !== undefined && Number.isSafeInteger(sessionId) && sessionId > 0) {
      payload.session_id = sessionId
    }
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/qa/message-list',
      payload,
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    const rawItems = listValue(data.message_ls)
    const items = await this.projectHistory(rawItems, session)
    const hasMore = rawItems.length === normalizedLimit
    return {
      items,
      hasMore,
      ...(hasMore ? { nextOffset: normalizedOffset + rawItems.length } : {}),
    }
  }

  private historyFacts(rawItems: unknown[], session: ArkmeSessionCredentials, strict = false, maxItems = 50): ArkmeArkoHistoryItem[] {
    if (strict && rawItems.length > maxItems) throw new ArkmePluginError('arko-history-contract-invalid', '历史窗口过大', true, 502)
    const projectedItems = rawItems
      .map(raw => {
        const item = arkoHistoryItemFromData(raw)
        if (item === undefined) {
          if (strict) throw new ArkmePluginError('arko-history-contract-invalid', '历史消息无效', true, 502)
          return undefined
        }
        if (strict) {
          const wire = objectValue(raw)
          if (![1, 2].includes(numberValue(wire.source_type)) || ![1, 2, 3, 4].includes(numberValue(wire.type)) || ![1, 2, 3, 5].includes(item.status)
            || !Number.isSafeInteger(wire.created_at_ms) || !Number.isSafeInteger(wire.order_at_ms)) throw new ArkmePluginError('arko-history-contract-invalid', '历史消息字段不完整', true, 502)
          item.reasoning = ''
          item.createdAtMillis = numberValue(wire.created_at_ms)
          item.sourceType = numberValue(wire.source_type); item.messageType = numberValue(wire.type); item.orderAtMillis = numberValue(wire.order_at_ms)
        }
        const attachments = listValue(objectValue(raw).attachments).map(objectValue).filter(attachment =>
          stringValue(attachment.file_asset_uid) !== ''
          && ARKO_IMAGE_MIME_TYPES.some(mime => mime === attachment.mime_type))
        if (attachments.length === 0) return item
        const blocks = this.images?.project({ media_display_items: attachments.map(attachment => ({ ...attachment, file_kind: 1 })) }, session.userId) ?? []
        // Keep an explicit placeholder if the original is deleted or cannot be resolved.
        const contentBlocks = attachments.map((attachment, sortOrder): ArkmeContentBlock => {
          const block = attachment.availability === 'unavailable' ? undefined : blocks.find(block => block.fileAssetUid === attachment.file_asset_uid)
          return block ? { ...block, sortOrder } : {
            kind: 'image', mediaRef: '', fileAssetUid: stringValue(attachment.file_asset_uid),
            fileName: stringValue(attachment.file_name) || '图片', mimeType: stringValue(attachment.mime_type),
            size: numberValue(attachment.size), sortOrder,
          }
        })
        return { ...item, contentBlocks }
      })
      .filter((item): item is ArkmeArkoHistoryItem => item !== undefined)
    return projectedItems
  }

  private async projectHistory(rawItems: unknown[], session: ArkmeSessionCredentials, strict = false): Promise<ArkmeArkoHistoryItem[]> {
    const projectedItems = this.historyFacts(rawItems, session, strict)
    const conversationRefs = new Map<number, Promise<string>>()
    return await Promise.all(projectedItems.map(async original => {
          const localMarkRef = await this.localMarks.project(original, session.userId)
          const mappedAction = original.clientAction
            ? await this.projectClientAction(original.clientAction, session.userId)
            : undefined
          const item = { ...original, ...(mappedAction ? { clientAction: mappedAction } : {}),
            ...(localMarkRef ? { localMarkRef } : {}),
            ...(strict ? { messageRef: await this.messageRef(session.userId, original.sessionId, original.messageId) } : {}) }
          const action = await this.messageActions?.agentHistoryItem(item, session.userId)
          if (action?.messageActionRef === undefined) return item
          let itemConversationRef = conversationRefs.get(item.sessionId)
          if (itemConversationRef === undefined) {
            itemConversationRef = this.messageActions!.agentConversationRef(session.userId, item.sessionId)
            conversationRefs.set(item.sessionId, itemConversationRef)
          }
          return { ...item, ...action, messageActionConversationRef: await itemConversationRef }
        }))

  }

  private historyBody(query: ArkmeArkoHistoryQuery): Record<string, unknown> {
    const limit = query.limit ?? 50, direction = query.direction ?? 'desc'
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !['asc', 'desc'].includes(direction)
      || (query.role !== undefined && query.role !== 'user' && query.role !== 'assistant')
      || (query.lane !== undefined && query.lane !== 'main' && query.lane !== 'session')
      || (query.sessionId !== undefined && (!Number.isSafeInteger(query.sessionId) || query.sessionId <= 0))
      || (query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length > 4096))
      || [query.startAtMillis, query.endAtMillis].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0))) {
      throw new ArkmePluginError('arko-history-invalid', '历史查询参数无效', false, 400)
    }
    return {
      limit,
      direction,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      ...(query.role ? { role: query.role === 'user' ? 2 : 3 } : {}),
      ...(query.startAtMillis === undefined ? {} : { start_at: query.startAtMillis }),
      ...(query.endAtMillis === undefined ? {} : { end_at: query.endAtMillis }),
      ...(query.sessionId !== undefined
        ? { session_id: query.sessionId, ...(query.lane === undefined ? {} : { lane: query.lane }) }
        : query.lane === undefined ? {} : { lane: query.lane }),
    }
  }
  private async messageRef(userId: number, sessionId: number, messageId: number): Promise<string> {
    return this.historyCodec.seal('arkme-arko-message-v1', { environment: this.runtime.config.environment, userId, sessionId, messageId, expiresAtMillis: Date.now() + 24 * 60 * 60_000 })
  }
  private historyContinuation(data: Record<string, unknown>) {
    const hasMore = data.has_more === true, nextCursor = optionalString(data.next_cursor)
    if (typeof data.has_more !== 'boolean' || (hasMore && !nextCursor) || !Number.isSafeInteger(data.scanned) || numberValue(data.scanned) < 0 || numberValue(data.scanned) > 500 || data.consistency !== 'live') {
      throw new ArkmePluginError('arko-history-contract-invalid', '历史分页响应不完整', true, 502)
    }
    return { hasMore, ...(hasMore ? { nextCursor: nextCursor! } : {}), scanned: numberValue(data.scanned), consistency: 'live' as const }
  }
  async arkoLifecycle(refs: readonly string[] = [], signal?: AbortSignal) { return this.lifecycle.query(refs, signal) }
  async arkoChangeLifecycle(command: ArkmeArkoLifecycleCommand, signal?: AbortSignal) { return this.lifecycle.change(command, signal) }
  async arkoRecentlyDeleted(cursor?: string, signal?: AbortSignal) { return this.lifecycle.recent(cursor, signal) }
  async arkoMessages(query: ArkmeArkoHistoryQuery = {}, signal?: AbortSignal): Promise<ArkmeArkoMessagePage> {
    return this.runtime.runCompositeOwnerRead('arko.messages', { ...query }, scoped => this.readMessages(query, scoped), signal, query.cursor ? 'background-read' : 'interactive-read')
  }
  async arkoSearch(query: ArkmeArkoSearchQuery, signal?: AbortSignal): Promise<ArkmeArkoSearchPage> {
    return this.runtime.runCompositeOwnerRead('arko.search', { ...query }, scoped => this.readSearch(query, scoped), signal, query.cursor ? 'background-read' : 'interactive-read')
  }
  async arkoContext(query: ArkmeArkoContextQuery, signal?: AbortSignal): Promise<ArkmeArkoContextWindow> {
    return this.runtime.runCompositeOwnerRead('arko.context', { ...query }, scoped => this.readContext(query, scoped), signal)
  }
  private async readMessages(query: ArkmeArkoHistoryQuery = {}, signal?: AbortSignal): Promise<ArkmeArkoMessagePage> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>('/api/v1/arko/messages/query', this.historyBody(query), session, signal,
      { lane: query.cursor ? 'background-read' : 'interactive-read', bypassCache: true, cacheMs: 0 })
    const items = await this.projectHistory(listValue(data.items), session, true)
    return { items, ...this.historyContinuation(data), ...(optionalString(data.before_cursor) ? { beforeCursor: stringValue(data.before_cursor) } : {}), ...(optionalString(data.after_cursor) ? { afterCursor: stringValue(data.after_cursor) } : {}) }
  }
  private async readSearch(query: ArkmeArkoSearchQuery, signal?: AbortSignal): Promise<ArkmeArkoSearchPage> {
    if (typeof query.keyword !== 'string' || query.keyword.trim() === '' || [...query.keyword.trim()].length > 200) throw new ArkmePluginError('arko-history-invalid', '请输入不超过 200 字的搜索词', false, 400)
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>('/api/v1/arko/messages/search', { ...this.historyBody(query), keyword: query.keyword.trim() }, session, signal,
      { lane: query.cursor ? 'background-read' : 'interactive-read', bypassCache: true, cacheMs: 0 })
    if (!Array.isArray(data.items) || data.items.length > 50) throw new ArkmePluginError('arko-history-contract-invalid', '搜索响应无效', true, 502)
    const items = await Promise.all(data.items.map(async raw => {
      const item = objectValue(raw)
      if (!Number.isSafeInteger(item.id) || numberValue(item.id) < 1 || !Number.isSafeInteger(item.session_id) || numberValue(item.session_id) < 1
        || ![2, 3].includes(numberValue(item.role)) || ![1, 2, 3, 5].includes(numberValue(item.status)) || typeof item.snippet !== 'string' || item.snippet.length > 1024 || typeof item.created_at_ms !== 'number' || typeof item.order_at_ms !== 'number') throw new ArkmePluginError('arko-history-contract-invalid', '搜索响应无效', true, 502)
      return { messageKey: `${numberValue(item.session_id)}:${numberValue(item.id)}`, messageRef: await this.messageRef(session.userId, numberValue(item.session_id), numberValue(item.id)), role: item.role === 2 ? 'user' as const : 'assistant' as const,
        snippet: item.snippet, createdAtMillis: item.created_at_ms, orderAtMillis: item.order_at_ms, status: numberValue(item.status) }
    }))
    return { items, ...this.historyContinuation(data) }
  }
  private async readContext(query: ArkmeArkoContextQuery, signal?: AbortSignal): Promise<ArkmeArkoContextWindow> {
    const before = query.before ?? 20, after = query.after ?? 20
    if (!Number.isInteger(before) || !Number.isInteger(after) || before < 0 || after < 0 || before + after > 49 || typeof query.messageRef !== 'string') throw new ArkmePluginError('arko-history-invalid', '上下文窗口参数无效', false, 400)
    const session = await this.runtime.requireSession(), ref = await this.historyCodec.open('arkme-arko-message-v1', query.messageRef)
    if (ref.userId !== session.userId || numberValue(ref.expiresAtMillis) <= Date.now() || !Number.isSafeInteger(ref.messageId) || !Number.isSafeInteger(ref.sessionId)) throw new ArkmePluginError('arko-message-unavailable', '消息已不可查看，请重新搜索', false, 404)
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/messages/context',
      {
        session_id: ref.sessionId,
        message_id: ref.messageId,
        before,
        after,
        ...(query.lane === undefined ? {} : { lane: query.lane }),
      },
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    const items = await this.projectHistory(listValue(data.items), session, true)
    if (typeof data.has_before !== 'boolean' || typeof data.has_after !== 'boolean'
      || (data.has_before && !optionalString(data.before_cursor)) || (data.has_after && !optionalString(data.after_cursor))
      || !items.some(item => item.sessionId === ref.sessionId && item.messageId === ref.messageId)) throw new ArkmePluginError('arko-history-contract-invalid', '上下文响应不完整', true, 502)
    const anchor = items.find(item => item.sessionId === ref.sessionId && item.messageId === ref.messageId)!
    anchor.messageRef = query.messageRef
    return { items, anchorMessageRef: query.messageRef, hasBefore: data.has_before, hasAfter: data.has_after,
      ...(data.has_before ? { beforeCursor: stringValue(data.before_cursor) } : {}), ...(data.has_after ? { afterCursor: stringValue(data.after_cursor) } : {}) }
  }
  async arkoExport(signal?: AbortSignal, onProgress?: (progress: ArkmeArkoExportProgress) => void): Promise<ArkmeArkoExport> {
    const session = await this.runtime.requireSession()
    const name = this.arkoProfileDisplayNameCache.get(session.userId)?.displayName ?? 'Arko'
    const fileName = `${name.replace(/[\\/:*?"<>|\r\n]/g, '_')}-对话-${new Date().toISOString().slice(0, 10)}.md`
    let lastProgress = 0
    const report = (progress: ArkmeArkoExportProgress, force = false) => {
      const now = Date.now()
      if (force || now - lastProgress >= 100) {
        lastProgress = now
        try { onProgress?.(progress) } catch { /* Progress observers cannot affect export integrity. */ }
      }
    }
    report({ count: 0 }, true)
    const result = await this.generated.create(session.userId, fileName,
      write => this.runtime.intelligentExportStream(session, (body, streamSignal) => consumeArkoExport(body, streamSignal, write, name, report), signal), signal)
    report({ count: result.result }, true)
    return { ...result.file, count: result.result }
  }
  async actionMessages(anchors: readonly { sessionId: number; messageId: number }[], userId: number, signal?: AbortSignal): Promise<ArkmeArkoHistoryItem[]> {
    return this.runtime.runCompositeOwnerRead('arko.action-messages', { anchors }, async scoped => {
      const session = await this.runtime.requireSession()
      if (session.userId !== userId) throw new ArkmePluginError('arko-account-changed', '账号已切换，请重新读取', false, 409)
      const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>('/api/v1/arko/messages/details',
        { anchors: anchors.map(anchor => ({ session_id: anchor.sessionId, message_id: anchor.messageId })) }, session, scoped,
        { lane: 'interactive-read', bypassCache: true, cacheMs: 0 })
      if (!Array.isArray(data.items)) throw new ArkmePluginError('arko-history-contract-invalid', '消息读取不完整', true, 502)
      return this.historyFacts(data.items, session, true, 100)
    }, signal)
  }
  async readGeneratedFile(ref: string) { return this.generated.read(ref) }

  async arkoAsk(
    text: string,
    options: {
      sessionId?: number
      clientTurnUid?: string
      waitMillis?: number
      modelRouteKey?: string
      thinkingMode?: ArkmeArkoThinkingMode
      executionMode?: ArkmeArkoExecutionMode
      selfRuntimeRef?: string
      localEngineState?: ArkmeArkoLocalEngineState
      executionModesSupported?: boolean
      replyToRunUid?: string
      replyToAssistantMsgId?: number
      imageFileRefs?: readonly string[]
      inputFileRef?: string
      expectedUserId?: number
      delegated?: {
        scope?: string
        name?: string
      }
      delegatedCreationSource?: import('../creation-context.js').DelegatedCreationSource
      companionScreenContext?: Record<string, unknown>
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeArkoAskResult> {
    const session = await this.runtime.requireSession()
    if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) {
      throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
    }
    const clientTurnUid=options.clientTurnUid?.trim() || randomUUID()
    const previous=await this.runtime.stateStore.arkoTurn(session.userId,clientTurnUid)
    if (previous!==undefined) {
      const turn=previous.turn
      if (turn.text!==text || (options.sessionId!==undefined && turn.sessionId!==options.sessionId)
        || JSON.stringify(turn.images?.map(file=>file.fileRef) ?? [])!==JSON.stringify(options.imageFileRefs ?? [])
        || (turn.inputFile?.fileRef ?? '')!==(options.inputFileRef?.trim() ?? '')
        || turn.replyToRunUid!==(options.replyToRunUid?.trim() || undefined)
        || turn.replyToAssistantMsgId!==options.replyToAssistantMsgId
        || (options.modelRouteKey!==undefined && turn.modelRouteKey!==options.modelRouteKey)) {
        throw new ArkmePluginError('arko-turn-conflict','本轮发送内容已冻结，请确认原请求结果',false)
      }
      if (previous.request!==undefined) return this.postArkoTurn(session,previous,options.waitMillis,options.signal)
    }
    const sessionId = previous?.turn.sessionId
      ?? options.sessionId
      ?? (options.delegated !== undefined
        ? await this.arkoEnsureDelegatedSession(session, options.delegated.scope, options.delegated.name, options.signal)
        : (await this.arkoEnsureSession(options.signal)).sessionId)
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const replyToRunUid = options.replyToRunUid?.trim() ?? ''
    const replyToAssistantMsgId = options.replyToAssistantMsgId
    const hasContinuationRun = replyToRunUid !== ''
    const hasContinuationMessage = replyToAssistantMsgId !== undefined
      && Number.isSafeInteger(replyToAssistantMsgId) && replyToAssistantMsgId > 0
    if (hasContinuationRun !== hasContinuationMessage) {
      throw new ArkmePluginError('arko-continuation-invalid', 'Arko 续接参数不完整', false)
    }
    const modelRouteKey = previous?.turn.modelRouteKey ?? options.modelRouteKey?.trim() ?? ''
    if (hasContinuationRun && modelRouteKey !== '') {
      throw new ArkmePluginError('arko-continuation-model-invalid', '继续 Arko 任务时不能切换模型', false)
    }
    if (modelRouteKey !== '' && !isValidArkoModelRoute(modelRouteKey)) {
      throw new ArkmePluginError('arko-model-route-invalid', '请选择有效的 Arko 模型', false)
    }
    const imageFileRefs = options.imageFileRefs ?? []
    const inputFileRef = options.inputFileRef?.trim() ?? ''
    if (imageFileRefs.length > 0 && inputFileRef !== '') {
      throw new ArkmePluginError('arko-attachment-conflict', '单条消息不能同时附加图片组和文件，请分开发送', false, 400)
    }
    let attachments: ArkmeUploadedAsset[] = []
    let files: ArkmeLocalFile[] = previous?.turn.images ?? []
    let inputFile: ArkmeLocalFile | undefined = previous?.turn.inputFile
    let uploadedInputFile: ArkmeUploadedAsset | undefined
    if (imageFileRefs.length > 0) {
      if (hasContinuationRun && !(await this.arkoRunStatus(sessionId,replyToRunUid,options.signal)).imageInputSupported) {
        throw new ArkmePluginError('arko-image-continuation-unavailable','当前任务使用的模型不支持图片，图片已保留',false)
      }
      if (imageFileRefs.length > 9 || new Set(imageFileRefs).size !== imageFileRefs.length
        || imageFileRefs.some(ref => !/^arkme-file-v1\.[0-9a-f-]{36}$/.test(ref))) {
        throw new ArkmePluginError('arko-image-invalid', '请选择有效的图片附件', false)
      }
      // A cached UI capability must not allow an obsolete backend to accept text only.
      const catalog = hasContinuationRun ? undefined : await this.arkoModelCatalog(options.signal)
      const capability = catalog === undefined
        ? { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 20*1024*1024, maxTotalBytes: 180*1024*1024, mimeTypes: [...ARKO_IMAGE_MIME_TYPES] }
        : catalog.options.find(option => option.routeKey === (modelRouteKey || catalog.effectiveRouteKey))?.imageInput
      if (capability === undefined || this.images === undefined) {
        throw new ArkmePluginError('arko-images-unavailable', arkoImageInputError(undefined, [{ mimeType: '', size: 0, fileName: '' }])!, false)
      }
      files = await Promise.all(imageFileRefs.map(async ref => (await this.images!.read(ref)).file))
      const invalid = arkoImageInputError(capability, files)
      if (invalid !== undefined) throw new ArkmePluginError('arko-image-invalid', invalid, false)
      const turn=previous?.turn ?? this.newPendingTurn(session.userId,sessionId,clientTurnUid,text,files,modelRouteKey,replyToRunUid,replyToAssistantMsgId)
      if (this.images.withReferences===undefined) throw new ArkmePluginError('arko-recovery-unavailable','当前插件缺少可靠图片恢复能力，请更新插件',false)
      await this.images.withReferences(imageFileRefs,session.userId,()=>this.runtime.stateStore.prepareArkoTurn(session.userId,turn))
      attachments = await this.images.upload(imageFileRefs, options.signal)
      if (attachments.length !== imageFileRefs.length) throw new ArkmePluginError('arko-image-upload-incomplete', '图片上传未完成，请重试', true)
      if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
    } else if (inputFileRef !== '') {
      if (!/^arkme-file-v1\.[0-9a-f-]{36}$/.test(inputFileRef)) {
        throw new ArkmePluginError('arko-file-invalid', '请选择有效的文件附件', false, 400)
      }
      if (this.images === undefined) {
        throw new ArkmePluginError('arko-files-unavailable', '当前环境暂不支持文件附件上传', false)
      }
      inputFile = (await this.images.read(inputFileRef)).file
      if (!isAllowedArkoInputFileMime(inputFile.mimeType)) {
        throw new ArkmePluginError('arko-file-invalid', '暂不支持该文件类型（支持 PDF/Word/Excel/PPT/TXT/MD/CSV/JSON/ZIP/音视频）', false, 400)
      }
      if (inputFile.size <= 0 || inputFile.size > ARKO_INPUT_FILE_MAX_BYTES) {
        throw new ArkmePluginError('arko-file-invalid', '文件为空或超过 100 MiB 限制', false, 400)
      }
      const turn = previous?.turn ?? this.newPendingTurn(session.userId, sessionId, clientTurnUid, text, [], modelRouteKey, replyToRunUid, replyToAssistantMsgId, inputFile)
      if (this.images.withReferences === undefined) {
        throw new ArkmePluginError('arko-recovery-unavailable', '当前插件缺少可靠文件恢复能力，请更新插件', false)
      }
      await this.images.withReferences([inputFileRef], session.userId, () => this.runtime.stateStore.prepareArkoTurn(session.userId, turn))
      const uploadedList = await this.images.upload([inputFileRef], options.signal)
      uploadedInputFile = uploadedList[0]
      if (!uploadedInputFile?.fileAssetUid) {
        throw new ArkmePluginError('arko-file-upload-incomplete', '文件上传未完成，请重试', true)
      }
      if ((await this.runtime.requireSession()).userId !== session.userId) {
        throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
      }
    }
    const delegatedScope = options.delegated?.scope?.trim()
    const extra = options.delegated === undefined
      ? '{}'
      : JSON.stringify({
          source: 'dsh_agent',
          ...(delegatedScope ? { dsh_session_id: delegatedScope } : {}),
        })
    const clientContext = this.desktopClientContext(
      options.executionModesSupported === true
        ? {
            selfRuntimeRef: options.selfRuntimeRef,
            localEngineState: options.localEngineState,
          }
        : undefined,
    )
    const sanitizedScreenContext = sanitizeDesktopCompanionScreenContext(options.companionScreenContext)
    const thinkingMode = options.thinkingMode !== undefined && isValidArkoThinkingMode(options.thinkingMode)
      ? options.thinkingMode
      : undefined
    const executionMode = options.executionModesSupported === true
      && options.executionMode !== undefined
      && isValidArkoExecutionMode(options.executionMode)
      ? options.executionMode
      : undefined
    const body: Record<string, unknown> = {
      model: 2,
      session_id: sessionId,
      content: text,
      extra,
      ...(timezone === undefined || timezone.trim() === '' ? {} : { tz_inna: timezone.trim() }),
      client_turn_uid:clientTurnUid,
      ...(hasContinuationRun ? {
        reply_to_run_uid: replyToRunUid,
        reply_to_assistant_msg_id: replyToAssistantMsgId,
      } : {}),
      client_capabilities: [
        'dsh.arko.v1',
        ...(options.delegated === undefined ? ['screen_screenshot_share.v1', 'call_start.v1'] : []),
        ...(attachments.length ? ['dsh.arko.images.v1'] : []),
        ...(uploadedInputFile ? ['dsh.arko.input-attachment.v1'] : []),
      ],
      ...(clientContext === undefined ? {} : { client_context: clientContext }),
      ...(thinkingMode === undefined ? {} : { thinking_mode: thinkingMode }),
      ...(executionMode === undefined ? {} : { execution_mode: executionMode }),
      ...(sanitizedScreenContext === undefined ? {} : { companion_screen_context: sanitizedScreenContext }),
      ...(options.delegatedCreationSource === undefined ? {} : { delegated_creation_source: options.delegatedCreationSource }),
      ...(attachments.length === 0 ? {} : {
        attachments_protocol_version: 1,
        attachments: attachments.map(asset => ({ type: 'image', file_asset_uid: asset.fileAssetUid,
          file_name: asset.fileName, mime_type: asset.mimeType, size: asset.size })),
      }),
      ...(uploadedInputFile === undefined ? {} : {
        input_attachment: {
          type: 'file',
          file_asset_uid: uploadedInputFile.fileAssetUid,
        },
      }),
    }
    if (modelRouteKey !== '') body.model_route_key = modelRouteKey
    const turn=previous?.turn ?? this.newPendingTurn(session.userId,sessionId,clientTurnUid,text,files,modelRouteKey,replyToRunUid,replyToAssistantMsgId,inputFile)
    await this.runtime.stateStore.prepareArkoTurn(session.userId,turn,body)
    return this.postArkoTurn(session,{turn,request:body},options.waitMillis,options.signal)
  }

  private newPendingTurn(userId:number,sessionId:number,clientTurnUid:string,text:string,images:ArkmeLocalFile[],modelRouteKey:string,replyToRunUid:string,replyToAssistantMsgId?:number,inputFile?:ArkmeLocalFile):ArkmeArkoPendingTurn {
    return {userId,sessionId,clientTurnUid,text,...(images.length?{images}:{}),...(inputFile?{inputFile}:{}),createdAtMillis:Date.now(),localUserMessageId:randomUUID(),localAssistantMessageId:randomUUID(),
      ...(replyToRunUid ? {replyToRunUid,replyToAssistantMsgId:replyToAssistantMsgId!} : modelRouteKey ? {modelRouteKey} : {})}
  }
  async arkoPendingTurns(expectedUserId?:number):Promise<ArkmeArkoPendingTurn[]> {
    const session=await this.runtime.requireSession()
    if (expectedUserId!==undefined && session.userId!==expectedUserId) throw new ArkmePluginError('arko-account-changed','账号已切换',false)
    return this.runtime.stateStore.arkoPendingTurns(session.userId)
  }
  async arkoPrepareTurn(turn:ArkmeArkoPendingTurn):Promise<void> {
    const session=await this.runtime.requireSession()
    if (!isValidArkoPendingTurn(turn,session.userId)) throw new ArkmePluginError('arko-turn-invalid','Arko 待确认消息无效',false)
    const refs=[...(turn.images?.map(file=>file.fileRef) ?? []), ...(turn.inputFile ? [turn.inputFile.fileRef] : [])]
    if (refs.length) {
      if (!this.images?.withReferences) throw new ArkmePluginError('arko-recovery-unavailable','可靠附件恢复能力不可用',false)
      await this.images.withReferences(refs,session.userId,()=>this.runtime.stateStore.prepareArkoTurn(session.userId,turn))
    } else await this.runtime.stateStore.prepareArkoTurn(session.userId,turn)
  }
  async arkoAcknowledgeTurn(uid:string,expectedUserId?:number):Promise<void> {
    const session=await this.runtime.requireSession()
    if (expectedUserId!==undefined && session.userId!==expectedUserId) throw new ArkmePluginError('arko-account-changed','账号已切换',false)
    await this.runtime.stateStore.acknowledgeArkoTurn(session.userId,uid)
  }
  private async postArkoTurn(session:ArkmeSessionCredentials,stored:ArkmeArkoStoredTurn,waitMillis?:number,signal?:AbortSignal):Promise<ArkmeArkoAskResult> {
    const rawBody=stored.request!,sessionId=stored.turn.sessionId
    const existingCaps = Array.isArray(rawBody.client_capabilities)
      ? rawBody.client_capabilities.filter((v): v is string => typeof v === 'string')
      : []
    const clientCapabilities = existingCaps.includes('appearance_theme.v1')
      ? existingCaps
      : [...existingCaps, 'appearance_theme.v1']
    const body: Record<string, unknown> = { ...rawBody, client_capabilities: clientCapabilities }
    if ((await this.runtime.requireSession()).userId!==stored.turn.userId) throw new ArkmePluginError('arko-account-changed','账号已切换，本次发送已取消',false)
    const accepted = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      body.input_attachment !== undefined
        ? '/api/v1/qa/new-msg-v4'
        : Array.isArray(body.attachments) && body.attachments.length
          ? '/api/v1/qa/new-msg-v3'
          : '/api/v1/qa/new-msg-v2',
      body,
      session,
      signal,
    ).catch(async error => {
      if (!(error instanceof ArkmePluginError)
        || !ARKO_TURN_DEFINITIVE_REJECTION_CODES.has(error.code)) throw error
      // These intake errors prove the turn was never accepted. Release its
      // frozen request so that the user can change the model or attachments.
      await this.runtime.stateStore.acknowledgeArkoTurn(stored.turn.userId, stored.turn.clientTurnUid).catch(() => undefined)
      if (error.code === 'arkme-code-1108') {
        throw new ArkmePluginError('arko-history-changed', '对话历史已更改，本次未发送；请刷新后重新发送', false, 409)
      }
      throw new ArkmePluginError(error.code, error.message, false)
    })
    const userMsgId = numberValue(accepted.user_msg_id)
    const assistantMsgId = numberValue(accepted.assistant_msg_id)
    const acceptedSessionId = numberValue(accepted.session_id) || sessionId
    if (!Number.isSafeInteger(acceptedSessionId) || acceptedSessionId <= 0
      || !Number.isSafeInteger(userMsgId) || userMsgId <= 0
      || !Number.isSafeInteger(assistantMsgId) || assistantMsgId <= 0) {
      throw new ArkmePluginError('arko-ask-contract-invalid', 'Arko 消息响应不完整', true, 502)
    }
    const runUid = stringValue(accepted.run_uid).trim()
    if (runUid === '') {
      throw new ArkmePluginError('arko-ask-contract-invalid', 'Arko 消息响应缺少运行标识', true, 502)
    }
    // The server receipt is authoritative even if the local acknowledgement
    // cannot reach disk. Retaining the frozen intent is safe: replay returns
    // this same accepted turn and never creates a second user message.
    try {
      await this.runtime.stateStore.acknowledgeArkoTurn(stored.turn.userId,stored.turn.clientTurnUid)
    } catch { /* Recover the accepted turn through its original identity. */ }
    let events: { events: string[]; timedOut: boolean }
    try {
      events = await this.authenticatedIntelligentSseEvents(
        '/api/v1/qa/stream-v2',
        { session_id: acceptedSessionId, user_msg_id: userMsgId, assistant_msg_id: assistantMsgId },
        waitMillis ?? 25_000,
        session,
        signal,
      )
    } catch (error) {
      if (error instanceof ArkmePluginError && error.code === 'arko-stream-cancelled') throw error
      // The run is already durable once new-msg-v2 succeeds. Preserve its identity so
      // callers recover through the status endpoint instead of submitting it again.
      events = { events: [], timedOut: true }
    }
    const projected = this.projectArkoStreamEvents({
      userId: session.userId,
      sessionId: acceptedSessionId,
      userMsgId,
      assistantMsgId,
      runUid,
      initialStatus: 'queued',
      events: events.events,
      timedOut: events.timedOut,
    })
    if (projected.run?.clientAction) {
      const mappedAction = await this.projectClientAction(projected.run.clientAction, session.userId)
      if (mappedAction) {
        return { ...projected, run: { ...projected.run, clientAction: mappedAction } }
      }
    }
    return projected
  }

  private cachedPluginVersion: string | null | undefined = undefined

  desktopClientContext(runtimeContext?: {
    selfRuntimeRef?: string | undefined
    localEngineState?: string | undefined
  }): ArkmeDesktopClientContext | undefined {
    if (this.cachedPluginVersion === undefined) {
      try {
        this.cachedPluginVersion = readInstalledPluginVersion()
      } catch {
        this.cachedPluginVersion = null
      }
    }
    // 桌面 DSH 以插件自身 package.json 语义版本号（app_version）与宿主版本（host_version）作为唯一版本标识，
    // 宿主 Harness 环境合同仅注入 ARKME_APP_VERSION（已透传至 runtime.config.appVersion），不依赖未注入的构建号环境变量。
    return buildDesktopClientContext({
      platform: process.platform,
      pluginVersion: this.cachedPluginVersion ?? undefined,
      hostVersion: this.runtime.config.appVersion,
      environment: this.runtime.config.environment,
      selfRuntimeRef: runtimeContext?.selfRuntimeRef,
      localEngineState: runtimeContext?.localEngineState,
    })
  }

  async arkoProductGuide(
    query: ArkmeProductGuideQuery = {},
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    const payload = normalizeProductGuideQueryPayload(query, this.desktopClientContext())
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/product-guide/query',
      payload,
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    if (!data || typeof data !== 'object' || data.ok !== true) {
      throw new ArkmePluginError('arko-product-guide-invalid', '产品指南查询响应无效', true, 502)
    }
    return data
  }

  async arkoRunStatus(sessionId: number, runUid: string, signal?: AbortSignal): Promise<ArkmeArkoRunStatus> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/runs/status',
      { session_id: sessionId, run_uid: runUid.trim() },
      session,
      signal,
    )
    const status = stringValue(data.status).trim()
    const normalizedRunUid = stringValue(data.run_uid).trim() || runUid.trim()
    const sequence = numberValue(data.sequence)
    const surfaceAssistantMsgId = numberValue(data.surface_assistant_msg_id)
    const rawClientAction = optionalRecord(data.client_action)
    const clientAction = await this.projectClientAction(rawClientAction, session.userId)
    if (normalizedRunUid !== runUid.trim() || !ARKO_RUN_STATUSES.has(status)
      || !Number.isSafeInteger(sequence) || sequence < 0
      || !Number.isSafeInteger(surfaceAssistantMsgId) || surfaceAssistantMsgId <= 0) {
      throw new ArkmePluginError('arko-run-status-contract-invalid', 'Arko 运行状态响应不完整', true, 502)
    }
    return {
      sessionId,
      runUid: normalizedRunUid,
      status,
      sequence,
      surfaceAssistantMsgId,
      retryable: booleanValue(data.retryable),
      imageInputSupported:booleanValue(data.image_input_supported),
      ...(stringValue(data.error_code).trim() === '' ? {} : { errorCode: stringValue(data.error_code).trim() }),
      ...(stringValue(data.retry_of_run_uid).trim() === '' ? {} : { retryOfRunUid: stringValue(data.retry_of_run_uid).trim() }),
      ...(clientAction === undefined ? {} : { clientAction }),
    }
  }

  async arkoCancel(
    sessionId: number,
    assistantMsgId: number,
    runUid: string,
    signal?: AbortSignal,
  ): Promise<ArkmeArkoCancelResult> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/runs/cancel',
      { session_id: sessionId, assistant_msg_id: assistantMsgId, run_uid: runUid.trim() },
      session,
      signal,
    )
    const status = stringValue(data.status).trim()
    const normalizedRunUid = stringValue(data.run_uid).trim() || runUid.trim()
    if (normalizedRunUid === '' || status === '') {
      throw new ArkmePluginError('arko-cancel-contract-invalid', 'Arko 取消响应不完整', true, 502)
    }
    return { sessionId, assistantMsgId, runUid: normalizedRunUid, status }
  }

  async arkoCompanionEligibility(
    domain: 'desktop' | 'web' = 'desktop',
    signal?: AbortSignal,
  ): Promise<{ eligible: boolean; killSwitch: boolean }> {
    const normalized = domain === 'web' ? 'web' : 'desktop'
    try {
      const session = await this.runtime.requireSession()
      const data = await this.runtime.authenticatedIntelligentGet<Record<string, unknown>>(
        `/api/v1/companion/live/eligibility?domain=${normalized}`,
        session,
        signal,
        { lane: 'interactive-read', cacheMs: 30_000 },
      )
      const killSwitch = booleanValue(data.kill_switch)
      const eligible = data.eligible !== false && !killSwitch
      return { eligible, killSwitch }
    } catch (error) {
      if (
        error instanceof ArkmePluginError &&
        (['auth-http-401', 'auth-http-403', 'arkme-code-1004'].includes(error.code) ||
          error.httpStatus === 403 ||
          error.httpStatus === 404 ||
          error.upstreamStatus === 403 ||
          error.upstreamStatus === 404)
      ) {
        return { eligible: false, killSwitch: false }
      }
      return { eligible: true, killSwitch: false }
    }
  }

  async arkoSubmitClientAction(input: {
    sessionId: number
    assistantMsgId: number
    runUid: string
    actionUid: string
    resultUid?: string
    toolCallId: string
    toolName: string
    clientActionKind: string
    clientResult: Record<string, unknown>
  }, signal?: AbortSignal): Promise<{ ok: true }> {
    const session = await this.runtime.requireSession()
    await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/runs/client-action/result',
      {
        session_id: input.sessionId,
        assistant_msg_id: input.assistantMsgId,
        run_uid: input.runUid.trim(),
        action_uid: input.actionUid.trim(),
        result_uid: (input.resultUid?.trim() || randomUUID()),
        tool_call_id: input.toolCallId.trim(),
        tool_name: input.toolName.trim(),
        client_action_kind: input.clientActionKind.trim(),
        client_result: input.clientResult,
      },
      session,
      signal,
    )
    return { ok: true }
  }

  /**
   * Isolated TaskProtocol / Conversational Form session proxy for desktop, web.jiwo.cc,
   * and desktop miniapp-host Arko floating windows.
   * SECURITY: Strictly forwards to /api/v1/tasks/sessions/* without main-chat session_id,
   * companion_screen_context, or client_capabilities so the memory firewall & Consent Air-Gap remain intact.
   */
  async arkoTaskSession(
    input: {
      action:
        | 'meta'
        | 'startByCode'
        | 'detail'
        | 'message'
        | 'consent'
        | 'privacyIsolate'
        | 'defer'
        | 'confirmPrepare'
        | 'confirmSubmit'
        | 'myList'
        | 'mySubmission'
      shareCode?: string
      instanceUid?: string
      submissionUid?: string
      objectiveId?: string
      committed?: boolean
      expectedVersion?: number
      expectedUserId?: number
      respondentMode?: 'host_user' | 'host_isolated'
      forceRestart?: boolean
      includeMessages?: boolean
      isolate?: boolean
      text?: string
      confirmHash?: string
      saveToMemory?: boolean
      tab?: string
      beforeCreatedAt?: number
      beforeInstanceUid?: string
      limit?: number
      waitMillis?: number
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    if (
      typeof input.expectedUserId === 'number' &&
      Number.isSafeInteger(input.expectedUserId) &&
      input.expectedUserId > 0 &&
      session.userId !== input.expectedUserId
    ) {
      throw new ArkmePluginError('arko-account-changed', '账号已切换，请重新操作', false, 409)
    }

    const codePattern = /^[A-Za-z0-9_-]{6,32}$/
    switch (input.action) {
      case 'meta': {
        const code = (input.shareCode || '').trim()
        if (!codePattern.test(code)) {
          throw new ArkmePluginError('invalid-task-code', '表单分享码格式无效', false, 400)
        }
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          `/api/public/v1/tasks/${encodeURIComponent(code)}/meta`,
          {},
          session,
          signal,
        )
      }
      case 'startByCode': {
        const code = (input.shareCode || '').trim()
        if (!codePattern.test(code)) {
          throw new ArkmePluginError('invalid-task-code', '表单分享码格式无效', false, 400)
        }
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/start-by-code',
          {
            share_code: code,
            ...(input.respondentMode ? { respondent_mode: input.respondentMode } : {}),
            ...(input.forceRestart ? { force_restart: true } : {}),
          },
          session,
          signal,
        )
      }
      case 'detail': {
        const uid = (input.instanceUid || '').trim()
        if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/detail',
          { instance_uid: uid, include_messages: input.includeMessages !== false },
          session,
          signal,
        )
      }
      case 'consent': {
        const uid = (input.instanceUid || '').trim()
        const objId = (input.objectiveId || '').trim()
        if (!uid || !objId) throw new ArkmePluginError('invalid-task-consent', '缺少任务实例或授权项 ID', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/consent',
          {
            instance_uid: uid,
            ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
            objective_id: objId,
            committed: input.committed === true,
          },
          session,
          signal,
        )
      }
      case 'privacyIsolate': {
        const uid = (input.instanceUid || '').trim()
        if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/privacy/isolate',
          {
            instance_uid: uid,
            ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
            isolate: input.isolate === true,
          },
          session,
          signal,
        )
      }
      case 'defer': {
        const uid = (input.instanceUid || '').trim()
        if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/defer',
          {
            instance_uid: uid,
            ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
          },
          session,
          signal,
        )
      }
      case 'confirmPrepare': {
        const uid = (input.instanceUid || '').trim()
        if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/confirm/prepare',
          {
            instance_uid: uid,
            ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
          },
          session,
          signal,
        )
      }
      case 'confirmSubmit': {
        const uid = (input.instanceUid || '').trim()
        const hash = (input.confirmHash || '').trim()
        if (!uid || !hash) throw new ArkmePluginError('invalid-task-confirm', '缺少任务实例或确认摘要', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/confirm/submit',
          {
            instance_uid: uid,
            ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
            confirm_hash: hash,
            ...(typeof input.saveToMemory === 'boolean' ? { save_to_memory: input.saveToMemory } : {}),
          },
          session,
          signal,
        )
      }
      case 'myList': {
        const safeLimit =
          typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
            ? Math.min(50, Math.max(1, Math.trunc(input.limit)))
            : undefined
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/my-list',
          {
            ...(input.tab ? { tab: input.tab } : {}),
            ...(typeof input.beforeCreatedAt === 'number' && input.beforeCreatedAt > 0
              ? { before_created_at: input.beforeCreatedAt }
              : {}),
            ...(input.beforeInstanceUid ? { before_instance_uid: input.beforeInstanceUid } : {}),
            ...(safeLimit !== undefined ? { limit: safeLimit } : {}),
          },
          session,
          signal,
        )
      }
      case 'mySubmission': {
        const uid = (input.instanceUid || '').trim()
        const subUid = (input.submissionUid || '').trim()
        if (!uid && !subUid) throw new ArkmePluginError('invalid-task-submission', '缺少记录标识', false, 400)
        return await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/my-submission',
          {
            ...(uid ? { instance_uid: uid } : {}),
            ...(subUid ? { submission_uid: subUid } : {}),
          },
          session,
          signal,
        )
      }
      case 'message': {
        const uid = (input.instanceUid || '').trim()
        const text = (input.text || '').trim()
        if (!uid || !text) {
          throw new ArkmePluginError('invalid-task-message', '请输入任务消息内容', false, 400)
        }
        const timezone =
          typeof Intl !== 'undefined'
            ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
            : 'Asia/Shanghai'
        const accepted = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
          '/api/v1/tasks/sessions/message',
          {
            instance_uid: uid,
            text,
            timezone,
            client_turn_uid: randomUUID(),
            client_context: {
              platform: process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'macos',
              form_factor: 'desktop',
              runtime_flavor: 'desktop_dsh',
            },
          },
          session,
          signal,
        )
        const sessionId = numberValue(accepted.session_id)
        const userMsgId = numberValue(accepted.user_msg_id)
        const assistantMsgId = numberValue(accepted.assistant_msg_id)
        const runUid = stringValue(accepted.run_uid).trim()
        if (
          !Number.isSafeInteger(sessionId) || sessionId <= 0 ||
          !Number.isSafeInteger(userMsgId) || userMsgId <= 0 ||
          !Number.isSafeInteger(assistantMsgId) || assistantMsgId <= 0
        ) {
          throw new ArkmePluginError('task-message-contract-invalid', '任务消息响应不完整', true, 502)
        }
        const safeWaitMs =
          typeof input.waitMillis === 'number' && Number.isFinite(input.waitMillis)
            ? Math.min(55_000, Math.max(1_000, Math.trunc(input.waitMillis)))
            : 55_000
        let events: { events: string[]; timedOut: boolean }
        try {
          events = await this.authenticatedIntelligentSseEvents(
            '/api/v1/qa/stream-v2',
            { session_id: sessionId, user_msg_id: userMsgId, assistant_msg_id: assistantMsgId },
            safeWaitMs,
            session,
            signal,
          )
        } catch (error) {
          if (error instanceof ArkmePluginError && error.code === 'arko-stream-cancelled') throw error
          events = { events: [], timedOut: true }
        }
        const projected = this.projectArkoStreamEvents({
          userId: session.userId,
          sessionId,
          userMsgId,
          assistantMsgId,
          runUid,
          initialStatus: 'queued',
          events: events.events,
          timedOut: events.timedOut,
        })
        return {
          text: projected.text,
          status: projected.status,
          errorMessage: projected.errorMessage,
          sessionId,
          userMsgId,
          assistantMsgId,
          runUid,
          instance: accepted.instance,
          progress: accepted.progress,
          privacy_bar: accepted.privacy_bar,
        }
      }
    }
  }

  private arkoProfileDisplayName(profile: ArkmeArkoProfile): string {
    const displayName = normalizedAgentDisplayName(profile.displayName)
    return !displayName || displayName === 'Agent' ? 'Arko' : displayName
  }

  private cacheArkoProfileDisplayName(userId: number, profile: ArkmeArkoProfile): string {
    const displayName = this.arkoProfileDisplayName(profile)
    this.arkoProfileDisplayNameCache.set(userId, {
      displayName,
      expiresAtMillis: Date.now() + ARKO_PROFILE_DISPLAY_NAME_CACHE_TTL_MS,
    })
    return displayName
  }

  private cachedArkoProfileDisplayName(userId: number): string | undefined {
    const cached = this.arkoProfileDisplayNameCache.get(userId)
    if (cached === undefined) return undefined
    if (cached.expiresAtMillis <= Date.now()) {
      this.arkoProfileDisplayNameCache.delete(userId)
      return undefined
    }
    return cached.displayName
  }

  currentUserAgentSourceFallback(
    userId: number,
    source: ArkmeTimelineItem['agentSource'] | undefined,
  ): ArkmeTimelineItem['agentSource'] | undefined {
    if (source === undefined) return undefined
    if (source.displayName !== 'Agent') return source
    const displayName = this.cachedArkoProfileDisplayName(userId)
    if (displayName === undefined) return source
    return { kind: 'agent', displayName, label: agentSourceLabel(displayName) }
  }

  async agentSourceDisplayName(session: ArkmeSessionCredentials): Promise<string> {
    const cached = this.cachedArkoProfileDisplayName(session.userId)
    if (cached !== undefined) return cached
    try {
      const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/agent/profile/query',
        {},
        session,
      )
      const profile = arkoProfileFromData(data)
      seedArkoProfileAvatarHint(this.images, session.userId, data, profile)
      return this.cacheArkoProfileDisplayName(session.userId, profile)
    } catch {
      return 'Arko'
    }
  }

  private async authenticatedIntelligentSseEvents(
    path: string,
    query: Record<string, string | number>,
    waitMillis: number,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ events: string[]; timedOut: boolean }> {
    let session = initialSession ?? await this.runtime.requireSession()
    try {
      return await this.readIntelligentSseEvents(path, query, session.accessToken, waitMillis, signal)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.runtime.refreshAccessToken(session)
      return await this.readIntelligentSseEvents(path, query, session.accessToken, waitMillis, signal)
    }
  }

  private async readIntelligentSseEvents(
    path: string,
    query: Record<string, string | number>,
    bearer: string | undefined,
    waitMillis: number,
    signal?: AbortSignal,
  ): Promise<{ events: string[]; timedOut: boolean }> {
    const events: string[] = []
    const dataLines: string[] = []
    const decoder = new TextDecoder()
    let buffer = ''
    let dataChars = 0
    let timedOut = false
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, Math.max(1, waitMillis))
    const flushEvent = (): void => {
      if (dataLines.length === 0) return
      events.push(dataLines.join('\n'))
      dataLines.length = 0
      dataChars = 0
    }
    const pushText = (chunk: string): void => {
      buffer += chunk
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex >= 0) {
        if (newlineIndex > ARKO_MAX_SSE_BUFFER_CHARS) {
          controller.abort()
          throw new ArkmePluginError('arko-stream-too-large', 'Arko 流响应超出大小上限', false, 502)
        }
        const rawLine = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
        if (line === '') flushEvent()
        else if (line.startsWith('data:')) {
          const value = line.slice(5).trimStart()
          const separatorChars = dataLines.length === 0 ? 0 : 1
          if (value.length > ARKO_MAX_SSE_BUFFER_CHARS - dataChars - separatorChars) {
            controller.abort()
            throw new ArkmePluginError('arko-stream-too-large', 'Arko 流响应超出大小上限', false, 502)
          }
          dataLines.push(value)
          dataChars += separatorChars + value.length
        }
        newlineIndex = buffer.indexOf('\n')
      }
      if (buffer.length > ARKO_MAX_SSE_BUFFER_CHARS) {
        controller.abort()
        throw new ArkmePluginError('arko-stream-too-large', 'Arko 流响应超出大小上限', false, 502)
      }
    }
    try {
      const response = await this.runtime.fetchImpl(joinUrlWithQuery(this.runtime.config.intelligentBaseUrl, path, query), {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Accept-Language': 'zh-CN',
          Usersource: '3',
          ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }),
        },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError(
          `auth-http-${response.status}`,
          'Arkme 登录凭据已失效',
          false,
          response.status,
        )
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('arkme-http-error', `Arko 流返回 HTTP ${response.status}`, true, 502)
      }
      if (response.body === null) {
        throw new ArkmePluginError('arko-stream-empty', 'Arko 流响应为空', true, 502)
      }
      const reader = response.body.getReader()
      try {
        while (true) {
          const next = await reader.read()
          if (next.done) break
          pushText(decoder.decode(next.value, { stream: true }))
        }
      } finally {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
      pushText(decoder.decode())
      flushEvent()
      return { events, timedOut: false }
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError' && timedOut && signal?.aborted !== true) {
        flushEvent()
        return { events, timedOut: true }
      }
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('arko-stream-cancelled', 'Arko 流已取消', false, 499, { cause: error })
      }
      throw new ArkmePluginError('arko-stream-network-error', '无法连接 Arko 流', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  private projectArkoStreamEvents(input: {
    userId?: number
    sessionId: number
    userMsgId: number
    assistantMsgId: number
    runUid?: string
    initialStatus: string
    events: string[]
    timedOut: boolean
  }): ArkmeArkoAskResult {
    let text = ''
    let reasoning = ''
    let status = input.initialStatus
    let terminal = false
    let errorMessage: string | undefined
    let profile: ArkmeArkoProfile | undefined
    let run: ArkmeArkoRunProjection | undefined
    let createdRecordUids: string[] = []
    for (const rawEvent of input.events) {
      const frame = arkoStreamFrame(rawEvent)
      if (frame === undefined) {
        text += rawEvent
        continue
      }
      const mid = objectValue(frame.mid)
      if (Object.keys(mid).length > 0) {
        text += stringValue(mid.content)
        reasoning += stringValue(mid.reason_content)
      }
      const tail = objectValue(frame.tail)
      if (Object.keys(tail).length > 0) {
        terminal = true
        const tailRun = arkoRunProjectionFromData(tail)
        if (tailRun !== undefined) {
          run = tailRun
          status = tailRun.status
        } else if (booleanValue(tail.error) || stringValue(tail.status).trim() === 'error') {
          status = 'failed'
        } else {
          status = ARKO_COMPLETED_STATUS
        }
        createdRecordUids = arkoCreatedRecordUids(tail.created_record_uids)
        const nextProfile = optionalRecord(tail.agent_profile)
        if (nextProfile !== undefined) {
          profile = arkoProfileFromData(nextProfile)
          if (input.userId !== undefined) seedArkoProfileAvatarHint(this.images, input.userId, nextProfile, profile)
        }
        if (booleanValue(tail.error) || stringValue(tail.status).trim() === 'error') {
          errorMessage = stringValue(tail.error_message).trim() || 'Arko 执行失败'
        }
      }
      const type = stringValue(frame.type ?? frame.event).trim()
      const payload = optionalRecord(frame.payload) ?? frame
      if (type === 'message.delta') text += stringValue(payload.text ?? payload.content)
      else if (type === 'message.final') {
        const finalText = stringValue(payload.text ?? payload.content)
        if (finalText !== '') text = finalText
      } else if (type === 'thinking.delta') {
        reasoning += stringValue(payload.text ?? payload.content)
      } else if (type === 'done') {
        terminal = true
        const doneRun = arkoRunProjectionFromData(payload)
        if (doneRun !== undefined) {
          run = doneRun
          status = doneRun.status
        } else status = ARKO_COMPLETED_STATUS
        createdRecordUids = arkoCreatedRecordUids(payload.created_record_uids)
        const nextProfile = optionalRecord(payload.agent_profile)
        if (nextProfile !== undefined) {
          profile = arkoProfileFromData(nextProfile)
          if (input.userId !== undefined) seedArkoProfileAvatarHint(this.images, input.userId, nextProfile, profile)
        }
      } else if (type === 'error') {
        terminal = true
        status = 'failed'
        errorMessage = stringValue(payload.message ?? payload.errorMessage).trim() || 'Arko 执行失败'
      }
    }
    if (!terminal && input.timedOut) status = ARKO_STREAM_TIMEOUT_STATUS
    return {
      sessionId: input.sessionId,
      userMsgId: input.userMsgId,
      assistantMsgId: input.assistantMsgId,
      ...(input.runUid === undefined ? {} : { runUid: input.runUid }),
      text,
      reasoning,
      status,
      terminal,
      timedOut: input.timedOut,
      ...(errorMessage === undefined ? {} : { errorMessage }),
      createdRecordUids,
      ...(profile === undefined ? {} : { profile }),
      ...(run === undefined ? {} : { run }),
    }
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
