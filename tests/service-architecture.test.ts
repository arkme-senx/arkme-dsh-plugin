import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))

const expectedPublicMethods = [
  'registerRecordingImportTasks', 'cancelRecordingImportTask', 'failRecordingImportTask',
  'runWithReadPriority', 'timelineBotPresentations',
  // S04/S05/R05: delegated correction learning, group review and explicit identity operations.
  'peopleIdentities', 'recordingSpeakerLearning', 'speakerDirectoryCorrectionItems', 'speakerGroupAction', 'speakerGroupMembers',
  'loginDevices', 'systemAccountTransport', 'gameRequest', 'reportDeviceActivity', 'reportIMReady',
  'savedTranscriptViews', 'transcriptViewReceipt', 'transcriptViewCapabilities', 'readTranscriptViews', 'changeTranscriptView', 'importLocalTranscriptView',
  'identityPersonProfile', 'identityShareLink', 'identityShareRead', 'identityShareOpen', 'identityShareJoin',
  'recordingFileStorage', 'recordingDeliveryPage', 'recordingAnalysis', 'recordingFavorites',
  'recordingDeletionSettings', 'recordingDeletionPlan', 'recordingDeletionStatus', // Built-in settings and local DSH read-only preparation and receipt.
  'privateGroupContext', 'privateGroupPeople', 'privateGroupMatches', 'createGroupFromPrivate',
  'chatThoughts', 'recordThoughts', // Upstream 3.0.43 thought readers.
  'sourceMessageThoughts', // Signed-message reader shared by public SDK and Tools.
  'sourceMessageThoughtContinuations', 'retrySourceMessageThoughtContinuation',
  'queryPublicGroups', 'readPublicGroup', 'joinPublicGroup', 'openPublicGroup', 'publicGroupSettings', 'setPublicGroup', 'setPublicGroupShowcase',
  'publicGroupJoinRequests', 'resolvePublicGroupJoinRequest', 'publicSocialRead', 'publicSocialWrite',
  'queryPublicPeople', 'readPublicPerson', 'setPublicPerson', 'openPublicPerson',
  'attachModelDirectoryReader', 'modelDirectory',
  'attachModelConnectorEnroller', 'enrollModelConnector', 'onAccountModelsChanged',
  'accountModels', 'saveAccountModel', 'accountModelPreferences', 'disableAccountModel', 'accountModelUsage', 'accountModelHostRequest',
  'onModelHubChanged', 'modelHubCatalog', 'saveModelHubPlatform', 'deleteModelHubPlatform', 'testModelHubPlatform', 'identifyModelHubKey',
  'saveModelHubCustomModel', 'deleteModelHubCustomModel', 'saveModelHubPreferences', 'applyModelHubMigration', 'modelHubArkoCapabilities',
  'executeModelHubMedia', 'queryModelHubMediaJobs', 'cancelModelHubMediaJob',
  'recordingVoiceTriggers', // Included by the latest dev voice-trigger feature.
  'registerRecordingImportStrategies', // Internal native-upload strategy handoff; no SDK method.
  'registerRecordingImportSourceTags', // Internal native-upload source-tag handoff; no SDK method.
  'desktopRecordingDevice', // Local desktop capture identity read for recording provenance.
  'dataExport', 'dataExportRangePreview', 'dataExportSaved',
  'attachExportDirectoryPicker', 'dataExportDirectoryPick', 'dataExportDirectoryOpen',
  'composerResources', 'prepareComposerDocument', 'recordRevisionSnapshot', 'searchConversationLocations',
  'teamOutboundOpen','groupIdentityContext', 'teamPublicCard',
  'worldPublications', 'worldSoundExcerpts', 'worldSuggestions', 'worldSuggestionDraft', 'worldSubscriptions', 'teamWorld', 'teamMemory', 'listWorldReplies', 'worldReactionArchive', 'worldReactionVersions', 'worldCommentNotifications',
  'arkoLifecycle', 'arkoChangeLifecycle', 'arkoRecentlyDeleted', 'arkoCompanionEligibility', 'arkoTaskSession', 'arkoUpdateThinkingMode',
  'loginByPassword',
  'captureSourceMessageAnchor', 'sourceMessageExtensionCapabilities', 'sourceMessageExtensionSummaries',
  'deletedArrangements', 'deletedArrangementDetail', 'restoreArrangement',
  'arrangementOccurrenceRequest', 'arrangementRecognitionRequest', 'conversationArrangements', 'conversationArrangementDetail', 'conversationArrangementRecognition',
  // Independent World namespaces, authenticated original reads and selected-text forwarding.
  'prepareSelectedText', 'forwardSelectedText', 'forwardWorldRecord', 'localWorldReactions', 'memberWorldTarget', 'personRecordSources', 'personRecordsCapabilities', 'personRecordsPage', 'prepareNoteWorldReactions', 'prepareWorldReactions', 'shareWorldRecord', 'worldExternalIndexSetting', 'setWorldExternalIndexSetting', 'setWorldRecordExternalIndexPolicy', 'worldArkoPublishSource', 'worldMessagePublishSource', 'worldPublishSource', 'worldReactions',
  'deviceLockStatus', 'lockDevice', 'requestDeviceUnlock',
  'sourceLocalMarkCapabilities', 'sourceLocalMarks', 'changeSourceLocalMark',
  'nativeAnnotations', 'setNativeAnnotationSource', 'setNativeAnnotationAccess', 'setNativeAnnotationHistorySync',
  'nativeLocalMarkCapabilities', 'nativeLocalMarks', 'changeNativeLocalMark',
  'sourceUnderlineCapabilities', 'sourceUnderlines', 'changeSourceUnderline',
  'conversationActivityRead', 'conversationActivityParticipants', 'conversationActivityMessages', 'conversationActivitySource',
  'statisticsRead', 'personalKeywordsRead', 'personalKeywordRecords', 'analyticsRead',
  'recordingSpeechState', 'recordingSpeechCreate', 'recordingSpeechOccurrences', 'recordingSpeechSource',
  'conversationWordsState', 'conversationWordsCreate', 'conversationWordsParticipants', 'conversationWordsMessages', 'conversationWordsSource',
  'automaticCapabilities', 'updateAutomaticCapability',
  'relationPage', 'relationRecords', 'peopleList', 'peopleOpenChat', 'exploreEnrich', 'recordingImportReceipt', 'explorePage', 'exploreDetail', 'exploreRecordEntities', 'exploreSource', 'exploreMutate', 'exploreSettings', 'saveExploreSettings',
  'messageSyncStatus', 'retryMessageSync',
  'teamGroups', 'teamWorkspace',
  'externalChats',
  'listTeamEntryPreferences', 'queryTeamEntryPreferences', 'changeTeamEntryPreferences',
  'listTeamNotificationConversations', 'getTeamNotificationPolicy', 'setTeamNotificationPolicy',
  'teamMemberManagement', 'setTeamMemberRole', 'setMyTeamNickname', 'transferGroupOwner', 'listInternalGroupCandidates', 'bindInternalGroup', 'unbindInternalGroup',
  'getTeamProfile','getTeamProfileByRef','updateTeamProfile','uploadTeamAvatar','uploadTeamAvatarFile','abortTeamAvatar',
  'getTeamExternalInvite','manageTeamExternalInvite','getTeamHardwareAccessStatus','openTeamHardwareDoor','getTeamHardwareDoorJob','setTeamHardwareDoorPolicy',
  'readWorldRecord', 'readWorldRecordPreviews',
  'listOfficialNotifications', 'offlineContext', 'officialNotificationSummary', 'officialNotificationDetail', 'readOfficialNotifications',
  'listMiniAppNotifications', 'miniAppNotificationSummary', 'markMiniAppNotificationsRead', 'listMiniAppNotificationRules', 'toggleMiniAppNotificationRule', 'deleteMiniAppNotificationRule',
  'prepareDocsOpen', 'completeDocsSsoHandoff', 'previewDocsLink', 'docsNotificationSummary', 'listDocsNotifications', 'markDocsNotificationsRead',
  'extractCreationContext', 'persistMusicWorkFromJob',
  'listPublicMusicWorks', 'listMyMusicWorks', 'getMusicWorkDetail', 'publishMusicWork', 'unpublishMusicWork',
  'excerptOriginal', 'sendQuotedSelfNote',
  'interwovenReadReceipts', 'sourceMessageExtensionParent',
  'reactions',
  'updateProfile', 'invitationRewards', 'listCommonGroups', 'syncCommonGroups',
  'accountRecordingUsage', 'aiPointsAccount', 'aiPointsConsumption', 'aiPointsStatistics', 'aiPointsConsumptionRange', 'accountStorageUsage', 'accountTokenUsage', 'accountTokenUsageSummary', 'accountTokenUsageOperations', 'accountTokenUsageCalls', 'accountVoiceUsage',
  'calendarRecordLocation', 'dataDeletedRecords', 'dataExportPreflight', 'dataRecoverRecord', 'generateDayRecap', 'readBotPrivateChatHistory',
  'dayReviewConfirmationAccount', 'dayReviewState', 'dayReviewMonthStatus', 'createDayReview', 'dayReviewResult', 'dayReviewSource', 'dayReviewModels', 'dayReviewPrompts', 'dayReviewEvidence', 'reconcileDayReview', 'resumeDayReview',
  'recordingSpeakerConsistency', 'recordingSpeakerEvidence', 'speakerDirectorySimilar', 'speakerDirectoryVoiceSamples',
  'executeTeamApp', 'fetchTeamMedia', 'personalRecordDetail', // composition retains the existing byte-delivery seam
  'teamSnapshotCapabilities','freezeTeamMetadata','readTeamMessageSnapshot','editTeamMessage','readTeamEditReceipt','freezeTeamEditMetadata',
  'teamHistory','readTeamHistoryExportChunk',
  'listTeamConversations','readTeamExtensions','readTeamMessages','readTeamMentionCandidates','sendTeamMessage','teamMessageTasks','updateTeamSend',
  'preflightTeamMessages','readTeamMarks','changeTeamMark','recallTeamMessage', 'reportTeamMessage','createTeamMessageCopyLink','forwardTeamMessages',
  'screenshotCapability', 'captureScreenshot',
  'searchConversationNames',
  'recentEmojiIds', 'recordRecentEmoji', 'conversationViewports', 'localDirectoryPreferences', 'publishLongArticle', 'stageLongArticleImage',
  'listArchives', 'getArchiveStates', 'setArchiveState',
  'archiveRecord', 'unarchiveRecord', 'listArchivedRecordTopics', 'listArchivedTopicRecords', 'listArchivedRecordUids',
  'withGroupMemberInvalidation', // composition-only MCP presentation seam; no SDK/Host route
  'directMessageAdmission', 'setDirectMessageRefusal', 'assignRecordTopic', 'listTopicCandidates', 'deleteSourceRecords', 'deleteTeamMessage', 'changeChatMessage', 'selfTarget',
  'recallPolicy', 'changeRecallPolicy', 'recallSnapshot',
  'fileCapabilities', 'fileSearch', 'fileSessionUser', 'fileStage', 'fileStageSnapshotCreate', 'fileStageSnapshotCommit', 'fileStageSnapshotDiscard', 'fileList', 'fileReadLocal', 'attachLocalFileOpener', 'attachTeamService', 'fileOpenLocal', 'fileOpenLocalFolder', 'fileRemove', 'fileSend',
  'recordManifestImportCapabilities', 'prepareRecordManifestImportFromStream', 'prepareRecordManifestImportText', 'runPreparedRecordManifestImport', 'recordManifestImportStatus', 'cancelRecordManifestImport', 'discardRecordManifestImportPlan',
  'fileSendTasks', 'fileSendRetry', 'fileStageBytes', 'fileSendDiscard', 'fileSendReconcile', 'fileReceive',
  'startChatRealtime', 'chatRealtimeState', 'subscribeChatRealtime', 'chatRealtimeInitialEvent',
  'attachOpenClawProvisioner', 'connectOpenClawBot', 'listBots', 'createBot', 'createBotSummary', 'revealBotSecret',
  'manageBotProfile', 'updateManagedBot', 'revealManagedBotToken', 'deleteManagedBot', 'botNotificationPreference', 'updateBotNotificationPreference',
  'openBotChat', 'listBotPrivateChatDirectory', 'openBotPrivateChat', 'refreshBotPrivateChat', 'sendBotPrivateChatMessage', 'markBotPrivateChatRead', 'listGroupBots', 'addGroupBot', 'removeGroupBot', 'authStatus', 'clientConfig',
  'billingQuota', 'billingProducts', 'createBillingOrder', 'billingOrderStatus',
  'beansWallet', 'beansLedger', 'beansTopupProducts', 'createBeansTopupOrder', 'beansTopupOrderStatus', 'beansAiPointsProducts', 'purchaseAiPointsWithBeans', 'beansSpendOrderStatus',
  'membershipCurrent', 'membershipCatalog',
  'providerCapabilities', 'providerState', 'requestOutgoingCall', 'claimOutgoingCallIntent',
  'listExternalAiGrants', 'revokeExternalAiGrant', 'connectExternalAiLocalClient', 'getExternalAiPendingOAuthRequest', 'decideExternalAiOAuth',
  'resolveOutgoingCallIntent', 'prepareOutgoingCall', 'heartbeatOutgoingCall', 'releaseOutgoingCall',
  'createShareCallLink', 'prepareCallReceiver', 'claimIncomingCall',
  'listCallHistory', 'callDetail', 'callShareLink', 'callShareViewers', 'callsPresenceBatch', 'retryCallSummary',
  'dingTalkArchiveSummary', 'dingTalkArchiveChats', 'dingTalkArchiveMessages', 'dingTalkArchiveContext',
  'dingTalkBoundStatus', 'dingTalkBoundListBySession', 'dingTalkBoundListBySpeaker', 'dingTalkBoundMessages', 'dingTalkBoundPeerAction', 'dingTalkBoundUpgrade', 'dingTalkBoundUnbind',
  'dingTalkArchiveHistory', 'dingTalkArchiveRollbackPreview', 'dingTalkArchiveRollbackExecute', 'chatImportDataPost',
  'dispose', 'requestStats', 'resolveManagedAccessCredential', 'cachedProfile', 'publicAvatarPresentationsByArkmeIds', 'publicAvatarPresentationsByUserIds', 'extensionAuthors', 'listExtensionReviews',
  'backgroundSoundPreference', 'updateBackgroundSoundPreference',
  'topicHomeVisibility',
  'hiddenTopicSource',
  'resolveLinkMetadata', 'resolveSharePreview',
  'searchContact', 'addContact', 'joinContactTeam',
  'listDirectory', 'directoryContactProfile', 'updateDirectoryContactRemark', 'batchGetContactRemarks', 'previewContactRemarkTarget', 'setContactRemark', 'updateContactRemark', 'directoryContactWorld', 'openDirectoryContactChat', 'openDirectoryGroupChat',
  'unmarkedSpeakerOptions', 'retryUnmarkedSpeakerInference', 'unmarkedSpeakerSegments', 'markUnmarkedSpeaker',
  'createExtensionReview', 'recordingCalendar', 'recordingTotalsIndex', 'recordingTotalsBucket', 'recordingTotalsDay', 'recordingTranscript', 'recordingTranscriptContext', 'recordingProjection',
  'recordingStrategies', 'recordingComparison', 'startRecordingComparison', 'startRecordingEntities', 'recordingForwardCapabilities', 'forwardRecording', 'copyRecordingLink',
  'recordingWorkflow', 'recordingSummaryModelConfig', 'setRecordingSummaryModelRoute', 'generateRecordingProjection',
  'recordingHistory', 'recordingPresence', 'reportRecordingPresence', 'resumeRecordingPresence',
  'recordingEntityFeedback', 'undoRecordingEntityFeedback', 'recordingEntities', 'recordingPersonReferences', 'recordingEntityOccurrences',
  'recordingDay', 'recordingDayOverview', 'recordingDayPart', 'recordingDayReview', 'recordingWatch', 'recordingTranscriptPage', 'recordingTranscriptSeek', 'readCachedRecordingDay', 'readCachedRecordingCalendar', 'accessRecordingSurfaceState', 'recordingTranscriptVersions', 'locateRecordingTranscript', 'searchRecordingDayTranscript', 'recordingDayArrangements', 'recordingPlayback',
  'speakerDirectorySummary', 'speakerDirectoryList', 'speakerDirectorySeen', 'speakerDirectoryOpen', 'speakerDirectoryAvatars',
  'recordingSpeakerOptions', 'cachedRecordingSpeakerOptions', 'recordingSpeakerPresence', 'recordingSpeakerMembers', 'recordingSpeakerRecommendation', 'assignRecordingSpeaker',
  'previewRecordingSpeakerCorrection', 'recordingSpeakerEvidenceQuery', 'unassignRecordingSpeaker', 'recordingSpeakerCorrectionItems', 'recordingSpeakerCorrectionContext', 'recordingSpeakerCorrectionResult', 'applyRecordingSpeakerCorrection', 'undoRecordingSpeakerCorrection',
  'importRecordingFiles', 'importRecordingFile', 'prepareRecordingDirectory', 'importRecordingDirectory', 'acceptRecordingImport', 'recordingImportUserId', 'recordingImportPreflight', 'recordingImportStatus', 'recordingImportList', 'recordingImportHistory', 'retryRecordingImport', 'retryRecordingTranscription',
  'cancelRecordingImport', 'updateRecordingImportSessionStart', 'updateRecordingImportSessionOwnership', 'deleteRecordingImportSession', 'resumeRecordingImports', 'hasActiveRecordingImports', 'refreshProfile', 'onArkoProfile', 'arkoProfile', 'arkoPersona',
  'arkoEnsureSession', 'arkoCreateSession', 'arkoModelCatalog', 'arkoActivateModel', 'arkoHistoryPage', 'arkoInteractions', 'arkoInteractionOpen', 'arkoTimelineCache', 'arkoMessages', 'arkoSearch', 'arkoContext', 'arkoExport',
  'arkoPendingTurns', 'arkoPrepareTurn', 'arkoAcknowledgeTurn',
  'arkoLocalMarkCapabilities', 'arkoLocalMarks', 'changeArkoLocalMark',
  'arkoAsk', 'arkoRunStatus', 'arkoCancel', 'arkoProductGuide',
  'arkoConversationsList', 'arkoConversationRename', 'arkoConversationDelete', 'arkoConversationsMarkRead', 'arkoConversationPresence', 'arkoSubmitClientAction', 'arkoStartCallAction',
  'createAppearanceThemeShare', 'resolveAppearanceThemeShare', 'queryAppearanceThemeMarket', 'publishAppearanceThemeMarket', 'unpublishAppearanceThemeMarket',
  'onMemoryChanged', 'memorySearch', 'memoryWriteFacts', 'memoryDelete', 'memoryCorrect', 'memorySummarySnapshot', 'aiLetterUnread', 'listAiLetters', 'markAiLettersRead', 'aiVideoResolveSelection', 'aiVideoPreflight', 'aiVideoCreate', 'aiVideoStatus',
  'aiVideoList', 'queryFileAssets', 'textAiVideoPreflight', 'textAiVideoCreate',
  'checkArkmeIdAvailability', 'setArkmeIdOnce', 'createTopic', 'renameTopic', 'dissolveTopic', 'topicDissolveStatus', 'activeTopicDissolve', 'moveTopicHierarchy', 'listSources', 'setBotDirectoryPin', 'setChatDirectoryPin', 'conversationDirectoryVisibilitySnapshot', 'setConversationDirectoryVisibility', 'cachedSourceMembers', 'pageSourceMembers', 'sourceMembersPresentation', 'sourceMembersPresence', 'listSourceMembers', 'sourceMemberRecords',
  'dshBetaCommunityEntryState', 'dshRemoteGet', 'dshRemotePost', 'editArrangement', 'privateInteractionSummary', 'queryPrivateInteractions', 'privateInteractionDirectory', 'interwovenMoments', 'interwovenMomentDetail', 'projectMiniAppGrantedTeamRefs',
  'relatedQuickNotesFromMessage', 'relatedQuickNotesFromMoment', 'relatedQuickNoteDetail',
  'joinDSHBetaCommunity', 'inspectGroupAiPolish', 'inspectGroupAiPolishByName',
  'listGroupAiPolishModels', 'updateGroupAiPolishOwnerOptions', 'deleteGroupAiPolishRule', 'previewGroupAiPolishText',
  'readGroupAiPolishNotices', 'generateGroupAiPolishRuleForSource', 'generateGroupAiPolishRule',
  'prepareEnableGroupAiPolish', 'prepareEnableGroupAiPolishRuleForSource', 'confirmEnableGroupAiPolish', 'prepareDisableGroupAiPolishForSource', 'prepareDisableGroupAiPolish',
  'confirmDisableGroupAiPolish', 'listGroupMembers', 'listGroupMemberCandidates', 'groupInvitePreview', 'addGroupMembers',
  'groupSelfNickname', 'setGroupSelfNickname', 'removeGroupMember', 'purgeGroupMemberMessages', 'listGroupModerationLogs', 'listGroupJoinRestrictions', 'setGroupJoinRestriction',
  'createGroup', 'groupSettings', 'setGroupMessageDnd', 'conversationNotification',
  'renameGroup', 'leaveGroup', 'dissolveGroup', 'reportGroup', 'userCard',
  'userBanStatus', 'banPrivateChatUser', 'unbanPrivateChatUser',
  'memberEvents', 'memberEventProfile', 'memberEventPrivateChat',
  'openPrivateChatFromUser', 'openPrivateChatFromContact', 'officialAuthorProfile', 'openOfficialAuthorPrivateChat', 'openPrivateChatFromWorldAuthor', 'openPrivateChatFromMember', 'readSource', 'readSourceAround', 'messageReadReceiptLocalCache', 'messageReadReceiptSummaries', 'messageReadReceiptDetail', 'messageSnapshotDetail', 'saveMessageLocation', 'sharedRecordingDetail', 'relatedRecordingEligibility', 'relatedRecordings',
  'recordRelatedRecordingsToolEvent', 'shareRelatedRecording', 'withdrawRelatedRecording', 'reportMessage', 'withdrawGroupMessage', 'copySourceMessageLink', 'createAgentArrangement', 'copyMessageActionsLink', 'copyNativeChatLink', 'resolveMessageCopyLink', 'resolveMiniAppTeamGrantRefs', 'resolveMiniAppTeamGrantRefGroups', 'extendMessageCopyLink', 'sourceMessageExtensionContext', 'extendSourceMessage', 'forwardSourceMessages', 'forwardMessageActions', 'forwardNativeChat',
  'sendSourceText', 'retryGroupAiPolish',
  'sendSourceRich', 'favoriteStickers', 'addFavoriteSticker', 'manageFavoriteSticker', 'sendFavoriteSticker', 'sendPackSticker', 'stickerPackDetail', 'stickerPackMarketList', 'stickerPackVisibilityUpdate', 'stickerPackSubscriptionsList', 'stickerPackSubscriptionsMutate', 'stickerPackAuthorList', 'stickerPackDerivativesList', 'stickerWorkshopJobQuery', 'longArticleDetail', 'ownLongArticle', 'updateLongArticle', 'getLongArticleDraft',
  'putLongArticleDraft', 'removeLongArticleDraft', 'recordEditHistoryPage', 'recordReeditEditor', 'prepareRecordReedit', 'commitRecordReedit',
  'saveRecordReeditDraft', 'submitRecordReedit', 'recordReeditSubmissions', 'resumeRecordReeditSubmissions',
  'acknowledgeRecordReeditSubmission',
  'prepareDiscardRecordReeditDraft', 'discardRecordReeditDraft', 'uploadLocalFile', 'fetchMedia', 'sendDirectText',
  'markSourceRead', 'listWechatConversations', 'readWechatMessages', 'getWechatConversationDetail',
  'reportMessagePreparing', 'cancelMessagePreparing',
  'listWechatGroupMembers', 'listWechatPhones', 'listWechatCommonGroups', 'listWechatMoneyFlows',
  'listWechatLocations', 'wechatQuery', 'wechatImportBatches', 'wechatDeleteImportBatch', 'readImage', 'readCachedImages', 'readCachedTeamBootstrapAvatars', 'beginJiwoLogin', 'pollJiwoLogin', 'cancelJiwoLogin',
  'beginWechatLogin', 'pollWechatLogin', 'testLogin',
  'sendEmailBindCode', 'bindEmail', 'sendPhoneCode', 'verifyPhoneCode', 'checkPhoneUnbindEligibility', 'sendPhoneUnbindCode', 'transcribeDictation', 'realtimeDictationCommand', 'unbindPhone', 'previewCancellation', 'submitCancellation', 'resolveCancellationLogin', 'logout', 'logoutFailureFeedback', 'cachedSnapshot', 'queryCached', 'refreshLatest',
  'refreshSnapshot', 'searchRecords', 'searchRemote', 'searchHistory', 'createSearchHistory', 'searchImages', 'searchLocations',
  'searchScene', 'searchRecordings', 'searchTagRecords', 'syncHistory', 'summary', 'list', 'listRecordTags', 'calendarBuckets', 'calendarChatStatistics', 'calendarRecords',
  'listWorldRecords',
  'arrangementSourceRead', 'arrangementSourceOpen', 'arrangementBoardCache', 'arrangementRecognition', 'createArrangement', 'reorderArrangement',
  'listArrangements', 'arrangementDetail', 'listArrangementReminders', 'arrangementReminderSummary',
  'mutateArrangement', 'setArrangementReminderEnabled', 'markArrangementRemindersRead',
  'markAllArrangementRemindersRead', 'clearArrangementReminders', 'listWorldFeed', 'listMyWorldFeed', 'listUserWorldFeed',
  'worldAuthorLabels',
  'worldVoiceprintPlaybackAvailability', 'generateWorldVoiceprintPlayback', 'worldVoiceprintSocialContext', 'inviteWorldVoiceprint',
  'myVoiceprint', 'outboundVoiceprintGrants', 'recognizedVoiceprintPeople', 'recognizedVoiceprintPerson',
  'recognizedPersonVoiceprints', 'createVoiceprintInvitation', 'revokeVoiceprintPlaybackGrant', 'restoreVoiceprintPlayback',
  'createRecognizedPersonVoiceprintInvitation', 'bindVoiceprintEnrollment',
  'listWorldInteractions', 'worldNotificationSources', 'worldNotificationTarget', 'worldInteractionSummary', 'markWorldInteractionsViewed', 'createWorldTextInteraction', 'readWorldImage',
  'publishWorldText', 'publishWorldFileAssets', 'publishWorldTextForConversation',
  'createText', 'createTextForConversation', 'createDSHAgentInputText', 'pendingWrites',
  'saveSelfRoleAvatar', 'listSelfRoles', 'createSelfRole', 'updateSelfRole', 'deleteSelfRole',
  'bindSelfRole', 'unbindSelfRole', 'rebindSelfRole',
  'retryPending', 'extensionPost', 'extensionRuntimeInvoke', 'memoryContext', 'recordingSnapshot',
  'resolveMiniAppDeepLinkTeamHint', 'resolveContactsMiniAppTarget', 'resolveMiniAppConversationContext',
  'resolveConversationMiniAppContext', 'resolveCommonGroupMiniAppTarget', 'resolveAssetLink',
  'resolveManagedAccessSessionCredential', 'refreshManagedAccessSessionCredential', 'refreshRealtimeAccessSession',
  'deviceEnvironment', 'requestDeviceUsbFirmwarePlan', 'downloadDeviceFirmwareBinary',
].sort()

const expectedServiceFiles = [
  'recording-favorite-service.ts', 'recording-share.ts',
  'game-service.ts', 'device-registration-service.ts',
  'login-devices-service.ts',
  'transcript-view-service.ts',
  'progressive-attachments.ts',
  'account-model-service.ts', 'model-usage-contract.ts',
  'identity-share-service.ts',
  'arrangement-occurrence-contract.ts', 'service-error.ts',
  'recording-file-storage-service.ts',
  'private-group-create-service.ts',
  'chat-thought-service.ts', 'record-thought-service.ts', 'thought-realtime-service.ts', 'thought-continuation-service.ts',
  'public-social-service.ts',
  'model-directory-contract.ts', 'model-directory-service.ts', 'model-hub-service.ts', 'music-work-service.ts', 'appearance-theme-service.ts',
  'composer-document.ts',
  'conversation-location-service.ts',
  'recording-voice-trigger-service.ts',
  'record-export-service.ts', 'record-export-range-service.ts',
  'record-directory-export-service.ts', 'backup-directory-store.ts', 'original-file-capacity.ts', 'original-file-store.ts',
  'team-world-service.ts', 'team-memory-service.ts',
  'world-publication-service.ts', 'world-sound-service.ts', 'world-suggestions-service.ts', 'world-subscription-service.ts',
  'selected-text-forward.ts', 'world-local-reaction-service.ts', 'world-reaction-service.ts',
  'personal-keyword-service.ts',
  'device-control-realtime.ts', 'device-lock-service.ts',
  'conversation-activity-service.ts',
  'statistics-service.ts', 'sticker-pack-service.ts', 'recording-speech-statistics-service.ts', 'conversation-word-frequency-service.ts',
  'capability-service.ts',
  'explore-projection.ts', 'explore-service.ts',
  'chat-message-sync-service.ts', 'local-timeline-window.ts',
  'profile-image.ts', 'sharp-loader.ts',
  'team-message-forward-service.ts', 'selected-text-self-note.ts', 'excerpt-original.ts',
  'team-message-notification-service.ts',
  'reaction-service.ts',
  'reaction-notification-context.ts',
  'ai-points-contract.ts', 'ai-points-service.ts', 'ai-points-statistics-contract.ts', 'jiwo-beans-service.ts', 'account-usage-details-service.ts', 'account-usage-service.ts', 'data-management-service.ts', 'day-recap-service.ts',
  'archive-service.ts',
  'chat-policy.ts',
  'chat-direct-bot.ts',
  'dictation-service.ts', 'realtime-dictation-service.ts', 'direct-message-admission-service.ts',
  'record-topic-assignment-service.ts',
  'record-deletion-service.ts',
  'topic-metadata.ts',
  'topic-record-page.ts',
  'background-sound-preference-service.ts',
  'background-sound-membership-service.ts',
  'membership-service.ts',
  'native-annotations-service.ts', 'native-local-marks.ts',
  'file-transfers.ts',
  'record-reedit-attachments.ts',
  'record-reedit-mentions.ts',
  'mention-metadata-codec.ts',
  'record-reedit-submissions.ts',

  'service.ts', 'http-transport.ts', 'auth-service.ts', 'avatar-url-policy.ts', 'profile-service.ts', 'bot-service.ts', 'bot-conversation-service.ts', 'source-service.ts',
  'conversation-directory-service.ts', 'conversation-list-preference-service.ts', 'conversation-directory-visibility-service.ts',
  'chat-sender-display-reader.ts', 'chat-service.ts', 'chat-realtime-service.ts', 'group-service.ts', 'group-ai-polish-service.ts', 'group-team-mention.ts', 'group-representation.ts',
  'member-event-service.ts', 'official-notification-service.ts', 'miniapp-notification-service.ts', 'docs-service.ts', 'creation-context-service.ts', 'offline-context-service.ts',
  'desktop-attention-bridge.ts',
  'record-service.ts', 'record-manifest-import.ts', 'record-edit-history-service.ts', 'related-quick-note-service.ts', 'related-recording-service.ts', 'recording-entity-personalization.ts', 'recording-service.ts', 'recording-strategy-service.ts', 'recording-entity-service.ts', 'recording-read-owner.ts', 'recording-transcript-versions.ts', 'recording-file-upload.ts', 'recording-workflow-service.ts', 'recording-import-gateway.ts',
  'recording-presence-writer.ts',
  'recording-tool-workflow.ts',
  'recording-import-upload-retry.ts', 'recording-forward-gateway.ts', 'search-service.ts', 'self-role-service.ts',
  'media-service.ts', 'media-thumbnail-deriver.ts', 'world-service.ts', 'arrangement-service.ts', 'arrangement-source-recovery.ts', 'arrangement-source-service.ts', 'conversation-arrangement-service.ts', 'wechat-service.ts',
  'arko-service.ts', 'arko-timeline-service.ts', 'arko-lifecycle.ts', 'arko-local-marks.ts', 'memory-service.ts', 'activity-ledger-client.ts', 'ai-letter-service.ts', 'ai-video-service.ts', 'outgoing-call-service.ts', 'interwoven-service.ts',
  'common-group-service.ts', 'community-service.ts', 'extension-review-service.ts', 'external-ai-service.ts', 'calendar-service.ts',
  'calendar-day-review-service.ts',
  'people-service.ts', 'people-identity-service.ts', 'speaker-group-service.ts',
  'person-reference-projection.ts', 'contact-service.ts', 'contact-directory-service.ts', 'directory-snapshot.ts', 'dynamic-photo.ts', 'unmarked-speaker-service.ts',
  'speaker-directory-service.ts', 'timeline-event-id.ts', 'timeline-token.ts', 'system-timeline-anchor.ts', 'unified-chat-timeline-service.ts',
  'conversation-recall-service.ts',
  'team-history-service.ts',
  'team-service.ts', 'team-app-service.ts', 'team-member-addition.ts', 'team-entry-preference-service.ts', 'team-send-queue.ts',
  'voiceprint-service.ts', 'user-ban-service.ts', 'call-history-service.ts', 'dingtalk-archive-service.ts', 'privacy-visibility.ts',
  'link-metadata-service.ts', 'location-search-service.ts', 'share-preview-service.ts', 'message-action-infrastructure.ts', 'message-action-service.ts', 'message-copy-link-create.ts', 'ordered-chat-send.ts',
].sort()

function publicMethodNames(path: string): string[] {
  const source = readFileSync(path, 'utf8')
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const service = file.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ArkmeService')
  if (service === undefined || !ts.isClassDeclaration(service)) throw new Error('ArkmeService class not found')
  return service.members
    .filter((member): member is ts.MethodDeclaration => ts.isMethodDeclaration(member) && member.body !== undefined)
    .filter(member => !member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.PrivateKeyword))
    .map(member => member.name.getText(file))
    .sort()
}

describe('Arkme service architecture', () => {
  it('keeps recording delivery identity outside React and pure snapshots independent of service runtime', () => {
    const dialog = readFileSync(join(root, 'src/client/recordings/RecordingTranscriptForward.tsx'), 'utf8')
    const attempt = readFileSync(join(root, 'src/client/recordings/recording-forward-attempt.ts'), 'utf8')
    const projection = readFileSync(join(root, 'src/recording-forward-presentation.ts'), 'utf8')
    expect(dialog).not.toMatch(/RecordingForwardInput|RecordingForwardReceipt|randomUUID|setTimeout|['"]recordings\.forward['"]/)
    expect(attempt).not.toMatch(/from ['"]react['"]|callArkme|setTimeout|AbortController|services\/|node:/)
    expect(projection).not.toMatch(/services\/|ServiceRuntime|node:/)
  })

  it('keeps personal membership UI independent from transport and forwarding identities', () => {
    const dialog = readFileSync(join(root, 'src/client/ArkmeRecordTopicAssignmentDialog.tsx'), 'utf8')
    const service = readFileSync(join(root, 'src/services/record-topic-assignment-service.ts'), 'utf8')
    const contract = readFileSync(join(root, 'src/record-topic-assignment-contract.ts'), 'utf8')
    expect(dialog).not.toMatch(/callArkme|\/api\/|node:|source_topic_uid|record_uid/)
    expect(service).not.toMatch(/forwardSourceMessages|messageActionRef|chat_session_uid|records\/create/)
    expect(contract).not.toMatch(/from ['"]react|services\/|node:/)
  })

  it('preserves the public facade method contract', () => {
    expect(publicMethodNames(join(root, 'src/arkme-service.ts'))).toEqual(expectedPublicMethods)
  })

  it('has a services runtime root', () => {
    expect(existsSync(join(root, 'src/services/service.ts'))).toBe(true)
  })

  it('keeps every planned product domain in its own service file', () => {
    expect(readdirSync(join(root, 'src/services')).filter(name => name.endsWith('.ts')).sort())
      .toEqual(expectedServiceFiles)
  })

  it('keeps Team business availability independent from managed MCP mounting', () => {
    const compositionRoot = readFileSync(join(root, 'src/index.ts'), 'utf8')
    const teamService = readFileSync(join(root, 'src/services/team-service.ts'), 'utf8')
    expect(compositionRoot).toContain('const teamService = new TeamService(')
    expect(compositionRoot).toContain('mountMcp: config.openApiMcpEnabled')
    expect(compositionRoot).toContain('teamService,')
    expect(compositionRoot).not.toMatch(/const teamService\s*=\s*config\.openApiMcpEnabled/u)
    expect(teamService).toContain('export interface TeamMemberAvatarPort')
    expect(teamService).not.toMatch(/import .*ProfileService/u)
  })

  it('keeps the compatibility facade free of business transport and state owners', () => {
    const facade = readFileSync(join(root, 'src/arkme-service.ts'), 'utf8')
    expect(facade).not.toMatch(/\/api\//)
    expect(facade).not.toMatch(/private readonly \w+\s*=\s*new Map/)
  })

  it('prevents domain services from importing the facade', () => {
    const directory = join(root, 'src/services')
    if (!existsSync(directory)) return
    for (const file of readdirSync(directory).filter(name => name.endsWith('-service.ts'))) {
      expect(readFileSync(join(directory, file), 'utf8')).not.toMatch(/from ['"]\.\.\/arkme-service/)
    }
  })

  it('keeps recording import business orchestration independent from filesystem and OSS layout details', () => {
    const contract = readFileSync(join(root, 'src/recording-import-contract.ts'), 'utf8')
    const refCodec = readFileSync(join(root, 'src/recording-import-ref.ts'), 'utf8')
    const recordingService = readFileSync(join(root, 'src/services/recording-service.ts'), 'utf8')
    const coordinator = readFileSync(join(root, 'src/recording-import-coordinator.ts'), 'utf8')
    const directory = readFileSync(join(root, 'src/recording-directory-import.ts'), 'utf8')

    expect(contract).toContain('sourceHandle')
    expect(contract).not.toContain('sourceRef')
    expect(contract).not.toMatch(/from ['"]node:crypto/)
    expect(contract).not.toContain('sealRecordingImportRef')
    expect(contract).not.toContain('openRecordingImportRef')
    expect(refCodec).toMatch(/from ['"]node:crypto/)
    expect(refCodec).toContain('sealRecordingImportRef')
    expect(refCodec).toContain('openRecordingImportRef')
    expect(recordingService).not.toContain('AudioRecordingImportGateway')
    expect(recordingService).not.toContain('probeRecordingImportFile')
    expect(recordingService).not.toMatch(/from ['"]node:fs/)
    expect(recordingService).not.toContain('RecordingImportGateway & RecordingImportOwnerGateway')
    expect(recordingService).toContain('recordingImportOwnerGateway: RecordingImportOwnerGateway')
    expect(recordingService).not.toContain('/api/v1/audio/check-exist-same-orig')
    expect(coordinator).not.toMatch(/from ['"]node:fs/)
    expect(coordinator).not.toContain('pc_upload/')
    expect(coordinator).not.toContain('arkme_')
    expect(directory).not.toMatch(/from ['"]node:/)
    expect(directory).not.toMatch(/from ['"].*(?:recording-directory-source|recording-import-probe|services\/recording-service)/)
    expect(directory).not.toMatch(/\bRecordingImportJob\b/)
    expect(directory).not.toContain('isUnresolvedRecordingImportJob')
    expect(directory).not.toContain('temporaryDirectory')
    expect(recordingService).not.toContain("from '../recording-directory-import.js'")

    const gateway = readFileSync(join(root, 'src/services/recording-import-gateway.ts'), 'utf8')
    const source = readFileSync(join(root, 'src/recording-import-probe.ts'), 'utf8')
    const waveProbe = readFileSync(join(root, 'src/recording-wave-probe.ts'), 'utf8')
    const clientSelection = readFileSync(join(root, 'src/client/recordings/recording-import-selection.ts'), 'utf8')
    expect(gateway).not.toContain('pc_upload/')
    expect(gateway).not.toContain('ali-oss')
    expect(gateway).toContain('this.uploadFile(')
    const upload = readFileSync(join(root, 'src/services/recording-file-upload.ts'), 'utf8')
    expect(upload).toContain('/api/v1/audio/uploads/')
    expect(upload).not.toContain('pc_upload/')
    expect(upload).not.toContain('ali-oss')
    expect(gateway).toContain('arkme_')
    expect(gateway).toContain('/api/v1/audio/check-exist-same-orig')
    expect(source).toMatch(/from ['"]node:fs/)
    expect(source).toContain("from './recording-wave-probe.js'")
    expect(clientSelection).toContain("from '../../recording-wave-probe.js'")
    expect(waveProbe).not.toMatch(/from ['"]node:/)
    expect(waveProbe).not.toContain('mediabunny')
  })

  it('keeps direct-conversation and group Bot projections behind separate mappers', () => {
    const botService = readFileSync(join(root, 'src/services/bot-service.ts'), 'utf8')
    const arkmeService = readFileSync(join(root, 'src/arkme-service.ts'), 'utf8')
    expect(botService).toContain('groupBotSummaryFromData')
    expect(arkmeService).not.toContain('BOT_CONVERSATION_OWNER')
  })

  it('keeps owner-specific Bot conversation transport behind a narrow adapter interface', () => {
    const conversation = readFileSync(join(root, 'src/services/bot-conversation-service.ts'), 'utf8')
    const facade = readFileSync(join(root, 'src/arkme-service.ts'), 'utf8')
    expect(conversation).toContain('interface BotConversationOwnerAdapter')
    expect(conversation).toContain('interface BotConversationRegistryPort')
    expect(conversation).toContain('interface ChatBotConversationPort')
    expect(conversation).toContain('class SubjectBotConversationAdapter implements BotConversationOwnerAdapter')
    expect(conversation).toContain('class ChatBotConversationAdapter implements BotConversationOwnerAdapter')
    expect(facade).not.toMatch(/\/api\/v1\/(bot\/private-chat|chat\/timeline)/)
  })

  it('keeps message-action business rules independent from capabilities and owner transport', () => {
    const contract = readFileSync(join(root, 'src/message-action-contract.ts'), 'utf8')
    const service = readFileSync(join(root, 'src/services/message-action-service.ts'), 'utf8')
    const infrastructure = readFileSync(join(root, 'src/services/message-action-infrastructure.ts'), 'utf8')

    expect(contract).toContain('export type MessageActionReference =')
    expect(contract).toContain("ownerKind: 'agent'")
    expect(contract).toContain("ownerKind: 'bot_chat'")
    expect(contract).toContain("ownerKind: 'bot_subject'")
    expect(contract).toContain('export interface MessageActionCapabilityCodec')
    expect(contract).toContain('export interface MessageActionGateway')
    expect(service).not.toMatch(/from ['"]node:crypto['"]/)
    expect(service).not.toMatch(/\/api\/v1\//)
    expect(service).not.toMatch(/\bServiceRuntime\b|\bSourceService\b|\bBotService\b/)
    expect(infrastructure).toContain('EncryptedReferenceCodec')
    expect(readFileSync(join(root, 'src/encrypted-reference.ts'), 'utf8')).toMatch(/createCipheriv|createDecipheriv/)
    expect(infrastructure).toContain('createMessageCopyLink')
    expect(readFileSync(join(root, 'src/services/message-copy-link-create.ts'), 'utf8')).toContain('/api/v1/chats/messages/copy-link/get-or-create')
    expect(infrastructure).toContain('/api/v1/chats/records/forward')
  })

  it('keeps record re-edit orchestration on the Record owner path instead of the Chat service', () => {
    const facade = readFileSync(join(root, 'src/arkme-service.ts'), 'utf8')
    const chat = readFileSync(join(root, 'src/services/chat-service.ts'), 'utf8')
    const reeditFacade = facade.slice(
      facade.indexOf('async prepareRecordReedit('),
      facade.indexOf('async uploadLocalFile(', facade.indexOf('async prepareRecordReedit(')),
    )

    expect(reeditFacade).toContain('this.record.prepareRecordReedit')
    expect(reeditFacade).toContain('this.record.commitRecordReedit')
    expect(reeditFacade).not.toContain('this.chat.')
    expect(chat).not.toContain('prepareRecordReedit')
    expect(chat).not.toContain('commitRecordReedit')
  })

  it('keeps World cross-domain dependencies behind narrow ports', () => {
    const world = readFileSync(join(root, 'src/services/world-service.ts'), 'utf8')
    expect(world).toContain('export interface ArkmeWorldProfileReader')
    expect(world).toContain('export interface ArkmeWorldMediaReader')
    expect(world).toContain('export interface ArkmeWorldRecordWriter')
    expect(world).not.toMatch(/import \{[^}]*\bMediaService\b/)
    expect(world).not.toMatch(/import \{[^}]*\bRecordService\b/)
  })

  it('keeps private-chat viewer labels independent from their consumers', () => {
    const source = readFileSync(join(root, 'src/services/source-service.ts'), 'utf8')
    expect(source).toContain('private-chat-viewer-labels:')
    expect(source).not.toContain('world-author-labels:')
  })

  it('keeps transport outcome translation behind the file-send port adapter', () => {
    const owner = readFileSync(join(root, 'src/file-transfer-owner.ts'), 'utf8')
    const transfers = readFileSync(join(root, 'src/services/file-transfers.ts'), 'utf8')
    const coordinator = readFileSync(join(root, 'src/services/file-transfers/reception-and-upload.ts'), 'utf8')
    const schedule = coordinator.slice(coordinator.indexOf('schedule('), coordinator.indexOf('async reception('))
    expect(owner).toContain('writeOutcomeUnknown')
    expect(transfers).not.toContain('writeOutcomeUnknown')
    expect(coordinator).not.toContain('writeOutcomeUnknown')
    expect(schedule).not.toMatch(/task\.state\s*===\s*['"]sending['"]/u)
  })

  it('keeps Voiceprint profile enrichment behind a narrow port', () => {
    const voiceprint = readFileSync(join(root, 'src/services/voiceprint-service.ts'), 'utf8')
    expect(voiceprint).toContain('export interface ArkmeVoiceprintProfileReader')
    expect(voiceprint).toContain('export interface ArkmeVoiceprintInviteTargetResolver')
    expect(voiceprint).not.toMatch(/import \{[^}]*\bProfileService\b/)
    expect(voiceprint).not.toMatch(/import \{[^}]*\bContactService\b/)
  })

  it('keeps Voiceprint browser upload transport behind its narrow client port', () => {
    const surface = readFileSync(join(root, 'src/client/ArkmeVoiceprintSurface.tsx'), 'utf8')
    const enrollmentClient = readFileSync(join(root, 'src/client/voiceprint-enrollment-client.ts'), 'utf8')
    expect(surface).not.toMatch(/\bfetch\s*\(/)
    expect(enrollmentClient).toContain('export interface ArkmeVoiceprintEnrollmentClient')
    expect(enrollmentClient).toContain('class SameOriginArkmeVoiceprintEnrollmentClient')
  })

  it('keeps the default-off DSH remote feature ahead of platform secret-store construction', () => {
    const source = readFileSync(join(root, 'src/index.ts'), 'utf8')
    const guard = source.indexOf('if (!config.dshRemoteFeatureEnabled) return')
    const secretStore = source.indexOf('createArkmeSecureValueStore(', guard)
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(secretStore).toBeGreaterThan(guard)
  })

  it('keeps link recognition separate from asynchronous metadata resolution', () => {
    const parser = readFileSync(join(root, 'src/text-link-parser.ts'), 'utf8')
    const presentation = readFileSync(join(root, 'src/client/ArkmeLinkText.tsx'), 'utf8')
    const client = readFileSync(join(root, 'src/client/link-metadata-client.ts'), 'utf8')
    expect(parser).not.toMatch(/\bfetch\s*\(|callArkme|useEffect|useState/)
    expect(presentation).not.toMatch(/\bfetch\s*\(|callArkme/)
    expect(client).toContain('export interface ArkmeLinkMetadataResolver')
    expect(client).not.toMatch(/from ['"]\.\.\/services\//)
  })

  it('reuses request admission infrastructure without a second Host cache or queue', () => {
    const service = readFileSync(join(root, 'src/services/link-metadata-service.ts'), 'utf8')
    expect(service).toContain('ArkmeRequestCoordinator')
    expect(service).not.toMatch(/private readonly (?:cache|inFlight|queuedLoads)\b/)
    expect(service).not.toMatch(/private activeLoads\b/)
  })

  it('keeps link metadata out of chat business while preserving one infrastructure owner', () => {
    const facade = readFileSync(join(root, 'src/arkme-service.ts'), 'utf8')
    const chat = readFileSync(join(root, 'src/services/chat-service.ts'), 'utf8')
    const sdkIndex = readFileSync(join(root, 'src/sdk/index.ts'), 'utf8')
    const sdkAll = [
      sdkIndex,
      readFileSync(join(root, 'src/sdk/core.ts'), 'utf8'),
      ...readdirSync(join(root, 'src/sdk/domains'))
        .filter(name => name.endsWith('.ts'))
        .map(name => readFileSync(join(root, 'src/sdk/domains', name), 'utf8')),
    ].join('\n')
    const host = [
      readFileSync(join(root, 'src/host-api.ts'), 'utf8'),
      ...readdirSync(join(root, 'src/host-routes'))
        .filter(name => name.endsWith('.ts'))
        .map(name => readFileSync(join(root, 'src/host-routes', name), 'utf8')),
    ].join('\n')
    const contractsShared = readFileSync(join(root, 'src/contracts/shared.ts'), 'utf8')
    const contractsAll = [
      readFileSync(join(root, 'src/types.ts'), 'utf8'),
      ...readdirSync(join(root, 'src/contracts'))
        .filter(name => name.endsWith('.ts'))
        .map(name => readFileSync(join(root, 'src/contracts', name), 'utf8')),
    ].join('\n')
    const metadata = readFileSync(join(root, 'src/link-metadata.ts'), 'utf8')
    const client = readFileSync(join(root, 'src/client/link-metadata-client.ts'), 'utf8')
    const service = readFileSync(join(root, 'src/services/link-metadata-service.ts'), 'utf8')
    expect(facade.match(/async resolveLinkMetadata\b/gu) ?? []).toHaveLength(1)
    expect(chat).not.toMatch(/resolveLinkMetadata|fetchLinkMetadata|linkMetadataFromHtml/)
    expect(sdkAll.match(/async resolveLinkMetadata\b/gu) ?? []).toHaveLength(1)
    expect(sdkAll).toContain('source.link-metadata.resolve')
    expect(sdkAll).toMatch(/async resolveLinkMetadata\([\s\S]*?\): Promise<ArkmeLinkMetadata> \{/u)
    expect(contractsAll).toContain("| 'source.link-metadata.resolve'")
    expect(contractsAll).not.toMatch(/export interface ArkmeLinkMetadata\b/)
    expect(contractsShared).toContain("export type { ArkmeLinkMetadata } from '../link-metadata.js'")
    expect(sdkIndex).toContain("export type { ArkmeLinkMetadata } from '../link-metadata.js'")
    expect(metadata).toContain('export interface ArkmeLinkMetadata')
    expect(metadata).toContain('export function arkmeExtensionShareRefFromLink')
    expect(metadata).toContain('export function arkmeKnownLinkMetadataFallback')
    expect(metadata).toContain('export function arkmeRequiredLinkMetadataFallback')
    expect(client).toContain('arkmeKnownLinkMetadataFallback')
    expect(service).not.toContain('arkmeRequiredLinkMetadataFallback')
    expect(host).toContain('arkmeRequiredLinkMetadataFallback')
    expect(host).toContain('extensionManager.readSharedDetail')
    expect(client).not.toMatch(/Pull Request #|Change #/u)
    expect(service).not.toMatch(/Pull Request #|Change #/u)
    expect(host.match(/service\.resolveLinkMetadata\(/gu) ?? []).toHaveLength(1)
  })

  it('uses the verified item-unassign contract without widening cancellation to session tracks', () => {
    const recordingService = readFileSync(join(root, 'src/services/recording-service.ts'), 'utf8')
    const hostApi = [
      readFileSync(join(root, 'src/host-api.ts'), 'utf8'),
      ...readdirSync(join(root, 'src/host-routes'))
        .filter(name => name.endsWith('.ts'))
        .map(name => readFileSync(join(root, 'src/host-routes', name), 'utf8')),
    ].join('\n')
    const clientApi = readFileSync(join(root, 'src/client/api.ts'), 'utf8')

    // Audio now exposes conditional item cancellation with explicit indices.
    // Keep bulk UI cancellation on that exact-item path, including deep pages.
    expect(recordingService).toContain('/api/v1/audio/unassign-asr-item-spk')
    expect(recordingService).toContain('expected_spk_id: item.formalSpeakerId')
    expect(recordingService).not.toContain('/api/v1/audio/batch-unassign-session-num-spk')
    expect(hostApi).toContain('recordings.speaker.unassign-item')
    expect(clientApi).toContain('recordings.speaker.unassign-item')
  })
})
