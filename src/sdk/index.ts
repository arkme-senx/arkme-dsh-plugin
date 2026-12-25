import { recordingTimeZone } from '../recording-import-time.js'
// PARITY_SPEC: docs/feature-parity/recording-import-time.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { RecordingFavoriteRequest, RecordingFavoriteResult } from '../recording-favorite-contract.js'
export type * from '../recording-favorite-contract.js'
import type { ArkmeRecordReeditPrepareInput, ArkmeRecordReeditEditorSnapshot, ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'
export type { ArkmeRecordReeditPrepareInput, ArkmeRecordReeditEditorSnapshot, ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'
import { recordingDeliveryQuery, type RecordingDeliveryQuery, type RecordingDeliveryPage } from '../recording-delivery.js'
export type { RecordingDelivery, RecordingDeliveryQuery, RecordingDeliveryPage } from '../recording-delivery.js'
import { readPriorityHeader, supportsBackgroundRead } from '../read-scheduling.js'
import { runArkmeBrowserRequest } from './browser-request-admission.js'
import { directoryTraceHeader, groupInteractionTrace, isDirectoryTraceId } from '../group-interaction-diagnostics.js'
import type { LoginDeviceRequest, LoginDeviceResult } from '../login-devices-contract.js'
export type * from '../login-devices-contract.js'
export type {SelectedTextNoteQuote,SelectedTextForwardInput} from '../selected-text-note.js'
import type { TranscriptViewPort } from '../transcript-view-contract.js'
export type { TranscriptViewTarget,TranscriptViewReference,TranscriptViewSourceReference,TranscriptViewCommand,TranscriptViewReadItem,TranscriptViewSnapshot,PersonalTranscriptEntry,TranscriptViewReceipt,TranscriptViewSavedPage } from '../transcript-view-contract.js'
export type {ArkmeTeamMentionInput} from '../types.js'
export type { ArkmeMessageExtensionSummary, ArkmeMessageExtensionSummaryItem } from '../message-extension-summary.js'
export { GROUP_AI_POLISH_MEMBERSHIP_REQUIRED, isGroupAiPolishMembershipRequired } from '../group-ai-polish-access.js'
export type { ArkmeRecordEditHistoryPage, ArkmeRecordRevision, ArkmeRecordRevisionSnapshot } from '../record-edit-history.js'
export type { RecordingVoiceRule, RecordingVoiceSettings, RecordingVoiceCandidate, RecordingVoicePage, RecordingVoiceDetail } from '../recording-voice-trigger-contract.js'
export type {RecordExcerpt,RecordExcerptSource,RecordExcerptOriginal,RecordExcerptSelection} from '../record-excerpt.js'
export type { ArkmeRecordThought, ArkmeRecordThoughts } from '../record-thought-contract.js'
export type { ArkmeThoughtContinuation, ArkmeThoughtContinuationPage } from '../thought-continuation.js'
export type { ArkmeThoughtReplySnapshot } from '../thought-reply.js'
import type { PublicSocialReadInput, PublicSocialWriteInput, PublicSocialReadResult, PublicSocialWriteResult } from '../public-social-contract.js'
export type * from '../public-social-contract.js'
import { recordingStorageSessionRefs, type RecordingFileStoragePage } from '../recording-file-storage.js'
export type { RecordingFileStorage, RecordingFileStoragePage } from '../recording-file-storage.js'
import type { ArkmeRecordExportOptions, ArkmeRecordExport, ArkmeRecordExportProgress, ArkmeExportPreflight, ArkmeExportSelection, ArkmeRangeExportPreview } from '../data-management.js'
export type * from '../data-management.js'
import type {
  RecordManifestImportCancelResult,
  RecordManifestImportCapabilities,
  RecordManifestImportPreparedPlan,
  RecordManifestImportRunResult,
  RecordManifestImportStatus,
  RecordManifestPrepareTextInput,
  RecordManifestRunSdkInput,
} from '../record-manifest-import-contract.js'
export type {
  RecordManifestBatchStatus,
  RecordManifestImportCancelResult,
  RecordManifestImportCapabilities,
  RecordManifestImportCounts,
  RecordManifestImportErrorSample,
  RecordManifestImportItemInput,
  RecordManifestImportPreparedPlan,
  RecordManifestImportRunResult,
  RecordManifestImportStatus,
  RecordManifestImportTargetSummary,
  RecordManifestPrepareTextInput,
  RecordManifestRunSdkInput,
  RecordManifestStopReason,
} from '../record-manifest-import-contract.js'
export type { ArkmeRecordingPlayback, ArkmeRecordingTranscriptVersionPage } from '../types.js'
export type { RecordingEvidenceSelection, RecordingEvidenceQuery, RecordingEvidenceResult, RecordingEvidenceGroup } from '../recording-evidence-contract.js'
import type { RecallCommand, RecallPolicyEvent, RecallPolicyState, RecallSnapshot, RecallSnapshotTarget, RecallTarget } from '../conversation-recall.js'
export type { RecallCommand, RecallMode, RecallPolicyEvent, RecallPolicyState, RecallSnapshot, RecallSnapshotTarget, RecallTarget } from '../conversation-recall.js'
export type { TeamRecallResult } from '../team-message-contract.js'
export type {TeamMemberManagementRequest, TeamMemberManagementResult, TeamMemberCandidatePage, TeamMemberAddResult, TeamMemberAdditionRecovery} from '../team-member-add-contract.js'
export type { TeamHistoryAction, TeamHistoryOptions, TeamHistoryResponse, TeamHistoryExportChunk, TeamHistoryPort, TeamHistoryWord, TeamHistoryDay } from '../team-history-contract.js'
import type {TeamRepresentationSelection} from '../team-group-contract.js'
import type { TeamEntryReference, TeamEntryPreferencePage, TeamEntryPreferenceCommand } from '../team-entry-preference-contract.js'
export type * from '../team-entry-preference-contract.js'
export * from '../recording-strategy-contract.js'
import type { RecordingFileImportInput, PublicRecordingImportJob } from '../recording-import-contract.js'
export type { RecordingFileImportInput, PublicRecordingImportJob } from '../recording-import-contract.js'
import { isRecordingInstantOnOrAfterUnixEpoch, isRecordingLocalDateOnOrAfterMinimum } from '../recording-time.js'
import type { ArkmeRecordingTranscriptPage, ArkmeRecordingTranscriptPageOptions } from '../types.js'
export type {
  ArkmeRecordingOriginKind,
  ArkmeRecordingOriginProvenance,
  ArkmeRecordingOriginSummary,
  ArkmeRecordingTranscriptPage,
  ArkmeRecordingTranscriptPageOptions,
  ArkmeRecordingUploadChannel,
  ArkmeRecordingWorkbenchItem,
} from '../types.js'
export { appendRecordingTranscriptPage, readCompleteRecordingTranscript } from '../recording-transcript-page.js'
import { connectRealtimeDictation, type RealtimeDictationOptions } from '../realtime-dictation-client.js'
import type { RealtimeDictationRequest, RealtimeDictationSnapshot, RealtimeDictationHandle } from '../realtime-dictation-contract.js'
export type * from '../realtime-dictation-contract.js'
export type { RealtimeDictationOptions } from '../realtime-dictation-client.js'
export type { PersonRecordsPage } from '../person-records.js'
import type { ArkmeArkoLifecycleCommand, ArkmeArkoLifecycleResult, ArkmeArkoLifecycleSnapshot, ArkmeArkoDeletedPage } from '../arko-lifecycle-contract.js'
export type * from '../arko-lifecycle-contract.js'
import type {TeamMessageReadOptions,TeamConversation,TeamPage,TeamSide,TeamTimeline,TeamSendInput,TeamSendTask} from '../team-message-contract.js'
export type * from '../team-message-contract.js'
export type { ArkmeMessageQuote, ArkmeQuoteReplyCapabilities } from '../message-quote.js'
export type { MessageUnderline, MessageUnderlineChange, MessageUnderlineSnapshot, MessageUnderlineCapabilities } from '../message-annotations.js'

export type { PersonalKeywordSummary, PersonalKeywordRecords, PersonalKeywordRecordsQuery, AnalyticsReadInput } from '../analytics-contract.js'
export type { ConversationWordsQuery, ConversationWordsState, ConversationWordParticipants, ConversationWordMessages } from '../conversation-word-frequency.js'
export type { ConversationActivityState, ConversationActivityMessages } from '../conversation-activity.js'
import type { TeamNotificationPage, TeamNotificationPolicy } from '../team-notification-contract.js'
export type { TeamNotificationEntry, TeamNotificationPage, TeamNotificationPolicy, TeamNotificationPort } from '../team-notification-contract.js'
import type { NativeAnnotationRequest, NativeAnnotationTarget, NativeAnnotationContext, NativeAnnotationSnapshot, NativeAnnotationCapabilities } from '../native-annotations.js'
export type { NativeAnnotationRequest, NativeAnnotationTarget, NativeAnnotationContext, NativeAnnotationSnapshot, NativeAnnotationCapabilities } from '../native-annotations.js'
import type { ArkmeDeviceLockSnapshot } from '../device-lock-contract.js'
export type { ArkmeDeviceLockSnapshot } from '../device-lock-contract.js'
import type { ExploreQuery, ExplorePage, ExploreDetail, ExploreItem, ExploreEvidence } from '../explore-contract.js'
export type { ExploreQuery, ExplorePage, ExploreDetail, ExploreItem, ExploreEvidence } from '../explore-contract.js'
import type { ArkmeArkoAskOptions, ArkmeArkoPendingTurn } from '../arko-turn-contract.js'
import type { ArkmeArkoAskResult,ArkmeArkoModelCatalog,ArkmeArkoHistoryPage,ArkmeArkoRunStatus } from '../types.js'
export type { ArkmeArkoAskOptions,ArkmeArkoPendingTurn } from '../arko-turn-contract.js'
export type { ArkmeArkoAskResult,ArkmeArkoModelCatalog,ArkmeArkoModelOption,ArkmeArkoImageInput,ArkmeArkoHistoryPage,ArkmeArkoHistoryItem,ArkmeArkoRunStatus } from '../types.js'
export { projectDayReviewRecordingSection } from '../calendar-day-review-projection.js'
export type { DayReviewDetails, DayReviewCoverageDetails, DayReviewPoint, DayReviewEvent, DayReviewCoverage, DayReviewSource, DayReviewModels } from '../calendar-day-review.js'
import type { DayReviewQuery, DayReviewMonthQuery, DayReviewMonthDayStatus, DayReviewMonthStatus, DayReviewCreateInput, DayReviewState, DayReviewResult, DayReviewEvidenceQuery, DayReviewOriginalEvidence } from '../calendar-day-review.js'
export type { DayReviewQuery, DayReviewMonthQuery, DayReviewMonthDayStatus, DayReviewMonthStatus, DayReviewCreateInput, DayReviewState, DayReviewResult, DayReviewEvidenceQuery, DayReviewOriginalEvidence } from '../calendar-day-review.js'
export type { ReviewPromptSupport, ReviewPromptConfig } from '../calendar-day-review-prompts.js'
import type { ArkmeArkoHistoryQuery, ArkmeArkoSearchQuery, ArkmeArkoMessagePage, ArkmeArkoSearchPage, ArkmeArkoContextQuery, ArkmeArkoContextWindow, ArkmeArkoExport, ArkmeArkoExportProgress } from '../arko-history-contract.js'
export type { ArkmeArkoHistoryQuery, ArkmeArkoSearchQuery, ArkmeArkoMessagePage, ArkmeArkoSearchMatch, ArkmeArkoSearchPage, ArkmeArkoContextQuery, ArkmeArkoContextWindow, ArkmeArkoExport, ArkmeArkoExportProgress, ArkmeArkoHistoryPort } from '../arko-history-contract.js'
import type { ArkmeCapabilitySettings, ArkmeCapabilityUpdate } from '../capabilities.js'
export type { ArkmeCapabilitySettings, ArkmeCapabilitySetting, ArkmeCapabilityUpdate, AutomaticCapabilityKey } from '../capabilities.js'
import type { ArkmeRecordingSpeakerCorrectionPreview, ArkmeRecordingSpeakerCorrectionContext, ArkmeRecordingSpeakerCorrectionInput, ArkmeRecordingSpeakerCorrectionUndoInput, ArkmeRecordingSpeakerCorrectionResult, ArkmeRecordingSpeakerCorrectionResultQuery } from '../types.js'
export type { ArkmeRecordingSpeakerCorrectionPreview, ArkmeRecordingSpeakerCorrectionContext, ArkmeRecordingSpeakerCorrectionInput, ArkmeRecordingSpeakerCorrectionUndoInput, ArkmeRecordingSpeakerCorrectionResult, ArkmeRecordingSpeakerCorrectionResultQuery } from '../types.js'
import type { RecordingPersonReferencesQuery, RecordingPersonReferences, RecordingEntityStartQuery, RecordingEntityStartResult, RecordingEntityQuery, RecordingEntityDay, RecordingEntityOccurrenceQuery, RecordingEntityOccurrences } from '../recording-entity-contract.js'
export type { RecordingPersonReferencesQuery, RecordingPersonReferences, RecordingPersonReference, RecordingEntityStartQuery, RecordingEntityStartResult, RecordingEntityTranscriptHealth, RecordingEntityQuery, RecordingEntityDay, RecordingEntityItem, RecordingEntityOccurrenceQuery, RecordingEntityOccurrences, RecordingEntityOccurrence, RecordingEntityTarget, RecordingEntityPort } from '../recording-entity-contract.js'
import type { OfflineContextRequest,OfflineContextPort } from '../offline-context-contract.js'
export type { OfflineContextRangeOptions,OfflineContextRequest,OfflineContextCommand,OfflineContextPreview,OfflineContextCommandResult,OfflineContextList,OfflineContextPort,OfflineContextTranscript,OfflineContextPlayback,OfflineContextCapability,OfflineContextCoverage } from '../offline-context-contract.js'
export type { OfflineContextEntry,OfflineContextEvidence,OfflineContextMessage } from '../offline-context.js'
import type { ArkmeMessageSyncProgress } from '../chat-message-sync.js'
export type { ArkmeMessageSyncProgress } from '../chat-message-sync.js'
import { connectArkmeRealtime } from '../client/realtime-connection.js'
export { recordingImportBatchID } from '../recording-workflow-contract.js'
import type { RecordingWorkflowPage } from '../recording-workflow-contract.js'
export type { RecordingWorkflowPage, RecordingWorkflowNotice, RecordingWorkflowDay, RecordingWorkflowState } from '../recording-workflow-contract.js'
import type {ArkmeTeamProfile,ArkmeTeamProfileUpdate,ArkmeTeamProfileResult} from '../team-profile-contract.js'
export type {ArkmeTeamAvatar,ArkmeTeamProfile,ArkmeTeamProfileUpdate,ArkmeTeamProfileResult} from '../team-profile-contract.js'
export type { ArkmeUnifiedTimelineQuery, ArkmeUnifiedTimelineWindow, ArkmeUnifiedTimelineEvent, ArkmeTimelineSourceStatus } from '../unified-chat-timeline.js'
import type { ArkmeOfficialNotification, ArkmeOfficialNotificationPage, ArkmeOfficialNotificationRead, ArkmeOfficialNotificationSummary } from '../official-notification-contract.js'
export type { ArkmeOfficialNotification, ArkmeOfficialNotificationPage, ArkmeOfficialNotificationRead, ArkmeOfficialNotificationSummary, ArkmeOfficialNotificationPort } from '../official-notification-contract.js'
import type {
  ArkmeMiniAppNotification,
  ArkmeMiniAppNotificationPage,
  ArkmeMiniAppNotificationReadInput,
  ArkmeMiniAppNotificationReadResult,
  ArkmeMiniAppNotificationRule,
  ArkmeMiniAppNotificationRuleDeleteInput,
  ArkmeMiniAppNotificationRulesResult,
  ArkmeMiniAppNotificationRuleToggleInput,
  ArkmeMiniAppNotificationSummary,
} from '../miniapp-notification-contract.js'
export type {
  ArkmeMiniAppNotification,
  ArkmeMiniAppNotificationPage,
  ArkmeMiniAppNotificationPort,
  ArkmeMiniAppNotificationReadInput,
  ArkmeMiniAppNotificationReadResult,
  ArkmeMiniAppNotificationRule,
  ArkmeMiniAppNotificationRuleDeleteInput,
  ArkmeMiniAppNotificationRulesResult,
  ArkmeMiniAppNotificationRuleToggleInput,
  ArkmeMiniAppNotificationSchedule,
  ArkmeMiniAppNotificationSummary,
} from '../miniapp-notification-contract.js'
import type { ArkmeSelfRole, ArkmeSelfRoleSnapshot } from '../types.js'
export type { ArkmeSelfRole, ArkmeSelfRoleSnapshot } from '../types.js'
export type { ArkmeSelfRolePort } from '../self-role-contract.js'
import type { ArkmeRecordingSpeakerCandidate, ArkmeRecordingSpeakerPresence, ArkmeRecordingSpeakerMembers } from '../types.js'
export type { ArkmeRecordingSpeakerCandidate, ArkmeRecordingSpeakerPresence, ArkmeRecordingSpeakerMembers } from '../types.js'
import type { ArkmeAiPointsAccount, ArkmeAiPointsPage, ArkmeAiPointsQuery } from '../ai-points.js'
import type { ArkmeAiPointsStatistics, ArkmeAiPointsStatisticsQuery, ArkmeAiPointsRangePage, ArkmeAiPointsRangeQuery } from '../ai-points-statistics.js'
export type { ArkmeAiPointsStatistics, ArkmeAiPointsStatisticsQuery, ArkmeAiPointsRangePage, ArkmeAiPointsRangeQuery } from '../ai-points-statistics.js'
export type { ArkmeAiPointsAccount, ArkmeAiPointsPage, ArkmeAiPointsQuery, ArkmeAiPointsConsumption } from '../ai-points.js'
import type {
  ArkmeBeansAiPointsProduct,
  ArkmeBeansAiPointsProductList,
  ArkmeBeansLedgerEntryType,
  ArkmeBeansLedgerItem,
  ArkmeBeansLedgerPage,
  ArkmeBeansLedgerQuery,
  ArkmeBeansPurchaseAiPointsInput,
  ArkmeBeansPurchaseAiPointsResult,
  ArkmeBeansSpendOrder,
  ArkmeBeansSpendOrderStatus,
  ArkmeBeansTopupCreateInput,
  ArkmeBeansTopupOrder,
  ArkmeBeansTopupOrderStatus,
  ArkmeBeansTopupProduct,
  ArkmeBeansTopupProductList,
  ArkmeBeansWallet,
} from '../jiwo-beans.js'
export type {
  ArkmeBeansAiPointsProduct,
  ArkmeBeansAiPointsProductList,
  ArkmeBeansLedgerEntryType,
  ArkmeBeansLedgerItem,
  ArkmeBeansLedgerPage,
  ArkmeBeansLedgerQuery,
  ArkmeBeansPurchaseAiPointsInput,
  ArkmeBeansPurchaseAiPointsResult,
  ArkmeBeansSpendOrder,
  ArkmeBeansSpendOrderStatus,
  ArkmeBeansTopupCreateInput,
  ArkmeBeansTopupOrder,
  ArkmeBeansTopupOrderStatus,
  ArkmeBeansTopupProduct,
  ArkmeBeansTopupProductList,
  ArkmeBeansWallet,
} from '../jiwo-beans.js'
export { formatJiwoBeans } from '../jiwo-beans.js'
export type {
  ArkmeBillingPaymentAction,
  ArkmeBillingPaymentMethod,
  ArkmeBillingPaymentMethodOption,
} from '../types.js'
import { observeDshAccountSession } from '../dsh-remote/account-session-observer.js'
import type { ArkmeCommonGroupPage } from '../common-groups.js'
export type { ArkmeCommonGroupPage } from '../common-groups.js'
import type { DshDirectoryDelta } from '../dsh-remote/account-session-directory.js'
export type { DshDirectoryDelta, DshDirectorySession } from '../dsh-remote/account-session-directory.js'
import type { DshAccountSessionCommandOptions, DshAccountSessionPage, DshAccountSessionHistory, DshAccountSessionCursor, DshSessionHistoryCursor } from '../dsh-remote/account-session-types.js'
export type { DshAccountSessionCommandOptions, DshAccountSessionOperation, DshAccountSession, DshAccountSessionPage, DshAccountSessionHistory, DshAccountSessionCursor, DshSessionHistoryCursor } from '../dsh-remote/account-session-types.js'
export type { HistorySyncStatus, HistorySyncState } from '../local-history-cloud-repair.js'
import type {
  ArkmeArchivePage,
  ArkmeArchiveState,
  ArkmeArchiveSetInput,
  ArkmeArchiveSetResult,
  ArkmeArchivedRecordPage,
  ArkmeArchivedRecordTopic,
  ArkmeRecordArchiveResult,
  ArkmeRecordArchiveState,
} from '../archive-contract.js'
export type {
  ArkmeArchivePage,
  ArkmeArchiveState,
  ArkmeArchiveEntry,
  ArkmeArchiveSetInput,
  ArkmeArchiveSetResult,
  ArkmeArchivePort,
  ArkmeRecordArchiveState,
  ArkmeArchivedRecordTopic,
  ArkmeArchivedRecordEntry,
  ArkmeArchivedRecordPage,
  ArkmeRecordArchiveResult,
  ArkmeRecordArchivePort,
} from '../archive-contract.js'
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'
import { ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS, ARKME_PROVIDER_CONTRACT_VERSION } from '../types.js'
import type { ArkmeDirectMessageAdmission } from '../direct-message-admission.js'
export type { ArkmeDirectMessageAdmission, ArkmeDirectMessageAdmissionPort } from '../direct-message-admission.js'
import { isArkmeBotAvatarRef } from '../bot-avatar-ref.js'
import type {
  ArkmeAiLetterItem,
  ArkmeAiLetterPage,
  ArkmeAiLetterUnread,
  ArkmeArrangementReorderInput,
  ArkmeArrangementReorderResult,
  ArkmeArrangementDetail,
  ArkmeArrangementListStatus,
  ArkmeArrangementMutationIntent,
  ArkmeArrangementMutationResult,
  ArkmeArrangementPage,
  ArkmeRecordingArrangementQuery,
  ArkmeRecordingArrangementPage,
  ArkmeArrangementReminderPage,
  ArkmeArrangementReminderSummary,
  ArkmeArrangementReminderToggleResult,
  ArkmeArrangementReminderWriteResult,
  ArkmeAuthSnapshot,
  ArkmeBackgroundSoundPreference,
  ArkmeCaptchaResult,
  ArkmeBotList,
  ArkmeBotMentionInput,
  ArkmeBotProvider,
  ArkmeBotSummary,
  ArkmeCalendarBucketPage,
  ArkmeCalendarDayRecordPage,
  ArkmeCalendarRecordCursor,
  ArkmeCallDetail,
  ArkmeCallHistoryOptions,
  ArkmeCallHistoryPage,
  ArkmeCallSummaryRetryResult,
  ArkmeCachedQueryResult,
  ArkmeCachedSnapshot,
  ArkmeContactAddResult,
  ArkmeContactSearchResult,
  ArkmeContactTeamSearchResult,
  ArkmeContentBlock,
  ArkmeFavoriteStickerList,
  ArkmeFavoriteStickerAddInput,
  ArkmeFavoriteStickerManageAction,
  ArkmeConversationMemberList,
  ArkmeConversationMemberPresentation, ArkmeConversationMemberPage,
  ArkmeConversationMemberCache,
  ArkmeConversationMemberRecordMode,
  ArkmeConversationMemberRecordPage,
  ArkmeCreateTextResult,
  ArkmeGroupMemberAddResult,
  ArkmeGroupSelfNickname,
  ArkmeGroupMemberRemoveResult,
  ArkmeGroupJoinRestrictionMutationResult,
  ArkmeGroupJoinRestrictionPage,
  ArkmeGroupAiPolishMutationResult,
  ArkmeGroupAiPolishRuleCandidate,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupAiPolishThreadMessage,
  ArkmeGroupMemberCandidateList,
  ArkmeGroupInvitePreview,
  ArkmeGroupMemberList,
  ArkmeGroupBotAddResult,
  ArkmeGroupBotCandidateList,
  ArkmeImagePayload,
  ArkmeImageSearchResult,
  ArkmeIdAvailabilitySnapshot,
  ArkmeIdMutationResult,
  ArkmeHumanMentionInput,
  ArkmeLongArticleDetail,
  ArkmeLongArticleImage,
  ArkmeLongArticleImageFailure,
  ArkmeLongArticlePublishInput,
  ArkmeLongArticleUpdateInput,
  ArkmeLongArticleDraft,
  ArkmeMessageReportResult,
  ArkmeMessageWithdrawalResult,
  ArkmeMessageReportType,
  ArkmeMessageCopyLinkExtendResult,
  ArkmeMessageCopyLinkResult,
  ArkmeMessageCopyLinkResolveResult,
  ArkmeSourceMessageExtendResult,
  ArkmeSourceMessageExtensionContext,
  ArkmeMessageReadReceiptDetail,
  ArkmeMessageReadReceiptQueryItem,
  ArkmeMessageReadReceiptSummaryList,
  ArkmeOfficialAuthorProfile,
  ArkmeOpenPrivateChatResult,
  ArkmePendingWrite,
  ArkmeRecordSearchResult,
  ArkmeRecordTagList,
  ArkmeRelatedRecordingEligibility,
  ArkmeRelatedRecordingPage,
  ArkmeRelatedRecordingPageOptions,
  ArkmePluginErrorBody,
  ArkmePluginOperation,
  ArkmePluginResponse,
  ArkmeProviderCapabilities,
  ArkmeProviderState,
  ArkmeRichSendInput,
  ArkmeRichBackgroundSoundInput,
  ArkmeSourceDirectory,
  ArkmeSourceItem,
  ArkmeSourceList,
  ArkmeSourceReadResult,
  ArkmeSourceSendResult,
  ArkmeTimelineCursor,
  ArkmeTimelineAroundPage,
  ArkmeTimelinePage,
  ArkmeTeamCreateItem,
  ArkmeTeamCreateResult,
  ArkmeTeamJoinItem,
  ArkmeTeamJoinResult,
  ArkmeTeamMemberPage,
  ArkmeTeamPage,
  ArkmeTeamResolution,
  ArkmeTeamResolveItem,
  ArkmeUserProfileSnapshot,
  ArkmeUserBanRecord,
  ArkmeUserBanSnapshot,
  ArkmeUploadedAsset,
  ArkmeWorldAuthorLabel,
  ArkmeWorldFeedPage,
  ArkmeWorldFeedItem,
  ArkmeWorldVoiceprintAvailability,
  ArkmeWorldVoiceprintInviteResult,
  ArkmeWorldVoiceprintPlaybackChunk,
  ArkmeWorldVoiceprintSocialContext,
  ArkmeWorldInteractionCreateResult,
  ArkmeWorldInteractionPage,
  ArkmeWorldRepliesPage,
  ArkmeWorldCommentNotificationPage,
  ArkmeWorldInteractionSummary,
  ArkmeWorldPublishFileAssetsInput,
  ArkmeWorldPublishResult,
  ArkmeWorldPublishTextInput,
} from '../types.js'
import type {
  ArkmeExtensionCatalogItem, ArkmeExtensionCatalogPage, ArkmeExtensionCatalogSort,
  ArkmeExtensionClassificationPage, ArkmeExtensionClassificationTree,
  ArkmeExtensionCompleteDeleteResult, ArkmeExtensionEnabledResult, ArkmeExtensionEnabledState, ArkmeExtensionIconMediaType,
  ArkmeExtensionIconResult, ArkmeExtensionInstallPreview, ArkmeExtensionPublishResult, ArkmeInstalledExtensionView,
  ArkmeNativeCapability,
  ArkmeExtensionAuditResult,
  ArkmeExtensionMetadataUpdateInput,
  ArkmeExtensionPreviewGallery, ArkmeExtensionPreviewMediaType,
  ArkmeExtensionReviewCreateInput,
  ArkmeExtensionReviewCreateResult,
  ArkmeExtensionReviewItem,
  ArkmeExtensionReviewPage,
  ArkmeExtensionRatingSummary,
	ArkmeExtensionShare,
	ArkmeSharedExtensionDetail,
	ArkmeExtensionSource,
} from '../extensions/types.js'
import type { ArkmeMyExtensionPage, ArkmeMyExtensionPublishInput } from '../extensions/owned-types.js'
import { normalizeGitHubRepositoryURL } from '../extensions/source.js'
import type { ArkmeFilePolicy, ArkmeLocalFile, ArkmeFileSendInput, ArkmeFileSendTask, ArkmeFileReception } from '../file-transfer-contract.js'
export type { ArkmeFileBackgroundSoundInput, ArkmeFileOpenResult, ArkmeFilePolicy, ArkmeLocalFile, ArkmeFileProgress, ArkmeFileSendInput, ArkmeFileSendTask, ArkmeFileReception } from '../file-transfer-contract.js'
import type { ArkmeLinkMetadata } from '../link-metadata.js'

export type { ArkmeLinkMetadata } from '../link-metadata.js'

export type {
  ArkmeAiLetterItem,
  ArkmeAiLetterPage,
  ArkmeAiLetterUnread,
  ArkmeArrangementDetail,
  ArkmeArrangementItem,
  ArkmeArrangementListStatus,
  ArkmeArrangementMutationIntent,
  ArkmeArrangementMutationOutcome,
  ArkmeArrangementMutationResult,
  ArkmeArrangementPage,
  ArkmeRecordingArrangementQuery,
  ArkmeRecordingArrangementPage,
  ArkmeArrangementReminderEvent,
  ArkmeArrangementReminderPage,
  ArkmeArrangementReminderSummary,
  ArkmeArrangementReminderToggleResult,
  ArkmeArrangementReminderWriteResult,
  ArkmeArrangementStatus,
  ArkmeAuthSnapshot,
  ArkmeBackgroundSoundPreference,
  ArkmeBotProvider,
  ArkmeBotStatus,
  ArkmeBotSummary,
  ArkmeCalendarBucketDay,
  ArkmeCalendarBucketPage,
  ArkmeCalendarDayRecordPage,
  ArkmeCalendarRecordCursor,
  ArkmeCalendarRecordItem,
  ArkmeCallDetail,
  ArkmeCallHistoryItem,
  ArkmeCallHistoryOptions,
  ArkmeCallHistoryPage,
  ArkmeCallMediaType,
  ArkmeCallParticipant,
  ArkmeCallRecentContact,
  ArkmeCallSummaryRetryResult,
  ArkmeCallSummaryStatus,
  ArkmeCallTranscriptSegment,
  ArkmeCachedQueryResult,
  ArkmeCachedSnapshot,
  ArkmeContactAddResult,
  ArkmeContactIdentifierKind,
  ArkmeContactSearchResult,
  ArkmeContactTeamSearchResult,
  ArkmeContentBlock,
  ArkmeFavoriteSticker,
  ArkmeFavoriteStickerList,
  ArkmeFavoriteStickerAddInput,
  ArkmeFavoriteStickerManageAction,
  ArkmeContentKind,
  ArkmeConversationMemberItem,
  ArkmeConversationMemberList,
  ArkmeConversationMemberPresentation, ArkmeConversationMemberPage,
  ArkmeConversationMemberCache,
  ArkmeConversationMemberRecordMode,
  ArkmeConversationMemberRecordPage,
  ArkmeCreateTextResult,
  ArkmeGroupMemberAddItemResult,
  ArkmeGroupMemberAddResult,
  ArkmeGroupSelfNickname,
  ArkmeGroupMemberRemoveResult,
  ArkmeGroupJoinRestrictionMutationResult,
  ArkmeGroupJoinRestrictionPage,
  ArkmeGroupMemberAddStatus,
  ArkmeGroupAiPolishMutationResult,
  ArkmeGroupAiPolishRule,
  ArkmeGroupAiPolishRuleCandidate,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupAiPolishThreadMessage,
  ArkmeGroupMemberCandidate,
  ArkmeGroupMemberCandidateList,
  ArkmeGroupMemberItem,
  ArkmeGroupMemberList,
  ArkmeGroupBotAddResult,
  ArkmeGroupBotCandidate,
  ArkmeGroupBotCandidateList,
  ArkmeGroupAvatarFallback,
  ArkmeGroupAvatarPresentation,
  ArkmeGroupAvatarSlot,
  ArkmeImageMediaType,
  ArkmeImagePayload,
  ArkmeImageSearchItem,
  ArkmeImageSearchResult,
  ArkmeIdAvailabilityReason,
  ArkmeIdAvailabilitySnapshot,
  ArkmeIdMutationResult,
  ArkmeHumanMentionInput,
  ArkmeLongArticleDetail,
  ArkmeLongArticleImage,
  ArkmeLongArticleImageFailure,
  ArkmeLongArticlePublishInput,
  ArkmeLongArticleUpdateInput,
  ArkmeLongArticleDraft,
  ArkmeMessageReportResult,
  ArkmeMessageWithdrawalResult,
  ArkmeMessageReportType,
  ArkmeMessageCopyLinkExtendResult,
  ArkmeMessageCopyLinkResult,
  ArkmeMessageCopyLinkAccessMode,
  ArkmeMessageCopyLinkMediaItem,
  ArkmeMessageCopyLinkPresentationNode,
  ArkmeMessageCopyLinkResolveResult,
  ArkmeMessageCopyLinkSnapshotItem,
  ArkmeMessageCopyLinkSourceAnchor,
  ArkmeMessageCopyLinkStructuredContent,
  ArkmeSourceMessageExtendResult,
  ArkmeSourceMessageExtensionContext,
  ArkmeMessageReadReceiptDetail,
  ArkmeMessageReadReceiptMember,
  ArkmeMessageReadReceiptQueryItem,
  ArkmeMessageReadReceiptStatus,
  ArkmeMessageReadReceiptSummary,
  ArkmeMessageReadReceiptSummaryList,
  ArkmeOfficialAuthorProfile,
  ArkmePendingWrite,
  ArkmeRecordTagList,
  ArkmeRelatedRecordingEligibility,
  ArkmeRelatedRecordingItem,
  ArkmeRelatedRecordingMonthBucket,
  ArkmeRelatedRecordingPage,
  ArkmeRelatedRecordingPageOptions,
  ArkmeRelatedRecordingPageState,
  ArkmeRelatedRecordingParticipant,
  ArkmeRelatedRecordingSpeaker,
  ArkmeProviderCapabilities,
  ArkmeProviderState,
  ArkmeRichSendInput,
  ArkmeRichBackgroundSoundInput,
  ArkmeSourceDirectory,
  ArkmeSourceItem,
  ArkmeSourceKind,
  ArkmeSourceList,
  ArkmeSourceReadResult,
  ArkmeSourceSendResult,
  ArkmeTimelineCursor,
  ArkmeTimelineAroundPage,
  ArkmeTimelineItem,
  ArkmeForwardRecordsPreview,
  ArkmeForwardRecordPreviewItem,
  ArkmeForwardTranscriptSegment,
  ArkmeTimelinePage,
  ArkmeTeam,
  ArkmeTeamCreateItem,
  ArkmeTeamCreateRejectReason,
  ArkmeTeamCreateResult,
  ArkmeTeamIdentityState,
  ArkmeTeamJoinItem,
  ArkmeTeamJoinRejectReason,
  ArkmeTeamJoinResult,
  ArkmeTeamMember,
  ArkmeTeamMemberPage,
  ArkmeTeamMembershipState,
  ArkmeTeamPage,
  ArkmeTeamResolution,
  ArkmeTeamResolveItem,
  ArkmeTeamRole,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
  ArkmeUserBanRecord,
  ArkmeUserBanSnapshot,
  ArkmeUploadedAsset,
  ArkmeWorldFeedItem,
  ArkmeWorldInteractionCreateResult,
  ArkmeWorldInteractionItem,
  ArkmeWorldInteractionPage,
  ArkmeWorldRepliesPage,
  ArkmeWorldCommentNotificationPage,
  ArkmeWorldInteractionSummary,
  ArkmeWorldFeedPage,
  ArkmeWorldVoiceprintAvailability,
  ArkmeWorldVoiceprintAvailabilityItem,
  ArkmeWorldVoiceprintInviteResult,
  ArkmeWorldVoiceprintPlaybackChunk,
  ArkmeWorldVoiceprintSocialContext,
  ArkmeWorldVoiceprintSocialRelation,
  ArkmeWorldVoiceprintSocialRelationType,
  ArkmeSelfRecordItem,
  ArkmeSelfRecordList,
  ArkmeSelfSummary,
} from '../types.js'
export type { ArkmeMyExtensionItem, ArkmeMyExtensionPage, ArkmeMyExtensionPublishInput,
  ArkmeExtensionPublishArtifactKind, ArkmeExtensionPublishRoute, ArkmeMyExtensionPublishState,
  ArkmeMyExtensionState, ArkmeMyExtensionWarning,
} from '../extensions/owned-types.js'
export type {
  ArkmeExtensionCatalogItem,
  ArkmeExtensionCatalogPage,
  ArkmeExtensionAuditResult,
  ArkmeExtensionCompleteDeleteResult,
  ArkmeExtensionEnabledResult,
  ArkmeExtensionEnabledState,
  ArkmeExtensionIconMediaType,
  ArkmeExtensionIconResult,
  ArkmeExtensionInstallPreview,
  ArkmeExtensionUnavailableView,
  ArkmeExtensionMetadataUpdateInput,
  ArkmeExtensionPreviewGallery,
  ArkmeExtensionPreviewItem,
  ArkmeExtensionPreviewMediaType,
  ArkmeInstalledExtensionView,
  ArkmeNativeCapability,
  ArkmeExtensionRatingSummary,
  ArkmeExtensionReviewAvatarFallback,
  ArkmeExtensionReviewCreateInput,
  ArkmeExtensionReviewCreateResult,
  ArkmeExtensionReviewItem,
  ArkmeExtensionReviewPage,
	ArkmeExtensionPublishResult,
	ArkmeExtensionShare,
	ArkmeSharedExtensionDetail,
	ArkmeExtensionSource,
	ArkmeExtensionPublisherRole,
} from '../extensions/types.js'
export { ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE } from '../extensions/types.js'
export { ARKME_PROVIDER_CONTRACT_VERSION } from '../types.js'
export type {
  DshRemoteCapability,
  DshRemoteStatus,
} from '../dsh-remote/types.js'
import type { DshRemoteStatus } from '../dsh-remote/types.js'
export type { OpenApiMcpStatus } from '../openapi-mcp/types.js'
export type { ExternalAiBucket, ExternalAiGrant, ExternalAiGrantPage, ExternalAiPlatform } from '../external-ai.js'
import type { OpenApiMcpStatus } from '../openapi-mcp/types.js'
export type {
  ArkmeOutgoingCallFailureCode,
  ArkmeOutgoingCallMediaType,
  ArkmeOutgoingCallToolResult,
} from '../outgoing-call-contract.js'

const DEFAULT_ROUTE = '/arkme-self/api'
export type { ArkmeMembership, ArkmeMembershipCatalog, ArkmeMembershipProduct } from '../types.js'
export type { ArkmeAccountRecordingUsage, ArkmeAccountStorageUsage, ArkmeAccountTokenUsage, ArkmeAccountVoiceUsage, ArkmeRecordingKind, ArkmeRecordingUsageBreakdown, ArkmeStorageBreakdown, ArkmeStorageCategory } from '../account-usage.js'
export type { ArkmeUsageTokens, ArkmeTokenUsageSummary, ArkmeTokenUsageOperation, ArkmeTokenUsageCall, ArkmeTokenUsagePage, ArkmeTokenUsageQuery } from '../account-usage-details.js'
export type { ArkmeDeletedRecord, ArkmeDeletedRecordPage, ArkmeExportPreflight, ArkmeExportSelection, ArkmeRangeExportPreview } from '../data-management.js'

function expectedUserIdHeaders(expectedUserId: number | undefined): Record<string, string> {
  if (expectedUserId === undefined) return {}
  if (!Number.isSafeInteger(expectedUserId) || expectedUserId <= 0) {
    throw new TypeError('Arkme expected user ID must be a positive safe integer')
  }
  return { 'X-Arkme-Expected-User-Id': String(expectedUserId) }
}

function expectedUserIdParam(expectedUserId: number | undefined): { expectedUserId: number } | Record<string, never> {
  if (expectedUserId === undefined) return {}
  expectedUserIdHeaders(expectedUserId)
  return { expectedUserId }
}

export class ArkmeClientError extends Error {
  constructor(readonly body: ArkmePluginErrorBody) {
    super(body.message)
    this.name = 'ArkmeClientError'
  }
}

export type { ArkmeExtensionPublishPage } from '../extensions/types.js'

/** Transport scheduling hints; never part of the Host operation payload. */
export interface ArkmeSdkTransportOptions {
  priority?: 'high' | 'low' | 'auto'
  /** Host admission hint for allowlisted reads; does not change authorization or write ordering. */
  readPriority?: 'interactive' | 'background'
  /** @internal Loopback directory timing correlation. */
  directoryTraceId?: string
  historyTrace?: { id: string; response(status: number, serverTiming: string | null): void }
  /** @internal Signals browser queue entry and actual remote transport start (immediately before fetch). */
  transportLifecycle?: { onQueueEnter?(): void; onTransportStart?(): void }
}

export interface ArkmeSdkOptions {
  route?: string
  fetchImpl?: typeof fetch
}

export interface ArkmeSearchOptions {
  limit?: number
  beforeMillis?: number
  syncAll?: boolean
}

export interface ArkmeImageListOptions {
  limit?: number
  cursor?: string
  signal?: AbortSignal
}

export interface ArkmeSubscribeOptions {
  intervalMs?: number
  immediate?: boolean
  onError?: (error: unknown) => void
}

function safeSdkCallDetail(detail: ArkmeCallDetail): ArkmeCallDetail {
  if (detail.videoRecord === undefined) return detail
  return {
    ...detail,
    videoRecord: {
      available: detail.videoRecord.available,
      source: detail.videoRecord.source,
    },
  }
}

export class ArkmeSdk {
  private async requireRealtimeDictation(signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.realtimeDictationV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持实时听写，请升级', retryable: false })
  }
  async realtimeDictation(request: RealtimeDictationRequest, signal?: AbortSignal): Promise<RealtimeDictationSnapshot> {
    await this.requireRealtimeDictation(signal)
    return await this.call('dictation.realtime', { request }, signal)
  }
  async openRealtimeDictation(options: RealtimeDictationOptions): Promise<RealtimeDictationHandle> {
    await this.requireRealtimeDictation(options.signal)
    return await connectRealtimeDictation(this.route, options)
  }

  private async requireTranscriptViews(signal?:AbortSignal) {
    if((await this.capabilities(signal)).features.personalTranscriptViewsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持跨设备个人转写更正，请升级',retryable:false})
  }
  async transcriptViewCapabilities(signal?:AbortSignal):ReturnType<TranscriptViewPort['transcriptViewCapabilities']> {await this.requireTranscriptViews(signal);return this.call('transcript.views.capabilities',{},signal)}
  async readTranscriptViews(accountKey:string,scope:string,items:Parameters<TranscriptViewPort['readTranscriptViews']>[2],signal?:AbortSignal):ReturnType<TranscriptViewPort['readTranscriptViews']>{await this.requireTranscriptViews(signal);return this.call('transcript.views.read',{accountKey,scope,items},signal)}
  async changeTranscriptView(accountKey:string,ref:string,command:Parameters<TranscriptViewPort['changeTranscriptView']>[2],signal?:AbortSignal):ReturnType<TranscriptViewPort['changeTranscriptView']>{await this.requireTranscriptViews(signal);return this.call('transcript.views.change',{accountKey,ref,command},signal)}
  async transcriptViewReceipt(accountKey:string,operationId:string,signal?:AbortSignal):ReturnType<TranscriptViewPort['transcriptViewReceipt']>{await this.requireTranscriptViews(signal);return this.call('transcript.views.receipt',{accountKey,operationId},signal)}
  async savedTranscriptViews(accountKey:string,ref:string,after?:string,signal?:AbortSignal):ReturnType<TranscriptViewPort['savedTranscriptViews']>{await this.requireTranscriptViews(signal);return this.call('transcript.views.saved',{accountKey,ref,after},signal)}
  async importLocalTranscriptView(accountKey:string,scope:string,item:Parameters<TranscriptViewPort['importLocalTranscriptView']>[2],operationId:string,signal?:AbortSignal):ReturnType<TranscriptViewPort['importLocalTranscriptView']>{await this.requireTranscriptViews(signal);return this.call('transcript.views.import',{accountKey,scope,item,operationId},signal)}
  observeTranscriptViews(accountKey:string,scope:string,items:Parameters<TranscriptViewPort['readTranscriptViews']>[2],onChange:(entries:Awaited<ReturnType<TranscriptViewPort['readTranscriptViews']>>)=>void,onError:(error:unknown)=>void,signal?:AbortSignal):()=>void {
    const controller=new AbortController(),scoped=AbortSignal.any([controller.signal,this.requestLifetime.signal,...(signal?[signal]:[])])
    let timer:ReturnType<typeof setTimeout>|undefined
    const snapshots:Awaited<ReturnType<TranscriptViewPort['readTranscriptViews']>>={}
    const read=async()=>{try{const watched=items.map(item=>({...item,...(snapshots[item.id]?{knownRevision:snapshots[item.id]!.revision,knownOriginalVersion:snapshots[item.id]!.originalVersion,...(snapshots[item.id]!.pendingCommand?{knownPendingOperationId:snapshots[item.id]!.pendingCommand!.operation_id}:{})}:{})}));const entries=await this.readTranscriptViews(accountKey,scope,watched,scoped);if(!scoped.aborted){Object.assign(snapshots,entries);if(Object.keys(entries).length||!items.length)onChange({...snapshots})}}catch(error){if(!scoped.aborted)onError(error)}finally{if(!scoped.aborted){timer=setTimeout(()=>{void read()},15000);(timer as {unref?:()=>void}).unref?.()}}}
    const dispose=()=>{if(timer)clearTimeout(timer);controller.abort()};scoped.addEventListener('abort',()=>{if(timer)clearTimeout(timer)},{once:true});if(!scoped.aborted)void read();return dispose
  }

  async nativeAnnotationCapabilities(signal?: AbortSignal): Promise<NativeAnnotationCapabilities> { return await this.call('native-chat.annotations', { request: { action: 'capabilities' } }, signal) }
  async nativeAnnotationContexts(targets: NativeAnnotationTarget[], signal?: AbortSignal): Promise<NativeAnnotationContext[]> { return await this.call('native-chat.annotations', { request: { action: 'contexts', targets } }, signal) }
  async listNativeAnnotations(messageRefs: string[], signal?: AbortSignal): Promise<NativeAnnotationSnapshot[]> { return await this.call('native-chat.annotations', { request: { action: 'list', messageRefs } }, signal) }
  async changeNativeAnnotation(request: Extract<NativeAnnotationRequest, { action: 'add' | 'remove' }>, signal?: AbortSignal): Promise<NativeAnnotationSnapshot> { return await this.call('native-chat.annotations', { request }, signal) }
  observeNativeAnnotations(messageRefs: string[], onChange: (rows: NativeAnnotationSnapshot[]) => void, onError: (error: unknown) => void, signal?: AbortSignal): () => void {
    const controller = new AbortController()
    const scoped = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try { const rows = await this.listNativeAnnotations(messageRefs, scoped); if (!scoped.aborted) onChange(rows) }
      catch (error) { if (!scoped.aborted) onError(error) }
      finally { if (!scoped.aborted) { timer = setTimeout(() => { void read() }, 15000); (timer as { unref?: () => void }).unref?.() } }
    }
    const dispose = () => { if (timer) clearTimeout(timer); controller.abort() }
    scoped.addEventListener('abort', () => { if (timer) clearTimeout(timer) }, { once: true })
    if (!scoped.aborted) void read()
    return dispose
  }

  private readonly route: string
  private readonly fetchImpl: typeof fetch

  constructor(options: ArkmeSdkOptions = {}) {
    const route = options.route ?? DEFAULT_ROUTE
    if (!/^\/[A-Za-z0-9/_-]+$/.test(route) || route.startsWith('//')) {
      throw new TypeError('Arkme SDK route must be a same-origin absolute path')
    }
    this.route = route
    // Browser fetch is a Web IDL method whose receiver must remain the global object.
    // Storing it unbound and later calling this.fetchImpl(...) makes the SDK instance
    // the receiver and Chrome rejects the call with "Illegal invocation".
    const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.fetchImpl = async (input, init) => {
      try { return await fetchImpl(input, init) }
      catch (error) {
        if (init?.signal?.aborted || !(error instanceof TypeError)) throw error
        throw new ArkmeClientError({ code: 'local-network-unavailable',
          message: '无法连接本机插件，请确认插件正在运行后重试', retryable: true })
      }
    }
  }

  private async requireArkoLifecycle(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.arkoLifecycleV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持消息删除与恢复，请升级', retryable: false })
  }
  async arkoLifecycle(messageRefs: readonly string[] = [], signal?: AbortSignal): Promise<ArkmeArkoLifecycleSnapshot> {
    await this.requireArkoLifecycle(signal)
    return this.call('arko.lifecycle.query', { messageRefs }, signal)
  }
  async arkoChangeLifecycle(command: ArkmeArkoLifecycleCommand, signal?: AbortSignal): Promise<ArkmeArkoLifecycleResult> {
    await this.requireArkoLifecycle(signal)
    return this.call('arko.lifecycle.change', { ...command }, signal)
  }
  async arkoRecentlyDeleted(cursor?: string, signal?: AbortSignal): Promise<ArkmeArkoDeletedPage> {
    await this.requireArkoLifecycle(signal)
    return this.call('arko.deleted', { ...(cursor ? { cursor } : {}) }, signal)
  }
  private readonly requestLifetime = new AbortController()
  /** Cancels managed exports, storage observations, account model/statistics requests and selected-text requests. Other subscriptions return their own disposers. */
  dispose(): void { this.requestLifetime.abort() }
  async recordExportPreflight(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeExportPreflight> {
    signal = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    if ((await this.capabilities(signal)).features.recordExportV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前版本不支持完整导出，请升级', retryable: false })
    return this.call('data.export.preflight', { expectedAccountScope }, signal)
  }
  async exportRecords(options: ArkmeRecordExportOptions, signal?: AbortSignal, onProgress?: (value: ArkmeRecordExportProgress) => void): Promise<ArkmeRecordExport> {
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    if ((await this.capabilities(scoped)).features.recordExportV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前版本不支持完整导出，请升级', retryable: false })
    const result = await this.exportWithProgress<ArkmeRecordExport>('data.export', { ...options }, scoped, onProgress)
    if (result.accountScope !== options.expectedAccountScope || typeof result.quotaFinalized !== 'boolean') throw new ArkmeClientError({ code: 'local-response-invalid', message: '导出响应无效', retryable: false })
    if(options.destinationRef && (result.kind!=='directory'||result.directoryRef!==options.destinationRef||!Number.isSafeInteger(result.count)||result.count<0))throw new ArkmeClientError({code:'local-response-invalid',message:'目录导出响应无效',retryable:false})
    return result
  }
  async pickRecordExportDirectory(expectedAccountScope:string,signal?:AbortSignal):Promise<{accountScope:string;canceled:boolean;destinationRef?:string;displayName?:string;displayPath?:string}>{
    const value=await this.call<{accountScope:string;canceled:boolean;destinationRef?:string;displayName?:string;displayPath?:string}>('data.export.directory.pick',{expectedAccountScope},signal)
    if(value.accountScope!==expectedAccountScope||typeof value.canceled!=='boolean')throw new ArkmeClientError({code:'local-response-invalid',message:'目录选择响应无效',retryable:false})
    return value
  }
  async openRecordExportDirectory(expectedAccountScope:string,destinationRef:string,signal?:AbortSignal){return this.call('data.export.directory.open',{expectedAccountScope,destinationRef},signal)}
  async previewRecordExport(expectedAccountScope: string, selection: ArkmeExportSelection, orderKind: 1 | 2, signal?: AbortSignal, destinationRef?:string, options?: { directory?: boolean; refresh?: boolean }): Promise<ArkmeRangeExportPreview> {
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    const result = await this.call<ArkmeRangeExportPreview>('data.export.range.preview', { expectedAccountScope, selection, orderKind, ...(destinationRef?{destinationRef}:{}), directory: options?.directory, refresh: options?.refresh }, scoped)
    if (result.accountScope !== expectedAccountScope || result.supported !== true) throw new ArkmeClientError({ code: 'local-response-invalid', message: '导出范围响应无效', retryable: false })
    return result
  }
  async confirmRecordExportSaved(expectedAccountScope: string, confirmationRef: string, signal?: AbortSignal): Promise<{ accountScope: string; chainVersion: number; savedAtMillis: number }> {
    signal = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    const result = await this.call<{ accountScope: string; chainVersion: number; savedAtMillis: number }>('data.export.saved', { expectedAccountScope, confirmationRef, confirmed: true }, signal)
    if (result.accountScope !== expectedAccountScope) throw new ArkmeClientError({ code: 'local-response-invalid', message: '保存确认响应无效', retryable: false })
    return result
  }
  private async requireArkoHistory(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.arkoHistoryReadsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持 Arko 历史读取，请升级', retryable: false })
  }
  async arkoInteractions(query: import('../arko-timeline-contract.js').ArkmeArkoInteractionQuery = {}, signal?: AbortSignal): Promise<import('../arko-timeline-contract.js').ArkmeArkoInteractionPage> {
    await this.requireArkoTimeline(signal); return this.call('arko.interactions', { ...query }, signal)
  }
  async arkoInteractionOpen(interactionRef: string, signal?: AbortSignal): Promise<import('../arko-timeline-contract.js').ArkmeArkoInteractionTarget> {
    await this.requireArkoTimeline(signal); return this.call('arko.interaction.open', { interactionRef }, signal)
  }
  async arkoTimelineCache(accountScope: string, value?: import('../arko-timeline-contract.js').ArkmeArkoTimelineCache): Promise<import('../arko-timeline-contract.js').ArkmeArkoTimelineCache | undefined> {
    await this.requireArkoTimeline(); return (await this.call<import('../arko-timeline-contract.js').ArkmeArkoTimelineCache | null>('arko.timeline.cache', { accountScope, ...(value ? { value } : {}) })) ?? undefined
  }
  private async requireArkoTimeline(signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.arkoInteractionTimelineV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持 Arko 互动时间线，请升级', retryable: false })
  }
  async arkoMessages(query: ArkmeArkoHistoryQuery = {}, signal?: AbortSignal): Promise<ArkmeArkoMessagePage> {
    await this.requireArkoHistory(signal)
    return this.call('arko.messages', { ...query }, signal)
  }
  async arkoSearch(query: ArkmeArkoSearchQuery, signal?: AbortSignal): Promise<ArkmeArkoSearchPage> {
    await this.requireArkoHistory(signal)
    return this.call('arko.search', { ...query }, signal)
  }
  async arkoContext(query: ArkmeArkoContextQuery, signal?: AbortSignal): Promise<ArkmeArkoContextWindow> {
    await this.requireArkoHistory(signal)
    return this.call('arko.context', { ...query }, signal)
  }
  async arkoExport(signal?: AbortSignal, onProgress?: (progress: ArkmeArkoExportProgress) => void): Promise<ArkmeArkoExport> {
    await this.requireArkoHistory(signal)
    return this.exportWithProgress<ArkmeArkoExport>('arko.export', {}, signal, onProgress)
  }
  private async exportWithProgress<T extends ArkmeArkoExport>(operation: 'arko.export' | 'data.export', params: Record<string, unknown>, signal?: AbortSignal, onProgress?: (value: ArkmeRecordExportProgress) => void): Promise<T> {
    if (!onProgress) return this.call(operation, params, signal)
    const response = await this.fetchImpl(this.route, { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify({ operation, params }), ...(signal ? { signal } : {}) })
    const invalid = () => new ArkmeClientError({ code: 'local-response-invalid', message: '导出响应不完整，请重试', retryable: true })
    if (!response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
      let failure: ArkmePluginResponse<unknown>
      try { failure = await response.json() as ArkmePluginResponse<unknown> } catch { throw invalid() }
      if (!failure.ok) throw new ArkmeClientError(failure.error)
      throw invalid()
    }
    if (!response.body) throw invalid()
    const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = '', wireBytes = 0, count = 0, result: ArkmeArkoExport | undefined
    try {
      while (true) {
        signal?.throwIfAborted()
        const part = await reader.read()
        signal?.throwIfAborted()
        if (part.done) break
        wireBytes += part.value.byteLength
        if (wireBytes > 2 * 1024 * 1024) throw invalid()
        pending += decoder.decode(part.value, { stream: true })
        let newline: number
        while ((newline = pending.indexOf('\n')) >= 0) {
          if (newline > 16 * 1024 || result) throw invalid()
          const line = pending.slice(0, newline); pending = pending.slice(newline + 1)
          const frame = JSON.parse(line) as { kind?: string; count?: number; phase?: ArkmeRecordExportProgress['phase']; value?: ArkmeArkoExport & { kind?: string }; error?: ArkmePluginErrorBody }
          if (frame.kind === 'error' && frame.error) throw new ArkmeClientError(frame.error)
          if (frame.kind === 'progress' && Number.isSafeInteger(frame.count) && frame.count! >= count) {
            count = frame.count!
            if (operation === 'data.export' && frame.phase !== undefined && !['preparing', 'syncing', 'writing', 'confirming'].includes(frame.phase)) throw invalid()
            try { onProgress({ count, ...(operation === 'data.export' && frame.phase !== undefined ? { phase: frame.phase } : {}) }) } catch { /* A view observer cannot disrupt the owner. */ }
          } else if (frame.kind === 'result' && frame.value && Number.isSafeInteger(frame.value.count) && frame.value.count >= 0
            && (frame.value.count >= count || operation === 'data.export' && typeof params.destinationRef === 'string' && frame.value.kind === 'directory')
            && typeof frame.value.fileRef === 'string' && typeof frame.value.fileName === 'string') result = frame.value
          else throw invalid()
        }
        if (pending.length > 16 * 1024) throw invalid()
      }
      if (decoder.decode() !== '' || pending !== '' || !result) throw invalid()
      return result as T
    } catch (error) {
      if (error instanceof ArkmeClientError || signal?.aborted) throw error
      throw invalid()
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  }
  async relationPage(query: Omit<ExploreQuery,'module'> = {}, signal?: AbortSignal): Promise<ExplorePage> {
    if ((await this.capabilities(signal)).features.relationPages !== true) throw new Error('当前 Provider 不支持关系分页')
    return this.call('relations.list',{...query},signal)
  }
  async relationRecords(query: {ref:string;cursor?:string}, signal?: AbortSignal): Promise<ExploreDetail> {
    if ((await this.capabilities(signal)).features.relationPages !== true) throw new Error('当前 Provider 不支持关系分页')
    return this.call('relations.records',{...query},signal)
  }
  private async requireArkoImages(signal?:AbortSignal):Promise<void> {
    if ((await this.capabilities(signal)).features.arkoImagesV1!==true) throw new Error('当前 Provider 不支持可靠 Arko 图文输入')
  }
  async arkoModels(signal?:AbortSignal):Promise<ArkmeArkoModelCatalog> {
    await this.requireArkoImages(signal);return this.call('arko.models',{},signal)
  }
  /** Explicit human instruction. Images are owned staged file refs, never paths or URLs. */
  async arkoAsk(text:string,options:ArkmeArkoAskOptions={},signal?:AbortSignal):Promise<ArkmeArkoAskResult> {
    await this.requireArkoImages(signal);return this.call('arko.ask',{text,...options},signal)
  }
  async arkoPendingTurns(signal?:AbortSignal):Promise<ArkmeArkoPendingTurn[]> {
    await this.requireArkoImages(signal);return this.call('arko.pending.read',{},signal)
  }
  async arkoResumeTurn(clientTurnUid:string,signal?:AbortSignal):Promise<ArkmeArkoAskResult> {
    const turn=(await this.arkoPendingTurns(signal)).find(turn=>turn.clientTurnUid===clientTurnUid)
    if (!turn) throw new Error('待确认 Arko 消息不存在或账号已切换')
    return this.arkoAsk(turn.text,{sessionId:turn.sessionId,clientTurnUid:turn.clientTurnUid,expectedUserId:turn.userId,
      ...(turn.images ? {imageFileRefs:turn.images.map(file=>file.fileRef)} : {}),
      ...(turn.inputFile ? {inputFileRef:turn.inputFile.fileRef} : {}),
      ...(turn.modelRouteKey ? {modelRouteKey:turn.modelRouteKey} : {}),
      ...(turn.replyToRunUid ? {replyToRunUid:turn.replyToRunUid,replyToAssistantMsgId:turn.replyToAssistantMsgId!} : {})},signal)
  }
  async arkoHistory(limit=50,offset=0,signal?:AbortSignal):Promise<ArkmeArkoHistoryPage> {
    await this.requireArkoImages(signal);return this.call('arko.history',{limit,offset},signal)
  }
  async arkoRunStatus(sessionId:number,runUid:string,signal?:AbortSignal):Promise<ArkmeArkoRunStatus> {
    await this.requireArkoImages(signal);return this.call('arko.run.status',{sessionId,runUid},signal)
  }

  /** Explicit user command; idempotently starts recognition for the current account/day. */
  async startRecordingEntities(query: RecordingEntityStartQuery, signal?: AbortSignal): Promise<RecordingEntityStartResult> {
    if ((await this.capabilities(signal)).features.recordingEntityStart !== true) throw new Error('当前 Provider 不支持开始实体识别')
    return this.call('recordings.entities.start', { ...query }, signal)
  }

  /** Existing recognition for one recording day. Does not start an extraction job. */
  async recordingEntities(query: RecordingEntityQuery, signal?: AbortSignal): Promise<RecordingEntityDay> {
    if ((await this.capabilities(signal)).features.recordingEntities !== true) throw new Error('当前 Provider 不支持录音实体')
    return this.call('recordings.entities', { ...query }, signal)
  }

  /** Account-bound mention page; refresh the list when its opaque reference becomes stale. */
  async recordingPersonReferences(query: RecordingPersonReferencesQuery, signal?: AbortSignal): Promise<RecordingPersonReferences> {
    if ((await this.capabilities(signal)).features.recordingPersonReferences !== true) throw new Error('当前 Provider 不支持录音人物指代')
    return this.call('recordings.person-references', { ...query }, signal)
  }

  async recordingEntityOccurrences(query: RecordingEntityOccurrenceQuery, signal?: AbortSignal): Promise<RecordingEntityOccurrences> {
    if ((await this.capabilities(signal)).features.recordingEntities !== true) throw new Error('当前 Provider 不支持录音实体')
    return this.call('recordings.entities.occurrences', { ...query }, signal)
  }

  async offlineContext(input:OfflineContextRequest,signal?:AbortSignal):ReturnType<OfflineContextPort['offlineContext']> {
    if((await this.capabilities(signal)).features.offlineContextV1!==true)throw new Error('当前服务不支持录音聊天上下文')
    return this.call('offline-context',input,signal)
  }
  async recordingStrategies<T extends import('../recording-strategy-contract.js').RecordingStrategyRequest>(input: T, signal?: AbortSignal): Promise<import('../recording-strategy-contract.js').RecordingStrategyResponse<T>> {
    const features = (await this.capabilities(signal)).features
    if (input.action === 'recordings') {
      if (features.recordingStrategyRecordingsV1 !== true) throw new Error('当前 Provider 不支持按日期选择策略对比录音')
    } else if (input.action === 'preference' || input.action === 'preference-set') {
      if (features.recordingProcessingPreferenceV1 !== true) throw new Error('当前 Provider 不支持统一录音处理设置')
    } else if (features.recordingStrategiesV1 !== true) throw new Error('当前 Provider 不支持录音策略对比')
    return this.call(input.action === 'start' ? 'recordings.strategies.start' : input.action === 'preference-set' ? 'recordings.strategies.preference.set' : 'recordings.strategies', { ...input }, signal)
  }
  async recordingDeliveryPage(input: RecordingDeliveryQuery, signal?: AbortSignal): Promise<RecordingDeliveryPage> {
    const query = recordingDeliveryQuery(input)
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordingDeliveryV1 !== true) throw new Error('当前服务不支持录音接收查询')
    const page = await this.call<RecordingDeliveryPage>('recordings.delivery.page', { ...query }, scoped)
    scoped.throwIfAborted()
    return page
  }

  async recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal): Promise<RecordingFileStoragePage> {
    const sessionRefs = recordingStorageSessionRefs(input.sessionRefs)
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordingFileStorageV1 !== true) throw new Error('当前服务不支持录音存储统计')
    scoped.throwIfAborted()
    const page = await this.call<RecordingFileStoragePage>('recordings.files.storage', { sessionRefs }, scoped)
    scoped.throwIfAborted()
    return page
  }

  async recordingAnalysis(input: import('../recording-analysis-contract.js').RecordingAnalysisInput, signal?: AbortSignal): Promise<import('../recording-analysis-contract.js').RecordingAnalysisResult> {
    if ((await this.capabilities(signal)).features.recordingAnalysisV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持录音模型执行与原任务继续，请升级', retryable: false })
    return this.call('recordings.analysis', input, signal)
  }

  async recordingFavorites<T extends RecordingFavoriteRequest>(input: T, signal?: AbortSignal): Promise<RecordingFavoriteResult<T>> {
    signal = this.scopedAccountSignal(signal)
    if ((await this.capabilities(signal)).features.recordingFavoritesV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持录音收藏，请升级', retryable: false })
    signal.throwIfAborted()
    const result = await this.call<RecordingFavoriteResult<T>>('recordings.favorites', input, signal)
    signal.throwIfAborted()
    return result
  }

  async recordingWorkflowCapabilities(signal?: AbortSignal): Promise<{ supported: boolean }> {
    if ((await this.capabilities(signal)).features.recordingWorkflowV2 !== true) return { supported: false }
    return this.call('recordings.workflow', { operation: 'capabilities' }, signal)
  }
  async recordingNotifications(cursor = '', signal?: AbortSignal): Promise<RecordingWorkflowPage> {
    if (!(await this.recordingWorkflowCapabilities(signal)).supported) throw new Error('当前服务不支持录音批次通知')
    return this.call('recordings.workflow', { operation: 'query', cursor }, signal)
  }
  async readRecordingNotifications(input: { accountKey: string; items?: Array<{ id: string; sequence: string }>; readThrough?: string }, signal?: AbortSignal): Promise<void> {
    if (!(await this.recordingWorkflowCapabilities(signal)).supported) throw new Error('当前服务不支持录音批次通知')
    await this.call('recordings.workflow', { ...input, operation: 'read' }, signal)
  }
  async recordingNotificationVersion(versionId: string, kind: 'summary' | 'timeline', signal?: AbortSignal): Promise<{ version: import('../types.js').ArkmeRecordingVersion | null }> {
    if (!(await this.recordingWorkflowCapabilities(signal)).supported) throw new Error('当前服务不支持录音批次通知')
    return this.call('recordings.workflow', { operation: 'version', versionId, kind }, signal)
  }

  /** Account-scoped marked speaker candidates; refs can be used only with this provider/account. */
  async recordingSpeakerCandidates(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[]> {
    await this.requireSpeakerPresence(signal)
    return await this.call('recordings.speaker.options', {}, signal)
  }

  async recordingPlayback(itemRef: string, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingPlayback> {
    return this.call('recordings.playback.open', { itemRef }, signal)
  }

  async recordingSpeakerEvidenceQuery(query: import('../recording-evidence-contract.js').RecordingEvidenceQuery, signal?: AbortSignal): Promise<import('../recording-evidence-contract.js').RecordingEvidenceResult> {
    return this.call('recordings.speaker.evidence.query', { ...query }, signal)
  }

  async previewRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionPreview> {
    return this.call('recordings.speaker.correction.preview', { ...input }, signal)
  }

  async recordingSpeakerCorrectionItems(query: { dateStamp: number; atMillis: number; transcriptSource: 'system' | 'doubao' }, signal?: AbortSignal): Promise<{ items: import('../types.js').ArkmeRecordingWorkbenchItem[] }> {
    return this.call('recordings.speaker.correction.items', { ...query }, signal)
  }

  /** Human correction uses the same account-bound item references as the UI. */
  /** Read only: null means no committed receipt was observed, not a failed write. */
  async recordingSpeakerCorrectionResult(query: ArkmeRecordingSpeakerCorrectionResultQuery, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult | null> {
    return this.call('recordings.speaker.correction.result', { ...query }, signal)
  }
  async recordingSpeakerCorrectionContext(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionContext> {
    return this.call('recordings.speaker.correction.context', { itemRef }, signal)
  }
  async applyRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    return this.call('recordings.speaker.correction.apply', { ...input }, signal)
  }
  async undoRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionUndoInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    return this.call('recordings.speaker.correction.undo', { ...input }, signal)
  }

  async recordingSpeakerPresence(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerPresence> {
    await this.requireSpeakerPresence(signal)
    return await this.call('recordings.speaker.presence', {}, signal)
  }

  async recordingSpeakerMembers(speakerRef: string, options: { expectedVersion?: string; signal?: AbortSignal } = {}): Promise<ArkmeRecordingSpeakerMembers> {
    if (speakerRef.trim() === '') throw new TypeError('speakerRef is required')
    await this.requireSpeakerPresence(options.signal)
    return await this.call('recordings.speaker.members', { speakerRef, ...(options.expectedVersion === undefined ? {} : { expectedVersion: options.expectedVersion }) }, options.signal)
  }

  private async requireSpeakerPresence(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.speakerPresence !== true) throw new Error('当前 Provider 不支持全历史说话人统计')
  }

  async capabilities(signal?: AbortSignal): Promise<ArkmeProviderCapabilities> {
    const capabilities = await this.call<ArkmeProviderCapabilities>('provider.capabilities', undefined, signal)
    if (capabilities.contractVersion !== ARKME_PROVIDER_CONTRACT_VERSION) {
      throw new Error(`Unsupported Arkme provider contract version ${String(capabilities.contractVersion)}`)
    }
    return capabilities
  }

  private async requireRecordingVoice(signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.recordingVoiceTriggersV2 !== true) throw new Error('当前 Provider 不支持录音语音触发 v2')
  }
  async voiceTriggerSettings(expectedAccountScope: string, signal?: AbortSignal): Promise<import('../recording-voice-trigger-contract.js').RecordingVoiceSettings> {
    await this.requireRecordingVoice(signal); return this.call('recordings.voice-triggers', { action: 'settings', accountKey: expectedAccountScope }, signal)
  }
  async voiceTriggerPage(expectedAccountScope: string, cursor?: string, signal?: AbortSignal): Promise<import('../recording-voice-trigger-contract.js').RecordingVoicePage> {
    await this.requireRecordingVoice(signal); return this.call('recordings.voice-triggers', { action: 'page', accountKey: expectedAccountScope, ...(cursor ? { cursor } : {}) }, signal)
  }
  async voiceTriggerDetail(expectedAccountScope: string, candidateRef: string, signal?: AbortSignal): Promise<import('../recording-voice-trigger-contract.js').RecordingVoiceDetail> {
    await this.requireRecordingVoice(signal); return this.call('recordings.voice-triggers', { action: 'detail', accountKey: expectedAccountScope, candidateRef }, signal)
  }
  /** Rules do not enable the separate ongoing AI-usage authorization. */
  async setVoiceTriggerRules(expectedAccountScope: string, input: { rules: import('../recording-voice-trigger-contract.js').RecordingVoiceRule[]; revision: number; localRevision: number }, signal?: AbortSignal): Promise<import('../recording-voice-trigger-contract.js').RecordingVoiceSettings> {
    await this.requireRecordingVoice(signal); return this.call('recordings.voice-triggers.rules.set', { accountKey: expectedAccountScope, ...input }, signal)
  }
  async decideVoiceTrigger(expectedAccountScope: string, input: { candidateRef: string; decision: 'save' | 'ignore'; confirmedRange?: boolean }, signal?: AbortSignal): Promise<import('../recording-voice-trigger-contract.js').RecordingVoiceCandidate> {
    await this.requireRecordingVoice(signal); return this.call('recordings.voice-triggers.decide', { accountKey: expectedAccountScope, ...input }, signal)
  }

  async automaticCapabilities(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeCapabilitySettings> {
    if ((await this.capabilities(signal)).features.automaticCapabilitiesV1 !== true) throw new Error('当前 Provider 不支持自动 AI 设置')
    return this.call('account.capabilities.query', { expectedAccountScope }, signal)
  }
  /** Enable only after a human explicitly accepts ongoing actual-usage charges. */
  async updateAutomaticCapability(expectedAccountScope: string, input: ArkmeCapabilityUpdate, signal?: AbortSignal): Promise<ArkmeCapabilitySettings> {
    if ((await this.capabilities(signal)).features.automaticCapabilitiesV1 !== true) throw new Error('当前 Provider 不支持自动 AI 设置')
    return this.call('account.capabilities.update', { expectedAccountScope, ...input }, signal)
  }
  async aiPointsAccount(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeAiPointsAccount> {
    if ((await this.capabilities(signal)).features.aiPoints !== true) throw new Error('当前 Provider 不支持 AI 积分')
    return this.call('account.points.query', { expectedAccountScope }, signal)
  }

  async aiPointsConsumption(expectedAccountScope: string, query: ArkmeAiPointsQuery, signal?: AbortSignal): Promise<ArkmeAiPointsPage> {
    if ((await this.capabilities(signal)).features.aiPoints !== true) throw new Error('当前 Provider 不支持 AI 积分')
    return this.call('account.points.consumption', { expectedAccountScope, ...query }, signal)
  }
  private scopedAccountSignal(signal?:AbortSignal):AbortSignal {const scoped=AbortSignal.any([this.requestLifetime.signal,...(signal?[signal]:[])]);scoped.throwIfAborted();return scoped}
  private async requirePointsStatistics(signal?:AbortSignal){if((await this.capabilities(signal)).features.aiPointsStatisticsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持积分统计，请升级',retryable:false})}
  async aiPointsStatistics(expectedAccountScope: string, query: ArkmeAiPointsStatisticsQuery, signal?: AbortSignal): Promise<ArkmeAiPointsStatistics> {
    signal=this.scopedAccountSignal(signal);await this.requirePointsStatistics(signal); return this.call('account.points.statistics', { expectedAccountScope, ...query }, signal)
  }
  async aiPointsConsumptionRange(expectedAccountScope: string, query: ArkmeAiPointsRangeQuery, signal?: AbortSignal): Promise<ArkmeAiPointsRangePage> {
    signal=this.scopedAccountSignal(signal);await this.requirePointsStatistics(signal); return this.call('account.points.consumption.range', { expectedAccountScope, ...query }, signal)
  }

  private async requireJiwoBeans(expectedAccountScope: string, signal?: AbortSignal): Promise<void> {
    if (typeof expectedAccountScope !== 'string' || expectedAccountScope.trim() === '') {
      throw new ArkmeClientError({ code: 'beans-account-changed', message: '账号标识无效，请重新读取即我豆余额', retryable: false })
    }
    if ((await this.capabilities(signal)).features.jiwoBeansV1 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持即我豆，请升级', retryable: false })
    }
  }

  async beansWallet(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeBeansWallet> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.wallet.query', { expectedAccountScope }, signal)
  }

  async beansLedger(expectedAccountScope: string, query: ArkmeBeansLedgerQuery = {}, signal?: AbortSignal): Promise<ArkmeBeansLedgerPage> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.ledger.query', { expectedAccountScope, ...query }, signal)
  }

  async beansTopupProducts(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeBeansTopupProductList> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.topup.products', { expectedAccountScope }, signal)
  }

  async createBeansTopupOrder(expectedAccountScope: string, input: ArkmeBeansTopupCreateInput, signal?: AbortSignal): Promise<ArkmeBeansTopupOrder> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.topup.create', { expectedAccountScope, ...input }, signal)
  }

  async beansTopupOrderStatus(expectedAccountScope: string, orderId: string, signal?: AbortSignal): Promise<ArkmeBeansTopupOrder> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.topup.status', { expectedAccountScope, orderId }, signal)
  }

  async beansAiPointsProducts(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeBeansAiPointsProductList> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.aiPoints.products', { expectedAccountScope }, signal)
  }

  async purchaseAiPointsWithBeans(expectedAccountScope: string, input: ArkmeBeansPurchaseAiPointsInput, signal?: AbortSignal): Promise<ArkmeBeansPurchaseAiPointsResult> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.aiPoints.purchase', { expectedAccountScope, ...input }, signal)
  }

  async beansSpendOrderStatus(expectedAccountScope: string, orderId: string, signal?: AbortSignal): Promise<ArkmeBeansSpendOrder> {
    signal = this.scopedAccountSignal(signal)
    await this.requireJiwoBeans(expectedAccountScope, signal)
    return this.call('beans.aiPoints.status', { expectedAccountScope, orderId }, signal)
  }

  async state(signal?: AbortSignal): Promise<ArkmeProviderState> {
    return await this.call<ArkmeProviderState>('provider.state', undefined, signal)
  }

  /** Read current-account external AI grants. The returned manageUrl is the user confirmation surface. */
  async externalAiGrants(expectedAccountScope: string, after?: string, signal?: AbortSignal) {
    signal = this.scopedAccountSignal(signal)
    if ((await this.capabilities(signal)).features.externalAiGrantsV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持外部 AI 授权管理，请升级',retryable:false})
    return await this.call<import('../external-ai.js').ExternalAiGrantPage>('external-ai.grants.list', { expectedAccountScope, ...(after === undefined ? {} : { after }) }, signal)
  }

  /** Read the credential-free managed OpenAPI MCP lifecycle projection. */
  async openApiMcpStatus(signal?: AbortSignal): Promise<OpenApiMcpStatus> {
    return await this.call<OpenApiMcpStatus>('openapi.mcp.status', undefined, signal)
  }

  /** Retry a degraded managed MCP connection without exposing or accepting credentials. */
  async retryOpenApiMcp(signal?: AbortSignal): Promise<OpenApiMcpStatus> {
    return await this.call<OpenApiMcpStatus>('openapi.mcp.retry', undefined, signal)
  }

  async externalChats<O extends import('../team-external-chat-contract.js').ExternalChatOperation>(operation: O, params: import('../team-external-chat-contract.js').ExternalChatParameters[O], signal?: AbortSignal): Promise<import('../team-external-chat-contract.js').ExternalChatResults[O]> {
    if ((await this.capabilities(signal)).features.teamExternalChats !== true) throw new Error('当前 Provider 不支持对外私聊')
    return await this.call<import('../team-external-chat-contract.js').ExternalChatResults[O]>('team.external', { operation, params }, signal)
  }
  private async requireTeamMentions(signal?:AbortSignal):Promise<void>{if((await this.capabilities(signal)).features.teamPersonMentions!==1)throw new Error('当前 Provider 不支持 Team 人员提及，请升级')}
  private async requireTeamMessages(signal?:AbortSignal):Promise<void>{if((await this.capabilities(signal)).features.teamMessageInteractions!==1)throw new Error('当前 Provider 不支持 Team 消息交互，请升级')}
  async forwardTeamMessages(input:import('../team-message-contract.js').TeamForwardInput,signal?:AbortSignal):Promise<import('../types.js').ArkmeSourceSendResult>{await this.requireTeamMessages(signal);return await this.call('team.messages.forward',{input},signal)}
  async createTeamMessageCopyLink(conversationRef:string,selections:{messageRef:string;version:number}[],signal?:AbortSignal):Promise<import('../types.js').ArkmeMessageCopyLinkResult>{await this.requireTeamMessages(signal);return await this.call('team.messages.copy-link',{conversationRef,selections},signal)}
  async recallTeamMessage(conversationRef:string,messageRef:string,signal?:AbortSignal):Promise<import('../team-message-contract.js').TeamRecallResult>{
    if (!conversationRef.trim() || !messageRef.trim()) throw new TypeError('Team recall requires conversation and message references')
    if ((await this.capabilities(signal)).features.teamMessageRecall!==1) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持团队消息撤回，请升级',retryable:false})
    return await this.call('team.messages.recall',{conversationRef,messageRef},signal)
  }
  async reportTeamMessage(conversationRef:string,messageRef:string,version:number,reason:import('../team-message-contract.js').TeamReportReason,description='',signal?:AbortSignal):Promise<import('../team-message-contract.js').TeamReportResult>{await this.requireTeamMessages(signal);return await this.call('team.messages.report',{conversationRef,messageRef,version,reason,description},signal)}
  async preflightTeamMessages(conversationRef:string,selections:{messageRef:string;version:number}[],signal?:AbortSignal):Promise<import('../team-app-contract.js').TeamMessage[]>{await this.requireTeamMessages(signal);return await this.call('team.messages.preflight',{conversationRef,selections},signal)}
  async readTeamMarks(conversationRef:string,audience:import('../team-message-contract.js').TeamMarkAudience,markRefs:string[],signal?:AbortSignal):Promise<{actionRef:string;snapshot:import('../message-annotations.js').MessageUnderlineSnapshot}[]>{await this.requireTeamMessages(signal);return await this.call('team.messages.marks-read',{conversationRef,audience,markRefs},signal)}
  async changeTeamMark(conversationRef:string,audience:import('../team-message-contract.js').TeamMarkAudience,markRef:string,change:import('../message-annotations.js').MessageUnderlineChange,signal?:AbortSignal):Promise<import('../message-annotations.js').MessageUnderlineSnapshot>{await this.requireTeamMessages(signal);return await this.call('team.messages.marks-change',{conversationRef,audience,markRef,change},signal)}
  async editTeamMessage(command:import('../team-snapshot-contract.js').TeamEditCommand,signal?:AbortSignal):Promise<{version:number}>{if((await this.teamSnapshotCapabilities(signal)).schemaVersion!==1)throw new Error('当前服务不支持准确编辑回执');return await this.call('team.messages.edit',{command},signal)}
  async readTeamEditReceipt(conversationRef:string,messageRef:string,revisionUid:string,signal?:AbortSignal):Promise<import('../team-snapshot-contract.js').TeamEditReceipt>{await this.requireTeamSnapshot(signal);return await this.call('team.messages.edit-receipt',{conversationRef,messageRef,revisionUid},signal)}
  async freezeTeamEditMetadata(conversationRef:string,messageRef:string,metadata:import('../team-snapshot-contract.js').TeamEditMetadata,signal?:AbortSignal):Promise<{metadataRef:string}>{if((await this.teamSnapshotCapabilities(signal)).recordPropertiesVersion!==1)throw new Error('当前服务不支持团队采集保存');return await this.call('team.messages.edit-metadata-freeze',{conversationRef,messageRef,metadata},signal)}
  private async requireTeamSnapshot(signal?:AbortSignal):Promise<void>{if((await this.capabilities(signal)).features.teamMessageSnapshot!==1)throw new Error('当前 Provider 不支持团队记忆快照，请升级')}
  async teamSnapshotCapabilities(signal?:AbortSignal):Promise<{schemaVersion:0|1;recordPropertiesVersion:0|1}>{await this.requireTeamSnapshot(signal);return await this.call('team.messages.snapshot-capabilities',{},signal)}
  /** Only forward actual origin capture; automation must not manufacture human input time. */
  async freezeTeamMetadata(conversationRef:string,operationUid:string,metadata:import('../team-snapshot-contract.js').TeamRecordMetadata,signal?:AbortSignal):Promise<{metadataRef:string}>{if((await this.teamSnapshotCapabilities(signal)).recordPropertiesVersion!==1)throw new Error('当前服务尚不支持团队采集保存');return await this.call('team.messages.metadata-freeze',{conversationRef,operationUid,metadata},signal)}
  async readTeamMessageSnapshot(conversationRef:string,messageRef:string,signal?:AbortSignal):Promise<import('../team-snapshot-contract.js').TeamMessageSnapshot>{await this.requireTeamSnapshot(signal);return await this.call('team.messages.snapshot',{conversationRef,messageRef},signal)}
  async listTeamConversations(side:TeamSide,options:{cursor?:string;limit?:number}={},signal?:AbortSignal):Promise<TeamPage<TeamConversation>>{await this.requireTeamMessages(signal);return await this.call('team.messages.conversations',{side,options},signal)}
  async readTeamExtensions(conversationRef:string,messageRef:string,options:import('../team-message-contract.js').TeamExtensionOptions={},signal?:AbortSignal):Promise<import('../team-app-contract.js').TeamExtensionPage>{
    if((await this.capabilities(signal)).features.teamMessageExtensions!==1)throw new Error('当前 Provider 不支持团队延展浏览，请升级')
    return await this.call('team.messages.extensions',{conversationRef,messageRef,options},signal)
  }
  private async requireTeamHistory(signal?:AbortSignal):Promise<void>{if((await this.capabilities(signal)).features.teamHistoryV1!==true)throw new Error('当前 Provider 不支持团队历史检索，请升级')}
  async teamHistory(conversationRef:string,action:import('../team-history-contract.js').TeamHistoryAction,options:import('../team-history-contract.js').TeamHistoryOptions={},signal?:AbortSignal):Promise<import('../team-history-contract.js').TeamHistoryResponse>{await this.requireTeamHistory(signal);return await this.call('team.history',{conversationRef,action,options},signal)}
  async readTeamHistoryExportChunk(resultRef:string,cursor?:string,signal?:AbortSignal):Promise<import('../team-history-contract.js').TeamHistoryExportChunk>{await this.requireTeamHistory(signal);return await this.call('team.history.export-chunk',{resultRef,...(cursor?{cursor}:{})},signal)}
  async readTeamMentionCandidates(conversationRef:string,teamRef:string,options:{cursor?:string;limit?:number}={},signal?:AbortSignal):Promise<import('../team-message-contract.js').TeamMentionCandidatePage>{
    if ((await this.capabilities(signal)).features.teamMentionCandidates!==1) throw new Error('当前 Provider 不支持团队提及候选，请升级')
    return await this.call('team.messages.mention-candidates',{conversationRef,teamRef,options},signal)
  }
  async readTeamMessages(conversationRef:string,options:TeamMessageReadOptions={},signal?:AbortSignal):Promise<TeamTimeline>{await this.requireTeamMessages(signal);if(options.personRef)await this.requireTeamMentions(signal);return await this.call('team.messages.read',{conversationRef,options},signal)}
  async sendTeamMessage(command:TeamSendInput,signal?:AbortSignal):Promise<TeamSendTask>{await this.requireTeamMessages(signal);if(command.content.mentions?.length)await this.requireTeamMentions(signal);return await this.call('team.messages.send',{command},signal)}
  async teamMessageTasks(conversationRef:string,signal?:AbortSignal):Promise<TeamSendTask[]>{await this.requireTeamMessages(signal);return await this.call('team.messages.tasks',{conversationRef},signal)}
  async updateTeamSend(conversationRef:string,taskRef:string,action:'retry'|'cancel',signal?:AbortSignal):Promise<TeamSendTask>{await this.requireTeamMessages(signal);return await this.call('team.messages.task-update',{conversationRef,taskRef,action},signal)}
  private async requireTeamEntries(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.teamEntryPreferencesV1 !== true) throw new Error('当前 Provider 不支持团队入口同步')
  }
  async listTeamEntryPreferences(cursor?: string, signal?: AbortSignal, scope?:'workspace'): Promise<TeamEntryPreferencePage> {
    await this.requireTeamEntries(signal); if(scope&&(await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new Error('当前 Provider 不支持团队工作区入口'); return await this.call('team.entries.list', { ...(cursor ? { cursor } : {}),...(scope?{scope}:{}) }, signal)
  }
  async queryTeamEntryPreferences(entries: TeamEntryReference[], signal?: AbortSignal, scope?:'workspace'): Promise<TeamEntryPreferencePage> {
    await this.requireTeamEntries(signal); if(scope&&(await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new Error('当前 Provider 不支持团队工作区入口'); return await this.call('team.entries.query', { entries,...(scope?{scope}:{}) }, signal)
  }
  async changeTeamEntryPreferences(command: TeamEntryPreferenceCommand, signal?: AbortSignal): Promise<TeamEntryPreferencePage> {
    await this.requireTeamEntries(signal); if(command.scope&&(await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new Error('当前 Provider 不支持团队工作区入口'); return await this.call('team.entries.change', { command }, signal)
  }
  private async requireTeamNotifications(signal?:AbortSignal):Promise<void> {
    if ((await this.capabilities(signal)).features.teamNotificationPoliciesV1!==true) throw new Error('当前 Provider 不支持团队消息通知设置')
  }
  async listTeamNotificationConversations(side:'team'|'external',cursor?:string,signal?:AbortSignal):Promise<TeamNotificationPage> {
    await this.requireTeamNotifications(signal); return await this.call('team.notifications.list',{side,...(cursor?{cursor}:{})},signal)
  }
  async getTeamNotificationPolicy(conversationRef:string,signal?:AbortSignal):Promise<TeamNotificationPolicy> {
    await this.requireTeamNotifications(signal); return await this.call('team.notifications.get',{conversationRef},signal)
  }
  async setTeamNotificationPolicy(conversationRef:string,muted:boolean,signal?:AbortSignal):Promise<TeamNotificationPolicy> {
    await this.requireTeamNotifications(signal); return await this.call('team.notifications.set',{conversationRef,muted},signal)
  }
  /** teamRef is the current account's getTeamProfile().profileRef, never an OpenAPI reference.
   * After applying a completed result, acknowledge its UID. On uncertain transport use recover/retry.
   */
  async teamMemberManagement(request: import('../team-member-add-contract.js').TeamMemberManagementRequest, signal?: AbortSignal): Promise<import('../team-member-add-contract.js').TeamMemberManagementResult> {
    if ((await this.capabilities(signal)).features.teamMemberManagementV1 !== true) throw new Error('当前 Provider 不支持批量添加团队成员')
    return this.call('team.members.manage', {request}, signal)
  }
  private async requireTeamProfiles(signal?:AbortSignal):Promise<void>{if((await this.capabilities(signal)).features.teamProfiles!==true)throw new Error('当前 Provider 不支持团队资料编辑')}
  /** Read joined Team profile by its exact directory jotmoId; returns an account-scoped profileRef. */
  async getTeamProfile(jotmoId:string,signal?:AbortSignal):Promise<ArkmeTeamProfile>{await this.requireTeamProfiles(signal);return await this.call('team.profile.get',{jotmoId},signal)}
  async updateTeamProfile(profileRef:string,command:ArkmeTeamProfileUpdate,signal?:AbortSignal):Promise<ArkmeTeamProfileResult>{await this.requireTeamProfiles(signal);return await this.call('team.profile.update',{profileRef,command},signal)}
  /** Upload a normalized/cropped image <=2MiB. Use a stable UID when retrying. */
  async uploadTeamAvatar(profileRef:string,contentBase64:string,uploadUid:string,signal?:AbortSignal):Promise<{uploadRef:string}>{await this.requireTeamProfiles(signal);return await this.call('team.profile.avatar.upload',{profileRef,contentBase64,uploadUid},signal)}
  async abortTeamAvatar(uploadRef:string,signal?:AbortSignal):Promise<void>{await this.requireTeamProfiles(signal);await this.call('team.profile.avatar.abort',{uploadRef},signal)}

  /** List every Team visible to the current account using opaque OpenAPI references. */
  async listTeams(
    options: { limit?: number; pageCursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeTeamPage> {
    return await this.call<ArkmeTeamPage>('team.list', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.pageCursor === undefined ? {} : { pageCursor: options.pageCursor }),
    }, options.signal)
  }

  /** Safe directory projection shared with the built-in UI; never an implicit full candidate baseline. */
  async listDirectory(
    section: import('../types.js').ArkmeDirectorySectionKind,
    options: { limit?: number; cursor?: string; refresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<import('../types.js').ArkmeDirectoryPage> {
    if (!['groups', 'bots', 'unmarked-speakers', 'teams', 'contacts'].includes(section)) throw new TypeError('Unknown directory section')
    if (options.refresh === true && options.cursor !== undefined) throw new TypeError('Refresh must start a new directory page')
    if ((await this.capabilities(options.signal)).features.contactDirectoryReads !== true) throw new Error('当前 Provider 不支持联系人目录读取')
    return await this.call('directory.list', {
      section, ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
    }, options.signal)
  }

  /** Resolve exact Team Jotmo IDs or names only within the current account's Teams. */
  async resolveTeams(items: readonly ArkmeTeamResolveItem[], signal?: AbortSignal): Promise<ArkmeTeamResolution[]> {
    return await this.call<ArkmeTeamResolution[]>('team.resolve', { items }, signal)
  }

  /** Read an authorized Team member page without exposing backend numeric identities. */
  async listTeamMembers(
    teamRef: string,
    options: { limit?: number; pageCursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeTeamMemberPage> {
    return await this.call<ArkmeTeamMemberPage>('team.members.list', {
      teamRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.pageCursor === undefined ? {} : { pageCursor: options.pageCursor }),
    }, options.signal)
  }

  /** Create Teams as an explicit current-human mutation; each item is independently idempotent. */
  async createTeams(items: readonly ArkmeTeamCreateItem[], signal?: AbortSignal): Promise<ArkmeTeamCreateResult[]> {
    return await this.call<ArkmeTeamCreateResult[]>('team.create', { items }, signal)
  }

  /** Join Teams by exact public Jotmo ID as an explicit current-human mutation. */
  async joinTeamsByJotmoID(items: readonly ArkmeTeamJoinItem[], signal?: AbortSignal): Promise<ArkmeTeamJoinResult[]> {
    return await this.call<ArkmeTeamJoinResult[]>('team.join-by-jotmo-id', { items }, signal)
  }

  /** Read Browser-safe installed extension projections without Host filesystem paths or runtime IDs. */
  async installedExtensions(signal?: AbortSignal): Promise<ArkmeInstalledExtensionView[]> {
    return await this.call<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, signal)
  }

  /** Search the market through the same Host owner used by Arkme UI and Tools. */
  async searchExtensions(query = '', limit = 20, signal?: AbortSignal): Promise<ArkmeExtensionCatalogPage> {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 50) throw new TypeError('Arkme extension search limit must be 1-50')
    return await this.call<ArkmeExtensionCatalogPage>('extensions.catalog.list', { query: query.trim(), limit }, signal)
  }

  async extensionDetail(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionCatalogItem>('extensions.catalog.detail', { extensionId: extensionId.trim() }, signal)
  }

  /** Query V1/V2/V3 install authority before asking the user to approve installation. */
  async extensionInstallPreview(extensionId: string, version?: string, signal?: AbortSignal): Promise<ArkmeExtensionInstallPreview> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionInstallPreview>('extensions.install.preview', {
      extensionId: extensionId.trim(),
      ...(version === undefined || version.trim() === '' ? {} : { version: version.trim() }),
    }, signal)
  }

  async extensionEnabledState(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionEnabledState> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionEnabledState>('extensions.enabled-state', { extensionId }, signal)
  }

  /** Change desired activation without uninstalling the verified extension artifact. */
  async setExtensionEnabled(
    extensionId: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionEnabledResult> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionEnabledResult>('extensions.enabled.set', { extensionId, enabled }, signal)
  }

  /**
   * Delete an owned marketplace extension and remove its current local runtime/Profile/source references.
   * Consumers must call this only from an explicit current human delete action.
   */
  async deleteExtension(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCompleteDeleteResult> {
    const normalized = extensionId.trim()
    if (normalized === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionCompleteDeleteResult>('extensions.delete', { extensionId: normalized }, signal)
  }

  /** Build the same-origin URL used by every extension list/detail avatar surface. */
  extensionIconUrl(extensionId: string, iconRef: string): string {
    if (extensionId.trim() === '' || !/^icon_v1_[a-f0-9]{64}$/.test(iconRef.trim())) {
      throw new TypeError('Arkme extension icon identity is invalid')
    }
    return `${this.route}/extension-icon?extension_id=${encodeURIComponent(extensionId.trim())}&icon_ref=${encodeURIComponent(iconRef.trim())}`
  }

  /** Upload or replace an owned extension icon without exposing registry signed transport. */
  async setExtensionIcon(
    extensionId: string,
    file: Blob,
    options: { clientMutationId?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeExtensionIconResult> {
    const mediaType = file.type.toLowerCase() as ArkmeExtensionIconMediaType
    if (extensionId.trim() === '' || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) {
      throw new TypeError('Arkme extension icon must be PNG, JPEG, or WebP')
    }
    if (file.size <= 0 || file.size > 2 * 1024 * 1024) throw new TypeError('Arkme extension icon must be smaller than 2 MiB')
    const mutationId = options.clientMutationId ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mutationId)) {
      throw new TypeError('Arkme extension icon mutation id must be a UUID')
    }
    const response = await this.fetchImpl(`${this.route}/extension-icon/upload`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': mediaType,
        'X-Arkme-Extension-Id': extensionId.trim(),
        'X-Arkme-Idempotency-Key': mutationId,
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    let body: ArkmePluginResponse<ArkmeExtensionIconResult>
    try { body = await response.json() as ArkmePluginResponse<ArkmeExtensionIconResult> } catch {
      throw new ArkmeClientError({ code: 'local-response-invalid', message: 'Arkme 插件返回了无效响应', retryable: true })
    }
    if (!body.ok) throw new ArkmeClientError(body.error)
    return body.value
  }

  extensionPreviewUrl(extensionId: string, previewRef: string): string {
    if (extensionId.trim() === '' || !/^preview_v1_[a-f0-9]{64}$/.test(previewRef.trim())) {
      throw new TypeError('Arkme extension preview identity is invalid')
    }
    return `${this.route}/extension-preview?extension_id=${encodeURIComponent(extensionId.trim())}&preview_ref=${encodeURIComponent(previewRef.trim())}`
  }

  async addExtensionPreview(
    extensionId: string,
    file: Blob,
    options: { clientMutationId?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeExtensionPreviewGallery> {
    const mediaType = file.type.toLowerCase() as ArkmeExtensionPreviewMediaType
    if (extensionId.trim() === '' || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) {
      throw new TypeError('Arkme extension preview must be PNG, JPEG, or WebP')
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) throw new TypeError('Arkme extension preview must be smaller than 5 MiB')
    const mutationId = options.clientMutationId ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mutationId)) {
      throw new TypeError('Arkme extension preview mutation id must be a UUID')
    }
    const response = await this.fetchImpl(`${this.route}/extension-preview/upload`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': mediaType,
        'X-Arkme-Extension-Id': extensionId.trim(),
        'X-Arkme-Idempotency-Key': mutationId,
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    let body: ArkmePluginResponse<ArkmeExtensionPreviewGallery>
    try { body = await response.json() as ArkmePluginResponse<ArkmeExtensionPreviewGallery> } catch {
      throw new ArkmeClientError({ code: 'local-response-invalid', message: 'Arkme 插件返回了无效响应', retryable: true })
    }
    if (!body.ok) throw new ArkmeClientError(body.error)
    return body.value
  }

  async deleteExtensionPreview(
    extensionId: string,
    previewRef: string,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionPreviewGallery> {
    if (extensionId.trim() === '' || !/^preview_v1_[a-f0-9]{64}$/.test(previewRef.trim())
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Arkme extension preview delete parameters are invalid')
    }
    return await this.call<ArkmeExtensionPreviewGallery>('extensions.preview.delete', {
      extensionId: extensionId.trim(), previewRef: previewRef.trim(), expectedRevision,
    }, signal)
  }

  async reorderExtensionPreviews(
    extensionId: string,
    orderedPreviewRefs: string[],
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionPreviewGallery> {
    const refs = orderedPreviewRefs.map(value => value.trim())
    if (extensionId.trim() === '' || refs.length <= 0 || refs.length > 20
      || refs.some(value => !/^preview_v1_[a-f0-9]{64}$/.test(value)) || new Set(refs).size !== refs.length
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Arkme extension preview reorder parameters are invalid')
    }
    return await this.call<ArkmeExtensionPreviewGallery>('extensions.preview.reorder', {
      extensionId: extensionId.trim(), orderedPreviewRefs: refs, expectedRevision,
    }, signal)
  }

  /** Run a user-triggered AI audit for one marketplace extension without installing it. */
  async auditExtension(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionAuditResult> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionAuditResult>('extensions.audit.check', { extensionId: extensionId.trim() }, signal)
  }

  async loginDevices(request: LoginDeviceRequest, signal?: AbortSignal): Promise<LoginDeviceResult> {
    if ((await this.capabilities(signal)).features.loginDevicesV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前服务不支持登录设备管理', retryable: false })
    return this.call('account.devices', request, signal)
  }

  async deviceLockStatus(signal?: AbortSignal): Promise<ArkmeDeviceLockSnapshot> { return await this.call('device.lock.status', undefined, signal) }
  async lockDevice(signal?: AbortSignal): Promise<ArkmeDeviceLockSnapshot> { return await this.call('device.lock.lock', undefined, signal) }
  /** Requests the ordinary phone/native flow; never accepts authentication proof from callers. */
  async requestDeviceUnlock(signal?: AbortSignal): Promise<ArkmeDeviceLockSnapshot> { return await this.call('device.lock.unlock', undefined, signal) }

  async authStatus(signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    return await this.call<ArkmeAuthSnapshot>('auth.status', undefined, signal)
  }

  /** User-entered credentials only: never persist them or pass them to model tools. */
  async loginByPassword(account: string, password: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    if (account.trim() === '' || account.trim().length > 254 || password === '' || password.length > 1024) {
      throw new TypeError('Account and password must be non-empty and within the supported length')
    }
    if ((await this.capabilities(signal)).features.passwordLogin !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持账号密码登录，请升级', retryable: false })
    }
    return await this.call('auth.password.login', { account: account.trim(), password }, signal)
  }

  /** Read recent call history through Browser-safe opaque call references. */
  async callHistory(options: ArkmeCallHistoryOptions = {}, signal?: AbortSignal): Promise<ArkmeCallHistoryPage> {
    const limit = options.limit === undefined ? undefined : Math.trunc(options.limit)
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0 || limit > 50)) {
      throw new TypeError('Arkme call history limit must be 1-50')
    }
    const cursor = options.cursor?.trim() ?? ''
    return await this.call<ArkmeCallHistoryPage>('calls.history.list', {
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === '' ? {} : { cursor }),
      ...(options.includeRecentContacts === undefined ? {} : { includeRecentContacts: options.includeRecentContacts }),
    }, signal)
  }

  /** Read one call detail using an unchanged callRef returned by callHistory(). */
  async callDetail(callRef: string, signal?: AbortSignal): Promise<ArkmeCallDetail> {
    const normalized = callRef.trim()
    if (normalized === '') throw new TypeError('Arkme call reference must not be empty')
    return safeSdkCallDetail(await this.call<ArkmeCallDetail>('calls.history.detail', { callRef: normalized }, signal))
  }

  /** Retry call summary generation only from an explicit current human action. */
  async retryCallSummary(callRef: string, signal?: AbortSignal): Promise<ArkmeCallSummaryRetryResult> {
    const normalized = callRef.trim()
    if (normalized === '') throw new TypeError('Arkme call reference must not be empty')
    return await this.call<ArkmeCallSummaryRetryResult>('calls.history.summary.retry', { callRef: normalized }, signal)
  }

  private async requireSelfRoles(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.selfRoles !== true) throw new Error('当前 Arkme Provider 不支持跨端角色，请升级')
  }
  async listSelfRoles(expectedUserId: number, signal?: AbortSignal): Promise<ArkmeSelfRole[]> {
    await this.requireSelfRoles(signal)
    return await this.call('self-roles.list', { expectedUserId }, signal)
  }
  async createSelfRole(expectedUserId: number, name: string, avatarRef?: string, signal?: AbortSignal): Promise<ArkmeSelfRole> {
    await this.requireSelfRoles(signal)
    return await this.call('self-roles.create', { expectedUserId, name, ...(avatarRef === undefined ? {} : { avatarRef }) }, signal)
  }
  async updateSelfRole(expectedUserId: number, roleId: string, name: string | undefined, avatarRef?: string, signal?: AbortSignal): Promise<ArkmeSelfRole> {
    await this.requireSelfRoles(signal)
    return await this.call('self-roles.update', { expectedUserId, roleId, name, ...(avatarRef === undefined ? {} : { avatarRef }) }, signal)
  }
  async deleteSelfRole(expectedUserId: number, roleId: string, signal?: AbortSignal): Promise<{ok:true}> {
    await this.requireSelfRoles(signal)
    return await this.call('self-roles.delete', { expectedUserId, roleId }, signal)
  }

  async bindSelfRole(expectedUserId: number, sourceRef: string, recordUid: string, roleId: string, signal?: AbortSignal): Promise<ArkmeSelfRoleSnapshot> {
    await this.requireSelfRoles(signal)
    return await this.call('self-roles.bind', { expectedUserId, sourceRef, recordUid, roleId }, signal)
  }

  async profile(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeUserProfileSnapshot> {
    return await this.call<ArkmeUserProfileSnapshot>(
      options.refresh === true ? 'user.profile.refresh' : 'user.profile',
      undefined,
      options.signal,
    )
  }

  /** Employee-only current-state lookup for the user bound to a private-chat source. */
  async userBanStatus(sourceRef: string, signal?: AbortSignal): Promise<ArkmeUserBanSnapshot> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    return await this.call<ArkmeUserBanSnapshot>('user-ban.status', { sourceRef }, signal)
  }

  async directMessageAdmission(sourceRef: string, signal?: AbortSignal): Promise<ArkmeDirectMessageAdmission> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    if ((await this.capabilities(signal)).features.directMessageAdmission !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持私聊拒收，请升级', retryable: false })
    }
    return await this.call('chat.direct-message-admission', { sourceRef }, signal)
  }

  async setDirectMessageRefusal(sourceRef: string, refused: boolean, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeDirectMessageAdmission> {
    if (sourceRef.trim() === '' || typeof refused !== 'boolean' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Arkme private-chat refusal input is invalid')
    }
    if ((await this.capabilities(signal)).features.directMessageAdmission !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持私聊拒收，请升级', retryable: false })
    }
    return await this.call('chat.direct-message-refusal.set', { sourceRef, refused, expectedRevision }, signal)
  }

  /** Employee-only idempotent ban. Callers must obtain explicit human approval first. */
  async banPrivateChatUser(
    sourceRef: string,
    remark = '',
    signal?: AbortSignal,
  ): Promise<ArkmeUserBanRecord> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    if (Array.from(remark.trim()).length > 255) throw new TypeError('Arkme user-ban remark must be at most 255 characters')
    return await this.call<ArkmeUserBanRecord>('user-ban.ban', { sourceRef, remark: remark.trim() }, signal)
  }

  /** Employee-only idempotent unban. Callers must obtain explicit human approval first. */
  async unbanPrivateChatUser(
    sourceRef: string,
    remark = '',
    signal?: AbortSignal,
  ): Promise<ArkmeUserBanRecord> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    if (Array.from(remark.trim()).length > 255) throw new TypeError('Arkme user-ban remark must be at most 255 characters')
    return await this.call<ArkmeUserBanRecord>('user-ban.unban', { sourceRef, remark: remark.trim() }, signal)
  }

  async backgroundSoundPreference(signal?: AbortSignal): Promise<ArkmeBackgroundSoundPreference> {
    return await this.call<ArkmeBackgroundSoundPreference>('settings.background-sound.get', {}, signal)
  }

  async updateBackgroundSoundPreference(
    enabled: boolean,
    signal?: AbortSignal,
    expectedUserId?: number,
  ): Promise<ArkmeBackgroundSoundPreference> {
    if (typeof enabled !== 'boolean') throw new TypeError('Arkme background-sound preference must be boolean')
    return await this.call<ArkmeBackgroundSoundPreference>(
      'settings.background-sound.update',
      { enabled, ...expectedUserIdParam(expectedUserId) },
      signal,
    )
  }

  /** Validate a candidate Arkme ID with the same one-time account rule used by the built-in UI. */
  async checkArkmeIdAvailability(arkmeId: string, signal?: AbortSignal): Promise<ArkmeIdAvailabilitySnapshot> {
    const normalized = arkmeId.trim()
    if (normalized === '') throw new TypeError('Arkme ID must not be empty')
    return await this.call<ArkmeIdAvailabilitySnapshot>('user.arkme-id.check', { arkmeId: normalized }, signal)
  }

  /** Set the current account Arkme ID once after explicit user confirmation. */
  async setArkmeIdOnce(arkmeId: string, signal?: AbortSignal): Promise<ArkmeIdMutationResult> {
    const normalized = arkmeId.trim()
    if (normalized === '') throw new TypeError('Arkme ID must not be empty')
    return await this.call<ArkmeIdMutationResult>('user.arkme-id.set', { arkmeId: normalized }, signal)
  }

  /** Send a phone verification code for login, first bind, or phone rebind depending on auth state. */
  async sendPhoneCode(phone: string, captcha: ArkmeCaptchaResult, signal?: AbortSignal): Promise<{ sent: true }> {
    const normalized = phone.replace(/[\s-]/g, '')
    if (!/^1[3-9][0-9]{9}$/.test(normalized)) throw new TypeError('Phone number is invalid')
    return await this.call<{ sent: true }>('auth.phone.send', { phone: normalized, captcha }, signal)
  }

  async checkPhoneUnbindEligibility(expectedUserId: number, signal?: AbortSignal): Promise<{ allowed: boolean }> {
    return await this.call('auth.phone.unbind.check', { expectedUserId }, signal)
  }

  async sendPhoneUnbindCode(captcha: ArkmeCaptchaResult, signal?: AbortSignal): Promise<{ sent: true }> {
    return await this.call('auth.phone.unbind.send', { captcha }, signal)
  }

  async unbindPhone(code: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    return await this.call('auth.phone.unbind', { code: code.trim() }, signal)
  }

  async verifyPhoneCode(phone: string, code: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    const normalized = phone.replace(/[\s-]/g, '')
    const normalizedCode = code.trim()
    if (!/^1[3-9][0-9]{9}$/.test(normalized)) throw new TypeError('Phone number is invalid')
    if (!/^[0-9]{6}$/.test(normalizedCode)) throw new TypeError('Phone verification code is invalid')
    return await this.call<ArkmeAuthSnapshot>('auth.phone.verify', { phone: normalized, code: normalizedCode }, signal)
  }

  /** Join an open team or submit an approval request; reuse requestUid when retrying. */
  async joinContactTeam(jotmoId: string, requestUid: string, signal?: AbortSignal): Promise<{ state: string }> {
    if ((await this.capabilities(signal)).features.contactTeamDiscovery !== true) throw new Error('当前 Provider 不支持搜索团队并申请加入，请升级')
    const result = await this.call<{ state: string }>('contacts.team-join', { jotmoId, requestUid }, signal)
    return { state: result.state }
  }

  /** Search by an exact phone number or Arkme ID without exposing internal account identifiers. */
  async searchContact(identifier: string, signal?: AbortSignal): Promise<ArkmeContactSearchResult> {
    const value = identifier.trim()
    if (value === '' || value.length > 64) throw new TypeError('Arkme contact identifier is invalid')
    return await this.call<ArkmeContactSearchResult>('contacts.search', { identifier: value }, signal)
  }

  /** Add the exact candidate returned by searchContact and open its idempotent private/pending chat. */
  async addContact(
    contactRef: string,
    options: { remark?: string; requestUid?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeContactAddResult> {
    const ref = contactRef.trim()
    if (!/^arkme-contact-v1\.[0-9a-f-]{36}$/i.test(ref)) throw new TypeError('Arkme contact reference is invalid')
    const remark = options.remark?.trim() ?? ''
    if (Array.from(remark).length > 100) throw new TypeError('Arkme contact remark is too long')
    const requestUid = options.requestUid ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestUid)) {
      throw new TypeError('Arkme contact request id must be a UUID')
    }
    return await this.call<ArkmeContactAddResult>('contacts.add', {
      contactRef: ref,
      ...(remark === '' ? {} : { remark }),
      requestUid,
    }, options.signal)
  }

  /** Open a private chat for a registered candidate returned by searchContact without adding it as a contact. */
  async openPrivateChatFromContact(contactRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    const ref = contactRef.trim()
    if (!/^arkme-contact-v1\.[0-9a-f-]{36}$/i.test(ref)) throw new TypeError('Arkme contact reference is invalid')
    return await this.call<ArkmeOpenPrivateChatResult>('chat.private.open-from-contact', { contactRef: ref }, signal)
  }

  /** Create an initially owner-only group chat (personal or team-owned) with an idempotent client mutation id. */
  async createGroup(
    title: string,
    options: { clientMutationId?: string; ownerTeamRef?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceItem> {
    const normalizedTitle = title.trim()
    if (normalizedTitle === '' || Array.from(normalizedTitle).length > 80) {
      throw new TypeError('Arkme group title is invalid')
    }
    const clientMutationId = options.clientMutationId ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMutationId)) {
      throw new TypeError('Arkme group mutation id must be a UUID')
    }
    return await this.call<ArkmeSourceItem>('group.create', {
      title: normalizedTitle,
      clientMutationId,
      ...(options.ownerTeamRef?.trim() ? { ownerTeamRef: options.ownerTeamRef.trim() } : {}),
    }, options.signal)
  }

  /** Same-owner group ownership transfer (personal <-> team). Defaults shareHistoryWithTeam to true. */
  async transferGroupOwner(
    sourceRef: string,
    input: import('../team-group-contract.js').GroupOwnerTransferInput,
    signal?: AbortSignal,
  ): Promise<import('../team-group-contract.js').GroupOwnerTransferResult> {
    const normalizedSourceRef = sourceRef.trim()
    if (normalizedSourceRef === '') throw new TypeError('Arkme group sourceRef must not be empty')
    return await this.call<import('../team-group-contract.js').GroupOwnerTransferResult>('group.owner.transfer', {
      sourceRef: normalizedSourceRef,
      targetOwnerKind: input.targetOwnerKind,
      ...(input.targetTeamRef?.trim() ? { targetTeamRef: input.targetTeamRef.trim() } : {}),
      shareHistoryWithTeam: input.shareHistoryWithTeam !== false,
      ...(typeof input.keepPersonalMember === 'boolean' ? { keepPersonalMember: input.keepPersonalMember } : {}),
      ...(typeof input.keepOldTeamMember === 'boolean' ? { keepOldTeamMember: input.keepOldTeamMember } : {}),
    }, signal)
  }

  /** Promote or demote a team member's role as team owner ('admin' | 'member'). */
  async setTeamMemberRole(
    userRef: string,
    role: 'admin' | 'member',
    signal?: AbortSignal,
  ): Promise<{ status: 'ok' }> {
    const normalizedUserRef = userRef.trim()
    if (normalizedUserRef === '') throw new TypeError('Arkme team member userRef must not be empty')
    if (role !== 'admin' && role !== 'member') throw new TypeError('Arkme team member role must be admin or member')
    await this.call('team.app.member.set-role', { userRef: normalizedUserRef, role }, signal)
    return { status: 'ok' }
  }

  async listBots(signal?: AbortSignal): Promise<ArkmeBotList> {
    return await this.call<ArkmeBotList>('bots.list', undefined, signal)
  }

  /** Create a Bot without exposing the Host-owned one-time credential to the Consumer. */
  async createBot(
    input: { name: string; provider: ArkmeBotProvider; description?: string; avatar?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeBotSummary> {
    const name = input.name.trim()
    if (name === '') throw new TypeError('Arkme Bot name must not be empty')
    if (input.provider !== 'openclaw' && input.provider !== 'webhook') {
      throw new TypeError('Arkme Bot provider is unsupported')
    }
    const description = input.description?.trim() ?? ''
    const avatar = input.avatar?.trim() ?? ''
    if (avatar !== '' && !isArkmeBotAvatarRef(avatar)) {
      throw new TypeError('Arkme Bot avatar must be a file_asset reference')
    }
    return await this.call<ArkmeBotSummary>('bots.create', {
      name,
      provider: input.provider,
      ...(description === '' ? {} : { description }),
      ...(avatar === '' ? {} : { avatar }),
    }, signal)
  }

  /** Browse public marketplace extensions with server-owned query, ordering and cursor semantics. */
  async extensionCatalog(options: {
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
    ownerUserId?: number
    excludeExtensionId?: string
    signal?: AbortSignal
  } = {}): Promise<ArkmeExtensionCatalogPage> {
    if (options.ownerUserId !== undefined && (!Number.isSafeInteger(options.ownerUserId) || options.ownerUserId <= 0)) {
      throw new TypeError('Arkme extension owner user id must be a positive safe integer')
    }
    return await this.call<ArkmeExtensionCatalogPage>('extensions.catalog.list', {
      ...(options.query === undefined || options.query.trim() === '' ? {} : { query: options.query.trim() }),
      ...(options.sort === undefined ? {} : { sort: options.sort }),
      ...(options.cursor === undefined || options.cursor.trim() === '' ? {} : { cursor: options.cursor.trim() }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.ownerUserId === undefined ? {} : { ownerUserId: options.ownerUserId }),
      ...(options.excludeExtensionId === undefined || options.excludeExtensionId.trim() === ''
        ? {}
        : { excludeExtensionId: options.excludeExtensionId.trim() }),
    }, options.signal)
  }

  /** Read the AI-generated marketplace category tree. */
  async extensionCategories(options: { limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeExtensionClassificationTree> {
    return await this.call<ArkmeExtensionClassificationTree>('extensions.classification.tree', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  /** Browse one AI category while retaining the same server-side ordering contract. */
  async extensionCategoryItems(categoryId: string, options: {
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
    signal?: AbortSignal
  } = {}): Promise<ArkmeExtensionClassificationPage> {
    if (categoryId.trim() === '') throw new TypeError('Arkme extension category id must not be empty')
    return await this.call<ArkmeExtensionClassificationPage>('extensions.classification.items', {
      categoryId: categoryId.trim(),
      ...(options.query === undefined || options.query.trim() === '' ? {} : { query: options.query.trim() }),
      ...(options.sort === undefined ? {} : { sort: options.sort }),
      ...(options.cursor === undefined || options.cursor.trim() === '' ? {} : { cursor: options.cursor.trim() }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  /** List current-account sources with their Host-derived dynamic-cordis-v2 or profile-native-v3 publication route. */
  async myExtensions(options: { currentSessionId?: string; signal?: AbortSignal } = {}): Promise<ArkmeMyExtensionPage> {
    return await this.call<ArkmeMyExtensionPage>('extensions.mine.list', {
      ...(options.currentSessionId === undefined || options.currentSessionId.trim() === ''
        ? {}
        : { currentSessionId: options.currentSessionId.trim() }),
    }, options.signal)
  }

  /** List this account's publication receipts without starting validation or audit. */
  async extensionPublishSessions(options: { limit?: number; offset?: number; signal?: AbortSignal } = {}): Promise<import('../extensions/types.js').ArkmeExtensionPublishPage> {
    await this.requireExtensionPublishRecovery(options.signal)
    return await this.call('extensions.publish.list', { limit: options.limit ?? 20, offset: options.offset ?? 0 }, options.signal)
  }

  /** Read-only: this never starts an audit or retries publication. */
  async extensionPublishStatus(publishSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    await this.requireExtensionPublishRecovery(signal)
    if (publishSessionId.trim() === '') throw new TypeError('Publish session id must not be empty')
    return await this.call('extensions.publish.status', { publishSessionId }, signal)
  }

  /** Write: call only for an explicit current human action. Never automatically retry. */
  async resumeExtensionPublish(publishSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    await this.requireExtensionPublishRecovery(signal)
    if (publishSessionId.trim() === '') throw new TypeError('Publish session id must not be empty')
    return await this.call('extensions.publish.resume', { publishSessionId }, signal)
  }

  private async requireExtensionPublishRecovery(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.extensionPublishRecovery !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持发布状态查询与恢复', retryable: false })
  }

  /** Publish one exact owned source through its Host-derived V2 or V3 route after explicit current-user intent. */
  publishMyExtension(input: ArkmeMyExtensionPublishInput, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    if (input.ownedRef.trim() === '') throw new TypeError('Arkme extension reference must not be empty')
    if (input.name.trim() === '' || input.name.trim().length > 120) throw new TypeError('Arkme extension name is invalid')
    if (input.description.length > 2_000) throw new TypeError('Arkme extension description is too long')
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(input.version.trim())) {
      throw new TypeError('Arkme extension version must be SemVer')
    }
    if (!['private', 'unlisted', 'public'].includes(input.visibility)) throw new TypeError('Arkme extension visibility is invalid')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.clientMutationId)) {
      throw new TypeError('Arkme extension client mutation id must be a UUID')
    }
		let githubRepositoryUrl: string | undefined
		try { githubRepositoryUrl = normalizeGitHubRepositoryURL(input.githubRepositoryUrl) } catch {
			throw new TypeError('Arkme extension GitHub repository URL is invalid')
		}
    return this.call<ArkmeExtensionPublishResult>('extensions.mine.publish', {
      ownedRef: input.ownedRef,
      name: input.name,
      description: input.description,
      version: input.version,
      visibility: input.visibility,
      ...(input.changelog === undefined || input.changelog.trim() === '' ? {} : { changelog: input.changelog }),
		...(githubRepositoryUrl === undefined ? {} : { githubRepositoryUrl }),
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async updateExtensionMetadata(
    extensionId: string,
    input: ArkmeExtensionMetadataUpdateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionCatalogItem> {
    const name = input.name.trim()
    const description = input.description.trim()
    if (extensionId.trim() === '' || name === '' || [...name].length > 120 || [...description].length > 2_000
      || (input.visibility !== 'private' && input.visibility !== 'public')) {
      throw new TypeError('Arkme extension metadata or visibility is invalid')
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.clientMutationId)) {
      throw new TypeError('Arkme extension metadata mutation id must be a UUID')
    }
    return await this.call<ArkmeExtensionCatalogItem>('extensions.metadata.update', {
      extensionId: extensionId.trim(), name, description, visibility: input.visibility,
      clientMutationId: input.clientMutationId,
    }, signal)
  }

	async rotateExtensionShare(extensionId: string, clientMutationId: string, signal?: AbortSignal): Promise<ArkmeExtensionShare> {
		if (extensionId.trim() === '' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMutationId)) {
			throw new TypeError('Arkme extension share rotation input is invalid')
		}
		return await this.call<ArkmeExtensionShare>('extensions.share.rotate', {
			extensionId: extensionId.trim(), clientMutationId,
		}, signal)
	}

	async extensionShareDetail(shareRef: string, signal?: AbortSignal): Promise<ArkmeSharedExtensionDetail> {
		const normalized = shareRef.trim()
		if (!/^extshare_[0-9a-f]{32}$/.test(normalized)) {
			throw new TypeError('Arkme extension share reference is invalid')
		}
		return await this.call<ArkmeSharedExtensionDetail>('extensions.share.detail', { shareRef: normalized }, signal)
	}

	async extensionShareCatalogDetail(shareRef: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
		const normalized = shareRef.trim()
		if (!/^extshare_[0-9a-f]{32}$/.test(normalized)) {
			throw new TypeError('Arkme extension share reference is invalid')
		}
		return await this.call<ArkmeExtensionCatalogItem>('extensions.share.resolve', { shareRef: normalized }, signal)
	}

  /** Read one current-user Arkme image through the authenticated Provider without exposing a signed OSS URL. */
  async readImage(imageRef: string, signal?: AbortSignal): Promise<ArkmeImagePayload> {
    if (imageRef.trim() === '') throw new TypeError('Arkme image reference must not be empty')
    return await this.call<ArkmeImagePayload>('image.read', { imageRef }, signal)
  }

  /** Probe immutable image bytes without starting an upstream request. */
  async readCachedImage(imageRef: string, signal?: AbortSignal): Promise<ArkmeImagePayload | undefined> {
    if (imageRef.trim() === '') throw new TypeError('Arkme image reference must not be empty')
    if ((await this.capabilities(signal)).features.imageCacheRead !== true) throw new Error('当前 Arkme Provider 不支持本地头像探测，请升级')
    try { return await this.call<ArkmeImagePayload>('image.read', { imageRef, cacheOnly: true }, signal) }
    catch (error) {
      if (error instanceof ArkmeClientError && error.body.code === 'image-cache-miss') return undefined
      throw error
    }
  }

  /** Batch-probe locally cached avatars without starting upstream requests. */
  async readCachedImages(
    imageRefs: readonly string[],
    options: { thumbnail?: boolean; maxBytes?: number; signal?: AbortSignal } = {},
  ): Promise<Array<ArkmeImagePayload | undefined>> {
    if (!Array.isArray(imageRefs)) throw new TypeError('Arkme image references must be an array')
    if (imageRefs.length === 0) return []
    if ((await this.capabilities(options.signal)).features.imageCacheBatch !== true) {
      throw new Error('当前 Arkme Provider 不支持批量本地头像探测，请升级')
    }
    const items = await this.call<Array<ArkmeImagePayload | null>>('image.cache.batch', {
      imageRefs: [...imageRefs],
      ...(options.thumbnail === true ? { thumbnail: true } : {}),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    }, options.signal)
    return Array.isArray(items) ? items.map(item => item ?? undefined) : imageRefs.map(() => undefined)
  }

  /** Convert a Provider image payload into a browser-renderable data URL. */
  imageDataUrl(image: ArkmeImagePayload): string {
    return `data:${image.mediaType};base64,${image.dataBase64}`
  }

  /** Open an opaque public-note reference from World or a unified timeline. */
  async readWorldRecord(recordRef: string, signal?: AbortSignal): Promise<ArkmeWorldFeedItem> {
    const capabilities = await this.capabilities(signal)
    if (!capabilities.features.worldRecordRead) throw new Error('当前 Host 不支持公开快记详情')
    return await this.call<ArkmeWorldFeedItem>('world.record.read', { recordRef }, signal)
  }

  /** Batch-preview up to 12 opaque World record references in one request, returning `null` for unavailable entries. */
  async readWorldRecordPreviews(recordRefs: readonly string[], signal?: AbortSignal): Promise<(ArkmeWorldFeedItem | null)[]> {
    if (recordRefs.length === 0) return []
    const capabilities = await this.capabilities(signal)
    if (!capabilities.features.worldRecordPreviews) throw new Error('当前 Host 不支持批量公开快记预览')
    return await this.call<(ArkmeWorldFeedItem | null)[]>('world.record.previews', { recordRefs: [...recordRefs] }, signal)
  }

  /** Read the public World feed through the authenticated Provider boundary. */
  async worldFeed(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.call<ArkmeWorldFeedPage>('world.feed', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  /** Read the current account's public World posts through the authenticated Provider boundary. */
  async myWorldFeed(
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.call<ArkmeWorldFeedPage>('world.mine', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Read one user's public World homepage through the authenticated Provider boundary. */
  async userWorldFeed(
    userId: number,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new TypeError('Arkme World userId must be a positive integer')
    return await this.call<ArkmeWorldFeedPage>('world.user', {
      userId,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Open or reuse a private chat with a non-self World author from an unchanged authorRef. */
  async openWorldAuthorPrivateChat(authorRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    if (authorRef.trim() === '') throw new TypeError('Arkme World author reference must not be empty')
    return await this.call<ArkmeOpenPrivateChatResult>('chat.world.private.open', { authorRef }, signal)
  }

  /** Open or reuse the same private chat used by the mobile "联系作者" entry. */
  async openOfficialAuthorPrivateChat(signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    return await this.call<ArkmeOpenPrivateChatResult>('chat.official-author.private.open', {}, signal)
  }

  /** Read the browser-safe public profile for the mobile "联系作者" entry without creating a chat. */
  async officialAuthorProfile(signal?: AbortSignal): Promise<ArkmeOfficialAuthorProfile> {
    return await this.call<ArkmeOfficialAuthorProfile>('chat.official-author.profile', {}, signal)
  }

  /** Resolve viewer-local labels for visible World authors without exposing their user IDs. */
  async worldAuthorLabels(authorRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeWorldAuthorLabel[]> {
    const normalized = [...new Set(authorRefs.map(value => value.trim()).filter(value => value !== ''))]
    if (normalized.length === 0) return []
    return await this.call<ArkmeWorldAuthorLabel[]>('world.author-labels', { authorRefs: normalized.slice(0, 20) }, signal)
  }

  async worldVoiceprintPlaybackAvailability(
    recordRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintAvailability> {
    const normalized = [...new Set(recordRefs.map(value => value.trim()).filter(value => value !== ''))]
    if (normalized.length === 0) return { items: [] }
    return await this.call<ArkmeWorldVoiceprintAvailability>(
      'world.voiceprint.availability',
      { recordRefs: normalized.slice(0, 20) },
      signal,
    )
  }

  async generateWorldVoiceprintPlayback(
    input: { recordRef: string; chunkIndex?: number },
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintPlaybackChunk> {
    if (input.recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldVoiceprintPlaybackChunk>('world.voiceprint.playback.generate', {
      recordRef: input.recordRef,
      ...(input.chunkIndex === undefined ? {} : { chunkIndex: input.chunkIndex }),
    }, signal)
  }

  async inviteWorldVoiceprint(
    recordRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintInviteResult> {
    if (recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldVoiceprintInviteResult>('world.voiceprint.invite', { recordRef }, signal)
  }

  async worldVoiceprintSocialContext(
    recordRef: string,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldVoiceprintSocialContext> {
    if (recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldVoiceprintSocialContext>('world.voiceprint.social-context', {
      recordRef,
      ...(options.forceRefresh === undefined ? {} : { forceRefresh: options.forceRefresh }),
    }, options.signal)
  }

  /** Read comments and replies for one Provider-issued World record reference. */
  async worldReplies(recordRef: string, options: { limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeWorldRepliesPage> {
    if ((await this.capabilities(options.signal)).features.teamWorldV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持世界回复分页，请升级', retryable: false })
    return await this.call('world.replies', { recordRef, ...(options.limit === undefined ? {} : { limit: options.limit }), ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async worldCommentNotifications(options: { limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeWorldCommentNotificationPage> {
    if ((await this.capabilities(options.signal)).features.teamWorldV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持世界通知分页，请升级', retryable: false })
    return this.call('world.comment-notifications', { ...(options.limit === undefined ? {} : { limit: options.limit }), ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async worldInteractions(
    recordRef: string,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldInteractionPage> {
    if (recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldInteractionPage>('world.interactions.list', {
      recordRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Read AI letters for the current account. */
  async aiLetters(options: {
    periodType?: number
    cursorStartAt?: number
    limit?: number
    signal?: AbortSignal
  } = {}): Promise<ArkmeAiLetterPage> {
    return await this.call<ArkmeAiLetterPage>('ai-letter.list', {
      ...(options.periodType === undefined ? {} : { periodType: options.periodType }),
      ...(options.cursorStartAt === undefined ? {} : { cursorStartAt: options.cursorStartAt }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  /** Read the AI letter unread badge and latest unread item. */
  async aiLetterUnread(signal?: AbortSignal): Promise<ArkmeAiLetterUnread> {
    return await this.call<ArkmeAiLetterUnread>('ai-letter.unread', undefined, signal)
  }

  /** Mark AI letters read. */
  async markAiLettersRead(letterIds: readonly string[], signal?: AbortSignal): Promise<ArkmeAiLetterUnread> {
    const ids = [...new Set(letterIds.map(value => value.trim()).filter(value => value !== ''))].slice(0, 50)
    return await this.call<ArkmeAiLetterUnread>('ai-letter.mark-read', { letterIds: ids }, signal)
  }

  /** Read the server-owned aggregate unread state for World interactions. */
  async worldInteractionSummary(signal?: AbortSignal): Promise<ArkmeWorldInteractionSummary> {
    return await this.call<ArkmeWorldInteractionSummary>('world.interactions.summary', undefined, signal)
  }

  /** Advance the server-owned World interaction read cursor. */
  async markWorldInteractionsViewed(seenThroughSequence: number, signal?: AbortSignal): Promise<ArkmeWorldInteractionSummary> {
    const sequence = Math.trunc(seenThroughSequence)
    if (!Number.isSafeInteger(sequence) || sequence <= 0) {
      throw new TypeError('Arkme World interaction read sequence must be a positive integer')
    }
    return await this.call<ArkmeWorldInteractionSummary>('world.interactions.mark-viewed', {
      seenThroughSequence: sequence,
    }, signal)
  }

  /** Publish a text comment or reply using a caller-stable mutation id. */
  async createWorldTextInteraction(
    input: { targetRef: string; textContent: string; clientMutationId: string },
    signal?: AbortSignal,
  ): Promise<ArkmeWorldInteractionCreateResult> {
    if (input.targetRef.trim() === '' || input.textContent.trim() === '' || input.clientMutationId.trim() === '') {
      throw new TypeError('Arkme World interaction target, text, and mutation id must not be empty')
    }
    return await this.call<ArkmeWorldInteractionCreateResult>('world.interactions.create-text', {
      targetRef: input.targetRef,
      textContent: input.textContent,
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async publishWorldText(
    input: ArkmeWorldPublishTextInput,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldPublishResult> {
    if (input.clientMutationId.trim() === '' || input.textContent.trim() === '') {
      throw new TypeError('Arkme World publish text and mutation id must not be empty')
    }
    return await this.call<ArkmeWorldPublishResult>('world.publish-text', {
      clientMutationId: input.clientMutationId,
      textContent: input.textContent,
    }, signal)
  }

  async publishWorldFileAssets(
    input: ArkmeWorldPublishFileAssetsInput,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldPublishResult> {
    if (input.clientMutationId.trim() === '' || input.textContent.trim() === '' || input.fileAssets.length === 0) {
      throw new TypeError('Arkme World publish text, mutation id, and file assets must not be empty')
    }
    return await this.call<ArkmeWorldPublishResult>('world.publish-file-assets', {
      clientMutationId: input.clientMutationId,
      textContent: input.textContent,
      fileAssets: input.fileAssets,
    }, signal)
  }

  /** Resolve one Provider-issued World image ref without exposing its signed source URL. */
  async readWorldImage(imageRef: string, signal?: AbortSignal): Promise<ArkmeImagePayload> {
    if (imageRef.trim() === '') throw new TypeError('Arkme World image reference must not be empty')
    return await this.call<ArkmeImagePayload>('world.image.read', { imageRef }, signal)
  }

  /** Read the current account's Arrangement owner projection. */
  async arrangements(
    options: { status?: ArkmeArrangementListStatus; limit?: number; offset?: number; order?: 'board'; boardVersion?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeArrangementPage> {
    return await this.call<ArkmeArrangementPage>('arrangements.list', {
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
      ...(options.order === 'board' ? { order: 'board', ...(options.boardVersion ? { boardVersion: options.boardVersion } : {}) } : {}),
    }, options.signal)
  }

  /** Read plans by their source recording day, never by creation or due date. */
  async recordingDayArrangements(query: ArkmeRecordingArrangementQuery, signal?: AbortSignal): Promise<ArkmeRecordingArrangementPage> {
    return this.call<ArkmeRecordingArrangementPage>('arrangements.recording-day', { ...query }, signal)
  }

  /** Read public reviews and rating summary for one extension. */
  async extensionReviews(
    extensionId: string,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeExtensionReviewPage> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension id must not be empty')
    return await this.call<ArkmeExtensionReviewPage>('extensions.reviews.list', {
      extensionId,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Read one Arrangement through a Provider-issued, account-bound reference. */
  async reorderArrangement(input: ArkmeArrangementReorderInput, signal?: AbortSignal): Promise<ArkmeArrangementReorderResult> {
    if (!input.arrangementRef.trim() || !input.boardVersion.trim() || !input.requestId.trim()) throw new TypeError('Arrangement reorder requires reference, version and request id')
    return await this.call<ArkmeArrangementReorderResult>('arrangements.reorder', { ...input }, signal)
  }

  async conversationArrangements(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeConversationArrangementPage> {
    if (!sourceRef.trim()) throw new TypeError('Conversation source reference is required')
    return this.call('arrangements.conversation.list', { sourceRef, cursor: options.cursor ?? '' }, options.signal)
  }

  async conversationArrangementDetail(sourceRef: string, relatedRef: string, signal?: AbortSignal): Promise<import('../types.js').ArkmeConversationArrangement> {
    if (!sourceRef.trim() || !relatedRef.trim()) throw new TypeError('Conversation and arrangement references are required')
    return this.call('arrangements.conversation.detail', { sourceRef, relatedRef }, signal)
  }
  async teamConversationArrangements(teamConversationRef: string, options: {cursor?:string;signal?:AbortSignal}={}):Promise<import('../types.js').ArkmeConversationArrangementPage>{
    if(!teamConversationRef.trim())throw new TypeError('Team conversation reference is required')
    return this.call('arrangements.conversation.list',{teamConversationRef,cursor:options.cursor??''},options.signal)
  }

  async arrangementDetail(arrangementRef: string, signal?: AbortSignal): Promise<ArkmeArrangementDetail> {
    if (arrangementRef.trim() === '') throw new TypeError('Arrangement reference must not be empty')
    return await this.call<ArkmeArrangementDetail>('arrangements.detail', { arrangementRef }, signal)
  }

  async arrangementReminders(
    options: { unreadOnly?: boolean; limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArrangementReminderPage> {
    return await this.call<ArkmeArrangementReminderPage>('arrangements.reminders.list', {
      ...(options.unreadOnly === undefined ? {} : { unreadOnly: options.unreadOnly }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  async arrangementReminderSummary(signal?: AbortSignal): Promise<ArkmeArrangementReminderSummary> {
    return await this.call<ArkmeArrangementReminderSummary>('arrangements.reminders.summary', undefined, signal)
  }

  async editArrangement(input: import('../types.js').ArkmeArrangementEditInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeArrangementEditResult> {
    return this.call<import('../types.js').ArkmeArrangementEditResult>('arrangements.edit', { ...input }, signal)
  }

  async mutateArrangement(
    arrangementRef: string,
    intent: ArkmeArrangementMutationIntent,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementMutationResult> {
    const normalizedRef = arrangementRef.trim()
    if (normalizedRef === '') throw new TypeError('Arrangement reference must not be empty')
    if (!['start-follow', 'cancel-follow', 'complete', 'cancel-complete', 'delete'].includes(intent)) {
      throw new TypeError('Arrangement mutation intent is invalid')
    }
    return await this.call<ArkmeArrangementMutationResult>(
      'arrangements.mutate',
      { arrangementRef: normalizedRef, intent },
      signal,
    )
  }

  async setArrangementReminderEnabled(
    arrangementRef: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderToggleResult> {
    const normalizedRef = arrangementRef.trim()
    if (normalizedRef === '') throw new TypeError('Arrangement reference must not be empty')
    return await this.call<ArkmeArrangementReminderToggleResult>(
      'arrangements.reminder-enabled',
      { arrangementRef: normalizedRef, enabled },
      signal,
    )
  }

  async markArrangementRemindersRead(
    eventRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderWriteResult> {
    const normalizedRefs = eventRefs.map(eventRef => eventRef.trim())
    if (normalizedRefs.length === 0 || normalizedRefs.some(eventRef => eventRef === '')) {
      throw new TypeError('Reminder references must not be empty')
    }
    if (new Set(normalizedRefs).size !== normalizedRefs.length) {
      throw new TypeError('Reminder references must be unique')
    }
    if (normalizedRefs.length > 50) throw new TypeError('At most 50 reminder references are allowed')
    return await this.call<ArkmeArrangementReminderWriteResult>(
      'arrangements.reminders.mark-read',
      { eventRefs: normalizedRefs },
      signal,
    )
  }

  async markAllArrangementRemindersRead(signal?: AbortSignal): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.call<ArkmeArrangementReminderWriteResult>(
      'arrangements.reminders.mark-all-read',
      undefined,
      signal,
    )
  }

  async clearArrangementReminders(signal?: AbortSignal): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.call<ArkmeArrangementReminderWriteResult>('arrangements.reminders.clear', undefined, signal)
  }

  /** Create a top-level review or reply through the account-bound Host owner. */
  async createExtensionReview(
    input: ArkmeExtensionReviewCreateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionReviewCreateResult> {
    if (input.extensionId.trim() === '' || input.textContent.trim() === '' || input.clientMutationId.trim() === '') {
      throw new TypeError('Arkme extension review id, text, and mutation id must not be empty')
    }
    return await this.call<ArkmeExtensionReviewCreateResult>('extensions.reviews.create', {
      extensionId: input.extensionId,
      textContent: input.textContent,
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      ...(input.parentReviewRef === undefined ? {} : { parentReviewRef: input.parentReviewRef }),
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async listSources(
    directory: ArkmeSourceDirectory,
    options: { limit?: number; cursor?: string; signal?: AbortSignal; localFirst?: boolean; refresh?: boolean } = {},
  ): Promise<ArkmeSourceList> {
    if (options.localFirst === true && (await this.capabilities(options.signal)).features.localFirstDirectory !== true) throw new Error('当前 Provider 不支持本地会话目录')
    return await this.call<ArkmeSourceList>('sources.list', {
      directory,
      ...(options.localFirst === undefined ? {} : { localFirst: options.localFirst }),
      ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  async setBotDirectoryPin(botRef: string, pinned: boolean, signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.localFirstDirectory !== true) throw new Error('当前 Provider 不支持本地会话目录')
    await this.call('conversation.directory.bot-pin', { botRef, pinned }, signal)
  }

  /** Official notification queries never acknowledge user reading. */
  private async requireOfficialNotifications(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.officialNotificationsV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持官方通知',retryable:false})
  }
  async listOfficialNotifications(cursor?: string, signal?: AbortSignal): Promise<ArkmeOfficialNotificationPage> {
    await this.requireOfficialNotifications(signal); return this.call('official-notifications.list', { cursor }, signal)
  }
  async officialNotificationSummary(signal?: AbortSignal): Promise<ArkmeOfficialNotificationSummary> {
    await this.requireOfficialNotifications(signal); return this.call('official-notifications.summary', undefined, signal)
  }
  async officialNotificationDetail(id: string, signal?: AbortSignal): Promise<ArkmeOfficialNotification> {
    await this.requireOfficialNotifications(signal); return this.call('official-notifications.detail', { id }, signal)
  }
  async readOfficialNotifications(input: ArkmeOfficialNotificationRead, signal?: AbortSignal): Promise<ArkmeOfficialNotificationSummary> {
    await this.requireOfficialNotifications(signal); return this.call('official-notifications.read', { ...input }, signal)
  }

  /** MiniApp notification queries never acknowledge user reading. */
  private async requireMiniAppNotifications(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.miniAppNotificationsV1 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持小程序通知', retryable: false })
    }
  }
  async listMiniAppNotifications(
    options: { extensionId?: string; limit?: number; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationPage> {
    await this.requireMiniAppNotifications(signal)
    return this.call('miniapps.notifications.list', {
      ...(options.extensionId ? { extensionId: options.extensionId } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor ? { cursor: options.cursor } : {}),
    }, signal)
  }
  async miniAppNotificationSummary(signal?: AbortSignal): Promise<ArkmeMiniAppNotificationSummary> {
    await this.requireMiniAppNotifications(signal)
    return this.call('miniapps.notifications.summary', undefined, signal)
  }
  async markMiniAppNotificationsRead(
    input: ArkmeMiniAppNotificationReadInput,
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationReadResult> {
    await this.requireMiniAppNotifications(signal)
    return this.call('miniapps.notifications.mark-read', { ...input }, signal)
  }
  async listMiniAppNotificationRules(
    input: { extensionId: string; installationId?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationRulesResult> {
    await this.requireMiniAppNotifications(signal)
    return this.call('miniapps.notifications.rules.list', { ...input }, signal)
  }
  async toggleMiniAppNotificationRule(
    input: ArkmeMiniAppNotificationRuleToggleInput,
    signal?: AbortSignal,
  ): Promise<{ rule: ArkmeMiniAppNotificationRule }> {
    await this.requireMiniAppNotifications(signal)
    return this.call('miniapps.notifications.rules.toggle', { ...input }, signal)
  }
  async deleteMiniAppNotificationRule(
    input: ArkmeMiniAppNotificationRuleDeleteInput,
    signal?: AbortSignal,
  ): Promise<{ deleted: boolean }> {
    await this.requireMiniAppNotifications(signal)
    return this.call('miniapps.notifications.rules.delete', { ...input }, signal)
  }
  /** List effective archives, including topics covered by an ancestor. */
  async listArchives(cursor?: string, signal?: AbortSignal): Promise<ArkmeArchivePage> {
    await this.requireArchiveCapability(signal)
    return this.call('archives.list', { ...(cursor === undefined ? {} : { cursor }) }, signal)
  }
  async getArchiveStates(sourceRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeArchiveState[]> {
    await this.requireArchiveCapability(signal)
    return this.call('archives.state', { sourceRefs }, signal)
  }
  async setArchiveState(input: ArkmeArchiveSetInput, signal?: AbortSignal): Promise<ArkmeArchiveSetResult> {
    await this.requireArchiveCapability(signal)
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || typeof input.selfArchived !== 'boolean') throw new TypeError('Invalid archive precondition')
    return this.call('archives.set', { ...input }, signal)
  }
  async archiveRecord(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<ArkmeRecordArchiveResult> {
    await this.requireArchiveCapability(signal)
    if (sourceRef.trim() === '' || messageActionRef.trim() === '') throw new TypeError('Invalid record archive target')
    return this.call('archives.records.archive', { sourceRef, messageActionRef }, signal)
  }
  async unarchiveRecord(sourceRef: string, messageActionRef: string, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeRecordArchiveState> {
    await this.requireArchiveCapability(signal)
    if (sourceRef.trim() === '' || messageActionRef.trim() === '' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Invalid record unarchive precondition')
    }
    return this.call('archives.records.unarchive', { sourceRef, messageActionRef, expectedRevision }, signal)
  }
  async listArchivedRecordTopics(signal?: AbortSignal): Promise<ArkmeArchivedRecordTopic[]> {
    await this.requireArchiveCapability(signal)
    return this.call('archives.records.topics', {}, signal)
  }
  async listArchivedTopicRecords(
    sourceRef: string,
    options: { cursor?: ArkmeTimelineCursor; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArchivedRecordPage> {
    await this.requireArchiveCapability(options.signal)
    if (sourceRef.trim() === '') throw new TypeError('Arkme topic source reference must not be empty')
    return this.call('archives.records.page', {
      sourceRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }
  async listArchivedRecordUids(signal?: AbortSignal): Promise<string[]> {
    await this.requireArchiveCapability(signal)
    return this.call('archives.records.uids', {}, signal)
  }
  private async requireArchiveCapability(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.entityArchive !== true) throw new Error('当前 Provider 不支持归档管理')
  }

  /** Read or explicitly set the existing topic home preference. */
  async topicHomeVisibility(sourceRef: string, showInHome?: boolean, signal?: AbortSignal): Promise<{ showInHome: boolean }> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme topic source reference must not be empty')
    return await this.call('topic.home-visibility', {
      sourceRef, ...(showInHome === undefined ? {} : { showInHome }),
    }, signal)
  }

  async listCommonGroups(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeCommonGroupPage> {
    if (!sourceRef.trim()) throw new TypeError('Private chat reference is required')
    if ((await this.capabilities(options.signal)).features.commonGroups !== true) throw new Error('当前 Provider 不支持共同群聊')
    return await this.call('group.common.list', { sourceRef, ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async syncCommonGroups(sourceRef: string, signal?: AbortSignal): Promise<ArkmeCommonGroupPage> {
    if (!sourceRef.trim()) throw new TypeError('Private chat reference is required')
    if ((await this.capabilities(signal)).features.commonGroups !== true) throw new Error('当前 Provider 不支持共同群聊')
    return await this.call('group.common.sync', { sourceRef }, signal)
  }

  async publicSocialRead(input: PublicSocialReadInput, signal?: AbortSignal): Promise<PublicSocialReadResult> { if ((await this.capabilities(signal)).features.publicSocialV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Arkme Provider 不支持公开社交，请升级',retryable:false}); return await this.call('social.read', { ...input }, signal) }
  async publicSocialWrite(input: PublicSocialWriteInput, signal?: AbortSignal): Promise<PublicSocialWriteResult> { if ((await this.capabilities(signal)).features.publicSocialV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Arkme Provider 不支持公开社交，请升级',retryable:false}); return await this.call('social.write', { ...input }, signal) }

  async listGroupMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupMemberList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupMemberList>('group.members', { sourceRef, activeOnly: true }, signal)
  }

  async groupAiPolishSettings(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupAiPolishSnapshot> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupAiPolishSnapshot>('source.ai-polish.settings', { sourceRef }, signal)
  }

  async generateGroupAiPolishRule(
    sourceRef: string,
    requirement: string,
    options: { threadMessages?: readonly ArkmeGroupAiPolishThreadMessage[]; targetRuleRef?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    if (sourceRef.trim() === '' || requirement.trim() === '') {
      throw new TypeError('Arkme group source reference and polish requirement must not be empty')
    }
    return await this.call<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.generate-rule', {
      sourceRef, requirement,
      ...(options.threadMessages === undefined ? {} : { threadMessages: options.threadMessages }),
      ...(options.targetRuleRef === undefined || options.targetRuleRef.trim() === '' ? {} : { targetRuleRef: options.targetRuleRef.trim() }),
    }, options.signal)
  }

  async prepareEnableGroupAiPolishRule(
    sourceRef: string,
    ruleRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    if (sourceRef.trim() === '' || ruleRef.trim() === '') {
      throw new TypeError('Arkme group source and AI polish rule references must not be empty')
    }
    return await this.call<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.prepare-enable', {
      sourceRef, ruleRef,
    }, signal)
  }

  async confirmEnableGroupAiPolish(
    confirmationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishMutationResult> {
    if (confirmationRef.trim() === '') throw new TypeError('Arkme AI polish confirmation reference must not be empty')
    return await this.call<ArkmeGroupAiPolishMutationResult>('source.ai-polish.confirm-enable', { confirmationRef }, signal)
  }

  async prepareDisableGroupAiPolish(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.prepare-disable', { sourceRef }, signal)
  }

  async confirmDisableGroupAiPolish(
    confirmationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishMutationResult> {
    if (confirmationRef.trim() === '') throw new TypeError('Arkme AI polish confirmation reference must not be empty')
    return await this.call<ArkmeGroupAiPolishMutationResult>('source.ai-polish.confirm-disable', { confirmationRef }, signal)
  }

  async cachedSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberCache | null> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    return await this.call('source.members.cached', { sourceRef }, signal)
  }

  async pageSourceMembers(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100)) throw new TypeError('Arkme member page limit must be 1-100')
    return await this.call('source.members.page', { sourceRef,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }), ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  async sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeConversationMemberPresentation> {
    if (!sourceRef.trim() || memberRefs.length < 1 || memberRefs.length > 50 || memberRefs.some(ref => !ref.trim())) throw new TypeError('Arkme member presentation needs 1-50 member references')
    return await this.call('source.members.presentation', { sourceRef, memberRefs: [...memberRefs] }, signal)
  }

  async listSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme chat source reference must not be empty')
    return await this.call<ArkmeConversationMemberList>('source.members', { sourceRef, activeOnly: true }, signal)
  }

  /** One server page across current common chats; no read state mutation. */
  async personRecordsPage(sourceRef: string, memberRef: string, options: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal } = {}): Promise<import('../person-records.js').PersonRecordsPage> {
    const { signal, ...params } = options
    if ((await this.capabilities(options.signal)).features.personRecordsV1 !== true) throw new Error('Unsupported Arkme person records contract')
    const result = await this.call<import('../person-records.js').PersonRecordsPage>('source.person-records.page', { sourceRef, memberRef, ...params }, signal)
    if (result.version !== 1) throw new Error('Unsupported Arkme person records contract')
    return result
  }
  async sourceMemberRecords(
    sourceRef: string,
    memberRef: string,
    mode: ArkmeConversationMemberRecordMode,
    options: { limit?: number; beforeSequence?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeConversationMemberRecordPage> {
    if (sourceRef.trim() === '' || memberRef.trim() === '' || !['owner', 'mentioned'].includes(mode)) {
      throw new TypeError('Arkme source, member reference, and member-record mode must be valid')
    }
    return await this.call<ArkmeConversationMemberRecordPage>('source.member-records', {
      sourceRef,
      memberRef,
      mode,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.beforeSequence === undefined ? {} : { beforeSequence: options.beforeSequence }),
    }, options.signal)
  }

  async listGroupMemberCandidates(
    sourceRef: string,
    options: { query?: string; limit?: number; groupSourceRefs?: readonly string[]; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberCandidateList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupMemberCandidateList>('group.member-candidates', {
      sourceRef,
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.groupSourceRefs === undefined ? {} : { groupSourceRefs: options.groupSourceRefs.map(value => value.trim()).filter(value => value !== '') }),
    }, options.signal)
  }

  async groupInvitePreview(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupInvitePreview> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupInvitePreview>('group.invite-preview', { sourceRef }, signal)
  }

  async addGroupMembers(
    sourceRef: string,
    candidateRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeGroupMemberAddResult> {
    const refs = candidateRefs.map(value => value.trim())
    if (sourceRef.trim() === '' || refs.length === 0 || refs.some(value => value === '')) {
      throw new TypeError('Arkme group source and candidate references must not be empty')
    }
    return await this.call<ArkmeGroupMemberAddResult>('group.members.add', { sourceRef, candidateRefs: refs }, signal)
  }

  async groupSelfNickname(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    if ((await this.capabilities(signal)).features.groupSelfNickname !== true) throw new Error('当前 Provider 不支持群昵称')
    return await this.call<ArkmeGroupSelfNickname>('group.self-nickname', { sourceRef: sourceRef.trim() }, signal)
  }

  async setGroupSelfNickname(sourceRef: string, nickname: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    if ((await this.capabilities(signal)).features.groupSelfNickname !== true) throw new Error('当前 Provider 不支持群昵称')
    return await this.call<ArkmeGroupSelfNickname>('group.self-nickname.set', { sourceRef: sourceRef.trim(), nickname }, signal)
  }

  async removeGroupMember(
    sourceRef: string,
    memberRef: string,
    options: { preventRejoin?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberRemoveResult> {
    if (sourceRef.trim() === '' || memberRef.trim() === '') {
      throw new TypeError('Arkme group source and member references must not be empty')
    }
    return await this.call<ArkmeGroupMemberRemoveResult>('group.member-remove', {
      sourceRef: sourceRef.trim(), memberRef: memberRef.trim(), preventRejoin: options.preventRejoin === true,
    }, options.signal)
  }

  async listGroupJoinRestrictions(
    sourceRef: string,
    options: { cursor?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupJoinRestrictionPage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupJoinRestrictionPage>('group.join-restrictions', {
      sourceRef: sourceRef.trim(),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor.trim() }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  async setGroupJoinRestriction(
    sourceRef: string,
    memberRef: string,
    restricted: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupJoinRestrictionMutationResult> {
    if (sourceRef.trim() === '' || memberRef.trim() === '' || typeof restricted !== 'boolean') {
      throw new TypeError('Arkme group source, member reference, and restriction are required')
    }
    return await this.call<ArkmeGroupJoinRestrictionMutationResult>('group.join-restriction.set', {
      sourceRef: sourceRef.trim(), memberRef: memberRef.trim(), restricted,
    }, signal)
  }

  async listGroupBots(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupBotCandidateList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupBotCandidateList>('group.bots', { sourceRef }, signal)
  }

  async addGroupBot(sourceRef: string, botRef: string, signal?: AbortSignal): Promise<ArkmeGroupBotAddResult> {
    if (sourceRef.trim() === '' || botRef.trim() === '') {
      throw new TypeError('Arkme group source and Bot references must not be empty')
    }
    return await this.call<ArkmeGroupBotAddResult>('group.bot.add', { sourceRef, botRef }, signal)
  }

  async removeGroupBot(sourceRef: string, botRef: string, signal?: AbortSignal): Promise<ArkmeGroupBotAddResult> {
    if (sourceRef.trim() === '' || botRef.trim() === '') {
      throw new TypeError('Arkme group source and Bot references must not be empty')
    }
    return await this.call<ArkmeGroupBotAddResult>('group.bot.remove', { sourceRef, botRef }, signal)
  }

  async messageSyncStatus(signal?: AbortSignal): Promise<ArkmeMessageSyncProgress> {
    if ((await this.capabilities(signal)).features.accountMessageSync !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持账号消息同步', retryable: false })
    return this.call('chat.sync.status', {}, signal)
  }

  async retryMessageSync(signal?: AbortSignal): Promise<ArkmeMessageSyncProgress> {
    if ((await this.capabilities(signal)).features.accountMessageSync !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持账号消息同步', retryable: false })
    return this.call('chat.sync.retry', {}, signal)
  }

  /** One bounded subscription per SDK instance; returned dispose/AbortSignal releases it. No polling. */
  observeMessageSync(changed: (progress: ArkmeMessageSyncProgress) => void, options: { signal?: AbortSignal; onError?: (error: unknown) => void } = {}): () => void {
    if (this.syncObservers.size >= 64) throw new Error('Message sync observer capacity exceeded')
    const controller = new AbortController()
    let active = true
    const listener = (progress: ArkmeMessageSyncProgress) => { if (active) changed(progress) }
    this.syncObservers.add(listener)
    const stop = () => {
      if (!active) return
      active = false; controller.abort(); options.signal?.removeEventListener('abort', stop); this.syncObservers.delete(listener)
      if (!this.syncObservers.size) { this.syncConnection?.close(); this.syncConnection = undefined; this.syncSequence++ }
    }
    options.signal?.addEventListener('abort', stop, { once: true })
    if (options.signal?.aborted) { stop(); return stop }
    const sequence = this.syncSequence
    void this.messageSyncStatus(controller.signal).then(progress => {
      if (!active) return
      if (sequence === this.syncSequence) listener(progress)
      if (!this.syncConnection) this.syncConnection = connectArkmeRealtime({
        onOpen: () => {}, onDisconnect: () => {},
        onMessage: event => {
          try {
            const update = JSON.parse(event.data) as import('../types.js').ArkmeChatClientEvent
            if (update.type === 'message-sync-progress') {
              this.syncSequence++
              for (const notify of this.syncObservers) { try { notify(update.progress) } catch { /* A consumer cannot disrupt another listener. */ } }
            } else if (update.type === 'reconcile') {
              const sequence = ++this.syncSequence
              void this.messageSyncStatus().then(progress => {
                if (!this.syncConnection || sequence !== this.syncSequence) return
                for (const notify of this.syncObservers) { try { notify(progress) } catch { /* Consumer isolation. */ } }
              }).catch(error => options.onError?.(error))
            }
          } catch (error) { options.onError?.(error) }
        },
      }, `${this.route}/events`)
    }).catch(error => { if (active) { options.onError?.(error); stop() } })
    return stop
  }
  private syncObservers = new Set<(progress: ArkmeMessageSyncProgress) => void>()
  private syncConnection: { close(): void } | undefined
  private syncSequence = 0

  /** Resolves only after server acknowledgement. source-read-pending means the Host saved the observed cursor for recovery. */
  async markSourceRead(sourceRef: string, readSequence: number, signal?: AbortSignal): Promise<ArkmeSourceReadResult> {
    if ((await this.capabilities(signal)).features.durableChatReadCursor !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持已读游标的离线恢复', retryable: false })
    }
    return await this.call('source.mark-read', { sourceRef, readSequence }, signal)
  }

  async readChatTimeline(sourceRef: string, query: import('../unified-chat-timeline.js').ArkmeUnifiedTimelineQuery = {}, signal?: AbortSignal): Promise<ArkmeTimelinePage> {
    const features = (await this.capabilities(signal)).features
    if (features.unifiedChatTimeline !== true || (query.reconcile || query.anchorId) && features.durableChatTimeline !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持所请求的聊天时间线能力', retryable: false })
    return await this.readSource(sourceRef, { cursor: { unified: query }, ...(query.limit === undefined ? {} : { limit: query.limit }), ...(signal === undefined ? {} : { signal }) })
  }

  async readSource(
    sourceRef: string,
    options: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal; background?: boolean } = {},
  ): Promise<ArkmeTimelinePage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    return await this.call<ArkmeTimelinePage>('source.timeline', {
      sourceRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.background === true ? { background: true } : {}),
    }, options.signal)
  }

  async readSourceAround(
    sourceRef: string,
    itemUid: string,
    recordOwnerUserId: RecordOwnerId,
    options: { beforeLimit?: number; afterLimit?: number; signal?: AbortSignal; deferBotProfiles?: boolean } = {},
  ): Promise<ArkmeTimelineAroundPage> {
    if (sourceRef.trim() === '' || itemUid.trim() === '' || recordOwnerId(recordOwnerUserId) === 0) {
      throw new TypeError('Arkme timeline around requires a source, record uid, and record owner')
    }
    return await this.call<ArkmeTimelineAroundPage>('source.timeline-around', {
      sourceRef,
      itemUid,
      recordOwnerUserId,
      ...(options.beforeLimit === undefined ? {} : { beforeLimit: options.beforeLimit }),
      ...(options.afterLimit === undefined ? {} : { afterLimit: options.afterLimit }),
      ...(options.deferBotProfiles === true ? { deferBotProfiles: true } : {}),
    }, options.signal)
  }

  async messageReadReceiptSummaries(
    sourceRef: string,
    items: readonly ArkmeMessageReadReceiptQueryItem[],
    signal?: AbortSignal,
  ): Promise<ArkmeMessageReadReceiptSummaryList> {
    const normalizedSourceRef = sourceRef.trim()
    if (normalizedSourceRef === '' || items.length < 1 || items.length > ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS) {
      throw new TypeError(`Arkme message read receipts require one source and 1-${String(ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS)} messages`)
    }
    const seen = new Set<string>()
    const normalizedItems = items.map(item => {
      const itemUid = item.itemUid.trim()
      const sequence = Math.trunc(item.sequence)
      const key = `${itemUid}\u0000${String(sequence)}`
      if (itemUid === '' || !Number.isSafeInteger(item.sequence) || sequence <= 0 || seen.has(key)) {
        throw new TypeError('Arkme message read receipt item identity is invalid or duplicated')
      }
      seen.add(key)
      return { itemUid, sequence }
    })
    return await this.call<ArkmeMessageReadReceiptSummaryList>(
      'source.read-receipts.summary-list',
      { sourceRef: normalizedSourceRef, items: normalizedItems },
      signal,
    )
  }

  async messageReadReceiptDetail(
    sourceRef: string,
    itemUid: string,
    sequence: number,
    signal?: AbortSignal,
    options: { basicOnly?: boolean } = {},
  ): Promise<ArkmeMessageReadReceiptDetail> {
    const normalizedSourceRef = sourceRef.trim()
    const normalizedItemUid = itemUid.trim()
    if (normalizedSourceRef === '' || normalizedItemUid === '' || !Number.isSafeInteger(sequence) || sequence <= 0) {
      throw new TypeError('Arkme group message read receipt identity is invalid')
    }
    return await this.call<ArkmeMessageReadReceiptDetail>(
      'source.read-receipts.detail',
      { sourceRef: normalizedSourceRef, itemUid: normalizedItemUid, sequence, ...(options.basicOnly === undefined ? {} : { basicOnly: options.basicOnly }) },
      signal,
    )
  }

  async groupIdentityContext(sourceRef:string,signal?:AbortSignal):Promise<import('../team-group-contract.js').TeamGroupContext>{
    if((await this.capabilities(signal)).features.teamGroupRepresentation!==1)throw new Error('当前 Provider 不支持群内团队身份')
    return await this.call('team.app.group.context',{sourceRef},signal)
  }
  async teamGroups(request:import('../team-group-contract.js').TeamGroupRequest,signal?:AbortSignal):Promise<import('../team-group-contract.js').TeamGroupResponse>{
    if((await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持团队群工作区，请升级',retryable:false})
    return await this.call('team.app.group.request',{request},signal)
  }
  async teamWorkspace(request:import('../team-group-contract.js').TeamWorkspaceRequest,signal?:AbortSignal):Promise<import('../team-group-contract.js').TeamWorkspaceResponse>{
    if((await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持团队群工作区，请升级',retryable:false})
    return await this.call('team.app.workspace.request',{request},signal)
  }
  async teamOutboundOpen(teamRef:string,recipient:import('../team-outbound-contract.js').TeamOutboundRecipient,requestUid:string,signal?:AbortSignal):Promise<import('../team-outbound-contract.js').TeamOutboundOpenResult>{
    if((await this.capabilities(signal)).features.teamOutboundReception!==1)throw new Error('当前 Provider 不支持主动团队接待，请升级')
    return await this.call('team.app.outbound.open',{teamRef,recipient,requestUid},signal)
  }
  async teamPublicCard(jotmoId:string,signal?:AbortSignal):Promise<import('../team-group-contract.js').TeamPublicCard>{
    if((await this.capabilities(signal)).features.teamGroupRepresentation!==1)throw new Error('当前 Provider 不支持公开团队名片')
    return await this.call('team.app.public-card',{jotmoId},signal)
  }
  async sendText(
    sourceRef: string,
    textContent: string,
    options: {
      recordUid?: string
      relationUid?: string
      representation?: TeamRepresentationSelection; sendAtMillis?: number; agentAuthored?: boolean
      teamMentions?: readonly import('../types.js').ArkmeTeamMentionInput[]
      humanMentions?: readonly ArkmeHumanMentionInput[]
      botMentions?: readonly ArkmeBotMentionInput[]
      botRefs?: readonly string[]
      expectedUserId?: number
      textFormat?: 'plain' | 'markdown'
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeSourceSendResult> {
    if (sourceRef.trim() === '' || textContent.trim() === '') {
      throw new TypeError('Arkme source reference and text must not be empty')
    }
    if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
      throw new TypeError('Invalid Arkme textFormat')
    }
    if (options.textFormat === 'markdown') {
      const scoped = AbortSignal.any([this.requestLifetime.signal, ...(options.signal ? [options.signal] : [])])
      scoped.throwIfAborted()
      if ((await this.capabilities(scoped)).features.markdownTextSendV1 !== true) {
        throw new ArkmeClientError({
          code: 'CAPABILITY_UNSUPPORTED',
          message: '当前 Provider 不支持 Markdown 文本发送，请升级或开启 Markdown 能力',
          retryable: false,
        })
      }
      scoped.throwIfAborted()
    }
    return await this.call<ArkmeSourceSendResult>('source.send-text', {
      sourceRef,
      textContent,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...(options.representation===undefined?{}:{representation:options.representation}),
      ...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis}),
      ...(options.agentAuthored === true ? { agentAuthored: true } : {}),
      ...(options.teamMentions === undefined ? {} : { teamMentions: options.teamMentions }),
      ...(options.humanMentions === undefined ? {} : { humanMentions: options.humanMentions }),
      ...(options.botMentions === undefined ? {} : { botMentions: options.botMentions }),
      ...(options.botRefs === undefined ? {} : { botRefs: options.botRefs }),
      ...(options.textFormat === undefined ? {} : { textFormat: options.textFormat }),
      ...expectedUserIdParam(options.expectedUserId),
    }, options.signal)
  }

  async copyMessageLink(
    sourceRef: string,
    actionRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeMessageCopyLinkResult> {
    const refs = actionRefs.map(value => value.trim()).filter(value => value !== '')
    if (sourceRef.trim() === '' || refs.length === 0 || refs.length > 100 || new Set(refs).size !== refs.length) {
      throw new TypeError('Arkme message link action references must be 1-100 unique values')
    }
    return await this.call<ArkmeMessageCopyLinkResult>('source.message-copy-link', { sourceRef, actionRefs: refs }, signal)
  }

  async sharedRecordingDetail(detailRef: string, options: { sourceRef?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeSharedRecordingPreview> {
    if (!detailRef.trim() || detailRef.length > 4096) throw new TypeError('Arkme shared recording reference is invalid')
    return this.call('source.shared-recording-detail', { detailRef: detailRef.trim(), ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }) }, options.signal)
  }

  async reportMessage(
    messageRef: string,
    reportType: ArkmeMessageReportType,
    options: { sourceRef?:string;reason?: string; requestUid?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMessageReportResult> {
    const normalizedMessageRef = messageRef.trim()
    const reason = options.reason?.trim() ?? ''
    if (normalizedMessageRef === '' || normalizedMessageRef.length > 4_096) {
      throw new TypeError('Arkme message reference must not be empty or exceed 4096 characters')
    }
    if (![1, 2, 3, 4].includes(reportType) || (reportType === 4 && reason === '') || [...reason].length > 500) {
      throw new TypeError('Arkme message report type or reason is invalid')
    }
    const requestUid = (options.requestUid ?? crypto.randomUUID()).trim().toLowerCase()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestUid)) {
      throw new TypeError('Arkme message report request UID is invalid')
    }
    return await this.call<ArkmeMessageReportResult>('source.message-report', {
      messageRef: normalizedMessageRef,
      reportType,
      ...(options.sourceRef===undefined?{}:{sourceRef:options.sourceRef}),
      ...(reason === '' ? {} : { reason }),
      requestUid,
    }, options.signal)
  }

  private async requireConversationRecall(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.conversationRecallV1 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Host 不支持撤回规则与详情', retryable: false })
    }
  }

  async recallPolicy(target: RecallTarget, signal?: AbortSignal): Promise<RecallPolicyState> {
    await this.requireConversationRecall(signal)
    return this.call('conversation.recall-policy.query', { ...target }, signal)
  }

  async changeRecallPolicy(target: RecallTarget, command: RecallCommand, signal?: AbortSignal): Promise<RecallPolicyEvent> {
    await this.requireConversationRecall(signal)
    return this.call('conversation.recall-policy.change', { ...target, command }, signal)
  }

  async recallSnapshot(target: RecallSnapshotTarget, signal?: AbortSignal): Promise<RecallSnapshot> {
    await this.requireConversationRecall(signal)
    return this.call('conversation.recall-snapshot', { ...target }, signal)
  }

  async changeChatMessage(sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.personalMessageActionsV2 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持本人删除或发送者撤回，请升级', retryable: false })
    }
    return await this.call<import('../chat-message-actions.js').ChatMessageActionResult>('source.chat-message-action', { sourceRef, actionRef, action }, signal)
  }

  async deleteTeamMessage(conversationRef: string, messageRef: string, signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.personalMessageActionsV2 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持本人删除或发送者撤回，请升级', retryable: false })
    }
    return await this.call<import('../chat-message-actions.js').TeamMessageDeletionResult>('team.messages.delete', { conversationRef, messageRef }, signal)
  }

  async withdrawGroupMessage(
    messageWithdrawalRef: string,
    signal?: AbortSignal,
    sourceRef?:string,
  ): Promise<ArkmeMessageWithdrawalResult> {
    const normalized = messageWithdrawalRef.trim()
    if (normalized === '' || normalized.length > 4_096) {
      throw new TypeError('Arkme message withdrawal reference must not be empty or exceed 4096 characters')
    }
    return await this.call<ArkmeMessageWithdrawalResult>('source.message-withdraw', {
      messageWithdrawalRef: normalized,
      ...(sourceRef===undefined?{}:{sourceRef}),
    }, signal)
  }

  async resolveMessageCopyLink(
    sid: string,
    signal?: AbortSignal,
  ): Promise<ArkmeMessageCopyLinkResolveResult> {
    const normalizedSid = sid.trim()
    if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
      throw new TypeError('Arkme message copy-link sid must be 16 alphanumeric characters')
    }
    return await this.call<ArkmeMessageCopyLinkResolveResult>('source.message-copy-link.resolve', { sid: normalizedSid }, signal)
  }

  async extendMessageCopyLink(
    sid: string,
    textContent: string,
    options: { itemIndex?: number; recordUid?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMessageCopyLinkExtendResult> {
    const normalizedSid = sid.trim()
    const text = textContent.trim()
    const itemIndex = Math.trunc(options.itemIndex ?? 0)
    if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
      throw new TypeError('Arkme message copy-link sid must be 16 alphanumeric characters')
    }
    if (text === '') throw new TypeError('Arkme message copy-link extension text must not be empty')
    if (itemIndex < 0 || itemIndex >= 100) throw new TypeError('Arkme message copy-link item index must be 0-99')
    return await this.call<ArkmeMessageCopyLinkExtendResult>('source.message-copy-link.extend', {
      sid: normalizedSid,
      itemIndex,
      textContent: text,
      recordUid: options.recordUid ?? crypto.randomUUID(),
    }, options.signal)
  }

  private async requireMessageTextAnchors(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.messageTextAnchorsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持同步标记与局部引用，请升级', retryable: false })
  }
  async messageMarkCapabilities(sourceRef: string, signal?: AbortSignal): Promise<import('../message-annotations.js').MessageUnderlineCapabilities> {
    await this.requireMessageTextAnchors(signal)
    return this.call('source.message-underline.capabilities', { sourceRef }, signal)
  }
  async messageMarks(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal): Promise<{ actionRef: string; snapshot: import('../message-annotations.js').MessageUnderlineSnapshot }[]> {
    await this.requireMessageTextAnchors(signal)
    if (actionRefs.length < 1 || actionRefs.length > 40) throw new TypeError('Expected 1-40 signed message action references')
    return this.call('source.message-underline.list', { sourceRef, actionRefs }, signal)
  }
  async changeMessageMark(sourceRef: string, messageActionRef: string, change: import('../message-annotations.js').MessageUnderlineChange, signal?: AbortSignal): Promise<import('../message-annotations.js').MessageUnderlineSnapshot> {
    await this.requireMessageTextAnchors(signal)
    return this.call('source.message-underline.change', { sourceRef, messageActionRef, change }, signal)
  }
  async captureMessageQuote(sourceRef: string, messageActionRef: string, start: number, end: number, signal?: AbortSignal): Promise<import('../message-quote.js').ArkmeMessageQuote> {
    await this.requireMessageTextAnchors(signal)
    return this.call('source.message-anchor.capture', { sourceRef, messageActionRef, start, end }, signal)
  }
  async messageQuoteCapabilities(sourceRef: string, signal?: AbortSignal): Promise<import('../message-quote.js').ArkmeQuoteReplyCapabilities> {
    await this.requireMessageTextAnchors(signal)
    return this.call('source.message-extension.capabilities', { sourceRef }, signal)
  }

  private async requireAccountModels(signal?:AbortSignal){if((await this.capabilities(signal)).features.accountModelsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持账号模型，请升级',retryable:false})}
  async accountModels(expectedAccountScope:string,signal?:AbortSignal):Promise<import('../account-models.js').AccountModelSettings>{signal=this.scopedAccountSignal(signal);await this.requireAccountModels(signal);return this.call('models.account.query',{expectedAccountScope},signal)}
  async saveAccountModel(expectedAccountScope:string,input:import('../account-models.js').AccountModelSave,signal?:AbortSignal):Promise<import('../account-models.js').AccountModelSettings>{signal=this.scopedAccountSignal(signal);await this.requireAccountModels(signal);return this.call('models.account.save',{expectedAccountScope,input},signal)}
  async accountModelPreferences(expectedAccountScope:string,revision:number,preferences:import('../account-models.js').AccountModelPreferences,signal?:AbortSignal):Promise<import('../account-models.js').AccountModelSettings>{signal=this.scopedAccountSignal(signal);await this.requireAccountModels(signal);return this.call('models.preferences.save',{expectedAccountScope,revision,preferences},signal)}
  async disableAccountModel(expectedAccountScope:string,revision:number,uid:string,disabled:boolean,signal?:AbortSignal):Promise<import('../account-models.js').AccountModelSettings>{signal=this.scopedAccountSignal(signal);await this.requireAccountModels(signal);return this.call('models.account.disable',{expectedAccountScope,revision,uid,disabled},signal)}
  async accountModelUsage(expectedAccountScope:string,query:import('../account-models.js').ModelUsageQuery,signal?:AbortSignal):Promise<import('../account-models.js').ModelUsagePage>{signal=this.scopedAccountSignal(signal);await this.requireAccountModels(signal);return this.call('models.usage.query',{expectedAccountScope,query},signal)}
  async modelDirectory(expectedAccountScope: string, signal?: AbortSignal, options?: { officialOnly?: boolean }): Promise<import('../model-directory.js').UnifiedModelCatalog> {
    return this.call('models.directory', { expectedAccountScope, ...(options?.officialOnly === true ? { officialOnly: true } : {}) }, signal)
  }

  async modelHubCatalog(expectedAccountScope: string, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.catalog', { expectedAccountScope }, this.scopedAccountSignal(signal))
  }
  async saveModelHubPlatform(expectedAccountScope: string, input: import('../model-hub.js').ModelHubPlatformSaveRequest, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.platform.save', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async testModelHubPlatform(expectedAccountScope: string, input: import('../model-hub.js').ModelHubPlatformTestRequest, signal?: AbortSignal): Promise<import('../model-hub.js').ModelHubPlatformTestResponse> {
    return this.call('models.hub.platform.test', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async identifyModelHubKey(expectedAccountScope: string, input: import('../model-hub.js').ModelHubIdentifyKeyRequest, signal?: AbortSignal): Promise<import('../model-hub.js').ModelHubIdentifyKeyResponse> {
    return this.call('models.hub.platform.identifyKey', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async deleteModelHubPlatform(expectedAccountScope: string, input: import('../model-hub.js').ModelHubPlatformDeleteRequest, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.platform.delete', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async saveModelHubCustomModel(expectedAccountScope: string, input: import('../model-hub.js').ModelHubCustomModelSaveRequest, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.custom.save', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async deleteModelHubCustomModel(expectedAccountScope: string, input: import('../model-hub.js').ModelHubCustomModelDeleteRequest, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.custom.delete', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async saveModelHubPreferences(expectedAccountScope: string, input: import('../model-hub.js').ModelHubPreferencesSaveRequest, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.preferences.save', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async applyModelHubMigration(expectedAccountScope: string, input: import('../model-hub.js').ModelHubMigrationApplyRequest, signal?: AbortSignal): Promise<import('../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.migration.apply', { expectedAccountScope, input }, this.scopedAccountSignal(signal))
  }
  async executeModelHubMedia(input: import('../model-hub.js').ModelHubMediaExecuteRequest, expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../model-hub.js').ModelHubMediaExecuteResponse> {
    return this.call('models.hub.media.execute', { ...(expectedAccountScope ? { expectedAccountScope } : {}), input }, this.scopedAccountSignal(signal))
  }
  async queryModelHubMediaJobs(input: import('../model-hub.js').ModelHubMediaJobsQueryRequest, expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../model-hub.js').ModelHubMediaJobsQueryResponse> {
    return this.call('models.hub.media.jobs', { ...(expectedAccountScope ? { expectedAccountScope } : {}), input }, this.scopedAccountSignal(signal))
  }
  async cancelModelHubMediaJob(input: import('../model-hub.js').ModelHubMediaJobCancelRequest, expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../model-hub.js').ModelHubMediaJobCancelResponse> {
    return this.call('models.hub.media.cancel', { ...(expectedAccountScope ? { expectedAccountScope } : {}), input }, this.scopedAccountSignal(signal))
  }
  async modelHubArkoCapabilities(expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../model-hub.js').ModelHubArkoCapabilitiesResponse> {
    return this.call('models.hub.arkoCapabilities', { ...(expectedAccountScope ? { expectedAccountScope } : {}) }, this.scopedAccountSignal(signal))
  }

  private async requireSelectedTextForward(signal?:AbortSignal):Promise<AbortSignal> {
    signal=AbortSignal.any([this.requestLifetime.signal,...(signal?[signal]:[])])
    signal.throwIfAborted()
    if((await this.capabilities(signal)).features.selectedTextForwardV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持云端选段摘录，请升级',retryable:false})
    return signal
  }
  async prepareSelectedText(input:{expectedAccountKey:string;quote:import('../selected-text-note.js').SelectedTextNoteQuote},signal?:AbortSignal):Promise<import('../selected-text-note.js').SelectedTextNoteQuote>{const scoped=await this.requireSelectedTextForward(signal);return this.call('selected-text.prepare',input,scoped)}
  async forwardSelectedText(input:import('../selected-text-note.js').SelectedTextForwardInput,signal?:AbortSignal):Promise<ArkmeSourceSendResult>{const scoped=await this.requireSelectedTextForward(signal);return this.call('selected-text.forward',{...input},scoped)}
  async excerptOriginal(recordUid:string,options:{sourceRef?:string;messageActionRef?:string;signal?:AbortSignal}={}):Promise<import('../record-excerpt.js').RecordExcerptOriginal>{const {signal,...occurrence}=options;const scoped=await this.requireSelectedTextForward(signal);return this.call('excerpt.original',{recordUid,...occurrence},scoped)}
  async sourceMessageExtensionSummaries(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal): Promise<import('../message-extension-summary.js').ArkmeMessageExtensionSummaryItem[]> {
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.messageExtensionSummariesV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持完整评论汇总，请升级', retryable: false })
    if (!sourceRef.trim() || !actionRefs.length || actionRefs.length > 40 || actionRefs.some(ref => !ref.trim())) throw new TypeError('Expected authorized source and message action references')
    scoped.throwIfAborted()
    const result = await this.call<import('../message-extension-summary.js').ArkmeMessageExtensionSummaryItem[]>('source.message-extension.summaries', { sourceRef, actionRefs }, scoped)
    scoped.throwIfAborted()
    return result
  }

  async sourceMessageExtensionContext(
    sourceRef: string,
    messageActionRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceMessageExtensionContext> {
    if (sourceRef.trim() === '' || messageActionRef.trim() === '') {
      throw new TypeError('Arkme source message extension requires a source and action reference')
    }
    return await this.call<ArkmeSourceMessageExtensionContext>('source.message-extension.context', {
      sourceRef, messageActionRef,
    }, signal)
  }

  private async requireThoughtReplyProvider(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.arkoThoughtRepliesV1 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持想法回复，请升级', retryable: false })
    }
  }

  async sourceMessageThoughts(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<import('../record-thought-contract.js').ArkmeRecordThoughts> {
    if (!sourceRef.trim() || !messageActionRef.trim()) throw new TypeError('Expected signed source and message references')
    await this.requireThoughtReplyProvider(signal)
    return this.call('source.message-thoughts.query', { sourceRef, messageActionRef }, signal)
  }
  async sourceMessageThoughtContinuations(sourceRef: string, messageActionRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../thought-continuation.js').ArkmeThoughtContinuationPage> {
    if ((await this.capabilities(options.signal)).features.arkoThoughtContinuationsV1 !== true)
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持评论续答，请升级', retryable: false })
    return this.call('source.message-thought-continuations.query', { sourceRef, messageActionRef, ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }
  async retrySourceMessageThoughtContinuation(sourceRef: string, messageActionRef: string, id: string, signal?: AbortSignal): Promise<import('../thought-continuation.js').ArkmeThoughtContinuationPage> {
    if ((await this.capabilities(signal)).features.arkoThoughtContinuationsV1 !== true)
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持评论续答，请升级', retryable: false })
    return this.call('source.message-thought-continuations.retry', { sourceRef, messageActionRef, id }, signal)
  }

  /** Read a single comment page; the existing context method reads the complete tree. */
  async sourceMessageExtensionPage(sourceRef: string, messageActionRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeSourceMessageExtensionContext> {
    if (!sourceRef.trim() || !messageActionRef.trim()) throw new TypeError('Arkme source message extension requires a source and action reference')
    return this.call('source.message-extension.context', { sourceRef, messageActionRef, paginated: true,
      ...(options.cursor ? { pageCursor: options.cursor } : {}) }, options.signal)
  }

  async extendSourceMessage(
    sourceRef: string,
    messageActionRef: string,
    textContent: string,
    options: { representation?: TeamRepresentationSelection; sendAtMillis?: number; recordUid?: string; relationUid?: string; parentRecordUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: import('../message-quote.js').ArkmeMessageQuote; fileRefs?: readonly string[]; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceMessageExtendResult> {
    if (options.thoughtReplyRef || options.privateThoughtReplyRef) await this.requireThoughtReplyProvider(options.signal)
    if (options.quote !== undefined) await this.requireMessageTextAnchors(options.signal)
    const fileRefs = [...new Set((options.fileRefs ?? []).map(value => value.trim()).filter(value => value !== ''))]
    if (sourceRef.trim() === '' || messageActionRef.trim() === '' || (textContent.trim() === '' && fileRefs.length === 0)) {
      throw new TypeError('Arkme source message extension requires a target and text or attachments')
    }
    if (fileRefs.length > 9) throw new TypeError('Arkme source message extension accepts at most 9 attachments')
    return await this.call<ArkmeSourceMessageExtendResult>('source.message-extension.extend', {
      sourceRef, messageActionRef, textContent,
      ...(options.representation === undefined ? {} : { representation: options.representation }),
      ...(options.sendAtMillis === undefined ? {} : { sendAtMillis: options.sendAtMillis }),
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...(options.parentRecordUid?.trim() ? { parentRecordUid: options.parentRecordUid.trim() } : {}),
 ...(options.thoughtReplyRef ? { thoughtReplyRef: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { privateThoughtReplyRef: options.privateThoughtReplyRef } : {}),
      ...(options.quote === undefined ? {} : { quote: options.quote }),
      fileRefs,
    }, options.signal)
  }

  async resolveLinkMetadata(
    url: string,
    signal?: AbortSignal,
  ): Promise<ArkmeLinkMetadata> {
    const normalizedUrl = url.trim()
    if (normalizedUrl === '' || normalizedUrl.length > 2_048) {
      throw new TypeError('Arkme link metadata URL must not be empty')
    }
    return await this.call<ArkmeLinkMetadata>('source.link-metadata.resolve', { url: normalizedUrl }, signal)
  }

  async forwardMessages(
    sourceRef: string,
    actionRefs: readonly string[],
    options: { representation?:TeamRepresentationSelection; sendAtMillis?:number; targetSourceRef?: string; recordUid?: string; relationUid?: string; commentText?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceSendResult> {
    const refs = actionRefs.map(value => value.trim()).filter(value => value !== '')
    if (sourceRef.trim() === '' || refs.length === 0 || refs.length > 100 || new Set(refs).size !== refs.length) {
      throw new TypeError('Arkme forward action references must be 1-100 unique values')
    }
    return await this.call<ArkmeSourceSendResult>('source.forward-messages', {
      sourceRef,
      ...(options.representation?{representation:options.representation}:{}),
      ...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis}),
      ...(options.targetSourceRef === undefined || options.targetSourceRef.trim() === '' ? {} : { targetSourceRef: options.targetSourceRef.trim() }),
      actionRefs: refs,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...(options.commentText === undefined || options.commentText.trim() === '' ? {} : { commentText: options.commentText.trim() }),
    }, options.signal)
  }

  /** Import a staged, account-bound file; cloud credentials and object keys stay in Host. */
  async importRecordingFile(input: RecordingFileImportInput, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    if (!/^arkme-file-v1\.[0-9a-f-]{36}$/.test(input.fileRef)
      || !Number.isSafeInteger(input.startAtMillis)
      || !isRecordingInstantOnOrAfterUnixEpoch(input.startAtMillis)
      || !['self', 'other'].includes(input.ownership)) throw new TypeError('Invalid recording import input')
    const timeZone = input.timeZone === undefined ? undefined : recordingTimeZone(input.timeZone)
    await this.requireRecordingFileImport(signal)
    const { features } = await this.capabilities(signal)
    if (input.strategy !== undefined && features.recordingStrategiesV1 !== true) throw new Error('当前 Provider 不支持选择录音策略')
    if (input.sourceTag !== undefined && features.recordingOriginTraceability !== true) throw new Error('当前 Provider 不支持录音来源备注')
    return this.call('recordings.import.file', {
      ...(input.strategy === undefined ? {} : { strategy: input.strategy }),
      ...(timeZone === undefined ? {} : { timeZone }),
      ...(input.sourceTag === undefined ? {} : { sourceTag: input.sourceTag }),
      fileRef: input.fileRef, startAtMillis: input.startAtMillis, ownership: input.ownership,
    }, signal)
  }

  /** Local same-origin desktop access; device operations never expose ports or file paths. */
  async localRecorders(signal?: AbortSignal): Promise<import('../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.snapshot', {}, signal)
  }
  async discoverLocalRecorders(signal?: AbortSignal): Promise<import('../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.discover', {}, signal)
  }
  async syncLocalRecorder(deviceId: string, signal?: AbortSignal): Promise<import('../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.sync', { deviceId }, signal)
  }
  async stopLocalRecorder(deviceId: string, signal?: AbortSignal): Promise<import('../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.stop', { deviceId }, signal)
  }
  async prepareLocalRecorderAudio(deviceId: string, recordingId: string, signal?: AbortSignal): Promise<import('../local-recorder/contract.js').LocalRecorderAudio> {
    return this.call('recorders.local.prepare', { deviceId, recordingId }, signal)
  }
  async importLocalRecorderAudio(input: { deviceId: string; recordingId: string; startAtMillis: number; ownership: 'self' | 'other' }, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    return this.call('recorders.local.import', input, signal)
  }

  async recordingImportStatus(importRef: string, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    if (importRef.trim() === '') throw new TypeError('A recording import reference is required')
    await this.requireRecordingFileImport(signal)
    return this.call('recordings.import.status', { importRef }, signal)
  }

  async retryRecordingImport(importRef: string, expectedRevision: number, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    if (importRef.trim() === '' || !Number.isSafeInteger(expectedRevision) || expectedRevision <= 0) {
      throw new TypeError('A recording import reference and positive revision are required')
    }
    await this.requireRecordingFileImport(signal)
    return this.call('recordings.import.retry', { importRef, expectedRevision }, signal)
  }

  private async requireRecordingFileImport(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.recordingFileImport !== true) throw new Error('当前 Provider 不支持录音文件导入')
    signal?.throwIfAborted()
  }

  async recordingTranscriptVersions(dateStamp: number, options: Pick<ArkmeRecordingTranscriptPageOptions, 'cursor' | 'window' | 'source' | 'signal'> = {}): Promise<import('../types.js').ArkmeRecordingTranscriptVersionPage> {
    if (!Number.isSafeInteger(dateStamp) || (options.window ? dateStamp < -26 * 3600_000 : !isRecordingLocalDateOnOrAfterMinimum(dateStamp))) throw new TypeError('A recording date timestamp is required')
    if ((await this.capabilities(options.signal)).features.recordingTranscriptVersions !== true) return { supported: false, versions: [], nextCursor: '' }
    return this.call('recordings.transcript.versions', {
      dateStamp, ...(options.source ? { source: options.source } : {}), ...(options.window ? { window: options.window } : {}), ...(options.cursor ? { cursor: options.cursor } : {}),
    }, options.signal)
  }

  async recordingTranscriptPage(dateStamp: number, options: ArkmeRecordingTranscriptPageOptions = {}): Promise<ArkmeRecordingTranscriptPage> {
    if (!Number.isSafeInteger(dateStamp) || (options.window ? dateStamp < -26 * 3600_000 : !isRecordingLocalDateOnOrAfterMinimum(dateStamp))) throw new TypeError('A recording date timestamp is required')
    const { features } = await this.capabilities(options.signal)
    if (features.recordingTranscriptPages !== true) throw new Error('当前 Provider 不支持录音分页读取')
    if (options.versionRef && features.recordingTranscriptVersions !== true) throw new Error('当前 Provider 不支持转写历史版本')
    if (options.originKeys && options.originKeys.length > 0 && features.recordingOriginTraceability !== true) {
      throw new Error('当前 Provider 不支持按录音设备来源筛选')
    }
    return await this.call<ArkmeRecordingTranscriptPage>('recordings.transcript.page', {
      dateStamp, ...(options.window === undefined ? {} : {window: options.window}), ...(options.source === undefined ? {} : { source: options.source }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.versionRef ? { versionRef: options.versionRef } : {}),
      ...(options.originKeys && options.originKeys.length > 0 ? { originKeys: options.originKeys } : {}),
    }, options.signal)
  }

  async relatedRecordingEligibility(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeRelatedRecordingEligibility> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    return await this.call<ArkmeRelatedRecordingEligibility>(
      'related-recordings.eligibility', { sourceRef }, signal,
    )
  }

  async relatedRecordings(
    sourceRef: string,
    options: ArkmeRelatedRecordingPageOptions = {},
  ): Promise<ArkmeRelatedRecordingPage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    return await this.call<ArkmeRelatedRecordingPage>('related-recordings.page', {
      sourceRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.monthKey === undefined ? {} : { monthKey: options.monthKey }),
      ...(options.timezoneOffsetMillis === undefined ? {} : { timezoneOffsetMillis: options.timezoneOffsetMillis }),
      ...(options.includeTimeIndex === undefined ? {} : { includeTimeIndex: options.includeTimeIndex }),
    }, options.signal)
  }

  async sendRich(
    sourceRef: string,
    input: ArkmeRichSendInput,
    options: { recordUid?: string; relationUid?: string; expectedUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceSendResult> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    return await this.call<ArkmeSourceSendResult>('source.send-rich', {
      sourceRef,
      ...input,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...expectedUserIdParam(options.expectedUserId),
    }, options.signal)
  }

  async favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> {
    return await this.call<ArkmeFavoriteStickerList>('favorite-stickers.list', undefined, signal)
  }

  /** Query readPriority:'interactive' keeps explicit fact reads ahead of passive previews; actorPresentation controls enrichment separately. */
  async reactions<R extends import('../reaction-contract.js').ReactionRequest>(input: R, signal?: AbortSignal): Promise<import('../reaction-contract.js').ReactionResponse<R>> {
    if ((await this.capabilities(signal)).features.reactionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持表态，请升级', retryable: false })
    return await this.call('reactions', input, signal)
  }

  async worldPublications<R extends import('../world-publication-contract.js').WorldPublicationRequest>(input: R, signal?: AbortSignal): Promise<import('../world-publication-contract.js').WorldPublicationResponse<R>> {
    return this.call('world.publications', input, signal)
  }
  async worldSuggestions<R extends import('../world-suggestions-contract.js').WorldSuggestionsRequest>(input: R, signal?: AbortSignal): Promise<import('../world-suggestions-contract.js').WorldSuggestionsResponse<R>> {
    if ((await this.capabilities(signal)).features.worldSuggestionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持分享建议，请升级', retryable: false })
    return this.call('world.suggestions', input, signal)
  }

  async worldSoundExcerpts<R extends import('../world-sound-contract.js').WorldSoundRequest>(input:R,signal?:AbortSignal):Promise<import('../world-sound-contract.js').WorldSoundResponse<R>>{
    if((await this.capabilities(signal)).features.worldSoundExcerptsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Arkme Provider 不支持声音摘录，请升级',retryable:false})
    return this.call('world.sound-excerpts',input,signal)
  }

  async teamWorld<R extends import('../team-world-contract.js').TeamWorldRequest>(input: R, signal?: AbortSignal): Promise<import('../team-world-contract.js').TeamWorldResponse<R>> {
    if ((await this.capabilities(signal)).features.teamWorldV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持团队世界，请升级', retryable: false })
    return this.call('team.world', input, signal)
  }

  async prepareNoteWorldReactions(accountKey: string, sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<import('../world-reaction-contract.js').WorldReactionContextPage> {
    await this.requireWorldReactions(signal)
    return this.call('world.reactions.from-note', { accountKey, sourceRef, messageActionRef }, signal)
  }

  async worldReactionVersions(input: import('../world-reaction-contract.js').WorldReactionVersionsRequest, signal?: AbortSignal): Promise<import('../world-reaction-contract.js').WorldReactionVersionsPage> {
    if ((await this.capabilities(signal)).features.worldReactionArchiveVersionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持历史世界版本归档，请升级', retryable: false })
    return await this.call('world.reactions.versions', { ...input }, signal)
  }

  async prepareWorldReactions(accountKey: string, recordRefs: readonly string[], signal?: AbortSignal): Promise<import('../world-reaction-contract.js').WorldReactionContextPage> {
    await this.requireWorldReactions(signal)
    return await this.call('world.reactions.prepare', { accountKey, recordRefs }, signal)
  }

  async worldReactions<R extends import('../world-reaction-contract.js').WorldReactionRequest>(input: R, signal?: AbortSignal): Promise<import('../world-reaction-contract.js').WorldReactionResponse<R>> {
    await this.requireWorldReactions(signal)
    return await this.call('world.reactions', input, signal)
  }

  async worldReactionArchive<R extends import('../world-reaction-contract.js').WorldReactionArchiveRequest>(input: R, signal?: AbortSignal): Promise<import('../reaction-contract.js').ReactionResponse<R>> {
    await this.requireWorldReactions(signal)
    return await this.call('world.reactions.archive', input, signal)
  }

  private async requireWorldReactions(signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.worldReactionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持世界表态，请升级', retryable: false })
  }

  async addFavoriteSticker(
    item: ArkmeFavoriteStickerAddInput,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList> {
    if (item.fileAssetUid.trim() === '') throw new TypeError('Arkme favorite sticker asset must not be empty')
    return await this.call<ArkmeFavoriteStickerList>('favorite-stickers.add', { item }, signal)
  }

  async sendFavoriteSticker(
    sourceRef: string,
    fileAssetUid: string,
    options: { recordUid?: string; relationUid?: string; signal?: AbortSignal } & import('./../team-group-contract.js').TeamRepresentationSendOptions = {},
  ): Promise<ArkmeSourceSendResult> {
    if (sourceRef.trim() === '' || fileAssetUid.trim() === '') throw new TypeError('Arkme sticker destination and asset must not be empty')
    return await this.call<ArkmeSourceSendResult>('favorite-stickers.send', {
      sourceRef,
      ...(options.representation===undefined?{}:{representation:options.representation}),
      ...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis}),
      fileAssetUid,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
    }, options.signal)
  }

  async manageFavoriteSticker(
    fileAssetUid: string,
    action: ArkmeFavoriteStickerManageAction,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList> {
    if (fileAssetUid.trim() === '') throw new TypeError('Arkme favorite sticker asset must not be empty')
    return await this.call<ArkmeFavoriteStickerList>('favorite-stickers.manage', { fileAssetUid, action }, signal)
  }

  async stickerPackDetail(
    request: import('../sticker-pack-contract.js').StickerPackDetailRequest,
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackDetailResponse> {
    return await this.call('sticker-packs.detail', { ...request }, signal)
  }

  async stickerPackMarketList(
    request: import('../sticker-pack-contract.js').StickerPackMarketListRequest = {},
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackMarketListResponse> {
    return await this.call('sticker-packs.market.list', { ...request }, signal)
  }

  async stickerPackVisibilityUpdate(
    request: import('../sticker-pack-contract.js').StickerPackVisibilityUpdateRequest,
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackVisibilityUpdateResponse> {
    return await this.call('sticker-packs.visibility.update', { ...request }, signal)
  }

  async stickerPackSubscriptionsList(
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackSubscriptionsListResponse> {
    return await this.call('sticker-packs.subscriptions.list', undefined, signal)
  }

  async stickerPackSubscriptionsMutate(
    request: import('../sticker-pack-contract.js').StickerPackSubscriptionMutateRequest,
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackSubscriptionMutateResponse> {
    return await this.call('sticker-packs.subscriptions.mutate', { ...request }, signal)
  }

  async stickerPackAuthorList(
    request: import('../sticker-pack-contract.js').StickerPackAuthorListRequest,
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackAuthorListResponse> {
    return await this.call('sticker-packs.author.list', { ...request }, signal)
  }

  async stickerPackDerivativesList(
    request: import('../sticker-pack-contract.js').StickerPackDerivativesListRequest,
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerPackDerivativesListResponse> {
    return await this.call('sticker-packs.derivatives.list', { ...request }, signal)
  }

  async stickerWorkshopJobQuery(
    request: import('../sticker-pack-contract.js').StickerWorkshopJobQueryRequest,
    signal?: AbortSignal,
  ): Promise<import('../sticker-pack-contract.js').StickerWorkshopJobQueryResponse> {
    return await this.call('sticker-workshop.jobs.query', { ...request }, signal)
  }

  async sendPackSticker(
    input: import('../sticker-pack-contract.js').StickerPackSendInput,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceSendResult> {
    if (input.sourceRef.trim() === '' || input.fileAssetUid.trim() === '') {
      throw new TypeError('Arkme sticker destination and asset must not be empty')
    }
    return await this.call<ArkmeSourceSendResult>('sticker-packs.send', {
      ...input,
      recordUid: input.recordUid ?? crypto.randomUUID(),
      relationUid: input.relationUid ?? crypto.randomUUID(),
    }, signal)
  }

  async longArticleDetail(sourceRef: string, itemUid: string, signal?: AbortSignal): Promise<ArkmeLongArticleDetail> {
    if (sourceRef.trim() === '' || itemUid.trim() === '') throw new TypeError('Arkme source and article references must not be empty')
    return await this.call<ArkmeLongArticleDetail>('source.long-article.detail', { sourceRef, itemUid }, signal)
  }

  async publishLongArticle(sourceRef: string, input: import('../types.js').ArkmeLongArticlePublishInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult> {
    return await this.call<ArkmeSourceSendResult>('source.long-article.publish', { sourceRef, ...input }, signal)
  }

  async updateLongArticle(
    sourceRef: string,
    itemUid: string,
    input: import('../types.js').ArkmeLongArticleUpdateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeLongArticleDetail> {
    if (sourceRef.trim() === '' || itemUid.trim() === '') throw new TypeError('Arkme source and article references must not be empty')
    return await this.call<ArkmeLongArticleDetail>('source.long-article.update', { sourceRef, itemUid, ...input }, signal)
  }

  async longArticleDraft(
    sourceRef: string,
    itemUid?: string,
    signal?: AbortSignal,
    draftScope?: string,
  ): Promise<ArkmeLongArticleDraft | undefined> {
    return await this.call<ArkmeLongArticleDraft | undefined>('source.long-article.draft.get', {
      sourceRef, ...(itemUid === undefined ? {} : { itemUid }), ...(draftScope === undefined ? {} : { draftScope }),
    }, signal)
  }

  async saveLongArticleDraft(draft: Omit<ArkmeLongArticleDraft, 'updatedAtMillis'>, signal?: AbortSignal): Promise<void> {
    if (draft.sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    await this.call<void>('source.long-article.draft.put', draft, signal)
  }

  async deleteLongArticleDraft(sourceRef: string, itemUid?: string, signal?: AbortSignal, draftScope?: string): Promise<void> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    await this.call<void>('source.long-article.draft.delete', {
      sourceRef, ...(itemUid === undefined ? {} : { itemUid }), ...(draftScope === undefined ? {} : { draftScope }),
    }, signal)
  }

  async fileCapabilities(signal?: AbortSignal): Promise<ArkmeFilePolicy> {
    const policy = await this.call<ArkmeFilePolicy>('files.capabilities', undefined, signal)
    if (policy.version !== 1) throw new Error(`Unsupported Arkme file contract version ${String(policy.version)}`)
    return policy
  }
  /** Browse authorized articles by actual sharing direction. Unsupported servers fail explicitly. */
  async listArticles(options: { scope?: import('../types.js').ArkmeLongArticleBrowseScope; limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeRecordSearchResult> {
    const scope = options.scope ?? 'recent'
    if (!['recent', 'shared_by_me', 'shared_with_me'].includes(scope)) throw new TypeError('Invalid article scope')
    if ((await this.capabilities(options.signal)).features.articleLibraryV1 !== true) throw new Error('Unsupported Arkme article library contract')
    const result = await this.call<import('../types.js').ArkmeRecordSearchResult>('articles.list', { scope, limit: options.limit ?? 30, ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
    if (scope !== 'recent' && result.appliedArticleScope !== scope) throw new Error('Unsupported Arkme article sharing contract')
    return result
  }
  async searchFiles(options: { query?: string; limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeRecordSearchResult> {
    const { signal, ...params } = options
    return this.call('files.search', params, signal)
  }
  async localFiles(signal?: AbortSignal): Promise<ArkmeLocalFile[]> { return this.call('files.local.list', undefined, signal) }
  async openLocalFileFolder(fileRef: string, signal?: AbortSignal): Promise<{ folderOpened: true }> { return this.call('files.local.open-folder', { fileRef }, signal) }
  async openLocalFile(fileRef: string, signal?: AbortSignal): Promise<import('../file-transfer-contract.js').ArkmeFileOpenResult> { return this.call('files.local.open', { fileRef }, signal) }
  async removeLocalFile(fileRef: string): Promise<void> { return this.call('files.local.remove', { fileRef }) }
  /** With textMessagesVersion=1, fileRefs may be empty for a nonempty message. The returned task is local acceptance, not a delivery receipt. */
  async sendFiles(input: ArkmeFileSendInput): Promise<ArkmeFileSendTask> { return this.call('files.send', { ...input.content, ...input }) }
  async fileSendTasks(sourceRef?: string, signal?: AbortSignal): Promise<ArkmeFileSendTask[]> { return this.call('files.send.tasks', sourceRef === undefined ? {} : { sourceRef }, signal) }
  async retryFileSend(taskRef: string): Promise<ArkmeFileSendTask> { return this.call('files.send.retry', { taskRef }) }
  async discardFileSend(taskRef: string): Promise<void> { return this.call('files.send.discard', { taskRef }) }
  async reconcileFileSend(taskRef: string): Promise<ArkmeFileSendTask> { return this.call('files.send.reconcile', { taskRef }) }
  async stageFileBytes(contentBase64: string, metadata: Pick<ArkmeLocalFile, 'fileName' | 'mimeType'>): Promise<ArkmeLocalFile> { return this.call('files.stage-bytes', { contentBase64, ...metadata }) }
  async receiveFile(mediaRef: string, start = false, signal?: AbortSignal): Promise<ArkmeFileReception> { return this.call('files.receive', { mediaRef, start }, signal) }
  subscribeFileSends(sourceRef: string, listener: (tasks: ArkmeFileSendTask[]) => void, options: ArkmeSubscribeOptions = {}): () => void {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try { const tasks = await this.fileSendTasks(sourceRef, controller.signal); if (!controller.signal.aborted) listener(tasks) }
      catch (error) { if (!controller.signal.aborted) options.onError?.(error) }
      finally { if (!controller.signal.aborted) { timer = setTimeout(() => { void poll() }, Math.max(250, options.intervalMs ?? 750)); (timer as { unref?: () => void }).unref?.() } }
    }
    if (options.immediate !== false) void poll()
    else { timer = setTimeout(() => { void poll() }, Math.max(250, options.intervalMs ?? 750)); (timer as { unref?: () => void }).unref?.() }
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }
  localFileUrl(fileRef: string, download = false): string {
    if (!/^arkme-file-v1\.[0-9a-f-]{36}$/.test(fileRef) && !/^arkme-(?:generated|record-export)-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(fileRef)) throw new TypeError('Invalid local file reference')
    return `${this.route}/files/local?ref=${encodeURIComponent(fileRef)}${download ? '&download=1' : ''}`
  }

  /** Stage locally. Reference-managed files require a Host-persisted draft or task to retain them beyond seven days. */
  async stageLongArticleImage(file: Blob & { name?: string }, options: { fileName?: string; expectedUserId?: number; signal?: AbortSignal; retention?: 'references' } = {}): Promise<ArkmeLocalFile> {
    const response = await this.fetchImpl(`${this.route}/files/long-article-stage`, {
      method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Arkme-File-Name': encodeURIComponent(options.fileName ?? file.name ?? 'image'), ...expectedUserIdHeaders(options.expectedUserId) },
      body: file, ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const payload = await response.json() as ArkmePluginResponse<ArkmeLocalFile>
    if (!payload.ok) throw new ArkmeClientError(payload.error)
    return payload.value
  }

  async stageFile(file: Blob & { name?: string }, options: { fileName?: string; expectedUserId?: number; signal?: AbortSignal; retention?: 'references' } = {}): Promise<ArkmeLocalFile> {
    const response = await this.fetchImpl(`${this.route}/files/stage`, {
      method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Arkme-File-Name': encodeURIComponent(options.fileName ?? file.name ?? 'attachment'), ...expectedUserIdHeaders(options.expectedUserId), ...(options.retention ? { 'X-Arkme-File-Retention': options.retention } : {}) },
      body: file, ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const payload = await response.json() as ArkmePluginResponse<ArkmeLocalFile>
    if (!payload.ok) throw new ArkmeClientError(payload.error)
    return payload.value
  }

  async upload(
    file: Blob & { name?: string },
    options: { fileName?: string; expectedUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeUploadedAsset> {
    const fileName = (options.fileName ?? file.name ?? 'attachment').trim()
    const response = await this.fetchImpl(`${this.route}/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Arkme-File-Name': encodeURIComponent(fileName),
        ...expectedUserIdHeaders(options.expectedUserId),
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const payload = await response.json() as ArkmePluginResponse<ArkmeUploadedAsset>
    if (!payload.ok) throw new ArkmeClientError(payload.error)
    return payload.value
  }

  mediaUrl(mediaRef: string): string {
    if (mediaRef.trim() === '') throw new TypeError('Arkme media reference must not be empty')
    return `${this.route}/media?ref=${encodeURIComponent(mediaRef)}`
  }

  async snapshot(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeCachedSnapshot> {
    return await this.call<ArkmeCachedSnapshot>(
      options.refresh === true ? 'records.refresh' : 'records.cache',
      undefined,
      options.signal,
    )
  }

  async calendarBuckets(options: {
    startDate: string
    endDate: string
    sourceRef?: string
    timezone?: string
    signal?: AbortSignal
  }): Promise<ArkmeCalendarBucketPage> {
    return await this.call<ArkmeCalendarBucketPage>('calendar.buckets', {
      startDate: options.startDate,
      endDate: options.endDate,
      ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }),
      ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
    }, options.signal)
  }

  async calendarRecords(options: {
    bucketDate: string
    sourceRef?: string
    /** For scoped self/topic views; navigate to the start of the selected day. */
    oldestFirst?: boolean
    timezone?: string
    limit?: number
    cursor?: ArkmeCalendarRecordCursor
    signal?: AbortSignal
  }): Promise<ArkmeCalendarDayRecordPage> {
    return await this.call<ArkmeCalendarDayRecordPage>('calendar.records', {
      bucketDate: options.bucketDate,
      ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }),
      ...(options.oldestFirst === undefined ? {} : { oldestFirst: options.oldestFirst }),
      ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  /** Read a device-location fact using a short-lived capability from the personal calendar. */
  /** Call synchronously from a human click; the Host confirms the frozen intent. */
  private async confirmDayReview(action: 'create' | 'resume' | 'reconcile', input: Record<string, unknown>, signal?: AbortSignal): Promise<DayReviewState> {
    signal?.throwIfAborted()
    if (typeof window === 'undefined' || globalThis.navigator?.userActivation?.isActive !== true) throw new ArkmeClientError({ code: 'day-review-human-required', message: '请通过当前的人类点击发起生成', retryable: false })
    const id = crypto.randomUUID(), url = new URL(this.route, window.location.href)
    url.searchParams.set('dayReviewConfirmation', id)
    url.searchParams.set('intent', JSON.stringify(input))
    url.searchParams.set('action', action)
    if (typeof document !== 'undefined') url.searchParams.set('theme', document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light')
    if (!window.open(url.href, '_blank')) throw new ArkmeClientError({ code: 'day-review-human-required', message: '确认页未打开，本次操作尚未提交。请允许弹窗，或更新桌面客户端后重试。', retryable: false })
    if ((await this.capabilities(signal)).features.calendarDayReviewHumanConfirmation !== true) throw new Error('当前 Provider 不支持日回顾宿主确认，请升级；仍可读取已有结果')
    const deadline = Date.now() + 5 * 60_000, initialDeadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      signal?.throwIfAborted()
      await new Promise<void>((resolve, reject) => {
        const done = () => { signal?.removeEventListener('abort', abort); resolve() }
        const timer = setTimeout(done, 1000)
        ;(timer as { unref?: () => void }).unref?.()
        const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason ?? new Error('已取消等待')) }
        signal?.addEventListener('abort', abort, { once: true })
      })
      let status: { status: string; result?: DayReviewState; message?: string; error?: ArkmePluginErrorBody }
      try { status = await this.call('calendar.day-review.confirmation', { confirmationId: id }, signal) }
      catch (error) { if (error instanceof ArkmeClientError && error.body.code === 'day-review-human-required' && Date.now() < initialDeadline) continue; throw error }
      if (status.status === 'ready' && status.result) return status.result
      if (status.status === 'failed') throw status.error ? new ArkmeClientError(status.error) : new Error(status.message ?? '提交未确认，请查询状态后手动重试')
    }
    throw new Error('确认已过期，请重新发起；不会自动生成')
  }

  /** Subscribe by bounded reads only; disposing aborts the current read. */
  subscribeDayReview(query: DayReviewQuery, listener: (state: DayReviewState) => void, options: ArkmeSubscribeOptions = {}): () => void {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const interval = typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs)
      ? Math.min(60000, Math.max(3000, options.intervalMs)) : undefined
    let nextRead = interval ?? 5000
    const poll = async () => {
      try {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { nextRead = 60000; return }
        const state = await this.dayReviewState(query, controller.signal)
        nextRead = interval ?? (state.job && state.job.status !== 'failed' ? 5000 : 60000)
        if (!controller.signal.aborted) listener(state)
      }
      catch (error) { nextRead = Math.min(60000, nextRead * 2); if (!controller.signal.aborted) options.onError?.(error) }
      finally { if (!controller.signal.aborted) { timer = setTimeout(() => { void poll() }, nextRead); (timer as { unref?: () => void }).unref?.() } }
    }
    if (options.immediate === false) { timer = setTimeout(() => { void poll() }, nextRead); (timer as { unref?: () => void }).unref?.() }
    else void poll()
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }

  private async requireDayReview(signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.calendarDayReview !== true) throw new Error('当前 Provider 不支持完整日回顾')
  }
  async dayReviewState(query: DayReviewQuery, signal?: AbortSignal): Promise<DayReviewState> { await this.requireDayReview(signal); return this.call('calendar.day-review.state', { ...query }, signal) }
  async dayReviewMonthStatus(query: DayReviewMonthQuery, signal?: AbortSignal): Promise<DayReviewMonthStatus> { await this.requireDayReview(signal); return this.call('calendar.day-review.month-status', { ...query }, signal) }
  async createDayReview(input: DayReviewCreateInput, signal?: AbortSignal): Promise<DayReviewState> { return this.confirmDayReview('create', { ...input }, signal) }
  async reconcileDayReview(query: DayReviewQuery, signal?: AbortSignal): Promise<DayReviewState> { return this.confirmDayReview('reconcile', { ...query }, signal) }
  async resumeDayReview(query: DayReviewQuery & { jobId: string }, signal?: AbortSignal): Promise<DayReviewState> { return this.confirmDayReview('resume', { ...query }, signal) }
  async dayReviewResult(query: DayReviewQuery & { resultId: string }, signal?: AbortSignal): Promise<DayReviewResult> { await this.requireDayReview(signal); return this.call('calendar.day-review.result', { ...query }, signal) }
  async dayReviewModels(query: DayReviewQuery, signal?: AbortSignal): Promise<import('../calendar-day-review.js').DayReviewModels> { await this.requireDayReview(signal); return this.call('calendar.day-review.models', { ...query }, signal) }
  async dayReviewPrompts(query: DayReviewQuery, signal?: AbortSignal): Promise<import('../calendar-day-review-prompts.js').ReviewPromptSupport> { await this.requireDayReview(signal); return this.call('calendar.day-review.prompts', { ...query }, signal) }
  /** Permission-checked original evidence. Raw navigation locators remain Host-only. */
  async dayReviewEvidence(query: DayReviewEvidenceQuery, signal?: AbortSignal): Promise<DayReviewOriginalEvidence> { await this.requireDayReview(signal); return this.call('calendar.day-review.evidence', { ...query }, signal) }

  async calendarRecordLocation(locationRef: string, signal?: AbortSignal): Promise<import('../types.js').ArkmeCalendarRecordLocation> {
    return await this.call('calendar.record-location', { locationRef }, signal)
  }

  /** Service-owned daily chat counts and exact first-message anchors, shared with Flutter. */
  private async requireAnalytics(signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.analyticsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持统计能力 v1', retryable: false })
  }
  async personalKeywords(query: import('../statistics-contract.js').StatisticsQuery, signal?: AbortSignal): Promise<import('../analytics-contract.js').PersonalKeywordSummary> { await this.requireAnalytics(signal); return this.call('statistics.keywords', { ...query }, signal) }
  async personalKeywordRecords(query: import('../analytics-contract.js').PersonalKeywordRecordsQuery, signal?: AbortSignal): Promise<import('../analytics-contract.js').PersonalKeywordRecords> { await this.requireAnalytics(signal); return this.call('statistics.keyword-records', { ...query }, signal) }
  async conversationWordsState(query: import('../conversation-word-frequency.js').ConversationWordsQuery, signal?: AbortSignal): Promise<import('../conversation-word-frequency.js').ConversationWordsState> { await this.requireAnalytics(signal); return this.call('chat.word-frequency.state', { ...query }, signal) }
  async conversationWordsCreate(query: import('../conversation-word-frequency.js').ConversationWordsQuery & { requestId: string }, signal?: AbortSignal): Promise<import('../conversation-word-frequency.js').ConversationWordsState> { await this.requireAnalytics(signal); return this.call('chat.word-frequency.create', { ...query }, signal) }
  async conversationWordParticipants(query: import('../conversation-word-frequency.js').ConversationWordsQuery & { search?: string; cursor?: string }, signal?: AbortSignal): Promise<import('../conversation-word-frequency.js').ConversationWordParticipants> { await this.requireAnalytics(signal); return this.call('chat.word-frequency.participants', { ...query }, signal) }
  async conversationWordMessages(query: import('../conversation-word-frequency.js').ConversationWordsQuery & { resultId: string; wordKey: string; cursor?: string }, signal?: AbortSignal): Promise<import('../conversation-word-frequency.js').ConversationWordMessages> { await this.requireAnalytics(signal); return this.call('chat.word-frequency.messages', { ...query }, signal) }
  async conversationActivity(query: import('../conversation-word-frequency.js').ConversationWordsQuery, signal?: AbortSignal): Promise<import('../conversation-activity.js').ConversationActivityState> { await this.requireAnalytics(signal); return this.call('chat.activity.read', { ...query }, signal) }
  async conversationActivityParticipants(query: import('../conversation-word-frequency.js').ConversationWordsQuery & { search?: string; cursor?: string }, signal?: AbortSignal): Promise<import('../conversation-word-frequency.js').ConversationWordParticipants> { await this.requireAnalytics(signal); return this.call('chat.activity.participants', { ...query }, signal) }
  async conversationActivityMessages(query: import('../conversation-word-frequency.js').ConversationWordsQuery & { resultId: string; hour: number; weekday: number | null; cursor?: string }, signal?: AbortSignal): Promise<import('../conversation-activity.js').ConversationActivityMessages> { await this.requireAnalytics(signal); return this.call('chat.activity.messages', { ...query }, signal) }

  async calendarChatStatistics(options: {
    sourceRef: string; timezone: string; timezoneOffsetMillis: number; signal?: AbortSignal; background?: boolean
  }): Promise<ArkmeCalendarBucketPage> {
    const { signal, ...params } = options
    return await this.call<ArkmeCalendarBucketPage>('calendar.chat-statistics', params, signal)
  }

  /** Search one viewer-owned conversation directory page by remark or nickname. */
  async searchConversationNames(query: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeConversationNameSearchResult> {
    const { signal, ...params } = options
    return await this.call('search.conversations', { query, ...params }, signal)
  }

  /** Search current-account server records, including retained DSH navigation identity. */
  async searchRemote(query: string, options: { limit?: number; cursor?: string; sourceRef?: string; signal?: AbortSignal } = {}): Promise<ArkmeRecordSearchResult> {
    const { signal, ...params } = options
    if ((await this.capabilities(signal)).features.remoteRecordSearch !== true) throw new Error('当前 Provider 不支持远端快记搜索')
    return await this.call<ArkmeRecordSearchResult>('search.records', { query, ...params }, signal)
  }

  /** Browse one existing record scene, optionally within an opaque conversation frame. */
  async searchScene(scene: import('../types.js').ArkmeSearchSceneKind, options: {limit?: number; cursor?: string; sourceRef?: string; signal?: AbortSignal} = {}): Promise<ArkmeRecordSearchResult> {
    if(!['audio','link','image_video','file','long_article'].includes(scene)) throw new TypeError('Unknown record search scene')
    const {signal,...params}=options
    if((await this.capabilities(signal)).features.remoteRecordSearch!==true) throw new Error('当前 Provider 不支持远端快记搜索')
    return this.call('search.scene',{scene,...params},signal)
  }

  async search(query: string, options: ArkmeSearchOptions & { signal?: AbortSignal } = {}): Promise<ArkmeCachedQueryResult> {
    return await this.call<ArkmeCachedQueryResult>('records.search', {
      query,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.beforeMillis === undefined ? {} : { beforeMillis: options.beforeMillis }),
      ...(options.syncAll === undefined ? {} : { syncAll: options.syncAll }),
    }, options.signal)
  }

  /** List the signed-in user's image library without exposing storage URLs. */
  async images(options: ArkmeImageListOptions = {}): Promise<ArkmeImageSearchResult> {
    return await this.call<ArkmeImageSearchResult>('images.list', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
    }, options.signal)
  }

  private async requireRecordReedit(signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.recordReeditTimeOrderedV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持按完成时间编辑，请升级', retryable: false })
  }
  async recordReeditDetail(sourceRef: string, itemUid: string, signal?: AbortSignal): Promise<ArkmeRecordReeditEditorSnapshot> {
    signal = this.scopedAccountSignal(signal); await this.requireRecordReedit(signal)
    return await this.call('source.record-reedit.detail', { sourceRef, itemUid }, signal)
  }
  async submitRecordReedit(input: Omit<ArkmeRecordReeditPrepareInput, 'expectedVersion'>, signal?: AbortSignal): Promise<ArkmeRecordReeditSubmissionView> {
    signal = this.scopedAccountSignal(signal); await this.requireRecordReedit(signal)
    return await this.call('source.record-reedit.submit', input, signal)
  }
  async recordReeditSubmissions(sourceRef: string, signal?: AbortSignal): Promise<ArkmeRecordReeditSubmissionView[]> {
    signal = this.scopedAccountSignal(signal); await this.requireRecordReedit(signal)
    return await this.call('source.record-reedit.submissions', { sourceRef }, signal)
  }
  async resumeRecordReeditSubmissions(sourceRef: string, reconcile = false, signal?: AbortSignal): Promise<void> {
    signal = this.scopedAccountSignal(signal); await this.requireRecordReedit(signal)
    await this.call('source.record-reedit.resume', { sourceRef, reconcile }, signal)
  }
  async recordEditHistory(sourceRef: string, messageActionRef: string, cursorVersion = 0, signal?: AbortSignal): Promise<import('../record-edit-history.js').ArkmeRecordEditHistoryPage> {
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordEditHistoryV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持编辑历史，请升级', retryable: false })
    scoped.throwIfAborted()
    const result = await this.call<import('../record-edit-history.js').ArkmeRecordEditHistoryPage>('source.record-edit-history', { sourceRef, messageActionRef, cursorVersion }, scoped)
    scoped.throwIfAborted()
    return result
  }

  async recordRevisionSnapshot(sourceRef: string, messageActionRef: string, revisionUid: string, signal?: AbortSignal): Promise<import('../record-edit-history.js').ArkmeRecordRevisionSnapshot> {
    const scoped = AbortSignal.any([this.requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordEditHistoryV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持编辑快照，请升级', retryable: false })
    scoped.throwIfAborted()
    const result = await this.call<import('../record-edit-history.js').ArkmeRecordRevisionSnapshot>('source.record-revision-snapshot', { sourceRef, messageActionRef, revisionUid }, scoped)
    scoped.throwIfAborted()
    return result
  }

  async createText(
    textContent: string,
    options: { recordUid?: string; textFormat?: 'plain' | 'markdown'; signal?: AbortSignal } = {},
  ): Promise<ArkmeCreateTextResult> {
    if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
      throw new TypeError('Invalid Arkme textFormat')
    }
    if (options.textFormat === 'markdown') {
      const scoped = AbortSignal.any([this.requestLifetime.signal, ...(options.signal ? [options.signal] : [])])
      scoped.throwIfAborted()
      if ((await this.capabilities(scoped)).features.markdownTextSendV1 !== true) {
        throw new ArkmeClientError({
          code: 'CAPABILITY_UNSUPPORTED',
          message: '当前 Provider 不支持 Markdown 快记写入，请升级或开启 Markdown 能力',
          retryable: false,
        })
      }
      scoped.throwIfAborted()
    }
    return await this.call<ArkmeCreateTextResult>('records.create', {
      recordUid: options.recordUid ?? crypto.randomUUID(),
      textContent,
      ...(options.textFormat === undefined ? {} : { textFormat: options.textFormat }),
    }, options.signal)
  }

  async recordManifestImportCapabilities(signal?: AbortSignal): Promise<RecordManifestImportCapabilities | null> {
    const isCapabilities = (value: unknown): value is RecordManifestImportCapabilities =>
      value !== null
      && typeof value === 'object'
      && !Array.isArray(value)
      && typeof (value as Record<string, unknown>).version === 'number'
      && typeof (value as Record<string, unknown>).maxItems === 'number'
    const caps = await this.capabilities(signal)
    if (isCapabilities(caps.features.recordManifestImport)) {
      return caps.features.recordManifestImport
    }
    try {
      const probed = await this.call<unknown>('records.import-manifest.capabilities', undefined, signal)
      return isCapabilities(probed) ? probed : null
    } catch (error) {
      if (error instanceof ArkmeClientError) {
        const code = error.body?.code
        if (code === 'operation-unknown' || code === 'unsupported-operation' || code === 'record-manifest-import-unsupported') {
          return null
        }
      }
      throw error
    }
  }

  async prepareRecordManifestImport(
    input: RecordManifestPrepareTextInput,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportPreparedPlan> {
    const caps = await this.recordManifestImportCapabilities(signal)
    if (caps === null || caps.version !== 1) {
      throw new ArkmeClientError({
        code: 'record-manifest-import-unsupported',
        message: '当前 Arkme 宿主版本不支持批量清单导入，请升级插件',
        retryable: false,
      })
    }
    const params: Record<string, unknown> = {
      importBatchId: input.importBatchId,
      ...(input.manifestJsonl === undefined ? {} : { manifestJsonl: input.manifestJsonl }),
      ...(input.items === undefined ? {} : { items: input.items }),
      ...(input.manifestLabel === undefined ? {} : { manifestLabel: input.manifestLabel }),
      ...(input.defaultTargetSourceRef === undefined ? {} : { defaultTargetSourceRef: input.defaultTargetSourceRef }),
      ...(input.expectedAccountScope === undefined ? {} : { expectedAccountScope: input.expectedAccountScope }),
    }
    const maxHttpRequestBytes = caps.maxHttpRequestBytes ?? 16 * 1024 * 1024
    const encodedBytes = new TextEncoder().encode(JSON.stringify({
      operation: 'records.import-manifest.prepare',
      params,
    })).byteLength
    if (encodedBytes > maxHttpRequestBytes) {
      throw new ArkmeClientError({
        code: 'record-manifest-http-request-too-large',
        message: `SDK 请求体（${String(encodedBytes)} 字节）超出 Host HTTP 单次上限（${String(maxHttpRequestBytes)} 字节），请拆分批次后重试`,
        retryable: false,
      })
    }
    return await this.call<RecordManifestImportPreparedPlan>('records.import-manifest.prepare', params, signal)
  }

  async runRecordManifestImport(
    input: RecordManifestRunSdkInput,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportRunResult> {
    if (input.confirmed !== true) {
      throw new ArkmeClientError({
        code: 'confirmation-required',
        message: '批量导入需要显式确认（confirmed=true）',
        retryable: false,
      })
    }
    return await this.call<RecordManifestImportRunResult>('records.import-manifest.run', {
      planRef: input.planRef,
      expectedAccountScope: input.expectedAccountScope,
      confirmed: true,
    }, signal)
  }

  async recordManifestImportStatus(
    importBatchId: string,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportStatus> {
    return await this.call<RecordManifestImportStatus>('records.import-manifest.status', { importBatchId }, signal)
  }

  async cancelRecordManifestImport(
    importBatchId: string,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportCancelResult> {
    return await this.call<RecordManifestImportCancelResult>('records.import-manifest.cancel', { importBatchId }, signal)
  }

  async discardRecordManifestImportPlan(
    planRef: string,
    expectedAccountScope: string,
    signal?: AbortSignal,
  ): Promise<{ discarded: boolean }> {
    return await this.call<{ discarded: boolean }>('records.import-manifest.discard', {
      planRef,
      expectedAccountScope,
    }, signal)
  }

  async tags(options: { limit?: number; query?: string; cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeRecordTagList> {
    return await this.call<ArkmeRecordTagList>('records.tags.list', {
      limit: options.limit ?? 100,
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  async tagRecords(normalizedTag: string, options: {
    limit?: number
    cursorSendAt?: number
    cursorRecordUid?: string
    signal?: AbortSignal
  } = {}): Promise<ArkmeRecordSearchResult> {
    return await this.call<ArkmeRecordSearchResult>('records.tags.query', {
      normalizedTag,
      limit: options.limit ?? 50,
      ...(options.cursorSendAt === undefined ? {} : { cursorSendAt: options.cursorSendAt }),
      ...(options.cursorRecordUid?.trim() ? { cursorRecordUid: options.cursorRecordUid.trim() } : {}),
    }, options.signal)
  }

  async outbox(signal?: AbortSignal): Promise<ArkmePendingWrite[]> {
    return await this.call<ArkmePendingWrite[]>('records.outbox', undefined, signal)
  }

  async retry(recordUid: string, signal?: AbortSignal): Promise<ArkmeCreateTextResult> {
    return await this.call<ArkmeCreateTextResult>('records.retry', { recordUid }, signal)
  }

  subscribe(listener: (state: ArkmeProviderState) => void, options: ArkmeSubscribeOptions = {}): () => void {
    const intervalMs = Math.min(60_000, Math.max(500, Math.trunc(options.intervalMs ?? 1_000)))
    let stopped = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let previousKey = ''
    const poll = async (): Promise<void> => {
      if (stopped) return
      try {
        const state = await this.state()
        if (stopped) return
        const key = `${state.authStatus}:${String(state.userId ?? '')}:${String(state.revision)}`
        if (key !== previousKey) {
          previousKey = key
          listener(state)
        }
      } catch (error) {
        options.onError?.(error)
      } finally {
        if (!stopped) { timeout = setTimeout(() => { void poll() }, intervalMs); (timeout as { unref?: () => void }).unref?.() }
      }
    }
    if (options.immediate === false) { timeout = setTimeout(() => { void poll() }, intervalMs); (timeout as { unref?: () => void }).unref?.() }
    else void poll()
    return () => {
      stopped = true
      if (timeout !== undefined) clearTimeout(timeout)
    }
  }

  async listDshAccountSessions(options: { cursor?: DshAccountSessionCursor; limit?: number; includeDeleted?: boolean } = {}, signal?: AbortSignal): Promise<DshAccountSessionPage> {
    const result = await this.call<DshAccountSessionPage>('remote.sessions.list', options, signal)
    if (result.contractVersion !== 1) throw new Error('账号会话协议版本不受支持')
    return result
  }

  async readDshAccountSession(options: { runtimeRef: string; sessionRef: string; cursor?: DshSessionHistoryCursor; source?: 'host' | 'cloud' }, signal?: AbortSignal): Promise<DshAccountSessionHistory> {
    return await this.call('remote.session.read', options, signal)
  }

  async commandDshAccountSession(options: DshAccountSessionCommandOptions, signal?: AbortSignal): Promise<unknown> {
    return await this.call('remote.session.command', options, signal)
  }

  /** A committed delta when available; otherwise refresh the authoritative directory. */
  observeDshAccountSessions(changed: (delta?: DshDirectoryDelta) => void, options: { signal?: AbortSignal; onError?: (error: unknown) => void } = {}): () => void {
    return observeDshAccountSession(this.route, this.fetchImpl, undefined, changed, options)
  }

  observeDshAccountSession(target: { runtimeRef: string; sessionRef: string }, changed: () => void, options: { signal?: AbortSignal; onError?: (error: unknown) => void } = {}): () => void {
    return observeDshAccountSession(this.route, this.fetchImpl, target, changed, options)
  }

  /** Account-authorized native DSH carrier. Callers retain native RPC result semantics. */
  async nativeDshRequest(options: { runtimeRef: string; requestRef: string; body: { mode: 'call' | 'pull' | 'close'; endpoint?: string; payload?: { args: Record<string, unknown> }; streamRef?: string } }, signal?: AbortSignal): Promise<unknown> {
    return await this.call('remote.session.native', options, signal)
  }

  async currentDesktopSession(signal?: AbortSignal): Promise<{ session: { sessionRef: string; workspaceRef: string; title?: string; running?: boolean; projectionAsOfSeq?: number } | null }> {
    return await this.call('remote.currentSession', undefined, signal)
  }

  async remoteStatus(signal?: AbortSignal): Promise<DshRemoteStatus> {
    return await this.call<DshRemoteStatus>('remote.getStatus', undefined, signal)
  }

  async renameRemoteDesktop(displayName: string, signal?: AbortSignal): Promise<DshRemoteStatus> {
    const normalized = displayName.trim()
    if (normalized === '' || [...normalized].length > 80) throw new TypeError('Remote desktop name must contain 1 to 80 characters')
    return await this.call<DshRemoteStatus>('remote.renameDesktop', { displayName: normalized }, signal)
  }

  subscribeRemote(
    listener: (status: DshRemoteStatus) => void,
    options: ArkmeSubscribeOptions = {},
  ): () => void {
    const intervalMs = Math.min(60_000, Math.max(1_000, Math.trunc(options.intervalMs ?? 2_000)))
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let revision = -1
    const poll = async (): Promise<void> => {
      if (stopped) return
      try {
        const status = await this.remoteStatus()
        if (!stopped && status.revision !== revision) { revision = status.revision; listener(status) }
      } catch (error) { options.onError?.(error) }
      finally { if (!stopped) { timer = setTimeout(() => { void poll() }, intervalMs); (timer as { unref?: () => void }).unref?.() } }
    }
    if (options.immediate === false) { timer = setTimeout(() => { void poll() }, intervalMs); (timer as { unref?: () => void }).unref?.() }
    else void poll()
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer) }
  }

  async call<T>(
    operation: ArkmePluginOperation,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
    transport?: ArkmeSdkTransportOptions,
  ): Promise<T> {
    const traceId = operation === 'private-interaction.directory' && isDirectoryTraceId(transport?.directoryTraceId)
      ? transport.directoryTraceId : undefined
    if (traceId) groupInteractionTrace('directory-fetch-start', { traceId })
    const priority = transport?.priority ?? (['archives.set', 'archives.records.archive', 'archives.records.unarchive', 'files.send', 'source.send-text', 'source.send-rich'].includes(operation) ? 'high'
      : ['source.message-preparing.report', 'source.message-preparing.cancel'].includes(operation) ? 'low' : undefined)
    const trace = transport?.historyTrace
    const route = trace ? `${this.route}?historyTrace=${encodeURIComponent(trace.id)}` : this.route
    transport?.transportLifecycle?.onQueueEnter?.()
    const unifiedCursor = params?.cursor && typeof params.cursor === 'object'
      ? (params.cursor as { unified?: { cacheOnly?: unknown } }).unified
      : undefined
    const isForegroundLocalCacheRead = transport?.readPriority !== 'background'
      && transport?.priority !== 'low'
      && params?.background !== true
      && (((operation as string) === 'team.app.timeline' && params?.cacheOnly === true)
        || (operation === 'source.timeline' && unifiedCursor?.cacheOnly === true))
    return await runArkmeBrowserRequest(operation, signal, async requestSignal => {
      if (!requestSignal?.aborted) transport?.transportLifecycle?.onTransportStart?.()
      const response = await this.fetchImpl(route, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(traceId ? { [directoryTraceHeader]: traceId } : {}),
          ...(supportsBackgroundRead(operation, params) && (transport?.readPriority === 'interactive' || transport?.readPriority === 'background')
            ? { [readPriorityHeader]: transport.readPriority } : {}),
        },
        body: JSON.stringify({ operation, ...(params === undefined ? {} : { params }) }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        ...(priority === undefined ? {} : { priority }),
      })
      if (traceId) groupInteractionTrace('directory-fetch-headers', { traceId, status: response.status })
      trace?.response(response.status, response.headers.get('Server-Timing'))
      let body: ArkmePluginResponse<T>
      try { body = await response.json() as ArkmePluginResponse<T> }
      catch {
        throw new ArkmeClientError({ code: 'local-response-invalid', message: 'Arkme 插件返回了无效响应', retryable: true })
      }
      if (!body.ok) throw new ArkmeClientError(body.error)
      return body.value
    }, isForegroundLocalCacheRead ? { localFast: true } : undefined)
  }
}

export function createArkmeSdk(options?: ArkmeSdkOptions): ArkmeSdk {
  return new ArkmeSdk(options)
}

const defaultSdk = createArkmeSdk()

export async function callArkme<T>(
  operation: ArkmePluginOperation,
  params?: Record<string, unknown>,
  signal?: AbortSignal,
  transport?: ArkmeSdkTransportOptions,
): Promise<T> {
  if (operation === 'calendar.day-review.create') return await defaultSdk.createDayReview(params as unknown as DayReviewCreateInput, signal) as T
  if (operation === 'calendar.day-review.resume') return await defaultSdk.resumeDayReview(params as unknown as DayReviewQuery & { jobId: string }, signal) as T
  if (operation === 'calendar.day-review.reconcile') return await defaultSdk.reconcileDayReview(params as unknown as DayReviewQuery, signal) as T
  return transport === undefined
    ? await defaultSdk.call<T>(operation, params, signal)
    : await defaultSdk.call<T>(operation, params, signal, transport)
}
export type { ArkmeDirectoryPage, ArkmeDirectorySectionKind, ArkmeDirectoryItem } from '../types.js'

export type { ArkmeDshInputOrigin } from '../types.js'
export type { ReactionNotification, ReactionNotificationPage, ReactionRequest, ReactionResponse, ReactionExpression, ReactionTargetRef, ReactionSnapshot, ReactionState, ReactionLibrary, ReactionLibraryResult, ReactionSetResult, ReactionActor, ReactionActorPage, ReactionGroupPage, ReactionOriginalMessage, ReactionHistoryEvent, ReactionHistoryPage, ReactionReceivedEvent, ReactionReceivedPage, ReactionHistoryPolicy, ReactionHistoryPolicyResult } from '../reaction-contract.js'

export type { ExternalChatOperation, ExternalChatShare, ExternalChatDirectory, ExternalChatTimeline, ExternalChatTimelineItem } from '../team-external-chat-contract.js'
export type {TeamForwardInput,TeamForwardDestination} from '../team-message-contract.js'

export type {TeamExtensionOptions,TeamExtensionPage} from '../team-message-contract.js'

export type {TeamMention} from '../team-app-contract.js'

export type {TeamGroupContext,TeamGroupIdentity,TeamPublicCard,TeamRepresentationSelection,TeamRepresentationSnapshot,TeamRepresentationDisplay} from '../team-group-contract.js'
export type {TeamGroupRequest,TeamGroupResponse,TeamGroupJoinContext,TeamGroupCommandInput,TeamGroupCommandResult,TeamGroupPage,TeamGroupParticipant,TeamGroupApproval,TeamGroupInvite,GroupOwnerKind,GroupTeamJoinPolicy,GroupOwnerDisplay,GroupGovernanceActingAs,GroupGovernanceCapabilities,GroupOwnerTransferInput,GroupOwnerTransferResult} from '../team-group-contract.js'
export type {TeamWorkspaceRequest,TeamWorkspaceResponse,TeamWorkspaceFolder,TeamWorkspaceEntry,TeamWorkspacePage,TeamGroupSourceCard,TeamGroupOccurrence,TeamGroupOccurrencePage} from '../team-group-contract.js'

export type {TeamOutboundRecipient,TeamOutboundOpenResult} from '../team-outbound-contract.js'
export type {TeamRecordMetadata,TeamCaptureContext,TeamMessageSnapshot,TeamEditMetadata,TeamEditReceipt,TeamEditCommand} from '../team-snapshot-contract.js'
export type { WorldReactionRequest, WorldReactionResponse, WorldReactionArchiveRequest, WorldReactionContext, WorldReactionContextPage, WorldReactionHistoryEvent, WorldReactionHistoryPage, WorldReactionNotificationPage } from '../world-reaction-contract.js'

export type { TeamWorldRequest, TeamWorldResponse, TeamWorldContext, TeamWorldCapabilities, TeamWorldOriginal, TeamWorldReceipt, TeamWorldFeedback, TeamWorldFeedbackTarget, TeamWorldActivity, TeamWorldPreview } from '../team-world-contract.js'

export type { ArkmeArkoInteraction, ArkmeArkoInteractionQuery, ArkmeArkoInteractionPage, ArkmeArkoInteractionTarget, ArkmeArkoTimelineCache, ArkmeArkoTimelinePort } from '../arko-timeline-contract.js'
export type { WorldReactionVersionsRequest, WorldReactionVersionsPage } from '../world-reaction-contract.js'

export type { WorldPublication, WorldPublicationRequest, WorldPublicationResponse, WorldPublicationSourceTarget } from '../world-publication-contract.js'
export type {WorldSoundSegment,WorldSoundExcerpt,WorldSoundSelection,WorldSoundRequest,WorldSoundPrepared,WorldSoundReceipt,WorldSoundResponse} from '../world-sound-contract.js'
export type { WorldSuggestion, WorldSuggestionJob, WorldSuggestionModel, WorldSuggestionPrepared, WorldSuggestionsState, WorldSuggestionsRequest, WorldSuggestionsResponse } from '../world-suggestions-contract.js'
export type { RecordingAnalysisInput, RecordingAnalysisResult } from '../recording-analysis-contract.js'

export type { ModelBinding, ModelExecutionMetadata } from '../model-execution.js'

export type {AccountModelSettings,AccountModelSave,AccountModelPreferences,AccountModelCapabilities,AccountModelScene,ModelUsageQuery,ModelUsagePage} from '../account-models.js'

export type { LocalRecorderSnapshot, LocalRecorderDevice, LocalRecorderRecording, LocalRecorderAudio } from '../local-recorder/contract.js'

export type { ChatMessageActionResult, TeamMessageDeletionResult } from "../chat-message-actions.js"
