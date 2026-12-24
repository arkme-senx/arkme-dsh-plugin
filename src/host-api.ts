import { localRecordingDevice } from './recording-device.js'
import { RecordingImportContractError } from './recording-import-contract.js'
import { normalizeRecordingSourceTag } from './recording-origin.js'
import { MAX_RECORDING_ORIGIN_FILTER_KEYS } from './recording-origin-shared.js'
import { recordingDeliveryQuery } from './recording-delivery.js'
import { readPriorityHeader, supportsBackgroundRead } from './read-scheduling.js'
import { directoryTraceHeader, directoryTraceSignals, groupInteractionTrace, groupInteractionTraceEnabled, isDirectoryTraceId } from './group-interaction-diagnostics.js'
import type { LocalRecorderOwner } from './local-recorder/owner.js'
import type { LocalCaseOwner } from './local-case/owner.js'
import { callLocalRecorder } from './local-recorder/routes.js'
import {readTeamMentionInputs} from './services/group-team-mention.js'
import { ARRANGEMENT_OCCURRENCE_ACTIONS } from './arrangement-occurrence.js'
import { exportSelection } from './services/record-export-range-service.js'
import {
  RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES,
  type RecordManifestImportItemInput,
} from './record-manifest-import-contract.js'
import { DayReviewConfirmation } from './calendar-day-review-confirmation.js'
import { RECORDING_DELETION_CONFIRMATION_QUERY } from './recording-deletion-contract.js'
import {readTeamRepresentationSelection} from './services/group-representation.js'
import { recordingStrategy } from './recording-strategy-contract.js'
import type { RealtimeDictationRequest } from './realtime-dictation-contract.js'
import { parseDayReviewQuery, reviewText } from './calendar-day-review.js'
import type { ArkmeArkoHistoryQuery } from './arko-history-contract.js'
import type { ArkmeCapabilityUpdate } from './capabilities.js'
import type { OfflineContextRequest } from './offline-context-contract.js'
import type { ExploreQuery, ExploreMutation } from './explore-contract.js'
import type { ArkmeRecordingWindow } from './types.js'
import { objectValue } from './services/service.js'
import type {ArkmeTeamProfileUpdate} from './team-profile-contract.js'
import type { AppMigrationManager } from './app-migration.js'
import { parseArrangementBoardCachePages } from './arrangement-board-cache.js'
import type { TeamAppOperation } from './team-app-contract.js'
import type { RecordAppOperation } from './record-app-contract.js'
import type { DshAccountSessions } from './dsh-remote/account-sessions.js'
import { DSH_DIRECTORY_DELTA_MAX_BYTES, parseDshDirectoryDelta, type DshDirectoryDelta } from './dsh-remote/account-session-directory.js'
import { parseArkmeRecordReeditMentions, parseArkmeRecordReeditCapture } from './record-reedit-contract.js'
import { recordOwnerId } from './record-owner-id.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readDirectoryPage } from './directory-reader.js'
import { ArkmePluginError, ArkmeService } from './arkme-service.js'
import { isOriginTrusted } from './web-cookie-session-store.js'
import { ArkmeDirectMessageAdmissionError } from './services/direct-message-admission-service.js'
import { isArkmeBotAvatarRef } from './bot-avatar-ref.js'
import { ArkmePluginUpdateError, ArkmePluginUpdateManager } from './plugin-update.js'
import { readMessageQuote } from './message-quote.js'
import { ArkmeOutgoingCallError, type ArkmeOutgoingCallFailureCode } from './outgoing-call-contract.js'
import type {
  ArkmeAiVideoJobStatus, ArkmeArrangementListStatus, ArkmeArrangementMutationIntent, ArkmeBotProvider,
  ArkmeBillingPaymentMethod, ArkmeBotMentionInput, ArkmeConversationMemberRecordMode,
  ArkmeDirectorySectionKind, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerManageAction,
  ArkmeGroupAiPolishThreadMessage, ArkmeHumanMentionInput, ArkmeMessageReadReceiptQueryItem,
  ArkmeMessageReportType,
  ArkmePluginRequest, ArkmePluginResponse, ArkmeRecordCursor,
  ArkmeRecordCaptureContext, ArkmeRecordLocationCapture, ArkmeRichSendInput, ArkmeSearchSceneKind, ArkmeSourceDirectory, ArkmeTimelineCursor,
  ArkmeUserBanOwnerRecord, ArkmeUserBanOwnerSnapshot, ArkmeUserBanRecord, ArkmeUserBanSnapshot,
  ArkmeWorldPublishFileAsset,
} from './types.js'
import type { ArkmeCaptchaResult } from './types.js'
import { ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES, ARKME_WORLD_PUBLISH_MAX_IMAGES } from './types.js'
import type { ArkmeExtensionManager } from './extensions/manager.js'
import type { ArkmeCloudMarketClient } from './extensions/cloud-market-client.js'
import type { ArkmeExtensionInstallTasks } from './extensions/install-tasks.js'
import type { ArkmeOwnedExtensionInventory } from './extensions/owned-inventory.js'
import type { ArkmeDesktopExtensionQuarantine } from './extensions/desktop-quarantine.js'
import type { ArkmeExtensionCatalogItem, ArkmeExtensionCatalogPage, ArkmeExtensionCatalogSort } from './extensions/types.js'
import { effectiveExtensionPublisherRole } from './extensions/publisher-role.js'
import { DshRemoteError } from './dsh-remote/errors.js'
import type { DshRemoteHostFacade } from './dsh-remote/types.js'
import { ARKME_RUNTIME_INSTANCE_ID } from './runtime-instance.js'
import { historyReadTrace, measureConversationRead } from './conversation-read-diagnostics.js'
import {
  arkmeExtensionShareRefFromLink,
  arkmeIsGenericLinkMetadataTitle,
  arkmeRequiredLinkMetadataFallback,
  type ArkmeLinkMetadata,
} from './link-metadata.js'
import type { ArkmeFileBackgroundSoundInput } from './file-transfer-contract.js'
import { arkmeFileBackgroundSound, arkmeRichBackgroundSound } from './record-background-sound.js'
import { parseArkmeRecordReeditAttachments } from './record-reedit-contract.js'
import type { ManagedOpenApiMcpController } from './openapi-mcp/controller.js'
import type { TeamServicePort } from './services/team-service.js'
import type {
  ArkmeDesktopMiniAppRuntime,
  DesktopMiniAppGrantInput,
  DesktopMiniAppSessionSummary,
} from './miniapps/desktop-runtime.js'
import { DESKTOP_MINIAPP_BRIDGE_VERSION, type DesktopMiniAppConversationContext } from './miniapps/types.js'
import { createDesktopSystemAccountBridge } from './miniapps/system-account-host-bridge.js'

function isSensitiveTeamIdLaunchParamKey(key: string): boolean {
  return key.trim().toLowerCase() === 'team_id'
}

function sanitizeMiniAppSessionForRenderer(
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

const MAX_STANDARD_REQUEST_BYTES = 128 * 1024
const MAX_MESSAGE_ACTION_REF_CHARS = 1024 * 1024
const MAX_MESSAGE_REPORT_REF_CHARS = 4_096
const MAX_MESSAGE_WITHDRAWAL_REF_CHARS = 4_096
const MAX_RELATED_QUICK_NOTE_REQUEST_BYTES = MAX_MESSAGE_ACTION_REF_CHARS + (64 * 1024)
const MAX_OWNER_MESSAGE_ACTION_REQUEST_BYTES = 10 * 1024 * 1024
const MAX_NATIVE_REQUEST_BYTES = 64 * 1024 * 1024
export const MAX_HOST_API_REQUEST_BYTES = MAX_NATIVE_REQUEST_BYTES
const MAX_REQUEST_BYTES = MAX_HOST_API_REQUEST_BYTES

function modelHubPayload<T>(params: Record<string, unknown>): T {
  if (params.input !== undefined && params.input !== null && typeof params.input === 'object' && !Array.isArray(params.input)) {
    return params.input as T
  }
  const rest = { ...params }
  delete rest.expectedAccountScope
  return rest as unknown as T
}

function searchScopeParam(params: Record<string, unknown> | undefined): { searchScope?: 'global' | 'topic' | 'chat_session' } {
  if (params?.searchScope === undefined) return {}
  const value = params.searchScope
  if (value !== 'global' && value !== 'topic' && value !== 'chat_session') {
    throw new ArkmePluginError('search-source-invalid', '搜索范围无效', false, 400)
  }
  return { searchScope: value }
}

function requestBytesLimit(operation: string, params?: unknown): number {
  if (operation === 'records.import-manifest.prepare') return RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES
  if (operation === 'recordings.transcript.page' || operation === 'recordings.transcript.seek' || operation === 'recordings.day.overview' || operation === 'recordings.day.review' || operation === 'recordings.watch') return MAX_OWNER_MESSAGE_ACTION_REQUEST_BYTES
  if (operation === 'team.world' && params && typeof params === 'object' && (params as Record<string, unknown>).action === 'image-upload') return Math.ceil(ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES / 3) * 4 + 64 * 1024
  if (operation === 'dictation.transcribe') return 600 * 1024
  if (operation === 'models.hub.media.execute') return 512 * 1024
  if (operation === 'miniapps.desktop.bridge') return 300 * 1024
  if (operation === 'native-chat.local-mark.list' || operation === 'native-chat.local-mark.change' || operation === 'arko.local-mark.list' || operation === 'arko.local-mark.change') return 2 * 1024 * 1024
  // A selection contains up to 100 signed item references, not 100 raw IDs.
  if (['recordings.speaker.correction.apply', 'recordings.speaker.correction.preview', 'recordings.speaker.evidence.query'].includes(operation)) return 1024 * 1024
  if (operation === 'team.profile.avatar.upload' || operation === 'team.app.profile.avatar.upload') return 3*1024*1024
  if (operation === 'remote.session.native') return MAX_NATIVE_REQUEST_BYTES
  if (operation === 'source.related-quick-notes.from-message' || operation === 'source.message-thoughts.query' || operation.startsWith('source.message-thought-continuations.')) return MAX_RELATED_QUICK_NOTE_REQUEST_BYTES
  if (operation === 'message-actions.copy-link' || operation === 'message-actions.forward' || operation === 'native-chat.forward' || operation === 'native-chat.copy-link') {
    return MAX_OWNER_MESSAGE_ACTION_REQUEST_BYTES
  }
  return MAX_STANDARD_REQUEST_BYTES
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

async function readRequest(req: IncomingMessage): Promise<ArkmePluginRequest> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > MAX_REQUEST_BYTES) {
      throw new ArkmePluginError('request-too-large', '请求内容过大', false, 413)
    }
    chunks.push(buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new ArkmePluginError('request-invalid', '请求 JSON 无效', false, 400, { cause: error })
  }
  if (value === null || typeof value !== 'object') {
    throw new ArkmePluginError('request-invalid', '请求格式无效', false)
  }
  const source = value as Record<string, unknown>
  if (typeof source.operation !== 'string') {
    throw new ArkmePluginError('operation-required', '缺少操作类型', false)
  }
  if (bytes > requestBytesLimit(source.operation, source.params)) {
    throw new ArkmePluginError('request-too-large', '请求内容过大', false, 413)
  }
  return {
    operation: source.operation as ArkmePluginRequest['operation'],
    ...(source.params !== null && typeof source.params === 'object'
      ? { params: source.params as Record<string, unknown> }
      : {}),
  }
}

function writeJson(res: ServerResponse, status: number, body: ArkmePluginResponse, started?: number, phases?: string): void {
  const encodeStarted = phases === undefined ? undefined : performance.now()
  const encoded = JSON.stringify(body)
  if (encodeStarted !== undefined) {
    phases = `${phases ? phases + ', ' : ''}arkme-host-encode;dur=${(performance.now() - encodeStarted).toFixed(1)}`
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(encoded),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // Standard timing metadata separates Host execution from browser queueing
    // and transport. No request parameters, identity or upstream URL is exposed.
    ...(started === undefined ? {} : { 'Server-Timing': `arkme;dur=${Math.max(0, performance.now() - started).toFixed(1)}${phases ? ', ' + phases : ''}` }),
  })
  res.end(encoded)
}

function stringParam(params: Record<string, unknown>, key: string): string {
  return typeof params[key] === 'string' ? params[key] : ''
}

function browserUserBanRecord(record: ArkmeUserBanOwnerRecord): ArkmeUserBanRecord {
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

function browserUserBanSnapshot(snapshot: ArkmeUserBanOwnerSnapshot): ArkmeUserBanSnapshot {
  return {
    sourceRef: snapshot.sourceRef,
    displayName: snapshot.displayName,
    exists: snapshot.exists,
    banned: snapshot.banned,
    ...(snapshot.record === undefined ? {} : { record: browserUserBanRecord(snapshot.record) }),
  }
}

async function resolveExtensionShareLinkMetadata(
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

async function resolveArkmeLinkMetadata(
  service: ArkmeService,
  url: string,
  options: { signal?: AbortSignal },
  extensionManager?: Pick<ArkmeExtensionManager, 'readSharedDetail'>,
): Promise<ArkmeLinkMetadata | null> {
  const pageMetadata = await service.resolveLinkMetadata(url, options)
  return await resolveExtensionShareLinkMetadata(url, pageMetadata, extensionManager, options.signal)
}

function billingIdentifierParam(
  params: Record<string, unknown>,
  key: string,
  code: string,
  message: string,
): string {
  const value = stringParam(params, key).trim()
  if (value === '' || value.length > 256) throw new ArkmePluginError(code, message, false, 400)
  return value
}

function billingUuidParam(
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

function billingPaymentMethodParam(
  params: Record<string, unknown>,
  code = 'billing-payment-method-invalid',
): ArkmeBillingPaymentMethod {
  const value = stringParam(params, 'paymentMethod')
  if (value !== 'alipay_pc_web' && value !== 'wechat_native') {
    throw new ArkmePluginError(code, '支付方式无效', false, 400)
  }
  return value
}

function recordingWindowParam(value: unknown): import('./types.js').ArkmeRecordingWindow {
  const params = objectValue(value)
  return { dateStamp: numberParam(params, 'dateStamp', Number.NaN), endStamp: numberParam(params, 'endStamp', Number.NaN),
    timeZone: stringParam(params, 'timeZone'), date: stringParam(params, 'date') }
}

function numberParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const value = params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optionalNumberParam(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ArkmePluginError('team-input-invalid', '团队请求参数无效', false, 400)
  }
  return value
}

function optionalTeamStringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key]
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string') {
    throw new ArkmePluginError('team-input-invalid', '团队请求参数无效', false, 400)
  }
  return value
}

function objectArrayParam(params: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const values = params[key]
  if (!Array.isArray(values) || values.some(value => value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw new ArkmePluginError('team-input-invalid', '团队请求参数无效', false, 400)
  }
  return values as Record<string, unknown>[]
}

function captureContextParam(params: Record<string, unknown>): ArkmeRecordCaptureContext | undefined {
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

function recordLocationCaptureParam(params: Record<string, unknown>): ArkmeRecordLocationCapture {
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

const ARKME_DIRECTORY_SECTIONS = new Set<ArkmeDirectorySectionKind>([
  'groups', 'bots', 'unmarked-speakers', 'teams', 'contacts',
])

function directorySectionParam(params: Record<string, unknown>): ArkmeDirectorySectionKind {
  const section = stringParam(params, 'section')
  if (!ARKME_DIRECTORY_SECTIONS.has(section as ArkmeDirectorySectionKind)) {
    throw new ArkmePluginError('directory-section-invalid', '联系人目录分组无效', false, 400)
  }
  return section as ArkmeDirectorySectionKind
}

function directoryLimitParam(params: Record<string, unknown>, fallback = 30): number {
  return Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', fallback))))
}

function recordingSpeakerScopeParam(params: Record<string, unknown>): 'item' | 'speaker' {
  const scope = stringParam(params, 'scope')
  if (scope === 'item' || scope === 'speaker') return scope
  throw new ArkmePluginError('recording-speaker-scope-invalid', '说话人修改范围无效', false, 400)
}

function recordingProjectionKindParam(params: Record<string, unknown>): 'summary' | 'timeline' {
  const kind = stringParam(params, 'kind')
  if (kind === 'summary' || kind === 'timeline') return kind
  throw new ArkmePluginError('recording-generation-kind-invalid', '录音生成类型无效', false, 400)
}

function recordingSummaryModelRouteParam(params: Record<string, unknown>, required: boolean): string {
  const routeKey = stringParam(params, 'routeKey').trim()
  if ((!required && routeKey === '') || (routeKey !== '' && routeKey.length <= 256)) return routeKey
  throw new ArkmePluginError('recording-summary-model-route-invalid', '录音总结模型无效', false, 400)
}

function recordingImportOwnershipParam(params: Record<string, unknown>): 'self' | 'other' {
  const ownership = stringParam(params, 'ownership')
  if (ownership === 'self' || ownership === 'other') return ownership
  throw new ArkmePluginError('recording-import-owner-invalid', '录音数据归属无效', false, 400)
}

function unmarkedSpeakerMarkInputParam(params: Record<string, unknown>): {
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

function conversationMemberRecordModeParam(params: Record<string, unknown>): ArkmeConversationMemberRecordMode {
  const mode = stringParam(params, 'mode')
  if (mode === 'owner' || mode === 'mentioned') return mode
  throw new ArkmePluginError('chat-member-record-mode-invalid', '成员快记模式无效', false, 400)
}

function conversationDirectoryEntryKindParam(params: Record<string, unknown>): 'source' | 'bot' {
  const entryKind = stringParam(params, 'entryKind')
  if (entryKind === 'source' || entryKind === 'bot') return entryKind
  throw new ArkmePluginError('conversation-directory-entry-kind-invalid', '会话列表条目类型无效', false, 400)
}

function extensionCatalogSortParam(params: Record<string, unknown>): ArkmeExtensionCatalogSort | undefined {
  const value = stringParam(params, 'sort')
  if (value === '') return undefined
  if (value === 'published_at' || value === 'rating' || value === 'comments' || value === 'opens' || value === 'created_at') return value
  throw new ArkmePluginError('extension-catalog-sort-invalid', '市集排序参数无效', false, 400)
}

function booleanParam(params: Record<string, unknown>, key: string): boolean {
  return params[key] === true
}

function botProviderParam(params: Record<string, unknown>): ArkmeBotProvider {
  const provider = stringParam(params, 'provider')
  if (provider !== 'openclaw' && provider !== 'webhook') {
    throw new ArkmePluginError('bot-provider-unsupported', 'Bot Provider 不受支持', false, 400)
  }
  return provider
}

function botAvatarParam(params: Record<string, unknown>): string {
  const avatar = stringParam(params, 'avatar').trim()
  if (avatar === '') return ''
  if (!isArkmeBotAvatarRef(avatar)) {
    throw new ArkmePluginError('bot-avatar-invalid', 'Bot 头像引用无效', false, 400)
  }
  return avatar
}

function botManageUpdateInputParam(params: Record<string, unknown>): {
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

function requiredBooleanParam(params: Record<string, unknown>, key: string): boolean {
  const value = params[key]
  if (typeof value !== 'boolean') {
    throw new ArkmePluginError('boolean-param-required', `${key}必须是布尔值`, false, 400)
  }
  return value
}

function backgroundSoundPreferenceEnabledParam(params: Record<string, unknown>): boolean {
  if (typeof params.enabled !== 'boolean') {
    throw new ArkmePluginError('background-sound-preference-invalid', '背景音开关必须是布尔值', false, 400)
  }
  return params.enabled
}

function backgroundSoundExpectedUserIdParam(params: Record<string, unknown>): number | undefined {
  const value = params.expectedUserId
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ArkmePluginError('background-sound-expected-user-invalid', '背景音设置的预期账号无效', false, 400)
  }
  return value
}

function fileExpectedUserIdParam(params: Record<string, unknown>): number | undefined {
  const value = params.expectedUserId
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ArkmePluginError('file-expected-user-invalid', '文件或发送操作的预期账号无效', false, 400)
  }
  return value
}

function requiredArrangementReminderEnabledParam(params: Record<string, unknown>): boolean {
  const value = params.enabled
  if (typeof value !== 'boolean') {
    throw new ArkmePluginError('arrangement-reminder-enabled-invalid', '安排提醒开关参数无效', false, 400)
  }
  return value
}

function arrangementListStatusParam(params: Record<string, unknown>): ArkmeArrangementListStatus {
  const status = stringParam(params, 'status')
  return status === 'identified' || status === 'following' || status === 'completed' ? status : 'all'
}

function arrangementMutationIntentParam(params: Record<string, unknown>): ArkmeArrangementMutationIntent {
  const intent = stringParam(params, 'intent')
  if (intent === 'start-follow' || intent === 'cancel-follow' || intent === 'complete'
    || intent === 'cancel-complete' || intent === 'delete') return intent
  throw new ArkmePluginError('arrangement-intent-invalid', '安排操作类型无效', false, 400)
}

function stringListParam(params: Record<string, unknown>, key: string): string[] {
  const value = params[key]
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function worldRecordPreviewRefsParam(params: Record<string, unknown>): string[] {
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

function messageActionRefsParam(params: Record<string, unknown>): string[] {
  const values = stringListParam(params, 'actionRefs')
  if (values.some(value => value.length > MAX_MESSAGE_ACTION_REF_CHARS)) {
    throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效', false, 400)
  }
  return values.map(value => value.trim()).filter(value => value !== '')
}

function messageReportParam(params: Record<string, unknown>): {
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

function aiPolishThreadMessagesParam(params: Record<string, unknown>): ArkmeGroupAiPolishThreadMessage[] {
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

function optionalPositiveIntegerParam(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key]
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function enrichExtensionAuthors(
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

async function enrichExtensionPageAuthors(
  service: ArkmeService,
  page: ArkmeExtensionCatalogPage,
): Promise<ArkmeExtensionCatalogPage> {
  return { ...page, items: await enrichExtensionAuthors(service, page.items) }
}

function requiredCallParam(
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

function requiredInterwovenParam(params: Record<string, unknown>, key: string): string {
  const value = stringParam(params, key).trim()
  if (value === '' || value.length > 4096) {
    throw new ArkmePluginError('interwoven-param-invalid', '交织瞬间请求参数无效', false, 400)
  }
  return value
}

function requiredRelatedQuickNoteParam(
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

function outgoingMediaTypeParam(params: Record<string, unknown>): 'audio' | 'video' {
  const value = stringParam(params, 'mediaType')
  if (value !== 'audio' && value !== 'video') {
    throw new ArkmePluginError('call-media-type-invalid', '呼叫媒体类型无效', false)
  }
  return value
}

function arkoWaitMillisParam(params: Record<string, unknown>): number {
  const raw = numberParam(params, 'waitSeconds', 25)
  const seconds = Math.min(55, Math.max(1, Math.trunc(raw)))
  return seconds * 1000
}

const OUTGOING_FAILURE_CODES = new Set<ArkmeOutgoingCallFailureCode>([
  'call-ui-unavailable',
  'call-active',
  'call-source-invalid',
  'call-peer-unavailable',
  'call-permission-denied',
  'call-bootstrap-failed',
  'call-engine-failed',
  'call-cancelled',
])

function outgoingFailureCodeParam(params: Record<string, unknown>): ArkmeOutgoingCallFailureCode {
  const code = stringParam(params, 'code') as ArkmeOutgoingCallFailureCode
  if (!OUTGOING_FAILURE_CODES.has(code)) {
    throw new ArkmePluginError('call-failure-invalid', '呼叫失败类型无效', false)
  }
  return code
}

function outgoingDiagTextParam(params: Record<string, unknown>, key: string, maxLength: number): string {
  return stringParam(params, key)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, maxLength)
}

function cursorParam(params: Record<string, unknown>): ArkmeRecordCursor | undefined {
  const raw = params.cursor
  if (raw === null || typeof raw !== 'object') return undefined
  const cursor = raw as Record<string, unknown>
  const sendAtMillis = numberParam(cursor, 'sendAtMillis', 0)
  const recordUid = stringParam(cursor, 'recordUid')
  return sendAtMillis > 0 && recordUid !== '' ? { sendAtMillis, recordUid } : undefined
}

function timelineCursorParam(params: Record<string, unknown>): ArkmeTimelineCursor | undefined {
  const raw = params.cursor
  if (raw === null || typeof raw !== 'object') return undefined
  const cursor = raw as Record<string, unknown>
  if (cursor.firstUnread !== undefined && (cursor.firstUnread !== true || cursor.afterSequence === undefined || cursor.unified !== undefined)) {
    throw new ArkmePluginError('chat-timeline-sequence-invalid', '消息序号无效', false, 400)
  }
  if (cursor.unified !== undefined) return { unified: cursor.unified as import('./unified-chat-timeline.js').ArkmeUnifiedTimelineQuery }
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

function humanMentionsParam(params: Record<string, unknown>): ArkmeHumanMentionInput[] {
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

function messageReadReceiptItemsParam(params: Record<string, unknown>): ArkmeMessageReadReceiptQueryItem[] {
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

function botMentionsParam(params: Record<string, unknown>): ArkmeBotMentionInput[] {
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

function teamMentionsParam(params:Record<string,unknown>) { return readTeamMentionInputs(params.teamMentions) }

function botRefsParam(params: Record<string, unknown>): string[] {
  const values = params.botRefs
  if (values === undefined) return []
  if (!Array.isArray(values)) throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用参数无效', false, 400)
  return values.map(value => String(value).trim())
}

function optionalTextFormatParam(params: Record<string, unknown>): 'plain' | 'markdown' | undefined {
  if (params.textFormat === undefined) return undefined
  if (params.textFormat !== 'plain' && params.textFormat !== 'markdown') {
    throw new ArkmePluginError('text-format-invalid', '正文格式无效', false, 400)
  }
  return params.textFormat
}

function richSendParam(params: Record<string, unknown>): ArkmeRichSendInput {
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

function richBackgroundSoundParam(params: Record<string, unknown>): ArkmeRichSendInput['backgroundSound'] {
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

function fileBackgroundSoundParam(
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

function favoriteStickerItemParam(params: Record<string, unknown>): ArkmeFavoriteStickerAddInput {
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

function favoriteStickerManageActionParam(params: Record<string, unknown>): ArkmeFavoriteStickerManageAction {
  const action = stringParam(params, 'action')
  if (action === 'move-to-front' || action === 'delete') return action
  throw new ArkmePluginError('favorite-sticker-manage-invalid', '收藏表情管理操作无效', false, 400)
}

function worldPublishFileAssetsParam(params: Record<string, unknown>): ArkmeWorldPublishFileAsset[] {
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

function captchaParam(params: Record<string, unknown>): ArkmeCaptchaResult {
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

export interface ArkmeHostApiOptions {
  localRecorder?: LocalRecorderOwner
  localCase?: LocalCaseOwner
  expectedPort: number
  allowNonLoopback: boolean
  allowedOrigins?: readonly string[]
  migrationManager?: AppMigrationManager
  updateManager?: Pick<
    ArkmePluginUpdateManager,
    'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
  >
  extensionManager?: () => ArkmeExtensionManager | undefined
  cloudMarketClient?: () => ArkmeCloudMarketClient | undefined
  extensionInstallTasks?: () => ArkmeExtensionInstallTasks | undefined
  ownedExtensionInventory?: () => ArkmeOwnedExtensionInventory | undefined
  extensionRuntime?: ArkmeExtensionRuntimeInvoker
  accountSessions?: () => DshAccountSessions | undefined
  remoteHost?: () => DshRemoteHostFacade | undefined
  remoteUnavailableReason?: () => string
  desktopQuarantine?: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'>
  openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status' | 'retry'>
  antigravityRemoteController?: Pick<
    import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchController,
    'status' | 'enable' | 'disable' | 'testDispatch'
  >
  teamService?: TeamServicePort
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime | (() => ArkmeDesktopMiniAppRuntime | undefined)
  openDocsExternalUrl?: (url: string) => void | Promise<void>
}

export function createArkmeHostApi(service: ArkmeService, options: ArkmeHostApiOptions) {
  const dayReviewConfirmation = new DayReviewConfirmation(service)
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = performance.now()
    const traceHeader = req.headers[directoryTraceHeader]
    const traceReceivedAt = isDirectoryTraceId(traceHeader) && groupInteractionTraceEnabled() ? Date.now() : undefined
    let phases: string | undefined
    const controller = new AbortController()
    const abortDisconnectedRequest = () => {
      if (!res.writableEnded) controller.abort(new Error('Arkme Browser request disconnected'))
    }
    res.once('close', abortDisconnectedRequest)
    try {
      const confirmationUrl = new URL(req.url ?? '/', `http://localhost:${options.expectedPort}`)
      if (confirmationUrl.searchParams.has(RECORDING_DELETION_CONFIRMATION_QUERY)) {
        if (!isLoopback(req.socket.remoteAddress) || ![`localhost:${options.expectedPort}`, `127.0.0.1:${options.expectedPort}`].includes(req.headers.host ?? '')) {
          throw new ArkmePluginError('loopback-required', '请在当前电脑上确认录音删除', false, 403)
        }
        await service.recordingDeletionConfirmations.handle(req, res, confirmationUrl.searchParams.get(RECORDING_DELETION_CONFIRMATION_QUERY)!, controller.signal)
        return
      }
      if (confirmationUrl.searchParams.has('dayReviewConfirmation')) {
        if (!isLoopback(req.socket.remoteAddress) || ![`localhost:${options.expectedPort}`, `127.0.0.1:${options.expectedPort}`].includes(req.headers.host ?? '')) throw new ArkmePluginError('loopback-required', '确认只能从当前本机页面打开', false, 403)
        const id = confirmationUrl.searchParams.get('dayReviewConfirmation')!
        if (req.method === 'GET' && confirmationUrl.searchParams.has('intent')) {
          if (req.headers['sec-fetch-dest'] !== 'document' || req.headers['sec-fetch-mode'] !== 'navigate' || req.headers['sec-fetch-user'] !== '?1') throw new ArkmePluginError('day-review-human-required', '请亲自打开确认页', false, 403)
          const raw = confirmationUrl.searchParams.get('intent')!
          if (raw.length > 24000) throw new ArkmePluginError('invalid-params', '生成参数过大', false, 400)
          const input = JSON.parse(raw) as Record<string, unknown>
          await dayReviewConfirmation.prepare({ ...input, ...parseDayReviewQuery(input) }, confirmationUrl.searchParams.get('action') as 'create' | 'resume' | 'reconcile', controller.signal, id)
        }
        await dayReviewConfirmation.handle(req, res, id); return
      }
      if (req.method !== 'POST') {
        throw new ArkmePluginError('method-not-allowed', '只允许 POST 请求', false, 405)
      }
      if (!options.allowNonLoopback && !isLoopback(req.socket.remoteAddress)) {
        throw new ArkmePluginError('loopback-required', 'Arkme 插件仅允许本机访问', false, 403)
      }
      const origin = req.headers.origin
      if (origin !== undefined) {
        const trust = isOriginTrusted(origin, req.headers.host, options)
        if (trust === 'invalid') {
          throw new ArkmePluginError('origin-invalid', '请求来源无效', false, 403)
        }
        if (trust === 'rejected') {
          throw new ArkmePluginError('origin-rejected', '请求来源不受信任', false, 403)
        }
      }
      const request = await readRequest(req)
      const params = request.params ?? {}
      if ((request.operation === 'external-ai.local-client.connect'
        || request.operation === 'external-ai.antigravity-remote.status'
        || request.operation === 'external-ai.antigravity-remote.enable'
        || request.operation === 'external-ai.antigravity-remote.disable'
        || request.operation === 'external-ai.antigravity-remote.test-dispatch') && options.allowNonLoopback) {
        throw new ArkmePluginError('external-ai-local-only', '云端网页版不支持自动写入本机客户端配置，请改用手动配置方式', false, 403)
      }
      if ((request.operation === 'external-ai.grants.revoke'
        || request.operation === 'external-ai.oauth.request'
        || request.operation === 'external-ai.oauth.decide'
        || request.operation === 'external-ai.local-client.connect'
        || request.operation === 'external-ai.antigravity-remote.status'
        || request.operation === 'external-ai.antigravity-remote.enable'
        || request.operation === 'external-ai.antigravity-remote.disable'
        || request.operation === 'external-ai.antigravity-remote.test-dispatch')
        && (!isLoopback(req.socket.remoteAddress) || !origin || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '请在本机即我设置管理外部 AI 授权', false, 403)
      }
      if (request.operation === 'recordings.ai-deletion.settings'
        && (!isLoopback(req.socket.remoteAddress) || !origin || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '请从本机即我设置管理录音删除权限', false, 403)
      }
      if (request.operation === 'private-interaction.directory' && traceReceivedAt !== undefined
        && isDirectoryTraceId(traceHeader) && isLoopback(req.socket.remoteAddress)) {
        directoryTraceSignals.set(controller.signal, traceHeader)
        groupInteractionTrace('directory-host-received', { traceId: traceHeader, at: traceReceivedAt })
        groupInteractionTrace('directory-host-decoded', { traceId: traceHeader })
      }
      if (['calendar.day-review.create', 'calendar.day-review.resume', 'calendar.day-review.reconcile'].includes(request.operation)) {
        throw new ArkmePluginError('day-review-human-required', '请在宿主确认页亲自确认本次生成', false, 403)
      }
      if (['dictation.transcribe', 'dictation.realtime'].includes(request.operation) && (!isLoopback(req.socket.remoteAddress) || origin === undefined || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '听写必须从当前本机页面发起', false, 403)
      }
      if ((['team.app.external.share', 'team.app.external.unshare'].includes(request.operation)
        || request.operation === 'team.external' && ['share', 'unshare'].includes(String(params.operation))) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '共享私聊必须从当前 DSH 页面或受信任插件发起', false, 403)
      }
      if (request.operation === 'recordings.device.get' && (!isLoopback(req.socket.remoteAddress) || origin === undefined || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('local-desktop-required', '录音设备信息仅允许当前本机页面读取', false, 403)
      }
      if ((request.operation === 'account.devices' || request.operation === 'account.devices.summary') && (!isLoopback(req.socket.remoteAddress) || origin === undefined || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '设备管理必须从当前本机页面或受信任 SDK 发起', false, 403)
      }
      if (request.operation.startsWith('device.lock.') && !isLoopback(req.socket.remoteAddress)) throw new ArkmePluginError('loopback-required', '电脑锁定仅允许本机访问', false, 403)
      if (request.operation.startsWith('app.migration.') && (origin === undefined || !isLoopback(req.socket.remoteAddress))) {
        throw new ArkmePluginError('local-desktop-required', '迁移下载仅允许本机桌面访问', false, 403)
      }
      if (request.operation === 'user.profile.update' && (!isLoopback(req.socket.remoteAddress) || origin === undefined)) {
        throw new ArkmePluginError('origin-required', '资料修改必须从本机设置页面发起', false, 403)
      }
      if (request.operation === 'desktop.screenshot.capture' || request.operation === 'desktop.screenshot.capability') {
        // This local desktop action must remain unavailable to remote clients,
        // even when other Host operations explicitly allow non-loopback access.
        if (!isLoopback(req.socket.remoteAddress)) throw new ArkmePluginError('loopback-required', '截屏仅允许本机访问', false, 403)
        if (origin === undefined) throw new ArkmePluginError('origin-required', '截屏必须从当前 DSH 页面发起', false, 403)
        const url = new URL(origin)
        if (!['http:', 'https:'].includes(url.protocol) || url.host !== req.headers.host) throw new ArkmePluginError('origin-rejected', '截屏必须从当前 DSH 页面发起', false, 403)
      }
      if (['link.metadata', 'share.preview'].includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '网址名称解析必须从当前 DSH 页面发起', false, 403)
      }
      if (['docs.open', 'docs.link.preview', 'docs.notifications.summary', 'docs.notifications.list', 'docs.notifications.mark-read'].includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '文档操作必须从当前 DSH 页面发起', false, 403)
      }
      if (['user-ban.ban', 'user-ban.unban'].includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '封禁操作必须从当前 DSH 页面发起', false, 403)
      }
      if (request.operation.startsWith('self-roles.') && request.operation !== 'self-roles.list' && origin === undefined) {
        throw new ArkmePluginError('origin-required', '角色修改必须从当前 DSH 页面发起', false, 403)
      }
      if (['remote.reportCurrentSession', 'source.message-preparing.report', 'source.message-preparing.cancel'].includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '正在输入状态必须从当前 DSH 页面发起', false, 403)
      }
      if (request.operation === 'recordings.speaker.evidence.query' && params.action === 'build' && origin === undefined) throw new ArkmePluginError('origin-required', '该敏感变更必须从当前 DSH 页面发起', false, 403)
      if (request.operation === 'offline-context' && origin === undefined) throw new ArkmePluginError('origin-required','上下文操作需要受信任来源',false,403)
      if (['recordings.import.strategies.register', 'recordings.import.source-tags.register', 'recordings.import.tasks.register', 'recordings.import.tasks.cancel', 'recordings.import.tasks.fail'].includes(request.operation) && (!isLoopback(req.socket.remoteAddress) || origin === undefined)) {
        throw new ArkmePluginError('origin-required', '录音导入策略登记必须从本机页面发起', false, 403)
      }
      if (['beans.topup.create', 'beans.aiPoints.purchase', 'arrangements.conversation.recognition.set','arrangements.occurrences.reviews.decide','arrangements.occurrences.history.preview','arrangements.occurrences.history.apply','arrangements.recognition.settings.set', 'arrangements.recognition.preview', 'arrangements.recognition.apply', 'recordings.voice-triggers.rules.set', 'recordings.voice-triggers.decide', 'recordings.import.file', 'recordings.strategies.start', 'recordings.strategies.preference.set', 'explore.mutate', 'explore.settings.save', 'source.record-delete', 'user.arkme-id.set', 'extensions.delete', 'extensions.reviews.create', 'extensions.audit.check', 'extensions.install.start', 'extensions.install.pause', 'extensions.install.resume', 'extensions.enabled.set', 'extensions.metadata.update', 'extensions.share.rotate', 'extensions.preview.delete', 'extensions.preview.reorder', 'extensions.uninstall', 'extensions.restart', 'extensions.client.failure', 'extensions.persistent.invoke', 'extensions.bundle.invoke', 'extensions.mine.publish', 'extensions.publish.resume', 'extensions.quarantine.dismiss', 'extensions.quarantine.reenable', 'music-works.publish', 'music-works.unpublish', 'remote.renameDesktop', 'remote.session.native', 'remote.session.command', 'message-actions.copy-link', 'message-actions.forward', 'native-chat.forward', 'native-chat.copy-link', 'world.forward', 'self-note.quote.send', 'selected-text.forward', 'recordings.analysis', 'recordings.summary-model-config.set', 'recordings.generate', 'recordings.compare.start', 'recordings.entities.start', 'recordings.entities.feedback', 'recordings.entities.feedback.undo', 'recordings.forward', 'recordings.copy-link', 'recordings.presence.capture', 'recordings.snapshot.save', 'recordings.import.retry', 'recordings.import.cancel', 'recordings.import.session.update-start', 'recordings.import.session.update-ownership', 'recordings.import.session.delete', 'recordings.import.transcription.retry', 'recordings.speaker.assign-item', 'recordings.speaker.unassign-item', 'recordings.speaker.correction.apply', 'recordings.speaker.correction.undo', 'speaker-directory.seen', 'openapi.mcp.retry', 'team.create', 'team.join-by-jotmo-id']
        .includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '该敏感变更必须从当前 DSH 页面发起', false, 403)
      }
      if (['data.export', 'data.export.saved', 'data.export.directory.pick', 'data.export.directory.open'].includes(request.operation) && origin === undefined) throw new ArkmePluginError('origin-required', '导出必须从当前页面确认后发起', false, 403)
      if (['arko.ask', 'arko.pending.prepare', 'arko.pending.acknowledge', 'arko.task.session'].includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', 'Arko 输入必须由当前 DSH 页面发起', false, 403)
      }
      if (['calendar.day-recap', 'calendar.day-review.create', 'calendar.day-review.resume', 'calendar.day-review.reconcile', 'recordings.speech-statistics.create', 'chat.word-frequency.create'].includes(request.operation) && origin === undefined) {
        throw new ArkmePluginError('origin-required', 'AI 小结必须从当前 DSH 页面确认后发起', false, 403)
      }
      // Content negotiation adds request-scoped progress to the same export
      // owner. No task/status registry, polling, replay or background job exists.
      if (['arko.export', 'data.export'].includes(request.operation) && req.headers.accept === 'application/x-ndjson') {
        const send = (frame: unknown) => {
          if (controller.signal.aborted || res.destroyed) return
          if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
          if (!res.write(JSON.stringify(frame) + '\n') && res.writableLength > 16 * 1024) {
            controller.abort(); res.destroy()
          }
        }
        try {
          const value = request.operation === 'data.export'
            ? await service.dataExport(recordExportOptions(params), controller.signal, progress => send({ kind: 'progress', ...progress }))
            : await service.arkoExport(controller.signal, progress => send({ kind: 'progress', ...progress }))
          send({ kind: 'result', value })
        } catch (error) {
          const known = error instanceof ArkmePluginError ? error : undefined
          send({ kind: 'error', error: { code: known?.code ?? 'arko-export-unavailable', message: known?.message ?? '导出失败，请重试', retryable: known?.retryable ?? true } })
        } finally { if (!res.destroyed) res.end() }
        return
      }
      if (request.operation === 'remote.session.observe' || request.operation === 'remote.sessions.observe') {
        const directory = options.accountSessions?.()
        if (!directory) throw new ArkmePluginError('capability-unsupported', '当前运行环境不支持账号会话', false)
        try {
          const notify = (delta?: DshDirectoryDelta) => {
            if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
            const directoryDelta = parseDshDirectoryDelta(delta)
            const line = JSON.stringify({ changed: true, ...(directoryDelta === undefined ? {} : { directoryDelta }) }) + '\n'
            if (!res.write(line) && res.writableLength > DSH_DIRECTORY_DELTA_MAX_BYTES + 4096) { controller.abort(); res.destroy() }
          }
          if (request.operation === 'remote.sessions.observe') await directory.observeDirectory(controller.signal, notify)
          else await directory.observe(params, controller.signal, notify)
        } catch (error) {
          if (!res.headersSent) throw error
          if (!res.destroyed) res.write('{"error":"远程连接已断开，请重试"}\n')
        } finally { if (res.headersSent) res.end() }
        return
      }
      if (request.operation === 'calendar.day-review.confirmation') {
        if (origin === undefined) throw new ArkmePluginError('origin-required', '确认状态需要当前页面来源', false, 403)
        writeJson(res, 200, { ok: true, value: await dayReviewConfirmation.status(stringParam(params, 'confirmationId')) }, started)
        return
      }
      if (request.operation.startsWith('recorders.local.')) {
        if (!isLoopback(req.socket.remoteAddress) || origin === undefined
          || new URL(origin).host !== req.headers.host || !['http:', 'https:'].includes(new URL(origin).protocol)) {
          throw new ArkmePluginError('origin-required', '本地设备只能从当前本机页面操作', false, 403)
        }
        if (!options.localRecorder) throw new ArkmePluginError('local-recorder-unavailable', '请升级桌面端以使用本地设备', false, 501)
        writeJson(res, 200, { ok: true, value: await callLocalRecorder(options.localRecorder, request.operation, params, controller.signal, options.localCase) }, started)
        return
      }

      const activeMiniAppDesktopRuntime = request.operation.startsWith('miniapps.desktop.')
        ? (typeof options.miniAppDesktopRuntime === 'function'
          ? options.miniAppDesktopRuntime()
          : options.miniAppDesktopRuntime)
        : undefined
      if (activeMiniAppDesktopRuntime && isLoopback(req.socket.remoteAddress)) {
        const rawAncestor = req.headers['x-arkme-frame-ancestor-origin']
        const ancestorHeader = Array.isArray(rawAncestor) ? rawAncestor[0] : rawAncestor
        if (typeof ancestorHeader === 'string' && ancestorHeader.trim() !== '') {
          activeMiniAppDesktopRuntime.registerAllowedFrameAncestor(ancestorHeader)
        }
      }

      const dispatch = () => measureConversationRead(request.operation, () => dispatchArkmeHostOperation(
        service,
        request.operation,
        params,
        options.updateManager,
        options.extensionManager?.(),
        options.extensionInstallTasks?.(),
        options.ownedExtensionInventory?.(),
        controller.signal,
        options.remoteHost?.(),
        options.desktopQuarantine,
        options.openApiMcpController,
        options.teamService,
        options.remoteUnavailableReason,
        options.accountSessions?.(),
        options.migrationManager,
        activeMiniAppDesktopRuntime,
        options.extensionRuntime,
        options.cloudMarketClient?.(),
        !options.allowNonLoopback
          && options.openDocsExternalUrl !== undefined
          && isLoopback(req.socket.remoteAddress)
          && origin !== undefined
          && [`localhost:${String(options.expectedPort)}`, `127.0.0.1:${String(options.expectedPort)}`].includes(req.headers.host ?? '')
          && (() => {
            try { return new URL(origin).host === req.headers.host } catch { return false }
          })()
          ? {
              handoffOrigin: `http://127.0.0.1:${String(options.expectedPort)}`,
              openExternal: options.openDocsExternalUrl,
            }
          : undefined,
        options.antigravityRemoteController,
      ), measured => { phases = measured }, request.operation === 'source.timeline' && isLoopback(req.socket.remoteAddress)
        ? historyReadTrace(confirmationUrl.searchParams.get('historyTrace')) : undefined)
      const priority = req.headers[readPriorityHeader.toLowerCase()]
      const lane = supportsBackgroundRead(request.operation, params)
        ? priority === 'background' ? 'background-read' : priority === 'interactive' ? 'interactive-read' : undefined
        : undefined
      const value = await (lane === undefined ? dispatch() : service.runWithReadPriority(lane, dispatch))
      writeJson(res, 200, { ok: true, value }, started, phases)
    } catch (error) {
      if (controller.signal.aborted && res.destroyed) return
      const known = error instanceof ArkmePluginError
        ? error
        : error instanceof ArkmePluginUpdateError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.retryable ? 503 : 409)
        : error instanceof ArkmeOutgoingCallError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.code === 'call-active' ? 409 : 400)
        : error instanceof RecordingImportContractError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.code.endsWith('-conflict') ? 409 : 400)
        : error instanceof DshRemoteError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.retryable ? 503 : 409)
          : new ArkmePluginError('internal-error', 'Arkme 插件处理失败', true, 500, { cause: error })
      writeJson(res, known.httpStatus, {
        ok: false,
        error: { code: known.code, message: known.message, retryable: known.retryable,
          ...(known.reason === undefined ? {} : { reason: known.reason }),
          ...(known.writeOutcomeUnknown === true ? { writeOutcomeUnknown: true } : {}),
          ...(known.writeOutcome === undefined ? {} : { writeOutcome: known.writeOutcome }),
          ...(known.failureKind === undefined ? {} : { failureKind: known.failureKind }),
          ...(known.retryAfterMillis === undefined ? {} : { retryAfterMillis: known.retryAfterMillis }),
          ...(known.retryScope === undefined ? {} : { retryScope: known.retryScope }),
          ...(known.recovery === undefined ? {} : { recovery: known.recovery }),
          ...(known.imageFailures === undefined ? {} : { imageFailures: known.imageFailures }),
          ...(known.publishReceipt === undefined ? {} : { publishReceipt: known.publishReceipt }),
          ...(known instanceof ArkmeDirectMessageAdmissionError ? { directMessageAdmission: known.admission } : {}) },
      }, started, phases)
    } finally {
      res.off('close', abortDisconnectedRequest)
    }
  }
}

export async function dispatchArkmeHostOperation(
  service: ArkmeService,
  operation: ArkmePluginRequest['operation'] | TeamAppOperation | RecordAppOperation,
  params: Record<string, unknown>,
  updateManager?: Pick<
    ArkmePluginUpdateManager,
    'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
  >,
  extensionManager?: ArkmeExtensionManager,
  extensionInstallTasks?: ArkmeExtensionInstallTasks,
  ownedExtensionInventory?: ArkmeOwnedExtensionInventory,
  requestSignal?: AbortSignal,
  remoteHost?: DshRemoteHostFacade,
  desktopQuarantine?: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'>,
  openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status' | 'retry'>,
  teamService?: TeamServicePort,
  remoteUnavailableReason?: () => string,
  accountSessions?: DshAccountSessions,
  migrationManager?: AppMigrationManager,
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime,
  extensionRuntime?: ArkmeExtensionRuntimeInvoker,
  cloudMarketClient?: ArkmeCloudMarketClient,
  docsOpenHandoff?: {
    handoffOrigin?: string
    openExternal?: (url: string) => void | Promise<void>
  },
  antigravityRemoteController?: Pick<
    import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchController,
    'status' | 'enable' | 'disable' | 'testDispatch'
  >,
): Promise<unknown> {
  const marketReader = (): ArkmeExtensionManager | ArkmeCloudMarketClient =>
    extensionManager ?? cloudMarketClient ?? requireExtensionManager(undefined)
  if (operation.startsWith('device.lock.') && Object.keys(params).length !== 0) throw new ArkmePluginError('invalid-params', '锁定操作不接受验证结果或额外参数', false, 400)
  if (operation === 'explore.settings') return service.exploreSettings(params.module, requestSignal, {part:params.part,expectedAccountScope:params.expectedAccountScope})
  if (operation === 'explore.settings.save') return service.saveExploreSettings(params, requestSignal)
  if (operation === 'statistics.keywords') return service.personalKeywordsRead(params, requestSignal)
  if (operation === 'statistics.keyword-records') return service.personalKeywordRecords(params, requestSignal)
  if (operation === 'statistics.detail') return service.statisticsRead('detail', params, requestSignal)
  if (operation === 'statistics.active') return service.statisticsRead('active', params, requestSignal)
  if (operation === 'statistics.long') return service.statisticsRead('long', params, requestSignal)
  if (operation === 'people.identities') return service.peopleIdentities(params.action, params, requestSignal)
  if (operation === 'people.list') return service.peopleList(params.source, requestSignal, params.cursor, params.query)
  if (operation === 'people.open-chat') return service.peopleOpenChat(stringParam(params, 'ref'), requestSignal)
  if (operation === 'relations.list') return service.relationPage(params as Omit<ExploreQuery,'module'>, requestSignal)
  if (operation === 'relations.records') return service.relationRecords({ref:typeof params.ref==='string'?params.ref:'',...(typeof params.cursor==='string'?{cursor:params.cursor}:{})},requestSignal)
  if (operation === 'explore.list') return service.explorePage(params as unknown as ExploreQuery, requestSignal)
  if (operation === 'explore.detail') return service.exploreDetail(stringParam(params, 'ref'), typeof params.cursor === 'string' ? params.cursor : undefined, requestSignal, params.part === 'overview' || params.part === 'records' ? params.part : undefined)
  if (operation === 'explore.enrich') return service.exploreEnrich(params.refs, requestSignal)
  if (operation === 'explore.mutate') return service.exploreMutate(params as unknown as ExploreMutation, requestSignal)
  if (operation === 'explore.record-entities') return service.exploreRecordEntities(stringParam(params, 'recordUid'), requestSignal)
  if (operation === 'explore.source') return service.exploreSource(stringParam(params, 'ref'), requestSignal)
  if (operation === 'team.app.group.request' || operation === 'team.app.workspace.request') return await service.executeTeamApp(operation, params, requestSignal)
  if (operation === 'team.app.group.context') return await service.executeTeamApp(operation, params, requestSignal)
  if (operation === 'team.app.outbound.open') return await service.executeTeamApp(operation, params, requestSignal)
  if (operation === 'team.app.public-card') return await service.executeTeamApp(operation, params, requestSignal)
  if (operation === 'team.app.member.set-role') return await service.executeTeamApp(operation, params, requestSignal)
  if (operation.startsWith('team.app.')) return await service.executeTeamApp(operation as TeamAppOperation, params, requestSignal)
  if (operation === 'record.app.detail') return await service.personalRecordDetail(String(params.recordUid ?? ''), requestSignal)
  if (operation.startsWith('app.migration.')) {
    if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
    switch (operation) {
      case 'app.migration.status': return migrationManager.status()
      case 'app.migration.check': return migrationManager.check(params.manual === true)
      case 'app.migration.download': return migrationManager.download()
      case 'app.migration.cancel': return migrationManager.cancel(stringParam(params, 'jobId'))
      case 'app.migration.install': return migrationManager.install(stringParam(params, 'jobId'))
      case 'app.migration.reveal': return migrationManager.reveal(stringParam(params, 'jobId'))
      case 'app.migration.dismiss': return migrationManager.dismiss()
    }
  }
  switch (operation) {
    case 'provider.capabilities': {
      const capabilities = service.providerCapabilities()
      capabilities.features = { ...capabilities.features, externalAiGrantsV1: true }
      if (accountSessions) capabilities.features = { ...capabilities.features, dshAccountSessions: true }
      return teamService === undefined ? capabilities : {
        ...capabilities,
        features: {
          ...capabilities.features,
          teamDirectory: true as const,
          teamMembers: true as const,
          teamGovernance: true as const,
        },
      }
    }
    case 'provider.instance': return { instanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'provider.state': return await service.providerState()
    case 'chat.sync.status': return await service.messageSyncStatus(requestSignal)
    case 'chat.sync.retry': return await service.retryMessageSync(requestSignal)
    case 'chat.realtime.state': return service.chatRealtimeState()
    case 'link.metadata': return await resolveArkmeLinkMetadata(
      service, stringParam(params, 'url'), requestSignal === undefined ? {} : { signal: requestSignal }, extensionManager ?? cloudMarketClient,
    )
    case 'share.preview': return await service.resolveSharePreview(stringParam(params, 'url'), requestSignal)
    case 'docs.link.preview': return await service.previewDocsLink(stringParam(params, 'url'), requestSignal)
    case 'docs.open': {
      const readOpt = (key: string): string | undefined => {
        const val = params[key]
        if (val === undefined || val === '') return undefined
        if (typeof val !== 'string') throw new ArkmePluginError('docs-input-invalid', '文档参数无效', false, 400)
        return val
      }
      const url = readOpt('url')
      const path = readOpt('path')
      const teamJotmoId = readOpt('teamJotmoId')
      const nodeId = readOpt('nodeId')
      const threadId = readOpt('threadId')
      const result = await service.prepareDocsOpen(
        {
          ...(url ? { url } : {}),
          ...(path ? { path } : {}),
          ...(teamJotmoId ? { teamJotmoId } : {}),
          ...(nodeId ? { nodeId } : {}),
          ...(threadId ? { threadId } : {}),
        },
        docsOpenHandoff?.handoffOrigin ? { handoffOrigin: docsOpenHandoff.handoffOrigin } : {},
      )
      if (docsOpenHandoff?.openExternal) {
        await docsOpenHandoff.openExternal(result.url)
        return { ...result, openedInBrowser: true }
      }
      return result
    }
    case 'docs.notifications.summary': {
      const accountKey = typeof params.accountKey === 'string' && params.accountKey.trim() !== '' ? params.accountKey.trim() : undefined
      return await service.docsNotificationSummary(requestSignal, accountKey)
    }
    case 'docs.notifications.list': {
      const accountKey = typeof params.accountKey === 'string' && params.accountKey.trim() !== '' ? params.accountKey.trim() : undefined
      const limit = params.limit === undefined ? undefined : numberParam(params, 'limit', 30)
      return await service.listDocsNotifications(
        {
          ...(booleanParam(params, 'unreadOnly') ? { unreadOnly: true } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(accountKey ? { accountKey } : {}),
        },
        requestSignal,
      )
    }
    case 'docs.notifications.mark-read': {
      const accountKey = typeof params.accountKey === 'string' && params.accountKey.trim() !== '' ? params.accountKey.trim() : undefined
      const threadId = typeof params.threadId === 'string' && params.threadId.trim() !== '' ? params.threadId.trim() : undefined
      const notificationIds = Array.isArray(params.notificationIds)
        ? params.notificationIds.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
        : undefined
      const markAll = booleanParam(params, 'markAll')
      if (!notificationIds?.length && !threadId && !markAll) {
        throw new ArkmePluginError('docs-input-invalid', '必须提供要标为已读的通知参数', false, 400)
      }
      return await service.markDocsNotificationsRead(
        {
          ...(notificationIds?.length ? { notificationIds } : {}),
          ...(threadId ? { threadId } : {}),
          ...(markAll ? { markAll: true } : {}),
          ...(accountKey ? { accountKey } : {}),
        },
        requestSignal,
      )
    }
    case 'source.link-metadata.resolve': {
      const url = stringParam(params, 'url')
      return await resolveArkmeLinkMetadata(
        service, url, requestSignal === undefined ? {} : { signal: requestSignal }, extensionManager ?? cloudMarketClient,
      ) ?? arkmeRequiredLinkMetadataFallback(url)
    }
    case 'plugin.update.status': return await requireUpdateManager(updateManager).status()
    case 'plugin.update.check': return await requireUpdateManager(updateManager).check({ manual: true })
    case 'plugin.update.install': return await requireUpdateManager(updateManager).install()
    case 'plugin.update.install-status': return await requireUpdateManager(updateManager).installStatus()
    case 'plugin.update.acknowledge': {
      const snoozeHours = numberParam(params, 'snoozeHours', 24)
      if (snoozeHours < 0 || snoozeHours > 24) {
        throw new ArkmePluginError('plugin-update-snooze-invalid', '稍后提醒时间无效', false)
      }
      return await requireUpdateManager(updateManager).acknowledge(snoozeHours)
    }
    case 'account.devices': return service.loginDevices(params as unknown as import('./login-devices-contract.js').LoginDeviceRequest, requestSignal)
    case 'account.devices.summary': {
      const accountScope = stringParam(params, 'accountScope').trim()
      const expectedUserId = accountScope.includes(':') ? Number(accountScope.split(':')[1]) : undefined
      const bridge = createDesktopSystemAccountBridge(service)
      const summary = await bridge.getSummary(
        typeof expectedUserId === 'number' && Number.isSafeInteger(expectedUserId) && expectedUserId > 0 ? expectedUserId : undefined,
        requestSignal,
      )
      return {
        ...(accountScope !== '' ? { accountScope } : {}),
        ...summary,
      }
    }
    case 'device.lock.status': return await service.deviceLockStatus()
    case 'device.lock.lock': return await service.lockDevice()
    case 'device.lock.unlock': return await service.requestDeviceUnlock()
    case 'dictation.realtime': return await service.realtimeDictationCommand(objectValue(params.request) as unknown as RealtimeDictationRequest, requestSignal)
    case 'dictation.transcribe': return await service.transcribeDictation({ expectedUserId: numberParam(params, 'expectedUserId', 0), segmentId: stringParam(params, 'segmentId'), pcm: stringParam(params, 'pcm') }, requestSignal)
    case 'auth.status': return { ...(await service.authStatus()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.config': return service.clientConfig()
    case 'auth.begin': return { ...(await service.beginWechatLogin()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.poll': return { ...(await service.pollWechatLogin(stringParam(params, 'attemptId'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.app.begin': return { ...(await service.beginJiwoLogin()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.app.poll': return { ...(await service.pollJiwoLogin(stringParam(params, 'attemptId'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.app.cancel': return await service.cancelJiwoLogin(stringParam(params, 'attemptId'))
    case 'auth.test.login': return { ...(await service.testLogin(numberParam(params, 'userId', 0))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.password.login': return { ...(await service.loginByPassword(stringParam(params, 'account'), stringParam(params, 'password'), requestSignal)), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.email.send': return await service.sendEmailBindCode(numberParam(params, 'expectedUserId', 0), stringParam(params, 'email'))
    case 'auth.email.bind': return await service.bindEmail(numberParam(params, 'expectedUserId', 0), stringParam(params, 'email'), stringParam(params, 'code'))
    case 'auth.phone.send': return await service.sendPhoneCode(
      stringParam(params, 'phone'),
      captchaParam(params),
    )
    case 'auth.phone.unbind.check': return await service.checkPhoneUnbindEligibility(numberParam(params, 'expectedUserId', 0))
    case 'auth.phone.unbind.send': return await service.sendPhoneUnbindCode(captchaParam(params))
    case 'auth.phone.unbind': return { ...(await service.unbindPhone(stringParam(params, 'code'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.phone.verify': return { ...(await service.verifyPhoneCode(
      stringParam(params, 'phone'),
      stringParam(params, 'code'),
    )), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.cancellation.preview': return await service.previewCancellation(numberParam(params, 'expectedUserId', 0))
    case 'auth.cancellation.submit': return { ...(await service.submitCancellation(numberParam(params, 'expectedUserId', 0), stringParam(params, 'expectedMode'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.cancellation.login.resolve': return { ...(await service.resolveCancellationLogin(requiredBooleanParam(params, 'continueLogin'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.logout': return { ...(await service.logout()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    case 'auth.logout.feedback': return service.logoutFailureFeedback()
    case 'chat.notification.get':
      return await service.conversationNotification(stringParam(params, 'sourceRef'), undefined, requestSignal)
    case 'chat.notification.set':
      return await service.conversationNotification(stringParam(params, 'sourceRef'), requiredBooleanParam(params, 'enabled'), requestSignal)
    case 'chat.direct-message-admission':
      return await service.directMessageAdmission(stringParam(params, 'sourceRef'), requestSignal)
    case 'chat.direct-message-refusal.set':
      return await service.setDirectMessageRefusal(stringParam(params, 'sourceRef'), requiredBooleanParam(params, 'refused'), numberParam(params, 'expectedRevision', -1), requestSignal)
    case 'user-ban.status': return browserUserBanSnapshot(await service.userBanStatus(
      stringParam(params, 'sourceRef'), requestSignal,
    ))
    case 'user-ban.ban': return browserUserBanRecord(await service.banPrivateChatUser(
      stringParam(params, 'sourceRef'), stringParam(params, 'remark'), requestSignal,
    ))
    case 'user-ban.unban': return browserUserBanRecord(await service.unbanPrivateChatUser(
      stringParam(params, 'sourceRef'), stringParam(params, 'remark'), requestSignal,
    ))
    case 'external-ai.grants.list': {
      const expectedAccountScope = stringParam(params, 'expectedAccountScope')
      const after = params.after === undefined ? '' : stringParam(params, 'after')
      const oauthOnly = params.oauthOnly === true
      const [page, antigravityRemoteStatus] = await Promise.all([
        service.listExternalAiGrants(
          expectedAccountScope,
          after,
          requestSignal,
          oauthOnly ? { oauthOnly: true } : undefined,
        ),
        !after && !oauthOnly && antigravityRemoteController
          ? antigravityRemoteController
            .status(
              expectedAccountScope,
              requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(1_000)]) : AbortSignal.timeout(1_000),
            )
            .catch(() => undefined)
          : Promise.resolve(undefined),
      ])
      return antigravityRemoteStatus !== undefined ? { ...page, antigravityRemoteStatus } : page
    }
    case 'external-ai.grants.revoke': return await service.revokeExternalAiGrant(stringParam(params, 'expectedAccountScope'), stringParam(params, 'id'), requestSignal)
    case 'external-ai.oauth.request': return await service.getExternalAiPendingOAuthRequest(stringParam(params, 'expectedAccountScope'), stringParam(params, 'id'), requestSignal)
    case 'external-ai.oauth.decide': return await service.decideExternalAiOAuth(stringParam(params, 'expectedAccountScope'), stringParam(params, 'id'), requiredBooleanParam(params, 'approve'), stringParam(params, 'scope'), stringParam(params, 'expectedCallbackPrefix'), requestSignal)
    case 'external-ai.local-client.connect': {
      const target = stringParam(params, 'target')
      if (target !== 'claude-code' && target !== 'antigravity' && target !== 'today') {
        throw new ArkmePluginError('external-ai-invalid-target', '不支持的本机外部 AI 客户端', false, 400)
      }
      return await service.connectExternalAiLocalClient(stringParam(params, 'expectedAccountScope'), target, requestSignal)
    }
    case 'external-ai.antigravity-remote.status': {
      if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.status(stringParam(params, 'expectedAccountScope'), requestSignal)
    }
    case 'external-ai.antigravity-remote.enable': {
      if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.enable(stringParam(params, 'expectedAccountScope'), requestSignal)
    }
    case 'external-ai.antigravity-remote.disable': {
      if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.disable(stringParam(params, 'expectedAccountScope'), requestSignal)
    }
    case 'external-ai.antigravity-remote.test-dispatch': {
      if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.testDispatch(
        stringParam(params, 'expectedAccountScope'),
        typeof params.prompt === 'string' ? params.prompt : undefined,
        requestSignal,
      )
    }
    case 'openapi.mcp.status': return requireOpenApiMcpController(openApiMcpController).status()
    case 'openapi.mcp.retry': return await requireOpenApiMcpController(openApiMcpController).retry()
    case 'team.external': return await service.externalChats(stringParam(params, 'operation') as import('./team-external-chat-contract.js').ExternalChatOperation, (params.params ?? {}) as Record<string,unknown>, requestSignal)
    case 'team.messages.forward':return await service.forwardTeamMessages(params.input as import('./team-message-contract.js').TeamForwardInput,requestSignal)
    case 'team.messages.copy-link':return await service.createTeamMessageCopyLink(stringParam(params,'conversationRef'),params.selections as {messageRef:string;version:number}[],requestSignal)
    case 'team.messages.recall':return await service.recallTeamMessage(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),requestSignal)
    case 'team.messages.report':return await service.reportTeamMessage(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),numberParam(params,'version',0),params.reason as import('./team-message-contract.js').TeamReportReason,optionalTeamStringParam(params,'description'),requestSignal)
    case 'team.messages.preflight':return await service.preflightTeamMessages(stringParam(params,'conversationRef'),params.selections as {messageRef:string;version:number}[],requestSignal)
    case 'team.messages.marks-read':return await service.readTeamMarks(stringParam(params,'conversationRef'),params.audience as import('./team-message-contract.js').TeamMarkAudience,params.markRefs as string[],requestSignal)
    case 'team.messages.marks-change':return await service.changeTeamMark(stringParam(params,'conversationRef'),params.audience as import('./team-message-contract.js').TeamMarkAudience,stringParam(params,'markRef'),params.change as import('./message-annotations.js').MessageUnderlineChange,requestSignal)
    case 'team.messages.conversations':return await service.listTeamConversations(params.side as import('./team-app-contract.js').TeamSide,params.options as {cursor?:string;limit?:number},requestSignal)
    case 'team.messages.edit':return await service.editTeamMessage(params.command as import('./team-snapshot-contract.js').TeamEditCommand,requestSignal)
    case 'team.messages.edit-receipt':return await service.readTeamEditReceipt(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),stringParam(params,'revisionUid'),requestSignal)
    case 'team.messages.edit-metadata-freeze':return await service.freezeTeamEditMetadata(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),params.metadata as import('./team-snapshot-contract.js').TeamEditMetadata,requestSignal)
    case 'team.messages.snapshot-capabilities':return await service.teamSnapshotCapabilities(requestSignal)
    case 'team.messages.metadata-freeze':return await service.freezeTeamMetadata(stringParam(params,'conversationRef'),stringParam(params,'operationUid'),params.metadata as import('./team-snapshot-contract.js').TeamRecordMetadata,requestSignal)
    case 'team.messages.snapshot':return await service.readTeamMessageSnapshot(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),requestSignal)
    case 'team.messages.extensions':return await service.readTeamExtensions(stringParam(params,'conversationRef'),stringParam(params,'messageRef'),params.options as import('./team-message-contract.js').TeamExtensionOptions,requestSignal)
    case 'team.history':return await service.teamHistory(stringParam(params,'conversationRef'),params.action as import('./team-history-contract.js').TeamHistoryAction,(params.options ?? {}) as import('./team-history-contract.js').TeamHistoryOptions,requestSignal)
    case 'team.history.export-chunk':return await service.readTeamHistoryExportChunk(stringParam(params,'resultRef'),typeof params.cursor==='string'?params.cursor:undefined,requestSignal)
    case 'team.messages.mention-candidates':return await service.readTeamMentionCandidates(stringParam(params,'conversationRef'),stringParam(params,'teamRef'),params.options as {cursor?:string;limit?:number},requestSignal)
    case 'team.messages.read':return await service.readTeamMessages(stringParam(params,'conversationRef'),params.options as import('./team-message-contract.js').TeamMessageReadOptions,requestSignal)
    case 'team.messages.send':return await service.sendTeamMessage(params.command as import('./team-send-contract.js').TeamSendInput,requestSignal)
    case 'team.messages.tasks':return await service.teamMessageTasks(stringParam(params,'conversationRef'),requestSignal)
    case 'team.messages.task-update':return await service.updateTeamSend(stringParam(params,'conversationRef'),stringParam(params,'taskRef'),params.action as 'retry'|'cancel',requestSignal)
    case 'team.entries.list': return await service.listTeamEntryPreferences(stringParam(params, 'cursor'), requestSignal,params.scope==='workspace'?'workspace':undefined)
    case 'team.entries.query': return await service.queryTeamEntryPreferences(params.entries as import('./team-entry-preference-contract.js').TeamEntryReference[], requestSignal,params.scope==='workspace'?'workspace':undefined)
    case 'team.entries.change': return await service.changeTeamEntryPreferences(params.command as import('./team-entry-preference-contract.js').TeamEntryPreferenceCommand, requestSignal)
    case 'team.notifications.list':return await service.listTeamNotificationConversations(stringParam(params,'side') as 'team'|'external',stringParam(params,'cursor'),requestSignal)
    case 'team.notifications.get':return await service.getTeamNotificationPolicy(stringParam(params,'conversationRef'),requestSignal)
    case 'team.notifications.set': {
      if(typeof params?.muted!=='boolean') throw new TypeError('muted must be a boolean')
      return await service.setTeamNotificationPolicy(stringParam(params,'conversationRef'),params.muted,requestSignal)
    }
    case 'team.members.manage': return await service.teamMemberManagement(params.request as import('./team-member-add-contract.js').TeamMemberManagementRequest, requestSignal)
    case 'team.profile.get':return await service.getTeamProfile(stringParam(params,'jotmoId'),requestSignal)
    case 'team.profile.update':return await service.updateTeamProfile(stringParam(params,'profileRef'),params.command as ArkmeTeamProfileUpdate,requestSignal)
    case 'team.profile.avatar.upload':return await service.uploadTeamAvatar(stringParam(params,'profileRef'),stringParam(params,'contentBase64'),stringParam(params,'uploadUid'),requestSignal)
    case 'team.profile.avatar.abort':return await service.abortTeamAvatar(stringParam(params,'uploadRef'),requestSignal)
    case 'team.list': {
      const limit = optionalNumberParam(params, 'limit')
      const pageCursor = optionalTeamStringParam(params, 'pageCursor')
      return await requireTeamService(teamService).list({
        ...(limit === undefined ? {} : { limit }),
        ...(pageCursor === undefined ? {} : { pageCursor }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'team.resolve': return await requireTeamService(teamService).resolve(
      objectArrayParam(params, 'items').map(item => {
        const limit = optionalNumberParam(item, 'limit')
        const pageCursor = optionalTeamStringParam(item, 'pageCursor')
        return {
          itemId: stringParam(item, 'itemId'),
          query: stringParam(item, 'query'),
          ...(limit === undefined ? {} : { limit }),
          ...(pageCursor === undefined ? {} : { pageCursor }),
        }
      }),
      requestSignal,
    )
    case 'team.members.list': {
      const limit = optionalNumberParam(params, 'limit')
      const pageCursor = optionalTeamStringParam(params, 'pageCursor')
      return await requireTeamService(teamService).listMembers(
        stringParam(params, 'teamRef'),
        {
          ...(limit === undefined ? {} : { limit }),
          ...(pageCursor === undefined ? {} : { pageCursor }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
    }
    case 'team.create': return await requireTeamService(teamService).create(
      objectArrayParam(params, 'items').map(item => ({
        itemId: stringParam(item, 'itemId'),
        idempotencyKey: stringParam(item, 'idempotencyKey'),
        name: stringParam(item, 'name'),
        jotmoId: stringParam(item, 'jotmoId'),
      })),
      requestSignal,
    )
    case 'team.join-by-jotmo-id': return await requireTeamService(teamService).joinByJotmoID(
      objectArrayParam(params, 'items').map(item => ({
        itemId: stringParam(item, 'itemId'),
        jotmoId: stringParam(item, 'jotmoId'),
      })),
      requestSignal,
    )
    case 'remote.desktops.list':
    case 'remote.session.native':
    case 'remote.sessions.list':
    case 'remote.session.read':
    case 'remote.session.command': {
      if (!accountSessions) throw new ArkmePluginError('capability-unsupported', '当前运行环境不支持账号会话', false)
      if (operation === 'remote.desktops.list') return await accountSessions.listDesktops(requestSignal)
      if (operation === 'remote.session.native') return await accountSessions.native(params, requestSignal)
      if (operation === 'remote.sessions.list') return await accountSessions.list(params, requestSignal)
      if (operation === 'remote.session.read') return await accountSessions.read(params, requestSignal)
      return await accountSessions.command(params, requestSignal)
    }
    case 'remote.currentSession': return await requireRemoteHost(remoteHost, remoteUnavailableReason).currentSession()
    case 'remote.reportCurrentSession': {
      const host = requireRemoteHost(remoteHost, remoteUnavailableReason)
      host.reportCurrentSession({
        accountId: stringParam(params, 'accountId'),
        windowRef: stringParam(params, 'windowRef'),
        revision: numberParam(params, 'revision', Number.NaN),
        focused: params.focused === true,
        sessionRef: params.sessionRef === null ? null : stringParam(params, 'sessionRef'),
      })
      return { accepted: true }
    }
    case 'remote.getStatus': return requireRemoteHost(remoteHost, remoteUnavailableReason).getStatus()
    case 'remote.renameDesktop': return await requireRemoteHost(remoteHost, remoteUnavailableReason).renameDesktop(stringParam(params, 'displayName'))
    case 'billing.quota': return await service.billingQuota()
    case 'models.account.query': return await service.accountModels(stringParam(params,'expectedAccountScope'),requestSignal)
    case 'models.account.save': return await service.saveAccountModel(stringParam(params,'expectedAccountScope'),params.input as import('./account-models.js').AccountModelSave,requestSignal)
    case 'models.account.disable': return await service.disableAccountModel(stringParam(params,'expectedAccountScope'),numberParam(params,'revision',Number.NaN),stringParam(params,'uid'),params.disabled===true,requestSignal)
    case 'models.preferences.save': return await service.accountModelPreferences(stringParam(params,'expectedAccountScope'),numberParam(params,'revision',Number.NaN),params.preferences as import('./account-models.js').AccountModelPreferences,requestSignal)
    case 'models.usage.query': return await service.accountModelUsage(stringParam(params,'expectedAccountScope'),params.query as import('./account-models.js').ModelUsageQuery,requestSignal)
    case 'models.connector.enroll': return await service.enrollModelConnector(stringParam(params,'expectedAccountScope'))
    case 'models.directory': return params.officialOnly === true
      ? await service.modelDirectory(stringParam(params, 'expectedAccountScope'), requestSignal, true)
      : await service.modelDirectory(stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'models.hub.catalog': return await service.modelHubCatalog(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      requestSignal,
    )
    case 'models.hub.platform.save': return await service.saveModelHubPlatform(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubPlatformSaveRequest>(params),
      requestSignal,
    )
    case 'models.hub.platform.test': return await service.testModelHubPlatform(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubPlatformTestRequest>(params),
      requestSignal,
    )
    case 'models.hub.platform.identifyKey': return await service.identifyModelHubKey(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubIdentifyKeyRequest>(params),
      requestSignal,
    )
    case 'models.hub.platform.delete': return await service.deleteModelHubPlatform(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubPlatformDeleteRequest>(params),
      requestSignal,
    )
    case 'models.hub.custom.save': return await service.saveModelHubCustomModel(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubCustomModelSaveRequest>(params),
      requestSignal,
    )
    case 'models.hub.custom.delete': return await service.deleteModelHubCustomModel(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubCustomModelDeleteRequest>(params),
      requestSignal,
    )
    case 'models.hub.preferences.save': return await service.saveModelHubPreferences(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubPreferencesSaveRequest>(params),
      requestSignal,
    )
    case 'models.hub.migration.apply': return await service.applyModelHubMigration(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('./model-hub.js').ModelHubMigrationApplyRequest>(params),
      requestSignal,
    )
    case 'models.hub.media.execute': return await service.executeModelHubMedia(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      modelHubPayload<import('./model-hub.js').ModelHubMediaExecuteRequest>(params),
      requestSignal,
    )
    case 'models.hub.media.jobs': return await service.queryModelHubMediaJobs(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      modelHubPayload<import('./model-hub.js').ModelHubMediaJobsQueryRequest>(params),
      requestSignal,
    )
    case 'models.hub.media.cancel': return await service.cancelModelHubMediaJob(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      modelHubPayload<import('./model-hub.js').ModelHubMediaJobCancelRequest>(params),
      requestSignal,
    )
    case 'models.hub.arkoCapabilities': return await service.modelHubArkoCapabilities(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      requestSignal,
    )
    case 'billing.products': return await service.billingProducts()
    case 'membership.current': return await service.membershipCurrent(numberParam(params, 'expectedUserId', Number.NaN))
    case 'membership.catalog': return await service.membershipCatalog(numberParam(params, 'expectedUserId', Number.NaN))
    case 'account.capabilities.query': return await service.automaticCapabilities(stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'account.capabilities.update': return await service.updateAutomaticCapability({ key: params.key, enabled: params.enabled, expectedVersion: params.expectedVersion, billingConsent: params.billingConsent } as ArkmeCapabilityUpdate, stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'account.points.query': return await service.aiPointsAccount(stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'account.points.statistics': return await service.aiPointsStatistics({ fromDate: stringParam(params, 'fromDate'), untilDate: stringParam(params, 'untilDate'), timezone: stringParam(params, 'timezone') as 'Asia/Shanghai', grain: stringParam(params, 'grain') as 'day' | 'week' | 'month' }, stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'account.points.consumption.range': return await service.aiPointsConsumptionRange({ fromDate: stringParam(params, 'fromDate'), untilDate: stringParam(params, 'untilDate'), timezone: stringParam(params, 'timezone') as 'Asia/Shanghai', ...(params.businessCodes === undefined ? {} : { businessCodes: params.businessCodes as string[] }), ...(params.beforeId === undefined ? {} : { beforeId: stringParam(params, 'beforeId') }), ...(params.settledBefore === undefined ? {} : { settledBefore: numberParam(params, 'settledBefore', Number.NaN) }), ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', Number.NaN) }) }, stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'account.points.consumption': return await service.aiPointsConsumption({ month: stringParam(params, 'month'), ...(typeof params.beforeId === 'string' && params.beforeId ? { beforeId: params.beforeId } : {}), ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', Number.NaN) }) }, stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'account.usage.tokens': return await service.accountTokenUsage(stringParam(params, 'expectedAccountScope'))
    case 'account.usage.storage': return await service.accountStorageUsage(stringParam(params, 'expectedAccountScope'))
    case 'account.usage.voice': return await service.accountVoiceUsage(stringParam(params, 'expectedAccountScope'))
    case 'account.usage.recording': {
      const month = stringParam(params, 'month').trim()
      return await service.accountRecordingUsage(
        stringParam(params, 'expectedAccountScope'), month === '' ? undefined : month, requestSignal,
      )
    }
    case 'account.usage.token.summary': return await service.accountTokenUsageSummary(stringParam(params, 'expectedAccountScope'), {
      monthKey: stringParam(params, 'monthKey'), timezone: stringParam(params, 'timezone'),
    }, requestSignal)
    case 'account.usage.token.operations': return await service.accountTokenUsageOperations(stringParam(params, 'expectedAccountScope'), {
      monthKey: stringParam(params, 'monthKey'), timezone: stringParam(params, 'timezone'), cursor: stringParam(params, 'cursor'),
    }, requestSignal)
    case 'account.usage.token.calls': return await service.accountTokenUsageCalls(stringParam(params, 'expectedAccountScope'), {
      monthKey: stringParam(params, 'monthKey'), timezone: stringParam(params, 'timezone'), cursor: stringParam(params, 'cursor'),
      operationUid: stringParam(params, 'operationUid'), bizCode: numberParam(params, 'bizCode', -1),
    }, requestSignal)
    case 'data.deleted': return await service.dataDeletedRecords(stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'data.export.directory.pick': return await service.dataExportDirectoryPick(stringParam(params,'expectedAccountScope'),requestSignal)
    case 'data.export.directory.open': return await service.dataExportDirectoryOpen(stringParam(params,'expectedAccountScope'),stringParam(params,'destinationRef'),requestSignal)
    case 'data.export': return await service.dataExport(recordExportOptions(params), requestSignal)
    case 'data.export.preflight': return await service.dataExportPreflight(stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'data.export.range.preview': {
      if (![1, 2].includes(params.orderKind as number)) throw new ArkmePluginError('record-export-range-invalid', '记录顺序无效', false, 400)
      for (const key of ['directory', 'refresh']) if (params[key] !== undefined && typeof params[key] !== 'boolean') throw new ArkmePluginError('record-export-range-invalid', '导出预览参数无效', false, 400)
      return await service.dataExportRangePreview(stringParam(params, 'expectedAccountScope'), exportSelection(params.selection), params.orderKind as 1 | 2, requestSignal, typeof params.destinationRef==='string'?params.destinationRef:undefined, { directory: params.directory === true, ...(typeof params.refresh === 'boolean' ? { refresh: params.refresh } : {}) })
    }
    case 'data.export.saved': {
      if (params.confirmed !== true) throw new ArkmePluginError('record-export-confirmation-required', '请确认已保存这份备份', false, 400)
      return await service.dataExportSaved(stringParam(params, 'expectedAccountScope'), stringParam(params, 'confirmationRef'), requestSignal)
    }
    case 'data.recover': return await service.dataRecoverRecord(stringParam(params, 'expectedAccountScope'), stringParam(params, 'recordUid'), numberParam(params, 'version', 0))
    case 'billing.order.create': return await service.createBillingOrder({
      productId: billingIdentifierParam(params, 'productId', 'billing-product-id-invalid', '购买套餐无效'),
      paymentMethod: billingPaymentMethodParam(params),
      clientRequestId: billingUuidParam(
        params, 'clientRequestId', 'billing-client-request-id-invalid', '支付请求标识无效',
      ),
    })
    case 'billing.order.status': return await service.billingOrderStatus(billingUuidParam(
      params, 'orderId', 'billing-order-id-invalid', '支付订单标识无效',
    ))
    case 'beans.wallet.query': return await service.beansWallet(
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'beans.ledger.query': {
      if (params.entryType !== undefined && typeof params.entryType !== 'string') {
        throw new ArkmePluginError('beans-query-invalid', '账单查询参数无效', false, 400)
      }
      return await service.beansLedger(
        {
          ...(typeof params.entryType === 'string' && params.entryType !== '' ? { entryType: params.entryType as import('./jiwo-beans.js').ArkmeBeansLedgerEntryType } : {}),
          ...(params.beforeId === undefined ? {} : { beforeId: numberParam(params, 'beforeId', Number.NaN) }),
          ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', Number.NaN) }),
        },
        stringParam(params, 'expectedAccountScope'),
        requestSignal,
      )
    }
    case 'beans.topup.products': return await service.beansTopupProducts(
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'beans.topup.create': return await service.createBeansTopupOrder(
      {
        productCode: billingIdentifierParam(params, 'productCode', 'beans-product-invalid', '充值档位无效'),
        paymentMethod: billingPaymentMethodParam(params, 'beans-payment-method-invalid'),
        clientRequestId: billingUuidParam(params, 'clientRequestId', 'beans-client-request-id-invalid', '支付请求标识无效'),
      },
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'beans.topup.status': return await service.beansTopupOrderStatus(
      billingUuidParam(params, 'orderId', 'beans-order-id-invalid', '支付订单标识无效'),
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'beans.aiPoints.products': return await service.beansAiPointsProducts(
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'beans.aiPoints.purchase': return await service.purchaseAiPointsWithBeans(
      {
        productCode: billingIdentifierParam(params, 'productCode', 'beans-product-invalid', '积分套餐无效'),
        clientRequestId: billingUuidParam(params, 'clientRequestId', 'beans-client-request-id-invalid', '兑换请求标识无效'),
      },
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'beans.aiPoints.status': return await service.beansSpendOrderStatus(
      billingUuidParam(params, 'orderId', 'beans-order-id-invalid', '兑换订单标识无效'),
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
    case 'voiceprint.status': return await service.myVoiceprint()
    case 'voiceprint.grants': return await service.outboundVoiceprintGrants({
      cursor: stringParam(params, 'cursor').trim(),
      limit: Math.min(100, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
    })
    case 'voiceprint.people': return await service.recognizedVoiceprintPeople({
      cursor: stringParam(params, 'cursor').trim(),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
    })
    case 'voiceprint.person': return await service.recognizedVoiceprintPerson(
      stringParam(params, 'personRef').trim(),
    )
    case 'voiceprint.person.voiceprints': return await service.recognizedPersonVoiceprints(
      stringParam(params, 'personRef').trim(),
    )
    case 'voiceprint.person.invite': return await service.createRecognizedPersonVoiceprintInvitation(
      stringParam(params, 'personRef').trim(), stringParam(params, 'targetContactRef').trim() || undefined,
    )
    case 'voiceprint.invite': return await service.createVoiceprintInvitation()
    case 'voiceprint.revoke': return await service.revokeVoiceprintPlaybackGrant(
      stringParam(params, 'grantRef').trim(),
    )
    case 'voiceprint.restore': return await service.restoreVoiceprintPlayback()
    case 'contacts.search': return await service.searchContact(stringParam(params, 'identifier'))
    case 'contacts.team-join': return await service.joinContactTeam(stringParam(params, 'jotmoId'), stringParam(params, 'requestUid'), requestSignal, stringParam(params, 'expectedAccountKey') || undefined)
    case 'contacts.add': return await service.addContact(stringParam(params, 'contactRef'), {
      ...(stringParam(params, 'remark').trim() === '' ? {} : { remark: stringParam(params, 'remark') }),
      ...(stringParam(params, 'requestUid').trim() === '' ? {} : { requestUid: stringParam(params, 'requestUid') }),
    })
    case 'private-interaction.summary': {
      const sourceRef = stringParam(params, 'sourceRef').trim()
      if (sourceRef === '') throw new ArkmePluginError('interaction-source-invalid', '请选择一个私聊联系人', false, 400)
      const expectedVersion = stringParam(params, 'expectedVersion').trim()
      return await service.privateInteractionSummary(sourceRef, {
        ...(params.background === true ? { background: true } : {}),
        ...(expectedVersion === '' ? {} : { expectedVersion }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'private-interaction.directory': {
      const cursor = stringParam(params, 'cursor').trim()
      const expectedVersion = stringParam(params, 'expectedVersion').trim()
      return await service.privateInteractionDirectory({
        ...(params?.background === true ? { background: true } : {}),
        limit: Math.min(100, Math.max(1, Math.trunc(numberParam(params, 'limit', 100)))),
        ...(cursor === '' ? {} : { cursor }),
        ...(expectedVersion === '' ? {} : { expectedVersion }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'private-interaction.query': {
      const cursor = stringParam(params, 'cursor').trim()
      const expectedVersion = stringParam(params, 'expectedVersion').trim()
      const sourceRef = stringParam(params, 'sourceRef').trim()
      return await service.queryPrivateInteractions({
        ...(sourceRef === '' ? {} : { sourceRef }),
        ...(params.unreadOnly === undefined ? {} : { unreadOnly: booleanParam(params, 'unreadOnly') }),
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 30)))),
        ...(cursor === '' ? {} : { cursor }),
        ...(expectedVersion === '' ? {} : { expectedVersion }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'directory.list': {
      const countOnly = booleanParam(params, 'countOnly')
      const cursor = stringParam(params, 'cursor').trim()
      const section = directorySectionParam(params)
      const options = {
        limit: countOnly ? 0 : directoryLimitParam(params),
        ...(countOnly ? { countOnly: true } : {}),
        ...(!countOnly && cursor !== '' ? { cursor } : {}),
        ...(booleanParam(params, 'refresh') ? { refresh: true } : {}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      }
      return await readDirectoryPage(service, teamService, section, options)
    }
    case 'directory.contact.profile': return await service.directoryContactProfile(
      stringParam(params, 'contactRef').trim(),
      requestSignal,
    )
    case 'directory.contact.remark.update': {
      if (typeof params.remark !== 'string') throw new ArkmePluginError('directory-contact-remark-invalid', '备注必须为文本', false, 400)
      return await service.updateDirectoryContactRemark(stringParam(params, 'contactRef').trim(), params.remark, requestSignal)
    }
    case 'directory.contact.world': return await service.directoryContactWorld(
      stringParam(params, 'contactRef').trim(),
      {
        limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'directory.contact.open-chat': return await service.openDirectoryContactChat(
      stringParam(params, 'contactRef').trim(),
      requestSignal,
    )
    case 'directory.group.open-chat': return await service.openDirectoryGroupChat(
      stringParam(params, 'sourceRef').trim(),
      requestSignal,
    )
    case 'directory.bot.open-chat': return await service.openBotChat(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.open': return await service.openBotPrivateChat(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.refresh': return await service.refreshBotPrivateChat(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.history.read': return await service.readBotPrivateChatHistory(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.directory': return await service.listBotPrivateChatDirectory(
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.send': return await service.sendBotPrivateChatMessage(
      stringParam(params, 'botRef').trim(), stringParam(params, 'content'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.mark-read': return await service.markBotPrivateChatRead(
      stringParam(params, 'botRef').trim(), numberParam(params, 'sequence', 0),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'unmarked-speakers.options': return await service.unmarkedSpeakerOptions(
      stringParam(params, 'candidateRef').trim(),
    )
    case 'unmarked-speakers.retry-inference': return await service.retryUnmarkedSpeakerInference(
      stringParam(params, 'candidateRef').trim(),
    )
    case 'unmarked-speakers.segments': {
      const cursor = stringParam(params, 'cursor').trim()
      return await service.unmarkedSpeakerSegments(
        stringParam(params, 'candidateRef').trim(),
        { limit: directoryLimitParam(params), ...(cursor === '' ? {} : { cursor }) },
      )
    }
    case 'unmarked-speakers.mark': return await service.markUnmarkedSpeaker(
      unmarkedSpeakerMarkInputParam(params),
    )
    case 'group.create': return await service.createGroup(
      stringParam(params, 'title'),
      stringParam(params, 'clientMutationId'),
      {
        ...(params.isPublic === undefined ? {} : { isPublic: requiredBooleanParam(params, 'isPublic') }),
        ...(params.introduction === undefined ? {} : { introduction: stringParam(params, 'introduction') }),
        ...(params.accountScope === undefined ? {} : { accountScope: stringParam(params, 'accountScope') }),
        ...(typeof params.ownerTeamRef === 'string' && params.ownerTeamRef.trim() !== '' ? { ownerTeamRef: params.ownerTeamRef.trim() } : {}),
        ...(requestSignal ? { signal: requestSignal } : {}),
      },
    )
    case 'group.private.context': return await service.privateGroupContext({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope') }, requestSignal)
    case 'identity.person.read':
    case 'identity.share.link': {
      const scope = stringParam(params, 'accountScope'), kind = stringParam(params, 'kind')
      const read = (scope: string, target: import('./identity-share-contract.js').IdentityShareTarget, signal?: AbortSignal) => {
        if (operation !== 'identity.person.read') return service.identityShareLink(scope, target, signal)
        const includeAccountName = params.includeAccountName === undefined ? undefined : requiredBooleanParam(params, 'includeAccountName')
        for (const key of ['cacheOnly', 'forceRefresh']) if (params[key] !== undefined && typeof params[key] !== 'boolean') throw new ArkmePluginError('identity-profile-options-invalid', '资料缓存选项无效', false, 400)
        if (params.cacheOnly === true && params.forceRefresh === true) throw new ArkmePluginError('identity-profile-options-invalid', '资料缓存选项冲突', false, 400)
        if (includeAccountName === false) {
          if (params.cacheOnly === true || params.forceRefresh === true) throw new ArkmePluginError('identity-profile-options-invalid', '资料缓存选项冲突', false, 400)
          return service.identityPersonProfile(scope, target, signal, false)
        }
        if (includeAccountName === true && params.cacheOnly === undefined && params.forceRefresh === undefined) return service.identityPersonProfile(scope, target, signal, true)
        return params.cacheOnly === undefined && params.forceRefresh === undefined ? service.identityPersonProfile(scope, target, signal)
          : service.identityPersonProfile(scope, target, signal, { cacheOnly: params.cacheOnly === true, forceRefresh: params.forceRefresh === true })
      }
      if (kind === 'self') return await read(scope, { kind }, requestSignal)
      if (kind === 'person') return await read(scope, { kind, userId: numberParam(params, 'userId', 0) }, requestSignal)
      if (kind === 'contact') return await read(scope, { kind, contactRef: stringParam(params, 'contactRef') }, requestSignal)
      if (kind === 'member') return await read(scope, { kind, sourceRef: stringParam(params, 'sourceRef'), memberRef: stringParam(params, 'memberRef') }, requestSignal)
      if (kind === 'author') return await read(scope, { kind, authorRef: stringParam(params, 'authorRef') }, requestSignal)
      if (kind === 'source') return await read(scope, { kind, sourceRef: stringParam(params, 'sourceRef') }, requestSignal)
      if (kind === 'member-event') return await read(scope, { kind, sourceRef: stringParam(params, 'sourceRef'), eventId: stringParam(params, 'eventId') }, requestSignal)
      if (kind === 'team-person') return await read(scope, { kind, conversationRef: stringParam(params, 'conversationRef'), ...(typeof params.personRef === 'string' ? { personRef: params.personRef } : {}) }, requestSignal)
      throw new ArkmePluginError('identity-share-target-invalid', '名片目标无效', false, 400)
    }
    case 'identity.share.read': return await service.identityShareRead(stringParam(params, 'accountScope'), stringParam(params, 'url'), requestSignal)
    case 'identity.share.open': return await service.identityShareOpen(stringParam(params, 'accountScope'), stringParam(params, 'url'), params.expectedUserId === undefined ? undefined : numberParam(params, 'expectedUserId', 0), requestSignal)
    case 'identity.share.join': return await service.identityShareJoin(stringParam(params, 'accountScope'), stringParam(params, 'url'), requestSignal)
    case 'group.private.people': return await service.privateGroupPeople({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope'), ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}) }, requestSignal)
    case 'group.private.matches': return await service.privateGroupMatches({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope'), personRefs: stringListParam(params, 'personRefs') }, requestSignal)
    case 'group.private.create': return await service.createGroupFromPrivate({ sourceRef: stringParam(params, 'sourceRef'), accountScope: stringParam(params, 'accountScope'), personRefs: stringListParam(params, 'personRefs'), title: stringParam(params, 'title'), clientMutationId: stringParam(params, 'clientMutationId'), isPublic: requiredBooleanParam(params, 'isPublic'), allowDuplicate: requiredBooleanParam(params, 'allowDuplicate'), allowUnchecked: requiredBooleanParam(params, 'allowUnchecked') }, requestSignal)
    case 'social.read': return await service.publicSocialRead(params as unknown as import('./public-social-contract.js').PublicSocialReadInput, requestSignal)
    case 'social.write': return await service.publicSocialWrite(params as unknown as import('./public-social-contract.js').PublicSocialWriteInput, requestSignal)
    case 'social.groups.requests': return await service.publicGroupJoinRequests(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), stringParam(params, 'cursor') || undefined, requestSignal)
    case 'social.groups.requests.resolve': return await service.resolvePublicGroupJoinRequest(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), stringParam(params, 'requestRef'), requiredBooleanParam(params, 'approved'), requestSignal)
    case 'social.groups.query': {
      const userId = optionalPositiveIntegerParam(params, 'userId')
      const ownerTeamId = typeof params.ownerTeamId === 'string' && params.ownerTeamId.trim() !== '' ? params.ownerTeamId.trim() : undefined
      const relation = params.relation
      if (relation !== undefined && relation !== 'created' && relation !== 'joined') throw new ArkmePluginError('public-social-query-invalid', '群聊查询范围无效', false, 400)
      return await service.queryPublicGroups({ accountScope: stringParam(params, 'accountScope'), query: stringParam(params, 'query'), cursor: stringParam(params, 'cursor'), ...(userId ? { userId } : {}), ...(ownerTeamId ? { ownerTeamId } : {}), ...(relation ? { relation } : {}) }, requestSignal)
    }
    case 'social.groups.read': return await service.readPublicGroup(stringParam(params, 'chatSessionUid'), stringParam(params, 'accountScope'), requestSignal)
    case 'social.groups.join': return await service.joinPublicGroup(
      stringParam(params, 'chatSessionUid'),
      stringParam(params, 'requestUid'),
      stringParam(params, 'accountScope'),
      requestSignal,
      typeof params.joinAsTeamRef === 'string' && params.joinAsTeamRef.trim() !== ''
        ? { joinAsTeamRef: params.joinAsTeamRef.trim(), ...(typeof params.inviteNote === 'string' ? { inviteNote: params.inviteNote } : {}) }
        : undefined,
    )
    case 'social.groups.open': return await service.openPublicGroup(stringParam(params, 'chatSessionUid'), stringParam(params, 'accountScope'), requestSignal)
    case 'social.groups.settings': return await service.publicGroupSettings(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), requestSignal)
    case 'social.groups.settings.set': return await service.setPublicGroup(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), requiredBooleanParam(params, 'isPublic'), stringParam(params, 'introduction'), requestSignal)
    case 'social.groups.showcase.set': return await service.setPublicGroupShowcase(stringParam(params, 'sourceRef'), stringParam(params, 'accountScope'), requiredBooleanParam(params, 'isShown'), requestSignal)
    case 'social.people.query': {
      const cursor = optionalPositiveIntegerParam(params, 'cursor')
      return await service.queryPublicPeople({ accountScope: stringParam(params, 'accountScope'), query: stringParam(params, 'query'), ...(cursor ? { cursor } : {}) }, requestSignal)
    }
    case 'social.people.read': return await service.readPublicPerson(optionalPositiveIntegerParam(params, 'userId'), stringParam(params, 'accountScope'), requestSignal)
    case 'social.people.listing.set': return await service.setPublicPerson(stringParam(params, 'accountScope'), requiredBooleanParam(params, 'isListed'), stringParam(params, 'introduction'), requestSignal)
    case 'social.people.chat': return await service.openPublicPerson(numberParam(params, 'userId', 0), stringParam(params, 'accountScope'), requestSignal)
    case 'bots.create': {
      const avatar = botAvatarParam(params)
      return await service.createBotSummary({
        name: stringParam(params, 'name'),
        provider: botProviderParam(params),
        ...(stringParam(params, 'requestUid').trim() === '' ? {} : { requestUid: stringParam(params, 'requestUid').trim() }),
        ...(stringParam(params, 'description').trim() === ''
          ? {}
          : { description: stringParam(params, 'description') }),
        ...(avatar === '' ? {} : { avatar }),
      })
    }
    case 'bots.list': return await service.listBots(requestSignal === undefined ? {} : { signal: requestSignal })
    case 'bots.manage.profile': return await service.manageBotProfile(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.manage.update': return await service.updateManagedBot(
      stringParam(params, 'botRef').trim(), botManageUpdateInputParam(params), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.manage.reveal-token': return await service.revealManagedBotToken(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.manage.delete': return await service.deleteManagedBot(
      stringParam(params, 'botRef').trim(), stringParam(params, 'confirmationName'), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.notification.status': return await service.botNotificationPreference(
      stringParam(params, 'botRef').trim(), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'bots.private-chat.notification.update': return await service.updateBotNotificationPreference(
      stringParam(params, 'botRef').trim(), booleanParam(params, 'muted'), requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'recordings.history': return await service.recordingHistory({ cursor: stringParam(params, 'cursor') }, requestSignal)
    case 'recordings.presence': return await service.recordingPresence(requestSignal)
    case 'recordings.presence.capture': return await service.reportRecordingPresence(
      stringParam(params, 'accountKey'), { operation: stringParam(params, 'operation') as 'start' | 'update' | 'stop',
        recordingId: stringParam(params, 'recordingId'), startedAt: numberParam(params, 'startedAt', 0),
        elapsedMillis: numberParam(params, 'elapsedMillis', 0), reason: stringParam(params, 'reason') },
    )
    case 'recordings.totals.index': return await service.recordingTotalsIndex(stringParam(params, 'account'), numberParam(params, 'toMillis', Number.NaN), numberParam(params, 'offset', Number.NaN), requestSignal)
    case 'recordings.totals.bucket': return await service.recordingTotalsBucket(stringParam(params, 'account'), numberParam(params, 'dateStamp', Number.NaN), requestSignal)
    case 'recordings.totals.day': return await service.recordingTotalsDay(stringParam(params, 'account'), numberParam(params, 'dateStamp', Number.NaN), requestSignal,
      ...(params.window === undefined ? [] as const : [recordingWindowParam(params.window)] as const))
    case 'recordings.calendar': return await service.recordingCalendar(
      numberParam(params, 'fromStamp', Number.NaN),
      numberParam(params, 'toStamp', Number.NaN),
      requestSignal,
      ...(params.timeZone === undefined ? [] as const : [stringParam(params, 'timeZone')] as const),
    )
    case 'recordings.day.review': return await service.recordingDayReview(numberParam(params, 'dateStamp', Number.NaN), stringParam(params, 'viewRef'), stringParam(params, 'cursor'), requestSignal)
    case 'recordings.watch': {
      if (params.cursor !== undefined && typeof params.cursor !== 'string') {
        throw new ArkmePluginError('recording-watch-input-invalid', '录音监听分页参数无效', false, 400)
      }
      if (params.pendingSessionRefs !== undefined) {
        if (!Array.isArray(params.pendingSessionRefs) || params.pendingSessionRefs.length > 20
          || params.pendingSessionRefs.some(item => typeof item !== 'string' || item.trim() === '')) {
          throw new ArkmePluginError('recording-watch-input-invalid', '录音监听会话参数无效', false, 400)
        }
      }
      return await service.recordingWatch({
        dateStamp: numberParam(params, 'dateStamp', Number.NaN),
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
        ...(typeof params.cursor === 'string' && params.cursor ? { cursor: params.cursor } : {}),
        ...(Array.isArray(params.pendingSessionRefs) && params.pendingSessionRefs.length > 0
          ? { pendingSessionRefs: params.pendingSessionRefs as string[] }
          : {}),
      }, requestSignal)
    }
    case 'recordings.day.overview': {
      const source = params.source === undefined ? undefined : params.source
      if (source !== undefined && source !== 'system' && source !== 'doubao') {
        throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
      }
      const hasOptions = params.window !== undefined || source !== undefined || params.retainedSnapshot === true
      return hasOptions
        ? await service.recordingDayOverview(
          numberParam(params, 'dateStamp', Number.NaN),
          stringParam(params, 'viewRef'),
          stringParam(params, 'cursor'),
          requestSignal,
          {
            ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
            ...(source === undefined ? {} : { source }),
            ...(params.retainedSnapshot === true ? { retainedSnapshot: true } : {}),
          },
        )
        : await service.recordingDayOverview(
          numberParam(params, 'dateStamp', Number.NaN),
          stringParam(params, 'viewRef'),
          stringParam(params, 'cursor'),
          requestSignal,
        )
    }
    case 'recordings.transcript.seek': {
      const source = params.source ?? 'system'
      if (source !== 'system' && source !== 'doubao') {
        throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
      }
      const direction = params.direction === undefined ? 'around' : params.direction
      if (direction !== 'around' && direction !== 'before' && direction !== 'after') {
        throw new ArkmePluginError('recording-seek-input-invalid', '转写定位方向无效', false, 400)
      }
      if (params.cursor !== undefined && typeof params.cursor !== 'string') {
        throw new ArkmePluginError('recording-seek-input-invalid', '转写定位分页参数无效', false, 400)
      }
      return await service.recordingTranscriptSeek({
        dateStamp: numberParam(params, 'dateStamp', Number.NaN),
        source,
        direction,
        ...(params.targetAtMillis === undefined ? {} : { targetAtMillis: numberParam(params, 'targetAtMillis', Number.NaN) }),
        ...(typeof params.cursor === 'string' && params.cursor ? { cursor: params.cursor } : {}),
        ...(params.beforeCount === undefined ? {} : { beforeCount: numberParam(params, 'beforeCount', 20) }),
        ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 80) }),
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
        ...(params.bypassCache === true ? { bypassCache: true } : {}),
      }, requestSignal)
    }
    case 'recordings.cache.read': return await service.readCachedRecordingDay(
      numberParam(params, 'dateStamp', Number.NaN),
      params.window === undefined ? undefined : recordingWindowParam(params.window),
      params.limit === undefined ? 120 : numberParam(params, 'limit', 120),
      requestSignal,
    )
    case 'recordings.cache.calendar': return await service.readCachedRecordingCalendar(
      numberParam(params, 'fromStamp', Number.NaN),
      numberParam(params, 'toStamp', Number.NaN),
      requestSignal,
      ...(params.timeZone === undefined ? [] as const : [stringParam(params, 'timeZone')] as const),
    )
    case 'recordings.cache.surface-state': return await service.accessRecordingSurfaceState(
      params.state === undefined ? undefined : params.state as import('./types.js').ArkmeRecordingSurfaceState,
      requestSignal,
      ...(params.expectedAccountKey === undefined ? [] as const : [stringParam(params, 'expectedAccountKey')] as const),
    )
    case 'recordings.transcript.locate': {
      if (params.version !== undefined && (typeof params.version !== 'string' || !params.version.trim())) {
        throw new ArkmePluginError('recording-location-input-invalid', '原句定位参数无效', false, 400)
      }
      return await service.locateRecordingTranscript(
        numberParam(params, 'dateStamp', Number.NaN), numberParam(params, 'startAtMillis', Number.NaN),
        stringParam(params, 'identityHash'), stringParam(params, 'version'), requestSignal,
        ...(params.window === undefined ? [] as const : [recordingWindowParam(params.window)] as const),
      )
    }
    case 'recordings.transcript.context': return await service.recordingTranscriptContext(
      numberParam(params, 'dateStamp', Number.NaN), numberParam(params, 'startAtMillis', Number.NaN),
      numberParam(params, 'endAtMillis', Number.NaN), requestSignal,
      ...(params.window === undefined ? [] as const : [recordingWindowParam(params.window)] as const),
    )
    case 'recordings.transcript.search': return await service.searchRecordingDayTranscript(
      numberParam(params, 'dateStamp', Number.NaN), stringParam(params, 'query'), requestSignal,
    )
    case 'recordings.transcript.versions': {
      const source = params.source ?? 'system'
      if (source !== 'system' && source !== 'doubao' || params.cursor !== undefined && typeof params.cursor !== 'string') {
        throw new ArkmePluginError('recording-page-input-invalid', '录音版本参数无效', false, 400)
      }
      return await service.recordingTranscriptVersions(numberParam(params, 'dateStamp', Number.NaN), {
        source, cursor: stringParam(params, 'cursor'), signal: requestSignal,
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
      })
    }
    case 'recordings.transcript.page': {
      const source = params.source ?? 'system'
      if (source !== 'system' && source !== 'doubao' || params.cursor !== undefined && typeof params.cursor !== 'string'
        || params.versionRef !== undefined && typeof params.versionRef !== 'string') {
        throw new ArkmePluginError('recording-page-input-invalid', '录音分页参数无效', false, 400)
      }
      let originKeys: string[] | undefined
      if (params.originKeys !== undefined) {
        if (!Array.isArray(params.originKeys) || params.originKeys.length > MAX_RECORDING_ORIGIN_FILTER_KEYS
          || !params.originKeys.every((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')) {
          throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选参数无效', false, 400)
        }
        originKeys = params.originKeys
      }
      return await service.recordingTranscriptPage(numberParam(params, 'dateStamp', Number.NaN), {
        source, cursor: stringParam(params, 'cursor'), signal: requestSignal,
        ...(typeof params.versionRef === 'string' && params.versionRef ? { versionRef: params.versionRef } : {}),
        ...(originKeys && originKeys.length > 0 ? { originKeys } : {}),
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
      })
    }
    case 'recordings.entities.start': return await service.startRecordingEntities({
      dateStamp: numberParam(params, 'dateStamp', Number.NaN),
      transcriptSource: (params.transcriptSource ?? 'system') as 'system' | 'doubao',
    }, requestSignal)
    case 'recordings.entities': return await service.recordingEntities({
      dateStamp: numberParam(params, 'dateStamp', Number.NaN),
      transcriptSource: (params.transcriptSource ?? 'system') as 'system' | 'doubao',
      knownStateRevision: numberParam(params, 'knownStateRevision', 0),
      knownProjectionRevision: numberParam(params, 'knownProjectionRevision', 0),
      ...(params.knownPersonalizationRevision === undefined ? {} : { knownPersonalizationRevision: numberParam(params, 'knownPersonalizationRevision', 0) }),
    }, requestSignal)
    case 'recordings.person-references': return await service.recordingPersonReferences({
      dateStamp: numberParam(params, 'dateStamp', Number.NaN),
      transcriptSource: (params.transcriptSource ?? 'system') as 'system' | 'doubao',
      identityHash: stringParam(params, 'identityHash'), transcriptVersion: stringParam(params, 'transcriptVersion'),
    }, requestSignal)
    case 'recordings.entities.occurrences': return await service.recordingEntityOccurrences({
      entityRef: stringParam(params, 'entityRef'), offset: numberParam(params, 'offset', 0), limit: numberParam(params, 'limit', 50),
      ...(params.participantKey === undefined ? {} : { participantKey: stringParam(params, 'participantKey') }),
    }, requestSignal)
    case 'recordings.entities.feedback': return await service.recordingEntityFeedback({
      feedbackRef: stringParam(params, 'feedbackRef'), requestId: stringParam(params, 'requestId'),
      action: stringParam(params, 'action') as import('./recording-entity-contract.js').RecordingEntityFeedbackAction,
    }, requestSignal)
    case 'recordings.entities.feedback.undo': return await service.undoRecordingEntityFeedback({
      undoRef: stringParam(params, 'undoRef'), requestId: stringParam(params, 'requestId'),
    }, requestSignal)
    case 'recordings.day': {
      const window = params.window === undefined ? undefined : recordingWindowParam(params.window)
      const dateStamp = numberParam(params, 'dateStamp', Number.NaN)
      if (params.part !== undefined) {
        if (typeof params.part !== 'string' || !['transcript', 'coverage', 'metrics', 'summary', 'timeline'].includes(params.part)) throw new ArkmePluginError('recording-day-part-invalid', '录音读取分区无效', false, 400)
        return await service.recordingDayPart(dateStamp, params.part as import('./types.js').ArkmeRecordingDayPart, requestSignal, window)
      }
      return window === undefined ? await service.recordingDay(dateStamp, requestSignal) : await service.recordingDay(dateStamp, requestSignal, window)
    }
    case 'recordings.strategies': {
      if (params.action === 'start' || params.action === 'preference-set') throw new ArkmePluginError('recording-strategy-write-required', '请使用策略处理入口', false, 400)
      return service.recordingStrategies(params, requestSignal)
    }
    case 'recordings.voice-triggers': {
      if (params.action !== 'settings' && params.action !== 'page' && params.action !== 'detail') throw new ArkmePluginError('voice-trigger-read-required', '不支持的语音触发读取操作', false, 400)
      return service.recordingVoiceTriggers(params.action, params, requestSignal)
    }
    case 'recordings.voice-triggers.rules.set': return service.recordingVoiceTriggers('save', params, requestSignal)
    case 'recordings.voice-triggers.decide': return service.recordingVoiceTriggers('decide', params, requestSignal)
    case 'recordings.strategies.preference.set': return service.recordingStrategies({ ...params, action: 'preference-set' }, requestSignal)
    case 'recordings.strategies.start': return service.recordingStrategies({ ...params, action: 'start' }, requestSignal)
    case 'recordings.compare': return await service.recordingComparison(numberParam(params, 'dateStamp', Number.NaN), requestSignal)
    case 'recordings.compare.start': return await service.startRecordingComparison(numberParam(params, 'dateStamp', Number.NaN), requestSignal)
    case 'recordings.forward.capabilities': return await service.recordingForwardCapabilities(requestSignal)
    case 'recordings.copy-link': {
      const refs = params.itemRefs
      if (!Array.isArray(refs) || !refs.every((ref): ref is string => typeof ref === 'string')) throw new ArkmePluginError('recording-share-selection-invalid', '录音片段选择无效', false, 400)
      return await service.copyRecordingLink(refs, requestSignal)
    }
    case 'recordings.forward': {
      const itemRefs = params.itemRefs
      if (!Array.isArray(itemRefs) || !itemRefs.every((item): item is string => typeof item === 'string')) {
        throw new ArkmePluginError('recording-forward-selection-invalid', '录音片段选择无效', false, 400)
      }
      if ((params.commentText !== undefined && typeof params.commentText !== 'string') || (params.commentRecordUid !== undefined && typeof params.commentRecordUid !== 'string')) {
        throw new ArkmePluginError('recording-forward-input-invalid', '录音附言参数无效', false, 400)
      }
      return await service.forwardRecording({
        itemRefs, targetSourceRef: stringParam(params, 'targetSourceRef'),
        requestId: stringParam(params, 'requestId'), recordUid: stringParam(params, 'recordUid'), sendAtMillis: numberParam(params, 'sendAtMillis', Number.NaN),
        ...(params.commentText === undefined ? {} : { commentText: stringParam(params, 'commentText') }),
        ...(params.commentRecordUid === undefined ? {} : { commentRecordUid: stringParam(params, 'commentRecordUid') }),
      }, requestSignal)
    }
    case 'recordings.analysis': return await service.recordingAnalysis(params as unknown as import('./recording-analysis-contract.js').RecordingAnalysisInput, requestSignal)
case 'recordings.summary-model-config': return await service.recordingSummaryModelConfig(requestSignal, params.kind === undefined ? 'summary' : recordingProjectionKindParam(params))
    case 'recordings.summary-model-config.set': return await service.setRecordingSummaryModelRoute(
      recordingSummaryModelRouteParam(params, true),
      requestSignal,
params.kind === undefined ? 'summary' : recordingProjectionKindParam(params),
    )
    case 'recordings.generate': return await service.generateRecordingProjection(
      numberParam(params, 'dateStamp', Number.NaN),
      recordingProjectionKindParam(params),
      recordingSummaryModelRouteParam(params, false),
      requestSignal,
      ...(params.window === undefined ? [] : [params.window as ArkmeRecordingWindow]),
    )
    case 'recordings.import.file': {
      const sourceTag = normalizeRecordingSourceTag(params.sourceTag)
      return await service.importRecordingFile({
        ...(params.strategy === undefined ? {} : { strategy: recordingStrategy(params.strategy) }),
        fileRef: stringParam(params, 'fileRef').trim(),
        ...(params.timeZone === undefined ? {} : { timeZone: stringParam(params, 'timeZone') }),
        startAtMillis: numberParam(params, 'startAtMillis', Number.NaN),
        ownership: recordingImportOwnershipParam(params),
        ...(sourceTag === undefined ? {} : { sourceTag }),
      }, requestSignal)
    }
    case 'offline-context': return await service.offlineContext(params as unknown as OfflineContextRequest,requestSignal)
    case 'recordings.delivery.page': return service.recordingDeliveryPage(recordingDeliveryQuery(params), requestSignal)
    case 'recordings.device.get': return typeof service.desktopRecordingDevice === 'function' ? await service.desktopRecordingDevice() : await localRecordingDevice({ uploadChannel: 'pc_direct' })
    case 'recordings.snapshot.get': return service.recordingSnapshot(params as unknown as import('./recording-snapshot.js').RecordingSnapshotInput, false, requestSignal)
    case 'recordings.snapshot.save': return service.recordingSnapshot(params as unknown as import('./recording-snapshot.js').RecordingSnapshotInput, true, requestSignal)
    case 'recordings.files.storage': return service.recordingFileStorage({ sessionRefs: params.sessionRefs as string[] }, requestSignal)
    case 'recordings.ai-deletion.settings': {
      if (params.enabled !== undefined && typeof params.enabled !== 'boolean' || params.enabled !== undefined && typeof params.timeZone !== 'string') {
        throw new ArkmePluginError('invalid-params', '录音删除设置参数无效', false, 400)
      }
      return await service.recordingDeletionSettings(stringParam(params, 'accountScope'),
        typeof params.timeZone === 'string' ? { timeZone: params.timeZone, ...(typeof params.enabled === 'boolean' ? { enabled: params.enabled } : {}) } : undefined,
        requestSignal)
    }
    case 'recordings.favorites': return await service.recordingFavorites(params as unknown as import('./recording-favorite-contract.js').RecordingFavoriteRequest, requestSignal)
    case 'recordings.workflow': return await service.recordingWorkflow(params, requestSignal)
    case 'recordings.import.preflight': return await service.recordingImportPreflight(
      stringListParam(params, 'fileNames'), requestSignal,
    )
    case 'recordings.import.tasks.fail': return await service.failRecordingImportTask(stringParam(params, 'taskId'), numberParam(params, 'expectedUserId', Number.NaN))
    case 'recordings.import.tasks.cancel': return await service.cancelRecordingImportTask(stringParam(params, 'taskId'), numberParam(params, 'expectedUserId', Number.NaN))
    case 'recordings.import.tasks.register': return await service.registerRecordingImportTasks(params.tasks, numberParam(params, 'expectedUserId', Number.NaN), requestSignal)
    case 'recordings.import.strategies.register': return await service.registerRecordingImportStrategies(
      params.tasks, numberParam(params, 'expectedUserId', Number.NaN), requestSignal,
    )
    case 'recordings.import.source-tags.register': return await service.registerRecordingImportSourceTags(
      params.tasks, numberParam(params, 'expectedUserId', Number.NaN), requestSignal,
    )
    case 'recordings.import.list': return await service.recordingImportList(requestSignal, params.limit === undefined ? undefined : {
      ...(params.includeLongRecordings === true ? { includeLongRecordings: true } : {}),
      toMillis: numberParam(params, 'toMillis', Number.NaN),
      limit: Math.trunc(numberParam(params, 'limit', 50)),
      offset: Math.trunc(numberParam(params, 'offset', 0)),
    })
    case 'recordings.import.history': return await service.recordingImportHistory({
      ...(params.includeLongRecordings === true ? { includeLongRecordings: true } : {}),
      toMillis: numberParam(params, 'toMillis', Number.NaN),
      limit: Math.trunc(numberParam(params, 'limit', 50)),
      offset: Math.trunc(numberParam(params, 'offset', 0)),
    }, requestSignal)
    case 'recordings.import.status': return await service.recordingImportStatus(stringParam(params, 'importRef').trim())
    case 'recordings.import.retry': return await service.retryRecordingImport(
      stringParam(params, 'importRef').trim(), Math.trunc(numberParam(params, 'expectedRevision', 0)), requestSignal,
    )
    case 'recordings.import.cancel': return await service.cancelRecordingImport(
      stringParam(params, 'importRef').trim(), Math.trunc(numberParam(params, 'expectedRevision', 0)),
    )
    case 'recordings.import.session.update-start': return await service.updateRecordingImportSessionStart(
      stringParam(params, 'sessionRef').trim(), Math.trunc(numberParam(params, 'startAtMillis', Number.NaN)), requestSignal,
      params.timeZone === undefined ? undefined : stringParam(params, 'timeZone'),
    )
    case 'recordings.import.session.update-ownership': return await service.updateRecordingImportSessionOwnership(
      stringParam(params, 'sessionRef').trim(), recordingImportOwnershipParam(params), requestSignal,
    )
    case 'recordings.import.transcription.retry': return await service.retryRecordingTranscription(stringParam(params, 'sessionRef').trim(), requestSignal)
    case 'recordings.import.session.delete': return await service.deleteRecordingImportSession(
      stringParam(params, 'sessionRef').trim(), requestSignal,
    )
    case 'recordings.playback.open': return await service.recordingPlayback(
      stringParam(params, 'itemRef').trim(), requestSignal,
    )
    case 'recordings.speaker.cached-options': return await service.cachedRecordingSpeakerOptions(requestSignal)
    case 'speaker-directory.summary': return await service.speakerDirectorySummary(params, requestSignal)
    case 'speaker-directory.list': return await service.speakerDirectoryList(params, requestSignal)
    case 'speaker-directory.seen': return await service.speakerDirectorySeen(params, requestSignal)
    case 'speaker-directory.open': return await service.speakerDirectoryOpen(params, requestSignal)
    case 'speaker-directory.group-members': return await service.speakerGroupMembers(params, requestSignal)
    case 'speaker-directory.group-action': return await service.speakerGroupAction(params, requestSignal)
    case 'speaker-directory.similar': return await service.speakerDirectorySimilar(params, requestSignal)
    case 'speaker-directory.correction-items': return await service.speakerDirectoryCorrectionItems(params, requestSignal)
    case 'speaker-directory.voice-samples': return await service.speakerDirectoryVoiceSamples(params, requestSignal)
    case 'speaker-directory.avatars': return await service.speakerDirectoryAvatars(params, requestSignal)
    case 'recordings.speaker.options': return await service.recordingSpeakerOptions(requestSignal)
    case 'recordings.speaker.presence': return await service.recordingSpeakerPresence(requestSignal)
    case 'recordings.speaker.members': return await service.recordingSpeakerMembers(
      stringParam(params, 'speakerRef').trim(), requestSignal, stringParam(params, 'expectedVersion').trim() || undefined,
    )
    case 'recordings.speaker.recommendation': return await service.recordingSpeakerRecommendation(
      stringParam(params, 'itemRef').trim(), requestSignal,
    )
    case 'recordings.speaker.evidence.query': return await service.recordingSpeakerEvidenceQuery(params as unknown as import('./recording-evidence-contract.js').RecordingEvidenceQuery, requestSignal)
    case 'recordings.speaker.correction.preview': return await service.previewRecordingSpeakerCorrection(params as unknown as import('./types.js').ArkmeRecordingSpeakerCorrectionInput, requestSignal)
    case 'recordings.speaker.evidence': {
      if ([params.itemRefs, params.referenceA, params.referenceB].some(list => !Array.isArray(list) || list.some(value => typeof value !== 'string'))) {
        throw new ArkmePluginError('invalid-params', '声纹对比参数无效', false)
      }
      if (params.crossDateSelection !== undefined && typeof params.crossDateSelection !== 'boolean') throw new ArkmePluginError('invalid-params', '比较范围无效', false)
      return await service.recordingSpeakerEvidence({ itemRefs: params.itemRefs as string[], referenceA: params.referenceA as string[], referenceB: params.referenceB as string[], ...(params.crossDateSelection === true ? { crossDateSelection: true } : {}) }, requestSignal)
    }
    case 'recordings.speaker.consistency': {
      if ([params.anchorRefs, params.itemRefs].some(list => !Array.isArray(list) || list.some(value => typeof value !== 'string'))) throw new ArkmePluginError('invalid-params', '一致性查询参数无效', false)
      return await service.recordingSpeakerConsistency({ anchorRefs: params.anchorRefs as string[], itemRefs: params.itemRefs as string[] }, requestSignal)
    }
    case 'recordings.speaker.correction.items': return await service.recordingSpeakerCorrectionItems({ dateStamp: numberParam(params, 'dateStamp', Number.NaN), atMillis: numberParam(params, 'atMillis', Number.NaN), transcriptSource: stringParam(params, 'transcriptSource') as 'system' | 'doubao' }, requestSignal)
    case 'recordings.speaker.correction.learning': return await service.recordingSpeakerLearning(stringParam(params, 'learningRef'), undefined, requestSignal)
    case 'recordings.speaker.correction.learning.retry': return await service.recordingSpeakerLearning(stringParam(params, 'learningRef'), stringParam(params, 'retryRef'), requestSignal)
    case 'recordings.speaker.correction.context': return await service.recordingSpeakerCorrectionContext(stringParam(params, 'itemRef').trim(), requestSignal)
    case 'recordings.speaker.correction.result': return await service.recordingSpeakerCorrectionResult({ itemRef: stringParam(params, 'itemRef').trim(), action: stringParam(params, 'action') as 'apply' | 'undo', idempotencyKey: stringParam(params, 'idempotencyKey') }, requestSignal)
    case 'recordings.speaker.correction.apply': {
      if (!Array.isArray(params.itemRefs) || !params.itemRefs.every(value => typeof value === 'string')
        || (params.crossDateSelection !== undefined && typeof params.crossDateSelection !== 'boolean')
        || (params.preserveAssignment !== undefined && typeof params.preserveAssignment !== 'boolean')
        || (params.rejectedCandidateItemRef !== undefined && typeof params.rejectedCandidateItemRef !== 'string')
        || typeof params.detach !== 'boolean' || (params.rejectCurrent !== undefined && typeof params.rejectCurrent !== 'boolean')
        || (params.soundSource !== undefined && !['unknown', 'in_person', 'playback'].includes(String(params.soundSource)))) {
        throw new ArkmePluginError('invalid-params', '纠错参数无效', false)
      }
      return await service.applyRecordingSpeakerCorrection({
        itemRef: stringParam(params, 'itemRef'), itemRefs: params.itemRefs as string[], detach: params.detach,
        ...(params.selections === undefined ? {} : { selections: params.selections as NonNullable<import('./types.js').ArkmeRecordingSpeakerCorrectionInput['selections']> }),
        ...(params.crossDateSelection === undefined ? {} : { crossDateSelection: params.crossDateSelection as boolean }),
        ...(params.preserveAssignment === undefined ? {} : { preserveAssignment: params.preserveAssignment as boolean }),
        ...(params.rejectedCandidateItemRef === undefined ? {} : { rejectedCandidateItemRef: params.rejectedCandidateItemRef as string }),
        ...(params.intentToken === undefined ? {} : { intentToken: params.intentToken as string }),
        ...(params.target === undefined ? {} : { target: params.target as NonNullable<import('./types.js').ArkmeRecordingSpeakerCorrectionInput['target']> }),
        expectedVersion: stringParam(params, 'expectedVersion'), idempotencyKey: stringParam(params, 'idempotencyKey'),
        ...(params.rejectCurrent === true ? { rejectCurrent: true } : {}),
        ...(params.soundSource === undefined ? {} : { soundSource: params.soundSource as 'unknown' | 'in_person' | 'playback' }),
        ...(params.rejectedSpeakerRef === undefined ? {} : { rejectedSpeakerRef: stringParam(params, 'rejectedSpeakerRef') }),
      }, requestSignal)
    }
    case 'recordings.speaker.correction.undo': return await service.undoRecordingSpeakerCorrection({
      itemRef: stringParam(params, 'itemRef'), undoRef: stringParam(params, 'undoRef'),
      expectedVersion: stringParam(params, 'expectedVersion'), idempotencyKey: stringParam(params, 'idempotencyKey'),
    }, requestSignal)
    case 'recordings.speaker.unassign-item': return await service.unassignRecordingSpeaker({
      itemRef: stringParam(params, 'itemRef').trim(),
      expectedCount: numberParam(params, 'expectedCount', 0),
      scope: recordingSpeakerScopeParam(params),
    }, requestSignal)
    case 'recordings.speaker.assign-item': return await service.assignRecordingSpeaker({
      ...(params?.explicitNewPerson === true ? { explicitNewPerson: true } : {}),
      itemRef: stringParam(params, 'itemRef').trim(),
      ...(stringParam(params, 'speakerRef').trim() === '' ? {} : { speakerRef: stringParam(params, 'speakerRef').trim() }),
      ...(stringParam(params, 'newSpeakerName').trim() === '' ? {} : { newSpeakerName: stringParam(params, 'newSpeakerName').trim() }),
      scope: recordingSpeakerScopeParam(params),
    }, requestSignal)
    case 'calendar.chat-statistics': return await service.calendarChatStatistics({
      ...(params?.background === true ? { background: true } : {}),
      sourceRef: stringParam(params, 'sourceRef'),
      timezone: stringParam(params, 'timezone'),
      timezoneOffsetMillis: numberParam(params, 'timezoneOffsetMillis', 0),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'calendar.buckets': return await service.calendarBuckets({
      ...(params?.background === true ? { background: true } : {}),
      startDate: stringParam(params, 'startDate'),
      ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      endDate: stringParam(params, 'endDate'),
      ...(stringParam(params, 'timezone') === '' ? {} : { timezone: stringParam(params, 'timezone') }),
    })
    case 'calendar.activity': {
      const source = params?.source
      const mode = params?.mode
      if (!['record', 'chat', 'call', 'audio', 'arko', 'bot'].includes(source as string)
        || !['buckets', 'details', 'coverage', 'transcripts'].includes(mode as string)) {
        throw new ArkmePluginError('calendar-activity-invalid', '我的一天数据源或读取模式无效', false, 400)
      }
      const body = params?.body
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new ArkmePluginError('calendar-activity-body-invalid', '我的一天请求参数无效', false, 400)
      }
      return await service.calendarBuckets({
        activity: {
          source: source as 'record' | 'chat' | 'call' | 'audio' | 'arko' | 'bot',
          mode: mode as 'buckets' | 'details' | 'coverage' | 'transcripts',
          body: body as Record<string, unknown>,
        },
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'calendar.day-recap': return await service.generateDayRecap(params, requestSignal)
    case 'calendar.day-review.reconcile': return await service.reconcileDayReview(params, requestSignal)
    case 'calendar.day-review.resume': return await service.resumeDayReview(params, requestSignal)
    case 'calendar.day-review.evidence': return await service.dayReviewEvidence({ ...parseDayReviewQuery(params), resultId: reviewText(params.resultId), sourceRef: reviewText(params.sourceRef, 4096) }, requestSignal)
    case 'chat.activity.read': return await service.conversationActivityRead(params, requestSignal)
    case 'chat.activity.participants': return await service.conversationActivityParticipants(params, requestSignal)
    case 'chat.activity.messages': return await service.conversationActivityMessages(params, requestSignal)
    case 'chat.activity.source': return await service.conversationActivitySource(params, requestSignal)
    case 'chat.word-frequency.state': return await service.conversationWordsState(params, requestSignal)
    case 'chat.word-frequency.create': return await service.conversationWordsCreate(params, requestSignal)
    case 'chat.word-frequency.participants': return await service.conversationWordsParticipants(params, requestSignal)
    case 'chat.word-frequency.messages': return await service.conversationWordsMessages(params, requestSignal)
    case 'chat.word-frequency.source': return await service.conversationWordsSource(params, requestSignal)
    case 'recordings.speech-statistics.state': return await service.recordingSpeechState(params, requestSignal)
    case 'recordings.speech-statistics.create': return await service.recordingSpeechCreate(params, requestSignal)
    case 'recordings.speech-statistics.occurrences': return await service.recordingSpeechOccurrences(params, requestSignal)
    case 'recordings.speech-statistics.source': return await service.recordingSpeechSource(params, requestSignal)
    case 'calendar.day-review.state': return await service.dayReviewState(params, requestSignal)
    case 'calendar.day-review.month-status': return await service.dayReviewMonthStatus(params, requestSignal)
    case 'calendar.day-review.create': return await service.createDayReview(params, requestSignal)
    case 'calendar.day-review.result': return await service.dayReviewResult(params, requestSignal)
    case 'calendar.day-review.source': return await service.dayReviewSource(params, requestSignal)
    case 'calendar.day-review.models': return await service.dayReviewModels(params, requestSignal)
    case 'calendar.day-review.prompts': return await service.dayReviewPrompts(params, requestSignal)
    case 'calendar.record-location': return await service.calendarRecordLocation(stringParam(params, 'locationRef'), requestSignal)
    case 'calendar.records': {
      const cursor = cursorParam(params)
      if (params?.cursor !== undefined && (cursor === undefined || !Number.isSafeInteger(cursor.sendAtMillis))) {
        throw new ArkmePluginError('calendar-cursor-invalid', '日历分页游标必须同时包含时间和记录 ID', false, 400)
      }
      return await service.calendarRecords({
        bucketDate: stringParam(params, 'bucketDate'),
        ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        limit: numberParam(params, 'limit', 20),
        ...(params?.oldestFirst === undefined ? {} : { oldestFirst: booleanParam(params, 'oldestFirst') }),
        ...(stringParam(params, 'timezone') === '' ? {} : { timezone: stringParam(params, 'timezone') }),
        ...(cursor === undefined ? {} : { cursor }),
      })
    }
    case 'search.conversations': return await service.searchConversationNames({
      query: stringParam(params, 'query'),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'search.records': return await service.searchRemote({
      query: stringParam(params, 'query'),
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...searchScopeParam(params),
      ...(stringParam(params, 'sourceUid') === '' ? {} : { sourceUid: stringParam(params, 'sourceUid') }),
      ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'images.list': return await service.searchImages({
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
    })
    case 'search.locations': return await service.searchLocations(params as unknown as import('./location-search.js').LocationQuery, requestSignal)
    case 'search.conversation-locations': return await service.searchConversationLocations({ sourceRef: stringParam(params, 'sourceRef'),
      ...(params?.cursor !== undefined ? { cursor: stringParam(params, 'cursor') } : {}) }, requestSignal)
    case 'articles.list': return await service.searchScene({ scene: 'long_article', articleScope: (typeof params.scope === 'string' ? params.scope : 'recent') as import('./types.js').ArkmeLongArticleBrowseScope, limit: typeof params.limit === 'number' ? params.limit : 30, ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
    case 'search.scene': {
      const scene = stringParam(params, 'scene') as ArkmeSearchSceneKind
      const limit = numberParam(params, 'limit', 20)
      const cursor = stringParam(params, 'cursor')
      return await service.searchScene({ scene, limit, ...(cursor === '' ? {} : { cursor }),
        ...(params?.articleScope === undefined ? {} : { articleScope: stringParam(params, 'articleScope') as import('./types.js').ArkmeLongArticleBrowseScope }),
        ...searchScopeParam(params),
        ...(stringParam(params, 'sourceUid') === '' ? {} : { sourceUid: stringParam(params, 'sourceUid') }),
        ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'search.recordings': return await service.searchRecordings({
      query: stringParam(params, 'query'),
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
    })
    case 'search.history': return await service.searchHistory(numberParam(params, 'limit', 10))
    case 'search.history.create': return await service.createSearchHistory(stringParam(params, 'query'))
    case 'ai-video.list': return await service.aiVideoList({
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(stringListParam(params, 'statuses').length === 0
        ? {}
        : { statuses: stringListParam(params, 'statuses') as ArkmeAiVideoJobStatus[] }),
    })
    case 'official-notifications.list': return service.listOfficialNotifications(stringParam(params, 'cursor'), requestSignal)
    case 'official-notifications.summary': return service.officialNotificationSummary(requestSignal)
    case 'official-notifications.detail': return service.officialNotificationDetail(stringParam(params, 'id'), requestSignal)
    case 'official-notifications.read': return service.readOfficialNotifications({ accountKey: stringParam(params, 'accountKey'), ...(params?.all === true ? { all: true } : { ids: stringListParam(params, 'ids') }) }, requestSignal)
    case 'miniapps.notifications.list': {
      const extensionId = stringParam(params, 'extensionId').trim()
      const cursor = stringParam(params, 'cursor').trim()
      const rawLimit = numberParam(params, 'limit', 30)
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 30
      return service.listMiniAppNotifications({
        ...(extensionId ? { extensionId } : {}),
        ...(cursor ? { cursor } : {}),
        limit,
      }, requestSignal)
    }
    case 'miniapps.notifications.summary': return service.miniAppNotificationSummary(requestSignal)
    case 'miniapps.notifications.mark-read': return service.markMiniAppNotificationsRead({
      accountKey: stringParam(params, 'accountKey'),
      ...(params?.all === true ? { all: true } : { notificationUids: stringListParam(params, 'notificationUids') }),
    }, requestSignal)
    case 'miniapps.notifications.rules.list': {
      const extensionId = stringParam(params, 'extensionId').trim()
      const installationId = stringParam(params, 'installationId').trim()
      return service.listMiniAppNotificationRules({
        extensionId,
        ...(installationId ? { installationId } : {}),
      }, requestSignal)
    }
    case 'miniapps.notifications.rules.toggle': return service.toggleMiniAppNotificationRule({
      accountKey: stringParam(params, 'accountKey'),
      extensionId: stringParam(params, 'extensionId').trim(),
      installationId: stringParam(params, 'installationId').trim(),
      ruleKey: stringParam(params, 'ruleKey').trim(),
      enabled: params?.enabled === true,
    }, requestSignal)
    case 'miniapps.notifications.rules.delete': {
      const installationId = stringParam(params, 'installationId').trim()
      return service.deleteMiniAppNotificationRule({
        accountKey: stringParam(params, 'accountKey'),
        extensionId: stringParam(params, 'extensionId').trim(),
        ...(installationId ? { installationId } : {}),
        ruleKey: stringParam(params, 'ruleKey').trim(),
      }, requestSignal)
    }
    case 'ai-letter.list': return await service.listAiLetters({
      periodType: numberParam(params, 'periodType', 0),
      cursorStartAt: numberParam(params, 'cursorStartAt', 0),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'ai-letter.unread': return await service.aiLetterUnread(requestSignal)
    case 'ai-letter.mark-read': {
      const letterIds = [...new Set(stringListParam(params, 'letterIds').map(value => value.trim()).filter(value => value !== ''))].slice(0, 50)
      return await service.markAiLettersRead(letterIds, requestSignal)
    }
    case 'files.assets': return await service.queryFileAssets(stringListParam(params, 'fileAssetUids'), requestSignal)
    case 'arko.pending.read': return await service.arkoPendingTurns(optionalPositiveIntegerParam(params,'expectedUserId'))
    case 'arko.pending.prepare': await service.arkoPrepareTurn(params.turn as import('./arko-turn-contract.js').ArkmeArkoPendingTurn); return {saved:true}
    case 'arko.pending.acknowledge': await service.arkoAcknowledgeTurn(stringParam(params,'clientTurnUid'),optionalPositiveIntegerParam(params,'expectedUserId'));return {saved:true}
    case 'arko.profile': return await service.arkoProfile()
    case 'arko.profile.thinking-mode': {
      const rawMode = stringParam(params, 'thinkingMode').trim().toLowerCase()
      if (rawMode !== 'auto' && rawMode !== 'fast' && rawMode !== 'deep') {
        throw new ArkmePluginError('arko-thinking-mode-invalid', '思考模式参数无效', false, 400)
      }
      return await service.arkoUpdateThinkingMode(rawMode, requestSignal)
    }
    case 'arko.local-mark.capabilities': return await service.arkoLocalMarkCapabilities(stringParam(params, 'sourceRef'), requestSignal)
    case 'arko.local-mark.list': return await service.arkoLocalMarks(stringParam(params, 'sourceRef'), stringListParam(params, 'markRefs'), requestSignal)
    case 'arko.local-mark.change': return await service.changeArkoLocalMark(stringParam(params, 'sourceRef'), stringParam(params, 'markRef'), params.change as import('./message-annotations.js').MessageUnderlineChange, requestSignal)
    case 'arko.session': return await service.arkoEnsureSession()
    case 'arko.new-session': return await service.arkoCreateSession(requestSignal, params.thread === true ? { thread: true } : undefined)
    case 'arko.conversations.list': return await service.arkoConversationsList(
      numberParam(params, 'offset', 0),
      numberParam(params, 'limit', 30),
      requestSignal,
    )
    case 'arko.conversations.rename': return await service.arkoConversationRename(
      numberParam(params, 'sessionId', 0),
      stringParam(params, 'title'),
      requestSignal,
    )
    case 'arko.conversations.delete': return await service.arkoConversationDelete(
      numberParam(params, 'sessionId', 0),
      requestSignal,
    )
    case 'arko.conversations.presence': return await service.arkoConversationPresence(
      numberParam(params, 'sessionId', 0),
      params.viewing === true,
      requestSignal,
    )
    case 'arko.conversations.mark-read': {
      const ids = Array.isArray(params.sessionIds)
        ? params.sessionIds.filter((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
        : []
      return await service.arkoConversationsMarkRead(ids, requestSignal)
    }
    case 'arko.client-action.submit': return await service.arkoSubmitClientAction({
      sessionId: numberParam(params, 'sessionId', 0),
      assistantMsgId: numberParam(params, 'assistantMsgId', 0),
      runUid: stringParam(params, 'runUid'),
      actionUid: stringParam(params, 'actionUid'),
      ...(typeof params.resultUid === 'string' && params.resultUid.trim() !== '' ? { resultUid: params.resultUid.trim() } : {}),
      toolCallId: stringParam(params, 'toolCallId'),
      toolName: stringParam(params, 'toolName'),
      clientActionKind: stringParam(params, 'clientActionKind'),
      clientResult: (params.clientResult && typeof params.clientResult === 'object' ? params.clientResult : {}) as Record<string, unknown>,
    }, requestSignal)
    case 'appearance.theme.share.create': return await service.createAppearanceThemeShare(
      (params.theme && typeof params.theme === 'object' ? params.theme : {}) as Record<string, unknown>,
      params.cardLayout && typeof params.cardLayout === 'object' ? (params.cardLayout as Record<string, unknown>) : undefined,
      requestSignal,
    )
    case 'appearance.theme.share.resolve': return await service.resolveAppearanceThemeShare(
      stringParam(params, 'sid'),
      requestSignal,
    )
    case 'appearance.theme.market.query': return await service.queryAppearanceThemeMarket({
      ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
      ...(typeof params.beforeAt === 'number' ? { beforeAt: params.beforeAt } : {}),
      ...(typeof params.afterUid === 'string' ? { afterUid: params.afterUid } : {}),
      ...(typeof params.userId === 'number' ? { userId: params.userId } : {}),
    }, requestSignal)
    case 'appearance.theme.market.publish': return await service.publishAppearanceThemeMarket({
      shareSid: stringParam(params, 'shareSid'),
      name: stringParam(params, 'name'),
      theme: (params.theme && typeof params.theme === 'object' ? params.theme : {}) as Record<string, unknown>,
      cardLayout: params.cardLayout && typeof params.cardLayout === 'object' ? (params.cardLayout as Record<string, unknown>) : null,
      ...(typeof params.caption === 'string' ? { caption: params.caption } : {}),
    }, requestSignal)
    case 'appearance.theme.market.unpublish': return await service.unpublishAppearanceThemeMarket(
      stringParam(params, 'recordUid'),
      requestSignal,
    )
    case 'music-works.public.list': return await service.listPublicMusicWorks({
      ...(params.sort === 'latest' || params.sort === 'recommend' || params.sort === 'hot' ? { sort: params.sort } : {}),
      ...(typeof params.query === 'string' ? { query: params.query } : {}),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
    }, requestSignal)
    case 'music-works.mine.list': return await service.listMyMusicWorks({
      ...(params.visibility === 'all' || params.visibility === 'public' || params.visibility === 'private' ? { visibility: params.visibility } : {}),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
    }, requestSignal)
    case 'music-works.detail': return await service.getMusicWorkDetail(
      stringParam(params, 'work_id') || stringParam(params, 'workId'),
      requestSignal,
    )
    case 'music-works.publish': return await service.publishMusicWork({
      work_id: stringParam(params, 'work_id') || stringParam(params, 'workId'),
      ...(typeof params.title === 'string' ? { title: params.title } : {}),
      ...(typeof params.description === 'string' ? { description: params.description } : {}),
      ...(typeof params.cover_url === 'string' ? { cover_url: params.cover_url } : {}),
      ...(typeof params.cover_style === 'string' ? { cover_style: params.cover_style } : {}),
      ...(Array.isArray(params.style_tags) ? { style_tags: params.style_tags.filter((v): v is string => typeof v === 'string') } : {}),
      ...(params.publisher_type === 'person' || params.publisher_type === 'team' ? { publisher_type: params.publisher_type } : {}),
      ...(typeof params.team_id === 'number' ? { team_id: params.team_id } : {}),
    }, requestSignal)
    case 'music-works.unpublish': return await service.unpublishMusicWork(
      stringParam(params, 'work_id') || stringParam(params, 'workId'),
      requestSignal,
    )
    case 'arko.models': return await service.arkoModelCatalog()
    case 'arko.model.activate': return await service.arkoActivateModel(stringParam(params, 'routeKey'))
    case 'arko.lifecycle.query': return await service.arkoLifecycle(stringListParam(params, 'messageRefs'), requestSignal)
    case 'arko.lifecycle.change': return await service.arkoChangeLifecycle(params as unknown as import('./arko-lifecycle-contract.js').ArkmeArkoLifecycleCommand, requestSignal)
    case 'arko.deleted': return await service.arkoRecentlyDeleted(stringParam(params, 'cursor') || undefined, requestSignal)
    case 'arko.interactions': return service.arkoInteractions(params as import('./arko-timeline-contract.js').ArkmeArkoInteractionQuery, requestSignal)
    case 'arko.interaction.open': return service.arkoInteractionOpen(stringParam(params, 'interactionRef'), requestSignal)
    case 'arko.timeline.cache': return (await service.arkoTimelineCache(stringParam(params, 'accountScope'), params?.value as import('./arko-timeline-contract.js').ArkmeArkoTimelineCache | undefined)) ?? null
    case 'arko.messages': return await service.arkoMessages(arkoHistoryQueryParams(params), requestSignal)
    case 'arko.search': return await service.arkoSearch({ ...arkoHistoryQueryParams(params), keyword: stringParam(params, 'keyword') }, requestSignal)
    case 'arko.context': return await service.arkoContext({
      messageRef: stringParam(params, 'messageRef'),
      before: numberParam(params, 'before', 20),
      after: numberParam(params, 'after', 20),
      ...(params.lane === 'main' || params.lane === 'session' ? { lane: params.lane } : {}),
    }, requestSignal)
    case 'arko.export': return await service.arkoExport(requestSignal)
    case 'arko.history': {
      const limit = numberParam(params, 'limit', 50)
      const offset = numberParam(params, 'offset', 0)
      const sessionId = optionalPositiveIntegerParam(params, 'sessionId')
      return sessionId === undefined
        ? await service.arkoHistoryPage(limit, offset, requestSignal)
        : await service.arkoHistoryPage(limit, offset, requestSignal, sessionId)
    }
    case 'arko.ask': {
      if (params.imageFileRefs !== undefined && (!Array.isArray(params.imageFileRefs)
        || params.imageFileRefs.some(ref => typeof ref !== 'string'))) {
        throw new ArkmePluginError('arko-image-invalid', '图片附件参数无效', false)
      }
      if (params.inputFileRef !== undefined && typeof params.inputFileRef !== 'string') {
        throw new ArkmePluginError('arko-file-invalid', '文件附件参数无效', false)
      }
      const imageFileRefs = stringListParam(params, 'imageFileRefs')
      const inputFileRef = stringParam(params, 'inputFileRef').trim()
      const expectedUserId = optionalPositiveIntegerParam(params, 'expectedUserId')
      const sessionId = optionalPositiveIntegerParam(params, 'sessionId')
      const clientTurnUid = stringParam(params, 'clientTurnUid')
      const replyToAssistantMsgId = optionalPositiveIntegerParam(params, 'replyToAssistantMsgId')
      const replyToRunUid = stringParam(params, 'replyToRunUid')
      const modelRouteKey = stringParam(params, 'modelRouteKey')
      const rawThinkingMode = stringParam(params, 'thinkingMode').trim().toLowerCase()
      const thinkingMode = rawThinkingMode === 'auto' || rawThinkingMode === 'fast' || rawThinkingMode === 'deep'
        ? rawThinkingMode
        : undefined
      const rawExecutionMode = stringParam(params, 'executionMode').trim().toLowerCase()
      const executionMode = rawExecutionMode === 'auto'
        || rawExecutionMode === 'cloud'
        || rawExecutionMode === 'local'
        || rawExecutionMode === 'cloud_workspace'
        ? rawExecutionMode
        : undefined
      const selfRuntimeRef = stringParam(params, 'selfRuntimeRef').trim()
      const rawLocalEngineState = stringParam(params, 'localEngineState').trim().toLowerCase()
      const normalizedLocalEngineState = rawLocalEngineState === 'not-installed' ? 'not_installed' : rawLocalEngineState
      const localEngineState = (
        normalizedLocalEngineState === 'ready'
        || normalizedLocalEngineState === 'idle'
        || normalizedLocalEngineState === 'starting'
        || normalizedLocalEngineState === 'not_installed'
        || normalizedLocalEngineState === 'downloading'
        || normalizedLocalEngineState === 'installing'
        || normalizedLocalEngineState === 'failed'
      ) ? normalizedLocalEngineState : undefined
      const executionModesSupported = params.executionModesSupported === true
      const companionScreenContext = params.companionScreenContext && typeof params.companionScreenContext === 'object' && !Array.isArray(params.companionScreenContext)
        ? params.companionScreenContext as Record<string, unknown>
        : undefined
      return await service.arkoAsk(stringParam(params, 'text'), {
        waitMillis: arkoWaitMillisParam(params),
        ...(imageFileRefs.length === 0 ? {} : { imageFileRefs }),
        ...(inputFileRef === '' ? {} : { inputFileRef }),
        ...(expectedUserId === undefined ? {} : { expectedUserId }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(clientTurnUid === '' ? {} : { clientTurnUid }),
        ...(modelRouteKey === '' ? {} : { modelRouteKey }),
        ...(thinkingMode === undefined ? {} : { thinkingMode }),
        ...(executionMode === undefined ? {} : { executionMode }),
        ...(selfRuntimeRef === '' ? {} : { selfRuntimeRef }),
        ...(localEngineState === undefined ? {} : { localEngineState }),
        ...(executionModesSupported ? { executionModesSupported: true } : {}),
        ...(replyToRunUid === '' ? {} : { replyToRunUid }),
        ...(replyToAssistantMsgId === undefined ? {} : { replyToAssistantMsgId }),
        ...(companionScreenContext === undefined ? {} : { companionScreenContext }),
      })
    }
    case 'arko.companion.eligibility': {
      const rawDomain = stringParam(params, 'domain')
      return await service.arkoCompanionEligibility(rawDomain === 'web' ? 'web' : 'desktop', requestSignal)
    }
    case 'arko.task.session': {
      const action = stringParam(params, 'action').trim()
      const allowedActions = [
        'meta', 'startByCode', 'detail', 'message', 'consent', 'privacyIsolate',
        'defer', 'confirmPrepare', 'confirmSubmit', 'myList', 'mySubmission',
      ] as const
      if (!(allowedActions as readonly string[]).includes(action)) {
        throw new ArkmePluginError('invalid-task-action', '不支持的任务会话动作', false, 400)
      }
      const shareCode = stringParam(params, 'shareCode').trim()
      const instanceUid = stringParam(params, 'instanceUid').trim()
      const submissionUid = stringParam(params, 'submissionUid').trim()
      const objectiveId = stringParam(params, 'objectiveId').trim()
      const expectedVersion = optionalNumberParam(params, 'expectedVersion')
      const expectedUserId = optionalNumberParam(params, 'expectedUserId')
      const rawRespMode = stringParam(params, 'respondentMode').trim()
      const respondentMode = rawRespMode === 'host_isolated' ? 'host_isolated' : rawRespMode === 'host_user' ? 'host_user' : undefined
      const text = typeof params.text === 'string' ? params.text : undefined
      const confirmHash = stringParam(params, 'confirmHash').trim()
      const tab = stringParam(params, 'tab').trim()
      const beforeCreatedAt = optionalNumberParam(params, 'beforeCreatedAt')
      const beforeInstanceUid = stringParam(params, 'beforeInstanceUid').trim()
      const rawLimit = optionalNumberParam(params, 'limit')
      const limit = rawLimit !== undefined && Number.isFinite(rawLimit)
        ? Math.min(50, Math.max(1, Math.trunc(rawLimit)))
        : undefined
      const rawWaitMillis = optionalNumberParam(params, 'waitMillis')
      const waitMillis = rawWaitMillis !== undefined && Number.isSafeInteger(Math.trunc(rawWaitMillis))
        ? Math.min(55_000, Math.max(1_000, Math.trunc(rawWaitMillis)))
        : undefined
      return await service.arkoTaskSession({
        action: action as (typeof allowedActions)[number],
        ...(shareCode ? { shareCode } : {}),
        ...(instanceUid ? { instanceUid } : {}),
        ...(submissionUid ? { submissionUid } : {}),
        ...(objectiveId ? { objectiveId } : {}),
        ...(typeof params.committed === 'boolean' ? { committed: params.committed } : {}),
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        ...(respondentMode ? { respondentMode } : {}),
        ...(params.forceRestart === true ? { forceRestart: true } : {}),
        ...(typeof params.includeMessages === 'boolean' ? { includeMessages: params.includeMessages } : {}),
        ...(typeof params.isolate === 'boolean' ? { isolate: params.isolate } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(confirmHash ? { confirmHash } : {}),
        ...(typeof params.saveToMemory === 'boolean' ? { saveToMemory: params.saveToMemory } : {}),
        ...(tab ? { tab } : {}),
        ...(beforeCreatedAt !== undefined ? { beforeCreatedAt } : {}),
        ...(beforeInstanceUid ? { beforeInstanceUid } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(waitMillis !== undefined ? { waitMillis } : {}),
      }, requestSignal)
    }
    case 'arko.run.status': return await service.arkoRunStatus(
      numberParam(params, 'sessionId', 0),
      stringParam(params, 'runUid'),
    )
    case 'arko.cancel': return await service.arkoCancel(
      numberParam(params, 'sessionId', 0),
      numberParam(params, 'assistantMsgId', 0),
      stringParam(params, 'runUid'),
    )
    case 'self-roles.list': return await service.listSelfRoles(numberParam(params, 'expectedUserId', 0))
    case 'self-roles.create': return await service.createSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'name'),
      params.avatarRef === undefined ? undefined : stringParam(params, 'avatarRef'),
    )
    case 'self-roles.update': return await service.updateSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'roleId'), params.name === undefined ? undefined : stringParam(params, 'name'),
      params.avatarRef === undefined ? undefined : stringParam(params, 'avatarRef'),
    )
    case 'self-roles.delete': return await service.deleteSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'roleId'),
    )
    case 'self-roles.bind': return await service.bindSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'sourceRef'),
      stringParam(params, 'recordUid'), stringParam(params, 'roleId'),
    )
    case 'self-roles.unbind': return await service.unbindSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'recordUid'), stringParam(params, 'roleId'),
    )
    case 'self-roles.rebind': return await service.rebindSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'recordUid'), stringParam(params, 'newRecordUid'),
    )
    case 'records.cache': return await service.cachedSnapshot()
    case 'records.refresh': return await service.refreshSnapshot()
    case 'records.search': {
      const beforeMillis = numberParam(params, 'beforeMillis', 0)
      return await service.searchRecords({
        query: stringParam(params, 'query'),
        limit: numberParam(params, 'limit', 10),
        ...(beforeMillis > 0 ? { beforeMillis } : {}),
        syncAll: booleanParam(params, 'syncAll'),
      })
    }
    case 'records.summary': return await service.summary()
    case 'records.list': return await service.list(numberParam(params, 'limit', 30), cursorParam(params))
    case 'records.tags.list': return await service.listRecordTags({
      limit: numberParam(params, 'limit', 100),
      ...(typeof params?.query === 'string' ? { query: params.query } : {}),
      ...(typeof params?.cursor === 'string' ? { cursor: params.cursor } : {}),
    }, requestSignal)
    case 'records.tags.query': {
      const cursorSendAt = numberParam(params, 'cursorSendAt', 0)
      const cursorRecordUid = stringParam(params, 'cursorRecordUid').trim()
      return await service.searchTagRecords({
        normalizedTag: stringParam(params, 'normalizedTag'),
        limit: numberParam(params, 'limit', 50),
        ...(cursorSendAt <= 0 ? {} : { cursorSendAt }),
        ...(cursorRecordUid === '' ? {} : { cursorRecordUid }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'records.create': {
      const textFormat = optionalTextFormatParam(params)
      return textFormat === undefined
        ? await service.createText(stringParam(params, 'recordUid'), stringParam(params, 'textContent'))
        : await service.createText(stringParam(params, 'recordUid'), stringParam(params, 'textContent'), { textFormat })
    }
    case 'records.import-manifest.capabilities': {
      return service.recordManifestImportCapabilities() ?? null
    }
    case 'records.import-manifest.prepare': {
      const importBatchId = stringParam(params, 'importBatchId')
      const manifestJsonl = typeof params.manifestJsonl === 'string' ? params.manifestJsonl : undefined
      const items = Array.isArray(params.items) ? params.items as RecordManifestImportItemInput[] : undefined
      const manifestLabel = typeof params.manifestLabel === 'string' ? params.manifestLabel : undefined
      const defaultTargetSourceRef = typeof params.defaultTargetSourceRef === 'string' ? params.defaultTargetSourceRef : undefined
      const expectedAccountScope = typeof params.expectedAccountScope === 'string' ? params.expectedAccountScope : undefined
      return await service.prepareRecordManifestImportText({
        importBatchId,
        ...(manifestJsonl === undefined ? {} : { manifestJsonl }),
        ...(items === undefined ? {} : { items }),
        ...(manifestLabel === undefined ? {} : { manifestLabel }),
        ...(defaultTargetSourceRef === undefined ? {} : { defaultTargetSourceRef }),
        ...(expectedAccountScope === undefined ? {} : { expectedAccountScope }),
      }, requestSignal)
    }
    case 'records.import-manifest.run': {
      if (params.confirmed !== true) {
        throw new ArkmePluginError('confirmation-required', '批量导入需要显式确认（confirmed=true）', false, 400)
      }
      const planRef = stringParam(params, 'planRef')
      const expectedAccountScope = stringParam(params, 'expectedAccountScope')
      const state = await service.providerState()
      const currentScope = state.userId === undefined ? '' : `${state.environment}:${String(state.userId)}`
      if (state.authStatus !== 'authenticated' || state.userId === undefined || currentScope !== expectedAccountScope) {
        throw new ArkmePluginError('record-manifest-account-mismatch', '账号作用域与当前登录账号不一致，请重新预检', false, 409)
      }
      return await service.runPreparedRecordManifestImport({
        planRef,
        expectedUserId: state.userId,
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'records.import-manifest.status': {
      return await service.recordManifestImportStatus(stringParam(params, 'importBatchId'), requestSignal)
    }
    case 'records.import-manifest.cancel': {
      return await service.cancelRecordManifestImport(stringParam(params, 'importBatchId'), requestSignal)
    }
    case 'records.import-manifest.discard': {
      const planRef = stringParam(params, 'planRef')
      const expectedAccountScope = stringParam(params, 'expectedAccountScope')
      const state = await service.providerState()
      const currentScope = state.userId === undefined ? '' : `${state.environment}:${String(state.userId)}`
      if (state.authStatus !== 'authenticated' || state.userId === undefined || currentScope !== expectedAccountScope) {
        throw new ArkmePluginError('record-manifest-account-mismatch', '账号作用域与当前登录账号不一致', false, 409)
      }
      return { discarded: await service.discardRecordManifestImportPlan(state.userId, planRef) }
    }
    case 'records.outbox': return await service.pendingWrites()
    case 'records.retry': return await service.retryPending(stringParam(params, 'recordUid'))
    case 'user.profile': return await service.cachedProfile()
    case 'user.profile.refresh': return await service.refreshProfile()
    case 'user.profile.update': {
      const field = stringParam(params, 'field')
      if (field !== 'nickname' && field !== 'avatar') throw new ArkmePluginError('profile-field-invalid', '资料字段无效', false)
      return await service.updateProfile({ field, value: stringParam(params, 'value'), expectedAccountScope: stringParam(params, 'expectedAccountScope') }, requestSignal)
    }
    case 'account.invitation.get': return await service.invitationRewards(stringParam(params, 'expectedAccountScope'), requestSignal)
    case 'settings.background-sound.get': return await service.backgroundSoundPreference(requestSignal)
    case 'settings.background-sound.update': return await service.updateBackgroundSoundPreference(
      backgroundSoundPreferenceEnabledParam(params),
      requestSignal,
      backgroundSoundExpectedUserIdParam(params),
    )
    case 'wechat.query': {
      const op = stringParam(params, 'op')
      const cursor = params.cursor === undefined ? undefined : stringParam(params, 'cursor')
      const limit = params.limit === undefined ? undefined : numberParam(params, 'limit', Number.NaN)
      if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
        throw new ArkmePluginError('invalid-params', '分页条数参数无效', false, 400)
      }
      switch (op) {
        case 'conversations': {
          if (params.includeBound !== undefined && typeof params.includeBound !== 'boolean') {
            throw new ArkmePluginError('invalid-params', 'includeBound 参数无效', false, 400)
          }
          return await service.wechatQuery({
            op: 'conversations',
            ...(limit === undefined ? {} : { limit }),
            ...(cursor === undefined ? {} : { cursor }),
            ...(params.includeBound === undefined ? {} : { includeBound: params.includeBound }),
          }, requestSignal)
        }
        case 'messages': {
          const messageType = params.messageType === undefined ? undefined : stringParam(params, 'messageType')
          const callType = params.callType === undefined ? undefined : stringParam(params, 'callType')
          const allowedMessageTypes = new Set(['all', 'image', 'voice', 'video', 'emoji', 'location', 'location_share', 'call', 'chat_record', 'reply'])
          const allowedCallTypes = new Set(['all', 'audio', 'video'])
          if (messageType !== undefined && !allowedMessageTypes.has(messageType)) {
            throw new ArkmePluginError('invalid-params', '消息类型筛选参数无效', false, 400)
          }
          if (callType !== undefined && !allowedCallTypes.has(callType)) {
            throw new ArkmePluginError('invalid-params', '通话类型筛选参数无效', false, 400)
          }
          return await service.wechatQuery({
            op: 'messages',
            conversationRef: stringParam(params, 'conversationRef'),
            ...(limit === undefined ? {} : { limit }),
            ...(cursor === undefined ? {} : { cursor }),
            ...(messageType === undefined ? {} : { messageType: messageType as import('./types.js').ArkmeWechatMessageFilter }),
            ...(callType === undefined ? {} : { callType: callType as import('./types.js').ArkmeWechatCallFilter }),
          }, requestSignal)
        }
        case 'detail':
          return await service.wechatQuery({
            op: 'detail',
            conversationRef: stringParam(params, 'conversationRef'),
          }, requestSignal)
        case 'groupMembers':
          return await service.wechatQuery({
            op: 'groupMembers',
            conversationRef: stringParam(params, 'conversationRef'),
            ...(limit === undefined ? {} : { limit }),
            ...(cursor === undefined ? {} : { cursor }),
          }, requestSignal)
        case 'phones':
          return await service.wechatQuery({
            op: 'phones',
            ...(limit === undefined ? {} : { limit }),
            ...(cursor === undefined ? {} : { cursor }),
          }, requestSignal)
        case 'commonGroups':
          return await service.wechatQuery({
            op: 'commonGroups',
            ...(limit === undefined ? {} : { limit }),
            ...(cursor === undefined ? {} : { cursor }),
          }, requestSignal)
        case 'conversationPhones':
          return await service.wechatQuery({
            op: 'conversationPhones',
            conversationRef: stringParam(params, 'conversationRef'),
          }, requestSignal)
        case 'conversationCommonGroups':
          return await service.wechatQuery({
            op: 'conversationCommonGroups',
            conversationRef: stringParam(params, 'conversationRef'),
          }, requestSignal)
        case 'openBoundChat':
          return await service.wechatQuery({
            op: 'openBoundChat',
            conversationRef: stringParam(params, 'conversationRef'),
          }, requestSignal)
        default:
          throw new ArkmePluginError('invalid-params', '不支持的微信导入查询操作', false, 400)
      }
    }
    case 'user.arkme-id.check': return await service.checkArkmeIdAvailability(stringParam(params, 'arkmeId'))
    case 'user.arkme-id.set': return await service.setArkmeIdOnce(stringParam(params, 'arkmeId'))
    case 'image.read': {
      const thumbnail = params.thumbnail === true
      const image = params.cacheOnly === true
        ? await service.readImage(stringParam(params, 'imageRef'), { cacheOnly: true, ...(thumbnail ? { thumbnail: true } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
        : await service.readImage(stringParam(params, 'imageRef'), { ...(params.refresh === true ? { refresh: true } : {}), ...(thumbnail ? { thumbnail: true } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
      return {
        mediaType: image.mediaType,
        bytes: image.bytes,
        dataBase64: Buffer.from(image.data).toString('base64'),
      }
    }
    case 'image.cache.batch': {
      if (!Array.isArray(params.imageRefs)) {
        throw new ArkmePluginError('image-batch-invalid', '批量读取本地头像参数无效', false, 400)
      }
      const imageRefs = params.imageRefs.map(item => typeof item === 'string' ? item : '')
      const thumbnail = params.thumbnail === true
      const rawMaxBytes = typeof params.maxBytes === 'number' && Number.isFinite(params.maxBytes) && params.maxBytes > 0
        ? Math.trunc(params.maxBytes)
        : undefined
      const images = await service.readCachedImages(imageRefs, {
        ...(thumbnail ? { thumbnail: true } : {}),
        ...(rawMaxBytes === undefined ? {} : { maxBytes: rawMaxBytes }),
        ...(requestSignal ? { signal: requestSignal } : {}),
      })
      return images.map(image => image === null ? null : {
        mediaType: image.mediaType,
        bytes: image.bytes,
        dataBase64: Buffer.from(image.data).toString('base64'),
      })
    }
    case 'arrangements.occurrences.events':
    case 'arrangements.occurrences.reviews.summary':
    case 'arrangements.occurrences.reviews.list':
    case 'arrangements.occurrences.reviews.decide':
    case 'arrangements.occurrences.history.preview':
    case 'arrangements.occurrences.history.apply': {
      const action = ARRANGEMENT_OCCURRENCE_ACTIONS[operation]
      const decision = params.action
      if (decision !== undefined && decision !== 'merge' && decision !== 'create' && decision !== 'ignore') {
        throw new ArkmePluginError('invalid-params', '确认操作无效', false, 400)
      }
      return service.arrangementOccurrenceRequest(action, stringParam(params, 'expectedAccountScope'), {
        ...(typeof params.arrangementRef === 'string' ? { arrangementRef: params.arrangementRef } : {}),
        ...(typeof params.reviewId === 'string' ? { reviewId: params.reviewId } : {}),
        ...(decision === undefined ? {} : { action: decision }),
        ...(typeof params.targetRef === 'string' ? { targetRef: params.targetRef } : {}),
        ...(typeof params.targetVersion === 'number' ? { targetVersion: params.targetVersion } : {}),
        ...(Array.isArray(params.selectedRefs) ? { selectedRefs: stringListParam(params, 'selectedRefs') } : {}),
        ...(typeof params.expectedRouteKey === 'string' ? { expectedRouteKey: params.expectedRouteKey } : {}),
      }, requestSignal)
    }
    case 'arrangements.recognition.settings.get':
    case 'arrangements.recognition.settings.set':
    case 'arrangements.recognition.trace':
    case 'arrangements.recognition.preview':
    case 'arrangements.recognition.apply': {
      if (operation === 'arrangements.recognition.settings.set' && (typeof params.source !== 'string' || typeof params.routeKey !== 'string')) throw new ArkmePluginError('invalid-params', '模型设置参数无效', false, 400)
      const action = operation.replace('arrangements.recognition.', '').replace('settings.', 'settings/') as 'settings/get' | 'settings/set' | 'trace' | 'preview' | 'apply'
      return service.arrangementRecognitionRequest(action, stringParam(params, 'expectedAccountScope'), {
        ...(typeof params.source === 'string' ? { source: params.source } : {}), ...(typeof params.routeKey === 'string' ? { routeKey: params.routeKey } : {}),
        ...(typeof params.arrangementRef === 'string' ? { arrangementRef: params.arrangementRef } : {}), ...(typeof params.previewId === 'string' ? { previewId: params.previewId } : {}), ...(typeof params.expectedRouteKey === 'string' ? { expectedRouteKey: params.expectedRouteKey } : {}), ...(typeof params.traceId === 'string' ? {traceId:params.traceId} : {}),
      }, requestSignal)
    }
    case 'arrangements.board-cache': {
      let pages
      if (Object.hasOwn(params, 'pages')) {
        try { pages = parseArrangementBoardCachePages(params.pages) }
        catch { throw new ArkmePluginError('invalid-params', '安排看板缓存格式无效', false, 400) }
      }
      return await service.arrangementBoardCache(stringParam(params, 'accountScope'), pages)
    }
    case 'arrangements.create': {
      if (!Array.isArray(params.texts) || params.texts.some(text => typeof text !== 'string')) throw new ArkmePluginError('arrangement-create-invalid', '安排输入无效', false, 400)
      if (params.dueAtMillis !== undefined || (params.dateContext !== undefined && (!params.dateContext || typeof params.dateContext !== 'object' || Array.isArray(params.dateContext)))) throw new ArkmePluginError('arrangement-create-invalid', '安排日期参数无效，请刷新后重试', false, 400)
      const context = params.dateContext === undefined ? undefined : params.dateContext as Record<string, unknown>
      return service.createArrangement({ requestId: stringParam(params, 'requestId'), texts: params.texts as string[],
        ...(context ? { dateContext: { defaultDate: stringParam(context, 'defaultDate'), timezone: stringParam(context, 'timezone') } } : {}) }, requestSignal)
    }
    case 'arrangements.recognition': {
      if (!Array.isArray(params.arrangementRefs) || params.arrangementRefs.some(ref => typeof ref !== 'string')) throw new ArkmePluginError('arrangement-read-invalid', '安排引用无效', false, 400)
      return service.arrangementRecognition(params.arrangementRefs as string[])
    }
    case 'arrangements.list': return await service.listArrangements({
      status: arrangementListStatusParam(params),
      ...(params.dueStartAtMillis === undefined ? {} : { dueStartAtMillis: numberParam(params, 'dueStartAtMillis', 0) }),
      ...(params.dueEndAtMillis === undefined ? {} : { dueEndAtMillis: numberParam(params, 'dueEndAtMillis', 0) }),
      ...(params.order === 'board' ? { order: 'board' as const, ...(stringParam(params, 'boardVersion') ? { boardVersion: stringParam(params, 'boardVersion') } : {}) } : {}),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
    })
    case 'arrangements.deleted.list': return await service.deletedArrangements({
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))), ...(requestSignal ? { signal: requestSignal } : {}),
    })
    case 'arrangements.restore':
    case 'arrangements.restore.result': return await service.restoreArrangement({ arrangementRef: stringParam(params, 'arrangementRef'), requestId: stringParam(params, 'requestId'), expectedVersion: numberParam(params, 'expectedVersion', Number.NaN) }, operation === 'arrangements.restore.result', requestSignal)
    case 'arrangements.deleted.detail': return await service.deletedArrangementDetail(stringParam(params, 'arrangementRef'), requestSignal)
    case 'arrangements.recording-day': return await service.recordingDayArrangements({
      dateStamp: numberParam(params, 'dateStamp', 0), tzOffsetMillis: numberParam(params, 'tzOffsetMillis', Number.NaN),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
      ...(stringParam(params, 'snapshotVersion') ? { snapshotVersion: stringParam(params, 'snapshotVersion') } : {}),
    }, requestSignal)
    case 'arrangements.reorder': {
      const status = arrangementListStatusParam(params)
      if (status === 'all') throw new ArkmePluginError('arrangement-order-invalid', '安排排序状态无效', false, 400)
      return await service.reorderArrangement({
        arrangementRef: stringParam(params, 'arrangementRef'), status,
        ...(stringParam(params, 'beforeRef') ? { beforeRef: stringParam(params, 'beforeRef') } : {}),
        ...(stringParam(params, 'afterRef') ? { afterRef: stringParam(params, 'afterRef') } : {}),
        boardVersion: stringParam(params, 'boardVersion'), requestId: stringParam(params, 'requestId'),
      })
    }
    case 'arrangements.conversation.recognition.get':
    case 'arrangements.conversation.recognition.set': {
      const write = operation.endsWith('.set')
      if (write && (typeof params.enabled !== 'boolean' || !Number.isSafeInteger(params.expectedVersion) || Number(params.expectedVersion) < 0)) throw new ArkmePluginError('invalid-params', '安排识别开关参数无效', false, 400)
      return service.conversationArrangementRecognition(stringParam(params, 'expectedAccountScope'), stringParam(params, 'sourceRef'), stringParam(params, 'teamConversationRef'), write ? { enabled: params.enabled as boolean, version: Number(params.expectedVersion) } : undefined, requestSignal)
    }
    case 'arrangements.conversation.list': return service.conversationArrangements(stringParam(params, 'sourceRef'), stringParam(params, 'cursor'), requestSignal, stringParam(params, 'teamConversationRef'))
    case 'arrangements.conversation.detail': return service.conversationArrangementDetail(stringParam(params, 'sourceRef'), stringParam(params, 'relatedRef'), requestSignal, stringParam(params, 'teamConversationRef'))
    case 'arrangements.source.open': return await service.arrangementSourceOpen(stringParam(params, 'arrangementRef'), stringParam(params, 'evidenceId'), requestSignal)
    case 'arrangements.source.read': return await service.arrangementSourceRead(stringParam(params, 'arrangementRef'), stringParam(params, 'evidenceId'), requestSignal)
    case 'arrangements.detail': return await service.arrangementDetail(stringParam(params, 'arrangementRef'))
    case 'arrangements.edit': return service.editArrangement({
      arrangementRef: stringParam(params, 'arrangementRef'),
      expectedVersion: params.expectedVersion as number,
      ...(params.title !== undefined ? { title: params.title as string } : {}),
      ...(params.remindAtMillis !== undefined ? { remindAtMillis: params.remindAtMillis as number } : {}),
    }, requestSignal)
    case 'arrangements.mutate': return await service.mutateArrangement(
      stringParam(params, 'arrangementRef'),
      arrangementMutationIntentParam(params),
    )
    case 'arrangements.reminder-enabled': return await service.setArrangementReminderEnabled(
      stringParam(params, 'arrangementRef'),
      requiredArrangementReminderEnabledParam(params),
    )
    case 'arrangements.reminders.summary': return await service.arrangementReminderSummary()
    case 'arrangements.reminders.list': return await service.listArrangementReminders({
      unreadOnly: booleanParam(params, 'unreadOnly'),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
    })
    case 'arrangements.reminders.mark-read': {
      const eventRefs = [...new Set(stringListParam(params, 'eventRefs')
        .map(value => value.trim())
        .filter(value => value !== ''))]
      if (eventRefs.length === 0 || eventRefs.length > 50) {
        throw new ArkmePluginError('arrangement-reminder-refs-invalid', '请选择 1 至 50 条安排提醒', false)
      }
      return await service.markArrangementRemindersRead(eventRefs)
    }
    case 'arrangements.reminders.mark-all-read': return await service.markAllArrangementRemindersRead()
    case 'arrangements.reminders.clear': return await service.clearArrangementReminders()
    case 'world.sound-excerpts':return await service.worldSoundExcerpts(params as unknown as import('./world-sound-contract.js').WorldSoundRequest,requestSignal)
    case 'world.suggestions': return await service.worldSuggestions(params as unknown as import('./world-suggestions-contract.js').WorldSuggestionsRequest, requestSignal)
    case 'world.subscriptions': return await service.worldSubscriptions(params as unknown as import('./world-subscription-contract.js').WorldSubscriptionRequest, requestSignal)
    case 'world.publications': return await service.worldPublications(params as unknown as import('./world-publication-contract.js').WorldPublicationRequest, requestSignal)
    case 'world.record.read': return await service.readWorldRecord(stringParam(params, 'recordRef'), requestSignal)
    case 'world.record.previews': return await service.readWorldRecordPreviews(worldRecordPreviewRefsParam(params), requestSignal)
    case 'world.share': return await service.shareWorldRecord(stringParam(params, 'recordRef'), numberParam(params, 'expectedUserId', 0), requestSignal)
    case 'world.external-index-setting.get': {
      const expectedUserId = numberParam(params, 'expectedUserId', 0)
      return await service.worldExternalIndexSetting(expectedUserId > 0 ? expectedUserId : undefined, requestSignal)
    }
    case 'world.external-index-setting.set': {
      if (typeof params.allowExternalIndex !== 'boolean') {
        throw new ArkmePluginError('world-external-index-setting-invalid', '外部检索设置参数无效', false, 400)
      }
      const expectedUserId = numberParam(params, 'expectedUserId', 0)
      return await service.setWorldExternalIndexSetting(
        params.allowExternalIndex,
        expectedUserId > 0 ? expectedUserId : undefined,
        requestSignal,
      )
    }
    case 'world.record.external-index-policy.set': {
      const policy = stringParam(params, 'policy').trim()
      if (policy !== 'inherit' && policy !== 'allow' && policy !== 'deny') {
        throw new ArkmePluginError('world-external-index-policy-invalid', '外部检索策略无效，请重试', false, 400)
      }
      const expectedUserId = numberParam(params, 'expectedUserId', 0)
      return await service.setWorldRecordExternalIndexPolicy(
        stringParam(params, 'recordRef'),
        policy,
        expectedUserId > 0 ? expectedUserId : undefined,
        requestSignal,
      )
    }
    case 'world.forward': return await service.forwardWorldRecord(stringParam(params, 'recordRef'), numberParam(params, 'expectedUserId', 0), {
      targetSourceRef: stringParam(params, 'targetSourceRef'), recordUid: stringParam(params, 'recordUid'), commentText: stringParam(params, 'commentText'),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'world.feed': return await service.listWorldFeed({
      limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    })
    case 'world.mine': return await service.listMyWorldFeed({
      limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
    })
    case 'world.user': {
      const userId = Math.trunc(numberParam(params, 'userId', 0))
      if (!Number.isSafeInteger(userId) || userId <= 0) {
        throw new ArkmePluginError('world-user-id-invalid', '世界用户 ID 无效，请刷新后重试', false, 400)
      }
      return await service.listUserWorldFeed(userId, {
        limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
      })
    }
    case 'world.author-labels': return await service.worldAuthorLabels(
      [...new Set(stringListParam(params, 'authorRefs').map(value => value.trim()).filter(value => value !== ''))].slice(0, 20),
      requestSignal,
    )
    case 'chat.world.private.open': return await service.openPrivateChatFromWorldAuthor(
      stringParam(params, 'authorRef').trim(),
      requestSignal,
    )
    case 'world.voiceprint.availability': return await service.worldVoiceprintPlaybackAvailability(
      [...new Set(stringListParam(params, 'recordRefs').map(value => value.trim()).filter(value => value !== ''))].slice(0, 20),
    )
    case 'world.voiceprint.playback.generate': return await service.generateWorldVoiceprintPlayback({
      recordRef: stringParam(params, 'recordRef').trim(),
      chunkIndex: Math.min(333, Math.max(0, Math.trunc(numberParam(params, 'chunkIndex', 0)))),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'world.voiceprint.social-context': return await service.worldVoiceprintSocialContext(
      stringParam(params, 'recordRef').trim(),
      { forceRefresh: params?.forceRefresh === true },
    )
    case 'world.voiceprint.invite': return await service.inviteWorldVoiceprint(
      stringParam(params, 'recordRef').trim(),
    )
    case 'world.replies': return await service.listWorldReplies(stringParam(params, 'recordRef'), {
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    })
    case 'world.interactions.list': return await service.listWorldInteractions(
      stringParam(params, 'recordRef'),
      {
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 50)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'world.notification-sources': return await service.worldNotificationSources(Math.max(0, Math.trunc(numberParam(params, 'offset', 0))), requestSignal)
    case 'world.comment-notifications': return await service.worldCommentNotifications({ limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))), ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
    case 'world.notification-target': return await service.worldNotificationTarget(stringParam(params, 'interactionRef'), requestSignal)
    case 'world.interactions.summary': return await service.worldInteractionSummary(requestSignal)
    case 'world.interactions.mark-viewed': {
      const sequence = Math.max(0, Math.trunc(numberParam(params, 'seenThroughSequence', 0)))
      if (sequence <= 0) throw new ArkmePluginError('world-interaction-sequence-invalid', '世界互动已读位置无效', false, 400)
      return await service.markWorldInteractionsViewed(sequence, requestSignal)
    }
    case 'world.interactions.create-text': return await service.createWorldTextInteraction({
      targetRef: stringParam(params, 'targetRef'),
      textContent: stringParam(params, 'textContent'),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
    case 'world.image.read': {
      const image = await service.readWorldImage(stringParam(params, 'imageRef'))
      return {
        mediaType: image.mediaType,
        bytes: image.bytes,
        dataBase64: Buffer.from(image.data).toString('base64'),
      }
    }
    case 'world.arko-source-draft': return await service.worldArkoPublishSource(numberParam(params, 'sessionId', 0), numberParam(params, 'messageId', 0), requestSignal)
    case 'world.message-source-draft': return await service.worldMessagePublishSource(stringParam(params, 'conversationRef'), stringParam(params, 'actionRef'), requestSignal)
    case 'world.source-draft': return params.kind === 'suggestion'
      ? await service.worldSuggestionDraft(params as unknown as import('./world-publish-source.js').WorldPublishOrigin, requestSignal)
      : await service.worldPublishSource(stringParam(params, 'sourceRef'), stringParam(params, 'itemUid'), requestSignal)
    case 'world.publish-text': {
      if (params.publisher !== undefined || params.teamRef !== undefined) throw new ArkmePluginError('world-publisher-unsupported', '团队发布接口开发中，不能改为个人发布', false, 409)
      return await service.publishWorldText({
      clientMutationId: stringParam(params, 'clientMutationId'),
      textContent: stringParam(params, 'textContent'),
      })
    }
    case 'world.publish-file-assets': {
      if (params.publisher !== undefined || params.teamRef !== undefined) throw new ArkmePluginError('world-publisher-unsupported', '团队发布接口开发中，不能改为个人发布', false, 409)
      return await service.publishWorldFileAssets({
      clientMutationId: stringParam(params, 'clientMutationId'),
      textContent: stringParam(params, 'textContent'),
      fileAssets: worldPublishFileAssetsParam(params),
      })
    }
    case 'dsh-beta-community.entry-state': return await service.dshBetaCommunityEntryState()
    case 'dsh-beta-community.join': return await service.joinDSHBetaCommunity()
    case 'topic.create': return await service.createTopic(
      stringParam(params, 'title'),
      stringParam(params, 'parentSourceRef') || undefined,
      {
        ...(params.contextSourceRef === undefined ? {} : { contextSourceRef: stringParam(params, 'contextSourceRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'topic.rename': return await service.renameTopic(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'title'),
    )
    case 'archives.list': return service.listArchives(stringParam(params, 'cursor') || undefined, requestSignal)
    case 'archives.state': return service.getArchiveStates(stringListParam(params, 'sourceRefs'), requestSignal)
    case 'archives.set': {
      if (typeof params.selfArchived !== 'boolean' || !Number.isSafeInteger(params.expectedRevision) || Number(params.expectedRevision) < 0) {
        throw new ArkmePluginError('archive-input-invalid', '归档参数不完整，请刷新重试', false, 400)
      }
      return service.setArchiveState({ sourceRef: stringParam(params, 'sourceRef'), selfArchived: params.selfArchived, expectedRevision: Number(params.expectedRevision) }, requestSignal)
    }
    case 'archives.records.archive': {
      const sourceRef = stringParam(params, 'sourceRef')
      const messageActionRef = stringParam(params, 'messageActionRef')
      if (!sourceRef || !messageActionRef || messageActionRef.length > MAX_MESSAGE_ACTION_REF_CHARS) {
        throw new ArkmePluginError('archive-input-invalid', '归档参数不完整，请刷新重试', false, 400)
      }
      return service.archiveRecord(sourceRef, messageActionRef, requestSignal)
    }
    case 'archives.records.unarchive': {
      const sourceRef = stringParam(params, 'sourceRef')
      const messageActionRef = stringParam(params, 'messageActionRef')
      if (!sourceRef || !messageActionRef || messageActionRef.length > MAX_MESSAGE_ACTION_REF_CHARS
        || !Number.isSafeInteger(params.expectedRevision) || Number(params.expectedRevision) < 0) {
        throw new ArkmePluginError('archive-input-invalid', '取消归档参数不完整，请刷新重试', false, 400)
      }
      return service.unarchiveRecord(sourceRef, messageActionRef, Number(params.expectedRevision), requestSignal)
    }
    case 'archives.records.topics': return service.listArchivedRecordTopics(requestSignal)
    case 'archives.records.page': {
      const sourceRef = stringParam(params, 'sourceRef')
      if (!sourceRef) {
        throw new ArkmePluginError('archive-input-invalid', '缺少主题引用，请刷新重试', false, 400)
      }
      const cursor = timelineCursorParam(params)
      const limit = numberParam(params, 'limit', 50)
      return service.listArchivedTopicRecords(sourceRef, {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'archives.records.uids': return service.listArchivedRecordUids(requestSignal)
    case 'topic.hidden-source': return await service.hiddenTopicSource(stringParam(params, 'sourceRef'), requestSignal)
    case 'topic.home-visibility': {
      if (params.showInHome !== undefined && typeof params.showInHome !== 'boolean') {
        throw new ArkmePluginError('topic-policy-invalid', '首页展示开关必须为布尔值', false)
      }
      return await service.topicHomeVisibility(stringParam(params, 'sourceRef'), params.showInHome as boolean | undefined, requestSignal)
    }
    case 'topic.dissolve': return await service.dissolveTopic(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'parentSourceRef') || undefined,
      stringListParam(params, 'childSourceRefs'),
      stringParam(params, 'requestId') || undefined,
      numberParam(params, 'expectedRecordCount', 0),
    )
    case 'topic.dissolve.status': return await service.topicDissolveStatus(stringParam(params, 'requestId')) ?? null
    case 'topic.dissolve.active': return await service.activeTopicDissolve() ?? null
    case 'topic.hierarchy.move': return await service.moveTopicHierarchy(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'currentParentSourceRef') || undefined,
      stringParam(params, 'nextParentSourceRef') || undefined,
      stringParam(params, 'insertBeforeSourceRef') || undefined,
    )
    case 'topic.candidates': return await service.listTopicCandidates(
      stringParam(params, 'keyword'), stringParam(params, 'cursor') || undefined, requestSignal,
    )
    case 'sources.self-target': return await service.selfTarget(requestSignal)
    case 'sources.list': return {
      ...(await service.listSources(
        stringParam(params, 'directory') as ArkmeSourceDirectory,
        {
          limit: numberParam(params, 'limit', 30),
          ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
          refresh: booleanParam(params, 'refresh'),
          localFirst: booleanParam(params, 'localFirst'),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )),
      providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
    }
    case 'conversation.directory.bot-pin': return await service.setBotDirectoryPin(stringParam(params, 'botRef'), booleanParam(params, 'pinned'))
    case 'conversation.directory.visibility.query': return await service.conversationDirectoryVisibilitySnapshot(
      stringListParam(params, 'sourceRefs').map(value => value.trim()).filter(value => value !== ''),
      stringListParam(params, 'botRefs').map(value => value.trim()).filter(value => value !== ''),
      requestSignal,
    )
    case 'conversation.directory.visibility.set': return await service.setConversationDirectoryVisibility(
      conversationDirectoryEntryKindParam(params),
      stringParam(params, 'entryRef').trim(),
      requiredBooleanParam(params, 'hidden'),
      requestSignal,
    )
    case 'source.directory.policy.set': {
      if (Object.hasOwn(params, 'hidden')) {
        throw new ArkmePluginError(
          'conversation-directory-command-ambiguous',
          '置顶与移除必须分别提交',
          false,
          400,
        )
      }
      return await service.setChatDirectoryPin(
        stringParam(params, 'sourceRef'),
        requiredBooleanParam(params, 'pinned'),
        requestSignal,
      )
    }
    case 'record.thoughts.query': return await service.recordThoughts(stringParam(params, 'expectedAccountScope'), params.recordUids, requestSignal)
    case 'chat.thoughts.query': return await service.chatThoughts(stringParam(params, 'expectedAccountScope'), stringParam(params, 'sourceRef'), params.messageActionRefs, requestSignal)
    case 'source.bot-senders.presentation':
      return await service.timelineBotPresentations(stringParam(params, 'sourceRef'), params.refs, requestSignal)
    case 'source.timeline': {
      const cursor = timelineCursorParam(params)
      return {
        ...(await service.readSource(
          stringParam(params, 'sourceRef'),
          { limit: numberParam(params, 'limit', 30), ...(cursor === undefined ? {} : { cursor }),
            ...(params?.background === true ? { background: true } : {}),
            ...(params?.firstPaint === true ? { firstPaint: true } : {}),
            ...(params?.deferBotProfiles === true ? { deferBotProfiles: true } : {}),
            ...(params.desktopLocal === true ? { desktopLocal: true } : {}),
            ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
        )),
        providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
      }
    }
    case 'source.timeline-around': return await service.readSourceAround(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      recordOwnerId(params.recordOwnerUserId),
      {
        beforeLimit: numberParam(params, 'beforeLimit', 20),
        afterLimit: numberParam(params, 'afterLimit', 20),
        ...(params?.deferBotProfiles === true ? { deferBotProfiles: true } : {}),
        ...(params?.firstPaint === true ? { firstPaint: true } : {}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'source.members.cached': return await service.cachedSourceMembers(stringParam(params, 'sourceRef'), requestSignal) ?? null
    case 'source.members.page': return await service.pageSourceMembers(stringParam(params, 'sourceRef'), {
      limit: numberParam(params, 'limit', 50),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'source.members.presentation': {
      if (!Array.isArray(params.memberRefs) || params.memberRefs.some(value => typeof value !== 'string')) throw new ArkmePluginError('member-presentation-invalid', '成员引用必须为字符串列表', false, 400)
      return await service.sourceMembersPresentation(stringParam(params, 'sourceRef'), params.memberRefs as string[],
        requestSignal === undefined ? {} : { signal: requestSignal })
    }
    case 'source.members.presence': {
      if (!Array.isArray(params.memberRefs) || params.memberRefs.some(value => typeof value !== 'string')) throw new ArkmePluginError('member-presence-invalid', '成员引用必须为字符串列表', false, 400)
      return await service.sourceMembersPresence(stringParam(params, 'sourceRef'), params.memberRefs as string[],
        requestSignal === undefined ? {} : { signal: requestSignal })
    }
    case 'source.members': return await service.listSourceMembers(
      stringParam(params, 'sourceRef'),
      { activeOnly: params.activeOnly !== false, ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
    )
    case 'source.member-events': return await service.memberEvents(stringParam(params, 'sourceRef'), {
      fromAtMillis: numberParam(params, 'fromAtMillis', 0),
      toAtMillis: numberParam(params, 'toAtMillis', 0),
      limit: numberParam(params, 'limit', 50),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
    }, requestSignal)
    case 'source.member-event.profile': return await service.memberEventProfile(stringParam(params, 'sourceRef'), stringParam(params, 'eventId'), requestSignal)
    case 'source.member-event.private.open': return await service.memberEventPrivateChat(stringParam(params, 'sourceRef'), stringParam(params, 'eventId'), requestSignal)
    case 'source.person-records.page': return await service.personRecordsPage(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), { ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(typeof params.limit === 'number' ? { limit: params.limit } : {}), ...(Array.isArray(params.knownEventRefs) ? { knownEventRefs: params.knownEventRefs.filter((ref): ref is string => typeof ref === 'string') } : {}), ...(params.validateOnly === true ? { validateOnly: true } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
    case 'source.person-records.sources': return await service.personRecordSources(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), typeof params.cursor === 'string' ? params.cursor : undefined, requestSignal)
    case 'source.person-records.capabilities': return await service.personRecordsCapabilities(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), requestSignal)
    case 'source.member-records': return await service.sourceMemberRecords(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'memberRef'),
      conversationMemberRecordModeParam(params),
      {
        limit: numberParam(params, 'limit', 30),
        beforeSequence: numberParam(params, 'beforeSequence', 0),
        ...(booleanParam(params, 'basicPresentation') ? { basicPresentation: true } : {}),
        ...(requestSignal ? { signal: requestSignal } : {}),
      },
    )
    case 'source.interwoven-moments': return await service.interwovenMoments(
      requiredInterwovenParam(params, 'sourceRef'),
    )
    case 'source.interwoven-detail': return await service.interwovenMomentDetail(
      requiredInterwovenParam(params, 'sourceRef'),
      requiredInterwovenParam(params, 'momentRef'),
    )
    case 'source.interwoven-read-receipts': {
      if (!Array.isArray(params.momentRefs) || !params.momentRefs.every(ref => typeof ref === 'string')) {
        throw new ArkmePluginError('interwoven-param-invalid', '群互动已读查询参数无效', false, 400)
      }
      return await service.interwovenReadReceipts(requiredInterwovenParam(params, 'sourceRef'), params.momentRefs, requestSignal)
    }
    case 'source.related-quick-notes.from-message': return await service.relatedQuickNotesFromMessage(
      requiredRelatedQuickNoteParam(params, 'sourceRef'),
      requiredRelatedQuickNoteParam(params, 'messageActionRef', MAX_MESSAGE_ACTION_REF_CHARS),
      requestSignal,
    )
    case 'source.related-quick-notes.from-moment': return await service.relatedQuickNotesFromMoment(
      requiredRelatedQuickNoteParam(params, 'sourceRef'),
      requiredRelatedQuickNoteParam(params, 'momentRef'),
      requestSignal,
    )
    case 'source.record-edit-history': return await service.recordEditHistoryPage(
      stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), numberParam(params, 'cursorVersion', 0), requestSignal,
    )
    case 'source.record-revision-snapshot': return await service.recordRevisionSnapshot(
      stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), stringParam(params, 'revisionUid'), requestSignal,
    )
    case 'source.related-quick-note.detail': return await service.relatedQuickNoteDetail(
      requiredRelatedQuickNoteParam(params, 'sourceRef'),
      requiredRelatedQuickNoteParam(params, 'relatedRef'),
      requestSignal,
    )
    case 'source.message-preparing.report':
    case 'source.message-preparing.cancel': {
      const sourceRef = typeof params.sourceRef === 'string' ? params.sourceRef.trim() : ''
      const timestampKey = operation === 'source.message-preparing.report' ? 'prepareAtMillis' : 'cancelAtMillis'
      const stateAtMillis = params[timestampKey]
      if (Object.keys(params).some(key => key !== 'sourceRef' && key !== timestampKey)
        || sourceRef === '' || typeof stateAtMillis !== 'number' || !Number.isSafeInteger(stateAtMillis)
        || stateAtMillis <= 0 || !Number.isSafeInteger(stateAtMillis + 5_000)) {
        throw new ArkmePluginError('message-preparing-invalid', '正在输入参数无效', false, 400)
      }
      const options = requestSignal === undefined ? {} : { signal: requestSignal }
      if (operation === 'source.message-preparing.report') await service.reportMessagePreparing(sourceRef, stateAtMillis, options)
      else await service.cancelMessagePreparing(sourceRef, stateAtMillis, options)
      return null
    }
    case 'source.mark-read': return await service.markSourceRead(
      stringParam(params, 'sourceRef'),
      numberParam(params, 'readSequence', 0),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'source.read-receipts.summary-list': return await service.messageReadReceiptSummaries(
      stringParam(params, 'sourceRef'),
      messageReadReceiptItemsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'source.read-receipts.detail': return await service.messageReadReceiptDetail(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      numberParam(params, 'sequence', 0),
      { ...(params.basicOnly === undefined ? {} : { basicOnly: params.basicOnly === true }), ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
    )
    case 'source.message-report': {
      const report = messageReportParam(params)
      return await service.reportMessage(report.messageRef, report.reportType, {
        ...(params.sourceRef===undefined?{}:{sourceRef:stringParam(params,'sourceRef')}),
        ...(report.reason === undefined ? {} : { reason: report.reason }),
        ...(report.requestUid === undefined ? {} : { requestUid: report.requestUid }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'conversation.recall-policy.query':
    case 'conversation.recall-policy.change':
    case 'conversation.recall-snapshot': {
      const chat = typeof params.sourceRef === 'string' && params.sourceRef.length > 0
      const team = typeof params.conversationRef === 'string' && params.conversationRef.length > 0
      if (chat === team) throw new ArkmePluginError('recall-request-invalid', '请选择一个对话', false, 400)
      const target = chat ? { sourceRef: stringParam(params, 'sourceRef') } : { conversationRef: stringParam(params, 'conversationRef') }
      if (operation === 'conversation.recall-snapshot') return await service.recallSnapshot('sourceRef' in target
        ? { sourceRef: target.sourceRef!, snapshotRef: stringParam(params, 'snapshotRef') }
        : { conversationRef: target.conversationRef, messageRef: stringParam(params, 'messageRef') }, requestSignal)
      if (operation === 'conversation.recall-policy.query') return await service.recallPolicy(target, requestSignal)
      return await service.changeRecallPolicy(target, params.command as import('./conversation-recall.js').RecallCommand, requestSignal)
    }
    case 'source.chat-message-action': {
      const action = stringParam(params, 'action')
      const ref = messageActionRefsParam({ actionRefs: [stringParam(params, 'actionRef')] })[0]
      if (!ref || (action !== 'delete' && action !== 'recall')) throw new ArkmePluginError('chat-message-action-invalid', '消息操作无效', false, 400)
      return await service.changeChatMessage(stringParam(params, 'sourceRef'), ref, action, requestSignal)
    }
    case 'team.messages.delete': return await service.deleteTeamMessage(stringParam(params, 'conversationRef'), stringParam(params, 'messageRef'), requestSignal)
    case 'source.message-withdraw': {
      const messageWithdrawalRef = stringParam(params, 'messageWithdrawalRef').trim()
      if (messageWithdrawalRef === '' || messageWithdrawalRef.length > MAX_MESSAGE_WITHDRAWAL_REF_CHARS) {
        throw new ArkmePluginError('message-withdrawal-ref-invalid', '消息撤回引用无效', false, 400)
      }
      return await service.withdrawGroupMessage(messageWithdrawalRef, {
        ...(params.sourceRef===undefined?{}:{sourceRef:stringParam(params,'sourceRef')}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'source.message-copy-link': return await service.copySourceMessageLink(
      stringParam(params, 'sourceRef'),
      messageActionRefsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'message-actions.copy-link': return await service.copyMessageActionsLink(
      stringParam(params, 'conversationRef').trim(),
      messageActionRefsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'source.message-copy-link.resolve': return await service.resolveMessageCopyLink(
      stringParam(params, 'sid'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'source.message-copy-link.extend': return await service.extendMessageCopyLink(
      stringParam(params, 'sid'),
      numberParam(params, 'itemIndex', 0),
      stringParam(params, 'textContent'),
      stringParam(params, 'recordUid'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'source.message-extension.parent': return await service.sourceMessageExtensionParent(
      stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'source.local-message-mark.capabilities': return await service.sourceLocalMarkCapabilities(stringParam(params, 'sourceRef'))
    case 'source.local-message-mark.list': return await service.sourceLocalMarks(stringParam(params, 'sourceRef'), stringListParam(params, 'actionRefs'))
    case 'source.local-message-mark.change': return await service.changeSourceLocalMark(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), params.change as import('./message-annotations.js').MessageUnderlineChange)
    case 'source.message-anchor.capture': return await service.captureSourceMessageAnchor(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), numberParam(params, 'start', -1), numberParam(params, 'end', -1))
    case 'source.message-underline.capabilities': return await service.sourceUnderlineCapabilities(stringParam(params, 'sourceRef'), requestSignal)
    case 'source.message-underline.list': return await service.sourceUnderlines(stringParam(params, 'sourceRef'), stringListParam(params, 'actionRefs'), requestSignal)
    case 'source.message-underline.change': return await service.changeSourceUnderline(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), params.change as import('./message-annotations.js').MessageUnderlineChange, requestSignal)
    case 'source.message-extension.capabilities': return await service.sourceMessageExtensionCapabilities(stringParam(params, 'sourceRef'), requestSignal)
    case 'source.message-thoughts.query': return await service.sourceMessageThoughts(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), requestSignal)
    case 'source.message-thought-continuations.query': return await service.sourceMessageThoughtContinuations(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), {
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
    }, requestSignal)
    case 'source.message-thought-continuations.retry': return await service.sourceMessageThoughtContinuations(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), {
      retryId: stringParam(params, 'id'),
    }, requestSignal)
    case 'source.message-extension.summaries': return await service.sourceMessageExtensionSummaries(stringParam(params, 'sourceRef'), stringListParam(params, 'actionRefs'), requestSignal)
    case 'source.message-extension.context': return await service.sourceMessageExtensionContext(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'messageActionRef'),
      { ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        ...(params.paginated === true ? { paginated: true } : {}),
        ...(stringParam(params, 'pageCursor') ? { pageCursor: stringParam(params, 'pageCursor') } : {}) },
    )
    case 'source.message-extension.extend': {
      const quote = readMessageQuote(params.quote)
      if (params.quote !== undefined && quote === undefined) throw new ArkmePluginError('message-quote-invalid', '引用信息无效，请重新选择原文', false)
      return await service.extendSourceMessage(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'messageActionRef'),
      stringParam(params, 'textContent'),
      stringParam(params, 'recordUid'),
      [...new Set(stringListParam(params, 'fileRefs').map(value => value.trim()).filter(value => value !== ''))],
      {
        ...richSendParam(params),
        ...(Array.isArray(params.attachmentOrder) ? { attachmentOrder: stringListParam(params, 'attachmentOrder') } : {}),
        ...(quote === undefined ? {} : { quote }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
        ...(stringParam(params, 'parentRecordUid') === '' ? {} : { parentRecordUid: stringParam(params, 'parentRecordUid') }),
 ...(stringParam(params, 'thoughtReplyRef') === '' ? {} : { thoughtReplyRef: stringParam(params, 'thoughtReplyRef') }),
 ...(stringParam(params, 'privateThoughtReplyRef') === '' ? {} : { privateThoughtReplyRef: stringParam(params, 'privateThoughtReplyRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    }
    case 'source.shared-recording-detail': return await service.sharedRecordingDetail(
      stringParam(params, 'detailRef'),
      { ...(stringParam(params, 'sourceRef') === '' ? {} : { sourceRef: stringParam(params, 'sourceRef') }), ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
    )
    case 'source.message-snapshot.detail': return await service.messageSnapshotDetail(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'actionRef'),
      { ...(requestSignal === undefined ? {} : { signal: requestSignal }), includeAttachments: params.includeAttachments === true },
    )
    case 'source.message-location.set': {
      await service.saveMessageLocation(
        stringParam(params, 'sourceRef'),
        stringParam(params, 'itemUid'),
        recordLocationCaptureParam(params),
        numberParam(params, 'recordVersion', 0) || undefined,
        requestSignal === undefined ? {} : { signal: requestSignal },
      )
      return { ok: true }
    }
    case 'source.record-delete': {
      const refs = params.deletionRefs
      if (!Array.isArray(refs) || refs.length < 1 || refs.length > 100 || refs.some(ref => typeof ref !== 'string' || ref.length > 2048)) {
        throw new ArkmePluginError('record-delete-selection-invalid', '删除选择无效', false, 400)
      }
      return await service.deleteSourceRecords(stringParam(params, 'sourceRef'), refs as string[], requestSignal)
    }
    case 'source.record-topic.assign': {
      if (!Array.isArray(params.assignmentRefs) || params.assignmentRefs.some(ref => typeof ref !== 'string')) {
        throw new ArkmePluginError('record-topic-selection-invalid', '快记归属引用无效', false, 400)
      }
      if (params.targetSourceRef !== undefined && typeof params.targetSourceRef !== 'string') {
        throw new ArkmePluginError('record-topic-target-invalid', '主题引用无效', false, 400)
      }
      return await service.assignRecordTopic({
        sourceRef: stringParam(params, 'sourceRef'),
        assignmentRefs: params.assignmentRefs as string[],
        ...(typeof params.targetSourceRef === 'string' ? { targetSourceRef: params.targetSourceRef } : {}),
      }, requestSignal)
    }
    case 'source.forward-messages': {
      if (params.targetConversationRef !== undefined && (typeof params.targetConversationRef !== 'string' || !params.targetConversationRef.trim() || params.targetSourceRef !== undefined)) throw new ArkmePluginError('message-actions-target-invalid', '转发目标无效，请重新选择', false, 400)
      return await service.forwardSourceMessages(
      stringParam(params, 'sourceRef'),
      messageActionRefsParam(params),
      {
        ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
        ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
        ...(stringParam(params, 'targetSourceRef') === '' ? {} : { targetSourceRef: stringParam(params, 'targetSourceRef') }),
        ...(params.targetConversationRef === undefined ? {} : { targetConversationRef: params.targetConversationRef as string }),
        ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
        ...(stringParam(params, 'commentText') === '' ? {} : { commentText: stringParam(params, 'commentText') }),
        ...(params.expectedUserId === undefined ? {} : { expectedUserId: numberParam(params, 'expectedUserId', 0) }),
        ...(params.sendAtMillis === undefined ? {} : { sendAtMillis: numberParam(params, 'sendAtMillis', 0) }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    }
    case 'native-chat.annotations': return await service.nativeAnnotations(params.request as import('./native-annotations.js').NativeAnnotationRequest, requestSignal)
    case 'native-chat.local-mark.capabilities': return await service.nativeLocalMarkCapabilities(stringParam(params, 'sourceRef'), requestSignal)
    case 'native-chat.local-mark.list': return await service.nativeLocalMarks(stringParam(params, 'sourceRef'), stringListParam(params, 'markRefs'), requestSignal)
    case 'native-chat.local-mark.change': return await service.changeNativeLocalMark(stringParam(params, 'sourceRef'), stringParam(params, 'markRef'), params.change as import('./message-annotations.js').MessageUnderlineChange, requestSignal)
    case 'native-chat.copy-link': return await service.copyNativeChatLink(params.snapshot, numberParam(params, 'expectedUserId', 0), requestSignal)
    case 'native-chat.forward': return await service.forwardNativeChat(params.snapshot, numberParam(params, 'expectedUserId', 0), {
      targetSourceRef: stringParam(params, 'targetSourceRef').trim(),
      requestId: stringParam(params, 'requestId').trim(), recordUid: stringParam(params, 'recordUid').trim(),
      sendAtMillis: numberParam(params, 'sendAtMillis', 0),
      commentRecordUid: stringParam(params, 'commentRecordUid').trim(), commentText: stringParam(params, 'commentText').trim(),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
    case 'message-actions.forward': return await service.forwardMessageActions(
      stringParam(params, 'conversationRef').trim(),
      messageActionRefsParam(params),
      {
        targetSourceRef: stringParam(params, 'targetSourceRef').trim(),
        requestId: stringParam(params, 'requestId').trim(),
        recordUid: stringParam(params, 'recordUid').trim(),
        sendAtMillis: numberParam(params, 'sendAtMillis', 0),
        ...(stringParam(params, 'commentRecordUid').trim() === '' ? {} : { commentRecordUid: stringParam(params, 'commentRecordUid').trim() }),
        ...(stringParam(params, 'commentText').trim() === '' ? {} : { commentText: stringParam(params, 'commentText').trim() }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'selected-text.prepare': return await service.prepareSelectedText({expectedAccountKey:stringParam(params,'expectedAccountKey'),quote:params.quote},requestSignal)
    case 'selected-text.forward': return await service.forwardSelectedText({
      expectedAccountKey: stringParam(params, 'expectedAccountKey'), targetSourceRef: stringParam(params, 'targetSourceRef'),
      recordUid: stringParam(params, 'recordUid'), relationUid: stringParam(params, 'relationUid'),
      commentText: stringParam(params, 'commentText'), quote: params.quote, sendAtMillis:numberParam(params,'sendAtMillis',0),
    }, requestSignal)
    case 'excerpt.original': return await service.excerptOriginal(stringParam(params,'recordUid'),requestSignal,params.sourceRef&&params.messageActionRef?{sourceRef:stringParam(params,'sourceRef'),messageActionRef:stringParam(params,'messageActionRef')}:undefined)
    case 'self-note.quote.send': return await service.sendQuotedSelfNote({
      expectedAccountKey: stringParam(params, 'expectedAccountKey'), recordUid: stringParam(params, 'recordUid'),
      noteText: stringParam(params, 'noteText'), quote: params.quote,
    }, requestSignal)
    case 'source.send-text': {
      const botRefs = botRefsParam(params)
      const teamMentions=teamMentionsParam(params)
  const humanMentions = humanMentionsParam(params)
      const botMentions = botMentionsParam(params)
      const captureContext = captureContextParam(params)
      const expectedUserId = fileExpectedUserIdParam(params)
      const textFormat = optionalTextFormatParam(params)
      return await service.sendSourceText(
        stringParam(params, 'sourceRef'),
        stringParam(params, 'textContent'),
        {
          ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
          ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
          ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
          ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
          ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
          ...(numberParam(params, 'recordDurationMillis', 0) <= 0 ? {} : { recordDurationMillis: Math.max(0, Math.trunc(numberParam(params, 'recordDurationMillis', 0))) }),
          ...(captureContext === undefined ? {} : { captureContext }),
          ...(booleanParam(params, 'agentAuthored') ? { agentAuthored: true } : {}),
          ...(botRefs.length === 0 ? {} : { botRefs }),
          ...(teamMentions.length===0?{}:{teamMentions}),
    ...(humanMentions.length === 0 ? {} : { humanMentions }),
          ...(botMentions.length === 0 ? {} : { botMentions }),
          ...(expectedUserId === undefined ? {} : { expectedUserId }),
          ...(textFormat === undefined ? {} : { textFormat }),
        },
      )
    }
    case 'related-recordings.eligibility': return await service.relatedRecordingEligibility(
      stringParam(params, 'sourceRef'),
      requestSignal,
    )
    case 'related-recordings.share': return await service.shareRelatedRecording(
      stringParam(params, 'sourceRef'), stringParam(params, 'actionRef'),
    )
    case 'related-recordings.withdraw': return await service.withdrawRelatedRecording(
      stringParam(params, 'sourceRef'), stringParam(params, 'actionRef'),
    )
    case 'related-recordings.page': return await service.relatedRecordings(
      stringParam(params, 'sourceRef'),
      {
        limit: numberParam(params, 'limit', 10),
        ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
        ...(stringParam(params, 'monthKey') === '' ? {} : { monthKey: stringParam(params, 'monthKey') }),
        timezoneOffsetMillis: numberParam(params, 'timezoneOffsetMillis', 0),
        includeTimeIndex: booleanParam(params, 'includeTimeIndex'),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'source.ai-polish.settings': return await service.inspectGroupAiPolish(
      stringParam(params, 'sourceRef'),
    )
    case 'source.ai-polish.notices': return await service.readGroupAiPolishNotices(
      stringParam(params, 'sourceRef'),
    )
    case 'source.ai-polish.generate-rule': return await service.generateGroupAiPolishRuleForSource(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'requirement'),
      {
        threadMessages: aiPolishThreadMessagesParam(params),
        ...(stringParam(params, 'targetRuleRef').trim() === '' ? {} : { targetRuleRef: stringParam(params, 'targetRuleRef').trim() }),
      },
    )
    case 'source.ai-polish.prepare-enable': return await service.prepareEnableGroupAiPolishRuleForSource(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'ruleRef'),
    )
    case 'source.ai-polish.confirm-enable': return await service.confirmEnableGroupAiPolish(
      stringParam(params, 'confirmationRef'),
    )
    case 'source.ai-polish.prepare-disable': return await service.prepareDisableGroupAiPolishForSource(
      stringParam(params, 'sourceRef'),
    )
    case 'source.ai-polish.confirm-disable': return await service.confirmDisableGroupAiPolish(
      stringParam(params, 'confirmationRef'),
    )
    case 'source.ai-polish.retry': return await service.retryGroupAiPolish(
      stringParam(params, 'retryRef'),
    )
    case 'source.ai-polish.models': return await service.listGroupAiPolishModels(
      stringParam(params, 'sourceRef'),
    )
    case 'source.ai-polish.update-owner-options': return await service.updateGroupAiPolishOwnerOptions(
      stringParam(params, 'sourceRef'),
      {
        ...(typeof params.allowMemberManage === 'boolean' ? { allowMemberManage: params.allowMemberManage } : {}),
        ...(typeof params.modelRoute === 'string' ? { modelRoute: params.modelRoute } : {}),
      },
    )
    case 'source.ai-polish.delete-rule': return await service.deleteGroupAiPolishRule(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'ruleRef'),
    )
    case 'source.ai-polish.preview': return await service.previewGroupAiPolishText(
      stringParam(params, 'sourceRef'),
      {
        sampleText: stringParam(params, 'sampleText'),
        ...(stringParam(params, 'ruleRef').trim() === '' ? {} : { ruleRef: stringParam(params, 'ruleRef').trim() }),
        ...(stringParam(params, 'ruleText').trim() === '' ? {} : { ruleText: stringParam(params, 'ruleText').trim() }),
        ...(stringParam(params, 'modelRoute').trim() === '' ? {} : { modelRoute: stringParam(params, 'modelRoute').trim() }),
      },
    )
    case 'group.common.list': return await service.listCommonGroups(stringParam(params, 'sourceRef'), {
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(requestSignal ? { signal: requestSignal } : {}),
    })
    case 'group.common.sync': return await service.syncCommonGroups(stringParam(params, 'sourceRef'), requestSignal)
    case 'group.members': return await service.listGroupMembers(
      stringParam(params, 'sourceRef'),
      { activeOnly: params.activeOnly !== false },
    )
    case 'group.member-candidates': return await service.listGroupMemberCandidates(
      stringParam(params, 'sourceRef'),
      {
        ...(stringParam(params, 'query') === '' ? {} : { query: stringParam(params, 'query') }),
        limit: numberParam(params, 'limit', 20),
        ...(stringListParam(params, 'groupSourceRefs').length === 0 ? {} : { groupSourceRefs: stringListParam(params, 'groupSourceRefs') }),
      },
    )
    case 'group.invite-preview': return await service.groupInvitePreview(
      stringParam(params, 'sourceRef'),
    )
    case 'group.members.add': return await service.addGroupMembers(
      stringParam(params, 'sourceRef'),
      stringListParam(params, 'candidateRefs'),
    )
    case 'group.self-nickname':
      return await service.groupSelfNickname(stringParam(params, 'sourceRef').trim(), requestSignal)
    case 'group.self-nickname.set':
      return await service.setGroupSelfNickname(stringParam(params, 'sourceRef').trim(), stringParam(params, 'nickname'), requestSignal)
    case 'group.member-remove': {
      if (params.preventRejoin !== undefined && typeof params.preventRejoin !== 'boolean') {
        throw new ArkmePluginError('group-member-remove-invalid', '移除成员参数无效', false, 400)
      }
      return await service.removeGroupMember(
        stringParam(params, 'sourceRef').trim(),
        stringParam(params, 'memberRef').trim(),
        {
          preventRejoin: params.preventRejoin === true,
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
    }
    case 'group.join-restrictions': {
      if ((params.cursor !== undefined && typeof params.cursor !== 'string')
        || (params.limit !== undefined && (typeof params.limit !== 'number' || !Number.isFinite(params.limit)))) {
        throw new ArkmePluginError('join-restrictions-invalid', '限制名单分页参数无效', false, 400)
      }
      const cursor = stringParam(params, 'cursor').trim()
      return await service.listGroupJoinRestrictions(
        stringParam(params, 'sourceRef').trim(),
        {
          ...(cursor === '' ? {} : { cursor }),
          limit: numberParam(params, 'limit', 30),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )
    }
    case 'group.join-restriction.set': {
      if (typeof params.restricted !== 'boolean') {
        throw new ArkmePluginError('join-restriction-invalid', '加入限制参数无效', false, 400)
      }
      return await service.setGroupJoinRestriction(
        stringParam(params, 'sourceRef').trim(),
        stringParam(params, 'memberRef').trim(),
        params.restricted,
        { ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
      )
    }
    case 'group.bots': return await service.listGroupBots(
      stringParam(params, 'sourceRef'),
    )
    case 'group.bot.add': return await service.addGroupBot(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'botRef'),
    )
    case 'group.bot.remove': return await service.removeGroupBot(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'botRef'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'group.settings': return await service.groupSettings(stringParam(params, 'sourceRef'), requestSignal)
    case 'group.notification.set': return await service.setGroupMessageDnd(
      stringParam(params, 'sourceRef'),
      params.enabled === true,
    )
    case 'group.rename': return await service.renameGroup(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'title'),
    )
    case 'group.leave': return await service.leaveGroup(stringParam(params, 'sourceRef'))
    case 'group.dissolve': return await service.dissolveGroup(stringParam(params, 'sourceRef'))
    case 'group.owner.transfer': {
      const targetOwnerKind = stringParam(params, 'targetOwnerKind')
      if (targetOwnerKind !== 'team' && targetOwnerKind !== 'user') throw new ArkmePluginError('group-transfer-invalid', '目标群主类型无效', false, 400)
      return await service.transferGroupOwner(
        stringParam(params, 'sourceRef'),
        {
          targetOwnerKind,
          ...(typeof params.targetTeamRef === 'string' && params.targetTeamRef.trim() !== '' ? { targetTeamRef: params.targetTeamRef.trim() } : {}),
          shareHistoryWithTeam: params.shareHistoryWithTeam !== false,
          ...(typeof params.keepPersonalMember === 'boolean' ? { keepPersonalMember: params.keepPersonalMember } : {}),
          ...(typeof params.keepOldTeamMember === 'boolean' ? { keepOldTeamMember: params.keepOldTeamMember } : {}),
        },
        requestSignal,
      )
    }
    case 'group.report': return await service.reportGroup(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'reason'),
    )
    case 'user.card': return await service.userCard(numberParam(params, 'userId', 0))
    case 'chat.private.open': return await service.openPrivateChatFromUser(
      numberParam(params, 'peerUserId', 0),
      {
        presentationDisplayName: stringParam(params, 'displayName'),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
    case 'chat.private.open-from-contact': return await service.openPrivateChatFromContact(
      stringParam(params, 'contactRef'),
    )
    case 'chat.official-author.profile': return await service.officialAuthorProfile()
    case 'chat.official-author.private.open': return await service.openOfficialAuthorPrivateChat()
    case 'chat.member.world-target': return await service.memberWorldTarget(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), requestSignal)
    case 'chat.member.private.open': return await service.openPrivateChatFromMember(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'memberRef'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
    case 'files.capabilities': return service.fileCapabilities()
    case 'desktop.screenshot.capability': return await service.screenshotCapability()
    case 'desktop.screenshot.capture': {
      const expectedUserId = fileExpectedUserIdParam(params)
      if (expectedUserId === undefined) throw new ArkmePluginError('screenshot-account-required', '请先登录后再截屏', false, 400)
      return await service.captureScreenshot(expectedUserId, requestSignal)
    }
    case 'files.local.list': return await service.fileList()
    case 'files.local.open-folder': return await service.fileOpenLocalFolder(stringParam(params, 'fileRef'), requestSignal)
    case 'files.local.open': return await service.fileOpenLocal(stringParam(params, 'fileRef'), requestSignal)
    case 'files.local.remove': await service.fileRemove(stringParam(params, 'fileRef')); return { removed: true }
    case 'composer.document.prepare': return await service.prepareComposerDocument({
      expectedUserId: numberParam(params, 'expectedUserId', 0), kind: stringParam(params, 'kind') as 'new' | 'existing',
      itemUid: stringParam(params, 'itemUid'), version: numberParam(params, 'version', 0), title: stringParam(params, 'title'),
      textContent: stringParam(params, 'textContent'), ...(params.textFormat === 'markdown' ? { textFormat: 'markdown' } : { textFormat: 'plain' }),
      ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
    }, requestSignal)
    case 'composer.resources.list': return await service.composerResources({
      kind: stringParam(params, 'kind') as 'file' | 'gallery', query: stringParam(params, 'query'), limit: numberParam(params, 'limit', 30),
      expectedUserId: numberParam(params, 'expectedUserId', 0), ...(stringParam(params, 'cursor') ? { cursor: stringParam(params, 'cursor') } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    })
    case 'files.search': return await service.fileSearch({ query: stringParam(params, 'query'), limit: numberParam(params, 'limit', 30), cursor: stringParam(params, 'cursor') })
    case 'files.send.tasks': {
      const watchTaskRefs = params.watchTaskRefs
      if (watchTaskRefs === undefined) return await service.fileSendTasks(stringParam(params, 'sourceRef') || undefined)
      if (!Array.isArray(watchTaskRefs) || watchTaskRefs.length > 100 || watchTaskRefs.some(ref => typeof ref !== 'string' || ref.length > 80)) {
        throw new ArkmePluginError('file-task-watch-invalid', '发送任务订阅无效', false, 400)
      }
      return await service.fileSendTasks(stringParam(params, 'sourceRef') || undefined, watchTaskRefs)
    }
    case 'files.send.retry': return await service.fileSendRetry(stringParam(params, 'taskRef'))
    case 'files.send.discard': return await service.fileSendDiscard(stringParam(params, 'taskRef'))
    case 'files.send.reconcile': return await service.fileSendReconcile(stringParam(params, 'taskRef'))
    case 'files.stage-bytes': return await service.fileStageBytes(stringParam(params, 'contentBase64'), { fileName: stringParam(params, 'fileName'), mimeType: stringParam(params, 'mimeType') || 'application/octet-stream' })
    case 'files.receive': return await service.fileReceive(stringParam(params, 'mediaRef'), booleanParam(params, 'start'))
    case 'files.send': {
      const fileRefs = stringListParam(params, 'fileRefs')
      if (!Array.isArray(params.fileRefs) || params.fileRefs.length !== fileRefs.length) throw new ArkmePluginError('file-send-invalid', '附件引用列表无效', false, 400)
      const backgroundSound = fileBackgroundSoundParam(params, fileRefs)
      const location = params.location === undefined ? undefined : recordLocationCaptureParam(params)
      const expectedUserId = fileExpectedUserIdParam(params)
      const input = {
        sourceRef: stringParam(params, 'sourceRef'), recordUid: stringParam(params, 'recordUid'), relationUid: stringParam(params, 'relationUid'),
        fileRefs,
        ...(Array.isArray(params.attachmentOrder) ? { attachmentOrder: stringListParam(params, 'attachmentOrder') } : {}),
        ...(expectedUserId === undefined ? {} : { expectedUserId }),
        ...(backgroundSound === undefined ? {} : { backgroundSound }),
        ...(location === undefined ? {} : { location }),
        content: richSendParam({ ...params, backgroundSound: undefined }),
      }
      return booleanParam(params, 'recoverAdmission')
        ? await service.fileSend(input, requestSignal ? { signal: requestSignal } : {})
        : await service.fileSend(input)
    }
    case 'source.send-rich': {
      const expectedUserId = fileExpectedUserIdParam(params)
      return await service.sendSourceRich(
        stringParam(params, 'sourceRef'),
        richSendParam(params),
        {
          ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
          ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
          ...(expectedUserId === undefined ? {} : { expectedUserId }),
        },
      )
    }
    case 'emoji.recent.list': return await service.recentEmojiIds(stringParam(params, 'accountKey'), requestSignal)
    case 'transcript.views.saved': return service.savedTranscriptViews(stringParam(params,'accountKey'),stringParam(params,'ref'),typeof params.after==='string'?params.after:undefined,requestSignal)
    case 'transcript.views.receipt': return service.transcriptViewReceipt(stringParam(params,'accountKey'),stringParam(params,'operationId'),requestSignal)
    case 'transcript.views.capabilities': return service.transcriptViewCapabilities(requestSignal)
    case 'transcript.views.read': return service.readTranscriptViews(stringParam(params,'accountKey'),stringParam(params,'scope'),params.items as import('./transcript-view-contract.js').TranscriptViewReadItem[],requestSignal)
    case 'transcript.views.change': return service.changeTranscriptView(stringParam(params,'accountKey'),stringParam(params,'ref'),params.command as import('./transcript-view-contract.js').TranscriptViewCommand,requestSignal)
    case 'transcript.views.import': return service.importLocalTranscriptView(stringParam(params,'accountKey'),stringParam(params,'scope'),params.item as import('./transcript-view-contract.js').TranscriptViewReadItem,stringParam(params,'operationId'),requestSignal)
    case 'directory.preferences.read': return await service.localDirectoryPreferences(stringParam(params, 'accountKey'), undefined, false, requestSignal)
    case 'directory.preferences.set': return await service.localDirectoryPreferences(stringParam(params, 'accountKey'), params.entries ?? {}, false, requestSignal)
    case 'directory.preferences.migrate': return await service.localDirectoryPreferences(stringParam(params, 'accountKey'), params.entries ?? {}, true, requestSignal)
    case 'conversation.viewport.read': return await service.conversationViewports(stringParam(params, 'accountKey'), stringParam(params, 'surface'), undefined, requestSignal)
    case 'conversation.viewport.write': return await service.conversationViewports(stringParam(params, 'accountKey'), stringParam(params, 'surface'), params.entries ?? [], requestSignal)
    case 'emoji.recent.record': return await service.recordRecentEmoji(stringParam(params, 'accountKey'), stringParam(params, 'emojiId'), requestSignal)
    case 'favorite-stickers.list': return await service.favoriteStickers()
    case 'reactions': return await service.reactions(params as unknown as import('./reaction-contract.js').ReactionRequest, requestSignal)
    case 'team.world': return await service.teamWorld(params as unknown as import('./team-world-contract.js').TeamWorldRequest, requestSignal)
    case 'team.memory': return await service.teamMemory(params as unknown as import('./team-memory-contract.js').TeamMemoryRequest, requestSignal)
    case 'world.reactions.versions': return await service.worldReactionVersions(params as unknown as import('./world-reaction-contract.js').WorldReactionVersionsRequest, requestSignal)
    case 'world.reactions.archive': return await service.worldReactionArchive(params as unknown as import('./world-reaction-contract.js').WorldReactionArchiveRequest, requestSignal)
    case 'world.reactions': return await service.worldReactions(params as unknown as import('./reaction-contract.js').ReactionRequest, requestSignal)
    case 'world.reactions.local': return await service.localWorldReactions(params as unknown as import('./reaction-contract.js').ReactionRequest, requestSignal)
    case 'world.reactions.from-note': return await service.prepareNoteWorldReactions(stringParam(params, 'accountKey'), stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), requestSignal)
    case 'world.reactions.prepare': return await service.prepareWorldReactions(stringParam(params, 'accountKey'), stringListParam(params, 'recordRefs'), requestSignal)
    case 'favorite-stickers.add': return await service.addFavoriteSticker(favoriteStickerItemParam(params))
    case 'favorite-stickers.send': return await service.sendFavoriteSticker(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'fileAssetUid'),
      {
        ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
        ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
        ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
        ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
      },
    )
    case 'favorite-stickers.manage': return await service.manageFavoriteSticker(
      stringParam(params, 'fileAssetUid'), favoriteStickerManageActionParam(params),
    )
    case 'sticker-packs.detail': return await service.stickerPackDetail({
      pack_id: stringParam(params, 'pack_id') || stringParam(params, 'packId'),
      ...((stringParam(params, 'pack_version') || stringParam(params, 'packVersion')) === ''
        ? {}
        : { pack_version: stringParam(params, 'pack_version') || stringParam(params, 'packVersion') }),
    }, requestSignal)
    case 'sticker-packs.market.list': return await service.stickerPackMarketList({
      ...(stringParam(params, 'style_tag') === '' ? {} : { style_tag: stringParam(params, 'style_tag') }),
      ...(params.pack_mode === 'static' || params.pack_mode === 'animated' || params.pack_mode === 'all'
        ? { pack_mode: params.pack_mode }
        : {}),
      ...(params.sort === 'popular' || params.sort === 'latest' ? { sort: params.sort } : {}),
      ...(stringParam(params, 'query') === '' ? {} : { query: stringParam(params, 'query') }),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 20) }),
    }, requestSignal)
    case 'sticker-packs.visibility.update': return await service.stickerPackVisibilityUpdate({
      pack_id: stringParam(params, 'pack_id') || stringParam(params, 'packId'),
      target_version: stringParam(params, 'target_version') || stringParam(params, 'targetVersion'),
      target_visibility: (stringParam(params, 'target_visibility') || stringParam(params, 'targetVisibility')) as 'public' | 'private',
      ...(typeof params.name === 'string' ? { name: params.name } : {}),
      ...(typeof params.description === 'string' ? { description: params.description } : {}),
      ...(typeof params.public_recipe_visible === 'boolean' ? { public_recipe_visible: params.public_recipe_visible } : {}),
      ...(typeof params.public_recipe_prompt === 'string' ? { public_recipe_prompt: params.public_recipe_prompt } : {}),
      ...(typeof params.show_creation_context === 'boolean' ? { show_creation_context: params.show_creation_context } : {}),
      ...(Array.isArray(params.selected_context_message_ids)
        ? {
          selected_context_message_ids: params.selected_context_message_ids.filter(
            (item): item is string => typeof item === 'string',
          ),
        }
        : {}),
      ...(typeof params.portrait_rights_confirmed === 'boolean' ? { portrait_rights_confirmed: params.portrait_rights_confirmed } : {}),
    }, requestSignal)
    case 'sticker-packs.subscriptions.list': return await service.stickerPackSubscriptionsList(requestSignal)
    case 'sticker-packs.subscriptions.mutate': return await service.stickerPackSubscriptionsMutate({
      action: stringParam(params, 'action') as import('./sticker-pack-contract.js').StickerPackSubscriptionAction,
      ...((stringParam(params, 'pack_id') || stringParam(params, 'packId')) === ''
        ? {}
        : { pack_id: stringParam(params, 'pack_id') || stringParam(params, 'packId') }),
      ...(Array.isArray(params.ordered_pack_ids)
        ? { ordered_pack_ids: params.ordered_pack_ids.filter((item): item is string => typeof item === 'string') }
        : {}),
    }, requestSignal)
    case 'sticker-packs.author.list': return await service.stickerPackAuthorList({
      author_user_id: numberParam(params, 'author_user_id', numberParam(params, 'authorUserId', 0)),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 20) }),
    }, requestSignal)
    case 'sticker-packs.derivatives.list': return await service.stickerPackDerivativesList({
      parentPackId: stringParam(params, 'parentPackId') || stringParam(params, 'parent_pack_id'),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 20) }),
    }, requestSignal)
    case 'sticker-workshop.jobs.query': {
      const payload = params.input !== undefined && params.input !== null && typeof params.input === 'object' && !Array.isArray(params.input)
        ? params.input as Record<string, unknown>
        : params
      return await service.stickerWorkshopJobQuery({
        job_uid: stringParam(payload, 'job_uid') || stringParam(payload, 'jobId'),
      }, requestSignal)
    }
    case 'sticker-packs.send': {
      const rawMeta = params.stickerMeta !== null && typeof params.stickerMeta === 'object' && !Array.isArray(params.stickerMeta)
        ? params.stickerMeta as Record<string, unknown>
        : params.sticker_meta !== null && typeof params.sticker_meta === 'object' && !Array.isArray(params.sticker_meta)
          ? params.sticker_meta as Record<string, unknown>
          : undefined
      const metaPackId = rawMeta ? (stringParam(rawMeta, 'packId') || stringParam(rawMeta, 'pack_id')) : ''
      const metaPackVersion = rawMeta ? (stringParam(rawMeta, 'packVersion') || stringParam(rawMeta, 'pack_version')) : ''
      const metaStickerId = rawMeta ? (stringParam(rawMeta, 'stickerId') || stringParam(rawMeta, 'sticker_id')) : ''
      const metaCaption = rawMeta ? stringParam(rawMeta, 'caption') : ''
      const metaAnimated = rawMeta ? (rawMeta.isAnimated === true || rawMeta.is_animated === true) : false
      return await service.sendPackSticker({
        sourceRef: stringParam(params, 'sourceRef'),
        fileAssetUid: stringParam(params, 'fileAssetUid'),
        ...(stringParam(params, 'fileName') === '' ? {} : { fileName: stringParam(params, 'fileName') }),
        ...(stringParam(params, 'mimeType') === '' ? {} : { mimeType: stringParam(params, 'mimeType') }),
        ...(rawMeta !== undefined && (metaPackId !== '' || metaStickerId !== '')
          ? {
            stickerMeta: {
              packId: metaPackId,
              ...(metaPackVersion === '' ? {} : { packVersion: metaPackVersion }),
              stickerId: metaStickerId,
              ...(metaCaption === '' ? {} : { caption: metaCaption }),
              isAnimated: metaAnimated,
            },
          }
          : {}),
        ...(params.representation === undefined ? {} : { representation: readTeamRepresentationSelection(params.representation)! }),
        ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
        ...(params.sendAtMillis === undefined ? {} : { sendAtMillis: numberParam(params, 'sendAtMillis', 0) }),
        ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
      }, requestSignal)
    }
    case 'source.long-article.own': return await service.ownLongArticle(stringParam(params, 'itemUid'), numberParam(params, 'expectedUserId', 0), requestSignal)
    case 'source.long-article.publish': return await service.publishLongArticle(stringParam(params, 'sourceRef'), {
      ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
      ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
      ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
      ...(params.expectedUserId === undefined ? {} : { expectedUserId: numberParam(params, 'expectedUserId', 0) }),
      title: stringParam(params, 'title'), textContent: stringParam(params, 'textContent'),
      textFormat: params.textFormat === 'markdown' ? 'markdown' : 'plain',
      ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
      recordUid: stringParam(params, 'recordUid'), relationUid: stringParam(params, 'relationUid'),
      recordDurationMillis: Math.max(0, Math.trunc(numberParam(params, 'recordDurationMillis', 0))),
      ...(captureContextParam(params) === undefined ? {} : { captureContext: captureContextParam(params)! }),
    }, requestSignal)
    case 'source.long-article.detail': return await service.longArticleDetail(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      requestSignal,
      stringParam(params, 'messageActionRef'),
    )
    case 'source.long-article.update': return await service.updateLongArticle(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      {
        title: stringParam(params, 'title'),
        textContent: stringParam(params, 'textContent'),
        ...(params.textFormat === 'markdown' || params.textFormat === 'plain' ? { textFormat: params.textFormat } : {}),
        ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
        ...(params.editAtMillis === undefined ? {} : { editAtMillis: numberParam(params, 'editAtMillis', 0) }),
        ...(params.revisionUid === undefined ? {} : { revisionUid: stringParam(params, 'revisionUid') }),
        editDurationMillis: Math.max(0, Math.trunc(numberParam(params, 'editDurationMillis', 0))),
      },
    )
    case 'source.long-article.draft.get': return await service.getLongArticleDraft(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid') || undefined,
      stringParam(params,'draftScope') || undefined,
    )
    case 'source.long-article.draft.put': return await service.putLongArticleDraft({
      ...(params.editAtMillis === undefined ? {} : { editAtMillis: numberParam(params, 'editAtMillis', 0) }),
      ...(params.revisionUid === undefined ? {} : { revisionUid: stringParam(params, 'revisionUid') }),
      ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
      ...(stringParam(params,'draftScope')?{draftScope:stringParam(params,'draftScope')} : {}),
      ...(params.autoPublish === true ? { autoPublish: true } : {}),
      ...(typeof params.baseVersion === 'number' && Number.isSafeInteger(params.baseVersion) && params.baseVersion > 0 ? { baseVersion: params.baseVersion } : {}),
      ...(params.textFormat === 'markdown' || params.textFormat === 'plain' ? { textFormat: params.textFormat } : {}),
      ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
      ...(params.document && typeof params.document === 'object' && !Array.isArray(params.document) ? { document: params.document as Record<string, unknown> } : {}),
      ...(typeof params.recordUid === 'string' ? { recordUid: params.recordUid } : {}),
      ...(typeof params.relationUid === 'string' ? { relationUid: params.relationUid } : {}),
      sourceRef: stringParam(params, 'sourceRef'),
      ...(stringParam(params, 'itemUid') === '' ? {} : { itemUid: stringParam(params, 'itemUid') }),
      title: stringParam(params, 'title'),
      textContent: stringParam(params, 'textContent'),
      durationMillis: Math.max(0, Math.trunc(numberParam(params, 'durationMillis', 0))),
      updatedAtMillis: Date.now(),
    })
    case 'source.long-article.draft.delete': return await service.removeLongArticleDraft(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid') || undefined,
      stringParam(params,'expectedRecordUid') || undefined,
      stringParam(params,'draftScope') || undefined,
    )
    case 'source.record-reedit.detail': return await service.recordReeditEditor(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
    )
    case 'source.record-reedit.draft.put': {
      const prepared = await service.saveRecordReeditDraft({
        sourceRef: stringParam(params, 'sourceRef'),
        itemUid: stringParam(params, 'itemUid'),
        ...(params.newText === undefined ? {} : { newText: stringParam(params, 'newText') }),
        ...(params.mentions === undefined ? {} : { mentions: parseArkmeRecordReeditMentions(params.mentions) }),
        ...(params.newTitle === undefined ? {} : { newTitle: stringParam(params, 'newTitle') }),
        ...(params.attachments === undefined ? {} : { attachments: parseArkmeRecordReeditAttachments(params.attachments) }),
        ...(params.expectedDraftRevision === undefined ? {} : { expectedDraftRevision: numberParam(params, 'expectedDraftRevision', -1) }),
        ...(params.expectedVersion === undefined ? {} : { expectedVersion: Math.trunc(numberParam(params, 'expectedVersion', 0)) }),
      })
      return { saved: true, draftRevision: prepared.draftRevision }
    }
    case 'source.record-reedit.submissions': return await service.recordReeditSubmissions(stringParam(params, 'sourceRef'))
    case 'source.record-reedit.resume':
      await service.resumeRecordReeditSubmissions(stringParam(params, 'sourceRef'), params.reconcile === true)
      return { resumed: true }
    case 'source.record-reedit.acknowledge': {
      await service.acknowledgeRecordReeditSubmission(stringParam(params, 'sourceRef'), stringParam(params, 'submissionId'), numberParam(params, 'version', 0))
      return { acknowledged: true }
    }
    case 'source.record-reedit.submit':
    case 'source.record-reedit.update': {
      const input = {
        ...(params.capture === undefined ? {} : { capture: parseArkmeRecordReeditCapture(params.capture) }),
        sourceRef: stringParam(params, 'sourceRef'),
        itemUid: stringParam(params, 'itemUid'),
        ...(params.newText === undefined ? {} : { newText: stringParam(params, 'newText') }),
        ...(params.mentions === undefined ? {} : { mentions: parseArkmeRecordReeditMentions(params.mentions) }),
        ...(params.newTitle === undefined ? {} : { newTitle: stringParam(params, 'newTitle') }),
        ...(params.attachments === undefined ? {} : { attachments: parseArkmeRecordReeditAttachments(params.attachments) }),
        ...(params.expectedDraftRevision === undefined ? {} : { expectedDraftRevision: numberParam(params, 'expectedDraftRevision', -1) }),
      }
      if (operation === 'source.record-reedit.submit') return await service.submitRecordReedit(input)
      const prepared = await service.prepareRecordReedit(input)
      return await service.commitRecordReedit(prepared)
    }
    case 'source.record-reedit.draft.delete': {
      const prepared = await service.prepareDiscardRecordReeditDraft(
        stringParam(params, 'sourceRef'), stringParam(params, 'itemUid'),
      )
      if (params.expectedDraftRevision !== undefined
        && params.expectedDraftRevision !== prepared.draftRevision) {
        throw new ArkmePluginError('record-reedit-draft-changed', '草稿已变化，请重新读取后再确认放弃', false, 409)
      }
      return await service.discardRecordReeditDraft(prepared)
    }
    case 'calls.outgoing.intent.claim': return await service.claimOutgoingCallIntent()
    case 'calls.outgoing.intent.resolve': {
      const intentId = requiredCallParam(params, 'intentId', 'call-intent-invalid')
      const claimToken = requiredCallParam(params, 'claimToken', 'call-intent-invalid')
      const status = stringParam(params, 'status')
      if (status === 'calling') {
        return await service.resolveOutgoingCallIntent({
          intentId,
          claimToken,
          outcome: { status: 'calling' },
        })
      }
      if (status !== 'failed') {
        throw new ArkmePluginError('call-intent-invalid', '呼叫意图状态无效', false)
      }
      return await service.resolveOutgoingCallIntent({
        intentId,
        claimToken,
        outcome: {
          status: 'failed',
          code: outgoingFailureCodeParam(params),
          message: requiredCallParam(params, 'message', 'call-failure-invalid', 500),
        },
      })
    }
    case 'calls.invite.create': return await service.createShareCallLink(outgoingMediaTypeParam(params))
    case 'calls.receiver.im-ready': return await service.reportIMReady(Number(params.accountUserId), requiredCallParam(params, 'registrationId', 'im-registration-invalid', 128))
    case 'calls.receiver.activity': return service.reportDeviceActivity()
    case 'game.request': return service.gameRequest(String(params.action ?? ''), (params.body ?? {}) as Record<string, unknown>, String(params.account ?? ''))
    case 'calls.receiver.prepare': return await service.prepareCallReceiver()
    case 'calls.receiver.claim': return await service.claimIncomingCall(requiredCallParam(params, 'callRequestId', 'call-request-invalid'))
    case 'calls.outgoing.prepare': return await service.prepareOutgoingCall({
      sourceRef: requiredCallParam(params, 'sourceRef', 'call-source-invalid', 4096),
      mediaType: outgoingMediaTypeParam(params),
      callRequestId: requiredCallParam(params, 'callRequestId', 'call-request-invalid'),
    })
    case 'calls.outgoing.heartbeat': return await service.heartbeatOutgoingCall(
      requiredCallParam(params, 'callRequestId', 'call-request-invalid'),
    )
    case 'calls.outgoing.release': return await service.releaseOutgoingCall(
      requiredCallParam(params, 'callRequestId', 'call-request-invalid'),
    )
    case 'calls.outgoing.diag': {
      console.info('dsh-arkme: call_diag browser', {
        label: outgoingDiagTextParam(params, 'label', 200),
        detail: outgoingDiagTextParam(params, 'detail', 4_000),
      })
      return { ok: true }
    }
    case 'calls.history.list': return await service.listCallHistory({
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor').trim() === '' ? {} : { cursor: stringParam(params, 'cursor').trim() }),
      includeRecentContacts: params.includeRecentContacts !== false,
    })
    case 'dingtalk.archive.summary': return await service.dingTalkArchiveSummary(requestSignal)
    case 'dingtalk.archive.chats': {
      const kindRaw = stringParam(params, 'kind').trim()
      const kind = kindRaw === 'direct' || kindRaw === 'group' || kindRaw === 'unknown' ? kindRaw : undefined
      const q = stringParam(params, 'q').trim()
      const cursor = stringParam(params, 'cursor').trim()
      return await service.dingTalkArchiveChats({
        ...(kind ? { kind } : {}),
        ...(q ? { q } : {}),
        ...(cursor ? { cursor } : {}),
        includeUploading: params.includeUploading !== false,
      }, requestSignal)
    }
    case 'dingtalk.archive.messages': {
      const scope = stringParam(params, 'scope').trim()
      const cid = stringParam(params, 'cid').trim()
      const q = stringParam(params, 'q').trim()
      const sender = stringParam(params, 'sender').trim()
      const cursor = stringParam(params, 'cursor').trim()
      const from = typeof params.from === 'number' && Number.isSafeInteger(params.from) && params.from > 0 ? params.from : undefined
      const to = typeof params.to === 'number' && Number.isSafeInteger(params.to) && params.to > 0 ? params.to : undefined
      return await service.dingTalkArchiveMessages({
        ...(scope ? { scope } : {}),
        ...(cid ? { cid } : {}),
        ...(q ? { q } : {}),
        ...(sender ? { sender } : {}),
        ...(from !== undefined ? { from } : {}),
        ...(to !== undefined ? { to } : {}),
        hideNotifications: params.hideNotifications === true,
        includeUploading: params.includeUploading !== false,
        ...(cursor ? { cursor } : {}),
      }, requestSignal)
    }
    case 'dingtalk.archive.context': return await service.dingTalkArchiveContext({
      scope: stringParam(params, 'scope').trim(),
      cid: stringParam(params, 'cid').trim(),
      around: stringParam(params, 'around').trim(),
      includeUploading: params.includeUploading !== false,
    }, requestSignal)
    case 'dingtalk.archive.download-chunk': return await service.dingTalkArchiveDownloadChunk(
      stringParam(params, 'sha256').trim(),
      typeof params.offset === 'number' && Number.isSafeInteger(params.offset) ? params.offset : -1,
      requestSignal,
    )
    case 'dingtalk.bound.status': return await service.dingTalkBoundStatus(
      Array.isArray(params.bindingIds) ? params.bindingIds.filter((x): x is string => typeof x === 'string') : [],
      requestSignal,
    )
    case 'dingtalk.bound.list-by-session': return await service.dingTalkBoundListBySession(
      stringParam(params, 'sourceRef').trim(),
      requestSignal,
    )
    case 'dingtalk.bound.list-by-speaker': return await service.dingTalkBoundListBySpeaker(
      stringParam(params, 'speakerRef').trim(),
      requestSignal,
    )
    case 'dingtalk.bound.messages': {
      const q = stringParam(params, 'q').trim()
      const cursor = stringParam(params, 'cursor').trim()
      const from = typeof params.from === 'number' && Number.isSafeInteger(params.from) && params.from > 0 ? params.from : undefined
      const to = typeof params.to === 'number' && Number.isSafeInteger(params.to) && params.to > 0 ? params.to : undefined
      const limit = typeof params.limit === 'number' && Number.isSafeInteger(params.limit) ? params.limit : 50
      return await service.dingTalkBoundMessages({
        bindingId: stringParam(params, 'bindingId').trim(),
        ...(q ? { q } : {}),
        ...(from !== undefined ? { from } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(cursor ? { cursor } : {}),
        limit,
      }, requestSignal)
    }
    case 'dingtalk.bound.peer-action': {
      const rawAction = stringParam(params, 'action').trim()
      if (rawAction !== 'hide' && rawAction !== 'unhide' && rawAction !== 'report_wrong_person') {
        throw new ArkmePluginError('dingtalk-archive-invalid-param', '操作参数无效', false, 400)
      }
      return await service.dingTalkBoundPeerAction(stringParam(params, 'bindingId').trim(), rawAction, requestSignal)
    }
    case 'dingtalk.bound.upgrade': return await service.dingTalkBoundUpgrade(
      stringParam(params, 'bindingId').trim(),
      typeof params.counterpartUserId === 'number' && Number.isSafeInteger(params.counterpartUserId) ? params.counterpartUserId : 0,
      requestSignal,
    )
    case 'dingtalk.bound.unbind': {
      await service.dingTalkBoundUnbind(stringParam(params, 'bindingId').trim(), requestSignal)
      return { ok: true }
    }
    case 'calls.history.detail': return await service.callDetail(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
    )
    case 'calls.share.ensure': return await service.callShareLink(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
      requestSignal,
    )
    case 'calls.share.viewers': return await service.callShareViewers(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
      stringParam(params, 'cursor').slice(0, 128),
      requestSignal,
    )
    case 'calls.history.summary.retry': return await service.retryCallSummary(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
    )
    case 'extensions.catalog.list': {
      const sort = extensionCatalogSortParam(params)
      const ownerUserId = numberParam(params, 'ownerUserId', 0)
      if (ownerUserId !== 0 && (!Number.isSafeInteger(ownerUserId) || ownerUserId < 0)) {
        throw new ArkmePluginError('extension-catalog-owner-invalid', '市集作者筛选参数无效', false, 400)
      }
      const catalogQuery = {
        query: stringParam(params, 'query'),
        cursor: stringParam(params, 'cursor'),
        limit: numberParam(params, 'limit', 20),
        ...(sort === undefined ? {} : { sort }),
        ...(ownerUserId === 0 ? {} : { ownerUserId }),
        ...(stringParam(params, 'excludeExtensionId').trim() === '' ? {} : {
          excludeExtensionId: stringParam(params, 'excludeExtensionId').trim(),
        }),
      }
      const reader = marketReader()
      return await enrichExtensionPageAuthors(
        service,
        await (requestSignal === undefined ? reader.searchCatalog(catalogQuery) : reader.searchCatalog(catalogQuery, requestSignal)),
      )
    }
    case 'extensions.classification.tree': {
      const limit = numberParam(params, 'limit', 30)
      const reader = marketReader()
      return await (requestSignal === undefined ? reader.classificationTree(limit) : reader.classificationTree(limit, requestSignal))
    }
    case 'extensions.classification.items': {
      const sort = extensionCatalogSortParam(params)
      const classQuery = {
        categoryId: stringParam(params, 'categoryId'),
        query: stringParam(params, 'query'),
        cursor: stringParam(params, 'cursor'),
        limit: numberParam(params, 'limit', 20),
        ...(sort === undefined ? {} : { sort }),
      }
      const reader = marketReader()
      return await enrichExtensionPageAuthors(
        service,
        await (requestSignal === undefined ? reader.classificationItems(classQuery) : reader.classificationItems(classQuery, requestSignal)),
      )
    }
    case 'extensions.catalog.detail': {
      const extensionId = stringParam(params, 'extensionId')
      const reader = marketReader()
      const item = await (requestSignal === undefined ? reader.inspect(extensionId) : reader.inspect(extensionId, requestSignal))
      return (await enrichExtensionAuthors(service, [item]))[0]
    }
    case 'extensions.audit.check': return await marketReader().auditExtension({
      extensionId: stringParam(params, 'extensionId'),
      trigger: 'market_detail',
    })
    case 'extensions.reviews.list': return await service.listExtensionReviews(
      stringParam(params, 'extensionId'),
      {
        limit: Math.min(100, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
      },
    )
    case 'extensions.reviews.create': return await service.createExtensionReview({
      extensionId: stringParam(params, 'extensionId'),
      textContent: stringParam(params, 'textContent'),
      ...(numberParam(params, 'rating', 0) <= 0 ? {} : { rating: Math.trunc(numberParam(params, 'rating', 0)) }),
      ...(stringParam(params, 'parentReviewRef') === '' ? {} : { parentReviewRef: stringParam(params, 'parentReviewRef') }),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
    case 'extensions.my-list': {
      const reader = marketReader()
      return await enrichExtensionPageAuthors(
        service,
        await (requestSignal === undefined ? reader.myList() : reader.myList(requestSignal)),
      )
    }
    case 'miniapps.team.list': {
      const reader = marketReader()
      const teamRef = stringParam(params, 'teamRef').trim()
      const directTeamId = numberParam(params, 'teamId', 0)
      let teamId = 0
      if (Number.isSafeInteger(directTeamId) && directTeamId > 0) {
        if (typeof service.resolveMiniAppDeepLinkTeamHint !== 'function') {
          throw new ArkmePluginError('miniapp-deeplink-team-unavailable', '当前桌面服务暂不支持核验团队权限', true, 503)
        }
        const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamId: directTeamId }, requestSignal)
        teamId = resolvedHint.teamId
      } else if (teamRef !== '' && typeof service.resolveMiniAppTeamGrantRefs === 'function') {
        const resolved = await service.resolveMiniAppTeamGrantRefs([teamRef], requestSignal)
        teamId = resolved.teamIds[0] ?? 0
      }
      if (teamId <= 0) return { items: [], total: 0, has_more: false }
      return await reader.listTeamMiniApps({
        team_id: teamId,
        include_public: params.includePublic === true,
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 50)))),
        ...(stringParam(params, 'cursor').trim() === '' ? {} : { cursor: stringParam(params, 'cursor').trim() }),
      }, requestSignal)
    }
    case 'miniapps.recent.list': {
      const reader = marketReader()
      const teamId = numberParam(params, 'teamId', 0)
      return await reader.listRecentMiniApps({
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        ...(Number.isSafeInteger(teamId) && teamId > 0 ? { team_id: teamId } : {}),
      }, requestSignal)
    }
    case 'miniapps.recent.touch': {
      const reader = marketReader()
      const extensionId = stringParam(params, 'extensionId').trim()
      if (extensionId === '') return { recorded: false }
      const source = stringParam(params, 'source').trim()
      const lastPage = stringParam(params, 'lastPage').trim()
      const directTeamId = numberParam(params, 'lastTeamId', 0)
      const teamJotmoId = stringParam(params, 'teamJotmoId').trim()
      const isAbortOrAccountChange = (err: unknown): boolean => {
        if (requestSignal?.aborted) return true
        if (!err || typeof err !== 'object') return false
        const e = err as { code?: unknown; name?: unknown }
        return e.code === 'team-account-changed' || e.name === 'AbortError'
      }
      let lastTeamId = 0
      if (typeof service.resolveMiniAppDeepLinkTeamHint === 'function') {
        if (Number.isSafeInteger(directTeamId) && directTeamId > 0) {
          try {
            const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamId: directTeamId }, requestSignal)
            lastTeamId = resolvedHint.teamId
          } catch (err) {
            if (isAbortOrAccountChange(err)) return { recorded: false }
          }
        } else if (teamJotmoId !== '' && /^[a-zA-Z0-9._-]{1,64}$/.test(teamJotmoId)) {
          try {
            const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint({ teamJotmoId }, requestSignal)
            lastTeamId = resolvedHint.teamId
          } catch (err) {
            if (isAbortOrAccountChange(err)) return { recorded: false }
          }
        }
      }
      const teamRef = stringParam(params, 'launchTeamRef').trim()
      if (lastTeamId === 0 && teamRef !== '' && typeof service.resolveMiniAppTeamGrantRefs === 'function') {
        try {
          const resolved = await service.resolveMiniAppTeamGrantRefs([teamRef], requestSignal)
          lastTeamId = resolved.teamIds[0] ?? 0
        } catch (err) {
          if (isAbortOrAccountChange(err)) return { recorded: false }
        }
      }
      if (requestSignal?.aborted) return { recorded: false }
      return await reader.touchRecentMiniApp({
        extension_id: extensionId,
        ...(source ? { source } : {}),
        ...(lastTeamId > 0 ? { last_team_id: lastTeamId } : {}),
        ...(lastPage ? { last_page: lastPage } : {}),
      }, requestSignal)
    }
    case 'miniapps.desktop.latest': {
      const latest = miniAppDesktopRuntime?.getLatestSession()
      return latest ? sanitizeMiniAppSessionForRenderer(latest) : null
    }
    case 'miniapps.desktop.grant-teams': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      if (typeof service.projectMiniAppGrantedTeamRefs !== 'function') {
        throw new ArkmePluginError('miniapp-team-grant-unavailable', '团队授权映射能力暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        throw new ArkmePluginError('miniapp-grant-session-required', '请指定有效的小程序会话 ID', false, 400)
      }
      const candidateTeamRefs = Array.isArray(params.teamRefs)
        ? params.teamRefs.filter((r): r is string => typeof r === 'string' && r.trim() !== '').map((r) => r.trim())
        : undefined
      const grantsByScope = miniAppDesktopRuntime.getSessionGrantedTeamIds(sessionId)
      return await service.projectMiniAppGrantedTeamRefs(
        {
          grantsByScope,
          ...(candidateTeamRefs && candidateTeamRefs.length > 0 ? { candidateTeamRefs } : {}),
        },
        requestSignal,
      )
    }
    case 'miniapps.desktop.grant': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const rawGrants = Array.isArray(params.grants) ? params.grants : []
      const rawToggle = params.toggle && typeof params.toggle === 'object' && !Array.isArray(params.toggle)
        ? params.toggle as Record<string, unknown>
        : undefined
      const expectedGrantRevision = typeof params.expectedGrantRevision === 'number' && Number.isFinite(params.expectedGrantRevision)
        ? Math.trunc(params.expectedGrantRevision)
        : undefined
      const resolvedTeamRefsByScope = new Map<string, string[]>()
      let toggle: {
        scope: string
        enabled: boolean
        range?: DesktopMiniAppGrantInput['range']
        allowed_team_ids?: number[]
      } | undefined
      if (rawToggle && typeof rawToggle.scope === 'string' && typeof rawToggle.enabled === 'boolean') {
        if (rawToggle.allowed_team_ids !== undefined || rawToggle.allowedTeamIds !== undefined) {
          throw new ArkmePluginError('miniapp-grant-failed', '禁止直接提交裸数字 team_id，请通过团队引用授权', false, 400)
        }
        const scope = rawToggle.scope.trim()
        const rawToggleRange = typeof rawToggle.range === 'string' ? rawToggle.range.trim() : ''
        if (rawToggle.enabled && rawToggleRange === 'selected_teams') {
          const rawRefs = Array.isArray(rawToggle.allowedTeamRefs)
            ? rawToggle.allowedTeamRefs.filter((r): r is string => typeof r === 'string' && r.trim() !== '').map((r) => r.trim())
            : []
          if (rawRefs.length === 0 || rawRefs.length > 200) {
            throw new ArkmePluginError('miniapp-grant-failed', '指定团队授权需要选择 1..200 个有效团队', false, 400)
          }
          if (typeof service.resolveMiniAppTeamGrantRefs !== 'function') {
            throw new ArkmePluginError('miniapp-team-grant-unavailable', '团队授权校验能力暂不可用', true, 503)
          }
          const resolved = await service.resolveMiniAppTeamGrantRefs(rawRefs, requestSignal)
          toggle = { scope, enabled: true, range: 'selected_teams', allowed_team_ids: resolved.teamIds }
          resolvedTeamRefsByScope.set(
            scope,
            resolved.teamIds.map((id) => resolved.validRefsByTeamId.get(id)!).filter(Boolean),
          )
        } else if (rawToggle.enabled && rawToggleRange === 'all') {
          toggle = { scope, enabled: true, range: 'all' }
        } else {
          toggle = { scope, enabled: rawToggle.enabled }
        }
      }
      let grants: DesktopMiniAppGrantInput[] = []
      if (!toggle) {
        const rawGrantObjects = rawGrants.filter((g): g is Record<string, unknown> => g !== null && typeof g === 'object' && !Array.isArray(g))
        for (const g of rawGrantObjects) {
          if (g.allowed_team_ids !== undefined || g.allowedTeamIds !== undefined) {
            throw new ArkmePluginError('miniapp-grant-failed', '禁止直接提交裸数字 team_id，请通过团队引用授权', false, 400)
          }
        }
        // Align deduplication with desktop-runtime (first occurrence per scope wins) before resolving team refs.
        const seenGrantScopes = new Set<string>()
        const grantObjects: Record<string, unknown>[] = []
        for (const g of rawGrantObjects) {
          const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
          if (scope !== '') {
            if (seenGrantScopes.has(scope)) continue
            seenGrantScopes.add(scope)
          }
          grantObjects.push(g)
        }
        // Resolve all selected_teams grant groups against ONE shared list-mine snapshot.
        const selectedTeamGrantEntries: Array<{ index: number; refs: string[] }> = []
        const selectedTeamEntryPosByIndex = new Map<number, number>()
        const uniqueAllTeamRefs = new Set<string>()
        for (let i = 0; i < grantObjects.length; i++) {
          const g = grantObjects[i]!
          if (g.range !== 'selected_teams') continue
          if (!Array.isArray(g.allowedTeamRefs) || g.allowedTeamRefs.length === 0 || g.allowedTeamRefs.length > 200) {
            throw new ArkmePluginError('miniapp-grant-failed', '指定团队授权需要至少选择 1 个有效团队（最多 200 个）', false, 400)
          }
          const refs: string[] = []
          for (const item of g.allowedTeamRefs) {
            if (typeof item !== 'string' || item.trim() === '') {
              throw new ArkmePluginError('miniapp-grant-failed', '团队引用格式无效，请刷新团队列表后重试', false, 400)
            }
            const trimmed = item.trim()
            refs.push(trimmed)
            uniqueAllTeamRefs.add(trimmed)
          }
          selectedTeamEntryPosByIndex.set(i, selectedTeamGrantEntries.length)
          selectedTeamGrantEntries.push({ index: i, refs })
        }
        let resolvedGroups: Array<{ teamIds: number[]; validRefsByTeamId: Map<number, string>; teamIdByRef: Map<string, number> }> | undefined
        if (selectedTeamGrantEntries.length > 0) {
          if (typeof service.resolveMiniAppTeamGrantRefGroups === 'function') {
            resolvedGroups = await service.resolveMiniAppTeamGrantRefGroups(
              selectedTeamGrantEntries.map((entry) => entry.refs),
              requestSignal,
            )
          } else if (typeof service.resolveMiniAppTeamGrantRefs === 'function' && uniqueAllTeamRefs.size <= 200) {
            const batchResolved = await service.resolveMiniAppTeamGrantRefs([...uniqueAllTeamRefs], requestSignal)
            resolvedGroups = selectedTeamGrantEntries.map((entry) => {
              const validRefsByTeamId = new Map<number, string>()
              const teamIdByRef = new Map<string, number>()
              for (const ref of entry.refs) {
                const id = batchResolved.teamIdByRef.get(ref)
                if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
                  if (!validRefsByTeamId.has(id)) validRefsByTeamId.set(id, ref)
                  teamIdByRef.set(ref, id)
                }
              }
              const teamIds = [...validRefsByTeamId.keys()].sort((a, b) => a - b)
              return { teamIds, validRefsByTeamId, teamIdByRef }
            })
          } else {
            throw new ArkmePluginError('miniapp-team-grant-unavailable', '团队授权校验能力暂不可用', true, 503)
          }
        }
        grants = []
        for (let i = 0; i < grantObjects.length; i++) {
          const g = grantObjects[i]!
          const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
          if (g.range === 'selected_teams') {
            const entryPos = selectedTeamEntryPosByIndex.get(i)
            const resolved = entryPos !== undefined ? resolvedGroups?.[entryPos] : undefined
            const resolvedIds = resolved?.teamIds ?? []
            const orderedRefs = resolved
              ? resolvedIds.map((id) => resolved.validRefsByTeamId.get(id)!).filter(Boolean)
              : []
            if (resolvedIds.length === 0 || resolvedIds.length > 200) {
              throw new ArkmePluginError('miniapp-grant-failed', '指定团队授权需要至少选择 1 个有效团队（最多 200 个）', false, 400)
            }
            resolvedTeamRefsByScope.set(scope, orderedRefs)
            grants.push({
              scope,
              range: 'selected_teams',
              allowed_team_ids: resolvedIds,
            })
            continue
          }
          const range: DesktopMiniAppGrantInput['range'] =
            g.range === 'all'
              ? 'all'
              : g.range === 'topics'
                ? 'topics'
                : g.range === 'room'
                  ? 'room'
                  : g.range === 'conversation'
                    ? 'conversation'
                    : g.range === 'direct_only'
                      ? 'direct_only'
                      : g.range === 'group_only'
                        ? 'group_only'
                        : g.range === 'selected_chats'
                          ? 'selected_chats'
                          : 'created_by_app'
          const chatUids = Array.isArray(g.allowed_chat_session_uids)
            ? g.allowed_chat_session_uids.map(String).map((s) => s.trim()).filter(Boolean)
            : undefined
          grants.push({
            scope,
            range,
            ...(Array.isArray(g.allowed_topic_uids) ? { allowed_topic_uids: g.allowed_topic_uids.map(String) } : {}),
            ...(range === 'selected_chats' && chatUids && chatUids.length > 0 ? { allowed_chat_session_uids: chatUids } : {}),
          })
        }
      }
      try {
        const updated = await miniAppDesktopRuntime.confirmGrants({
          sessionId,
          ...(toggle ? { toggle } : { grants }),
          ...(params.acknowledgePublicSocial === true ? { acknowledgePublicSocial: true } : {}),
          ...(expectedGrantRevision === undefined ? {} : { expectedGrantRevision }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        return sanitizeMiniAppSessionForRenderer(updated, resolvedTeamRefsByScope)
      } catch (error) {
        if (error instanceof ArkmePluginError) throw error
        const message = error instanceof Error ? error.message : '小程序权限授权失败'
        const isConflict = message.includes('其他窗口')
        throw new ArkmePluginError(
          isConflict ? 'miniapp-grant-conflict' : 'miniapp-grant-failed',
          message,
          false,
          isConflict ? 409 : 400,
          { cause: error },
        )
      }
    }
    case 'miniapps.desktop.bridge': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const visitId = stringParam(params, 'visitId').trim()
      const envelope = params.envelope && typeof params.envelope === 'object' ? params.envelope as Record<string, unknown> : {}
      const confirmationToken = stringParam(params, 'confirmationToken').trim()
      const bridgeResult = await miniAppDesktopRuntime.handleBridgeCall({
        sessionId,
        ...(visitId === '' ? {} : { visitId }),
        envelope,
        ...(confirmationToken === '' ? {} : { confirmationToken }),
        ...(params.preferInHostTaskForm === true ? { preferInHostTaskForm: true } : {}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
      return bridgeResult.session
        ? { ...bridgeResult, session: sanitizeMiniAppSessionForRenderer(bridgeResult.session) }
        : bridgeResult
    }
    case 'miniapps.desktop.wait-changes': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const rawSeq = numberParam(params, 'lastKnownSeq', 0)
      const lastKnownSeq = Number.isFinite(rawSeq) && rawSeq > 0 ? Math.trunc(rawSeq) : 0
      const rawTimeout = numberParam(params, 'timeoutMs', 20_000)
      const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.min(25_000, Math.max(1_000, Math.trunc(rawTimeout)))
        : 20_000
      return await miniAppDesktopRuntime.waitCollectionChanges({
        sessionId,
        lastKnownSeq,
        timeoutMs,
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
    }
    case 'miniapps.desktop.notification-decline': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const confirmationToken = stringParam(params, 'confirmationToken').trim()
      return miniAppDesktopRuntime.declineNotificationPermission({
        sessionId,
        ...(confirmationToken === '' ? {} : { confirmationToken }),
      })
    }
    case 'miniapps.desktop.open': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const extensionId = stringParam(params, 'extensionId').trim()
      const systemSlug = stringParam(params, 'systemSlug').trim()
      const version = stringParam(params, 'version').trim()
      const shareRef = stringParam(params, 'shareRef').trim()
      const launchSource = stringParam(params, 'launchSource').trim()
      const launchTeamRef = stringParam(params, 'launchTeamRef').trim()
      const conversationSourceRef = stringParam(params, 'conversationSourceRef').trim()
      const rawReadingDate = stringParam(params, 'readingDate').trim()
      const isValidIsoCalendarDate = (value: string): boolean => {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
        if (!match) return false
        const y = Number(match[1])
        const m = Number(match[2])
        const d = Number(match[3])
        if (m < 1 || m > 12 || d < 1 || d > 31) return false
        const dt = new Date(Date.UTC(y, m - 1, d))
        return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
      }
      const readingDate = isValidIsoCalendarDate(rawReadingDate) ? rawReadingDate : undefined
      const rawTeamHint = params.launchTeamHint && typeof params.launchTeamHint === 'object' && !Array.isArray(params.launchTeamHint)
        ? params.launchTeamHint as Record<string, unknown>
        : undefined
      const rawLaunchParams = params.launchParams && typeof params.launchParams === 'object' && !Array.isArray(params.launchParams)
        ? params.launchParams as Record<string, unknown>
        : undefined
      let launchParams: Record<string, unknown> | undefined
      if (rawLaunchParams !== undefined) {
        const filtered: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(rawLaunchParams)) {
          if (isSensitiveTeamIdLaunchParamKey(key)) continue
          const lowerKey = key.trim().toLowerCase()
          if (
            rawTeamHint !== undefined &&
            launchTeamRef === '' &&
            (lowerKey === 'team_jotmo_id' || lowerKey === 'teamjotmoid')
          ) {
            continue
          }
          filtered[key] = value
        }
        if (Object.keys(filtered).length > 0) launchParams = filtered
      }
      if (launchTeamRef !== '') {
        if (typeof service.resolveMiniAppTeamGrantRefs !== 'function') {
          console.warn('[arkme-host-api] miniapps.desktop.open: resolveMiniAppTeamGrantRefs unavailable; omitting team_id for launchTeamRef')
        } else {
          try {
            const resolvedTeam = await service.resolveMiniAppTeamGrantRefs([launchTeamRef], requestSignal)
            const resolvedTeamId = resolvedTeam.teamIds[0]
            if (typeof resolvedTeamId === 'number' && Number.isSafeInteger(resolvedTeamId) && resolvedTeamId > 0) {
              launchParams = { ...(launchParams ?? {}), team_id: String(resolvedTeamId) }
            }
          } catch (err) {
            console.warn(
              '[arkme-host-api] miniapps.desktop.open: failed to resolve launchTeamRef; omitting team_id:',
              err instanceof Error ? err.message : String(err),
            )
          }
        }
      } else if (rawTeamHint !== undefined) {
        const rawTeamId = rawTeamHint.teamId
        const rawTeamJotmoId = typeof rawTeamHint.teamJotmoId === 'string' ? rawTeamHint.teamJotmoId.trim() : ''
        const rawExpectedEnv = rawTeamHint.expectedEnvironment
        if (rawExpectedEnv !== undefined && rawExpectedEnv !== 'prod' && rawExpectedEnv !== 'test') {
          throw new ArkmePluginError('miniapp-deeplink-env-mismatch', '该链接所属环境与当前登录账号不一致，请改用网页版打开。', false, 400)
        }
        const expectedEnvironment = rawExpectedEnv
        const teamId = typeof rawTeamId === 'number' && Number.isSafeInteger(rawTeamId) && rawTeamId > 0 ? rawTeamId : undefined
        const teamJotmoId = rawTeamJotmoId !== '' && /^[a-zA-Z0-9._-]{1,64}$/.test(rawTeamJotmoId) ? rawTeamJotmoId : undefined
        if (teamId === undefined && teamJotmoId === undefined) {
          throw new ArkmePluginError('miniapp-deeplink-team-invalid', '链接中的团队标识无效', false, 400)
        }
        if (typeof service.resolveMiniAppDeepLinkTeamHint !== 'function') {
          throw new ArkmePluginError('miniapp-deeplink-team-unavailable', '当前桌面服务暂不支持核验深链团队权限', true, 503)
        }
        const resolvedHint = await service.resolveMiniAppDeepLinkTeamHint(
          {
            ...(teamId === undefined ? {} : { teamId }),
            ...(teamJotmoId === undefined ? {} : { teamJotmoId }),
            ...(expectedEnvironment === undefined ? {} : { expectedEnvironment }),
          },
          requestSignal,
        )
        launchParams = {
          ...(launchParams ?? {}),
          team_id: String(resolvedHint.teamId),
          ...(resolvedHint.teamJotmoId ? { team_jotmo_id: resolvedHint.teamJotmoId } : {}),
        }
      }
      if (extensionId === '' && systemSlug === '') {
        throw new ArkmePluginError('miniapp-extension-id-required', '请指定要体验的小程序 ID 或系统组件标识', false, 400)
      }
      let resolvedConversationContext: DesktopMiniAppConversationContext | undefined
      if (params.conversationContext && typeof params.conversationContext === 'object' && !Array.isArray(params.conversationContext)) {
        const rawConv = params.conversationContext as Record<string, unknown>
        const convKind = typeof rawConv.kind === 'string' ? rawConv.kind.trim() : ''
        const titleHint = typeof rawConv.titleHint === 'string' ? rawConv.titleHint.trim() : undefined
        if (convKind === 'direct') {
          const sourceRef = typeof rawConv.sourceRef === 'string' ? rawConv.sourceRef.trim() : ''
          resolvedConversationContext = await service.resolveConversationMiniAppContext(
            { kind: 'direct', sourceRef, ...(titleHint ? { titleHint } : {}) },
            requestSignal,
          )
        } else if (convKind === 'team_channel') {
          const conversationRef = typeof rawConv.conversationRef === 'string' ? rawConv.conversationRef.trim() : ''
          const rawSide = typeof rawConv.teamSide === 'string' ? rawConv.teamSide.trim() : ''
          const teamSide = rawSide === 'team' || rawSide === 'external' ? rawSide : undefined
          resolvedConversationContext = await service.resolveConversationMiniAppContext(
            { kind: 'team_channel', conversationRef, ...(teamSide ? { teamSide } : {}), ...(titleHint ? { titleHint } : {}) },
            requestSignal,
          )
        } else if (convKind !== '') {
          throw new ArkmePluginError('miniapp-conversation-unsupported', `桌面端侧边栏暂不支持对话类型：${convKind}`, false, 400)
        }
      } else if (conversationSourceRef !== '') {
        const resolvedConv = await service.resolveMiniAppConversationContext(conversationSourceRef)
        resolvedConversationContext = {
          ...resolvedConv,
          titleHint: resolvedConv.title,
          ...(readingDate ? { readingDate } : {}),
        }
      }
      try {
        const opened = await miniAppDesktopRuntime.openCloud({
          ...(extensionId === '' ? {} : { extensionId }),
          ...(systemSlug === '' ? {} : { systemSlug }),
          ...(version === '' ? {} : { version }),
          ...(shareRef === '' ? {} : { shareRef }),
          ...(launchSource === '' ? {} : { launchSource }),
          ...(launchParams === undefined ? {} : { launchParams }),
          ...(resolvedConversationContext === undefined ? {} : { conversationContext: resolvedConversationContext }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        return sanitizeMiniAppSessionForRenderer(opened)
      } catch (error) {
        if (error instanceof ArkmePluginError) throw error
        const errObj = error && typeof error === 'object' ? (error as { code?: unknown }) : undefined
        if (errObj?.code === 'miniapp-conversation-kind-unsupported') {
          throw new ArkmePluginError(
            'miniapp-conversation-kind-unsupported',
            error instanceof Error ? error.message : '小程序不支持当前对话类型上下文',
            false,
            400,
            { cause: error },
          )
        }
        throw new ArkmePluginError(
          'miniapp-desktop-open-failed',
          error instanceof Error ? error.message : '打开小程序桌面体验失败',
          true,
          502,
          { cause: error },
        )
      }
    }
    case 'miniapps.desktop.open-system': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const systemSlug = stringParam(params, 'systemSlug').trim()
      if (systemSlug === '') {
        throw new ArkmePluginError('miniapp-system-slug-required', '请指定要打开的官方系统小程序标识', false, 400)
      }
      const launchSource = stringParam(params, 'launchSource').trim()
      const rawLaunchParams = params.launchParams && typeof params.launchParams === 'object' && !Array.isArray(params.launchParams)
        ? params.launchParams as Record<string, unknown>
        : undefined
      try {
        const opened = await miniAppDesktopRuntime.openCloudSystem({
          systemSlug,
          ...(launchSource === '' ? {} : { launchSource }),
          ...(rawLaunchParams === undefined ? {} : { launchParams: rawLaunchParams }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        return sanitizeMiniAppSessionForRenderer(opened)
      } catch (error) {
        if (error instanceof ArkmePluginError) throw error
        throw new ArkmePluginError(
          'miniapp-desktop-open-failed',
          error instanceof Error ? error.message : '打开系统小程序失败',
          true,
          502,
          { cause: error },
        )
      }
    }
    case 'miniapps.conversation.resolve': {
      const kind = stringParam(params, 'kind').trim()
      let ctx: DesktopMiniAppConversationContext
      if (kind === 'direct') {
        const sourceRef = stringParam(params, 'sourceRef').trim()
        ctx = await service.resolveConversationMiniAppContext({ kind: 'direct', sourceRef }, requestSignal)
      } else if (kind === 'team_channel') {
        const conversationRef = stringParam(params, 'conversationRef').trim()
        const rawSide = stringParam(params, 'teamSide').trim()
        const teamSide = rawSide === 'team' || rawSide === 'external' ? rawSide : undefined
        ctx = await service.resolveConversationMiniAppContext(
          { kind: 'team_channel', conversationRef, ...(teamSide ? { teamSide } : {}) },
          requestSignal,
        )
      } else {
        throw new ArkmePluginError('miniapp-conversation-unsupported', '仅支持查询 direct 或 team_channel 对话小程序', false, 400)
      }
      const raw = await service.extensionPost<{
        conversation_kind?: string
        items?: Array<Record<string, unknown>>
      }>(
        '/api/v1/miniapps/conversation-mounts/resolve-for-conversation',
        {
          conversation_kind: ctx.kind,
          chat_session_uid: ctx.chatSessionUid,
          ...(ctx.teamSide ? { team_side: ctx.teamSide } : {}),
          client_bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
        },
        requestSignal,
      )
      const items = Array.isArray(raw.items)
        ? raw.items.map((item) => ({
            extensionId: typeof item.extension_id === 'string' ? item.extension_id : '',
            name: typeof item.name === 'string' ? item.name : '',
            iconRef: typeof item.icon_ref === 'string' ? item.icon_ref : '',
            presentation: typeof item.presentation === 'string' ? item.presentation : 'fullscreen',
            sheetExpandable: item.sheet_expandable === true,
            isInstalled: item.is_installed === true,
            mountedBySelf: item.mounted_by_self === true,
            badgeCount: typeof item.badge_count === 'number' && Number.isFinite(item.badge_count) ? item.badge_count : 0,
            hasConversationState: item.has_conversation_state === true,
          })).filter((it) => it.extensionId !== '')
        : []
      return { conversationKind: raw.conversation_kind || ctx.kind, items }
    }
    case 'miniapps.conversation.hide': {
      const extensionId = stringParam(params, 'extensionId').trim()
      const kind = stringParam(params, 'kind').trim()
      if (!extensionId) {
        throw new ArkmePluginError('miniapp-extension-id-required', '缺少小程序 ID', false, 400)
      }
      let ctx: DesktopMiniAppConversationContext
      if (kind === 'direct') {
        ctx = await service.resolveConversationMiniAppContext({ kind: 'direct', sourceRef: stringParam(params, 'sourceRef').trim() }, requestSignal)
      } else if (kind === 'team_channel') {
        const rawSide = stringParam(params, 'teamSide').trim()
        const teamSide = rawSide === 'team' || rawSide === 'external' ? rawSide : undefined
        ctx = await service.resolveConversationMiniAppContext(
          { kind: 'team_channel', conversationRef: stringParam(params, 'conversationRef').trim(), ...(teamSide ? { teamSide } : {}) },
          requestSignal,
        )
      } else {
        throw new ArkmePluginError('miniapp-conversation-unsupported', '不支持隐藏该对话类型的小程序', false, 400)
      }
      await service.extensionPost(
        '/api/v1/miniapps/conversation-mounts/hide-in-conversation',
        {
          extension_id: extensionId,
          conversation_kind: ctx.kind,
          chat_session_uid: ctx.chatSessionUid,
          ...(ctx.teamSide ? { team_side: ctx.teamSide } : {}),
        },
        requestSignal,
      )
      return { hidden: true }
    }
    case 'miniapps.desktop.destroy-session': {
      if (!miniAppDesktopRuntime) {
        return { destroyed: false }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { destroyed: false }
      }
      return miniAppDesktopRuntime.destroySession(sessionId)
    }
    case 'miniapps.desktop.resolve-conversation-locate': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      const verified = await miniAppDesktopRuntime.verifyBoundConversationChatRead(sessionId)
      if (!verified) {
        throw new ArkmePluginError('miniapp-conversation-session-required', '仅当前账号已授权 chat:read 且绑定对话的小程序会话可解析定位目标', false, 403)
      }
      const { context: bound, accountScope } = verified
      const mode = stringParam(params, 'mode').trim()
      if (mode === 'date') {
        const date = stringParam(params, 'date').trim()
        const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
        const validCalendarDate = dateMatch !== null && (() => {
          const y = Number(dateMatch[1])
          const m = Number(dateMatch[2])
          const d = Number(dateMatch[3])
          if (m < 1 || m > 12 || d < 1 || d > 31) return false
          const dt = new Date(Date.UTC(y, m - 1, d))
          return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
        })()
        if (!validCalendarDate) {
          throw new ArkmePluginError('miniapp-locate-date-invalid', '无效的定位日期格式', false, 400)
        }
        const boundSourceRef = bound.sourceRef?.trim() ?? ''
        if (!boundSourceRef) {
          throw new ArkmePluginError('miniapp-conversation-ref-invalid', '缺少有效的对话引用', false, 400)
        }
        const timezone = stringParam(params, 'timezone').trim() || 'Asia/Shanghai'
        const timezoneOffsetMillis = numberParam(params, 'timezoneOffsetMillis', 28_800_000)
        const stats = await service.calendarChatStatistics({
          sourceRef: boundSourceRef,
          timezone,
          timezoneOffsetMillis,
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
        const matchedDay = stats.days.find((d) => d.bucketDate === date)
        if (!matchedDay?.anchor) {
          throw new ArkmePluginError('miniapp-locate-date-empty', '该日期暂无可定位的消息记录', false, 404)
        }
        return {
          mode: 'date' as const,
          date,
          messageUid: matchedDay.anchor.recordUid,
          sendAtMillis: matchedDay.anchor.sendAtMillis,
          recordOwnerUserId: matchedDay.anchor.recordOwnerUserId,
        }
      }
      if (mode === 'analysis_source') {
        const scope = stringParam(params, 'scope').trim()
        const resultId = stringParam(params, 'resultId').trim()
        const messageSourceRef = stringParam(params, 'messageSourceRef').trim()
        const timezone = stringParam(params, 'timezone').trim() || 'Asia/Shanghai'
        const sender = stringParam(params, 'sender').trim() || 'all'
        const rawFromDate = typeof params.fromDate === 'string' && params.fromDate.trim() !== '' ? params.fromDate.trim() : null
        const rawToDate = typeof params.toDate === 'string' && params.toDate.trim() !== '' ? params.toDate.trim() : null
        if (!resultId || !messageSourceRef) {
          throw new ArkmePluginError('miniapp-locate-source-invalid', '缺少定位所需的快照或来源标识', false, 400)
        }
        if (scope === 'conversation_words') {
          const target = await service.conversationWordsSource(
            {
              accountScope,
              sourceRef: bound.sourceRef,
              timezone,
              fromDate: rawFromDate,
              toDate: rawToDate,
              sender,
              resultId,
              messageSourceRef,
            },
            requestSignal,
          )
          return { mode: 'analysis_source' as const, ...target }
        }
        if (scope === 'conversation_activity') {
          if (typeof params.hour !== 'number' || !Number.isInteger(params.hour) || params.hour < 0 || params.hour > 23) {
            throw new ArkmePluginError('miniapp-locate-hour-invalid', '活跃时间定位缺少合法的小时参数（0–23）', false, 400)
          }
          const hour = params.hour
          let weekday: number | null = null
          if (params.weekday !== undefined && params.weekday !== null) {
            if (typeof params.weekday !== 'number' || !Number.isInteger(params.weekday) || params.weekday < 1 || params.weekday > 7) {
              throw new ArkmePluginError('miniapp-locate-weekday-invalid', '活跃时间定位星期参数无效（1–7）', false, 400)
            }
            weekday = params.weekday
          }
          const target = await service.conversationActivitySource(
            {
              accountScope,
              sourceRef: bound.sourceRef,
              timezone,
              fromDate: rawFromDate,
              toDate: rawToDate,
              sender,
              resultId,
              messageSourceRef,
              hour,
              weekday,
            },
            requestSignal,
          )
          return { mode: 'analysis_source' as const, ...target }
        }
        throw new ArkmePluginError('miniapp-locate-scope-invalid', '不支持的分析定位范围', false, 400)
      }
      throw new ArkmePluginError('miniapp-locate-mode-invalid', '不支持的小程序定位模式', false, 400)
    }
    case 'miniapps.desktop.resolve-contacts-target': {
      if (!miniAppDesktopRuntime) {
        throw new ArkmePluginError('miniapp-runtime-unavailable', '桌面端小程序体验运行时暂不可用', true, 503)
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (
        !(await miniAppDesktopRuntime.verifyActiveSystemSession(sessionId, 'contacts')) &&
        !(await miniAppDesktopRuntime.verifyActiveSystemSession(sessionId, 'mail'))
      ) {
        throw new ArkmePluginError('miniapp-system-session-required', '仅当前账号的官方系统小程序会话可解析跳转目标', false, 403)
      }
      const rawKind = stringParam(params, 'targetKind').trim()
      if (rawKind !== 'direct' && rawKind !== 'group' && rawKind !== 'bot' && rawKind !== 'contact_world') {
        throw new ArkmePluginError('contacts-target-invalid', '不支持的联系人目标类型', false, 400)
      }
      const chatSessionUid = stringParam(params, 'chatSessionUid').trim()
      const displayName = stringParam(params, 'displayName').trim()
      const rawUserId = typeof params.userId === 'number' && Number.isSafeInteger(params.userId) && params.userId > 0 ? params.userId : undefined
      const rawBotId =
        typeof params.botId === 'number' && Number.isSafeInteger(params.botId) && params.botId > 0
          ? String(params.botId)
          : typeof params.botId === 'string' && params.botId.trim() !== ''
            ? params.botId.trim()
            : undefined
      return await service.resolveContactsMiniAppTarget(
        {
          targetKind: rawKind,
          ...(chatSessionUid === '' ? {} : { chatSessionUid }),
          ...(rawUserId === undefined ? {} : { userId: rawUserId }),
          ...(rawBotId === undefined ? {} : { botId: rawBotId }),
          ...(displayName === '' ? {} : { displayName }),
        },
        requestSignal,
      )
    }
    case 'miniapps.desktop.visit-open': {
      if (!miniAppDesktopRuntime) {
        return { opened: false }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { opened: false }
      }
      const visitId = stringParam(params, 'visitId').trim()
      const launchSource = stringParam(params, 'launchSource').trim()
      return miniAppDesktopRuntime.openUsageSession({
        sessionId,
        ...(visitId === '' ? {} : { visitId }),
        ...(launchSource === '' ? {} : { launchSource }),
      })
    }
    case 'miniapps.desktop.update-launch-params': {
      if (!miniAppDesktopRuntime) {
        return { updated: false, launchParams: {} }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { updated: false, launchParams: {} }
      }
      const rawLp = params.launchParams && typeof params.launchParams === 'object' && !Array.isArray(params.launchParams)
        ? (params.launchParams as Record<string, unknown>)
        : undefined
      return miniAppDesktopRuntime.updateLaunchParams({
        sessionId,
        ...(rawLp === undefined ? {} : { launchParams: rawLp }),
      })
    }
    case 'miniapps.desktop.close': {
      if (!miniAppDesktopRuntime) {
        return { closed: false }
      }
      const sessionId = stringParam(params, 'sessionId').trim()
      if (sessionId === '') {
        return { closed: false }
      }
      const visitId = stringParam(params, 'visitId').trim()
      const rawDuration = typeof params.durationMs === 'number' && Number.isFinite(params.durationMs) && params.durationMs >= 0
        ? Math.round(params.durationMs)
        : undefined
      return miniAppDesktopRuntime.closeSession({
        sessionId,
        ...(visitId === '' ? {} : { visitId }),
        ...(rawDuration === undefined ? {} : { durationMs: rawDuration }),
      })
    }
    case 'extensions.metadata.update': return await marketReader().updateMetadata({
      extensionId: stringParam(params, 'extensionId'),
      name: stringParam(params, 'name'),
      description: stringParam(params, 'description'),
      visibility: extensionEditableVisibilityParam(params),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
	case 'extensions.share.rotate': return await marketReader().rotateShareLink({
		extensionId: stringParam(params, 'extensionId'),
		clientMutationId: stringParam(params, 'clientMutationId'),
	})
	case 'extensions.share.detail': {
		const shareRef = stringParam(params, 'shareRef')
		const reader = marketReader()
		return await (requestSignal === undefined ? reader.readSharedDetail(shareRef) : reader.readSharedDetail(shareRef, requestSignal))
	}
	case 'extensions.share.resolve': {
		const shareRef = stringParam(params, 'shareRef')
		const reader = marketReader()
		const item = await (requestSignal === undefined
			? reader.resolveSharedCatalogDetail(shareRef)
			: reader.resolveSharedCatalogDetail(shareRef, requestSignal))
		return (await enrichExtensionAuthors(service, [item]))[0]
	}
    case 'extensions.delete': return await requireOwnedExtensionInventory(ownedExtensionInventory).delete({
      extensionId: stringParam(params, 'extensionId'),
    })
    case 'extensions.installed-list': return requireExtensionManager(extensionManager).listInstalled()
    case 'extensions.quarantine.status': return await requireDesktopQuarantine(desktopQuarantine).status()
    case 'extensions.quarantine.dismiss': return await requireDesktopQuarantine(desktopQuarantine).dismiss(
      stringParam(params, 'packageName'),
    )
    case 'extensions.quarantine.reenable': return await requireDesktopQuarantine(desktopQuarantine).reenable(
      stringParam(params, 'packageName'),
    )
    case 'extensions.quarantine.health': return await requireDesktopQuarantine(desktopQuarantine).health(
      stringParam(params, 'packageName'),
    )
    case 'extensions.publish.list': return await requireExtensionManager(extensionManager).publishSessions(numberParam(params, 'limit', 20), numberParam(params, 'offset', 0), requestSignal)
    case 'extensions.publish.status': return await requireExtensionManager(extensionManager).publishStatus(stringParam(params, 'publishSessionId'), requestSignal)
    case 'extensions.publish.resume': return await requireExtensionManager(extensionManager).resumePublish(stringParam(params, 'publishSessionId'), requestSignal)
    case 'extensions.mine.list': {
      if (ownedExtensionInventory !== undefined) {
        return await ownedExtensionInventory.list({
          ...(stringParam(params, 'currentSessionId').trim() === '' ? {} : { currentSessionId: stringParam(params, 'currentSessionId').trim() }),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        })
      }
      if (cloudMarketClient !== undefined) {
        return await cloudMarketClient.listOwnedCloud(requestSignal)
      }
      return await requireOwnedExtensionInventory(ownedExtensionInventory).list({
        ...(stringParam(params, 'currentSessionId').trim() === '' ? {} : { currentSessionId: stringParam(params, 'currentSessionId').trim() }),
      })
    }
    case 'extensions.mine.publish': return await requireOwnedExtensionInventory(ownedExtensionInventory).publish({
      ownedRef: stringParam(params, 'ownedRef'),
      name: stringParam(params, 'name'),
      description: stringParam(params, 'description'),
      version: stringParam(params, 'version'),
      visibility: extensionVisibilityParam(params),
      ...(stringParam(params, 'changelog').trim() === '' ? {} : { changelog: stringParam(params, 'changelog') }),
		...(stringParam(params, 'githubRepositoryUrl').trim() === '' ? {} : { githubRepositoryUrl: stringParam(params, 'githubRepositoryUrl') }),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
    case 'extensions.enabled-state': return requireExtensionManager(extensionManager).enabledState(
      stringParam(params, 'extensionId'),
    )
    case 'extensions.enabled.set': return await requireExtensionManager(extensionManager).setEnabled({
      agent: undefined,
      extensionId: stringParam(params, 'extensionId'),
      enabled: requiredBooleanParam(params, 'enabled'),
    })
    case 'extensions.preview.delete': return await requireExtensionManager(extensionManager).deletePreview({
      extensionId: stringParam(params, 'extensionId'),
      previewRef: stringParam(params, 'previewRef'),
      expectedRevision: numberParam(params, 'expectedRevision', -1),
    })
    case 'extensions.preview.reorder': return await requireExtensionManager(extensionManager).reorderPreviews({
      extensionId: stringParam(params, 'extensionId'),
      orderedPreviewRefs: stringListParam(params, 'orderedPreviewRefs'),
      expectedRevision: numberParam(params, 'expectedRevision', -1),
    })
    case 'extensions.updates': return await requireExtensionManager(extensionManager).updates()
    case 'extensions.install.preview': return await requireExtensionManager(extensionManager).previewInstall(
      stringParam(params, 'extensionId'),
      stringParam(params, 'version') || undefined,
    )
    case 'extensions.install.start': return requireExtensionInstallTasks(extensionInstallTasks).start({
      extensionId: stringParam(params, 'extensionId'),
      ...(stringParam(params, 'version') === '' ? {} : { version: stringParam(params, 'version') }),
      sessionId: stringParam(params, 'sessionId'),
    })
    case 'extensions.install.status': return requireExtensionInstallTasks(extensionInstallTasks).status(
      stringParam(params, 'taskId'),
      stringParam(params, 'sessionId'),
    )
    case 'extensions.install.pause': return requireExtensionInstallTasks(extensionInstallTasks).pause(
      stringParam(params, 'taskId'),
      stringParam(params, 'sessionId'),
    )
    case 'extensions.install.resume': return requireExtensionInstallTasks(extensionInstallTasks).resume(
      stringParam(params, 'taskId'),
      stringParam(params, 'sessionId'),
    )
    case 'extensions.uninstall': return await requireExtensionInstallTasks(extensionInstallTasks).uninstall({
      extensionId: stringParam(params, 'extensionId'),
      sessionId: stringParam(params, 'sessionId'),
    })
    case 'extensions.restart': return await requireExtensionInstallTasks(extensionInstallTasks).restart(
      stringParam(params, 'extensionId'),
    )
    case 'extensions.client.failure': return await requireExtensionManager(extensionManager).reportClientFailure({
      identityKey: stringParam(params, 'identityKey'),
      extensionId: stringParam(params, 'extensionId'),
      version: stringParam(params, 'version'),
      clientInstanceKey: stringParam(params, 'clientInstanceKey'),
      clientContentDigest: stringParam(params, 'clientContentDigest'),
      clientOwnerKey: stringParam(params, 'clientOwnerKey'),
      kind: stringParam(params, 'kind'),
      message: stringParam(params, 'message'),
    })
    case 'extensions.persistent.client-state': return requireExtensionManager(extensionManager).persistentClientState(
      stringParam(params, 'extensionId'),
      stringParam(params, 'version'),
    )
    case 'extensions.bundle.client-state': return requireExtensionManager(extensionManager).bundleClientState(
      stringParam(params, 'packageName'),
      stringParam(params, 'version'),
      stringParam(params, 'clientContentDigest'),
    )
    case 'extensions.persistent.invoke': {
      const extensionId = stringParam(params, 'extensionId')
      const version = stringParam(params, 'version')
      const state = await requireExtensionManager(extensionManager).persistentClientState(extensionId, version)
      if (!state.mount) {
        throw new ArkmePluginError('extension-runtime-unavailable', '插件不可用，请重启 DSH 后重试', false, 409)
      }
      return await requireExtensionRuntime(extensionRuntime).invokePersistent(extensionId, stringParam(params, 'method'), params.args)
    }
    case 'extensions.bundle.invoke': return await requireExtensionRuntime(extensionRuntime).invokeBundle(
      stringParam(params, 'packageName'),
      stringParam(params, 'method'),
      params.args,
    )
    default: throw new ArkmePluginError('operation-unknown', '不支持的Arkme 插件操作', false, 404)
  }
}

function requireOpenApiMcpController(
  controller: Pick<ManagedOpenApiMcpController, 'status' | 'retry'> | undefined,
): Pick<ManagedOpenApiMcpController, 'status' | 'retry'> {
  if (controller === undefined) {
    throw new ArkmePluginError('openapi-mcp-unavailable', 'OpenAPI MCP 托管能力当前不可用', true, 503)
  }
  return controller
}

function requireTeamService(service: TeamServicePort | undefined): TeamServicePort {
  if (service === undefined) {
    throw new ArkmePluginError('team-openapi-unavailable', '团队开放平台能力当前不可用', true, 503)
  }
  return service
}

function requireUpdateManager(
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

function requireRemoteHost(host: DshRemoteHostFacade | undefined, reason?: () => string): DshRemoteHostFacade {
  if (host === undefined) throw new ArkmePluginError('CAPABILITY_UNSUPPORTED', reason?.() ?? '当前 DSH 未加载远控 Host', false, 503)
  return host
}

function requireExtensionInstallTasks(tasks: ArkmeExtensionInstallTasks | undefined): ArkmeExtensionInstallTasks {
  if (tasks === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '当前 DSH 未加载扩展安装运行时', false, 503)
  }
  return tasks
}

function requireExtensionManager(manager: ArkmeExtensionManager | undefined): ArkmeExtensionManager {
  if (manager === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '当前 DSH 未加载 Dynamic Cordis Runner，市集不可用', false, 503)
  }
  return manager
}

function requireExtensionRuntime(runtime: ArkmeExtensionRuntimeInvoker | undefined): ArkmeExtensionRuntimeInvoker {
  if (runtime === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '当前 DSH 未加载扩展执行运行时', false, 503)
  }
  return runtime
}

function requireDesktopQuarantine(
  quarantine: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'> | undefined,
): Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'> {
  if (quarantine === undefined) {
    throw new ArkmePluginError('extension-runtime-unavailable', '桌面扩展恢复状态尚未就绪', false, 503)
  }
  return quarantine
}

function requireOwnedExtensionInventory(inventory: ArkmeOwnedExtensionInventory | undefined): ArkmeOwnedExtensionInventory {
  if (inventory === undefined) throw new ArkmePluginError('extension-runtime-unavailable', '扩展运行时尚未就绪', true, 503)
  return inventory
}

function extensionVisibilityParam(params: Record<string, unknown>): 'private' | 'unlisted' | 'public' {
  const value = stringParam(params, 'visibility')
  if (!['private', 'unlisted', 'public'].includes(value)) {
    throw new ArkmePluginError('extension-visibility-invalid', '扩展可见范围无效', false, 400)
  }
  return value as 'private' | 'unlisted' | 'public'
}

function extensionEditableVisibilityParam(params: Record<string, unknown>): 'private' | 'public' {
  const value = stringParam(params, 'visibility')
  if (value !== 'private' && value !== 'public') {
    throw new ArkmePluginError('extension-metadata-invalid', '扩展可见范围无效', false, 400)
  }
  return value
}

function longArticleImagesParam(params: Record<string, unknown>): import('./types.js').ArkmeLongArticleImage[] | undefined {
  if (params.images === undefined) return undefined
  if (!Array.isArray(params.images)) throw new TypeError('Long article images must be an array')
  return params.images.map(value => {
    if (!value || typeof value !== 'object') throw new TypeError('Invalid long article image')
    const image = value as Record<string, unknown>
    if (typeof image.fileRef !== 'string' && typeof image.fileAssetUid !== 'string') throw new TypeError('Image reference is required')
    return { ...(typeof image.fileRef === 'string' ? {fileRef:image.fileRef} : {}), ...(typeof image.fileAssetUid === 'string' ? {fileAssetUid:image.fileAssetUid} : {}) }
  })
}

function arkoHistoryQueryParams(params: Record<string, unknown> | undefined): ArkmeArkoHistoryQuery {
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

function recordExportOptions(params: Record<string, unknown>): import('./data-management.js').ArkmeRecordExportOptions {
  if (params.confirmed !== true || ![1, 2].includes(params.orderKind as number)) throw new ArkmePluginError('record-export-confirmation-required', '请确认后再导出', false, 400)
  if (params.previewUid !== undefined && params.selection === undefined) throw new ArkmePluginError('record-export-range-invalid', '缺少导出范围', false, 400)
  return { expectedAccountScope: stringParam(params, 'expectedAccountScope'), confirmed: true, orderKind: params.orderKind as 1 | 2,
    ...(params.destinationRef === undefined ? {} : {destinationRef: stringParam(params,'destinationRef')}),
    ...(params.selection === undefined ? {} : { selection: exportSelection(params.selection), previewUid: stringParam(params, 'previewUid') }) }
}
