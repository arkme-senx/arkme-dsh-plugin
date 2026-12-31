import type { DayReviewCreateInput, DayReviewQuery } from '../calendar-day-review.js'
import type { ArkmePluginOperation } from '../types.js'
import {
  ArkmeClientError,
  type ArkmeImageListOptions,
  type ArkmeSdkOptions,
  type ArkmeSdkTransportOptions,
  type ArkmeSearchOptions,
  type ArkmeSubscribeOptions,
} from './core.js'
import { ArkmeSdkSearchCalendarArrangements } from './domains/search-calendar-arrangements.js'

export type * from '../recording-favorite-contract.js'
export type { ArkmeRecordReeditPrepareInput, ArkmeRecordReeditEditorSnapshot, ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'
export type { RecordingDelivery, RecordingDeliveryQuery, RecordingDeliveryPage } from '../recording-delivery.js'
export type * from '../login-devices-contract.js'
export type {SelectedTextNoteQuote,SelectedTextForwardInput} from '../selected-text-note.js'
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
export type * from '../public-social-contract.js'
export type { RecordingFileStorage, RecordingFileStoragePage } from '../recording-file-storage.js'
export type * from '../data-management.js'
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
export type { RecallCommand, RecallMode, RecallPolicyEvent, RecallPolicyState, RecallSnapshot, RecallSnapshotTarget, RecallTarget } from '../conversation-recall.js'
export type { TeamRecallResult } from '../team-message-contract.js'
export type {TeamMemberManagementRequest, TeamMemberManagementResult, TeamMemberCandidatePage, TeamMemberAddResult, TeamMemberAdditionRecovery} from '../team-member-add-contract.js'
export type { TeamHistoryAction, TeamHistoryOptions, TeamHistoryResponse, TeamHistoryExportChunk, TeamHistoryPort, TeamHistoryWord, TeamHistoryDay } from '../team-history-contract.js'
export type * from '../team-entry-preference-contract.js'
export type {
  TeamExternalInviteView,
  TeamExternalInviteResponse,
  TeamHardwareDoorOpenPolicy,
  TeamHardwareSelfDeviceStatus,
  TeamHardwareSelfStatusResult,
  TeamHardwareJobView,
} from '../team-app-contract.js'
export * from '../recording-strategy-contract.js'
export type { RecordingFileImportInput, PublicRecordingImportJob } from '../recording-import-contract.js'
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
export type * from '../realtime-dictation-contract.js'
export type { RealtimeDictationOptions } from '../realtime-dictation-client.js'
export type { PersonRecordsPage } from '../person-records.js'
export type * from '../arko-lifecycle-contract.js'
export type * from '../team-message-contract.js'
export type { ArkmeMessageQuote, ArkmeQuoteReplyCapabilities } from '../message-quote.js'
export type { MessageUnderline, MessageUnderlineChange, MessageUnderlineSnapshot, MessageUnderlineCapabilities } from '../message-annotations.js'
export type { PersonalKeywordSummary, PersonalKeywordRecords, PersonalKeywordRecordsQuery, AnalyticsReadInput } from '../analytics-contract.js'
export type { ConversationWordsQuery, ConversationWordsState, ConversationWordParticipants, ConversationWordMessages } from '../conversation-word-frequency.js'
export type { ConversationActivityState, ConversationActivityMessages } from '../conversation-activity.js'
export type { TeamNotificationEntry, TeamNotificationPage, TeamNotificationPolicy, TeamNotificationPort } from '../team-notification-contract.js'
export type { NativeAnnotationRequest, NativeAnnotationTarget, NativeAnnotationContext, NativeAnnotationSnapshot, NativeAnnotationCapabilities } from '../native-annotations.js'
export type { ArkmeDeviceLockSnapshot } from '../device-lock-contract.js'
export type { ExploreQuery, ExplorePage, ExploreDetail, ExploreItem, ExploreEvidence } from '../explore-contract.js'
export type { ArkmeArkoAskOptions,ArkmeArkoPendingTurn } from '../arko-turn-contract.js'
export type { ArkmeArkoAskResult,ArkmeArkoModelCatalog,ArkmeArkoModelOption,ArkmeArkoImageInput,ArkmeArkoHistoryPage,ArkmeArkoHistoryItem,ArkmeArkoRunStatus } from '../types.js'
export { projectDayReviewRecordingSection } from '../calendar-day-review-projection.js'
export type { DayReviewDetails, DayReviewCoverageDetails, DayReviewPoint, DayReviewEvent, DayReviewCoverage, DayReviewSource, DayReviewModels } from '../calendar-day-review.js'
export type { DayReviewQuery, DayReviewMonthQuery, DayReviewMonthDayStatus, DayReviewMonthStatus, DayReviewCreateInput, DayReviewState, DayReviewResult, DayReviewEvidenceQuery, DayReviewOriginalEvidence } from '../calendar-day-review.js'
export type { ReviewPromptSupport, ReviewPromptConfig } from '../calendar-day-review-prompts.js'
export type { ArkmeArkoHistoryQuery, ArkmeArkoSearchQuery, ArkmeArkoMessagePage, ArkmeArkoSearchMatch, ArkmeArkoSearchPage, ArkmeArkoContextQuery, ArkmeArkoContextWindow, ArkmeArkoExport, ArkmeArkoExportProgress, ArkmeArkoHistoryPort } from '../arko-history-contract.js'
export type { ArkmeCapabilitySettings, ArkmeCapabilitySetting, ArkmeCapabilityUpdate, AutomaticCapabilityKey } from '../capabilities.js'
export type { ArkmeRecordingSpeakerCorrectionPreview, ArkmeRecordingSpeakerCorrectionContext, ArkmeRecordingSpeakerCorrectionInput, ArkmeRecordingSpeakerCorrectionUndoInput, ArkmeRecordingSpeakerCorrectionResult, ArkmeRecordingSpeakerCorrectionResultQuery } from '../types.js'
export type { RecordingPersonReferencesQuery, RecordingPersonReferences, RecordingPersonReference, RecordingEntityStartQuery, RecordingEntityStartResult, RecordingEntityTranscriptHealth, RecordingEntityQuery, RecordingEntityDay, RecordingEntityItem, RecordingEntityOccurrenceQuery, RecordingEntityOccurrences, RecordingEntityOccurrence, RecordingEntityTarget, RecordingEntityPort } from '../recording-entity-contract.js'
export type { OfflineContextRangeOptions,OfflineContextRequest,OfflineContextCommand,OfflineContextPreview,OfflineContextCommandResult,OfflineContextList,OfflineContextPort,OfflineContextTranscript,OfflineContextPlayback,OfflineContextCapability,OfflineContextCoverage } from '../offline-context-contract.js'
export type { OfflineContextEntry,OfflineContextEvidence,OfflineContextMessage } from '../offline-context.js'
export type { ArkmeMessageSyncProgress } from '../chat-message-sync.js'
export { recordingImportBatchID } from '../recording-workflow-contract.js'
export type { RecordingWorkflowPage, RecordingWorkflowNotice, RecordingWorkflowDay, RecordingWorkflowState } from '../recording-workflow-contract.js'
export type {ArkmeTeamAvatar,ArkmeTeamProfile,ArkmeTeamProfileUpdate,ArkmeTeamProfileResult} from '../team-profile-contract.js'
export type { ArkmeUnifiedTimelineQuery, ArkmeUnifiedTimelineWindow, ArkmeUnifiedTimelineEvent, ArkmeTimelineSourceStatus } from '../unified-chat-timeline.js'
export type { ArkmeOfficialNotification, ArkmeOfficialNotificationPage, ArkmeOfficialNotificationRead, ArkmeOfficialNotificationSummary, ArkmeOfficialNotificationPort } from '../official-notification-contract.js'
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
export type { ArkmeSelfRole, ArkmeSelfRoleSnapshot } from '../types.js'
export type { ArkmeSelfRolePort } from '../self-role-contract.js'
export type { ArkmeRecordingSpeakerCandidate, ArkmeRecordingSpeakerPresence, ArkmeRecordingSpeakerMembers } from '../types.js'
export type { ArkmeAiPointsStatistics, ArkmeAiPointsStatisticsQuery, ArkmeAiPointsRangePage, ArkmeAiPointsRangeQuery } from '../ai-points-statistics.js'
export type { ArkmeAiPointsAccount, ArkmeAiPointsPage, ArkmeAiPointsQuery, ArkmeAiPointsConsumption } from '../ai-points.js'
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
export type { ArkmeCommonGroupPage } from '../common-groups.js'
export type { DshDirectoryDelta, DshDirectorySession } from '../dsh-remote/account-session-directory.js'
export type { DshAccountSessionCommandOptions, DshAccountSessionOperation, DshAccountSession, DshAccountSessionPage, DshAccountSessionHistory, DshAccountSessionCursor, DshSessionHistoryCursor } from '../dsh-remote/account-session-types.js'
export type { HistorySyncStatus, HistorySyncState } from '../local-history-cloud-repair.js'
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
export type { ArkmeDirectMessageAdmission, ArkmeDirectMessageAdmissionPort } from '../direct-message-admission.js'
export type { ArkmeFileBackgroundSoundInput, ArkmeFileOpenResult, ArkmeFilePolicy, ArkmeLocalFile, ArkmeFileProgress, ArkmeFileSendInput, ArkmeFileSendTask, ArkmeFileReception } from '../file-transfer-contract.js'
export { parseArkmeAssetLink } from '../arkme-asset-link.js'
export type { ArkmeAssetLinkReference, ArkmeAssetLinkResolveInput, ArkmeResolvedAssetLink } from '../arkme-asset-link.js'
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
  ArkmeBotManageProfile,
  ArkmeBotWebhookSecurity,
  ArkmeBotJoinedGroup,
  ArkmeGroupProjectionResult,
  ArkmeTopicCreateResult,
  ArkmeTopicHierarchyMoveResult,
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
  ArkmeMiniAppCapabilityFlags,
  ArkmeMiniAppDetailView,
  ArkmeMiniAppIconRegenerateResult,
  ArkmeMiniAppPublishPublicResult,
  ArkmeMiniAppPublishTeamResult,
  ArkmeMiniAppPurgeResult,
  ArkmeMiniAppRestoreResult,
  ArkmeMiniAppTrashListResult,
  ArkmeMiniAppTrashResult,
  ArkmeMiniAppUnpublishResult,
  ArkmeTeamManagedMiniAppItemView,
  ArkmeTeamManagedMiniAppsListResult,
  ArkmeTeamMiniAppStateFilter,
} from '../extensions/types.js'
export { ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE } from '../extensions/types.js'
export { ARKME_PROVIDER_CONTRACT_VERSION } from '../types.js'
export type {
  DshRemoteCapability,
  DshRemoteStatus,
} from '../dsh-remote/types.js'
export type { OpenApiMcpStatus } from '../openapi-mcp/types.js'
export type { ExternalAiBucket, ExternalAiGrant, ExternalAiGrantPage, ExternalAiPlatform } from '../external-ai.js'
export type {
  ArkmeOutgoingCallFailureCode,
  ArkmeOutgoingCallMediaType,
  ArkmeOutgoingCallToolResult,
} from '../outgoing-call-contract.js'
export type { ArkmeMembership, ArkmeMembershipCatalog, ArkmeMembershipProduct } from '../types.js'
export type { ArkmeAccountRecordingUsage, ArkmeAccountStorageUsage, ArkmeAccountTokenUsage, ArkmeAccountVoiceUsage, ArkmeRecordingKind, ArkmeRecordingUsageBreakdown, ArkmeStorageBreakdown, ArkmeStorageCategory } from '../account-usage.js'
export type { ArkmeUsageTokens, ArkmeTokenUsageSummary, ArkmeTokenUsageOperation, ArkmeTokenUsageCall, ArkmeTokenUsagePage, ArkmeTokenUsageQuery } from '../account-usage-details.js'
export type { ArkmeDeletedRecord, ArkmeDeletedRecordPage, ArkmeExportPreflight, ArkmeExportSelection, ArkmeRangeExportPreview } from '../data-management.js'
export type { ArkmeExtensionPublishPage } from '../extensions/types.js'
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
export type {
  ArkmeDocsLinkPreview,
  ArkmeDocsNotification,
  ArkmeDocsNotificationPage,
  ArkmeDocsNotificationSummary,
} from '../docs-contract.js'
export type {
  MusicWorkAuthorView,
  MusicWorkDetailView,
  MusicWorkListPage,
  MusicWorkPublicSort,
  MusicWorkPublishInput,
  MusicWorkPublishResult,
  MusicWorkSummaryView,
} from '../music-work-contract.js'

export {
  ArkmeClientError,
  type ArkmeImageListOptions,
  type ArkmeSdkOptions,
  type ArkmeSdkTransportOptions,
  type ArkmeSearchOptions,
  type ArkmeSubscribeOptions,
}
export {
  ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS,
  ARKME_SDK_MIN_PUBLISHED_VERSION,
  ARKME_SDK_PUBLIC_METHODS,
  ARKME_SDK_UNPUBLISHED_METHODS,
  filterAvailableSdkMethods,
  groupOptionalSdkMethodsByCapability,
  type ArkmeSdkPublicMethod,
} from './public-methods.js'

export class ArkmeSdk extends ArkmeSdkSearchCalendarArrangements {}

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
