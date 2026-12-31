import { directoryTraceSignals, groupInteractionTrace } from '../group-interaction-diagnostics.js'
import { bindConversationRead, conversationReadTracing, countConversationHttpAttempt, measureConversationReadPhase, noteConversationRead, recordConversationReadPhase } from '../conversation-read-diagnostics.js'
import {
  extractTransportErrorCode,
  fetchOnArkmePool,
  isArkmePooledFetch,
  type ArkmeHttpPool,
  type ArkmePooledRequestInit,
} from './http-transport.js'
import {
  ArkmePluginError,
  ArkmeUpstreamResponseError,
  CLIENT_BRIDGE_VERSION_TOO_OLD_REASON,
  formatClientBridgeUpgradeMessage,
  normalizeClientBridgeUpgradeError,
} from './service-error.js'
import { OrderedChatSends, type OrderedChatSend } from './ordered-chat-send.js'
export {
  ArkmePluginError,
  ArkmeUpstreamResponseError,
  formatClientBridgeUpgradeMessage,
  normalizeClientBridgeUpgradeError,
} from './service-error.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { measureReaction, bindReactionTrace, reactionQueueObserver } from '../reaction-host-diagnostics.js'
import { parseOwnerJson, stringifyOwnerJson } from '../record-owner-id.js'
import { createHash } from 'node:crypto'
import { setTimeout as waitForCapacity } from 'node:timers/promises'
import { retryAfterMillis } from '../http-retry-after.js'
import {
  ArkmeRequestQueueOverflowError,
  ArkmeRequestCoordinator,
  type ArkmeRequestLane,
  type ArkmeRequestService,
  type ArkmeRequestStats,
} from '../request-coordinator.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../keychain-store.js'
import { ArkmeAccountSessionOwner } from '../account-session-owner.js'
import type { RecentEmojiStore } from '../emoji-recent.js'
import type {
  ArkmeCachedQueryResult,
  ArkmeCachedSnapshot,
  ArkmeEnvironment,
  ArkmeLongArticleDraft,
  ArkmePendingWrite,
  ArkmeProviderCapabilities,
  ArkmeRecordReeditDraft,
  ArkmeRecordCursor,
  ArkmeSelfRecordList,
  ArkmeSelfSummary,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
} from '../types.js'
import type { ArkmeExtensionReviewOperation } from '../extensions/types.js'
import type { RecordingImportAdmission, RecordingImportJob } from '../recording-import-contract.js'

export interface PersistedMediaRefRecovery {
  readonly mediaRef: string
  readonly stableKey?: string
  readonly purpose?: 'original' | 'thumbnail'
  readonly mimeType: string
  readonly fileName: string
  readonly size: number
  readonly refreshTarget:
    | {
        readonly kind: 'chat'
        readonly chatSessionUid: string
        readonly recordUid: string
        readonly recordOwnerUserId: number | string
        readonly relationUid: string
        readonly fileAssetUid: string
        readonly preferPreview: boolean
        readonly videoVariant?: 'h264' | 'hevc' | 'poster'
      }
    | {
        readonly kind: 'record'
        readonly recordUid: string
        readonly fileAssetUid: string
        readonly preferPreview: boolean
        readonly videoVariant?: 'h264' | 'hevc' | 'poster'
      }
    | {
        readonly kind: 'file_asset'
        readonly fileAssetUid: string
        readonly preferPreview: boolean
        readonly videoVariant?: 'h264' | 'hevc' | 'poster'
      }
}

export interface StateStore extends RecentEmojiStore {
  readMediaRefRecovery?(environment: string, userId: number, mediaRef: string): Promise<PersistedMediaRefRecovery | undefined>
  hasMediaRefRecoveries?(environment: string, userId: number, mediaRefs: readonly string[]): Promise<ReadonlySet<string>>
  saveMediaRefRecoveries?(environment: string, userId: number, entries: readonly PersistedMediaRefRecovery[]): Promise<void>
  readCalendarStatsCache?(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    offsetMillis: number,
  ): Promise<import('../types.js').ArkmeCalendarBucketPage | undefined>
  writeCalendarStatsCache?(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    offsetMillis: number,
    page: import('../types.js').ArkmeCalendarBucketPage,
  ): Promise<void>
  deleteCalendarStatsCache?(environment: string, userId: number, scopeKey?: string): Promise<void>
  readCalendarDayAnchor?(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    bucketDate: string,
  ): Promise<{ recordUid: string; sendAtMillis: number } | undefined>
  writeCalendarDayAnchor?(
    environment: string,
    userId: number,
    scopeKey: string,
    timezone: string,
    bucketDate: string,
    anchor: { recordUid: string; sendAtMillis: number },
  ): Promise<void>
  deleteCalendarDayAnchors?(environment: string, userId: number, scopeKey?: string): Promise<void>
  readEarliestCachedSelfRecordInRange?(
    userId: number,
    environment: string,
    startAtMillis: number,
    endAtMillis: number,
  ): Promise<{ recordUid: string; sendAtMillis: number } | undefined>
  readCachedDirectoryPrivacy?(
    userId: number,
    options: { expectedKind: 'topic' | 'private_chat' | 'group_chat'; sourceKey?: string; sourceRef?: string },
  ): Promise<'unlocked' | 'locked' | 'unknown'>
  readonly chatReadIntents?: import('../local-chat-read-intents.js').LocalChatReadIntents
  recordingDeletionPermission?(scope: string, change?: { enabled?: boolean; timeZone: string }, signal?: AbortSignal): Promise<import('../recording-deletion-contract.js').RecordingDeletionPermission | undefined>
 transcriptViewAttempt?(scope:string,key:string,value?:import("../transcript-view-contract.js").TranscriptViewAttempt|null,acknowledgedAttempt?:import("../transcript-view-contract.js").TranscriptViewAttempt):Promise<import("../transcript-view-contract.js").TranscriptViewAttempt|undefined>
  recordingVoiceDraft?(scope: string, change?: import('../recording-voice-trigger-contract.js').RecordingVoiceDraft): Promise<import('../recording-voice-trigger-contract.js').RecordingVoiceDraft>
 teamOutboundTarget(scope:string,requestUid:string):Promise<import('../team-outbound-contract.js').TeamOutboundRecovery|undefined>
 retainTeamOutboundTarget(scope:string,requestUid:string,value:import('../team-outbound-contract.js').TeamOutboundRecovery):Promise<void>

  teamMemberAddition?(scope: string, teamId: string, change?: {put: import('../team-member-add-contract.js').TeamMemberAdditionAttempt} | {ack: string}): Promise<import('../team-member-add-contract.js').TeamMemberAdditionAttempt | undefined>
  teamEntryPreferenceState?(accountKey: string, value?: unknown): Promise<unknown>
  teamAvatarManifest?(accountKey: string, side: import('../team-app-contract.js').TeamSide, images?: readonly import('../team-app-contract.js').TeamAvatarDescriptor[]): Promise<readonly import('../team-app-contract.js').TeamAvatarDescriptor[]>
  teamAvatarValidators?(accountKey: string, value?: Record<string, { validatedAt: number; etag?: string; lastModified?: string }>): Promise<Record<string, { validatedAt: number; etag?: string; lastModified?: string }>>
  readonly selfNoteQuotes?: import('../local-self-note-quotes.js').LocalSelfNoteQuotes
  readonly worldReactions?: import('../local-world-reactions.js').LocalWorldReactions
  localTranscriptEntries?(account: string, scope: string, ids: string[]): Promise<Record<string, import('../local-transcript-state.js').LocalTranscriptEntry>>
arkoPendingTurns(userId:number):Promise<import('../arko-turn-contract.js').ArkmeArkoPendingTurn[]>
arkoTurn(userId:number,uid:string):Promise<import('../arko-turn-contract.js').ArkmeArkoStoredTurn|undefined>
prepareArkoTurn(userId:number,turn:import('../arko-turn-contract.js').ArkmeArkoPendingTurn,request?:Record<string,unknown>):Promise<void>
acknowledgeArkoTurn(userId:number,uid:string):Promise<void>
arkoFileRefs(userId:number):Promise<string[]>
  readDayReviewPending?(scope: string, day: string): Promise<unknown>
  prepareDayReview?(scope: string, day: string, request: Record<string, unknown>): Promise<void>
  acknowledgeDayReview?(scope: string, day: string, requestId: string): Promise<void>
 readOfflineContextJournal?(scope:string):Promise<Record<string,import('../offline-context-contract.js').OfflineContextJournalEntry>>
 putOfflineContextJournal?(scope:string,id:string,entry:import('../offline-context-contract.js').OfflineContextJournalEntry):Promise<void>
 deleteOfflineContextJournal?(scope:string,id:string,fingerprint:string):Promise<void>
  localDirectoryPreferences?(accountKey: string, entries?: import('../local-directory-preferences.js').LocalDirectoryPreferences, migrate?: boolean): Promise<import('../local-directory-preferences.js').LocalDirectoryPreferences>
  readConversationViewports?(accountKey: string, surface: string): Promise<import('../conversation-viewport-state.js').ConversationViewportEntries>
  writeConversationViewports?(accountKey: string, surface: string, entries: import('../conversation-viewport-state.js').ConversationViewportEntries): Promise<void>
  arrangementBoardCache?(environment: string, userId: number, pages?: import('../arrangement-board-cache.js').ArkmeArrangementBoardCachePages): Promise<import('../arrangement-board-cache.js').ArkmeArrangementBoardCachePages>
  readCancellationCompletion?(): Promise<import('../state-store.js').ArkmeCancellationCompletion | undefined>
  writeCancellationCompletion?(completion: import('../state-store.js').ArkmeCancellationCompletion | undefined): Promise<void>
  readonly messageMarks?: import('../local-message-marks.js').LocalMessageMarkStore
  readonly personImpact?: import('../local-person-impact.js').LocalPersonImpactStore
  readonly selfFeed?: import('../self-feed-cache.js').SelfFeedCache
  readonly commonGroups?: import('../common-groups.js').CommonGroupStore
  readonly teamTimeline?: import('../team-timeline-cache.js').TeamTimelineCache
  readonly readReceipts?: import('../local-read-receipts.js').LocalReadReceiptCache
  readonly mediaThumbnails?: import('../media-thumbnail-cache.js').MediaThumbnailStorePort
  readRecordingSpeakerCache?(scope: string, userId: number): Promise<import('../types.js').ArkmeRecordingSpeakerCandidate[] | undefined>
  writeRecordingSpeakerCache?(scope: string, userId: number, candidates: import('../types.js').ArkmeRecordingSpeakerCandidate[]): Promise<void>
  clearRecordingSpeakerCache?(scope: string, userId: number): Promise<void>
  readDirectoryCache?(userId: number): Promise<import('../types.js').ArkmeSourceList | undefined>
  writeDirectoryCache?(userId: number, page: import('../types.js').ArkmeSourceList): Promise<void>
  readAvatarCacheEntry?(userId: number, imageRef: string, maxAgeMillis?: number): Promise<{ image: import('../types.js').ArkmeImageBytes; touchedAt: number } | undefined>
  readAvatarCache?(userId: number, imageRef: string, maxAgeMillis?: number): Promise<import('../types.js').ArkmeImageBytes | undefined>
  deleteAvatarCache?(userId: number, imageRef: string): Promise<void>
  writeAvatarCache?(userId: number, imageRef: string, image: import('../types.js').ArkmeImageBytes): Promise<void>
  selfRoleAvatarLocalRef?(userId: number, fileAssetUid: string): Promise<string | undefined>
  forgetCachedMembers?(userId: number, group: string, refs: readonly string[]): Promise<void>
  readBotDisplayCache?(scope: string): Promise<readonly import('../chat-sender-display.js').BotDisplayCacheEntry[]>
  writeBotDisplayCache?(scope: string, entries: readonly import('../chat-sender-display.js').BotDisplayCacheEntry[]): Promise<void>
  clearPublicPeople?(environment: string, viewer: number, target?: number): Promise<void>
  cachedPublicPerson?(environment: string, viewer: number, target: number): Promise<import('../public-person-cache.js').PublicPersonSnapshot | undefined>
  cachePublicPeople?(environment: string, viewer: number, entries: readonly import('../public-person-cache.js').PublicPersonSnapshot[], missing: readonly number[], observedAt: number): Promise<void>
  cachedConversationMembers?(userId: number, group: string): Promise<import('../types.js').ArkmeConversationMemberCache | undefined>
  mergeConversationMembers?(userId: number, group: string, page: import('../types.js').ArkmeConversationMemberUpdate): Promise<void>
  clearConversationMembers?(userId: number, group: string): Promise<void>
  uniqueCode(): Promise<string>
  cachedSnapshot(userId: number): Promise<ArkmeCachedSnapshot>
  cacheSummary(userId: number, summary: ArkmeSelfSummary): Promise<void>
  cachePage(userId: number, page: ArkmeSelfRecordList, requestCursor?: ArkmeRecordCursor): Promise<void>
  queryCached(
    userId: number,
    options: { query?: string; limit: number; beforeMillis?: number },
  ): Promise<ArkmeCachedQueryResult>
  revision(userId: number): Promise<number>
  cachedProfile(userId: number): Promise<ArkmeUserProfileSnapshot>
  cacheProfile(userId: number, profile: ArkmeUserProfile): Promise<ArkmeUserProfileSnapshot>
  listPending(userId: number, page?: { environment?: string; limit: number; before: import('../self-feed-cursor.js').SelfFeedBoundary | undefined }): Promise<ArkmePendingWrite[]>
  putPending(userId: number, pending: ArkmePendingWrite): Promise<void>
  updatePendingSendAt?(userId: number, recordUid: string, expectedSendAtMillis: number, nextSendAtMillis: number): Promise<boolean>
  discardPending(userId: number, pending: ArkmePendingWrite): Promise<void>
  markAttempt(userId: number, recordUid: string, error: string): Promise<void>
  markSynced(userId: number, recordUid: string, status: number, sendAtMillis?: number): Promise<void>
  listExtensionReviewOperations(userId: number): Promise<ArkmeExtensionReviewOperation[]>
  putExtensionReviewOperation(userId: number, operation: ArkmeExtensionReviewOperation): Promise<void>
  markExtensionReviewOperation(
    userId: number,
    clientMutationId: string,
    state: ArkmeExtensionReviewOperation['state'],
    error?: string,
  ): Promise<void>
  removeExtensionReviewOperation(userId: number, clientMutationId: string): Promise<void>
  getLongArticleDraft(userId: number, sourceRef: string, itemUid?: string, draftScope?:string): Promise<ArkmeLongArticleDraft | undefined>
  putLongArticleDraft(userId: number, draft: ArkmeLongArticleDraft): Promise<void>
  removeLongArticleDraft(userId: number, sourceRef: string, itemUid?: string, expectedRecordUid?: string, draftScope?:string): Promise<void>
  getRecordReeditDraft(
    userId: number,
    sourceIdentityKey: string,
    itemUid: string,
  ): Promise<ArkmeRecordReeditDraft | undefined>
  putRecordReeditDraft(
    userId: number,
    draft: Omit<ArkmeRecordReeditDraft, 'draftRevision'>,
    expectedRevision?: number,
  ): Promise<ArkmeRecordReeditDraft>
  recordReeditFileRefs(userId: number): Promise<string[]>
  listRecordReeditSubmissions(userId: number): Promise<import('../record-reedit-contract.js').ArkmeRecordReeditSubmission[]>
  acknowledgeRecordReeditSubmission(userId: number, identity: string, submissionId: string, version: number): Promise<void>
  discardRecordReeditCandidate(userId: number, sourceIdentityKey: string, itemUid: string, expectedRevision: number): Promise<boolean>
  putRecordReeditSubmission(userId: number, job: import('../record-reedit-contract.js').ArkmeRecordReeditSubmission, expectedId?: string): Promise<void>
  removeRecordReeditDraft(
    userId: number,
    sourceIdentityKey: string,
    itemUid: string,
    expectedRevision: number,
    expectedCandidate?: ArkmeRecordReeditDraft,
  ): Promise<boolean>
  importTasks?: import('../recording-import-task-outbox.js').ImportTaskStorage['importTasks']
  listRecordingImportJobs(userId: number): Promise<RecordingImportJob[]>
  recordingImportStrategies?(scope: string, tasks: Array<{ taskId: string; strategy?: import('../recording-strategy-contract.js').RecordingStrategy }>, signal?: AbortSignal): Promise<Record<string, import('../recording-strategy-contract.js').RecordingStrategy>>
  recordingImportSourceTags?(scope: string, tasks: Array<{ taskId: string; sourceTag?: string | null }>, signal?: AbortSignal): Promise<Record<string, string>>
  planRecordingToolBatch?(scope: string, candidates: Array<{ key: string; isNew: boolean; strategy?: import('../recording-strategy-contract.js').RecordingStrategy }>, timeZone: string, signal?: AbortSignal): Promise<Record<string, import('../recording-tool-batch.js').RecordingToolBatchMember>>
  listAllRecordingImportJobs(): Promise<RecordingImportJob[]>
  getRecordingImportJob(userId: number, jobId: string): Promise<RecordingImportJob | undefined>
  putRecordingImportJob(userId: number, job: RecordingImportJob): Promise<void>
  admitRecordingImportJob(
    userId: number,
    job: RecordingImportJob,
    signal?: AbortSignal,
  ): Promise<RecordingImportAdmission>
  replaceRecordingImportJob(userId: number, job: RecordingImportJob, expectedRevision: number, signal?: AbortSignal): Promise<boolean>
  removeRecordingImportJob(userId: number, jobId: string): Promise<void>
}

export interface ArkmeServiceConfig {
  appVersion?: string
  environment: ArkmeEnvironment
  dshRemoteRealtimeBaseUrl?: string
  authBaseUrl: string
  subjectBaseUrl: string
  recordBaseUrl: string
  dataBaseUrl?: string
  teamBaseUrl?: string
  chatBaseUrl: string
  botBaseUrl: string
  imBaseUrl: string
  webrtcBaseUrl: string
  worldBaseUrl: string
  relationBaseUrl: string
  intelligentBaseUrl: string
  memoryCoreBaseUrl?: string
  routePath: string
  audioBaseUrl: string
  deviceBaseUrl?: string
  pushBaseUrl?: string
  openApiBaseUrl?: string
  extensionPublishBaseUrl?: string
  requestTimeoutMs: number
  maxTextLength: number
  geetestCaptchaId: string
  baiduMapBrowserAk?: string
  relatedRecordingsEnabled?: boolean
  interwovenMomentsEnabled: boolean
  /** Explicit rollback only; never fall back automatically after a view-query error. */
  selfCalendarViewsEnabled?: boolean
  recordingWorkbenchEnabled?: boolean
  chatMemberJoinEventsEnabled?: boolean
  docsBaseUrl?: string
  docsApiBaseUrl?: string
  shareWebsite?: string
  richMediaRenderEnabled?: boolean
  markdownQuickNotesEnabled?: boolean
  markdownLongArticlesEnabled?: boolean
  richMediaSendEnabled?: boolean
  maxUploadBytes?: number
  recordingImportDirectory?: string
  fileStateDirectory?: string
  recordManifestImportEnabled?: boolean
  runtimeCapabilities?: () => Partial<ArkmeProviderCapabilities['features']>
}

export type FetchLike = typeof fetch

interface ArkmeEnvelope<T> {
  code: number
  message?: string
  data?: T
  error?: unknown
}

type ArkmePostBody = Record<string, unknown> | FormData

export interface ArkmeRemoteRequestOptions {
  /** Exact top-level decimal-string IDs declared by this owner protocol. */
  stringIdFields?:readonly string[]
  /** Explicit Chat source frame; Host-only and never part of a consumer DTO. */
  chatAccessRef?: string
  chatMessageActionsV2?: boolean
  /** Inspect structured owner errors at a feature compatibility boundary. */
  preserveAudioHttpError?: boolean
  /** Preserve non-2xx JSON error bodies (including `error_code` / `msg`) on record/service POST routes. */
  preserveHttpError?: boolean
  /** Treat HTTP 403 business denials (without `X-Jotmo-Auth-Failure: session_ended`) as business errors rather than auth expiry. */
  preserveForbiddenError?: boolean
  /** Optional extra headers (e.g. `X-Arkme-MiniApp-Bridge: 1`), never overriding Authorization/Content-Type. */
  extraHeaders?: Readonly<Record<string, string>>
  /** Reserved for realtime message projection; only exact read routes are eligible. */
  traffic?: 'message-sync'
  lane?: ArkmeRequestLane
  service?: ArkmeRequestService
  scope?: string
  key?: string
  cacheMs?: number
  failureCooldownMs?: number
  /** Per-request owner budget, shared by transport and read recovery. */
  requestTimeoutMs?: number
  bypassCache?: boolean
  bypassInFlight?: boolean
  /** Cancel a shared read transport once its last subscriber leaves. */
  cancelWhenUnobserved?: boolean
  /** Optional writes may avoid publishing service-wide cooldowns; existing admission limits still apply. */
  publishServiceCooldown?: boolean
  /** Mark only transport outcomes where a mutation may have reached its owner without a usable acknowledgement. */
  trackWriteOutcome?: boolean
  /** Optional account guard verified after reading or refreshing session tokens before dispatch. */
  expectedUserId?: number
}

const GROUP_MODERATION_RESTRICTION_MESSAGES: Readonly<Record<string, string>> = {
  GROUP_MODERATION_MENTION_ALL_RESTRICTED: '因近期多次因群内消息违规被移出并撤回，暂不可使用 @所有人',
  GROUP_MODERATION_APPROVAL_REQUIRED: '因近期多次群聊违规记录，已转为群主审批，请等待审核',
  GROUP_MODERATION_FEATURE_RESTRICTED: '因近期多次群内违规被移出并撤回，当前账号加群与陌生私聊功能受限',
}

function resolveGroupModerationRestrictionError(
  envelope: ArkmeEnvelope<unknown> | undefined,
  httpStatus: number,
  retryAfter?: number,
): ArkmeUpstreamResponseError | undefined {
  if (!envelope || typeof envelope !== 'object') return undefined
  const data = objectValue(envelope.data)
  const reason = stringValue(data.reason).trim()
    || stringValue(data.error_code).trim()
    || stringValue((envelope as unknown as Record<string, unknown>).reason).trim()
  const fallback = GROUP_MODERATION_RESTRICTION_MESSAGES[reason]
  if (fallback === undefined) return undefined
  const message = stringValue(data.message).trim() || clippedText(envelope.message, 1_000) || fallback
  return new ArkmeUpstreamResponseError(
    reason,
    message,
    false,
    httpStatus,
    envelope.data,
    {
      reason,
      upstreamStatus: httpStatus,
      ...(retryAfter === undefined ? {} : { retryAfterMillis: retryAfter }),
    },
  )
}

const CLIENT_BRIDGE_NEGOTIATION_PATHS = new Set<string>([
  '/api/v1/extensions/resolve-install',
])

function resolveClientBridgeUpgradeRequiredError(
  envelope: (ArkmeEnvelope<unknown> & { msg?: unknown; reason_code?: unknown }) | undefined,
  httpStatus: number,
  path: string,
  retryAfter?: number,
): ArkmeUpstreamResponseError | undefined {
  if (httpStatus !== 426) {
    return undefined
  }
  const rawEnvelope = objectValue(envelope)
  const data = objectValue(rawEnvelope.data)
  const reasonCode = stringValue(data.reason_code).trim()
    || stringValue(rawEnvelope.reason_code).trim()
  if (reasonCode !== '' && reasonCode !== CLIENT_BRIDGE_VERSION_TOO_OLD_REASON) {
    return undefined
  }
  const explicitErrorCode = stringValue(rawEnvelope.error_code).trim()
    || stringValue(data.error_code).trim()
  if (reasonCode === '' && explicitErrorCode !== '' && explicitErrorCode !== CLIENT_BRIDGE_VERSION_TOO_OLD_REASON) {
    return undefined
  }
  if (reasonCode === '' && !CLIENT_BRIDGE_NEGOTIATION_PATHS.has(path)) {
    return undefined
  }
  const effectiveReasonCode = CLIENT_BRIDGE_VERSION_TOO_OLD_REASON
  const serviceCode = typeof envelope?.code === 'number' && Number.isFinite(envelope.code)
    ? envelope.code
    : undefined
  const rawMessage = clippedText(envelope?.message ?? rawEnvelope.msg, 1_000)
  console.warn('dsh-arkme: client_bridge_version_too_old', {
    path,
    status: httpStatus,
    ...(serviceCode === undefined ? {} : { serviceCode }),
    reasonCode: effectiveReasonCode,
  })
  return new ArkmeUpstreamResponseError(
    effectiveReasonCode,
    formatClientBridgeUpgradeMessage(rawMessage),
    false,
    httpStatus,
    envelope?.data ?? { reason_code: effectiveReasonCode },
    {
      reason: effectiveReasonCode,
      upstreamStatus: httpStatus,
      ...(retryAfter === undefined ? {} : { retryAfterMillis: retryAfter }),
    },
  )
}

function stableReadParameters(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableReadParameters).join(',')}]`
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stableReadParameters(v)}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

function readRecoveryDelay(error: unknown, attempt: number): number | undefined {
  if (!(error instanceof ArkmePluginError) || !error.retryable) return undefined
  // 明确的技术失败才重放；未知业务码不能按数值大小猜测。
  if (!['arkme-code-1002', 'arkme-timeout', 'arkme-network-error', 'arkme-http-error', 'team-openapi-unavailable'].includes(error.code)) return undefined
  return (error.retryAfterMillis ?? Math.min(2_000, 250 * 2 ** Math.max(0, attempt - 1))) + Math.floor(Math.random() * 75)
}

const INTELLIGENT_RETRYABLE_ENVELOPE_CODES = new Set([1002, 1105, 1203, 1205, 42901, 50301])

function isRetryableUpstreamEnvelopeCode(
  baseUrl: string,
  chatBaseUrl: string,
  intelligentBaseUrl: string,
  code: number,
  service?: ArkmeRequestService,
): boolean {
  if (service === 'chat' || (service === undefined && baseUrl === chatBaseUrl)) {
    return code === 1002
  }
  if (service === 'intelligent' || (service === undefined && baseUrl === intelligentBaseUrl)) {
    return (code >= 500 && code < 600) || INTELLIGENT_RETRYABLE_ENVELOPE_CODES.has(code)
  }
  return code !== 1004 && code >= 500
}

function readFailureCoolsRoute(error: unknown): boolean {
  return error instanceof ArkmePluginError && (error.retryScope === 'route' || error.upstreamStatus === 429)
}

export interface ArkmeOwnerReadPort {
  runOwnerRead<T>(route: string, parameters: Record<string, unknown>, operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>
  withOwnerReadInvalidation<T>(route: string, operation: () => Promise<T>): Promise<T>
}

function exhaustedRead(error: unknown, attempts: number): ArkmePluginError {
  const known = error instanceof ArkmePluginError ? error : new ArkmePluginError('arkme-timeout', '读取超时，请稍后重试', true, 504)
  return new ArkmePluginError(known.code, known.message, known.retryable, known.httpStatus, {
    cause: known, ...known, recovery: { owner: 'host', attempts, exhausted: true },
  })
}

function remoteWriteOutcomeUnknown(error: ArkmePluginError): boolean {
  if (['arkme-network-error', 'arkme-timeout', 'arkme-response-invalid'].includes(error.code)) return true
  return error.upstreamStatus === 408
    || (error.upstreamStatus !== undefined && error.upstreamStatus >= 500)
}

function withUnknownWriteOutcome(error: ArkmePluginError): ArkmePluginError {
  if (error.writeOutcomeUnknown === true && error.writeOutcome === 'unknown') return error
  return new ArkmePluginError(error.code, error.message, error.retryable, error.httpStatus, {
    cause: error,
    writeOutcomeUnknown: true,
    writeOutcome: 'unknown',
    ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
    ...(error.retryAfterMillis === undefined ? {} : { retryAfterMillis: error.retryAfterMillis }),
  })
}

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function knownStringValue<T extends string>(value: unknown, allowed: ReadonlySet<T>): T | undefined {
  return typeof value === 'string' && allowed.has(value as T) ? value as T : undefined
}

export function clippedText(value: unknown, limit = 4_000): string {
  const text = stringValue(value).trim()
  return text.length > limit ? `${text.slice(0, limit)}…[已截断]` : text
}

export function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

export async function fetchWithRuntimePool(
  runtime: Pick<ServiceRuntime, 'fetchImpl'> & Partial<Pick<ServiceRuntime, 'fetchOnPool'>>,
  pool: ArkmeHttpPool,
  url: string | URL,
  init: ArkmePooledRequestInit = {},
): Promise<Response> {
  if (typeof runtime.fetchOnPool === 'function') {
    return await runtime.fetchOnPool(pool, url, init)
  }
  return await fetchOnArkmePool(runtime.fetchImpl, pool, url, init)
}

export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, '')}${path}`
}

/** Detach a stopped consumer without cancelling another caller's shared refresh. */
export function waitForSharedRequest<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  return new Promise<T>((resolve, reject) => {
    const aborted = () => {
      signal.removeEventListener('abort', aborted)
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    promise.then(value => {
      signal.removeEventListener('abort', aborted)
      resolve(value)
    }, error => {
      signal.removeEventListener('abort', aborted)
      reject(error)
    })
    if (signal.aborted) aborted()
    else signal.addEventListener('abort', aborted, { once: true })
  })
}

const readConcurrencyOnly = { ratePerSecond: Number.MAX_SAFE_INTEGER, burst: Number.MAX_SAFE_INTEGER }

export class ServiceRuntime {
  private orderedChatSendVersion = 0
  private readonly orderedChatSends = new OrderedChatSends(entries => this.dispatchOrderedChatSends(entries))
  orderedChatSendsReady(): boolean { return this.orderedChatSendVersion === 1 }
  runOrderedChatSends(actions: readonly (() => Promise<void>)[]): Promise<void> { return this.orderedChatSends.run(actions) }
  private memberCacheRevision = 0
  memberCacheEpoch(): number { return this.memberCacheRevision }
  // A conservative runtime-wide fence drops old cache fills after confirmed member mutations.
  invalidateMemberCache(): void { this.memberCacheRevision += 1 }
  private readonly readPriority = new AsyncLocalStorage<'interactive-read' | 'background-read'>()
  runWithReadPriority<T>(lane: 'interactive-read' | 'background-read', operation: () => Promise<T>): Promise<T> {
    return this.readPriority.run(lane, operation)
  }
  readonly requestCoordinator: ArkmeRequestCoordinator
  // Media holds permits until body completion, independently of short JSON reads.
  private readonly mediaStreamCoordinator = new ArkmeRequestCoordinator({
    maxConcurrent: 12, maxQueued: 256,
    laneLimits: {
      'interactive-read': { ...readConcurrencyOnly, maxConcurrent: 12 },
      'background-read': { ...readConcurrencyOnly, maxConcurrent: 4 },
      image: { ...readConcurrencyOnly, maxConcurrent: 12 },
    },
    defaultServiceLimit: { ...readConcurrencyOnly, maxConcurrent: 12 },
    serviceLimits: {
      audio: { ...readConcurrencyOnly, maxConcurrent: 4 },
      chat: { ...readConcurrencyOnly, maxConcurrent: 4 },
      record: { ...readConcurrencyOnly, maxConcurrent: 12 },
    },
    defaultRouteLimit: { ...readConcurrencyOnly, maxConcurrent: 12 },
  })
  // One bounded pool for message bodies and their awaited projection reads.
  // Background member rosters and other UI reads never inherit this context.
  private readonly messageSyncCoordinator = new ArkmeRequestCoordinator({
    maxConcurrent: 4, maxQueued: 128,
    laneLimits: { 'interactive-read': readConcurrencyOnly, 'background-read': readConcurrencyOnly },
    defaultServiceLimit: readConcurrencyOnly,
    defaultRouteLimit: { ...readConcurrencyOnly, maxConcurrent: 4 },
  })
  private readonly messageSyncLane = new AsyncLocalStorage<'interactive-read' | 'background-read'>()
  private readonly refreshInFlightByUserId = new Map<number, { refreshToken: string; promise: Promise<ArkmeSessionCredentials> }>()
  private readonly accountSessions: ArkmeAccountSessionOwner
  private pendingBindingSession: ArkmeSessionCredentials | undefined

  constructor(
    readonly config: ArkmeServiceConfig,
    readonly sessionStore: ArkmeSessionStore,
    readonly stateStore: StateStore,
    readonly fetchImpl: FetchLike = fetch,
    readonly pendingSessionStore?: ArkmeSessionStore,
    accountSessions?: ArkmeAccountSessionOwner,
  ) {
    this.accountSessions = accountSessions ?? new ArkmeAccountSessionOwner(sessionStore)
    const chatBaseUrl = config.chatBaseUrl?.replace(/\/+$/, '')
    // Chat allows five list reads per second per account across devices. Keep
    // headroom and pace actual transports, including retries and other list readers.
    this.requestCoordinator = new ArkmeRequestCoordinator({
      maxConcurrent: 12, maxQueued: 512,
      laneLimits: {
        'interactive-read': { ...readConcurrencyOnly, maxConcurrent: 6 },
        'background-read': { ...readConcurrencyOnly, maxConcurrent: 6 },
        image: { ...readConcurrencyOnly, maxConcurrent: 8 },
      },
      defaultServiceLimit: { ...readConcurrencyOnly, maxConcurrent: 6, maxBackgroundConcurrent: 2 },
      serviceLimits: {
        oss: { ...readConcurrencyOnly, maxConcurrent: 8 },
      },
      defaultRouteLimit: { ...readConcurrencyOnly, maxConcurrent: 4 },
      ...(chatBaseUrl ? { routeLimits: {
        [`${chatBaseUrl}/api/v1/chats/list`]: { maxConcurrent: 1, ratePerSecond: 4, burst: 1 },
      } } : {}),
    })
  }

  async startAccountScope(): Promise<void> { await this.accountSessions.start() }
  attachGuestConversationProbe(probe: () => Promise<boolean>): void { this.accountSessions.attachGuestConversationProbe(probe) }
  accountScopeReady(): boolean { return this.accountSessions.ready() }
  subscribeAccountScope(listener: () => void): () => void { return this.accountSessions.subscribe(listener) }
  async accountScopedSession(): Promise<ArkmeSessionCredentials | undefined> {
    await this.accountSessions.start()
    return await this.accountSessions.scopedSession()
  }
  async writeSession(session: ArkmeSessionCredentials): Promise<void> { await this.accountSessions.write(session) }
  async deleteSession(): Promise<void> { await this.accountSessions.delete() }
  async deleteSessionIfCurrent(expected: ArkmeSessionCredentials): Promise<boolean> {
    return await this.accountSessions.deleteIfCurrent(expected)
  }
  async activatePendingBindingSession(expected: ArkmeSessionCredentials): Promise<void> {
    await this.accountSessions.write(expected, async () => {
      const current = await this.sessionStore.read()
      // Concurrent status readers may already have activated this exact login.
      if (current?.userId === expected.userId && current.refreshToken === expected.refreshToken) return false
      if (!this.isPendingBindingSession(expected) || current !== undefined) {
        throw new ArkmePluginError('login-context-changed', '登录账号已变化，请重试当前操作', true, 409)
      }
      return true
    })
    if (this.isPendingBindingSession(expected)) await this.clearPendingBindingSession()
  }

  async moveSessionToPendingBinding(expected: ArkmeSessionCredentials): Promise<boolean> {
    return await this.accountSessions.deleteIfCurrent(expected, async current => {
      await this.writePendingBindingSession(current)
    })
  }

  requestStats(): Record<string, ArkmeRequestStats> {
    const totals = this.requestCoordinator.snapshotStats()
    for (const [key, stats] of Object.entries(this.messageSyncCoordinator.snapshotStats())) {
      const previous = totals[key]
      if (!previous) totals[key] = stats
      else for (const metric of Object.keys(stats) as Array<keyof ArkmeRequestStats>) previous[metric] += stats[metric]
    }
    return totals
  }

  requestScope(userId: number | undefined): string {
    return userId !== undefined && Number.isSafeInteger(userId) && userId > 0 ? `user:${String(userId)}` : 'public'
  }

  private readonly readRevisions = new Map<string, number>()
  readRevision(scope: string): number { return this.readRevisions.get(scope) ?? 0 }

  private readonly calendarRevisions = new Map<string, { epoch: number; revision: number; dates: Map<number, number> }>()
  private calendarVersion(scope: string) {
    let value = this.calendarRevisions.get(scope)
    if (!value) { value = { epoch: 0, revision: 0, dates: new Map() }; this.calendarRevisions.set(scope, value) }
    return value
  }
  calendarReadRevision(scope: string, start: string, end: string, timezone: string): string {
    const value = this.calendarVersion(scope)
    const format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone === 'local' ? undefined : timezone,
      year: 'numeric', month: '2-digit', day: '2-digit' })
    let revision = 0
    for (const [stamp, changed] of value.dates) {
      const day = format.format(new Date(stamp))
      if (day >= start && day <= end) revision = Math.max(revision, changed)
    }
    return `${value.epoch}:${revision}`
  }
  /** Chat deltas invalidate only affected composite month results (in any timezone). */
  invalidateCalendarDates(scope: string, stamps: number[]): void {
    const dates = [...new Set(stamps.filter(stamp => Number.isFinite(stamp) && stamp > 0))]
    if (!dates.length) { this.invalidateKey(scope, 'calendar:'); return }
    const value = this.calendarVersion(scope)
    if (value.dates.size + dates.length > 256) { value.epoch++; value.dates.clear() }
    for (const stamp of dates) value.dates.set(stamp, ++value.revision)
    this.readRevisions.set(scope, this.readRevision(scope) + 1)
    this.requestCoordinator.invalidateKey(scope, 'calendar:')
    this.requestCoordinator.invalidateKey(scope, 'owner-read:')
    this.messageSyncCoordinator.invalidateKey(scope, 'owner-read:')
  }

  async withOwnerReadInvalidation<T>(route: string, operation: () => Promise<T>): Promise<T> {
    const session = await this.requireSession()
    try {
      // 只执行一次写入；未知写结果也需让后续查询回到 owner，不加入写前的 flight。
      return await operation()
    } finally {
      this.invalidateOwnerRead(this.requestScope(session.userId), route)
    }
  }

  invalidateOwnerRead(scope: string, route: string): void {
    this.requestCoordinator.invalidateKey(scope, `owner-read:${route}:`)
    this.messageSyncCoordinator.invalidateKey(scope, `owner-read:${route}:`)
  }

  async runOwnerRead<T>(route: string, parameters: Record<string, unknown>, operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return await this.ownerRead(route, parameters, operation, signal, 'transport')
  }

  /** Only for composites whose child requests already pass through transport admission. */
  async runBackgroundMessageProjection<T>(operation: () => Promise<T>): Promise<T> { return this.messageSyncLane.run('background-read', operation) }

  async runCompositeOwnerRead<T>(route: string, parameters: Record<string, unknown>, operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, lane: 'interactive-read' | 'background-read' = 'interactive-read'): Promise<T> {
    return await this.ownerRead(route, parameters, operation, signal, 'route-only', lane)
  }

  private async ownerRead<T>(route: string, parameters: Record<string, unknown>, operation: (signal: AbortSignal) => Promise<T>, signal: AbortSignal | undefined, admission: 'transport' | 'route-only', lane: 'interactive-read' | 'background-read' = 'interactive-read'): Promise<T> {
    const session = await this.requireSession()
    const assertCurrentAccount = async (operationSignal: AbortSignal): Promise<void> => {
      operationSignal.throwIfAborted()
      const current = await this.accountScopedSession()
      operationSignal.throwIfAborted()
      // 独立凭据 owner 也必须绑定本次读取的登录身份；短 token 刷新不改变该身份。
      if (current?.userId !== session.userId || current.refreshToken !== session.refreshToken) {
        throw new ArkmePluginError('read-account-changed', '登录账号或凭据已变化，请重新读取', false, 409)
      }
    }
    const messageSync = admission === 'route-only' && route === 'chat.timeline.window'
    return await (messageSync ? this.messageSyncCoordinator : this.requestCoordinator).run({
      scope: this.requestScope(session.userId), lane: this.readPriority.getStore() ?? lane, service: 'extension',
      admission,
      route, key: `owner-read:${route}:${stableReadParameters(parameters)}`, cancelWhenUnobserved: true,
      ...(messageSync && conversationReadTracing() ? { onQueue: bindConversationRead<[event: 'enter' | 'start' | 'cancel' | 'join', detail: Record<string, string | number | boolean>]>((event, detail) => {
        if (event !== 'enter') noteConversationRead('owner-admission', event)
        if (typeof detail.queueWaitMs === 'number') recordConversationReadPhase('owner-queue', detail.queueWaitMs)
      }) } : {}),
      ...(signal === undefined ? {} : { signal }),
      operation: async operationSignal => {
        await assertCurrentAccount(operationSignal)
        const result = await (messageSync ? this.messageSyncLane.run(lane, () => operation(operationSignal)) : operation(operationSignal))
        await assertCurrentAccount(operationSignal)
        return result
      },
      recovery: { maxAttempts: 3, deadlineMs: this.config.requestTimeoutMs, delay: readRecoveryDelay, coolsRoute: readFailureCoolsRoute, exhausted: exhaustedRead,
        timeout: () => new ArkmePluginError('arkme-timeout', '读取超时，请稍后重试', true, 504) },
    })
  }

  invalidateScope(scope: string): void {
    const calendar = this.calendarVersion(scope)
    calendar.epoch++; calendar.dates.clear()
    this.readRevisions.set(scope, this.readRevision(scope) + 1)
    this.requestCoordinator.invalidateScope(scope)
    this.messageSyncCoordinator.invalidateScope(scope)
    this.mediaStreamCoordinator.invalidateScope(scope)
  }

  invalidateKey(scope: string, key: string): void {
    if (key.startsWith('calendar:')) {
      const calendar = this.calendarVersion(scope)
      calendar.epoch++; calendar.dates.clear()
    }
    this.readRevisions.set(scope, this.readRevision(scope) + 1)
    this.requestCoordinator.invalidateKey(scope, key)
    this.messageSyncCoordinator.invalidateKey(scope, key)
    // 既有业务 owner 的写后失效同样作用于统一原始读取；旧调用者仍可结束，新读不加入旧 flight。
    this.requestCoordinator.invalidateKey(scope, 'owner-read:')
    this.messageSyncCoordinator.invalidateKey(scope, 'owner-read:')
  }

  dispose(): void {
    this.refreshInFlightByUserId.clear()
    this.calendarRevisions.clear()
    this.requestCoordinator.dispose()
    this.messageSyncCoordinator.dispose()
    this.mediaStreamCoordinator.dispose()
  }

  async requireSession(): Promise<ArkmeSessionCredentials> {
    const session = await this.accountScopedSession()
    if (session === undefined) {
      throw new ArkmePluginError('login-required', '请先登录 Arkme', false, 401)
    }
    return session
  }

  async requireAuthFlowSession(): Promise<ArkmeSessionCredentials> {
    const session = await this.sessionStore.read() ?? await this.readPendingBindingSession()
    if (session === undefined) {
      throw new ArkmePluginError('login-required', '请先登录 Arkme', false, 401)
    }
    return session
  }

  isPendingBindingSession(session: ArkmeSessionCredentials): boolean {
    return this.pendingBindingSession?.userId === session.userId
      && this.pendingBindingSession.refreshToken === session.refreshToken
  }

  async readPendingBindingSession(): Promise<ArkmeSessionCredentials | undefined> {
    if (this.pendingBindingSession !== undefined) return this.pendingBindingSession
    const session = await this.pendingSessionStore?.read()
    this.pendingBindingSession = session
    return session
  }

  async writePendingBindingSession(session: ArkmeSessionCredentials): Promise<void> {
    await this.pendingSessionStore?.write(session)
    this.pendingBindingSession = session
  }

  async clearPendingBindingSession(): Promise<void> {
    this.pendingBindingSession = undefined
    await this.pendingSessionStore?.delete()
  }

  clearRefreshForUser(userId: number): void {
    this.refreshInFlightByUserId.delete(userId)
  }

  async refreshAccessToken(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeSessionCredentials> {
    signal?.throwIfAborted()
    const existing = this.refreshInFlightByUserId.get(session.userId)
    if (existing?.refreshToken === session.refreshToken) return await waitForSharedRequest(existing.promise, signal)
    const pendingBinding = this.isPendingBindingSession(session)
    const contextChanged = () => new ArkmePluginError('login-context-changed', '登录账号或凭据已变化，请重试当前操作', false, 409)
    const refresh = (async () => {
      try {
        const data = await this.post<Record<string, unknown>>(
          this.config.authBaseUrl,
          '/api/public/v1/auth/new-short',
          {},
          session.refreshToken,
          [200],
          undefined,
          false,
          {
            scope: this.requestScope(session.userId),
            lane: 'auth',
            service: 'auth',
            key: `token-refresh:${createHash('sha256').update(session.refreshToken).digest('hex')}`,
            failureCooldownMs: 2_000,
          },
        )
        const accessToken = stringValue(data.access_token)
        if (accessToken === '') {
          throw new ArkmePluginError('refresh-contract-invalid', 'Arkme 登录刷新响应不完整', true, 502)
        }
        const updated = { ...session, accessToken }
        if (pendingBinding) {
          if (!this.isPendingBindingSession(session)) throw contextChanged()
          await this.writePendingBindingSession(updated)
        } else if (!await this.accountSessions.updateAccessToken(session, accessToken)) throw contextChanged()
        return updated
      } catch (error) {
        if (error instanceof ArkmePluginError
          && ['arkme-code-1004', 'auth-http-401', 'auth-http-403'].includes(error.code)) {
          if (pendingBinding) {
            if (!this.isPendingBindingSession(session)) throw contextChanged()
            await this.clearPendingBindingSession()
          } else if (!await this.accountSessions.deleteIfCurrent(session)) throw contextChanged()
          // 1004 是通用“账号不可用”，也覆盖注销等既有状态，不能在客户端臆断为封禁。
          if (error.code === 'arkme-code-1004') throw new ArkmePluginError('account-unavailable', '当前即我账号暂不可用', false, 403)
          throw new ArkmePluginError('login-expired', 'Arkme 登录已失效，请重新登录', false, 401)
        }
        throw error
      }
    })().finally(() => {
      if (this.refreshInFlightByUserId.get(session.userId)?.promise === refresh) {
        this.refreshInFlightByUserId.delete(session.userId)
      }
    })
    this.refreshInFlightByUserId.set(session.userId, { refreshToken: session.refreshToken, promise: refresh })
    // Account cleanup may need this consumer to stop before deleting credentials.
    // Keep the refresh/cleanup owned by the shared flight, not its first waiter.
    return await waitForSharedRequest(refresh, signal)
  }

  private requestService(baseUrl: string): ArkmeRequestService {
    const normalized = baseUrl.replace(/\/+$/, '')
    const services: Array<[string, ArkmeRequestService]> = [
      [this.config.authBaseUrl, 'auth'],
      ...(this.config.dataBaseUrl === undefined || this.config.dataBaseUrl.trim() === ''
        ? []
        : [[this.config.dataBaseUrl, 'data'] as [string, ArkmeRequestService]]),
      [this.config.chatBaseUrl, 'chat'],
      ...(this.config.teamBaseUrl ? [[this.config.teamBaseUrl, 'team'] as [string, ArkmeRequestService]] : []),
      [this.config.recordBaseUrl, 'record'],
      [this.config.audioBaseUrl, 'audio'],
      [this.resolveDeviceBaseUrl(), 'device'],
      ...(this.config.deviceBaseUrl ? [[this.config.deviceBaseUrl, 'device'] as [string, ArkmeRequestService]] : []),
      [this.config.worldBaseUrl, 'world'],
      [this.config.relationBaseUrl, 'relation'],
      [this.config.intelligentBaseUrl, 'intelligent'],
      [this.config.webrtcBaseUrl, 'webrtc'],
    ]
    return services.find(([candidate]) => candidate.replace(/\/+$/, '') === normalized)?.[1] ?? 'other'
  }

  private remoteServiceCooldownMs(error: unknown): number {
    if (!(error instanceof ArkmePluginError)
      || ['auth-http-401', 'auth-http-403', 'login-expired'].includes(error.code)) return 0
    if (error.upstreamStatus === 429 || error.upstreamStatus === 503) {
      return Math.max(1_000, error.retryAfterMillis ?? 5_000)
    }
    return 0
  }

  private registeredRead(baseUrl: string, path: string): boolean {
    if (baseUrl === this.config.authBaseUrl && path === '/api/v1/auth/get-public-users-by-ids') return true
    if (baseUrl === this.config.authBaseUrl && new Set([
      '/api/v1/dsh-remote/desktops/list', '/api/v1/dsh-remote/sessions/account-list', '/api/v1/dsh-remote/workspaces/list',
    ]).has(path)) return true
    if (baseUrl === this.config.chatBaseUrl && new Set([
      '/api/v1/chats/extensions/summaries/batch', '/api/v1/chats/extensions/subtree/page', '/api/v1/chats/records/revisions/query',
      '/api/v1/chats/recording-favorites/status', '/api/v1/chats/recording-favorites/page', '/api/v1/chats/recording-favorites/detail',
      '/api/v1/chats/recording-favorites/notifications/page', '/api/v1/chats/recording-favorites/notifications/summary',
      '/api/v1/chats/members/records/aggregate', '/api/v1/chat/sync/account', '/api/v1/chat/sync/session', '/api/v1/chat/sync/account-diff', '/api/v1/chat/sync/session-diff', '/api/v1/chats/list', '/api/v1/chats/display-snapshots', '/api/v1/chats/unread-snapshot', '/api/v1/chats/contacts/list', '/api/v1/chats/common-group/query',
    ]).has(path)) return true
    if (baseUrl === this.config.recordBaseUrl && new Set([
      '/api/v1/records/revisions/query', '/api/v1/records/forward/capability', '/api/v1/search/records/scene/query', '/api/v1/reactions/query', '/api/v1/reactions/team/query', '/api/v1/reactions/team/actors/query', '/api/v1/reactions/team/groups/query', '/api/v1/reactions/notifications/query',
      '/api/v1/reactions/actors/query', '/api/v1/reactions/groups/query',
      '/api/v1/reactions/history/query', '/api/v1/reactions/received/query',
      '/api/v1/reactions/history-policy/query', '/api/v1/reactions/library/query',
      '/api/v1/reactions/world/prepare', '/api/v1/reactions/world/query',
      '/api/v1/reactions/world/actors/query', '/api/v1/reactions/world/groups/query',
    ]).has(path)) return true
    if (baseUrl === this.config.teamBaseUrl && new Set([
      '/api/v1/team/list-mine', '/api/v1/team/members/list', '/api/v1/team/message-channel/get', '/api/v1/team/official-feedback-target',
      '/api/v1/team/workspace/folders/query',
      '/api/v1/team/entry-preferences/list', '/api/v1/team/entry-preferences/query',
      '/api/v1/team/entry-preferences/v2/list', '/api/v1/team/entry-preferences/v2/query',
      '/api/v1/team/conversations/list', '/api/v1/team/conversations/messages/batch-get', '/api/v1/team/conversations/timeline/page', '/api/v1/team/conversations/timeline/locate', '/api/v1/team/conversations/messages/annotations/batch-query', '/api/v1/team/conversations/messages/annotations/query', '/api/v1/team/conversations/read-receipts/query', '/api/v1/team/join-requests/list',
    ]).has(path)) return true
    if (baseUrl === this.config.botBaseUrl && path === '/api/v1/bot/list') return true
    if (baseUrl === this.config.audioBaseUrl && new Set([
      '/api/v1/audio/unmarked-speakers/list', '/api/v1/audio/get-session-ls',
      '/api/v1/audio/transcript-versions/list', '/api/v1/audio/transcript-versions/query',
      '/api/v1/audio/transcripts/current/query', '/api/v1/audio/transcripts/current/overview',
      '/api/v1/audio/speaker-directory/summary', '/api/v1/audio/speaker-directory/list',
      '/api/v1/audio/speaker-directory/similar', '/api/v1/audio/speaker-directory/voice-samples',
      '/api/v1/audio/device-sync/settings/get',
    ]).has(path)) return true
    if (baseUrl.replace(/\/+$/, '') === this.resolveDeviceBaseUrl() && new Set([
      '/api/v1/device/hardware/inventory',
      '/api/v1/device/get-bound-ls',
      '/api/v1/device/hardware/list',
      '/api/v1/device/case/status',
    ]).has(path)) return true
    if (baseUrl === this.config.intelligentBaseUrl && path === '/api/v1/agent/product-guide/query') return true
    return false
  }

  /** Preserve these reads' independent, one-shot semantics; only admission changes. */
  private registeredIndependentRead(baseUrl: string, path: string): boolean {
    if (baseUrl === this.config.chatBaseUrl && ['/api/v1/conversation-list/preferences/query', '/api/v1/chats/read-receipts/summary-list'].includes(path)) return true
    if (baseUrl === this.config.recordBaseUrl && [
      '/api/v1/records/annotations/list', '/api/v1/records/annotations/capabilities',
      '/api/v1/topics/display/list', '/api/v1/topics/hierarchy/relations/list',
      '/api/v1/records/uncategorized/query', '/api/v1/records/uncategorized/summary',
    ].includes(path)) return true
    if (baseUrl === this.config.worldBaseUrl && path === '/api/public/v1/world/previews') return true
    return baseUrl === this.config.botBaseUrl && path === '/api/v1/bot/group/list'
  }

  async post<T>(
    baseUrl: string,
    path: string,
    body: ArkmePostBody,
    bearer: string | undefined,
    successCodes: readonly number[],
    signal?: AbortSignal,
    preferDataError = false,
    options: ArkmeRemoteRequestOptions = {},
    preserveHttpError = false,
    preserveForbiddenError = false,
  ): Promise<T> {
    if (baseUrl === this.config.chatBaseUrl
      && ['/api/v1/chat/sync/account-diff', '/api/v1/chat/sync/session-diff'].includes(path)
      && options.chatAccessRef !== undefined) {
      throw new ArkmePluginError('source-ref-invalid', '双轨同步仅支持个人成员身份', false, 400)
    }
    const directoryRead = baseUrl === this.config.chatBaseUrl && path === '/api/v1/chats/interwoven/directory/query'
      && !(body instanceof FormData)
    const read = this.registeredRead(baseUrl, path) && !(body instanceof FormData)
    const independentRead = this.registeredIndependentRead(baseUrl, path) && !(body instanceof FormData)
    const requestTimeoutMs = options.requestTimeoutMs ?? this.config.requestTimeoutMs
    const route = `${baseUrl.replace(/\/+$/, '')}${path}`
    const projectionLane = this.messageSyncLane.getStore()
    // Match owner and exact read routes: mutations/auth refresh must keep their existing admission.
    const messageSync = baseUrl === this.config.chatBaseUrl
      && ['/api/v1/chat/timeline/unified', '/api/v1/chat/timeline/unified/v2','/api/v1/chat/timeline/unified/v3', '/api/v1/chat/timeline/unified/v4', '/api/v1/chat/timeline/tail', '/api/v1/chat/sync/account', '/api/v1/chat/sync/session', '/api/v1/chat/sync/account-diff', '/api/v1/chat/sync/session-diff'].includes(path)
      || (projectionLane !== undefined || options.traffic === 'message-sync') && (
        baseUrl === this.config.authBaseUrl && path === '/api/v1/auth/get-public-users-by-ids'
        || baseUrl === this.config.chatBaseUrl && ['/api/v1/chats/display-snapshots', '/api/v1/chats/detail'].includes(path)
        || baseUrl === this.config.botBaseUrl && ['/api/v1/bot/list', '/api/v1/bot/group/list'].includes(path))
    const coordinator = messageSync ? this.messageSyncCoordinator : this.requestCoordinator
    const lane = messageSync ? projectionLane ?? options.lane ?? 'interactive-read' : options.lane ?? 'write'
    const reactionQueue = reactionQueueObserver(path)
    const timelineDiagnostic = process.env.ARKME_CHAT_NOTIFICATION_DIAGNOSTICS === '1' && baseUrl === this.config.chatBaseUrl
    if (timelineDiagnostic && path === '/api/v1/chats/display-snapshots') {
      const trace = new Error().stack ?? ''
      console.info('dsh-arkme: timeline_transport_owner', { atMillis: Date.now(),
        owner: options.key?.startsWith('projection:display:') ? 'realtime'
          : trace.includes('RuntimeBotDisplayProfilesReader') ? 'bot-display' : 'directory' })
    }
    const traceId = directoryRead && signal ? directoryTraceSignals.get(signal) : undefined
    const historyTransport = conversationReadTracing() && baseUrl === this.config.chatBaseUrl && path.startsWith('/api/v1/chat/timeline/unified')
    const onQueue: Parameters<ArkmeRequestCoordinator['run']>[0]['onQueue'] = !timelineDiagnostic && !historyTransport && !traceId ? reactionQueue : bindConversationRead((event, detail) => {
      reactionQueue?.(event, detail)
      if (traceId) groupInteractionTrace('directory-host-queue', { traceId, event, ...detail })
      if (historyTransport) {
        if (event !== 'enter') noteConversationRead('transport-admission', event)
        if (typeof detail.queueWaitMs === 'number') recordConversationReadPhase('upstream-queue', detail.queueWaitMs)
      }
      if (timelineDiagnostic) console.info('dsh-arkme: timeline_transport_queue', { atMillis: Date.now(), path, pool: messageSync ? 'message-sync' : 'shared', event, ...detail })
    })
    const effectiveLane: ArkmeRequestLane = read
      ? this.readPriority.getStore() ?? (lane === 'background-read' || path === '/api/v1/reactions/notifications/query' ? 'background-read' : 'interactive-read')
      : independentRead
        ? this.readPriority.getStore() ?? (lane === 'background-read' ? 'background-read' : 'interactive-read')
        : lane
    const transportPool: ArkmeHttpPool = effectiveLane === 'background-read' || effectiveLane === 'image' ? 'background' : 'interactive'
    const retryOnStaleSocket = read || independentRead
      || (baseUrl === this.config.chatBaseUrl && path === '/api/v1/chats/cursor/update')
      || (baseUrl === this.config.teamBaseUrl && path === '/api/v1/team/conversations/read/advance')
    return await measureReaction('upstream-total', { route: path }, () => coordinator.run<T>({
      scope: options.scope ?? 'public',

      ...(baseUrl === this.config.chatBaseUrl && ['/api/v1/chats/messages/preparing', '/api/v1/chats/messages/preparing/cancel'].includes(path)
        ? { deferToWrites: true } : {}),
      lane: effectiveLane,
      service: options.service ?? this.requestService(baseUrl),
      ...(options.key === undefined ? {} : { key: options.key }),
      ...(options.cacheMs === undefined ? {} : { cacheMs: options.cacheMs }),
      ...(options.failureCooldownMs === undefined ? {} : { failureCooldownMs: options.failureCooldownMs }),
      ...(options.bypassCache === undefined ? {} : { bypassCache: options.bypassCache }),
      ...(options.bypassInFlight === undefined ? {} : { bypassInFlight: options.bypassInFlight }),
      ...(options.cancelWhenUnobserved === undefined ? {} : { cancelWhenUnobserved: options.cancelWhenUnobserved }),
      ...(signal === undefined ? {} : { signal }),
      ...(directoryRead ? {
        key: `owner-read:${route}:${stableReadParameters(body)}`,
        cancelWhenUnobserved: true,
        continuation: typeof body.cursor === 'string' && /^[a-f0-9]{64}$/.test(String(body.expected_version)),
      } : {}),
      ...(read ? {
        lane: effectiveLane,
        route,
        key: `owner-read:${route}:${stableReadParameters(body)}${options.stringIdFields?.length?`:string-ids:${[...options.stringIdFields].sort().join(",")}`:""}`,
        cacheMs: 0,
        failureCooldownMs: 0,
        cancelWhenUnobserved: true,
        recovery: { maxAttempts: 3, deadlineMs: requestTimeoutMs, delay: readRecoveryDelay, coolsRoute: readFailureCoolsRoute, exhausted: exhaustedRead,
          timeout: () => new ArkmePluginError('arkme-timeout', '读取超时，请稍后重试', true, 504) },
      } : {}),
      shouldCooldown: error => !(error instanceof ArkmePluginError)
        || !['auth-http-401', 'auth-http-403', 'login-expired'].includes(error.code),
      serviceCooldownMs: error => read || independentRead || options.publishServiceCooldown === false ? 0 : this.remoteServiceCooldownMs(error),
      ...(onQueue ? { onQueue } : {}),
      operation: bindReactionTrace(async coordinatedSignal => {
        const started = timelineDiagnostic ? Date.now() : 0
        let errorCode: string | undefined
        const send = () => measureReaction('upstream-http', { route: path }, () => this.postDirect<T>(
          baseUrl, path, body, bearer, successCodes, coordinatedSignal, preferDataError,
          preserveHttpError, preserveForbiddenError, requestTimeoutMs, options.chatAccessRef,options.stringIdFields, options.chatMessageActionsV2,
          undefined, options.service, options.extraHeaders, transportPool, retryOnStaleSocket,
        ))
        try {
          if (!historyTransport) return await send()
          countConversationHttpAttempt()
          return await measureConversationReadPhase('upstream-http', send)
        } catch (error) {
          if (timelineDiagnostic) errorCode = error instanceof ArkmePluginError ? error.code : 'transport-error'
          throw error
        } finally {
          if (timelineDiagnostic) console.info('dsh-arkme: timeline_transport_http', { atMillis: Date.now(), path, millis: Date.now() - started, ...(errorCode ? { errorCode } : {}) })
        }
      }),
    })).catch((error): never => {
      if (options.trackWriteOutcome === true && error instanceof ArkmeRequestQueueOverflowError) {
        throw new ArkmePluginError('arkme-request-queue-full', '发送请求较多，请稍后重试', true, 503, { cause: error, writeOutcome: 'not_written' })
      }
      if (options.trackWriteOutcome === true && error instanceof Error && error.name === 'AbortError') {
        throw new ArkmePluginError('arkme-request-aborted', '发送请求已取消', true, 409, { cause: error })
      }
      if (options.trackWriteOutcome === true && error instanceof ArkmePluginError
        && remoteWriteOutcomeUnknown(error)) throw withUnknownWriteOutcome(error)
      throw error
    })
  }

  async fetchOnPool(
    pool: ArkmeHttpPool,
    url: string | URL,
    init: ArkmePooledRequestInit = {},
  ): Promise<Response> {
    return await fetchOnArkmePool(this.fetchImpl, pool, url, init)
  }

  private async dispatchFetch(
    pool: ArkmeHttpPool,
    url: string,
    init: ArkmePooledRequestInit,
  ): Promise<Response> {
    return await this.fetchOnPool(pool, url, init)
  }

  async postDirect<T>(
    baseUrl: string,
    path: string,
    body: ArkmePostBody,
    bearer: string | undefined,
    successCodes: readonly number[],
    signal: AbortSignal = new AbortController().signal,
    preferDataError = false,
    preserveHttpError = false,
    preserveForbiddenError = false,
    requestTimeoutMs = this.config.requestTimeoutMs,
    chatAccessRef?: string,
    stringIdFields:readonly string[]=[],
    chatMessageActionsV2 = false,
    responseOverride?: Response,
    service?: ArkmeRequestService,
    extraHeaders?: Readonly<Record<string, string>>,
    transportPool: ArkmeHttpPool = 'interactive',
    retryOnStaleSocket = false,
  ): Promise<T> {
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    // Publication performs synchronous validation and audit within a 90s server
    // budget. Keep its receipt reachable instead of aborting at the 30s default.
    const publishing = baseUrl === this.config.extensionPublishBaseUrl?.trim()
      && ['/api/v1/extensions/publish-session/complete', '/api/v1/extensions/publish-session/resume'].includes(path)
    const imageIntake = baseUrl === this.config.intelligentBaseUrl && path === '/api/v1/qa/new-msg-v3'
    // Intake verifies the owned originals before acceptance (a two-minute
    // server budget). Keep that receipt reachable without a new user setting.
    const requestBudget = imageIntake ? 150_000 : publishing ? 100_000 : 0
    const effectiveTimeoutMs = Math.max(requestBudget, requestTimeoutMs)
    const timeout = setTimeout(() => controller.abort(), effectiveTimeoutMs)
    timeout.unref?.()
    try {
      const multipart = body instanceof FormData
      const response = responseOverride ?? await this.dispatchFetch(transportPool, joinUrl(baseUrl, path), {
        method: 'POST',
        headers: {
          ...(extraHeaders ?? {}),
          ...(chatAccessRef ? { 'X-Chat-Access-Ref': chatAccessRef } : {}),
          ...(chatMessageActionsV2 ? { 'X-Arkme-Message-Actions': '2' } : {}),
          ...(baseUrl === this.config.chatBaseUrl && (path === '/api/v1/chats/messages/copy-link/resolve' || ['/api/v1/chats/recording-favorites/save', '/api/v1/chats/recording-favorites/detail'].includes(path))
            ? { Accept: 'application/json; recording-audio=clips' } : {}),
          ...(multipart ? {} : { 'Content-Type': 'application/json' }),
          'Accept-Language': 'zh-CN',
          Usersource: '3',
          ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }),
        },
        body: multipart ? body : stringifyOwnerJson(body,stringIdFields),
        signal: controller.signal,
        retryOnStaleSocket: retryOnStaleSocket && !multipart,
      })
      if (path === '/api/public/v1/auth/login-by-pwd' && response.headers.get('X-Jotmo-Auth-Failure') === 'device_verification_required') {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('device-verification-required', '此设备已取消信任，请使用验证码、扫码或授权方式重新登录', false, 403)
      }
      if (response.status === 401 || (response.status === 403 && (!preserveForbiddenError || response.headers.get('X-Jotmo-Auth-Failure') === 'session_ended'))) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError(`auth-http-${response.status}`, 'Arkme 登录凭据已失效', false, response.status)
      }
      if (!response.ok) {
        let retryAfter = retryAfterMillis(response.headers.get('retry-after'))
        if (path.startsWith('/api/v1/audio/speaker-directory/') && response.status === 429) {
          try {
            const envelope = objectValue(await response.clone().json())
            const milliseconds = objectValue(envelope.data).retry_after_ms
            if (typeof milliseconds === 'number' && Number.isFinite(milliseconds) && milliseconds >= 0) retryAfter = Math.max(retryAfter ?? 0, milliseconds)
          } catch { /* A non-JSON limit response still honors Retry-After. */ }
        }
        if (preserveHttpError) {
          let errorEnvelope: (ArkmeEnvelope<unknown> & { msg?: unknown; error_code?: unknown }) | undefined
          try { errorEnvelope = await response.json() as ArkmeEnvelope<unknown> & { msg?: unknown; error_code?: unknown } }
          catch { await response.body?.cancel().catch(() => undefined) /* Non-JSON upstream failures retain the HTTP fallback below. */ }
          const moderationError = resolveGroupModerationRestrictionError(errorEnvelope, response.status, retryAfter)
          if (moderationError) throw moderationError
          const bridgeUpgradeError = resolveClientBridgeUpgradeRequiredError(errorEnvelope, response.status, path, retryAfter)
          if (bridgeUpgradeError) throw bridgeUpgradeError
          const rawEnvelope = objectValue(errorEnvelope)
          const rawDataValue = errorEnvelope?.data
          const rawData = objectValue(rawDataValue)
          const isPlainDataObject = rawDataValue !== null && typeof rawDataValue === 'object' && !Array.isArray(rawDataValue)
          const upstreamErrorCode = stringValue(rawEnvelope.error_code).trim()
            || stringValue(rawData.error_code).trim()
          const topLevelReasonCode = response.status === 426 ? stringValue(rawEnvelope.reason_code).trim() : ''
          const effectiveReason = upstreamErrorCode || topLevelReasonCode
          const responseData = topLevelReasonCode !== '' && stringValue(rawData.reason_code).trim() === ''
            ? (rawDataValue === undefined || rawDataValue === null
              ? { reason_code: topLevelReasonCode }
              : isPlainDataObject
                ? { ...(rawDataValue as Record<string, unknown>), reason_code: topLevelReasonCode }
                : rawDataValue)
            : (rawDataValue ?? (upstreamErrorCode !== '' ? { error_code: upstreamErrorCode } : undefined))
          const serviceCode = typeof errorEnvelope?.code === 'number' && Number.isFinite(errorEnvelope.code)
            ? errorEnvelope.code
            : undefined
          const serviceMessage = clippedText(errorEnvelope?.message ?? rawEnvelope.msg, 1_000)
          throw new ArkmeUpstreamResponseError(
            upstreamErrorCode || (serviceCode === undefined ? 'arkme-http-error' : `arkme-code-${serviceCode}`),
            serviceMessage === ''
              ? `Arkme 服务返回 HTTP ${response.status}`
              : upstreamErrorCode !== ''
                ? serviceMessage
                : `${serviceMessage}（服务错误码 ${serviceCode ?? response.status}）`,
            response.status === 408 || response.status === 429 || response.status >= 500,
            response.status,
            responseData,
            {
              ...(effectiveReason === '' ? {} : { reason: effectiveReason }),
              upstreamStatus: response.status,
              ...(retryAfter === undefined ? {} : { retryAfterMillis: retryAfter }),
            },
          )
        }
        if (response.status === 409 || response.status === 403 || response.status === 400) {
          let errorEnvelope: ArkmeEnvelope<unknown> | undefined
          try { errorEnvelope = await response.clone().json() as ArkmeEnvelope<unknown> }
          catch { /* Ignore non-JSON bodies and retain HTTP fallback below. */ }
          const moderationError = resolveGroupModerationRestrictionError(errorEnvelope, response.status, retryAfter)
          if (moderationError) {
            await response.body?.cancel().catch(() => undefined)
            throw moderationError
          }
        }
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError(
          'arkme-http-error',
          `Arkme 服务返回 HTTP ${response.status}`,
          response.status === 408 || response.status === 429 || response.status >= 500,
          502,
          {
            upstreamStatus: response.status,
            ...(retryAfter === undefined ? {} : { retryAfterMillis: retryAfter }),
          },
        )
      }
      let envelope: ArkmeEnvelope<T>
      try { envelope = parseOwnerJson(await response.text()) as ArkmeEnvelope<T> }
      catch (error) {
        throw new ArkmePluginError('arkme-response-invalid', 'Arkme 服务返回了无效响应', true, 502, { cause: error })
      }
      if (!successCodes.includes(envelope.code)) {
        const moderationError = resolveGroupModerationRestrictionError(envelope, 409)
        if (moderationError) throw moderationError
        const errorData = objectValue(envelope.data)
        const serviceErrorCode = preferDataError ? stringValue(errorData.error_code).trim() : ''
        const serviceMessage = preferDataError ? stringValue(errorData.message).trim() : ''
        const metadata = baseUrl === this.config.chatBaseUrl && envelope.code === 1002 ? objectValue(envelope.error) : {}
        const failureKind = knownStringValue(metadata.code, new Set(['rate_limited', 'concurrency_limited', 'service_unavailable'] as const))
        const delay = typeof metadata.retry_after_ms === 'number' && Number.isFinite(metadata.retry_after_ms) && metadata.retry_after_ms >= 0 ? metadata.retry_after_ms : undefined
        throw new ArkmeUpstreamResponseError(
          serviceErrorCode || `arkme-code-${envelope.code}`,
          failureKind === 'rate_limited' ? '请求较频繁，请稍后重试' : failureKind === 'concurrency_limited' ? '请求处理中，请稍后重试' : serviceMessage || envelope.message?.trim() || 'Arkme 服务请求失败',
          serviceErrorCode === ''
            ? isRetryableUpstreamEnvelopeCode(baseUrl, this.config.chatBaseUrl, this.config.intelligentBaseUrl, envelope.code, service)
            : serviceErrorCode === 'ai_comic_video_rate_limited',
          502,
          envelope.data,
          { ...(failureKind === undefined ? {} : { failureKind }), ...(delay === undefined ? {} : { retryAfterMillis: delay }),
            ...(metadata.retry_scope === 'route' || metadata.retry_scope === 'request' ? { retryScope: metadata.retry_scope } : {}) },
        )
      }
      if (baseUrl === this.config.chatBaseUrl && path === '/api/v1/chats/records/send'
        && objectValue(envelope.data).ordered_send_version === 1) this.orderedChatSendVersion = 1
      return (envelope.data ?? {}) as T
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        console.warn('dsh-arkme: upstream_timeout', {
          method: 'POST',
          path,
          pool: transportPool,
          timeoutMs: effectiveTimeoutMs,
          pooled: isArkmePooledFetch(this.fetchImpl),
        })
        throw new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504, { cause: error })
      }
      const causeCode = extractTransportErrorCode(error)
      if (causeCode !== undefined) {
        console.warn('dsh-arkme: upstream_transport_error', { method: 'POST', path, pool: transportPool, causeCode })
      }
      throw new ArkmePluginError('arkme-network-error', '无法连接Arkme 服务', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }

  async get<T>(
    baseUrl: string,
    path: string,
    bearer: string | undefined,
    successCodes: readonly number[],
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
    preferDataError = false,
  ): Promise<T> {
    const effectiveLane: ArkmeRequestLane = this.readPriority.getStore() ?? options.lane ?? 'interactive-read'
    const transportPool: ArkmeHttpPool = effectiveLane === 'background-read' || effectiveLane === 'image' ? 'background' : 'interactive'
    return await this.requestCoordinator.run({
      scope: options.scope ?? 'public',
      lane: effectiveLane,
      service: options.service ?? this.requestService(baseUrl),
      ...(options.key === undefined ? {} : { key: options.key }),
      ...(options.cacheMs === undefined ? {} : { cacheMs: options.cacheMs }),
      ...(options.failureCooldownMs === undefined ? {} : { failureCooldownMs: options.failureCooldownMs }),
      ...(options.bypassCache === undefined ? {} : { bypassCache: options.bypassCache }),
      ...(options.bypassInFlight === undefined ? {} : { bypassInFlight: options.bypassInFlight }),
      ...(signal === undefined ? {} : { signal }),
      shouldCooldown: error => !(error instanceof ArkmePluginError)
        || !['auth-http-401', 'auth-http-403', 'login-expired'].includes(error.code),
      serviceCooldownMs: error => this.remoteServiceCooldownMs(error),
      operation: async coordinatedSignal => await this.getDirect(
        baseUrl, path, bearer, successCodes, coordinatedSignal, preferDataError, transportPool,
      ),
    })
  }

  async getDirect<T>(
    baseUrl: string,
    path: string,
    bearer: string | undefined,
    successCodes: readonly number[],
    signal: AbortSignal = new AbortController().signal,
    preferDataError = false,
    transportPool: ArkmeHttpPool = 'interactive',
  ): Promise<T> {
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs)
    timeout.unref?.()
    try {
      const response = await this.dispatchFetch(transportPool, joinUrl(baseUrl, path), {
        method: 'GET',
        headers: {
          'Accept-Language': 'zh-CN',
          Usersource: '3',
          ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }),
        },
        signal: controller.signal,
        retryOnStaleSocket: true,
      })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError(`auth-http-${response.status}`, 'Arkme 登录凭据已失效', false, response.status)
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        const retryAfter = retryAfterMillis(response.headers.get('retry-after'))
        throw new ArkmePluginError(
          'arkme-http-error',
          `Arkme 服务返回 HTTP ${response.status}`,
          true,
          502,
          {
            upstreamStatus: response.status,
            ...(retryAfter === undefined ? {} : { retryAfterMillis: retryAfter }),
          },
        )
      }
      let envelope: ArkmeEnvelope<T>
      try { envelope = parseOwnerJson(await response.text()) as ArkmeEnvelope<T> }
      catch (error) {
        throw new ArkmePluginError('arkme-response-invalid', 'Arkme 服务返回了无效响应', true, 502, { cause: error })
      }
      if (!successCodes.includes(envelope.code)) {
        const moderationError = resolveGroupModerationRestrictionError(envelope, 409)
        if (moderationError) throw moderationError
        const errorData = objectValue(envelope.data)
        const serviceErrorCode = preferDataError ? stringValue(errorData.error_code).trim() : ''
        const serviceMessage = preferDataError ? stringValue(errorData.message).trim() : ''
        throw new ArkmePluginError(
          serviceErrorCode || `arkme-code-${envelope.code}`,
          serviceMessage || envelope.message?.trim() || 'Arkme 服务请求失败',
          serviceErrorCode === '' ? envelope.code >= 500 : serviceErrorCode === 'PAIRING_RATE_LIMITED',
          502,
        )
      }
      return (envelope.data ?? {}) as T
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        console.warn('dsh-arkme: upstream_timeout', {
          method: 'GET',
          path,
          pool: transportPool,
          timeoutMs: this.config.requestTimeoutMs,
          pooled: isArkmePooledFetch(this.fetchImpl),
        })
        throw new ArkmePluginError('arkme-timeout', 'Arkme请求超时', true, 504, { cause: error })
      }
      const causeCode = extractTransportErrorCode(error)
      if (causeCode !== undefined) {
        console.warn('dsh-arkme: upstream_transport_error', { method: 'GET', path, pool: transportPool, causeCode })
      }
      throw new ArkmePluginError('arkme-network-error', '无法连接Arkme 服务', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }

  authenticatedRequestOptions(
    session: ArkmeSessionCredentials,
    service: ArkmeRequestService,
    defaultLane: ArkmeRequestLane,
    options: ArkmeRemoteRequestOptions,
  ): ArkmeRemoteRequestOptions {
    let scope=this.requestScope(session.userId)
    if(options.chatAccessRef!==undefined) {
      if(!options.chatAccessRef||options.chatAccessRef.length>4096||/[\r\n]/.test(options.chatAccessRef))throw new ArkmePluginError('source-ref-invalid','团队群来源无效',false,400)
      scope+=`:group:${createHash('sha256').update(options.chatAccessRef).digest('hex')}`
    }
    return { ...options, scope, service, lane: options.lane ?? defaultLane }
  }

  async authenticatedAuthGet<T>(
    path: string,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'auth', 'interactive-read', options)
    try {
      return await this.get<T>(this.config.authBaseUrl, path, session.accessToken, [200], signal, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.get<T>(this.config.authBaseUrl, path, session.accessToken, [200], signal, requestOptions())
    }
  }

  async authenticatedDshRemoteGet<T>(path: string, signal?: AbortSignal): Promise<T> {
    let session = await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'auth', 'interactive-read', { bypassCache: true })
    try {
      return await this.get<T>(this.config.authBaseUrl, path, session.accessToken, [200], signal, requestOptions(), true)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session, signal)
      return await this.get<T>(this.config.authBaseUrl, path, session.accessToken, [200], signal, requestOptions(), true)
    }
  }

  async authenticatedPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'record', 'write', options)
    try {
      return await this.post<T>(
        this.config.recordBaseUrl,
        path,
        body,
        session.accessToken,
        [0],
        signal,
        false,
        requestOptions(),
        options.preserveHttpError,
        options.preserveForbiddenError,
      )
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(
        this.config.recordBaseUrl,
        path,
        body,
        session.accessToken,
        [0],
        signal,
        false,
        requestOptions(),
        options.preserveHttpError,
        options.preserveForbiddenError,
      )
    } finally {
      if (['/api/v1/reactions/team/set', '/api/v1/reactions/set', '/api/v1/reactions/world/set', '/api/v1/reactions/notifications/read', '/api/v1/reactions/history-policy/set', '/api/v1/reactions/library/set'].includes(path)) {
        // Even an unknown write outcome must not join a read started before it.
        this.requestCoordinator.invalidateKey(this.requestScope(session.userId), `owner-read:${this.config.recordBaseUrl.replace(/\/+$/, '')}/api/v1/reactions/`)
      }
    }
  }

  async authenticatedCalendarPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const successCodes = body.view_scope_kind === undefined ? [0, 200] : [0]
    const requestOptions = () => this.authenticatedRequestOptions(session, 'record', 'interactive-read', options)
    try {
      return await this.post<T>(this.config.recordBaseUrl, path, body, session.accessToken, successCodes, signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.recordBaseUrl, path, body, session.accessToken, successCodes, signal, false, requestOptions())
    }
  }

  async authenticatedDataPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    const baseUrl = this.config.dataBaseUrl?.trim() ?? ''
    if (baseUrl === '') {
      throw new ArkmePluginError('data-service-disabled', '通话记录服务尚未配置', false, 503)
    }
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'data', 'interactive-read', options)
    try {
      return await this.post<T>(baseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(baseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  async authenticatedAuthPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'auth', 'write', options)
    try {
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  async authenticatedAuthMultipartPost<T>(path: string, body: FormData, initialSession?: ArkmeSessionCredentials, signal?: AbortSignal): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const options = () => this.authenticatedRequestOptions(session, 'auth', 'write', {})
    try { return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, false, options()) }
    catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, false, options())
    }
  }

  /** Read a legacy private owner hosted by the main authenticated API. */
  async authenticatedAuthReadPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'auth', 'interactive-read', options)
    try {
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  /** Read a public auth endpoint while isolating coordination and caching to the active account. */
  async accountScopedPublicAuthReadPost<T>(
    path: string,
    body: Record<string, unknown>,
    viewerUserId: number,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    return await this.post<T>(
      this.config.authBaseUrl,
      path,
      body,
      undefined,
      [200],
      signal,
      false,
      {
        ...options,
        scope: this.requestScope(viewerUserId),
        service: 'auth',
        lane: options.lane ?? 'background-read',
      },
    )
  }

  async authenticatedDshRemotePost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'auth', 'write', { bypassCache: true })
    try {
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, true, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session, signal)
      return await this.post<T>(this.config.authBaseUrl, path, body, session.accessToken, [200], signal, true, requestOptions())
    }
  }

  async authenticatedSubjectPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    try {
      return await this.post<T>(this.config.subjectBaseUrl, path, body, session.accessToken, [200], signal)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.subjectBaseUrl, path, body, session.accessToken, [200], signal)
    }
  }

  async authenticatedTeamPost<T>(path: string, body: Record<string, unknown>, initialSession?: ArkmeSessionCredentials, signal?: AbortSignal, read = false,wire:Pick<ArkmeRemoteRequestOptions,'stringIdFields'|'extraHeaders'>={}, background = false): Promise<T> {
    const origin = this.config.teamBaseUrl
    if (!origin) throw new ArkmePluginError('team-service-unavailable', '团队服务地址未配置', false, 503)
    let session = initialSession ?? await this.requireSession()
    // Full snapshot verification may use the Record owner's 120s read budget.
    // Keep ordinary messages, status polling and source pages at their normal budget.
    const snapshotRead = typeof body.result_id === 'string' && body.result_id.length > 0 && [
      'analysis/result', 'analysis/words', 'dates', 'participants', 'exports/download',
    ].some(action => path === `/api/v1/team/conversations/history/${action}`)
    const lane = read ? (background ? 'background-read' : 'interactive-read') : 'write'
    const options = () => this.authenticatedRequestOptions(session, 'team', lane, {
      ...wire,bypassCache: true, cacheMs: 0,
      ...(snapshotRead ? { requestTimeoutMs: Math.max(150_000, this.config.requestTimeoutMs) } : {}),
    })
    try {
      return await this.post<T>(origin, path, body, session.accessToken, [200], signal, false, options())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session, signal)
      return await this.post<T>(origin, path, body, session.accessToken, [200], signal, false, options())
    }
  }

  async authenticatedChatPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions & { refreshOnUnauthorized?: boolean } = {},
  ): Promise<T> {
    const { refreshOnUnauthorized = true, ...remoteOptions } = options
    let session = initialSession ?? await this.requireSession()
    if (path === '/api/v1/chats/records/send') {
      const captured = this.orderedChatSends.capture<T>({ body, session, signal, options: remoteOptions, refreshOnUnauthorized,
        scalar: () => this.authenticatedChatPost(path, body, session, signal, options) })
      if (captured) return await captured
    }
    const requestOptions = () => this.authenticatedRequestOptions(session, 'chat', 'write', remoteOptions)
    try {
      return await this.post<T>(this.config.chatBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions(), remoteOptions.preserveHttpError)
    } catch (error) {
      if (!refreshOnUnauthorized || !(error instanceof ArkmePluginError)
        || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.chatBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions(), remoteOptions.preserveHttpError)
    }
  }

  private async dispatchOrderedChatSends(entries: OrderedChatSend[]): Promise<void> {
    const first = entries[0]!
    const scalar = async () => {
      for (const entry of entries) {
        try { entry.resolve(await entry.scalar()) } catch (error) { entry.reject(error) }
      }
    }
    if (entries.length < 2 || !this.orderedChatSendsReady()
      || entries.some(entry => entry.session.userId !== first.session.userId
        || entry.session.refreshToken !== first.session.refreshToken
        || entry.refreshOnUnauthorized !== first.refreshOnUnauthorized
        || entry.body.chat_session_uid !== first.body.chat_session_uid
        || entry.options.chatAccessRef !== first.options.chatAccessRef
        || entry.options.extraHeaders?.['X-Chat-Send-Identity'] !== first.options.extraHeaders?.['X-Chat-Send-Identity']
        || entry.options.chatMessageActionsV2 !== first.options.chatMessageActionsV2)) return await scalar()
    const path = '/api/v1/chats/records/send-ordered'

    const body = stringifyOwnerJson({ items: entries.map(entry => entry.body) })
    if (Buffer.byteLength(body) > 1024 * 1024) return await scalar()
    const batchAbort = new AbortController()
    const entrySignals = entries.map(entry => entry.signal)
    const abortCleanups: Array<() => void> = []
    if (entrySignals.every((item): item is AbortSignal => item !== undefined)) {
      const checkAllAborted = () => {
        if (entrySignals.every(item => item.aborted) && !batchAbort.signal.aborted) {
          batchAbort.abort(entrySignals[0]?.reason)
        }
      }
      checkAllAborted()
      if (!batchAbort.signal.aborted) {
        for (const item of entrySignals) {
          item.addEventListener('abort', checkAllAborted, { once: true })
          abortCleanups.push(() => item.removeEventListener('abort', checkAllAborted))
        }
      }
    }
    const signal = batchAbort.signal
    let sent = false, next = 0, halted = false
    try {
      await this.requestCoordinator.run({ scope: this.authenticatedRequestOptions(first.session, 'chat', 'write', {}).scope ?? 'public',
        lane: 'write', service: 'chat', signal,
        operation: async coordinatedSignal => {
          const controller = new AbortController()
          const abort = () => controller.abort(coordinatedSignal.reason)
          if (coordinatedSignal.aborted) abort(); else coordinatedSignal.addEventListener('abort', abort, { once: true })
          const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs)
          timer.unref?.()
          let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
          try {
            let session = first.session
            const send = () => {
              sent = true
              return this.fetchImpl(joinUrl(this.config.chatBaseUrl, path), { method: 'POST',
                headers: {
                  ...(first.options.extraHeaders ?? {}),
                  'Content-Type': 'application/json', 'Accept-Language': 'zh-CN', Usersource: '3',
                  Authorization: `Bearer ${session.accessToken}`,
                  ...(first.options.chatAccessRef ? { 'X-Chat-Access-Ref': first.options.chatAccessRef } : {}),
                  ...(first.options.chatMessageActionsV2 ? { 'X-Arkme-Message-Actions': '2' } : {}) },
                body, signal: controller.signal })
            }

            let response = await send()
            if (first.refreshOnUnauthorized !== false && [401, 403].includes(response.status)) {
              await response.body?.cancel()
              session = await this.refreshAccessToken(session)
              response = await send()
            }

            if ([404, 405].includes(response.status)) {
              await response.body?.cancel(); this.orderedChatSendVersion = 0
              sent = false
              return
            }
            if (!response.ok) {
              await this.postDirect(this.config.chatBaseUrl, path, {}, undefined, [200], controller.signal, false, true, false,
                this.config.requestTimeoutMs, undefined, [], false, response)
              throw new ArkmePluginError('arkme-response-invalid', '发送流响应无效', true, 502)
            }
            if (!response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
              await response.body?.cancel().catch(() => undefined)
              throw new ArkmePluginError('arkme-response-invalid', '发送流响应无效', true, 502)
            }
            reader = response.body.getReader()
            const decoder = new TextDecoder()
            let buffer = '', received = 0
            for (;;) {
              const chunk = await reader.read()
              if (chunk.done) { buffer += decoder.decode(); break }
              received += chunk.value.byteLength
              if (received > 1024 * 1024) throw new Error('Ordered send response too large')
              buffer += decoder.decode(chunk.value, { stream: true })
              for (let newline; (newline = buffer.indexOf('\n')) >= 0;) {
                const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
                if (!line.trim()) continue
                if (line.length > 128 * 1024) throw new Error('Ordered send frame too large')
                const frame = objectValue(parseOwnerJson(line))
                if (frame.index !== next || next >= entries.length || !Number.isInteger(frame.status)
                  || Number(frame.status) < 200 || Number(frame.status) > 599 || typeof frame.attempted !== 'boolean') throw new Error('Invalid ordered send frame')
                const entry = entries[next]!, payload = objectValue(frame.payload), data = objectValue(payload.data)
                if (typeof payload.code !== 'number' || !Number.isFinite(payload.code)) throw new Error('Invalid ordered send payload')
                if (frame.attempted === halted) throw new Error('Invalid ordered send continuation')
                if (frame.attempted && payload.code !== 200) halted = true
                if (payload.code === 200 && (frame.attempted !== true || data.record_uid !== entry.body.record_uid
                  || data.rel_uid !== entry.body.rel_uid || data.chat_session_uid !== entry.body.chat_session_uid
                  || !Number.isSafeInteger(data.seq) || Number(data.seq) < 1)) throw new Error('Ordered send identity mismatch')
                try {
                  const value = await this.postDirect(this.config.chatBaseUrl, '/api/v1/chats/records/send', entry.body,
                    undefined, [200], controller.signal, false, true, false, this.config.requestTimeoutMs, undefined, [], false,
                    new Response(JSON.stringify(payload), { status: Number(frame.status), headers: { 'Content-Type': 'application/json' } }))
                  entry.resolve(value)
                } catch (error) {
                  entry.reject(frame.attempted === false ? new ArkmePluginError('send-order-unattempted', '前序发送待确认，本条尚未提交', true, 409)
                    : frame.attempted && error instanceof ArkmePluginError
                    && (remoteWriteOutcomeUnknown(error) || error.code === 'arkme-code-1002') ? withUnknownWriteOutcome(error) : error)
                }

                next++
              }
              if (buffer.length > 128 * 1024) throw new Error('Ordered send frame too large')
            }
            if (buffer.trim() || next !== entries.length) throw new Error('Ordered send stream ended before all receipts')
          } finally {
            clearTimeout(timer); coordinatedSignal.removeEventListener('abort', abort)
            await reader?.cancel().catch(() => {}); reader?.releaseLock()
          }
        },
      })
      if (!sent) await scalar()
    } catch (error) {
      const known = error instanceof ArkmePluginError ? error
        : new ArkmePluginError('arkme-network-error', '发送确认中断，请先核对消息', true, 502, { cause: error })
      for (; next < entries.length; next++) entries[next]!.reject(sent ? withUnknownWriteOutcome(known) : known)
    } finally {
      for (const cleanup of abortCleanups) cleanup()
    }
  }

  async authenticatedBotPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options?: ArkmeRemoteRequestOptions & { refreshOnUnauthorized?: boolean },
  ): Promise<T> {
    const { refreshOnUnauthorized = true, ...remoteOptions } = options ?? {}
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => options === undefined ? undefined
      : this.authenticatedRequestOptions(session, 'other', 'interactive-read', remoteOptions)
    try {
      return await this.post<T>(this.config.botBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!refreshOnUnauthorized || !(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.botBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  async authenticatedWebrtcPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'webrtc', 'write', options)
    try {
      return await this.post<T>(this.config.webrtcBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.webrtcBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  async authenticatedAudioPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'audio', 'interactive-read', options)
    try {
      return await this.post<T>(this.config.audioBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions(), options.preserveAudioHttpError)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session, signal)
      return await this.post<T>(this.config.audioBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions(), options.preserveAudioHttpError)
    }
  }

  resolveDeviceBaseUrl(): string {
    const explicit = this.config.deviceBaseUrl?.trim()
    if (explicit) return explicit.replace(/\/+$/, '')
    return this.config.environment === 'prod' ? 'https://device.jotmo.cc' : 'https://jotmo-device.senguo.me'
  }

  async authenticatedDeviceRead<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    const baseUrl = this.resolveDeviceBaseUrl()
    let session = initialSession ?? await this.requireSession()
    const lane = options.lane ?? 'interactive-read'
    const requestOptions = () => this.authenticatedRequestOptions(session, 'device', lane, options)
    try {
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0], signal, false, requestOptions(), true, true)
    } catch (error) {
      // jotmo-device UserAuthMiddleware returns HTTP 403 + code 40100 on expired JWT (no HTTP 401);
      // session_ended arrives as auth-http-403, while business denials (40301/40302/40303/40306/40901) and
      // HTTP 200 CASE_PROOF 40100 never carry upstreamStatus === 403 + arkme-code-40100.
      const isExpiredDeviceToken =
        error instanceof ArkmePluginError &&
        (error.code === 'auth-http-401' || (error.upstreamStatus === 403 && error.code === 'arkme-code-40100'))
      if (!isExpiredDeviceToken) {
        throw error
      }
      session = await this.refreshAccessToken(session, signal)
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0], signal, false, requestOptions(), true, true)
    }
  }

  async authenticatedDevicePost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    const baseUrl = this.resolveDeviceBaseUrl()
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'device', 'write', options)
    try {
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0], signal, false, requestOptions(), true, true)
    } catch (error) {
      // jotmo-device returns HTTP 403 + code 40100 on expired JWT; refresh only on true token expiration,
      // never on session_ended (auth-http-403), business rejections, or HTTP 200 CASE_PROOF 40100.
      const isExpiredDeviceToken =
        error instanceof ArkmePluginError &&
        (error.code === 'auth-http-401' || (error.upstreamStatus === 403 && error.code === 'arkme-code-40100'))
      if (!isExpiredDeviceToken) {
        throw error
      }
      session = await this.refreshAccessToken(session, signal)
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0], signal, false, requestOptions(), true, true)
    }
  }

  async authenticatedDevicePostBinary<T>(
    path: string,
    body: Buffer,
    headers: Record<string, string>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const baseUrl = this.resolveDeviceBaseUrl()
    let targetUrl: URL
    try {
      targetUrl = new URL(path, baseUrl)
    } catch {
      throw new ArkmePluginError('device-binary-invalid', '设备服务地址无效', false, 400)
    }
    const isLoopback = targetUrl.hostname === '127.0.0.1' || targetUrl.hostname === 'localhost'
    if ((targetUrl.protocol !== 'https:' && !(isLoopback && targetUrl.protocol === 'http:')) || targetUrl.username !== '' || targetUrl.password !== '') {
      throw new ArkmePluginError('device-binary-invalid', '设备服务地址必须为安全 HTTPS 链接', false, 400)
    }
    const budgetMs = Math.max(1_000, timeoutMs ?? Math.max(this.config.requestTimeoutMs, 30_000))
    const timeoutSignal = AbortSignal.timeout(budgetMs)
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

    let session = await this.requireSession()
    const issue = async (accessToken: string): Promise<Response> => {
      return await this.fetchOnPool('interactive', targetUrl.toString(), {
        method: 'POST',
        redirect: 'error',
        headers: {
          ...headers,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(body),
        signal: combinedSignal,
      })
    }

    let response = await issue(session.accessToken)
    let rawText = await response.text()
    let parsed: { code?: unknown; message?: unknown; data?: unknown } | undefined
    try {
      parsed = JSON.parse(rawText) as { code?: unknown; message?: unknown; data?: unknown }
    } catch {
      parsed = undefined
    }
    const isExpiredDeviceToken =
      response.status === 401 || (response.status === 403 && parsed?.code === 40100)
    if (isExpiredDeviceToken) {
      session = await this.refreshAccessToken(session, combinedSignal)
      response = await issue(session.accessToken)
      rawText = await response.text()
      try {
        parsed = JSON.parse(rawText) as { code?: unknown; message?: unknown; data?: unknown }
      } catch {
        parsed = undefined
      }
    }

    if (response.status === 401 || response.status === 403) {
      throw new ArkmePluginError(`auth-http-${response.status}`, '登录状态已失效，请重新登录即我后重试', false, response.status)
    }
    if (!parsed || typeof parsed.code !== 'number') {
      throw new ArkmePluginError('arkme-network-error', `设备核验响应异常 (HTTP ${response.status})`, true, response.status || 502)
    }
    if (parsed.code !== 0) {
      const msg = typeof parsed.message === 'string' && parsed.message.trim() ? parsed.message.trim() : `设备核验失败 (${parsed.code})`
      throw new ArkmePluginError(`arkme-code-${parsed.code}`, msg, parsed.code === 50001, response.status === 200 ? 409 : response.status, {
        upstreamStatus: response.status,
      })
    }
    return parsed.data as T
  }

  async requestDeviceUsbFirmwarePlan(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<import('../local-case/contract.js').CaseUsbPlanResponse> {
    return await this.authenticatedDevicePost<import('../local-case/contract.js').CaseUsbPlanResponse>(
      '/api/v1/device/firmware/usb-plan',
      body,
      undefined,
      signal,
    )
  }

  async downloadVerifiedFirmwareBinary(
    downloadToken: string,
    expectedSize: number,
    expectedSha256: string,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<Buffer> {
    const MAX_FIRMWARE_BYTES = 4 * 1024 * 1024
    const cleanToken = downloadToken.trim()
    if (cleanToken === '' || cleanToken.length > 1024) {
      throw new ArkmePluginError('firmware-download-invalid', '固件下载凭证无效', false, 400)
    }
    if (!Number.isInteger(expectedSize) || expectedSize <= 0 || expectedSize > MAX_FIRMWARE_BYTES) {
      throw new ArkmePluginError('firmware-download-invalid', '固件大小超出允许范围', false, 400)
    }
    const wantSha = expectedSha256.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(wantSha)) {
      throw new ArkmePluginError('firmware-download-invalid', '固件校验摘要格式无效', false, 400)
    }

    const baseUrl = this.resolveDeviceBaseUrl()
    let targetUrl: URL
    try {
      targetUrl = new URL('/api/v1/device/firmware/usb-download', baseUrl)
    } catch {
      throw new ArkmePluginError('firmware-download-invalid', '固件服务地址无效', false, 400)
    }
    if (targetUrl.protocol !== 'https:' || targetUrl.username !== '' || targetUrl.password !== '') {
      throw new ArkmePluginError('firmware-download-invalid', '固件服务地址必须为安全 HTTPS 链接', false, 400)
    }

    const budgetMs = Math.max(1_000, timeoutMs ?? Math.max(this.config.requestTimeoutMs, 60_000))
    const timeoutSignal = AbortSignal.timeout(budgetMs)
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

    const toDownloadError = (err: unknown): unknown => {
      if (err instanceof ArkmePluginError) return err
      if (signal?.aborted) return err
      if (timeoutSignal.aborted) {
        return new ArkmePluginError('firmware-download-timeout', '固件包下载超时，请检查网络连接后重试', true, 504)
      }
      return new ArkmePluginError('firmware-download-failed', '固件包下载失败，请检查网络连接后重试', true, 502)
    }

    let session = await this.requireSession()
    const issueRequest = async (accessToken: string): Promise<Response> => {
      return await this.fetchOnPool('background', targetUrl.toString(), {
        method: 'POST',
        redirect: 'error',
        backgroundPriority: 'bulk',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ download_token: cleanToken }),
        signal: combinedSignal,
      })
    }

    let response: Response
    try {
      response = await issueRequest(session.accessToken)
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined)
        session = await this.refreshAccessToken(session, combinedSignal)
        response = await issueRequest(session.accessToken)
      }
    } catch (err) {
      throw toDownloadError(err)
    }

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError(`auth-http-${response.status}`, '登录状态已失效，请重新登录即我后重试', false, response.status)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('firmware-download-failed', `固件包下载失败 (HTTP ${response.status})`, true, 502)
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('application/json')) {
      let envelopeText = ''
      try {
        envelopeText = await response.text()
      } catch (err) {
        toDownloadError(err)
      }
      let parsed: { code?: unknown; message?: unknown } | undefined
      try {
        parsed = JSON.parse(envelopeText) as { code?: unknown; message?: unknown }
      } catch {
        throw new ArkmePluginError('firmware-download-failed', '固件服务返回了无法解析的响应', true, 502)
      }
      const code = typeof parsed.code === 'number' ? parsed.code : 50001
      throw new ArkmePluginError(`arkme-code-${code}`, '固件下载凭证已失效或通道已暂停，请刷新状态后重试', code === 50001, 409)
    }
    if (!contentType.includes('application/octet-stream')) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('firmware-download-invalid', '固件下载响应类型异常', true, 502)
    }

    const contentLengthHeader = response.headers.get('content-length')
    if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
      const declared = Number(contentLengthHeader.trim())
      if (declared !== expectedSize) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('firmware-download-corrupted', '固件体积校验失败，请稍后重试', true, 502)
      }
    }

    const chunks: Buffer[] = []
    let received = 0
    try {
      if (response.body) {
        const reader = response.body.getReader()
        let abortReject: ((err: unknown) => void) | undefined
        const abortPromise = new Promise<never>((_resolve, reject) => {
          abortReject = reject
        })
        void abortPromise.catch(() => undefined)
        const onAbort = () => {
          abortReject?.(combinedSignal.reason ?? new Error('aborted'))
          void reader.cancel().catch(() => undefined)
        }
        if (combinedSignal.aborted) {
          onAbort()
        } else {
          combinedSignal.addEventListener('abort', onAbort, { once: true })
        }
        try {
          while (true) {
            combinedSignal.throwIfAborted()
            const { done, value } = await Promise.race([reader.read(), abortPromise])
            combinedSignal.throwIfAborted()
            if (done) break
            const chunk = Buffer.from(value)
            received += chunk.length
            if (received > expectedSize) {
              await reader.cancel().catch(() => undefined)
              throw new ArkmePluginError('firmware-download-corrupted', '固件体积超出预期，请稍后重试', true, 502)
            }
            chunks.push(chunk)
          }
          combinedSignal.throwIfAborted()
        } finally {
          combinedSignal.removeEventListener('abort', onAbort)
          reader.releaseLock()
        }
      } else {
        combinedSignal.throwIfAborted()
        const buf = Buffer.from(await response.arrayBuffer())
        received = buf.length
        chunks.push(buf)
      }
    } catch (err) {
      throw toDownloadError(err)
    }

    const buf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, received)
    if (buf.length !== expectedSize) {
      throw new ArkmePluginError('firmware-download-corrupted', '固件体积校验失败，请稍后重试', true, 502)
    }
    const actualSha = createHash('sha256').update(buf).digest('hex')
    if (actualSha !== wantSha) {
      throw new ArkmePluginError('firmware-download-corrupted', '固件 SHA-256 完整性校验未通过', true, 502)
    }
    return buf
  }

  /** Binary service reads keep account scope and credentials in the Host. */
  async authenticatedChatRecordingStream(path: string, options: {
    expectedUserId: number; range?: string; signal?: AbortSignal; method?: 'GET' | 'HEAD'
  }): Promise<Response> {
    if (!/^\/api\/(?:v1\/chats\/recording-favorites\/[a-f0-9]{64}|public\/v1\/chats\/messages\/copy-link\/[A-Za-z0-9]{16})\/audio(?:\/(?:0|[1-9][0-9]{0,2}))?$/.test(path)) {
      throw new ArkmePluginError('recording-media-path-invalid', '录音播放引用无效', false, 400)
    }
    // Chat exposes GET binary routes. The local HEAD response cancels this body
    // after its headers; it never buffers the recording or needs a second proxy.
    return this.authenticatedMediaStream('chat', path, { ...options, method: 'GET', maxBytes: 64 * 1024 * 1024 })
  }

  async authenticatedAudioStream(path: string, options: {
    expectedUserId: number; maxBytes?: number; range?: string; signal?: AbortSignal; method?: 'GET' | 'HEAD'
  }): Promise<Response> {
    return await this.authenticatedMediaStream('audio', path, options)
  }

  async authenticatedRecordImage(path: string, body: Record<string, unknown>, options: {
    expectedUserId: number; maxBytes: number; signal?: AbortSignal
  }): Promise<Response> {
    return await this.authenticatedMediaStream('record', path, { ...options, body })
  }

  async authenticatedRecordSourceStream(body:Record<string,unknown>,options:{expectedUserId:number;range?:string;signal?:AbortSignal;method?:'GET'|'HEAD'}):Promise<Response> {
    return this.authenticatedMediaStream('record','/api/v1/content/source-stream',{...options,body,sourceAttachment:true})
  }

  async authenticatedRecordSourceThumbnail(
    body: Record<string, unknown>, expectedUserId: number, key: string, validator: string | undefined, signal?: AbortSignal,
  ): Promise<{ data?: Uint8Array; etag: string }> {
    const session = await this.requireSession()
    return await this.mediaStreamCoordinator.run({
      scope: this.requestScope(session.userId), lane: 'interactive-read', service: 'record',
      key: JSON.stringify(['source-thumbnail', key, validator]), cancelWhenUnobserved: true,
      ...(signal ? { signal } : {}),
      operation: async signal => {
        const { value, finished } = await this.openMediaStream('record', '/api/v1/content/source-thumbnail', {
          body, expectedUserId, sourceAttachment: true, thumbnail: true, maxBytes: 512 * 1024,
          ...(validator ? { validator } : {}), signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
        }, session)
        const etag = value.headers.get('etag')!
        if (value.status === 304) return { etag }
        const data = new Uint8Array(await value.arrayBuffer())
        await finished
        return { data, etag }
      },
    })
  }

  private async authenticatedMediaStream(service: 'audio' | 'record' | 'chat', path: string, options: {
    expectedUserId: number; maxBytes?: number; range?: string; signal?: AbortSignal; method?: 'GET' | 'HEAD'; body?: Record<string, unknown>;sourceAttachment?:boolean
  }): Promise<Response> {
    const session = await this.requireSession()
    const opening = new AbortController()
    const timer = setTimeout(() => opening.abort(new DOMException('Media opening timed out', 'TimeoutError')), 35_000)
    timer.unref?.()
    const signal = AbortSignal.any([opening.signal, ...(options.signal ? [options.signal] : [])])
    try {
      // Admission, token recovery and first headers are bounded independently
      // of media duration. The opened body owns its progress/idle lifetime.
      return await this.mediaStreamCoordinator.runStream({
        scope: this.requestScope(session.userId), lane: 'interactive-read', service, signal,
        operation: signal => this.openMediaStream(service, path, { ...options, signal }, session),
      })
    } finally { clearTimeout(timer) }
  }

  private async openMediaStream(service: 'audio' | 'record' | 'chat', path: string, options: {
    expectedUserId: number; maxBytes?: number; range?: string; signal: AbortSignal; method?: 'GET' | 'HEAD'; body?: Record<string, unknown>;sourceAttachment?:boolean;thumbnail?:boolean;validator?:string
  }, initialSession: ArkmeSessionCredentials): Promise<{ value: Response; finished: Promise<void> }> {
    const base = new URL(service === 'audio' ? this.config.audioBaseUrl : service === 'chat' ? this.config.chatBaseUrl : this.config.recordBaseUrl)
    const url = new URL(path, base)
    if (!path.startsWith('/') || path.startsWith('//') || url.origin !== base.origin
      || url.username !== '' || url.password !== '' || url.hash !== ''
      || (options.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0))) {
      throw new ArkmePluginError('media-path-invalid', '媒体请求路径无效', false, 400)
    }
    const rangeMatch = options.range === undefined ? undefined : /^bytes=(\d*)-(\d*)$/.exec(options.range)
    if (options.range !== undefined && (!rangeMatch || (!rangeMatch[1] && !rangeMatch[2])
      || [rangeMatch[1], rangeMatch[2]].some(part => part !== '' && (!Number.isSafeInteger(Number(part)) || Number(part) < 0))
      || (rangeMatch[1] && rangeMatch[2] && Number(rangeMatch[1]) > Number(rangeMatch[2])))) {
      throw new ArkmePluginError('media-range-invalid', '媒体读取范围无效', false, 416)
    }
    let session = initialSession
    const identity = { userId: session.userId, refreshToken: session.refreshToken }
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, options.signal])
    const assertAccount = async (): Promise<void> => {
      signal.throwIfAborted()
      const current = await this.accountScopedSession()
      if (identity.userId !== options.expectedUserId || current?.userId !== identity.userId || current.refreshToken !== identity.refreshToken) {
        throw new ArkmePluginError('media-account-changed', '账号已变化，请重新读取媒体', false, 409)
      }
      signal.throwIfAborted()
    }
    const send = async (): Promise<Response> => {
      await assertAccount()
      const isReadOnlyMethod = options.body === undefined
      return await this.fetchOnPool('background', url, {
        method: isReadOnlyMethod ? options.method ?? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${session.accessToken}`, ...(options.validator ? { 'If-None-Match': options.validator } : {}), ...(options.range === undefined ? {} : { Range: options.range }), ...(isReadOnlyMethod ? {} : { 'content-type': 'application/json' }) },
        ...(isReadOnlyMethod ? {} : { body: options.sourceAttachment ? stringifyOwnerJson(options.body) : JSON.stringify(options.body) }),
        redirect: 'error', signal,
        backgroundPriority: options.thumbnail === true ? 'short' : 'bulk',
        ...(isReadOnlyMethod ? { retryOnStaleSocket: true } : {}),
      })
    }
    let response: Response | undefined
    const invalid = (): ArkmePluginError => new ArkmePluginError('media-response-invalid', '媒体响应不完整或格式无效', true, 502)
    try {
      let refreshed = false
      for (;;) {
        response = await send()
        if (response.status === 401 && !refreshed) {
          await response.body?.cancel()
          session = await this.refreshAccessToken(session, signal)
          refreshed = true
          continue
        }
        await assertAccount()
        const delay = response.status === 503 ? retryAfterMillis(response.headers.get('retry-after')) : undefined
        if (delay === undefined) break
        await response.body?.cancel()
        // Shares the opening-stage budget and account cancellation.
        // No byte has been published yet; never replay a partly consumed stream.
        await waitForCapacity(Math.max(1_000, delay), undefined, { signal })
      }
      if (options.thumbnail) {
        const etag = response.headers.get('etag') ?? ''
        const verified = response.headers.get('X-Jotmo-Source-Stream') === '1' && /^"[a-f0-9]{64}"$/.test(etag)
        if (response.status === 304 && verified && etag === options.validator) {
          return { value: new Response(null, { status: 304, headers: { etag } }), finished: Promise.resolve() }
        }
        if (response.status === 200 && (!verified || response.headers.get('content-type') !== 'image/webp')) throw invalid()
      }
      if (response.status !== 200 && response.status !== 206) {
        throw new ArkmePluginError('media-fetch-failed', '媒体当前不可用', response.status >= 500,
          [401, 403, 404, 416].includes(response.status) ? response.status : 502, { upstreamStatus: response.status })
      }
      const lengthText = response.headers.get('content-length') ?? ''
      const length = Number(lengthText)
      const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      // Binary endpoints can return the same JSON error envelope as other
      // service APIs. Preserve it for the business owner, without allowing an
      // unbounded body or bypassing the opening deadline/account fence.
      const sourceAttachment=options.sourceAttachment===true&&response.headers.get('X-Jotmo-Source-Stream')==='1'
      if (mime === 'application/json' && response.body !== null && !sourceAttachment) {
        const reader = response.body.getReader()
        const chunks: Uint8Array[] = []
        let size = 0
        const abort = (): void => { void reader.cancel(signal.reason).catch(() => undefined) }
        signal.addEventListener('abort', abort, { once: true })
        try {
          for (;;) {
            await assertAccount()
            const part = await reader.read()
            await assertAccount()
            if (part.done) break
            size += part.value.byteLength
            if (size > 16 * 1024) throw invalid()
            chunks.push(part.value)
          }
        } finally {
          signal.removeEventListener('abort', abort)
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
        let envelope: ArkmeEnvelope<unknown>
        try { envelope = parseOwnerJson(Buffer.concat(chunks).toString('utf8')) as ArkmeEnvelope<unknown> }
        catch { throw invalid() }
        if (envelope && Number.isSafeInteger(envelope.code) && envelope.code !== 200) {
          throw new ArkmeUpstreamResponseError(`arkme-code-${envelope.code}`,
            typeof envelope.message === 'string' && envelope.message.trim() || 'Arkme 服务请求失败',
            envelope.code !== 1004 && envelope.code >= 500, 502, envelope.data)
        }
        throw invalid()
      }
      if (!/^\d+$/.test(lengthText) || !Number.isSafeInteger(length) || length < 0 || length===0&&!sourceAttachment
        || (options.maxBytes !== undefined && length > options.maxBytes)
        || (options.sourceAttachment? !sourceAttachment||!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime):!(service !== 'record' ? ['audio/ogg', 'audio/flac', 'audio/mp4', 'audio/mpeg', 'audio/wav'] : ['image/png', 'image/jpeg', 'image/webp']).includes(mime))
        || (options.method !== 'HEAD' && response.body === null)) throw invalid()
      if (response.status === 206) {
        const returned = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
        if (!returned || !rangeMatch) throw invalid()
        const [start, end, total] = returned.slice(1).map(Number) as [number, number, number]
        const wantedStart = rangeMatch[1] === '' ? Math.max(0, total - Number(rangeMatch[2])) : Number(rangeMatch[1])
        const wantedEnd = rangeMatch[1] === '' || rangeMatch[2] === '' ? total - 1 : Math.min(total - 1, Number(rangeMatch[2]))
        if (![start, end, total].every(Number.isSafeInteger) || total <= 0
          || (options.maxBytes !== undefined && total > options.maxBytes)
          || start !== wantedStart || end !== wantedEnd || end < start || end >= total || length !== end - start + 1) throw invalid()
      }
      const headers = new Headers({ 'content-type': mime, 'content-length': String(length), 'cache-control': 'private, no-store', 'accept-ranges': 'bytes' })
      for (const name of ['content-range', 'etag']) {
        const value = response.headers.get(name)
        if (value !== null) headers.set(name, value)
      }
      if (options.method === 'HEAD') {
        await response.body?.cancel()
        await assertAccount()
        return { value: new Response(null, { status: response.status, headers }), finished: Promise.resolve() }
      }
      const reader = response.body!.getReader()
      const finished = Promise.withResolvers<void>()
      let received = 0
      let ended = false
      let streamController: ReadableStreamDefaultController<Uint8Array>
      let idleTimer: ReturnType<typeof setTimeout> | undefined
      const startReadTimer = (): void => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => lifetime.abort(new DOMException('Media read stalled', 'TimeoutError')), 35_000)
        idleTimer.unref?.()
      }
      const settle = async (reason?: unknown, cancel = false): Promise<void> => {
        if (ended) return
        ended = true
        clearTimeout(idleTimer)
        signal.removeEventListener('abort', aborted)
        try {
          if (cancel) await reader.cancel(reason).catch(() => undefined)
          reader.releaseLock()
        } finally { finished.resolve() }
      }
      const aborted = (): void => {
        if (ended) return
        streamController.error(signal.reason)
        void settle(signal.reason, true)
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller
          signal.addEventListener('abort', aborted, { once: true })
          if (signal.aborted) aborted()
        },
        async pull(controller) {
          try {
            await assertAccount()
            // Only an outstanding upstream read can stall. A paused browser
            // applies backpressure and must not spend the network idle budget.
            startReadTimer()
            let next: ReadableStreamReadResult<Uint8Array>
            try { next = await reader.read() } finally { clearTimeout(idleTimer) }
            await assertAccount()
            if (ended) return
            if (next.done) {
              if (received !== length) throw invalid()
              controller.close()
              await settle()
              return
            }
            received += next.value.byteLength
            if (received > length) throw invalid()
            controller.enqueue(next.value)
          } catch (error) {
            if (!ended) {
              controller.error(error)
              await settle(error, true)
            }
          }
        },
        async cancel(reason) { await settle(reason, true); lifetime.abort(reason) },
      }, { highWaterMark: 0 })
      return { value: new Response(body, { status: response.status, headers }), finished: finished.promise }
    } catch (error) {
      lifetime.abort(error)
      await response?.body?.cancel().catch(() => undefined)
      throw error
    }
  }

  async authenticatedAudioMultipartPost<T>(
    path: string,
    body: FormData,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'audio', 'write', options)
    try {
      return await this.post<T>(this.config.audioBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.audioBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  async authenticatedRelationPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'relation', 'interactive-read', options)
    try {
      return await this.post<T>(this.config.relationBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions(), path.startsWith('/api/v1/entity/identities/'))
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.relationBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions(), path.startsWith('/api/v1/entity/identities/'))
    }
  }

  async authenticatedRelationGet<T>(path: string, initialSession?: ArkmeSessionCredentials, signal?: AbortSignal): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const options = () => this.authenticatedRequestOptions(session, 'relation', 'interactive-read', { bypassCache: true, cacheMs: 0 })
    try { return await this.get<T>(this.config.relationBaseUrl, path, session.accessToken, [200], signal, options()) }
    catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      return await this.get<T>(this.config.relationBaseUrl, path, session.accessToken, [200], signal, options())
    }
  }

  async authenticatedMemoryCoreGet<T>(path: string, initialSession?: ArkmeSessionCredentials, signal?: AbortSignal): Promise<T> {
    const origin = this.config.memoryCoreBaseUrl || (this.config.environment === 'prod' ? 'https://memory-core.jotmo.cc' : 'https://jotmo-memory-core.senguo.me')
    let session = initialSession ?? await this.requireSession()
    const options = () => this.authenticatedRequestOptions(session, 'other', 'interactive-read', { bypassCache: true, cacheMs: 0 })
    try { return await this.get<T>(origin, path, session.accessToken, [200], signal, options()) }
    catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      return await this.get<T>(origin, path, session.accessToken, [200], signal, options())
    }
  }

  async authenticatedMemoryCorePost<T>(path: string, body: Record<string, unknown>, initialSession?: ArkmeSessionCredentials, signal?: AbortSignal, write = false): Promise<T> {
    const origin = this.config.memoryCoreBaseUrl || (this.config.environment === 'prod' ? 'https://memory-core.jotmo.cc' : 'https://jotmo-memory-core.senguo.me')
    let session = initialSession ?? await this.requireSession()
    const options = () => this.authenticatedRequestOptions(session, 'other', write ? 'write' : 'interactive-read', { bypassCache: true, cacheMs: 0 })
    try { return await this.post<T>(origin, path, body, session.accessToken, [200], signal, false, options()) }
    catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      return await this.post<T>(origin, path, body, session.accessToken, [200], signal, false, options())
    }
  }

  async authenticatedWorldPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'world', 'write', options)
    try {
      return await this.post<T>(this.config.worldBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError)
        || !['auth-http-401', 'auth-http-403', 'arkme-code-10002'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.worldBaseUrl, path, body, session.accessToken, [200], signal, false, requestOptions())
    }
  }

  /** Keep the body inside coordinator admission until consumption ends. No stream
   * recovery: a retry after a delivered item would splice two snapshots. */
  async intelligentExportStream<T>(
    initialSession: ArkmeSessionCredentials,
    consume: (body: ReadableStream<Uint8Array>, signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const scope = this.requestScope(initialSession.userId)
    return this.requestCoordinator.run({
      scope, service: 'intelligent', lane: 'background-read', ...(signal ? { signal } : {}),
      operation: async coordinatedSignal => {
        const controller = new AbortController()
        const abort = () => controller.abort(coordinatedSignal.reason)
        if (coordinatedSignal.aborted) abort()
        else coordinatedSignal.addEventListener('abort', abort, { once: true })
        let initialScopeNotification = true
        const unsubscribeScope = this.subscribeAccountScope(() => {
          if (initialScopeNotification) { initialScopeNotification = false; return }
          controller.abort(new ArkmePluginError('arko-account-changed', '账号已切换，导出已取消', false, 409))
        })
        const total = setTimeout(() => controller.abort(new Error('导出超过时间限制')), 5 * 60_000)
        total.unref?.()
        let idle: ReturnType<typeof setTimeout> | undefined
        const resetIdle = () => {
          clearTimeout(idle)
          idle = setTimeout(() => controller.abort(new Error('导出读取超时')), 20_000)
          idle.unref?.()
        }
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
        try {
          let session = initialSession
          if ((await this.requireSession()).userId !== session.userId) throw new ArkmePluginError('arko-account-changed', '账号已切换，导出已取消', false, 409)
          let response: Response | undefined
          for (let attempt = 0; attempt < 2; attempt++) {
            resetIdle()
            response = await this.fetchOnPool('background', joinUrl(this.config.intelligentBaseUrl, '/api/v1/arko/messages/export'), {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept-Language': 'zh-CN', Usersource: '3', Authorization: `Bearer ${session.accessToken}` },
              body: '{}', signal: controller.signal, backgroundPriority: 'bulk',
            })
            if ((response.status === 401 || response.status === 403) && attempt === 0) {
              await response.body?.cancel()
              session = await this.refreshAccessToken(session, controller.signal)
              continue
            }
            break
          }
          if (!response?.ok || !response.body) {
            await response?.body?.cancel().catch(() => undefined)
            throw new ArkmePluginError('arko-export-unavailable', '导出服务暂不可用', true, 502)
          }
          if (!response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
            // Failed JSON envelopes are small in this protocol. Do not call text()
            // on an unbounded or incorrectly typed upstream body.
            await response.body.cancel()
            throw new ArkmePluginError('arko-export-rejected', '导出未能取得完整快照，请重试', true, 502)
          }
          reader = response.body.getReader()
          controller.signal.addEventListener('abort', () => { void reader?.cancel(controller.signal.reason).catch(() => undefined) }, { once: true })
          const input = reader
          const bounded = new ReadableStream<Uint8Array>({
            pull: async stream => {
              try {
                controller.signal.throwIfAborted()
                resetIdle()
                const part = await input.read()
                clearTimeout(idle)
                if (part.done) stream.close(); else stream.enqueue(part.value)
              } catch (error) { stream.error(error) }
            },
            cancel: async reason => { controller.abort(reason); await input.cancel(reason) },
          }, { highWaterMark: 0 })
          const result = await consume(bounded, controller.signal)
          controller.signal.throwIfAborted()
          if (this.requestScope(initialSession.userId) !== scope || (await this.requireSession()).userId !== initialSession.userId) {
            throw new ArkmePluginError('arko-account-changed', '账号已切换，导出已取消', false, 409)
          }
          return result
        } finally {
          unsubscribeScope(); clearTimeout(total); clearTimeout(idle)
          controller.abort()
          await reader?.cancel().catch(() => undefined)
          reader?.releaseLock()
          coordinatedSignal.removeEventListener('abort', abort)
        }
      },
    })
  }

  async authenticatedIntelligentGet<T>(
    path: string,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'intelligent', 'interactive-read', options)
    try {
      return await this.get<T>(this.config.intelligentBaseUrl, path, session.accessToken, [200], signal, requestOptions(), true)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403', 'invalid_access_token'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.get<T>(this.config.intelligentBaseUrl, path, session.accessToken, [200], signal, requestOptions(), true)
    }
  }

  async authenticatedIntelligentPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    let session = initialSession ?? await this.requireSession()
    const requestOptions = () => this.authenticatedRequestOptions(session, 'intelligent', 'write', options)
    try {
      return await this.post<T>(this.config.intelligentBaseUrl, path, body, session.accessToken, [200], signal, true, requestOptions())
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403', 'invalid_access_token'].includes(error.code)) {
        throw error
      }
      session = await this.refreshAccessToken(session)
      return await this.post<T>(this.config.intelligentBaseUrl, path, body, session.accessToken, [200], signal, true, requestOptions())
    }
  }

  async extensionPost<T>(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    const baseUrl = this.config.extensionPublishBaseUrl?.trim() ?? ''
    if (baseUrl === '') {
      throw new ArkmePluginError('extension-service-disabled', '市集服务尚未配置', false, 503)
    }
    let session = await this.requireSession()
    const assertExpectedUser = () => {
      if (options.expectedUserId !== undefined && session.userId !== options.expectedUserId) {
        throw new ArkmePluginError('extension-account-changed', '当前 Arkme 账号已切换，请刷新后重试', false, 409)
      }
    }
    assertExpectedUser()
    const requestOptions = (): ArkmeRemoteRequestOptions => ({
      ...options,
      extraHeaders: {
        'X-MiniApp-Policy-V': '2',
        ...(options.extraHeaders ?? {}),
      },
      scope: this.requestScope(session.userId),
      service: 'extension',
      lane: options.lane ?? 'write',
    })
    try {
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0], signal, false, requestOptions(), true, true)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      assertExpectedUser()
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0], signal, false, requestOptions(), true, true)
    }
  }

  /** Sticker pack platform calls accept both jotmo-extension-publish code 0 and api-v1.yaml code 200. */
  async stickerPackPost<T>(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    const baseUrl = this.config.extensionPublishBaseUrl?.trim() ?? ''
    if (baseUrl === '') {
      throw new ArkmePluginError('extension-service-disabled', '市集服务尚未配置', false, 503)
    }
    let session = await this.requireSession()
    const requestOptions = (): ArkmeRemoteRequestOptions => ({
      ...options,
      scope: this.requestScope(session.userId),
      service: 'extension',
      lane: options.lane ?? 'interactive-read',
    })
    try {
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0, 200], signal, false, requestOptions(), true, true)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || !['auth-http-401', 'auth-http-403'].includes(error.code)) throw error
      session = await this.refreshAccessToken(session)
      return await this.post<T>(baseUrl, path, body, session.accessToken, [0, 200], signal, false, requestOptions(), true, true)
    }
  }

  /** Direct unwrapped POST to jotmo-backend `/api/v1/extensions/runtime/openapi/invoke` for MiniApp runtime calls. */
  async extensionRuntimeInvoke(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string; retry_after_ms?: number }> {
    const baseUrl = this.config.authBaseUrl.replace(/\/+$/, '')
    let session = await this.requireSession()
    const sendOnce = async (accessToken: string) => {
      const requestSignal = signal ?? AbortSignal.timeout(Math.max(this.config.requestTimeoutMs, 120_000))
      return await fetch(`${baseUrl}/api/v1/extensions/runtime/openapi/invoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal,
      })
    }
    let response = await sendOnce(session.accessToken)
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined)
      session = await this.refreshAccessToken(session)
      response = await sendOnce(session.accessToken)
    }
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      await response.body?.cancel().catch(() => undefined)
      throw error
    }
    let parsed: Record<string, unknown> | undefined
    try { parsed = text ? JSON.parse(text) as Record<string, unknown> : undefined } catch { parsed = undefined }
    if (response.ok) {
      return { ok: true, result: parsed && 'result' in parsed ? parsed.result : (parsed ?? {}) }
    }
    const errObj = parsed && typeof parsed.error === 'object' && parsed.error !== null
      ? parsed.error as Record<string, unknown>
      : undefined
    const code = typeof errObj?.code === 'string' && errObj.code.trim() !== ''
      ? errObj.code
      : response.status === 400 ? 'invalid_request'
        : response.status === 402 ? 'ai_budget_exceeded'
          : response.status === 403 || response.status === 401 ? 'permission_denied'
            : response.status === 409 ? 'version_conflict'
              : response.status === 429 ? 'rate_limited'
                : 'upstream_unavailable'
    const message = typeof errObj?.message === 'string' && errObj.message.trim() !== ''
      ? errObj.message
      : `Runtime invoke failed (HTTP ${response.status})`
    const retryAfterMs = typeof errObj?.retry_after_ms === 'number' ? errObj.retry_after_ms : undefined
    return {
      ok: false,
      code,
      message,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    }
  }
}
