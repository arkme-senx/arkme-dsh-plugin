import type { ArkmeHostPolicy } from '../host-policy.js'
import type { RecordManifestImportCapabilities } from '../record-manifest-import-contract.js'
import type { ARKME_PROVIDER_CONTRACT_VERSION, ArkmeEnvironment } from './shared.js'

export type ArkmeAuthStatus = 'logged-out' | 'cancellation-pending' | 'pending' | 'binding-required' | 'authenticated' | 'expired'

export interface ArkmeLogoutFeedback {
  status: 'idle' | 'pending' | 'failed'
  id?: string
  message?: string
}

export interface ArkmeSelfPrivacyState {
  accountScope: string
  epoch: string
  fresh: boolean
  unverified: boolean
}

export interface ArkmeAuthSnapshot {
  status: ArkmeAuthStatus
  environment: ArkmeEnvironment
  userId?: number
  attemptId?: string
  qrContent?: string
  expiresAtMillis?: number
  restDaysCancel?: number
  cancellationNotice?: 'done' | 'waiting'
  selfPrivacy?: ArkmeSelfPrivacyState
  providerInstanceId?: string
}

export interface ArkmeCancellationSnapshot {
  mode: 'immediate' | 'waiting'
  status: 'eligible' | 'waiting' | 'done'
  cancel_at: number
  has_phone: boolean
  changed?: boolean
  providerInstanceId?: string
}

export interface ArkmeCaptchaResult {
  lot_number: string
  captcha_output: string
  pass_token: string
  gen_time: string
}

export interface ArkmeClientConfig {
  /** Fixed local send-owner contract, advertised with the existing bootstrap. */
  fileSendPolicy?: import('../file-transfer-contract.js').ArkmeFilePolicy
  hostPolicy?: Pick<ArkmeHostPolicy, 'distribution' | 'capabilities'>
  captchaId: string
  /** Public Baidu JavaScript API browser key, never a server secret. */
  baiduMapBrowserAk?: string
  environment: ArkmeEnvironment
  testLoginEnabled: boolean
  jiwoScanLoginEnabled: boolean
  callAssetBasePath: string
  voiceprintEnrollmentPath: string
  recordingImportPath: string
  mediaPath: string
  shareWebsite: string
  recordingWorkbenchEnabled: boolean
}

/** A local presentation identity for speaking to yourself. The account remains the author. */
export interface ArkmeSelfRole {
  roleId: string
  name: string
  avatarRef?: string
  createdAtMillis: number
  updatedAtMillis: number
}

/** Frozen at send time so later edits or deletion do not change old messages. */
export interface ArkmeSelfRoleSnapshot {
  roleId: string
  name: string
  avatarRef?: string
}

export interface ArkmeProviderCapabilities {
  contractVersion: typeof ARKME_PROVIDER_CONTRACT_VERSION
  provider: '@senguoyun/dsh-arkme'
  sdk: '@senguoyun/dsh-arkme/sdk'
  environment: ArkmeEnvironment
  features: {
 accountModelsV1?:boolean
 modelHubV1?:boolean
 externalAiGrantsV1?: true
 aiPointsStatisticsV1?:boolean
 jiwoBeansV1?: true

    authStatus: true
    realtimeDictationV1?: true
    /** Interactive preset-account login; passwords must never enter model tools. */
    passwordLogin?: true
    cachedSnapshot: true
    remoteRefresh: true
    search: true
    createText: true
    retryOutbox: true
    revisionPolling: true
    userProfile: true
    /** Current-account profile settings support Arkme ID, personal QR, and phone binding flows. */
    accountSettings?: true
    calendarDayReview?: true
    calendarDayReviewHumanConfirmation?: true
    analyticsV1?: true
arkoImagesV1?:true
    aiPoints?: true
    loginDevicesV1?: true
    automaticCapabilitiesV1?: true
    recordingVoiceTriggersV2?: true
    personalTranscriptViewsV1?: true
    imageRead: true
    /** Record-calendar bucket and day-record reads backed by the Arkme record service. */
    recordCalendar?: true
    /** Authorized image-library listing with opaque, account-bound media references is available. */
    imageLibrary?: true
    sourceDirectory: true
    localFirstDirectory?: true
    /** Topic home preference uses the record-owned policy without changing topic contents. */
    topicHomeVisibility?: true
    arkoLifecycleV1?: true
    selectedTextForwardV1?: true
    recordExportV1?: true
    arkoHistoryReadsV1?: true
    arkoInteractionTimelineV1?: true
    officialNotificationsV1?: true
    miniAppNotificationsV1?: true
    teamDataSpacesV1?: true
    teamMiniAppAdminV1?: true
    entityArchive?: true
    /** Paged five-section directory, including coverage and Host-owned recovery. */
    teamMessageExtensions?: 1
    teamHistoryV1?: true
    personalMessageActionsV2?: true
    conversationRecallV1?: true
    teamMessageInteractions?: 1
    teamMessageRecall?: 1
    teamMessageSnapshot?: 1
    teamPersonMentions?: 1
    teamMentionCandidates?: 1
    teamEntryPreferencesV1?: true
    teamNotificationPoliciesV1?: true
    teamOutboundReception?: 1
    teamGroupRepresentation?: 1
    teamGroupWorkspace?: 1
    teamProfiles?: true
    teamMemberManagementV1?: true
    teamExternalChats?: true
    groupSelfNickname?: true
    commonGroups?: true
    dshAccountSessions?: true
    localRecorders?: true
    remoteRecordSearch?: true
    contactDirectoryReads?: true
    personRecordsV1?: true
    articleLibraryV1?: true
    relationPages?: true
    recordingPersonReferences?: true
    recordingEntities?: true
    recordingEntityStart?: true
    speakerPresence?: true
    recordingFavoritesV1?: boolean
    recordingWorkflowV2?: true
recordingAnalysisV1?: true
    recordingStrategiesV1?: true
    recordingFileStorageV1?: true
    recordingDeliveryV1?: true
    recordingStrategyRecordingsV1?: true
    recordingProcessingPreferenceV1?: true
    offlineContextV1?:true
    unifiedChatTimeline?: true
    durableChatTimeline?: true
    durableChatReadCursor?: true
    accountMessageSync?: true
    sourceTimeline: true
    /** Forward snapshots include typed transcripts and account-bound attachment references. */
    forwardContent?: true
    sourceTextSend: true
    /** Recipient read/unread summaries and group member detail for current-user-sent messages. */
    messageReadReceipts?: true
    /** Peer group-chat messages expose an account-bound report action. */
    messageReport?: true
    /** Employee-only, source-bound private-chat user ban inspection and mutation are available. */
    userBanManagement?: true
    imageCacheRead?: true
    imageCacheBatch?: true
    /** Resolve `#arkme_asset=<uid>` and `/asset/v1.<token>` links into opaque local media/original refs. */
    assetLinkResolve?: true
    selfRoles?: true
    directMessageAdmission?: true
    publicSocialV1?: true
    messageTextAnchorsV1?: true
    messageExtensionSummariesV1?: true
    arkoThoughtRepliesV1?: true
    arkoThoughtContinuationsV1?: true
    recordEditHistoryV1?: true
    recordReeditTimeOrderedV1?: true
    reactionsV1?: true
    worldReactionsV1?: true
    worldReactionArchiveVersionsV1?: true
    teamWorldV1?: true
    worldSoundExcerptsV1?: true
    worldSuggestionsV1?: true
    /** Group owners can withdraw peer messages, remove members, and manage future join restrictions. */
    groupOwnerGovernance?: true
    markdownQuickNotes?: true
    /** Plain-text record creation and source text sends honor textFormat='markdown'. */
    markdownTextSendV1?: true
    /** Deterministic bulk JSONL manifest import with durable checkpointing and idempotency. */
    recordManifestImport?: RecordManifestImportCapabilities
    markdownLongArticles?: true
    richContentRead: boolean
    richContentSend: boolean
    /** Explicit text background-sound descriptors are supported by direct and durable rich sends. */
    backgroundSound?: true
    fileUpload: boolean
    outgoingCall: true
    /** Browser-safe call-history list/detail and explicit summary retry are available. */
    callHistory?: true
    groupMembers: true
    /** Progressive member pages, explicit membership verification and advisory disk cache. */
    memberDirectoryPaging?: true
    groupMemberAdd?: true
    userCard: true
    openPrivateChat: true
    /** Search accounts and idempotently add/open a contact conversation. */
    contactTeamDiscovery?: true
    contactAdd?: true
    /** Built-in quick-add surface plus SDK/Host support for contacts, groups, and Bots. */
    conversationQuickAdd?: true
    groupSettings: true
    /** Group AI expression-polish settings, rule previews, and confirmation-based mutations. */
    groupAiPolish?: true
    /** Installed-extension inspection and desired enable/disable state are available. */
    extensionManagement?: true
    /** Owner-authorized extension name, description, and private/public visibility editing is available. */
    extensionMetadataEdit?: true
    /** OpenAPI-backed current-account Team directory is available. */
    teamDirectory?: true
    /** Team member pages can be read with opaque team and user references. */
    teamMembers?: true
    /** Explicit create and join-by-Jotmo-ID Team governance is available. */
    teamGovernance?: true
    /** Extension-level icon upload and same-origin rendering are available. */
    extensionIcons?: true
    /** Extension-level preview gallery SDK and Tool mutations are available. */
    extensionPreviews?: true
    /** Staged, account-bound recording import with resumable task status. */
    recordingFileImport?: true
    recordingTranscriptPages?: true
    recordingTranscriptVersions?: true
    recordingOriginTraceability?: true
    relatedRecordings?: true
    /** Optional additive capability so older Providers remain detectable by consumer plugins. */
    worldFeed?: true
    worldRecordRead?: true
    worldRecordPreviews?: true
    /** Optional additive capability for reading and writing World comments and replies. */
    worldInteractions?: true
    /** Optional additive capability for publishing text and file-asset World records. */
    worldPublish?: true
    /** Optional additive capability for author-voice playback of public World text. */
    worldVoiceprintPlayback?: true
    /** Optional additive capability for sending a voiceprint invite reminder to a World author. */
    worldVoiceprintInvite?: true
    /** Optional additive capability for mobile-aligned relationship context in the voiceprint reminder dialog. */
    worldVoiceprintSocialContext?: true
    /** Optional additive capability for current-account voiceprint management in the built-in UI. */
    voiceprintManagement?: true
    /** Optional additive capability for the independent Arrangement consumer. */
    arrangements?: true
    /** Optional additive current-account Cordis/Profile/cloud extension inventory. */
    myExtensions?: true
    /** Optional additive publication of an exact owned live Cordis Package. */
    extensionPublish?: true
    /** Query and explicitly resume current-account immutable publish sessions. */
    extensionPublishRecovery?: true
    /** Optional additive capability for extension reviews, replies, and rating summaries. */
    extensionReviews?: true
  }
  limits: {
    maxTextLength: number
    maxSearchResults: number
    maxSyncPages: number
    maxImageBytes: number
    maxRelatedRecordingPageSize?: number
    maxRelatedRecordingCursorLength?: number
    maxMessageReadReceiptItems?: number
    maxUploadBytes: number
  }
}

export interface ArkmeUserProfile {
  userId: number
  displayName: string
  nickname: string
  avatarRef: string
  /** Backing file-asset reference for the signed-in user's avatar when the profile endpoint has not returned a public URL. */
  avatarAssetRef?: string
  avatarUrl?: string
  arkmeId: string
  /** Whether this account can still use its one-time Arkme ID change. Omitted for legacy cached profiles. */
  canUpdateArkmeId?: boolean
  /** Fresh account-service login decision; not persisted across process restarts. */
  phoneBindingRequired?: boolean
  accountType: number
  createdAt: number
  bindings: {
    apple: boolean
    wechat: boolean
    google: boolean
    /** Older profile responses do not report Huawei binding state. */
    huawei?: boolean
  }
  bindingNames?: {
    wechat?: string
    apple?: string
    google?: string
  }
  contact: {
    phoneMasked?: string
    emailMasked?: string
  }
}

export interface ArkmeUserProfileSnapshot {
  profile: ArkmeUserProfile | null
  cachedAtMillis: number
  revision: number
}

export interface ArkmeInvitationRewards {
  accountScope: string
  code: string
  invitedCount: number
  alreadyClaimed: boolean
  registrationExpired: boolean
}

export type ArkmeUserBanStatus = 'banned' | 'unbanned'

/** Browser-safe current fact for the peer bound to one private-chat source. */
export interface ArkmeUserBanRecord {
  sourceRef: string
  displayName: string
  status: ArkmeUserBanStatus
  remark: string
  bannedAtMillis: number
  unbannedAtMillis: number
  updatedAtMillis: number
}

export interface ArkmeUserBanSnapshot {
  sourceRef: string
  displayName: string
  exists: boolean
  banned: boolean
  record?: ArkmeUserBanRecord
}

/** Host-only owner fact used to bind confirmation to the same resolved peer. Never serialize directly. */
export interface ArkmeUserBanOwnerRecord extends ArkmeUserBanRecord {
  targetUserId: number
  operatorUserId: number
}

/** Host-only lookup result. UI, Browser SDK and model output receive ArkmeUserBanSnapshot instead. */
export interface ArkmeUserBanOwnerSnapshot extends Omit<ArkmeUserBanSnapshot, 'record'> {
  targetUserId: number
  record?: ArkmeUserBanOwnerRecord
}

export type ArkmeIdAvailabilityReason = '' | 'invalid' | 'taken' | 'modify_limited' | 'server_busy'

export interface ArkmeIdAvailabilitySnapshot {
  available: boolean
  reason: ArkmeIdAvailabilityReason
  arkmeId: string
}

export interface ArkmeIdMutationResult {
  arkmeId: string
  changed: boolean
  canUpdate: boolean
  revision: number
}

export interface ArkmeUserCardSnapshot {
  displayName: string
  avatarRef?: string
}

export interface ArkmeProviderState {
  contractVersion: typeof ARKME_PROVIDER_CONTRACT_VERSION
  environment: ArkmeEnvironment
  authStatus: ArkmeAuthStatus
  userId?: number
  revision: number
}

export type ArkmePluginUpdateAvailability = 'unknown' | 'current' | 'available' | 'ahead'

export type ArkmePluginUpdateLevel = 'normal' | 'important' | 'critical'

export interface ArkmePluginUpdateNotice {
  schemaVersion: 1
  level: ArkmePluginUpdateLevel
  title?: string
  summary?: string
  publishedAt?: string
  releaseNotesUrl?: string
}

/** Browser-safe projection of the Host-owned plugin update state. */
export interface ArkmePluginUpdateStatus {
  enabled: boolean
  installedVersion: string
  latestVersion?: string
  availability: ArkmePluginUpdateAvailability
  level: ArkmePluginUpdateLevel
  title?: string
  summary?: string
  releaseNotesUrl?: string
  checkedAtMillis?: number
  lastSuccessfulCheckAtMillis?: number
  stale: boolean
  checkFailed: boolean
  checking: boolean
  acknowledged: boolean
  snoozedUntilMillis?: number
  updateCommand: string
  canInstallInApp: boolean
  installBlockedReason?: 'update-disabled' | 'local-install' | 'profile-unavailable' | 'runtime-unavailable'
  restartRequired: true
}

export type ArkmePluginUpdateInstallPhase =
  | 'idle'
  | 'preparing'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'succeeded'
  | 'failed'
  | 'rolled-back'

export interface ArkmePluginUpdateInstallSnapshot {
  schemaVersion: 1
  jobId: string
  phase: ArkmePluginUpdateInstallPhase
  previousVersion: string
  targetVersion: string
  targetArtifactPath?: string
  targetArtifactSha512?: string
  appVersion?: string
  dshVersion?: string
  message: string
  updatedAtMillis: number
}
