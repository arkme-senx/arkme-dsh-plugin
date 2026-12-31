// PARITY_SPEC: docs/feature-parity/arko-activity-ledger.md (跨端对齐必读：个人行为账本持久化、账号隔离与退出恢复)
import { createHash, randomUUID } from 'node:crypto'
import { AccountResetRegistry } from './account-reset-registry.js'
import { withNotWrittenOutcome } from './services/service-error.js'
import { ARKME_PROTECTED_MESSAGE_PREVIEW, arkmeTimelineConversationPreview } from './message-preview.js'
import { findConversationRecord } from './timeline-record-target.js'
import { GameService } from './services/game-service.js'
import { RecordingDeletionConfirmations } from './recording-deletion-confirmation.js'
import { DeviceRegistrationService } from './services/device-registration-service.js'
import { CloudDeviceService } from './local-device/cloud-device-service.js'
import { LoginDevicesService } from './services/login-devices-service.js'
import type { LoginDeviceRequest } from './login-devices-contract.js'
import { WorldSoundService } from './services/world-sound-service.js'
import { WorldSuggestionsService } from './services/world-suggestions-service.js'
import { AccountModelService } from './services/account-model-service.js'
import { ModelHubService } from './services/model-hub-service.js'
import { CreationContextService } from './services/creation-context-service.js'
import { AppearanceThemeService } from './services/appearance-theme-service.js'
import { WorldSubscriptionService } from './services/world-subscription-service.js'
import { WorldPublicationService } from './services/world-publication-service.js'
import{readSelectedTextNoteQuote}from'./selected-text-note.js'
import { ConversationArrangementService } from "./services/conversation-arrangement-service.js"
import { prepareComposerDocument, type ComposerDocumentInput } from './services/composer-document.js'
import { RecordExportService, RECORD_EXPORT_PREFIX } from './services/record-export-service.js'
import { RecordManifestImportOwner } from './services/record-manifest-import.js'
import type {
  RecordManifestImportCancelResult,
  RecordManifestImportCapabilities,
  RecordManifestImportPreparedPlan,
  RecordManifestImportRunResult,
  RecordManifestImportStatus,
  RecordManifestPrepareStreamInput,
  RecordManifestPrepareTextInput,
} from './record-manifest-import-contract.js'
import { RecordDirectoryExportService } from './services/record-directory-export-service.js'
import type {TeamRepresentationSelection} from './team-group-contract.js'
import { TeamWorldService } from './services/team-world-service.js'
import { TeamMemoryService } from './services/team-memory-service.js'
import type { ArkmeRecordingTranscriptPageOptions } from './types.js'
import { RealtimeDictationService } from './services/realtime-dictation-service.js'
import type { RealtimeDictationRequest } from './realtime-dictation-contract.js'
import { DictationService } from './services/dictation-service.js'
import {TeamMessageForwardService} from './services/team-message-forward-service.js'
import type {TeamMessageReadOptions} from './team-message-contract.js'
import type {TeamConversation,TeamPage,TeamSide,TeamTimeline} from './team-app-contract.js'
import type {TeamSendTask} from './team-send-contract.js'
import { TeamMessageNotificationService } from './services/team-message-notification-service.js'
import type { TeamNotificationPage, TeamNotificationPolicy } from './team-notification-contract.js'
import { NativeAnnotationsService, type NativeAnnotationSource } from './services/native-annotations-service.js'
import type { NativeAnnotationRequest } from './native-annotations.js'
import { NativeLocalMarks } from './services/native-local-marks.js'
import { PersonalKeywordService } from './services/personal-keyword-service.js'
import type { ArkmeArkoHistoryQuery, ArkmeArkoSearchQuery, ArkmeArkoContextQuery } from './arko-history-contract.js'
import { GENERATED_ARTIFACT_PREFIX } from './generated-artifacts.js'
import { normalizeLocalDirectoryPreferences } from './local-directory-preferences.js'
import { DeviceLockService } from './services/device-lock-service.js'
import { PeopleService } from './services/people-service.js'
import { StatisticsService } from './services/statistics-service.js'
import { resolveHostPolicy } from './host-policy.js'
import { CapabilityService } from './services/capability-service.js'
import type { ArkmeCapabilityUpdate } from './capabilities.js'
import { OfflineContextService } from './services/offline-context-service.js'
import type { OfflineContextRequest } from './offline-context-contract.js'
import { ExploreService } from './services/explore-service.js'
import type { ExploreQuery, ExploreMutation } from './explore-contract.js'
import { RecordingEntityService } from './services/recording-entity-service.js'
import type { RecordingPersonReferencesQuery, RecordingEntityStartQuery, RecordingEntityQuery, RecordingEntityOccurrenceQuery, RecordingEntityFeedbackInput, RecordingEntityFeedbackUndoInput } from './recording-entity-contract.js'
import type { ArkmeRecordingWindow } from './types.js'
import { RecordingFavoriteService } from './services/recording-favorite-service.js'
import type { RecordingFavoriteRequest, RecordingFavoriteResult } from './recording-favorite-contract.js'
import { RecordingWorkflowService } from './services/recording-workflow-service.js'
import type { RecordingImportBatch } from './recording-workflow-contract.js'
import {readProfileImage} from './services/profile-image.js'
import type {ArkmeTeamProfile,ArkmeTeamProfileUpdate,ArkmeTeamProfileResult} from './team-profile-contract.js'
import { ChatMessageSyncService } from './services/chat-message-sync-service.js'
import type { RecallCommand, RecallPolicyEvent, RecallPolicyState, RecallSnapshot, RecallSnapshotTarget, RecallTarget } from './conversation-recall.js'
import { UnifiedChatTimelineService } from './services/unified-chat-timeline-service.js'
import type { TimelineCachePort } from './timeline-cache-port.js'
import { sendSelectedTextForward } from './services/selected-text-forward.js'
import { readExcerptOriginal, matchExcerptOriginal } from './services/excerpt-original.js'
import { sendSelectedTextSelfNote } from './services/selected-text-self-note.js'
import { LogoutFeedback } from './logout-feedback.js'
import { OfficialNotificationService } from './services/official-notification-service.js'
import type { ArkmeOfficialNotificationRead } from './official-notification-contract.js'
import { MiniAppNotificationService } from './services/miniapp-notification-service.js'
import { DocsService } from './services/docs-service.js'
import type {
  ArkmeDocsLinkPreview,
  ArkmeDocsNotificationPage,
  ArkmeDocsNotificationSummary,
  ArkmeDocsOpenInput,
  ArkmeDocsOpenResult,
} from './docs-contract.js'
import type {
  ArkmeMiniAppNotificationReadInput,
  ArkmeMiniAppNotificationRuleDeleteInput,
  ArkmeMiniAppNotificationRuleToggleInput,
} from './miniapp-notification-contract.js'
import { SpeakerDirectoryService } from './services/speaker-directory-service.js'
import { withReactionTrace, measureReaction } from './reaction-host-diagnostics.js'
import { readReactionNotificationContext } from './services/reaction-notification-context.js'
import { TeamSendQueue } from './services/team-send-queue.js'
import type { TeamSendInput } from './team-send-contract.js'
import { SelfRoleService } from './services/self-role-service.js'
import { AiPointsService } from './services/ai-points-service.js'
import { JiwoBeansService } from './services/jiwo-beans-service.js'
import type {
  ArkmeBeansLedgerQuery,
  ArkmeBeansPurchaseAiPointsInput,
  ArkmeBeansTopupCreateInput,
} from './jiwo-beans.js'
import { ModelDirectoryService } from './services/model-directory-service.js'
import { ThoughtRealtimeService } from './services/thought-realtime-service.js'
import { readRecordThoughts } from './services/record-thought-service.js'
import type { ArkmeAiPointsQuery } from './ai-points.js'
import type { ArkmeAiPointsStatisticsQuery, ArkmeAiPointsRangeQuery } from './ai-points-statistics.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SelfRoleAvatarStore } from './self-role-avatar-store.js'
import { MusicWorkService } from './services/music-work-service.js'
import { RecordingPresenceWriter, type CapturePresenceFact } from './services/recording-presence-writer.js'
import { TeamAppService } from './services/team-app-service.js'
import type { TeamAppOperation } from './team-app-contract.js'
import { objectValue, stringValue } from './services/service.js'
import { ReactionService } from './services/reaction-service.js'
import { WorldReactionService, worldReactionFailure } from './services/world-reaction-service.js'
import { StickerPackService } from './services/sticker-pack-service.js'
import { WorldLocalReactionService } from './services/world-local-reaction-service.js'
import { RecordingVoiceTriggerService } from './services/recording-voice-trigger-service.js'
import { WORLD_REACTION_CONTRACT, WORLD_REACTION_PREFIX } from './world-reaction-contract.js'
import type { DayRecapResult } from './day-recap.js'
import { ConversationActivityService } from './services/conversation-activity-service.js'
import { ConversationWordFrequencyService } from './services/conversation-word-frequency-service.js'
import { RecordingSpeechStatisticsService } from './services/recording-speech-statistics-service.js'
import { CalendarDayReviewService } from './services/calendar-day-review-service.js'
import { ArkmeDesktopScreenshot } from './desktop-screenshot.js'
import { RecordEditHistoryService } from './services/record-edit-history-service.js'
import type { ArkmeRecordEditHistoryPage } from './record-edit-history.js'
import { arkmeRecordTextFormat } from './markdown.js'
import { ArchiveService } from './services/archive-service.js'
import type {
  ArkmeArchivePage,
  ArkmeArchiveState,
  ArkmeArchiveSetInput,
  ArkmeArchiveSetResult,
  ArkmeArchivedRecordPage,
  ArkmeArchivedRecordTopic,
  ArkmeRecordArchiveResult,
  ArkmeRecordArchiveState,
} from './archive-contract.js'
import type { RecordOwnerId } from './record-owner-id.js'
import { RecordDeletionService } from './services/record-deletion-service.js'
import { RecordTopicAssignmentService } from './services/record-topic-assignment-service.js'
import { isRecentEmojiId } from './emoji-recent.js'
import { normalizeConversationViewports } from './conversation-viewport-state.js'
import type { ArkmeRecordTopicAssignmentInput, ArkmeRecordTopicAssignmentResult } from './record-topic-assignment-contract.js'
import { ConversationDirectoryService } from './services/conversation-directory-service.js'
import { LocalRecordingDirectorySource } from './recording-directory-source.js'
import { importStagedRecordingBatch, type RecordingFileBatchResult } from './recording-tool-import.js'
import { recordingToolBatchPlanner } from './services/recording-tool-workflow.js'
import { prepareRecordingDirectory, importRecordingDirectory, type RecordingDirectoryInput, type PreparedRecordingDirectory, type RecordingDirectoryResult } from './recording-directory-import.js'
import type { ArkmeChatRealtimeNotice } from './chat-realtime.js'
import type { ArkmeMemberEventQuery } from './types.js'
import { DirectMessageAdmissionService } from './services/direct-message-admission-service.js'
import { OwnerRecordingForwardGateway } from './services/recording-forward-gateway.js'
import type { RecordingForwardInput } from './recording-forward-contract.js'
import type {
  ArkmeDSHBetaCommunityEntryState,
  ArkmeDSHBetaCommunityJoinResult,
} from './dsh-beta-community.js'
import type {
  ArkmeExtensionReviewCreateInput,
  ArkmeExtensionReviewCreateResult,
  ArkmeExtensionReviewPage,
} from './extensions/types.js'
import type { ArkmeSessionStore } from './keychain-store.js'
import type { ArkmeRecordReeditCommitResult, ArkmeRecordReeditDiscardPreparedContext, ArkmeRecordReeditDiscardResult, ArkmeRecordReeditEditorSnapshot, ArkmeRecordReeditPrepareInput, ArkmeRecordReeditPreparedContext } from './record-reedit-contract.js'
import { createArkmeAccountSessionOwner } from './account-session-owner.js'
import {
  managedAccessSessionKey,
  managedAccessTokenExpiresWithin,
  resolveManagedAccessCredential,
  resolveManagedAccessSessionCredential,
  type ManagedAccessSessionCredential,
} from './managed-access-credential.js'
import { ExternalAiService } from './services/external-ai-service.js'
import type { ExternalAiLocalClientTarget } from './external-ai-local-config.js'
import type { createOpenClawProvisioner, OpenClawProvisionResult } from './openclaw/index.js'
import { ArkmeOutgoingCallBroker } from './outgoing-call-broker.js'
import {
  ArkmeBillingUnavailableError,
  HttpArkmeBillingGateway,
  type ArkmeBillingGateway,
} from './billing-gateway.js'
import type {
  ArkmeOutgoingCallIntentClaim,
  ArkmeOutgoingCallIntentResolutionInput,
  ArkmeOutgoingCallMediaType,
  ArkmeOutgoingCallPrepareResult,
  ArkmeOutgoingCallToolResult,
} from './outgoing-call-contract.js'
import type { ArkmeRequestStats } from './request-coordinator.js'
import type { RecordingFileImportInput, PublicRecordingImportCurrentSnapshot, PublicRecordingImportHistoryPage, PublicRecordingImportJob } from './recording-import-contract.js'
import { LocalRecordingImportSource } from './recording-import-probe.js'
import { SecretValue } from './secret-value.js'
import {
  buildWorldVoiceprintInviteMessage,
  WORLD_VOICEPRINT_INVITE_VARIANT_COUNT,
} from './world-voiceprint-copy.js'
import { AiVideoService } from './services/ai-video-service.js'
import { AiLetterService } from './services/ai-letter-service.js'
import { ArkoTimelineService } from './services/arko-timeline-service.js'
import { ArkoService } from './services/arko-service.js'
import {
  ActivityLedgerClient,
} from './services/activity-ledger-client.js'
import {
  MemoryService,
  type ArkmeMemoryLayer,
  type ArkmeMemoryMutateResult,
  type ArkmeMemorySearchResult,
  type ArkmeMemorySummarySnapshot,
  type ArkmeMemoryWriteFactsResult,
} from './services/memory-service.js'
import { ArrangementSourceService } from './services/arrangement-source-service.js'
import { ArrangementService } from './services/arrangement-service.js'
import { AuthService, jiwoScanLoginAvailable } from './services/auth-service.js'
import { BackgroundSoundMembershipService } from './services/background-sound-membership-service.js'
import { MembershipService } from './services/membership-service.js'
import { AccountUsageService } from './services/account-usage-service.js'
import { AccountUsageDetailsService } from './services/account-usage-details-service.js'
import type { ArkmeTokenUsageQuery } from './account-usage-details.js'
import { DataManagementService } from './services/data-management-service.js'
import { LONG_ARTICLE_IMAGE_MAX_BYTES, resolveLongArticleContent, longArticleImageDestinations } from './long-article-content.js'
import { BackgroundSoundPreferenceService } from './services/background-sound-preference-service.js'
import { BotService, type ArkmeBotManageUpdateInput, type ArkmeBotRefPayload } from './services/bot-service.js'
import { BotConversationService } from './services/bot-conversation-service.js'
import { CalendarService } from './services/calendar-service.js'
import { TranscriptViewService } from './services/transcript-view-service.js'
import { CallHistoryService } from './services/call-history-service.js'
import { DingTalkArchiveService } from './services/dingtalk-archive-service.js'
import type {
  ArkmeDingTalkArchiveBatch,
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveChatsParams,
  ArkmeDingTalkArchiveContextParams,
  ArkmeDingTalkArchiveMessage,
  ArkmeDingTalkArchiveMessagesParams,
  ArkmeDingTalkArchivePage,
  ArkmeDingTalkArchiveSummary,
} from './dingtalk-archive-contract.js'
import { ChatRealtimeService } from './services/chat-realtime-service.js'
import { ChatService } from './services/chat-service.js'
import { ConversationDirectoryVisibilityService } from './services/conversation-directory-visibility-service.js'
import { ConversationListPreferenceService } from './services/conversation-list-preference-service.js'
import { ContactService } from './services/contact-service.js'
import { ContactDirectoryService } from './services/contact-directory-service.js'
import { CommunityService } from './services/community-service.js'
import { ExtensionReviewService, type ArkmeExtensionAuthorProjection } from './services/extension-review-service.js'
import { GroupAiPolishService } from './services/group-ai-polish-service.js'
import { GroupService } from './services/group-service.js'
import { PublicSocialService } from './services/public-social-service.js'
import { PrivateGroupCreateService } from './services/private-group-create-service.js'
import { IdentityShareService } from './services/identity-share-service.js'
import type { IdentityShareTarget } from './identity-share-contract.js'
import type { PrivateGroupRequest, PrivateGroupSelection, PrivateGroupCreateInput } from './private-group-create-contract.js'
import type { PublicGroupQuery, PublicPeopleQuery } from './public-social-contract.js'
import { CommonGroupService } from './services/common-group-service.js'
import { SharePreviewService } from './services/share-preview-service.js'
import { InterwovenService } from './services/interwoven-service.js'
import {
  ArkmeLinkMetadataService,
  type ArkmeLinkDocumentReader,
} from './services/link-metadata-service.js'
import type { ArkmeLinkMetadata } from './link-metadata.js'
import {
  MAX_ARKME_IMAGE_BYTES,
  MediaService,
  type ArkmeMediaDescriptor,
  type ArkmeWorldImageEntry,
} from './services/media-service.js'
import { MessageActionService, type MessageActionForwardOptions } from './services/message-action-service.js'
import {
  ArkmeMessageActionGateway,
  LocalMessageActionCapabilityCodec,
} from './services/message-action-infrastructure.js'
import { OutgoingCallService } from './services/outgoing-call-service.js'
import { ProfileService, type ArkmePublicAvatarPresentation } from './services/profile-service.js'
import { readPersonalRecordWriteReceipt, RecordService } from './services/record-service.js'
import { RelatedQuickNoteService } from './services/related-quick-note-service.js'
import { parseSelfFeedBoundary, selfFeedLocalCursor } from './self-feed-cursor.js'
import { SharedReadGroup } from './shared-read-group.js'
import { ArkmePrivacyVisibilityService } from './services/privacy-visibility.js'
import { RecordingService } from './services/recording-service.js'
import { AudioRecordingImportGateway } from './services/recording-import-gateway.js'
import {
  MAX_ARKME_RELATED_RECORDING_CURSOR_LENGTH,
  MAX_ARKME_RELATED_RECORDING_PAGE_SIZE,
  RelatedRecordingService,
} from './services/related-recording-service.js'
import { SearchService } from './services/search-service.js'
import { createArkmeFileTransfers, type ArkmeFileSendInput, type ArkmeLocalFile, type FileTransfers } from './file-transfer-owner.js'
import {
  ArkmePluginError,
  ArkmeUpstreamResponseError,
  ServiceRuntime,
  type ArkmeRemoteRequestOptions,
  type ArkmeServiceConfig,
  type FetchLike,
  type StateStore,
} from './services/service.js'
import { SourceService } from './services/source-service.js'
import type { ArkmeLocalDatabase } from './local-database.js'
import { UnmarkedSpeakerService } from './services/unmarked-speaker-service.js'
import { WechatService } from './services/wechat-service.js'
import { VoiceprintService } from './services/voiceprint-service.js'
import { UserBanService } from './services/user-ban-service.js'
import { WorldService } from './services/world-service.js'
import type {
  ArkmeBotCreateInput,
  ArkmeBotCreateResult,
  ArkmeGroupBotList,
  ArkmeGroupBotMutationResult,
} from './tools/ports/bots.js'
import { ARKME_DEFAULT_SHARE_WEBSITE } from './types.js'
import type {
  ArkmeAiLetterPage,
  ArkmeAiLetterUnread,
  ArkmeAiVideoJob,
  ArkmeAiVideoJobStatus,
  ArkmeAiVideoListResult,
  ArkmeAiVideoPreflightResult,
  ArkmeAiVideoSegmentSelector,
  ArkmeRecordingMaterialUtterance,
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoHistoryPage,
  ArkmeArkoModelCatalog,
  ArkmeArkoPersona,
  ArkmeArkoProfile,
  ArkmeArkoRunStatus,
  ArkmeArkoSession,
  ArkmeArrangementReorderInput,
  ArkmeArrangementReorderResult,
  ArkmeArrangementDetail,
  ArkmeArrangementListStatus,
  ArkmeArrangementMutationIntent,
  ArkmeArrangementMutationResult,
  ArkmeArrangementPage,
  ArkmeArrangementCreateInput,
  ArkmeRecordingArrangementQuery,
  ArkmeRecordingArrangementPage,
  ArkmeArrangementReminderPage,
  ArkmeArrangementReminderSummary,
  ArkmeArrangementReminderToggleResult,
  ArkmeArrangementReminderWriteResult,
  ArkmeAuthSnapshot,
  ArkmeBotList,
  ArkmeBotManageProfile,
  ArkmeBotNotificationPreference,
  ArkmeBotProvider,
  ArkmeBotSummary,
  ArkmeCalendarBucketPage,
  ArkmeCalendarDayRecordPage,
  ArkmeBillingOrderCreateInput,
  ArkmeBillingOrderSnapshot,
  ArkmeBillingProductList,
  ArkmeCallDetail,
  ArkmeCallHistoryOptions,
  ArkmeCallHistoryPage,
  ArkmeCallSummaryRetryResult,
  ArkmeCachedQueryResult,
  ArkmeCachedSnapshot,
  ArkmeCaptchaResult,
  ArkmeChatClientEvent,
  ArkmeChatRealtimeState,
  ArkmeClientConfig,
  ArkmeContactAddResult,
  ArkmeContactSearchResult,
  ArkmeDirectoryContactProfile,
  ArkmeDirectoryPage,
  ArkmeDirectorySectionKind,
  ArkmeConversationDirectoryVisibility,
  ArkmeConversationWriteResult,
  ArkmeConversationMemberList,
  ArkmeConversationMemberRecordMode,
  ArkmeConversationMemberRecordPage,
  ArkmeCreateTextResult,
  ArkmeDirectTextSendResult,
  ArkmeFileAssetDisplayItem, ArkmeFavoriteStickerList, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerManageAction,
  ArkmeGroupCommandResult,
  ArkmeGroupAiPolishModelsResult,
  ArkmeGroupAiPolishMutationResult,
  ArkmeGroupAiPolishNotice,
  ArkmeGroupAiPolishPreviewResult,
  ArkmeGroupAiPolishRuleCandidate,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupJoinRestrictionMutationResult,
  ArkmeGroupJoinRestrictionPage,
  ArkmeGroupSelfNickname,
  ArkmeGroupMemberRemoveResult,
  ArkmeGroupAiPolishThreadMessage,
  ArkmeGroupMemberList,
  ArkmeGroupMemberAddResult,
  ArkmeGroupMemberCandidateList,
  ArkmeGroupInvitePreview,
  ArkmeChatNotificationResult,
  ArkmeGroupNotificationResult,
  ArkmeGroupProjectionResult,
  ArkmeGroupSettingsSnapshot,
  ArkmeIdAvailabilitySnapshot,
  ArkmeIdMutationResult,
  ArkmeImageBytes,
  ArkmeImageMediaType,
  ArkmeImageSearchItem,
  ArkmeImageSearchResult,
  ArkmeInterwovenBootstrap,
  ArkmeInterwovenDetail,
  ArkmeLongArticleDetail,
  ArkmeLongArticleDraft,
  ArkmeMessageCopyLinkResult,
  ArkmeMessageCopyLinkExtendResult,
  ArkmeMessageCopyLinkResolveResult,
  ArkmeMessageReadReceiptDetail,
  ArkmeMessageReadReceiptQueryItem,
  ArkmeMessageReadReceiptSummaryList,
  ArkmeMessageReportResult,
  ArkmeMessageWithdrawalResult,
  ArkmeOfficialAuthorProfile,
  ArkmeOpenPrivateChatResult,
  ArkmePendingWrite,
  ArkmeProviderCapabilities,
  ArkmeProviderState,
  ArkmeQuotaSnapshot,
  ArkmeRecordCursor,
  ArkmeRecordTagList,
  ArkmeRecordSearchResult,
  ArkmeRecordingCalendarMonth, ArkmeRecordingDay, ArkmeRecordingPlayback,
  ArkmeRecordingProjectionKind, ArkmeRecordingSearchResult, ArkmeRecordingSection, ArkmeRecordingSpeakerMutationResult,
  ArkmeRecordingSpeakerCandidate, ArkmeRecordingSpeakerPresence, ArkmeRecordingSpeakerRecommendation, ArkmeRecordingSummaryModelConfig, ArkmeRecordingSummaryModelRouteUpdate,
  ArkmeRecordingTranscriptSection, ArkmeRecordingVersion,
  ArkmeRelatedRecordingEligibility, ArkmeRelatedRecordingPage, ArkmeRelatedRecordingPageOptions, ArkmeRelatedQuickNoteDetail, ArkmeRelatedQuickNoteList, ArkmeRichSendInput, ArkmeRecordCaptureContext, ArkmeRecordLocationCapture, ArkmeMessageSnapshotDetail, ArkmeBotMentionInput, ArkmeHumanMentionInput,
  ArkmeSearchHistoryResult,
  ArkmeSearchSceneKind,
  ArkmeSelfRecordItem,
  ArkmeSelfRecordList,
  ArkmeSelfRole,
  ArkmeSelfRoleSnapshot,
  ArkmeSelfSummary,
  ArkmeSourceDirectory,
  ArkmeSourceDirectoryPinResult,
  ArkmeSourceItem,
  ArkmeSourceList,
  ArkmeSourceReadResult,
  ArkmeSourceSendResult,
  ArkmeSharedRecordingPreview,
  ArkmeTimelineCursor,
  ArkmeTimelineAroundPage,
  ArkmeTimelinePage,
  ArkmeTimelineItem,
  ArkmeTopicCreateResult,
  ArkmeTopicDissolveResult,
  ArkmeTopicDissolveProgress,
  ArkmeTopicDissolveTask,
  ArkmeTopicHierarchyMoveResult,
  ArkmeTopicRenameResult,
  ArkmeUploadedAsset,
  ArkmeUnmarkedSpeakerInferenceRetry,
  ArkmeUnmarkedSpeakerMarkResult,
  ArkmeUnmarkedSpeakerOptions,
  ArkmeUnmarkedSpeakerSegmentPage,
  ArkmeUserCardSnapshot,
  ArkmeUserBanOwnerRecord,
  ArkmeUserBanOwnerSnapshot,
  ArkmeUserProfileSnapshot,
  ArkmeWechatCallFilter,
  ArkmeWechatCommonGroupPage,
  ArkmeWechatConversationDetail,
  ArkmeWechatConversationPage,
  ArkmeWechatGroupMemberPage,
  ArkmeWechatLocationPage,
  ArkmeWechatMessageFilter,
  ArkmeWechatMessagePage,
  ArkmeWechatMoneyFlowPage,
  ArkmeWechatPhonePage,
  ArkmeWorldExternalIndexPolicy,
  ArkmeWorldExternalIndexSetting,
  ArkmeWorldRecordExternalIndexPolicyRefResult,
  ArkmeWorldFeedPage,
  ArkmeWorldAuthorLabel,
  ArkmeWorldVoiceprintAvailability,
  ArkmeWorldVoiceprintInviteResult,
  ArkmeWorldVoiceprintPlaybackChunk,
  ArkmeWorldVoiceprintSocialContext,
  ArkmeWorldInteractionCreateResult,
  ArkmeWorldInteractionPage,
  ArkmeWorldInteractionSummary,
  ArkmeWorldPublishFileAssetsInput, ArkmeWorldPublishResult, ArkmeWorldPublishTextInput,
  ArkmeWorldRecordList,
} from './types.js'
import { ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS, ARKME_PROVIDER_CONTRACT_VERSION } from './types.js'

function voiceprintInviteRateLimitMessage(error: unknown): string | undefined {
  if (!(error instanceof ArkmePluginError)) return undefined
  if (error.upstreamStatus !== 429 && error.httpStatus !== 429 && !/\bHTTP\s*429\b/.test(error.message)) return undefined
  const seconds = error.retryAfterMillis === undefined ? 0 : Math.ceil(error.retryAfterMillis / 1000)
  return seconds > 0
    ? `提醒发送太频繁了，请 ${String(seconds)} 秒后再试。`
    : '提醒发送太频繁了，稍后再试。'
}

export { MAX_ARKME_IMAGE_BYTES } from './services/media-service.js'
export {
  MAX_ARKME_RELATED_RECORDING_CURSOR_LENGTH,
  MAX_ARKME_RELATED_RECORDING_PAGE_SIZE,
} from './services/related-recording-service.js'
export { ArkmePluginError, type ArkmeServiceConfig }
export class ArkmeService {
  private readonly logoutFeedback = new LogoutFeedback()

  logoutFailureFeedback() { return this.logoutFeedback.snapshot() }

  private readonly runtime: ServiceRuntime
  private readonly externalAi: ExternalAiService
  readonly accountScope: ReturnType<typeof createArkmeAccountSessionOwner>
  readonly activityLedger: ActivityLedgerClient
  private readonly billingGateway: ArkmeBillingGateway
  private modelDirectoryReader: (() => Promise<import('./dsh-remote/types.js').DshRemoteModelCatalog>) | undefined
  attachModelDirectoryReader(reader: () => Promise<import('./dsh-remote/types.js').DshRemoteModelCatalog>): () => void {
    this.modelDirectoryReader = reader
    return () => { if (this.modelDirectoryReader === reader) this.modelDirectoryReader = undefined }
  }
  private thoughtRealtime: ThoughtRealtimeService | undefined
  private startThoughtRealtime(): void {
    this.thoughtRealtime ??= new ThoughtRealtimeService(this.runtime, this.source, event => this.realtime.emitChatClientEvent({ ...event, revision: this.realtime.nextChatClientRevision() }))
    this.thoughtRealtime.start()
  }
  async recordThoughts(expectedScope: string, recordUids: unknown, signal?: AbortSignal) {
    const result = await readRecordThoughts(this.runtime, expectedScope, recordUids, signal)
    this.startThoughtRealtime()
    return result
  }
  async chatThoughts(expectedScope: string, sourceRef: string, actionRefs: unknown, signal?: AbortSignal) {
    const { readChatThoughts } = await import('./services/chat-thought-service.js')
    const result = await readChatThoughts(this.runtime, expectedScope, sourceRef, actionRefs,
      (source, ref) => this.chat.recordEditHistoryTarget(source, ref), signal)
    this.startThoughtRealtime()
    return result
  }
  /** One signed message, never caller-supplied record IDs or account identities. */
  async sourceMessageThoughts(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<import('./record-thought-contract.js').ArkmeRecordThoughts> {
    signal?.throwIfAborted()
    if (!sourceRef.trim() || sourceRef.length > 4096 || !messageActionRef.trim() || messageActionRef.length > 262144) {
      throw new ArkmePluginError('thought-reply-target-invalid', '想法查询目标无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    const scope = `${this.config.environment}:${session.userId}`
    const target = await this.chat.recordEditHistoryTarget(sourceRef, messageActionRef)
    if (target.viewerUserId !== session.userId) throw new ArkmePluginError('record-thought-account-changed', '账号已切换，请重新读取想法', false, 409)
    // Reuse current deletion/privacy access before and after the Intelligent read.
    // The returned result never contains the owner's memory-snapshot metadata.
    if (target.kind === 'owned') await this.record.personalRecordDetail(target.recordUid, signal)
    const result = target.kind === 'owned'
      ? await this.recordThoughts(scope, [target.recordUid], signal)
      : await this.chatThoughts(scope, sourceRef, [messageActionRef], signal)
    if (target.kind === 'owned') await this.record.personalRecordDetail(target.recordUid, signal)
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('record-thought-account-changed', '账号已切换，请重新读取想法', false, 409)
    }
    return result
  }
  async sourceMessageThoughtContinuations(sourceRef: string, messageActionRef: string, options: { cursor?: string; retryId?: string; signal?: AbortSignal } = {}, signal?: AbortSignal): Promise<import('./thought-continuation.js').ArkmeThoughtContinuationPage> {
    signal ??= options.signal
    const { thoughtContinuations } = await import('./services/thought-continuation-service.js')
    return thoughtContinuations(this.runtime, sourceRef, messageActionRef, options,
      () => this.chat.recordEditHistoryTarget(sourceRef, messageActionRef), uid => this.record.personalRecordDetail(uid, signal), signal)
  }
  async retrySourceMessageThoughtContinuation(sourceRef: string, messageActionRef: string, id: string, signal?: AbortSignal) {
    return this.sourceMessageThoughtContinuations(sourceRef, messageActionRef, { retryId: id }, signal)
  }
  private readonly accountModelListeners = new Set<() => void>()
  onAccountModelsChanged(listener: () => void): () => void { this.accountModelListeners.add(listener); return () => { this.accountModelListeners.delete(listener) } }
  private notifyAccountModelsChanged(): void { for (const listener of this.accountModelListeners) listener() }
  async accountModels(scope?: string, signal?: AbortSignal) {
 if(scope===undefined){const session=await this.runtime.requireSession();scope=`${this.runtime.config.environment}:${session.userId}`}
 return new AccountModelService(this.runtime).settings(scope, signal)
}
  async saveAccountModel(scope: string, input: import('./account-models.js').AccountModelSave, signal?: AbortSignal) { await new AccountModelService(this.runtime).save(scope, input, signal); this.notifyAccountModelsChanged(); return await this.accountModels(scope, signal) }
  async accountModelPreferences(scope: string, revision: number, preferences: import('./account-models.js').AccountModelPreferences, signal?: AbortSignal) { await new AccountModelService(this.runtime).preferences(scope, revision, preferences, signal); this.notifyAccountModelsChanged(); return await this.accountModels(scope, signal) }
  async disableAccountModel(scope: string, revision: number, uid: string, disabled: boolean, signal?: AbortSignal) { await new AccountModelService(this.runtime).disable(scope, revision, uid, disabled, signal); this.notifyAccountModelsChanged(); return await this.accountModels(scope, signal) }
  accountModelUsage(scope: string, query: import('./account-models.js').ModelUsageQuery, signal?: AbortSignal) { return new AccountModelService(this.runtime).usage(scope, query, signal) }
  accountModelHostRequest<T>(scope: string, path: string, body: Record<string, unknown>, signal?: AbortSignal) { return new AccountModelService(this.runtime).request<T>(scope,path,body,signal) }
  private modelConnectorEnroller: ((scope: string) => Promise<unknown>) | undefined
  attachModelConnectorEnroller(enroll: (scope: string) => Promise<unknown>): () => void { this.modelConnectorEnroller=enroll;return () => {if(this.modelConnectorEnroller===enroll)this.modelConnectorEnroller=undefined} }
  async enrollModelConnector(scope: string) { if(!this.modelConnectorEnroller) throw new ArkmePluginError('connector-unavailable','当前 Host 不支持模型连接器',false,503);return await this.modelConnectorEnroller(scope) }
  async modelDirectory(expectedScope: string, signal?: AbortSignal, officialOnly = false) {
    return new ModelDirectoryService(this.runtime, { account: signal=>this.accountModels(expectedScope,signal), dsh: this.modelDirectoryReader,
      arko: signal => this.arko.arkoModelCatalog(signal), recording: (signal,kind) => this.recording.recordingSummaryModelConfig(signal,kind),
      explore: signal => this.explore.modelDirectory(expectedScope, signal) }).read(expectedScope, signal, officialOnly)
  }
  private readonly modelHubListeners = new Set<() => void>()
  onModelHubChanged(listener: () => void): () => void {
    this.modelHubListeners.add(listener)
    return () => { this.modelHubListeners.delete(listener) }
  }
  private notifyModelHubChanged(): void {
    for (const listener of this.modelHubListeners) listener()
  }
  async modelHubCatalog(scope?: string, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).catalog(scope, signal)
  }
  async saveModelHubPlatform(scope: string, input: import('./model-hub.js').ModelHubPlatformSaveRequest, signal?: AbortSignal) {
    const result = await new ModelHubService(this.runtime).savePlatform(scope, input, signal)
    this.notifyModelHubChanged()
    this.notifyAccountModelsChanged()
    return result
  }
  async testModelHubPlatform(scope: string, input: import('./model-hub.js').ModelHubPlatformTestRequest, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).testPlatform(scope, input, signal)
  }
  async identifyModelHubKey(scope: string, input: import('./model-hub.js').ModelHubIdentifyKeyRequest, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).identifyKey(scope, input, signal)
  }
  async deleteModelHubPlatform(scope: string, input: import('./model-hub.js').ModelHubPlatformDeleteRequest, signal?: AbortSignal) {
    const result = await new ModelHubService(this.runtime).deletePlatform(scope, input, signal)
    this.notifyModelHubChanged()
    this.notifyAccountModelsChanged()
    return result
  }
  async saveModelHubCustomModel(scope: string, input: import('./model-hub.js').ModelHubCustomModelSaveRequest, signal?: AbortSignal) {
    const result = await new ModelHubService(this.runtime).saveCustomModel(scope, input, signal)
    this.notifyModelHubChanged()
    this.notifyAccountModelsChanged()
    return result
  }
  async deleteModelHubCustomModel(scope: string, input: import('./model-hub.js').ModelHubCustomModelDeleteRequest, signal?: AbortSignal) {
    const result = await new ModelHubService(this.runtime).deleteCustomModel(scope, input, signal)
    this.notifyModelHubChanged()
    this.notifyAccountModelsChanged()
    return result
  }
  async saveModelHubPreferences(scope: string, input: import('./model-hub.js').ModelHubPreferencesSaveRequest, signal?: AbortSignal) {
    const result = await new ModelHubService(this.runtime).savePreferences(scope, input, signal)
    this.notifyModelHubChanged()
    this.notifyAccountModelsChanged()
    return result
  }
  async applyModelHubMigration(scope: string, input: import('./model-hub.js').ModelHubMigrationApplyRequest, signal?: AbortSignal) {
    const result = await new ModelHubService(this.runtime).applyMigration(scope, input, signal)
    this.notifyModelHubChanged()
    this.notifyAccountModelsChanged()
    return result
  }
  async executeModelHubMedia(scope: string | undefined, input: import('./model-hub.js').ModelHubMediaExecuteRequest, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).executeMedia(scope, input, signal)
  }
  async queryModelHubMediaJobs(scope: string | undefined, input: import('./model-hub.js').ModelHubMediaJobsQueryRequest, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).queryMediaJobs(scope, input, signal)
  }
  async cancelModelHubMediaJob(scope: string | undefined, input: import('./model-hub.js').ModelHubMediaJobCancelRequest, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).cancelMediaJob(scope, input, signal)
  }
  async modelHubArkoCapabilities(scope?: string, signal?: AbortSignal) {
    return await new ModelHubService(this.runtime).arkoCapabilities(scope, signal)
  }
  async extractCreationContext(
    input: import('./creation-context.js').CreationContextExtractRequest,
    signal?: AbortSignal,
  ): Promise<import('./creation-context.js').CreationContextExtractResponse> {
    return await new CreationContextService(this.runtime).extractCreationContext(input, signal)
  }
  async persistMusicWorkFromJob(
    input: {
      job_uid: string
      title?: string
      origin_context?: import('./model-hub.js').ModelHubMusicOriginContext
      creation_context?: import('./creation-context.js').CreationContext
    },
    signal?: AbortSignal,
  ): Promise<{ work?: Record<string, unknown> }> {
    return await new CreationContextService(this.runtime).persistMusicWorkFromJob(input, signal)
  }
  private readonly aiVideo: AiVideoService
  private readonly aiLetter: AiLetterService
  private readonly conversationArrangement: ConversationArrangementService
  private readonly arrangementSource: ArrangementSourceService
  private readonly arrangement: ArrangementService
  private readonly calendar: CalendarService
  private readonly callHistory: CallHistoryService
  private readonly dingTalkArchive: DingTalkArchiveService
  private readonly wechat: WechatService
  private readonly personalKeywords: PersonalKeywordService
  private readonly statistics: StatisticsService
  private readonly people: PeopleService
  private readonly explore: ExploreService
  private readonly recordingEntitiesOwner: RecordingEntityService
  private readonly recording: RecordingService
  /** @internal Built-in loopback confirmation page. */
  readonly recordingDeletionConfirmations: RecordingDeletionConfirmations
  private readonly profile: ProfileService
  private readonly loginDeviceService: LoginDevicesService
  private readonly deviceLock: DeviceLockService
  private readonly auth: AuthService
  private readonly extensionReview: ExtensionReviewService
  private readonly media: MediaService
  private readonly selfRoleAvatars: SelfRoleAvatarStore
  private readonly privacy: ArkmePrivacyVisibilityService
  private readonly directory: ConversationDirectoryService
  private readonly offlineContexts: OfflineContextService
  private readonly recordingFavoriteService: RecordingFavoriteService
  private readonly recordingWorkflowService: RecordingWorkflowService
  private readonly officialNotifications: OfficialNotificationService
  private readonly miniAppNotifications: MiniAppNotificationService
  private readonly docs: DocsService
  private readonly archives: ArchiveService
  private readonly source: SourceService
  private readonly conversationDirectoryVisibility: ConversationDirectoryVisibilityService
  private readonly recordDeletion: RecordDeletionService
  private readonly recordTopicAssignment: RecordTopicAssignmentService
  private readonly record: RecordService
  private readonly search: SearchService
  private readonly bot: BotService
  private readonly messageActions: MessageActionService
  private readonly botConversation: BotConversationService
  private readonly game: GameService
  private readonly deviceRegistration: DeviceRegistrationService
  readonly cloudDevices: CloudDeviceService
  private readonly outgoingCall: OutgoingCallService
  private readonly world: WorldService
  private readonly worldSuggestionsOwner: WorldSuggestionsService
  private readonly directoryExport: RecordDirectoryExportService
  private readonly recordExport: RecordExportService
  private readonly recordManifestImport: RecordManifestImportOwner | undefined
  private readonly arkoTimeline: ArkoTimelineService
  private readonly arko: ArkoService
  private readonly memory: MemoryService
  private readonly group: GroupService
  private readonly publicSocial: PublicSocialService
  private readonly privateGroupCreate: PrivateGroupCreateService
  private readonly identityShare: IdentityShareService
  private readonly commonGroups: CommonGroupService
  private readonly relatedRecording: RelatedRecordingService
  private readonly community: CommunityService
  private readonly realtime: ChatRealtimeService
  private readonly teamNotifications: TeamMessageNotificationService
  private readonly teamDelivery: TeamSendQueue
  private readonly teamWorldOwner: TeamWorldService
  private readonly teamMemoryOwner: TeamMemoryService
  private readonly teamApp: TeamAppService
  private readonly teamForward:TeamMessageForwardService
  async externalChats(operation: import('./team-external-chat-contract.js').ExternalChatOperation, params: Record<string,unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!['list','mine','share','unshare','page'].includes(operation)) throw new Error('Unsupported external chat operation')
    return await this.teamApp.execute(`team.app.external.${operation}`, params, signal)
  }
  async listTeamEntryPreferences(cursor?: string, signal?: AbortSignal, scope?:'workspace'): Promise<import('./team-entry-preference-contract.js').TeamEntryPreferencePage> {
    return await this.teamApp.execute('team.app.entries.list', { ...(cursor ? { cursor } : {}),...(scope?{scope}:{}) }, signal) as import('./team-entry-preference-contract.js').TeamEntryPreferencePage
  }
  async queryTeamEntryPreferences(entries: import('./team-entry-preference-contract.js').TeamEntryReference[], signal?: AbortSignal, scope?:'workspace'): Promise<import('./team-entry-preference-contract.js').TeamEntryPreferencePage> {
    return await this.teamApp.execute('team.app.entries.query', { entries,...(scope?{scope}:{}) }, signal) as import('./team-entry-preference-contract.js').TeamEntryPreferencePage
  }
  async changeTeamEntryPreferences(command: import('./team-entry-preference-contract.js').TeamEntryPreferenceCommand, signal?: AbortSignal): Promise<import('./team-entry-preference-contract.js').TeamEntryPreferencePage> {
    return await this.teamApp.execute('team.app.entries.change', { ...command }, signal) as import('./team-entry-preference-contract.js').TeamEntryPreferencePage
  }
  async listTeamNotificationConversations(side:'team'|'external', cursor?:string, signal?:AbortSignal):Promise<TeamNotificationPage> {
    if (side!=='team' && side!=='external') throw new TypeError('Choose team or external')
    const page = await this.teamApp.execute('team.app.conversations',{side,...(cursor?{cursor}:{})},signal) as import('./team-app-contract.js').TeamPage<import('./team-app-contract.js').TeamConversation>
    return {items:page.items.map(c=>({conversationRef:c.ref,displayName:c.side==='team'?`${c.visitor?.nickname??'用户'} · ${c.channel.name}`:c.channel.name,
      side:c.side,policy:c.notificationPolicy!})),hasMore:page.hasMore,...(page.nextCursor?{nextCursor:page.nextCursor}:{})}
  }
  async getTeamNotificationPolicy(conversationRef:string, signal?:AbortSignal):Promise<TeamNotificationPolicy> {
    return await this.teamApp.execute('team.app.notification-policy.get',{conversationRef},signal) as TeamNotificationPolicy
  }
  async setTeamNotificationPolicy(conversationRef:string, muted:boolean, signal?:AbortSignal):Promise<TeamNotificationPolicy> {
    const value=await this.teamApp.execute('team.app.notification-policy.set',{conversationRef,muted},signal) as TeamNotificationPolicy
    this.realtime.emitChatClientEvent({type:'team-invalidated',revision:this.realtime.nextChatClientRevision(),change:{kind:'team.notification-policy.changed'}})
    return value
  }
  async teamMemberManagement(request: import('./team-member-add-contract.js').TeamMemberManagementRequest, signal?: AbortSignal): Promise<import('./team-member-add-contract.js').TeamMemberManagementResult> {
    if (!request || !['candidates','add','recover','retry','ack'].includes(request.action)) throw new ArkmePluginError('team-member-request-invalid','成员管理请求无效',false,400)
    const {action, ...params} = request
    const operations = {candidates:'team.app.member-candidates',add:'team.app.members.add',recover:'team.app.members.add-recover',retry:'team.app.members.add-retry',ack:'team.app.members.add-ack'} as const
    return await this.teamApp.execute(operations[action], params, signal) as import('./team-member-add-contract.js').TeamMemberManagementResult
  }
  async getTeamProfile(jotmoId:string,signal?:AbortSignal):Promise<ArkmeTeamProfile> {
    const teams=await this.teamApp.execute('team.app.teams',{},signal) as import('./types.js').ArkmeTeam[]
    const team=teams.find(t=>t.jotmoId===jotmoId.trim());if(!team)throw new ArkmePluginError('team-not_accessible','团队不存在或无法访问',false,403)
    return await this.teamApp.execute('team.app.profile.get',{teamRef:team.teamRef},signal) as ArkmeTeamProfile
  }
  async updateTeamProfile(profileRef:string,command:ArkmeTeamProfileUpdate,signal?:AbortSignal):Promise<ArkmeTeamProfileResult> {
    return await this.teamApp.execute('team.app.profile.update',{teamRef:profileRef,...command},signal) as ArkmeTeamProfileResult
  }
  async uploadTeamAvatar(profileRef:string,contentBase64:string,uploadUid:string,signal?:AbortSignal):Promise<{uploadRef:string}> {
    return await this.teamApp.execute('team.app.profile.avatar.upload',{teamRef:profileRef,contentBase64,uploadUid},signal) as {uploadRef:string}
  }
  async uploadTeamAvatarFile(profileRef:string,fileRef:string,uploadUid:string,signal?:AbortSignal):Promise<{uploadRef:string}> {
    const actor=await this.runtime.requireSession()
    const local=await this.filesOwner().readLocal(fileRef)
    if(local.file.size>10*1024*1024)throw new ArkmePluginError('team-avatar-too-large','请选择小于 10MB 的图片',false,400)
    const bytes=await readProfileImage(local.path,signal);signal?.throwIfAborted()
    const current=await this.runtime.accountScopedSession()
    if(current?.userId!==actor.userId||current?.refreshToken!==actor.refreshToken)throw new ArkmePluginError('team-account-changed','登录账号已变化',false,409)
    return await this.uploadTeamAvatar(profileRef,bytes.toString('base64'),uploadUid,signal)
  }
  async abortTeamAvatar(uploadRef:string,signal?:AbortSignal):Promise<void> {await this.teamApp.execute('team.app.profile.avatar.abort',{uploadRef},signal)}
  async forwardTeamMessages(input:import('./team-message-contract.js').TeamForwardInput,signal?:AbortSignal):Promise<import('./types.js').ArkmeSourceSendResult>{return this.teamForward.forward(input,signal)}
  async createTeamMessageCopyLink(conversationRef:string,selections:{messageRef:string;version:number}[],signal?:AbortSignal):Promise<import('./types.js').ArkmeMessageCopyLinkResult>{
    return await this.executeTeamApp('team.app.copy-link',{conversationRef,selections},signal) as import('./types.js').ArkmeMessageCopyLinkResult
  }
  async recallTeamMessage(conversationRef:string,messageRef:string,signal?:AbortSignal):Promise<import('./team-message-contract.js').TeamRecallResult>{
    return await this.executeTeamApp('team.app.recall',{conversationRef,messageRef},signal) as import('./team-message-contract.js').TeamRecallResult
  }
  async reportTeamMessage(conversationRef:string,messageRef:string,version:number,reason:import('./team-message-contract.js').TeamReportReason,description='',signal?:AbortSignal):Promise<import('./team-message-contract.js').TeamReportResult>{
    return await this.executeTeamApp('team.app.report',{conversationRef,messageRef,version,reason,description},signal) as import('./team-message-contract.js').TeamReportResult
  }
  async preflightTeamMessages(conversationRef:string,selections:{messageRef:string;version:number}[],signal?:AbortSignal):Promise<import('./team-app-contract.js').TeamMessage[]>{
    return await this.executeTeamApp('team.app.preflight',{conversationRef,selections},signal) as import('./team-app-contract.js').TeamMessage[]
  }
  async readTeamMarks(conversationRef:string,audience:import('./team-message-contract.js').TeamMarkAudience,markRefs:string[],signal?:AbortSignal):Promise<{actionRef:string;snapshot:import('./message-annotations.js').MessageUnderlineSnapshot}[]> {
    return await this.executeTeamApp('team.app.mark.list',{conversationRef,audience,markRefs},signal) as {actionRef:string;snapshot:import('./message-annotations.js').MessageUnderlineSnapshot}[]
  }
  async changeTeamMark(conversationRef:string,audience:import('./team-message-contract.js').TeamMarkAudience,markRef:string,change:import('./message-annotations.js').MessageUnderlineChange,signal?:AbortSignal):Promise<import('./message-annotations.js').MessageUnderlineSnapshot> {
    return await this.executeTeamApp('team.app.mark.change',{conversationRef,audience,markRef,change},signal) as import('./message-annotations.js').MessageUnderlineSnapshot
  }
  async editTeamMessage(command:import('./team-snapshot-contract.js').TeamEditCommand,signal?:AbortSignal):Promise<{version:number}>{return await this.executeTeamApp('team.app.edit',command as unknown as Record<string,unknown>,signal) as {version:number}}
  async readTeamEditReceipt(conversationRef:string,messageRef:string,revisionUid:string,signal?:AbortSignal):Promise<import('./team-snapshot-contract.js').TeamEditReceipt>{return await this.executeTeamApp('team.app.snapshot.receipt',{conversationRef,messageRef,revisionUid},signal) as import('./team-snapshot-contract.js').TeamEditReceipt}
  async freezeTeamEditMetadata(conversationRef:string,messageRef:string,metadata:import('./team-snapshot-contract.js').TeamEditMetadata,signal?:AbortSignal):Promise<{metadataRef:string}>{return await this.executeTeamApp('team.app.snapshot.seal',{conversationRef,messageRef,operationUid:metadata.revision_uid,kind:'edit',metadata},signal) as {metadataRef:string}}
  async teamSnapshotCapabilities(signal?: AbortSignal): Promise<{schemaVersion:0|1;recordPropertiesVersion:0|1}> { return await this.executeTeamApp('team.app.snapshot.capabilities',{},signal) as {schemaVersion:0|1;recordPropertiesVersion:0|1} }
  async freezeTeamMetadata(conversationRef:string,operationUid:string,metadata:import('./team-snapshot-contract.js').TeamRecordMetadata,signal?:AbortSignal):Promise<{metadataRef:string}> {return await this.executeTeamApp('team.app.snapshot.seal',{conversationRef,operationUid,kind:'send',metadata},signal) as {metadataRef:string}}
  async readTeamMessageSnapshot(conversationRef:string,messageRef:string,signal?:AbortSignal):Promise<import('./team-snapshot-contract.js').TeamMessageSnapshot> {return await this.executeTeamApp('team.app.snapshot.read',{conversationRef,messageRef},signal) as import('./team-snapshot-contract.js').TeamMessageSnapshot}
  async listTeamConversations(side:TeamSide,options:{cursor?:string;limit?:number}={},signal?:AbortSignal):Promise<TeamPage<TeamConversation>> {
    if (!['team','external'].includes(side)) throw new TypeError('Invalid Team side')
    return await this.executeTeamApp('team.app.conversations',{side,...options},signal) as TeamPage<TeamConversation>
  }
  async readTeamExtensions(conversationRef:string,messageRef:string,options:import('./team-message-contract.js').TeamExtensionOptions={},signal?:AbortSignal):Promise<import('./team-app-contract.js').TeamExtensionPage> {
    return await this.executeTeamApp('team.app.extensions',{conversationRef,messageRef,...options},signal) as import('./team-app-contract.js').TeamExtensionPage
  }
  async teamHistory(conversationRef:string,action:import('./team-history-contract.js').TeamHistoryAction,options:import('./team-history-contract.js').TeamHistoryOptions={},signal?:AbortSignal):Promise<import('./team-history-contract.js').TeamHistoryResponse>{return await this.executeTeamApp('team.app.history',{conversationRef,action,options},signal) as import('./team-history-contract.js').TeamHistoryResponse}
  async readTeamHistoryExportChunk(resultRef:string,cursor?:string,signal?:AbortSignal):Promise<import('./team-history-contract.js').TeamHistoryExportChunk>{return await this.executeTeamApp('team.app.history.chunk',{resultRef,...(cursor?{cursor}:{})},signal) as import('./team-history-contract.js').TeamHistoryExportChunk}
  async readTeamMentionCandidates(conversationRef:string,teamRef:string,options:{cursor?:string;limit?:number}={},signal?:AbortSignal):Promise<import('./team-message-contract.js').TeamMentionCandidatePage> {
    if (!conversationRef || !teamRef) throw new TypeError('Team mention candidates require conversation and Team references')
    return await this.executeTeamApp('team.app.members',{conversationRef,teamRef,pageCursor:options.cursor,limit:options.limit,mentionCandidates:true},signal) as import('./team-message-contract.js').TeamMentionCandidatePage
  }
  async readTeamMessages(conversationRef:string,options:TeamMessageReadOptions={},signal?:AbortSignal):Promise<TeamTimeline> {
    return await this.executeTeamApp(options.messageRef?'team.app.locate':'team.app.timeline',{conversationRef,...options},signal) as TeamTimeline
  }
  async sendTeamMessage(command:TeamSendInput,signal?:AbortSignal):Promise<TeamSendTask> {
    signal?.throwIfAborted()
    return await this.executeTeamApp('team.app.send.enqueue',command as unknown as Record<string,unknown>,signal) as TeamSendTask
  }
  async teamMessageTasks(conversationRef:string,signal?:AbortSignal):Promise<TeamSendTask[]> {
    return await this.executeTeamApp('team.app.send.tasks',{conversationRef},signal) as TeamSendTask[]
  }
  async updateTeamSend(conversationRef:string,taskRef:string,action:'retry'|'cancel',signal?:AbortSignal):Promise<TeamSendTask> {
    if (!['retry','cancel'].includes(action)) throw new TypeError('Invalid Team send action')
    return await this.executeTeamApp(action==='retry'?'team.app.send.retry-task':'team.app.send.cancel-task',{conversationRef,taskRef},signal) as TeamSendTask
  }
  async fetchTeamMedia(
    mediaRef: string,
    range: string | undefined,
    signal: AbortSignal,
    options?: { variant?: 'original' | 'thumb' },
  ) { return await this.teamApp.fetchMedia(mediaRef, range, signal, options) }
  async readCachedTeamBootstrapAvatars(signal?: AbortSignal, maxBytes?: number): Promise<Record<string, import('./types.js').ArkmeImagePayload>> {
    const session = await this.runtime.requireSession()
    return await this.teamApp.readCachedBootstrapAvatars(session, signal, maxBytes)
  }
  async resolveMiniAppTeamGrantRefs(teamRefs: readonly string[], signal?: AbortSignal) { return await this.teamApp.resolveMiniAppTeamRefs(teamRefs, signal) }
  async resolveMiniAppDeepLinkTeamHint(hint: { teamId?: number; teamJotmoId?: string; expectedEnvironment?: 'prod' | 'test' }, signal?: AbortSignal) { return await this.teamApp.resolveMiniAppDeepLinkTeamHint(hint, signal) }
  async resolveMiniAppTeamGrantRefGroups(groups: readonly (readonly string[])[], signal?: AbortSignal) { return await this.teamApp.resolveMiniAppTeamRefGroups(groups, signal) }
  async projectMiniAppGrantedTeamRefs(input: { grantsByScope: ReadonlyMap<string, readonly number[]>; candidateTeamRefs?: readonly string[] }, signal?: AbortSignal) { return await this.teamApp.projectMiniAppGrantedTeamRefs(input, signal) }
  async worldSuggestions(input: import('./world-suggestions-contract.js').WorldSuggestionsRequest, signal?: AbortSignal) { return this.worldSuggestionsOwner.execute(input, signal) }
  async worldSuggestionDraft(origin: import('./world-publish-source.js').WorldPublishOrigin, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const source = await this.worldSuggestionsOwner.resolve(`${this.runtime.config.environment}:${session.userId}`, origin, signal)
    return { ...source, sourceRef: origin.sourceRef, itemUid: origin.itemUid }
  }
  async worldPublications(input: import('./world-publication-contract.js').WorldPublicationRequest, signal?: AbortSignal) { return new WorldPublicationService(this.runtime, this.record, this.chat, this.world, this.teamWorldOwner, (origin, account, requestSignal) => this.worldSuggestionsOwner.resolve(account, origin, requestSignal)).execute(input, signal) }
  async teamWorld(input: import('./team-world-contract.js').TeamWorldRequest, signal?: AbortSignal) { return this.teamWorldOwner.execute(input, signal) }
  async teamMemory(input: import('./team-memory-contract.js').TeamMemoryRequest, signal?: AbortSignal) { return this.teamMemoryOwner.execute(input, signal) }
  async executeTeamApp(operation: TeamAppOperation, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (operation === 'team.app.world.view') {
      signal?.throwIfAborted()
      if (params.includeMemberTeam !== undefined && typeof params.includeMemberTeam !== 'boolean') throw new ArkmePluginError('team-world-invalid', '团队世界请求无效', false, 400)
      await this.teamApp.assertViewer(params.expectedAccountKey)
      const context = await this.teamWorld({ action: 'context', accountKey: String(params.expectedAccountKey), jotmoId: String(params.jotmoId) }, signal) as import('./team-world-contract.js').TeamWorldContext
      const session = await this.runtime.requireSession(), teamID = await this.teamApp.worldTeamID(context.teamRef, session.userId)
      const teams = params.includeMemberTeam === false || !context.capabilities.publish ? []
        : await this.teamApp.execute('team.app.teams', { expectedAccountKey: params.expectedAccountKey }, signal) as import('./types.js').ArkmeTeam[]
      signal?.throwIfAborted()
      const feed = await this.world.listMixedFeed({ teamID, ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(signal ? { signal } : {}) })
      const memberTeam = context.capabilities.publish ? teams.find(t => t.jotmoId === context.jotmoId) : undefined
      signal?.throwIfAborted()
      await this.teamApp.assertViewer(params.expectedAccountKey)
      return { state: 'ready', context, team: { name: context.name, jotmoId: context.jotmoId, ...(memberTeam ? { avatar: memberTeam.avatar } : {}) }, ...(memberTeam ? { memberTeam } : {}), feed } satisfies import('./team-world-contract.js').TeamWorldView
    }
    if (['team.app.send.enqueue' , 'team.app.send.tasks', 'team.app.send.retry-task', 'team.app.send.cancel-task'].includes(operation)) {
      await this.teamApp.assertViewer(params.expectedAccountKey)
    }
    if (operation === 'team.app.send.enqueue') return await this.teamDelivery.enqueue(params as unknown as TeamSendInput)
    if (operation === 'team.app.send.tasks') return await this.teamDelivery.list(String(params.conversationRef ?? ''))
    if (operation === 'team.app.send.retry-task') return await this.teamDelivery.retry(String(params.conversationRef ?? ''), String(params.taskRef ?? ''))
    if (operation === 'team.app.send.cancel-task') return await this.teamDelivery.cancel(String(params.conversationRef ?? ''), String(params.taskRef ?? ''))
    return await this.teamApp.execute(operation, params, signal)
  }
  async personalKeywordsRead(input: unknown, signal?: AbortSignal) { return this.personalKeywords.read(input, false, signal) as Promise<import('./analytics-contract.js').PersonalKeywordSummary> }
  async personalKeywordRecords(input: unknown, signal?: AbortSignal) { return this.personalKeywords.read(input, true, signal) as Promise<import('./analytics-contract.js').PersonalKeywordRecords> }
  async analyticsRead(input: import('./analytics-contract.js').AnalyticsReadInput, signal?: AbortSignal): Promise<unknown> {
    if (input.kind === 'personal_keywords') return input.action === 'state' ? this.personalKeywordsRead(input.query, signal) : this.personalKeywordRecords(input.query, signal)
    if (input.kind === 'conversation_words') {
      if (input.action === 'state') return this.conversationWordsState(input.query, signal)
      if (input.action === 'participants') return this.conversationWordsParticipants(input.query, signal)
      return this.conversationWordsMessages(input.query, signal)
    }
    if (input.kind === 'conversation_activity') {
      if (input.action === 'state') return this.conversationActivityRead(input.query, signal)
      if (input.action === 'participants') return this.conversationActivityParticipants(input.query, signal)
      return this.conversationActivityMessages(input.query, signal)
    }
    throw new Error('统计能力不支持此操作')
  }
  async statisticsRead(kind: 'detail' | 'active' | 'long', input: unknown, signal?: AbortSignal) { return this.statistics.read(kind, input, signal) }

  async exploreSettings(module: unknown, signal?: AbortSignal, options?: {part?: unknown; expectedAccountScope?: unknown}) { return this.explore.settings(module, signal, options) }
  async saveExploreSettings(input: Record<string, unknown>, signal?: AbortSignal) { return this.explore.saveSettings(input, signal) }
  async explorePage(query: ExploreQuery, signal?: AbortSignal) { return this.explore.page(query, signal) }
  async exploreDetail(ref: string, cursor?: string, signal?: AbortSignal, part?: import('./explore-contract.js').ExploreDetailPart) { return this.explore.detail(ref, cursor, signal, part) }
  async exploreEnrich(refs: unknown, signal?: AbortSignal) { return this.explore.enrich(refs, signal) }
  async exploreMutate(input: ExploreMutation, signal?: AbortSignal) { return this.explore.mutate(input, signal) }
  async exploreRecordEntities(recordUid: string, signal?: AbortSignal) { return this.explore.recordEntities(recordUid, signal) }
  async relationPage(query: Omit<ExploreQuery,'module'>, signal?: AbortSignal) { return this.explore.relationPage(query,signal) }
  async relationRecords(query: {ref:string;cursor?:string}, signal?: AbortSignal) { return this.explore.relationRecordsPage(query.ref,query.cursor,signal) }
  async peopleIdentities(action: unknown, params: Record<string, unknown>, signal?: AbortSignal) { return this.people.identityAction(action, params, signal) }
  async peopleList(source: unknown, signal?: AbortSignal, cursor?: unknown, query?: unknown) { return this.people.list(source, signal, cursor, query) }
  async peopleOpenChat(ref: string, signal?: AbortSignal) { return this.people.openChat(ref, signal) }
  async exploreSource(ref: string, signal?: AbortSignal) { return this.explore.source(ref, signal) }
  async personalRecordDetail(recordUid: string, signal?: AbortSignal): Promise<ArkmeTimelineItem> { return await this.record.personalRecordDetail(recordUid, signal) }
  private readonly interwoven: InterwovenService
  private readonly linkMetadata: ArkmeLinkMetadataService
  private readonly aiPolish: GroupAiPolishService
  private readonly stopChatReadScope?: () => void
  private readonly chat: ChatService
  private readonly stickerPacks: StickerPackService
  private readonly selfRoles: SelfRoleService
  private readonly recordEditHistory: RecordEditHistoryService
  private readonly relatedQuickNote: RelatedQuickNoteService
  private readonly contact: ContactService
  private readonly contactDirectory: ContactDirectoryService
  private readonly speakerDirectory: SpeakerDirectoryService
  private readonly unmarkedSpeaker: UnmarkedSpeakerService
  private readonly voiceprint: VoiceprintService
  private readonly userBan: UserBanService
  private readonly directMessageAdmissionOwner: DirectMessageAdmissionService
  private readonly backgroundSoundPreferenceOwner: BackgroundSoundPreferenceService
  private readonly membershipOwner: MembershipService
  private readonly fileTransfers: FileTransfers | undefined
  private readonly desktopScreenshot: ArkmeDesktopScreenshot
  private readonly recordingPresenceWriter: RecordingPresenceWriter
  private localFileOpener?: (path: string, signal: AbortSignal) => Promise<void>
  private readonly accountResetRegistry = new AccountResetRegistry()
  private stopAccountResetScope: (() => void) | undefined
  private activeResetUserId: number | undefined
  private readonly resetOnLastTransition = new Set<number>()
  private readonly conversationListPreference: ConversationListPreferenceService
  private readonly nativeAnnotationService: NativeAnnotationsService
  private worldVoiceprintInviteVariantIndex = 0
  private dayRecapService: { generate(value: unknown, callerSignal?: AbortSignal): Promise<DayRecapResult> } | undefined
  private dayRecapFactory: ((assertAccount: (scope: string) => Promise<void>) => { generate(value: unknown, callerSignal?: AbortSignal): Promise<DayRecapResult> }) | undefined
  private readonly conversationActivity: ConversationActivityService
  private readonly conversationWords: ConversationWordFrequencyService
  private readonly speechStatistics: RecordingSpeechStatisticsService
  private readonly calendarDayReview: CalendarDayReviewService
  private realtimeDictation?: RealtimeDictationService
  get realtimeDictationOwner() { return this.realtimeDictation ??= new RealtimeDictationService(this.runtime) }
  async realtimeDictationCommand(request: RealtimeDictationRequest, signal?: AbortSignal) { return await this.realtimeDictationOwner.command(request, signal) }
  private dictationOwner?: DictationService
  async transcribeDictation(input: { expectedUserId: number; segmentId: string; pcm: string }, signal?: AbortSignal) {
    this.dictationOwner ??= new DictationService(this.runtime)
    return await this.dictationOwner.transcribe(input, signal)
  }
  constructor(
    private readonly config: ArkmeServiceConfig,
    private readonly sessionStore: ArkmeSessionStore,
    private readonly stateStore: StateStore,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly pendingSessionStore?: ArkmeSessionStore,
    outgoingCallBroker = new ArkmeOutgoingCallBroker(),
    billingGateway?: ArkmeBillingGateway,
    linkDocumentReader?: ArkmeLinkDocumentReader,
    localDshQuery?: () => unknown,
    dayRecapFactory?: (assertAccount: (scope: string) => Promise<void>) => { generate(value: unknown, callerSignal?: AbortSignal): Promise<DayRecapResult> },
    createTimelineCache?: (directory: string) => TimelineCachePort,
  ) {
    this.dayRecapFactory = dayRecapFactory
    this.accountScope = createArkmeAccountSessionOwner(sessionStore, fetchImpl)
    this.runtime = new ServiceRuntime(config, sessionStore, stateStore, fetchImpl, pendingSessionStore, this.accountScope)
    this.externalAi = new ExternalAiService(this.runtime, this.accountScope, fetchImpl)
    this.nativeAnnotationService = new NativeAnnotationsService(this.runtime)
    this.recordingPresenceWriter = new RecordingPresenceWriter(this.runtime, config.fileStateDirectory ?? join(homedir(), '.arkme', 'recording-presence'))
    this.billingGateway = billingGateway ?? new HttpArkmeBillingGateway(this.runtime)
    this.privacy = new ArkmePrivacyVisibilityService(this.runtime)
    this.aiVideo = new AiVideoService(this.runtime)
    this.aiLetter = new AiLetterService(this.runtime)
    this.arrangement = new ArrangementService(this.runtime)
    this.wechat = new WechatService(
      this.runtime,
      () => this.media,
      () => ({
        resolveBoundChatSource: async (chatSessionUid, signal) => {
          const trimmed = chatSessionUid.trim()
          if (trimmed === '') return undefined
          const resolved = await this.source.chatSourcesBySessionUids([trimmed], signal)
          return resolved.get(trimmed)
        },
      }),
    )
    this.profile = new ProfileService(this.runtime, {
      onSelfProfileUpdated: (accountScope, snapshot) => {
        if (this.realtime === undefined) return
        this.realtime.emitChatClientEvent({
          type: 'self-profile-updated',
          revision: this.realtime.nextChatClientRevision(),
          accountScope,
          snapshot,
        })
      },
    })
    this.selfRoleAvatars = new SelfRoleAvatarStore(join(config.fileStateDirectory ?? join(homedir(), '.arkme'), 'self-role-avatars'))
    this.teamApp = new TeamAppService(this.runtime, this.profile, {
      openPrivateChatFromUser: (peer, options) => this.chat.openPrivateChatFromUser(peer, options),
      readSourceAround:(source,uid,owner,options)=>this.chat.readSourceAround(source,uid,owner,options),
    }, {
      privateRemarksByUserIds: (ids, options) => this.source.privateRemarksByUserIds(ids, options),
      openSourceRef: (ref, userId) => this.source.openSourceRef(ref, userId),
      sourceItem:source=>this.source.sourceItem(source),
      sealSourceRef:(...args)=>this.source.sealSourceRef(...args),
      chatDirectorySourceKey:(...args)=>this.source.chatDirectorySourceKey(...args),
      groupDirectoryAvatars:(...args)=>this.source.groupDirectoryAvatars(...args),
    }, {
      list: async (kind, options) => {
        if (kind === 'contacts') return await this.contactDirectory.teamMemberCandidates(options)
        if (kind === 'group') return await this.chat.teamMemberCandidates(options.sourceRef!, options)
        const page = await this.source.listSources('root', { ...options, limit: 50 })
        return {
          items: page.items.flatMap(item => item.kind === 'private_chat' && item.peerUserId ? [{
            userId: item.peerUserId, displayName: item.displayName,
            ...(item.privateNickname ? { nickname: item.privateNickname } : {}),
            ...(item.avatarRef ? { avatarRef: item.avatarRef } : {}),
          }] : []),
          groups: page.items.filter(item => item.kind === 'group_chat'), hasMore: page.hasMore,
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        }
      },
    }, { resolve: async (recipient, session, signal) => {
      if(recipient.kind==='team-customer')return this.teamApp.resolveOutboundCustomer(recipient.conversationRef,session,signal)
      if(recipient.kind==='profile-link') return await this.identityShare.teamRecipient(`${this.config.environment}:${session.userId}`, recipient.url, recipient.expectedUserId, signal)
      if(recipient.kind==='public-person')return recipient.userId
      if(recipient.kind==='chat-member')return (await this.chat.memberWorldTarget(recipient.sourceRef,recipient.memberRef,signal)).userId
      if(recipient.kind==='directory-contact')return await this.contactDirectory.resolveTeamRecipient(recipient.contactRef,signal)
      return await this.contact.resolveRegisteredContactUserId(recipient.contactRef,session,signal)
    } })
    this.teamApp.attachSelfNicknameListener(({ teamKey }) => {
      this.realtime.emitChatClientEvent({
        type: 'team-invalidated',
        revision: this.realtime.nextChatClientRevision(),
        change: { kind: 'team.member.nickname.changed', teamKey },
      })
    })
    this.teamDelivery = new TeamSendQueue({
      metadataDigest: (conversation,uid,ref,user) => this.teamApp.sendMetadataDigest(conversation,uid,ref,user),
      currentUser: async () => (await this.runtime.accountScopedSession())?.userId,
      files: () => this.filesOwner(),
      identify: (ref, user) => this.teamApp.conversationKey(ref, user),
      identifyReply: (conversation, message, user) => this.teamApp.replyKey(conversation, message, user),
      execute: (op, params, signal) => this.teamApp.execute(op, params, signal),
    })
    this.teamDelivery.start()
    this.callHistory = new CallHistoryService(this.runtime, this.profile, {
      forwardContentBlocks: (files, viewerUserId) => this.media.forwardContentBlocks(files, viewerUserId),
    }, {
      privateRemarksByUserIds: (userIds, options) => this.source.privateRemarksByUserIds(userIds, options),
    })
    this.dingTalkArchive = new DingTalkArchiveService(this.runtime, () => this.media)
    this.extensionReview = new ExtensionReviewService(this.runtime, this.profile, {
      createTextForConversation: async (recordUid, textContent) => {
        return await this.createTextForConversation(recordUid, textContent)
      },
    })
    this.media = new MediaService(
      this.runtime,
      this.profile,
      { openWorldImageRef: async (imageRef, viewerUserId) => await this.openWorldImageRef(imageRef, viewerUserId) },
      { recordUid: raw => this.recordUid(raw) }, { openBotImageRef: async (imageRef, viewerUserId) => await this.bot.openBotImageRef(imageRef, viewerUserId) },
      this.selfRoleAvatars,
      { downloadChunk: (sha256, offset, signal) => this.dingTalkArchive.downloadChunk(sha256, offset, signal) },
    )
    const roleLocal = this.stateStore as StateStore & Partial<ArkmeLocalDatabase>
    this.selfRoles = new SelfRoleService(this.runtime, roleLocal.selfRoleSync === undefined ? undefined : roleLocal as ArkmeLocalDatabase, this.selfRoleAvatars, this.media)
    this.source = new SourceService(this.runtime, this.profile, {
      summary: async () => await this.summary(),
      recordItem: raw => this.recordItem(raw),
      isDSHAgentInput: raw => this.record.isDSHAgentInput(raw),
      isPrivacyLocked: raw => this.record.isPrivacyLocked(raw),
    }, this.privacy)
    this.source.setTeamGroupSearcher(async (keyword, signal) => await this.teamApp.searchWorkspaceGroupSources(keyword, signal))
    this.offlineContexts = new OfflineContextService(this.runtime,this.source,this.media, async userId => await this.realtime.invalidateOfflineContextProjection(userId))
    this.recordingFavoriteService = new RecordingFavoriteService(this.runtime, this.media)
    this.recordingWorkflowService = new RecordingWorkflowService(this.runtime)
    this.officialNotifications = new OfficialNotificationService(this.runtime, { includeGovernanceNotices: true })
    this.miniAppNotifications = new MiniAppNotificationService(this.runtime)
    this.docs = new DocsService(this.runtime)
    this.archives = new ArchiveService(this.runtime, this.source)
    this.recordDeletion = new RecordDeletionService(this.runtime, this.source, undefined,
      async userId => this.fileTransfers ? this.fileTransfers.retainedSendUids(userId) : [])
    this.recordTopicAssignment = new RecordTopicAssignmentService(this.runtime, this.source)
    this.record = new RecordService(this.runtime, this.media, this.source, this.privacy, {
      files: async () => await this.filesOwner().files(),
      readLocal: async ref => ({ file: (await this.filesOwner().readLocal(ref)).file }),
      uploadRefs: async refs => await this.filesOwner().uploadRefs(refs),
      withReferences: async (refs, userId, persist) => await this.filesOwner().withReferences(refs, userId, persist),
    }, async (userId, uid) => { await this.realtime.invalidateRecordProjection({ recordUids: [uid], expectedUserId: userId }) },
    async (source, text, humans, bots, session, textFormat,teams) => await this.chat.resolveMentions(
      source, text, text, humans, bots, session, undefined, textFormat,teams,
    ), async session => await this.profile.recordSenderSnapshot(session), this.profile)
    this.conversationArrangement = new ConversationArrangementService(this.runtime, this.source, this.arrangement, this.teamApp)
    this.arrangementSource = new ArrangementSourceService(this.runtime, this.arrangement, this.privacy, this.record, this.callHistory, this.source, this.teamApp)
    this.record.selfRoles = this.selfRoles
    this.calendar = new CalendarService(this.runtime, this.privacy, this.media, this.record, this.source, this.callHistory,
      (raw, session) => this.chat.calendarSharedRecordingPreview(raw, session))
    this.search = new SearchService(this.runtime, this.record, this.media, this.source, this.privacy, this.profile)
    this.search.ownLocationSnapshot = (recordUid, signal) => this.chat.ownedRecordLocationSnapshot(recordUid, signal)
    this.search.articleActionRef = (raw, sourceRef, signal) => this.chat.articleSearchActionRef(raw, sourceRef, signal)
    if (localDshQuery !== undefined) this.search.localDshQuery = localDshQuery
    this.bot = new BotService(this.runtime, this.source)
    this.teamForward=new TeamMessageForwardService(this.runtime,this.teamApp,this.source,async(target,sequence)=>{
      if(target.kind==='private_chat'||target.kind==='group_chat') { if(!target.groupDelegation)this.realtime.scheduleChatSessionProjection(target.ownerRef,sequence??0) }
      else await this.realtime.invalidateRecordProjection({ appended: true })
    })
    this.messageActions = new MessageActionService(
      new ArkmeMessageActionGateway(
        this.runtime,
        this.source,
        async (target, sequence) => {
          if (target.kind === 'private_chat' || target.kind === 'group_chat') {
            if (!target.groupDelegation) this.realtime.scheduleChatSessionProjection(target.ownerRef, sequence ?? 0)
          } else {
            await this.realtime.invalidateRecordProjection({ appended: true })
          }
        },
        async session => await this.profile.recordSenderSnapshot(session),
      ),
      this.bot,
      new LocalMessageActionCapabilityCodec(async () => await this.runtime.stateStore.uniqueCode()),
      { read: (anchors, userId, signal) => this.arko.actionMessages(anchors, userId, signal) },
    )
    this.deviceRegistration = new DeviceRegistrationService(this.runtime)
    this.game = new GameService(this.runtime, this.deviceRegistration, this.profile)
    this.outgoingCall = new OutgoingCallService(this.runtime, this.source, this.profile, outgoingCallBroker, this.deviceRegistration)
    this.world = new WorldService(
      this.runtime,
      { refreshProfile: async () => await this.refreshProfile() },
      this.media,
      this.record,
      this.source,
    )
    this.recordExport = new RecordExportService(this.runtime)
    this.directoryExport = new RecordDirectoryExportService(this.runtime)
    this.worldSuggestionsOwner = new WorldSuggestionsService(this.runtime, {
      selfSource: async signal => (await this.source.selfTarget(signal)).sourceRef,
      source: (sourceRef, uid, signal) => this.record.worldPublishSource(sourceRef, uid, signal),
    })
    this.teamWorldOwner = new TeamWorldService(this.runtime, {
      publicPreviews: (refs, signal) => this.world.readPublicPreviews(refs, signal),
      actorNames: async (ids, signal) => {
        const profiles = await this.profile.publicProfileSummariesByUserIds(ids, await this.runtime.requireSession(), signal, 5_000)
        return new Map([...profiles].map(([id, profile]) => [id, profile.displayName ?? '']))
      },
      reactionTarget: wire => new WorldReactionService(this.runtime, ref => this.world.reactionTarget(ref)).reference(wire),
      feed: (teamID, cursor, limit, signal) => this.world.listMixedFeed({ teamID, ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}), ...(signal ? { signal } : {}) }),
      teamID: (ref, actor) => this.teamApp.worldTeamID(ref, actor), teamRef: (id, actor) => this.teamApp.worldTeamRef(id, actor),
      recordRef: uid => this.world.publicationReference(uid), recordUID: async ref => (await this.world.reactionTarget(ref)).record_uid!,
      source: async (origin, version, signal) => {
        if (origin.kind === 'local') return { kind: 'local', label: origin.sourceLabel, at: origin.sendAtMillis }
        if (origin.kind === 'arko') {
          await this.worldArkoPublishSource(origin.sessionId, origin.messageId, signal)
          return { kind: 'arko', session_uid: String(origin.sessionId), message_uid: String(origin.messageId) }
        }
        if (origin.kind === 'action') {
          const identity = await this.messageActions.worldSourceIdentity(origin.sourceRef, origin.actionRef, signal)
          if (identity.ownerKind === 'agent') return { kind: 'arko', session_uid: String(identity.agentSessionId), message_uid: String(identity.agentMessageId) }
          return this.bot.teamWorldSource(origin.sourceRef, identity, signal)
        }
        const source = origin.kind === 'suggestion'
          ? await this.worldSuggestionsOwner.resolve(`${this.runtime.config.environment}:${(await this.runtime.requireSession()).userId}`, origin, signal)
          : await this.record.worldPublishSource(origin.sourceRef, origin.itemUid, signal)
        if (source.version !== version) throw new ArkmePluginError('world-source-changed', '原内容已变化，请重新打开发布窗口', false, 409)
        return { kind: 'record', record_uid: source.itemUid, version: source.version }
      },
    })
    this.teamMemoryOwner = new TeamMemoryService(this.runtime, {
      teamID: (ref, actor) => this.teamApp.worldTeamID(ref, actor),
    })
    this.arkoTimeline = new ArkoTimelineService(this.runtime, this.source)
    this.arko = new ArkoService(this.runtime, this.profile, this.messageActions, {
      read: async ref => { const file=(await this.filesOwner().files()).find(file=>file.fileRef===ref);if (!file) throw new ArkmePluginError('file-ref-invalid','图片引用无效或不属于当前账号',false);return {file} },
withReferences: (refs,userId,persist)=>this.filesOwner().withReferences(refs,userId,persist),
      upload: (refs, signal) => this.filesOwner().uploadRefs(refs, signal),
      project: (raw, userId) => this.media.richContentBlocks(raw, userId, [], undefined, { kind: 'file_asset' }),
      seedAvatarUrl: (userId, uid, signedUrl) => this.media.seedFileAssetAvatarUrl(userId, uid, signedUrl),
    }, (userId, chatSessionUid) => this.source.chatDirectorySourceKey(userId, chatSessionUid))
    this.memory = new MemoryService(this.runtime)
    this.activityLedger = new ActivityLedgerClient(this.runtime, {
      stateFilePath: join(config.fileStateDirectory ?? join(homedir(), '.arkme'), 'activity-ledger',
        `${config.environment}-${createHash('sha256').update(config.memoryCoreBaseUrl ?? config.environment).digest('hex').slice(0, 16)}.json`),
    })
    this.commonGroups = new CommonGroupService(this.runtime, this.source, {
      directory: {
        privatePeerUserId: (userId, chatSessionUid) => this.directory.privatePeerUserId(userId, chatSessionUid),
        groupAvatars: (userId, chatSessionUids) => this.directory.groupAvatars(userId, chatSessionUids),
      },
      onAvatarsUpdated: (userId, peerChatSessionUid) => {
        void Promise.all([
          this.runtime.accountScopedSession(),
          this.source.chatDirectorySourceKey(userId, peerChatSessionUid),
        ]).then(([current, sourceKey]) => {
          if (current?.userId !== userId) return
          this.realtime.emitChatClientEvent({
            type: 'common-groups-avatars-updated',
            revision: this.realtime.nextChatClientRevision(),
            sourceKey,
          })
        }).catch(() => undefined)
      },
    })
    this.group = new GroupService(this.runtime, this.source, this.profile, {
      sendPrivateText: async (sourceRef, chatSessionUid, text, recordUid, relationUid, session, signal) => {
        await this.chat.sendChatSourceTextRaw(
          sourceRef, chatSessionUid, text, recordUid, relationUid, session, undefined, undefined, signal,
        )
      },
    }, () => { void this.realtime.refreshAttentionSummary() }, (teamRef, actorUserId) => this.teamApp.resolveTeamId(teamRef, actorUserId))
    this.publicSocial = new PublicSocialService(this.runtime, this.source, (teamRef, actorUserId) => this.teamApp.resolveTeamId(teamRef, actorUserId))
    this.relatedRecording = new RelatedRecordingService(this.runtime, this.source)
    this.community = new CommunityService(this.runtime, this.source, this.profile)
    this.interwoven = new InterwovenService(this.runtime, this.source, this.profile)
    this.linkMetadata = new ArkmeLinkMetadataService(linkDocumentReader)
    this.aiPolish = new GroupAiPolishService(this.runtime, this.source, {
      sendChatSourceTextRaw: async (...args) => await this.chat.sendChatSourceTextRaw(...args),
    })
    this.realtime = new ChatRealtimeService(this.runtime, this.source, {
      invalidateSelfFeed: (userId, recordUids) => {
        this.privacy.clear(userId)
        this.selfFeedReads?.invalidate(key => key.startsWith(`${this.config.environment}:${String(userId)}:`))
        this.advanceSelfFeedReadBarrier(userId)
        this.bumpSelfSidebarHydrationGeneration(userId)
        this.sendToSelfAuthority?.delete(userId)
        this.lastHydratedSelfSidebarKey?.delete(`${this.config.environment}:${String(userId)}`)
        this.pendingHydratedSelfSidebarKey?.delete(`${this.config.environment}:${String(userId)}`)
        this.stateStore.selfFeed?.invalidate(this.config.environment, userId, recordUids)
      },
      interactionSourceKeys: (userId, peers) => this.directory.interactionSourceKeys(userId, peers),
      chatTimelineItems: async (...args) => await this.chat.chatTimelineItems(...args),
    })
    this.teamNotifications = new TeamMessageNotificationService({
      session:()=>this.runtime.accountScopedSession(),
      resolve:(hint,session,signal)=>this.teamApp.resolveMessageNotification(hint,session,signal),
      publish:notification=>{
        if (!this.deviceLock.peek().locked) this.realtime.emitChatClientEvent({type:'team-message-notification',revision:this.realtime.nextChatClientRevision(),notification})
      },
    })
    this.realtime.teamPublication=notice=>this.teamNotifications.accept(notice)
    this.realtime.teamChange=(hint,actor)=>this.teamApp.changeHint(hint,actor)
    this.conversationListPreference = new ConversationListPreferenceService(this.runtime)
    this.conversationDirectoryVisibility = new ConversationDirectoryVisibilityService(this.conversationListPreference, this.source, this.bot, this.realtime)
    this.directory = new ConversationDirectoryService(this.runtime, this.source, this.conversationDirectoryVisibility,
      async signal => await this.botConversation.directory({ signal }),
      async (ref, signal) => await this.media.warmAvatarImage(ref, signal),
      page => {
        this.realtime.emitChatClientEvent({ type: 'directory-update', revision: this.realtime.nextChatClientRevision(), page })
        void this.realtime.refreshAttentionSummary()
      },
      async (bots, userId) => await this.bot.restoreDirectoryBots(bots, userId),
      async (ref, signal) => await this.unifiedTimeline.read(ref, { cacheOnly: true, limit: 1 }, signal),
      (userId, keys) => this.unifiedTimeline.restrictedSources(userId, keys),
      (userId, keys) => this.unifiedTimeline.directoryAccess(userId, keys))
    this.realtime.offlineContextInvalidation = async () => await this.unifiedTimeline.refreshKnownWindows()
    this.realtime.selfRoleInvalidation = async () => await this.selfRoles.refresh()
    this.realtime.contactRemarkInvalidation = userId => {
      this.source.invalidateContactRemarkCache(userId)
      this.contactDirectory.invalidateRemarksForViewer(userId)
    }
    this.realtime.directoryInvalidation = async hint => await this.directory.invalidate(hint)
    this.realtime.directoryAttention = async retry => await this.directory.attentionSummary(retry)
    this.realtime.directoryBaseline = async () => await this.directory.complete()
    this.realtime.selfPrivacyState = userId => this.currentSelfPrivacyState(userId)
    this.privacy.onPrivacyChange = userId => {
      if (userId !== undefined) this.handleSelfPrivacyChange(userId)
    }
    this.privacy.onPrivacySnapshotUnavailable = userId => {
      this.handleSelfPrivacyChange(userId)
    }
    this.privacy.onPrivacySnapshotVerified = userId => {
      this.selfPrivacyUnverified?.delete(userId)
      this.lastSelfPrivacyHardInvalidationEpoch?.delete(userId)
    }
    this.realtime.subscribeChatRealtime(event => { if (event.type !== 'message-sync-progress' && event.type !== 'directory-update' && event.type !== 'file-send-progress' && event.type !== 'common-groups-avatars-updated') void this.directory.accept(event).catch(() => undefined) })
    this.chat = new ChatService(
      this.runtime,
      this.source,
      this.profile,
      this.media,
      this.record,
      this.bot,
      this.arko,
      this.aiPolish,
      this.realtime,
      this.privacy,
      this.messageActions,
      this.callHistory,
      undefined,
      (input, signal) => this.teamForward.forwardRecords(input, signal),
    )
    this.archives.recordDeps = {
      resolveTopicRecordTarget: (sourceRef, messageActionRef) => this.chat.resolveTopicRecordArchiveTarget(sourceRef, messageActionRef),
      verifyTopicRecordPolicy: input => this.chat.verifyTopicRecordArchivePolicy(input),
      hydrateArchivedTopicRecords: input => this.chat.hydrateArchivedTopicRecords(input),
    }
    this.stickerPacks = new StickerPackService(this.runtime)
    this.unifiedTimeline = new UnifiedChatTimelineService(this.runtime, this.source, this.chat, this.interwoven, createTimelineCache, this.offlineContexts, this.media)
    this.realtime.audienceSourceAliases=key=>this.unifiedTimeline.audienceAliases(key)
    this.messageSync = new ChatMessageSyncService(this.runtime, this.unifiedTimeline, this.source, this.chat, (progress, sourceKeys, projections, interactionSourceKeys) => {
      const event = { type: 'message-sync-progress' as const, revision: this.realtime.nextChatClientRevision(), progress,
        ...(sourceKeys?.length ? { sourceKeys } : {}), ...(projections?.length ? { projections } : {}),
        ...(interactionSourceKeys?.length ? { interactionSourceKeys } : {}) }
      this.realtime.emitChatClientEvent(event)
      if (projections?.some(change => change.reset)) return this.directory.accept(event)
    }, (session, previews, signal) => this.directory.refreshSyncedUnread(session, previews, signal),
    (userId, peers) => this.directory.interactionSourceKeys(userId, peers))
    this.unifiedTimeline.onTimelineAccess = (userId, sourceKey, access, restored) => this.messageSync.publishTimelineAccess(userId, sourceKey, access, restored)
    this.unifiedTimeline.onGroupAccessDenied = (userId, groupSessionUid) => { this.commonGroups.removeGroup(userId, groupSessionUid) }
    this.directory.onChatPageAvailable = () => this.messageSync.resumeTransport()
    this.realtime.subscribeChatRealtime(event => {
      if (event.type !== 'common-groups-avatars-updated') this.messageSync.accept(event)
      if (event.type === 'reconcile' && event.connected) {
        this.chat.readRecovery?.reconnect()
        void this.fileTransfers?.resumeAfterReconnect().catch(() => undefined)
      }
    })
    this.realtime.subscribeChatRealtime(event => {
      if (event.type === 'timeline-changed') void this.unifiedTimeline.invalidate(event.sourceKey, event.timelineItemKey, event.relationTerminal || event.changeKind === 'deleted')
      else if (event.type === 'recall-policy-changed') void this.unifiedTimeline.refreshHint(event.sourceKey)
      else if (event.type === 'members-invalidated' || event.type === 'member-events-invalidated') void this.unifiedTimeline.invalidate(event.sourceKey)
      else if (event.type === 'sessions-delta') for (const update of event.updates) {
        if (update.sourceKey) void this.unifiedTimeline.refreshHint(update.sourceKey)
      }
    })
    this.userBan = new UserBanService(this.runtime, this.chat)
    this.directMessageAdmissionOwner = new DirectMessageAdmissionService(this.runtime, this.source)
    this.botConversation = new BotConversationService(
      this.runtime,
      this.bot,
      this.chat,
      async () => { await this.realtime.invalidateRecordProjection({ appended: true }) },
      this.messageActions,
    )
    this.recordEditHistory = new RecordEditHistoryService(this.runtime, {
      projectPage: async (snapshots, target, signal) => {
        const session = await this.runtime.requireSession()
        if (session.userId !== target.viewerUserId) throw new ArkmePluginError('record-edit-history-invalid', '编辑记录暂不可用，请刷新后重试', true, 403)
        const displayPages = await this.media.hydrateRecordSnapshotMediaPage(snapshots, session, target.kind === 'chat' ? target : undefined, signal)
        const source = target.kind === 'chat' && target.chatAccessRef ? {accessRef:target.chatAccessRef,
          audienceKey:target.audienceKey??'',chatSessionUid:target.chatSessionUid,relationUid:target.relationUid,
          recordOwnerUserId:target.recordOwnerUserId,recordUid:target.recordUid} : undefined
        return snapshots.map((snapshot, index) => {
          const contentBlocks = this.media.richContentBlocks(snapshot, session.userId, displayPages[index],source?{...source,version:Number(snapshot.version)}:undefined)
          return { title: stringValue(snapshot.title), textContent: stringValue(snapshot.text_content),
            textFormat: arkmeRecordTextFormat(snapshot), contentBlocks,
            ...(this.media.recordMediaUnavailable(snapshot, contentBlocks) ? { mediaUnavailable: true } : {}) }
        })
      },
    })
    this.relatedQuickNote = new RelatedQuickNoteService(this.runtime, this.record, this.media, this.profile, this.privacy)
    this.contactDirectory = new ContactDirectoryService(
      this.runtime, this.source, this.bot, this.profile, this.world, this.chat,
    )
    this.privateGroupCreate = new PrivateGroupCreateService(this.runtime, this.source, this.group, this.contactDirectory)
    this.identityShare = new IdentityShareService(this.runtime, this.profile, this.source, this.contactDirectory, this.group, this.chat, this.world,
      async (target, scope, signal) => await this.teamApp.execute(target.personRef ? 'team.app.person.world-target' : 'team.app.visitor.world-target', {
        expectedAccountKey: scope, conversationRef: target.conversationRef, ...(target.personRef ? { personRef: target.personRef } : {}),
      }, signal) as { userId: import('./record-owner-id.js').RecordOwnerId })
    const recordingImportGateway = new AudioRecordingImportGateway(this.runtime)
    this.recording = new RecordingService(this.runtime, {
      recordingImportGateway,
      recordingImportOwnerGateway: recordingImportGateway,
      recordingImportSource: new LocalRecordingImportSource(),
      profile: this.profile, media: this.media, userCandidates: this.contactDirectory,
      forwardGateway: new OwnerRecordingForwardGateway(this.runtime, this.source, this.realtime, this.chat),
      managedAccountReset: true,
    })
    this.recordingDeletionConfirmations = new RecordingDeletionConfirmations(this.recording, config.routePath)
    this.recordingEntitiesOwner = new RecordingEntityService(this.runtime, this.recording)
    this.personalKeywords = new PersonalKeywordService(this.runtime)
    this.statistics = new StatisticsService(this.runtime, this.privacy)
    this.explore = new ExploreService(this.runtime, this.recording, this.record, this.source, this.privacy)
    this.people = new PeopleService(this.runtime, this.explore, this.recording, this.contactDirectory, this.chat, this.callHistory)
    this.conversationActivity = new ConversationActivityService(this.runtime, this.source)
    this.conversationWords = new ConversationWordFrequencyService(this.runtime, this.source)
    this.speechStatistics = new RecordingSpeechStatisticsService(this.runtime, this.recording)
    this.calendarDayReview = new CalendarDayReviewService(this.runtime, this.recording, this.record, this.source, this.callHistory, this.privacy)
    this.unmarkedSpeaker = new UnmarkedSpeakerService(this.runtime, this.media)
    this.speakerDirectory = new SpeakerDirectoryService(this.runtime, this.recording, this.unmarkedSpeaker, this.media)
    this.contact = new ContactService(this.runtime, this.source, this.profile, this.realtime, this.teamApp)
    this.voiceprint = new VoiceprintService(this.runtime, this.profile, {
      resolveRegisteredContactUserId: async (contactRef, session, signal) => {
        const id=await this.contact.resolveRegisteredContactUserId(contactRef,session,signal)
        if(typeof id!=='number')throw new ArkmePluginError('voiceprint-target-unsupported','当前声纹端口不支持此用户标识',false,409)
        return id
      },
    })
    this.auth = new AuthService(this.runtime, this.profile, {
      reconnectChatRealtime: () => { this.realtime.reconnect() },
      clearAccountState: userIds => { this.clearAccountState(userIds) },
    })
    this.loginDeviceService = new LoginDevicesService(this.runtime)
    this.deviceLock = new DeviceLockService(this.runtime, async expected => await this.auth.logout(expected), undefined, state => {
      this.realtime.emitChatClientEvent({ type: 'login-devices-changed', revision: this.realtime.nextChatClientRevision(), ...state })
    })
    this.backgroundSoundPreferenceOwner = new BackgroundSoundPreferenceService(
      this.runtime,
      new BackgroundSoundMembershipService(this.runtime),
    )
    this.membershipOwner = new MembershipService(this.runtime)
    this.desktopScreenshot = new ArkmeDesktopScreenshot({
      currentUser: async () => (await this.runtime.requireSession()).userId,
      maxImageBytes: () => this.filesOwner().capabilities().maxImageBytes,
    })
    this.fileTransfers = createArkmeFileTransfers({
      directory: config.fileStateDirectory,
      maxUploadBytes: config.maxUploadBytes,
      runtime: this.runtime,
      source: this.source,
      media: this.media,
      chat: this.chat,
      teamMedia:this.teamApp,
      onProgressChange: (userId, taskRef, task) => {
        if (task && this.stateStore.selfFeed?.hiddenLocalSubset(this.config.environment, userId, [task.recordUid]).size) task = undefined
        this.realtime.emitChatClientEvent({ type: 'file-send-progress', userId, taskRef,
          ...(task ? { task } : {}), revision: this.realtime.nextChatClientRevision() })
      },
      openPath: async (path, signal) => {
        if (this.localFileOpener === undefined) throw new Error('当前 DSH 宿主未提供本机文件打开能力')
        await this.localFileOpener(path, signal)
      },
    })
    this.recordManifestImport = config.recordManifestImportEnabled === true
      ? new RecordManifestImportOwner({
          environment: config.environment,
          stateDirectory: join(config.fileStateDirectory ?? join(homedir(), '.arkme'), 'record-manifest-imports'),
          maxTextLength: config.maxTextLength,
          markdownQuickNotesEnabled: () => this.config.markdownQuickNotesEnabled === true,
          richMediaSendEnabled: () => this.config.richMediaSendEnabled !== false,
          maxUploadBytes: () => this.config.maxUploadBytes ?? 500 * 1024 * 1024,
          requireSession: () => this.runtime.requireSession(),
          openSourceRef: (ref, userId) => this.source.openSourceRef(ref, userId),
          verifyWritableTopics: (topicUids, session, signal) => this.source.verifyWritableTopicUids(topicUids, session, signal),
          currentSenderSnapshot: session => this.profile.recordSenderSnapshot(session),
          uploadLocalFile: (filePath, metadata, options) => this.media.uploadLocalFile(filePath, metadata, options),
          releaseUploadSession: (uploadSessionUid, session, signal) => this.media.releaseUploadSession(uploadSessionUid, session, signal),
          checkStorageUsage: (scope, signal) => new AccountUsageService(this.runtime).recordUploadQuota(scope, signal),
          createPersonalRecord: (path, body, session, signal, options) =>
            this.record.createPersonalRecord(path, body, session, signal, options),
          readWriteReceipt: (session, recordUid, signal) =>
            readPersonalRecordWriteReceipt(this.runtime, session, recordUid, signal),
          syncCreatedRecordTags: (recordUid, textContent, expectedUserId, signal, textFormat) =>
            this.record.syncCreatedRecordTags(recordUid, textContent, expectedUserId, signal, textFormat),
          invalidateRecordProjection: async () => {
            await this.realtime.invalidateRecordProjection({ contentOnly: true })
          },
        })
      : undefined
    if (this.chat.readRecovery) {
      this.stopChatReadScope = this.runtime.subscribeAccountScope(() => {
        this.chat.readRecovery!.reset([])
        this.chat.readRecovery!.schedule()
      })
    }
    this.cloudDevices = CloudDeviceService.fromServiceRuntime(this.runtime)
    this.registerAccountResetHandlers()
    this.stopAccountResetScope = this.runtime.subscribeAccountScope(() => {
      const nextUserId = this.accountScope.readyAccountUserId()
      const prevUserId = this.activeResetUserId
      this.activeResetUserId = nextUserId
      if (nextUserId !== undefined) this.resetOnLastTransition.delete(nextUserId)
      if (prevUserId !== undefined && prevUserId !== nextUserId) {
        this.resetOnLastTransition.add(prevUserId)
        this.accountResetRegistry.resetAll([prevUserId])
      }
    })
    void this.fileTransfers?.resume().catch(() => undefined)
  }

  private registerAccountResetHandlers(): void {
    this.accountResetRegistry.register('chat-read-recovery', userIds => {
      this.chat.readRecovery?.reset(userIds.map(id => `${this.runtime.config.environment}:${id}`))
    })
    this.accountResetRegistry.register('recording-deletion-confirmations', () => {
      this.recordingDeletionConfirmations.invalidate()
    })
    this.accountResetRegistry.register('exports', () => {
      this.recordExport.dispose()
      this.directoryExport.dispose()
    })
    this.accountResetRegistry.register('dictation', () => {
      this.realtimeDictation?.dispose()
      this.dictationOwner?.dispose()
    })
    this.accountResetRegistry.register('message-sync', () => { this.messageSync.reset() })
    this.accountResetRegistry.register('unified-timeline', () => { this.unifiedTimeline.reset() })
    this.accountResetRegistry.register('recording-presence', () => { this.recordingPresenceWriter.revoke() })
    this.accountResetRegistry.register('common-groups', () => { this.commonGroups.dispose() })
    this.accountResetRegistry.register('desktop-screenshot', () => { this.desktopScreenshot.cancel() })
    this.accountResetRegistry.register('calendar', () => { this.calendar.dispose() })
    this.accountResetRegistry.register('directory', () => { this.directory.reset() })
    this.accountResetRegistry.register('realtime-attention', () => {
      this.realtime.resetAttentionSummary()
      this.lastAuthenticatedUserId = undefined
    })
    this.accountResetRegistry.register('user-scoped-caches', userIds => {
      for (const userId of userIds) {
        this.privacy.clear(userId, { resetBaseline: true })
        this.selfFeedReads?.invalidate(key => key.startsWith(`${this.config.environment}:${String(userId)}:`))
        this.bumpSelfSidebarHydrationGeneration(userId)
        this.lastSelfPrivacyHardInvalidationEpoch?.delete(userId)
        this.handleSelfPrivacyChange(userId)
        this.selfPrivacyUnverified?.delete(userId)
        this.lastHydratedSelfSidebarKey?.delete(`${this.config.environment}:${String(userId)}`)
        this.pendingHydratedSelfSidebarKey?.delete(`${this.config.environment}:${String(userId)}`)
        this.stateStore.selfFeed?.invalidate(this.config.environment, userId)
        try { this.stateStore.readReceipts?.clearUser(this.config.environment, userId) } catch {}
        void this.fileTransfers?.clearToolStagingSnapshotsForUser(userId)
        this.recordManifestImport?.clearUser(userId)
      }
    })
    this.accountResetRegistry.register('team-delivery', () => { this.teamDelivery.pause() })
    this.accountResetRegistry.register('file-transfers', () => { this.fileTransfers?.cancelActive() })
    this.accountResetRegistry.register('outgoing-calls', userIds => {
      for (const userId of userIds) this.outgoingCall.clearUser(userId, '账号已退出，呼叫已取消')
    })
    this.accountResetRegistry.register('source', () => { this.source.dispose() })
    this.accountResetRegistry.register('media', () => { this.media.dispose() })
    this.accountResetRegistry.register('ai-polish', () => { this.aiPolish.dispose() })
    this.accountResetRegistry.register('interwoven', () => { this.interwoven.dispose() })
    this.accountResetRegistry.register('related-quick-note', () => { this.relatedQuickNote.dispose() })
    this.accountResetRegistry.register('world', () => { this.world.dispose() })
    this.accountResetRegistry.register('arrangement', () => { this.arrangement.dispose() })
    this.accountResetRegistry.register('contact', () => { this.contact.dispose() })
    this.accountResetRegistry.register('contact-directory', () => { this.contactDirectory.dispose() })
    this.accountResetRegistry.register('unmarked-speaker', () => { this.unmarkedSpeaker.dispose() })
    this.accountResetRegistry.register('bot', () => { this.bot.clearAccountRefs() })
    this.accountResetRegistry.register('activity-ledger', () => { this.activityLedger.clear() })
    this.accountResetRegistry.register('wechat', () => { this.wechat.clearAccountState() })
    this.accountResetRegistry.register('conversation-list-preference', () => { this.conversationListPreference.clearAccountState() })
    this.accountResetRegistry.register('native-annotations', () => { this.nativeAnnotationService.clearAccountState() })
    this.accountResetRegistry.register('search', () => { this.search.clearAccountState() })
    this.accountResetRegistry.register('recording', () => { this.recording.clearAccountState() })
    this.accountResetRegistry.register('team-media-thumbnails', userIds => {
      this.teamApp.clearAccountMediaState(userIds)
      for (const userId of userIds) {
        try { this.runtime.stateStore.mediaThumbnails?.invalidateAccount(this.runtime.config.environment, userId) } catch {}
      }
    })
    this.accountResetRegistry.register('cloud-devices', () => { this.cloudDevices.resetAccountState() })
    this.accountResetRegistry.register('arko-call-start', () => { this.outgoingCall.clearArkoCallStartState() })
  }
  private filesOwner(): FileTransfers {
    if (!this.fileTransfers) throw new ArkmePluginError('file-flow-unavailable', '当前宿主不支持本地文件流程，请升级插件', false, 501)
    return this.fileTransfers
  }
  fileCapabilities() { return this.filesOwner().capabilities() }
  async screenshotCapability() { await this.runtime.requireSession(); return await this.desktopScreenshot.capability() }
  async captureScreenshot(expectedUserId: number, signal?: AbortSignal) { return await this.desktopScreenshot.capture(expectedUserId, signal) }
  async prepareComposerDocument(input: ComposerDocumentInput, signal?: AbortSignal) {
    return await prepareComposerDocument(this.runtime, input, { own: (uid, user, signal) => this.chat.ownLongArticle(uid, user, signal), local: ref => this.filesOwner().readLocal(ref) }, signal)
  }
  async composerResources(options: Parameters<import('./services/search-service.js').SearchService['composerResources']>[0]) { return await this.search.composerResources(options) }
  async fileSearch(options: { query?: string; limit: number; cursor?: string; signal?: AbortSignal }) { return await this.search.searchFiles(options) }
  async fileSessionUser() { return (await this.runtime.requireSession()).userId }
  async stageLongArticleImage(path: string, metadata: Pick<ArkmeLocalFile, 'fileName' | 'mimeType' | 'size'>, expectedUserId?: number) {
    if (this.config.markdownLongArticlesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 长文尚未开放', false, 403)
    if (metadata.size <= 0 || metadata.size > LONG_ARTICLE_IMAGE_MAX_BYTES) throw new ArkmePluginError('long-article-image-too-large', `${metadata.fileName} 大小 ${metadata.size} 字节，上限 ${LONG_ARTICLE_IMAGE_MAX_BYTES} 字节`, false)
    return await this.filesOwner().stageLongArticleImage(path, metadata, expectedUserId)
  }
  async fileStage(path: string, metadata: Pick<ArkmeLocalFile, 'fileName' | 'mimeType' | 'size'>, expectedUserId?: number, retention?: 'references') { return await this.filesOwner().stage(path, metadata, expectedUserId, retention) }
  async fileStageSnapshotCreate(
    expectedUserId: number,
    batchId: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    options: { maxBytes: number; expectedBytes?: number; signal?: AbortSignal },
  ) { return await this.filesOwner().createToolStagingSnapshot(expectedUserId, batchId, source, options) }
  async fileStageSnapshotCommit(
    batch: import('./file-transfer-contract.js').ArkmeToolStagePreparedBatch,
    signal?: AbortSignal,
  ) { return await this.filesOwner().commitToolStagingSnapshot(batch, signal) }
  async fileStageSnapshotDiscard(expectedUserId: number, batchId: string) { await this.filesOwner().discardToolStagingBatch(expectedUserId, batchId) }
  private recordManifestImportOwner(): RecordManifestImportOwner {
    if (this.recordManifestImport === undefined) {
      throw new ArkmePluginError(
        'record-manifest-import-unsupported',
        '当前宿主不支持批量清单导入（仅桌面端即我 DSH 本地宿主支持断点持久化）',
        false,
        501,
      )
    }
    return this.recordManifestImport
  }
  recordManifestImportCapabilities(): RecordManifestImportCapabilities | undefined {
    return this.recordManifestImport?.capabilities()
  }
  async prepareRecordManifestImportFromStream(
    input: RecordManifestPrepareStreamInput,
  ): Promise<RecordManifestImportPreparedPlan> {
    return await this.recordManifestImportOwner().prepareFromStream(input)
  }
  async prepareRecordManifestImportText(
    input: RecordManifestPrepareTextInput,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportPreparedPlan> {
    return await this.recordManifestImportOwner().prepareFromText(input, signal)
  }
  async runPreparedRecordManifestImport(input: {
    planRef: string
    expectedUserId: number
    attachmentSource?: import('./record-manifest-import-contract.js').RecordManifestAttachmentSource
    verifyBeforeRun?: (expectedSha256: string, signal?: AbortSignal) => Promise<void>
    signal?: AbortSignal
  }): Promise<RecordManifestImportRunResult> {
    return await this.recordManifestImportOwner().runPrepared(input)
  }
  async recordManifestImportStatus(
    importBatchId: string,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportStatus> {
    return await this.recordManifestImportOwner().status(importBatchId, signal)
  }
  async cancelRecordManifestImport(
    importBatchId: string,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportCancelResult> {
    return await this.recordManifestImportOwner().cancel(importBatchId, signal)
  }
  async discardRecordManifestImportPlan(
    expectedUserId: number,
    planRef: string,
  ): Promise<boolean> {
    return await this.recordManifestImportOwner().discardPlan(expectedUserId, planRef)
  }
  async fileList() { return await this.filesOwner().files() }
  async fileReadLocal(ref: string) { return ref.startsWith(`${RECORD_EXPORT_PREFIX}.`) ? await this.recordExport.read(ref) : ref.startsWith(`${GENERATED_ARTIFACT_PREFIX}.`) ? await this.arko.readGeneratedFile(ref) : await this.filesOwner().readLocal(ref) }
  attachLocalFileOpener(openPath: (path: string, signal: AbortSignal) => Promise<void>) { this.localFileOpener = openPath }
  attachTeamService(teamService: Pick<import('./services/team-service.js').TeamServicePort, 'listMembers'>): void {
    this.teamApp.attachTeamDirectory(teamService)
  }
  async fileOpenLocal(ref: string, signal?: AbortSignal) { return await this.filesOwner().openLocal(ref, signal) }
  async fileOpenLocalFolder(ref: string, signal?: AbortSignal) { return await this.filesOwner().openLocalFolder(ref, signal) }
  async fileRemove(ref: string) { await this.filesOwner().remove(ref) }
  private async visibleFileTask(action: () => Promise<import('./file-transfer-contract.js').ArkmeFileSendTask>) {
    const cache = this.stateStore.selfFeed
    if (!cache) return action()
    const session = await this.runtime.requireSession()
    const task = await action()
    const current = await this.runtime.requireSession()
    if (session.userId !== current.userId || session.refreshToken !== current.refreshToken) {
      throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    }
    if (cache.hiddenLocalSubset(this.config.environment, session.userId, [task.recordUid]).size) {
      throw new ArkmePluginError('record-not-visible', '此记录已不可见', false, 403)
    }
    return task
  }

  async fileSend(input: ArkmeFileSendInput, recovery?: { signal?: AbortSignal }) {
    if (input.content.textFormat === 'markdown' && this.config.markdownQuickNotesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
    return this.visibleFileTask(() => this.filesOwner().enqueue(input, recovery))
  }
  private lastOnlineFileWakeByUser: Map<number, number> | undefined

  async fileSendTasks(sourceRef?: string, watchTaskRefs?: readonly string[], wake = false) {
    const cache = this.stateStore.selfFeed
    if (wake) {
      const wakeSession = await this.runtime?.requireSession?.().catch(() => undefined)
      if (wakeSession !== undefined) {
        const now = Date.now()
        const wakes = (this.lastOnlineFileWakeByUser ??= new Map<number, number>())
        const previousWake = wakes.get(wakeSession.userId) ?? 0
        if (now - previousWake >= 1_500) {
          wakes.set(wakeSession.userId, now)
          this.realtime?.reconnect?.()
          await this.fileTransfers?.resumeAfterReconnect().catch(() => undefined)
        }
      }
    }
    if (!cache) return this.filesOwner().tasks(sourceRef, watchTaskRefs)
    const session = await this.runtime.requireSession()
    const tasks = await this.filesOwner().tasks(sourceRef, watchTaskRefs)
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    }
    const uids = tasks.flatMap(task => task.result?.itemUid && task.result.itemUid !== task.recordUid
      ? [task.recordUid, task.result.itemUid]
      : [task.recordUid])
    const hidden = cache.hiddenLocalSubset(this.config.environment, session.userId, uids)
    return tasks.filter(task => !hidden.has(task.recordUid)
      && !(task.result?.itemUid && hidden.has(task.result.itemUid)))
  }
  async fileSendRetry(taskRef: string) { return this.visibleFileTask(() => this.filesOwner().retry(taskRef)) }
  async fileStageBytes(contentBase64: string, metadata: Pick<ArkmeLocalFile, 'fileName' | 'mimeType'>) { return await this.filesOwner().stageBytes(contentBase64, metadata) }
  async fileSendDiscard(taskRef: string) { return await this.filesOwner().discard(taskRef) }
  async fileSendReconcile(taskRef: string) { return this.visibleFileTask(() => this.filesOwner().reconcile(taskRef)) }
  async fileReceive(mediaRef: string, start = false) { return await this.filesOwner().reception(mediaRef, start) }
  async resolveAssetLink(input: import('./arkme-asset-link.js').ArkmeAssetLinkResolveInput, signal?: AbortSignal): Promise<import('./arkme-asset-link.js').ArkmeResolvedAssetLink> {
    return await this.media.resolveAssetLink(input, signal)
  }
  async membershipCurrent(expectedUserId: number) { return await this.membershipOwner.current(expectedUserId) }
  async membershipCatalog(expectedUserId: number) { return await this.membershipOwner.catalog(expectedUserId) }
  async automaticCapabilities(expectedScope?: string, signal?: AbortSignal) { return new CapabilityService(this.runtime).query(expectedScope, signal) }
  async updateAutomaticCapability(input: ArkmeCapabilityUpdate, expectedScope: string, signal?: AbortSignal) { return new CapabilityService(this.runtime).update(input, expectedScope, signal) }
  async aiPointsAccount(expectedScope?: string, signal?: AbortSignal) { return await new AiPointsService(this.runtime).account(expectedScope, signal) }
  async aiPointsConsumption(query: ArkmeAiPointsQuery, expectedScope?: string, signal?: AbortSignal) { return await new AiPointsService(this.runtime).consumption(query, expectedScope, signal) }
  async aiPointsStatistics(query: ArkmeAiPointsStatisticsQuery, expectedScope?: string, signal?: AbortSignal) { return await new AiPointsService(this.runtime).statistics(query, expectedScope, signal) }
  async aiPointsConsumptionRange(query: ArkmeAiPointsRangeQuery, expectedScope?: string, signal?: AbortSignal) { return await new AiPointsService(this.runtime).consumptionRange(query, expectedScope, signal) }
  async beansWallet(expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).wallet(expectedScope, signal) }
  async beansLedger(query: ArkmeBeansLedgerQuery = {}, expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).ledger(query, expectedScope, signal) }
  async beansTopupProducts(expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).topupProducts(expectedScope, signal) }
  async createBeansTopupOrder(input: ArkmeBeansTopupCreateInput, expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).createTopupOrder(input, expectedScope, signal) }
  async beansTopupOrderStatus(orderId: string, expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).topupOrderStatus(orderId, expectedScope, signal) }
  async beansAiPointsProducts(expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).aiPointsProducts(expectedScope, signal) }
  async purchaseAiPointsWithBeans(input: ArkmeBeansPurchaseAiPointsInput, expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).purchaseAiPoints(input, expectedScope, signal) }
  async beansSpendOrderStatus(orderId: string, expectedScope?: string, signal?: AbortSignal) { return await new JiwoBeansService(this.runtime).spendOrderStatus(orderId, expectedScope, signal) }

  async accountTokenUsage(expectedScope: string) { return await new AccountUsageService(this.runtime).tokens(expectedScope) }
  async accountStorageUsage(expectedScope: string) { return await new AccountUsageService(this.runtime).storage(expectedScope) }
  async accountVoiceUsage(expectedScope: string) { return await new AccountUsageService(this.runtime).voice(expectedScope) }
  async accountRecordingUsage(expectedScope: string, month?: string, signal?: AbortSignal) { return await new AccountUsageService(this.runtime).recording(expectedScope, month, signal) }
  async accountTokenUsageSummary(scope: string, query: ArkmeTokenUsageQuery, signal?: AbortSignal) { return await new AccountUsageDetailsService(this.runtime).summary(scope, query, signal) }
  async accountTokenUsageOperations(scope: string, query: ArkmeTokenUsageQuery, signal?: AbortSignal) { return await new AccountUsageDetailsService(this.runtime).operations(scope, query, signal) }
  async accountTokenUsageCalls(scope: string, query: ArkmeTokenUsageQuery, signal?: AbortSignal) { return await new AccountUsageDetailsService(this.runtime).calls(scope, query, signal) }
  async dataDeletedRecords(scope: string, signal?: AbortSignal) { return await new DataManagementService(this.runtime).deleted(scope, signal) }
  async dataExport(options: import('./data-management.js').ArkmeRecordExportOptions, signal?: AbortSignal, progress?: (value: import('./data-management.js').ArkmeRecordExportProgress) => void) { return options.destinationRef ? this.directoryExport.run(options,signal,progress) : this.recordExport.run(options, signal, progress) }
  async dataExportPreflight(scope: string, signal?: AbortSignal) { return await new DataManagementService(this.runtime).exportPreflight(scope, signal) }
  async dataExportRangePreview(scope: string, selection: unknown, order: 1 | 2, signal?: AbortSignal, destinationRef?:string, options?: { directory?: boolean; refresh?: boolean }) { return destinationRef || options?.directory ? this.directoryExport.preview(scope,selection,order,destinationRef,signal,options?.refresh) : this.recordExport.preview(scope,selection,order,signal) }
  attachExportDirectoryPicker(picker:(signal:AbortSignal)=>Promise<string|null>){this.directoryExport.attach(picker,async(path,signal)=>{if(!this.localFileOpener)throw new Error('当前宿主无法打开文件夹');await this.localFileOpener(path,signal)})}
  async dataExportDirectoryPick(scope:string,signal?:AbortSignal){return this.directoryExport.pick(scope,signal)}
  async dataExportDirectoryOpen(scope:string,ref:string,signal?:AbortSignal){return this.directoryExport.open(scope,ref,signal)}
  async dataExportSaved(scope: string, ref: string, signal?: AbortSignal) { return this.recordExport.confirmSaved(scope, ref, signal) }
  async dataRecoverRecord(scope: string, recordUid: string, version: number) { return await new DataManagementService(this.runtime).recover(scope, recordUid, version) }
  async backgroundSoundPreference(signal?: AbortSignal) { return await this.backgroundSoundPreferenceOwner.preference(signal) }
  async updateBackgroundSoundPreference(enabled: boolean, signal?: AbortSignal, expectedUserId?: number) {
    return await this.backgroundSoundPreferenceOwner.update(enabled, signal, expectedUserId)
  }

  private clearAccountState(userIds: readonly number[]): void {
    const remaining = userIds.filter(userId => {
      if (this.resetOnLastTransition.has(userId)) {
        this.resetOnLastTransition.delete(userId)
        return false
      }
      return true
    })
    if (remaining.length === 0) return
    this.accountResetRegistry.resetAll(remaining)
  }

  startChatRealtime(): () => void {
    const stopRoles = this.selfRoles.start()
    const stopRealtime = this.realtime.startChatRealtime()
    const stopSync = this.messageSync.start()
    return () => { stopSync(); stopRoles(); stopRealtime() }
  }

  async messageSyncStatus(signal?: AbortSignal) { return await this.messageSync.status(signal) }
  async retryMessageSync(signal?: AbortSignal) { return await this.messageSync.retry(signal) }

  chatRealtimeState(): ArkmeChatRealtimeState {
    return this.realtime.chatRealtimeState()
  }

  async listExternalAiGrants(expectedAccountScope?: string, after = '', signal?: AbortSignal, options?: { oauthOnly?: boolean; readOnly?: boolean }) {
    return await this.externalAi.listGrants(expectedAccountScope, after, signal, options)
  }

  async revokeExternalAiGrant(expectedAccountScope: string, id: string, signal?: AbortSignal) {
    return await this.externalAi.revokeGrant(expectedAccountScope, id, signal)
  }

  async connectExternalAiLocalClient(expectedAccountScope: string, target: ExternalAiLocalClientTarget, signal?: AbortSignal) {
    return await this.externalAi.connectLocalClient(expectedAccountScope, target, signal)
  }

  async getExternalAiPendingOAuthRequest(expectedAccountScope: string, id: string, signal?: AbortSignal) {
    return await this.externalAi.getPendingOAuthRequest(expectedAccountScope, id, signal)
  }

  async decideExternalAiOAuth(
    expectedAccountScope: string,
    id: string,
    approve: boolean,
    scope: string,
    expectedCallbackPrefix: string,
    signal?: AbortSignal,
  ) {
    return await this.externalAi.decideOAuth(expectedAccountScope, id, approve, scope, expectedCallbackPrefix, signal)
  }

  async resolveManagedAccessCredential(): Promise<SecretValue> { return await resolveManagedAccessCredential(this.runtime) }
  async resolveManagedAccessSessionCredential(): Promise<ManagedAccessSessionCredential> {
    return await resolveManagedAccessSessionCredential(this.runtime, this.config.environment)
  }
  async refreshManagedAccessSessionCredential(
    sessionKey: string,
    staleBearer: string,
    signal?: AbortSignal,
  ): Promise<SecretValue | undefined> {
    const current = await this.runtime.requireSession()
    if (managedAccessSessionKey(this.config.environment, current) !== sessionKey) return undefined
    if (current.accessToken !== staleBearer) return new SecretValue(current.accessToken)
    const refreshed = await this.runtime.refreshAccessToken(current, signal)
    const after = await this.runtime.requireSession()
    if (managedAccessSessionKey(this.config.environment, after) !== sessionKey) return undefined
    if (refreshed.accessToken === staleBearer) return undefined
    return new SecretValue(refreshed.accessToken)
  }
  async refreshRealtimeAccessSession(session: import('./keychain-store.js').ArkmeSessionCredentials, signal?: AbortSignal) {
    return await this.runtime.refreshAccessToken(session, signal)
  }
  async generateDayRecap(input: unknown, signal?: AbortSignal) {
    const assertAccount = async (scope: string) => {
      const session = await this.runtime.requireSession()
      if (`${this.config.environment}:${session.userId}` !== scope) throw new ArkmePluginError('day-recap-account-changed', '账号已变化，请重新打开日历', false, 409)
    }
    if (!this.dayRecapFactory) {
      throw new ArkmePluginError('day-recap-unavailable', '当前环境暂不支持 AI 每日小结，请在桌面端启用本机引擎或使用日历回顾', false, 422)
    }
    this.dayRecapService ??= this.dayRecapFactory(assertAccount)
    return await this.dayRecapService.generate(input, signal)
  }
  async reconcileDayReview(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.reconcile(input, signal) }
  async resumeDayReview(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.resume(input, signal) }
  async dayReviewEvidence(input: import('./calendar-day-review.js').DayReviewEvidenceQuery, signal?: AbortSignal) { return this.calendarDayReview.evidence(input, signal) }
  async conversationActivityRead(input: unknown, signal?: AbortSignal) { return this.conversationActivity.read(input, signal) }
  async conversationActivityParticipants(input: unknown, signal?: AbortSignal) { return this.conversationActivity.participants(input, signal) }
  async conversationActivityMessages(input: unknown, signal?: AbortSignal) { return this.conversationActivity.messages(input, signal) }
  async conversationActivitySource(input: unknown, signal?: AbortSignal) { return this.conversationActivity.source(input, signal) }
  async conversationWordsState(input: unknown, signal?: AbortSignal) { return this.conversationWords.state(input, signal) }
  async conversationWordsCreate(input: unknown, signal?: AbortSignal) { return this.conversationWords.create(input, signal) }
  async conversationWordsParticipants(input: unknown, signal?: AbortSignal) { return this.conversationWords.participants(input, signal) }
  async conversationWordsMessages(input: unknown, signal?: AbortSignal) { return this.conversationWords.messages(input, signal) }
  async conversationWordsSource(input: unknown, signal?: AbortSignal) { return this.conversationWords.source(input, signal) }
  async recordingSpeechState(input: unknown, signal?: AbortSignal) { return this.speechStatistics.state(input, signal) }
  async recordingSpeechCreate(input: unknown, signal?: AbortSignal) { return this.speechStatistics.create(input, signal) }
  async recordingSpeechOccurrences(input: unknown, signal?: AbortSignal) { return this.speechStatistics.occurrences(input, signal) }
  async recordingSpeechSource(input: unknown, signal?: AbortSignal) { return this.speechStatistics.source(input, signal) }
  async dayReviewConfirmationAccount(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.confirmationAccount(input, signal) }
  async dayReviewState(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.state(input, signal) }
  async dayReviewMonthStatus(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.monthStatus(input, signal) }
  async createDayReview(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.create(input, signal) }
  async dayReviewResult(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.result(input, signal) }
  async dayReviewSource(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.source(input, signal) }
  async dayReviewModels(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.models(input, signal) }
  async dayReviewPrompts(input: unknown, signal?: AbortSignal) { return this.calendarDayReview.prompts(input, signal) }

  subscribeChatRealtime(listener: (event: ArkmeChatClientEvent) => void): () => void {
    return this.realtime.subscribeChatRealtime(listener)
  }

  chatRealtimeInitialEvent(): ArkmeChatClientEvent {
    const baseline = this.realtime.chatRealtimeInitialEvent()
    if (baseline.type !== 'reconcile') return baseline
    const loginDevicesConnection = this.deviceLock.loginDevicesConnection()
    const selfPrivacy = baseline.selfPrivacy ?? this.currentSelfPrivacyState()
    return {
      ...baseline,
      ...(loginDevicesConnection ? { loginDevicesConnection } : {}),
      ...(selfPrivacy ? { selfPrivacy } : {}),
    }
  }

  private handleChatRealtimeNotice(notice: ArkmeChatRealtimeNotice): void {
    this.realtime.handleChatRealtimeNotice(notice)
  }

  private async refreshChatSessionProjectionBatch(
    pending: Array<[string, number]>,
  ): Promise<Array<[string, number]>> {
    const failed = await this.realtime.refreshChatSessionProjectionBatch(pending.map(([uid, latestSequence]) => [uid, {
      latestSequence,
      notificationHints: [],
    }]))
    return failed.map(([uid, projection]) => [uid, projection.latestSequence])
  }

  attachOpenClawProvisioner(provisioner: ReturnType<typeof createOpenClawProvisioner>): void {
    this.bot.attachOpenClawProvisioner(provisioner)
  }

  async connectOpenClawBot(botRef: string, options: { signal?: AbortSignal } = {}): Promise<OpenClawProvisionResult> {
    return await this.bot.connectOpenClawBot(botRef, options)
  }

  async listBots(options: { signal?: AbortSignal } = {}): Promise<ArkmeBotList> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.bot.listBots(options)
    void this.directory.rememberBots(result.items, userId).catch(() => undefined)
    return result
  }

  async createBot(
    input: ArkmeBotCreateInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotCreateResult> {
    return await this.bot.createBot(input, options)
  }

  async createBotSummary(
    input: ArkmeBotCreateInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotSummary> {
    const { userId } = await this.runtime.requireSession()
    const bot = await this.bot.createBotSummary(input, options)
    void this.directory.rememberBots([bot], userId).catch(() => undefined)
    return bot
  }

  async revealBotSecret(botRef: string, options: { signal?: AbortSignal } = {}): Promise<SecretValue> {
    return await this.bot.revealBotSecret(botRef, options)
  }

  async manageBotProfile(botRef: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotManageProfile> {
    return await this.bot.manageBotProfile(botRef, options)
  }

  async updateManagedBot(botRef: string, input: ArkmeBotManageUpdateInput, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotManageProfile> {
    return await this.bot.updateManagedBot(botRef, input, options)
  }

  async revealManagedBotToken(botRef: string, options: { signal?: AbortSignal } = {}): Promise<{ token: string }> {
    return await this.bot.revealManagedBotToken(botRef, options)
  }

  async deleteManagedBot(botRef: string, confirmationName: string, options: { signal?: AbortSignal } = {}): Promise<void> {
    const { userId } = await this.runtime.requireSession()
    await this.bot.deleteManagedBot(botRef, confirmationName, options)
    await this.directory.forgetBot(botRef, userId).catch(() => undefined)
  }

  async botNotificationPreference(botRef: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotNotificationPreference> { return await this.botConversation.notificationPreference(botRef, options) }

  async updateBotNotificationPreference(botRef: string, muted: boolean, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotNotificationPreference> { return await this.botConversation.updateNotificationPreference(botRef, muted, options) }

  async openBotChat(botRef: string, options: { signal?: AbortSignal; restoreVisibility?: boolean; expectedChatSourceKey?: string } = {}): Promise<ArkmeSourceItem> { return await this.conversationDirectoryVisibility.openBotContactConversation(botRef, options) }
  async listBotPrivateChatDirectory(options: { signal?: AbortSignal } = {}) { return await this.botConversation.directory(options) }

  async openBotPrivateChat(botRef: string, options: { signal?: AbortSignal } = {}) { return await this.botConversation.open(botRef, options) }

  async refreshBotPrivateChat(botRef: string, options: { signal?: AbortSignal } = {}) { return await this.botConversation.refresh(botRef, options) }
  async readBotPrivateChatHistory(botRef: string, options: { signal?: AbortSignal } = {}) { return await this.botConversation.readHistory(botRef, options) }

  async sendBotPrivateChatMessage(botRef: string, content: string, options: { signal?: AbortSignal } = {}) { return await this.botConversation.send(botRef, content, options) }

  async markBotPrivateChatRead(botRef: string, sequence: number, options: { signal?: AbortSignal } = {}) { return await this.botConversation.markRead(botRef, sequence, options) }

  async listGroupBots(
    groupSourceRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupBotList> {
    return await this.bot.listGroupBots(groupSourceRef, options)
  }

  async addGroupBot(
    groupSourceRef: string,
    botRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupBotMutationResult> {
    return await this.bot.addGroupBot(groupSourceRef, botRef, options)
  }

  async removeGroupBot(
    groupSourceRef: string,
    botRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupBotMutationResult> {
    return await this.bot.removeGroupBot(groupSourceRef, botRef, options)
  }

  private async openBotRef(botRef: string, expectedUserId: number): Promise<ArkmeBotRefPayload> {
    return await this.bot.openBotRef(botRef, expectedUserId)
  }

  async loginDevices(request: LoginDeviceRequest, signal?: AbortSignal) { return this.loginDeviceService.execute(request, signal) }
  async systemAccountTransport(
    request: import('./services/login-devices-service.js').SystemAccountTransportRequest,
    signal?: AbortSignal,
  ) {
    return await this.loginDeviceService.systemAccountTransport(
      request,
      (userId) => this.deviceLock.currentSessionId(userId),
      signal,
    )
  }

  async deviceLockStatus() { return await this.deviceLock.refresh() }
  async lockDevice() { return await this.deviceLock.lock() }
  async requestDeviceUnlock() { return await this.deviceLock.requestUnlock() }

  async authStatus(): Promise<ArkmeAuthSnapshot> {
    const snapshot = await this.auth.authStatus()
    if (snapshot.status === 'authenticated') {
      if (snapshot.userId !== undefined) this.lastAuthenticatedUserId = snapshot.userId
      void this.fileTransfers?.resume().catch(() => undefined)
    } else if (snapshot.status === 'logged-out' || snapshot.status === 'expired') {
      this.lastAuthenticatedUserId = undefined
    }
    void this.deviceLock.refresh().catch(() => undefined)
    void this.recordingPresenceWriter.resumeCurrent().catch(() => undefined)
    const selfPrivacy = snapshot.status === 'authenticated' && snapshot.userId !== undefined
      ? this.selfPrivacyStateForUser(snapshot.userId)
      : undefined
    return selfPrivacy === undefined ? snapshot : { ...snapshot, selfPrivacy }
  }

  runWithReadPriority<T>(lane: 'interactive-read' | 'background-read', operation: () => Promise<T>): Promise<T> {
    return this.runtime.runWithReadPriority(lane, operation)
  }

  setNativeAnnotationSource(source: NativeAnnotationSource, runtime?: () => string | undefined) { this.nativeAnnotationService.source = source; this.nativeAnnotationService.sourceRuntime = runtime }
  setNativeAnnotationHistorySync(resolver: NonNullable<NativeAnnotationsService['historySync']>) { this.nativeAnnotationService.historySync = resolver }
  setNativeAnnotationAccess(resolve: NonNullable<NativeAnnotationsService['resolveTarget']>, source: NativeAnnotationSource, publish: NonNullable<NativeAnnotationsService['publishSource']>) {
    this.nativeAnnotationService.resolveTarget = resolve
    this.nativeAnnotationService.source = source
    this.nativeAnnotationService.publishSource = publish
  }
  nativeAnnotations(request: NativeAnnotationRequest, signal?: AbortSignal) { return this.nativeAnnotationService.execute(request, signal) }

  async dshRemoteGet<T>(path: string, signal?: AbortSignal): Promise<T> { return await this.runtime.authenticatedDshRemoteGet<T>(path, signal) }
  async dshRemotePost<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> { return await this.runtime.authenticatedDshRemotePost<T>(path, body, undefined, signal) }

  clientConfig(): ArkmeClientConfig {
    const {distribution, capabilities} = resolveHostPolicy()
    return {
      hostPolicy: {distribution, capabilities},
      ...(this.fileTransfers ? { fileSendPolicy: this.fileTransfers.capabilities() } : {}),
      captchaId: this.config.geetestCaptchaId,
      baiduMapBrowserAk: this.config.baiduMapBrowserAk?.trim() ?? '',
      environment: this.config.environment,
      testLoginEnabled: this.config.environment === 'test',
      jiwoScanLoginEnabled: jiwoScanLoginAvailable(this.config),
      callAssetBasePath: `${this.config.routePath}/call`,
      voiceprintEnrollmentPath: `${this.config.routePath}/voiceprint/enroll`,
      recordingImportPath: `${this.config.routePath}/recording/import`,
      mediaPath: `${this.config.routePath}/media`,
      shareWebsite: this.config.shareWebsite ?? ARKME_DEFAULT_SHARE_WEBSITE,
      recordingWorkbenchEnabled: this.config.recordingWorkbenchEnabled !== false,
    }
  }

  async billingQuota(signal?: AbortSignal): Promise<ArkmeQuotaSnapshot> {
    return await this.callBillingGateway(() => this.billingGateway.quota(signal))
  }

  async billingProducts(signal?: AbortSignal): Promise<ArkmeBillingProductList> {
    return await this.callBillingGateway(() => this.billingGateway.products(signal))
  }

  async createBillingOrder(
    input: ArkmeBillingOrderCreateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeBillingOrderSnapshot> {
    return await this.callBillingGateway(() => this.billingGateway.createOrder(input, signal))
  }

  async billingOrderStatus(orderId: string, signal?: AbortSignal): Promise<ArkmeBillingOrderSnapshot> {
    return await this.callBillingGateway(() => this.billingGateway.orderStatus(orderId, signal))
  }

  private async callBillingGateway<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      if (error instanceof ArkmeBillingUnavailableError) {
        throw new ArkmePluginError('billing-unavailable', error.message, true, 503, { cause: error })
      }
      throw error
    }
  }
  private messageSync!: ChatMessageSyncService
  private unifiedTimeline!: UnifiedChatTimelineService

  providerCapabilities(): ArkmeProviderCapabilities {
    const features: ArkmeProviderCapabilities['features'] = {
        ...(this.config.recordingWorkbenchEnabled !== false && this.config.recordingImportDirectory
          ? { recordingFileImport: true as const } : {}),
        recordingTranscriptPages: true,
        recordingTranscriptVersions: true,
        recordingOriginTraceability: true,
        authStatus: true,
        passwordLogin: true,
        realtimeDictationV1: true,
        cachedSnapshot: true,
        remoteRefresh: true,
        search: true,
        createText: true,
        retryOutbox: true,
        revisionPolling: true,
        userProfile: true,
        accountSettings: true,
        calendarDayReview: true,
        calendarDayReviewHumanConfirmation: true,
        analyticsV1: true,
arkoImagesV1:true,
        aiPoints: true,
        accountModelsV1:true,
        modelHubV1:true,
        aiPointsStatisticsV1:true,
        jiwoBeansV1: true,
        automaticCapabilitiesV1: true,
        loginDevicesV1: true,
        recordingVoiceTriggersV2: true,
        personalTranscriptViewsV1: true,
        imageRead: true,
        recordCalendar: true,
        imageLibrary: true,
        sourceDirectory: true,
        localFirstDirectory: true,
        topicHomeVisibility: true,
        arkoLifecycleV1: true,
        arkoHistoryReadsV1: true, arkoInteractionTimelineV1: true,
        selectedTextForwardV1: true,
        recordExportV1: true,
        officialNotificationsV1: true,
        miniAppNotificationsV1: true,
        teamDataSpacesV1: true,
        teamMiniAppAdminV1: true,
        entityArchive: true,
        teamOutboundReception: 1,
        teamGroupRepresentation: 1,
        teamGroupWorkspace: 1,
        teamProfiles: true,
        teamMemberManagementV1: true,
        teamExternalChats: true,
        teamMessageExtensions: 1,
        teamMessageInteractions: 1,
        teamMessageRecall: 1,
        teamMessageSnapshot: 1,
        teamHistoryV1: true,
        personalMessageActionsV2: true,
        conversationRecallV1: true,
        teamPersonMentions: 1,
        teamMentionCandidates: 1,
        teamNotificationPoliciesV1: true,
        teamEntryPreferencesV1: true,
        groupSelfNickname: true,
        ...(this.runtime.stateStore.commonGroups ? { commonGroups: true as const } : {}),
        remoteRecordSearch: true,
        contactDirectoryReads: true,
        speakerPresence: true,
        personRecordsV1: true,
        articleLibraryV1: true,
        relationPages: true,
        recordingEntities: true,
        recordingPersonReferences: true,
        recordingEntityStart: true,
        recordingWorkflowV2: true,
        recordingFavoritesV1: true,
recordingAnalysisV1: true,
        recordingStrategiesV1: true,
        recordingFileStorageV1: true,
        recordingDeliveryV1: true,
        recordingStrategyRecordingsV1: true,
        recordingProcessingPreferenceV1: true,
        offlineContextV1:true,
        sourceTimeline: true,
        unifiedChatTimeline: true,
        durableChatTimeline: true,
        ...(this.runtime.stateStore.chatReadIntents ? { durableChatReadCursor: true as const } : {}),
        accountMessageSync: true,
        forwardContent: true,
        sourceTextSend: true,
        messageReadReceipts: true,
        messageReport: true,
        userBanManagement: true,
        selfRoles: true,
        imageCacheRead: true,
        imageCacheBatch: true,
        assetLinkResolve: true,
        directMessageAdmission: true,
        publicSocialV1: true,
        messageTextAnchorsV1: true,
        messageExtensionSummariesV1: true,
        arkoThoughtRepliesV1: true,
        arkoThoughtContinuationsV1: true,
        recordEditHistoryV1: true,
        recordReeditTimeOrderedV1: true,
        reactionsV1: true,
        worldReactionsV1: true,
        worldReactionArchiveVersionsV1: true,
        teamWorldV1: true,
        worldSoundExcerptsV1: true,
        worldSuggestionsV1: true,
        groupOwnerGovernance: true,
        ...(this.config.markdownQuickNotesEnabled === true
          ? { markdownQuickNotes: true as const, markdownTextSendV1: true as const }
          : {}),
        ...(this.recordManifestImport !== undefined
          ? { recordManifestImport: this.recordManifestImport.capabilities() }
          : {}),
        ...(this.config.markdownLongArticlesEnabled === true ? { markdownLongArticles: true as const } : {}),
        richContentRead: this.config.richMediaRenderEnabled !== false,
        richContentSend: this.config.richMediaSendEnabled !== false,
        ...(this.config.richMediaSendEnabled === false ? {} : { backgroundSound: true as const }),
        fileUpload: this.config.richMediaSendEnabled !== false,
        outgoingCall: true,
        callHistory: true,
        groupMembers: true,
        memberDirectoryPaging: true,
        groupMemberAdd: true,
        userCard: true,
        openPrivateChat: true,
        contactTeamDiscovery: true,
        contactAdd: true,
        conversationQuickAdd: true,
        groupSettings: true,
        groupAiPolish: true,
        extensionManagement: true,
        extensionMetadataEdit: true,
        extensionIcons: true,
        extensionPreviews: true,
        worldFeed: true,
        worldRecordRead: true,
        worldRecordPreviews: true,
        worldInteractions: true,
        worldPublish: true,
        worldVoiceprintPlayback: true,
        worldVoiceprintInvite: true,
        worldVoiceprintSocialContext: true,
        voiceprintManagement: true,
        arrangements: true,
        myExtensions: true,
        extensionPublish: true,
        extensionPublishRecovery: true,
        extensionReviews: true,
        ...(this.relatedRecording.isEnabled() ? { relatedRecordings: true as const } : {}),
    }
    const runtimeFeatures = this.config.runtimeCapabilities?.()
    if (runtimeFeatures !== undefined) {
      for (const [key, value] of Object.entries(runtimeFeatures)) {
        if (value !== undefined) {
          (features as Record<string, unknown>)[key] = value
        }
      }
    }
    return {
      contractVersion: ARKME_PROVIDER_CONTRACT_VERSION,
      provider: '@senguoyun/dsh-arkme',
      sdk: '@senguoyun/dsh-arkme/sdk',
      environment: this.config.environment,
      features,
      limits: {
        maxTextLength: this.config.maxTextLength,
        maxSearchResults: 30,
        maxSyncPages: 20,
        maxImageBytes: MAX_ARKME_IMAGE_BYTES,
        maxMessageReadReceiptItems: ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS,
        ...(this.relatedRecording.isEnabled() ? {
          maxRelatedRecordingPageSize: MAX_ARKME_RELATED_RECORDING_PAGE_SIZE,
          maxRelatedRecordingCursorLength: MAX_ARKME_RELATED_RECORDING_CURSOR_LENGTH,
        } : {}),
        maxUploadBytes: this.config.maxUploadBytes ?? 500 * 1024 * 1024,
      },
    }
  }

  async providerState(): Promise<ArkmeProviderState> {
    const auth = await this.authStatus()
    return {
      contractVersion: ARKME_PROVIDER_CONTRACT_VERSION,
      environment: this.config.environment,
      authStatus: auth.status,
      ...(auth.userId === undefined ? {} : { userId: auth.userId }),
      revision: auth.userId === undefined ? 0 : await this.stateStore.revision(auth.userId),
    }
  }

  async requestOutgoingCall(
    sourceRef: string,
    mediaType: ArkmeOutgoingCallMediaType,
    signal?: AbortSignal,
  ): Promise<ArkmeOutgoingCallToolResult> {
    return await this.outgoingCall.requestOutgoingCall(sourceRef, mediaType, signal)
  }

  async claimOutgoingCallIntent(): Promise<ArkmeOutgoingCallIntentClaim | null> {
    return await this.outgoingCall.claimOutgoingCallIntent()
  }

  async resolveOutgoingCallIntent(
    input: Omit<ArkmeOutgoingCallIntentResolutionInput, 'userId'>,
  ): Promise<void> {
    return await this.outgoingCall.resolveOutgoingCallIntent(input)
  }

  async prepareOutgoingCall(input: {
    sourceRef: string
    mediaType: ArkmeOutgoingCallMediaType
    callRequestId: string
    signal?: AbortSignal
  }): Promise<ArkmeOutgoingCallPrepareResult> {
    return await this.outgoingCall.prepareOutgoingCall(input)
  }

  async createShareCallLink(mediaType: ArkmeOutgoingCallMediaType) { return await this.outgoingCall.createShareCallLink(mediaType) }
  async reportIMReady(accountUserId: number, registrationId: string) { return await this.outgoingCall.reportIMReady(accountUserId, registrationId) }
  reportDeviceActivity() { this.outgoingCall.reportDeviceActivity() }
  async gameRequest(action: string, body: Record<string, unknown>, expectedAccount: string) {
    return await this.game.execute(action, body, expectedAccount)
  }
  async prepareCallReceiver() { return await this.outgoingCall.prepareCallReceiver() }
  async claimIncomingCall(callRequestId: string) { return await this.outgoingCall.claimIncomingCall(callRequestId) }

  async heartbeatOutgoingCall(callRequestId: string): Promise<{ expiresAtMillis: number }> {
    return await this.outgoingCall.heartbeatOutgoingCall(callRequestId)
  }

  async releaseOutgoingCall(callRequestId: string): Promise<void> {
    return await this.outgoingCall.releaseOutgoingCall(callRequestId)
  }

  async listCallHistory(options: ArkmeCallHistoryOptions = {}, signal?: AbortSignal): Promise<ArkmeCallHistoryPage> { return await this.callHistory.listCallHistory(options, signal) }
  async callsPresenceBatch(presenceRefs: readonly string[], signal?: AbortSignal): Promise<import('./types.js').ArkmeCallPresenceBatch> { return await this.callHistory.callsPresenceBatch(presenceRefs, signal) }
  async callDetail(callRef: string, signal?: AbortSignal): Promise<ArkmeCallDetail> { return await this.callHistory.callDetail(callRef, signal) }
  async callShareLink(callRef: string, signal?: AbortSignal) { return await this.callHistory.shareLink(callRef, signal) }
  async callShareViewers(callRef: string, cursor = '', signal?: AbortSignal) { return await this.callHistory.shareViewers(callRef, cursor, signal) }
  async retryCallSummary(callRef: string, signal?: AbortSignal): Promise<ArkmeCallSummaryRetryResult> { return await this.callHistory.retryCallSummary(callRef, signal) }
  async dingTalkArchiveSummary(signal?: AbortSignal): Promise<ArkmeDingTalkArchiveSummary> { return await this.dingTalkArchive.summary(signal) }
  async dingTalkArchiveChats(params: ArkmeDingTalkArchiveChatsParams = {}, signal?: AbortSignal): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveChat>> { return await this.dingTalkArchive.chats(params, signal) }
  async dingTalkArchiveMessages(params: ArkmeDingTalkArchiveMessagesParams = {}, signal?: AbortSignal): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveMessage>> { return await this.dingTalkArchive.messages(params, signal) }
  async dingTalkArchiveContext(params: ArkmeDingTalkArchiveContextParams, signal?: AbortSignal): Promise<ArkmeDingTalkArchiveMessage[]> { return await this.dingTalkArchive.context(params, signal) }
  async dingTalkBoundStatus(bindingIds: string[], signal?: AbortSignal) { return await this.dingTalkArchive.boundStatus(bindingIds, signal) }
  async dingTalkBoundListBySession(sourceRef: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat') return []
    return await this.dingTalkArchive.boundListBySession(source.ownerRef, signal)
  }
  async dingTalkBoundListBySpeaker(speakerRef: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const speakerId = await this.recording.resolveSpeakerIdForViewer(speakerRef, session.userId)
    return await this.dingTalkArchive.boundListBySpeaker(speakerId, signal)
  }
  async dingTalkBoundMessages(params: { bindingId: string; q?: string; from?: number; to?: number; cursor?: string; limit?: number }, signal?: AbortSignal) {
    return await this.dingTalkArchive.boundMessages(params, signal)
  }
  async dingTalkBoundPeerAction(bindingId: string, action: import('./types.js').ArkmeDingTalkPeerAction, signal?: AbortSignal) {
    return await this.dingTalkArchive.boundPeerAction(bindingId, action, signal)
  }
  async dingTalkBoundUpgrade(bindingId: string, counterpartUserId: number, signal?: AbortSignal) {
    return await this.dingTalkArchive.boundUpgrade(bindingId, counterpartUserId, signal)
  }
  async dingTalkBoundUnbind(bindingId: string, signal?: AbortSignal) {
    return await this.dingTalkArchive.boundUnbind(bindingId, signal)
  }
  async dingTalkArchiveHistory(params: { cursor?: string } = {}, signal?: AbortSignal): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveBatch>> { return await this.dingTalkArchive.history(params, signal) }
  async dingTalkArchiveRollbackPreview(batchId: string, signal?: AbortSignal): Promise<Record<string, unknown>> { return await this.dingTalkArchive.rollbackPreview(batchId, signal) }
  async dingTalkArchiveRollbackExecute(batchId: string, token: string, signal?: AbortSignal): Promise<Record<string, unknown>> { return await this.dingTalkArchive.rollbackExecute(batchId, token, signal) }
  async chatImportDataPost<T>(pathName: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> { return await this.dingTalkArchive.postImportEndpoint<T>(pathName, body, signal) }
  dispose(): void {
    this.stopAccountResetScope?.()
    this.stopAccountResetScope = undefined
    this.resetOnLastTransition.clear()
    this.accountResetRegistry.clear()
    this.selfFeedReads?.clear()
    this.selfFeedReadSeqs?.clear()
    this.selfFirstPageCommittedSeqs?.clear()
    this.selfDegradedCommittedRanges?.clear()
    this.lastOnlineFileWakeByUser?.clear()
    this.selfSidebarGenerations?.clear()
    this.sendToSelfWriteSeqs?.clear()
    this.sendToSelfAuthority?.clear()
    this.lastSelfPrivacyHardInvalidationEpoch?.clear()
    this.selfPrivacyUnverified?.clear()
    this.lastAuthenticatedUserId = undefined
    this.lastHydratedSelfSidebarKey?.clear()
    this.pendingHydratedSelfSidebarKey?.clear()
    this.recordingDeletionConfirmations.invalidate()
    this.worldSuggestionsOwner.dispose()
    this.recordExport.dispose(); this.directoryExport.dispose()
    this.realtimeDictation?.dispose()
    this.dictationOwner?.dispose()
    this.stopChatReadScope?.()
    this.chat.readRecovery?.dispose()
    this.messageSync.dispose()
    this.unifiedTimeline.dispose()
    this.teamNotifications.dispose()
    this.teamDelivery.dispose()
    this.selfRoles.dispose()
    this.recordingPresenceWriter.revoke()
    this.commonGroups.dispose()
    this.desktopScreenshot.cancel()
    this.directory.dispose()
    this.record.dispose()
    this.recordManifestImport?.dispose()
    this.realtime.resetAttentionSummary()
    this.fileTransfers?.dispose()
    this.contact.dispose()
    this.contactDirectory.dispose()
    this.unmarkedSpeaker.dispose()
    this.thoughtRealtime?.dispose()
    this.realtime.dispose()
    this.arko.dispose()
    this.deviceLock.dispose()
    this.auth.dispose()
    this.bot.dispose()
    this.extensionReview.dispose()
    void this.media.flushPendingMediaRefRecovery()
    this.media.dispose()
    this.recordingEntitiesOwner.dispose()
    this.offlineContexts.dispose()
    this.explore.dispose()
    this.calendarDayReview.dispose()
    this.conversationActivity.dispose()
    this.conversationWords.dispose()
    this.speechStatistics.dispose()
    this.recording.dispose()
    this.source.dispose()
    this.aiPolish.dispose()
    this.arrangement.dispose()
    this.outgoingCall.dispose()
    this.runtime.dispose()
    this.interwoven.dispose()
    this.relatedQuickNote.dispose()
    this.world.dispose()
    this.linkMetadata.dispose()
    this.docs.dispose()
    this.activityLedger.dispose()
  }

  requestStats(): Record<string, ArkmeRequestStats> { return this.runtime.requestStats() }
  /** @internal Shared admission/recovery for independent capability owners; no Chat business projection. */
  get ownerReads(): import('./services/service.js').ArkmeOwnerReadPort {
    return {
      runOwnerRead: this.runtime.runOwnerRead.bind(this.runtime),
      withOwnerReadInvalidation: this.runtime.withOwnerReadInvalidation.bind(this.runtime),
    }
  }
  async resolveLinkMetadata(
    url: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeLinkMetadata | null> {
    return await this.linkMetadata.resolve(url, options)
  }
  async resolveSharePreview(url: string, signal?: AbortSignal): Promise<import('./share-link-preview.js').ShareLinkPreview | null> {
    return await new SharePreviewService(this.runtime).resolve(url, signal)
  }
  async cachedProfile(): Promise<ArkmeUserProfileSnapshot> { return await this.profile.cachedProfile() }
  /** @internal Team presentation adapter; public identity remains owned by Backend. */
  async publicAvatarPresentationsByArkmeIds(
    arkmeIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, ArkmePublicAvatarPresentation>> {
    return await this.profile.publicAvatarPresentationsByArkmeIds(arkmeIds, signal)
  }
  /** @internal Public decoration only; source authorization stays with the calling owner. */
  async publicAvatarPresentationsByUserIds(userIds: readonly number[], signal?: AbortSignal): Promise<Map<number, ArkmePublicAvatarPresentation>> {
    return await this.profile.publicAvatarPresentationsByUserIds(userIds, signal)
  }
  async joinContactTeam(jotmoId: string, requestUid: string, signal?: AbortSignal, expectedAccountKey?: string): Promise<{ state: string }> {
    const result = await this.teamApp.execute('team.app.join', { jotmoId, requestUid, ...(expectedAccountKey ? { expectedAccountKey } : {}) }, signal) as { state: string }
    return { state: result.state }
  }

  async searchContact(identifier: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeContactSearchResult> { return await this.contact.search(identifier, options) }

  async listDirectory(section: ArkmeDirectorySectionKind, options: { limit?: number; cursor?: string; countOnly?: boolean; refresh?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeDirectoryPage> {
    return section === 'unmarked-speakers' ? await this.unmarkedSpeaker.list(options) : await this.contactDirectory.list(section, options)
  }
  async directoryContactProfile(contactRef: string, signal?: AbortSignal): Promise<ArkmeDirectoryContactProfile> { return await this.contactDirectory.contactProfile(contactRef, signal) }
  async updateDirectoryContactRemark(contactRef: string, remark: string, signal?: AbortSignal): Promise<ArkmeDirectoryContactProfile> {
    const initialSession = await this.runtime.accountScopedSession().catch(() => undefined)
    const profile = await this.contactDirectory.updateContactRemark(contactRef, remark, signal)
    const afterSession = await this.runtime.accountScopedSession().catch(() => undefined)
    if (initialSession !== undefined && afterSession?.userId === initialSession.userId) {
      this.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        projection: 'contact_remark',
        revision: this.realtime.nextChatClientRevision(),
        accountScope: `${this.runtime.config.environment}:${initialSession.userId}`,
      })
    }
    return profile
  }
  async batchGetContactRemarks(userIds: readonly number[], signal?: AbortSignal): Promise<{ items: import('./contracts/teams.js').ArkmeContactRemarkBatchItem[] }> {
    const remarkMap = await this.source.batchGetContactRemarks(userIds, {
      ...(signal === undefined ? {} : { signal }),
    })
    const items: import('./contracts/teams.js').ArkmeContactRemarkBatchItem[] = []
    for (const [userId, entry] of remarkMap) {
      if (typeof userId !== 'number') continue
      items.push({ userId, remark: entry.remark, revision: entry.revision })
    }
    return { items }
  }
  private async resolveContactRemarkTarget(
    target: import('./contracts/teams.js').ArkmeContactRemarkTarget,
    signal?: AbortSignal,
  ): Promise<{
    targetUserId: import('./record-owner-id.js').RecordOwnerId
    sourceKind?: import('./contact-remark.js').ContactRemarkSourceKind
    sourceRef?: string
    nickname?: string
    currentRemark?: string
    contactRef?: string
  }> {
    const session = await this.runtime.requireSession()
    if (target.kind === 'contact') {
      const resolved = await this.contactDirectory.resolveContactRefTarget(target.contactRef)
      return {
        targetUserId: resolved.targetUserId,
        sourceKind: 'contact',
        ...(resolved.chatSessionUid === undefined ? {} : { sourceRef: resolved.chatSessionUid }),
        nickname: resolved.nickname,
        currentRemark: resolved.remark,
        contactRef: target.contactRef,
      }
    }
    if (target.kind === 'source') {
      const opened = await this.source.openSourceRef(target.sourceRef, session.userId)
      if (opened.kind !== 'private_chat') {
        throw new ArkmePluginError('contact-remark-source-invalid', '仅支持对私聊对象设置个人备注', false, 400)
      }
      const item = await this.source.sourceItem(opened)
      if (typeof item.peerUserId !== 'number' || !Number.isSafeInteger(item.peerUserId) || item.peerUserId <= 0 || item.peerUserId === session.userId) {
        throw new ArkmePluginError('contact-remark-target-invalid', '暂时无法确认该私聊对象账号，不支持设置统一备注', false, 400)
      }
      return {
        targetUserId: item.peerUserId,
        sourceKind: 'direct_chat',
        sourceRef: opened.ownerRef,
        nickname: item.privateNickname || item.displayName || '联系人',
        ...(item.remark === undefined ? {} : { currentRemark: item.remark }),
      }
    }
    if (target.kind === 'member') {
      const resolved = await this.chat.memberWorldTarget(target.sourceRef, target.memberRef, signal)
      const uid = resolved.userId
      if (typeof uid !== 'number' || !Number.isSafeInteger(uid) || uid <= 0 || uid === session.userId) {
        throw new ArkmePluginError('contact-remark-target-invalid', '该群成员不支持设置个人备注', false, 400)
      }
      return {
        targetUserId: uid,
        sourceKind: 'group_member',
      }
    }
    if (target.kind === 'team-person') {
      const resolved = await this.teamApp.resolveRemarkTarget(target.conversationRef, target.personRef, signal)
      return {
        targetUserId: resolved.targetUserId,
        sourceKind: resolved.sourceKind,
        sourceRef: resolved.sourceRef,
        ...(resolved.nickname ? { nickname: resolved.nickname } : {}),
        ...(resolved.currentRemark ? { currentRemark: resolved.currentRemark } : {}),
      }
    }
    if (typeof target.userId !== 'number' || !Number.isSafeInteger(target.userId) || target.userId <= 0 || target.userId === session.userId) {
      throw new ArkmePluginError('contact-remark-target-invalid', '备注目标用户无效', false, 400)
    }
    return {
      targetUserId: target.userId,
      ...(target.sourceKind === undefined ? {} : { sourceKind: target.sourceKind }),
      ...(target.sourceRef === undefined ? {} : { sourceRef: target.sourceRef }),
    }
  }
  async previewContactRemarkTarget(
    target: import('./contracts/teams.js').ArkmeContactRemarkTarget,
    signal?: AbortSignal,
  ): Promise<import('./contracts/teams.js').ArkmeContactRemarkPreview> {
    const resolved = await this.resolveContactRemarkTarget(target, signal)
    if (typeof resolved.targetUserId !== 'number') {
      return {
        targetUserId: 0,
        nickname: resolved.nickname || '联系人',
        remark: resolved.currentRemark ?? '',
        revision: 0,
        ...(resolved.sourceKind === undefined ? {} : { sourceKind: resolved.sourceKind }),
        ...(resolved.sourceRef === undefined ? {} : { sourceRef: resolved.sourceRef }),
      }
    }
    const fetched = await this.contactDirectory.getContactRemarkByUserId(resolved.targetUserId, {
      ...(signal === undefined ? {} : { signal }),
      bypassCache: true,
    })
    return {
      targetUserId: resolved.targetUserId,
      nickname: fetched.nickname !== '联系人' ? fetched.nickname : (resolved.nickname || fetched.nickname),
      remark: fetched.remark,
      revision: fetched.revision,
      ...(resolved.sourceKind === undefined ? {} : { sourceKind: resolved.sourceKind }),
      ...(resolved.sourceRef === undefined ? {} : { sourceRef: resolved.sourceRef }),
    }
  }
  async setContactRemark(
    target: import('./contracts/teams.js').ArkmeContactRemarkTarget,
    input: {
      action: import('./contact-remark.js').ContactRemarkAction
      remark: string
      expectedRevision?: number | null
      requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<import('./contracts/teams.js').ArkmeContactRemarkSetResult> {
    const session = await this.runtime.requireSession()
    const resolved = await this.resolveContactRemarkTarget(target, signal)
    if (resolved.contactRef !== undefined && typeof resolved.targetUserId !== 'number') {
      const profile = await this.contactDirectory.updateContactRemark(resolved.contactRef, input.action === 'clear' ? '' : input.remark, signal)
      return {
        outcome: 'updated',
        item: {
          targetUserId: 0,
          remark: profile.remark,
          cleared: profile.remark === '',
          revision: profile.revision ?? 0,
          updatedAtMillis: Date.now(),
        },
      }
    }
    if (typeof resolved.targetUserId !== 'number') {
      throw new ArkmePluginError('contact-remark-target-invalid', '该对象不支持统一备注', false, 400)
    }
    const result = await this.contactDirectory.setContactRemarkByUserId(
      resolved.targetUserId,
      {
        action: input.action,
        remark: input.remark,
        ...(resolved.sourceKind === undefined ? {} : { sourceKind: resolved.sourceKind }),
        ...(resolved.sourceRef === undefined ? {} : { sourceRef: resolved.sourceRef }),
        ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      },
      signal,
    )
    if (result.outcome !== 'revision_conflict') {
      this.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        projection: 'contact_remark',
        revision: this.realtime.nextChatClientRevision(),
        accountScope: `${this.runtime.config.environment}:${session.userId}`,
      })
    }
    return result
  }
  async updateContactRemark(
    input: {
      targetUserId: number
      action: import('./contact-remark.js').ContactRemarkAction
      remark: string
      sourceKind?: import('./contact-remark.js').ContactRemarkSourceKind
      sourceRef?: string
      requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<import('./contracts/teams.js').ArkmeContactRemarkSetResult> {
    return await this.setContactRemark(
      {
        kind: 'user',
        userId: input.targetUserId,
        ...(input.sourceKind === undefined ? {} : { sourceKind: input.sourceKind }),
        ...(input.sourceRef === undefined ? {} : { sourceRef: input.sourceRef }),
      },
      {
        action: input.action,
        remark: input.remark,
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      },
      signal,
    )
  }
  async directoryContactWorld(contactRef: string, options: { limit?: number; offset?: number; signal?: AbortSignal } = {}): Promise<ArkmeWorldFeedPage> { return await this.contactDirectory.contactWorld(contactRef, options) }
  async openDirectoryContactChat(contactRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> { const result = await this.contactDirectory.openContactChat(contactRef, signal); void this.conversationDirectoryVisibility.restoreSource(result.source).catch(() => undefined); return result }
  async openDirectoryGroupChat(sourceRef: string, signal?: AbortSignal): Promise<ArkmeSourceItem> { this.commonGroups.cancelAvatarHydrations(); const source = await this.contactDirectory.openGroupChat(sourceRef, signal); void this.conversationDirectoryVisibility.restoreSource(source).catch(() => undefined); return source }

  async resolveMiniAppConversationContext(
    sourceRef: string,
  ): Promise<{ sourceRef: string; chatSessionUid: string; kind: 'direct' | 'group'; title: string }> {
    const session = await this.runtime.requireSession()
    const cleanRef = sourceRef.trim()
    if (!cleanRef) {
      throw new ArkmePluginError('miniapp-conversation-ref-invalid', '缺少有效的对话引用', false, 400)
    }
    const opened = await this.source.openSourceRef(cleanRef, session.userId)
    if (opened.kind !== 'private_chat' && opened.kind !== 'group_chat') {
      throw new ArkmePluginError('miniapp-conversation-kind-unsupported', '当前仅支持普通私聊和普通群聊绑定对话小程序', false, 400)
    }
    if (opened.groupDelegation) {
      throw new ArkmePluginError('miniapp-conversation-delegation-unsupported', '团队委托群聊暂未启用对话小程序绑定', false, 400)
    }
    const chatSessionUid = opened.ownerRef.trim()
    if (!chatSessionUid) {
      throw new ArkmePluginError('miniapp-conversation-uid-missing', '对话会话标识缺失', false, 400)
    }
    return {
      sourceRef: cleanRef,
      chatSessionUid,
      kind: opened.kind === 'private_chat' ? 'direct' : 'group',
      title: opened.displayName || (opened.kind === 'private_chat' ? '私聊' : '群聊'),
    }
  }

  async resolveContactsMiniAppTarget(
    input: {
      targetKind: 'direct' | 'group' | 'bot' | 'contact_world'
      chatSessionUid?: string
      userId?: number
      botId?: string | number
      displayName?: string
    },
    signal?: AbortSignal,
  ): Promise<
    | { kind: 'source'; source: ArkmeSourceItem }
    | { kind: 'bot'; bot: ArkmeBotSummary }
    | { kind: 'contact_world'; contactRef: string; displayName: string; avatarRef?: string }
  > {
    const session = await this.runtime.requireSession()
    const displayName = (input.displayName ?? '').trim()
    const chatSessionUid = (input.chatSessionUid ?? '').trim()
    if (input.targetKind === 'contact_world') {
      const userId = typeof input.userId === 'number' && Number.isSafeInteger(input.userId) ? input.userId : 0
      const minted = await this.contactDirectory.mintContactRefForUser(userId, displayName, signal)
      return { kind: 'contact_world', ...minted }
    }
    if (input.targetKind === 'group') {
      if (!chatSessionUid) throw new ArkmePluginError('contacts-target-invalid', '缺少群聊会话标识', false, 400)
      const sourceRef = await this.source.sealSourceRef(session.userId, 'group_chat', chatSessionUid, displayName || '群聊')
      const source = await this.openDirectoryGroupChat(sourceRef, signal)
      return { kind: 'source', source }
    }
    if (input.targetKind === 'bot') {
      const targetBotId =
        typeof input.botId === 'number' && Number.isSafeInteger(input.botId) && input.botId > 0
          ? String(input.botId)
          : typeof input.botId === 'string'
            ? input.botId.trim()
            : ''
      const bots = await this.bot.listBots(signal === undefined ? {} : { signal })
      let matched: ArkmeBotSummary | undefined
      if (targetBotId !== '') {
        for (const item of bots.items) {
          try {
            const opened = await this.bot.openBotRef(item.botRef, session.userId)
            if (opened.botId === targetBotId) {
              matched = item
              break
            }
          } catch {
            // ignore non-matching refs
          }
        }
        if (!matched) {
          throw new ArkmePluginError('contacts-bot-not-found', '未找到对应的 Bot', false, 404)
        }
      } else if (displayName) {
        const byName = bots.items.filter(b => b.name.trim() === displayName)
        if (byName.length === 1) {
          matched = byName[0]
        }
      }
      if (!matched) {
        throw new ArkmePluginError('contacts-bot-not-found', '未找到对应的 Bot', false, 404)
      }
      void this.conversationDirectoryVisibility.setVisibility('bot', matched.botRef, false, signal).catch(() => undefined)
      return { kind: 'bot', bot: matched }
    }
    // direct chat
    const userId = typeof input.userId === 'number' && Number.isSafeInteger(input.userId) ? input.userId : 0
    if (userId > 0) {
      const result = await this.chat.openPrivateChatFromUser(userId, {
        ...(displayName ? { presentationDisplayName: displayName } : {}),
        ...(signal === undefined ? {} : { signal }),
      })
      void this.conversationDirectoryVisibility.restoreSource(result.source).catch(() => undefined)
      return { kind: 'source', source: result.source }
    }
    if (!chatSessionUid) {
      throw new ArkmePluginError('contacts-target-invalid', '缺少私聊目标标识', false, 400)
    }
    const sourceRef = await this.source.sealSourceRef(session.userId, 'private_chat', chatSessionUid, displayName || '私聊')
    const opened = await this.source.openSourceRef(sourceRef, session.userId)
    const source = await this.source.sourceItem(opened)
    void this.conversationDirectoryVisibility.restoreSource(source).catch(() => undefined)
    return { kind: 'source', source }
  }

  async resolveConversationMiniAppContext(
    input:
      | { kind: 'direct'; sourceRef: string; titleHint?: string }
      | { kind: 'group'; sourceRef: string; titleHint?: string }
      | { kind: 'quick_note'; sourceRef: string; titleHint?: string }
      | { kind: 'team_channel'; conversationRef: string; teamSide?: 'team' | 'external'; titleHint?: string },
    signal?: AbortSignal,
  ): Promise<import('./miniapps/types.js').DesktopMiniAppConversationContext> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    signal?.throwIfAborted()
    const titleHint = input.titleHint?.trim() || undefined
    if (input.kind === 'quick_note') {
      const sourceRef = input.sourceRef.trim()
      const resolved = await this.calendar.resolveQuickNoteMiniAppSource(sourceRef, session, signal)
      return {
        kind: 'quick_note',
        sourceRef,
        ...(titleHint ? { titleHint } : resolved.displayName ? { titleHint: resolved.displayName } : {}),
      }
    }
    if (input.kind === 'direct' || input.kind === 'group') {
      const sourceRef = input.sourceRef.trim()
      if (!sourceRef) {
        throw new ArkmePluginError(
          'miniapp-conversation-invalid',
          input.kind === 'direct' ? '缺少私聊对话标识' : '缺少群聊对话标识',
          false,
          400,
        )
      }
      const opened = await this.source.openSourceRef(sourceRef, session.userId)
      signal?.throwIfAborted()
      const expectedSourceKind = input.kind === 'direct' ? 'private_chat' : 'group_chat'
      if (opened.kind !== expectedSourceKind || opened.groupDelegation) {
        throw new ArkmePluginError(
          'miniapp-conversation-unsupported',
          input.kind === 'direct' ? '仅私聊对话支持该上下文' : '仅普通群聊支持该上下文',
          false,
          403,
        )
      }
      const uid = (opened.ownerRef ?? '').trim()
      if (!uid) {
        throw new ArkmePluginError(
          'miniapp-conversation-invalid',
          input.kind === 'direct' ? '私聊会话标识无效' : '群聊会话标识无效',
          false,
          400,
        )
      }
      return {
        kind: input.kind,
        chatSessionUid: uid,
        sourceRef,
        ...(titleHint ? { titleHint } : opened.displayName ? { titleHint: opened.displayName } : {}),
      }
    }
    const conversationRef = input.conversationRef.trim()
    if (!conversationRef) {
      throw new ArkmePluginError('miniapp-conversation-invalid', '缺少团队通道标识', false, 400)
    }
    const resolved = await this.teamApp.resolveConversation(conversationRef, session.userId)
    signal?.throwIfAborted()
    if (input.teamSide && input.teamSide !== resolved.side) {
      throw new ArkmePluginError('miniapp-conversation-side-mismatch', '团队通道身份侧不匹配', false, 403)
    }
    return {
      kind: 'team_channel',
      chatSessionUid: `team_conv:${resolved.conversation_uid}`,
      teamSide: resolved.side,
      sourceRef: conversationRef,
      ...(titleHint ? { titleHint } : {}),
    }
  }

  async resolveCommonGroupMiniAppTarget(
    target: import('./miniapps/types.js').DesktopMiniAppCommonGroupTarget,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceItem> {
    const session = await this.runtime.requireSession()
    const chatSessionUid = (target.chatSessionUid ?? '').trim()
    const title = (target.title ?? '').trim() || '群聊'
    if (!chatSessionUid) {
      throw new ArkmePluginError('common-group-invalid', '缺少目标群聊标识', false, 400)
    }
    if (target.hasPersonalMembership || target.accessMode === 'personal') {
      const sourceRef = await this.source.sealSourceRef(session.userId, 'group_chat', chatSessionUid, title)
      return await this.openDirectoryGroupChat(sourceRef, signal)
    }
    if (target.accessMode === 'team_delegated' && target.teamDelegation?.team_id) {
      const delegated = await this.teamApp.resolveDelegatedTeamGroupSource(
        target.teamDelegation.team_id,
        chatSessionUid,
        signal,
      )
      if (!delegated) {
        throw new ArkmePluginError('common-group-not-found', '你已不在该群聊或团队委托访问已失效', false, 404)
      }
      void this.conversationDirectoryVisibility.restoreSource(delegated).catch(() => undefined)
      return delegated
    }
    throw new ArkmePluginError('common-group-not-found', '无法打开该共同群聊', false, 404)
  }
  async unmarkedSpeakerOptions(candidateRef: string, signal?: AbortSignal): Promise<ArkmeUnmarkedSpeakerOptions> { return await this.unmarkedSpeaker.markOptions(candidateRef, signal) }
  async retryUnmarkedSpeakerInference(candidateRef: string, signal?: AbortSignal): Promise<ArkmeUnmarkedSpeakerInferenceRetry> { return await this.unmarkedSpeaker.retryInference(candidateRef, signal) }
  async unmarkedSpeakerSegments(candidateRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeUnmarkedSpeakerSegmentPage> { return await this.unmarkedSpeaker.segments(candidateRef, options) }
  async markUnmarkedSpeaker(input: { candidateRef: string; candidateVersion: string; speakerRef?: string; newSpeakerName?: string }, signal?: AbortSignal): Promise<ArkmeUnmarkedSpeakerMarkResult> { return await this.unmarkedSpeaker.mark(input, signal) }

  async addContact(contactRef: string, options: { remark?: string; requestUid?: string; signal?: AbortSignal } = {}): Promise<ArkmeContactAddResult> { return await this.contact.add(contactRef, options) }
  async extensionAuthors(userIds: readonly number[], signal?: AbortSignal): Promise<Map<number, ArkmeExtensionAuthorProjection>> { return await this.extensionReview.extensionAuthors(userIds, signal) }
  async listExtensionReviews(extensionIdValue: string, options: { limit?: number; offset?: number; signal?: AbortSignal } = {}): Promise<ArkmeExtensionReviewPage> { return await this.extensionReview.listExtensionReviews(extensionIdValue, options) }
  async createExtensionReview(input: ArkmeExtensionReviewCreateInput, signal?: AbortSignal): Promise<ArkmeExtensionReviewCreateResult> { return await this.extensionReview.createExtensionReview(input, signal) }

  async recordingPresence(signal?: AbortSignal) {
    await this.recordingPresenceWriter.resumeCurrent().catch(() => undefined)
    return await this.recording.recordingPresence(signal)
  }
  async resumeRecordingPresence(): Promise<void> { await this.recordingPresenceWriter.resumeCurrent() }
  async reportRecordingPresence(accountKey: string, fact: CapturePresenceFact): Promise<void> { await this.recordingPresenceWriter.report(accountKey, fact) }
  /** @internal Account-scoped, read-only local aggregation. */
  async recordingTotalsIndex(account: string, toMillis: number, offset: number, signal?: AbortSignal) { return await this.recording.recordingTotalsIndex(account, toMillis, offset, signal) }
  /** @internal Account-scoped, read-only local aggregation. */
  async recordingTotalsBucket(account: string, dateStamp: number, signal?: AbortSignal) { return await this.recording.recordingTotalsBucket(account, dateStamp, signal) }
  async recordingTotalsDay(account: string, dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow) { return await this.recording.recordingTotalsDay(account, dateStamp, signal, window) }
  async recordingCalendar(fromStamp: number, toStamp: number, signal?: AbortSignal, timeZone?: string): Promise<ArkmeRecordingCalendarMonth> { return await this.recording.recordingCalendar(fromStamp, toStamp, signal, timeZone) }
  async recordingTranscript(dateStamp: number, signal?: AbortSignal): Promise<ArkmeRecordingTranscriptSection> { return await this.recording.recordingTranscript(dateStamp, signal) }
  async recordingProjection(dateStamp: number, kind: ArkmeRecordingProjectionKind, signal?: AbortSignal): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> { return await this.recording.recordingProjection(dateStamp, kind, signal) }
  /** @internal Built-in loopback UI only. */ async recordingSummaryModelConfig(signal?: AbortSignal, kind: ArkmeRecordingProjectionKind = 'summary'): Promise<ArkmeRecordingSummaryModelConfig> { return await this.recording.recordingSummaryModelConfig(signal,kind) }
  /** @internal Built-in loopback UI only. */ async setRecordingSummaryModelRoute(routeKey: string, signal?: AbortSignal, kind: ArkmeRecordingProjectionKind = 'summary'): Promise<ArkmeRecordingSummaryModelRouteUpdate> { return await this.recording.setRecordingSummaryModelRoute(routeKey, signal,kind) }
  /** @internal Built-in loopback UI only. */ async generateRecordingProjection(dateStamp: number, kind: ArkmeRecordingProjectionKind, routeKey = '', signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> { return await this.recording.generateRecordingProjection(dateStamp, kind, routeKey, signal, window) }
  recordingStrategies(input: Record<string, unknown>, signal?: AbortSignal) { return this.recording.recordingStrategies(input, signal) }
  recordingDeliveryPage(input: import('./recording-delivery.js').RecordingDeliveryQuery, signal?: AbortSignal) { return this.recording.recordingDeliveryPage(input, signal) }
  recordingWatch(input: import('./recording-watch.js').RecordingWatchInput, signal?: AbortSignal) { return this.recording.recordingWatch(input, signal) }
  recordingSnapshot(input: import('./recording-snapshot.js').RecordingSnapshotInput, save: boolean, signal?: AbortSignal) { return this.recording.recordingSnapshot(input, save, signal) }

  recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal) { return this.recording.recordingFileStorage(input, signal) }
  /** @internal Built-in loopback settings only. */
  async recordingDeletionSettings(scope: string, change?: { enabled?: boolean; timeZone: string }, signal?: AbortSignal) {
    const { permission } = await this.recording.recordingDeletionPermission(scope, change, signal)
    return { enabled: permission !== undefined, timeZone: permission?.timeZone }
  }
  /** @internal Local DSH tool preparation. */
  recordingDeletionPlan(input: import('./recording-deletion-contract.js').RecordingDeletionRequest, signal?: AbortSignal) {
    return this.recordingDeletionConfirmations.prepare(input, signal)
  }
  /** @internal Local DSH tool receipt. */
  recordingDeletionStatus(planRef: string, signal?: AbortSignal) { return this.recordingDeletionConfirmations.status(planRef, signal) }
  /** UI, Tools and SDK share the account-scoped Audio candidate owner. */
  recordingVoiceTriggers(action: 'settings' | 'save' | 'page' | 'detail' | 'decide', input: Record<string, unknown>, signal?: AbortSignal) {
    return new RecordingVoiceTriggerService(this.runtime, (query, signal) => this.recording.recordingVoiceSourceItems(query, signal)).request(action, input, signal)
  }
  async recordingComparison(dateStamp: number, signal?: AbortSignal) { return await this.recording.recordingComparison(dateStamp, signal) }
  async recordingForwardCapabilities(signal?: AbortSignal) { return await this.recording.recordingForwardCapabilities(signal) }
  async copyRecordingLink(itemRefs: readonly string[], signal?: AbortSignal) { return await this.recording.copyRecordingLink(itemRefs, signal) }
  async forwardRecording(input: RecordingForwardInput, signal?: AbortSignal) { return await this.recording.forwardRecording(input, signal) }
  async startRecordingComparison(dateStamp: number, signal?: AbortSignal) { return await this.recording.startRecordingComparison(dateStamp, signal) }
  async recordingTranscriptVersions(dateStamp: number, options: Pick<ArkmeRecordingTranscriptPageOptions, 'cursor' | 'window' | 'source' | 'signal'> = {}) { return await this.recording.recordingTranscriptVersions(dateStamp, options) }
  async recordingTranscriptPage(dateStamp: number, options: ArkmeRecordingTranscriptPageOptions = {}) { return await this.recording.recordingTranscriptPage(dateStamp, options) }
  async locateRecordingTranscript(dateStamp: number, startAtMillis: number, identityHash: string, version: string, signal?: AbortSignal, window?: ArkmeRecordingWindow) {
    return await this.recording.locateTranscript(dateStamp, startAtMillis, identityHash, version, signal, window)
  }
  async recordingTranscriptContext(dateStamp: number, startAtMillis: number, endAtMillis: number, signal?: AbortSignal, window?: ArkmeRecordingWindow) {
    return await this.recording.transcriptContext(dateStamp, startAtMillis, endAtMillis, signal, window)
  }
  async searchRecordingDayTranscript(dateStamp: number, query: string, signal?: AbortSignal) {
    return await this.recording.searchDayTranscript(dateStamp, query, signal)
  }
  async recordingDayOverview(
    dateStamp: number,
    viewRef: string,
    cursor: string,
    signal?: AbortSignal,
    options?: { window?: ArkmeRecordingWindow; source?: import('./types.js').ArkmeRecordingTranscriptSource; retainedSnapshot?: boolean },
  ): Promise<import('./types.js').ArkmeRecordingDayOverview> {
    return await this.recording.recordingDayOverview(dateStamp, viewRef, cursor, signal, options)
  }
  async recordingTranscriptSeek(input: Parameters<RecordingService['recordingTranscriptSeek']>[0], signal?: AbortSignal) {
    return await this.recording.recordingTranscriptSeek(input, signal)
  }
  async readCachedRecordingDay(dateStamp: number, window?: ArkmeRecordingWindow, limit?: number, signal?: AbortSignal) {
    return await this.recording.readCachedRecordingDay(dateStamp, window, limit, signal)
  }
  async readCachedRecordingCalendar(fromStamp: number, toStamp: number, signal?: AbortSignal, timeZone?: string) {
    return await this.recording.readCachedRecordingCalendar(fromStamp, toStamp, signal, timeZone)
  }
  async accessRecordingSurfaceState(state?: import('./types.js').ArkmeRecordingSurfaceState, signal?: AbortSignal, expectedAccountKey?: string) {
    return await this.recording.accessRecordingSurfaceState(state, signal, expectedAccountKey)
  }
  async recordingDayReview(dateStamp: number, viewRef: string, cursor: string, signal?: AbortSignal): Promise<{ viewRef: string; items: import('./types.js').ArkmeRecordingWorkbenchItem[] }> { return await this.recording.recordingDayReview(dateStamp, viewRef, cursor, signal) }
  async recordingDay(dateStamp: number, signal?: AbortSignal, window?: import('./types.js').ArkmeRecordingWindow): Promise<ArkmeRecordingDay> { return await this.recording.recordingDay(dateStamp, signal, window) }
  async recordingDayPart(dateStamp: number, part: import('./types.js').ArkmeRecordingDayPart, signal?: AbortSignal, window?: import('./types.js').ArkmeRecordingWindow) { return await this.recording.recordingDayPart(dateStamp, part, signal, window) }
  async recordingPlayback(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingPlayback> { return await this.recording.recordingPlayback(itemRef, signal) }
  async cachedRecordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[] | null> { return await this.recording.cachedRecordingSpeakerOptions(signal) }
  async speakerGroupMembers(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.groupMembers(input, signal) }
  async speakerGroupAction(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.groupAction(input, signal) }
  async speakerDirectorySimilar(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.similar(input, signal) }
  async speakerDirectoryCorrectionItems(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.correctionItems(input, signal) }
  async speakerDirectoryVoiceSamples(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.voiceSamples(input, signal) }
  async speakerDirectorySummary(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.summary(input, signal) }
  async speakerDirectoryAvatars(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.avatars(input, signal) }
  async speakerDirectoryList(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.list(input, signal) }
  async speakerDirectorySeen(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.seen(input, signal) }
  async speakerDirectoryOpen(input: Record<string, unknown>, signal?: AbortSignal) { return this.speakerDirectory.open(input, signal) }

  async startRecordingEntities(query: RecordingEntityStartQuery, signal?: AbortSignal) { return this.recordingEntitiesOwner.startRecordingEntities(query, signal) }
  async recordingEntities(query: RecordingEntityQuery, signal?: AbortSignal) { return this.recordingEntitiesOwner.recordingEntities(query, signal) }
  async recordingPersonReferences(query: RecordingPersonReferencesQuery, signal?: AbortSignal) { return this.recordingEntitiesOwner.recordingPersonReferences(query, signal) }
  async recordingEntityOccurrences(query: RecordingEntityOccurrenceQuery, signal?: AbortSignal) { return this.recordingEntitiesOwner.recordingEntityOccurrences(query, signal) }
  async recordingEntityFeedback(input: RecordingEntityFeedbackInput, signal?: AbortSignal) { return this.recordingEntitiesOwner.recordingEntityFeedback(input, signal) }
  async undoRecordingEntityFeedback(input: RecordingEntityFeedbackUndoInput, signal?: AbortSignal) { return this.recordingEntitiesOwner.undoRecordingEntityFeedback(input, signal) }
  async recordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[]> { return await this.recording.recordingSpeakerOptions(signal) }
  async recordingSpeakerPresence(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerPresence> { return await this.recording.recordingSpeakerPresence(signal) }
  async recordingSpeakerMembers(speakerRef: string, signal?: AbortSignal, expectedVersion?: string) { return await this.recording.recordingSpeakerMembers(speakerRef, signal, expectedVersion) }
  async recordingSpeakerRecommendation(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerRecommendation> { return await this.recording.recordingSpeakerRecommendation(itemRef, signal) }
  async assignRecordingSpeaker(input: { itemRef: string; speakerRef?: string; newSpeakerName?: string; explicitNewPerson?: boolean; scope: 'item' | 'speaker' }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> { return await this.recording.assignRecordingSpeaker(input, signal) }
  async recordingSpeakerEvidenceQuery(query: import('./recording-evidence-contract.js').RecordingEvidenceQuery, signal?: AbortSignal) { return this.recording.recordingSpeakerEvidenceQuery(query, signal) }
  async recordingSpeakerEvidence(input: import('./types.js').ArkmeRecordingSpeakerEvidenceInput, signal?: AbortSignal) { return await this.recording.recordingSpeakerEvidence(input, signal) }
  async recordingSpeakerConsistency(input: import('./types.js').ArkmeRecordingSpeakerConsistencyInput, signal?: AbortSignal) { return await this.recording.recordingSpeakerConsistency(input, signal) }
  async recordingSpeakerCorrectionItems(query: { dateStamp: number; atMillis: number; transcriptSource: 'system' | 'doubao' }, signal?: AbortSignal) { return this.recording.recordingSpeakerCorrectionItems(query, signal) }
  async recordingSpeakerCorrectionResult(query: import('./types.js').ArkmeRecordingSpeakerCorrectionResultQuery, signal?: AbortSignal) { return await this.recording.recordingSpeakerCorrectionResult(query, signal) }
  async recordingSpeakerLearning(learningRef: string, retryRef?: string, signal?: AbortSignal) { return await this.recording.recordingSpeakerLearning(learningRef, retryRef, signal) }
  async recordingSpeakerCorrectionContext(itemRef: string, signal?: AbortSignal) { return await this.recording.recordingSpeakerCorrectionContext(itemRef, signal) }
  async previewRecordingSpeakerCorrection(input: import('./types.js').ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal) { return await this.recording.previewRecordingSpeakerCorrection(input, signal) }
  async applyRecordingSpeakerCorrection(input: import('./types.js').ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal) { return await this.recording.applyRecordingSpeakerCorrection(input, signal) }
  async undoRecordingSpeakerCorrection(input: import('./types.js').ArkmeRecordingSpeakerCorrectionUndoInput, signal?: AbortSignal) { return await this.recording.undoRecordingSpeakerCorrection(input, signal) }
  async unassignRecordingSpeaker(input: { itemRef: string; scope: 'item' | 'speaker'; expectedCount: number }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> { return await this.recording.unassignRecordingSpeaker(input, signal) }
  /** @internal Built-in loopback UI only. */ async recordingImportUserId(): Promise<number> { return await this.recording.recordingImportUserId() }
  /** @internal Built-in loopback UI only. */ async recordingImportPreflight(fileNames: string[], signal?: AbortSignal): Promise<{ duplicateFileNames: string[] }> { return await this.recording.recordingImportPreflight(fileNames, signal) }
  /** @internal Built-in loopback UI only. */ async failRecordingImportTask(taskId: string, expectedUserId: number) { return this.recording.failRecordingImportTask(taskId, expectedUserId) }
  /** @internal Built-in loopback UI only. */ async cancelRecordingImportTask(taskId: string, expectedUserId: number) { return this.recording.cancelRecordingImportTask(taskId, expectedUserId) }
  /** @internal Built-in loopback UI only. */ async registerRecordingImportTasks(tasks: unknown, expectedUserId: number, signal?: AbortSignal) { return this.recording.registerRecordingImportTasks(tasks, expectedUserId, signal) }
  /** @internal Built-in loopback UI only. */ async registerRecordingImportStrategies(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> { await this.recording.registerRecordingImportStrategies(tasks, expectedUserId, signal) }
  /** @internal Built-in loopback UI only. */ async registerRecordingImportSourceTags(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> { await this.recording.registerRecordingImportSourceTags(tasks, expectedUserId, signal) }
  /** @internal Built-in loopback UI only. */ async recordingImportReceipt(taskId: string, expectedUserId: number): Promise<PublicRecordingImportJob | null> { return await this.recording.recordingImportReceipt(taskId, expectedUserId) }
  /** @internal Built-in loopback UI only. */ async acceptRecordingImport(sourceHandle: string, metadata: { clientTaskId?: string; timeZone?: string; batch?: RecordingImportBatch; fileName: string; mimeType: string; fileSize: number; sha256: string; startAtMillis: number; belongUserId: number; recordingKind?: 0 | 1 | 3; sourceTag?: string; strategy?: string; remoteClient?: boolean }, expectedUserId: number): Promise<PublicRecordingImportJob> { return await this.recording.acceptRecordingImport(sourceHandle, metadata, expectedUserId) }
  /** @internal Built-in loopback UI only. */ async desktopRecordingDevice(): Promise<import('./recording-snapshot.js').RecordingDevice> { return await this.recording.desktopRecordingDevice() }
  async importRecordingFile(input: RecordingFileImportInput, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    const result = await this.importRecordingFiles([input], signal)
    const item = result.items[0]
    if (item?.outcome === 'matched_uploaded') throw new ArkmePluginError('recording-import-already-uploaded', '该录音已上传，不重复导入；旧录音不会自动补入新批次', false)
    if (!item?.job) throw new ArkmePluginError(item?.errorCode ?? 'recording-import-file-failed', '录音导入未完成，请检查原任务后重试', true)
    return item.job
  }
  async importRecordingFiles(inputs: RecordingFileImportInput[], signal?: AbortSignal): Promise<RecordingFileBatchResult> {
    const directory = this.runtime.config.recordingImportDirectory
    if (!directory) throw new ArkmePluginError('recording-import-unavailable', '当前宿主未配置录音导入目录', false, 501)
    return await importStagedRecordingBatch(this.filesOwner(), this.recording, directory, inputs,
      recordingToolBatchPlanner(this.runtime, this.recordingWorkflowService), signal)
  }
  async prepareRecordingDirectory(input: RecordingDirectoryInput, signal?: AbortSignal): Promise<PreparedRecordingDirectory> {
    if (!this.runtime.config.recordingImportDirectory) throw new ArkmePluginError('recording-import-unavailable', '当前宿主未配置录音导入目录', false, 501)
    return await prepareRecordingDirectory(this.recording, new LocalRecordingDirectorySource(this.runtime.config.recordingImportDirectory), input, signal)
  }
  async importRecordingDirectory(input: RecordingDirectoryInput, prepared: PreparedRecordingDirectory, signal?: AbortSignal): Promise<RecordingDirectoryResult> {
    const directory = this.runtime.config.recordingImportDirectory
    if (!directory) throw new ArkmePluginError('recording-import-unavailable', '当前宿主未配置录音导入目录', false, 501)
    return await importRecordingDirectory(this.recording, new LocalRecordingDirectorySource(directory), input, prepared, signal,
      recordingToolBatchPlanner(this.runtime, this.recordingWorkflowService))
  }
  /** Account-bound status shared by the UI and recording tool. */ async recordingImportStatus(importRef: string): Promise<PublicRecordingImportJob> { return await this.recording.recordingImportStatus(importRef) }
  /** @internal Built-in loopback UI only. */ async recordingImportList(signal?: AbortSignal, page?: { toMillis: number; limit: number; offset: number; includeLongRecordings?: boolean }): Promise<PublicRecordingImportCurrentSnapshot> { return await this.recording.recordingImportList(signal, page) }
  /** @internal Built-in loopback UI only. */ async recordingHistory(input: { cursor: string }, signal?: AbortSignal) { return await this.recording.recordingHistory(input, signal) }
  /** @internal Built-in loopback UI only. */ async recordingImportHistory(input: { toMillis: number; limit: number; offset: number; includeLongRecordings?: boolean }, signal?: AbortSignal): Promise<PublicRecordingImportHistoryPage> { return await this.recording.recordingImportHistory(input, signal) }
  /** Account-bound retry shared by the UI and recording tool. */ async retryRecordingImport(importRef: string, expectedRevision: number, signal?: AbortSignal): Promise<PublicRecordingImportJob> { return await this.recording.retryRecordingImport(importRef, expectedRevision, signal) }
  /** @internal Built-in loopback UI only. */ async cancelRecordingImport(importRef: string, expectedRevision: number): Promise<PublicRecordingImportJob> { return await this.recording.cancelRecordingImport(importRef, expectedRevision) }
  /** @internal Built-in loopback UI only. */ async updateRecordingImportSessionStart(sessionRef: string, startAtMillis: number, signal?: AbortSignal, timeZone?: string): Promise<void> { await this.recording.updateRecordingImportSessionStart(sessionRef, startAtMillis, signal, timeZone) }
  /** @internal Built-in loopback UI only. */ async updateRecordingImportSessionOwnership(sessionRef: string, ownership: 'self' | 'other', signal?: AbortSignal): Promise<void> { await this.recording.updateRecordingImportSessionOwnership(sessionRef, ownership, signal) }
  async retryRecordingTranscription(sessionRef: string, signal?: AbortSignal): Promise<void> { await this.recording.retryRecordingTranscription(sessionRef, signal) }
  /** @internal Built-in loopback UI only. */ async deleteRecordingImportSession(sessionRef: string, signal?: AbortSignal): Promise<void> { await this.recording.deleteRecordingImportSession(sessionRef, signal) }
  async resumeRecordingImports(signal?: AbortSignal): Promise<void> { await this.recording.resumeRecordingImports(signal) }
  hasActiveRecordingImports(): boolean { return this.recording.hasActiveRecordingImports() }

  async refreshProfile(): Promise<ArkmeUserProfileSnapshot> {
    return await this.profile.refreshProfile()
  }

  async updateProfile(input: import('./types.js').ArkmeProfileUpdate, signal?: AbortSignal): Promise<ArkmeUserProfileSnapshot> {
    return await this.profile.updateProfile(input, signal)
  }

  async invitationRewards(scope: string, signal?: AbortSignal): Promise<import('./types.js').ArkmeInvitationRewards> {
    return await this.profile.invitationRewards(scope, signal)
  }

  private readonly arkoProfileListeners = new Set<(userId: number, profile: ArkmeArkoProfile) => void>()

  /** Every Arko profile this host reads, so the local agent can speak under the same name. */
  onArkoProfile(listener: (userId: number, profile: ArkmeArkoProfile) => void): () => void {
    this.arkoProfileListeners.add(listener)
    return () => { this.arkoProfileListeners.delete(listener) }
  }

  private publishArkoProfile(userId: number, profile: ArkmeArkoProfile): void {
    for (const listener of this.arkoProfileListeners) {
      try { listener(userId, profile) } catch { /* A presentation listener never fails the read. */ }
    }
  }

  async arkoProfile(signal?: AbortSignal): Promise<ArkmeArkoProfile> {
    const { userId } = await this.runtime.requireSession()
    const profile = await this.arko.arkoProfile(signal)
    void this.directory.rememberSpecial({ arkoProfile: profile }, userId).catch(() => undefined)
    this.publishArkoProfile(userId, profile)
    return profile
  }

  async arkoUpdateThinkingMode(
    thinkingMode: import('./types.js').ArkmeArkoThinkingMode,
    signal?: AbortSignal,
  ): Promise<ArkmeArkoProfile> {
    const { userId } = await this.runtime.requireSession()
    const profile = await this.arko.arkoUpdateThinkingMode(thinkingMode, signal)
    void this.directory.rememberSpecial({ arkoProfile: profile }, userId).catch(() => undefined)
    this.publishArkoProfile(userId, profile)
    return profile
  }

  async arkoPersona(signal?: AbortSignal): Promise<ArkmeArkoPersona> {
    const { userId } = await this.runtime.requireSession()
    const persona = await this.arko.arkoPersona(signal)
    void this.directory.rememberSpecial({ arkoProfile: persona.profile }, userId).catch(() => undefined)
    this.publishArkoProfile(userId, persona.profile)
    return persona
  }

  arkoLocalMarkCapabilities(sourceRef: string, signal?: AbortSignal) { return this.arko.localMarks.capabilities(sourceRef, signal) }
  arkoLocalMarks(sourceRef: string, refs: string[], signal?: AbortSignal) { return this.arko.localMarks.list(sourceRef, refs, signal) }
  changeArkoLocalMark(sourceRef: string, ref: string, change: import('./message-annotations.js').MessageUnderlineChange, signal?: AbortSignal) {
    return this.arko.localMarks.change(sourceRef, ref, change, signal)
  }

  async arkoEnsureSession(signal?: AbortSignal): Promise<ArkmeArkoSession> {
    return await this.arko.arkoEnsureSession(signal)
  }

  async arkoCreateSession(signal?: AbortSignal, options?: { thread?: boolean }): Promise<ArkmeArkoSession> {
    return await this.arko.arkoCreateSession(signal, options)
  }

  async arkoConversationsList(offset = 0, limit = 30, signal?: AbortSignal): Promise<import('./types.js').ArkmeArkoConversationPage> {
    return await this.arko.arkoConversationsList(offset, limit, signal)
  }

  async arkoConversationRename(sessionId: number, title: string, signal?: AbortSignal): Promise<{ sessionId: number; title: string }> {
    return await this.arko.arkoConversationRename(sessionId, title, signal)
  }

  async arkoConversationDelete(sessionId: number, signal?: AbortSignal): Promise<{ sessionId: number; deleted: true }> {
    return await this.arko.arkoConversationDelete(sessionId, signal)
  }

  async arkoConversationPresence(sessionId: number, viewing: boolean, signal?: AbortSignal): Promise<{ ok: true }> {
    return await this.arko.arkoConversationPresence(sessionId, viewing, signal)
  }

  async arkoConversationsMarkRead(sessionIds: readonly number[], signal?: AbortSignal): Promise<{ sessionIds: number[] }> {
    return await this.arko.arkoConversationsMarkRead(sessionIds, signal)
  }

  async arkoCompanionEligibility(
    domain: 'desktop' | 'web' = 'desktop',
    signal?: AbortSignal,
  ): Promise<{ eligible: boolean; killSwitch: boolean }> {
    return await this.arko.arkoCompanionEligibility(domain, signal)
  }

  async arkoTaskSession(
    input: Parameters<ArkoService['arkoTaskSession']>[0],
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return await this.arko.arkoTaskSession(input, signal)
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
    return await this.arko.arkoSubmitClientAction(input, signal)
  }

  async arkoStartCallAction(input: {
    sessionId: number
    assistantMsgId: number
    runUid: string
    actionUid: string
    toolCallId: string
    toolName: string
    clientActionKind: string
    policy: Record<string, unknown>
  }, signal?: AbortSignal): Promise<{ ok: boolean; status: string }> {
    return await this.outgoingCall.runArkoCallStartAction(
      input,
      (payload, submitSignal) => this.arko.arkoSubmitClientAction(payload, submitSignal),
      signal,
    )
  }

  async createAppearanceThemeShare(
    theme: Record<string, unknown>,
    cardLayout?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<import('./types.js').ArkmeAppearanceThemeShareLink> {
    return await new AppearanceThemeService(this.runtime).createShare(theme, cardLayout, signal)
  }

  async resolveAppearanceThemeShare(
    sid: string,
    signal?: AbortSignal,
  ): Promise<import('./types.js').ArkmeAppearanceThemeShareDetail> {
    return await new AppearanceThemeService(this.runtime).resolveShare(sid, signal)
  }

  async queryAppearanceThemeMarket(
    options: { limit?: number; beforeAt?: number; afterUid?: string; userId?: number } = {},
    signal?: AbortSignal,
  ): Promise<import('./types.js').ArkmeAppearanceThemeMarketPage> {
    return await new AppearanceThemeService(this.runtime).queryMarket(options, signal)
  }

  async publishAppearanceThemeMarket(input: {
    shareSid: string
    name: string
    theme: Record<string, unknown>
    cardLayout?: Record<string, unknown> | null
    caption?: string
  }, signal?: AbortSignal): Promise<{ created: boolean; state: 'published' | 'pending' | 'rejected'; recordUid?: string }> {
    return await new AppearanceThemeService(this.runtime).publishMarket(input, signal)
  }

  async unpublishAppearanceThemeMarket(recordUid: string, signal?: AbortSignal): Promise<{ ok: true }> {
    return await new AppearanceThemeService(this.runtime).unpublishMarket(recordUid, signal)
  }

  async listPublicMusicWorks(
    options: { sort?: import('./music-work-contract.js').MusicWorkPublicSort; query?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<import('./music-work-contract.js').MusicWorkListPage> {
    return await new MusicWorkService(this.runtime).listPublic(options, signal)
  }

  async listMyMusicWorks(
    options: { visibility?: '' | 'all' | 'public' | 'private'; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<import('./music-work-contract.js').MusicWorkListPage> {
    return await new MusicWorkService(this.runtime).listMine(options, signal)
  }

  async getMusicWorkDetail(
    workId: string,
    signal?: AbortSignal,
  ): Promise<import('./music-work-contract.js').MusicWorkDetailView> {
    return await new MusicWorkService(this.runtime).detail(workId, signal)
  }

  async publishMusicWork(
    input: import('./music-work-contract.js').MusicWorkPublishInput,
    signal?: AbortSignal,
    expectedAccountScope?: string,
  ): Promise<import('./music-work-contract.js').MusicWorkPublishResult> {
    return await new MusicWorkService(this.runtime).publish(input, signal, expectedAccountScope)
  }

  async unpublishMusicWork(
    workId: string,
    signal?: AbortSignal,
    expectedAccountScope?: string,
  ): Promise<import('./music-work-contract.js').MusicWorkDetailView | undefined> {
    return await new MusicWorkService(this.runtime).unpublish(workId, signal, expectedAccountScope)
  }

  async arkoModelCatalog(signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
    return await this.arko.arkoModelCatalog(signal)
  }

  async arkoProductGuide(
    query?: import('./arko-product-guide-contract.js').ArkmeProductGuideQuery,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return await this.arko.arkoProductGuide(query, signal)
  }

  async arkoActivateModel(routeKey: string, signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
    return await this.arko.arkoActivateModel(routeKey, signal)
  }

  async arkoLifecycle(refs: readonly string[] = [], signal?: AbortSignal) { return this.arko.arkoLifecycle(refs, signal) }
  async arkoChangeLifecycle(command: import('./arko-lifecycle-contract.js').ArkmeArkoLifecycleCommand, signal?: AbortSignal) { return this.arko.arkoChangeLifecycle(command, signal) }
  async arkoRecentlyDeleted(cursor?: string, signal?: AbortSignal) { return this.arko.arkoRecentlyDeleted(cursor, signal) }
  async arkoInteractions(query?: import('./arko-timeline-contract.js').ArkmeArkoInteractionQuery, signal?: AbortSignal) { return this.arkoTimeline.arkoInteractions(query, signal) }
  async arkoInteractionOpen(ref: string, signal?: AbortSignal) { return this.arkoTimeline.arkoInteractionOpen(ref, signal) }
  async arkoTimelineCache(scope: string, value?: import('./arko-timeline-contract.js').ArkmeArkoTimelineCache) { return this.arkoTimeline.arkoTimelineCache(scope, value) }
  async arkoMessages(query: ArkmeArkoHistoryQuery = {}, signal?: AbortSignal) {
    const { userId } = await this.runtime.requireSession()
    const page = await this.arko.arkoMessages(query, signal)
    if (!query.cursor && !query.role && query.startAtMillis === undefined && query.endAtMillis === undefined && query.direction !== 'asc' && query.lane !== 'session' && query.sessionId === undefined) {
      if ((await this.runtime.requireSession()).userId !== userId) throw new ArkmePluginError('arko-account-changed', '账号已切换，请重新读取', false, 409)
      const latest = page.items.find(item => item.text.trim() !== '' || item.contentBlocks?.length)
      if (latest) void this.directory.rememberSpecial({ arkoPreview: { text: latest.text.trim() || '[图片]', createdAtMillis: latest.createdAtMillis } }, userId).catch(() => undefined)
    }
    return page
  }
  async arkoSearch(query: ArkmeArkoSearchQuery, signal?: AbortSignal) { return this.arko.arkoSearch(query, signal) }
  async arkoContext(query: ArkmeArkoContextQuery, signal?: AbortSignal) { return this.arko.arkoContext(query, signal) }
  async arkoExport(signal?: AbortSignal, onProgress?: (progress: import('./arko-history-contract.js').ArkmeArkoExportProgress) => void) { return this.arko.arkoExport(signal, onProgress) }

  async arkoHistoryPage(
    limit = 50,
    offset = 0,
    signal?: AbortSignal,
    sessionId?: number,
  ): Promise<ArkmeArkoHistoryPage> {
    const { userId } = await this.runtime.requireSession()
    const page = await this.arko.arkoHistoryPage(limit, offset, signal, sessionId)
    if (offset === 0 && sessionId === undefined) {
      const latest = [...page.items].filter(item => item.text.trim() !== '' || item.contentBlocks?.length).sort((a, b) => b.createdAtMillis - a.createdAtMillis || b.messageId - a.messageId)[0]
      if (latest !== undefined) void this.directory.rememberSpecial({ arkoPreview: { text: latest.text.trim() || '[图片]', createdAtMillis: latest.createdAtMillis } }, userId).catch(() => undefined)
    }
    return page
  }

  async arkoAsk(
    text: string,
    options: {
      sessionId?: number
      clientTurnUid?: string
      waitMillis?: number
      modelRouteKey?: string
      replyToRunUid?: string
      replyToAssistantMsgId?: number
      imageFileRefs?: readonly string[]
      inputFileRef?: string
      expectedUserId?: number
      delegated?: {
        scope?: string
        name?: string
      }
      delegatedCreationSource?: import('./creation-context.js').DelegatedCreationSource
      companionScreenContext?: Record<string, unknown>
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeArkoAskResult> {
    // The run keeps the session it started with, so a reply that lands after an account
    // switch belongs to the account that asked: capture it before sending.
    const askingUserId = options.expectedUserId ?? (await this.runtime.requireSession().catch(() => undefined))?.userId
    const result = await this.arko.arkoAsk(text, options)
    // A rename made in conversation arrives on the run's final frame.
    if (result.profile !== undefined && askingUserId !== undefined) this.publishArkoProfile(askingUserId, result.profile)
    return result
  }

  async arkoPendingTurns(expectedUserId?:number) { return this.arko.arkoPendingTurns(expectedUserId) }
  async arkoPrepareTurn(turn:import('./arko-turn-contract.js').ArkmeArkoPendingTurn) { return this.arko.arkoPrepareTurn(turn) }
  async arkoAcknowledgeTurn(uid:string,expectedUserId?:number) { return this.arko.arkoAcknowledgeTurn(uid,expectedUserId) }

  async arkoRunStatus(sessionId: number, runUid: string, signal?: AbortSignal): Promise<ArkmeArkoRunStatus> {
    return await this.arko.arkoRunStatus(sessionId, runUid, signal)
  }

  async arkoCancel(
    sessionId: number,
    assistantMsgId: number,
    runUid: string,
    signal?: AbortSignal,
  ): Promise<ArkmeArkoCancelResult> {
    return await this.arko.arkoCancel(sessionId, assistantMsgId, runUid, signal)
  }

  private readonly memoryChangedListeners = new Set<(userId: number) => void>()

  onMemoryChanged(listener: (userId: number) => void): () => void {
    this.memoryChangedListeners.add(listener)
    return () => { this.memoryChangedListeners.delete(listener) }
  }

  async memorySearch(
    query: string,
    options: { topK?: number; layer?: string; scope?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMemorySearchResult> {
    return await this.memory.memorySearch(query, options)
  }

  async memoryWriteFacts(
    facts: readonly string[],
    options: { layer?: ArkmeMemoryLayer; sourceEventId?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMemoryWriteFactsResult> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.memory.memoryWriteFacts(facts, options)
    if (result.created > 0 || result.updated > 0) {
      for (const listener of this.memoryChangedListeners) listener(userId)
    }
    return result
  }

  async memoryDelete(memoryId: string, signal?: AbortSignal): Promise<ArkmeMemoryMutateResult> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.memory.memoryDelete(memoryId, signal)
    for (const listener of this.memoryChangedListeners) listener(userId)
    return result
  }

  async memoryCorrect(memoryId: string, reason: string, signal?: AbortSignal): Promise<ArkmeMemoryMutateResult> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.memory.memoryCorrect(memoryId, reason, signal)
    for (const listener of this.memoryChangedListeners) listener(userId)
    return result
  }

  async memorySummarySnapshot(signal?: AbortSignal): Promise<ArkmeMemorySummarySnapshot> {
    return await this.memory.memorySummarySnapshot(signal)
  }

  async memoryContext(options: Parameters<MemoryService['memoryContext']>[0]) {
    return await this.memory.memoryContext(options)
  }

  async aiVideoResolveSelection(recordingUid: string, utterances: readonly ArkmeRecordingMaterialUtterance[], signal?: AbortSignal): Promise<ArkmeAiVideoSegmentSelector[]> {
    return await this.aiVideo.aiVideoResolveSelection(recordingUid, utterances, signal)
  }

  async listAiLetters(options: { periodType?: number; cursorStartAt?: number; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeAiLetterPage> {
    return await this.aiLetter.listLetters(options)
  }

  async aiLetterUnread(signal?: AbortSignal): Promise<ArkmeAiLetterUnread> {
    return await this.aiLetter.unread(signal)
  }

  async markAiLettersRead(letterIds: readonly string[], signal?: AbortSignal): Promise<ArkmeAiLetterUnread> {
    return await this.aiLetter.markRead(letterIds, signal)
  }

  async aiVideoPreflight(
    sessionId: string,
    segments: readonly ArkmeAiVideoSegmentSelector[],
    signal?: AbortSignal,
  ): Promise<ArkmeAiVideoPreflightResult> {
    return await this.aiVideo.aiVideoPreflight(sessionId, segments, signal)
  }

  async aiVideoCreate(
    clientRequestId: string,
    sessionId: string,
    segments: readonly ArkmeAiVideoSegmentSelector[],
    preflightProof: string,
    signal?: AbortSignal,
  ): Promise<ArkmeAiVideoJob> {
    return await this.aiVideo.aiVideoCreate(clientRequestId, sessionId, segments, preflightProof, signal)
  }

  async aiVideoStatus(jobId: string, signal?: AbortSignal): Promise<ArkmeAiVideoJob> {
    return await this.aiVideo.aiVideoStatus(jobId, signal)
  }

  async aiVideoList(options: {
    limit: number
    cursor?: string
    statuses?: readonly ArkmeAiVideoJobStatus[]
    signal?: AbortSignal
  }): Promise<ArkmeAiVideoListResult> {
    return await this.aiVideo.aiVideoList(options)
  }

  async queryFileAssets(fileAssetUids: readonly string[], signal?: AbortSignal): Promise<ArkmeFileAssetDisplayItem[]> {
    return await this.media.queryFileAssets(fileAssetUids, signal)
  }

  async textAiVideoPreflight(
    title: string,
    texts: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeAiVideoPreflightResult> {
    return await this.aiVideo.textAiVideoPreflight(title, texts, signal)
  }

  async textAiVideoCreate(
    clientRequestId: string,
    title: string,
    texts: readonly string[],
    preflightProof: string,
    signal?: AbortSignal,
  ): Promise<ArkmeAiVideoJob> {
    return await this.aiVideo.textAiVideoCreate(clientRequestId, title, texts, preflightProof, signal)
  }

  async checkArkmeIdAvailability(name: string): Promise<ArkmeIdAvailabilitySnapshot> {
    return await this.profile.checkArkmeIdAvailability(name)
  }

  async setArkmeIdOnce(name: string): Promise<ArkmeIdMutationResult> {
    return await this.profile.setArkmeIdOnce(name)
  }

  async createTopic(
    titleInput: string,
    parentSourceRef?: string,
    options: { contextSourceRef?: string; signal?: AbortSignal; expectedAccountScope?: string } = {},
  ): Promise<ArkmeTopicCreateResult> {
    return await this.source.createTopic(titleInput, parentSourceRef, options)
  }

  async renameTopic(sourceRef: string, title: string): Promise<ArkmeTopicRenameResult> {
    return await this.source.renameTopic(sourceRef, title)
  }

  offlineContext(input: OfflineContextRequest,signal?:AbortSignal) { return this.offlineContexts.offlineContext(input,signal) }
  recordingAnalysis(input: import('./recording-analysis-contract.js').RecordingAnalysisInput, signal?: AbortSignal) { return this.recording.recordingAnalysis(input, signal) }
  recordingFavorites<T extends RecordingFavoriteRequest>(input: T, signal?: AbortSignal): Promise<RecordingFavoriteResult<T>> { return this.recordingFavoriteService.request(input, signal) }
  recordingWorkflow(input: Record<string, unknown>, signal?: AbortSignal) { return this.recordingWorkflowService.request(input, signal) }

  listOfficialNotifications(cursor?: string, signal?: AbortSignal) { return this.officialNotifications.list(cursor, signal) }
  officialNotificationSummary(signal?: AbortSignal) { return this.officialNotifications.summary(signal) }
  officialNotificationDetail(id: string, signal?: AbortSignal) { return this.officialNotifications.detail(id, signal) }
  readOfficialNotifications(input: ArkmeOfficialNotificationRead, signal?: AbortSignal) { return this.officialNotifications.read(input, signal) }

  listMiniAppNotifications(options?: { extensionId?: string; limit?: number; cursor?: string }, signal?: AbortSignal) {
    return this.miniAppNotifications.list(options, signal)
  }
  miniAppNotificationSummary(signal?: AbortSignal) {
    return this.miniAppNotifications.summary(signal)
  }
  markMiniAppNotificationsRead(input: ArkmeMiniAppNotificationReadInput, signal?: AbortSignal) {
    return this.miniAppNotifications.markRead(input, signal)
  }
  listMiniAppNotificationRules(input: { extensionId: string; installationId?: string }, signal?: AbortSignal) {
    return this.miniAppNotifications.listRules(input, signal)
  }
  toggleMiniAppNotificationRule(input: ArkmeMiniAppNotificationRuleToggleInput, signal?: AbortSignal) {
    return this.miniAppNotifications.toggleRule(input, signal)
  }
  deleteMiniAppNotificationRule(input: ArkmeMiniAppNotificationRuleDeleteInput, signal?: AbortSignal) {
    return this.miniAppNotifications.deleteRule(input, signal)
  }

  prepareDocsOpen(input: ArkmeDocsOpenInput = {}, options: { handoffOrigin?: string } = {}): Promise<ArkmeDocsOpenResult> {
    return this.docs.prepareOpenUrl(input, options)
  }
  completeDocsSsoHandoff(params: { nonce: string; state: string; returnTo?: string; signal?: AbortSignal }): Promise<{ redirectUrl: string }> {
    return this.docs.completeSsoHandoff(params)
  }
  previewDocsLink(url: string, signal?: AbortSignal): Promise<ArkmeDocsLinkPreview | null> {
    return this.docs.previewLink(url, signal)
  }
  docsNotificationSummary(signal?: AbortSignal, accountKey?: string): Promise<ArkmeDocsNotificationSummary> {
    return this.docs.notificationSummary(signal, accountKey)
  }
  listDocsNotifications(input: { unreadOnly?: boolean; limit?: number; accountKey?: string } = {}, signal?: AbortSignal): Promise<ArkmeDocsNotificationPage> {
    return this.docs.listNotifications(input, signal)
  }
  markDocsNotificationsRead(input: { notificationIds?: readonly string[]; threadId?: string; markAll?: boolean; accountKey?: string } = {}, signal?: AbortSignal): Promise<{ updatedCount: number }> {
    return this.docs.markNotificationsRead(input, signal)
  }

  async listArchives(cursor?: string, signal?: AbortSignal): Promise<ArkmeArchivePage> {
    return this.archives.list(cursor, signal)
  }
  async getArchiveStates(sourceRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeArchiveState[]> {
    return this.archives.states(sourceRefs, signal)
  }
  async setArchiveState(input: ArkmeArchiveSetInput, signal?: AbortSignal): Promise<ArkmeArchiveSetResult> {
    const result = await this.archives.set(input, signal)
    if (result.stateChanged) await this.realtime.invalidateTopicDirectoryProjection()
    return result
  }

  async archiveRecord(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<ArkmeRecordArchiveResult> {
    const result = await this.archives.archiveRecord(sourceRef, messageActionRef, signal)
    if (!result.alreadyArchived) {
      await this.realtime.invalidateRecordProjection({ recordUids: [result.state.recordUid] })
    }
    return result
  }

  async unarchiveRecord(sourceRef: string, messageActionRef: string, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeRecordArchiveState> {
    const result = await this.archives.unarchiveRecord(sourceRef, messageActionRef, expectedRevision, signal)
    await this.realtime.invalidateRecordProjection({ recordUids: [result.recordUid] })
    return result
  }

  async listArchivedRecordTopics(signal?: AbortSignal): Promise<ArkmeArchivedRecordTopic[]> {
    return this.archives.listArchivedRecordTopics(signal)
  }

  async listArchivedTopicRecords(
    sourceRef: string,
    options: { cursor?: ArkmeTimelineCursor; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArchivedRecordPage> {
    return this.archives.listArchivedTopicRecords(sourceRef, options)
  }

  async listArchivedRecordUids(signal?: AbortSignal): Promise<string[]> {
    return this.archives.listArchivedRecordUids(signal)
  }

  async hiddenTopicSource(sourceRef: string, signal?: AbortSignal): Promise<ArkmeSourceItem | null> {
    return await this.source.hiddenTopicSource(sourceRef, signal)
  }

  async topicHomeVisibility(sourceRef: string, showInHome?: boolean, signal?: AbortSignal): Promise<{ showInHome: boolean }> {
    const result = await this.source.topicHomeVisibility(sourceRef, showInHome, signal)
    if (showInHome !== undefined) await this.realtime.invalidateRecordProjection()
    return result
  }

  async dissolveTopic(
    sourceRef: string,
    parentSourceRef: string | undefined,
    childSourceRefs: readonly string[],
    requestId?: string,
    expectedRecordCount?: number,
  ): Promise<ArkmeTopicDissolveResult> {
    return await this.source.dissolveTopic(sourceRef, parentSourceRef, childSourceRefs, requestId, expectedRecordCount)
  }

  async topicDissolveStatus(requestId: string): Promise<ArkmeTopicDissolveTask | undefined> {
    return await this.source.topicDissolveStatus(requestId)
  }

  async activeTopicDissolve(): Promise<ArkmeTopicDissolveTask | undefined> {
    return await this.source.activeTopicDissolve()
  }

  async moveTopicHierarchy(
    sourceRef: string,
    currentParentSourceRef?: string,
    nextParentSourceRef?: string,
    insertBeforeSourceRef?: string,
  ): Promise<ArkmeTopicHierarchyMoveResult> {
    return await this.source.moveTopicHierarchy(sourceRef, currentParentSourceRef, nextParentSourceRef, insertBeforeSourceRef)
  }

  async listTopicCandidates(keyword: string, cursor?: string, signal?: AbortSignal): Promise<Pick<ArkmeSourceList, 'items' | 'hasMore' | 'nextCursor'>> {
    return await this.source.listTopicCandidates(keyword, cursor, signal)
  }

  async selfTarget(signal?: AbortSignal): Promise<ArkmeSourceItem> {
    return await this.source.selfTarget(signal)
  }

  async listSources(
    directory: ArkmeSourceDirectory,
    options: { limit?: number; cursor?: string; signal?: AbortSignal; refresh?: boolean; localFirst?: boolean; cacheOnly?: boolean } = {},
  ): Promise<ArkmeSourceList> {
    if (options.localFirst === true) {
      if (directory !== "root") throw new ArkmePluginError("source-directory-invalid", "本地目录仅支持会话列表", false)
      if (options.cacheOnly === true) {
        return (await this.directory.readCachedOnly(options.signal)) ?? { directory: 'root', items: [], hasMore: false }
      }
      return await this.directory.read(options.refresh === true, options.signal)
    }
    const { userId } = await this.runtime.requireSession()
    this.lastAuthenticatedUserId = userId
    if (directory === 'send_to_self') {
      const isFirstPage = (options.cursor?.trim() ?? '') === ''
      const effectiveLimit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
      const maxAttempts = isFirstPage ? 4 : 1
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        options.signal?.throwIfAborted()
        const meta: import('./services/source-service.js').ArkmeSourceListInternalMeta = {}
        const epochBefore = this.privacy?.currentEpoch?.(userId)
        const sidebarGenBefore = this.selfSidebarHydrationGeneration(userId)
        const effectiveOptions = attempt > 0 ? { ...options, refresh: true } : options
        let page: ArkmeSourceList
        try {
          page = await this.source.listSources(
            directory,
            this.source instanceof SourceService
              ? { ...effectiveOptions, internalMeta: meta }
              : effectiveOptions,
          )
        } catch (error) {
          const isAbort = options.signal?.aborted === true
            || (error instanceof DOMException && error.name === 'AbortError')
            || (error instanceof Error && error.name === 'AbortError')
          if (isAbort) throw error
          const prevAuthority = this.sendToSelfAuthority?.get(userId)
          const currentEpochAfterError = this.privacy?.currentEpoch?.(userId)
          const privacyEpochChanged = currentEpochAfterError !== undefined
            && ((prevAuthority !== undefined && prevAuthority.epoch !== currentEpochAfterError)
              || (epochBefore !== undefined && epochBefore !== currentEpochAfterError))
          const locksUnavailableAfterError = currentEpochAfterError !== undefined
            && this.isSelfPrivacySnapshotUnavailable(userId)
          if (privacyEpochChanged || locksUnavailableAfterError) {
            this.handleSelfPrivacyChange(userId)
            if (privacyEpochChanged) {
              throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409, { cause: error })
            }
          }
          throw error
        }
        const pageEpoch = meta.selfPrivacyEpoch ?? epochBefore
        const currentEpoch = this.privacy?.currentEpoch?.(userId)
        if (pageEpoch !== undefined && currentEpoch !== undefined && pageEpoch !== currentEpoch) {
          options.signal?.throwIfAborted()
          if (attempt + 1 < maxAttempts) continue
          this.handleSelfPrivacyChange(userId)
          throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
        }
        const currentDirEpoch = this.source instanceof SourceService
          ? this.source.currentSelfDirectoryEpoch(userId)
          : undefined
        const pageDirEpoch = meta.selfDirectoryEpoch ?? currentDirEpoch
        const directoryStale = meta.staleInvalidated === true
          || (pageDirEpoch !== undefined && currentDirEpoch !== undefined && pageDirEpoch !== currentDirEpoch)
        const isTruncatedPage = page.hasMore === true
        const isSmallSubPage = isTruncatedPage && effectiveLimit < 100
        if (directoryStale) {
          if (isFirstPage) {
            options.signal?.throwIfAborted()
            if (attempt + 1 < maxAttempts) continue
            throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
          }
          throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
        }
        if (isFirstPage && !isSmallSubPage && sidebarGenBefore !== this.selfSidebarHydrationGeneration(userId)) {
          options.signal?.throwIfAborted()
          if (attempt + 1 < maxAttempts) continue
          throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
        }
        const sendToSelf = isFirstPage ? page.items.find(item => item.kind === 'send_to_self') : undefined
        const locksValid = pageEpoch === undefined || this.hasFreshSelfPrivacySnapshot(userId)
        if (locksValid) {
          this.selfPrivacyUnverified?.delete(userId)
          this.lastSelfPrivacyHardInvalidationEpoch?.delete(userId)
        }
        if (sendToSelf !== undefined && locksValid) {
          const authority = this.sendToSelfAuthority?.get(userId)
          const timelineAuthoritative = authority?.source === 'timeline'
            && authority.epoch === pageEpoch
            && authority.directoryEpoch === pageDirEpoch
          if (timelineAuthoritative) {
            let alignedSendToSelf: ArkmeSourceItem | undefined
            const alignedPage: ArkmeSourceList = {
              ...page,
              ...(pageEpoch === undefined ? {} : { selfPrivacyEpoch: pageEpoch }),
              items: page.items.map(item => {
                if (item.kind !== 'send_to_self') return item
                const aligned: ArkmeSourceItem = {
                  ...item,
                  activeAtMillis: authority.activeAtMillis,
                }
                if (authority.latestPreview === undefined) delete aligned.latestPreview
                else aligned.latestPreview = authority.latestPreview
                alignedSendToSelf = aligned
                return aligned
              }),
            }
            const persistedSendToSelf = this.directory?.currentSendToSelf?.(userId)
            const persistedPreview = persistedSendToSelf?.latestPreview?.trim() || undefined
            const authorityPreview = authority.latestPreview?.trim() || undefined
            if (alignedSendToSelf !== undefined
              && (persistedSendToSelf === undefined
                || persistedSendToSelf.activeAtMillis !== authority.activeAtMillis
                || persistedPreview !== authorityPreview)) {
              const writeSeq = this.bumpSendToSelfWriteSeq(userId)
              void this.directory?.rememberSpecial?.(
                { sendToSelf: alignedSendToSelf, ...(pageEpoch === undefined ? {} : { sendToSelfPrivacyEpoch: pageEpoch }) },
                userId,
                () => (pageEpoch === undefined
                  || (this.privacy?.currentEpoch?.(userId) === pageEpoch
                    && this.hasFreshSelfPrivacySnapshot(userId)))
                  && (pageDirEpoch === undefined || !(this.source instanceof SourceService)
                    || this.source.currentSelfDirectoryEpoch(userId) === pageDirEpoch)
                  && sidebarGenBefore === this.selfSidebarHydrationGeneration(userId)
                  && this.sendToSelfWriteSeq(userId) === writeSeq,
              )?.catch?.(() => undefined)
            }
            return alignedPage
          }
          if (!isSmallSubPage) {
            const writeSeq = this.bumpSendToSelfWriteSeq(userId)
            ;(this.sendToSelfAuthority ??= new Map()).set(userId, {
              epoch: pageEpoch,
              directoryEpoch: pageDirEpoch,
              source: 'directory',
              activeAtMillis: sendToSelf.activeAtMillis,
              latestPreview: sendToSelf.latestPreview,
            })
            void this.directory.rememberSpecial(
              { sendToSelf, ...(pageEpoch === undefined ? {} : { sendToSelfPrivacyEpoch: pageEpoch }) },
              userId,
              () => (pageEpoch === undefined
                || (this.privacy?.currentEpoch?.(userId) === pageEpoch
                  && this.hasFreshSelfPrivacySnapshot(userId)))
                && (pageDirEpoch === undefined || !(this.source instanceof SourceService)
                  || this.source.currentSelfDirectoryEpoch(userId) === pageDirEpoch)
                && sidebarGenBefore === this.selfSidebarHydrationGeneration(userId)
                && this.sendToSelfWriteSeq(userId) === writeSeq,
            ).catch(() => undefined)
          }
        }
        return locksValid && pageEpoch !== undefined ? { ...page, selfPrivacyEpoch: pageEpoch } : page
      }
      throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
    }
    return await this.source.listSources(directory, options)
  }

  async setChatDirectoryPin(sourceRef: string, pinned: boolean, signal?: AbortSignal): Promise<ArkmeSourceDirectoryPinResult> { const { userId } = await this.runtime.requireSession(); const result = await this.source.setChatDirectoryPin(sourceRef, pinned, signal); await this.directory.confirmPin(sourceRef, result.pinned, result.policyUpdatedAtMillis, userId).catch(() => undefined); return result }
  async setBotDirectoryPin(botRef: string, pinned: boolean): Promise<void> { await this.directory.pinBot(botRef, pinned) }

  async conversationDirectoryVisibilitySnapshot(sourceRefs: readonly string[], botRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeConversationDirectoryVisibility> { return await this.conversationDirectoryVisibility.query(sourceRefs, botRefs, signal) }
  async setConversationDirectoryVisibility(entryKind: 'source' | 'bot', entryRef: string, hidden: boolean, signal?: AbortSignal): Promise<void> {
    const { userId } = await this.runtime.requireSession()
    await this.conversationDirectoryVisibility.setVisibility(entryKind, entryRef, hidden, signal)
    await this.directory.confirmVisibility(entryKind, entryRef, hidden, userId).catch(async () => {
      // Accepted writes stay successful; recover only if the targeted projection failed.
      if (entryKind === 'source' && hidden) {
        await this.realtime.invalidateConversationListPreferenceForCurrentSession(userId).catch(() => undefined)
      }
    })
  }

  async dshBetaCommunityEntryState(signal?: AbortSignal): Promise<ArkmeDSHBetaCommunityEntryState> {
    return await this.community.dshBetaCommunityEntryState(signal)
  }

  /** Model Tool adapter; Chat owns interaction permissions and unread semantics. */
  async privateInteractionSummary(sourceRef: string, options: Pick<import('./types.js').ArkmePrivateInteractionQueryOptions, 'expectedVersion' | 'signal' | 'background'> = {}) {
    return await this.interwoven.privateInteractionSummary(sourceRef, options)
  }
  async queryPrivateInteractions(options: import('./types.js').ArkmePrivateInteractionQueryOptions = {}) {
    return await this.interwoven.queryPrivateInteractions(options)
  }
  /** @internal Built-in conversation directory; never creates a private chat. */
  async privateInteractionDirectory(options: Pick<import('./types.js').ArkmePrivateInteractionQueryOptions, 'limit' | 'cursor' | 'expectedVersion' | 'signal' | 'background'> = {}) {
    const { userId } = await this.runtime.requireSession()
    const page = await this.interwoven.privateInteractionDirectory(options)
    const visibility = await this.conversationDirectoryVisibility.query(page.items.map(item => item.sourceRef), [], options.signal)
    if ((await this.runtime.requireSession()).userId !== userId) throw new ArkmePluginError('interaction-account-changed', '账号已切换，请重新查询互动', true)
    const visible = new Set(visibility.items.filter(item => !item.hidden).map(item => item.entryRef))
    return { ...page, items: page.items.filter(item => visible.has(item.sourceRef)) }
  }

  /** @internal Built-in loopback UI only; excluded from the published Provider declaration. */
  async interwovenMoments(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeInterwovenBootstrap> {
    return await this.interwoven.interwovenMoments(sourceRef, signal)
  }

  /** @internal Built-in loopback UI only; excluded from the published Provider declaration. */
  async interwovenMomentDetail(sourceRef: string, momentRef: string, signal?: AbortSignal): Promise<ArkmeInterwovenDetail> { return await this.interwoven.interwovenMomentDetail(sourceRef, momentRef, signal) }

  async interwovenReadReceipts(sourceRef: string, momentRefs: readonly string[], signal?: AbortSignal) {
    return await this.interwoven.interwovenReadReceipts(sourceRef, momentRefs, signal)
  }

  async recordEditHistoryPage(sourceRef: string, messageActionRef: string, cursorVersion = 0, signal?: AbortSignal): Promise<ArkmeRecordEditHistoryPage> {
    return await this.recordEditHistory.page(await this.chat.recordEditHistoryTarget(sourceRef, messageActionRef), cursorVersion, signal)
  }

  async recordRevisionSnapshot(sourceRef: string, messageActionRef: string, revisionUid: string, signal?: AbortSignal) {
    const target = await this.chat.recordEditHistoryTarget(sourceRef, messageActionRef)
    const { snapshot } = await this.recordEditHistory.revision(target, revisionUid, signal)
    return await this.chat.projectRecordRevisionSnapshot(snapshot, target, signal)
  }

  async relatedQuickNotesFromMessage(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<ArkmeRelatedQuickNoteList> { return await this.relatedQuickNote.list(await this.chat.relatedQuickNoteLocator(sourceRef, messageActionRef), signal) }
  async relatedQuickNotesFromMoment(sourceRef: string, momentRef: string, signal?: AbortSignal): Promise<ArkmeRelatedQuickNoteList> { return await this.relatedQuickNote.list(await this.interwoven.relatedQuickNoteLocator(sourceRef, momentRef, signal), signal) }
  async relatedQuickNoteDetail(sourceRef: string, relatedRef: string, signal?: AbortSignal): Promise<ArkmeRelatedQuickNoteDetail> { return await this.relatedQuickNote.detail(sourceRef, relatedRef, signal) }

  async joinDSHBetaCommunity(signal?: AbortSignal): Promise<ArkmeDSHBetaCommunityJoinResult> {
    return await this.community.joinDSHBetaCommunity(signal)
  }

  async inspectGroupAiPolish(
    sourceRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishSnapshot> {
    return await this.aiPolish.inspectGroupAiPolish(sourceRef, options)
  }

  async inspectGroupAiPolishByName(
    groupName: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishSnapshot> {
    return await this.aiPolish.inspectGroupAiPolishByName(groupName, options)
  }

  async readGroupAiPolishNotices(
    sourceRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishNotice[]> {
    return await this.aiPolish.readGroupAiPolishNotices(sourceRef, options)
  }

  async generateGroupAiPolishRuleForSource(
    sourceRef: string,
    requirement: string,
    options: { signal?: AbortSignal; threadMessages?: readonly ArkmeGroupAiPolishThreadMessage[]; targetRuleRef?: string } = {},
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    return await this.aiPolish.generateGroupAiPolishRuleForSource(sourceRef, requirement, options)
  }

  async generateGroupAiPolishRule(
    groupName: string,
    requirement: string,
    options: { signal?: AbortSignal; threadMessages?: readonly ArkmeGroupAiPolishThreadMessage[]; targetRuleRef?: string } = {},
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    return await this.aiPolish.generateGroupAiPolishRule(groupName, requirement, options)
  }

  prepareEnableGroupAiPolish(groupName: string, ruleName = '', options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupAiPolishRuleCandidate> {
    return this.aiPolish.prepareEnableGroupAiPolish(groupName, ruleName, options)
  }

  prepareEnableGroupAiPolishRuleForSource(sourceRef: string, ruleRef: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupAiPolishRuleCandidate> {
    return this.aiPolish.prepareEnableGroupAiPolishRuleForSource(sourceRef, ruleRef, options)
  }

  async confirmEnableGroupAiPolish(
    confirmationRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishMutationResult> {
    return await this.aiPolish.confirmEnableGroupAiPolish(confirmationRef, options)
  }

  async prepareDisableGroupAiPolishForSource(
    sourceRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    return await this.aiPolish.prepareDisableGroupAiPolishForSource(sourceRef, options)
  }

  async prepareDisableGroupAiPolish(
    groupName: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    return await this.aiPolish.prepareDisableGroupAiPolish(groupName, options)
  }

  async confirmDisableGroupAiPolish(
    confirmationRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishMutationResult> {
    return await this.aiPolish.confirmDisableGroupAiPolish(confirmationRef, options)
  }

  async listGroupAiPolishModels(
    sourceRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishModelsResult> {
    return await this.aiPolish.listGroupAiPolishModels(sourceRef, options)
  }

  async updateGroupAiPolishOwnerOptions(
    sourceRef: string,
    patch: { allowMemberManage?: boolean; modelRoute?: string },
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishSnapshot> {
    return await this.aiPolish.updateGroupAiPolishOwnerOptions(sourceRef, patch, options)
  }

  async deleteGroupAiPolishRule(
    sourceRef: string,
    ruleRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishSnapshot> {
    return await this.aiPolish.deleteGroupAiPolishRule(sourceRef, ruleRef, options)
  }

  async previewGroupAiPolishText(
    sourceRef: string,
    input: { sampleText: string; ruleRef?: string; ruleText?: string; modelRoute?: string },
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishPreviewResult> {
    return await this.aiPolish.previewGroupAiPolishText(sourceRef, input, options)
  }

  async listCommonGroups(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}) { return await this.commonGroups.list(sourceRef, options) }
  async syncCommonGroups(sourceRef: string, signal?: AbortSignal) { return await this.commonGroups.sync(sourceRef, signal) }

  async listGroupMembers(
    sourceRef: string,
    options: { activeOnly?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberList> {
    return await this.group.listGroupMembers(sourceRef, options)
  }

  async cachedSourceMembers(sourceRef: string, signal?: AbortSignal) { return await this.chat.cachedSourceMembers(sourceRef, signal) }
  async pageSourceMembers(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}) {
    return await this.chat.pageSourceMembers(sourceRef, options)
  }
  async sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}) {
    return await this.chat.sourceMembersPresentation(sourceRef, memberRefs, options)
  }
  async sourceMembersPresence(sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}) {
    return await this.chat.sourceMembersPresence(sourceRef, memberRefs, options)
  }

  async listSourceMembers(
    sourceRef: string,
    options: { activeOnly?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeConversationMemberList> {
    return await this.chat.listSourceMembers(sourceRef, options)
  }

  async personRecordsPage(sourceRef: string, memberRef: string, options: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal } = {}) {
    return this.chat.personRecordsPage(sourceRef, memberRef, options)
  }
  async personRecordSources(sourceRef: string, memberRef: string, cursor?: string, signal?: AbortSignal) {
    return this.chat.personRecordSources(sourceRef, memberRef, cursor, signal)
  }
  async personRecordsCapabilities(sourceRef: string, memberRef: string, signal?: AbortSignal) {
    return this.chat.personRecordsCapabilities(sourceRef, memberRef, signal)
  }
  async sourceMemberRecords(
    sourceRef: string,
    memberRef: string,
    mode: ArkmeConversationMemberRecordMode,
    options: { limit?: number; beforeSequence?: number; basicPresentation?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeConversationMemberRecordPage> {
    return await this.chat.sourceMemberRecords(sourceRef, memberRef, mode, options)
  }

  async listGroupMemberCandidates(
    sourceRef: string,
    options: { query?: string; limit?: number; groupSourceRefs?: readonly string[]; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberCandidateList> {
    return await this.group.listGroupMemberCandidates(sourceRef, options)
  }

  async groupInvitePreview(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupInvitePreview> {
    return await this.group.groupInvitePreview(sourceRef, signal)
  }

  async addGroupMembers(
    sourceRef: string,
    candidateRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeGroupMemberAddResult> {
    return await this.group.addGroupMembers(sourceRef, candidateRefs, signal)
  }

  async createGroup(
    title: string,
    clientMutationId: string,
    options: { signal?: AbortSignal; isPublic?: boolean; introduction?: string; accountScope?: string; ownerTeamRef?: string; internalTeamRef?: string } = {},
  ): Promise<ArkmeSourceItem> {
    return await this.group.createGroup(title, clientMutationId, options)
  }

  async listInternalGroupCandidates(sourceRef: string, signal?: AbortSignal, options?: { accountScope?: string }): Promise<import('./team-group-contract.js').InternalGroupConvertCandidatesResult> {
    return await this.group.listInternalGroupCandidates(sourceRef, signal, options)
  }

  async bindInternalGroup(sourceRef: string, teamId: string, signal?: AbortSignal, options?: { accountScope?: string }): Promise<import('./team-group-contract.js').InternalGroupConvertResult> {
    return await this.group.bindInternalGroup(sourceRef, teamId, signal, options)
  }

  async unbindInternalGroup(sourceRef: string, signal?: AbortSignal, options?: { accountScope?: string }): Promise<import('./team-group-contract.js').InternalGroupConvertResult> {
    return await this.group.unbindInternalGroup(sourceRef, signal, options)
  }

  async transferGroupOwner(
    sourceRef: string,
    input: import('./team-group-contract.js').GroupOwnerTransferInput,
    signal?: AbortSignal,
  ): Promise<import('./team-group-contract.js').GroupOwnerTransferResult> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.group.transferGroupOwner(sourceRef, input, signal)
    if (input.targetOwnerKind === 'team' && input.keepPersonalMember === false) {
      await this.directory.forgetSource(sourceRef, userId).catch(() => undefined)
    }
    return result
  }

  async setTeamMemberRole(
    userRef: string,
    role: 'admin' | 'member',
    signal?: AbortSignal,
  ): Promise<{ status: 'ok' }> {
    await this.teamApp.execute('team.app.member.set-role', { userRef, role }, signal)
    return { status: 'ok' }
  }

  async setMyTeamNickname(
    teamRef: string,
    nickname: string,
    signal?: AbortSignal,
  ): Promise<import('./team-app-contract.js').TeamMemberNicknameUpdateResult> {
    return await this.executeTeamApp('team.app.member.self-nickname.set', { teamRef, nickname }, signal) as import('./team-app-contract.js').TeamMemberNicknameUpdateResult
  }

  async getTeamProfileByRef(
    teamRef: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; jotmoId: string }> {
    const profile = await this.executeTeamApp('team.app.profile.get', { teamRef }, signal) as import('./team-profile-contract.js').ArkmeTeamProfile
    return { name: profile.name, jotmoId: profile.jotmoId }
  }

  async getTeamExternalInvite(
    teamRef: string,
    signal?: AbortSignal,
  ): Promise<import('./team-app-contract.js').TeamExternalInviteResponse> {
    return await this.executeTeamApp('team.app.invite.get', { teamRef }, signal) as import('./team-app-contract.js').TeamExternalInviteResponse
  }

  async manageTeamExternalInvite(
    input: {
      teamRef: string
      action: 'create' | 'rotate' | 'enable' | 'disable' | 'update'
      maxUses?: number
      expiresDays?: number
    },
    signal?: AbortSignal,
  ): Promise<import('./team-app-contract.js').TeamExternalInviteResponse> {
    return await this.executeTeamApp('team.app.invite.manage', input, signal) as import('./team-app-contract.js').TeamExternalInviteResponse
  }

  async getTeamHardwareAccessStatus(
    teamRef: string,
    signal?: AbortSignal,
  ): Promise<import('./team-app-contract.js').TeamHardwareSelfStatusResult> {
    return await this.executeTeamApp('team.app.hardware.self-status', { teamRef }, signal) as import('./team-app-contract.js').TeamHardwareSelfStatusResult
  }

  async openTeamHardwareDoor(
    input: {
      teamRef: string
      deviceId: string
      idempotencyKey: string
      expectedCapabilitiesVersion: string
      doorNo?: number
      timeoutMs?: number
    },
    signal?: AbortSignal,
  ): Promise<{ job: import('./team-app-contract.js').TeamHardwareJobView }> {
    return await this.executeTeamApp('team.app.hardware.door-open', input, signal) as { job: import('./team-app-contract.js').TeamHardwareJobView }
  }

  async getTeamHardwareDoorJob(
    teamRef: string,
    jobId: string,
    signal?: AbortSignal,
  ): Promise<{ job: import('./team-app-contract.js').TeamHardwareJobView }> {
    return await this.executeTeamApp('team.app.hardware.door-job', { teamRef, jobId }, signal) as { job: import('./team-app-contract.js').TeamHardwareJobView }
  }

  async setTeamHardwareDoorPolicy(
    input: {
      teamRef: string
      deviceId: string
      expectedBindingEpoch: number
      expectedCapabilitiesVersion: string
      policy: import('./team-app-contract.js').TeamHardwareDoorOpenPolicy
      allowedUserIds?: number[]
    },
    signal?: AbortSignal,
  ): Promise<{ deviceId: string; doorOpenPolicy: string; doorOpenAllowedUserIds?: number[] }> {
    return await this.executeTeamApp('team.app.hardware.door-policy', input, signal) as { deviceId: string; doorOpenPolicy: string; doorOpenAllowedUserIds?: number[] }
  }

  async queryPublicGroups(input: PublicGroupQuery, signal?: AbortSignal) { return await this.publicSocial.queryGroups(input, signal) }
  async readPublicGroup(uid: string, scope: string, signal?: AbortSignal) { return await this.publicSocial.readGroup(uid, scope, signal) }
  async queryPublicPeople(input: PublicPeopleQuery, signal?: AbortSignal) { return await this.publicSocial.queryPeople(input, signal) }
  async readPublicPerson(userId: number | undefined, scope: string, signal?: AbortSignal) { return await this.publicSocial.readPerson(userId, scope, signal) }
  async setPublicPerson(scope: string, listed: boolean, introduction: string, signal?: AbortSignal) { return await this.publicSocial.setPerson(scope, listed, introduction, signal) }
  async joinPublicGroup(uid: string, requestUid: string, scope: string, signal?: AbortSignal, options?: { joinAsTeamRef?: string; inviteNote?: string }) { return await this.publicSocial.joinGroup(uid, requestUid, scope, signal, options) }
  async openPublicGroup(uid: string, scope: string, signal?: AbortSignal) { return await this.publicSocial.openGroup(uid, scope, signal) }
  async privateGroupContext(input: PrivateGroupRequest, signal?: AbortSignal) { return await this.privateGroupCreate.readContext(input, signal) }
  async identityPersonProfile(scope: string, target: IdentityShareTarget, signal?: AbortSignal): Promise<import('./identity-share-contract.js').IdentityPersonProfile>
  async identityPersonProfile(scope: string, target: IdentityShareTarget, signal: AbortSignal | undefined, includeAccountName: boolean): Promise<import('./identity-share-contract.js').IdentityPersonProfile>
  async identityPersonProfile(scope: string, target: IdentityShareTarget, signal: AbortSignal | undefined, options: import('./identity-share-contract.js').PersonProfileReadOptions): Promise<import('./identity-share-contract.js').IdentityPersonProfile | null>
  async identityPersonProfile(scope: string, target: IdentityShareTarget, signal?: AbortSignal, options?: boolean | import('./identity-share-contract.js').PersonProfileReadOptions) {
    if (typeof options === 'boolean') return await this.identityShare.person(scope, target, signal, options)
    return options === undefined ? await this.identityShare.person(scope, target, signal) : await this.identityShare.person(scope, target, signal, options)
  }
  async identityShareLink(scope: string, target: IdentityShareTarget, signal?: AbortSignal) { return await this.identityShare.link(scope, target, signal) }
  async identityShareRead(scope: string, url: string, signal?: AbortSignal) { return await this.identityShare.read(scope, url, signal) }
  async identityShareOpen(scope: string, url: string, expectedUserId?: number, signal?: AbortSignal) { return await this.identityShare.open(scope, url, expectedUserId, signal) }
  async identityShareJoin(scope: string, url: string, signal?: AbortSignal) { return await this.identityShare.join(scope, url, signal) }
  async privateGroupPeople(input: PrivateGroupRequest & { cursor?: string }, signal?: AbortSignal) { return await this.privateGroupCreate.people(input, signal) }
  async privateGroupMatches(input: PrivateGroupSelection, signal?: AbortSignal) { return await this.privateGroupCreate.matches(input, signal) }
  async createGroupFromPrivate(input: PrivateGroupCreateInput, signal?: AbortSignal) { return await this.privateGroupCreate.create(input, signal) }
  async openPublicPerson(userId: number, scope: string, signal?: AbortSignal) { return await this.publicSocial.openPerson(userId, scope, signal) }
  async publicGroupSettings(sourceRef: string, scope: string, signal?: AbortSignal) { return await this.publicSocial.groupSettings(sourceRef, scope, signal) }
  async setPublicGroup(sourceRef: string, scope: string, isPublic: boolean, introduction: string, signal?: AbortSignal) { return await this.publicSocial.setGroup(sourceRef, scope, isPublic, introduction, signal) }
  async setPublicGroupShowcase(sourceRef: string, scope: string, isShown: boolean, signal?: AbortSignal) { return await this.publicSocial.setShowcase(sourceRef, scope, isShown, signal) }

  async publicGroupJoinRequests(sourceRef: string, scope: string, cursor?: string, signal?: AbortSignal) { return await this.publicSocial.requests(sourceRef, scope, cursor, signal) }
  async resolvePublicGroupJoinRequest(sourceRef: string, scope: string, requestRef: string, approved: boolean, signal?: AbortSignal) { return await this.publicSocial.resolveRequest(sourceRef, scope, requestRef, approved, signal) }
  async publicSocialRead(input: import('./public-social-contract.js').PublicSocialReadInput, signal?: AbortSignal) { return await this.publicSocial.read(input, signal) }
  async publicSocialWrite(input: import('./public-social-contract.js').PublicSocialWriteInput, signal?: AbortSignal) { return await this.publicSocial.write(input, signal) }

  async groupSettings(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSettingsSnapshot> {
    return await this.group.groupSettings(sourceRef, signal)
  }

  /** MCP owns the mutation; the plugin only invalidates its local presentation. */
  async withGroupMemberInvalidation<T>(groups: string[], execute: () => Promise<T>): Promise<T> {
    const { userId } = await this.runtime.requireSession()
    try { return await execute() }
    finally {
      // A failed batch can still contain committed items. Never infer member facts
      // from transport success, or let a cache refresh replace the write outcome.
      this.runtime.invalidateMemberCache()
      for (const group of new Set(groups)) {
        try {
          await this.runtime.stateStore.clearConversationMembers?.(userId, group)
          const sourceKey = await this.source.chatDirectorySourceKey(userId, group)
          if ((await this.sessionStore.read())?.userId === userId) {
            this.realtime.emitChatClientEvent({ type: 'members-invalidated', revision: this.realtime.nextChatClientRevision(), sourceKey })
          }
        } catch { /* The normal authoritative member read remains available. */ }
      }
    }
  }

  async conversationNotification(sourceRef: string, enabled?: boolean, signal?: AbortSignal): Promise<ArkmeChatNotificationResult> {
    return await this.chat.conversationNotification(sourceRef, enabled, signal)
  }

  async setGroupMessageDnd(
    sourceRef: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupNotificationResult> {
    return await this.group.setGroupMessageDnd(sourceRef, enabled, signal)
  }

  async renameGroup(sourceRef: string, title: string, signal?: AbortSignal): Promise<ArkmeGroupProjectionResult> {
    const result = await this.group.renameGroup(sourceRef, title, signal)
    this.realtime.emitChatClientEvent({
      type: 'sessions-delta',
      revision: this.realtime.nextChatClientRevision(),
      updates: [{
        ...(result.source.sourceKey === undefined ? {} : { sourceKey: result.source.sourceKey }),
        source: result.source,
        timelineItems: [],
      }],
    })
    return result
  }

  async leaveGroup(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupCommandResult> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.group.leaveGroup(sourceRef, signal)
    await this.directory.forgetSource(sourceRef, userId).catch(() => undefined)
    return result
  }

  async dissolveGroup(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupCommandResult> {
    const { userId } = await this.runtime.requireSession()
    const result = await this.group.dissolveGroup(sourceRef, signal)
    await this.directory.forgetSource(sourceRef, userId).catch(() => undefined)
    return result
  }

  async reportGroup(sourceRef: string, reason: string, signal?: AbortSignal): Promise<ArkmeGroupCommandResult> {
    return await this.group.reportGroup(sourceRef, reason, signal)
  }

  async userCard(userId: number, signal?: AbortSignal): Promise<ArkmeUserCardSnapshot> {
    return await this.profile.userCard(userId, signal)
  }

  async userBanStatus(sourceRef: string, signal?: AbortSignal): Promise<ArkmeUserBanOwnerSnapshot> {
    return await this.userBan.status(sourceRef, signal)
  }

  directMessageAdmission(sourceRef: string, signal?: AbortSignal) {
    return this.directMessageAdmissionOwner.directMessageAdmission(sourceRef, signal)
  }

  setDirectMessageRefusal(sourceRef: string, refused: boolean, expectedRevision: number, signal?: AbortSignal) {
    return this.directMessageAdmissionOwner.setDirectMessageRefusal(sourceRef, refused, expectedRevision, signal)
  }

  async banPrivateChatUser(sourceRef: string, remark = '', signal?: AbortSignal): Promise<ArkmeUserBanOwnerRecord> {
    return await this.userBan.ban(sourceRef, remark, signal)
  }

  async unbanPrivateChatUser(sourceRef: string, remark = '', signal?: AbortSignal): Promise<ArkmeUserBanOwnerRecord> {
    return await this.userBan.unban(sourceRef, remark, signal)
  }

  async openPrivateChatFromUser(
    peerUserId: number,
    options: { presentationDisplayName?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeOpenPrivateChatResult> {
    const result = await this.chat.openPrivateChatFromUser(peerUserId, options)
    void this.conversationDirectoryVisibility.restoreSource(result.source).catch(() => undefined)
    return result
  }

  async openPrivateChatFromContact(
    contactRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeOpenPrivateChatResult> {
    const session = await this.runtime.requireSession()
    const peerUserId = await this.contact.resolveRegisteredContactUserId(contactRef, session, options.signal)
    const result = await this.chat.openPrivateChatFromUser(peerUserId, options)
    void this.conversationDirectoryVisibility.restoreSource(result.source).catch(() => undefined)
    return result
  }

  async officialAuthorProfile(signal?: AbortSignal): Promise<ArkmeOfficialAuthorProfile> {
    return await this.chat.officialAuthorProfile(signal === undefined ? {} : { signal })
  }

  async openOfficialAuthorPrivateChat(signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    return await this.chat.openOfficialAuthorPrivateChat(signal === undefined ? {} : { signal })
  }

  async openPrivateChatFromWorldAuthor(recordRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    const author = await this.world.worldAuthorFromRef(recordRef)
    return await this.chat.openPrivateChatFromUser(author.userId, {
      presentationDisplayName: author.displayName,
      ...(signal === undefined ? {} : { signal }),
    })
  }

  async readWorldRecord(recordRef: string, signal?: AbortSignal) { return await this.world.readWorldRecord(recordRef, signal) }
  async readWorldRecordPreviews(recordRefs: readonly string[], signal?: AbortSignal) { return await this.world.readWorldRecordPreviews(recordRefs, signal) }
  async shareWorldRecord(recordRef: string, expectedUserId: number, signal?: AbortSignal) { return this.world.shareWorldRecord(recordRef, expectedUserId, signal) }
  async worldExternalIndexSetting(expectedUserId?: number, signal?: AbortSignal): Promise<ArkmeWorldExternalIndexSetting> {
    return await this.world.getExternalIndexSetting({
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
      ...(signal === undefined ? {} : { signal }),
    })
  }
  async setWorldExternalIndexSetting(allow: boolean, expectedUserId?: number, signal?: AbortSignal): Promise<ArkmeWorldExternalIndexSetting> {
    return await this.world.setExternalIndexSetting(allow, {
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
      ...(signal === undefined ? {} : { signal }),
    })
  }
  async setWorldRecordExternalIndexPolicy(
    recordRef: string,
    policy: ArkmeWorldExternalIndexPolicy,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldRecordExternalIndexPolicyRefResult> {
    return await this.world.setWorldRecordExternalIndexPolicy(recordRef, policy, {
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
      ...(signal === undefined ? {} : { signal }),
    })
  }
  async forwardWorldRecord(recordRef: string, expectedUserId: number, options: { targetSourceRef: string; recordUid: string; commentText: string; signal?: AbortSignal }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.recordUid)) throw new ArkmePluginError('record-uid-invalid', '转发标识无效，请重新选择', false)
    const share = await this.world.shareWorldRecord(recordRef, expectedUserId, options.signal)
    const text = [options.commentText.trim(), share.url].filter(Boolean).join('\n\n')
    return this.chat.sendSourceText(options.targetSourceRef, text, { recordUid: options.recordUid, expectedUserId, ...(options.signal ? { signal: options.signal } : {}) })
  }

  async worldAuthorLabels(recordRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeWorldAuthorLabel[]> { return await this.world.worldAuthorLabels(recordRefs, signal) }

  async memberWorldTarget(sourceRef: string, memberRef: string, signal?: AbortSignal) {
    return this.chat.memberWorldTarget(sourceRef, memberRef, signal)
  }

  async openPrivateChatFromMember(
    sourceRef: string,
    memberRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeOpenPrivateChatResult> {
    return await this.chat.openPrivateChatFromMember(sourceRef, memberRef, options)
  }

  async memberEvents(sourceRef: string, query: ArkmeMemberEventQuery, signal?: AbortSignal) { return await this.chat.memberEvents.list(sourceRef, query, signal) }
  async memberEventProfile(sourceRef: string, eventId: string, signal?: AbortSignal) { return await this.chat.memberEvents.memberProfile(sourceRef, eventId, signal) }
  async memberEventPrivateChat(sourceRef: string, eventId: string, signal?: AbortSignal) { return await this.chat.memberEvents.openPrivateChat(sourceRef, eventId, signal) }

  private selfRoleStorage(): Pick<ArkmeLocalDatabase,
    'listSelfRoles' | 'createSelfRole' | 'updateSelfRole' | 'deleteSelfRole' | 'bindSelfRole' | 'unbindSelfRole' | 'rebindSelfRole' | 'selfRoleSnapshots'> {
    const storage = this.stateStore as StateStore & Partial<ArkmeLocalDatabase>
    if (typeof storage.listSelfRoles !== 'function' || typeof storage.createSelfRole !== 'function'
      || typeof storage.updateSelfRole !== 'function' || typeof storage.deleteSelfRole !== 'function'
      || typeof storage.bindSelfRole !== 'function' || typeof storage.unbindSelfRole !== 'function'
      || typeof storage.rebindSelfRole !== 'function' || typeof storage.selfRoleSnapshots !== 'function') {
      throw new ArkmePluginError('self-role-storage-unavailable', '当前环境不支持本地角色', false, 501)
    }
    return storage as Pick<ArkmeLocalDatabase,
      'listSelfRoles' | 'createSelfRole' | 'updateSelfRole' | 'deleteSelfRole' | 'bindSelfRole' | 'unbindSelfRole' | 'rebindSelfRole' | 'selfRoleSnapshots'>
  }

  private async selfRoleUserId(expectedUserId: number): Promise<number> {
    if (!Number.isSafeInteger(expectedUserId) || expectedUserId <= 0) {
      throw new ArkmePluginError('self-role-account-invalid', '角色所属账号无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    if (session.userId !== expectedUserId) {
      throw new ArkmePluginError('self-role-account-changed', '账号已切换，请重试', false, 409)
    }
    return session.userId
  }

  private selfRoleName(name: string): string {
    const normalized = name.trim()
    if (normalized === '' || Array.from(normalized).length > 20 || /[\x00-\x1f\x7f-\x9f]/.test(normalized)) {
      throw new ArkmePluginError('self-role-name-invalid', '角色名称须为 1–20 个字符', false, 400)
    }
    return normalized
  }

  private async selfRoleAvatarRef(userId: number, avatarRef: string | undefined): Promise<string | undefined> {
    if (avatarRef === undefined) return undefined
    const normalized = avatarRef.trim()
    if (normalized.startsWith('arkme-self-role-image-v1.')) {
      if (!await this.selfRoleAvatars.exists(userId, normalized)) {
        throw new ArkmePluginError('self-role-avatar-invalid', '请选择此账号已保存的头像图片', false, 400)
      }
      return normalized
    }
    if (/^file_asset:\/\/[A-Za-z0-9_-]{1,128}$/.test(normalized)) {
      const assets = await this.media.queryFileAssets([normalized.slice(13)])
      if (assets.length === 0) throw new ArkmePluginError('self-role-avatar-invalid', '头像资产不可用', false, 400)
      return normalized
    }
    if (normalized !== '') throw new ArkmePluginError('self-role-avatar-invalid', '请选择此设备已保存的角色头像', false, 400)
    return ''
  }

  async saveSelfRoleAvatar(expectedUserId: number, data: Uint8Array, mediaType: ArkmeImageMediaType): Promise<string> {
    const userId = await this.selfRoleUserId(expectedUserId)
    const ref = await this.selfRoleAvatars.save(userId, data, mediaType)
    await this.selfRoleUserId(userId)
    return ref
  }

  private selfRoleUid(value: string, label: string): string {
    const normalized = value.trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)) {
      throw new ArkmePluginError('self-role-uid-invalid', `${label}无效`, false, 400)
    }
    return normalized
  }

  async listSelfRoles(expectedUserId: number): Promise<ArkmeSelfRole[]> {
    const userId = await this.selfRoleUserId(expectedUserId)
    void this.selfRoles.refresh().catch(() => undefined)
    const roles = await this.selfRoleStorage().listSelfRoles(userId)
    await this.selfRoleUserId(userId)
    return roles
  }

  async createSelfRole(expectedUserId: number, name: string, avatarRef?: string): Promise<ArkmeSelfRole> {
    const userId = await this.selfRoleUserId(expectedUserId)
    try {
      const verifiedAvatarRef = await this.selfRoleAvatarRef(userId, avatarRef)
      await this.selfRoleUserId(userId)
      const role = await this.selfRoleStorage().createSelfRole(userId, this.selfRoleName(name), verifiedAvatarRef || undefined)
      void this.selfRoles.refresh().catch(() => undefined)
      return role
    } catch (error) {
      if ((error as Error).message === 'self-role-limit') {
        throw new ArkmePluginError('self-role-limit', '最多可创建 20 个角色', false, 409)
      }
      throw error
    }
  }

  async updateSelfRole(expectedUserId: number, roleId: string, name: string | undefined, avatarRef?: string): Promise<ArkmeSelfRole> {
    const userId = await this.selfRoleUserId(expectedUserId)
    const verifiedAvatarRef = await this.selfRoleAvatarRef(userId, avatarRef)
    await this.selfRoleUserId(userId)
    const updated = await this.selfRoleStorage().updateSelfRole(
      userId, this.selfRoleUid(roleId, '角色标识'), name === undefined ? undefined : this.selfRoleName(name), verifiedAvatarRef,
    )
    if (updated === undefined) throw new ArkmePluginError('self-role-missing', '角色不存在', false, 404)
    void this.selfRoles.refresh().catch(() => undefined)
    return updated
  }

  async deleteSelfRole(expectedUserId: number, roleId: string): Promise<{ ok: true }> {
    const userId = await this.selfRoleUserId(expectedUserId)
    const deleted = await this.selfRoleStorage().deleteSelfRole(userId, this.selfRoleUid(roleId, '角色标识'))
    if (!deleted) throw new ArkmePluginError('self-role-missing', '角色不存在', false, 404)
    void this.selfRoles.refresh().catch(() => undefined)
    return { ok: true }
  }

  async bindSelfRole(expectedUserId: number, sourceRef: string, recordUid: string, roleId: string): Promise<ArkmeSelfRoleSnapshot> {
    const userId = await this.selfRoleUserId(expectedUserId)
    const source = await this.source.openSourceRef(sourceRef, userId)
    if (source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic') {
      throw new ArkmePluginError('self-role-source-invalid', '只能在发给自己选择角色', false, 400)
    }
    await this.selfRoleUserId(expectedUserId)
    try {
      const snapshot = await this.selfRoleStorage().bindSelfRole(
        userId, this.selfRoleUid(recordUid, '消息标识'), this.selfRoleUid(roleId, '角色标识'),
      )
      if (snapshot === undefined) throw new ArkmePluginError('self-role-missing', '角色不存在', false, 404)
      return snapshot
    } catch (error) {
      if ((error as Error).message === 'self-role-record-conflict') {
        throw new ArkmePluginError('self-role-record-conflict', '这条消息已绑定另一个角色', false, 409)
      }
      throw error
    }
  }

  async unbindSelfRole(expectedUserId: number, recordUid: string, roleId: string): Promise<{ ok: true }> {
    const userId = await this.selfRoleUserId(expectedUserId)
    await this.selfRoleStorage().unbindSelfRole(
      userId, this.selfRoleUid(recordUid, '消息标识'), this.selfRoleUid(roleId, '角色标识'),
    )
    return { ok: true }
  }

  async rebindSelfRole(expectedUserId: number, recordUid: string, newRecordUid: string): Promise<{ ok: true }> {
    const userId = await this.selfRoleUserId(expectedUserId)
    try {
      const rebound = await this.selfRoleStorage().rebindSelfRole(
        userId, this.selfRoleUid(recordUid, '消息标识'), this.selfRoleUid(newRecordUid, '消息标识'),
      )
      if (!rebound) throw new ArkmePluginError('self-role-binding-missing', '消息角色记录不存在', false, 404)
      return { ok: true }
    } catch (error) {
      if ((error as Error).message === 'self-role-record-conflict') {
        throw new ArkmePluginError('self-role-record-conflict', '目标消息已绑定另一个角色', false, 409)
      }
      throw error
    }
  }

  private async withSelfRoleSnapshots<T extends ArkmeTimelinePage | ArkmeTimelineAroundPage>(page: T, userId: number): Promise<T> {
    if (page.source.kind !== 'send_to_self' && page.source.kind !== 'default_category' && page.source.kind !== 'topic') return page
    const storage = this.stateStore as StateStore & Partial<ArkmeLocalDatabase>
    if (typeof storage.selfRoleSnapshots !== 'function') return page
    const current = await this.runtime.requireSession()
    if (current.userId !== userId) throw new ArkmePluginError('self-role-account-changed', '账号已切换，请重试', false, 409)
    void this.selfRoles.refresh().catch(() => undefined)
    const snapshots = await storage.selfRoleSnapshots(userId, page.items.filter(item => item.isMe).map(item => item.itemUid))
    await this.selfRoleUserId(userId)
    if (snapshots.size === 0) return page
    return { ...page, items: page.items.map(item => {
      const snapshot = item.isMe ? snapshots.get(item.itemUid) : undefined
      return item.selfRole !== undefined || snapshot === undefined ? item : { ...item, selfRole: snapshot }
    }) } as T
  }

  timelineBotPresentations(sourceRef: string, refs: unknown, signal?: AbortSignal) {
    return this.chat.timelineBotPresentations(sourceRef, refs, signal)
  }

  async readSource(sourceRef: string, options: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal; background?: boolean; desktopLocal?: boolean; firstPaint?: boolean; deferBotProfiles?: boolean } = {}): Promise<ArkmeTimelinePage> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (options.cursor?.firstUnread !== undefined && (options.cursor.firstUnread !== true || options.cursor.afterSequence === undefined
      || options.cursor.unified !== undefined || source.kind !== 'private_chat' && source.kind !== 'group_chat')) {
      throw new ArkmePluginError('chat-timeline-sequence-invalid', '当前查询不支持定位未读消息', false, 400)
    }
    const localInitial = options.cursor?.unified?.cacheOnly === true && options.cursor.unified.mode === 'initial'
    if (source.kind === 'send_to_self' && options.cursor?.unified?.cacheOnly === true) {
      const query = options.cursor.unified
      const before = parseSelfFeedBoundary(query.cursor)
      if (!(localInitial && query.cursor === undefined || query.mode === 'older' && before)
        || query.anchorId !== undefined || query.itemUid !== undefined || query.windowTokens !== undefined || query.reconcile) {
        throw new ArkmePluginError('self-feed-cursor-invalid', '发给自己分页游标无效', false, 400)
      }
      const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 40)))
      const store = this.runtime.stateStore.selfFeed
      const pending = await this.runtime.stateStore.listPending(session.userId, { limit: limit + 1, before, ...(store ? { environment: this.config.environment } : {}) })
      const resultSource = await this.source.sourceItem(source)
      const current = await this.runtime.requireSession()
      options.signal?.throwIfAborted()
      if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
        throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
      }
      if (this.isSelfPrivacyUnverified(session.userId)) {
        return { source: resultSource, items: [], hasMore: false }
      }
      const locked = store?.hiddenLocalSubset(this.config.environment, session.userId, pending.map(item => item.recordUid))
      const confirmed = store?.read(this.config.environment, session.userId, before, limit + 1) ?? []
      const confirmedHead = store?.hasHead(this.config.environment, session.userId) === true
      const merged = new Map(confirmed.map(item => [item.itemUid, item]))
      for (const entry of pending) {
        if (merged.has(entry.recordUid) || locked?.has(entry.recordUid)) continue
        merged.set(entry.recordUid, {
          ...this.record.recordTimelineItem({ recordUid: entry.recordUid, textContent: entry.textContent, title: '',
            sendAtMillis: entry.sendAtMillis, status: 1, templateKind: 0, version: 1,
            ...(entry.textFormat ? { textFormat: entry.textFormat } : {}),
            ...(entry.excerpt ? { excerpt: entry.excerpt } : {}) }),
          localState: entry.lastError ? 'failed' : 'pending', awaitingTimelineProjection: true,
          ...(entry.lastError ? { lastError: entry.lastError } : {}),
        })
      }
      const ranked = [...merged.values()].sort((a, b) => b.sendAtMillis - a.sendAtMillis || Buffer.compare(Buffer.from(b.itemUid), Buffer.from(a.itemUid)))
      const items = ranked.slice(0, limit)
      const hasMore = ranked.length > limit
      const last = items.at(-1)
      const localPage: ArkmeTimelinePage = { source: resultSource, items, hasMore,
        ...(confirmedHead || items.length ? { cache: { origin: 'local' as const, persistence: 'committed' as const, stale: true } } : {}),
        ...(hasMore && last ? { nextCursor: selfFeedLocalCursor({ itemUid: last.itemUid, sendAtMillis: last.sendAtMillis }) } : {}) }
      if (typeof this.media?.ensureTimelinePageMediaRecoverable !== 'function') {
        return localPage
      }
      const recovered = await this.media.ensureTimelinePageMediaRecoverable(session.userId, localPage, { isSelfFeed: true })
        .catch(() => ({ page: localPage, hasUnrecoverable: false }))
      options.signal?.throwIfAborted()
      const afterMediaCheck = await this.runtime.requireSession()
      if (afterMediaCheck.userId !== session.userId || afterMediaCheck.refreshToken !== session.refreshToken) {
        throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
      }
      return recovered.page
    }
    if (options.desktopLocal && (!localInitial || source.groupDelegation
      || source.kind !== 'private_chat' && source.kind !== 'group_chat')) {
      throw new ArkmePluginError('chat-desktop-local-unsupported', '此会话不能使用桌面本地读取', false, 400)
    }
    if (!options.background && !options.cursor?.unified?.cacheOnly && (!options.cursor || options.cursor.unified?.mode === 'initial') && !options.signal?.aborted) {
      const memberChat = (source.kind === 'private_chat' || source.kind === 'group_chat') && !source.groupDelegation
      // For member chats, wait until the foreground timeline read completes (below) before waking
      // background messageSync so session-diff does not compete for the same 4-slot coordinator.
      if (!memberChat) this.messageSync.preferConversation(session.userId, undefined)
    }
    if (source.kind === 'private_chat' || source.kind === 'group_chat') {
      if (options.cursor?.afterSequence !== undefined && !options.cursor.unified) {
        if (!Number.isSafeInteger(options.cursor.afterSequence) || options.cursor.afterSequence < 0
          || options.cursor.beforeSequence !== undefined || options.cursor.itemUid !== undefined || options.cursor.sendAtMillis !== undefined) {
          throw new ArkmePluginError('chat-timeline-sequence-invalid', '消息序号无效', false, 400)
        }
        return await this.chat.readSource(sourceRef, options)
      }
      if (options.cursor && !options.cursor.unified) throw new ArkmePluginError('chat-timeline-legacy-cursor', '请重新打开聊天以建立统一时间线窗口', false, 409)
      if (!options.cursor?.unified?.cacheOnly) this.realtime.preferChatProjection(session.userId, source.ownerRef)
      const page = await this.unifiedTimeline.read(sourceRef, {
        ...options.cursor?.unified, ...(options.limit === undefined ? {} : { limit: options.limit }),
      }, options.signal, options.background === true, options.firstPaint === true, options.deferBotProfiles === true)
      if (!options.background && !options.cursor?.unified?.cacheOnly && !source.groupDelegation && !options.signal?.aborted) {
        this.messageSync.preferConversation(session.userId, source.ownerRef, page.unified?.newerHasMore !== true)
      }
      if (!options.cursor?.unified?.cacheOnly && options.cursor?.unified?.mode !== 'older' && !source.groupDelegation && !options.signal?.aborted) this.directory.rememberTimelinePreview(session.userId, page)
      const hydratedPage = await this.withSelfRoleSnapshots(page, session.userId)
      const localReadReceipts = await this.chat.readLocalChatReadReceiptsForTimeline(
        source,
        session,
        hydratedPage.items,
        { cacheOnly: options.cursor?.unified?.cacheOnly === true },
      ).catch(() => undefined)
      return localReadReceipts === undefined ? hydratedPage : { ...hydratedPage, localReadReceipts }
    }
    this.lastAuthenticatedUserId = session.userId
    const selfFeed = source.kind === 'send_to_self' ? this.runtime.stateStore.selfFeed : undefined
    const maxAttempts = 4
    if (selfFeed === undefined) {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        options.signal?.throwIfAborted()
        const epochBefore = this.privacy?.currentEpoch?.(session.userId)
        try {
          const page = await this.withSelfRoleSnapshots(await this.chat.readSource(sourceRef, options), session.userId)
          const current = await this.runtime.requireSession()
          options.signal?.throwIfAborted()
          if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
            throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
          }
          const currentEpoch = this.privacy?.currentEpoch?.(session.userId)
          const currentLocks = this.privacy?.knownLocks?.(session.userId)
          const filterEpoch = page.selfPrivacyEpoch
          const locksFresh = this.hasFreshSelfPrivacySnapshot(session.userId)
          const staleFilterEpoch = filterEpoch !== undefined
            && ((currentEpoch !== undefined && filterEpoch !== currentEpoch) || !locksFresh)
          if (staleFilterEpoch || page.items.some(item => currentLocks?.has(item.itemUid))) {
            throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
          }
          if (locksFresh) {
            this.selfPrivacyUnverified?.delete(session.userId)
            this.lastSelfPrivacyHardInvalidationEpoch?.delete(session.userId)
          }
          const verifiedEpoch = filterEpoch !== undefined
            ? filterEpoch
            : (locksFresh && epochBefore !== undefined && epochBefore === currentEpoch ? epochBefore : undefined)
          return verifiedEpoch === undefined ? page : { ...page, selfPrivacyEpoch: verifiedEpoch }
        } catch (error) {
          if (error instanceof ArkmePluginError
            && (error.code === 'self-feed-read-stale' || error.code === 'privacy-snapshot-changed')) {
            options.signal?.throwIfAborted()
            if (attempt + 1 < maxAttempts) continue
          }
          this.handlePersonalReadPrivacyError(session.userId, epochBefore, options.signal, error)
          throw error
        }
      }
      throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
    }
    const flightKey = `${this.config.environment}:${String(session.userId)}:${String(options.limit ?? '')}:${JSON.stringify(options.cursor ?? null)}:${options.deferBotProfiles === true ? '1' : '0'}`
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      options.signal?.throwIfAborted()
      const epochBefore = this.privacy?.currentEpoch?.(session.userId)
      try {
        const flight = await this.selfFeedReadGroup().run(flightKey, async (innerSignal, isCurrent) => {
          const readSeq = this.nextSelfFeedReadSeq(session.userId)
          let ticket: number | undefined
          try { ticket = selfFeed.reserve(this.config.environment, session.userId) } catch { /* Local storage can degrade independently of the remote read. */ }
          try {
            const page = await this.withSelfRoleSnapshots(
              await this.chat.readSource(sourceRef, { ...options, signal: innerSignal }),
              session.userId,
            )
            const current = await this.runtime.requireSession()
            innerSignal.throwIfAborted()
            if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
              throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
            }
            const currentEpoch = this.privacy?.currentEpoch?.(session.userId)
            const currentLocks = this.privacy.knownLocks(session.userId)
            const filterEpoch = page.selfPrivacyEpoch
            const locksFresh = this.hasFreshSelfPrivacySnapshot(session.userId)
            const staleFilterEpoch = filterEpoch !== undefined
              && ((currentEpoch !== undefined && filterEpoch !== currentEpoch) || !locksFresh)
            const supersededByFirstPage = options.cursor === undefined
              && readSeq < this.selfFirstPageCommittedSeq(session.userId)
            const supersededByDegradedRange = this.hasNewerOverlappingDegradedSelfFeedRange(
              session.userId,
              readSeq,
              options.cursor,
              page,
            )
            if (!isCurrent() || staleFilterEpoch || supersededByFirstPage || supersededByDegradedRange
              || page.items.some(item => currentLocks?.has(item.itemUid))) {
              throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
            }
            const commitEpoch = filterEpoch
              ?? (locksFresh && epochBefore !== undefined && epochBefore === currentEpoch ? epochBefore : undefined)
            const projectionEpoch = commitEpoch ?? currentEpoch
            if (ticket !== undefined) {
              if (!selfFeed.commit(this.config.environment, session.userId, ticket, options.cursor, page)) {
                throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
              }
            }
            if (options.cursor === undefined) {
              this.recordCommittedSelfFirstPageReadSeq(session.userId, readSeq)
            }
            if (ticket === undefined) {
              this.recordDegradedSelfFeedRange(session.userId, readSeq, options.cursor, page)
            }
            if (options.cursor === undefined) {
              if (page.items.length > 0) {
                const newestItem = page.items.reduce((latest, item) => (
                  item.sendAtMillis > latest.sendAtMillis ? item : latest
                ))
                this.syncHydratedSelfSidebarPreview(
                  session.userId,
                  page.source,
                  newestItem,
                  projectionEpoch,
                  locksFresh,
                )
              } else {
                this.clearEmptySelfSidebarPreview(
                  session.userId,
                  page.source,
                  projectionEpoch,
                  currentLocks,
                )
              }
            }
            return { page, ...(commitEpoch === undefined ? {} : { commitEpoch }) }
          } finally {
            if (ticket !== undefined) {
              try { selfFeed.release(this.config.environment, session.userId, ticket) } catch { /* Incomplete reservations are bounded and cannot publish. */ }
            }
          }
        }, options.signal)
        if (flight.commitEpoch !== undefined
          && (flight.commitEpoch !== this.privacy?.currentEpoch?.(session.userId)
            || !this.hasFreshSelfPrivacySnapshot(session.userId))) {
          throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
        }
        if (this.hasFreshSelfPrivacySnapshot(session.userId)) {
          this.selfPrivacyUnverified?.delete(session.userId)
          this.lastSelfPrivacyHardInvalidationEpoch?.delete(session.userId)
        }
        return flight.commitEpoch === undefined
          ? flight.page
          : { ...flight.page, selfPrivacyEpoch: flight.commitEpoch }
      } catch (error) {
        if (error instanceof ArkmePluginError
          && (error.code === 'self-feed-read-stale' || error.code === 'privacy-snapshot-changed')) {
          options.signal?.throwIfAborted()
          if (attempt + 1 < maxAttempts) continue
        }
        this.handlePersonalReadPrivacyError(session.userId, epochBefore, options.signal, error)
        throw error
      }
    }
    throw new ArkmePluginError('self-feed-read-stale', '内容正在同步，请稍后重试', true, 409)
  }

  private selfFeedReads: SharedReadGroup<{ page: ArkmeTimelinePage; commitEpoch?: string }> | undefined
  private selfFeedReadSeqs: Map<number, number> | undefined
  private selfFirstPageCommittedSeqs: Map<number, number> | undefined
  private selfDegradedCommittedRanges: Map<number, Array<{
    readSeq: number
    upper?: { sendAtMillis: number; itemUid: string }
    lower?: { sendAtMillis: number; itemUid: string }
  }>> | undefined
  private selfSidebarGenerations: Map<number, number> | undefined
  private sendToSelfWriteSeqs: Map<number, number> | undefined
  private sendToSelfAuthority: Map<number, {
    epoch: string | undefined
    directoryEpoch: number | undefined
    source: 'timeline' | 'directory'
    activeAtMillis: number
    latestPreview: string | undefined
  }> | undefined
  private lastSelfPrivacyHardInvalidationEpoch: Map<number, string> | undefined
  private selfPrivacyUnverified: Set<number> | undefined
  private lastAuthenticatedUserId: number | undefined
  private lastHydratedSelfSidebarKey: Map<string, string> | undefined
  private pendingHydratedSelfSidebarKey: Map<string, string> | undefined

  private selfFeedReadGroup(): SharedReadGroup<{ page: ArkmeTimelinePage; commitEpoch?: string }> {
    return this.selfFeedReads ??= new SharedReadGroup<{ page: ArkmeTimelinePage; commitEpoch?: string }>()
  }

  private nextSelfFeedReadSeq(userId: number): number {
    const seqs = (this.selfFeedReadSeqs ??= new Map<number, number>())
    const next = (seqs.get(userId) ?? 0) + 1
    seqs.set(userId, next)
    return next
  }

  private selfFirstPageCommittedSeq(userId: number): number {
    return this.selfFirstPageCommittedSeqs?.get(userId) ?? 0
  }

  private recordCommittedSelfFirstPageReadSeq(userId: number, readSeq: number): void {
    const committed = (this.selfFirstPageCommittedSeqs ??= new Map<number, number>())
    if (readSeq > (committed.get(userId) ?? 0)) committed.set(userId, readSeq)
  }

  private advanceSelfFeedReadBarrier(userId: number): void {
    const barrierSeq = this.nextSelfFeedReadSeq(userId)
    this.recordCommittedSelfFirstPageReadSeq(userId, barrierSeq)
    this.selfDegradedCommittedRanges?.delete(userId)
  }

  private selfFeedRangeBounds(
    before: ArkmeTimelineCursor | undefined,
    page: Pick<ArkmeTimelinePage, 'nextCursor' | 'hasMore'>,
  ): { upper?: { sendAtMillis: number; itemUid: string }; lower?: { sendAtMillis: number; itemUid: string } } {
    const upper = before?.sendAtMillis !== undefined && before.itemUid
      ? { sendAtMillis: before.sendAtMillis, itemUid: before.itemUid }
      : undefined
    const end = page.nextCursor
    const lower = page.hasMore && end?.itemUid && Number.isSafeInteger(end.sendAtMillis)
      ? { sendAtMillis: end.sendAtMillis!, itemUid: end.itemUid }
      : undefined
    return { ...(upper === undefined ? {} : { upper }), ...(lower === undefined ? {} : { lower }) }
  }

  private compareSelfFeedBoundary(
    left: { sendAtMillis: number; itemUid: string },
    right: { sendAtMillis: number; itemUid: string },
  ): number {
    if (left.sendAtMillis !== right.sendAtMillis) return left.sendAtMillis < right.sendAtMillis ? -1 : 1
    if (left.itemUid === right.itemUid) return 0
    return left.itemUid < right.itemUid ? -1 : 1
  }

  private hasNewerOverlappingDegradedSelfFeedRange(
    userId: number,
    readSeq: number,
    before: ArkmeTimelineCursor | undefined,
    page: Pick<ArkmeTimelinePage, 'nextCursor' | 'hasMore'>,
  ): boolean {
    const ranges = this.selfDegradedCommittedRanges?.get(userId)
    if (ranges === undefined || ranges.length === 0) return false
    const { upper, lower } = this.selfFeedRangeBounds(before, page)
    return ranges.some(entry => entry.readSeq > readSeq
      && (upper === undefined || entry.lower === undefined || this.compareSelfFeedBoundary(entry.lower, upper) < 0)
      && (lower === undefined || entry.upper === undefined || this.compareSelfFeedBoundary(entry.upper, lower) > 0))
  }

  private recordDegradedSelfFeedRange(
    userId: number,
    readSeq: number,
    before: ArkmeTimelineCursor | undefined,
    page: Pick<ArkmeTimelinePage, 'nextCursor' | 'hasMore'>,
  ): void {
    const byUser = (this.selfDegradedCommittedRanges ??= new Map())
    const ranges = byUser.get(userId) ?? []
    ranges.push({ readSeq, ...this.selfFeedRangeBounds(before, page) })
    if (ranges.length > 128) ranges.splice(0, ranges.length - 128)
    byUser.set(userId, ranges)
  }

  private selfSidebarHydrationGeneration(userId: number): number {
    return this.selfSidebarGenerations?.get(userId) ?? 0
  }

  private bumpSelfSidebarHydrationGeneration(userId: number): number {
    const generations = (this.selfSidebarGenerations ??= new Map<number, number>())
    const next = (generations.get(userId) ?? 0) + 1
    generations.set(userId, next)
    return next
  }

  private sendToSelfWriteSeq(userId: number): number {
    return this.sendToSelfWriteSeqs?.get(userId) ?? 0
  }

  private hasFreshSelfPrivacySnapshot(userId: number): boolean {
    if (this.privacy?.hasFreshSnapshot) return this.privacy.hasFreshSnapshot(userId)
    return this.privacy?.knownLocks?.(userId) !== undefined
  }

  private isSelfPrivacySnapshotUnavailable(userId: number): boolean {
    if (this.privacy?.isSnapshotUnavailable) return this.privacy.isSnapshotUnavailable(userId)
    return this.privacy?.knownLocks?.(userId) === undefined
  }

  private isSelfPrivacyUnverified(userId: number): boolean {
    return (this.selfPrivacyUnverified?.has(userId) === true || this.privacy?.isSnapshotUnavailable?.(userId) === true)
      && !this.hasFreshSelfPrivacySnapshot(userId)
  }

  private selfPrivacyStateForUser(userId: number): import('./types.js').ArkmeSelfPrivacyState | undefined {
    const epoch = this.privacy?.currentEpoch?.(userId)
    if (epoch === undefined) return undefined
    const fresh = this.hasFreshSelfPrivacySnapshot(userId)
    const unverified = this.isSelfPrivacyUnverified(userId)
    return {
      accountScope: `${this.config.environment}:${String(userId)}`,
      epoch,
      fresh,
      unverified,
    }
  }

  private currentSelfPrivacyState(userId?: number): import('./types.js').ArkmeSelfPrivacyState | undefined {
    const effectiveUserId = userId ?? this.lastAuthenticatedUserId
    if (effectiveUserId === undefined) return undefined
    return this.selfPrivacyStateForUser(effectiveUserId)
  }

  private handlePersonalReadPrivacyError(
    userId: number,
    epochBefore: string | undefined,
    signal: AbortSignal | undefined,
    error: unknown,
  ): void {
    const isAbort = signal?.aborted === true
      || (error instanceof DOMException && error.name === 'AbortError')
      || (error instanceof Error && error.name === 'AbortError')
    if (isAbort) return
    const currentEpochAfterError = this.privacy?.currentEpoch?.(userId)
    const privacyEpochChanged = currentEpochAfterError !== undefined
      && epochBefore !== undefined && epochBefore !== currentEpochAfterError
    const locksUnavailableAfterError = currentEpochAfterError !== undefined
      && this.isSelfPrivacySnapshotUnavailable(userId)
    if (privacyEpochChanged || locksUnavailableAfterError) {
      this.handleSelfPrivacyChange(userId)
    }
  }

  private bumpSendToSelfWriteSeq(userId: number): number {
    const seqs = (this.sendToSelfWriteSeqs ??= new Map<number, number>())
    const next = (seqs.get(userId) ?? 0) + 1
    seqs.set(userId, next)
    return next
  }

  private handleSelfPrivacyChange(userId: number): void {
    this.sendToSelfAuthority?.delete(userId)
    this.selfFeedReads?.invalidate(key => key.startsWith(`${this.config.environment}:${String(userId)}:`))
    this.advanceSelfFeedReadBarrier(userId)
    const snapshotFresh = this.hasFreshSelfPrivacySnapshot(userId)
    if (!snapshotFresh) {
      ;(this.selfPrivacyUnverified ??= new Set<number>()).add(userId)
    }
    const clearSeq = this.bumpSendToSelfWriteSeq(userId)
    void this.directory?.clearSendToSelfPreview?.(
      userId,
      () => this.sendToSelfWriteSeq(userId) === clearSeq,
    )?.catch?.(() => undefined)
    const currentEpoch = this.privacy?.currentEpoch?.(userId)
    const dedupeKey = currentEpoch === undefined ? undefined : `${currentEpoch}:${snapshotFresh ? 'fresh' : 'unverified'}`
    const dedupe = (this.lastSelfPrivacyHardInvalidationEpoch ??= new Map<number, string>())
    if (dedupeKey !== undefined && dedupe.get(userId) === dedupeKey) return
    if (dedupeKey !== undefined) dedupe.set(userId, dedupeKey)
    this.source?.invalidateSourceListCache?.(userId, 'send_to_self')
    const accountScope = `${this.config.environment}:${String(userId)}`
    const selfPrivacy = this.selfPrivacyStateForUser(userId)
    if (this.realtime?.emitChatClientEvent && this.realtime?.nextChatClientRevision) {
      const readSession = this.runtime?.sessionStore?.read
      if (readSession) {
        void readSession.call(this.runtime.sessionStore).then(session => {
          if (session?.userId !== userId) return
          this.realtime.emitChatClientEvent({
            type: 'projection-invalidated',
            projection: 'topic-directory',
            revision: this.realtime.nextChatClientRevision(),
            hard: true,
            accountScope,
            ...(selfPrivacy === undefined ? {} : { selfPrivacy }),
          })
        }).catch(() => undefined)
      }
    }
  }

  private clearEmptySelfSidebarPreview(
    userId: number,
    source: ArkmeSourceItem,
    expectedPrivacyEpoch: string | undefined,
    currentLocks: ReadonlySet<string> | undefined,
  ): void {
    const currentSendToSelf = this.directory?.currentSendToSelf?.(userId)
    const currentPreview = currentSendToSelf?.latestPreview?.trim() ?? ''
    if (currentPreview === ARKME_PROTECTED_MESSAGE_PREVIEW && (currentLocks?.size ?? 0) > 0) return
    const accountKey = `${this.config.environment}:${String(userId)}`
    const directoryEpoch = this.source instanceof SourceService
      ? this.source.currentSelfDirectoryEpoch(userId)
      : undefined
    const hydrationGeneration = this.bumpSelfSidebarHydrationGeneration(userId)
    const writeSeq = this.bumpSendToSelfWriteSeq(userId)
    ;(this.sendToSelfAuthority ??= new Map()).set(userId, {
      epoch: expectedPrivacyEpoch,
      directoryEpoch,
      source: 'timeline',
      activeAtMillis: 0,
      latestPreview: undefined,
    })
    this.lastHydratedSelfSidebarKey?.delete(accountKey)
    this.pendingHydratedSelfSidebarKey?.delete(accountKey)
    this.source?.invalidateSourceListCache?.(userId, 'send_to_self', { preservePrivacyEpoch: true })
    if (currentSendToSelf === undefined || (currentPreview === '' && currentSendToSelf.activeAtMillis === 0)) return
    const nextSendToSelf: ArkmeSourceItem = {
      ...(currentSendToSelf ?? source),
      activeAtMillis: 0,
    }
    delete nextSendToSelf.latestPreview
    const hadFreshSnapshot = this.hasFreshSelfPrivacySnapshot(userId)
    void this.directory?.rememberSpecial?.(
      { sendToSelf: nextSendToSelf, ...(expectedPrivacyEpoch === undefined ? {} : { sendToSelfPrivacyEpoch: expectedPrivacyEpoch }) },
      userId,
      () => (expectedPrivacyEpoch === undefined
        || (this.privacy?.currentEpoch?.(userId) === expectedPrivacyEpoch
          && (!hadFreshSnapshot || this.hasFreshSelfPrivacySnapshot(userId))))
        && this.selfSidebarHydrationGeneration(userId) === hydrationGeneration
        && this.sendToSelfWriteSeq(userId) === writeSeq,
    )?.catch?.(() => undefined)
  }

  private syncHydratedSelfSidebarPreview(
    userId: number,
    source: ArkmeSourceItem,
    headItem: ArkmeTimelineItem,
    expectedPrivacyEpoch: string | undefined,
    hadFreshSnapshot: boolean,
  ): void {
    const hydratedPreview = arkmeTimelineConversationPreview(headItem, '').trim()
    if (hydratedPreview === '' || hydratedPreview === '[附件]') return
    const accountKey = `${this.config.environment}:${String(userId)}`
    const dedupeKey = `${headItem.itemUid}:${String(headItem.recordVersion ?? headItem.version ?? 0)}:${hydratedPreview}`
    const synced = (this.lastHydratedSelfSidebarKey ??= new Map<string, string>())
    const pending = (this.pendingHydratedSelfSidebarKey ??= new Map<string, string>())
    const currentSendToSelf = this.directory?.currentSendToSelf?.(userId)
    const currentPreview = currentSendToSelf?.latestPreview?.trim() ?? ''
    const protectedHead = currentSendToSelf !== undefined
      && currentPreview === ARKME_PROTECTED_MESSAGE_PREVIEW
      && (headItem.sendAtMillis < currentSendToSelf.activeAtMillis
        || (headItem.sendAtMillis === currentSendToSelf.activeAtMillis
          && (this.privacy?.knownLocks?.(userId)?.size ?? 0) > 0))
    if (protectedHead) return
    const directoryEpoch = this.source instanceof SourceService
      ? this.source.currentSelfDirectoryEpoch(userId)
      : undefined
    // Always record confirmed timeline authority for the current (privacyEpoch, directoryEpoch),
    // even when the directory already shows the exact same preview and timestamp.
    ;(this.sendToSelfAuthority ??= new Map()).set(userId, {
      epoch: expectedPrivacyEpoch,
      directoryEpoch,
      source: 'timeline',
      activeAtMillis: headItem.sendAtMillis,
      latestPreview: hydratedPreview,
    })
    const alreadyMatches = currentSendToSelf !== undefined
      && currentSendToSelf.activeAtMillis === headItem.sendAtMillis
      && currentPreview === hydratedPreview
    if (alreadyMatches) {
      this.bumpSelfSidebarHydrationGeneration(userId)
      this.bumpSendToSelfWriteSeq(userId)
      pending.delete(accountKey)
      return
    }
    if (currentSendToSelf === undefined && synced.get(accountKey) === dedupeKey) {
      this.bumpSelfSidebarHydrationGeneration(userId)
      this.bumpSendToSelfWriteSeq(userId)
      pending.delete(accountKey)
      return
    }
    if (pending.get(accountKey) === dedupeKey) return
    const hydrationGeneration = this.bumpSelfSidebarHydrationGeneration(userId)
    const writeSeq = this.bumpSendToSelfWriteSeq(userId)
    this.source?.invalidateSourceListCache?.(userId, 'send_to_self', { preservePrivacyEpoch: true })
    const nextSendToSelf: ArkmeSourceItem = {
      ...(currentSendToSelf ?? source),
      latestPreview: hydratedPreview,
      activeAtMillis: headItem.sendAtMillis,
    }
    const write = this.directory?.rememberSpecial?.(
      { sendToSelf: nextSendToSelf, ...(expectedPrivacyEpoch === undefined ? {} : { sendToSelfPrivacyEpoch: expectedPrivacyEpoch }) },
      userId,
      () => (expectedPrivacyEpoch === undefined
        || (this.privacy?.currentEpoch?.(userId) === expectedPrivacyEpoch
          && (!hadFreshSnapshot || this.hasFreshSelfPrivacySnapshot(userId))))
        && this.selfSidebarHydrationGeneration(userId) === hydrationGeneration
        && this.sendToSelfWriteSeq(userId) === writeSeq,
    )
    if (write === undefined) {
      synced.set(accountKey, dedupeKey)
      return
    }
    pending.set(accountKey, dedupeKey)
    void write
      .then(applied => {
        if (applied !== false && this.selfSidebarHydrationGeneration(userId) === hydrationGeneration) {
          synced.set(accountKey, dedupeKey)
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (pending.get(accountKey) === dedupeKey) pending.delete(accountKey)
      })
  }
  async readSourceAround(sourceRef: string, itemUid: string, recordOwnerUserId: RecordOwnerId, options: { beforeLimit?: number; afterLimit?: number; signal?: AbortSignal; deferBotProfiles?: boolean; firstPaint?: boolean } = {}): Promise<ArkmeTimelineAroundPage> {
    const session = await this.runtime.requireSession()
    const page = await this.unifiedTimeline.read(sourceRef, { mode: 'around', itemUid, recordOwnerUserId,
      limit: Math.min(100, (options.beforeLimit ?? 20) + (options.afterLimit ?? 20) + 1) }, options.signal, false, options.firstPaint === true, options.deferBotProfiles === true)
    const window = page.unified!
    const anchor = findConversationRecord(page.items, { itemUid, recordOwnerUserId }, item => item)
    const anchorIndex = anchor ? page.items.indexOf(anchor) : -1
    const sourcePayload = await this.source.openSourceRef(sourceRef, session.userId).catch(() => undefined)
    const hydratedAround = await this.withSelfRoleSnapshots({ source: page.source, items: page.items, unified: window, cache: page.cache,
      anchorItemUid: itemUid, anchorIndex, anchorSequence: page.items[anchorIndex]?.sequence ?? 0,
      olderHasMore: window.olderHasMore, newerHasMore: window.newerHasMore,
      ...(window.olderCursor ? { olderCursor: { unified: { mode: 'older' as const, cursor: window.olderCursor } } } : {}),
      ...(window.newerCursor ? { newerCursor: { unified: { mode: 'newer' as const, cursor: window.newerCursor } } } : {}),
    }, session.userId)
    const localReadReceipts = sourcePayload
      ? await this.chat.readLocalChatReadReceiptsForTimeline(sourcePayload, session, hydratedAround.items).catch(() => undefined)
      : undefined
    return localReadReceipts === undefined ? hydratedAround : { ...hydratedAround, localReadReceipts }
  }
  async sharedRecordingDetail(detailRef: string, options: { sourceRef?: string; signal?: AbortSignal } = {}): Promise<ArkmeSharedRecordingPreview> {
    return await this.chat.sharedRecordingDetail(detailRef, options)
  }

  async recallPolicy(target: RecallTarget, signal?: AbortSignal): Promise<RecallPolicyState> {
    if ('sourceRef' in target) return this.chat.recallPolicy(target.sourceRef, signal)
    return await this.teamApp.execute('team.app.recall-policy.query', target, signal) as RecallPolicyState
  }

  async changeRecallPolicy(target: RecallTarget, command: RecallCommand, signal?: AbortSignal): Promise<RecallPolicyEvent> {
    if ('sourceRef' in target) {
      const { event, sourceKey } = await this.chat.changeRecallPolicy(target.sourceRef, command, signal)
      this.realtime.emitChatClientEvent({ type: 'recall-policy-changed', revision: this.realtime.nextChatClientRevision(), sourceKey })
      return event
    }
    const session = await this.runtime.requireSession()
    const conversationKey = await this.teamApp.conversationKey(target.conversationRef, session.userId)
    const result = await this.teamApp.execute('team.app.recall-policy.change', { ...target,
      expectedAccountKey: this.runtime.config.environment + ':' + session.userId, command }, signal) as RecallPolicyEvent
    this.realtime.emitChatClientEvent({ type: 'team-invalidated', revision: this.realtime.nextChatClientRevision(),
      change: { kind: 'team.recall-policy.changed', conversationKeys: [conversationKey] } })
    return result
  }

  async recallSnapshot(target: RecallSnapshotTarget, signal?: AbortSignal): Promise<RecallSnapshot> {
    if ('sourceRef' in target) return this.chat.recallSnapshot(target.sourceRef, target.snapshotRef, signal)
    return await this.teamApp.execute('team.app.recall-snapshot', target, signal) as RecallSnapshot
  }

  async changeChatMessage(sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal) {
    const { sourceKey, throughSequence, ...result } = await this.chat.changeChatMessage(sourceRef, actionRef, action, signal)
    try {
      const session = await this.runtime.accountScopedSession()
      if (session) {
        const opened = await this.source.openSourceRef(sourceRef, session.userId)
        this.stateStore.readReceipts?.purgeChatSnapshots(this.config.environment, session.userId, opened.ownerRef)
      }
    } catch {}
    this.realtime.emitChatClientEvent({
      type: 'timeline-changed', revision: this.realtime.nextChatClientRevision(), sourceKey,
      timelineItemKey: result.timelineItemKey, changeKind: 'deleted', changeVersion: result.changedAtMillis,
      relationTerminal: true, throughSequence,
    })
    return result
  }

  async deleteTeamMessage(conversationRef: string, messageRef: string, signal?: AbortSignal) {
    return await this.executeTeamApp('team.app.delete', { conversationRef, messageRef }, signal) as import('./chat-message-actions.js').TeamMessageDeletionResult
  }

  async deleteSourceRecords(sourceRef: string, deletionRefs: readonly string[], signal?: AbortSignal) {
    return await this.recordDeletion.delete(sourceRef, deletionRefs, signal)
  }

  async assignRecordTopic(input: ArkmeRecordTopicAssignmentInput, signal?: AbortSignal): Promise<ArkmeRecordTopicAssignmentResult> {
    const userId = (await this.runtime.requireSession()).userId
    const result = await this.recordTopicAssignment.assign(input, signal)
    await this.realtime.invalidateRecordProjection({ recordUids: result.movedRecordUids, expectedUserId: userId })
    return result
  }

  async messageSnapshotDetail(sourceRef: string, actionRef: string, options: { signal?: AbortSignal; includeAttachments?: boolean } = {}): Promise<ArkmeMessageSnapshotDetail> { return await this.chat.messageSnapshotDetail(sourceRef, actionRef, options) }
  async saveMessageLocation(sourceRef: string, itemUid: string, location: ArkmeRecordLocationCapture, recordVersion?: number, options: { signal?: AbortSignal } = {}): Promise<void> { await this.chat.saveMessageLocation(sourceRef, itemUid, location, recordVersion, options) }

  async messageReadReceiptLocalCache(sourceRef: string, items: readonly ArkmeMessageReadReceiptQueryItem[], options: { signal?: AbortSignal } = {}) { return await this.chat.messageReadReceiptLocalCache(sourceRef, items, options) }
  async messageReadReceiptSummaries(sourceRef: string, items: readonly ArkmeMessageReadReceiptQueryItem[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageReadReceiptSummaryList> { return await this.chat.messageReadReceiptSummaries(sourceRef, items, options) }
  async messageReadReceiptDetail(sourceRef: string, itemUid: string, sequence: number, options: { signal?: AbortSignal; basicOnly?: boolean } = {}): Promise<ArkmeMessageReadReceiptDetail> { return await this.chat.messageReadReceiptDetail(sourceRef, itemUid, sequence, options) }

  async relatedRecordingEligibility(sourceRef: string, signal?: AbortSignal): Promise<ArkmeRelatedRecordingEligibility> { return await this.relatedRecording.relatedRecordingEligibility(sourceRef, signal) }
  async relatedRecordings(sourceRef: string, options: ArkmeRelatedRecordingPageOptions = {}): Promise<ArkmeRelatedRecordingPage> { return await this.relatedRecording.relatedRecordings(sourceRef, options) }
  async shareRelatedRecording(sourceRef: string, actionRef: string) {
    const result = await this.relatedRecording.mutateShare(sourceRef, actionRef, 'share')
    await this.realtime.invalidateRecordProjection()
    return result
  }
  async withdrawRelatedRecording(sourceRef: string, actionRef: string) {
    const result = await this.relatedRecording.mutateShare(sourceRef, actionRef, 'withdraw')
    await this.realtime.invalidateRecordProjection()
    return result
  }

  recordRelatedRecordingsToolEvent(event: {
    result: 'success' | 'error'
    durationMs: number
    itemCount?: number
    cursorPresent?: boolean
    transcriptRequested?: boolean
    transcriptTruncated?: boolean
  }): void {
    this.relatedRecording.recordRelatedRecordingsToolEvent(event)
  }
  async reportMessage(messageRef: string, reportType: 1 | 2 | 3 | 4, options: { sourceRef?:string; reason?: string; requestUid?: string; signal?: AbortSignal } = {}): Promise<ArkmeMessageReportResult> { return await this.chat.reportMessage(messageRef, reportType, options) }
  async withdrawGroupMessage(messageWithdrawalRef: string, options: { sourceRef?:string;signal?: AbortSignal } = {}): Promise<ArkmeMessageWithdrawalResult> { return await this.chat.withdrawGroupMessage(messageWithdrawalRef, options) }
  async groupSelfNickname(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> { return await this.chat.groupSelfNickname(sourceRef, signal) }
  async setGroupSelfNickname(sourceRef: string, nickname: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> { return await this.chat.setGroupSelfNickname(sourceRef, nickname, signal) }

  async removeGroupMember(sourceRef: string, memberRef: string, options: { preventRejoin?: boolean; purgeMessages?: boolean; clientOperationUid?: string; signal?: AbortSignal } = {}): Promise<ArkmeGroupMemberRemoveResult> { return await this.chat.removeGroupMember(sourceRef, memberRef, options) }
  async purgeGroupMemberMessages(sourceRef: string, options: { memberRef?: string; retroactivePurgeRef?: string; clientOperationUid?: string; signal?: AbortSignal } = {}): Promise<import('./types.js').ArkmeGroupMemberMessagesPurgeResult> { return await this.chat.purgeGroupMemberMessages(sourceRef, options) }
  async listGroupModerationLogs(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<import('./types.js').ArkmeGroupModerationLogPage> { return await this.chat.listGroupModerationLogs(sourceRef, options) }
  async listGroupJoinRestrictions(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeGroupJoinRestrictionPage> { return await this.chat.listGroupJoinRestrictions(sourceRef, options) }
  async setGroupJoinRestriction(sourceRef: string, memberRef: string, restricted: boolean, options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupJoinRestrictionMutationResult> { return await this.chat.setGroupJoinRestriction(sourceRef, memberRef, restricted, options) }
  async copySourceMessageLink(sourceRef: string, actionRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResult> { return await this.chat.copySourceMessageLink(sourceRef, actionRefs, options) }
  async copyMessageActionsLink(conversationRef: string, actionRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResult> { return await this.messageActions.copyLink(conversationRef, actionRefs, options.signal) }
  async resolveMessageCopyLink(sid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResolveResult> { return await this.chat.resolveMessageCopyLink(sid, options) }
  async extendMessageCopyLink(sid: string, itemIndex: number, textContent: string, recordUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkExtendResult> { return await this.chat.extendMessageCopyLink(sid, itemIndex, textContent, recordUid, options) }
  async sourceMessageExtensionContext(sourceRef: string, messageActionRef: string, options: { signal?: AbortSignal; paginated?: boolean; pageCursor?: string } = {}) {
    const session = await this.runtime.requireSession()
    const context = await this.chat.sourceMessageExtensionContext(sourceRef, messageActionRef, options)
    await this.selfRoleUserId(session.userId)
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic') return context
    const storage = this.stateStore as StateStore & Partial<ArkmeLocalDatabase>
    if (typeof storage.selfRoleSnapshots !== 'function') return context
    void this.selfRoles.refresh().catch(() => undefined)
    const recordUids = context.extensions.filter(item => item.sourceKind === 'record_extension' && item.protectedContent !== true).map(item => item.recordUid)
    const snapshots = await storage.selfRoleSnapshots(session.userId, recordUids)
    await this.selfRoleUserId(session.userId)
    if (snapshots.size === 0) return context
    return { ...context, extensions: context.extensions.map(item => {
      if (item.protectedContent === true) return item
      const selfRole = item.selfRole ?? (item.sourceKind === 'record_extension' ? snapshots.get(item.recordUid) : undefined)
      return selfRole === undefined ? item : { ...item, selfRole }
    }) }
  }
  async sourceMessageExtensionParent(sourceRef: string, messageActionRef: string, options: { signal?: AbortSignal } = {}) {
    return this.chat.sourceMessageExtensionParent(sourceRef, messageActionRef, options)
  }
  async sourceLocalMarkCapabilities(sourceRef: string) { return this.chat.sourceLocalMarkCapabilities(sourceRef) }
  async sourceLocalMarks(sourceRef: string, actionRefs: readonly string[]) { return this.chat.sourceLocalMarks(sourceRef, actionRefs) }
  async changeSourceLocalMark(sourceRef: string, actionRef: string, change: import('./message-annotations.js').MessageUnderlineChange) { return this.chat.changeSourceLocalMark(sourceRef, actionRef, change) }
  async captureSourceMessageAnchor(sourceRef: string, actionRef: string, start: number, end: number) { return this.chat.captureSourceMessageAnchor(sourceRef, actionRef, start, end) }
  async sourceUnderlineCapabilities(sourceRef: string, signal?: AbortSignal) { return this.chat.sourceUnderlineCapabilities(sourceRef, signal) }
  async sourceUnderlines(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) { return this.chat.sourceUnderlines(sourceRef, actionRefs, signal) }
  async changeSourceUnderline(sourceRef: string, actionRef: string, change: import('./message-annotations.js').MessageUnderlineChange, signal?: AbortSignal) { return this.chat.changeSourceUnderline(sourceRef, actionRef, change, signal) }
  async sourceMessageExtensionSummaries(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) { return this.chat.sourceMessageExtensionSummaries(sourceRef, actionRefs, signal) }
  async sourceMessageExtensionCapabilities(sourceRef: string, signal?: AbortSignal) { return this.chat.sourceMessageExtensionCapabilities(sourceRef, signal) }
  async extendSourceMessage(sourceRef: string, messageActionRef: string, textContent: string, recordUid: string, fileRefs: readonly string[] = [], options: {
    relationUid?: string; parentRecordUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: import('./message-quote.js').ArkmeMessageQuote; signal?: AbortSignal; attachmentOrder?: string[]
  } & Pick<ArkmeRichSendInput, 'assets' | 'textFormat' | 'humanMentions' | 'botMentions' | 'teamMentions' | 'representation' | 'sendAtMillis'> = {}) {
    if (options.textFormat === 'markdown' && this.config.markdownQuickNotesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
    if (fileRefs.length + (options.assets?.length ?? 0) > 9) throw new ArkmePluginError('record-file-assets-invalid', '附件数量超限', false, 400)
    let assets: ArkmeUploadedAsset[]
    try {
      if (options.thoughtReplyRef || options.privateThoughtReplyRef) await this.chat.requireThoughtReplyCapability(sourceRef, options.signal)
      if (options.quote !== undefined) await this.chat.validateQuoteReply(sourceRef, messageActionRef, options.quote, options.signal)
      let context: Awaited<ReturnType<ChatService['sourceMessageExtensionContext']>>
      try {
        context = await this.chat.sourceMessageExtensionContext(sourceRef, messageActionRef, options)
      } catch (error) {
        if (error instanceof ArkmeUpstreamResponseError && error.code === 'arkme-code-2001' && error.writeOutcomeUnknown !== true) {
          throw new ArkmePluginError('source-message-extension-target-invalid', '延展目标已变化，请刷新后重试', false, 409)
        }
        throw error
      }
      const requestedParentRecordUid = options.parentRecordUid?.trim() ?? ''
      if (requestedParentRecordUid !== '' && requestedParentRecordUid !== context.parentRecordUid && !context.extensions.some(extension => extension.recordUid === requestedParentRecordUid)) {
        throw new ArkmePluginError('source-message-extension-target-invalid', '延展目标已变化，请刷新后重试', true, 409, { writeOutcome: 'not_written' })
      }
      const uploaded = fileRefs.length === 0 ? [] : await this.filesOwner().uploadRefs(fileRefs, options.signal)
      assets = [...(options.assets ?? []), ...uploaded]
      if (options.attachmentOrder) {
        const order = new Map(options.attachmentOrder.map((key, index) => [key, index]))
        const local = new Map(uploaded.map((asset, index) => [asset.fileAssetUid, fileRefs[index]!]))
        assets.sort((a, b) => (order.get(local.get(a.fileAssetUid) ?? a.fileAssetUid) ?? Infinity) - (order.get(local.get(b.fileAssetUid) ?? b.fileAssetUid) ?? Infinity))
      }
    } catch (error) {
      // Message creation POST has not started yet; even an uncertain attachment upload means no message was written.
      throw withNotWrittenOutcome(error, { clearUnknown: true })
    }
    return await this.chat.extendSourceMessage(sourceRef, messageActionRef, textContent, recordUid, assets, options)
  }
  async forwardSourceMessages(sourceRef: string, actionRefs: readonly string[], options: { representation?:TeamRepresentationSelection; targetSourceRef?: string; targetConversationRef?: string; recordUid?: string; relationUid?: string; commentText?: string; expectedUserId?: number; sendAtMillis?: number; signal?: AbortSignal } = {}): Promise<ArkmeSourceSendResult> { return await this.chat.forwardSourceMessages(sourceRef, actionRefs, options) }
  async ownLongArticle(itemUid: string, expectedUserId: number, signal?: AbortSignal) { return await this.chat.ownLongArticle(itemUid, expectedUserId, signal) }
  async copyNativeChatLink(snapshot: unknown, expectedUserId: number, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkResult> { return await this.messageActions.copyLinkNative(snapshot, expectedUserId, signal) }

  async forwardNativeChat(snapshot: unknown, expectedUserId: number, options: MessageActionForwardOptions): Promise<ArkmeSourceSendResult> { return await this.messageActions.forwardNative(snapshot, expectedUserId, options) }
  nativeLocalMarkCapabilities(sourceRef: string, signal?: AbortSignal) { return new NativeLocalMarks(this.runtime).capabilities(sourceRef, signal) }
  nativeLocalMarks(sourceRef: string, refs: string[], signal?: AbortSignal) { return new NativeLocalMarks(this.runtime).list(sourceRef, refs, signal) }
  changeNativeLocalMark(sourceRef: string, ref: string, change: import('./message-annotations.js').MessageUnderlineChange, signal?: AbortSignal) { return new NativeLocalMarks(this.runtime).change(sourceRef, ref, change, signal) }
  async forwardMessageActions(conversationRef: string, actionRefs: readonly string[], options: MessageActionForwardOptions): Promise<ArkmeSourceSendResult> { return await this.messageActions.forward(conversationRef, actionRefs, options) }

  async forwardSelectedText(input: Parameters<typeof sendSelectedTextForward>[1] & { targetSourceRef: string }, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    if (`${this.config.environment}:${session.userId}` !== input.expectedAccountKey) throw new ArkmePluginError('selected-text-account-changed', '账号已变化，请重新选择', false, 409)
    const target = await this.source.openSourceRef(input.targetSourceRef, session.userId)
    return sendSelectedTextForward(this.runtime,input,target,(text,userId,excerpt)=>this.chat.sendSourceExcerpt(input.targetSourceRef,text,excerpt,{recordUid:input.recordUid,relationUid:input.relationUid,sendAtMillis:input.sendAtMillis,expectedUserId:userId,...(signal?{signal}:{})}),signal)
  }

  async prepareSelectedText(input:{expectedAccountKey:string;quote:unknown},signal?:AbortSignal) {
    const session=await this.runtime.requireSession()
    if(`${this.config.environment}:${session.userId}`!==input.expectedAccountKey)throw new ArkmePluginError('selected-text-account-changed','账号已变化',false,409)
    const quote=readSelectedTextNoteQuote(input.quote)
    if(!quote)throw new ArkmePluginError('selected-text-invalid','选区无效',false,400)
    let source=quote.source,sourceSelection=quote.sourceSelection
    if(quote.origin){
      try {
       if(quote.origin.kind==='recording'){const prepared=await this.recording.prepareExcerptSelection(quote.origin.itemRef,quote,signal);source=prepared.source;sourceSelection=prepared.sourceSelection}
       else if(quote.origin.kind==='call'){const key=JSON.parse(quote.origin.itemRef);if(Array.isArray(key)&&key.length===2)source=await this.callHistory.excerptSource(key[0],key[1])}
       else if(quote.origin.kind==='dsh')source=await this.nativeAnnotationService.excerptSource(JSON.parse(quote.origin.itemRef),signal)
       else if(quote.origin.kind==='team_message')source=await this.teamApp.excerptSource(quote.origin.itemRef)
      } catch { signal?.throwIfAborted();source=undefined }
    }
    const current=await this.runtime.accountScopedSession()
    if(!current||current.userId!==session.userId||current.refreshToken!==session.refreshToken)throw new ArkmePluginError('selected-text-account-changed','账号已变化',false,409)
    const {origin:ignored,source:old,sourceSelection:oldSelection,...frozen}=quote
    return {...frozen,...(source?{source}:{}),...(sourceSelection?{sourceSelection}:{})}
  }

  async excerptOriginal(recordUid:string,signal?:AbortSignal,occurrence?:{sourceRef:string;messageActionRef:string}) {
    const account=await this.runtime.requireSession()
    const lifetime=new AbortController()
    let subscribed=false
    const stop=this.runtime.subscribeAccountScope(()=>{if(subscribed)lifetime.abort(new ArkmePluginError('excerpt-account-changed','账号已变化，请重新打开原文',false,409))})
    subscribed=true
    signal=signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal
    try {
    signal.throwIfAborted()
    const readSaved=()=>occurrence?this.chat.excerptOccurrence(occurrence.sourceRef,occurrence.messageActionRef,recordUid,signal):this.record.personalRecordDetail(recordUid,signal).then(item=>item.localSelfQuote)
    const saved=await readSaved()
    const source=saved?.quote.source
    if(!source)throw new ArkmePluginError('excerpt-source-unavailable','这条摘录没有可访问的原文位置',false,404)
    const original=await readExcerptOriginal(this.runtime,source,{
      personal:(uid,s)=>this.record.personalRecordDetail(uid,s),
      agent:async(session,message,user,s)=>{const rows=await this.arko.actionMessages([{sessionId:session,messageId:message}],user,s);const row=rows.find(item=>item.sessionId===session&&item.messageId===message&&item.status===1);if(!row)throw new ArkmePluginError('excerpt-source-unavailable','原文已失效或无权查看',false,404);return {...row,textFormat:row.role==='assistant'?'markdown':'plain'}},
      recording:(uid,segment,s)=>this.recording.excerptOriginal(uid,segment,s),
      call:async(uid,segment,s)=>{const detail=await this.callHistory.arrangementCallDetail(uid,s),row=detail.transcriptSegments.find(item=>item.sourceSegmentId===segment);if(!row)throw new ArkmePluginError('excerpt-source-unavailable','原通话片段已失效',false,404);return {title:'通话原文',text:row.text,...(row.spokenAtMillis?{at:row.spokenAtMillis}:{})}},
    },signal,account)
    const current=await readSaved()
    if(!current||JSON.stringify(current.quote)!==JSON.stringify(saved.quote))throw new ArkmePluginError('excerpt-source-changed','摘录或原文权限已变化，请重新打开',false,409)
    const session=await this.runtime.accountScopedSession()
    signal.throwIfAborted()
    if(!session||session.userId!==account.userId||session.refreshToken!==account.refreshToken)throw new ArkmePluginError('excerpt-account-changed','账号已变化，请重新打开',false,409)
    return matchExcerptOriginal(original,saved.quote)
    } finally {stop()}
  }

  async sendQuotedSelfNote(input: Parameters<typeof sendSelectedTextSelfNote>[1], signal?: AbortSignal, allowEmptyNote=false) {
    const quote=readSelectedTextNoteQuote(input.quote)
    if(quote?.origin){
      let source:import('./record-excerpt.js').RecordExcerptSource|undefined
      try {
      if(quote.origin.kind==='recording')source=await this.recording.excerptSource(quote.origin.itemRef)
      else if(quote.origin.kind==='call'){const key=JSON.parse(quote.origin.itemRef);if(Array.isArray(key)&&key.length===2&&key.every(v=>typeof v==='string'))source=await this.callHistory.excerptSource(key[0]!,key[1]!)}
      else if(quote.origin.kind==='dsh'){let target:unknown;try{target=JSON.parse(quote.origin.itemRef)}catch{throw new ArkmePluginError('self-note-invalid','摘录来源无效',false,400)};source=await this.nativeAnnotationService.excerptSource(target,signal)}
      else if(quote.origin.kind==='team_message')source=await this.teamApp.excerptSource(quote.origin.itemRef)
      } catch { signal?.throwIfAborted() } // Missing provenance never prevents saving a personal excerpt.
      const {source:ignoredSource,...frozenQuote}=quote
      input={...input,quote:{...frozenQuote,...(source?{source}:{})}}
    }
    return sendSelectedTextSelfNote(this.runtime, input, async (text, userId, excerpt) => {
      const target = await this.source.selfTarget(signal)
      if (target.kind !== 'send_to_self') throw new ArkmePluginError('self-note-target-invalid', '发给自己入口暂不可用', true, 503)
      return this.chat.sendSourceText(target.sourceRef, text, { recordUid: input.recordUid, expectedUserId: userId, excerpt, ...(signal ? { signal } : {}) })
    }, signal, allowEmptyNote)
  }

  async groupIdentityContext(sourceRef:string,signal?:AbortSignal):Promise<import('./team-group-contract.js').TeamGroupContext>{return await this.teamApp.execute('team.app.group.context',{sourceRef},signal) as import('./team-group-contract.js').TeamGroupContext}
  async teamGroups(request:import('./team-group-contract.js').TeamGroupRequest,signal?:AbortSignal):Promise<import('./team-group-contract.js').TeamGroupResponse>{return await this.teamApp.execute('team.app.group.request',{request},signal) as import('./team-group-contract.js').TeamGroupResponse}
  async teamWorkspace(request:import('./team-group-contract.js').TeamWorkspaceRequest,signal?:AbortSignal):Promise<import('./team-group-contract.js').TeamWorkspaceResponse>{return await this.teamApp.execute('team.app.workspace.request',{request},signal) as import('./team-group-contract.js').TeamWorkspaceResponse}
  async teamOutboundOpen(teamRef:string,recipient:import('./team-outbound-contract.js').TeamOutboundRecipient,requestUid:string,signal?:AbortSignal):Promise<import('./team-outbound-contract.js').TeamOutboundOpenResult>{return await this.teamApp.execute('team.app.outbound.open',{teamRef,recipient,requestUid},signal) as import('./team-outbound-contract.js').TeamOutboundOpenResult}
  async teamPublicCard(jotmoId:string,signal?:AbortSignal):Promise<import('./team-group-contract.js').TeamPublicCard>{return await this.teamApp.execute('team.app.public-card',{jotmoId},signal) as import('./team-group-contract.js').TeamPublicCard}
  async sendSourceText(
    sourceRef: string,
    textContent: string,
    options: {
      recordUid?: string
      relationUid?: string
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      botRefs?: readonly string[]
      teamMentions?: readonly import('./types.js').ArkmeTeamMentionInput[]
      humanMentions?: readonly ArkmeHumanMentionInput[]
      botMentions?: readonly ArkmeBotMentionInput[]
      expectedUserId?: number
      signal?: AbortSignal
      representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
      textFormat?: 'plain' | 'markdown'
    } = {},
  ): Promise<ArkmeSourceSendResult> {
    return await this.chat.sendSourceText(sourceRef, textContent, options)
  }
  async retryGroupAiPolish(
    retryRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceSendResult> {
    return await this.aiPolish.retryGroupAiPolish(retryRef, options)
  }
  async sendSourceRich(
    sourceRef: string,
    input: ArkmeRichSendInput,
    options: { recordUid?: string; relationUid?: string; expectedUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceSendResult> {
    return await this.chat.sendSourceRich(sourceRef, input, options)
  }
  private privateTranscriptViews() {return new TranscriptViewService(this.runtime,this.recording,this.callHistory)}
  savedTranscriptViews(account:string,ref:string,after?:string,signal?:AbortSignal){return this.privateTranscriptViews().saved(account,ref,after,signal)}
  transcriptViewReceipt(account:string,operationId:string,signal?:AbortSignal){return this.privateTranscriptViews().receipt(account,operationId,signal)}
  transcriptViewCapabilities(signal?:AbortSignal){return this.privateTranscriptViews().capabilities(signal)}
  readTranscriptViews(account:string,scope:string,items:import('./transcript-view-contract.js').TranscriptViewReadItem[],signal?:AbortSignal){return this.privateTranscriptViews().read(account,scope,items,signal)}
  changeTranscriptView(account:string,ref:string,command:import('./transcript-view-contract.js').TranscriptViewCommand,signal?:AbortSignal){return this.privateTranscriptViews().change(account,ref,command,signal)}
  importLocalTranscriptView(account:string,scope:string,item:import('./transcript-view-contract.js').TranscriptViewReadItem,operationId:string,signal?:AbortSignal){return this.privateTranscriptViews().importLocal(account,scope,item,operationId,signal)}

  async localDirectoryPreferences(accountKey: string, entries?: unknown, migrate = false, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { userId } = await this.runtime.requireSession()
    signal?.throwIfAborted()
    if (accountKey !== `${this.config.environment}:${userId}`) throw new ArkmePluginError('directory-account-changed', '账号已变化，请重新打开对话', false, 409)
    if (!this.stateStore.localDirectoryPreferences) throw new ArkmePluginError('directory-storage-unavailable', '本机设置保存暂不可用，请重试', true, 503)
    const normalized = entries === undefined ? undefined : normalizeLocalDirectoryPreferences(entries)
    if (entries !== undefined && (!normalized || !Object.keys(normalized).length || Object.keys(normalized).length !== Object.keys(entries as object).length)) throw new ArkmePluginError('directory-preference-invalid', '本机设置内容无效', false, 400)
    return this.stateStore.localDirectoryPreferences(accountKey, normalized, migrate)
  }

  async conversationViewports(accountKey: string, surface: string, entries?: unknown, signal?: AbortSignal): Promise<import('./conversation-viewport-state.js').ConversationViewportEntries> {
    signal?.throwIfAborted()
    const { userId } = await this.runtime.requireSession()
    signal?.throwIfAborted()
    if (accountKey !== `${this.config.environment}:${userId}`) throw new ArkmePluginError('viewport-account-changed', '账号已变化，请重新打开对话', false, 409)
    if (!surface || surface.length > 2048) throw new ArkmePluginError('viewport-scope-invalid', '阅读位置窗口无效', false, 400)
    if (!this.stateStore.readConversationViewports || !this.stateStore.writeConversationViewports) throw new ArkmePluginError('viewport-storage-unavailable', '本地阅读位置存储暂不可用', true, 503)
    if (entries !== undefined) {
      signal?.throwIfAborted()
      await this.stateStore.writeConversationViewports(accountKey, surface, normalizeConversationViewports(entries))
      return []
    }
    return await this.stateStore.readConversationViewports(accountKey, surface)
  }

  private async requireRecentEmojiAccount(accountKey: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const { userId } = await this.runtime.requireSession()
    signal?.throwIfAborted()
    if (accountKey !== `${this.config.environment}:${userId}`) {
      throw new ArkmePluginError('emoji-recent-account-changed', '登录账号已变化，请重新打开表情面板', false, 409)
    }
  }

  async recentEmojiIds(accountKey: string, signal?: AbortSignal): Promise<string[]> {
    await this.requireRecentEmojiAccount(accountKey, signal)
    signal?.throwIfAborted()
    return await this.stateStore.recentEmojiIds(accountKey)
  }

  async recordRecentEmoji(accountKey: string, emojiId: string, signal?: AbortSignal): Promise<string[]> {
    await this.requireRecentEmojiAccount(accountKey, signal)
    signal?.throwIfAborted()
    if (!isRecentEmojiId(emojiId)) throw new ArkmePluginError('emoji-recent-invalid', '表情不存在', false, 400)
    return await this.stateStore.recordRecentEmoji(accountKey, emojiId)
  }

  async favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> { return await this.chat.favoriteStickers(signal) }
  async worldReactionVersions(input: import('./world-reaction-contract.js').WorldReactionVersionsRequest, signal?: AbortSignal) {
    return new WorldReactionService(this.runtime, ref => this.world.reactionTarget(ref)).versions(input, signal)
  }
  async prepareWorldReactions(accountKey: string, recordRefs: readonly string[], signal?: AbortSignal) {
    return await new WorldReactionService(this.runtime, ref => this.world.reactionTarget(ref)).prepare(accountKey, recordRefs, signal)
  }
  async prepareNoteWorldReactions(accountKey: string, sourceRef: string, messageActionRef: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    if (accountKey !== `${this.config.environment}:${session.userId}`) throw new ArkmePluginError('reaction-account-changed', '账号已变化，请重新打开表态', false, 409)
    const identity = await this.chat.recordEditHistoryTarget(sourceRef, messageActionRef)
    if (identity.kind !== 'owned') return { items: [], unavailableRecordRefs: [] }
    const recordRef = await this.world.reactionReference(identity.recordUid)
    return this.prepareWorldReactions(accountKey, [recordRef], signal)
  }
  async localWorldReactions(input: import('./reaction-contract.js').ReactionRequest, signal?: AbortSignal) {
    return await new WorldLocalReactionService(this.runtime).request(input, signal)
  }
  async worldReactions(input: import('./reaction-contract.js').ReactionRequest, signal?: AbortSignal): Promise<unknown> {
    if (!['query', 'set', 'actors', 'groups', 'history', 'received', 'notifications', 'notifications-read'].includes(input?.action)) throw new ArkmePluginError('world-reactions-operation-invalid', '不支持的世界表态操作', false)
    try { return await this.reactions(input, signal, new WorldReactionService(this.runtime, ref => this.world.reactionTarget(ref))) }
    catch (error) { return worldReactionFailure(error) }
  }
  async worldReactionArchive(input: import('./world-reaction-contract.js').WorldReactionArchiveRequest, signal?: AbortSignal): Promise<unknown> {
    if (!['query', 'actors', 'groups'].includes(input?.action)) throw new ArkmePluginError('world-reactions-operation-invalid', '世界归档只读', false)
    return await this.reactions(input, signal, new WorldReactionService(this.runtime, ref => this.world.reactionTarget(ref)), true)
  }
  async reactions(input: import('./reaction-contract.js').ReactionRequest, signal?: AbortSignal, worldOwner?: WorldReactionService, archive = false): Promise<unknown> {
    return await withReactionTrace(input, async () => {
    const result = await new ReactionService(this.runtime, target => worldOwner ? worldOwner.resolve(target) : target.teamConversationRef!==undefined ? this.teamApp.reactionTarget(target.teamConversationRef,target.teamMessageRef) : target.worldRecordRef !== undefined ? this.world.reactionTarget(target.worldRecordRef) : this.chat.reactionTarget(target.sourceRef, target.messageActionRef), uid => this.world.reactionReference(uid), (viewer, uid) => this.source.chatDirectorySourceKey(viewer, uid), async (items, signal) => {
      const session = await this.runtime.requireSession()
      const [sources, profiles] = await Promise.all([
        this.source.chatSourcesBySessionUids([...new Set(items.map(item => item.sessionUID).filter(Boolean))], signal),
        this.profile.publicProfileSummariesByUserIds([...new Set(items.map(item => item.senderID).filter(id => id > 0))], session, signal, 5_000),
      ])
      // Match the existing day-calendar projection: directory entries may omit lazy avatars.
      const missingAvatars = [...sources].filter(([, source]) => !source.avatarRef && !source.avatarRefs?.length && !source.groupAvatar)
      if (missingAvatars.length > 0) {
        try {
          const hydrated = await this.source.hydrateDirectoryPage(missingAvatars.map(([, source]) => source), signal ?? new AbortController().signal)
          missingAvatars.forEach(([uid], index) => { if (hydrated[index]) sources.set(uid, hydrated[index]!) })
        } catch {
          // An optional avatar failure must not hide the user's action history.
          signal?.throwIfAborted()
        }
      }
      const selfSource: ArkmeSourceItem | undefined = items.some(item => item.sourceKind === 'send_to_self' && item.message)
        ? { sourceRef: await this.source.sealSourceRef(session.userId, 'send_to_self', 'all', '发给自己'), kind: 'send_to_self', displayName: '发给自己', activeAtMillis: 0, unreadCount: 0 } : undefined
      return items.map(item => {
        const source = item.sourceKind === 'send_to_self' ? selfSource : sources.get(item.sessionUID)
        return {
          sourceName: item.sourceKind === 'send_to_self' ? '发给自己' : source?.displayName,
          authorName: item.senderID === session.userId ? '我' : profiles.get(item.senderID)?.displayName,
          ...(source && item.message ? { originalMessage: { source, itemUid: item.message.recordUID, recordOwnerUserId: item.message.ownerUserID, sendAtMillis: item.message.sendAtMillis } } : {}),
          ...(source ? { avatar: { ...(source.avatarRef ? { avatarRef: source.avatarRef } : {}), ...(source.avatarRefs ? { avatarRefs: source.avatarRefs } : {}), ...(source.groupAvatar ? { groupAvatar: source.groupAvatar } : {}) } } : {}),
        }
      })
    }, (items, signal) => readReactionNotificationContext({ runtime: this.runtime, source: this.source, profile: this.profile, chat: this.chat }, items, signal), worldOwner ? { prefix: WORLD_REACTION_PREFIX + (archive ? 'archive/' : ''), contract: WORLD_REACTION_CONTRACT, reference: target => worldOwner.reference(target) } : undefined).request(input, signal)
    if (`${this.config.environment}:${(await this.runtime.requireSession()).userId}` !== input.accountKey || signal?.aborted) throw new ArkmePluginError('reaction-account-changed', '账号已变化', false)
    const actorLabels = async (sourceRef: string | undefined, ids: number[]) => {
      if (!sourceRef || !ids.length) return new Map<number, { remark: string; groupNickname: string }>()
      try { return await this.chat.reactionActorLabels(sourceRef, ids, signal) }
      catch (error) {
        if (signal?.aborted) throw error
        // Optional presentation must not hide a successfully loaded reaction.
        return new Map<number, { remark: string; groupNickname: string }>()
      }
    }
    const actorAvatars = async (viewer: number, profiles: Map<number, { avatarUrl?: string }>) => new Map(await Promise.all(
      [...profiles].filter(([, profile]) => profile.avatarUrl).map(async ([id]) => [id, await this.profile.sealProfileImageRef(viewer, id)] as const),
    ))
    const presentActor = (userId: number, profileName: string | undefined, label?: { remark: string; groupNickname: string }, avatarRef?: string) => ({
      userId, displayName: label?.remark || label?.groupNickname || profileName?.trim() || '用户',
      ...(label?.groupNickname ? { groupNickname: label.groupNickname } : {}),
      ...(avatarRef ? { avatarRef } : {}),
    })
    if (input.action === 'query' || input.action === 'groups') {
      type WireGroup = import('./reaction-contract.js').ReactionGroup & { actorIds: number[] }
      const page = result as { items: (Omit<import('./reaction-contract.js').ReactionSnapshot, 'groups'> & { groups: WireGroup[] })[] }
      const groupPage = result as { items: WireGroup[]; has_more: boolean }
      const groups = input.action === 'query' ? page.items.flatMap(item => item.actors_visible ? item.groups : []) : groupPage.items
      const ids = [...new Set(groups.flatMap(group => group.actorIds))]
      const session = await this.runtime.requireSession()
      const sourceByTarget = new Map(input.action === 'query' ? input.targets.map(target => [target.id, target.sourceRef]) : [])
      const sourceIds = new Map<string, Set<number>>()
      const include = (sourceRef: string | undefined, actorIds: number[]) => {
        if (!sourceRef || !actorIds.length) return
        const users = sourceIds.get(sourceRef) ?? new Set<number>()
        actorIds.forEach(id => users.add(id)); sourceIds.set(sourceRef, users)
      }
      if (input.action === 'query') {
        for (const item of page.items) if (item.actors_visible) include(sourceByTarget.get(item.target_id), item.groups.flatMap(group => group.actorIds))
      } else include(input.target.sourceRef, ids)
      const teamKeys = new Map<string, Map<number, string>>()
      if (input.action === 'query') {
        for (const target of input.targets) if (target.teamConversationRef) {
          const item = page.items.find(item => item.target_id === target.id)
          if (item?.actors_visible) teamKeys.set(target.id, await this.teamApp.reactionActorKeys(
            target.teamConversationRef, item.groups.flatMap(group => group.actorIds)))
        }
      } else if (input.target.teamConversationRef) {
        teamKeys.set(input.target.id, await this.teamApp.reactionActorKeys(input.target.teamConversationRef, ids))
      }
      if (input.action === 'query' && input.actorPresentation === 'deferred') {
        const references = new Map<string, Map<number, string>>()
        for (const [sourceRef, users] of sourceIds) references.set(sourceRef, await this.chat.reactionActorReferences(sourceRef, [...users]))
        if (`${this.config.environment}:${(await this.runtime.requireSession()).userId}` !== input.accountKey || signal?.aborted) throw new ArkmePluginError('reaction-account-changed', '账号已变化', false)
        return { ...page, items: page.items.map(item => ({ ...item, groups: item.groups.map(({ actorIds, ...group }) => ({
          ...group, actors: item.actors_visible ? actorIds.map(userId => ({ userId, displayName: '用户', presentationPending: true,
            ...(teamKeys.get(item.target_id)?.get(userId) ? { teamPersonKey: teamKeys.get(item.target_id)!.get(userId)! } : {}),
            ...(references.get(sourceByTarget.get(item.target_id) ?? '')?.get(userId) ? { memberRef: references.get(sourceByTarget.get(item.target_id)!)!.get(userId)! } : {}),
          })) : [],
        })) })) }
      }
      const teamTargetIds = new Set(input.action === 'query' ? input.targets.filter(target => target.teamConversationRef).map(target => target.id) : [])
      const teamActorIds = input.action === 'query'
        ? [...new Set(page.items.filter(item => teamTargetIds.has(item.target_id) && item.actors_visible).flatMap(item => item.groups.flatMap(group => group.actorIds)))]
        : input.target.teamConversationRef ? ids : []
      const [profiles, labels, teamRemarks] = await Promise.all([
        measureReaction('actor-profiles', { count: ids.length }, () => this.profile.publicProfileSummariesByUserIds(ids, session, signal, 5_000)).catch(error => {
          if (signal?.aborted || !teamActorIds.length) throw error
          return new Map<number, { displayName?: string; avatarUrl?: string }>()
        }),
        (async () => {
          const labels = new Map<string, Map<number, { remark: string; groupNickname: string }>>()
          for (const [sourceRef, users] of sourceIds) labels.set(sourceRef, await measureReaction('actor-labels', { count: users.size }, () => actorLabels(sourceRef, [...users])))
          return labels
        })(),
        (async () => {
          if (!teamActorIds.length) return new Map<number, string>()
          try { return await this.source.privateRemarksByUserIds(teamActorIds, signal ? { signal } : {}) }
          catch (error) { if (signal?.aborted) throw error; return new Map<number, string>() }
        })(),
      ])
      const avatars = await actorAvatars(session.userId, profiles)
      if (`${this.config.environment}:${(await this.runtime.requireSession()).userId}` !== input.accountKey || signal?.aborted) throw new ArkmePluginError('reaction-account-changed', '账号已变化', false)
      const present = ({ actorIds, ...group }: WireGroup, sourceRef: string | undefined, visible = true, team = false, aliases?: ReadonlyMap<number, string>) => ({ ...group, actors: visible ? actorIds.map(userId => ({ ...presentActor(userId, profiles.get(userId)?.displayName, team ? { remark: teamRemarks.get(userId) ?? '', groupNickname: '' } : labels.get(sourceRef ?? '')?.get(userId), avatars.get(userId)),
        ...(aliases?.get(userId) ? { teamPersonKey: aliases.get(userId)! } : {}),
      })) : [] })
      return input.action === 'query'
        ? { ...page, items: page.items.map(item => ({ ...item, groups: item.groups.map(group => present(group, sourceByTarget.get(item.target_id), item.actors_visible, teamTargetIds.has(item.target_id), teamKeys.get(item.target_id))) })) }
        : { ...groupPage, items: groupPage.items.map(group => present(group, input.target.sourceRef, true, !!input.target.teamConversationRef, teamKeys.get(input.target.id))) }
    }
    if (input.action !== 'actors') return result
    const page = result as { user_ids: number[]; has_more: boolean }
    const session = await this.runtime.requireSession()
    const [profiles, labels, remarks] = await Promise.all([
      this.profile.publicProfileSummariesByUserIds(page.user_ids, session, signal, 5_000).catch(error => {
        if (signal?.aborted || !input.target.teamConversationRef) throw error
        return new Map<number, { displayName?: string; avatarUrl?: string }>()
      }),
      actorLabels(input.target.sourceRef, page.user_ids),
      (async () => {
        if (!input.target.teamConversationRef || !page.user_ids.length) return new Map<number, string>()
        try { return await this.source.privateRemarksByUserIds(page.user_ids, signal ? { signal } : {}) }
        catch (error) { if (signal?.aborted) throw error; return new Map<number, string>() }
      })(),
    ])
    const avatars = await actorAvatars(session.userId, profiles)
    const teamKeys = input.target.teamConversationRef && page.user_ids.length
      ? await this.teamApp.reactionActorKeys(input.target.teamConversationRef, page.user_ids) : new Map<number, string>()
    if (`${this.config.environment}:${(await this.runtime.requireSession()).userId}` !== input.accountKey || signal?.aborted) throw new ArkmePluginError('reaction-account-changed', '账号已变化', false)
    return { items: page.user_ids.map(userId => ({ ...presentActor(userId, profiles.get(userId)?.displayName, input.target.teamConversationRef ? { remark: remarks.get(userId) ?? '', groupNickname: '' } : labels.get(userId), avatars.get(userId)),
      ...(teamKeys.get(userId) ? { teamPersonKey: teamKeys.get(userId)! } : {}),
    })), has_more: page.has_more }
    })
  }
  async addFavoriteSticker(item: ArkmeFavoriteStickerAddInput, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> { return await this.chat.addFavoriteSticker(item, signal) }
  async sendFavoriteSticker(sourceRef: string, fileAssetUid: string, options: { recordUid?: string; relationUid?: string; signal?: AbortSignal } & import('./team-group-contract.js').TeamRepresentationSendOptions = {}): Promise<ArkmeSourceSendResult> { return await this.chat.sendFavoriteSticker(sourceRef, fileAssetUid, options) }
  async manageFavoriteSticker(fileAssetUid: string, action: ArkmeFavoriteStickerManageAction, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> { return await this.chat.manageFavoriteSticker(fileAssetUid, action, signal) }
  async sendPackSticker(input: import('./sticker-pack-contract.js').StickerPackSendInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult> { return await this.chat.sendPackSticker(input, signal) }
  async stickerPackDetail(request: import('./sticker-pack-contract.js').StickerPackDetailRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackDetailResponse> { return await this.stickerPacks.detail(request, signal) }
  async stickerPackMarketList(request?: import('./sticker-pack-contract.js').StickerPackMarketListRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackMarketListResponse> { return await this.stickerPacks.marketList(request, signal) }
  async stickerPackVisibilityUpdate(request: import('./sticker-pack-contract.js').StickerPackVisibilityUpdateRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackVisibilityUpdateResponse> { return await this.stickerPacks.visibilityUpdate(request, signal) }
  async stickerPackSubscriptionsList(signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackSubscriptionsListResponse> { return await this.stickerPacks.subscriptionsList(signal) }
  async stickerPackSubscriptionsMutate(request: import('./sticker-pack-contract.js').StickerPackSubscriptionMutateRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackSubscriptionMutateResponse> { return await this.stickerPacks.subscriptionsMutate(request, signal) }
  async stickerPackAuthorList(request: import('./sticker-pack-contract.js').StickerPackAuthorListRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackAuthorListResponse> { return await this.stickerPacks.authorList(request, signal) }
  async stickerPackDerivativesList(request: import('./sticker-pack-contract.js').StickerPackDerivativesListRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerPackDerivativesListResponse> { return await this.stickerPacks.listDerivatives(request, signal) }
  async stickerWorkshopJobQuery(request: import('./sticker-pack-contract.js').StickerWorkshopJobQueryRequest, signal?: AbortSignal): Promise<import('./sticker-pack-contract.js').StickerWorkshopJobQueryResponse> { return await this.stickerPacks.workshopJobQuery(request, signal) }
  async longArticleDetail(sourceRef: string, itemUid: string, signal?: AbortSignal, actionRef?: string): Promise<ArkmeLongArticleDetail> {
    return await this.chat.longArticleDetail(sourceRef, itemUid, signal, actionRef)
  }
  private async prepareLongArticle(input: { title: string; textContent: string; textFormat?: 'plain' | 'markdown'; images?: import('./types.js').ArkmeLongArticleImage[] }, existing: ArkmeLongArticleDetail | undefined, signal?: AbortSignal) {
    if (input.textFormat !== 'markdown' && (input.images?.length ?? 0) > 0) throw new ArkmePluginError('long-article-image-format', '图文长文必须使用 Markdown', false)
    if (input.textFormat === 'markdown' && this.config.markdownLongArticlesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 长文发送尚未开放', false, 403)
    if (!input.title.trim() || input.title.trim().length > 100 || !input.textContent || input.textContent.length > 40000) throw new ArkmePluginError('long-article-invalid', '长文标题或正文为空、过长', false)
    const images = input.images ?? []
    const destinations = input.textFormat === 'markdown' ? longArticleImageDestinations(input.textContent) : []
    const wanted = new Set(destinations.map(image => image.url))
    const localRefs = [...new Set(images.flatMap(image => image.fileRef && wanted.has(`arkme-local:${image.fileRef}`) ? [image.fileRef] : []))]
    const uploaded = localRefs.length ? await this.filesOwner().uploadLongArticleImages(localRefs, signal) : []
    const resolved = images.map(image => image.fileRef && localRefs.includes(image.fileRef) ? { ...image, fileAssetUid: uploaded[localRefs.indexOf(image.fileRef)]!.fileAssetUid } : image)
    const textContent = input.textFormat === 'markdown' ? resolveLongArticleContent(input.textContent, resolved) : input.textContent
    const assets: import('./types.js').ArkmeUploadedAsset[] = []
    const referenced = (input.textFormat === 'markdown' ? longArticleImageDestinations(textContent) : []).filter(node => node.url.startsWith('arkme-asset:')).map(node => node.url.slice('arkme-asset:'.length))
    for (const uid of new Set(referenced)) {
      const fresh = uploaded.find(asset => asset.fileAssetUid === uid)
      const old = existing?.contentBlocks?.find(block => block.fileAssetUid === uid && block.kind === 'image')
      if (fresh) assets.push(fresh)
      else if (old) assets.push({ fileAssetUid: uid, fileName: old.fileName, mimeType: old.mimeType, size: old.size, fileKind: 1 })
      else throw new ArkmePluginError('long-article-image-unbound', '图片不属于当前长文，请重新插入', false, 403)
    }
    const invalidAssets = assets.filter(asset => asset.size <= 0 || asset.size > LONG_ARTICLE_IMAGE_MAX_BYTES)
    if (invalidAssets.length) throw new ArkmePluginError('long-article-image-too-large', `正文图片超过当前上限 ${LONG_ARTICLE_IMAGE_MAX_BYTES} 字节，请删除或替换`, false, 400, {
      imageFailures: invalidAssets.map(asset => ({ fileAssetUid: asset.fileAssetUid, fileName: asset.fileName, phase: 'validation' })),
    })
    return { textContent, assets }
  }
  async publishLongArticle(sourceRef: string, input: import('./types.js').ArkmeLongArticlePublishInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult> {
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(input.recordUid) || !/^[A-Za-z0-9._:-]{8,256}$/.test(input.relationUid)) throw new ArkmePluginError('long-article-id-invalid', '长文提交标识无效', false)
    const userId = (await this.runtime.requireSession()).userId
    // Stable IDs survive editor retries and account-local drafts; reconcile before sending again.
    if (input.expectedUserId !== undefined && input.expectedUserId !== userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    let previous: ArkmeLongArticleDetail | undefined
    try {
      previous = await this.chat.longArticleDetail(sourceRef, input.recordUid, signal)
      if (!previous.editable) throw new ArkmePluginError('long-article-id-conflict', '长文提交标识已占用', false, 409)
    } catch (error) {
      // Record owner returns HTTP 200 / code 40001 for multiple failures: match
      // the precise not-found contract, never interpret arbitrary errors as absence.
      if (!(error instanceof ArkmePluginError && error.code === 'arkme-code-40001' && error.message === 'record is not found')) throw error
    }
    const content = await this.prepareLongArticle(input, previous, signal)
    const matches = (detail: ArkmeLongArticleDetail) => detail.editable && detail.title === input.title.trim()
      && detail.textContent === (input.textFormat === 'markdown' ? content.textContent : content.textContent.trim())
      && (detail.textFormat ?? 'plain') === (input.textFormat ?? 'plain')
      && [...new Set((detail.contentBlocks ?? []).map(block => block.fileAssetUid).filter(Boolean))].sort().join(',') === [...new Set(content.assets.map(asset => asset.fileAssetUid))].sort().join(',')
    if (previous) {
      if (!matches(previous)) throw new ArkmePluginError('long-article-id-conflict', '此提交标识已发布不同内容，当前草稿已保留，请核对已发布长文', false, 409)
      const source = await this.source.openSourceRef(sourceRef, userId)
      if (source.kind === 'private_chat' || source.kind === 'group_chat') {
        if (!Number.isSafeInteger(previous.sendAtMillis) || previous.sendAtMillis <= 0) throw new ArkmePluginError('long-article-outcome-unknown', '缺少原发送时间，草稿已保留，请核对会话', false, 409)
        // Chat may have persisted Record before appending its relation. Reuse
        // both IDs and the original attach time so the owner can finish or dedupe.
        return await this.chat.sendSourceRich(sourceRef, { ...input, ...content, displayKind: 1 }, {
          recordUid: input.recordUid, relationUid: input.relationUid, sendAtMillis: previous.sendAtMillis,
          expectedUserId: userId, ...(signal ? { signal } : {}),
        })
      }
      return await this.chat.confirmLongArticlePublication(sourceRef, input, userId, signal)
    }
    try {
      return await this.chat.sendSourceRich(sourceRef, { ...input, ...content, displayKind: 1 }, { recordUid: input.recordUid, relationUid: input.relationUid, expectedUserId: userId, ...(signal ? { signal } : {}) })
    } catch (error) {
      if (error instanceof ArkmePluginError && error.writeOutcomeUnknown) {
        try {
          const confirmed = await this.chat.longArticleDetail(sourceRef, input.recordUid, signal)
          if (matches(confirmed)) return await this.chat.confirmLongArticlePublication(sourceRef, input, userId, signal)
        } catch { /* Retain the original uncertain outcome and durable draft. */ }
      }
      throw error
    }
  }
  async updateLongArticle(
    sourceRef: string,
    itemUid: string,
    input: import('./types.js').ArkmeLongArticleUpdateInput,
  ): Promise<ArkmeLongArticleDetail> {
    input = { ...input, editAtMillis: input.editAtMillis ?? Date.now() }
    const userId = (await this.runtime.requireSession()).userId
    const existing = await this.chat.longArticleDetail(sourceRef, itemUid)
    if (!existing.editable) throw new ArkmePluginError('long-article-update-invalid', '当前长文不可编辑', false, 403)
    if (existing.textFormat === 'markdown' && this.config.markdownLongArticlesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 长文编辑尚未开放', false, 403)
    if ((existing.contentBlocks?.some(block => block.kind === 'image') || (existing.textFormat === 'markdown' && longArticleImageDestinations(existing.textContent).some(node => node.url.startsWith('arkme-asset:')))) && input.images === undefined) throw new ArkmePluginError('long-article-images-required', '请使用支持图文的长文编辑器，避免丢失图片', false, 409)
    const content = await this.prepareLongArticle(input, existing)
    if ((await this.runtime.requireSession()).userId !== userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    return await this.chat.updateLongArticle(sourceRef, itemUid, { ...input, ...content })
  }

  async getLongArticleDraft(sourceRef: string, itemUid?: string, draftScope?:string): Promise<ArkmeLongArticleDraft | undefined> {
    return await this.chat.getLongArticleDraft(sourceRef, itemUid, draftScope)
  }

  async putLongArticleDraft(draft: ArkmeLongArticleDraft): Promise<void> {
    return await this.chat.putLongArticleDraft(draft)
  }

  async removeLongArticleDraft(sourceRef: string, itemUid?: string, expectedRecordUid?: string, draftScope?:string): Promise<void> {
    return await this.chat.removeLongArticleDraft(sourceRef, itemUid, expectedRecordUid, draftScope)
  }

  async prepareRecordReedit(input: ArkmeRecordReeditPrepareInput, options: { expectedBaseVersion?: number; draftOnly?: boolean } = {}): Promise<ArkmeRecordReeditPreparedContext> { return await this.record.prepareRecordReedit(input, options) }
  async saveRecordReeditDraft(input: ArkmeRecordReeditPrepareInput) { return await this.record.saveRecordReeditDraft(input) }
  async submitRecordReedit(input: ArkmeRecordReeditPrepareInput) { return await this.record.submitRecordReedit(input) }
  async recordReeditSubmissions(sourceRef: string) { return await this.record.recordReeditSubmissions(sourceRef) }
  async resumeRecordReeditSubmissions(sourceRef: string, reconcile = false) { return await this.record.resumeRecordReeditSubmissions(sourceRef, reconcile) }
  async acknowledgeRecordReeditSubmission(sourceRef: string, submissionId: string, version: number) { return await this.record.acknowledgeRecordReeditSubmission(sourceRef, submissionId, version) }
  async worldArkoPublishSource(sessionId: number, messageId: number, signal?: AbortSignal) {
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) throw new ArkmePluginError('world-source-invalid', '原消息标识无效', false, 400)
    const session = await this.runtime.requireSession()
    const rows = await this.arko.actionMessages([{ sessionId, messageId }], session.userId, signal)
    const item = rows.find(row => row.sessionId === sessionId && row.messageId === messageId)
    if (!item || item.role !== 'user' || item.status !== 1) throw new ArkmePluginError('world-source-not-owned', '原消息已不可用，只能公开自己已发出的内容', false, 403)
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) throw new ArkmePluginError('world-source-account-changed', '账号已变化，请重新打开发布窗口', false, 409)
    return { textContent: item.text, sendAtMillis: item.createdAtMillis, attachments: (item.contentBlocks ?? []).map(block => ({
      selection: { fileAssetUid: block.fileAssetUid ?? '' },
      asset: { fileAssetUid: block.fileAssetUid ?? '', fileName: block.fileName, mimeType: block.mimeType, size: block.size, fileKind: 1 as const },
      block, ...(!block.fileAssetUid || !block.mediaRef ? { unavailable: true } : {}),
    })) }
  }
  async worldMessagePublishSource(conversationRef: string, actionRef: string, signal?: AbortSignal) { return this.messageActions.worldPublishSource(conversationRef, actionRef, signal) }
  async worldPublishSource(sourceRef: string, itemUid: string, signal?: AbortSignal) { return await this.record.worldPublishSource(sourceRef, itemUid, signal) }
  async recordReeditEditor(sourceRef: string, itemUid: string): Promise<ArkmeRecordReeditEditorSnapshot> { return await this.record.recordReeditEditor(sourceRef, itemUid) }
  async commitRecordReedit(context: ArkmeRecordReeditPreparedContext): Promise<ArkmeRecordReeditCommitResult> {
    return await this.record.commitRecordReedit(context)
  }
  async prepareDiscardRecordReeditDraft(sourceRef: string, itemUid: string): Promise<ArkmeRecordReeditDiscardPreparedContext> { return await this.record.prepareDiscardRecordReeditDraft(sourceRef, itemUid) }
  async discardRecordReeditDraft(context: ArkmeRecordReeditDiscardPreparedContext): Promise<ArkmeRecordReeditDiscardResult> { return await this.record.discardRecordReeditDraft(context) }

  async uploadLocalFile(
    filePath: string,
    metadata: { size: number; sha256: string; mimeType: string; fileName: string; fileKind: 1 | 2 | 3 | 4 },
    options: { expectedUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeUploadedAsset> {
    return await this.chat.uploadLocalFile(filePath, metadata, options)
  }

  async fetchMedia(
    mediaRef: string,
    range?: string,
    signal?: AbortSignal,
    method: 'GET' | 'HEAD' = 'GET',
  ): Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }> {
    return await this.chat.fetchMedia(mediaRef, range, signal, method)
  }

  async sendDirectText(
    recipientArkmeId: string,
    textContent: string,
    options: {
      recordUid?: string
      relationUid?: string
      sendAtMillis?: number
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeDirectTextSendResult> {
    return await this.chat.sendDirectText(recipientArkmeId, textContent, options)
  }

  async markSourceRead(sourceRef: string, readSequence: number, options: { signal?: AbortSignal } = {}): Promise<ArkmeSourceReadResult> { return await this.chat.markSourceRead(sourceRef, readSequence, options) }
  async reportMessagePreparing(sourceRef: string, prepareAtMillis: number, options: { signal?: AbortSignal } = {}): Promise<void> { await this.chat.reportMessagePreparing(sourceRef, prepareAtMillis, options) }
  async cancelMessagePreparing(sourceRef: string, cancelAtMillis: number, options: { signal?: AbortSignal } = {}): Promise<void> { await this.chat.cancelMessagePreparing(sourceRef, cancelAtMillis, options) }

  async listWechatConversations(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatConversationPage> {
    return await this.wechat.listWechatConversations(options)
  }

  async readWechatMessages(
    conversationRef: string,
    options: {
      limit?: number
      cursor?: string
      messageType?: ArkmeWechatMessageFilter
      callType?: ArkmeWechatCallFilter
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeWechatMessagePage> {
    return await this.wechat.readWechatMessages(conversationRef, options)
  }

  async getWechatConversationDetail(
    conversationRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatConversationDetail> {
    return await this.wechat.getWechatConversationDetail(conversationRef, options)
  }

  async listWechatGroupMembers(
    conversationRef: string,
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatGroupMemberPage> {
    return await this.wechat.listWechatGroupMembers(conversationRef, options)
  }

  async listWechatPhones(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatPhonePage> {
    return await this.wechat.listWechatPhones(options)
  }

  async listWechatCommonGroups(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatCommonGroupPage> {
    return await this.wechat.listWechatCommonGroups(options)
  }

  async listWechatMoneyFlows(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatMoneyFlowPage> {
    return await this.wechat.listWechatMoneyFlows(options)
  }

  async listWechatLocations(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatLocationPage> {
    return await this.wechat.listWechatLocations(options)
  }

  async wechatQuery(
    input: import('./wechat-import-contract.js').ArkmeWechatQueryInput,
    signal?: AbortSignal,
  ): Promise<import('./wechat-import-contract.js').ArkmeWechatQueryResult> {
    return await this.wechat.queryUi(input, signal)
  }

  async wechatImportBatches(signal?: AbortSignal): Promise<Record<string, unknown>> {
    return await this.wechat.listImportBatches(signal)
  }

  async wechatDeleteImportBatch(batchId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return await this.wechat.deleteImportBatch(batchId, signal)
  }

  /** Resolve and download one Provider-authorized Arkme image without exposing OSS credentials or signed URLs. */
  async readImage(
    imageRef: string,
    options: { maxBytes?: number; signal?: AbortSignal; refresh?: boolean; cacheOnly?: boolean; thumbnail?: boolean } = {},
  ): Promise<ArkmeImageBytes> {
    if (imageRef.trim().startsWith('team-world-image.')) return await this.teamWorldOwner.readImage(imageRef, options)
    return await this.media.readImage(imageRef, options)
  }

  /** Batch-probe locally cached current-account avatars without starting upstream downloads. */
  async readCachedImages(
    imageRefs: readonly string[],
    options: { thumbnail?: boolean; maxBytes?: number; signal?: AbortSignal } = {},
  ): Promise<Array<ArkmeImageBytes | null>> {
    return await this.media.readCachedImagesBatch(imageRefs, options)
  }

  async beginWechatLogin(): Promise<ArkmeAuthSnapshot> { return await this.auth.beginWechatLogin() }
  async pollWechatLogin(attemptId: string): Promise<ArkmeAuthSnapshot> { return await this.auth.pollWechatLogin(attemptId) }
  async beginJiwoLogin(): Promise<ArkmeAuthSnapshot> { return await this.auth.beginJiwoLogin() }
  async pollJiwoLogin(attemptId: string): Promise<ArkmeAuthSnapshot> { return await this.auth.pollJiwoLogin(attemptId) }
  async cancelJiwoLogin(attemptId: string): Promise<{ canceled: true }> { return await this.auth.cancelJiwoLogin(attemptId) }

  async testLogin(userId: number): Promise<ArkmeAuthSnapshot> {
    return await this.auth.testLogin(userId)
  }

  async loginByPassword(account: string, password: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    return await this.auth.loginByPassword(account, password, signal)
  }

  async sendEmailBindCode(expectedUserId: number, email: string): Promise<{ sent: true }> {
    return await this.auth.sendEmailBindCode(expectedUserId, email)
  }

  async bindEmail(expectedUserId: number, email: string, code: string): Promise<{ bound: true }> {
    return await this.auth.bindEmail(expectedUserId, email, code)
  }

  async sendPhoneCode(phone: string, captcha: ArkmeCaptchaResult): Promise<{ sent: true }> {
    return await this.auth.sendPhoneCode(phone, captcha)
  }

  async checkPhoneUnbindEligibility(expectedUserId: number): Promise<{ allowed: boolean }> {
    return await this.auth.checkPhoneUnbindEligibility(expectedUserId)
  }

  async sendPhoneUnbindCode(captcha: ArkmeCaptchaResult): Promise<{ sent: true }> {
    return await this.auth.sendPhoneUnbindCode(captcha)
  }

  async unbindPhone(code: string): Promise<ArkmeAuthSnapshot> {
    return await this.auth.unbindPhone(code)
  }

  async verifyPhoneCode(phone: string, code: string): Promise<ArkmeAuthSnapshot> {
    return await this.auth.verifyPhoneCode(phone, code)
  }

  async previewCancellation(expectedUserId: number) { return await this.auth.previewCancellation(expectedUserId) }
  async submitCancellation(expectedUserId: number, expectedMode: string) { return await this.auth.submitCancellation(expectedUserId, expectedMode) }
  async resolveCancellationLogin(continueLogin: boolean) { return await this.auth.resolveCancellationLogin(continueLogin) }

  async logout(): Promise<ArkmeAuthSnapshot> {
    this.thoughtRealtime?.dispose(); this.thoughtRealtime = undefined
    return await this.logoutFeedback.run(async () => {
      this.recordingPresenceWriter.revoke()
      const expected = await this.runtime.accountScopedSession()
      const revoke = await this.deviceLock.beforeLogout(expected)
      const result = await this.auth.logout(expected)
      if (revoke) await this.deviceLock.afterLogout()
      return result
    })
  }

  async cachedSnapshot(): Promise<ArkmeCachedSnapshot> {
    return await this.record.cachedSnapshot()
  }

  async queryCached(options: {
    query?: string
    limit: number
    beforeMillis?: number
  }): Promise<ArkmeCachedQueryResult> {
    return await this.record.queryCached(options)
  }

  async refreshLatest(): Promise<void> {
    return await this.record.refreshLatest()
  }

  async refreshSnapshot(): Promise<ArkmeCachedSnapshot> {
    return await this.record.refreshSnapshot()
  }

  async searchRecords(options: {
    query: string
    limit: number
    beforeMillis?: number
    syncAll?: boolean
    signal?: AbortSignal
  }): Promise<ArkmeCachedQueryResult> {
    return await this.search.searchRecords(options)
  }

  async searchRemote(options: {
    query: string
    limit: number
    cursor?: string
    searchScope?: 'global' | 'topic' | 'chat_session'
    sourceUid?: string
    sourceRef?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult> {
    return await this.search.searchRemote(options)
  }

  async searchConversationNames(options: { query: string; cursor?: string; signal?: AbortSignal }): Promise<import('./types.js').ArkmeConversationNameSearchResult> {
    return await this.source.searchConversationNames(options)
  }

  async searchTagRecords(options: { normalizedTag: string; limit: number; cursorSendAt?: number; cursorRecordUid?: string; signal?: AbortSignal }): Promise<ArkmeRecordSearchResult> { return await this.search.searchTagRecords(options) }

  async searchLocations(query: import('./location-search.js').LocationQuery, signal?: AbortSignal) { return await this.search.searchLocations(query, signal) }
  async searchConversationLocations(query: import('./conversation-location.js').ConversationLocationQuery, signal?: AbortSignal) { return await this.search.searchConversationLocations(query, signal) }

  async searchHistory(limit = 10): Promise<ArkmeSearchHistoryResult> {
    return await this.search.searchHistory(limit)
  }

  async createSearchHistory(keyword: string): Promise<void> {
    return await this.search.createSearchHistory(keyword)
  }

  async searchScene(options: {
    scene: ArkmeSearchSceneKind
    articleScope?: import('./types.js').ArkmeLongArticleBrowseScope
    limit: number
    cursor?: string
    searchScope?: 'global' | 'topic' | 'chat_session'
    sourceUid?: string
    sourceRef?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult> {
    return await this.search.searchScene(options)
  }

  /**
   * Build the desktop image library from the owner's mixed image/video scene.
   * Signed storage URLs stay inside the Provider and are replaced by account-bound media refs.
   */
  async searchImages(options: {
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeImageSearchResult> {
    return await this.search.searchImages(options)
  }

  async searchRecordings(options: {
    query: string
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordingSearchResult> {
    return await this.search.searchRecordings(options)
  }

  async syncHistory(maxPages = 20, signal?: AbortSignal): Promise<{ pages: number; complete: boolean }> {
    return await this.record.syncHistory(maxPages, signal)
  }

  async summary(): Promise<ArkmeSelfSummary> {
    return await this.record.summary()
  }

  async list(limit: number, cursor?: ArkmeRecordCursor): Promise<ArkmeSelfRecordList> {
    return await this.record.list(limit, cursor)
  }

  async calendarBuckets(options: {
    startDate?: string
    endDate?: string
    timezone?: string
    sourceRef?: string
    background?: boolean
    selfStatistics?: boolean
    cacheOnly?: boolean
    clearCache?: boolean
    activity?: {
      source: 'record' | 'chat' | 'call' | 'audio' | 'arko' | 'bot'
      mode: 'buckets' | 'details' | 'coverage' | 'transcripts'
      body: Record<string, unknown>
    }
    signal?: AbortSignal
  }): Promise<ArkmeCalendarBucketPage> {
    if (options.clearCache === true) {
      await this.calendar.clearPersistedStatsCache()
      return { scope: 'self', startDate: '0001-01-01', endDate: '0001-01-01', timezone: options.timezone ?? 'local', refreshedAtMillis: Date.now(), days: [], totalDayCount: 0 }
    }
    if (options.activity !== undefined) return await this.calendar.activity({ ...options.activity, ...(options.signal === undefined ? {} : { signal: options.signal }) }) as ArkmeCalendarBucketPage
    if (options.selfStatistics === true) {
      if (options.sourceRef === undefined) throw new ArkmePluginError('calendar-source-invalid', '缺少快记日历数据源', false, 400)
      return await this.calendar.selfStatistics({
        sourceRef: options.sourceRef,
        ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
        ...(options.background === undefined ? {} : { background: options.background }),
        ...(options.cacheOnly === undefined ? {} : { cacheOnly: options.cacheOnly }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    }
    if (options.startDate === undefined || options.endDate === undefined) throw new Error('calendar range is required')
    return await this.calendar.bucketPage({
      startDate: options.startDate,
      endDate: options.endDate,
      ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
      ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }),
      ...(options.background === undefined ? {} : { background: options.background }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }

  async calendarChatStatistics(options: {
    sourceRef: string; timezone: string; timezoneOffsetMillis: number; signal?: AbortSignal; background?: boolean; cacheOnly?: boolean
  }): Promise<ArkmeCalendarBucketPage> {
    return await this.calendar.chatStatistics(options)
  }

  async calendarRecords(
    options: {
      bucketDate: string
      sourceRef?: string
      timezone?: string
      limit?: number
      oldestFirst?: boolean
      offlineAnchorFallback?: boolean
      cursor?: ArkmeRecordCursor
      signal?: AbortSignal
    },
  ): Promise<ArkmeCalendarDayRecordPage> {
    return await this.calendar.dayRecords(options)
  }

  async calendarRecordLocation(locationRef: string, signal?: AbortSignal) {
    return await this.calendar.recordLocation(locationRef, signal)
  }

  async listWorldRecords(
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldRecordList> {
    return await this.world.listWorldRecords(options)
  }

  /** Read a bounded Arrangement page while keeping stable owner UIDs inside the Provider. */
  async arrangementOccurrenceRequest(...args: Parameters<ArrangementService['occurrenceRequest']>) {return this.arrangement.occurrenceRequest(...args)}

  async arrangementRecognitionRequest(...args: Parameters<ArrangementService['recognitionRequest']>) { return this.arrangement.recognitionRequest(...args) }

  async arrangementBoardCache(accountScope: string, pages?: unknown) { return this.arrangement.arrangementBoardCache(accountScope, pages) }

  async createArrangement(input: ArkmeArrangementCreateInput, signal?: AbortSignal) {
    return this.arrangement.createArrangement(input, signal)
  }
  async createAgentArrangement(input: import('./types.js').ArkmeAgentArrangementCreateInput, signal?: AbortSignal) {
    return this.arrangement.createAgentArrangement(input, signal)
  }
  async arrangementRecognition(refs: string[], signal?: AbortSignal) {
    return this.arrangement.arrangementRecognition(refs, signal)
  }
  async listArrangements(
    options: { status?: ArkmeArrangementListStatus; limit?: number; offset?: number; order?: 'board'; boardVersion?: string; dueStartAtMillis?: number; dueEndAtMillis?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArrangementPage> {
    return await this.arrangement.listArrangements(options)
  }

  async deletedArrangements(options: { limit?: number; offset?: number; signal?: AbortSignal } = {}) {
    return this.arrangement.deletedArrangements(options)
  }
  async restoreArrangement(input: import('./types.js').ArkmeArrangementRestoreInput, resultOnly = false, signal?: AbortSignal) {
    return this.arrangement.restoreArrangement(input, resultOnly, signal)
  }
  async deletedArrangementDetail(arrangementRef: string, signal?: AbortSignal) {
    return this.arrangement.deletedArrangementDetail(arrangementRef, signal)
  }

  /** Resolve one Provider-issued Arrangement reference and return the current owner fact. */
  async recordingDayArrangements(options: ArkmeRecordingArrangementQuery, signal?: AbortSignal): Promise<ArkmeRecordingArrangementPage> {
    return this.arrangement.recordingDayArrangements(options, signal)
  }

  async reorderArrangement(input: ArkmeArrangementReorderInput, signal?: AbortSignal): Promise<ArkmeArrangementReorderResult> {
    return await this.arrangement.reorderArrangement(input, signal)
  }

  async conversationArrangements(sourceRef: string, cursor = '', signal?: AbortSignal, teamConversationRef?: string): Promise<import('./types.js').ArkmeConversationArrangementPage> {
    return await this.conversationArrangement.read(sourceRef, cursor, undefined, signal, teamConversationRef) as import('./types.js').ArkmeConversationArrangementPage
  }

  async conversationArrangementRecognition(...args: Parameters<ConversationArrangementService['recognition']>) { return this.conversationArrangement.recognition(...args) }

  async conversationArrangementDetail(sourceRef: string, relatedRef: string, signal?: AbortSignal, teamConversationRef?: string): Promise<import('./types.js').ArkmeConversationArrangement> {
    return await this.conversationArrangement.read(sourceRef, '', relatedRef, signal, teamConversationRef) as import('./types.js').ArkmeConversationArrangement
  }

  async arrangementSourceOpen(arrangementRef: string, evidenceId: string, signal?: AbortSignal): Promise<import('./types.js').ArkmeArrangementSourceTarget> {
    return await this.arrangementSource.arrangementSourceOpen(arrangementRef, evidenceId, signal)
  }

  async arrangementSourceRead(arrangementRef: string, evidenceId: string, signal?: AbortSignal): Promise<import('./types.js').ArkmeArrangementSourceRead> {
    return await this.arrangementSource.arrangementSourceRead(arrangementRef, evidenceId, signal)
  }

  async arrangementDetail(arrangementRef: string, signal?: AbortSignal): Promise<ArkmeArrangementDetail> {
    return await this.arrangement.arrangementDetail(arrangementRef, signal)
  }

  /** Read reminder events as their own projection; reminder identity never doubles as Arrangement identity. */
  async listArrangementReminders(
    options: { unreadOnly?: boolean; limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArrangementReminderPage> {
    return await this.arrangement.listArrangementReminders(options)
  }

  async arrangementReminderSummary(signal?: AbortSignal): Promise<ArkmeArrangementReminderSummary> {
    return await this.arrangement.arrangementReminderSummary(signal)
  }

  /** Execute one owner lifecycle intent. Provider locking prevents duplicate writes, not business transitions. */
  async editArrangement(input: import('./types.js').ArkmeArrangementEditInput, signal?: AbortSignal): Promise<import('./types.js').ArkmeArrangementEditResult> {
    return this.arrangement.editArrangement(input, signal)
  }

  async mutateArrangement(
    arrangementRef: string,
    intent: ArkmeArrangementMutationIntent,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementMutationResult> {
    return await this.arrangement.mutateArrangement(arrangementRef, intent, signal)
  }

  /** Toggle only the reminder fact; Arrangement lifecycle remains owner-controlled and independently projected. */
  async setArrangementReminderEnabled(
    arrangementRef: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderToggleResult> {
    return await this.arrangement.setArrangementReminderEnabled(arrangementRef, enabled, signal)
  }

  async markArrangementRemindersRead(
    eventRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.arrangement.markArrangementRemindersRead(eventRefs, signal)
  }

  async markAllArrangementRemindersRead(
    signal?: AbortSignal,
    expectedAccountScope?: string,
  ): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.arrangement.markAllArrangementRemindersRead(signal, expectedAccountScope)
  }

  async clearArrangementReminders(signal?: AbortSignal): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.arrangement.clearArrangementReminders(signal)
  }

  /** Build the authenticated browser projection without exposing World IDs or signed media URLs. */
  async listWorldFeed(
    options: { limit?: number; cursor?: string; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.world.listWorldFeed(options)
  }

  /** Build the signed-in account's World projection without exposing owner IDs. */
  async listMyWorldFeed(
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.world.listMyWorldFeed(options)
  }

  async listUserWorldFeed(
    userId: number,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.world.listUserWorldFeed(userId, options)
  }

  async worldVoiceprintPlaybackAvailability(
    recordRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintAvailability> {
    return await this.world.worldVoiceprintPlaybackAvailability(recordRefs, signal)
  }

  async generateWorldVoiceprintPlayback(input: {
    recordRef: string
    chunkIndex?: number
    signal?: AbortSignal
  }): Promise<ArkmeWorldVoiceprintPlaybackChunk> {
    return await this.world.generateWorldVoiceprintPlayback(input)
  }

  async worldVoiceprintSocialContext(recordRef: string, options: { forceRefresh?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeWorldVoiceprintSocialContext> { return await this.world.worldVoiceprintSocialContext(recordRef, options) }
  async inviteWorldVoiceprint(
    recordRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintInviteResult> {
    try {
      const intent = await this.world.createWorldVoiceprintInviteIntent(recordRef, signal)
      const variantIndex = this.worldVoiceprintInviteVariantIndex
      this.worldVoiceprintInviteVariantIndex = (variantIndex + 1) % WORLD_VOICEPRINT_INVITE_VARIANT_COUNT
      const privateChat = await this.chat.openPrivateChatFromUser(intent.peerUserId, {
        presentationDisplayName: intent.peerDisplayName,
        ...(signal === undefined ? {} : { signal }),
      })
      const sent = await this.chat.sendSourceText(
        privateChat.source.sourceRef,
        buildWorldVoiceprintInviteMessage({ ...intent, variantIndex }),
        signal === undefined ? {} : { signal },
      )
      if (sent.localState !== 'synced') {
        throw new ArkmePluginError(
          'world-voiceprint-invite-send-pending',
          sent.error ?? '声纹邀请已进入发送队列，请稍后在私聊中确认',
          true,
        )
      }
      return {
        sent: true,
        peerDisplayName: intent.peerDisplayName,
        messageItemUid: sent.itemUid,
        expiresAtMillis: intent.expiresAtMillis,
      }
    } catch (error) {
      const message = voiceprintInviteRateLimitMessage(error)
      if (message !== undefined) {
        throw new ArkmePluginError(
          'world-voiceprint-invite-rate-limited',
          message,
          true,
          429,
          {
            cause: error,
            upstreamStatus: 429,
            ...(!(error instanceof ArkmePluginError) || error.retryAfterMillis === undefined
              ? {}
              : { retryAfterMillis: error.retryAfterMillis }),
          },
        )
      }
      throw error
    }
  }

  async myVoiceprint(options: { signal?: AbortSignal } = {}) { return await this.voiceprint.myVoiceprint(options) }
  async outboundVoiceprintGrants(input: { cursor: string; limit: number }, options: { signal?: AbortSignal } = {}) { return await this.voiceprint.outboundGrants(input, options) }
  async recognizedVoiceprintPeople(input: { cursor: string; limit: number }, options: { signal?: AbortSignal } = {}) { return await this.voiceprint.recognizedPeople(input, options) }
  async recognizedVoiceprintPerson(personRef: string, options: { signal?: AbortSignal } = {}) { return await this.voiceprint.recognizedPerson(personRef, options) }
  async recognizedPersonVoiceprints(personRef: string, options: { signal?: AbortSignal } = {}) { return await this.voiceprint.recognizedPersonVoiceprints(personRef, options) }
  async createVoiceprintInvitation(options: { signal?: AbortSignal } = {}) { return await this.voiceprint.createInvitation(options) }
  async createRecognizedPersonVoiceprintInvitation(personRef: string, targetContactRef: string | undefined, options: { signal?: AbortSignal } = {}) { return await this.voiceprint.createRecognizedPersonInvitation(personRef, targetContactRef, options) }
  async revokeVoiceprintPlaybackGrant(grantRef: string, options: { signal?: AbortSignal } = {}) { return await this.voiceprint.revokePlaybackGrant(grantRef, options) }
  async restoreVoiceprintPlayback(options: { signal?: AbortSignal } = {}) { return await this.voiceprint.restorePlayback(options) }
  async bindVoiceprintEnrollment() { return await this.voiceprint.bindEnrollment() }

  /** Read the authenticated comment/reply tree behind one account-bound World reference. */
  async listWorldReplies(recordRef: string, options: { limit?: number; cursor?: string; signal?: AbortSignal } = {}) {
    return this.world.listWorldReplies(recordRef, options)
  }

  async listWorldInteractions(
    recordRef: string,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldInteractionPage> {
    return await this.world.listWorldInteractions(recordRef, options)
  }

  async worldInteractionSummary(signal?: AbortSignal): Promise<ArkmeWorldInteractionSummary> {
    return await this.world.worldInteractionSummary(signal)
  }

  async worldNotificationSources(offset: number, signal?: AbortSignal) { return this.world.worldNotificationSources(offset, signal) }
  async worldSoundExcerpts(input:import('./world-sound-contract.js').WorldSoundRequest,signal?:AbortSignal){
    return new WorldSoundService(this.runtime,{
      recording:refs=>this.recording.soundExcerptSelection(refs),call:(ref,ids)=>this.callHistory.soundExcerptSelection(ref,ids),
      team:(ref,actor)=>this.teamApp.worldTeamID(ref,actor),recordUID:async ref=>(await this.world.publicationPrincipal(ref,signal)).uid,
      recordRef:uid=>this.world.publicationReference(uid),
    }).execute(input,signal)
  }
  async worldSubscriptions(input: import('./world-subscription-contract.js').WorldSubscriptionRequest, signal?: AbortSignal) {
    return new WorldSubscriptionService(this.runtime, this.profile, {
      openPrivate: (id, viewer, displayName, signal) => this.chat.openPrivateChatFromUser(id, { expectedViewerUserId: viewer, presentationDisplayName: displayName, ...(signal ? { signal } : {}) }),
      teams: async signal => await this.teamApp.execute('team.app.teams', { expectedAccountKey: input.accountKey }, signal) as import('./types.js').ArkmeTeam[],
      teamID: (ref, actor) => this.teamApp.worldTeamID(ref, actor),
      project: (values, signal) => this.world.projectSubscriptionPublications(values, signal),
    }).execute(input, signal)
  }
  async worldCommentNotifications(options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}) { return this.world.worldCommentNotifications(options) }
  async worldNotificationTarget(interactionRef: string, signal?: AbortSignal) { return this.world.worldNotificationTarget(interactionRef, signal) }

  async markWorldInteractionsViewed(seenThroughSequence: number, signal?: AbortSignal): Promise<ArkmeWorldInteractionSummary> {
    return await this.world.markWorldInteractionsViewed(seenThroughSequence, signal)
  }

  /** Publish a text-only comment or reply while keeping its stable record UID inside the Provider. */
  async createWorldTextInteraction(input: {
    targetRef: string
    textContent: string
    clientMutationId: string
    signal?: AbortSignal
  }): Promise<ArkmeWorldInteractionCreateResult> {
    return await this.world.createWorldTextInteraction(input)
  }

  /** Download one short-lived Provider-authorized World image for the current account. */
  async readWorldImage(
    imageRef: string,
    options: { maxBytes?: number; signal?: AbortSignal; thumbnail?: boolean } = {},
  ): Promise<ArkmeImageBytes> {
    return await this.world.readWorldImage(imageRef, options)
  }

  async publishWorldTextForConversation(recordUid: string, textContent: string, signal?: AbortSignal): Promise<ArkmeWorldPublishResult> { return await this.world.publishWorldTextForConversation(recordUid, textContent, signal) }
  async publishWorldText(input: ArkmeWorldPublishTextInput): Promise<ArkmeWorldPublishResult> { return await this.world.publishWorldText(input) }
  async publishWorldFileAssets(input: ArkmeWorldPublishFileAssetsInput): Promise<ArkmeWorldPublishResult> { return await this.world.publishWorldFileAssets(input) }

  async createText(
    recordUid: string,
    textContent: string,
    options?: { textFormat?: 'plain' | 'markdown' },
  ): Promise<ArkmeCreateTextResult> {
    const result = options === undefined
      ? await this.record.createText(recordUid, textContent)
      : await this.record.createText(recordUid, textContent, options)
    await this.realtime.invalidateRecordProjection({ contentOnly: true }); return result
  }

  async listRecordTags(options: number | { limit?: number; query?: string; cursor?: string } = 100, signal?: AbortSignal): Promise<ArkmeRecordTagList> {
    return await this.record.listTags(options, signal)
  }

  async createTextForConversation(
    recordUid: string,
    textContent: string,
    options?: { textFormat?: 'plain' | 'markdown' },
  ): Promise<ArkmeConversationWriteResult> {
    const result = options === undefined
      ? await this.record.createTextForConversation(recordUid, textContent)
      : await this.record.createTextForConversation(recordUid, textContent, options)
    if (result.localState !== 'failed') await this.realtime.invalidateRecordProjection({ contentOnly: true }); return result
  }

  async createDSHAgentInputText(recordUid: string, textContent: string, sendAtMillis: number): Promise<ArkmeCreateTextResult> {
    const result = await this.record.createDSHAgentInputText(recordUid, textContent, sendAtMillis)
    await this.realtime.invalidateRecordProjection({ appended: true })
    return result
  }

  async pendingWrites(): Promise<ArkmePendingWrite[]> {
    return await this.record.pendingWrites()
  }

  async retryPending(recordUid: string): Promise<ArkmeCreateTextResult> {
    const result = await this.record.retryPending(recordUid)
    await this.realtime.invalidateRecordProjection({ appended: true }); return result
  }

  private recordUid(raw: unknown): string {
    return this.record.recordUid(raw)
  }

  private async withImageDownloadPermit<T>(operation: () => Promise<T>): Promise<T> {
    return await this.media.withImageDownloadPermit(operation)
  }

  private recordItem(
    raw: unknown,
    userId?: number,
    options: { displayItems?: unknown[]; mediaUnavailable?: boolean } = {},
  ): ArkmeSelfRecordItem | undefined {
    return this.record.recordItem(raw, userId, options)
  }

  private async openWorldImageRef(imageRef: string, viewerUserId: number): Promise<ArkmeWorldImageEntry> {
    return await this.world.openWorldImageRef(imageRef, viewerUserId)
  }

  /** Authenticated transport owned by the Arkme Host for the extension registry client. */
  async extensionPost<T>(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    return await this.runtime.extensionPost<T>(path, body, signal, options)
  }

  /** Authenticated MiniApp runtime invoke forwarded to the runtime client. */
  async extensionRuntimeInvoke(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string; retry_after_ms?: number }> {
    return await this.runtime.extensionRuntimeInvoke(body, signal)
  }

  /** Authoritative environment name matching jotmo-device's production/test separation. */
  deviceEnvironment(): 'production' | 'test' {
    return this.config.environment === 'prod' ? 'production' : 'test'
  }

  /** Request a verified PC USB firmware upgrade plan from jotmo-device for the bound charging case & docked pendants. */
  async requestDeviceUsbFirmwarePlan(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<import('./local-case/contract.js').CaseUsbPlanResponse> {
    return await this.runtime.requestDeviceUsbFirmwarePlan(body, signal)
  }

  /** Download and cryptographically verify an official firmware binary via short-lived opaque download token. */
  async downloadDeviceFirmwareBinary(
    downloadToken: string,
    expectedSize: number,
    expectedSha256: string,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    return await this.runtime.downloadVerifiedFirmwareBinary(downloadToken, expectedSize, expectedSha256, signal)
  }
}
