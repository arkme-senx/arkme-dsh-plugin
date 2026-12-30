import type { LocalCaseOwner } from '../local-case/owner.js'
import type { LocalRecorderOwner } from '../local-recorder/owner.js'
import { readTeamMentionInputs } from '../services/group-team-mention.js'
import { exportSelection } from '../services/record-export-range-service.js'
import { readTeamRepresentationSelection } from '../services/group-representation.js'
import type { ArkmeArkoHistoryQuery } from '../arko-history-contract.js'
import type { ArkmeRecordingWindow } from '../types.js'
import { objectValue } from '../services/service.js'
import type { AppMigrationManager } from '../app-migration.js'
import type { TeamAppOperation } from '../team-app-contract.js'
import type { RecordAppOperation } from '../record-app-contract.js'
import type { DshAccountSessions } from '../dsh-remote/account-sessions.js'
import { ArkmePluginError, ArkmeService } from '../arkme-service.js'
import { isArkmeBotAvatarRef } from '../bot-avatar-ref.js'
import { ArkmePluginUpdateManager } from '../plugin-update.js'
import type { ArkmeOutgoingCallFailureCode } from '../outgoing-call-contract.js'
import type { ArkmeArrangementListStatus, ArkmeArrangementMutationIntent, ArkmeBotCreateProvider, ArkmeBillingPaymentMethod, ArkmeBotMentionInput, ArkmeConversationMemberRecordMode, ArkmeDirectorySectionKind, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerManageAction, ArkmeGroupAiPolishThreadMessage, ArkmeHumanMentionInput, ArkmeMessageReadReceiptQueryItem, ArkmeMessageReportType, ArkmePluginRequest, ArkmeRecordCursor, ArkmeRecordCaptureContext, ArkmeRecordLocationCapture, ArkmeRichSendInput, ArkmeTimelineCursor, ArkmeUserBanOwnerRecord, ArkmeUserBanOwnerSnapshot, ArkmeUserBanRecord, ArkmeUserBanSnapshot, ArkmeWorldPublishFileAsset } from '../types.js'
import type { ArkmeCaptchaResult } from '../types.js'
import { ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES, ARKME_WORLD_PUBLISH_MAX_IMAGES } from '../types.js'
import type { ArkmeExtensionManager } from '../extensions/manager.js'
import type { ArkmeCloudMarketClient } from '../extensions/cloud-market-client.js'
import type { ArkmeExtensionInstallTasks } from '../extensions/install-tasks.js'
import type { ArkmeOwnedExtensionInventory } from '../extensions/owned-inventory.js'
import type { ArkmeDesktopExtensionQuarantine } from '../extensions/desktop-quarantine.js'
import type { ArkmeExtensionCatalogItem, ArkmeExtensionCatalogPage, ArkmeExtensionCatalogSort } from '../extensions/types.js'
import { effectiveExtensionPublisherRole } from '../extensions/publisher-role.js'
import type { DshRemoteHostFacade } from '../dsh-remote/types.js'
import { arkmeExtensionShareRefFromLink, arkmeIsGenericLinkMetadataTitle, type ArkmeLinkMetadata } from '../link-metadata.js'
import type { ArkmeFileBackgroundSoundInput } from '../file-transfer-contract.js'
import { arkmeFileBackgroundSound, arkmeRichBackgroundSound } from '../record-background-sound.js'
import type { ManagedOpenApiMcpController } from '../openapi-mcp/controller.js'
import type { TeamServicePort } from '../services/team-service.js'
import type { ArkmeDesktopMiniAppRuntime, DesktopMiniAppGrantInput, DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'

export interface HostRouteContext {
  service: ArkmeService
  operation: ArkmePluginRequest['operation'] | TeamAppOperation | RecordAppOperation
  params: Record<string, unknown>
  updateManager?: Pick<
    ArkmePluginUpdateManager,
    'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
  > | undefined
  extensionManager?: ArkmeExtensionManager | undefined
  extensionInstallTasks?: ArkmeExtensionInstallTasks | undefined
  ownedExtensionInventory?: ArkmeOwnedExtensionInventory | undefined
  requestSignal?: AbortSignal | undefined
  remoteHost?: DshRemoteHostFacade | undefined
  desktopQuarantine?: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'> | undefined
  openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status' | 'retry'> | undefined
  teamService?: TeamServicePort | undefined
  remoteUnavailableReason?: (() => string) | undefined
  accountSessions?: DshAccountSessions | undefined
  migrationManager?: AppMigrationManager | undefined
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime | undefined
  extensionRuntime?: ArkmeExtensionRuntimeInvoker | undefined
  cloudMarketClient?: ArkmeCloudMarketClient | undefined
  docsOpenHandoff?: {
    handoffOrigin?: string
    openExternal?: (url: string) => void | Promise<void>
  } | undefined
  antigravityRemoteController?: Pick<
    import('../antigravity-remote-dispatch.js').AntigravityRemoteDispatchController,
    'status' | 'enable' | 'disable' | 'testDispatch'
  > | undefined
  localRecorder?: LocalRecorderOwner | undefined
  localCase?: LocalCaseOwner | undefined
}

export type HostRouteHandler = (ctx: HostRouteContext) => unknown | Promise<unknown>
export type HostRouteTable = Readonly<Record<string, HostRouteHandler>>

export function resolveMarketReader(ctx: HostRouteContext): ArkmeExtensionManager | ArkmeCloudMarketClient {
  return ctx.extensionManager ?? ctx.cloudMarketClient ?? requireExtensionManager(undefined)
}

export function mergeHostRouteTables(...tables: readonly HostRouteTable[]): HostRouteTable {
  const merged = Object.create(null) as Record<string, HostRouteHandler>
  for (const table of tables) {
    for (const [operation, handler] of Object.entries(table)) {
      if (Object.prototype.hasOwnProperty.call(merged, operation)) {
        throw new Error(`Duplicate Host route operation: ${operation}`)
      }
      merged[operation] = handler
    }
  }
  return merged
}

export function isSensitiveTeamIdLaunchParamKey(key: string): boolean {
  return key.trim().toLowerCase() === 'team_id'
}

export function sanitizeMiniAppSessionForRenderer(
  summary: DesktopMiniAppSessionSummary,
  allowedTeamRefsByScope?: ReadonlyMap<string, readonly string[]>,
): DesktopMiniAppSessionSummary {
  let sanitizedLaunchParams: Record<string, string> | undefined
  if (summary.launchParams) {
    const entries = Object.entries(summary.launchParams).filter(([key]) => !isSensitiveTeamIdLaunchParamKey(key))
    if (entries.length > 0) {
      sanitizedLaunchParams = Object.fromEntries(entries)
    }
  }
  const sanitizeGrantForRenderer = (grant: DesktopMiniAppGrantInput): DesktopMiniAppGrantInput => {
    const sanitized: DesktopMiniAppGrantInput = {
      scope: grant.scope,
      range: grant.range,
      ...(Array.isArray(grant.allowed_topic_uids) ? { allowed_topic_uids: [...grant.allowed_topic_uids] } : {}),
      ...(Array.isArray(grant.allowed_chat_session_uids) ? { allowed_chat_session_uids: [...grant.allowed_chat_session_uids] } : {}),
    }
    if (grant.range === 'selected_teams') {
      const mappedRefs = allowedTeamRefsByScope?.get(grant.scope)
      if (mappedRefs && mappedRefs.length > 0) {
        sanitized.allowedTeamRefs = [...mappedRefs]
        sanitized.allowedTeamCount = mappedRefs.length
      } else if (Array.isArray(grant.allowed_team_ids) && grant.allowed_team_ids.length > 0) {
        sanitized.allowedTeamCount = grant.allowed_team_ids.length
      }
    }
    return sanitized
  }
  const { launchParams: _rawLaunchParams, openPolicy: rawOpenPolicy, singleCardBaseGrants: rawSingleCardBaseGrants, ...restSummary } = summary
  const sanitizedOpenPolicy = rawOpenPolicy
    ? {
        ...rawOpenPolicy,
        ...(Array.isArray(rawOpenPolicy.auto_grants)
          ? { auto_grants: rawOpenPolicy.auto_grants.map(sanitizeGrantForRenderer) }
          : {}),
      }
    : undefined
  const sanitizedSingleCardBaseGrants = Array.isArray(rawSingleCardBaseGrants)
    ? rawSingleCardBaseGrants.map(sanitizeGrantForRenderer)
    : undefined
  return {
    ...restSummary,
    ...(sanitizedLaunchParams === undefined ? {} : { launchParams: sanitizedLaunchParams }),
    ...(sanitizedOpenPolicy === undefined ? {} : { openPolicy: sanitizedOpenPolicy }),
    ...(sanitizedSingleCardBaseGrants === undefined ? {} : { singleCardBaseGrants: sanitizedSingleCardBaseGrants }),
    grantedPermissions: summary.grantedPermissions.map(sanitizeGrantForRenderer),
  }
}

export const MAX_MESSAGE_ACTION_REF_CHARS = 1024 * 1024

export const MAX_MESSAGE_REPORT_REF_CHARS = 4_096

export const MAX_MESSAGE_WITHDRAWAL_REF_CHARS = 4_096

export function modelHubPayload<T>(params: Record<string, unknown>): T {
  if (params.input !== undefined && params.input !== null && typeof params.input === 'object' && !Array.isArray(params.input)) {
    return params.input as T
  }
  const rest = { ...params }
  delete rest.expectedAccountScope
  return rest as unknown as T
}

export function searchScopeParam(params: Record<string, unknown> | undefined): { searchScope?: 'global' | 'topic' | 'chat_session' } {
  if (params?.searchScope === undefined) return {}
  const value = params.searchScope
  if (value !== 'global' && value !== 'topic' && value !== 'chat_session') {
    throw new ArkmePluginError('search-source-invalid', '搜索范围无效', false, 400)
  }
  return { searchScope: value }
}

export function stringParam(params: Record<string, unknown>, key: string): string {
  return typeof params[key] === 'string' ? params[key] : ''
}

export function browserUserBanRecord(record: ArkmeUserBanOwnerRecord): ArkmeUserBanRecord {
  return {
    sourceRef: record.sourceRef,
    displayName: record.displayName,
    status: record.status,
    remark: record.remark,
    bannedAtMillis: record.bannedAtMillis,
    unbannedAtMillis: record.unbannedAtMillis,
    updatedAtMillis: record.updatedAtMillis,
  }
}

export function browserUserBanSnapshot(snapshot: ArkmeUserBanOwnerSnapshot): ArkmeUserBanSnapshot {
  return {
    sourceRef: snapshot.sourceRef,
    displayName: snapshot.displayName,
    exists: snapshot.exists,
    banned: snapshot.banned,
    ...(snapshot.record === undefined ? {} : { record: browserUserBanRecord(snapshot.record) }),
  }
}

export async function resolveExtensionShareLinkMetadata(
  rawUrl: string,
  pageMetadata: ArkmeLinkMetadata | null,
  extensionManager: Pick<ArkmeExtensionManager, 'readSharedDetail'> | undefined,
  signal?: AbortSignal,
): Promise<ArkmeLinkMetadata | null> {
  const shareRef = arkmeExtensionShareRefFromLink(rawUrl)
  if (shareRef === undefined) return pageMetadata
  const pageTitle = pageMetadata?.title.trim() ?? ''
  if (pageMetadata !== null && !arkmeIsGenericLinkMetadataTitle(pageTitle) && pageTitle !== rawUrl) return pageMetadata
  if (extensionManager === undefined) return pageMetadata
  try {
    const detail = await extensionManager.readSharedDetail(shareRef, signal)
    const url = new URL(rawUrl)
    const siteName = url.hostname.replace(/^www\./iu, '')
    return {
      url: url.href,
      title: detail.name,
      ...(detail.description.trim() === '' ? {} : { description: detail.description }),
      ...(siteName === '' ? {} : { siteName }),
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    return null
  }
}

export async function resolveArkmeLinkMetadata(
  service: ArkmeService,
  url: string,
  options: { signal?: AbortSignal },
  extensionManager?: Pick<ArkmeExtensionManager, 'readSharedDetail'>,
): Promise<ArkmeLinkMetadata | null> {
  const pageMetadata = await service.resolveLinkMetadata(url, options)
  return await resolveExtensionShareLinkMetadata(url, pageMetadata, extensionManager, options.signal)
}

export function billingIdentifierParam(
  params: Record<string, unknown>,
  key: string,
  code: string,
  message: string,
): string {
  const value = stringParam(params, key).trim()
  if (value === '' || value.length > 256) throw new ArkmePluginError(code, message, false, 400)
  return value
}

export function billingUuidParam(
  params: Record<string, unknown>,
  key: string,
  code: string,
  message: string,
): string {
  const value = stringParam(params, key).trim().toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new ArkmePluginError(code, message, false, 400)
  }
  return value
}

export function billingPaymentMethodParam(
  params: Record<string, unknown>,
  code = 'billing-payment-method-invalid',
): ArkmeBillingPaymentMethod {
  const value = stringParam(params, 'paymentMethod')
  if (value !== 'alipay_pc_web' && value !== 'wechat_native') {
    throw new ArkmePluginError(code, '支付方式无效', false, 400)
  }
  return value
}

export function recordingWindowParam(value: unknown): import('../types.js').ArkmeRecordingWindow {
  const params = objectValue(value)
  return { dateStamp: numberParam(params, 'dateStamp', Number.NaN), endStamp: numberParam(params, 'endStamp', Number.NaN),
    timeZone: stringParam(params, 'timeZone'), date: stringParam(params, 'date') }
}

export function numberParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const value = params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function optionalNumberParam(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ArkmePluginError('team-input-invalid', '团队请求参数无效', false, 400)
  }
  return value
}

export function optionalTeamStringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key]
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string') {
    throw new ArkmePluginError('team-input-invalid', '团队请求参数无效', false, 400)
  }
  return value
}

export function objectArrayParam(params: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const values = params[key]
  if (!Array.isArray(values) || values.some(value => value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw new ArkmePluginError('team-input-invalid', '团队请求参数无效', false, 400)
  }
  return values as Record<string, unknown>[]
}

export function captureContextParam(params: Record<string, unknown>): ArkmeRecordCaptureContext | undefined {
  const raw = params.captureContext
  if (raw === undefined) return undefined
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArkmePluginError('capture-context-invalid', '记忆快照参数无效', false, 400)
  }
  const value = raw as Record<string, unknown>
  const clientName = stringParam(value, 'clientName').trim().slice(0, 120)
  const networkName = stringParam(value, 'networkName').trim().slice(0, 120)
  const electric = typeof value.electric === 'number' && Number.isFinite(value.electric) ? Math.trunc(value.electric) : undefined
  const charge = Math.trunc(numberParam(value, 'charge', 0))
  const context: ArkmeRecordCaptureContext = {
    ...(clientName === '' ? {} : { clientName }),
    ...(networkName === '' ? {} : { networkName }),
    ...(electric === undefined || electric < 0 || electric > 100 ? {} : { electric }),
    ...(charge < 1 || charge > 3 ? {} : { charge }),
  }
  return Object.keys(context).length === 0 ? undefined : context
}

export function recordLocationCaptureParam(params: Record<string, unknown>): ArkmeRecordLocationCapture {
  const raw = params.location
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArkmePluginError('record-location-invalid', '位置快照参数无效', false, 400)
  }
  const value = raw as Record<string, unknown>
  const latitude = numberParam(value, 'latitude', Number.NaN)
  const longitude = numberParam(value, 'longitude', Number.NaN)
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new ArkmePluginError('record-location-invalid', '位置坐标无效', false, 400)
  }
  const altitudeMeters = numberParam(value, 'altitudeMeters', Number.NaN)
  const speedMetersPerSecond = numberParam(value, 'speedMetersPerSecond', Number.NaN)
  const accuracyMeters = numberParam(value, 'accuracyMeters', Number.NaN)
  const capturedAtMillis = Math.trunc(numberParam(value, 'capturedAtMillis', 0))
  return {
    latitude,
    longitude,
    capturedAtMillis: capturedAtMillis > 0 ? capturedAtMillis : Date.now(),
    ...(Number.isFinite(accuracyMeters) && accuracyMeters >= 0 ? { accuracyMeters } : {}),
    ...(Number.isFinite(altitudeMeters) ? { altitudeMeters } : {}),
    ...(Number.isFinite(speedMetersPerSecond) && speedMetersPerSecond >= 0 ? { speedMetersPerSecond } : {}),
  }
}

export const ARKME_DIRECTORY_SECTIONS = new Set<ArkmeDirectorySectionKind>([
  'groups', 'bots', 'unmarked-speakers', 'teams', 'contacts',
])

export function directorySectionParam(params: Record<string, unknown>): ArkmeDirectorySectionKind {
  const section = stringParam(params, 'section')
  if (!ARKME_DIRECTORY_SECTIONS.has(section as ArkmeDirectorySectionKind)) {
    throw new ArkmePluginError('directory-section-invalid', '联系人目录分组无效', false, 400)
  }
  return section as ArkmeDirectorySectionKind
}

export function directoryLimitParam(params: Record<string, unknown>, fallback = 30): number {
  return Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', fallback))))
}

export function recordingSpeakerScopeParam(params: Record<string, unknown>): 'item' | 'speaker' {
  const scope = stringParam(params, 'scope')
  if (scope === 'item' || scope === 'speaker') return scope
  throw new ArkmePluginError('recording-speaker-scope-invalid', '说话人修改范围无效', false, 400)
}

export function recordingProjectionKindParam(params: Record<string, unknown>): 'summary' | 'timeline' {
  const kind = stringParam(params, 'kind')
  if (kind === 'summary' || kind === 'timeline') return kind
  throw new ArkmePluginError('recording-generation-kind-invalid', '录音生成类型无效', false, 400)
}

export function recordingSummaryModelRouteParam(params: Record<string, unknown>, required: boolean): string {
  const routeKey = stringParam(params, 'routeKey').trim()
  if ((!required && routeKey === '') || (routeKey !== '' && routeKey.length <= 256)) return routeKey
  throw new ArkmePluginError('recording-summary-model-route-invalid', '录音总结模型无效', false, 400)
}

export function recordingImportOwnershipParam(params: Record<string, unknown>): 'self' | 'other' {
  const ownership = stringParam(params, 'ownership')
  if (ownership === 'self' || ownership === 'other') return ownership
  throw new ArkmePluginError('recording-import-owner-invalid', '录音数据归属无效', false, 400)
}

export function unmarkedSpeakerMarkInputParam(params: Record<string, unknown>): {
  candidateRef: string
  candidateVersion: string
  speakerRef?: string
  newSpeakerName?: string
} {
  const candidateRef = stringParam(params, 'candidateRef').trim()
  const candidateVersion = stringParam(params, 'candidateVersion').trim()
  const speakerRef = stringParam(params, 'speakerRef').trim()
  const newSpeakerName = stringParam(params, 'newSpeakerName').trim()
  if ((speakerRef === '') === (newSpeakerName === '') || newSpeakerName.length > 100) {
    throw new ArkmePluginError(
      'unmarked-mark-target-invalid', '请选择一个现有说话人或填写 1 至 100 个字符的新名称', false, 400,
    )
  }
  return {
    candidateRef,
    candidateVersion,
    ...(speakerRef === '' ? {} : { speakerRef }),
    ...(newSpeakerName === '' ? {} : { newSpeakerName }),
  }
}

export function conversationMemberRecordModeParam(params: Record<string, unknown>): ArkmeConversationMemberRecordMode {
  const mode = stringParam(params, 'mode')
  if (mode === 'owner' || mode === 'mentioned') return mode
  throw new ArkmePluginError('chat-member-record-mode-invalid', '成员快记模式无效', false, 400)
}

export function conversationDirectoryEntryKindParam(params: Record<string, unknown>): 'source' | 'bot' {
  const entryKind = stringParam(params, 'entryKind')
  if (entryKind === 'source' || entryKind === 'bot') return entryKind
  throw new ArkmePluginError('conversation-directory-entry-kind-invalid', '会话列表条目类型无效', false, 400)
}

export function extensionCatalogSortParam(params: Record<string, unknown>): ArkmeExtensionCatalogSort | undefined {
  const value = stringParam(params, 'sort')
  if (value === '') return undefined
  if (value === 'published_at' || value === 'rating' || value === 'comments' || value === 'opens' || value === 'created_at' || value === 'chat_fit') return value
  throw new ArkmePluginError('extension-catalog-sort-invalid', '市集排序参数无效', false, 400)
}

export function booleanParam(params: Record<string, unknown>, key: string): boolean {
  return params[key] === true
}

export function botProviderParam(params: Record<string, unknown>): ArkmeBotCreateProvider {
  const provider = stringParam(params, 'provider')
  if (provider !== 'openclaw' && provider !== 'webhook') {
    throw new ArkmePluginError('bot-provider-unsupported', 'Bot Provider 不受支持', false, 400)
  }
  return provider
}

export function botAvatarParam(params: Record<string, unknown>): string {
  const avatar = stringParam(params, 'avatar').trim()
  if (avatar === '') return ''
  if (!isArkmeBotAvatarRef(avatar)) {
    throw new ArkmePluginError('bot-avatar-invalid', 'Bot 头像引用无效', false, 400)
  }
  return avatar
}

export function botManageUpdateInputParam(params: Record<string, unknown>): {
  name: string
  description: string
  avatar?: string
  mentionEntryEnabled?: boolean
  webhookSecurity?: { keywordEnabled: boolean; keyword: string; tokenEnabled: boolean; ipWhitelistEnabled: boolean; ipWhitelist: string[] }
} {
  const rawSecurity = params.webhookSecurity
  const security = rawSecurity !== null && typeof rawSecurity === 'object' && !Array.isArray(rawSecurity)
    ? rawSecurity as Record<string, unknown>
    : undefined
  const avatar = botAvatarParam(params)
  const mentionEntryEnabled = typeof params.mentionEntryEnabled === 'boolean' ? params.mentionEntryEnabled : undefined
  return {
    name: stringParam(params, 'name'),
    description: stringParam(params, 'description'),
    ...(avatar === '' ? {} : { avatar }),
    ...(mentionEntryEnabled === undefined ? {} : { mentionEntryEnabled }),
    ...(security === undefined ? {} : { webhookSecurity: {
      keywordEnabled: security.keywordEnabled === true,
      keyword: stringParam(security, 'keyword'),
      tokenEnabled: security.tokenEnabled === true,
      ipWhitelistEnabled: security.ipWhitelistEnabled === true,
      ipWhitelist: Array.isArray(security.ipWhitelist)
        ? security.ipWhitelist.filter(item => typeof item === 'string').map(item => item.trim()).filter(item => item !== '').slice(0, 100)
        : [],
    } }),
  }
}

export function requiredBooleanParam(params: Record<string, unknown>, key: string): boolean {
  const value = params[key]
  if (typeof value !== 'boolean') {
    throw new ArkmePluginError('boolean-param-required', `${key}必须是布尔值`, false, 400)
  }
  return value
}

export function backgroundSoundPreferenceEnabledParam(params: Record<string, unknown>): boolean {
  if (typeof params.enabled !== 'boolean') {
    throw new ArkmePluginError('background-sound-preference-invalid', '背景音开关必须是布尔值', false, 400)
  }
  return params.enabled
}

export function backgroundSoundExpectedUserIdParam(params: Record<string, unknown>): number | undefined {
  const value = params.expectedUserId
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ArkmePluginError('background-sound-expected-user-invalid', '背景音设置的预期账号无效', false, 400)
  }
  return value
}

export function fileExpectedUserIdParam(params: Record<string, unknown>): number | undefined {
  const value = params.expectedUserId
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ArkmePluginError('file-expected-user-invalid', '文件或发送操作的预期账号无效', false, 400)
  }
  return value
}

export function requiredArrangementReminderEnabledParam(params: Record<string, unknown>): boolean {
  const value = params.enabled
  if (typeof value !== 'boolean') {
    throw new ArkmePluginError('arrangement-reminder-enabled-invalid', '安排提醒开关参数无效', false, 400)
  }
  return value
}

export function arrangementListStatusParam(params: Record<string, unknown>): ArkmeArrangementListStatus {
  const status = stringParam(params, 'status')
  return status === 'identified' || status === 'following' || status === 'completed' ? status : 'all'
}

export function arrangementMutationIntentParam(params: Record<string, unknown>): ArkmeArrangementMutationIntent {
  const intent = stringParam(params, 'intent')
  if (intent === 'start-follow' || intent === 'cancel-follow' || intent === 'complete'
    || intent === 'cancel-complete' || intent === 'delete') return intent
  throw new ArkmePluginError('arrangement-intent-invalid', '安排操作类型无效', false, 400)
}

export function stringListParam(params: Record<string, unknown>, key: string): string[] {
  const value = params[key]
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function worldRecordPreviewRefsParam(params: Record<string, unknown>): string[] {
  const raw = params.recordRefs
  if (!Array.isArray(raw)) {
    throw new ArkmePluginError('world-preview-invalid', '批量预览参数无效', false, 400)
  }
  if (raw.length > 12) {
    throw new ArkmePluginError('world-preview-invalid', '批量预览数量过多', false, 400)
  }
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new ArkmePluginError('world-preview-invalid', '批量预览参数无效', false, 400)
    }
  }
  return raw as string[]
}

export function messageActionRefsParam(params: Record<string, unknown>): string[] {
  const values = stringListParam(params, 'actionRefs')
  if (values.some(value => value.length > MAX_MESSAGE_ACTION_REF_CHARS)) {
    throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效', false, 400)
  }
  return values.map(value => value.trim()).filter(value => value !== '')
}

export function messageReportParam(params: Record<string, unknown>): {
  messageRef: string
  reportType: ArkmeMessageReportType
  reason?: string
  requestUid?: string
} {
  const messageRef = stringParam(params, 'messageRef').trim()
  const reportType = numberParam(params, 'reportType', 0)
  const reason = stringParam(params, 'reason').trim()
  const requestUid = stringParam(params, 'requestUid').trim().toLowerCase()
  if (messageRef === '' || messageRef.length > MAX_MESSAGE_REPORT_REF_CHARS
    || !Number.isInteger(reportType) || ![1, 2, 3, 4].includes(reportType)
    || (reportType === 4 && reason === '') || [...reason].length > 500
    || (requestUid !== '' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestUid))) {
    throw new ArkmePluginError('message-report-invalid', '举报类型或补充说明无效', false, 400)
  }
  return {
    messageRef,
    reportType: reportType as ArkmeMessageReportType,
    ...(reason === '' ? {} : { reason }),
    ...(requestUid === '' ? {} : { requestUid }),
  }
}

export function aiPolishThreadMessagesParam(params: Record<string, unknown>): ArkmeGroupAiPolishThreadMessage[] {
  if (!Array.isArray(params.threadMessages)) return []
  return params.threadMessages.slice(-40).flatMap(raw => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return []
    const item = raw as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const role = item.role === 'ai' || item.role === 'user' ? item.role : undefined
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 4_000) : ''
    if (id === '' || role === undefined || text === '') return []
    const ruleRef = typeof item.ruleRef === 'string' ? item.ruleRef.trim() : ''
    return [{
      id, role, text,
      ...(item.isRule === true ? { isRule: true } : {}),
      ...(ruleRef === '' ? {} : { ruleRef }),
    }]
  })
}

export function optionalPositiveIntegerParam(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key]
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export async function enrichExtensionAuthors(
  service: ArkmeService,
  items: readonly ArkmeExtensionCatalogItem[],
): Promise<ArkmeExtensionCatalogItem[]> {
  const ownerUserIds = [...new Set(items
    .filter(item => effectiveExtensionPublisherRole(item) === 'author')
    .map(item => item.owner_user_id)
    .filter((userId): userId is number => Number.isSafeInteger(userId) && (userId ?? 0) > 0))]
  if (ownerUserIds.length === 0) return [...items]
  const authors = await service.extensionAuthors(ownerUserIds).catch(() => new Map())
  return items.map(item => {
    if (effectiveExtensionPublisherRole(item) !== 'author') return item
    if (item.owner_user_id === undefined) return item
    const author = authors.get(item.owner_user_id)
    if (author === undefined) return item
    return {
      ...item,
      owner_name: author.displayName,
      ...(author.arkmeId === undefined ? {} : { owner_arkme_id: author.arkmeId }),
      ...(author.avatarRef === undefined ? {} : { owner_avatar_ref: author.avatarRef }),
      ...(author.avatarFallback === undefined ? {} : { owner_avatar_fallback: author.avatarFallback }),
    }
  })
}

export async function enrichExtensionPageAuthors(
  service: ArkmeService,
  page: ArkmeExtensionCatalogPage,
): Promise<ArkmeExtensionCatalogPage> {
  return { ...page, items: await enrichExtensionAuthors(service, page.items) }
}

export function requiredCallParam(
  params: Record<string, unknown>,
  key: string,
  code: string,
  maxLength = 512,
): string {
  const value = stringParam(params, key).trim()
  if (value === '' || value.length > maxLength) {
    throw new ArkmePluginError(code, '呼叫请求参数无效', false)
  }
  return value
}

export function requiredInterwovenParam(params: Record<string, unknown>, key: string): string {
  const value = stringParam(params, key).trim()
  if (value === '' || value.length > 4096) {
    throw new ArkmePluginError('interwoven-param-invalid', '交织瞬间请求参数无效', false, 400)
  }
  return value
}

export function requiredRelatedQuickNoteParam(
  params: Record<string, unknown>,
  key: string,
  maxLength = 4096,
): string {
  const value = stringParam(params, key).trim()
  if (value === '' || value.length > maxLength) {
    throw new ArkmePluginError('related-quick-note-param-invalid', '相关快记请求参数无效', false, 400)
  }
  return value
}

export function outgoingMediaTypeParam(params: Record<string, unknown>): 'audio' | 'video' {
  const value = stringParam(params, 'mediaType')
  if (value !== 'audio' && value !== 'video') {
    throw new ArkmePluginError('call-media-type-invalid', '呼叫媒体类型无效', false)
  }
  return value
}

export function arkoWaitMillisParam(params: Record<string, unknown>): number {
  const raw = numberParam(params, 'waitSeconds', 25)
  const seconds = Math.min(55, Math.max(1, Math.trunc(raw)))
  return seconds * 1000
}

export const OUTGOING_FAILURE_CODES = new Set<ArkmeOutgoingCallFailureCode>([
  'call-ui-unavailable',
  'call-active',
  'call-source-invalid',
  'call-peer-unavailable',
  'call-permission-denied',
  'call-bootstrap-failed',
  'call-engine-failed',
  'call-cancelled',
])

export function outgoingFailureCodeParam(params: Record<string, unknown>): ArkmeOutgoingCallFailureCode {
  const code = stringParam(params, 'code') as ArkmeOutgoingCallFailureCode
  if (!OUTGOING_FAILURE_CODES.has(code)) {
    throw new ArkmePluginError('call-failure-invalid', '呼叫失败类型无效', false)
  }
  return code
}

export function outgoingDiagTextParam(params: Record<string, unknown>, key: string, maxLength: number): string {
  return stringParam(params, key)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, maxLength)
}

export function cursorParam(params: Record<string, unknown>): ArkmeRecordCursor | undefined {
  const raw = params.cursor
  if (raw === null || typeof raw !== 'object') return undefined
  const cursor = raw as Record<string, unknown>
  const sendAtMillis = numberParam(cursor, 'sendAtMillis', 0)
  const recordUid = stringParam(cursor, 'recordUid')
  return sendAtMillis > 0 && recordUid !== '' ? { sendAtMillis, recordUid } : undefined
}

export function timelineCursorParam(params: Record<string, unknown>): ArkmeTimelineCursor | undefined {
  const raw = params.cursor
  if (raw === null || typeof raw !== 'object') return undefined
  const cursor = raw as Record<string, unknown>
  if (cursor.firstUnread !== undefined && (cursor.firstUnread !== true || cursor.afterSequence === undefined || cursor.unified !== undefined)) {
    throw new ArkmePluginError('chat-timeline-sequence-invalid', '消息序号无效', false, 400)
  }
  if (cursor.unified !== undefined) return { unified: cursor.unified as import('../unified-chat-timeline.js').ArkmeUnifiedTimelineQuery }
  const sendAtMillis = numberParam(cursor, 'sendAtMillis', 0)
  const itemUid = stringParam(cursor, 'itemUid')
  const beforeSequence = numberParam(cursor, 'beforeSequence', 0)
  if (cursor.afterSequence !== undefined) {
    if (!Number.isSafeInteger(cursor.afterSequence) || Number(cursor.afterSequence) < 0 || beforeSequence > 0) {
      throw new ArkmePluginError('chat-timeline-sequence-invalid', '消息序号无效', false, 400)
    }
    return { afterSequence: Number(cursor.afterSequence), ...(cursor.firstUnread === true ? { firstUnread: true } : {}) }
  }
  if (beforeSequence > 0) return { beforeSequence }
  return sendAtMillis > 0 && itemUid !== '' ? { sendAtMillis, itemUid } : undefined
}

export function humanMentionsParam(params: Record<string, unknown>): ArkmeHumanMentionInput[] {
  const values = params.humanMentions
  if (values === undefined) return []
  if (!Array.isArray(values)) throw new ArkmePluginError('human-mention-invalid', '真人 mention 参数无效', false, 400)
  return values.map(value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new ArkmePluginError('human-mention-invalid', '真人 mention 参数无效', false, 400)
    }
    const item = value as Record<string, unknown>
    const all = item.all === true
    const mentionRef = stringParam(item, 'mentionRef')
    const memberRef = stringParam(item, 'memberRef')
    if (all ? mentionRef !== '' || memberRef !== '' : mentionRef === '' || memberRef !== '') {
      throw new ArkmePluginError('human-mention-invalid', '真人 mention 类型与引用不匹配', false, 400)
    }
    return {
      ...(all ? { all } : { mentionRef }),
      startIndex: numberParam(item, 'startIndex', -1),
      length: numberParam(item, 'length', 0),
    }
  })
}

export function messageReadReceiptItemsParam(params: Record<string, unknown>): ArkmeMessageReadReceiptQueryItem[] {
  const values = params.items
  if (!Array.isArray(values)) {
    throw new ArkmePluginError('message-read-receipt-items-invalid', '消息已读状态参数无效', false, 400)
  }
  return values.map(value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new ArkmePluginError('message-read-receipt-items-invalid', '消息已读状态参数无效', false, 400)
    }
    const item = value as Record<string, unknown>
    return { itemUid: stringParam(item, 'itemUid'), sequence: numberParam(item, 'sequence', 0) }
  })
}

export function botMentionsParam(params: Record<string, unknown>): ArkmeBotMentionInput[] {
  const values = params.botMentions
  if (values === undefined) return []
  if (!Array.isArray(values)) throw new ArkmePluginError('bot-mention-invalid', 'Bot mention 参数无效', false, 400)
  return values.map(value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new ArkmePluginError('bot-mention-invalid', 'Bot mention 参数无效', false, 400)
    }
    const item = value as Record<string, unknown>
    return {
      botRef: stringParam(item, 'botRef'),
      startIndex: numberParam(item, 'startIndex', -1),
      length: numberParam(item, 'length', 0),
    }
  })
}

export function teamMentionsParam(params:Record<string,unknown>) { return readTeamMentionInputs(params.teamMentions) }

export function botRefsParam(params: Record<string, unknown>): string[] {
  const values = params.botRefs
  if (values === undefined) return []
  if (!Array.isArray(values)) throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用参数无效', false, 400)
  return values.map(value => String(value).trim())
}

export function optionalTextFormatParam(params: Record<string, unknown>): 'plain' | 'markdown' | undefined {
  if (params.textFormat === undefined) return undefined
  if (params.textFormat !== 'plain' && params.textFormat !== 'markdown') {
    throw new ArkmePluginError('text-format-invalid', '正文格式无效', false, 400)
  }
  return params.textFormat
}

export function richSendParam(params: Record<string, unknown>): ArkmeRichSendInput {
  const textFormat = optionalTextFormatParam(params)
  const rawAssets = Array.isArray(params.assets) ? params.assets : []
  const thinkingDurationMillis = Math.max(0, Math.trunc(numberParam(params, 'thinkingDurationMillis', 0)))
  const recordDurationMillis = Math.max(0, Math.trunc(numberParam(params, 'recordDurationMillis', 0)))
  const captureContext = captureContextParam(params)
  const teamMentions=teamMentionsParam(params)
  const humanMentions = humanMentionsParam(params)
  const botMentions = botMentionsParam(params)
  const assets = rawAssets.flatMap(raw => {
    if (raw === null || typeof raw !== 'object') return []
    const asset = raw as Record<string, unknown>
    const fileKind = numberParam(asset, 'fileKind', 0)
    if (![1, 2, 3, 4].includes(fileKind)) return []
    return [{
      fileAssetUid: stringParam(asset, 'fileAssetUid'),
      fileName: stringParam(asset, 'fileName'),
      mimeType: stringParam(asset, 'mimeType'),
      size: numberParam(asset, 'size', 0),
      fileKind: fileKind as 1 | 2 | 3 | 4,
    }]
  })
  const backgroundSound = richBackgroundSoundParam(params)
  return {
    ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
    ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
    ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
    title: stringParam(params, 'title'),
    textContent: stringParam(params, 'textContent'),
    ...(params.textFormat === undefined ? {} : { textFormat: params.textFormat as 'plain' | 'markdown' }),
    displayKind: numberParam(params, 'displayKind', 0) === 1 ? 1 : 0,
    ...(thinkingDurationMillis === 0 ? {} : { thinkingDurationMillis }),
    ...(recordDurationMillis === 0 ? {} : { recordDurationMillis }),
    ...(captureContext === undefined ? {} : { captureContext }),
    ...(teamMentions.length===0?{}:{teamMentions}),
    ...(humanMentions.length === 0 ? {} : { humanMentions }),
    ...(botMentions.length === 0 ? {} : { botMentions }),
    assets,
    ...(backgroundSound === undefined ? {} : { backgroundSound }),
  }
}

export function richBackgroundSoundParam(params: Record<string, unknown>): ArkmeRichSendInput['backgroundSound'] {
  const raw = params.backgroundSound
  if (raw === undefined) return undefined
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArkmePluginError('background-sound-invalid', '背景音参数无效', false, 400)
  }
  const value = raw as Record<string, unknown>
  if (!Array.isArray(value.assets) || !Array.isArray(value.amplitudes)) {
    throw new ArkmePluginError('background-sound-invalid', '背景音资产或振幅参数无效', false, 400)
  }
  const assets = value.assets.map(rawAsset => {
    if (rawAsset === null || typeof rawAsset !== 'object' || Array.isArray(rawAsset)) {
      throw new ArkmePluginError('background-sound-file-invalid', '背景音资产参数无效', false, 400)
    }
    const asset = rawAsset as Record<string, unknown>
    return {
      fileAssetUid: stringParam(asset, 'fileAssetUid'),
      fileName: stringParam(asset, 'fileName'),
      mimeType: stringParam(asset, 'mimeType'),
      size: numberParam(asset, 'size', -1),
      fileKind: numberParam(asset, 'fileKind', 0) as 1 | 2 | 3 | 4,
    }
  })
  return arkmeRichBackgroundSound({ assets, amplitudes: value.amplitudes as number[] })
}

export function fileBackgroundSoundParam(
  params: Record<string, unknown>,
  allFileRefs: readonly string[],
): ArkmeFileBackgroundSoundInput | undefined {
  const raw = params.backgroundSound
  if (raw === undefined) return undefined
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArkmePluginError('background-sound-invalid', '背景音参数无效', false, 400)
  }
  const value = raw as Record<string, unknown>
  if (!Array.isArray(value.fileRefs) || !Array.isArray(value.amplitudes)
    || value.fileRefs.some(ref => typeof ref !== 'string')) {
    throw new ArkmePluginError('background-sound-invalid', '背景音文件引用或振幅参数无效', false, 400)
  }
  return arkmeFileBackgroundSound({
    fileRefs: value.fileRefs as string[],
    amplitudes: value.amplitudes as number[],
  }, allFileRefs)
}

export function favoriteStickerItemParam(params: Record<string, unknown>): ArkmeFavoriteStickerAddInput {
  if (params.item === null || typeof params.item !== 'object' || Array.isArray(params.item)) {
    throw new ArkmePluginError('favorite-sticker-invalid', '收藏表情参数无效', false, 400)
  }
  const item = params.item as Record<string, unknown>
  const stickerPackId = stringParam(item, 'stickerPackId') || stringParam(item, 'sticker_pack_id')
  const stickerPackVersion = stringParam(item, 'stickerPackVersion') || stringParam(item, 'sticker_pack_version')
  const stickerId = stringParam(item, 'stickerId') || stringParam(item, 'sticker_id')
  const stickerCaption = stringParam(item, 'stickerCaption') || stringParam(item, 'sticker_caption')
  return {
    fileAssetUid: stringParam(item, 'fileAssetUid'),
    fileName: stringParam(item, 'fileName'),
    mimeType: stringParam(item, 'mimeType'),
    size: Math.max(0, Math.trunc(numberParam(item, 'size', 0))),
    fileKind: 1,
    ...(item.isAnimated === true ? { isAnimated: true } : {}),
    ...(stickerPackId === '' ? {} : { stickerPackId }),
    ...(stickerPackVersion === '' ? {} : { stickerPackVersion }),
    ...(stickerId === '' ? {} : { stickerId }),
    ...(stickerCaption === '' ? {} : { stickerCaption }),
  }
}

export function favoriteStickerManageActionParam(params: Record<string, unknown>): ArkmeFavoriteStickerManageAction {
  const action = stringParam(params, 'action')
  if (action === 'move-to-front' || action === 'delete') return action
  throw new ArkmePluginError('favorite-sticker-manage-invalid', '收藏表情管理操作无效', false, 400)
}

export function worldPublishFileAssetsParam(params: Record<string, unknown>): ArkmeWorldPublishFileAsset[] {
  const rawAssets = Array.isArray(params.fileAssets) ? params.fileAssets : []
  if (rawAssets.length === 0 || rawAssets.length > ARKME_WORLD_PUBLISH_MAX_IMAGES) {
    throw new ArkmePluginError('world-publish-assets-invalid', `请选择 1 至 ${String(ARKME_WORLD_PUBLISH_MAX_IMAGES)} 张图片`, false, 400)
  }
  return rawAssets.map(raw => {
    if (raw === null || typeof raw !== 'object') {
      throw new ArkmePluginError('world-publish-assets-invalid', '世界图片参数无效', false, 400)
    }
    const asset = raw as Record<string, unknown>
    const fileAssetUid = stringParam(asset, 'fileAssetUid').trim()
    const fileName = stringParam(asset, 'fileName').trim()
    const mimeType = stringParam(asset, 'mimeType').trim().toLowerCase()
    const size = numberParam(asset, 'size', 0)
    const fileKind = numberParam(asset, 'fileKind', 0)
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(fileAssetUid) || fileName === '' || fileName.length > 255
      || !mimeType.startsWith('image/') || !Number.isSafeInteger(size) || size <= 0 || size > ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES
      || fileKind !== 1) {
      throw new ArkmePluginError('world-publish-assets-invalid', '世界图片参数无效', false, 400)
    }
    return { fileAssetUid, fileName, mimeType, size, fileKind: 1 }
  })
}

export function captchaParam(params: Record<string, unknown>): ArkmeCaptchaResult {
  const raw = params.captcha
  const source = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return {
    lot_number: stringParam(source, 'lot_number'),
    captcha_output: stringParam(source, 'captcha_output'),
    pass_token: stringParam(source, 'pass_token'),
    gen_time: stringParam(source, 'gen_time'),
  }
}

export interface ArkmeExtensionRuntimeInvoker {
  invokePersistent(extensionId: string, method: string, args: unknown): Promise<unknown>
  invokeBundle(packageName: string, method: string, args: unknown): Promise<unknown>
}

export function requireOpenApiMcpController(
  controller: Pick<ManagedOpenApiMcpController, 'status' | 'retry'> | undefined,
): Pick<ManagedOpenApiMcpController, 'status' | 'retry'> {
  if (controller === undefined) {
    throw new ArkmePluginError('openapi-mcp-unavailable', 'OpenAPI MCP 托管能力当前不可用', true, 503)
  }
  return controller
}

export function requireTeamService(service: TeamServicePort | undefined): TeamServicePort {
  if (service === undefined) {
    throw new ArkmePluginError('team-openapi-unavailable', '团队开放平台能力当前不可用', true, 503)
  }
  return service
}

export function requireUpdateManager(
  updateManager: Pick<
    ArkmePluginUpdateManager,
    'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
  > | undefined,
): Pick<
  ArkmePluginUpdateManager,
  'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
> {
  if (updateManager === undefined) {
    throw new ArkmePluginError('plugin-update-unavailable', '插件更新检查暂不可用', true, 503)
  }
  return updateManager
}

export function requireRemoteHost(host: DshRemoteHostFacade | undefined, reason?: () => string): DshRemoteHostFacade {
  if (host === undefined) throw new ArkmePluginError('CAPABILITY_UNSUPPORTED', reason?.() ?? '当前 DSH 未加载远控 Host', false, 503)
  return host
}

export function requireExtensionInstallTasks(tasks: ArkmeExtensionInstallTasks | undefined): ArkmeExtensionInstallTasks {
  if (tasks === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '当前 DSH 未加载扩展安装运行时', false, 503)
  }
  return tasks
}

export function requireExtensionManager(manager: ArkmeExtensionManager | undefined): ArkmeExtensionManager {
  if (manager === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '当前 DSH 未加载 Dynamic Cordis Runner，市集不可用', false, 503)
  }
  return manager
}

export function requireExtensionRuntime(runtime: ArkmeExtensionRuntimeInvoker | undefined): ArkmeExtensionRuntimeInvoker {
  if (runtime === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '当前 DSH 未加载扩展执行运行时', false, 503)
  }
  return runtime
}

export function requireDesktopQuarantine(
  quarantine: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'> | undefined,
): Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'> {
  if (quarantine === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '桌面扩展恢复状态尚未就绪', false, 503)
  }
  return quarantine
}

export function requireOwnedExtensionInventory(inventory: ArkmeOwnedExtensionInventory | undefined): ArkmeOwnedExtensionInventory {
  if (inventory === undefined) throw new ArkmePluginError('extension-runtime-unavailable', '扩展运行时尚未就绪', true, 503)
  return inventory
}

export function extensionVisibilityParam(params: Record<string, unknown>): 'private' | 'unlisted' | 'public' {
  const value = stringParam(params, 'visibility')
  if (!['private', 'unlisted', 'public'].includes(value)) {
    throw new ArkmePluginError('extension-visibility-invalid', '扩展可见范围无效', false, 400)
  }
  return value as 'private' | 'unlisted' | 'public'
}

export function extensionEditableVisibilityParam(params: Record<string, unknown>): 'private' | 'public' {
  const value = stringParam(params, 'visibility')
  if (value !== 'private' && value !== 'public') {
    throw new ArkmePluginError('extension-metadata-invalid', '扩展可见范围无效', false, 400)
  }
  return value
}

export function longArticleImagesParam(params: Record<string, unknown>): import('../types.js').ArkmeLongArticleImage[] | undefined {
  if (params.images === undefined) return undefined
  if (!Array.isArray(params.images)) throw new TypeError('Long article images must be an array')
  return params.images.map(value => {
    if (!value || typeof value !== 'object') throw new TypeError('Invalid long article image')
    const image = value as Record<string, unknown>
    if (typeof image.fileRef !== 'string' && typeof image.fileAssetUid !== 'string') throw new TypeError('Image reference is required')
    return { ...(typeof image.fileRef === 'string' ? {fileRef:image.fileRef} : {}), ...(typeof image.fileAssetUid === 'string' ? {fileAssetUid:image.fileAssetUid} : {}) }
  })
}

export function arkoHistoryQueryParams(params: Record<string, unknown> | undefined): ArkmeArkoHistoryQuery {
  const result: ArkmeArkoHistoryQuery = {}
  for (const key of ['cursor', 'direction', 'role', 'lane'] as const) {
    const value = params?.[key]
    if (value === undefined) continue
    if (typeof value !== 'string') throw new ArkmePluginError('arko-history-invalid', '历史查询参数无效', false, 400)
    Object.assign(result, { [key]: value })
  }
  for (const key of ['limit', 'startAtMillis', 'endAtMillis', 'sessionId'] as const) {
    const value = params?.[key]
    if (value === undefined) continue
    if (typeof value !== 'number') throw new ArkmePluginError('arko-history-invalid', '历史查询参数无效', false, 400)
    result[key] = value
  }
  return result
}

export function recordExportOptions(params: Record<string, unknown>): import('../data-management.js').ArkmeRecordExportOptions {
  if (params.confirmed !== true || ![1, 2].includes(params.orderKind as number)) throw new ArkmePluginError('record-export-confirmation-required', '请确认后再导出', false, 400)
  if (params.previewUid !== undefined && params.selection === undefined) throw new ArkmePluginError('record-export-range-invalid', '缺少导出范围', false, 400)
  return { expectedAccountScope: stringParam(params, 'expectedAccountScope'), confirmed: true, orderKind: params.orderKind as 1 | 2,
    ...(params.destinationRef === undefined ? {} : {destinationRef: stringParam(params,'destinationRef')}),
    ...(params.selection === undefined ? {} : { selection: exportSelection(params.selection), previewUid: stringParam(params, 'previewUid') }) }
}
