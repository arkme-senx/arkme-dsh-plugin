// PARITY_SPEC: docs/feature-parity/member-join-display-name.md@v1; docs/feature-parity/desktop-proxy-im-latency.md@v3 (跨端对齐必读：群聊入群提示、全局代理连接池传输与发送结果待确认单主权草稿恢复)
import { arkmeMailMiniApp } from './mail-miniapp-controller.js'
import { arkmeTimelineConversationPreview, combineMediaPreviewPrefix, formatContentBlocksMediaMarker, normalizePreviewDisplayText } from '../message-preview.js'
import { findConversationRecord, matchesConversationRecord, type ConversationRecordTarget } from '../timeline-record-target.js'
import { ArkmeRecallDetail, ArkmeRecallPolicyCard, ArkmeRecallPolicyPanel, ArkmeRecalledMessage,
  recallPolicyMenuItem, recallPolicyUpdatedText } from './ArkmeConversationRecall.js'
import { RECALL_UNAVAILABLE_MESSAGE, type RecallPolicyEvent, type RecallSnapshotTarget } from '../conversation-recall.js'
import type { RecalledTimelineMessage } from '../unified-chat-timeline.js'
import { RecordingFavorites } from './RecordingFavorites.js'
import { ArkmeConversationMessageBubble } from './ArkmeConversationMessageBubble.js'
import { RecordingFavoriteAction } from './RecordingFavoriteAction.js'
import { arkmeDayDelta, arkmeDayKey, arkmeWallClockIso, useArkmeEffectiveTimeZone } from './display-time-zone.js'
import {parseGameCommand} from './game/command.js'
import {openGame} from './game/window.js'
import { HistoryPageTiming, historyTimingEnabled } from './conversation-history-timing.js'
import { presentTimelineBotSender, useTimelineBotPresentations } from './timeline-bot-presentations.js'
import { groupInteractionTrace, groupInteractionTraceKey } from '../group-interaction-diagnostics.js'
import {useGroupTeamMentions} from './use-group-team-mentions.js'
import { sanitizeSelfFeedErrorMessage, selfFeedAuthorityChanged, selfFeedLocalCursor, selfFeedTransientRace } from '../self-feed-cursor.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeConversationMiniAppSidebar } from './ArkmeConversationMiniAppSidebar.js'
import { arkmeConversationCalendarMiniAppPref } from './conversation-calendar-miniapp-config.js'
import { arkmeConversationStatisticsMiniAppPref } from './conversation-statistics-miniapp-config.js'

import { MessageAvatar } from './MessageAvatar.js'
export { MessageAvatar } from './MessageAvatar.js'
import { messageMemberTarget, useMemberInteraction, type MemberActionTarget } from './member-interaction.js'
import { useConversationRecognitionAction } from './ConversationRecognitionControl.js'
import { identityShareUi } from './identity-share-ui.js'
import { Waveform } from '@phosphor-icons/react/dist/icons/Waveform'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { Images } from '@phosphor-icons/react/dist/icons/Images'
import { Article } from '@phosphor-icons/react/dist/icons/Article'
import { ArkmeComposerResourcePicker } from './ArkmeComposerResourcePicker.js'
import { detailExtensionSends, useDetailExtensionSends, publicTimelineExtensionSends, detailExtensionSendTimelineItem, DetailExtensionSendStatus } from './detail-extension-send.js'
import {boundedArkmeBackgroundTransfer,arkmeBackgroundSoundCaptureFailureFeedback} from './record-input-transfer.js'
import {useArkmeRecordInputPolicy} from './use-record-input-policy.js'
import {TeamRepresentationBadge, TeamRepresentationAvatar} from './TeamRepresentationBadge.js'
import type {TeamGroupIdentity,TeamRepresentationSelection} from '../team-group-contract.js'
import { isGroupAiPolishMembershipRequired } from '../group-ai-polish-access.js'
import { ArkmeComposerTargetAttachments } from './ArkmeComposerTargetAttachments.js'
import { ArkmeExtensionParentPreview } from './ArkmeExtensionParentPreview.js'
import { ArkmeDictationButton } from './ArkmeDictationButton.js'
import {forwardTargetStyles} from './forward-target-styles.js'
import {ArkmeForwardTargetDialog} from './ArkmeForwardTargetDialog.js'
import { useWorldPublishHost } from './WorldPublishHost.js'
import { openWorldPublish } from './world-publish-entry.js'
import { registerLocalSnapshotForward, type LocalForwardPreview } from './local-snapshot-forward.js'
import {SharePrivateChat} from './TeamExternalChats.js'
import { ArkmeChatDingTalkHeaderEntry } from './ArkmeDingTalkBoundViews.js'
import { cancelConversationFollow, followConversationBottom, isConversationFollowing, retargetConversationScroll, scrollConversationTo } from './conversation-bottom-follow.js'
import { usePrivateMessageDnd } from './private-message-dnd.js'
import { CopyLinkSnapshotContent } from './CopyLinkSnapshotContent.js'
import { recordingShareTitle } from '../recording-forward-presentation.js'
import { registerConversationWindowContent, readConversationWindowContent, restoreConversationWindowContent, restoreConversationWindowUnreadFallbackGuard, type ConversationWindowBootstrap } from './conversation-window-bootstrap.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import { reconcileSelfPrivacyNetworkEpoch } from './self-privacy-coordinator.js'
import { ArkmeComposerInputStats, useArkmeComposerInputTimePreference } from './ArkmeComposerInputStats.js'
import { OfflineContextMessageLink, useOfflineContextMessageLinks } from './offline-context/OfflineContextMessageLink.js'
import { ArkmeMessageSelectionBar } from './ArkmeMessageSelectionBar.js'
import { conversationMessageMenu, ArkmeMessageActionIcon, ArkmeDesktopExtensionIcon } from './conversation-message-actions.js'
import { useMessageUnderlines } from './ArkmeMessageUnderlines.js'
import { useMessageQuoteNavigation } from './use-message-quote-navigation.js'
import { ArkmeQuotePreview } from './ArkmeQuotePreview.js'
import { useQuoteReplySupport } from './use-quote-reply-support.js'
import type { ArkmeMessageQuote } from '../message-quote.js'
import { arkmeMessageCopyText } from './message-copy-text.js'
import { ArkmeMessageTextSelectionToolbar } from './ArkmeMessageTextSelection.js'
import { OfflineContextConnected, offlineRelinkOptions } from './offline-context/OfflineContextConnected.js'
import { OfflineContextDirectory } from './offline-context/OfflineContextDirectory.js'
import { ConversationHistoryStatus } from './ConversationHistoryStatus.js'
import { ConversationHistoryPreload, observeConversationHistory } from './conversation-history-preload.js'
import { useConversationScrollFrame } from './conversation-scroll-frame.js'
import { ArkmeConversationDate } from './ArkmeConversationDate.js'
import { ChartBar } from '@phosphor-icons/react/dist/icons/ChartBar'
import { ExploreSurface } from './explore/ExploreSurface.js'
import { MessageQuoteThreadsProvider, MessageQuoteThreadTimestamp, MessageWorldPublicationBadge } from './MessageQuoteThreads.js'
import { RecordThoughtContent, RecordThoughtMessageFooter, RecordThoughtsProvider } from './RecordThoughts.js'
import { TimelineRefreshScheduler } from './timeline-refresh-scheduler.js'
import { projectChatRecall, projectCommittedChatMessage, projectCommittedChatWindow, removeUnifiedTimelineItems,
  UnifiedTimelineLiveTail, type ChatRecallNotice } from './unified-timeline-live-tail.js'
import { ConversationReadAckQueue } from './conversation-read-ack-queue.js'
import { WindowedTimelineRows } from './WindowedTimelineRows.js'
import { ConversationViewportPersistence } from './conversation-viewport-persistence.js'
import { ArkmeTimelinePublicNote, WorldStructuredDetailFallback } from './ArkmeTimelinePublicNote.js'
import { ArkmeWorldRecordDetail } from './ArkmeWorldRecordDetail.js'
import { WorldAuthorAvatar, WorldCard } from './ArkmeWorldSurface.js'
import { timelineWorldCardStore } from './timeline-world-card-store.js'
import type { ArkmeWorldFeedItem } from '../types.js'
import { mergeUnifiedTimelineWindow, unifiedTimelineEventRowId, type ArkmeTimelineMemberJoinEvent } from '../unified-chat-timeline.js'
import { MAX_ACTIVE_TIMELINE_EVENTS, MAX_ACTIVE_TIMELINE_TOKENS, recoverLocalOnlyOlderWindow } from './unified-timeline-window.js'
import { arkmeClipboardFiles, arkmeClipboardImageFiles } from './clipboard-files.js'
export { arkmeClipboardFiles, arkmeClipboardImageFiles } from './clipboard-files.js'
import { ArkmeSendTaskStatus } from './ArkmeSendTaskStatus.js'
import { fileSendPolicy, fileSendPolicySnapshot, forgetFileSendAdmissions, rememberFileSendAdmission, resetFileSendPolicy, retryFileSendAdmission, useFileSendAdmissions } from './file-send-admission.js'
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle'
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise'
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash'
import { conversationSendIndex, matchesConversationSend } from './conversation-send-identity.js'
import { ArkmeConversationMessageMergeOwner, conversationMessageRenderKey, conversationMessageSendFailure, conversationMessageDefaultUnread, mergeConversationMessages as mergeItems } from './conversation-message-merge.js'
export { ArkmeConversationMessageMergeOwner as ArkmeConfirmedSendRetentionOwner } from './conversation-message-merge.js'
import { ArkmeComposerTargetPreview } from './ArkmeComposerTargetPreview.js'
import { arkmeConversationMessageLayout, dayKey, timeLabel } from './conversation-message-presentation.js'
import { loadRelatedQuickNotes } from './related-quick-notes-query.js'
import { askDshNotesWithLocalNames } from './ask-dsh-notes.js'
import { useAskDsh } from './use-ask-dsh.js'
import { useProfileRevision } from './profile-change-store.js'
import { AskDshIcon } from './AskDshIcon.js'
import { isSocialSource } from './social-access-store.js'
import { requirePhoneForSocialAction, isSocialBindingRequired } from './social-action-guard.js'
import { confirmPhoneBinding } from './social-access-store.js'
import { conversationWindowRequested, navigateConversationWindow } from './conversation-window.js'
import { ArkmeConversationMiniAppStrip } from './ArkmeConversationMiniAppStrip.js'
import { ArkmeMiniAppSidebarPanel } from './ArkmeMiniAppSidebarPanel.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
  isCommonGroupsShortcutDismissed,
  resolveCommonGroupsMiniAppExtensionId,
  type CommonGroupsMiniAppChangedDetail,
} from './common-groups-miniapp-config.js'
import { watchReactionLayoutCorrection, afterMessageVisible } from './reaction-locate-layout.js'
import { reactionNotifications } from './reaction-notifications.js'
import { ArkmeReactionPreview, ReactionAddIcon, ArkmeReactionSelections } from './ArkmeReactionPreview.js'
import { reactionPreview } from './reaction-preview-store.js'
import { SELF_CONVERSATION_HEADER_COLUMNS } from './conversation-header-layout.js'
import { conversationSending, withConversationSend } from './conversation-window-sync.js'
import { DeepSeekLogoMark } from './ArkmeDshAgentInputMarker.js'
import { createNativeCopyLinkEntry, NATIVE_COPY_LINK_ENTRY, type NativeCopyLinkWindow } from './native-copy-link-entry.js'
import { NATIVE_FORWARD_ENTRY, isNativeForwardCaller, nativeForwardPreview, type NativeForwardDelivery, type NativeForwardWindow, type NativeForwardEntry, type NativeForwardResult } from './native-forward-entry.js'
import { longArticleWindowBridge, openLongArticleWindow } from './long-article-window.js'
import { attachmentPreviewBridge } from './attachment-preview-window.js'
import { openSessionAttachmentPreview } from './ArkmeRichContent.js'
import {ArkmeAttachmentNavigationProvider,isAttachmentNavigationBlock,type ArkmeAttachmentNavigationEntry} from './attachment-preview-navigation.js'
import {retainPartialTimelineMedia} from './timeline-media.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from './locale.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { captureMessageContextMenu } from './message-text-selection.js'
import { ArkmeMessageContextMenu } from './ArkmeMessageContextMenu.js'
import { useComposerPasteFocus } from './composer-paste-focus.js'
import { ArkmeComposerScreenshotButton } from './ArkmeComposerScreenshotButton.js'
import { ArkmeComposerToolButton } from './ArkmeComposerToolButton.js'
import { ArkmeSelfRolePicker } from './ArkmeSelfRolePicker.js'
import { TeamGroupIdentityPicker, type TeamGroupIdentityContextState } from './TeamGroupControls.js'
import { arkmePersonalAvatarRef, arkmeSelfRoleAvatarFallback, arkmeSelfRoleForPresentation } from './self-role-presentation.js'
import { ArkmeComposerPlusIcon } from './ArkmeComposerToolIcon.js'
import { useSelfCalendarNavigation } from './use-self-calendar-navigation.js'
import { ArkmeCalendarNavigationStatus } from './ArkmeCalendarNavigationStatus.js'
import { ArkmeChatCalendar } from './ArkmeChatCalendar.js'
import type { ConversationCalendarInteractionState } from './conversation-calendar.js'
import { arkmeConversationTargetRow, arkmeConversationTargetAnchor } from './conversation-viewport.js'
import { ArkmeForwardSearch } from './ArkmeForwardSearch.js'
import { ArkmeRightPanelHeader } from './ArkmeRightPanelHeader.js'
import { compareTimelineMessages } from './timeline-message-order.js'
import { mergeTimelineSendRows, unifiedTimelineMessageSequence, unifiedTimelineSendOverlay } from './unified-timeline-send-overlay.js'
import { ArkmeLivePhotoBadge } from './ArkmeLivePhotoBadge.js'
import { selfTopicDirectory } from './self-topic-directory-cache.js'
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'
import { ArkmeBotIdentityStyles, ArkmeBotSenderName } from './ArkmeBotIdentity.js'
import { ArkmePinnedCorner } from './ArkmePinnedCorner.js'
import { ArkmeMembershipBadge } from './ArkmeMembershipBadge.js'
import { useForwardTargetDirectory } from './forward-target-directory.js'
import { ArkmeForwardSuccessBanner } from './ArkmeForwardSuccessBanner.js'
import { UnifiedForwardDialog } from './UnifiedForwardDialog.js'
import { SourceForwardAttempt } from './source-forward-attempt.js'
import { ArkmeRecordDeletionDialog } from './ArkmeRecordDeletionDialog.js'
import { recordMutationFeedback, topicMutationBelongs } from './record-mutation-feedback.js'
import { submitRecordMutation } from './record-mutation-submit.js'
import { RecordMutationReceipt } from './RecordMutationReceipt.js'
import { captureMessageDeletion, emphasizeMessageTopic, type MessageDeletionMotion } from './message-deletion-feedback.js'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { CalendarBlank } from '@phosphor-icons/react/dist/icons/CalendarBlank'
import { Archive } from '@phosphor-icons/react/dist/icons/Archive'
import { useArchiveState } from './ArkmeArchive.js'
import { ArkmeArchivedTopicRecordsDrawer } from './ArkmeArchivedRecords.js'
import { recordArchiveErrorMessage, recordArchiveStore } from './record-archive-store.js'
import { messageSelectionStyles, ArkmeMessageSelectionControl, ArkmeSelectActionIcon } from './message-selection-presentation.js'
import { RegionMarquee } from './selection/RegionMarquee.js'
import { arkmeDetailExtensionComposerStyles } from './detail-extension-composer-style.js'
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText'
import { ArkmeRecordTopicAssignmentDialog } from './ArkmeRecordTopicAssignmentDialog.js'
import { retainNewerArkmeChatPolicy } from '../chat-policy-projection.js'
import { arkmeMarkdownPlainText, arkmeMarkdownTextRanges } from '../markdown.js'
import { arkmeCallRecordBubbleStyle } from './ArkmeCallRecordContent.js'
import { arkmeSourceAllowsUserWrite, isArkmeDSHInputTopic, arkmeTopicDisplayName } from '../topic-policy.js'
import { ArkmeTopicReadOnlyNotice } from './ArkmeTopicReadOnlyNotice.js'
import { ArkmeDetailConversationBadge, ArkmeTopicSourceIcon } from './ArkmeDetailSourceBadgeVisuals.js'
import { UserPlus } from '@phosphor-icons/react/dist/csr/UserPlus'
import { PrivateGroupCreateDialog } from './PrivateGroupCreateDialog.js'
import { copyIdentityShareLink } from './IdentityCopyLinkButton.js'
import { arkmeTopicPathNames } from './source-tree.js'
import { ArkmeReadTimeoutError, withArkmeReadDeadline } from './read-deadline.js'
import { ArkmeRequestQueueOverflowError } from '../request-coordinator.js'

const MAX_UNCERTAIN_SEND_SNAPSHOTS = 16

interface UncertainSendSnapshot {
  readonly accountKey: string
  readonly sourceKey: string
  readonly draftKey: string
  readonly recordUid: string
  readonly relationUid?: string
  readonly draft: ArkmeComposerDraftSnapshot
  readonly inputCapture: ArkmeRecordInputCaptureResult
  readonly role?: ArkmeSelfRole
  readonly teamIdentity?: TeamGroupIdentity
  readonly speakAsPersonal?: boolean
}

function teamSelectionMatches(
  left: TeamRepresentationSelection | undefined,
  right: TeamRepresentationSelection | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  // teamRef is freshly sealed with a random IV on every context refresh; match stable identity fields only.
  return left.membershipKind === right.membershipKind
    && left.membershipRevision === right.membershipRevision
    && left.groupJoinAt === right.groupJoinAt
    && left.groupMembershipUid === right.groupMembershipUid
    && left.groupMembershipRevision === right.groupMembershipRevision
}

function stableTeamRepresentationFingerprint(
  selection: TeamRepresentationSelection | undefined,
  teamIdentity?: TeamGroupIdentity,
) {
  if (selection === undefined) return null
  return {
    teamKey: teamIdentity?.team.key ?? null,
    teamJotmoId: teamIdentity?.team.jotmoId ?? null,
    membershipKind: selection.membershipKind,
    membershipRevision: selection.membershipRevision,
    groupJoinAt: selection.groupJoinAt,
    groupMembershipUid: selection.groupMembershipUid ?? null,
    groupMembershipRevision: selection.groupMembershipRevision ?? null,
  }
}

function teamIdentityMatches(
  left: TeamGroupIdentity | undefined,
  right: TeamGroupIdentity | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return left.team.key === right.team.key
    && left.team.jotmoId === right.team.jotmoId
    && teamSelectionMatches(left.selection, right.selection)
}

function hasComposerDraftContent(draft: ArkmeComposerDraftSnapshot): boolean {
  return draft.text !== ''
    || draft.attachments.length > 0
    || draft.extensionTarget !== undefined
    || draft.markdown !== undefined
}

function isArkmeQueueOverflowError(error: unknown): boolean {
  return error instanceof ArkmeRequestQueueOverflowError
    || (error instanceof Error && error.name === 'ArkmeRequestQueueOverflowError')
}

function createTimeoutBudget(ms: number): { signal: AbortSignal; reason: ArkmeReadTimeoutError; cleanup: () => void } {
  const controller = new AbortController()
  const reason = new ArkmeReadTimeoutError()
  const timer = setTimeout(() => { controller.abort(reason) }, Math.max(0, ms))
  return { signal: controller.signal, reason, cleanup: () => clearTimeout(timer) }
}
import { ArkmeCallDetailDrawer } from './ArkmeCallDetailDrawer.js'
import {
  Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type ReactNode, type SetStateAction,
} from 'react'
import { createPortal } from 'react-dom'
import {
  IconCheckOutlineMedium, IconLoadingOutlineMedium, IconWarningOutlineMedium, IconPaperclipOutlineMedium, IconEditOutlineMedium, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { invalidateDirectMessageAdmission, requireDirectMessageSendAllowed, useDirectMessageAdmission } from './direct-message-admission.js'
import {
  ConversationActionsMenu, conversationExportActionItem, privateChatActionItems, usePrivateChatActions,
} from './PrivateChatActions.js'
import qrcode from 'qrcode-generator'
import { ArkmeRichText } from './ArkmeRichText.js'
import { ArkmeArticlePicker } from './ArkmeArticlePicker.js'
import { composerArticleKey, composerArticleStore, useComposerArticle } from './composer-article-store.js'
import { arkmeEmojiPlainText } from './arkme-emoji.js'
import type {
  ArkmeGroupNotificationResult, ArkmeAuthSnapshot, ArkmeGroupAiPolishNotice, ArkmeGroupAiPolishSnapshot, ArkmeSourceReadResult,
  ArkmeRelatedRecordingItem, ArkmeRelatedRecordingMonthBucket, ArkmeRelatedRecordingPage,
  ArkmeRelatedRecordingPageState, ArkmeSourceItem, ArkmeSourceSendResult, ArkmeTimelineAroundPage, ArkmeTimelineCursor, ArkmeTimelineItem, ArkmeTimelineMentionTarget, ArkmeTimelinePage, ArkmeMessageSnapshotDetail,
  ArkmeInterwovenBootstrap, ArkmeInterwovenDetail, ArkmeInterwovenMention, ArkmePluginResponse,
  ArkmeRelatedQuickNoteDetail, ArkmeRelatedQuickNoteItem, ArkmeRelatedQuickNoteList,
  ArkmeMessageCopyLinkExtendResult, ArkmeMessageCopyLinkExtensionItem, ArkmeMessageCopyLinkResolveResult, ArkmeMessageCopyLinkResult, ArkmeMessageCopyLinkSnapshotItem,
  ArkmeUploadedAsset, ArkmeSourceList, ArkmeSourceMessageExtendResult, ArkmeTimelineExtensionParent, ArkmeUserProfile, ArkmeUserProfileSnapshot,
  ArkmeConversationMemberItem, ArkmeConversationMemberRecordMode,
  ArkmeConversationMemberJoinEvent, ArkmeConversationMemberJoinPerson, ArkmeOpenPrivateChatResult,
  ArkmeHumanMentionInput,
  ArkmeTopicHierarchyMoveResult,
  ArkmeTopicDissolveTask,
  ArkmeBotSummary,
  ArkmeSharedRecordingPreview,
  ArkmeBackgroundSoundPreference, ArkmeBackgroundSoundEligibilityReason, ArkmeProviderCapabilities,
  ArkmeRecordTagItem, ArkmeRecordTagList,
  ArkmeCalendarRecordItem, ArkmeGroupAvatarFallback, ArkmeSelfRole,
} from '../types.js'
import {
  arkmeHashTagMatches, arkmeHashTagTrigger, arkmeMergeHashTagSuggestions,
  arkmeReconcileHashTagSuggestionSnapshots, type ArkmeHashTagTrigger,
} from '../hashtag.js'
import { callArkme, ArkmeClientError } from './api.js'
import type { ArkmeMemberEvent } from '../types.js'
import { useMemberEventTimeline } from './use-member-event-timeline.js'
import { ArkmeMemberEventProfileDialog } from './ArkmeMemberEventProfile.js'
import { createArkmeSdk } from '../sdk/index.js'
import type { ArkmeContentBlock } from '../types.js'
import type { ArkmeFileSendTask } from '../file-transfer-contract.js'
import type {
  ArkmeRecordReeditAttachmentView,
  ArkmeRecordReeditSubmissionView,
  ArkmeRecordReeditEditorSnapshot,
  ArkmeRecordReeditCapture,
} from '../record-reedit-contract.js'
import { projectRecordReedit, recordReeditProjectionSettled, useRecordReeditSubmissions } from './record-reedit-submissions.js'
import { hydrateRecordReeditEditor, useRecordReeditEditors, type ArkmeRecordReeditComposerState } from './record-reedit-editors.js'
import { recordReeditBackground, RecordReeditAcceptanceUnknown } from './record-reedit-background.js'
import { conversationEntryTracingEnabled, conversationViewportAroundCursor, raceInitialConversationCache, readConversationAdjacentPage, readConversationTimelineEntry, readConversationTimelineWindow, readInitialConversationCache, isAuthoritativeUnreadCoverageWindow, isTimelineTransportFailure, invalidatesTimelineAccess, maxContiguousUnreadSequence, traceConversationEntry, type InitialCacheRaceHandle } from './conversation-timeline-refresh.js'
import { useScrollBottomVisibility } from './use-scroll-bottom-visibility.js'
import { ArkmeConversationBottomControl } from './ArkmeConversationBottomControl.js'
import { projectArkmeChatAttentionFromMuted } from '../chat-attention.js'
import { matchesFileSendTask, bindSentFileTaskLocals, composerAttachmentBlock, fileTaskShowsInlineStatus, fileTaskTimelineItem, localFileBlock, useArkmeFileSendTasks } from './file-send-tasks.js'
import { isArkmeRequestAbort, isArkmeTransientReadFailure, retryArkmeRead } from './read-retry.js'
import { arkmeVisibleReadIntentAllowed, subscribeArkmeReadIntentAvailability } from './read-intent-visibility.js'
import { useVisibleMessageRead, visibleMessageReadSequence } from './visible-message-read.js'
import { buildConversationUnreadCoverage, findConversationFirstUnread, findCachedConversationFirstUnread, isIncomingForRead } from './conversation-unread.js'
import { verifyPhoneCaptcha } from './geetest.js'
import { ArkmeDirectorySourceAvatar, ArkmeUserAvatar } from './ArkmeAvatar.js'
import {
  ARKME_CONVERSATION_HEADER_ACTIONS_STYLE,
  ArkmeConversationHeaderIconButton,
  ArkmeGroupChatControls,
} from './ArkmeGroupChatControls.js'
import {
  ArkmeGroupMemberRemoveDialog, ArkmeLoadedBotRecordsPanel, ArkmeMemberActionMenu, ArkmeMemberProfileCard, ArkmeMemberRecordsPanel,
  arkmeMemberConversationAction,
  type ArkmeMemberMenuPosition,
} from './ArkmeChatMemberActions.js'
import { ArkmeLogin, type ArkmeLoginMode } from './ArkmeLogin.js'
import { ArkmeMuteIcon } from './ArkmeMuteIcon.js'
import { ArkmeMessageAuditStatus, ArkmeMessageReadReceiptLine } from './ArkmeMessageReadReceipt.js'
import { ArkmeMessagePreparingIndicator } from './ArkmeMessagePreparingIndicator.js'
import { useMessagePreparing } from './use-message-preparing.js'
import {
  ArkmeMessageWithdrawalDialog, arkmeCanWithdrawTimelineMessage,
} from './ArkmeMessageWithdrawalDialog.js'
import { ArkmeArkoSurface } from './ArkmeArkoSurface.js'
import { ArkmeArkoThreadPane } from './ArkmeArkoThreadPane.js'
import { ArkmePrivateCallMenu } from './ArkmePrivateCallMenu.js'
import { ArkmeLongArticleDialog } from './ArkmeLongArticleDialog.js'
import { ArkmeRecordingSurface } from './ArkmeRecordingSurface.js'
import { ArkmeArrangementSurface } from './ArkmeArrangementSurface.js'
import { ArkmeRecognizedSpeakersSurface } from './ArkmeRecognizedSpeakersSurface.js'
import { ArkmeDirectRecordingStatus, useDirectRecordingOwner } from './recordings/ArkmeDirectRecording.js'
import { ArkmeSelfCalendarPopover } from './ArkmeCalendarSurface.js'
import { ArkmeRecordingImportDialog, recordingImportFeedbackEqual, type ArkmeRecordingImportDialogHandle, type RecordingImportFeedback } from './recordings/ArkmeRecordingImportDialog.js'
import { ArkmeRetainedCallPage } from './ArkmeRetainedCallPage.js'
import { ArkmeWorldSurface } from './ArkmeWorldSurface.js'
import { ArkmeComposerCard } from './ArkmeComposerCard.js'
import { canPublishSelfNote } from '../world-publish-source.js'
import { Globe } from '@phosphor-icons/react/dist/icons/Globe'
import { TeamWorldSurface } from './TeamWorldSurface.js'
import {
  ArkmeMediaPreview, ArkmeMessageContent, arkmeContentMediaUrl, arkmeRelatedRecordingItemFromSharedRecording,
  arkmeRelatedRecordingItemFromSharedRecordingPreview,
} from './ArkmeRichContent.js'
import { attachmentPreparationHint, prepareComposerAttachments } from './attachment-preparation.js'
import { ArkmeAttachmentStrip, ArkmeFilePreparingIndicator } from './ArkmeAttachmentStrip.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { ArkmeRichComposerInput, type ArkmeRichComposerHandle } from './ArkmeRichComposerInput.js'
import type { ArkmeComposerSelectionRequest } from './composer-selection-request.js'
import { useResizableComposer } from './use-resizable-composer.js'
import { ArkmeWideConversation } from './ArkmeWideConversation.js'
import { useConversationResizeAnchor } from './conversation-resize-anchor.js'
import { useResizableNoteDetail } from './use-resizable-note-detail.js'
import { ArkmeEmojiPicker } from './ArkmeEmojiPicker.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { ArkmeStickerKeywordSuggestBar } from './ArkmeStickerKeywordSuggestBar.js'
import { ArkmeStickerMarketModal } from './ArkmeStickerMarketModal.js'
import { ArkmeStickerWorkshopSheet } from './ArkmeStickerWorkshopSheet.js'
import { arkmeStickerPackStore, useArkmeStickerPackStore } from './sticker-pack-store.js'
import { normalizeSubscribedStickerPacks, type StickerKeywordSuggestion } from './sticker-keyword-suggest.js'
import type {
  StickerPackDetailResponse,
  StickerPackItem,
  StickerPackSubscriptionItem,
  StickerPackSubscriptionsListResponse,
} from '../sticker-pack-contract.js'
import type { ArkmeEmoji } from './arkme-emoji.js'
import { ArkmeSearchSurface } from './ArkmeSearchSurface.js'
import { ConversationAnalysis } from './statistics/ConversationAnalysis.js'
import { ArkmeConversationSearch } from './ArkmeConversationSearch.js'
import { ArkmeLocationDialog } from './ArkmeLocationDialog.js'
import { MapPin } from '@phosphor-icons/react/dist/icons/MapPin'
import { prepareRecordSelectedTextReplace } from './record-selected-text-replace.js'
import { ArkmeContactAddSurface } from './ArkmeContactAddSurface.js'
import { ArkmeBotConversationSurface } from './ArkmeBotConversationSurface.js'
import { ArkmeBotAvatarActionMenu, ArkmeBotAvatarProfileCard, ArkmeBotRemoveDialog, arkmeInvalidateBotAvatarResolution,
  type ArkmeBotAvatarIdentity } from './ArkmeBotAvatarActions.js'
import { arkmeGroupBotsChanged } from './use-group-bots.js'
import { arkmeLoadedBotRecords } from './bot-records.js'
import type { ArkmeGroupBotItem } from '../tools/ports/bots.js'
import { ARKME_DEFAULT_SHARE_WEBSITE } from '../types.js'
import { ArkmeUnifiedMarketPage } from './ArkmeUnifiedMarketPage.js'
import {
  ArkmeSourceBreadcrumb,
} from './ArkmeSourceBreadcrumb.js'
import { SELF_TOPIC_MENU_OPEN } from './self-topic-menu-bridge.js'
import { useSendToSelfTour } from './ArkmeSendToSelfTour.js'
import {
  ArkmeTopicDirectoryPopover, type ArkmeSelfSourcesResolution, type ArkmeTopicCreateOpener,
} from './ArkmeTopicDirectoryPopover.js'
import {subscribeTeamWorkspaceChanges} from './team-messaging-events.js'
import {applyTeamGroupReadAck, markTeamGroupReadOptimistic, refreshTeamFolders} from './team-conversation-directory.js'
import {getTeamGroupReadVersion, projectDelegatedSourceRead, shouldAdvanceConversationRead, subscribeTeamGroupReadState, teamGroupCanonicalKey, teamGroupScopeKeyForSource} from './team-group-read-sync.js'
import { arkmeTheme } from './arkme-theme.js'
import { ArkmeProductNavigation } from './ArkmeProductNavigation.js'
import {
  arkmeConversationExportFileName, arkmeConversationExportMarkdown,
  collectArkmeConversationExportItems, collectArkmeConversationExportTopics,
  downloadArkmeConversationMarkdown,
} from './conversation-export.js'
import { ArkmeVoiceprintSurface } from './ArkmeVoiceprintSurface.js'
import { ArkmeWechatImportSurface } from './ArkmeWechatImportSurface.js'
import { ArkmeNotificationCenter } from './ArkmeNotificationCenter.js'
import { ArkmeNavigation, type ArkmeNavigationProps } from './ArkmeVirtualWorkspace.js'
import { arkmeAuthStore } from './auth-store.js'
import { betaCommunityWelcomeStore, welcomeDraft, welcomeMatchesSource } from './beta-community-welcome.js'
import { ArkmeBetaCommunityWelcome } from './ArkmeBetaCommunityWelcome.js'
import { arkmeConversationMembers } from './conversation-members-store.js'
import { arkmeGroupMemberPresence, useGroupPresenceDemand } from './group-member-presence-store.js'
import { ArkmeGroupMemberPresenceDot } from './ArkmePresenceDot.js'
import { useConversationMembers } from './use-conversation-members.js'
import { usePersonalNoteDetail } from './use-personal-note-detail.js'
import { useRelatedRecordingSharing } from './use-related-recording-sharing.js'
import { arkmeMessageReadReceipts } from './message-read-receipt-store.js'
import {
  arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation,
  type ArkmeChatDirectorySnapshot,
  type ArkmeChatTimelineSourceDeltaSnapshot,
  type ArkmeInterwovenSourceInvalidationSnapshot,
} from './chat-directory-store.js'
import {
  ArkmeConversationMemoryCache,
  arkmeConversationTimelineDeltaItems,
  ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS,
  arkmeConversationTimelineSequenceRange,
  arkmeConversationTimelineContentEqual,
  arkmeShouldRefreshChatTimeline,
  arkmeShouldRefreshRecordTimeline,
  type ArkmeConversationTimelineSnapshot,
  type ArkmeConversationTimelineSequenceRange,
} from './conversation-memory-cache.js'
import {
  arkmeConversationViewport, arkmeConversationAnchorOffset, arkmeConversationVisibleRowAnchors, arkmeConversationReadingDate, arkmeConversationTargetScrollTop, useConversationViewport,
  type ArkmeConversationViewportRestore,
} from './conversation-viewport.js'
import {
  ConversationTimelineWatermarkTracker,
  locateLocalSliceAroundAnchor,
  planWindowInvalidRecovery,
  resolveLocalSliceCommitViewport,
  resolveRebuiltViewport,
  unifiedWindowContainsAnchor,
  unifiedWindowSourceAuthoritative,
  type ScheduledTimelineRefreshReason,
} from './conversation-timeline-coordinator.js'
import {
  insertArkmeComposerMentionToken, reconcileArkmeComposerMentions, arkmeComposerAtomicDeletion,
  arkmeComposerCanSend,
  arkmeComposerDraftStore,
  arkmeAttachmentId, arkmeAttachmentsPending,
  arkmeSourceComposerDraftKey,
  releaseArkmeComposerDraft,
  serializeArkmeComposerDraft,
  type ArkmeComposerAttachment,
  type ArkmeComposerDraftSnapshot,
  type ArkmeComposerEmoji,
  type ArkmeComposerMention,
} from './composer-draft-store.js'
import { arkmeConversationComposerLayout } from './conversation-composer-presentation.js'
import { ArkmeConversationArrangements } from './ArkmeConversationArrangements.js'
import { ArkmeComposerInfoRow } from './ArkmeComposerInfoRow.js'
import { focusArkmeComposerFromClick, restoreArkmeComposerFocus } from './composer-focus.js'
import { arkmeDesktopNotifications } from './desktop-notification-runtime.js'
import {
  arkmeNotificationActivation,
  type ArkmeNotificationActivationSnapshot,
  type ArkmeNotificationActivationStore,
} from './notification-activation-store.js'
import { arkmeSourceIdentityKey, type ArkmeSourceIdentityFacts } from './source-identity.js'
import {
  arkmeComposerGroupMemberCount, arkmeComposerPlaceholderText,
  type ArkmeComposerPlaceholderTarget,
} from './composer-placeholder.js'
import {
  arkmeComposerMentionTrigger,
  arkmeGroupMentionCandidates,
  arkmeMemberForMention,
  arkmePrivateMentionCandidates,
  arkmeReservedAsenMentionCandidate,
  type ArkmeComposerMentionTrigger,
  type ArkmeMentionCandidate,
} from './mention-candidates.js'
export {
  arkmeComposerMentionTrigger,
  arkmeGroupMentionCandidates,
  arkmeMemberForMention,
  arkmeMemberForMentionTarget,
  arkmeMemberForVisibleMention,
  arkmeMentionCandidateMatches,
  arkmeMentionCandidateKey,
  arkmeMentionCandidatePrimaryText,
  arkmePrivateMentionCandidates,
} from './mention-candidates.js'
export type { ArkmeComposerMentionTrigger, ArkmeMentionCandidate } from './mention-candidates.js'
import { ArkmeComposerSendButton } from './ArkmeComposerSendButton.js'
import { ArkmeInterwovenReadProvider } from './ArkmeInterwovenReadReceipt.js'
import { ArkmeMentionSuggestions } from './ArkmeMentionSuggestions.js'
import { useMentionSuggestions } from './use-mention-suggestions.js'
import { useMentionBots } from './use-mention-bots.js'
import {
  ArkmeInterwovenDetailAside, ArkmeInterwovenMentionCard,
  mergeConversationRows, projectInterwovenWindow, ArkmeInterwovenPrelude, resolveInterwovenGroupTarget,
  type ArkmeConversationRow, type ArkmeInterwovenDetailViewState,
} from './interwoven-moments.js'
import { ARKME_CONVERSATION_HEADER_HEIGHT } from './arkme-layout.js'
import {
  relatedDrawerBackTarget,
  type ArkmeRelatedDrawerView,
  type ArkmeRelatedQuickNoteDetailState,
  type ArkmeRelatedQuickNotesLoadState,
} from './ArkmeRelatedQuickNotes.js'
import { conversationTargetIdentity, arkmeUi } from './ui-controller.js'
import { useConversationDraftPresence } from './conversation-draft-presence.js'
import { arkmeConfiguredLoginMode, arkmeWechatRequestStartedAfterAuthStatus } from './arkme-auth-flow.js'
import { usePasswordLogin } from './use-password-login.js'
import {
  isCurrentRelatedRecordingRequest, mergeRelatedRecordingItems, RelatedRecordingDetail,
  RelatedRecordingsPanel, shouldShowPrivateChatActions,
} from './related-recordings.js'
import { isArkmeChatDirectorySource, isArkmeSelfWorkspaceSource } from './source-list.js'
import { ArkmeOfficialAuthorGuide, isArkmeOfficialAuthor } from './ArkmeOfficialAuthorGuide.js'
import { ArkmeTopicTagBadge } from './ArkmeTopicTagBadge.js'
import { arkmeLoginErrorMessage, arkmeStoredLoginErrorMessage } from './arkme-login-errors.js'
import {
  defaultArkmeLoginTranslate, type ArkmeLoginTranslate,
} from './arkme-login-locales.js'

import { ArkmeConversationDetailDismiss } from './ArkmeDetailShell.js'
import { ArkmeTimelineDetailDrawer, ForwardRecordsDetail, arkmeTimelineDetailSenderText } from './ArkmeNoteDetails.js'
import { usePersonalExtensionParents } from './use-personal-extension-parents.js'
import { ArkmeMessageSnapshotDialog, arkmeCanOpenMessageSnapshot } from './ArkmeMessageSnapshotDialog.js'
import {
  ArkmeMessageSnapshotRefreshController,
  applyArkmeMessageSnapshotDetail,
  applyArkmeMessageSnapshotError,
  arkmeMessageSnapshotLiveSignal,
  arkmeSnapshotHasUnresolvedBackground,
  beginArkmeMessageSnapshotLoad,
  type ArkmeMessageSnapshotDialogState,
} from './message-snapshot-live-refresh.js'
import { ArkmeMessageReportDialog, arkmeCanReportTimelineMessage } from './ArkmeMessageReportDialog.js'
import {
  arkmeSourceSupportsLocationCapture,
  type ArkmeRecordLocationForSendResult,
} from './record-capture-location.js'
import { ArkmeBackgroundSoundWaveform } from './ArkmeBackgroundSoundWaveform.js'
import {
  ArkmeRecordInputCaptureOwner,
  applyArkmeBackgroundSoundOwnerSnapshot,
  arkmeBackgroundSoundCaptureEnabled,
  arkmeBackgroundSoundServerPreferenceRuntime,
  arkmeMicrophoneCapturePermissionState,
  arkmeMicrophonePermissionState,
  arkmeSourceSupportsRecordInputCapture,
  requestArkmeBackgroundSoundPermission,
  subscribeArkmeBackgroundSoundCapturePreference,
  type ArkmeBackgroundSoundRecorder,
  type ArkmeRecordInputCaptureResult,
} from './record-input-capture.js'
export { ArkmeTimelineDetailDrawer, arkmeTimelineDetailSenderText } from './ArkmeNoteDetails.js'

const ARKME_RECORD_REEDIT_AUTOSAVE_MILLIS = 10_000
const ARKME_RECORD_REEDIT_HIGHLIGHT_MILLIS = 3_000

export {arkmeBackgroundSoundCaptureFailureFeedback} from './record-input-transfer.js'


export interface ArkmeSurfaceProps {
  t?: ArkmeLoginTranslate
  floating?: boolean
  productNavigation?: boolean
  conversationBootstrap?: ConversationWindowBootstrap | undefined
  initialAuth?: ArkmeAuthSnapshot | undefined
  currentSessionId?: string | undefined
  renderSlot?: ArkmeNavigationProps['renderSlot']
  productChrome?: boolean
  directoryLead?: ReactNode
  onCreateTask?: () => void
  onActivateSurface?: () => void
  ownsQrLogin?: boolean
  /** Whether the visible surface owns foreground requests, timers and polling. */
  active?: boolean
}

export type ArkmeAuthView = 'login' | 'content'

const EMPTY_SELF_SOURCES: readonly ArkmeSourceItem[] = []

const EMPTY_CHAT_DIRECTORY_SNAPSHOT: ArkmeChatDirectorySnapshot = {
  revision: 0,
  sources: [],
  baselineReady: false,
  isRefreshing: false,
}
const EMPTY_CHAT_DELTA_SNAPSHOT: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0, items: [], removedItemKeys: [], invalidationRevision: 0, windowMutationRevision: 0,
}
const EMPTY_INTERWOVEN_INVALIDATION: ArkmeInterwovenSourceInvalidationSnapshot = Object.freeze({ revision: 0, windowMutationRevision: 0 })
const NOOP_SUBSCRIBE = (): (() => void) => () => undefined
const INACTIVE_RECORD_INPUT_RECORDER: ArkmeBackgroundSoundRecorder = Object.freeze({
  async start() {},
  async stop() { return undefined },
  async cancel() {},
  async dispose() {},
  subscribeAmplitude() { return () => undefined },
})
export function arkmeShouldDismissAnchoredMenu(
  target: Node | null,
  menu: Pick<Node, 'contains'> | null,
  trigger: Pick<Node, 'contains'> | null,
): boolean {
  return target !== null && menu?.contains(target) !== true && trigger?.contains(target) !== true
}

export function arkmeShouldToggleMessageSelectFromRowClick(target: EventTarget | null): boolean {
  return !(typeof Element !== 'undefined' && target instanceof Element && target.closest('[data-arkme-select-check]') !== null)
}

function AgentAssistantIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="2 1.4 12 12"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-arkme-agent-source-icon="assistant"
    >
      <path d="M3.25 6.72C3.25 5.67 3.67 4.78 4.38 4.18L4.25 2.7C4.22 2.4 4.57 2.22 4.82 2.42L6.2 3.5C6.76 3.33 7.37 3.24 8 3.24C8.63 3.24 9.24 3.33 9.8 3.5L11.18 2.42C11.43 2.22 11.78 2.4 11.75 2.7L11.62 4.18C12.33 4.78 12.75 5.67 12.75 6.72V8.78C12.75 11.11 10.63 12.76 8 12.76C5.37 12.76 3.25 11.11 3.25 8.78V6.72Z" fill="#FFFDF4" stroke="#252525" strokeWidth="0.7" strokeLinejoin="round" />
      <path d="M4.38 4.18L4.25 2.7C4.22 2.4 4.57 2.22 4.82 2.42L6.2 3.5C6.55 3.4 6.93 3.32 7.32 3.28C7.26 4.12 7.28 4.79 7.16 5.42C7.04 6.1 6.84 6.65 6.68 7.18C6.5 7.78 6.13 8.19 5.57 8.35C4.75 8.58 3.9 8.23 3.26 7.67V6.72C3.26 5.67 3.67 4.78 4.38 4.18Z" fill="#252525" />
      <path d="M8.68 3.28C9.07 3.32 9.45 3.4 9.8 3.5L11.18 2.42C11.43 2.22 11.78 2.4 11.75 2.7L11.62 4.18C12.33 4.78 12.74 5.67 12.74 6.72V7.84C12.12 8.38 11.29 8.63 10.51 8.34C9.9 8.11 9.5 7.66 9.34 7.08C9.19 6.54 8.97 5.99 8.84 5.34C8.72 4.72 8.74 4.08 8.68 3.28Z" fill="#252525" />
      <ellipse cx="5.92" cy="6.76" rx="0.66" ry="0.72" fill="#FFFDF4" />
      <ellipse cx="10.08" cy="6.76" rx="0.66" ry="0.72" fill="#FFFDF4" />
      <ellipse cx="5.98" cy="6.7" rx="0.32" ry="0.43" fill="#252525" />
      <ellipse cx="10.14" cy="6.7" rx="0.32" ry="0.43" fill="#252525" />
      <circle cx="5.86" cy="6.46" r="0.14" fill="#FFFDF4" />
      <circle cx="10.02" cy="6.46" r="0.14" fill="#FFFDF4" />
      <path d="M7.58 8.24C7.8 8.09 8.2 8.09 8.42 8.24C8.54 8.32 8.51 8.49 8.38 8.56L8 8.75L7.62 8.56C7.49 8.49 7.46 8.32 7.58 8.24Z" fill="#EFA7A2" />
      <path d="M8 8.76V8.92M8 8.92C7.83 9.1 7.55 9.08 7.34 8.9M8 8.92C8.17 9.1 8.45 9.08 8.66 8.9" stroke="#252525" strokeWidth="0.44" strokeLinecap="round" />
    </svg>
  )
}

const colors = {
  panel: arkmeTheme.base,
  text: arkmeTheme.text,
  secondary: arkmeTheme.secondary,
  border: arkmeTheme.border,
  danger: arkmeTheme.danger,
}

const MESSAGE_ACTION_REQUEST_TIMEOUT_MS = 12_000
const MESSAGE_FORWARD_REQUEST_TIMEOUT_MS = 30_000
const MESSAGE_ACTION_NOTICE_MS = 1_800
const FORWARD_TARGET_LIMIT = 80
const MAX_FORWARD_TARGET_SELECTION = 5


const styles: Record<string, CSSProperties> = {
  surface: {
    position: 'relative', overflow: 'hidden', width: '100%', height: '100%', minWidth: 0,
    display: 'flex', background: '#ffffff', color: colors.text,
  },
  compactSurface: { flexDirection: 'column' },
  floatingSurface: { background: '#ffffff' },
  directoryPane: {
    width: 300, minWidth: 300, height: '100%', minHeight: 0, flex: 'none', overflow: 'hidden',
    borderRight: `1px solid ${colors.border}`, background: '#ffffff', boxSizing: 'border-box',
  },
  compactDirectoryPane: {
    width: '100%', minWidth: 0, height: 'min(292px, 36vh)', flex: 'none',
    borderRight: 0, borderBottom: `1px solid ${colors.border}`,
  },
  panel: { flex: 1, width: '100%', height: '100%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' },
  conversationExportProgress: {
    position: 'absolute', zIndex: 72, top: 76, right: 16, maxWidth: 'calc(100% - 32px)', minHeight: 36,
    boxSizing: 'border-box', padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8,
    border: '1px solid var(--dsw-alias-border-l1, rgba(31, 35, 41, 0.12))', borderRadius: 12,
    background: arkmeTheme.menu, color: arkmeTheme.text,
    boxShadow: '0 8px 24px rgba(31, 35, 41, 0.12)', pointerEvents: 'none',
    fontSize: 13, lineHeight: '18px',
  },
  conversationExportProgressName: {
    minWidth: 0, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600,
  },
  conversationExportProgressCount: {
    flex: 'none', color: 'var(--dsw-alias-label-secondary, #646a73)', fontVariantNumeric: 'tabular-nums',
  },
  contactBackdrop: {
    position: 'fixed', inset: 0, zIndex: 1000, padding: 16, boxSizing: 'border-box',
    display: 'grid', placeItems: 'center',
    background: 'var(--dsw-alias-bg-mask-1, rgba(19, 22, 26, 0.34))',
    backdropFilter: 'var(--dsw-mask-blur, blur(2px))', WebkitBackdropFilter: 'var(--dsw-mask-blur, blur(2px))',
  },
  contactDialog: {
    width: 'min(620px, 100%)', height: 'min(620px, calc(100% - 4px))', minHeight: 0,
    display: 'flex', flexDirection: 'column', overflow: 'hidden', border: `1px solid ${colors.border}`,
    borderRadius: 14, background: arkmeTheme.base, boxShadow: '0 22px 64px rgba(20, 23, 31, .22)',
  },
  contactDialogHeader: {
    height: 58, minHeight: 58, padding: '0 16px 0 20px', boxSizing: 'border-box', display: 'flex',
    alignItems: 'center', borderBottom: `1px solid ${colors.border}`, background: arkmeTheme.base,
  },
  contactDialogTitle: { flex: 1, minWidth: 0, margin: 0, color: colors.text, fontSize: 18, lineHeight: '24px', fontWeight: 600 },
  contactDialogClose: {
    width: 32, height: 32, padding: 0, border: 0, borderRadius: 8, background: 'transparent',
    color: colors.secondary, cursor: 'pointer', fontSize: 25, lineHeight: 1,
  },
  contactDialogBody: { flex: 1, minHeight: 0, overflow: 'hidden' },
  header: arkmeConversationMessageLayout.header,
  titleGroup: arkmeConversationMessageLayout.titleGroup,
  headerAvatar: { flex: 'none', display: 'grid', placeItems: 'center', marginRight: 6 },
  titleBlock: arkmeConversationMessageLayout.titleBlock,
  titleLine: arkmeConversationMessageLayout.titleLine,
  title: arkmeConversationMessageLayout.title,
  headerSubtitle: arkmeConversationMessageLayout.headerSubtitle,
  titleMuteIcon: { width: 16, height: 16, flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: colors.secondary },

  messageActionToast: {
    position: 'absolute', left: '50%', bottom: 132, zIndex: 95, transform: 'translateX(-50%)',
    maxWidth: 'calc(100% - 48px)', padding: '8px 12px', borderRadius: 6, background: 'rgba(25,27,35,.94)',
    color: '#fff', boxShadow: '0 8px 24px rgba(20,23,31,.18)', fontSize: 12, lineHeight: '18px',
    textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none',
  },
  body: { flex: 1, minHeight: 0, overflowX: 'hidden', overflowY: 'auto', padding: '22px 22px 12px', background: arkmeTheme.base },
  utilityBody: { flex: 1, minHeight: 0, overflowY: 'auto' },
  error: { padding: '10px 12px', borderRadius: 9, background: arkmeTheme.dangerSoft, color: colors.danger, fontSize: 13 },
  records: { width: '100%', minWidth: 0, listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0 },
  timelineSkeleton: { display: 'flex', flexDirection: 'column', gap: 24, padding: '4px 0 20px' },
  timelineSkeletonRow: { display: 'flex', alignItems: 'flex-start', gap: 11 },
  timelineSkeletonRowMe: { flexDirection: 'row-reverse' },
  timelineSkeletonAvatar: { width: 34, height: 34, flex: 'none', borderRadius: '50%', background: arkmeTheme.subtle },
  timelineSkeletonBubble: { height: 54, borderRadius: 14, background: arkmeTheme.subtle },
  date: arkmeConversationMessageLayout.date,
  row: arkmeConversationMessageLayout.row,
  rowSearchTarget: { position: 'relative', isolation: 'isolate' },
  rowSearchTargetBackdrop: {
    position: 'absolute', top: -6, right: -6, bottom: 12, left: -6, zIndex: -1,
    background: arkmeTheme.active, pointerEvents: 'none',
  },
  rowMe: arkmeConversationMessageLayout.rowMe,
  rowOther: arkmeConversationMessageLayout.rowOther,
  sharedRecordingRow: { justifyContent: 'center' },
  ...messageSelectionStyles,
  messageLine: arkmeConversationMessageLayout.messageLine,
  messageLineSelectAvatarMode: { minWidth: 0, marginBottom: 0 },
  messageLineMe: arkmeConversationMessageLayout.messageLineMe,
  forwardMessageLine: { width: 'auto' },
  sharedRecordingMessageLine: { width: 'min(600px, 100%)', justifyContent: 'center', marginBottom: 42 },
  messageLineSelectCardCenterMode: { gridColumn: '2', minWidth: 0, justifySelf: 'center', marginBottom: 0 },
  messageBody: arkmeConversationMessageLayout.messageBody,
  messageBodyMe: arkmeConversationMessageLayout.messageBodyMe,
  extensionMessageGroup: { width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0 },
  extensionMessageGroupMe: { alignItems: 'flex-end' },
  extensionChildLine: { width: '100%', minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: 10 },
  extensionChildLineMe: { flexDirection: 'row-reverse' },
  extensionChildBody: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 7 },
  extensionChildBodyMe: { alignItems: 'flex-end' },
  forwardMessageBody: { flex: 1 },
  sharedRecordingMessageBody: { width: '100%', flex: 'none', alignItems: 'stretch' },
  messageAvatar: arkmeConversationMessageLayout.messageAvatar,
  messageAvatarImage: arkmeConversationMessageLayout.messageAvatarImage,
  sender: arkmeConversationMessageLayout.sender,
  messageHeader: arkmeConversationMessageLayout.messageHeader,
  agentSource: {
    marginTop: 4, maxWidth: '100%', display: 'inline-flex', alignItems: 'center', gap: 2,
    color: colors.secondary, fontSize: 12, lineHeight: '14.4px', fontWeight: 400,
  },
  agentSourceIcon: { flex: 'none', width: 12, height: 12, display: 'grid', placeItems: 'center', overflow: 'hidden' },
  agentSourceText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  selfTopicBadge: {
    maxWidth: 'min(600px, 100%)', minWidth: 0, height: 24, display: 'inline-flex', alignItems: 'center', gap: 3,
    padding: '0 6px', border: `1px solid ${colors.border}`, borderRadius: 8, background: colors.panel, color: arkmeTheme.secondary,
    font: 'inherit', fontSize: 11, lineHeight: '14px', cursor: 'pointer',
  },
  selfTopicBadgeText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  selfTopicBadgeChevron: { flex: 'none', color: arkmeTheme.tertiary, fontSize: 15, lineHeight: 1 },
  forwardBubble: arkmeConversationMessageLayout.forwardBubble,
  sharedRecordingBubble: {
    width: '100%', maxWidth: '100%', minWidth: 0, padding: '18px 21px',
    borderRadius: 12, background: arkmeTheme.base, borderColor: arkmeTheme.border,
    boxShadow: 'none', '--arkme-bubble-fade': arkmeTheme.base,
  } as CSSProperties,
  text: arkmeConversationMessageLayout.text,
  meta: arkmeConversationMessageLayout.meta,
  polishMeta: { minHeight: 14, marginBottom: 2, color: colors.secondary, fontSize: 10, lineHeight: '14px', display: 'flex', gap: 8, alignItems: 'center' },
  fileTaskAction: { display: 'inline-flex', alignItems: 'center', gap: 4, border: 0, padding: '2px 0', borderRadius: 4, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' },
  retry: { border: 0, padding: 0, background: 'transparent', color: arkmeTheme.danger, cursor: 'pointer', fontSize: 11 },
  notice: { alignSelf: 'center', maxWidth: 520, padding: '8px 12px 0', color: colors.secondary, textAlign: 'center', fontSize: 13, lineHeight: '16px' },
  memberJoinNotice: { alignSelf: 'center', width: '100%', boxSizing: 'border-box', color: arkmeTheme.caption, textAlign: 'center' },
  memberJoinTime: {
    width: 'fit-content', margin: '0 auto', padding: '4px 6px', boxSizing: 'border-box',
    color: arkmeTheme.caption, fontSize: 12, lineHeight: '14.4px', textAlign: 'center',
  },
  memberJoinLine: {
    width: 'clamp(240px, calc(100% - 120px), 640px)', maxWidth: 'calc(100% - 24px)', margin: '0 auto',
    paddingTop: 8, overflow: 'hidden', color: arkmeTheme.caption, fontSize: 13, lineHeight: '15.6px',
    textAlign: 'center', textOverflow: 'ellipsis', whiteSpace: 'nowrap', boxSizing: 'border-box',
  },
  memberJoinLink: { display: 'inline', padding: 0, border: 0, background: 'transparent', color: arkmeTheme.info, cursor: 'pointer', font: 'inherit', fontWeight: 500, lineHeight: 'inherit' },
  sentinel: { width: '100%', height: 1 },
  loading: { textAlign: 'center', color: colors.secondary, fontSize: 12, padding: 6 },
  composer: { ...arkmeConversationComposerLayout.composer, background: '#fff' },
  composerExtensionTargetFiles: { marginTop: 5, display: 'flex', gap: 5, overflow: 'hidden', color: arkmeTheme.tertiary, fontSize: 10, lineHeight: '14px' },
  composerExtensionTargetFile: { width: 42, height: 34, display: 'grid', placeItems: 'center', overflow: 'hidden', borderRadius: 5, background: arkmeTheme.elevated, textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  composerExtensionTargetImage: { width: '100%', height: '100%', display: 'block', objectFit: 'cover' },
  selectBar: { ...messageSelectionStyles.selectBar, position: 'absolute', inset: 0, zIndex: 35 },
  ...forwardTargetStyles,
  copyLinkDetailPanel: {
    position: 'absolute', top: ARKME_CONVERSATION_HEADER_HEIGHT, right: 0, bottom: 0, zIndex: 10,
    minWidth: 0, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
    background: arkmeTheme.base, color: arkmeTheme.text, borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
    boxShadow: '-12px 0 28px rgba(29,32,40,.055)',
  },
  copyLinkDetailHeader: {
    height: 58, flex: 'none', position: 'relative', display: 'grid', placeItems: 'center',
    padding: '0 92px 0 58px', boxSizing: 'border-box',
  },
  copyLinkDetailHeaderButton: {
    width: 40, height: 44, border: 0, padding: 0, borderRadius: 10, display: 'grid', placeItems: 'center',
    background: 'transparent', color: arkmeTheme.text, cursor: 'pointer',
  },
  copyLinkDetailBody: {
    flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '18px 30px 8px', boxSizing: 'border-box',
    display: 'flex', flexDirection: 'column',
  },
  copyLinkDetailRecord: { display: 'grid', gridTemplateColumns: '46px minmax(0, 1fr)', alignItems: 'flex-start', gap: 14 },
  copyLinkDetailPlaceholderAvatar: {
    width: 46, height: 46, flex: 'none', borderRadius: 999, display: 'grid', placeItems: 'center',
    background: arkmeTheme.subtle, color: arkmeTheme.secondary, fontSize: 15, fontWeight: 600, overflow: 'hidden',
  },
  copyLinkDetailAvatarImage: { width: '100%', height: '100%', display: 'block', objectFit: 'cover' },
  copyLinkDetailRecordMeta: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1, paddingTop: 2 },
  copyLinkDetailRecordSender: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: arkmeTheme.text, fontSize: 14, lineHeight: '20px', fontWeight: 600,
  },
  copyLinkDetailRecordTime: { color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
  copyLinkDetailRecordContent: {
    gridColumn: '1 / 3', marginTop: 10, minWidth: 0, color: arkmeTheme.text, textAlign: 'left',
    fontSize: 17, lineHeight: '27px', wordBreak: 'break-word', overflowWrap: 'anywhere',
  },
  copyLinkDetailDivider: { flex: 'none', height: 1, background: arkmeTheme.borderSoft, margin: '8px 0 14px' },
  copyLinkDetailExtensionTitle: { margin: '0 0 14px', color: arkmeTheme.secondary, fontSize: 14, lineHeight: '20px' },
  copyLinkDetailExtensionList: { display: 'flex', flexDirection: 'column' },
  copyLinkDetailExtensionItem: {
    display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr)', gap: 10, alignItems: 'flex-start',
    padding: '10px 0 14px', marginBottom: 12, borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  copyLinkDetailExtensionHead: { minWidth: 0, display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  copyLinkDetailExtensionSender: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: arkmeTheme.text, fontSize: 12, lineHeight: '18px', fontWeight: 600,
  },
  copyLinkDetailExtensionTime: { flex: 'none', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
  copyLinkDetailExtensionContent: {
    marginTop: 4, minWidth: 0, color: arkmeTheme.text, fontSize: 14, lineHeight: '22px',
    wordBreak: 'break-word', overflowWrap: 'anywhere',
  },
  copyLinkDetailMultiList: { display: 'flex', flexDirection: 'column', gap: 24 },
  copyLinkDetailMultiRow: { display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr)', alignItems: 'flex-start', gap: 10 },
  copyLinkDetailMultiContent: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 },
  copyLinkDetailFooter: {
    flex: 'none', boxSizing: 'border-box', background: arkmeTheme.base,
  },
  copyLinkDetailGeneratedAt: {
    minHeight: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '2px 16px', boxSizing: 'border-box', color: arkmeTheme.tertiary, textAlign: 'center', fontSize: 11, lineHeight: '16px',
  },
  copyLinkDetailInputArea: arkmeDetailExtensionComposerStyles.bar,
  copyLinkDetailInputBar: arkmeDetailExtensionComposerStyles.shell,
  copyLinkDetailInputIcon: {
    width: 18, height: 28, flex: 'none', alignSelf: 'flex-start',
    display: 'grid', placeItems: 'center', color: arkmeTheme.tertiary,
  },
  copyLinkDetailInput: arkmeDetailExtensionComposerStyles.input,
  copyLinkDetailSendError: {
    margin: '8px 2px 0', color: colors.danger, fontSize: 12, lineHeight: '16px',
  },
  copyLinkDetailStatus: {
    flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', padding: 28,
    color: arkmeTheme.secondary, fontSize: 13, lineHeight: '20px', textAlign: 'center',
  },
  copyLinkDetailError: { display: 'inline-flex', alignItems: 'center', gap: 10 },
  copyLinkDetailRetry: { border: 0, padding: 0, background: 'transparent', color: arkmeTheme.info, cursor: 'pointer', font: 'inherit' },
  copyLinkDetailContentLabel: { margin: '6px 0 0', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
  composerInner: {
    ...arkmeConversationComposerLayout.composerInner,
    cursor: 'text',
    background: 'var(--arkme-primary-composer-idle, #f6f6f6)', boxShadow: 'none',
    transition: 'background-color 140ms ease',
  },
  composerStack: arkmeConversationComposerLayout.composerStack,
  textarea: {
    ...arkmeConversationComposerLayout.textarea,
    background: 'transparent', color: colors.text, boxShadow: 'none', appearance: 'none', WebkitAppearance: 'none',
    caretColor: 'var(--dsw-alias-state-business-primary, #3964fe)',
  },
  tools: { ...arkmeConversationComposerLayout.tools },
  toolGroup: { display: 'flex', alignItems: 'center', gap: 2 },
  composerSendArea: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 },
  attachments: { display: 'flex', flexWrap: 'wrap', gap: 6, padding: '0 12px' },
  uploadStatus: { padding: '0 14px', color: colors.secondary, fontSize: 12 },
  mentionSuggestions: {
    position: 'absolute', left: 12, right: 12, bottom: 'calc(100% + 8px)', zIndex: 22,
    maxHeight: 252, overflowY: 'auto', padding: 6, boxSizing: 'border-box',
    border: `1px solid ${colors.border}`, borderRadius: 12, background: colors.panel,
    boxShadow: '0 12px 32px rgba(0,0,0,.15)',
  },
  mentionSuggestionRow: {
    width: '100%', minWidth: 0, height: 40, padding: '6px 8px', boxSizing: 'border-box',
    display: 'flex', alignItems: 'center', gap: 8, border: 0, borderRadius: 8,
    background: 'transparent', color: colors.text, cursor: 'pointer', textAlign: 'left',
  },
  mentionSuggestionRowActive: { background: arkmeTheme.hover },
  mentionSuggestionAvatar: { width: 28, height: 28, flex: 'none', overflow: 'hidden', borderRadius: 999, display: 'grid', placeItems: 'center' },
  mentionSuggestionBotAvatar: {
    width: 28, height: 28, display: 'grid', placeItems: 'center', borderRadius: 999,
    background: arkmeTheme.subtle, color: colors.text,
    border: `1px solid ${colors.border}`, boxSizing: 'border-box',
  },
  mentionSuggestionText: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' },
  mentionSuggestionName: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, lineHeight: '17px', fontWeight: 500 },
  mentionSuggestionSecondary: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.secondary, fontSize: 11, lineHeight: '15px' },
  mentionSuggestionsEmpty: { padding: '8px 10px', color: colors.secondary, fontSize: 12, lineHeight: '18px' },
  forwardDrawerDismiss: { position: 'absolute', top: ARKME_CONVERSATION_HEADER_HEIGHT, right: 0, bottom: 0, left: 0, zIndex: 9, background: 'transparent' },
  loginBody: { flex: 1, minHeight: 0, overflowY: 'auto' },
}

export function arkmeAuthView(auth: ArkmeAuthSnapshot | undefined): ArkmeAuthView {
  return auth?.status === 'authenticated' ? 'content' : 'login'
}

export function arkmeLoginNeedsPhoneBinding(auth: ArkmeAuthSnapshot | undefined): boolean {
  return auth?.status === 'binding-required'
}

export function arkmeAuthenticatedAccountChanged(
  previous: ArkmeAuthSnapshot | undefined,
  next: ArkmeAuthSnapshot,
): boolean {
  return next.status === 'authenticated'
    && (previous?.status !== 'authenticated' || previous.userId !== next.userId || previous.environment !== next.environment)
}

function arkmeAuthenticatedAccountKey(auth: ArkmeAuthSnapshot | undefined): string | undefined {
  return auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
}

export function arkmeArkoSurfaceKey(auth: ArkmeAuthSnapshot | undefined): number | 'authenticated' | 'logged-out' {
  if (auth?.status !== 'authenticated') return 'logged-out'
  return auth.userId ?? 'authenticated'
}

export function ArkmeTimelineAgentSourceBadge({ item }: { item: ArkmeTimelineItem }) {
  if (item.agentSource === undefined) return null
  return <span style={styles.agentSource} data-arkme-agent-source={item.agentSource.kind}>
    <span style={styles.agentSourceIcon} aria-hidden><AgentAssistantIcon size={12} /></span>
    <span style={styles.agentSourceText}>{item.agentSource.label}</span>
  </span>
}

export function arkmeTimelineSelfTopicSource(
  item: ArkmeTimelineItem,
  sources: readonly ArkmeSourceItem[],
): ArkmeSourceItem | undefined {
  const topic = item.selfTopic
  if (topic === undefined) return undefined
  const resolved = sources.find(source => source.kind === 'topic' && source.topicHierarchyKey === topic.topicHierarchyKey)
  if (resolved !== undefined) return resolved
  if (topic.sourceRef === undefined || topic.title === undefined) return undefined
  return {
    sourceRef: topic.sourceRef,
    kind: 'topic',
    displayName: topic.title,
    activeAtMillis: 0,
    unreadCount: 0,
  }
}

export function arkmeTimelineSelfTopicPresentation(
  item: ArkmeTimelineItem,
  currentSource: ArkmeSourceItem | undefined,
  sources: readonly ArkmeSourceItem[],
): { topic: ArkmeSourceItem; displayLabel?: string } | undefined {
  if (currentSource?.kind !== 'send_to_self' && currentSource?.kind !== 'topic') return undefined
  const topic = arkmeTimelineSelfTopicSource(item, sources)
  if (topic === undefined) return undefined
  if (currentSource.kind === 'topic' && (topic.sourceRef === currentSource.sourceRef
    || topic.topicHierarchyKey !== undefined && topic.topicHierarchyKey === currentSource.topicHierarchyKey)) return undefined
  const displayLabel = arkmeTopicPathNames(topic, sources).join(' / ') || topic.displayName
  return { topic, displayLabel }
}

type ArkmeDetailBackTarget = ConversationRecordTarget & {
  source: ArkmeSourceItem
  sendAtMillis: number
}

type ArkmePendingExtensionParentDetail =
  | { revision: number; kind: 'push'; from: ArkmeDetailBackTarget }
  | { revision: number; kind: 'restore'; stack: ArkmeDetailBackTarget[] }

export function ArkmeTimelineSelfTopicBadge({
  topic,
  displayLabel,
  onSelect,
}: {
  topic: ArkmeSourceItem
  displayLabel?: string
  onSelect: (source: ArkmeSourceItem) => void
}) {
  const label = displayLabel?.trim() || topic.displayName
  return <button data-arkme-feedback="neutral"
    type="button"
    data-arkme-self-topic-badge={label}
    aria-label={`查看主题「${label}」`}
    title={label}
    style={styles.selfTopicBadge}
    onClick={event => {
      event.stopPropagation()
      onSelect(topic)
    }}
  ><ArkmeTopicSourceIcon size={13} /><span style={styles.selfTopicBadgeText}>{label}</span><span aria-hidden style={styles.selfTopicBadgeChevron}>›</span>
  </button>
}

export function arkmeShouldBeginWechat(
  auth: ArkmeAuthSnapshot | undefined,
  authView: ArkmeAuthView,
  loginMode: ArkmeLoginMode,
  agreed: boolean,
  qr: string,
  qrRequestStarted: boolean,
  ownsQrLogin = true,
): boolean {
  return ownsQrLogin
    && authView === 'login'
    && auth !== undefined
    && ['logged-out', 'expired'].includes(auth.status)
    && loginMode === 'wechat'
    && agreed
    && qr === ''
    && !qrRequestStarted
}

function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return sanitizeSelfFeedErrorMessage(error.body.code, error.body.message)
  return error instanceof Error ? error.message : String(error)
}

function locationCaptureFeedback(result: ArkmeRecordLocationForSendResult): string | undefined {
  if (result.state === 'permission-required') {
    return result.permission === 'denied'
      ? '消息已发送，但系统已拒绝位置权限；请在系统定位设置中允许后再试'
      : result.permission === 'unavailable'
        ? '消息已发送，但当前浏览器不支持位置采集'
        : '消息已发送，但位置尚未授权；请在系统定位设置中允许位置访问'
  }
  return result.state === 'failed' ? `消息已发送，但位置采集失败：${result.message}` : undefined
}

function relatedQuickNoteReferenceExpired(error: unknown): boolean {
  return error instanceof ArkmeClientError && error.body.code === 'related-quick-note-ref-expired'
}

function qrDataUrl(content: string): string {
  const qr = qrcode(0, 'M'); qr.addData(content); qr.make(); return qr.createDataURL(6, 12)
}

export { arkmeMessageCopyText } from './message-copy-text.js'

export function arkmeTimelineMessageActionRef(item: ArkmeTimelineItem): string {
  return item.messageActionRef?.trim() ?? ''
}

export function arkmeTimelineOccurrenceKey(item: ArkmeTimelineItem): string {
  const opaqueKey = item.timelineItemKey?.trim() ?? ''
  return opaqueKey === '' ? `item:${item.itemUid}` : opaqueKey
}

const ARKME_MESSAGE_ACTION_MENU_LABELS = ['复制', '复制链接', '延展', '多选', '转发'] as const
const ARKME_MESSAGE_REEDIT_ACTION_LABEL = '重新编辑'
const ARKME_MESSAGE_REPORT_ACTION_LABEL = '举报'

export function arkmeMessageActionMenuLabels(): readonly string[] {
  return ARKME_MESSAGE_ACTION_MENU_LABELS
}

export function arkmeCanReeditTimelineMessage(item: ArkmeTimelineItem): boolean {
  if (!item.isMe || item.status !== 1 || item.awaitingTimelineProjection === true) return false
  if (item.forwardRecords !== undefined || item.sharedRecording !== undefined) return false
  if (item.displayKind === 1) return false
  return [1, 2, 3, 4].includes(item.templateKind ?? 0)
}

export function arkmeMessageActionMenuRowCount(
  item?: ArkmeTimelineItem,
  source?: ArkmeSourceItem,
  selfRole: import('../types.js').ArkmeGroupMemberRole = 'unknown',
): number {
  return ARKME_MESSAGE_ACTION_MENU_LABELS.length
    + (source !== undefined && isArkmeSelfWorkspaceSource(source) ? 1 : 0)
    + (item !== undefined && arkmeCanWithdrawTimelineMessage(source, item, selfRole) ? 1 : 0)
    + (item !== undefined && arkmeCanReeditTimelineMessage(item) ? 1 : 0)
    + (item !== undefined && arkmeCanReportTimelineMessage(source, item) ? 1 : 0)
    + (item !== undefined && arkmeCanOpenMessageSnapshot(item) ? 1 : 0)
}

const ARKME_MESSAGE_SELECT_ACTION_LABELS = ['复制文本', '复制链接', '转发', '退出多选'] as const

export function arkmeMessageSelectActionLabels(): readonly string[] {
  return ARKME_MESSAGE_SELECT_ACTION_LABELS
}

export function arkmeCanCopySelectedMessageText(selectedCount: number, actionBusy: boolean): boolean {
  return selectedCount === 1 && !actionBusy
}

export function arkmeSelectedTimelineItems(
  items: readonly ArkmeTimelineItem[],
  selectedIds: ReadonlySet<string>,
): ArkmeTimelineItem[] {
  return items.filter(item => selectedIds.has(arkmeTimelineOccurrenceKey(item)))
}

export async function arkmeCopyTextToClipboard(value: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText !== undefined) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // Fall back to the old textarea path for embedded WebViews without clipboard grants.
    }
  }
  signal?.throwIfAborted()
  if (typeof document === 'undefined') throw new Error('复制失败，请稍后重试')
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  document.body.appendChild(textarea)
  const selection = document.getSelection()
  const ranges = selection === null ? [] : Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
  const focused = document.activeElement
  try {
    textarea.select()
    if (!document.execCommand('copy')) throw new Error('复制失败，请稍后重试')
  } finally {
    textarea.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    if (selection !== null) {
      selection.removeAllRanges()
      for (const range of ranges) selection.addRange(range)
    }
  }
}

function arkmeForwardTargetKey(source: ArkmeSourceItem): string {
  return source.kind === 'send_to_self' ? 'send_to_self' : arkmeSourceIdentityKey(source)
}

export function arkmeForwardableTargetSources(
  rootSources: readonly ArkmeSourceItem[],
  selfTarget?: ArkmeSourceItem,
  selectedTargetKeys: readonly string[] = [],
): ArkmeSourceItem[] {
  const targets = new Map<string, ArkmeSourceItem>()
  const addChatTarget = (source: ArkmeSourceItem | undefined) => {
    if (source === undefined || targets.has(arkmeForwardTargetKey(source))) return
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return
    targets.set(arkmeForwardTargetKey(source), source)
  }
  const addSendToSelfRoot = (source: ArkmeSourceItem | undefined) => {
    if (source === undefined || source.kind !== 'send_to_self' || targets.has(arkmeForwardTargetKey(source))) return
    targets.set(arkmeForwardTargetKey(source), source)
  }
  addSendToSelfRoot(selfTarget)
  for (const source of rootSources) addChatTarget(source)
  return [...targets.values()].sort((left, right) => {
    if (left.kind === 'send_to_self') return right.kind === 'send_to_self' ? 0 : -1
    if (right.kind === 'send_to_self') return 1
    return Number(right.isPinned === true) - Number(left.isPinned === true)
      || right.activeAtMillis - left.activeAtMillis
  }).filter((target, index) => index < FORWARD_TARGET_LIMIT || selectedTargetKeys.includes(arkmeForwardTargetKey(target)))
}

export function arkmeForwardTargetVisibleSources(
  targets: readonly ArkmeSourceItem[],
  keyword: string,
): ArkmeSourceItem[] {
  const normalizedKeyword = keyword.trim().toLowerCase()
  if (normalizedKeyword === '') return targets.filter(arkmeSourceAllowsUserWrite)
  return targets.filter(arkmeSourceAllowsUserWrite).filter(target => {
    const haystack = `${target.displayName} ${arkmeForwardTargetMeta(target)}`.toLowerCase()
    return haystack.includes(normalizedKeyword)
  })
}

function arkmeForwardTargetMeta(source: ArkmeSourceItem): string {
  switch (source.kind) {
    case 'private_chat': return '私聊'
    case 'group_chat': return '群聊'
    case 'send_to_self': return '默认分类'
    case 'default_category': return '默认分类'
    case 'topic': return '主题'
  }
}

export function arkmeConversationJoinEventsInLoadedWindow(
  events: readonly ArkmeConversationMemberJoinEvent[],
  items: readonly ArkmeTimelineItem[],
  hasMore: boolean,
): ArkmeConversationMemberJoinEvent[] {
  if (!hasMore) return [...events]
  if (items.length === 0) return []
  const oldestLoadedMillis = Math.min(...items.map(item => item.sendAtMillis).filter(value => value > 0))
  if (!Number.isFinite(oldestLoadedMillis)) return []
  return events.filter(event => event.occurredAtMillis >= oldestLoadedMillis)
}

export function arkmeMemberJoinDisplayName(person: ArkmeConversationMemberJoinPerson, maxCount: number): string {
  if (person.isSelf) return '你'
  const normalized = person.displayName.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
  const characters = [...new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(normalized)]
    .map(item => item.segment)
  if (characters.length <= maxCount) return normalized
  return `${characters.slice(0, maxCount).join('')}...`
}

export function arkmeMemberJoinTimeLabel(value: number, nowMillis = Date.now()): string {
  const dayOffset = -arkmeDayDelta(value, nowMillis)
  const time = timeLabel(value)
  if (dayOffset === 0) return time
  if (dayOffset === 1) return tr("昨天 {v0}", { v0: time })
  if (dayOffset === 2) return tr("前天 {v0}", { v0: time })
  const day = arkmeDayKey(value)
  return `${day.slice(5, 7)}月${day.slice(8, 10)}日 ${time}`
}

export function arkmeVisibleMemberJoinInvitees(
  event: Pick<ArkmeConversationMemberJoinEvent, 'invitees'>,
): ArkmeConversationMemberJoinPerson[] {
  if (event.invitees.length <= 2) return [...event.invitees]
  const visible = event.invitees.slice(0, 2)
  if (visible.some(person => person.isSelf)) return visible
  const self = event.invitees.find(person => person.isSelf)
  if (self !== undefined) visible[visible.length - 1] = self
  return visible
}

export function arkmeSourceDestinationLabel(source: ArkmeSourceItem | undefined): string {
  return source === undefined ? tr("发给自己")
    : arkmeTopicDisplayName(source.displayName, source.kind === 'topic' ? source.topicKind : undefined)
}

function arkmeComposerPlaceholderTargetForSource(
  source: ArkmeSourceItem | undefined,
  currentMemberCount: number,
): ArkmeComposerPlaceholderTarget {
  if (source === undefined || source.kind === 'send_to_self'
    || source.kind === 'default_category' || source.kind === 'topic') return { kind: 'record' }
  if (source.kind === 'private_chat') return { kind: 'private_chat', displayName: source.displayName }
  const memberCount = arkmeComposerGroupMemberCount(currentMemberCount, source.groupAvatar?.memberCount)
  return {
    kind: 'group_chat',
    displayName: source.displayName,
    ...(memberCount === undefined ? {} : { memberCount }),
  }
}

export interface ArkmeAccountSelfSourcesResolution {
  userId: number
  resolution: ArkmeSelfSourcesResolution
}

export function arkmeAggregateSourceForUser(
  userId: number | undefined,
  state: ArkmeAccountSelfSourcesResolution | undefined,
): ArkmeSourceItem | undefined {
  if (userId === undefined || state?.userId !== userId || state.resolution.status !== 'ready') return undefined
  return state.resolution.aggregateSource
}

export function arkmeSendToSelfRootSource(sources: readonly ArkmeSourceItem[]): ArkmeSourceItem | undefined {
  return sources.find(source => source.kind === 'send_to_self')
}


function reconcileTimelinePage(
  cachedItems: ArkmeTimelineItem[],
  delta: ArkmeChatTimelineSourceDeltaSnapshot | undefined,
  pageItems: ArkmeTimelineItem[],
  readStartDeltas: ReadonlyMap<string, ArkmeTimelineItem | undefined>,
): ArkmeTimelineItem[] {
  const removedKeys = new Set(delta?.removedItemKeys ?? [])
  const retainedPage = pageItems.filter(item => !removedKeys.has(item.timelineItemKey ?? ''))
  const ids = new Set(retainedPage.map(item => item.itemUid))
  // Newer evidence may replace page content, but cannot expand its navigation range.
  const relevant = (delta?.items ?? []).filter(item => ids.has(item.itemUid))
  const beforeRead = relevant.filter(item => item === readStartDeltas.get(item.itemUid))
  const duringRead = relevant.filter(item => item !== readStartDeltas.get(item.itemUid))
  return mergeItems(mergeItems(mergeItems(cachedItems.filter(item => ids.has(item.itemUid)), beforeRead), retainedPage), duringRead)
}

function detailExtensionTimelineItem(
  parent: ArkmeTimelineItem,
  result: ArkmeSourceMessageExtendResult,
): ArkmeTimelineItem {
  const extension = result.extension
  const avatarRef = extension.senderAvatarUrl?.trim() ?? ''
  return {
    itemUid: result.recordUid,
    senderName: extension.senderDisplayName.trim() || '我',
    isMe: true,
    sendAtMillis: extension.sendAtMillis,
    title: extension.title,
    textContent: extension.textContent,
    textFormat: extension.textFormat ?? 'plain',
    status: result.status,
    ...(result.sequence === undefined ? {} : { sequence: result.sequence }),
    ...(avatarRef === '' ? {} : { avatarRef }),
    templateKind: extension.templateKind,
    displayKind: extension.displayKind,
    ...(extension.contentBlocks === undefined ? {} : { contentBlocks: extension.contentBlocks }),
    ...(extension.mentions === undefined ? {} : { mentions: extension.mentions }),
    ...(extension.selfRole === undefined ? {} : { selfRole: extension.selfRole }),
    extensionParentRecordUid: result.parentRecordUid,
    extensionParent: {
      itemUid: parent.itemUid,
      senderName: parent.senderName,
      title: parent.title,
      textContent: parent.textContent,
      textFormat: parent.textFormat ?? 'plain',
      ...(parent.contentBlocks === undefined ? {} : { contentBlocks: parent.contentBlocks }),
    },
    awaitingTimelineProjection: true,
  }
}

function extensionMediaMarker(extension: ArkmeMessageCopyLinkExtensionItem): string {
  const fromBlocks = formatContentBlocksMediaMarker(extension.contentBlocks)
  if (fromBlocks !== '') return fromBlocks
  const kinds = new Set(extension.mediaItems.map(item => item.fileKind))
  if (kinds.has(4)) return '[文件]'
  if (kinds.has(1) && kinds.has(3)) return '[图片] [视频]'
  if (kinds.has(3)) return '[视频]'
  if (kinds.has(1)) return '[图片]'
  if (kinds.has(2)) return '[语音]'
  return extension.mediaItems.length > 0 ? '[附件]' : ''
}

function extensionConversationPreview(extension: ArkmeMessageCopyLinkExtensionItem): string {
  const text = extension.textFormat === 'markdown' ? arkmeMarkdownPlainText(extension.textContent) : extension.textContent.trim()
  const marker = extensionMediaMarker(extension)
  return combineMediaPreviewPrefix(marker, text)
    || extension.title.trim()
    || extension.mediaItems.map(item => item.fileName.trim()).find(Boolean)
    || '[消息]'
}


function optimisticTimelineMentionTargets(
  mentions: readonly ArkmeComposerMention[],
  members: readonly ArkmeConversationMemberItem[],
  rawText: string,
  text: string,
  textFormat: 'plain' | 'markdown' | undefined,
): ArkmeTimelineMentionTarget[] {
  const leadingTrim = textFormat === 'markdown' ? 0 : rawText.length - rawText.trimStart().length
  return mentions.flatMap<ArkmeTimelineMentionTarget>(mention => {
    const startIndex = Math.trunc(mention.startIndex) - leadingTrim
    const length = Math.trunc(mention.length)
    if (startIndex < 0 || length < 2 || startIndex + length > text.length
      || text.slice(startIndex, startIndex + length) !== `@${mention.displayName}`) return []
    if (mention.all === true) {
      return [{ kind: 'all', startIndex, length, displayName: mention.displayName }]
    }
    if (mention.botRef !== undefined) {
      return [{ kind: 'bot', startIndex, length, displayName: mention.displayName, botRef: mention.botRef }]
    }
    const member = members.find(item => item.status === 'active' && item.mentionRef !== undefined && item.mentionRef === mention.mentionRef)
    return member === undefined ? [] : [{
      kind: 'member',
      startIndex,
      length,
      displayName: mention.displayName,
      memberRef: member.memberRef,
    }]
  })
}

interface ArkmeTimelineViewState {
  cache?: ArkmeTimelinePage['cache'] | undefined
  unified?: import('../unified-chat-timeline.js').ArkmeUnifiedTimelineWindow | undefined
  sourceKey: string
  mode: 'latest' | 'around'
  aroundSequenceRange: ArkmeConversationTimelineSequenceRange | undefined
  items: ArkmeTimelineItem[]
  aiPolishNotices: ArkmeGroupAiPolishNotice[]
  aiPolishSettings: ArkmeGroupAiPolishSnapshot | undefined
  nextCursor: ArkmeTimelineCursor | undefined
  hasMore: boolean
  newerCursor: ArkmeTimelineCursor | undefined
  newerHasMore: boolean
  commitRevision?: number | undefined
}

interface ArkmeComposerAsyncScope {
  accountKey: string | undefined
  sourceKey: string
  draftKey: string | undefined
  generation: number
}

function arkmeRecordReeditFailure(caught: unknown): Pick<ArkmeRecordReeditComposerState, 'error' | 'conflict'> {
  const code = caught instanceof ArkmeClientError ? caught.body.code : undefined
  return {
    error: errorMessage(caught) || '草稿保存失败，请重试',
    conflict: code === 'record-reedit-conflict' ? 'record' : code === 'record-reedit-draft-changed' ? 'draft' : undefined,
  }
}

function arkmeRecordReeditCandidateKey(title: string, textContent: string, attachments: readonly ArkmeRecordReeditAttachmentView[],
  textFormat: ArkmeRecordReeditEditorSnapshot['textFormat'] = 'plain', mentions: readonly ArkmeComposerMention[] = []): string {
  return JSON.stringify([title.trim(), textFormat === 'markdown' ? textContent : textContent.trim(), attachments.map(attachment => attachment.selection), mentions.map(mention => ({ ...mention,
    startIndex: mention.startIndex - (textFormat === 'markdown' ? 0 : textContent.length - textContent.trimStart().length),
  }))])
}

function sameArkmeRecordReeditSession(
  left: ArkmeRecordReeditComposerState | undefined,
  right: Pick<ArkmeRecordReeditComposerState, 'generation' | 'accountKey' | 'sourceKey' | 'sourceRef' | 'item'>,
): left is ArkmeRecordReeditComposerState {
  return left !== undefined
    && left.generation === right.generation
    && left.accountKey === right.accountKey
    && left.sourceKey === right.sourceKey
    && left.sourceRef === right.sourceRef
    && left.item.itemUid === right.item.itemUid
}

function arkmeRecordReeditPreparationKey(target: ArkmeRecordReeditComposerState): string {
  return `record-reedit:${target.generation}`
}

function arkmeRecordReeditAttachmentBlock(attachment: ArkmeRecordReeditAttachmentView): ArkmeContentBlock | undefined {
  if (attachment.unavailable) return undefined
  return attachment.block ?? (attachment.localFile === undefined ? undefined : localFileBlock(attachment.localFile))
}

function resolveStateAction<Value>(action: SetStateAction<Value>, current: Value): Value {
  return typeof action === 'function' ? (action as (value: Value) => Value)(current) : action
}

function sameStateValue(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right)
}

export function arkmeRealtimeDeltaCoversTimelineGap(
  cached: ArkmeConversationTimelineSnapshot | undefined,
  deltaItems: readonly ArkmeTimelineItem[],
  latestSequence: number | undefined,
): boolean {
  if (cached === undefined || !Number.isSafeInteger(latestSequence) || (latestSequence ?? 0) <= 0) return false
  const cachedSequence = Math.max(
    cached.latestSequence ?? 0,
    ...cached.items.map(item => item.sequence ?? 0),
  )
  const targetSequence = latestSequence ?? 0
  if (targetSequence <= cachedSequence) return false
  if (targetSequence - cachedSequence > deltaItems.length) return false
  const sequences = new Set(deltaItems.flatMap(item => Number.isSafeInteger(item.sequence) && (item.sequence ?? 0) > 0
    ? [item.sequence!]
    : []))
  for (let sequence = cachedSequence + 1; sequence <= targetSequence; sequence += 1) {
    if (!sequences.has(sequence)) return false
  }
  return true
}

export function aiPolishStatus(item: ArkmeTimelineItem): string {
  switch (item.aiPolish?.state) {
    case 'polishing': return 'AI润色中...'
    case 'polished': return '✨已润色'
    case 'kept_original': return '保持原文'
    case 'failed': return '润色失败 · 重试'
    default: return ''
  }
}

export function arkmeTimelineSenderName(item: Pick<ArkmeTimelineItem, 'senderName' | 'isMe' | 'avatarSnapshot' | 'senderNameSnapshot'>, profile?: ArkmeUserProfile): string {
  if (!item.isMe || profile === undefined) return item.senderName
  if (item.avatarSnapshot === true) {
    return item.senderNameSnapshot === true
      ? item.senderName
      : profile.nickname.trim() || profile.displayName.trim() || item.senderName
  }
  return profile.displayName.trim() || profile.nickname.trim() || item.senderName
}

export function arkmeTimelineAvatarRef(item: ArkmeTimelineItem, profile?: Pick<ArkmeUserProfile, 'avatarRef'>): string | undefined {
  const itemAvatarRef = item.avatarRef?.trim()
  if (itemAvatarRef !== undefined && itemAvatarRef !== '') return itemAvatarRef
  if (item.avatarSnapshot === true) return undefined
  if (!item.isMe) return undefined
  const profileAvatarRef = profile?.avatarRef.trim()
  return profileAvatarRef === '' ? undefined : profileAvatarRef
}

type ArkmeMessageSelectionAnchor = 'avatar' | 'card-center'

/** Selection placement follows the visible business object instead of assuming every row owns an avatar. */
function arkmeMessageSelectionAnchor(
  item: Pick<ArkmeTimelineItem, 'sharedRecording'>,
): ArkmeMessageSelectionAnchor {
  return item.sharedRecording === undefined ? 'avatar' : 'card-center'
}

/** Every conversation timeline shows avatars, including the aggregate and personal topic views. */
export function arkmeSourceShowsMessageAvatars(source: ArkmeSourceItem | undefined): boolean {
  if (source === undefined) return false
  return isArkmeSelfWorkspaceSource(source) || source.kind === 'private_chat' || source.kind === 'group_chat'
}

export function ArkmeMemberJoinNotice(props: {
  rowId: string
  systemRef?: string | undefined
  event: ArkmeTimelineMemberJoinEvent
  membersByRef: ReadonlyMap<string, ArkmeConversationMemberItem>
  startsGroup?: boolean
  onOpenMember: (member: ArkmeConversationMemberItem) => void
}) {
  const visibleInvitees = arkmeVisibleMemberJoinInvitees(props.event)
  const inviteeMaxCount = visibleInvitees.length > 1 ? 10 : 14
  const renderPerson = (person: ArkmeConversationMemberJoinPerson, maxCount: number, key: string) => {
    const member = person.memberRef === undefined ? undefined : props.membersByRef.get(person.memberRef)
    const rawName = (person.displayName ?? '').trim()
    const memberName = (member?.displayName ?? '').trim()
    const resolvedPerson = !person.isSelf
      && (rawName === '' || rawName === '群成员' || rawName === '成员')
      && memberName !== '' && memberName !== '群成员' && memberName !== '成员'
      ? { ...person, displayName: memberName }
      : person
    const label = arkmeMemberJoinDisplayName(resolvedPerson, maxCount)
    return member === undefined
      ? <span key={key} style={{ color: arkmeTheme.info, fontWeight: 500 }}>{label}</span>
      : <button key={key} type="button" style={styles.memberJoinLink}
        aria-label={tr("查看 {v0}", { v0: label })} onClick={() => { props.onOpenMember(member) }}>{label}</button>
  }
  return <li
    data-arkme-conversation-row={props.rowId}
    data-arkme-system-anchor-ref={props.systemRef}
    data-arkme-member-join-event={props.event.eventId}
    data-arkme-member-join-group-start={props.startsGroup === false ? 'false' : 'true'}
    style={{ ...styles.memberJoinNotice, marginTop: props.startsGroup === false ? 20 : 26 }}
  >
    <div style={styles.memberJoinTime}>{arkmeMemberJoinTimeLabel(props.event.occurredAtMillis)}</div>
    <div style={styles.memberJoinLine}>
      {props.event.action !== 'join' && <>
        {renderPerson(props.event.inviter, 14, 'inviter')}
        <span>{` ${props.event.action === 'direct_add' ? tr("添加") : tr("邀请")} `}</span>
      </>}
      {visibleInvitees.map((person, index) => <Fragment key={`${person.memberRef ?? person.displayName}:${index}`}>
        {index > 0 && <span>、</span>}
        {renderPerson(person, inviteeMaxCount, `invitee:${person.memberRef ?? person.displayName}:${index}`)}
      </Fragment>)}
      {props.event.invitees.length > 2 && <span>{`等${String(props.event.invitees.length)}人`}</span>}
      <span> {tr("加入群聊")}</span>
    </div>
  </li>
}

export function ArkmeMemberLeaveNotice(props: { rowId:string; systemRef?: string | undefined; event:ArkmeMemberEvent; onOpen:(event:ArkmeMemberEvent)=>void }) {
  const label = arkmeMemberJoinDisplayName({displayName:props.event.displayName,isSelf:false},14)
  return <li data-arkme-conversation-row={props.rowId} data-arkme-system-anchor-ref={props.systemRef} data-arkme-member-leave-event={props.event.eventId}
    style={{...styles.memberJoinNotice,marginTop:26}}>
    <div style={styles.memberJoinTime}>{arkmeMemberJoinTimeLabel(props.event.occurredAtMillis)}</div>
    <div style={styles.memberJoinLine}>
      <button type="button" style={styles.memberJoinLink} aria-label={tr("查看 {v0}", { v0: label })} onClick={() => { props.onOpen(props.event) }}>{label}</button>
      <span> {tr("退出了群聊")}</span>
    </div>
  </li>
}

export function arkmeTimelineMessageName(
  item: Pick<ArkmeTimelineItem, 'senderName' | 'isMe' | 'selfRole' | 'avatarSnapshot' | 'senderNameSnapshot'>,
  profile?: ArkmeUserProfile,
  member?: Pick<ArkmeConversationMemberItem, 'displayName'>,
): string {
  const memberDisplayName = member?.displayName.trim()
  return item.selfRole?.name ?? (memberDisplayName && memberDisplayName !== '群成员' ? memberDisplayName : arkmeTimelineSenderName(item, profile))
}

export function ArkmeTimelineMessageHeader({
  item,
  profile,
  member,
}: {
  item: Pick<ArkmeTimelineItem, 'senderKind' | 'senderName' | 'isMe' | 'selfRole' | 'avatarSnapshot' | 'senderNameSnapshot'>
  profile?: ArkmeUserProfile
  member?: Pick<ArkmeConversationMemberItem, 'displayName'>
}) {
  const senderName = arkmeTimelineMessageName(item, profile, member)
  return <span style={styles.messageHeader}>
    {item.senderKind === 'bot' ? <ArkmeBotSenderName name={senderName} /> : <span style={styles.sender}>{senderName}</span>}
  </span>
}

function isSameDayConversationNotice(row: { kind: string; occurredAtMillis: number; recall?: RecalledTimelineMessage }, at: number) {
  return row.kind === 'notice' && row.recall === undefined && dayKey(row.occurredAtMillis) === dayKey(at)
}

function normalizedEpochMillis(value: number): number {
  return value > 0 && value < 100_000_000_000 ? value * 1000 : value
}

function forwardDateLabel(value: number): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  const [year, month, day] = arkmeDayKey(millis).split('-').map(Number)
  return `${year}年${month}月${day}日`
}

function forwardShortTimeLabel(value: number): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  const wall = arkmeWallClockIso(millis)
  return `${wall.slice(5, 7)}月${wall.slice(8, 10)}日 ${wall.slice(11, 16)}`
}

function forwardFullTimeLabel(value: number): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  return arkmeWallClockIso(millis).slice(0, 19).replace('T', ' ')
}

function copyLinkDetailDateRange(items: readonly Pick<ArkmeMessageCopyLinkSnapshotItem, 'sendAtMillis'>[]): string {
  const timestamps = items.map(item => normalizedEpochMillis(item.sendAtMillis)).filter(value => value > 0)
  if (timestamps.length === 0) return ''
  const start = Math.min(...timestamps)
  const end = Math.max(...timestamps)
  const startText = forwardDateLabel(start)
  const endText = forwardDateLabel(end)
  return startText === endText ? startText : tr("{v0} 至 {v1}", { v0: startText, v1: endText })
}

function copyLinkShareUrl(shareWebsite: string, sid: string): string {
  return `${shareWebsite.replace(/\/+$/u, '')}/s/${sid.trim()}`
}

function copyLinkDetailExtensionTarget(detail: ArkmeMessageCopyLinkResolveResult | undefined): { itemIndex: number; parentRecordUid: string } | undefined {
  if (detail === undefined || detail.accessMode !== 'normal') return undefined
  const itemIndex = 0
  const parentRecordUid = detail.sourceAnchors?.[itemIndex]?.recordUid.trim() ?? ''
  if (detail.items[itemIndex] === undefined || parentRecordUid === '') return undefined
  return { itemIndex, parentRecordUid }
}

export function arkmeForwardTargetTimeLabel(value: number, now: number = Date.now()): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  const wall = arkmeWallClockIso(millis)
  return dayKey(millis) === dayKey(now) ? wall.slice(11, 16) : wall.slice(5, 10).replace('-', '/')
}

function arkmeDraftForwardRecordsTitleWithFallback(rawName: string, sourceCount: number, fallbackName: string): string {
  const name = rawName.trim() === '' ? fallbackName.trim() : rawName.trim()
  const titleName = name === '' ? '快记' : name
  if (sourceCount <= 1) return tr("{v0}的快记", { v0: titleName })
  return tr("{v0}的{v1}条快记", { v0: titleName, v1: String(sourceCount) })
}

function arkmeDraftForwardPrivateRecordsTitle(rawCurrentName: string, rawCounterpartName: string, sourceCount: number): string {
  const currentName = rawCurrentName.trim() === '' ? '我' : rawCurrentName.trim()
  const counterpartName = rawCounterpartName.trim() === '' ? '对方' : rawCounterpartName.trim()
  if (sourceCount <= 1) return tr("{v0}和{v1}的快记", { v0: currentName, v1: counterpartName })
  return tr("{v0}和{v1}的{v2}条快记", { v0: currentName, v1: counterpartName, v2: String(sourceCount) })
}

function arkmeForwardRecordPreviewLine(item: ArkmeTimelineItem): string {
  if (item.forwardRecords !== undefined) return '[转发快记]'
  if (item.sharedRecording !== undefined) return '[相关录音]'
  const text = item.textContent.trim().replace(/\s+/g, ' ')
  if (text !== '') return text
  const title = item.title.trim().replace(/\s+/g, ' ')
  if (title !== '') return title
  if ((item.contentBlocks?.length ?? 0) > 0) return '非文本内容'
  return '快记'
}

function arkmeForwardRecordOwnerLabel(item: ArkmeTimelineItem): string {
  const sender = item.senderName.trim()
  return sender === '' ? '原快记' : sender
}

export function arkmeForwardPreviewTitle(items: readonly ArkmeTimelineItem[], source?: ArkmeSourceItem): string {
  const sourceCount = items.length
  if (sourceCount <= 0) return '转发快记'
  if (source?.kind === 'private_chat') {
    return arkmeDraftForwardPrivateRecordsTitle('我', source.displayName, sourceCount)
  }
  if (source?.kind === 'group_chat') {
    return arkmeDraftForwardRecordsTitleWithFallback(source.displayName, sourceCount, '群聊')
  }
  return arkmeDraftForwardRecordsTitleWithFallback(arkmeForwardRecordOwnerLabel(items[0]!), sourceCount, '原快记')
}

export function arkmeForwardPreviewSubtitle(items: readonly ArkmeTimelineItem[]): string {
  const summaryLines = items
    .map(item => `${arkmeForwardRecordOwnerLabel(item)}：${arkmeForwardRecordPreviewLine(item)}`)
    .filter(line => line.trim() !== '')
    .slice(0, 2)
  return summaryLines[0] ?? ''
}


function ArkmeForwardSubmitIcon(){return <ArkmeSelectActionIcon kind="forward" size={22}/>}

function ArkmeSearchIcon() {
  return <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden>
    <path d="M8.75 15.5C12.4779 15.5 15.5 12.4779 15.5 8.75C15.5 5.02208 12.4779 2 8.75 2C5.02208 2 2 5.02208 2 8.75C2 12.4779 5.02208 15.5 8.75 15.5Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path d="M13.75 13.75L18 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
}

type ArkmeCopyLinkDetailState =
  | { sid: string; status: 'loading' }
  | { sid: string; status: 'ready'; detail: ArkmeMessageCopyLinkResolveResult }
  | { sid: string; status: 'error'; message: string }

function copyLinkSnapshotSenderName(item: ArkmeMessageCopyLinkSnapshotItem): string {
  const sender = item.senderDisplayName.trim()
  if (sender !== '') return sender
  return item.sourceKind === 'agent_message' ? 'Agent' : '未知用户'
}

function CopyLinkRecordAvatar({ item, size = 46 }: { item: ArkmeMessageCopyLinkSnapshotItem; size?: number }) {
  const name = copyLinkSnapshotSenderName(item)
  const avatar = item.senderAvatarUrl?.trim() ?? ''
  const sizedStyle = { ...styles.copyLinkDetailPlaceholderAvatar, width: size, height: size }
  if (item.sourceKind === 'dsh_native') return <span role="img" aria-label="DeepSeek Harness 头像" style={sizedStyle}><DeepSeekLogoMark style={{ width: size, height: size, color: arkmeTheme.accent, opacity: 1 }} /></span>
  if (/^(https?:|data:|blob:)/iu.test(avatar)) {
    return <span style={sizedStyle} aria-hidden><img src={avatar} alt="" draggable={false} style={styles.copyLinkDetailAvatarImage} /></span>
  }
  if (avatar !== '') {
    return <ArkmeUserAvatar avatarRef={avatar} size={size} label={tr("分享快记头像")} />
  }
  return <span style={sizedStyle} aria-hidden>{[...name][0] ?? '?'}</span>
}

function copyLinkSnapshotTimelineItem(item: ArkmeMessageCopyLinkSnapshotItem, index: number): ArkmeTimelineItem {
  const avatar = item.senderAvatarUrl?.trim() ?? ''
  return {
    itemUid: `copy-link:${String(index)}:${String(item.sendAtMillis)}`,
    senderName: copyLinkSnapshotSenderName(item),
    isMe: false,
    sendAtMillis: item.sendAtMillis,
    title: item.title,
    textContent: item.textContent,
    textFormat: item.textFormat ?? 'plain',
    status: 1,
    templateKind: item.templateKind,
    displayKind: item.displayKind,
    ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks }),
    ...(item.mediaUnavailable ? { mediaUnavailable: true } : {}),
    ...(avatar !== '' && !/^(https?:|data:|blob:)/iu.test(avatar) ? { avatarRef: avatar } : {}),
  }
}

function CopyLinkDetailDrawer({
  state,
  onClose,
  onRetry,
  onShare,
  draft,
  onDraftChange,
  onSendDraft,
  sendBusy,
  sendDisabled,
  sendError,
  shareWebsite,
}: {
  state: ArkmeCopyLinkDetailState
  onClose: () => void
  onRetry: () => void
  onShare: () => void
  draft: string
  onDraftChange: (value: string) => void
  onSendDraft: () => void
  sendBusy: boolean
  sendDisabled: boolean
  sendError: string
  shareWebsite: string
}) {
  useArkmeLocale()
  const panelRef = useRef<HTMLElement>(null)
  const resize = useResizableNoteDetail(panelRef)
  const detail = state.status === 'ready' ? state.detail : undefined
  const recording = detail?.items.length === 1 ? detail.items[0] : undefined
  const segments = recording?.structuredContent?.longRecordingSegments
  const title = recording && segments?.length
    ? recordingShareTitle(recording.senderDisplayName, segments.length)
    : detail?.displayTitle.trim() || '快记详情'
  const subtitle = detail === undefined ? '' : copyLinkDetailDateRange(detail.items)
  const generatedAt = detail === undefined ? '' : forwardFullTimeLabel(detail.generatedAtMillis)
  const shareDisabled = state.status !== 'ready'
  const renderSingleRecord = (item: ArkmeMessageCopyLinkSnapshotItem) => {
    const snapshot = copyLinkSnapshotTimelineItem(item, 0)
    return <div style={styles.copyLinkDetailRecord}>
      <TeamRepresentationAvatar value={item.representation}><CopyLinkRecordAvatar item={item} /></TeamRepresentationAvatar>
      <div style={styles.copyLinkDetailRecordMeta}>
        <span style={styles.copyLinkDetailRecordSender}>{copyLinkSnapshotSenderName(item)}</span>
        {forwardShortTimeLabel(item.sendAtMillis) !== '' && <span style={styles.copyLinkDetailRecordTime}>{forwardShortTimeLabel(item.sendAtMillis)}</span>}
      </div>
      <div style={styles.copyLinkDetailRecordContent}>
        <CopyLinkSnapshotContent item={item} snapshot={snapshot} shareWebsite={shareWebsite} />
      </div>
    </div>
  }
  const renderMultiRecord = (item: ArkmeMessageCopyLinkSnapshotItem, index: number) => {
    const snapshot = copyLinkSnapshotTimelineItem(item, index)
    return <div key={`${String(index)}:${String(item.sendAtMillis)}:${copyLinkSnapshotSenderName(item)}`} style={styles.copyLinkDetailMultiRow}>
      <TeamRepresentationAvatar value={item.representation}><CopyLinkRecordAvatar item={item} size={36} /></TeamRepresentationAvatar>
      <div style={styles.copyLinkDetailMultiContent}>
        <span style={styles.copyLinkDetailRecordSender}>{copyLinkSnapshotSenderName(item)}</span>
        {forwardShortTimeLabel(item.sendAtMillis) !== '' && <span style={styles.copyLinkDetailRecordTime}>{forwardShortTimeLabel(item.sendAtMillis)}</span>}
        <CopyLinkSnapshotContent item={item} snapshot={snapshot} shareWebsite={shareWebsite} />
        {item.mediaItems.length > 0 && <p style={styles.copyLinkDetailContentLabel}>
          {item.mediaItems.map(media => media.fileName.trim()).filter(value => value !== '').slice(0, 2).join('、')}
        </p>}
      </div>
    </div>
  }
  const renderExtensionItem = (item: ArkmeMessageCopyLinkExtensionItem) => {
    const snapshot = copyLinkSnapshotTimelineItem(item, 0)
    return <div key={item.recordUid} style={styles.copyLinkDetailExtensionItem}>
      <TeamRepresentationAvatar value={item.representation}><CopyLinkRecordAvatar item={item} size={36} /></TeamRepresentationAvatar>
      <div style={{ minWidth: 0 }}>
        <div style={styles.copyLinkDetailExtensionHead}>
          <span style={styles.copyLinkDetailExtensionSender}>{copyLinkSnapshotSenderName(item)}</span>
          {forwardShortTimeLabel(item.sendAtMillis) !== '' && <span style={styles.copyLinkDetailExtensionTime}>{forwardShortTimeLabel(item.sendAtMillis)}</span>}
        </div>
        <div style={styles.copyLinkDetailExtensionContent}>
          <CopyLinkSnapshotContent item={item} snapshot={snapshot} shareWebsite={shareWebsite} />
        </div>
      </div>
    </div>
  }
  const extensionItems = detail?.recordContext?.extensions ?? []
  const extensionCount = Math.max(detail?.recordContext?.extensionCount ?? 0, extensionItems.length)
  const showExtensions = extensionCount > 0 || extensionItems.length > 0
  return <aside ref={panelRef} style={{ ...styles.copyLinkDetailPanel, ...resize.style }} aria-label={tr("快记分享链接详情")} data-arkme-copy-link-detail="true">
    {resize.handle}
    <ArkmeRightPanelHeader title={title} subtitle={subtitle} onClose={onClose}
      actions={<button data-arkme-feedback="neutral" type="button" className="arkme-right-panel-header-button"
        style={{ ...styles.copyLinkDetailHeaderButton, width: 30, height: 30, marginTop: -3, opacity: shareDisabled ? .38 : 1, cursor: shareDisabled ? 'default' : 'pointer' }}
        disabled={shareDisabled} aria-label={tr("分享快记链接")} onClick={onShare}><ArkmeForwardSubmitIcon /></button>} />
    {segments?.length && state.status === 'ready' ? <RecordingFavoriteAction sid={state.sid} /> : null}
    {state.status === 'loading' && <div role="status" style={styles.copyLinkDetailStatus}>{tr("正在加载链接内容...")}</div>}
    {state.status === 'error' && <div role="alert" style={styles.copyLinkDetailStatus}>
      <div style={styles.copyLinkDetailError}>
        <span>{state.message}</span>
        <button data-arkme-feedback="neutral" type="button" style={styles.copyLinkDetailRetry} onClick={onRetry}>{tr("重试")}</button>
      </div>
    </div>}
    {detail !== undefined && <div style={styles.copyLinkDetailBody}>
      {detail.items.length === 1
        ? renderSingleRecord(detail.items[0]!)
        : <div style={styles.copyLinkDetailMultiList}>{detail.items.map(renderMultiRecord)}</div>}
      <div style={styles.copyLinkDetailDivider} aria-hidden />
      {showExtensions && <>
        <div style={styles.copyLinkDetailExtensionTitle}>{tr("共")}{extensionCount}{tr("条延展")}</div>
        {extensionItems.length > 0 && <div style={styles.copyLinkDetailExtensionList}>{extensionItems.map(renderExtensionItem)}</div>}
      </>}
    </div>}
    {detail !== undefined && <footer style={styles.copyLinkDetailFooter}>
      {generatedAt !== '' && <div style={styles.copyLinkDetailGeneratedAt}>{tr("此链接生成时间：")}{generatedAt}</div>}
      <div className="arkme-detail-extension-input-bar" style={styles.copyLinkDetailInputArea}>
        <div className="arkme-detail-extension-input-shell" style={styles.copyLinkDetailInputBar}>
          <span aria-hidden style={styles.copyLinkDetailInputIcon}><FileTextIcon size={18} /></span>
          <textarea
            style={styles.copyLinkDetailInput}
            value={draft}
            placeholder={tr("记录此刻想法...")}
            aria-label={tr("记录此刻想法")}
            disabled={sendBusy}
            rows={1}
            maxLength={20000}
            onChange={event => { onDraftChange(event.target.value) }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (!sendDisabled) onSendDraft()
              }
            }}
          />
          <ArkmeComposerSendButton
            ariaLabel={sendBusy ? tr("发送中") : tr("发送延展")}
            disabled={sendDisabled}
            onClick={onSendDraft}
          />
        </div>
        {sendError !== '' && <div role="alert" style={styles.copyLinkDetailSendError}>{sendError}</div>}
      </div>
    </footer>}
  </aside>
}

export const ARKME_NOTIFICATION_BLOCKING_OVERLAY_SELECTOR = [
  '[data-arkme-notification-blocking-overlay="true"]',
  '[data-arkme-web-login-dialog="true"]',
].join(', ')
export const ARKME_NOTIFICATION_OVERLAY_OBSERVER_TIMEOUT_MILLIS = 30_000

interface ArkmeNotificationOverlayObserver {
  observe(target: Node, options: MutationObserverInit): void
  disconnect(): void
}

export function observeArkmeNotificationBlockingOverlayChanges(
  target: Node,
  onChange: () => void,
  options: {
    createObserver?(callback: () => void): ArkmeNotificationOverlayObserver
    setTimer?(callback: () => void, delay: number): ReturnType<typeof setTimeout>
    clearTimer?(timer: ReturnType<typeof setTimeout>): void
  } = {},
): () => void {
  const observer = (options.createObserver ?? (callback => new MutationObserver(callback)))(onChange)
  const schedule = options.setTimer ?? ((callback, delay) => setTimeout(callback, delay))
  const cancel = options.clearTimer ?? (timer => { clearTimeout(timer) })
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    observer.disconnect()
    cancel(timeout)
  }
  observer.observe(target, { childList: true, subtree: true })
  const timeout = schedule(stop, ARKME_NOTIFICATION_OVERLAY_OBSERVER_TIMEOUT_MILLIS)
  return stop
}

export function arkmeNotificationBlockingOverlayPresent(
  scope: Pick<Document, 'querySelector'>,
): boolean {
  return scope.querySelector(ARKME_NOTIFICATION_BLOCKING_OVERLAY_SELECTOR) !== null
}

export function arkmeNotificationConversationPanelMatches(
  panel: Pick<HTMLElement, 'getAttribute'> | null,
  activeConversation: boolean,
  sourceIdentity: string,
  targetIdentity: string,
): boolean {
  return activeConversation
    && sourceIdentity === targetIdentity
    && panel?.getAttribute('data-arkme-active-conversation-identity') === targetIdentity
}

export function takeArkmeNotificationSurfaceCommit({
  store,
  revision,
  targetIdentity,
  activeConversation,
  sourceIdentity,
  panel,
  documentScope,
}: {
  store: ArkmeNotificationActivationStore
  revision: number
  targetIdentity: string
  activeConversation: boolean
  sourceIdentity: string
  panel: Pick<HTMLElement, 'getAttribute'> | null
  documentScope: Pick<Document, 'querySelector'>
}): ArkmeNotificationActivationSnapshot | undefined {
  const current = store.getSnapshot()
  if (current.revision !== revision || current.source === undefined
    || arkmeSourceIdentityKey(current.source) !== targetIdentity
    || !arkmeNotificationConversationPanelMatches(panel, activeConversation, sourceIdentity, targetIdentity)
    || arkmeNotificationBlockingOverlayPresent(documentScope)) return undefined
  if (!current.surfaceCommitted && !store.markSurfaceCommitted(revision)) return undefined
  return store.takeReady(revision)
}

export function ArkmeSurface({
  t = defaultArkmeLoginTranslate,
  floating = false,
  initialAuth,
  conversationBootstrap,
  currentSessionId,
  renderSlot,
  productChrome = true,
  productNavigation = productChrome,
  directoryLead,
  onCreateTask,
  onActivateSurface,
  ownsQrLogin = true,
  active = true,
}: ArkmeSurfaceProps = {}) {
  const locale = useArkmeLocale()
  const displayTimeZone = useArkmeEffectiveTimeZone()
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const notificationActivation = useSyncExternalStore(
    arkmeNotificationActivation.subscribe,
    arkmeNotificationActivation.getSnapshot,
    arkmeNotificationActivation.getSnapshot,
  )
  const authStoreSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const auth = authStoreSnapshot.auth ?? initialAuth
  const authenticatedUserId = auth?.status === 'authenticated' ? auth.userId : undefined
  const authenticatedAccountKey = arkmeAuthenticatedAccountKey(auth)
  const advertisedFilePolicy = authStoreSnapshot.config?.environment === auth?.environment
    ? authStoreSnapshot.config?.fileSendPolicy : undefined
  useEffect(() => {
    resetFileSendPolicy(authenticatedAccountKey)
    if (active && authenticatedAccountKey && !advertisedFilePolicy) void fileSendPolicy(authenticatedAccountKey).catch(() => {})
  }, [active, authenticatedAccountKey, advertisedFilePolicy])
  useEffect(() => {
    reactionPreview.setScope(authenticatedAccountKey)
  }, [authenticatedAccountKey, auth?.environment])
  const communityWelcome = useSyncExternalStore(betaCommunityWelcomeStore.subscribe,
    betaCommunityWelcomeStore.getSnapshot, betaCommunityWelcomeStore.getSnapshot)
  // Resolve the one legacy local welcome through the existing read API. New joins
  // already retain sourceKey; no polling, extra full-history load or server write.
  useEffect(() => {
    if (!communityWelcome || communityWelcome.sourceKey || communityWelcome.accountKey !== authenticatedAccountKey) return
    const controller = new AbortController()
    void callArkme<ArkmeTimelinePage>('source.timeline', { sourceRef: communityWelcome.sourceRef, limit: 1 }, controller.signal)
      .then(page => {
        if (!controller.signal.aborted) betaCommunityWelcomeStore.resolveLegacySource(communityWelcome, page.source)
      }).catch(() => { /* Leave the record intact; a later mount may resolve it. */ })
    return () => controller.abort()
  }, [communityWelcome, authenticatedAccountKey])
  const welcomeSuggestionRef = useRef<{ key: string; text: string }>()
  const recordingImportDialogRef = useRef<ArkmeRecordingImportDialogHandle>(null)
  const [recordingImportFeedback, setRecordingImportFeedback] = useState<{ accountKey: string | undefined; feedback: RecordingImportFeedback }>()
  const updateRecordingImportFeedback = useCallback((feedback: RecordingImportFeedback) => {
    setRecordingImportFeedback(current => current && current.accountKey === authenticatedAccountKey
      && recordingImportFeedbackEqual(current.feedback, feedback) ? current : { accountKey: authenticatedAccountKey, feedback })
  }, [authenticatedAccountKey])
  const currentRecordingImportFeedback = recordingImportFeedback?.accountKey === authenticatedAccountKey
    ? recordingImportFeedback?.feedback : undefined
  const [recordingImportDefaultStartAtMillis, setRecordingImportDefaultStartAtMillis] = useState(() => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    return today.getTime()
  })
  const [recordingRefreshRevision, setRecordingRefreshRevision] = useState(0)
  useDirectRecordingOwner(authenticatedAccountKey, authenticatedUserId,
    authStoreSnapshot.config?.recordingImportPath ?? '/arkme-self/api/recording/import',
    authStoreSnapshot.config?.recordingWorkbenchEnabled !== false,
    () => { setRecordingRefreshRevision(value => value + 1) })
  const openRecordingImport = useCallback((defaultStartAtMillis: number) => {
    setRecordingImportDefaultStartAtMillis(defaultStartAtMillis)
    recordingImportDialogRef.current?.open()
  }, [])
  const recordingImportForeground = active && ui.mode === 'recordings'
  useEffect(() => {
    if (!recordingImportForeground) recordingImportDialogRef.current?.close()
  }, [recordingImportForeground])
  const botConversationVisible = ui.mode === 'bot' && ui.selectedBot !== undefined
  const conversationBackdropVisible = ui.mode === 'source' || ui.mode === 'contact-add' || botConversationVisible
  const selectedSource = conversationBackdropVisible ? ui.selectedSource : undefined
  const [selfSourcesResolution, setSelfSourcesResolution] = useState<ArkmeAccountSelfSourcesResolution>()
  const [selfSourcesRetryRevision, setSelfSourcesRetryRevision] = useState(0)
  useEffect(() => {
    if (auth?.status !== 'authenticated' || auth.userId === undefined) return
    const directory = selfTopicDirectory(auth.userId, auth.environment)
    let revision = arkmeUi.getRecordRevision()
    return arkmeUi.subscribe(() => {
      const next = arkmeUi.getRecordRevision()
      if (next !== revision) { revision = next; directory.invalidate() }
    })
  }, [auth?.status, auth?.userId, auth?.environment])
  const [selfTopicPreviewRequested, setSelfTopicPreviewRequested] = useState(false)
  useEffect(() => {
    if (typeof document === 'undefined') return
    const requestTopics = () => { setSelfTopicPreviewRequested(true) }
    document.addEventListener(SELF_TOPIC_MENU_OPEN, requestTopics)
    return () => { document.removeEventListener(SELF_TOPIC_MENU_OPEN, requestTopics) }
  }, [])
  useEffect(() => { setSelfTopicPreviewRequested(false) }, [authenticatedAccountKey])
  const activeSelfSourcesResolution = selfSourcesResolution === undefined
    || selfSourcesResolution.userId !== authenticatedUserId
    ? undefined
    : selfSourcesResolution.resolution
  const aggregateSource = arkmeAggregateSourceForUser(authenticatedUserId, selfSourcesResolution)
  const selfSources = activeSelfSourcesResolution?.status === 'ready'
    ? activeSelfSourcesResolution.sources
    : EMPTY_SELF_SOURCES
  const selfSourcesLoading = activeSelfSourcesResolution?.status === 'loading'
    || activeSelfSourcesResolution?.status === 'ready' && activeSelfSourcesResolution.loading
  const selfSourcesError = activeSelfSourcesResolution?.status === 'error'
    ? activeSelfSourcesResolution.message
    : activeSelfSourcesResolution?.status === 'ready'
      ? activeSelfSourcesResolution.error
      : undefined
  const candidateSource = ui.mode === 'source' || ui.mode === 'contact-add' ? selectedSource ?? aggregateSource : undefined
  const source = useMemo(() => {
    // Directory references carry live hide/restore evidence. Conversation services must not
    // interpret each new sequence as a new binding and restart all their discovery reads.
    return candidateSource?.conversationRef ? { ...candidateSource, sourceRef: candidateSource.conversationRef } : candidateSource
  }, [candidateSource])

  const conversationKey = source === undefined ? '' : arkmeSourceIdentityKey(source)
  const notificationActivationRevision = ui.notificationActivationRevision ?? 0
  const [dictationBusy, setDictationBusy] = useState(false)
  const activeConversation = active && ui.calendarOpen !== true && source !== undefined
  const activeConversationRef = useRef(activeConversation)
  activeConversationRef.current = activeConversation
  const { markdownQuickNotesEnabled, backgroundSoundSupported, backgroundSoundCapabilityKnown,
    backgroundSoundEligibilityReason, backgroundSoundCaptureEnabled, backgroundSoundMicrophonePermission } =
      useArkmeRecordInputPolicy(authenticatedAccountKey, authenticatedUserId, activeConversation)
  const conversationOverlayKey = `${activeConversation ? 'active' : 'inactive'}:${conversationKey}:notification-${String(notificationActivationRevision)}`
  const conversationOverlayScopeRef = useRef({ key: conversationOverlayKey, generation: 0 })
  if (conversationOverlayScopeRef.current.key !== conversationOverlayKey) {
    conversationOverlayScopeRef.current = {
      key: conversationOverlayKey,
      generation: conversationOverlayScopeRef.current.generation + 1,
    }
  }
  const chatDelta = useSyncExternalStore(
    activeConversation ? arkmeChatTimelineDelta.subscribe : NOOP_SUBSCRIBE,
    () => activeConversation ? arkmeChatTimelineDelta.getSnapshotForSource(conversationKey) : EMPTY_CHAT_DELTA_SNAPSHOT,
    () => EMPTY_CHAT_DELTA_SNAPSHOT,
  )
  const interwovenInvalidation = useSyncExternalStore(
    activeConversation ? arkmeInterwovenInvalidation.subscribe : NOOP_SUBSCRIBE,
    () => activeConversation ? arkmeInterwovenInvalidation.getSnapshotForSource(conversationKey,source?.canonicalChatSourceKey) : EMPTY_INTERWOVEN_INVALIDATION,
    () => EMPTY_INTERWOVEN_INVALIDATION,
  )
  useEffect(()=>subscribeTeamWorkspaceChanges((account,canonicalKey)=>{
    if(activeConversation&&account===authenticatedAccountKey&&source?.accessKind==='team_delegation'&&canonicalKey===undefined)arkmeInterwovenInvalidation.invalidate(source.sourceKey??source.sourceRef, undefined, false, 'team-workspace-change')
  }),[activeConversation,authenticatedAccountKey,source?.accessKind,source?.sourceKey,source?.sourceRef])
  const activeSourceKeyRef = useRef('')
  useEffect(() => {
    activeSourceKeyRef.current = conversationKey
  }, [conversationKey])
  const sourceIsChat = source?.kind === 'private_chat' || source?.kind === 'group_chat'
  const sourceIsDelegatedGroup = source?.kind === 'group_chat' && source.accessKind === 'team_delegation'
  const getConversationReadSource = useCallback(() => {
    if (!sourceIsChat || !source) return source
    if (sourceIsDelegatedGroup) {
      return authenticatedAccountKey
        ? projectDelegatedSourceRead(authenticatedAccountKey, source, { includeOptimistic: true })
        : source
    }
    return arkmeChatDirectory.getSnapshot().sources.find(row => arkmeSourceIdentityKey(row) === conversationKey) ?? source
  }, [sourceIsChat, sourceIsDelegatedGroup, authenticatedAccountKey, conversationKey, source])
  const personalReadSource = useSyncExternalStore(
    activeConversation && sourceIsChat && !sourceIsDelegatedGroup ? arkmeChatDirectory.subscribe : NOOP_SUBSCRIBE,
    () => sourceIsChat && !sourceIsDelegatedGroup
      ? arkmeChatDirectory.getSnapshot().sources.find(row => arkmeSourceIdentityKey(row) === conversationKey) ?? source
      : source,
    () => source,
  )
  const delegatedReadVersion = useSyncExternalStore(
    activeConversation && sourceIsDelegatedGroup ? subscribeTeamGroupReadState : NOOP_SUBSCRIBE,
    getTeamGroupReadVersion,
    getTeamGroupReadVersion,
  )
  const conversationReadSource = useMemo(() => {
    if (!sourceIsDelegatedGroup) return personalReadSource
    return getConversationReadSource()
  }, [sourceIsDelegatedGroup, personalReadSource, getConversationReadSource, delegatedReadVersion])
  const [foregroundReadRevision, setForegroundReadRevision] = useState(0)
  useEffect(() => {
    if (!activeConversation || !sourceIsChat || authenticatedUserId === undefined
      || typeof window === 'undefined' || typeof document === 'undefined') return
    const resumeRead = () => {
      if (arkmeVisibleReadIntentAllowed()) {
        if (lastReadAckRef.current?.failed) lastReadAckRef.current = undefined
        setForegroundReadRevision(value => value + 1)
      }
    }
    const releaseReadAvailability = subscribeArkmeReadIntentAvailability(resumeRead)
    window.addEventListener('focus', resumeRead)
    document.addEventListener('visibilitychange', resumeRead)
    return () => {
      releaseReadAvailability()
      window.removeEventListener('focus', resumeRead)
      document.removeEventListener('visibilitychange', resumeRead)
    }
  }, [activeConversation, authenticatedUserId, sourceIsChat])
  const conversationArrangementRevision = useSyncExternalStore(
    activeConversation && sourceIsChat ? arkmeUi.subscribe : NOOP_SUBSCRIBE,
    () => activeConversation && sourceIsChat ? arkmeUi.getRecordRevision() + arkmeUi.getChatRevision() : 0,
    () => 0,
  )
  const sourceProjectionRevision = useSyncExternalStore(
    activeConversation && !sourceIsChat ? arkmeUi.subscribe : NOOP_SUBSCRIBE,
    () => activeConversation && !sourceIsChat ? arkmeUi.getRecordRevision() + arkmeUi.getSelfPrivacyRevision() : 0,
    () => 0,
  )
  const teamIdentityScope=JSON.stringify([authenticatedAccountKey,conversationKey,source?.sourceRef??''])
  const [teamIdentityState,setTeamIdentityState]=useState<{scope:string;value?:TeamGroupIdentity;explicitPersonal?:boolean}>({scope:''})
  const [teamGroupContextState,setTeamGroupContextState]=useState<{scope:string;state?:TeamGroupIdentityContextState}>({scope:''})
  const handleTeamGroupContextChange=useCallback((state:TeamGroupIdentityContextState|undefined)=>{
    setTeamGroupContextState({scope:teamIdentityScope,...(state?{state}:{})})
  },[teamIdentityScope])
  const selectedTeamIdentity=source?.kind==='group_chat'&&teamIdentityState.scope===teamIdentityScope?teamIdentityState.value:undefined
  const speakAsPersonalInDelegatedGroup=source?.kind==='group_chat'&&source.accessKind==='team_delegation'&&teamIdentityState.scope===teamIdentityScope&&teamIdentityState.explicitPersonal===true&&teamIdentityState.value===undefined
  const selectTeamIdentity=(value:TeamGroupIdentity|undefined)=>setTeamIdentityState({scope:teamIdentityScope,...(value?{value}:{explicitPersonal:true})})
  const selectedTeamComposition = selectedTeamIdentity ? {
    draftScope: selectedTeamIdentity.team.key ?? selectedTeamIdentity.team.jotmoId,
    representation: selectedTeamIdentity.selection,
  } : undefined
  const baseComposerDraftKey = arkmeSourceComposerDraftKey(authenticatedUserId, source)
  const composerDraftKey=baseComposerDraftKey===undefined?undefined:selectedTeamIdentity&&source?.accessKind!=='team_delegation'?`${baseComposerDraftKey}:team:${selectedTeamIdentity.team.key??selectedTeamIdentity.team.jotmoId}`:baseComposerDraftKey
  useConversationDraftPresence(activeConversation ? composerDraftKey : undefined)
  const directAdmission = useDirectMessageAdmission(authenticatedAccountKey, source,
    activeConversation && source?.directMessageAdmissionApplicable === true)
  const composerAsyncScopeRef = useRef<ArkmeComposerAsyncScope>({
    accountKey: undefined,
    sourceKey: '',
    draftKey: undefined,
    generation: 0,
  })
  const composerAsyncScope = composerAsyncScopeRef.current
  if (composerAsyncScope.accountKey !== authenticatedAccountKey
    || composerAsyncScope.sourceKey !== conversationKey
    || composerAsyncScope.draftKey !== composerDraftKey) {
    composerAsyncScopeRef.current = {
      accountKey: authenticatedAccountKey,
      sourceKey: conversationKey,
      draftKey: composerDraftKey,
      generation: composerAsyncScope.generation + 1,
    }
  }
  const captureComposerAsyncScope = (): ArkmeComposerAsyncScope => ({ ...composerAsyncScopeRef.current })
  const renderedComposerAsyncScope = captureComposerAsyncScope()
  const sameComposerAsyncScope = (expected: ArkmeComposerAsyncScope): boolean => {
    const current = composerAsyncScopeRef.current
    return activeConversationRef.current
      && current.accountKey === expected.accountKey
      && current.sourceKey === expected.sourceKey
      && current.draftKey === expected.draftKey
      && current.generation === expected.generation
      && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === expected.accountKey
  }
  const composerDraft = useSyncExternalStore(
    activeConversation ? arkmeComposerDraftStore.subscribe : NOOP_SUBSCRIBE,
    () => activeConversation ? arkmeComposerDraftStore.get(composerDraftKey) : arkmeComposerDraftStore.get(undefined),
    () => arkmeComposerDraftStore.get(undefined),
  )
  const draft = composerDraft.text
  const attachments = composerDraft.attachments
  const [composerInputFocused, setComposerInputFocused] = useState(false)
  const [composerShowsInputTime, setComposerShowsInputTime] = useArkmeComposerInputTimePreference()
  const composerExtensionTarget = composerDraft.extensionTarget
  const [messageMarkStorage, setMessageMarkStorage] = useState<'local' | 'cloud'>('cloud')
  const messageUnderlines = useMessageUnderlines(`${authenticatedAccountKey}:${conversationKey}`, activeConversation && source && (sourceIsChat || isArkmeSelfWorkspaceSource(source)) ? source.sourceRef : undefined, authenticatedUserId, undefined, messageMarkStorage)
  const quoteReplySupport = useQuoteReplySupport(`${authenticatedAccountKey}:${conversationKey}`, source?.sourceRef, !!composerExtensionTarget?.quote, sourceIsChat ? '回复' : '延展')
  const { composer: recordReeditComposer, composerRef: recordReeditComposerRef, setComposer: setRecordReeditComposer,
    updateCandidate: updateRecordReeditCandidate, activateScope: activateRecordReeditScope,
    findCandidate: findRecordReeditCandidate, detachCandidate: detachRecordReeditCandidate } = useRecordReeditEditors()
  const seenReeditCommits = useRef(new Set<string>())
  const pendingReeditHighlights = useRef(new Set<string>())
  const recordReeditGenerationRef = useRef(0)
  const [recordReeditHighlightUid, setRecordReeditHighlightUid] = useState('')
  const recordReeditHighlightTimerRef = useRef<number>()
  const activeRecordReeditComposer = recordReeditComposer?.sourceKey === conversationKey
    && recordReeditComposer?.accountKey === authenticatedAccountKey
    ? recordReeditComposer
    : undefined
  const persistRecordReeditDraft = useCallback(async (target: ArkmeRecordReeditComposerState, forCommit = false): Promise<boolean> => {
    const snapshot = target.snapshot
    if (snapshot === undefined || target.busy
      || arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== target.accountKey) return false
    const nextTitle = target.title.trim()
    const textFormat = snapshot.textFormat ?? target.item.textFormat
    const supportsTitle = snapshot.displayKind === 1
    const nextCandidateKey = arkmeRecordReeditCandidateKey(nextTitle, target.textContent, target.attachments, textFormat, target.mentions)
    const alreadyPersisted = () => nextCandidateKey === target.persisted.candidateKey
      && (!forCommit || target.persisted.draftRevision > 0)
    const operation = target.persisted.saveTail.catch(() => undefined).then(async () => {
      if ((!forCommit && target.persisted.exclusive)
        || arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== target.accountKey
        || alreadyPersisted()) return
      const saveDraft = (expectedDraftRevision: number) => callArkme<{ draftRevision: number }>('source.record-reedit.draft.put', {
        sourceRef: target.sourceRef,
        itemUid: target.item.itemUid,
        newText: target.textContent,
        mentions: target.mentions ?? [],
        expectedDraftRevision,
        attachments: target.attachments.map(attachment => attachment.selection),
        ...(supportsTitle ? { newTitle: nextTitle } : {}),
      })
      let result: { draftRevision: number }
      try {
        result = await saveDraft(target.persisted.draftRevision)
      } catch (caught) {
        if (target.persisted.draftRevision === 0 || !(caught instanceof ArkmeClientError) || caught.body.code !== 'record-reedit-draft-changed') throw caught
        // A prior in-flight submission may have just committed and retired its own draft;
        // if no conflicting draft exists on Host, rebase draftRevision to 0 and retry once.
        const latest = await callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
          sourceRef: target.sourceRef, itemUid: target.item.itemUid,
        })
        if (arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== target.accountKey) return
        if (latest.draft !== undefined) throw caught
        target.persisted.draftRevision = 0
        result = await saveDraft(0)
      }
      target.persisted.draftRevision = result.draftRevision
      target.persisted.candidateKey = nextCandidateKey
    })
    target.persisted.saveTail = operation.then(() => undefined, () => undefined)
    await operation
    const saved = alreadyPersisted()
    if (saved && target.accountKey) recordReeditBackground.forgetFailed(target.accountKey, target.item.itemUid)
    return saved
  }, [])
  const persistRecordReeditBeforeContextExit = useCallback((
    target: ArkmeRecordReeditComposerState,
    shouldClose: () => boolean,
  ) => {
    recordReeditGenerationRef.current += 1
    if (target.busy || target.persisted.exclusive) return
    if (target.snapshot === undefined) {
      void target.persisted.readiness?.then(snapshot => {
        const current = findRecordReeditCandidate(target, target.item.itemUid)
        if (!current || current.persisted !== target.persisted || current.persisted.exclusive) return
        const hydrated = hydrateRecordReeditEditor(current, snapshot)
        updateRecordReeditCandidate(target, () => hydrated)
        return persistRecordReeditDraft(hydrated).then(saved => {
          if (saved && shouldClose()) updateRecordReeditCandidate(target, candidate =>
            arkmeRecordReeditCandidateKey(candidate.title, candidate.textContent, candidate.attachments, candidate.snapshot?.textFormat ?? candidate.item.textFormat, candidate.mentions)
              === arkmeRecordReeditCandidateKey(hydrated.title, hydrated.textContent, hydrated.attachments, snapshot.textFormat, hydrated.mentions) ? undefined : candidate)
        })
      }).catch(caught => updateRecordReeditCandidate(target, current => ({ ...current, loading: false, ...arkmeRecordReeditFailure(caught) })))
      return
    }
    void persistRecordReeditDraft(target).then(saved => {
      if (!saved) return
      updateRecordReeditCandidate(target, current => sameArkmeRecordReeditSession(current, target)
        && arkmeRecordReeditCandidateKey(current.title, current.textContent, current.attachments, current.snapshot?.textFormat ?? current.item.textFormat, current.mentions)
          === arkmeRecordReeditCandidateKey(target.title, target.textContent, target.attachments, target.snapshot?.textFormat ?? target.item.textFormat, target.mentions)
        && shouldClose()
        ? undefined
        : current)
    }).catch(caught => {
      updateRecordReeditCandidate(target, current => sameArkmeRecordReeditSession(current, target)
        ? { ...current, busy: false, ...arkmeRecordReeditFailure(caught) }
        : current)
    })
  }, [persistRecordReeditDraft, updateRecordReeditCandidate, findRecordReeditCandidate])
  useEffect(() => {
    if (recordReeditHighlightTimerRef.current !== undefined) {
      window.clearTimeout(recordReeditHighlightTimerRef.current)
      recordReeditHighlightTimerRef.current = undefined
    }
    setRecordReeditHighlightUid('')
    const target = recordReeditComposerRef.current
    const nextScope = { accountKey: authenticatedAccountKey, sourceKey: conversationKey, sourceRef: source?.sourceRef ?? '' }
    if (target === undefined || target.accountKey !== authenticatedAccountKey) {
      if (target !== undefined && target.snapshot === undefined) updateRecordReeditCandidate(target, () => undefined)
      activateRecordReeditScope(nextScope, ++recordReeditGenerationRef.current)
      return
    }
    if (target.sourceKey === conversationKey) {
      if (activeConversation && target.generation !== recordReeditGenerationRef.current) {
        const generation = ++recordReeditGenerationRef.current
        setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
          ? { ...current, generation } : current)
      }
      return
    }
    persistRecordReeditBeforeContextExit(
      target,
      () => {
        const selected = arkmeUi.getSnapshot().selectedSource
        return selected === undefined || arkmeSourceIdentityKey(selected) !== target.sourceKey
      },
    )
    activateRecordReeditScope(nextScope, ++recordReeditGenerationRef.current)
  }, [activeConversation, authenticatedAccountKey, conversationKey, persistRecordReeditBeforeContextExit, source?.sourceRef, activateRecordReeditScope, updateRecordReeditCandidate])
  useEffect(() => {
    if (activeRecordReeditComposer?.snapshot === undefined) return
    const generation = activeRecordReeditComposer.generation
    const timer = globalThis.setInterval(() => {
      const target = recordReeditComposerRef.current
      if (target?.generation === generation) void persistRecordReeditDraft(target).catch(() => undefined)
    }, ARKME_RECORD_REEDIT_AUTOSAVE_MILLIS)
    return () => { globalThis.clearInterval(timer) }
  }, [activeRecordReeditComposer?.generation, activeRecordReeditComposer?.snapshot, persistRecordReeditDraft])
  useEffect(() => () => {
    const target = recordReeditComposerRef.current
    if (target !== undefined) void persistRecordReeditDraft(target).catch(() => undefined)
  }, [persistRecordReeditDraft])
  const backgroundSoundAvailabilityRef = useRef({
    supported: backgroundSoundSupported,
    eligibilityReason: backgroundSoundEligibilityReason,
  })
  backgroundSoundAvailabilityRef.current = {
    supported: backgroundSoundSupported,
    eligibilityReason: backgroundSoundEligibilityReason,
  }
  const recordInputCaptureOwner = useMemo(() => new ArkmeRecordInputCaptureOwner({
    accountId: authenticatedAccountKey ?? 'logged-out',
    ...(activeConversation ? {} : { recorder: INACTIVE_RECORD_INPUT_RECORDER }),
    backgroundSoundEnabled: () => backgroundSoundAvailabilityRef.current.supported
      && backgroundSoundAvailabilityRef.current.eligibilityReason === 'eligible'
      && arkmeBackgroundSoundCaptureEnabled(authenticatedAccountKey),
  }), [activeConversation, authenticatedAccountKey])
  useEffect(() => {
    recordInputCaptureOwner.activate()
    return () => { recordInputCaptureOwner.deactivate() }
  }, [recordInputCaptureOwner])
  const visibleComposerText = activeRecordReeditComposer?.textContent ?? (directAdmission.blocked ? '' : draft)
  const visibleComposerAttachments = activeRecordReeditComposer === undefined ? attachments
    : activeRecordReeditComposer.attachments.map(attachment => {
      const block = arkmeRecordReeditAttachmentBlock(attachment)
      return block === undefined ? attachment : { ...attachment, previewUrl: arkmeContentMediaUrl(block) }
    })
  const composerTextLength = Array.from(visibleComposerText).length
  const composerHasUserContent = composerTextLength > 0
    || visibleComposerAttachments.length > 0
  const composerStatsVisible = composerInputFocused || composerHasUserContent
  const recordInputCaptureDraftKey = activeRecordReeditComposer === undefined ? composerDraftKey
    : `record-reedit:${authenticatedAccountKey}:${conversationKey}:${activeRecordReeditComposer.item.itemUid}`
  const composerInputStartedAtMillis = recordInputCaptureOwner.getStartedAtMillis(recordInputCaptureDraftKey)
  useEffect(() => {
    recordInputCaptureOwner.sync({
      draftKey: recordInputCaptureDraftKey,
      isActive: !directAdmission.blocked && activeConversation
        && composerInputFocused && arkmeSourceSupportsRecordInputCapture(source?.kind),
      hasUserContent: composerHasUserContent,
    })
  }, [directAdmission.blocked, activeConversation, activeRecordReeditComposer, backgroundSoundEligibilityReason, backgroundSoundSupported, recordInputCaptureDraftKey, composerHasUserContent, composerInputFocused, recordInputCaptureOwner, source?.kind])
  const syncComposerUserInput = useCallback((hasUserContent: boolean) => {
    recordInputCaptureOwner.sync({
      draftKey: recordInputCaptureDraftKey,
      isActive: !directAdmission.blocked && activeConversation
        && composerInputFocused && arkmeSourceSupportsRecordInputCapture(source?.kind),
      hasUserContent,
    })
    if (hasUserContent) recordInputCaptureOwner.beginUserInput(recordInputCaptureDraftKey)
  }, [directAdmission.blocked, activeConversation, activeRecordReeditComposer, backgroundSoundEligibilityReason, backgroundSoundSupported, recordInputCaptureDraftKey, composerInputFocused, recordInputCaptureOwner, source?.kind])
  const surfaceRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const recordsRef = useRef<HTMLUListElement>(null)
  const selectionStartAreaRef = useRef<HTMLDivElement>(null)
  const endAccessoryRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const newerSentinelRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const composerResize = useResizableComposer(composerRef, activeConversation ? composerDraftKey : undefined, bodyRef)
  const textareaRef = useRef<ArkmeRichComposerHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const addMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const selfTopicCreateRef = useRef<ArkmeTopicCreateOpener | undefined>()
  const [activeTopicDissolve, setActiveTopicDissolveState] = useState<ArkmeTopicDissolveTask>()
  const activeTopicDissolveRef = useRef<ArkmeTopicDissolveTask>()
  const activeTopicDissolveAccountRef = useRef<string>()
  const publishActiveTopicDissolve = useCallback((next: ArkmeTopicDissolveTask | undefined) => {
    if (sameStateValue(activeTopicDissolveRef.current, next)) return
    activeTopicDissolveRef.current = next
    setActiveTopicDissolveState(next)
  }, [])
  const topicDissolveVisible = activeConversation && isArkmeSelfWorkspaceSource(source)
  useEffect(() => {
    if (activeTopicDissolveAccountRef.current !== authenticatedAccountKey) {
      activeTopicDissolveAccountRef.current = authenticatedAccountKey
      publishActiveTopicDissolve(undefined)
    }
    if (authenticatedUserId === undefined) {
      publishActiveTopicDissolve(undefined)
      return
    }
    if (!topicDissolveVisible) return
    let disposed = false
    let pending = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    const browserDocument = typeof document === 'undefined' ? undefined : document
    const foreground = () => browserDocument?.visibilityState !== 'hidden'
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    }
    const refresh = async () => {
      if (disposed || pending || !foreground()) return
      pending = true
      const request = new AbortController()
      controller = request
      try {
        const task = await callArkme<ArkmeTopicDissolveTask | null>('topic.dissolve.active', undefined, request.signal)
        if (disposed || request.signal.aborted) return
        failures = 0
        const next = task ?? undefined
        publishActiveTopicDissolve(next)
        if (next !== undefined && next.stage !== 'completed' && next.stage !== 'failed') {
          timer = setTimeout(() => { timer = undefined; void refresh() }, 500)
        }
      } catch {
        // A transient progress lookup failure must not interrupt the conversation UI.
        if (!request.signal.aborted) {
          failures += 1
          if (failures <= 3) timer = setTimeout(() => { timer = undefined; void refresh() }, 500 * failures)
        }
      } finally {
        if (controller === request) controller = undefined
        pending = false
      }
    }
    const onVisibilityChange = () => {
      if (foreground()) void refresh()
      else { clearTimer(); controller?.abort() }
    }
    void refresh()
    browserDocument?.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      disposed = true
      clearTimer()
      controller?.abort()
      browserDocument?.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [authenticatedAccountKey, authenticatedUserId, conversationKey, publishActiveTopicDissolve, topicDissolveVisible])
  const [timelineView, setTimelineView] = useState<ArkmeTimelineViewState>({
    sourceKey: '', mode: 'latest', aroundSequenceRange: undefined, items: [], aiPolishNotices: [], aiPolishSettings: undefined, nextCursor: undefined, hasMore: false,
    newerCursor: undefined, newerHasMore: false,
  })
  const {
    unified: rawUnifiedWindow,
    cache: timelineCache,
    sourceKey: timelineStateKey,
    mode: timelineMode,
    aroundSequenceRange,
    items: rawItems,
    aiPolishNotices,
    aiPolishSettings,
    nextCursor,
    hasMore,
    newerCursor,
    newerHasMore: snapshotNewerHasMore,
  } = timelineView
  const renderedTimelineSourceKeyRef = useRef(timelineStateKey)
  useLayoutEffect(() => {
    renderedTimelineSourceKeyRef.current = timelineStateKey
  }, [timelineStateKey])
  const knownLatestSequence = Math.max(
    source?.latestSequence ?? 0,
    conversationReadSource?.latestSequence ?? 0,
    chatDelta.latestSequence ?? 0,
  )
  const windowMessageSequence = useMemo(() => Math.max(0, ...(rawUnifiedWindow?.events ?? [])
    .flatMap(event => event.kind === 'message' ? [event.item.sequence ?? 0] : [])), [rawUnifiedWindow])
  const hasUnifiedTailAnchor = windowMessageSequence > 0
    || rawUnifiedWindow !== undefined && (timelineMode === 'around' || rawUnifiedWindow.windowTokens.length === 0)
      && (rawUnifiedWindow.events.length > 0 || rawUnifiedWindow.windowTokens.length > 0)
  const newerTailMissing = sourceIsChat && timelineStateKey === conversationKey
    && hasUnifiedTailAnchor && knownLatestSequence > windowMessageSequence
  const canRefreshMissingNewerTail = newerCursor === undefined && rawUnifiedWindow?.windowTokens.length === 0
  // Reaching the end is a snapshot fact, not a promise that no later message can arrive.
  const newerHasMore = snapshotNewerHasMore || newerTailMissing
    && (newerCursor !== undefined || canRefreshMissingNewerTail)
  const syncReset = chatDelta.syncReset
  const syncChanges = chatDelta.syncChanges
  const appliedSyncResets = useRef(new WeakSet<object>())
  const hideSyncWindow = syncReset?.access === 'restricted'
    || syncReset?.access === 'recheck'
    || syncReset !== undefined && !appliedSyncResets.current.has(syncReset)
  const removedItemKeySet = useMemo(() => (chatDelta.removedItemKeys.length ? new Set(chatDelta.removedItemKeys) : undefined), [chatDelta.removedItemKeys])
  const unifiedWindow = useMemo(() => hideSyncWindow ? undefined
    : rawUnifiedWindow && (syncChanges?.size || removedItemKeySet?.size)
      ? projectCommittedChatWindow(rawUnifiedWindow, syncChanges ?? new Map(), removedItemKeySet)
      : rawUnifiedWindow,
  [hideSyncWindow, rawUnifiedWindow, removedItemKeySet, syncChanges])
  const items = useMemo(() => {
    if (hideSyncWindow) return []
    if (!syncChanges?.size && !removedItemKeySet?.size) return rawItems
    return rawItems.flatMap(item => {
      if (removedItemKeySet?.size && item.timelineItemKey && removedItemKeySet.has(item.timelineItemKey)) return []
      return syncChanges?.size ? (projectCommittedChatMessage(item, syncChanges) ?? []) : [item]
    })
  }, [hideSyncWindow, rawItems, removedItemKeySet, syncChanges])
  const timelineBotPresentations = useTimelineBotPresentations(authenticatedAccountKey, conversationKey,
    timelineStateKey === conversationKey && !hideSyncWindow ? source?.sourceRef : undefined, items)
  useLayoutEffect(() => {
    if (hideSyncWindow || timelineStateKey !== conversationKey || !syncChanges?.size) return
    const itemsChanged = items.length !== rawItems.length || items.some((item, index) => item !== rawItems[index])
    if (!itemsChanged && unifiedWindow === rawUnifiedWindow) return
    setTimelineView(current => current.sourceKey === timelineStateKey
      && current.items === rawItems && current.unified === rawUnifiedWindow
      ? { ...current, items, unified: unifiedWindow }
      : current)
  }, [conversationKey, hideSyncWindow, items, rawItems, rawUnifiedWindow, syncChanges, timelineStateKey, unifiedWindow])
  const aiPolishSettingsRef = useRef(aiPolishSettings)
  const aiPolishNoticesRef = useRef(aiPolishNotices)
  aiPolishSettingsRef.current = aiPolishSettings
  aiPolishNoticesRef.current = aiPolishNotices
  const shareWebsite = authStoreSnapshot.config?.shareWebsite ?? ARKME_DEFAULT_SHARE_WEBSITE
  const setItems = useCallback((action: SetStateAction<ArkmeTimelineItem[]>) => {
    setTimelineView(current => {
      const next = resolveStateAction(action, current.items)
      return sameStateValue(current.items, next)
        && current.items.every((item, index) => conversationMessageSendFailure(item) === conversationMessageSendFailure(next[index]!))
        ? current : { ...current, items: next }
    })
  }, [])
  const setAiPolishNotices = useCallback((action: SetStateAction<ArkmeGroupAiPolishNotice[]>) => {
    setTimelineView(current => {
      const next = resolveStateAction(action, current.aiPolishNotices)
      return sameStateValue(current.aiPolishNotices, next) ? current : { ...current, aiPolishNotices: next }
    })
  }, [])
  const setAiPolishSettings = useCallback((action: SetStateAction<ArkmeGroupAiPolishSnapshot | undefined>) => {
    setTimelineView(current => {
      const next = resolveStateAction(action, current.aiPolishSettings)
      return sameStateValue(current.aiPolishSettings, next) ? current : { ...current, aiPolishSettings: next }
    })
  }, [])
  const [selfProfile, setSelfProfile] = useState<ArkmeUserProfile>()
  const [selectedSelfRole, setSelectedSelfRole] = useState<ArkmeSelfRole>()
  useEffect(() => { setSelectedSelfRole(undefined) }, [authenticatedAccountKey])
  useEffect(() => {
    if (!activeConversation || !isArkmeSelfWorkspaceSource(source)) setSelectedSelfRole(undefined)
  }, [activeConversation, source?.kind])
  const uncertainSendSnapshotsRef = useRef<Map<string, UncertainSendSnapshot>>(new Map())
  const [uncertainSendSnapshotUids, setUncertainSendSnapshotUids] = useState<ReadonlySet<string>>(() => new Set())
  const [reconcilingUncertainUids, setReconcilingUncertainUids] = useState<ReadonlySet<string>>(() => new Set())
  const syncUncertainSendSnapshotUids = useCallback(() => {
    setUncertainSendSnapshotUids(new Set(uncertainSendSnapshotsRef.current.keys()))
  }, [])
  const clearUncertainSendSnapshots = useCallback(() => {
    if (uncertainSendSnapshotsRef.current.size === 0) return
    for (const entry of uncertainSendSnapshotsRef.current.values()) releaseArkmeComposerDraft(entry.draft)
    uncertainSendSnapshotsRef.current.clear()
    setUncertainSendSnapshotUids(new Set())
  }, [])
  const storeUncertainSendSnapshot = useCallback((snapshot: UncertainSendSnapshot) => {
    const store = uncertainSendSnapshotsRef.current
    const existing = store.get(snapshot.recordUid)
    if (existing !== undefined) {
      releaseArkmeComposerDraft(existing.draft)
      store.delete(snapshot.recordUid)
    }
    while (store.size >= MAX_UNCERTAIN_SEND_SNAPSHOTS) {
      const oldestKey = store.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = store.get(oldestKey)
      if (oldest !== undefined) releaseArkmeComposerDraft(oldest.draft)
      store.delete(oldestKey)
    }
    store.set(snapshot.recordUid, snapshot)
    syncUncertainSendSnapshotUids()
  }, [syncUncertainSendSnapshotUids])
  useEffect(() => {
    clearUncertainSendSnapshots()
    setReconcilingUncertainUids(new Set())
  }, [authenticatedAccountKey, clearUncertainSendSnapshots])
  useEffect(() => () => {
    for (const entry of uncertainSendSnapshotsRef.current.values()) releaseArkmeComposerDraft(entry.draft)
    uncertainSendSnapshotsRef.current.clear()
  }, [])
  useEffect(() => {
    const store = uncertainSendSnapshotsRef.current
    if (store.size === 0) return
    let changed = false
    for (const [uid, snapshot] of store) {
      if (snapshot.sourceKey !== conversationKey) continue
      const localIdentity = {
        itemUid: snapshot.recordUid,
        isMe: true,
        ...(snapshot.relationUid === undefined ? {} : { timelineOrderTie: snapshot.relationUid }),
      }
      const confirmed = items.some(item =>
        item.status === 1
        && conversationMessageSendFailure(item) === undefined
        && matchesConversationSend(localIdentity, item))
      if (!confirmed) continue
      releaseArkmeComposerDraft(snapshot.draft)
      store.delete(uid)
      changed = true
    }
    if (changed) syncUncertainSendSnapshotUids()
  }, [conversationKey, items, syncUncertainSendSnapshotUids])
  const selfProfileRevision = useProfileRevision()
  const [drawer, setDrawer] = useState<'detail' | 'copyLink'>()
  const [groupMembersOpen, setGroupMembersOpen] = useState(false)
  const [detailTarget, setDetailTarget] = useState<ConversationRecordTarget>({ itemUid: '' })
  const [detailBackStack, setDetailBackStack] = useState<ArkmeDetailBackTarget[]>([])
  const pendingExtensionParentDetailRef = useRef<ArkmePendingExtensionParentDetail>()
  const sourceIsChatRef = useRef(sourceIsChat)
  sourceIsChatRef.current = sourceIsChat
  const openLocatedDetail = useCallback((target: ConversationRecordTarget, revision: number) => {
    const pending = pendingExtensionParentDetailRef.current
    if (pending?.revision === revision) {
      setDetailBackStack(current => pending.kind === 'push' ? [...current, pending.from] : pending.stack)
      pendingExtensionParentDetailRef.current = undefined
    }
    setDetailTarget({ itemUid: target.itemUid, recordOwnerUserId: target.recordOwnerUserId, sequence: target.sequence })
    setShowOriginal(sourceIsChatRef.current)
    setDrawer('detail')
  }, [])
  const [detailCallVideoUrl, setDetailCallVideoUrl] = useState<string>()
  const [copyLinkDetail, setCopyLinkDetail] = useState<ArkmeCopyLinkDetailState>()
  const [copyLinkDetailDraft, setCopyLinkDetailDraft] = useState('')
  const [copyLinkDetailSending, setCopyLinkDetailSending] = useState(false)
  const [copyLinkDetailSendError, setCopyLinkDetailSendError] = useState('')
  const [showOriginal, setShowOriginal] = useState(false)
  const [interwovenMoments, setInterwovenMoments] = useState<ArkmeInterwovenMention[]>([])
  const interwovenMomentsRef = useRef(interwovenMoments)
  useLayoutEffect(() => { interwovenMomentsRef.current = interwovenMoments }, [interwovenMoments])
  const [interwovenCalendarState, setInterwovenCalendarState] = useState<ConversationCalendarInteractionState>('loading')
  const [calendarMomentWindow, setCalendarMomentWindow] = useState<{ sourceKey: string; fromMillis: number }>()
  const [interwovenRefreshRevision, setInterwovenRefreshRevision] = useState(0)
  const [selectedMoment, setSelectedMoment] = useState<ArkmeInterwovenMention>()
  const [detailState, setDetailState] = useState<ArkmeInterwovenDetailViewState>()
  const [momentRelatedView, setMomentRelatedView] = useState<ArkmeRelatedDrawerView>('source-detail')
  const [momentRelatedState, setMomentRelatedState] = useState<ArkmeRelatedQuickNotesLoadState>({ kind: 'idle' })
  const [momentRelatedDetailState, setMomentRelatedDetailState] = useState<ArkmeRelatedQuickNoteDetailState>({ kind: 'idle' })
  const [timelineLoadingKey, setTimelineLoadingKey] = useState('')
  const [timelineSkeletonKey, setTimelineSkeletonKey] = useState('')
  const [unreadLocateBanner, setUnreadLocateBanner] = useState<{
    scopeKey: string
    phase: 'locating' | 'ready'
    target?: {
      itemUid: string
      sendAtMillis: number
      recordOwnerUserId?: Parameters<typeof arkmeUi.showConversationTarget>[3] | undefined
      sequence?: number | undefined
      through?: number | undefined
    }
  }>()
  const unreadLocateBannerRef = useRef(unreadLocateBanner)
  unreadLocateBannerRef.current = unreadLocateBanner
  const [restoringSavedViewportKey, setRestoringSavedViewportKey] = useState('')
  const unreadLocateUserScrolledRef = useRef<{ scopeKey: string; scrolled: boolean }>({ scopeKey: '', scrolled: false })
  const unreadLocalPreviewAbortRef = useRef<AbortController | undefined>(undefined)
  const [longArticleCreating, setLongArticleCreating] = useState(false)
  const [articlePickerScope, setArticlePickerScope] = useState<ArkmeComposerAsyncScope>()
  const articleDraftKey = composerArticleKey(authenticatedAccountKey, composerDraftKey)
  const storedArticle = useComposerArticle(articleDraftKey)
  const pendingArticle = activeRecordReeditComposer === undefined ? storedArticle : undefined
  const articlePickerOpen = articlePickerScope !== undefined && sameComposerAsyncScope(articlePickerScope) && activeRecordReeditComposer === undefined
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [resourcePicker, setResourcePicker] = useState<{ kind: 'file' | 'gallery'; scope: ArkmeComposerAsyncScope }>()
  const preparationJobs = useRef(new Map<string, Promise<boolean>>())
  const stageControllers = useRef(new Set<AbortController>())
  const backgroundDirectUploadCacheRef = useRef(new Map<string, ArkmeUploadedAsset[]>())
  useEffect(() => {
    backgroundDirectUploadCacheRef.current.clear()
    return () => { backgroundDirectUploadCacheRef.current.clear() }
  }, [authenticatedAccountKey])
  const [preparingKeys, setPreparingKeys] = useState<Set<string>>(() => new Set())
  const [draftPreview, setDraftPreview] = useState<ArkmeContentBlock>()
  const fileTasks = useArkmeFileSendTasks(source?.sourceRef, authenticatedUserId, activeConversation)
  const fileTasksRef = useRef(fileTasks)
  fileTasksRef.current = fileTasks
  const [blockedSelfTaskScope, setBlockedSelfTaskScope] = useState<string>()
  const fileAdmissionScope = authenticatedAccountKey && source
    ? JSON.stringify([authenticatedAccountKey, arkmeSourceIdentityKey(source)]) : undefined
  // Keep only messages composed in this view until the authoritative row arrives.
  const liveTextSends = useMemo(() => new Map<string, ArkmeTimelineItem>(), [fileAdmissionScope, activeConversation])
  const fileAdmissions = useFileSendAdmissions()
  const visibleFileAdmissions = useMemo(() => fileAdmissions.filter(entry => entry.scope === fileAdmissionScope), [fileAdmissions, fileAdmissionScope])
  const visibleFileTasks = useMemo(() => {
    if (source?.kind === 'send_to_self' && blockedSelfTaskScope === conversationKey) return []
    if (!visibleFileAdmissions.length) return fileTasks.tasks
    const represented = new Set(fileTasks.tasks.map(task => task.recordUid))
    // The original bubble owns the display while the browser submission is in flight.
    const hasSend = conversationSendIndex(items)
    return [...fileTasks.tasks, ...visibleFileAdmissions.filter(entry => !represented.has(entry.task.recordUid) && !hasSend(entry.task.recordUid, entry.task.relationUid)).map(entry => ({
      ...entry.task, content: { sendAtMillis: entry.task.createdAtMillis },
    }))]
  }, [fileTasks.tasks, items, visibleFileAdmissions, source?.kind, blockedSelfTaskScope, conversationKey])
  useEffect(() => {
    if (fileAdmissionScope && visibleFileAdmissions.length && fileTasks.tasks.length) {
      forgetFileSendAdmissions(fileAdmissionScope, new Set(fileTasks.tasks.map(task => task.recordUid)))
    }
  }, [fileAdmissionScope, fileTasks.tasks, visibleFileAdmissions])
  const notifiedFileTasks = useRef(new Set<string>())
  const notifiedSupersededTasks = useRef(new Set<string>())
  useEffect(() => { setDraftPreview(undefined) }, [authenticatedUserId])
  useEffect(() => () => { for (const controller of stageControllers.current) controller.abort() }, [authenticatedUserId])
  const [busy, setBusy] = useState(false)
  const preparingFiles = arkmeAttachmentsPending(attachments)
  const preparingReeditFiles = activeRecordReeditComposer !== undefined
    && preparingKeys.has(arkmeRecordReeditPreparationKey(activeRecordReeditComposer))
  const composerFilesDisabled = activeRecordReeditComposer === undefined
    ? directAdmission.blocked
    : activeRecordReeditComposer.snapshot === undefined || preparingReeditFiles
      || activeRecordReeditComposer.loading || activeRecordReeditComposer.busy
  const composerTextDisabled = activeRecordReeditComposer === undefined ? composerFilesDisabled
    : activeRecordReeditComposer.busy || preparingReeditFiles
  const composerFileAddingDisabled = composerFilesDisabled || activeRecordReeditComposer?.snapshot?.maxAttachments === 0
  const messagePreparing = useMessagePreparing({
    source, accountScope: authenticatedAccountKey,
    enabled: activeConversation && activeRecordReeditComposer === undefined && !directAdmission.blocked,
    focused: composerInputFocused,
  })
  // Transport is per message.  It must never lock the next draft while a previous
  // message waits for the server, otherwise fast keyboard input is dropped.
  const archiveReadOnly = isArkmeDSHInputTopic(source) || isArkmeDSHInputTopic(selectedSource)
  const recordArchiveRevision = useSyncExternalStore(recordArchiveStore.subscribe, recordArchiveStore.getSnapshot, recordArchiveStore.getSnapshot)
  const activeTopicArchive = useArchiveState(activeConversation && source?.kind === 'topic' && !archiveReadOnly ? source.sourceRef : undefined)
  const archivingRecordUidsRef = useRef(new Set<string>())
  const [archivingRecordUids, setArchivingRecordUids] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    archivingRecordUidsRef.current.clear()
    setArchivingRecordUids(new Set())
  }, [authenticatedAccountKey, conversationKey])
  useSyncExternalStore(conversationSending.subscribe, conversationSending.getRevision, conversationSending.getRevision)
  const canSend = !dictationBusy && (activeRecordReeditComposer !== undefined || !composerExtensionTarget?.quote || quoteReplySupport.ready) && !conversationSending.has(composerDraftKey) && (activeRecordReeditComposer === undefined
    ? !archiveReadOnly && !directAdmission.blocked && (pendingArticle ? !pendingArticle.sending : arkmeComposerCanSend(draft, attachments.length + (composerDraftKey !== undefined && preparingKeys.has(composerDraftKey) ? 1 : 0), preparingFiles))
    : !activeRecordReeditComposer.busy
      && !activeRecordReeditComposer.conflict
      && !preparingReeditFiles
      && (activeRecordReeditComposer.textContent.trim() !== ''
        || activeRecordReeditComposer.attachments.length > 0 || activeRecordReeditComposer.snapshot?.hasVoice === true))
  const pendingComposerFocusDraftKeyRef = useRef<string>()
  const [compactNavigation, setCompactNavigation] = useState(false)
  const [submitBusy, setSubmitBusy] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const olderLoadRef = useRef({ preload: new ConversationHistoryPreload(), error: '' })
  const olderLoadError = olderLoadRef.current.error
  const [loadingNewer, setLoadingNewer] = useState(false)
  const [newerLoadFailure, setNewerLoadFailure] = useState<{ generation: number; windowRevision: number }>()
  const [newerAutoPaused, setNewerAutoPaused] = useState<{ generation: number; windowRevision: number }>()
  const [newerResumeRevision, setNewerResumeRevision] = useState(0)
  const newerPreloadRef = useRef(new ConversationHistoryPreload())
  const newerContinuationReadyRef = useRef<{ generation: number; windowRevision: number }>()
  const newerLoadTokenRef = useRef(0)
  const newerTailCatchupRef = useRef<{ sourceKey: string; sequence: number }>()
  const timelineCommitRevisionRef = useRef(0)
  const pendingNewerAfterRefreshRef = useRef<{ generation: number; windowRevision: number; manual: boolean }>()
  const pendingManualNewerRef = useRef<{ generation: number; windowRevision: number }>()
  const quoteNavigation = useMessageQuoteNavigation(`${authenticatedAccountKey}:${conversationKey}`)
  const [highlightedTargetUid, setHighlightedTargetUid] = useState('')
  const transientReactionHighlightRef = useRef(false)
  const calendarHighlightTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const pendingMessageHighlightRef = useRef<() => void>()
  useEffect(() => () => {
    clearTimeout(calendarHighlightTimerRef.current)
    pendingMessageHighlightRef.current?.()
  }, [conversationKey, authenticatedAccountKey])
  const highlightLocatedMessage = useCallback((body: HTMLElement, row: HTMLElement, uid: string, transient: boolean, expires: boolean) => {
    pendingMessageHighlightRef.current?.()
    clearTimeout(calendarHighlightTimerRef.current)
    const highlight = () => {
      transientReactionHighlightRef.current = transient
      const rowId = row.dataset.arkmeConversationRow ?? uid
      setHighlightedTargetUid(rowId)
      quoteNavigation.located(row, uid, body)
      if (expires) calendarHighlightTimerRef.current = setTimeout(() => {
        setHighlightedTargetUid(current => current === rowId ? '' : current)
      }, 2_000)
    }
    if (transient) pendingMessageHighlightRef.current = afterMessageVisible(body, row, highlight)
    else highlight()
  }, [quoteNavigation.located])
  const conversationTargetPagingRef = useRef({ revision: 0, generation: 0, pages: 0, aroundRequested: false })
  const conversationTargetLocatedRevisionRef = useRef(0)
  const conversationTargetAbortRef = useRef<AbortController>()
  const targetReactionAbortRef = useRef<AbortController>()
  const reactionLayoutCorrectionRef = useRef<(() => void) | undefined>()
  const [error, setError] = useState(initialAuth?.status === 'binding-required' ? t('error.binding.required') : '')
  const [timelineError, setTimelineError] = useState('')
  const conversationError = error || timelineError
  const openComposerLongArticleWindow = () => source ? openLongArticleWindow({
    ...source, sourceKey: conversationKey,
    displayName: selectedTeamIdentity ? `${source.displayName} · ${tr('我 · {v0}团队', { v0: selectedTeamIdentity.team.name })}` : source.displayName,
  }, undefined, false, selectedTeamComposition) : Promise.resolve(false)
  const createLongArticle = async () => {
    if (!source) return
    try {
      if (!await openComposerLongArticleWindow()) setLongArticleCreating(true)
    } catch (caught) { setError(errorMessage(caught)) }
  }
  const [agreed, setAgreed] = useState(true)
  const [loginMode, setLoginMode] = useState<ArkmeLoginMode>(initialAuth?.status === 'binding-required' ? 'phone' : 'jiwo')
  const [phone, setPhone] = useState('')
  const [smsCode, setSmsCode] = useState('')
  const [smsCountdown, setSmsCountdown] = useState(0)
  const [captchaId, setCaptchaId] = useState('')
  const [testLoginEnabled, setTestLoginEnabled] = useState(false)
  const [jiwoScanLoginEnabled, setJiwoScanLoginEnabled] = useState(false)
  const [testUserId, setTestUserId] = useState('')
  const [qr, setQr] = useState('')
  const conversationMemberSnapshot = useConversationMembers(authenticatedAccountKey, source, activeConversation)
  const conversationMembers = conversationMemberSnapshot.items
  const conversationJoinEvents = conversationMemberSnapshot.joinEvents
  const groupSelfRole = conversationMemberSnapshot.selfRole
  const [recallPolicyOpen, setRecallPolicyOpen] = useState(false)
  const [recallDetail, setRecallDetail] = useState<{ scope: string; target: RecallSnapshotTarget }>()
  const [worldDetail, setWorldDetail] = useState<{ timelineRecordRef: string; item: ArkmeWorldFeedItem }>()
  const recallScope = JSON.stringify([authenticatedAccountKey, conversationKey])
  const canOpenRecallPolicy = source?.accessKind !== 'team_delegation' && (source?.kind === 'group_chat'
    || source?.kind === 'private_chat' && unifiedWindow?.recallPolicyV1 === true)
  const latestRecallPolicy = recallPolicyOpen
    ? unifiedWindow?.events.findLast(event => event.kind === 'notice' && event.recallPolicy) : undefined
  const recallPolicyRevision = latestRecallPolicy?.kind === 'notice' && latestRecallPolicy.recallPolicy
    ? [latestRecallPolicy.eventId, latestRecallPolicy.recallPolicy.status, latestRecallPolicy.recallPolicy.version].join(':') : undefined
  useEffect(() => { setRecallPolicyOpen(false); setRecallDetail(undefined); setWorldDetail(undefined) }, [conversationKey, authenticatedAccountKey, activeConversation, hideSyncWindow])
  // Member reads own their feedback in the member panel; they must not insert
  // an unrelated banner into the message viewport or overwrite send failures.
  const [mentionTrigger, setMentionTrigger] = useState<ArkmeComposerMentionTrigger>()
  const mentionBots = useMentionBots(authenticatedAccountKey, source?.kind, source?.sourceRef, conversationKey, activeConversation, mentionTrigger !== undefined)
  const [hashTagTrigger, setHashTagTrigger] = useState<ArkmeHashTagTrigger>()
  const [hashTagMemory, setHashTagMemory] = useState<{ accountKey?: string; items: ArkmeRecordTagItem[] }>({ items: [] })
  const hashTagItems = hashTagMemory.accountKey === authenticatedAccountKey ? hashTagMemory.items : []
  const [hashTagLoading, setHashTagLoading] = useState(false)
  const [hashTagError, setHashTagError] = useState(false)
  const [hashTagRemote, setHashTagRemote] = useState<{ key: string; items: ArkmeRecordTagItem[] }>({ key: '', items: [] })
  const hashTagRetryRef = useRef<() => void>()
  const [hashTagCandidateIndex, setHashTagCandidateIndex] = useState(0)
  const [hashTagRefreshRevision, setHashTagRefreshRevision] = useState(0)
  const hashTagSuggestionListRef = useRef<HTMLDivElement | null>(null)
  const activeHashTagStartRef = useRef<number>()
  const dismissedHashTagStartRef = useRef<number>()
  const hashTagActive = hashTagTrigger !== undefined
  const hashTagQuery = hashTagTrigger?.query ?? ''
  const hashTagSearchKey = JSON.stringify([authenticatedAccountKey, conversationKey, hashTagQuery])
  useEffect(() => {
    // Candidate memory belongs to an account, never to a conversation. Clear it
    // only when the authenticated account changes or logs out.
    setHashTagMemory({ ...(authenticatedAccountKey === undefined ? {} : { accountKey: authenticatedAccountKey }), items: [] })
  }, [authenticatedAccountKey])
  const [memberMenu, setMemberMenu] = useState<{
    member: MemberActionTarget
    position: ArkmeMemberMenuPosition
    hoverAnchor?: HTMLElement
    hoverSide?: 'left' | 'right'
  }>()
  const [botMenu, setBotMenu] = useState<{
    identity: ArkmeBotAvatarIdentity
    position: { left: number; top: number }
    hoverAnchor?: HTMLElement
    hoverSide?: 'left' | 'right'
  }>()
  const [botProfile, setBotProfile] = useState<{
    identity: ArkmeBotAvatarIdentity
  }>()
  const [botRemovalTarget, setBotRemovalTarget] = useState<{ identity: ArkmeBotAvatarIdentity; bot: ArkmeGroupBotItem }>()
  const [botRecords, setBotRecords] = useState<{ identity: ArkmeBotAvatarIdentity; mode: ArkmeConversationMemberRecordMode }>()
  useEffect(() => authenticatedAccountKey ? reactionNotifications.acquire(authenticatedAccountKey) : undefined, [authenticatedAccountKey])
  const [reactionMenuRequest, setReactionMenuRequest] = useState<{ scope: string; occurrenceKey: string; toggle?: boolean }>()
  const [messageMenu, setMessageMenu] = useState<{
    renderKey: string
    left: number
    top: number
    anchor: HTMLElement
    selectedText: string | undefined
    recoveryTaskRef?: string
  }>()
  const [retryingFileTasks, setRetryingFileTasks] = useState<ReadonlySet<string>>(() => new Set())
  const [snapshot, setSnapshot] = useState<ArkmeMessageSnapshotDialogState>()
  const snapshotSessionSeqRef = useRef(0)
  const activeSnapshotSessionRef = useRef(0)
  if (!activeConversation || snapshot === undefined) activeSnapshotSessionRef.current = 0
  const [messageReportTarget, setMessageReportTarget] = useState<{item:ArkmeTimelineItem;sourceRef:string}>()
  const [messageWithdrawalTarget, setMessageWithdrawalTarget] = useState<{
    item: ArkmeTimelineItem; sourceRef: string; notice?: ChatRecallNotice | undefined
  }>()
  const [withdrawalSubmitting, setWithdrawalSubmitting] = useState(false)
  const [unavailableRecalls, setUnavailableRecalls] = useState<ReadonlySet<string>>(() => new Set())
  const recentRecall = useRef<{ sourceKey: string; generation: number; windowRevision: number;
    confirmedAt: number; notice: ChatRecallNotice }>()
  const worldPublishLayer = useWorldPublishHost({ accountKey: authenticatedAccountKey, navigationKey: `${ui.mode}:${conversationKey}:${ui.selectedBot?.botRef ?? ''}`,
    actorName: selfProfile?.displayName || selfProfile?.nickname || '我', actorAvatarRef: selfProfile?.avatarRef,
    onPublished: message => showMessageActionStatus(message) })
  useEffect(() => {
    if (!activeConversation || !ui.composerFocusRevision || ui.mode !== 'source' || !source || !(isArkmeSelfWorkspaceSource(source) || source.kind === 'private_chat')) return
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [activeConversation, ui.composerFocusRevision, ui.mode, source?.sourceRef])

  const [messageActionStatus, setMessageActionStatus] = useState('')
  const messageActionStatusTimerRef = useRef<number>()
  const forwardSuccessTimerRef = useRef<number>()
  const [selectMode, setSelectMode] = useState<{ sourceKey: string; selectedIds: Set<string> }>()
  const [nativeMessageActionBusy, setMessageActionBusy] = useState<'copy-link' | 'forward' | 'delete'>()
  const askDsh = useAskDsh(JSON.stringify([authenticatedAccountKey, conversationKey, [...(selectMode?.selectedIds ?? [])]]), () => {
    exitMessageSelectMode()
    arkmeUi.showHarness()
    onActivateSurface?.()
  })
  const [recordDeletion, setRecordDeletion] = useState<{ scopeKey: string; sourceRef: string; items: ArkmeTimelineItem[] }>()
  const [topicAssignment, setTopicAssignment] = useState<{
    scopeKey: string; source: ArkmeSourceItem; items: ArkmeTimelineItem[]; assignmentRefs: string[]; itemUids: string[]; anchor: HTMLElement | undefined; currentTopicKey?: string
  }>()
  const recordMutations = useMemo(() => recordMutationFeedback(authenticatedAccountKey ?? 'logged-out'), [authenticatedAccountKey])
  const recordMutationSnapshot = useSyncExternalStore(recordMutations.subscribe, recordMutations.getSnapshot, recordMutations.getSnapshot)
  const topicAssignmentScopeKey = `${authenticatedAccountKey ?? ''}:${conversationOverlayKey}`
  const stickerPackUiState = useArkmeStickerPackStore()
  useEffect(() => { arkmeStickerPackStore.reset() }, [authenticatedAccountKey])
  const [subscribedStickerPacks, setSubscribedStickerPacks] = useState<{
    accountKey: string | undefined
    items: StickerPackSubscriptionItem[]
  }>({ accountKey: authenticatedAccountKey, items: [] })
  const [stickerPackItemsById, setStickerPackItemsById] = useState<{
    accountKey: string | undefined
    itemsById: Record<string, StickerPackItem[]>
  }>({ accountKey: authenticatedAccountKey, itemsById: {} })
  const stickerPackSuggestCacheRef = useRef<{
    accountKey: string | undefined
    loadedSubscriptionsRevision: number
    subscriptions: StickerPackSubscriptionItem[]
    itemsByPackId: Map<string, { version: string; items: StickerPackItem[] }>
  }>({
    accountKey: undefined,
    loadedSubscriptionsRevision: -1,
    subscriptions: [],
    itemsByPackId: new Map(),
  })
  const [stickerSuggestSending, setStickerSuggestSending] = useState(false)
  const stickerSuggestSendingRef = useRef(false)

  useEffect(() => {
    if (stickerPackSuggestCacheRef.current.accountKey !== authenticatedAccountKey) {
      stickerPackSuggestCacheRef.current = {
        accountKey: authenticatedAccountKey,
        loadedSubscriptionsRevision: -1,
        subscriptions: [],
        itemsByPackId: new Map(),
      }
      setSubscribedStickerPacks({ accountKey: authenticatedAccountKey, items: [] })
      setStickerPackItemsById({ accountKey: authenticatedAccountKey, itemsById: {} })
    }
  }, [authenticatedAccountKey])

  useEffect(() => {
    if (!active || !activeConversation || !sourceIsChat || authenticatedAccountKey === undefined) return
    if (timelineStateKey !== conversationKey || timelineLoadingKey === conversationKey) return
    const cache = stickerPackSuggestCacheRef.current
    const expectedAccountKey = authenticatedAccountKey
    const targetRevision = stickerPackUiState.subscriptionsRevision
    const needsSubscriptionsFetch = cache.accountKey !== expectedAccountKey
      || cache.loadedSubscriptionsRevision !== targetRevision
    const findPacksNeedingPreheat = (packs: readonly StickerPackSubscriptionItem[]): StickerPackSubscriptionItem[] =>
      packs.filter(pack => {
        if (pack.availability_status !== 'available') return false
        if (Array.isArray(pack.stickers) && pack.stickers.length > 0) return false
        const cached = stickerPackSuggestCacheRef.current.itemsByPackId.get(pack.pack_id)
        return cached === undefined || cached.version !== (pack.pack_version ?? '')
      })
    if (!needsSubscriptionsFetch && findPacksNeedingPreheat(cache.subscriptions).length === 0) {
      return
    }
    const controller = new AbortController()
    const syncCachedItemsState = () => {
      const nextItemsById: Record<string, StickerPackItem[]> = {}
      for (const [packId, entry] of stickerPackSuggestCacheRef.current.itemsByPackId) {
        if (entry.items.length > 0) nextItemsById[packId] = entry.items
      }
      setStickerPackItemsById({ accountKey: expectedAccountKey, itemsById: nextItemsById })
    }
    void (async () => {
      try {
        let currentSubscriptions = stickerPackSuggestCacheRef.current.subscriptions
        if (needsSubscriptionsFetch) {
          const raw = await callArkme<StickerPackSubscriptionsListResponse>(
            'sticker-packs.subscriptions.list',
            undefined,
            controller.signal,
          )
          if (controller.signal.aborted || stickerPackSuggestCacheRef.current.accountKey !== expectedAccountKey) return
          const normalized = normalizeSubscribedStickerPacks(raw)
          currentSubscriptions = normalized
          stickerPackSuggestCacheRef.current.subscriptions = normalized
          stickerPackSuggestCacheRef.current.loadedSubscriptionsRevision = targetRevision
          setSubscribedStickerPacks({ accountKey: expectedAccountKey, items: normalized })

          // Keep itemsByPackId strictly aligned with active summary-only subscriptions so
          // removed or version-bumped packs are pruned and cleanly re-preheated if re-added.
          const activeVersionByPackId = new Map<string, string>()
          for (const pack of normalized) {
            if (pack.availability_status === 'available' && (!Array.isArray(pack.stickers) || pack.stickers.length === 0)) {
              activeVersionByPackId.set(pack.pack_id, pack.pack_version ?? '')
            }
          }
          let pruned = false
          for (const [packId, entry] of stickerPackSuggestCacheRef.current.itemsByPackId) {
            const expectedVersion = activeVersionByPackId.get(packId)
            if (expectedVersion === undefined || entry.version !== expectedVersion) {
              stickerPackSuggestCacheRef.current.itemsByPackId.delete(packId)
              pruned = true
            }
          }
          if (pruned) syncCachedItemsState()
        }

        // Lightly preheat full sticker items for all available subscribed packs that omit inline `stickers`,
        // using bounded concurrency instead of truncating subscriptions beyond an arbitrary count.
        const missingPacks = findPacksNeedingPreheat(currentSubscriptions)
        if (missingPacks.length === 0) return
        let nextIndex = 0
        const workerCount = Math.min(3, missingPacks.length)
        const preheatWorker = async () => {
          while (!controller.signal.aborted && stickerPackSuggestCacheRef.current.accountKey === expectedAccountKey) {
            const index = nextIndex
            nextIndex += 1
            if (index >= missingPacks.length) return
            const pack = missingPacks[index]
            if (pack === undefined) return
            const expectedVersion = pack.pack_version ?? ''
            const existing = stickerPackSuggestCacheRef.current.itemsByPackId.get(pack.pack_id)
            if (existing !== undefined && existing.version === expectedVersion) continue
            try {
              const detail = await callArkme<StickerPackDetailResponse>(
                'sticker-packs.detail',
                {
                  pack_id: pack.pack_id,
                  ...(expectedVersion === '' ? {} : { pack_version: expectedVersion }),
                },
                controller.signal,
              )
              if (controller.signal.aborted || stickerPackSuggestCacheRef.current.accountKey !== expectedAccountKey) return
              const stillSubscribed = stickerPackSuggestCacheRef.current.subscriptions.some(
                sub => sub.pack_id === pack.pack_id
                  && sub.availability_status === 'available'
                  && (sub.pack_version ?? '') === expectedVersion,
              )
              if (!stillSubscribed) continue
              const packItems = detail.visibility_outcome === 'full' && Array.isArray(detail.manifest?.items)
                ? detail.manifest.items
                : []
              stickerPackSuggestCacheRef.current.itemsByPackId.set(pack.pack_id, {
                version: expectedVersion,
                items: packItems,
              })
              if (packItems.length > 0) {
                syncCachedItemsState()
              }
            } catch {
              // Leave pack uncached so transient failures automatically retry on re-entering chat or next sync.
            }
          }
        }
        await Promise.all(Array.from({ length: workerCount }, () => preheatWorker()))
      } catch {
        // Subscription preload is additive and must not interrupt chat messaging.
      }
    })()
    return () => { controller.abort() }
  }, [active, activeConversation, sourceIsChat, conversationKey, authenticatedAccountKey, stickerPackUiState.subscriptionsRevision, timelineStateKey, timelineLoadingKey])
  const activeMessageMutationScope = useRef(topicAssignmentScopeKey)
  activeMessageMutationScope.current = topicAssignmentScopeKey
  const personalDeletionRunning = useRef(false)
  const messageActionBusy = askDsh.busy ? 'ask-dsh' : nativeMessageActionBusy
  const deletionMotionRef = useRef<MessageDeletionMotion>()
  useLayoutEffect(() => () => { deletionMotionRef.current?.cancel(); deletionMotionRef.current = undefined }, [topicAssignmentScopeKey, activeConversation, active])
  useEffect(() => { setRecordDeletion(undefined) }, [topicAssignmentScopeKey, activeConversation, active])
  useEffect(() => { setTopicAssignment(undefined) }, [topicAssignmentScopeKey])

  type NativeForwardRequest = {
    preview: LocalForwardPreview
    delivery: NativeForwardDelivery
    signal: AbortSignal
    finish(result: NativeForwardResult): void
  }
  const nativeForwardRequestRef = useRef<NativeForwardRequest>()
  const [forwardTargetPicker, setForwardTargetPicker] = useState<{
    native?: NativeForwardRequest
    sourceAttempt?: SourceForwardAttempt
    sourceKey: string
    itemUids: string[]
    items: ArkmeTimelineItem[]
    selectedTargetKeys: string[]
    representations?:Record<string,TeamGroupIdentity>
    keyword: string
    commentText: string
    sendError: string
  }>()
  const forwardPickerOpen = forwardTargetPicker !== undefined
  const forwardDirectory = useForwardTargetDirectory(authenticatedAccountKey, forwardPickerOpen && !forwardTargetPicker?.sourceAttempt)
  const needsChatDirectory = activeConversation && detailState?.kind === 'success'
  const chatDirectory = useSyncExternalStore(
    needsChatDirectory ? arkmeChatDirectory.subscribe : NOOP_SUBSCRIBE,
    () => needsChatDirectory ? arkmeChatDirectory.getSnapshot() : EMPTY_CHAT_DIRECTORY_SNAPSHOT,
    () => EMPTY_CHAT_DIRECTORY_SNAPSHOT,
  )
  const [forwardSuccessFeedback, setForwardSuccessFeedback] = useState<{
    message: string
    targets: ArkmeSourceItem[]
  }>()
  const [memberProfile, setMemberProfile] = useState<MemberActionTarget>()
  const [memberEventProfile, setMemberEventProfile] = useState<{ scope:string; event:ArkmeMemberEvent }>()
  const [memberEventWindowRevision, setMemberEventWindowRevision] = useState(0)
  const [memberRemovalTarget, setMemberRemovalTarget] = useState<ArkmeConversationMemberItem>()
  const [memberRecords, setMemberRecords] = useState<{
    member: MemberActionTarget
    mode: ArkmeConversationMemberRecordMode
  }>()
  const loadedBotRecords = useMemo(() => botRecords === undefined || timelineStateKey !== conversationKey
    ? [] : arkmeLoadedBotRecords(items, botRecords.identity.directoryKey, botRecords.mode),
  [botRecords, conversationKey, items, timelineStateKey])
  const memberWorldAbortRef = useRef<AbortController>()
  useEffect(() => () => { memberWorldAbortRef.current?.abort(); memberWorldAbortRef.current = undefined }, [activeConversation, authenticatedAccountKey, conversationKey])
  const privateChatAbortRef = useRef<AbortController>()
  const [privateChatBusy, setPrivateChatBusy] = useState(false)
  const [memberContactError, setMemberContactError] = useState('')

  useEffect(() => {
    privateChatAbortRef.current?.abort()
    privateChatAbortRef.current = undefined
    setPrivateChatBusy(false)
    return () => {
      privateChatAbortRef.current?.abort()
      privateChatAbortRef.current = undefined
    }
  }, [activeConversation, authenticatedUserId, conversationKey])
  const closeMemberProfile = useCallback(() => {
    privateChatAbortRef.current?.abort()
    privateChatAbortRef.current = undefined
    setPrivateChatBusy(false); setMemberContactError('')
    setMessageActionStatus(old => old === tr('正在打开私聊…') ? '' : old)
    setMemberProfile(undefined)
  }, [])

  useEffect(() => {
    if (!activeConversation) return
    setMemberMenu(undefined)
    setBotMenu(undefined)
    setBotProfile(undefined)
    setBotRemovalTarget(undefined)
    setBotRecords(undefined)
    setMemberProfile(undefined)
    setMemberRemovalTarget(undefined)
    setMemberRecords(undefined)
    setSnapshot(undefined)
    setMessageReportTarget(undefined)
    setMessageWithdrawalTarget(undefined)
    setWithdrawalSubmitting(false)
    setUnavailableRecalls(new Set())
    recentRecall.current = undefined
  }, [activeConversation, authenticatedAccountKey, conversationKey, source?.kind, source?.sourceRef, hideSyncWindow])

  useEffect(() => {
    if (!activeConversation || authenticatedAccountKey === undefined || authenticatedUserId === undefined || source === undefined || !hashTagActive) return
    const controller = new AbortController()
    const localItems = arkmeMergeHashTagSuggestions([], items)
    setHashTagMemory(current => ({ accountKey: authenticatedAccountKey, items: arkmeReconcileHashTagSuggestionSnapshots(
      current.accountKey === authenticatedAccountKey ? current.items : [], localItems,
    ) }))
    setHashTagRemote({ key: hashTagSearchKey, items: [] })
    setHashTagError(false)
    setHashTagLoading(true)
    let inFlight = false
    // Each query/account owns its controller. Even transports that
    // ignore abort cannot publish an old response into the new candidate list.
    const loadTags = () => {
      if (inFlight || controller.signal.aborted) return
      inFlight = true
      setHashTagLoading(true)
      setHashTagError(false)
      void callArkme<ArkmeRecordTagList>('records.tags.list', {
        query: hashTagQuery, limit: 100,
      }, controller.signal).then(snapshot => {
        if (controller.signal.aborted) return
        setHashTagRemote({ key: hashTagSearchKey, items: snapshot.items })
      }).catch(caught => {
        if (controller.signal.aborted) return
        setHashTagError(true)
        console.warn('dsh-arkme: hashtag refresh failed', errorMessage(caught))
      }).finally(() => {
        inFlight = false
        if (!controller.signal.aborted) setHashTagLoading(false)
      })
    }
    hashTagRetryRef.current = loadTags
    const timer = window.setTimeout(loadTags, 200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      hashTagRetryRef.current = undefined
    }
  }, [activeConversation, authenticatedAccountKey, authenticatedUserId, conversationKey, hashTagActive, hashTagQuery, hashTagSearchKey, hashTagRefreshRevision, source?.sourceRef])

  useEffect(() => () => {
    if (messageActionStatusTimerRef.current !== undefined) window.clearTimeout(messageActionStatusTimerRef.current)
    if (forwardSuccessTimerRef.current !== undefined) window.clearTimeout(forwardSuccessTimerRef.current)
    if (recordReeditHighlightTimerRef.current !== undefined) window.clearTimeout(recordReeditHighlightTimerRef.current)
  }, [])

  useEffect(() => {
    if (!active || selectMode?.sourceKey === conversationKey) return
    const pendingDraftKey = pendingComposerFocusDraftKeyRef.current
    if (pendingDraftKey === undefined || busy) return
    if (pendingDraftKey !== composerDraftKey) {
      pendingComposerFocusDraftKeyRef.current = undefined
      return
    }
    pendingComposerFocusDraftKeyRef.current = undefined
    const frame = requestAnimationFrame(() => {
      const activeElement = document.activeElement
      restoreArkmeComposerFocus(
        textareaRef.current,
        activeElement,
        document.body,
        activeElement !== null && composerRef.current?.contains(activeElement) === true,
      )
    })
    return () => { cancelAnimationFrame(frame) }
  }, [active, busy, composerDraftKey, conversationKey, selectMode?.sourceKey])

  useEffect(() => {
    let active = true
    setSelfProfile(current => current?.userId === authenticatedUserId ? current : undefined)
    if (!activeConversation && ui.mode !== 'world' && ui.mode !== 'extensions') return () => { active = false }
    if (authenticatedUserId === undefined) return () => { active = false }
    void callArkme<ArkmeUserProfileSnapshot>('user.profile')
      .then(async snapshot => snapshot.profile === null
        ? await callArkme<ArkmeUserProfileSnapshot>('user.profile.refresh')
        : snapshot)
      .then(snapshot => {
        if (active && snapshot.profile?.userId === authenticatedUserId) setSelfProfile(snapshot.profile)
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [activeConversation, authenticatedUserId, ui.mode, selfProfileRevision])

  useEffect(() => {
    if (ui.mode !== 'contact-add' || typeof document === 'undefined') return
    const closeFromKeyboard = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') arkmeUi.showConversations()
    }
    document.addEventListener('keydown', closeFromKeyboard)
    return () => { document.removeEventListener('keydown', closeFromKeyboard) }
  }, [ui.mode])


  useEffect(() => {
    if (highlightedTargetUid === '' || typeof document === 'undefined') return
    const clearHighlightedTargetFromOutside = (event: PointerEvent) => {
      if (event.button !== 0) return
      const eventTarget = event.target as (EventTarget & {
        closest?: (selectors: string) => { getAttribute: (name: string) => string | null } | null
      }) | null
      const clickedTargetUid = eventTarget
        ?.closest?.('[data-arkme-conversation-row]')
        ?.getAttribute('data-arkme-conversation-row')
      if (clickedTargetUid === highlightedTargetUid) return
      setHighlightedTargetUid('')
    }
    document.addEventListener('pointerdown', clearHighlightedTargetFromOutside, true)
    return () => {
      document.removeEventListener('pointerdown', clearHighlightedTargetFromOutside, true)
    }
  }, [highlightedTargetUid])

  const qrRequestStartedRef = useRef(false)
  const qrFlowRevisionRef = useRef(0)
  const currentJiwoAttemptRef = useRef<string>()
  const selectedLoginModeRef = useRef<ArkmeLoginMode>()
  const [viewportPersistence] = useState(() => new ConversationViewportPersistence(undefined, {
    read: (accountKey, surface, signal) => callArkme('conversation.viewport.read', { accountKey, surface }, signal),
    write: (accountKey, surface, entries) => callArkme('conversation.viewport.write', { accountKey, surface, entries }, AbortSignal.timeout(5000)),
  }))
  const conversationCacheRef = useRef(new ArkmeConversationMemoryCache(20, viewportPersistence))
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    window.addEventListener('pagehide', viewportPersistence.flush)
    return () => { window.removeEventListener('pagehide', viewportPersistence.flush); viewportPersistence.flush() }
  }, [viewportPersistence])
  const messageMerge = useMemo(
    () => new ArkmeConversationMessageMergeOwner(),
    [authenticatedAccountKey],
  )
  const applySupersededSend = useCallback((
    targetSourceKey: string,
    originalUid: string,
    supersededResult: Pick<ArkmeSourceSendResult, 'itemUid' | 'status' | 'recordVersion'>,
    updateVisibleItems: boolean,
  ): boolean => {
    let mutated = false
    const cachedTimeline = conversationCacheRef.current.getTimeline(targetSourceKey)
    if (cachedTimeline !== undefined) {
      const nextCachedItems = messageMerge.settleSuperseded(targetSourceKey, originalUid, supersededResult, cachedTimeline.items)
      if (nextCachedItems.length !== cachedTimeline.items.length) {
        mutated = true
        conversationCacheRef.current.storeTimeline(targetSourceKey, {
          ...cachedTimeline,
          items: nextCachedItems,
        })
      }
    } else {
      messageMerge.settleSuperseded(targetSourceKey, originalUid, supersededResult, [])
    }
    if (updateVisibleItems) {
      setTimelineView(current => {
        if (current.sourceKey !== targetSourceKey) return current
        const nextItems = messageMerge.settleSuperseded(targetSourceKey, originalUid, supersededResult, current.items)
        return nextItems.length === current.items.length ? current : { ...current, items: nextItems }
      })
    }
    return mutated
  }, [messageMerge])
  const removeUnconfirmedLocalSend = useCallback((
    targetSourceKey: string,
    localIdentity: Pick<ArkmeTimelineItem, 'itemUid' | 'isMe' | 'timelineOrderTie'>,
    options: { onlyWithFailure?: boolean } = {},
  ) => {
    const matchesUnconfirmed = (entry: ArkmeTimelineItem): boolean => (
      entry.timelineEventId === undefined
      && entry.status !== 1
      && (!options.onlyWithFailure || conversationMessageSendFailure(entry) !== undefined)
      && matchesConversationSend(localIdentity, entry)
    )
    const cachedTimeline = conversationCacheRef.current.getTimeline(targetSourceKey)
    if (cachedTimeline !== undefined) {
      const nextCachedItems = cachedTimeline.items.filter(entry => !matchesUnconfirmed(entry))
      if (nextCachedItems.length !== cachedTimeline.items.length) {
        conversationCacheRef.current.storeTimeline(targetSourceKey, {
          ...cachedTimeline,
          items: nextCachedItems,
        })
      }
    }
    setTimelineView(current => {
      if (current.sourceKey !== targetSourceKey) return current
      const nextItems = current.items.filter(entry => !matchesUnconfirmed(entry))
      return nextItems.length === current.items.length ? current : { ...current, items: nextItems }
    })
  }, [])
  const cacheAccountKeyRef = useRef<string>()
  useEffect(() => {
    if (!authenticatedAccountKey) return
    return registerConversationWindowContent(authenticatedAccountKey, sourceKey => {
      if (cacheAccountKeyRef.current !== authenticatedAccountKey) return
      if (active && sourceKey === conversationKey && bodyRef.current) {
        conversationCacheRef.current.storeViewport(sourceKey, arkmeConversationViewport(bodyRef.current))
      }
      const content = readConversationWindowContent(conversationCacheRef.current, sourceKey)
      return content && selfProfile?.avatarRef.trim() ? {...content, selfAvatarRef: selfProfile.avatarRef.trim()} : content
    }, sourceKey => {
      if (cacheAccountKeyRef.current !== authenticatedAccountKey) return undefined
      return conversationCacheRef.current.getUnreadFallbackGuard(sourceKey)
    })
  }, [active, authenticatedAccountKey, conversationKey, selfProfile?.avatarRef])
  const timelineGenerationRef = useRef(0)
  const timelineWindowRevisionRef = useRef(0)
  const timelineWatermarksRef = useRef(new ConversationTimelineWatermarkTracker())
  const accountKeyRef = useRef(authenticatedAccountKey)
  accountKeyRef.current = authenticatedAccountKey
  const watermarkScopeKey = (sourceKey: string) => `${accountKeyRef.current ?? 'logged-out'}:${sourceKey}`
  const pendingTimelineReconcile = (
    targetSourceKey: string,
    canonicalChatSourceKey: string | undefined,
    tailOnly: boolean,
  ) => timelineWatermarksRef.current.evaluateReconcile(
    watermarkScopeKey(targetSourceKey),
    tailOnly,
    arkmeChatTimelineDelta.getSnapshotForSource(targetSourceKey),
    arkmeInterwovenInvalidation.getSnapshotForSource(targetSourceKey, canonicalChatSourceKey),
  )
  const selfPrivacySettledRevisionRef = useRef(arkmeUi.getSelfPrivacyRevision())
  const selfPrivacyVerifiedSourceRef = useRef<{ sourceKey: string; revision: number }>()
  const renderedTimelineItemUidsRef = useRef<string[]>([])
  renderedTimelineItemUidsRef.current = timelineView.sourceKey === conversationKey
    ? timelineView.items.map(item => item.itemUid)
    : []
  useEffect(() => {
    selfPrivacySettledRevisionRef.current = arkmeUi.getSelfPrivacyRevision()
    selfPrivacyVerifiedSourceRef.current = undefined
  }, [authenticatedAccountKey])
  const timelineForegroundRef = useRef({ key: '', revision: -1 })
  const entryRetryRef = useRef<string>()
  const entryClickRef = useRef<{ key: string; at: number }>()
  const entryTraceRef = useRef<ReturnType<typeof traceConversationEntry>>()
  const timelineRequestsRef = useRef(new Map<'initial' | 'older' | 'newer' | 'refresh', {
    controller: AbortController
    requestKey: string
    returnToLatest: boolean
    invalidationRevision: number
    interwovenRevision: number
    latestSequence: number
    projectionRevision: number
    scheduledReason?: ScheduledTimelineRefreshReason
  }>())
  const scheduledTimelineRefreshRef = useRef<() => void>(() => {})
  const liveTimelineTail = useMemo(() => new UnifiedTimelineLiveTail(), [authenticatedAccountKey, conversationKey])
  const readAckQueue = useMemo(() => new ConversationReadAckQueue(), [authenticatedAccountKey, conversationKey, activeConversation])
  useEffect(() => () => { readAckQueue.close() }, [readAckQueue])
  const activeWatermarkScopeKeyRef = useRef(watermarkScopeKey(conversationKey))
  activeWatermarkScopeKeyRef.current = watermarkScopeKey(conversationKey)
  const rawTimelineRefreshScheduler = useMemo(() => new TimelineRefreshScheduler(() => scheduledTimelineRefreshRef.current()), [])
  const timelineRefreshScheduler = useMemo(() => ({
    request(delayMillis?: number): void {
      timelineWatermarksRef.current.scheduleRefreshReason(activeWatermarkScopeKeyRef.current, 'other')
      rawTimelineRefreshScheduler.request(delayMillis)
    },
    requeuePreservingReason(delayMillis?: number): void {
      rawTimelineRefreshScheduler.request(delayMillis)
    },
    requestMemberProfile(scopeKey: string): boolean {
      if (!timelineWatermarksRef.current.scheduleRefreshReason(scopeKey, 'member-profile')) return false
      rawTimelineRefreshScheduler.request()
      return true
    },
    retry(key: string, reason: 'member-profile' | 'other' = 'other'): boolean {
      const accepted = rawTimelineRefreshScheduler.retry(key)
      if (accepted) timelineWatermarksRef.current.scheduleRefreshReason(activeWatermarkScopeKeyRef.current, reason)
      return accepted
    },
    begin(consumesRefresh: boolean): () => void {
      return rawTimelineRefreshScheduler.begin(consumesRefresh)
    },
    reset(): void {
      rawTimelineRefreshScheduler.reset()
      timelineWatermarksRef.current.clearScheduledRefreshReason()
    },
  }), [rawTimelineRefreshScheduler])
  useLayoutEffect(() => {
    timelineRefreshScheduler.reset()
    return () => {
      timelineRefreshScheduler.reset()
      timelineGenerationRef.current += 1
      for (const request of timelineRequestsRef.current.values()) request.controller.abort()
      timelineRequestsRef.current.clear()
      conversationTargetAbortRef.current?.abort()
      targetReactionAbortRef.current?.abort()
      targetReactionAbortRef.current = undefined
      reactionLayoutCorrectionRef.current?.()
      reactionLayoutCorrectionRef.current = undefined
    }
  }, [timelineRefreshScheduler, authenticatedAccountKey, conversationKey, activeConversation, notificationActivationRevision])
  const pendingViewportRestoreRef = useRef<ArkmeConversationViewportRestore>()
  useEffect(() => longArticleWindowBridge()?.onCreated(receipt => {
    if (receipt.accountKey !== authenticatedAccountKey) return
    if (!receipt.article) messageMerge.retain(receipt.sourceKey, receipt.item)
    if (receipt.sourceKey === conversationKey) {
      pendingViewportRestoreRef.current = { sourceKey: conversationKey, viewport: undefined }
      setItems(current => receipt.article?.mode === 'existing'
        ? current.map(item => item.itemUid === receipt.item.itemUid ? { ...item, ...receipt.item } : item)
        : mergeItems(current, [receipt.item]))
    }
    arkmeUi.recordChanged()
    void arkmeChatDirectory.refreshRoot({ force: true, silent: true }).catch(() => {})
  }), [authenticatedAccountKey, conversationKey, messageMerge, setItems])
  const viewportRestoreIntentRef = useRef<boolean>()
  const unreadLocateReadScope = useRef<string>()
  const visibleUnreadLocateKey = `${authenticatedAccountKey}:${conversationKey}`
  const [unreadMarker, setUnreadMarker] = useState<{ scope: string; sequence: number; through: number }>()
  const [unreadFallbackGuard, setUnreadFallbackGuard] = useState<{ scope: string; through?: number | undefined }>()
  const unreadFallbackGuardRef = useRef<{ scope: string; through?: number | undefined }>()
  const activateUnreadFallbackGuard = useCallback((scope: string, through: number | undefined) => {
    const stored = through !== undefined ? { through } : {}
    conversationCacheRef.current.setUnreadFallbackGuard(conversationKey, stored)
    const next = { scope, ...stored }
    unreadFallbackGuardRef.current = next
    setUnreadFallbackGuard(next)
  }, [conversationKey])
  const clearUnreadFallbackGuard = useCallback((scope?: string) => {
    if (scope !== undefined && unreadFallbackGuardRef.current?.scope !== scope
      && conversationCacheRef.current.getUnreadFallbackGuard(conversationKey) === undefined) return
    conversationCacheRef.current.setUnreadFallbackGuard(conversationKey, undefined)
    unreadFallbackGuardRef.current = undefined
    setUnreadFallbackGuard(undefined)
  }, [conversationKey])
  const unreadEntryAttempt = useRef<string>()
  const unreadEntryInFlightRef = useRef<{ scope: string; generation: number }>()
  const firstUnreadRequest = useRef<AbortController>()
  const unreadSelectionInFlight = useRef<typeof ui.conversationUnreadSelection>()
  const pendingUnreadSyncResetLatestRef = useRef<{ scope: string; key: string; generation: number; started: boolean }>()
  const pendingConversationTargetLocateRef = useRef<{
    sourceKey: string
    itemUid: string
    recordOwnerUserId?: RecordOwnerId | undefined
    revision: number
    momentId?: string
    contextRef?: string
    systemRef?: string
    transientHighlight?: boolean
    firstUnread?: boolean
    sequence?: number | undefined
    fallbackThrough?: number | undefined
    commitRevision?: number | undefined
  }>()
  const interwovenRequestRef = useRef<AbortController>()
  const interwovenGenerationRef = useRef(0)
  const detailRequestRef = useRef<AbortController>()
  const detailRequestMomentRef = useRef('')
  const momentRelatedRequestRef = useRef<AbortController>()
  const momentRelatedDetailRequestRef = useRef<AbortController>()
  const momentRelatedGenerationRef = useRef(0)
  const snapshotRefreshControllerRef = useRef<ArkmeMessageSnapshotRefreshController>()
  const snapshotRefreshController = () => {
    snapshotRefreshControllerRef.current ??= new ArkmeMessageSnapshotRefreshController()
    return snapshotRefreshControllerRef.current
  }
  const copyLinkDetailRequestRef = useRef<AbortController>()
  const copyLinkDetailScopeRef = useRef({ sending: false })
  const forwardPickerScopeRef = useRef<AbortController>()
  const forwardPickerOriginRef = useRef<'native' | 'chat' | 'personal'>()
  const forwardSubmissionScopeRef = useRef({ sending: false, commands:new Map<string,{fingerprint:string;recordUid:string;relationUid:string;sendAtMillis:number}>() })
  const copyLinkRefreshTimerRef = useRef<number>()
  const lastReadAckRef = useRef<{ queue: ConversationReadAckQueue; sequence: number; failed: boolean }>()
  const bindingNotifiedUserIdRef = useRef<number | undefined>()
  const ignoreStaleBindingAuthRef = useRef(false)
  useEffect(() => {
    if (activeConversation) return
    timelineGenerationRef.current += 1
    timelineWindowRevisionRef.current += 1
    olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
    newerPreloadRef.current = new ConversationHistoryPreload()
    newerTailCatchupRef.current = undefined
    pendingNewerAfterRefreshRef.current = undefined
    pendingManualNewerRef.current = undefined
    setLoadingOlder(false)
    setLoadingNewer(false)
    for (const request of timelineRequestsRef.current.values()) request.controller.abort()
    timelineRequestsRef.current.clear()
    conversationTargetAbortRef.current?.abort()
    conversationTargetAbortRef.current = undefined
    targetReactionAbortRef.current?.abort()
    targetReactionAbortRef.current = undefined
    reactionLayoutCorrectionRef.current?.()
    reactionLayoutCorrectionRef.current = undefined
    unreadLocalPreviewAbortRef.current?.abort()
    unreadLocalPreviewAbortRef.current = undefined
    unreadLocateUserScrolledRef.current = { scopeKey: '', scrolled: false }
    setUnreadLocateBanner(undefined)
    setRestoringSavedViewportKey('')
    conversationTargetPagingRef.current = {
      revision: 0,
      generation: timelineGenerationRef.current,
      pages: 0,
      aroundRequested: false,
    }
    pendingConversationTargetLocateRef.current = undefined
    const priorUnreadEntryInFlight = unreadEntryInFlightRef.current
    const priorPendingSyncResetLatest = pendingUnreadSyncResetLatestRef.current
    unreadEntryInFlightRef.current = undefined
    pendingUnreadSyncResetLatestRef.current = undefined
    setHighlightedTargetUid('')
    interwovenGenerationRef.current += 1
    interwovenRequestRef.current?.abort()
    interwovenRequestRef.current = undefined
    detailRequestRef.current?.abort()
    detailRequestRef.current = undefined
    momentRelatedGenerationRef.current += 1
    momentRelatedRequestRef.current?.abort()
    momentRelatedRequestRef.current = undefined
    momentRelatedDetailRequestRef.current?.abort()
    momentRelatedDetailRequestRef.current = undefined
    relatedGenerationRef.current += 1
    relatedPageAbortRef.current?.abort()
    relatedPageAbortRef.current = undefined
    for (const controller of stageControllers.current) controller.abort()
    snapshotRefreshControllerRef.current?.close()
    copyLinkDetailRequestRef.current?.abort()
    copyLinkDetailRequestRef.current = undefined
    copyLinkDetailScopeRef.current = { sending: false }
    forwardSubmissionScopeRef.current = { sending: false, commands:new Map() }
    forwardPickerScopeRef.current?.abort()
    forwardPickerScopeRef.current = undefined
    forwardPickerOriginRef.current = undefined
    if (copyLinkRefreshTimerRef.current !== undefined) {
      window.clearTimeout(copyLinkRefreshTimerRef.current)
      copyLinkRefreshTimerRef.current = undefined
    }
    if (messageActionStatusTimerRef.current !== undefined) {
      window.clearTimeout(messageActionStatusTimerRef.current)
      messageActionStatusTimerRef.current = undefined
    }
    if (forwardSuccessTimerRef.current !== undefined) {
      window.clearTimeout(forwardSuccessTimerRef.current)
      forwardSuccessTimerRef.current = undefined
    }
    setDraftPreview(undefined)
    setLongArticleCreating(false)
    setArticlePickerScope(undefined)
    const reeditTarget = recordReeditComposerRef.current
    if (reeditTarget !== undefined) {
      persistRecordReeditBeforeContextExit(reeditTarget, () => !activeConversationRef.current)
    }
    setAddMenuOpen(false)
    setMentionTrigger(undefined)
    setRelatedMenuOpen(false)
    setRelatedPanelOpen(false)
    setRelatedDetail(undefined)
    setGroupMembersOpen(false)
    setDrawer(undefined)
    setDetailTarget({ itemUid: '' })
    setDetailBackStack([])
    const pendingParent = pendingExtensionParentDetailRef.current
    if (arkmeUi.getSnapshot().conversationTarget?.revision !== pendingParent?.revision) {
      pendingExtensionParentDetailRef.current = undefined
    }
    setCopyLinkDetail(undefined)
    setCopyLinkDetailDraft('')
    setCopyLinkDetailSending(false)
    setCopyLinkDetailSendError('')
    setShowOriginal(false)
    setSelectedMoment(undefined)
    setDetailState(undefined)
    setMomentRelatedView('source-detail')
    setMomentRelatedState({ kind: 'idle' })
    setMomentRelatedDetailState({ kind: 'idle' })
    setMemberMenu(undefined)
    setMessageMenu(undefined)
    setSnapshot(undefined)
    setMessageReportTarget(undefined)
    setMemberProfile(undefined)
    setMemberEventProfile(undefined)
    setMemberRecords(undefined)
    setBotRecords(undefined)
    setBotRemovalTarget(undefined)
    setPrivateChatBusy(false)
    setSelectMode(undefined)
    setForwardTargetPicker(undefined)
    setForwardSuccessFeedback(undefined)
    setMessageActionStatus('')
    setMessageActionBusy(undefined)
  }, [activeConversation, persistRecordReeditBeforeContextExit])
  const authenticated = auth?.status === 'authenticated'
  const authView = arkmeAuthView(auth)
  const phoneBindingRequired = arkmeLoginNeedsPhoneBinding(auth)
  const localeId = t('locale.id')
  const localeIdRef = useRef(localeId)

  useEffect(() => {
    if (localeIdRef.current === localeId) return
    localeIdRef.current = localeId
    if (authView === 'login') setError('')
  }, [authView, localeId])
  const [relatedMenuOpen, setRelatedMenuOpen] = useState(false)
  const conversationRecognitionAction = useConversationRecognitionAction(authenticatedAccountKey ?? '', source?.conversationRef ?? source?.sourceRef ?? '', 'chat', activeConversation && source?.kind === 'private_chat' && relatedMenuOpen)
  const [sharePrivateChatOpen,setSharePrivateChatOpen]=useState(false)
  const [privateGroupCreateOpen, setPrivateGroupCreateOpen] = useState(false)
  const identityShareRequest = useSyncExternalStore(identityShareUi.subscribe, identityShareUi.getSnapshot, () => undefined)
  useEffect(() => { setPrivateGroupCreateOpen(false) }, [authenticatedAccountKey, conversationKey])
  const [selfMenuOpen, setSelfMenuOpen] = useState(false)
  const [conversationLocationOpen, setConversationLocationOpen] = useState(false)
  useEffect(() => { setConversationLocationOpen(false) }, [authenticatedAccountKey, conversationKey])
  const [offlineContextOpen, setOfflineContextOpen] = useState(false)
  useEffect(() => { setOfflineContextOpen(false) }, [authenticatedAccountKey, conversationKey, activeConversation])
  const [selfCalendarOpen, setSelfCalendarOpen] = useState(false)
  const [selfHeaderPanel, setSelfHeaderPanel] = useState<'search' | 'archived-records'>()
  const openSelfHeaderPanel = (panel: 'search' | 'archived-records', open: boolean) => {
    if (open) { setRelatedMenuOpen(false); setSelfMenuOpen(false); setSelfCalendarOpen(false) }
    setSelfHeaderPanel(current => open ? panel : current === panel ? undefined : current)
  }
  useEffect(() => { setSelfHeaderPanel(undefined) }, [authenticatedAccountKey, conversationOverlayKey])
  const [conversationExport, setConversationExport] = useState<{
    sourceKey: string
    sourceName: string
    processed: number
    status: 'downloading' | 'success' | 'error'
    itemCount?: number
    error?: string
  }>()
  const [conversationExportToast, setConversationExportToast] = useState<{
    sequence: number
    kind: 'success' | 'error'
    text: string
  }>()
  const conversationExportAbortRef = useRef<AbortController>()
  const conversationExportToastSequenceRef = useRef(0)
  const privateActions = usePrivateChatActions(authenticatedAccountKey, authenticatedUserId, source, activeConversation, relatedMenuOpen)
  useEffect(() => { if (relatedMenuOpen) directAdmission.refresh() }, [relatedMenuOpen, directAdmission.refresh])
  const [relatedPanelOpen, setRelatedPanelOpen] = useState(false)
  const [sidebarMiniApp, setSidebarMiniApp] = useState<{ extensionId: string; name: string; iconRef?: string }>()
  const [, setCommonGroupsMiniAppRevision] = useState(0)
  useEffect(() => { setSidebarMiniApp(undefined) }, [conversationKey, authenticatedAccountKey, source?.privacyLocked])
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onChanged = (event: Event) => {
      setCommonGroupsMiniAppRevision((r) => r + 1)
      const detail = (event as CustomEvent<CommonGroupsMiniAppChangedDetail | undefined>).detail
      if (detail?.action === 'uninstalled' && detail.extensionId) {
        const targetExt = detail.extensionId.trim().toLowerCase()
        setSidebarMiniApp((curr) => (curr && curr.extensionId.trim().toLowerCase() === targetExt ? undefined : curr))
      }
    }
    window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
  }, [])
  const [conversationMiniAppPanel, setConversationMiniAppPanel] = useState<'calendar' | 'statistics' | undefined>(undefined)
  const [conversationMiniAppPrefRev, setConversationMiniAppPrefRev] = useState(0)
  const [sidebarReadingDate, setSidebarReadingDate] = useState<string | undefined>(undefined)
  const calendarMiniAppButtonRef = useRef<HTMLButtonElement>(null)
  const statisticsMiniAppButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { setConversationMiniAppPanel(undefined) }, [conversationKey, authenticatedAccountKey])
  useEffect(() => {
    const unsubCal = arkmeConversationCalendarMiniAppPref.subscribe(() => setConversationMiniAppPrefRev(v => v + 1))
    const unsubStats = arkmeConversationStatisticsMiniAppPref.subscribe(() => setConversationMiniAppPrefRev(v => v + 1))
    return () => { unsubCal(); unsubStats() }
  }, [])
  const [relatedState, setRelatedState] = useState<'loading' | ArkmeRelatedRecordingPageState>('loading')
  const [relatedStateMessage, setRelatedStateMessage] = useState('')
  const [relatedError, setRelatedError] = useState('')
  const [relatedItems, setRelatedItems] = useState<ArkmeRelatedRecordingItem[]>([])
  const [relatedMonths, setRelatedMonths] = useState<ArkmeRelatedRecordingMonthBucket[]>([])
  const [relatedMonth, setRelatedMonth] = useState('')
  const [relatedHasMore, setRelatedHasMore] = useState(false)
  const [relatedNextCursor, setRelatedNextCursor] = useState<string>()
  const [relatedLoadingMore, setRelatedLoadingMore] = useState(false)
  const [relatedDetail, setRelatedDetail] = useState<ArkmeRelatedRecordingItem>()
  const relatedPageAbortRef = useRef<AbortController>()
  const relatedGenerationRef = useRef(0)
  const relatedLoadingMoreRef = useRef(false)
  const activeRelatedSourceKeyRef = useRef('')
  const relatedSharing = useRelatedRecordingSharing(
    `${authenticatedAccountKey}:${conversationKey}:${relatedGenerationRef.current}`, source?.sourceRef,
    result => {
      setRelatedItems(current => current.map(item => item.recordingRef === result.recordingRef ? { ...item, ...result } : item))
      setRelatedDetail(current => current?.recordingRef === result.recordingRef ? { ...current, ...result } : current)
      if (!result.isShared) arkmeChatTimelineDelta.applyTimelineChange({
        sourceKey: conversationKey, timelineItemKey: result.timelineItemKey,
        changeKind: 'deleted', changeVersion: Date.now(), relationTerminal: true, throughSequence: result.sequence,
      })
      void loadTimeline(undefined, true, 40, 'refresh').catch(() => {
        // Sharing already committed; realtime or the next visit can reconcile the timeline.
      })
    },
  )
  const relatedMenuButtonRef = useRef<HTMLButtonElement>(null)
  const selfMenuButtonRef = useRef<HTMLButtonElement>(null)
  const selfCalendarButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if ((!relatedMenuOpen && !selfMenuOpen && !selfCalendarOpen) || typeof document === 'undefined') return
    const closeFromKeyboard = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setRelatedMenuOpen(false)
      setSelfMenuOpen(false)
      setSelfCalendarOpen(false)
    }
    document.addEventListener('keydown', closeFromKeyboard)
    return () => {
      document.removeEventListener('keydown', closeFromKeyboard)
    }
  }, [relatedMenuOpen, selfMenuOpen, selfCalendarOpen])

  useEffect(() => { setSelfCalendarOpen(false) }, [conversationKey])

  useEffect(() => () => { conversationExportAbortRef.current?.abort() }, [])
  useEffect(() => {
    conversationExportAbortRef.current?.abort()
    conversationExportAbortRef.current = undefined
    setConversationExport(undefined)
    setConversationExportToast(undefined)
  }, [authenticatedAccountKey])

  useEffect(() => {
    if (timelineLoadingKey === '') return
    const sourceKey = timelineLoadingKey
    const timer = setTimeout(() => {
      setTimelineSkeletonKey(current => timelineLoadingKey === sourceKey ? sourceKey : current)
    }, 120)
    return () => { clearTimeout(timer) }
  }, [timelineLoadingKey])

  useEffect(() => {
    const element = surfaceRef.current
    if (!active || element === null || typeof ResizeObserver === 'undefined') return
    const update = () => { setCompactNavigation(element.getBoundingClientRect().width < 720) }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [active])

  const acceptAuthSnapshot = useCallback((snapshot: ArkmeAuthSnapshot) => {
    const previous = arkmeAuthStore.getSnapshot().auth
    const accountChanged = arkmeAuthenticatedAccountChanged(previous, snapshot)
    if (!arkmeAuthStore.acceptHostAuthSnapshot(snapshot)) return
    if (snapshot.status === 'authenticated' || snapshot.status === 'binding-required') selectedLoginModeRef.current = undefined
    if (snapshot.status === 'binding-required') {
      setLoginMode('phone')
      setAgreed(true)
      setQr('')
      setSmsCode('')
      setError(t('error.binding.required'))
      if (bindingNotifiedUserIdRef.current !== snapshot.userId) {
        bindingNotifiedUserIdRef.current = snapshot.userId
        arkmeUi.authChanged(false)
      }
      return
    }
    bindingNotifiedUserIdRef.current = undefined
    if (snapshot.status !== 'authenticated') {
      if (arkmeUi.getSnapshot().mode !== 'login') arkmeUi.authChanged(false)
      return
    }
    if (accountChanged || arkmeUi.getSnapshot().mode === 'login') {
      arkmeUi.authChanged(true, accountChanged)
    }
  }, [t])

  useEffect(() => {
    if (initialAuth === undefined) return
    if (ignoreStaleBindingAuthRef.current && initialAuth.status !== 'logged-out') return
    ignoreStaleBindingAuthRef.current = false
    if (auth?.status === 'binding-required' && initialAuth.status === 'logged-out') return
    acceptAuthSnapshot(initialAuth)
  }, [acceptAuthSnapshot, auth?.status, initialAuth])
  useEffect(() => {
    if (authStoreSnapshot.auth === undefined) return
    if (ignoreStaleBindingAuthRef.current && authStoreSnapshot.auth.status !== 'logged-out') return
    ignoreStaleBindingAuthRef.current = false
    if (auth?.status === 'binding-required' && authStoreSnapshot.auth.status === 'logged-out') return
    acceptAuthSnapshot(authStoreSnapshot.auth)
  }, [acceptAuthSnapshot, auth?.status, authStoreSnapshot.auth])
  useEffect(() => {
    if (authStoreSnapshot.config === undefined) return
    setCaptchaId(authStoreSnapshot.config.captchaId)
    setTestLoginEnabled(authStoreSnapshot.config.testLoginEnabled)
    setJiwoScanLoginEnabled(authStoreSnapshot.config.jiwoScanLoginEnabled)
    if (!phoneBindingRequired && (auth?.status === 'logged-out' || auth?.status === 'expired')) {
      setLoginMode(arkmeConfiguredLoginMode(selectedLoginModeRef.current, authStoreSnapshot.config))
    }
  }, [auth?.status, authStoreSnapshot.config, phoneBindingRequired])
  useEffect(() => {
    if (authStoreSnapshot.error !== '' && authView === 'login') {
      setError(arkmeStoredLoginErrorMessage(authStoreSnapshot.error, t))
    }
  }, [authStoreSnapshot.error, authView, t])

  const refreshAuth = useCallback(async () => {
    setBusy(true); setError('')
    try {
      const snapshot = await arkmeAuthStore.refresh()
      const config = arkmeAuthStore.getSnapshot().config
      acceptAuthSnapshot(snapshot)
      if (config !== undefined) {
        setCaptchaId(config.captchaId)
        setTestLoginEnabled(config.testLoginEnabled)
        setJiwoScanLoginEnabled(config.jiwoScanLoginEnabled)
      }
      if (!['authenticated', 'binding-required'].includes(snapshot.status)) {
        setLoginMode(arkmeConfiguredLoginMode(selectedLoginModeRef.current, config))
      }
    } catch (caught) { setError(arkmeLoginErrorMessage(caught, t)) }
    finally { setBusy(false) }
  }, [acceptAuthSnapshot, t])

  const loadRelatedPage = useCallback(async (
    month: string,
    cursor: string | undefined,
    append: boolean,
    generation: number,
  ) => {
    if (source === undefined || source.kind !== 'private_chat') return
    const sourceRef = source.sourceRef
    const sourceKey = conversationKey
    if (append && relatedLoadingMoreRef.current) return
    const controller = new AbortController()
    relatedPageAbortRef.current?.abort()
    relatedPageAbortRef.current = controller
    if (append) {
      relatedLoadingMoreRef.current = true
      setRelatedLoadingMore(true)
    } else {
      setRelatedState('loading')
      setRelatedStateMessage('')
      setRelatedError('')
      setRelatedItems([])
      setRelatedHasMore(false)
      setRelatedNextCursor(undefined)
    }
    try {
      const page = await callArkme<ArkmeRelatedRecordingPage>('related-recordings.page', {
        sourceRef,
        limit: 10,
        ...(cursor === undefined ? {} : { cursor }),
        ...(month === '' ? {} : { monthKey: month }),
        timezoneOffsetMillis: -new Date().getTimezoneOffset() * 60_000,
        includeTimeIndex: !append && month === '',
      }, controller.signal)
      if (!isCurrentRelatedRecordingRequest(
        generation, relatedGenerationRef.current, sourceKey, activeRelatedSourceKeyRef.current,
      )) return
      setRelatedItems(current => append ? mergeRelatedRecordingItems(current, page.items) : page.items)
      setRelatedState(page.state)
      setRelatedStateMessage(page.stateMessage)
      setRelatedError(page.state === 'error' ? page.stateMessage || '相关录音暂时无法读取' : '')
      setRelatedHasMore(page.hasMore)
      setRelatedNextCursor(page.nextCursor)
      if (!append && month === '') setRelatedMonths(page.timeIndexComplete ? page.monthBuckets ?? [] : [])
    } catch (caught) {
      if (controller.signal.aborted || !isCurrentRelatedRecordingRequest(
        generation, relatedGenerationRef.current, sourceKey, activeRelatedSourceKeyRef.current,
      )) return
      setRelatedState('error')
      setRelatedError(errorMessage(caught))
    } finally {
      if (append) {
        relatedLoadingMoreRef.current = false
        if (generation === relatedGenerationRef.current) setRelatedLoadingMore(false)
      }
      if (relatedPageAbortRef.current === controller) relatedPageAbortRef.current = undefined
    }
  }, [conversationKey, source])

  const reloadRelated = useCallback((month: string) => {
    relatedGenerationRef.current += 1
    const generation = relatedGenerationRef.current
    setRelatedMonth(month)
    setRelatedDetail(undefined)
    void loadRelatedPage(month, undefined, false, generation)
  }, [loadRelatedPage])

  const selectRelatedMonth = useCallback((month: string) => {
    setRelatedMonth(month)
    setRelatedDetail(undefined)
  }, [])
  const loadRelatedRecordingDetail = useCallback(async (
    item: ArkmeRelatedRecordingItem,
    signal?: AbortSignal,
  ): Promise<ArkmeRelatedRecordingItem> => {
    const detailRef = item.sharedRecordingDetailRef?.trim() ?? ''
    if (detailRef === '') return item
    const loaded = arkmeRelatedRecordingItemFromSharedRecordingPreview(
      await callArkme<ArkmeSharedRecordingPreview>(
        'source.shared-recording-detail',
        { detailRef },
        signal,
      ),
      { itemUid: item.recordingRef, isMe: !item.isSharedByOther },
    )
    const next: ArkmeRelatedRecordingItem = {
      ...item,
      sharedRecordingDetailRef: detailRef,
      startAtMillis: loaded.startAtMillis > 0 ? loaded.startAtMillis : item.startAtMillis,
      endAtMillis: loaded.endAtMillis > 0 ? loaded.endAtMillis : item.endAtMillis,
      timeRangeText: loaded.timeRangeText.trim() === '' ? item.timeRangeText : loaded.timeRangeText,
      title: loaded.title.trim() === '' ? item.title : loaded.title,
      summary: loaded.summary.trim() === '' ? item.summary : loaded.summary,
      summaryStatus: loaded.summaryStatus,
      transcriptAvailable: loaded.transcriptAvailable,
      speakers: loaded.speakers.length > 0 ? loaded.speakers : item.speakers,
      participants: loaded.participants.length > 0 ? loaded.participants : item.participants,
      isSharedByOther: item.isSharedByOther,
    }
    if (loaded.transcript !== undefined) next.transcript = loaded.transcript
    return next
  }, [])

  function activateContextPanel(kind: 'note' | 'members' | 'records' | 'moment' | 'related' | 'miniapp-sidebar' | 'world' | 'calendar-miniapp' | 'statistics-miniapp') {
    if (kind !== 'miniapp-sidebar') setSidebarMiniApp(undefined)
    setConversationMiniAppPanel(kind === 'calendar-miniapp' ? 'calendar' : kind === 'statistics-miniapp' ? 'statistics' : undefined)
    if (kind !== 'note') setDrawer(undefined)
    if (kind !== 'world') setWorldDetail(undefined)
    setGroupMembersOpen(kind === 'members')
    if (kind !== 'records') setMemberRecords(undefined)
    if (kind !== 'records') setBotRecords(undefined)
    if (kind !== 'moment') {
      detailRequestRef.current?.abort()
      detailRequestRef.current = undefined
      detailRequestMomentRef.current = ''
      momentRelatedGenerationRef.current += 1
      momentRelatedRequestRef.current?.abort()
      momentRelatedRequestRef.current = undefined
      momentRelatedDetailRequestRef.current?.abort()
      momentRelatedDetailRequestRef.current = undefined
      setSelectedMoment(undefined)
      setDetailState(undefined)
      setMomentRelatedView('source-detail')
      setMomentRelatedState({ kind: 'idle' })
      setMomentRelatedDetailState({ kind: 'idle' })
    }
    if (kind !== 'related') closeRelatedPanel()
  }

  function openChatMessage(item: ArkmeTimelineItem) {
    if (source && !item.forwardRecords && (item.templateKind === 8 || item.displayKind === 1)) {
      void openLongArticleWindow({ ...source, sourceKey: conversationKey }, { mode: 'existing', item })
        .then(opened => { if (!opened) openNoteDetail(item) })
        .catch(error => setError(errorMessage(error)))
      return
    }
    openNoteDetail(item)
  }

  function openNoteDetail(item: ArkmeTimelineItem, videoUrl?: string) {
    activateContextPanel('note')
    setDetailBackStack([])
    pendingExtensionParentDetailRef.current = undefined
    setDetailTarget({ itemUid: item.itemUid, recordOwnerUserId: item.recordOwnerUserId, sequence: item.sequence })
    setDetailCallVideoUrl(videoUrl)
    setShowOriginal(sourceIsChat)
    setDrawer('detail')
  }

  const openRelatedPanel = useCallback(() => {
    if (!privateActions.relatedAllowed) return
    setRelatedMenuOpen(false)
    setSelfMenuOpen(false)
    activateContextPanel('related')
    setRelatedPanelOpen(true)
    reloadRelated('')
  }, [privateActions.relatedAllowed, reloadRelated])

  const closeRelatedPanel = useCallback(() => {
    relatedGenerationRef.current += 1
    relatedPageAbortRef.current?.abort()
    relatedPageAbortRef.current = undefined
    relatedLoadingMoreRef.current = false
    setRelatedPanelOpen(false)
    setRelatedDetail(undefined)
    setRelatedLoadingMore(false)
  }, [])

  const loadMoreRelated = useCallback(() => {
    if (relatedLoadingMoreRef.current || !relatedHasMore || relatedNextCursor === undefined) return
    void loadRelatedPage('', relatedNextCursor, true, relatedGenerationRef.current)
  }, [loadRelatedPage, relatedHasMore, relatedNextCursor])

  useEffect(() => {
    relatedPageAbortRef.current?.abort()
    relatedGenerationRef.current += 1
    activeRelatedSourceKeyRef.current = conversationKey
    relatedLoadingMoreRef.current = false
    setRelatedMenuOpen(false)
    setSelfMenuOpen(false)
    setRelatedPanelOpen(false)
    setRelatedDetail(undefined)
    setRelatedItems([])
    setRelatedMonths([])
    setRelatedMonth('')
    setRelatedHasMore(false)
    setRelatedNextCursor(undefined)
    setRelatedLoadingMore(false)
    setRelatedError('')
  }, [authenticated, conversationKey, source?.kind, ui.authRevision])

  const toggleRelatedMenu = useCallback(() => {
    if (!relatedPanelOpen) {
      setSelfMenuOpen(false)
      setRelatedMenuOpen(current => !current)
    }
  }, [relatedPanelOpen])

  const acknowledgeRead = (readSequence: number, coverage: (ReturnType<typeof buildConversationUnreadCoverage> & { through: number }) | undefined) => {
    if (!source || !authenticatedAccountKey || cacheAccountKeyRef.current !== authenticatedAccountKey || firstUnreadRequest.current
      || arkmeUi.getSnapshot().conversationUnreadSelection?.sourceKey === conversationKey) return
    const current = getConversationReadSource() ?? source
    const cachedFallbackGuard = conversationCacheRef.current.getUnreadFallbackGuard(conversationKey)
    const fallbackGuard = unreadFallbackGuardRef.current?.scope === visibleUnreadLocateKey
      ? unreadFallbackGuardRef.current
      : cachedFallbackGuard !== undefined ? { scope: visibleUnreadLocateKey, ...cachedFallbackGuard } : undefined
    if (fallbackGuard?.scope === visibleUnreadLocateKey) {
      const cachedForGuard = conversationCacheRef.current.getTimeline(conversationKey)
      const effectiveThrough = fallbackGuard.through ?? current.readSequence
      if (!isAuthoritativeUnreadCoverageWindow(cachedForGuard?.unified, cachedForGuard?.cache)
        || effectiveThrough === undefined) {
        return
      }
      const seqs = (cachedForGuard?.items ?? [])
        .map(item => item.sequence)
        .filter((seq): seq is number => typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0)
      const contiguousMax = maxContiguousUnreadSequence(seqs, effectiveThrough)
      if (readSequence > contiguousMax) {
        return
      }
    }
    const isDelegated = source.accessKind === 'team_delegation'
    const canonicalKey = teamGroupCanonicalKey(source)
    const scopeKey = teamGroupScopeKeyForSource(source)
    const confirmedReadSeq = current.readSequence ?? 0
    if (current.unreadCount > 0 && current.readSequence !== undefined
      && unreadEntryAttempt.current !== visibleUnreadLocateKey) return
    const previous = lastReadAckRef.current
    const lastSubmittedSequence = previous?.queue === readAckQueue ? previous.sequence : undefined
    const hasOptimistic = !isDelegated && arkmeChatDirectory.hasOptimisticRead(source.sourceRef, source.sourceKey, readSequence)
    if (!shouldAdvanceConversationRead({
      readSequence,
      accessKind: source.accessKind,
      confirmedReadSequence: confirmedReadSeq,
      lastSubmittedSequence,
      unreadCount: current.unreadCount,
      hasUnreadMention: current.hasUnreadMention,
      hasOptimisticRead: hasOptimistic,
      knownLatestSequence: current.latestSequence,
    })) return
    const ack = { queue: readAckQueue, sequence: readSequence, failed: false }
    lastReadAckRef.current = ack
    const confirmedCurrent = isDelegated
      ? projectDelegatedSourceRead(authenticatedAccountKey, source, { includeOptimistic: false })
      : current
    const newlyRead = coverage && coverage.through === confirmedCurrent.readSequence
      ? coverage.counts[readSequence - coverage.from] : undefined
    const partialUnreadCount = isDelegated && newlyRead !== undefined && newlyRead > 0 && newlyRead < confirmedCurrent.unreadCount
      ? confirmedCurrent.unreadCount - newlyRead
      : undefined
    const rollbackTeamGroupRead = source.kind === 'group_chat'
      ? markTeamGroupReadOptimistic(authenticatedAccountKey, canonicalKey, readSequence, {
          latestSequence: confirmedCurrent.latestSequence,
          scopeKey,
          partialUnreadCount,
        })
      : undefined
    arkmeChatDirectory.markReadOptimistic(current, source.sourceKey, readSequence, [], newlyRead)
    void readAckQueue.enqueue(readSequence, async () => {
      if (cacheAccountKeyRef.current !== authenticatedAccountKey) return
      try {
        const result = await callArkme<ArkmeSourceReadResult>('source.mark-read', {
          sourceRef: source.sourceRef,
          readSequence,
        })
        if (cacheAccountKeyRef.current !== authenticatedAccountKey) return
        if (isDelegated) {
          arkmeChatDirectory.updateReadAck(source.sourceRef, source.canonicalChatSourceKey, result.effectiveReadSequence, result.unreadCount, result.latestSequence, result.mention, { delegated: true })
          applyTeamGroupReadAck(authenticatedAccountKey, canonicalKey, result, { forceRefreshFolders: true, scopeKey })
        } else {
          arkmeChatDirectory.updateReadAck(source.sourceRef, source.sourceKey, result.effectiveReadSequence, result.unreadCount, result.latestSequence, result.mention)
          if (source.kind === 'group_chat') applyTeamGroupReadAck(authenticatedAccountKey, canonicalKey, result, { scopeKey: 'personal' })
        }
      } catch (caught) {
        if (cacheAccountKeyRef.current !== authenticatedAccountKey) return
        if (caught instanceof ArkmeClientError && caught.body.code === 'source-read-pending') {
          // The Host durably persisted this read intent for background recovery.
          // Retain the optimistic unread badge reduction (confirmed readSequence stays server-authoritative
          // until the Host emits read-ack) so switching conversations never bounces the badge back under proxy jitter.
          if (activeSourceKeyRef.current === conversationKey) showMessageActionStatus(tr('已保存阅读位置，联网后同步已读状态'))
          return
        }
        ack.failed = true
        rollbackTeamGroupRead?.()
        if (isDelegated) {
          if (source.canonicalChatSourceKey) {
            arkmeChatDirectory.rejectOptimisticRead(source.sourceRef, source.canonicalChatSourceKey, readSequence, { delegated: true })
          }
          void refreshTeamFolders(authenticatedAccountKey, true).catch(() => undefined)
        } else {
          arkmeChatDirectory.rejectOptimisticRead(source.sourceRef, source.sourceKey, readSequence)
          void arkmeChatDirectory.refreshRoot({ force: true }).catch(() => undefined)
        }
      }
    })
  }

  const calendarNavigation = useSelfCalendarNavigation({
    scopeKey: `${authenticatedAccountKey}:${activeConversation ? conversationKey : ''}`,
    sourceRef: activeConversation ? source?.sourceRef : undefined,
    targetRevision: ui.conversationTarget?.revision,
    locate: item => {
      if (source === undefined) throw new Error('会话已切换，请重新选择日期')
      setCalendarMomentWindow(undefined)
      arkmeUi.showConversationTarget(source, item.recordUid, item.sendAtMillis, item.recordOwnerUserId)
      return arkmeUi.getSnapshot().conversationTarget!.revision
    },
    locateMoment: item => {
      if (source?.kind !== 'private_chat' || !interwovenMoments.some(moment => moment.momentId === item.momentId)) {
        throw new Error('该互动暂不可用，请刷新日历后重试')
      }
      setCalendarMomentWindow({ sourceKey: conversationKey, fromMillis: item.occurredAtMillis })
      const context = arkmeConversationTargetRow(bodyRef.current, { itemUid: '', momentId: item.momentId })
        ? undefined : item.contextAnchor
      arkmeUi.showConversationTarget(source, context?.recordUid ?? item.momentId,
        item.occurredAtMillis, context?.recordOwnerUserId, item.momentId)
      return arkmeUi.getSnapshot().conversationTarget!.revision
    },
    cancelTarget: revision => {
      if (arkmeUi.getSnapshot().conversationTarget?.revision !== revision) return
      conversationTargetAbortRef.current?.abort()
      conversationTargetAbortRef.current = undefined
      targetReactionAbortRef.current?.abort()
      targetReactionAbortRef.current = undefined
      reactionLayoutCorrectionRef.current?.()
      reactionLayoutCorrectionRef.current = undefined
      timelineRequestsRef.current.get('older')?.controller.abort()
      timelineRequestsRef.current.delete('older')
      pendingConversationTargetLocateRef.current = undefined
      setLoadingOlder(false)
      arkmeUi.consumeConversationTarget(revision)
    },
  })
  const { finish: finishCalendarNavigation, owns: ownsCalendarNavigation } = calendarNavigation

  const prepareTimelineReactions = useCallback(async (
    pageItems: ArkmeTimelineItem[],
    signal: AbortSignal,
    options?: { interactive?: boolean },
  ) => {
    if (!authenticatedAccountKey || !source) return
    await reactionPreview.prepare(authenticatedAccountKey, pageItems.filter(item => !!item.messageActionRef).map(item => ({
      id: `${conversationKey}:${arkmeTimelineOccurrenceKey(item)}`, sourceRef: source.sourceRef, sourceKey: source.sourceKey, itemUid: item.itemUid,
      messageActionRef: item.messageActionRef!, source: source.displayName, text: item.textContent ?? '',
    })), signal, false, options)
  }, [authenticatedAccountKey, conversationKey, source])

  const pendingHistoryTiming = useRef<{ sample: HistoryPageTiming; window: typeof rawUnifiedWindow; rows: Set<string> } | undefined>(undefined)
  const historyObservers = useRef(new Set<() => void>())
  const loadTimeline = useCallback(async (
    cursor?: ArkmeTimelineCursor,
    preserve = false,
    limit = 40,
    intent: 'latest' | 'return-to-latest' | 'foreground' | 'background' | 'tail' | 'pagination' | 'history' | 'refresh' | 'newer-refresh' | 'privacy-reload' = cursor === undefined ? 'latest' : 'pagination',
    catchupPass = 0,
    historyTiming?: HistoryPageTiming,
    scheduledRefresh = false,
  ): Promise<void> => {
    if (source === undefined) return
    const sourceRef = source.sourceRef
    const sourceKey = arkmeSourceIdentityKey(source)
    if (arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).syncReset?.access === 'restricted') return
    const generation = timelineGenerationRef.current
    const recordMutationReadEpoch = recordMutations.readEpoch
    const deltaStart = arkmeChatTimelineDelta.getSnapshotForSource(sourceKey)
    const invalidationRevision = deltaStart.revision
    const legacyInvalidationRevision = deltaStart.invalidationRevision
    const currentProjectionRevision = sourceIsChat
      ? sourceProjectionRevision
      : arkmeUi.getRecordRevision() + arkmeUi.getSelfPrivacyRevision()
    const readSelfPrivacyRevision = !sourceIsChat ? arkmeUi.getSelfPrivacyRevision() : 0
    const readSelfPrivacyToken = !sourceIsChat ? arkmeSelfPrivacyAuthority.currentToken() : undefined
    const latestKnownSequence = Math.max(
      source.latestSequence ?? 0,
      getConversationReadSource()?.latestSequence ?? 0,
      arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).latestSequence ?? 0,
    )
    const liveReadRevision = liveTimelineTail.readRevision
    const interwovenStart = arkmeInterwovenInvalidation.getSnapshotForSource(sourceKey, source.canonicalChatSourceKey)
    const interwovenRevision = interwovenStart.revision
    const pendingSyncResetLatest = pendingUnreadSyncResetLatestRef.current
    const ownsSyncResetLatest = sourceIsChat && cursor === undefined && intent !== 'newer-refresh'
      && pendingSyncResetLatest?.key === sourceKey && pendingSyncResetLatest.generation === generation
      && arkmeUi.getSnapshot().conversationTarget === undefined
    if (ownsSyncResetLatest) {
      intent = 'return-to-latest'
      const activeLatest = timelineRequestsRef.current.get('initial')
      if (activeLatest?.returnToLatest && !activeLatest.controller.signal.aborted) {
        const covered = activeLatest.invalidationRevision >= invalidationRevision
          && activeLatest.interwovenRevision >= interwovenRevision
          && activeLatest.latestSequence >= latestKnownSequence
          && activeLatest.projectionRevision >= currentProjectionRevision
        if (!covered) timelineRefreshScheduler.request()
        return
      }
    }
    let refreshWindow = intent === 'refresh' || intent === 'background' || intent === 'foreground' || intent === 'newer-refresh'
      ? conversationCacheRef.current.getTimeline(sourceKey) : undefined
    if ((intent === 'refresh' || intent === 'background' || intent === 'foreground') && firstUnreadRequest.current) {
      if (scheduledRefresh) timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(sourceKey))
      return
    }
    if ((intent === 'refresh' || intent === 'background' || intent === 'foreground') && conversationTargetAbortRef.current !== undefined
      && !conversationTargetAbortRef.current.signal.aborted) {
      if (scheduledRefresh) timelineRefreshScheduler.requeuePreservingReason()
      else timelineRefreshScheduler.request()
      return
    }
    if ((intent === 'background' || intent === 'foreground') && conversationCacheRef.current.getTimeline(sourceKey)?.mode === 'around') return
    if ((intent === 'refresh' || intent === 'background' || intent === 'foreground')
      && [...timelineRequestsRef.current.values()].some(request => !request.controller.signal.aborted)) {
      const covered = [...timelineRequestsRef.current.entries()].some(([direction, request]) =>
        !request.controller.signal.aborted && (direction === 'initial' || direction === 'refresh')
        && request.invalidationRevision >= invalidationRevision && request.interwovenRevision >= interwovenRevision
        && request.latestSequence >= latestKnownSequence && request.projectionRevision >= currentProjectionRevision)
      if (!covered) {
        if (scheduledRefresh) timelineRefreshScheduler.requeuePreservingReason()
        else timelineRefreshScheduler.request()
      } else if (scheduledRefresh) {
        timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(sourceKey))
      }
      return
    }
    const direction = intent === 'newer-refresh' ? 'newer'
      : refreshWindow === undefined
      ? cursor === undefined ? 'initial' : cursor.unified?.mode === 'newer' || (cursor.afterSequence ?? 0) > 0 ? 'newer' : 'older'
      : 'refresh'
    const requestKey = intent === 'newer-refresh'
      ? `${sourceKey}:newer-refresh:${invalidationRevision}`
      : refreshWindow === undefined
      ? `${sourceKey}:${cursor === undefined ? 'initial' : JSON.stringify(cursor)}`
      : `${sourceKey}:refresh:${invalidationRevision}`
    const activeRequest = timelineRequestsRef.current.get(direction)
    if (activeRequest !== undefined && !activeRequest.controller.signal.aborted
      && activeRequest.requestKey === requestKey && intent !== 'return-to-latest') {
      if (scheduledRefresh) timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(sourceKey))
      return
    }
    if (intent === 'latest' || intent === 'return-to-latest' || intent === 'privacy-reload') {
      timelineWindowRevisionRef.current += 1
      olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
      newerPreloadRef.current = new ConversationHistoryPreload()
      newerTailCatchupRef.current = undefined
      pendingNewerAfterRefreshRef.current = undefined
      pendingManualNewerRef.current = undefined
      setLoadingOlder(false)
      setLoadingNewer(false)
      setNewerLoadFailure(undefined)
      for (const [activeDirection, request] of timelineRequestsRef.current) {
        if (activeDirection !== direction) request.controller.abort()
      }
      if (intent === 'return-to-latest') {
        conversationTargetAbortRef.current?.abort()
        conversationTargetAbortRef.current = undefined
        targetReactionAbortRef.current?.abort()
        targetReactionAbortRef.current = undefined
        reactionLayoutCorrectionRef.current?.()
        reactionLayoutCorrectionRef.current = undefined
        pendingConversationTargetLocateRef.current = undefined
        const target = arkmeUi.getSnapshot().conversationTarget
        if (target !== undefined) arkmeUi.consumeConversationTarget(target.revision)
      }
    }
    let windowRevision = timelineWindowRevisionRef.current
    const startCommitRevision = timelineCommitRevisionRef.current
    const hadCachedTimeline = conversationCacheRef.current.getTimeline(sourceKey) !== undefined
    const controller = new AbortController()
    const entryTrace = direction === 'initial' ? entryTraceRef.current : undefined
    const consumesRefresh = direction === 'refresh' || direction === 'initial'
    const dispatchedRefreshReason: ScheduledTimelineRefreshReason = scheduledRefresh && consumesRefresh
      ? timelineWatermarksRef.current.takeScheduledRefreshReason(watermarkScopeKey(sourceKey))
      : 'none'
    if (!scheduledRefresh && consumesRefresh) {
      timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(sourceKey))
    }
    let pendingMemberProfileCharge = dispatchedRefreshReason === 'member-profile'
    let memberProfileTransportStarted = false
    const settleMemberProfileCharge = () => {
      if (!pendingMemberProfileCharge) return
      pendingMemberProfileCharge = false
      timelineWatermarksRef.current.chargeMemberProfileRetry(watermarkScopeKey(sourceKey))
    }
    activeRequest?.controller.abort()
    timelineRequestsRef.current.set(direction, { controller, requestKey, returnToLatest: intent === 'return-to-latest',
      invalidationRevision, interwovenRevision, latestSequence: latestKnownSequence, projectionRevision: currentProjectionRevision,
      ...(dispatchedRefreshReason !== 'none' ? { scheduledReason: dispatchedRefreshReason } : {}) })
    const finishScheduledRead = timelineRefreshScheduler.begin(consumesRefresh)
    const readStartDeltas = new Map<string, ArkmeTimelineItem | undefined>()
    let page: ArkmeTimelinePage
    let rebuilt = false
    let rebuiltFromLocalOlder = false
    let rebuiltAround = false
    let readingAroundRecovery = false
    let lastReadReplacedGeneration = false
    let lastUnifiedReadMode: NonNullable<ArkmeTimelineCursor['unified']>['mode'] | undefined
    let rebuiltViewport: import('./conversation-memory-cache.js').ArkmeConversationViewportSnapshot | undefined
    let rebuiltFallbackAnchorId: string | undefined
    let restoredLocalTimeline = false
    let restoredReadableTimeline = false
    let fellBackToDeferredLocal = false
    let deferredLocalEntry: (() => Promise<ArkmeTimelinePage>) | undefined
    let localRace: InitialCacheRaceHandle<ArkmeTimelinePage> | undefined
    let networkSettled = false
    let showedViewportRestoreBanner = false
    let initialSavedViewport: import('./conversation-memory-cache.js').ArkmeConversationViewportSnapshot | undefined
    const followLatest = intent === 'refresh' || intent === 'background' || intent === 'tail'
    const captureLocalSliceViewport = (baseSnapshot: ArkmeConversationTimelineSnapshot | undefined): {
      readonly viewport: import('./conversation-memory-cache.js').ArkmeConversationViewportSnapshot | undefined
      readonly unmountedVirtualScroll: boolean
      readonly liveDomReady: boolean
    } => {
      if (intent === 'return-to-latest') {
        return { viewport: { scrollTop: 0, stickToBottom: true }, unmountedVirtualScroll: false, liveDomReady: false }
      }
      const pending = pendingViewportRestoreRef.current?.sourceKey === sourceKey
        ? pendingViewportRestoreRef.current.viewport
        : undefined
      const saved = pending ?? conversationCacheRef.current.getViewport(sourceKey) ?? initialSavedViewport
      if (!hadCachedTimeline && !restoredLocalTimeline) {
        return { viewport: initialSavedViewport, unmountedVirtualScroll: false, liveDomReady: false }
      }
      const body = bodyRef.current
      if (body === null || body.clientHeight <= 0
        || renderedTimelineSourceKeyRef.current !== sourceKey
        || pendingViewportRestoreRef.current?.sourceKey === sourceKey) {
        return { viewport: saved, unmountedVirtualScroll: false, liveDomReady: false }
      }
      if (body.querySelectorAll('[data-arkme-conversation-row]').length === 0) {
        // Cold start: container exists before local rows commit to DOM.
        return { viewport: saved, unmountedVirtualScroll: false, liveDomReady: false }
      }
      const viewportMode = intent === 'history' || intent === 'newer-refresh'
        || direction === 'older' || direction === 'newer' || baseSnapshot?.mode === 'around'
        ? 'history'
        : followLatest
          ? 'latest-anchor'
          : undefined
      const live = arkmeConversationViewport(body, viewportMode)
      if (!live.stickToBottom && live.anchorId === undefined) {
        // Mounted rows exist elsewhere in the virtualized list, so the user scrolled into an
        // unmounted chunk. Never fall back to a pre-scroll saved anchor.
        return { viewport: live, unmountedVirtualScroll: true, liveDomReady: true }
      }
      return { viewport: live, unmountedVirtualScroll: false, liveDomReady: true }
    }
    try {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      const allowLocalSelfCache = intent !== 'privacy-reload'
        && selfPrivacySettledRevisionRef.current >= readSelfPrivacyRevision
        && arkmeSelfPrivacyAuthority.canUseLocalSelfCache(authenticatedAccountKey)
      if (source.kind === 'send_to_self' && cursor === undefined && allowLocalSelfCache && (!hadCachedTimeline || offline)) {
        const local = await withArkmeReadDeadline(signal => callArkme<ArkmeTimelinePage>('source.timeline', {
          sourceRef, limit, cursor: { unified: { mode: 'initial', cacheOnly: true } },
        }, signal), controller.signal).catch(caught => {
          if (isArkmeRequestAbort(caught, controller.signal)) throw caught
          return undefined
        })
        if (controller.signal.aborted || generation !== timelineGenerationRef.current || windowRevision !== timelineWindowRevisionRef.current) return
        if (local && (local.items.length || local.cache?.persistence === 'committed')) {
          restoredLocalTimeline = true
          const snapshot: ArkmeConversationTimelineSnapshot = {
            mode: 'latest', items: messageMerge.merge(sourceKey, mergeItems([], local.items)),
            ...(local.cache ? { cache: local.cache } : {}),
            aiPolishNotices: [], hasMore: local.hasMore, newerHasMore: false,
            ...(local.nextCursor ? { nextCursor: local.nextCursor } : {}),
          }
          conversationCacheRef.current.storeTimeline(sourceKey, snapshot)
          setTimelineView({ ...snapshot, sourceKey, mode: 'latest', newerHasMore: false,
            aroundSequenceRange: undefined, aiPolishSettings: undefined, nextCursor: local.nextCursor, newerCursor: undefined })
        } else if (offline && hadCachedTimeline) {
          // Re-check disk authority on a warm offline entry too. It may have
          // observed a lock/deletion after this view's memory snapshot.
          conversationCacheRef.current.forgetTimeline(sourceKey)
          setTimelineView(current => current.sourceKey === sourceKey ? { ...current, items: [], hasMore: false, nextCursor: undefined } : current)
        }
        if (offline && local && fileTasksRef.current.tasks.length) fileTasksRef.current.refresh()
        if (offline || conversationCacheRef.current.getTimeline(sourceKey)?.items.length) {
          setTimelineLoadingKey(current => current === sourceKey ? '' : current)
          setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
        }
        if (offline) {
          timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(sourceKey))
          if (!conversationCacheRef.current.getTimeline(sourceKey)) setTimelineError(tr('离线时无法读取云端记录'))
          return
        }
      }
      // Foreground and realtime hints can schedule another checkpoint just after local paint.
      // For member chats the open window is already usable until the online event reconciles it.
      if (sourceIsChat && source.accessKind !== 'team_delegation' && offline && hadCachedTimeline
        && cursor === undefined && intent !== 'return-to-latest' && intent !== 'newer-refresh') {
        timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(sourceKey))
        setTimelineLoadingKey(current => current === sourceKey ? '' : current)
        setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
        return
      }
      const returningOffline = intent === 'return-to-latest' && offline
      if (sourceIsChat && cursor === undefined && (returningOffline || !hadCachedTimeline && intent !== 'newer-refresh')) {
        try {
          if (!returningOffline && intent !== 'return-to-latest' && !viewportPersistence.isHydrated()) {
            // Geometry is optional. A slow restore must not delay cached message bodies.
            const geometryBudget = AbortSignal.timeout(120)
            const geometrySignal = AbortSignal.any([geometryBudget, controller.signal])
            await withArkmeReadDeadline(signal => viewportPersistence.hydrate(signal), geometrySignal).catch(caught => {
              if (!geometryBudget.aborted || controller.signal.aborted) throw caught
            })
          }
          if (controller.signal.aborted || generation !== timelineGenerationRef.current || windowRevision !== timelineWindowRevisionRef.current) return
          const savedViewport = returningOffline || intent === 'return-to-latest'
            ? { scrollTop: 0, stickToBottom: true }
            : conversationCacheRef.current.getViewport(sourceKey)
          if (arkmeUi.getSnapshot().conversationTarget === undefined && intent !== 'return-to-latest') initialSavedViewport = savedViewport
          const anchorId = !savedViewport?.stickToBottom ? savedViewport?.anchorId : undefined
          let localAnchor = anchorId
          let anchorFallbackPreview = false
          const applyLocalTimelinePage = (localPage: ArkmeTimelinePage, isAnchorFallback: boolean) => {
            const localUnified = localPage.unified
            if (!localUnified) return
            const removedKeys = new Set(arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).removedItemKeys)
            const localWindow = removeUnifiedTimelineItems(localUnified, removedKeys)
            const readable = localWindow.events.length > 0
            if (isAnchorFallback) {
              if (!readable) return
              restoredLocalTimeline = true
              restoredReadableTimeline = true
              showedViewportRestoreBanner = true
              setRestoringSavedViewportKey(sourceKey)
              const previewItems = messageMerge.merge(sourceKey, localWindow.events.flatMap(event => event.kind === 'message' ? [event.item] : []), Date.now(), undefined, localWindow)
              const nextCursor: ArkmeTimelineCursor | undefined = localUnified.olderCursor
                ? { unified: { mode: 'older', ...(!localUnified.windowTokens.length ? { cacheOnly: true } : {}), cursor: localUnified.olderCursor } }
                : undefined
              const newerCursor: ArkmeTimelineCursor | undefined = localUnified.newerCursor
                ? { unified: { mode: 'newer', cursor: localUnified.newerCursor } }
                : undefined
              setTimelineView(current => ({
                sourceKey,
                cache: localPage.cache,
                mode: 'latest',
                unified: localWindow,
                aroundSequenceRange: undefined,
                items: messageMerge.merge(sourceKey, previewItems, Date.now(), current.sourceKey === sourceKey ? current.items : []),
                aiPolishNotices: [],
                aiPolishSettings: undefined,
                hasMore: localUnified.olderHasMore,
                newerHasMore: localUnified.newerHasMore,
                nextCursor,
                newerCursor,
              }))
              setTimelineLoadingKey(current => current === sourceKey ? '' : current)
              setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
              return
            }
            restoredLocalTimeline = true
            if (arkmeUi.getSnapshot().conversationTarget === undefined) {
              pendingViewportRestoreRef.current = { sourceKey, viewport: localAnchor === anchorId ? savedViewport : undefined }
            }
            const localMode = localAnchor && (localUnified.newerHasMore || !localUnified.windowTokens.length) ? 'around' as const : 'latest' as const
            restoredReadableTimeline = readable
            const snapshot: ArkmeConversationTimelineSnapshot = { cache: localPage.cache, mode: localMode, unified: localWindow,
              items: messageMerge.merge(sourceKey, localWindow.events.flatMap(event => event.kind === 'message' ? [event.item] : []), Date.now(), undefined, localWindow),
              aiPolishNotices: [], hasMore: localUnified.olderHasMore, newerHasMore: localUnified.newerHasMore,
              ...(localUnified.olderCursor ? { nextCursor: { unified: { mode: 'older', ...(!localUnified.windowTokens.length ? { cacheOnly: true } : {}), cursor: localUnified.olderCursor } } } : {}),
              ...(localUnified.newerCursor ? { newerCursor: { unified: { mode: 'newer', cursor: localUnified.newerCursor } } } : {}) }
            conversationCacheRef.current.storeTimeline(sourceKey, snapshot)
            refreshWindow = snapshot
            setTimelineView(current => ({ ...snapshot, sourceKey, mode: localMode, aroundSequenceRange: undefined,
              items: messageMerge.merge(sourceKey, snapshot.items, Date.now(), current.sourceKey === sourceKey ? current.items : []),
              aiPolishSettings: undefined, nextCursor: snapshot.nextCursor, newerCursor: snapshot.newerCursor, newerHasMore: snapshot.newerHasMore ?? false }))
            setTimelineLoadingKey(current => current === sourceKey ? '' : current)
            setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
            if (returningOffline) setHighlightedTargetUid('')
          }
          entryTrace?.('local-start')
          const readEntry = async (signal: AbortSignal, allowLatest: boolean, previewLatestOnAnchorMiss = false) => {
            const optimisticDelegation = !offline && source.accessKind === 'team_delegation'
            const readLocal = (anchor?: string) => callArkme<ArkmeTimelinePage>('source.timeline', {
              sourceRef, limit, cursor: { unified: { mode: 'initial', cacheOnly: true, ...(optimisticDelegation ? { optimisticDelegationPreview: true } : {}), ...(anchor ? { anchorId: anchor } : {}) } },
            }, signal)
            try { return await readLocal(anchorId) }
            catch (caught) {
              if (!anchorId || !(caught instanceof ArkmeClientError) || caught.body.code !== 'chat-timeline-cache-miss') throw caught
              if (!allowLatest && !previewLatestOnAnchorMiss) throw caught
              localAnchor = undefined
              if (!allowLatest && previewLatestOnAnchorMiss) anchorFallbackPreview = true
              return await readLocal()
            }
          }
          const recoverEntry = async () => {
            const saved = await withArkmeReadDeadline(signal => readEntry(signal, true, false), controller.signal)
            if (localAnchor !== anchorId) initialSavedViewport = undefined
            rebuiltAround = !!localAnchor && (!!saved.unified?.newerHasMore || !saved.unified?.windowTokens.length)
            return saved
          }
          localRace = raceInitialConversationCache(signal => readEntry(signal, offline, !offline), controller.signal, offline)
          const local = await localRace.fastResult
            .catch(caught => {
              if (!offline && anchorId && caught instanceof ArkmeClientError && caught.body.code === 'chat-timeline-cache-miss') {
                deferredLocalEntry = recoverEntry
              }
              throw caught
            })
          // A slow disk is optional only while the upstream can satisfy the read; keep the
          // in-flight local read racing so late local data still dismisses the skeleton early.
          if (local === undefined) {
            deferredLocalEntry = recoverEntry
            void localRace.lateResult.then(lateLocal => {
              if (!lateLocal?.unified || networkSettled || controller.signal.aborted
                || generation !== timelineGenerationRef.current || windowRevision !== timelineWindowRevisionRef.current
                || arkmeUi.getSnapshot().conversationTarget !== undefined) return
              entryTrace?.('local-ready')
              applyLocalTimelinePage(lateLocal, anchorFallbackPreview)
            })
          }
          if (controller.signal.aborted || generation !== timelineGenerationRef.current || windowRevision !== timelineWindowRevisionRef.current) return
          entryTrace?.(local?.unified ? 'local-ready' : local === undefined ? 'local-budget' : 'local-miss')
          if (local?.unified) {
            applyLocalTimelinePage(local, anchorFallbackPreview)
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return
          }
        } catch (caught) {
          localRace?.cancel()
          if (isArkmeRequestAbort(caught, controller.signal)) return
          entryTrace?.('local-miss')
          if (offline) {
            if (caught instanceof ArkmeClientError && caught.body.code === 'chat-timeline-cache-miss') {
              throw new Error(tr('本机没有已保存的聊天记录，联网后重试'))
            }
            throw caught
          }
          if (invalidatesTimelineAccess(caught)) throw caught
          // A disposable local cache is optional; the authoritative network read below still runs.
        }
      }
      const readTimelinePage = (pageCursor?: ArkmeTimelineCursor, timingKind?: 'cloud' | 'fallback') => withArkmeReadDeadline(signal => retryArkmeRead(async () => {
        entryTrace?.('network-start')
        const start = new Map((sourceIsChat ? arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).items : [])
          .map(item => [item.itemUid, item]))
        const isCacheOnly = pageCursor?.unified?.cacheOnly === true
        const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false
        let queueEntered = false
        let transportStarted = false
        const transportLifecycle = !isCacheOnly && pendingMemberProfileCharge
          ? {
            onQueueEnter: () => { queueEntered = true },
            onTransportStart: () => { transportStarted = true; memberProfileTransportStarted = true },
          }
          : undefined
        const send = (historyTrace?: import('../sdk/index.js').ArkmeSdkTransportOptions['historyTrace']) => callArkme<ArkmeTimelinePage>('source.timeline', {
          sourceRef, limit: refreshWindow === undefined || refreshWindow.unified && pageCursor === undefined ? limit : 100,
          ...(sourceIsChat ? { deferBotProfiles: true } : {}),
          ...(sourceIsChat && !hadCachedTimeline && !restoredReadableTimeline && (intent === 'foreground' || intent === 'return-to-latest') ? { firstPaint: true } : {}),
          ...(sourceIsChat && (restoredReadableTimeline || intent === 'refresh' || intent === 'background' || intent === 'tail') ? { background: true } : {}),
          ...(pageCursor === undefined ? {} : { cursor: pageCursor }),
        }, signal, ...(historyTrace || transportLifecycle ? [{
          ...(historyTrace ? { historyTrace } : {}),
          ...(transportLifecycle ? { transportLifecycle } : {}),
        }] : []))
        let result: ArkmeTimelinePage
        try {
          result = historyTiming && timingKind ? await historyTiming.request(timingKind, send) : await send()
        } catch (caught) {
          const rejectedBeforeTransport = isArkmeQueueOverflowError(caught)
            || isArkmeRequestAbort(caught, controller.signal)
            || (queueEntered && !transportStarted)
          if (!isCacheOnly && !isOfflineNow && !rejectedBeforeTransport) {
            settleMemberProfileCharge()
          }
          throw caught
        }
        if (!isCacheOnly && !isOfflineNow && (!queueEntered || transportStarted)) settleMemberProfileCharge()
        entryTrace?.('network-ready')
        for (const item of result.items) readStartDeltas.set(item.itemUid, start.get(item.itemUid))
        return result
      }, { signal }), controller.signal)
      const readPage = (pageCursor?: ArkmeTimelineCursor) => {
        const unifiedMode = pageCursor?.unified?.mode ?? (pageCursor === undefined ? 'initial' : undefined)
        lastReadReplacedGeneration = unifiedMode === 'initial' || unifiedMode === 'around'
        if (pageCursor?.unified?.cacheOnly !== true) lastUnifiedReadMode = unifiedMode
        if (source.kind === 'send_to_self' && pageCursor?.itemUid && pageCursor.sendAtMillis !== undefined) {
          const boundary = { itemUid: pageCursor.itemUid, sendAtMillis: pageCursor.sendAtMillis }
          const local = () => readTimelinePage(selfFeedLocalCursor(boundary), 'fallback')
          if (pageCursor.unified?.cacheOnly || typeof navigator !== 'undefined' && navigator.onLine === false) return local()
          return readTimelinePage(boundary, 'cloud').catch(async error => {
            if (isArkmeRequestAbort(error, controller.signal) || !isTimelineTransportFailure(error)) throw error
            const cached = await local()
            if (!cached.items.length) throw error
            return cached
          })
        }
        const cursor = pageCursor?.unified
        if (!sourceIsChat || cursor?.cacheOnly || (cursor?.mode !== 'older' && (cursor?.mode !== 'newer' || intent !== 'history'))) return readTimelinePage(pageCursor)
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false
        const localCursor = { ...pageCursor, unified: { ...cursor, cacheOnly: true, ...(source.accessKind === 'team_delegation' && !offline ? { optimisticDelegationPreview: true } : {}) } }
        const readCloud = () => readTimelinePage(pageCursor, 'cloud')
        const readRemote = () => (historyTiming ? historyTiming.readCloud(readCloud) : readCloud()).catch(async caught => {
          if (isArkmeRequestAbort(caught, controller.signal) || !isArkmeTransientReadFailure(caught)) throw caught
          try { return await readTimelinePage(localCursor, 'fallback') } catch { throw caught }
        })
        if (intent === 'history') return readConversationAdjacentPage(
          signal => {
            historyTiming?.cacheStart()
            const send = (historyTrace?: import('../sdk/index.js').ArkmeSdkTransportOptions['historyTrace']) =>
              callArkme<ArkmeTimelinePage>('source.timeline', { sourceRef, limit, cursor: localCursor }, signal, ...(historyTrace ? [{ historyTrace }] : []))
            return historyTiming ? historyTiming.request('cache', send) : send()
          },
          readRemote, controller.signal, offline, cursor.cursor, cursor.mode, historyTiming ? result => historyTiming.cacheChecked(result) : undefined,
          cursor.mode === 'newer' ? latestKnownSequence : undefined,
        )
        return offline ? readTimelinePage(localCursor) : readRemote()
      }
      try {
        if (refreshWindow === undefined && initialSavedViewport?.stickToBottom === false
          && arkmeUi.getSnapshot().conversationTarget === undefined) {
          page = await readConversationTimelineEntry(initialSavedViewport, readPage, controller.signal)
          rebuiltAround = conversationViewportAroundCursor(initialSavedViewport) !== undefined
        } else {
          if (refreshWindow?.unified?.windowTokens.length === 0
            && captureLocalSliceViewport(refreshWindow).unmountedVirtualScroll) {
            throw new Error('阅读位置已变化，已保留当前窗口')
          }
          page = refreshWindow === undefined ? await readPage(cursor)
            : await readConversationTimelineWindow(refreshWindow, readPage, controller.signal, () => {
              const captured = captureLocalSliceViewport(refreshWindow)
              if (captured.unmountedVirtualScroll) return false
              if (!captured.liveDomReady) {
                return bodyRef.current !== null
                  && captured.viewport?.stickToBottom !== false
                  && arkmeUi.getSnapshot().conversationTarget === undefined
              }
              return conversationCacheRef.current.getViewport(sourceKey)?.stickToBottom !== false
                && captured.viewport?.stickToBottom === true
                && arkmeUi.getSnapshot().conversationTarget === undefined
            }, () => {
              const captured = captureLocalSliceViewport(refreshWindow)
              return captured.viewport?.stickToBottom === false ? captured.viewport.anchorId : undefined
            })
        }
      } catch (caught) {
        if (caught instanceof ArkmeClientError && caught.body.code === 'chat-timeline-cache-miss'
          && sourceIsChat && cursor?.unified?.mode === 'older' && cursor.unified.cacheOnly === true) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw new Error(tr('本机没有已保存的更早消息，联网后重试'))
          }
          const localOlderSnapshot = conversationCacheRef.current.getTimeline(sourceKey)
          if (captureLocalSliceViewport(localOlderSnapshot).unmountedVirtualScroll) {
            throw new Error('阅读位置已变化，已保留当前窗口')
          }
          const recovered = await recoverLocalOnlyOlderWindow(
            localOlderSnapshot?.unified,
            recoveryCursor => readTimelinePage(recoveryCursor, 'cloud'),
            controller.signal,
            () => {
              const captured = captureLocalSliceViewport(localOlderSnapshot)
              return captured.viewport?.stickToBottom === false ? captured.viewport.anchorId : undefined
            },
          )
          page = recovered.page
          rebuiltAround = recovered.rebuiltAround
          rebuiltFallbackAnchorId = recovered.fallbackAnchorId
          rebuilt = true
          rebuiltFromLocalOlder = true
        } else if (caught instanceof ArkmeClientError && caught.body.code === 'chat-timeline-window-invalid') {
          const recoveryPlan = planWindowInvalidRecovery({
            recoveryWindow: refreshWindow ?? conversationCacheRef.current.getTimeline(sourceKey),
            savedReading: conversationCacheRef.current.getViewport(sourceKey),
            liveReading: bodyRef.current && bodyRef.current.clientHeight > 0 && bodyRef.current.scrollHeight > 0
              ? arkmeConversationViewport(bodyRef.current)
              : undefined,
          })
          if (recoveryPlan.kind === 'preserve-error') {
            throw new Error(recoveryPlan.message)
          }
          if (recoveryPlan.kind === 'around') {
            readingAroundRecovery = true
            if (recoveryPlan.fallbackAnchorId && recoveryPlan.fallbackAnchorId !== recoveryPlan.viewport.anchorId) {
              // Visible row was a non-anchorable card (e.g. world_public). Read around its nearest
              // anchorable neighbor; only commit the fallback window when the card's source is
              // authoritatively accounted for (not a transient `gap`) and the neighbor is present.
              const candidate = await readPage(conversationViewportAroundCursor(recoveryPlan.viewport))
              controller.signal.throwIfAborted()
              if (recoveryPlan.viewport.anchorId && unifiedWindowContainsAnchor(candidate.unified, recoveryPlan.viewport.anchorId)) {
                page = candidate
                rebuiltViewport = recoveryPlan.viewport
                rebuiltFallbackAnchorId = recoveryPlan.fallbackAnchorId
              } else if (unifiedWindowContainsAnchor(candidate.unified, recoveryPlan.fallbackAnchorId)
                && unifiedWindowSourceAuthoritative(candidate.unified, recoveryPlan.fallbackSource)) {
                page = candidate
                rebuiltViewport = recoveryPlan.viewport
                rebuiltFallbackAnchorId = recoveryPlan.fallbackAnchorId
              } else {
                throw new Error('已保留阅读位置，暂时无法恢复该历史消息，请重试或重新定位')
              }
            } else {
              page = await readConversationTimelineEntry(recoveryPlan.viewport, readPage, controller.signal)
              rebuiltViewport = recoveryPlan.viewport
            }
            rebuiltAround = true
          } else {
            page = await readPage()
            rebuiltViewport = { scrollTop: 0, stickToBottom: true }
          }
          rebuilt = true
        } else {
          throw caught
        }
      }
      // Mounted reaction rows load their own state without delaying the message body.
    } catch (caught) {
      if (memberProfileTransportStarted && !isArkmeRequestAbort(caught, controller.signal)) {
        settleMemberProfileCharge()
      }
      if (isArkmeRequestAbort(caught, controller.signal) || generation !== timelineGenerationRef.current
        || windowRevision !== timelineWindowRevisionRef.current) {
        if (pendingMemberProfileCharge && !memberProfileTransportStarted
          && generation === timelineGenerationRef.current
          && windowRevision === timelineWindowRevisionRef.current
          && timelineRequestsRef.current.get(direction)?.controller === controller) {
          timelineWatermarksRef.current.scheduleRefreshReason(watermarkScopeKey(sourceKey), 'member-profile')
        }
        return
      }
      const selfAccessChanged = source.kind === 'send_to_self' && (invalidatesTimelineAccess(caught) || caught instanceof ArkmeClientError
        && selfFeedAuthorityChanged(caught.body.code))
      const localSliceRefreshRead = refreshWindow?.unified?.windowTokens.length === 0
      const missingConversationRead = !readingAroundRecovery
        && (localSliceRefreshRead
          || (cursor?.unified !== undefined && cursor.unified.mode !== 'around')
          || (cursor === undefined
            && !(initialSavedViewport !== undefined && conversationViewportAroundCursor(initialSavedViewport) !== undefined)
            && !(intent === 'newer-refresh' && refreshWindow?.mode === 'around')))
      if (selfAccessChanged || sourceIsChat && invalidatesTimelineAccess(caught, missingConversationRead)) {
        // Abort competing in-flight timeline reads so they cannot repopulate a revoked window.
        for (const [activeDirection, request] of timelineRequestsRef.current) {
          if (request.controller !== controller) {
            request.controller.abort()
            timelineRequestsRef.current.delete(activeDirection)
          }
        }
        if (selfAccessChanged) {
          setBlockedSelfTaskScope(sourceKey)
          messageMerge.forget(sourceKey, conversationCacheRef.current.getTimeline(sourceKey)?.items.map(item => item.itemUid) ?? [])
        }
        conversationCacheRef.current.forgetTimeline(sourceKey)
        timelineWatermarksRef.current.clearPendingMemberProfiles(watermarkScopeKey(sourceKey))
        liveTimelineTail.clear()
        setInterwovenMoments([])
        setTimelineView(current => current.sourceKey !== sourceKey ? current : {
          sourceKey, mode: 'latest', items: [], aiPolishNotices: [], hasMore: false, newerHasMore: false,
          aroundSequenceRange: undefined, aiPolishSettings: undefined, nextCursor: undefined, newerCursor: undefined,
        })
        if (source.kind === 'send_to_self' && caught instanceof ArkmeClientError
          && selfFeedTransientRace(caught.body.code) && caught.body.retryable && cursor === undefined
          && timelineRefreshScheduler.retry(`${sourceKey}:${invalidationRevision}:${interwovenRevision}:${currentProjectionRevision}`)) {
          setTimelineError('')
          setTimelineLoadingKey(sourceKey)
          if (ownsSyncResetLatest && pendingUnreadSyncResetLatestRef.current === pendingSyncResetLatest) {
            pendingUnreadSyncResetLatestRef.current = undefined
          }
          return
        }
        setTimelineError(errorMessage(caught))
        if (ownsSyncResetLatest && pendingUnreadSyncResetLatestRef.current === pendingSyncResetLatest) {
          pendingUnreadSyncResetLatestRef.current = undefined
        }
        throw caught
      }
      // A failed background checkpoint cannot invalidate already confirmed rows.
      // Keep freshness honest without inserting banners into the reading geometry.
      const cached = conversationCacheRef.current.getTimeline(sourceKey)
      const memberProfileDeferredBeforeTransport = pendingMemberProfileCharge && !memberProfileTransportStarted
      if (memberProfileDeferredBeforeTransport) {
        timelineWatermarksRef.current.scheduleRefreshReason(watermarkScopeKey(sourceKey), 'member-profile')
      }
      const retryReason: 'member-profile' | 'other' = memberProfileDeferredBeforeTransport ? 'member-profile' : 'other'
      const refreshReconcile = direction === 'refresh' && cached?.unified !== undefined
        ? pendingTimelineReconcile(sourceKey, source.canonicalChatSourceKey, cached.mode === 'around' && cached.newerHasMore === true)
        : undefined
      const isRetryableTimelineStale = intent !== 'newer-refresh'
        && caught instanceof ArkmeClientError
        && caught.body.code === 'chat-timeline-stale'
        && caught.body.retryable
      if (isRetryableTimelineStale) {
        const staleRetryKey = refreshReconcile?.pending
          ? refreshReconcile.retryKey
          : `${sourceKey}:${invalidationRevision}:${interwovenRevision}`
        if (timelineRefreshScheduler.retry(staleRetryKey, retryReason)) return
      }
      const isDeferredQueueFailure = isArkmeQueueOverflowError(caught)
        || (memberProfileDeferredBeforeTransport && caught instanceof ArkmeReadTimeoutError)
      if ((intent === 'refresh' || intent === 'background' || intent === 'tail' || restoredLocalTimeline) && cached !== undefined
        && (cached.items.length > 0 || (cached.unified?.events.length ?? 0) > 0)
        && (isArkmeTransientReadFailure(caught) || isDeferredQueueFailure)) {
        if (cached.cache !== undefined && !cached.cache.stale) {
          const cache = { ...cached.cache, stale: true }
          conversationCacheRef.current.storeTimeline(sourceKey, { ...cached, cache })
          setTimelineView(current => current.sourceKey === sourceKey ? { ...current, cache } : current)
        }
        if (!isRetryableTimelineStale && refreshReconcile?.pending) {
          timelineRefreshScheduler.retry(refreshReconcile.retryKey, retryReason)
        } else if (isDeferredQueueFailure && intent !== 'tail') {
          timelineRefreshScheduler.retry(`queue:${sourceKey}:${windowRevision}`, retryReason)
        }
        // Let foreground-entry `tail` propagate transient failures to its caller so it schedules
        // a coalesced follow-up refresh once upstream recovers, while still keeping cached rows stale.
        if (intent === 'tail') throw caught
        return
      }
      if (!isRetryableTimelineStale && refreshReconcile?.pending
        && caught instanceof ArkmeClientError && caught.body.code === 'arkme-timeout') {
        timelineRefreshScheduler.retry(refreshReconcile.retryKey, retryReason)
      }
      if (!deferredLocalEntry || !isTimelineTransportFailure(caught)) {
        entryTrace?.('failed')
        if (ownsSyncResetLatest && pendingUnreadSyncResetLatestRef.current === pendingSyncResetLatest) {
          pendingUnreadSyncResetLatestRef.current = undefined
        }
        throw caught
      }
      // The browser may have an active interface while the upstream is unreachable.
      // Reopen the exact durable window, under the current Host authorization.
      fellBackToDeferredLocal = true
      page = await deferredLocalEntry()
      page = { ...page, cache: page.cache ? { ...page.cache, stale: true } : { origin: 'local', persistence: 'committed', stale: true } }
    } finally {
      networkSettled = true
      localRace?.cancel()
      if (timelineRequestsRef.current.get(direction)?.controller === controller) {
        timelineRequestsRef.current.delete(direction)
      }
      finishScheduledRead()
      if (showedViewportRestoreBanner) {
        setRestoringSavedViewportKey(current => current === sourceKey ? '' : current)
      }
      if ((direction === 'refresh' || direction === 'initial')
        && pendingNewerAfterRefreshRef.current?.generation === generation
        && pendingNewerAfterRefreshRef.current?.windowRevision === windowRevision) {
        const pending = pendingNewerAfterRefreshRef.current
        pendingNewerAfterRefreshRef.current = undefined
        newerPreloadRef.current.leaveThreshold()
        if (pending.manual) pendingManualNewerRef.current = { generation, windowRevision }
        else newerContinuationReadyRef.current = { generation, windowRevision }
        setNewerResumeRevision(value => value + 1)
      }
    }
    historyTiming?.received(page)
    if (controller.signal.aborted || generation !== timelineGenerationRef.current
      || windowRevision !== timelineWindowRevisionRef.current) return
    if ((direction === 'refresh' || intent === 'newer-refresh') && timelineCommitRevisionRef.current !== startCommitRevision) {
      if (intent === 'newer-refresh') newerPreloadRef.current.leaveThreshold()
      timelineRefreshScheduler.request()
      return
    }
    if (rebuilt && direction === 'older' && timelineCommitRevisionRef.current !== startCommitRevision) {
      olderLoadRef.current.preload.leaveThreshold()
      setLoadingOlder(false)
      setTimelineLoadingKey(current => current === sourceKey ? '' : current)
      setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
      return
    }
    if (!sourceIsChat && recordMutationReadEpoch !== recordMutations.readEpoch) { timelineRefreshScheduler.request(); return }
    const activeSelfAccountKey = !sourceIsChat
      ? (arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) ?? authenticatedAccountKey)
      : undefined
    if (!sourceIsChat && page.selfPrivacyEpoch !== undefined && activeSelfAccountKey !== undefined) {
      const canReuseFreshFirstPage = cursor === undefined && refreshWindow === undefined
      const nextExpectedRevision = arkmeUi.getSelfPrivacyRevision() + 1
      if (canReuseFreshFirstPage) {
        selfPrivacyVerifiedSourceRef.current = { sourceKey, revision: nextExpectedRevision }
      }
      const verification = reconcileSelfPrivacyNetworkEpoch(activeSelfAccountKey, page.selfPrivacyEpoch, {
        expectedToken: readSelfPrivacyToken,
        providerInstanceId: page.providerInstanceId,
      })
      if (selfPrivacyVerifiedSourceRef.current?.revision === nextExpectedRevision) {
        selfPrivacyVerifiedSourceRef.current = undefined
      }
      if (!verification.accepted) {
        if (cursor === undefined) {
          setTimelineLoadingKey(current => current === sourceKey ? '' : current)
          setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
        }
        if (generation === timelineGenerationRef.current && windowRevision === timelineWindowRevisionRef.current && catchupPass < 2) {
          void loadTimeline(undefined, false, 40, 'privacy-reload', catchupPass + 1).catch(() => undefined)
        }
        return
      }
      if (verification.epochChanged && !canReuseFreshFirstPage) {
        return
      }
    }
    if (source.kind === 'send_to_self' && cursor === undefined) {
      const owner = fileTasksRef.current
      if (owner.tasks.some(task => task.state !== 'sent' || owner.activeTaskKeys.has(task.taskRef))) owner.refresh()
      setBlockedSelfTaskScope(undefined)
    }
    if (!sourceIsChat) recordMutations.observe(page.items, source, recordMutationReadEpoch)
    setTimelineError('')
    if (page.unified) {
      const continuation = direction === 'newer' ? page.unified.newerCursor : page.unified.olderCursor
      const more = direction === 'newer' ? page.unified.newerHasMore : page.unified.olderHasMore
      if (!rebuilt && cursor !== undefined && more && (!continuation || continuation === cursor.unified?.cursor)) throw new Error('暂时无法继续加载，请重试')
      const cached = conversationCacheRef.current.getTimeline(sourceKey)
      let canonical = rebuilt || direction === 'refresh' || intent === 'newer-refresh' || restoredLocalTimeline ? page.unified : mergeUnifiedTimelineWindow(cached?.unified, page.unified,
        cursor?.unified?.mode ?? 'initial')
      const scopeKey = watermarkScopeKey(sourceKey)
      const removedKeys = new Set(arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).removedItemKeys)
      messageMerge.removeOccurrences(sourceKey, removedKeys)
      liveTimelineTail.remove(removedKeys)
      messageMerge.forget(sourceKey, (cached?.items ?? []).filter(item => removedKeys.has(item.timelineItemKey ?? '')).map(item => item.itemUid))
      const cachedTailMessages = cached?.mode === 'latest' && (direction === 'initial' || direction === 'refresh' || intent === 'newer-refresh')
        ? (cached.unified?.events ?? []).flatMap(event => event.kind === 'message'
          && !removedKeys.has(event.item.timelineItemKey ?? '')
          ? [{ ...event.item, timelineEventId: event.eventId, timelineOrderTie: event.orderTie }] : [])
        : []
      // A local body commit may lead the structure endpoint. When the server returned an
      // anchored window (`windowTokens.length > 0`) whose message source is ready and
      // `liveTimelineTail` can bridge contiguously to the local confirmed frontier, adopt
      // the server's `windowTokens`, cursors, and any auxiliary source gap/stale flags
      // instead of staying stuck in a tokenless local slice (`mode=initial` loop).
      let keepingLocalTail = false
      const wantsLocalTailKeep = cached?.mode === 'latest' && cached.unified?.windowTokens.length === 0
        && !cached.unified.complete && !canonical.newerHasMore && (direction === 'initial' || direction === 'refresh' || intent === 'newer-refresh')
        && unifiedTimelineMessageSequence(cached.unified) > unifiedTimelineMessageSequence(canonical)
      if (wantsLocalTailKeep) {
        const cleanedCached = removeUnifiedTimelineItems(cached.unified!, removedKeys)
        const cachedEffectiveSequence = unifiedTimelineMessageSequence(cleanedCached)
        const messagesReady = canonical.complete
          || canonical.sources.some(sourceStatus => sourceStatus.source === 'messages' && sourceStatus.status === 'ready')
        const bridged = canonical.windowTokens.length > 0 && messagesReady && cachedTailMessages.length > 0
          ? liveTimelineTail.receive(removeUnifiedTimelineItems(canonical, removedKeys), cachedTailMessages, { allowAuxiliaryGap: true })
          : undefined
        if (!bridged || unifiedTimelineMessageSequence(bridged) < cachedEffectiveSequence) {
          keepingLocalTail = true
          canonical = cached.unified!
        }
      }
      const recall = recentRecall.current
      if (recall?.sourceKey === sourceKey && recall.generation === generation && recall.windowRevision === windowRevision) {
        const observed = page.unified.events.some(event => event.kind === 'notice'
          && event.recall?.timelineItemKey === recall.notice.recall?.timelineItemKey)
        if (observed && page.cache?.origin !== 'local' && page.cache?.stale !== true && !keepingLocalTail
          || Date.now() - recall.confirmedAt >= ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS) recentRecall.current = undefined
        // A read between the deletion hint and the canonical notice can omit the row entirely.
        else canonical = projectChatRecall(canonical, recall.notice)
      }
      if (!wantsLocalTailKeep && cachedTailMessages.length > 0) {
        // A previously confirmed tail can also lead a later structure read.
        // Reuse the bounded contiguous overlay instead of letting rows regress.
        liveTimelineTail.receive(canonical, cachedTailMessages)
      }
      const unified = liveTimelineTail.reconcile(
        removeUnifiedTimelineItems(canonical, removedKeys),
        direction === 'initial' || direction === 'refresh' || intent === 'newer-refresh' || intent === 'tail' || rebuilt ? liveReadRevision : -1,
        !keepingLocalTail && !fellBackToDeferredLocal ? page.unified : undefined,
      )
      if (unified.events.length > MAX_ACTIVE_TIMELINE_EVENTS || unified.windowTokens.length > MAX_ACTIVE_TIMELINE_TOKENS) {
        throw new Error('已加载历史较多，请通过搜索或日历重新定位后继续')
      }
      const nativeItems = unified.events.flatMap(event => event.kind === 'message' ? [event.item] : [])
      const latestAfterRead = Math.max(
        latestKnownSequence,
        getConversationReadSource()?.latestSequence ?? 0,
        arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).latestSequence ?? 0,
      )
      const unifiedMessageSequence = unifiedTimelineMessageSequence(unified)
      const cachedHistory = !fellBackToDeferredLocal && (direction === 'older' || direction === 'newer') && page.cache?.origin === 'local' && cached !== undefined
      const effectiveCache = keepingLocalTail || cachedHistory ? cached?.cache
        : !liveTimelineTail.hasPending ? page.cache : { origin: 'network' as const, persistence: 'deferred' as const, stale: true }
      const authoritativeLatestTail = !unified.newerHasMore && unified.complete && unified.windowTokens.length > 0
        && effectiveCache?.stale !== true
        && (latestAfterRead === 0 || unifiedMessageSequence >= latestAfterRead)
      const promotedAroundToLatest = (rebuiltAround || restoredLocalTimeline
        || cached?.unified?.windowTokens.length === 0) && authoritativeLatestTail
      const mode = (rebuiltAround || lastUnifiedReadMode === 'around' && unified.newerHasMore) && !authoritativeLatestTail ? 'around' as const
        : intent === 'newer-refresh'
        ? (cached?.mode === 'around' ? (authoritativeLatestTail ? 'latest' as const : 'around' as const) : 'latest' as const)
        : rebuilt || promotedAroundToLatest || intent === 'return-to-latest'
          || direction === 'newer' && !unified.newerHasMore && unified.complete && effectiveCache?.stale !== true
          || cursor === undefined && direction !== 'refresh' && !restoredLocalTimeline
        ? 'latest' as const : cached?.mode ?? 'latest'
      const snapshot: ArkmeConversationTimelineSnapshot = {
        cache: effectiveCache,
        unified, mode, items: messageMerge.merge(sourceKey, nativeItems, Date.now(), cached?.items, unified), aiPolishNotices: [],
        ...(cachedHistory ? (cached.fetchedAtMillis === undefined ? {} : { fetchedAtMillis: cached.fetchedAtMillis }) : { fetchedAtMillis: Date.now() }), latestSequence: Math.max(cached?.latestSequence ?? 0, ...nativeItems.map(item => item.sequence ?? 0)),
        hasMore: unified.olderHasMore, newerHasMore: unified.newerHasMore,
        ...(unified.olderCursor ? { nextCursor: { unified: { mode: 'older', ...(!unified.windowTokens.length ? { cacheOnly: true } : {}), cursor: unified.olderCursor } } } : {}),
        ...(unified.newerCursor ? { newerCursor: { unified: { mode: 'newer', cursor: unified.newerCursor } } } : {}),
        ...(cached?.aiPolishSettings ? { aiPolishSettings: cached.aiPolishSettings } : {}),
      }
      const replacedWindowGeneration = !keepingLocalTail
        && cached?.unified !== undefined
        && (rebuilt || fellBackToDeferredLocal || lastReadReplacedGeneration)
      const changed = !arkmeConversationTimelineContentEqual(cached, snapshot)
      const localWindowReplacement = !keepingLocalTail && !fellBackToDeferredLocal && (
        rebuiltFromLocalOlder
        || (cached?.unified?.windowTokens.length === 0 && (rebuilt || direction === 'refresh' || direction === 'initial' || intent === 'newer-refresh'))
      )
      const usesLocalSliceViewport = localWindowReplacement && intent !== 'return-to-latest'
      let localSliceCommitViewport: import('./conversation-memory-cache.js').ArkmeConversationViewportSnapshot | undefined
      if (usesLocalSliceViewport) {
        const captured = captureLocalSliceViewport(cached)
        const localAnchorId = captured.viewport?.stickToBottom === false ? captured.viewport.anchorId : undefined
        const needsVisibleFallback = captured.liveDomReady && !captured.unmountedVirtualScroll
          && localAnchorId !== undefined
          && (localAnchorId.startsWith('community-welcome:')
            ? mode === 'around'
            : !unifiedWindowContainsAnchor(unified, localAnchorId))
        const localPlan = needsVisibleFallback && cached?.unified
          ? locateLocalSliceAroundAnchor(cached.unified.events, localAnchorId)
          : undefined
        const commitDecision = resolveLocalSliceCommitViewport({
          previousWindow: cached?.unified,
          previousMode: cached?.mode,
          nextWindow: unified,
          nextMode: mode,
          rebuiltFromLocalOlder,
          viewport: captured.viewport,
          unmountedVirtualScroll: captured.unmountedVirtualScroll,
          liveDomReady: captured.liveDomReady,
          visibleRows: needsVisibleFallback && bodyRef.current !== null
            ? arkmeConversationVisibleRowAnchors(bodyRef.current)
            : undefined,
          preferredFallbackAnchorId: localPlan?.fallbackAnchorId ?? rebuiltFallbackAnchorId,
        })
        if (!commitDecision.acceptable) {
          if (ownsSyncResetLatest && pendingUnreadSyncResetLatestRef.current === pendingSyncResetLatest) {
            pendingUnreadSyncResetLatestRef.current = undefined
          }
          throw new Error('阅读位置已变化，已保留当前窗口')
        }
        localSliceCommitViewport = commitDecision.viewport
      }
      timelineCommitRevisionRef.current += 1
      if (replacedWindowGeneration) {
        // Whole-window replacements mint a new server generation; advance the window revision and
        // discard any in-flight older/newer pagination issued against the previous generation.
        windowRevision = ++timelineWindowRevisionRef.current
        for (const [activeDirection, request] of timelineRequestsRef.current) {
          if (activeDirection === 'older' || activeDirection === 'newer') {
            request.controller.abort()
            timelineRequestsRef.current.delete(activeDirection)
          }
        }
        olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
        newerPreloadRef.current = new ConversationHistoryPreload()
        newerTailCatchupRef.current = undefined
        pendingNewerAfterRefreshRef.current = undefined
        pendingManualNewerRef.current = undefined
        newerContinuationReadyRef.current = undefined
        setLoadingOlder(false)
        setLoadingNewer(false)
        if (recentRecall.current?.sourceKey === sourceKey && recentRecall.current.generation === generation) {
          recentRecall.current = { ...recentRecall.current, windowRevision }
        }
      }
      conversationCacheRef.current.storeTimeline(sourceKey, snapshot)
      const tailOnlyHistoricalWindow = mode === 'around' && unified.newerHasMore
      const authoritativeRead = unified.complete && !keepingLocalTail && !cachedHistory
        && !fellBackToDeferredLocal && page.cache?.stale !== true
      timelineWatermarksRef.current.commitUnifiedRead(scopeKey, {
        direction,
        tailOnly: tailOnlyHistoricalWindow,
        authoritative: authoritativeRead,
        deltaStart,
        interwovenStart,
      })
      if (changed || intent === 'return-to-latest') {
        const body = bodyRef.current
        // Appending a newer history page below the viewport preserves existing row positions;
        // avoid rewriting scrollTop with an anchor restore while scrolling downward, unless a
        // `chat-timeline-window-invalid` recovery rebuilt the entire window.
        if (rebuilt || !(direction === 'newer' && intent === 'history' && (hadCachedTimeline || restoredLocalTimeline))) {
          const resolvedRebuiltViewport = !usesLocalSliceViewport && rebuilt
            ? resolveRebuiltViewport({
              rebuiltWindow: unified,
              liveViewport: body === null ? undefined
                : arkmeConversationViewport(body, rebuiltViewport?.stickToBottom ? 'latest-anchor' : 'history'),
              plannedViewport: rebuiltViewport,
              fallbackAnchorId: rebuiltFallbackAnchorId,
              measureAnchorOffset: body === null ? undefined : id => arkmeConversationAnchorOffset(body, id),
            })
            : undefined
          pendingViewportRestoreRef.current = {
            sourceKey,
            followLatest: usesLocalSliceViewport
              ? (localSliceCommitViewport?.stickToBottom === true ? followLatest : false)
              : rebuilt && resolvedRebuiltViewport !== undefined ? resolvedRebuiltViewport.stickToBottom === true : followLatest,
            viewport: usesLocalSliceViewport
              ? localSliceCommitViewport
              : rebuilt && resolvedRebuiltViewport !== undefined ? resolvedRebuiltViewport
                : intent === 'return-to-latest' ? { scrollTop: 0, stickToBottom: true }
                  : !hadCachedTimeline && !restoredLocalTimeline ? initialSavedViewport
                    : body === null ? conversationCacheRef.current.getViewport(sourceKey)
                      : arkmeConversationViewport(body, followLatest ? 'latest-anchor' : intent === 'history' || intent === 'newer-refresh' || direction === 'newer' ? 'history' : undefined),
          }
        } else if (pendingViewportRestoreRef.current?.sourceKey === sourceKey && pendingViewportRestoreRef.current.followLatest) {
          pendingViewportRestoreRef.current = undefined
        }
        if (historyTiming) {
          const previous = new Set(cached?.unified?.events.map(event => event.eventId))
          const rows = new Set(unified.events.flatMap(event =>
            event.kind === 'message' && !previous.has(event.eventId) ? [`message:${event.eventId}`] : []))
          if (rows.size === 0) historyTiming.finish('no-new-rows')
          else {
            historyTiming.queued = true
            pendingHistoryTiming.current = { sample: historyTiming, window: unified, rows }
          }
        }
        setTimelineView(current => ({ ...snapshot, sourceKey, mode, aroundSequenceRange: undefined,
          items: messageMerge.merge(sourceKey, snapshot.items, Date.now(), current.sourceKey === sourceKey ? current.items : []),
          aiPolishSettings: snapshot.aiPolishSettings, nextCursor: snapshot.nextCursor,
          newerCursor: snapshot.newerCursor, newerHasMore: snapshot.newerHasMore ?? false }))
        setInterwovenMoments(unified.events.flatMap(event => event.kind === 'moment' ? [event.item] : []))
        setInterwovenCalendarState(unified.sources.some(status => status.source === 'interwoven' && status.status === 'gap') ? 'partial' : 'success')
      }
      setTimelineLoadingKey(current => current === sourceKey ? '' : current)
      setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
      if (ownsSyncResetLatest && pendingUnreadSyncResetLatestRef.current === pendingSyncResetLatest) {
        pendingUnreadSyncResetLatestRef.current = undefined
      }
      if (intent === 'return-to-latest') setHighlightedTargetUid('')
      let scheduledNewerTailCatchup = false
      if (generation === timelineGenerationRef.current && windowRevision === timelineWindowRevisionRef.current
        && direction === 'newer' && (intent !== 'newer-refresh' || mode === 'latest' && !unified.newerCursor) && !unified.newerHasMore && unified.complete
        && latestAfterRead > unifiedMessageSequence
        && (newerTailCatchupRef.current?.sourceKey !== sourceKey || newerTailCatchupRef.current.sequence < latestAfterRead)) {
        newerTailCatchupRef.current = { sourceKey, sequence: latestAfterRead }
        timelineRefreshScheduler.request(250)
        scheduledNewerTailCatchup = true
      }
      const latestDeltaAfterRead = arkmeChatTimelineDelta.getSnapshotForSource(sourceKey)
      const latestInterwovenAfterRead = arkmeInterwovenInvalidation.getSnapshotForSource(sourceKey, source.canonicalChatSourceKey)
      const needsPostReadCatchup = timelineWatermarksRef.current.needsCatchupAfterUnifiedRead(scopeKey, {
        tailOnly: tailOnlyHistoricalWindow,
        deltaStart,
        interwovenStart,
        latestDelta: latestDeltaAfterRead,
        latestInterwoven: latestInterwovenAfterRead,
      })
      const replacesWindow = direction === 'initial' || direction === 'refresh' || intent === 'newer-refresh' || rebuilt
      const memberProfilesState = !cachedHistory
        ? timelineWatermarksRef.current.reconcileMemberProfiles(scopeKey, {
          replacesWindow,
          pageEvents: page.unified,
          windowEvents: unified,
          memberProfilesPending: page.cache?.memberProfilesPending === true,
        })
        : undefined
      if (generation === timelineGenerationRef.current && windowRevision === timelineWindowRevisionRef.current
        && needsPostReadCatchup) {
        if (direction !== 'newer' && !(tailOnlyHistoricalWindow && direction === 'older') && catchupPass < 2) await loadTimeline(undefined, true, 40, 'refresh', catchupPass + 1)
        else timelineRefreshScheduler.request()
      } else if (generation === timelineGenerationRef.current && windowRevision === timelineWindowRevisionRef.current
        && (direction === 'refresh' && !authoritativeRead
          || direction === 'newer'
          || direction === 'older' && !cachedHistory
          || memberProfilesState?.canSchedule === true)) {
        const reconcile = pendingTimelineReconcile(sourceKey, source.canonicalChatSourceKey, tailOnlyHistoricalWindow)
        const shouldRetryAfterPaging = reconcile.deltaPending || (reconcile.interwovenPending && reconcile.interwovenScheduled)
        let scheduled = false
        if (direction === 'refresh' && !authoritativeRead ? reconcile.pending : (direction === 'newer' || direction === 'older') && shouldRetryAfterPaging) {
          const pageCursor = direction === 'newer' ? unified.newerCursor : unified.olderCursor
          scheduled = timelineRefreshScheduler.retry(direction === 'refresh'
            ? reconcile.retryKey
            : `${reconcile.retryKey}:${direction}:${pageCursor ?? 'end'}`)
        }
        if (!scheduled && !scheduledNewerTailCatchup && memberProfilesState?.canSchedule) {
          // Member-profile retry budget is owned by ConversationTimelineWatermarkTracker per window;
          // ordinary reconcile/catchup/realtime refreshes keep priority (`other`) on the shared timer
          // and a slot is only charged right before an actual member-profile network read dispatches.
          timelineRefreshScheduler.requestMemberProfile(scopeKey)
        }
      }
      return
    }
    if (direction === 'older' && page.hasMore
      && (page.nextCursor === undefined || sameStateValue(page.nextCursor, cursor))) {
      throw new Error('暂时无法继续加载，请重试')
    }
    // Server topic and Home/All pages omit archived single records, so returned items are unarchived.
    if ((source.kind === 'topic' || source.kind === 'send_to_self') && page.items.length > 0) {
      const activeAccountKey = arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth)
      if (activeAccountKey !== undefined) {
        recordArchiveStore.reconcileVisible(activeAccountKey, page.items.map(item => item.itemUid))
      }
    }
    const cached = conversationCacheRef.current.getTimeline(sourceKey)
    const loadingNewerPage = (cursor?.afterSequence ?? 0) > 0
    const returningToLatest = cursor === undefined || loadingNewerPage && !page.hasMore
    const nextAroundSequenceRange = !returningToLatest && (cached?.mode ?? 'latest') === 'around'
      ? arkmeConversationTimelineSequenceRange(page.items, cached?.aroundSequenceRange)
      : undefined
    const nextAiPolishSettings = cursor === undefined ? page.aiPolishSettings : cached?.aiPolishSettings
    const pendingProjectionItems = cursor === undefined
      ? (cached?.items ?? []).filter(item => item.awaitingTimelineProjection === true
        && !page.items.some(projected => projected.itemUid === item.itemUid))
      : []
    const delta = sourceIsChat ? arkmeChatTimelineDelta.getSnapshotForSource(sourceKey) : undefined
    const removedKeys = new Set(delta?.removedItemKeys ?? [])
    const authoritativeItems = mergeItems(pendingProjectionItems, reconcileTimelinePage(cached?.items ?? [], delta, page.items, readStartDeltas))
    const refreshRange = refreshWindow?.mode === 'around' ? refreshWindow.aroundSequenceRange : undefined
    const refreshedIds = new Set(refreshWindow?.items.filter(item => item.status === 1
      && (refreshRange === undefined
        || (item.sequence ?? 0) >= refreshRange.minimumSequence && (item.sequence ?? 0) <= refreshRange.maximumSequence))
      .map(item => item.itemUid))
    const snapshot: ArkmeConversationTimelineSnapshot = refreshWindow !== undefined && cached !== undefined ? {
      ...cached,
      items: messageMerge.merge(sourceKey, mergeItems(cached.items.filter(item => !refreshedIds.has(item.itemUid)
        && !removedKeys.has(item.timelineItemKey ?? '')), authoritativeItems)),
      fetchedAtMillis: Date.now(),
      aiPolishNotices: page.aiPolishNotices ?? cached.aiPolishNotices,
      ...(page.aiPolishSettings === undefined ? {} : { aiPolishSettings: page.aiPolishSettings }),
      ...(sourceIsChat
        ? { latestSequence: Math.max(cached.latestSequence ?? 0, source.latestSequence ?? 0, ...page.items.map(item => item.sequence ?? 0)) }
        : { recordRevision: currentProjectionRevision }),
    } : {
      mode: cursor === undefined
        ? 'latest'
        : loadingNewerPage && !page.hasMore ? 'latest' : cached?.mode ?? 'latest',
      ...(nextAroundSequenceRange === undefined ? {} : { aroundSequenceRange: nextAroundSequenceRange }),
      items: cursor === undefined
        ? messageMerge.merge(sourceKey, authoritativeItems, Date.now(), cached?.items)
        : messageMerge.filterSuperseded(sourceKey, mergeItems(cached?.items ?? [], authoritativeItems)),
      aiPolishNotices: cursor === undefined ? page.aiPolishNotices ?? [] : cached?.aiPolishNotices ?? [],
      hasMore: loadingNewerPage ? cached?.hasMore ?? false : page.hasMore,
      newerHasMore: loadingNewerPage ? page.hasMore : cursor === undefined ? false : cached?.newerHasMore ?? false,
      fetchedAtMillis: Date.now(),
      ...(sourceIsChat
        ? { latestSequence: Math.max(source.latestSequence ?? 0, ...page.items.map(item => item.sequence ?? 0)) }
        : { recordRevision: currentProjectionRevision }),
      ...(nextAiPolishSettings === undefined ? {} : { aiPolishSettings: nextAiPolishSettings }),
      ...(loadingNewerPage
        ? (cached?.nextCursor === undefined ? {} : { nextCursor: cached.nextCursor })
        : (page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor })),
      ...(loadingNewerPage
        ? (page.nextCursor === undefined ? {} : { newerCursor: page.nextCursor })
        : cursor === undefined || cached?.newerCursor === undefined ? {} : { newerCursor: cached.newerCursor }),
    }
    const contentChanged = !arkmeConversationTimelineContentEqual(cached, snapshot)
    const releasedMoments = conversationCacheRef.current.storeTimeline(sourceKey, snapshot)
    if (source.kind === 'send_to_self' && cursor === undefined) {
      const settledRevision = page.selfPrivacyEpoch !== undefined
        ? Math.max(readSelfPrivacyRevision, arkmeUi.getSelfPrivacyRevision())
        : readSelfPrivacyRevision
      if (selfPrivacySettledRevisionRef.current < settledRevision) {
        selfPrivacySettledRevisionRef.current = settledRevision
      }
    }
    const readIds = new Set(page.items.map(item => item.itemUid))
    conversationCacheRef.current.consumeTimelineDeltaItems(sourceKey, (delta?.items ?? []).filter(item => readIds.has(item.itemUid)))
    if (cursor === undefined) {
      timelineWatermarksRef.current.commitLegacyRead(watermarkScopeKey(sourceKey), {
        authoritative: !fellBackToDeferredLocal && page.cache?.stale !== true,
        deltaStart,
      })
    }
    const releasedMomentsChanged = releasedMoments !== undefined
      && JSON.stringify(releasedMoments) !== JSON.stringify(interwovenMomentsRef.current)
    if (contentChanged || releasedMomentsChanged || intent === 'return-to-latest') {
      const body = bodyRef.current
      pendingViewportRestoreRef.current = {
        sourceKey,
        viewport: intent === 'return-to-latest' ? { scrollTop: 0, stickToBottom: true } : preserve || hadCachedTimeline
          ? body === null ? conversationCacheRef.current.getViewport(sourceKey) : arkmeConversationViewport(body, intent === 'history' || loadingNewerPage ? 'history' : intent === 'refresh' || intent === 'background' ? 'latest-anchor' : undefined)
          : undefined,
      }
      if (intent === 'return-to-latest') {
        setHighlightedTargetUid('')
      }
      if (contentChanged || intent === 'return-to-latest') setTimelineView({
        sourceKey,
        mode: snapshot.mode ?? 'latest',
        aroundSequenceRange: snapshot.aroundSequenceRange,
        items: snapshot.items,
        aiPolishNotices: snapshot.aiPolishNotices,
        aiPolishSettings: snapshot.aiPolishSettings,
        nextCursor: snapshot.nextCursor,
        hasMore: snapshot.hasMore,
        newerCursor: snapshot.newerCursor,
        newerHasMore: snapshot.newerHasMore ?? false,
      })
      if (releasedMomentsChanged && releasedMoments !== undefined) setInterwovenMoments(releasedMoments)
    }
    if (cursor === undefined) {
      setTimelineLoadingKey(current => current === sourceKey ? '' : current)
      setTimelineSkeletonKey(current => current === sourceKey ? '' : current)
    }
    if (generation === timelineGenerationRef.current && windowRevision === timelineWindowRevisionRef.current
      && arkmeChatTimelineDelta.getSnapshotForSource(sourceKey).invalidationRevision > legacyInvalidationRevision) {
      const refresh = loadTimeline(undefined, true, 40, 'refresh')
      if (intent === 'return-to-latest') void refresh.catch(caught => {
        if (generation === timelineGenerationRef.current && windowRevision === timelineWindowRevisionRef.current) setTimelineError(errorMessage(caught))
      })
      else await refresh
    }
  }, [getConversationReadSource, messageMerge, source, sourceIsChat, sourceProjectionRevision, timelineRefreshScheduler, liveTimelineTail, recordMutations])

  useEffect(() => {
    if (!authenticatedAccountKey) return
    const activeScope = authenticatedAccountKey
    const activeAuthRevision = arkmeUi.getSnapshot().authRevision
    return recordArchiveStore.subscribeChanges(event => {
      if (event.scope !== activeScope || event.archived !== false) return
      if (arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== activeScope
        || arkmeUi.getSnapshot().authRevision !== activeAuthRevision) return
      // A restored record can be older than a cached window's oldest boundary; drop cached
      // self-workspace timelines so both the current topic and 全部 reload authoritatively.
      conversationCacheRef.current.forgetTimelinesMatching(key => !key.startsWith('private_chat:') && !key.startsWith('group_chat:'))
      if (activeConversation && source && (source.kind === 'send_to_self' || source.kind === 'topic')
        && activeSourceKeyRef.current === conversationKey) {
        void loadTimeline(undefined, true, 40, 'latest').catch(() => undefined)
      }
    })
  }, [activeConversation, authenticatedAccountKey, conversationKey, loadTimeline, source, ui.authRevision])

  useEffect(() => {
    if (!authenticatedAccountKey) return
    let lastPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    return arkmeUi.subscribe(() => {
      const nextPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
      if (nextPrivacyRevision === lastPrivacyRevision) return
      lastPrivacyRevision = nextPrivacyRevision
      // Immediately withdraw any open personal-source forward picker (and its SourceForwardAttempt/item snapshots)
      // while leaving native (e.g. Codex/DSH) and chat forward pickers open and interactive.
      if (forwardPickerOriginRef.current === 'personal') {
        forwardPickerScopeRef.current?.abort()
        forwardPickerScopeRef.current = undefined
        forwardPickerOriginRef.current = undefined
      }
      setForwardTargetPicker(current => {
        if (current === undefined || current.native !== undefined) return current
        if (current.sourceKey.startsWith('private_chat:') || current.sourceKey.startsWith('group_chat:')) return current
        return undefined
      })
      if (source !== undefined && !sourceIsChat) {
        setRecordDeletion(undefined)
        setTopicAssignment(undefined)
        setSelectMode(undefined)
        setMessageMenu(undefined)
        setSnapshot(undefined)
        setForwardSuccessFeedback(undefined)
        setDrawer(undefined)
        setDetailTarget({ itemUid: '' })
        setDetailBackStack([])
        setCopyLinkDetail(undefined)
        setSelectedMoment(undefined)
        setDetailState(undefined)
        setMomentRelatedView('source-detail')
        setMomentRelatedState({ kind: 'idle' })
        setMomentRelatedDetailState({ kind: 'idle' })
        setRecordReeditComposer(undefined)
        if (composerDraftKey !== undefined) arkmeComposerDraftStore.setExtensionTarget(composerDraftKey, undefined)
      }
      const isActiveSelfTimeline = activeConversation && source !== undefined && !sourceIsChat
        && activeSourceKeyRef.current === conversationKey && conversationKey !== ''
      const skipSelfReload = isActiveSelfTimeline
        && selfPrivacyVerifiedSourceRef.current?.revision === nextPrivacyRevision
        && selfPrivacyVerifiedSourceRef.current.sourceKey === conversationKey
      if (skipSelfReload) {
        selfPrivacyVerifiedSourceRef.current = undefined
      }
      let reloadGeneration = timelineGenerationRef.current
      if (isActiveSelfTimeline) {
        if (!skipSelfReload) {
          timelineGenerationRef.current += 1
          timelineWindowRevisionRef.current += 1
          reloadGeneration = timelineGenerationRef.current
        }
        olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
        newerPreloadRef.current = new ConversationHistoryPreload()
        newerTailCatchupRef.current = undefined
        pendingNewerAfterRefreshRef.current = undefined
        pendingManualNewerRef.current = undefined
        setLoadingOlder(false)
        setLoadingNewer(false)
        setNewerLoadFailure(undefined)
        for (const request of timelineRequestsRef.current.values()) request.controller.abort()
        timelineRequestsRef.current.clear()
        conversationTargetAbortRef.current?.abort()
        conversationTargetAbortRef.current = undefined
        targetReactionAbortRef.current?.abort()
        targetReactionAbortRef.current = undefined
        reactionLayoutCorrectionRef.current?.()
        reactionLayoutCorrectionRef.current = undefined
        conversationTargetPagingRef.current = {
          revision: 0,
          generation: reloadGeneration,
          pages: 0,
          aroundRequested: false,
        }
        pendingConversationTargetLocateRef.current = undefined
        const cachedItemUids = conversationCacheRef.current.getTimeline(conversationKey)?.items.map(item => item.itemUid) ?? []
        messageMerge.forget(conversationKey, [...new Set([...cachedItemUids, ...renderedTimelineItemUidsRef.current])])
        liveTimelineTail.clear()
        setInterwovenMoments([])
        if (!skipSelfReload) {
          setTimelineView(current => current.sourceKey !== conversationKey ? current : {
            sourceKey: conversationKey, mode: 'latest', items: [], aiPolishNotices: [], hasMore: false, newerHasMore: false,
            aroundSequenceRange: undefined, aiPolishSettings: undefined, nextCursor: undefined, newerCursor: undefined,
          })
        }
      }
      conversationCacheRef.current.forgetTimelinesMatching(key => !key.startsWith('private_chat:') && !key.startsWith('group_chat:'))
      if (isActiveSelfTimeline && !skipSelfReload) {
        void loadTimeline(undefined, false, 40, 'privacy-reload').catch(caught => {
          if (timelineGenerationRef.current === reloadGeneration) {
            setTimelineLoadingKey(current => current === conversationKey ? '' : current)
            setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
            setTimelineError(errorMessage(caught))
          }
        })
      }
    })
  }, [activeConversation, authenticatedAccountKey, composerDraftKey, conversationKey, liveTimelineTail, loadTimeline, messageMerge, setRecordReeditComposer, source, sourceIsChat])

  useEffect(() => {
    if (!activeConversation || !authenticatedAccountKey || !source || !isArkmeSelfWorkspaceSource(source)) return
    const activeScope = authenticatedAccountKey
    const activeKey = conversationKey
    const activeAuthRevision = arkmeUi.getSnapshot().authRevision
    const isCurrent = () => activeSourceKeyRef.current === activeKey
      && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === activeScope
      && arkmeUi.getSnapshot().authRevision === activeAuthRevision
    recordArchiveStore.refresh(activeScope, isCurrent)
  }, [activeConversation, authenticatedAccountKey, conversationKey, source, ui.authRevision])
  const hydrateUnreadLocalPreview = useCallback(async (
    sourceRef: string,
    targetKey: string,
    generation: number,
    readThrough: number | undefined,
  ): Promise<boolean> => {
    if (!sourceIsChat || !activeConversationRef.current) return false
    if (conversationCacheRef.current.getTimeline(targetKey) !== undefined) return true
    if (arkmeChatTimelineDelta.getSnapshotForSource(targetKey).syncReset?.access === 'restricted') return false
    unreadLocalPreviewAbortRef.current?.abort()
    const controller = new AbortController()
    unreadLocalPreviewAbortRef.current = controller
    const applyPreview = (localPage: ArkmeTimelinePage): boolean => {
      const localUnified = localPage.unified
      if (!localUnified || controller.signal.aborted
        || generation !== timelineGenerationRef.current
        || !activeConversationRef.current
        || cacheAccountKeyRef.current !== authenticatedAccountKey
        || conversationCacheRef.current.getTimeline(targetKey) !== undefined) return false
      const removedKeys = new Set(arkmeChatTimelineDelta.getSnapshotForSource(targetKey).removedItemKeys)
      const localWindow = removeUnifiedTimelineItems(localUnified, removedKeys)
      if (localWindow.events.length === 0) return false
      // Lock auto-read for skipped unread sequences while locating the first unread message.
      activateUnreadFallbackGuard(visibleUnreadLocateKey, readThrough)
      const snapshot: ArkmeConversationTimelineSnapshot = {
        cache: localPage.cache,
        mode: 'latest',
        unified: localWindow,
        items: messageMerge.merge(targetKey, localWindow.events.flatMap(event => event.kind === 'message' ? [event.item] : []), Date.now(), undefined, localWindow),
        aiPolishNotices: [],
        hasMore: localUnified.olderHasMore,
        newerHasMore: localUnified.newerHasMore,
        ...(localUnified.olderCursor ? { nextCursor: { unified: { mode: 'older', ...(!localUnified.windowTokens.length ? { cacheOnly: true } : {}), cursor: localUnified.olderCursor } } } : {}),
        ...(localUnified.newerCursor ? { newerCursor: { unified: { mode: 'newer', cursor: localUnified.newerCursor } } } : {}),
      }
      conversationCacheRef.current.storeTimeline(targetKey, snapshot)
      setTimelineView(current => ({
        ...snapshot,
        sourceKey: targetKey,
        mode: 'latest',
        aroundSequenceRange: undefined,
        items: messageMerge.merge(targetKey, snapshot.items, Date.now(), current.sourceKey === targetKey ? current.items : []),
        aiPolishSettings: undefined,
        nextCursor: snapshot.nextCursor,
        newerCursor: snapshot.newerCursor,
        newerHasMore: snapshot.newerHasMore ?? false,
      }))
      setTimelineLoadingKey(current => current === targetKey ? '' : current)
      setTimelineSkeletonKey(current => current === targetKey ? '' : current)
      return true
    }
    const race = raceInitialConversationCache(
      signal => callArkme<ArkmeTimelinePage>('source.timeline', {
        sourceRef,
        limit: 40,
        cursor: { unified: { mode: 'initial', cacheOnly: true, ...(source?.accessKind === 'team_delegation' ? { optimisticDelegationPreview: true } : {}) } },
      }, signal),
      controller.signal,
      false,
      40,
    )
    try {
      const fast = await race.fastResult
      if (fast?.unified) return applyPreview(fast)
      void race.lateResult.then(late => {
        if (late?.unified && applyPreview(late)) {
          setUnreadLocateBanner(current => current?.scopeKey === targetKey ? current : { scopeKey: targetKey, phase: 'locating' })
        }
      })
      return false
    } catch {
      race.cancel()
      return false
    }
  }, [activateUnreadFallbackGuard, authenticatedAccountKey, messageMerge, source?.accessKind, sourceIsChat, visibleUnreadLocateKey])

  const locateFirstUnread = useCallback(async (): Promise<boolean> => {
    if (!source || !sourceIsChat || !activeConversation || firstUnreadRequest.current) return false
    const current = getConversationReadSource()
    if (!current?.unreadCount || current.readSequence === undefined) return false
    const after = current.readSequence
    const generation = timelineGenerationRef.current
    const request = new AbortController()
    firstUnreadRequest.current = request
    const deadlineAt = Date.now() + 5_000
    const locateBudget = createTimeoutBudget(5_000)
    const locateSignal = AbortSignal.any([request.signal, locateBudget.signal])
    try {
      const cached = conversationCacheRef.current.getTimeline(conversationKey)
      // buildConversationUnreadCoverage checks contiguous sequences from `after + 1`, so an already-cached
      // first unread remains valid even when newer tail messages marked the window stale.
      const local = findCachedConversationFirstUnread(cached?.unified, after)
      const first = local ?? await withArkmeReadDeadline(async signal => {
        const legacy = () => findConversationFirstUnread(after, current.latestSequence,
          afterSequence => callArkme<ArkmeTimelinePage>('source.timeline', {
            sourceRef: source.sourceRef, cursor: { afterSequence }, limit: 20, deferBotProfiles: true,
          }, signal), signal)
        try {
          const result = await callArkme<ArkmeTimelinePage>('source.timeline', {
            sourceRef: source.sourceRef, cursor: { afterSequence: after, firstUnread: true }, limit: 1, deferBotProfiles: true,
          }, signal)
          if (result.hasMore) return await legacy()
          return result.items.find(item => item.sequence !== undefined && item.sequence > after
            && item.status === 1 && item.recordOwnerUserId && isIncomingForRead(item))
        } catch (caught) {
          if (caught instanceof ArkmeClientError && caught.body.code === 'chat-unread-locate-unsupported') return await legacy()
          throw caught
        }
      }, locateSignal)
      if (request.signal.aborted || generation !== timelineGenerationRef.current || !activeConversationRef.current
        || cacheAccountKeyRef.current !== authenticatedAccountKey || arkmeUi.getSnapshot().conversationTarget
        || arkmeChatTimelineDelta.getSnapshotForSource(conversationKey).syncReset?.access === 'restricted') return false
      if (!first || first.sequence === undefined) return false
      setUnreadMarker({ scope: visibleUnreadLocateKey, sequence: first.sequence, through: after })
      if (unreadLocateUserScrolledRef.current.scopeKey === conversationKey && unreadLocateUserScrolledRef.current.scrolled) {
        // User already started scrolling the locally-painted conversation: never yank the viewport,
        // and keep the unread fallback guard active so scrolling near the tail does not auto-read
        // skipped earlier unread messages until the user jumps or scrolls back to them.
        activateUnreadFallbackGuard(visibleUnreadLocateKey, after)
        setUnreadLocateBanner({
          scopeKey: conversationKey,
          phase: 'ready',
          target: {
            itemUid: first.itemUid,
            sendAtMillis: first.sendAtMillis,
            recordOwnerUserId: conversationTargetIdentity(first),
            sequence: first.sequence,
            through: after,
          },
        })
        return true
      }
      arkmeUi.showConversationTarget(source, first.itemUid, first.sendAtMillis, conversationTargetIdentity(first),
        undefined, false, false, undefined, undefined, true, { deadlineAt, through: after })
      return true
    } catch (caught) {
      if (invalidatesTimelineAccess(caught)) throw caught
      if (locateBudget.signal.aborted && !request.signal.aborted
        && (caught === locateBudget.reason || caught === locateSignal.reason)) return false
      if (!isArkmeRequestAbort(caught, request.signal)) throw caught
      return false
    } finally {
      locateBudget.cleanup()
      if (firstUnreadRequest.current === request) firstUnreadRequest.current = undefined
    }
  }, [activateUnreadFallbackGuard, activeConversation, authenticatedAccountKey, conversationKey, getConversationReadSource, source, sourceIsChat, visibleUnreadLocateKey])
  useLayoutEffect(() => {
    scheduledTimelineRefreshRef.current = () => {
      if (!activeConversation || !authenticated) return
      const generation = timelineGenerationRef.current
      const pendingLatest = pendingUnreadSyncResetLatestRef.current
      const retryingSyncResetLatest = pendingLatest?.key === conversationKey && pendingLatest.generation === generation
      if (retryingSyncResetLatest && arkmeUi.getSnapshot().conversationTarget) {
        pendingUnreadSyncResetLatestRef.current = undefined
        return
      }
      if (retryingSyncResetLatest && timelineRequestsRef.current.get('initial')?.returnToLatest) return
      void loadTimeline(
        undefined,
        !retryingSyncResetLatest,
        40,
        retryingSyncResetLatest ? 'return-to-latest' : 'refresh',
        0,
        undefined,
        !retryingSyncResetLatest,
      ).then(() => {
        if (retryingSyncResetLatest
          && pendingUnreadSyncResetLatestRef.current === pendingLatest
          && conversationCacheRef.current.getTimeline(conversationKey) !== undefined) {
          pendingUnreadSyncResetLatestRef.current = undefined
        }
      }).catch(caught => {
        if (retryingSyncResetLatest && pendingUnreadSyncResetLatestRef.current === pendingLatest) {
          pendingUnreadSyncResetLatestRef.current = undefined
        }
        if (generation === timelineGenerationRef.current) {
          setTimelineLoadingKey(current => current === conversationKey ? '' : current)
          setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
          setTimelineError(errorMessage(caught))
        }
      })
    }
  }, [activeConversation, authenticated, conversationKey, loadTimeline])

  useEffect(() => {
    if (!activeConversation || source === undefined || authenticatedUserId === undefined) return
    let changed = false
    let needsRefresh = false
    let warningText = ''
    const sourceKey = arkmeSourceIdentityKey(source)
    for (const task of fileTasks.tasks) {
      const supersededKey = `${authenticatedAccountKey ?? ''}\0${task.taskRef}`
      if (task.result?.contentSuperseded && !notifiedSupersededTasks.current.has(supersededKey)) {
        notifiedSupersededTasks.current.add(supersededKey)
        if (notifiedSupersededTasks.current.size > 200) {
          const oldest = notifiedSupersededTasks.current.values().next().value as string | undefined
          if (oldest !== undefined) notifiedSupersededTasks.current.delete(oldest)
        }
        const cacheMutated = applySupersededSend(sourceKey, task.recordUid, task.result, true)
        if (task.state !== 'sent' || fileTasks.activeTaskKeys.has(task.taskRef) || cacheMutated) {
          changed = true
          needsRefresh = true
        }
      }
      if (task.state !== 'sent' || !fileTasks.activeTaskKeys.has(task.taskRef) || notifiedFileTasks.current.has(task.taskRef)) continue
      notifiedFileTasks.current.add(task.taskRef)
      if (notifiedFileTasks.current.size > 200) {
        const oldest = notifiedFileTasks.current.values().next().value as string | undefined
        if (oldest !== undefined) notifiedFileTasks.current.delete(oldest)
      }
      changed = true
      // Ordinary chat sends already schedule a Host projection. Let that
      // projection land before the receipt's bounded catch-up below.
      needsRefresh ||= !sourceIsChat || source.accessKind === 'team_delegation' || !task.result?.sequence || Boolean(task.result?.contentSuperseded)
      if (task.result?.contentSuperseded) {
        applySupersededSend(sourceKey, task.recordUid, task.result, true)
      } else if (task.fileRefs.length) {
        messageMerge.retain(sourceKey, fileTaskTimelineItem(task))
      }
      if ((task.result?.warningText ?? '') !== '') warningText = task.result?.warningText ?? ''
    }
    if (changed) {
      if (isArkmeSelfWorkspaceSource(source)) arkmeUi.recordChanged()
      else arkmeUi.chatChanged()
      if (warningText !== '') setError(warningText)
      if (needsRefresh) timelineRefreshScheduler.request()
    }
    // Recover the acceptance boundary after a page refresh without producing a second send.
    const current = arkmeComposerDraftStore.get(composerDraftKey)
    const refs = current.attachments.flatMap(item => item.localFile ? [item.localFile.fileRef] : [])
    if ((current.fileSendIdentity !== undefined || arkmeComposerDraftStore.isRestored(composerDraftKey)) && refs.length > 0 && refs.length === current.attachments.length && fileTasks.tasks.some(task =>
      (current.fileSendIdentity === undefined || current.fileSendIdentity.recordUid === task.recordUid) &&
      task.content.textContent === serializeArkmeComposerDraft(current).text.trim() && JSON.stringify(task.fileRefs) === JSON.stringify(refs))) {
      arkmeComposerDraftStore.clear(composerDraftKey)
    }
  }, [activeConversation, applySupersededSend, authenticatedAccountKey, messageMerge, fileTasks.tasks, fileTasks.activeTaskKeys, source, sourceIsChat,
    authenticatedUserId, timelineRefreshScheduler, composerDraftKey])

  useEffect(() => {
    const target = ui.conversationTarget
    if (!activeConversation || !authenticated || source === undefined || target === undefined
      || timelineStateKey !== conversationKey
      || arkmeUi.getSnapshot().conversationTarget?.revision !== target.revision) return
    if (conversationTargetLocatedRevisionRef.current === target.revision) return
    if (conversationTargetPagingRef.current.revision !== target.revision
      || conversationTargetPagingRef.current.generation !== timelineGenerationRef.current) {
      unreadLocateReadScope.current = undefined
      // A newer locate wins even when its row is already loaded (no around request).
      const returning = timelineRequestsRef.current.get('initial')
      if (returning?.returnToLatest) {
        returning.controller.abort()
        timelineRequestsRef.current.delete('initial')
        timelineWindowRevisionRef.current += 1
        setLoadingOlder(false)
        setLoadingNewer(false)
      }
      if (!target.firstUnread) {
        unreadEntryInFlightRef.current = undefined
        pendingUnreadSyncResetLatestRef.current = undefined
      }
      conversationTargetAbortRef.current?.abort()
      conversationTargetAbortRef.current = undefined
      targetReactionAbortRef.current?.abort()
      targetReactionAbortRef.current = undefined
      reactionLayoutCorrectionRef.current?.()
      reactionLayoutCorrectionRef.current = undefined
      conversationTargetPagingRef.current = {
        revision: target.revision,
        generation: timelineGenerationRef.current,
        pages: 0,
        aroundRequested: false,
      }
      newerPreloadRef.current = new ConversationHistoryPreload()
      if (pendingConversationTargetLocateRef.current?.revision !== target.revision) {
        pendingConversationTargetLocateRef.current = undefined
      }
      clearTimeout(calendarHighlightTimerRef.current)
      pendingMessageHighlightRef.current?.()
      setHighlightedTargetUid('')
    }
    const highlightUid = target.momentId ? `moment:${target.momentId}` : target.itemUid
    if (target.momentId && !interwovenMoments.some(moment => moment.momentId === target.momentId)) {
      finishCalendarNavigation(target.revision, '该群聊互动已不可用，请刷新后重试')
      arkmeUi.consumeConversationTarget(target.revision)
      return
    }
    const cachedTargetRecord = !target.systemRef && !target.contextRef
      ? findConversationRecord(items, target, item => item)
      : undefined
    const cachedTargetLocatable = cachedTargetRecord !== undefined && (!target.firstUnread
      || (cachedTargetRecord.status === 1 && (!source || recordMutations.project(cachedTargetRecord, source, selfSources) !== undefined)))
    if (target.systemRef && conversationCacheRef.current.getTimeline(conversationKey)?.unified?.events.some(event => event.eventId === target.itemUid)
      || target.contextRef && conversationCacheRef.current.getTimeline(conversationKey)?.unified?.events.some(event => event.kind === 'offline-context' && event.entryRef === target.contextRef)
      || cachedTargetLocatable
      || target.momentId && recordOwnerId(target.recordOwnerUserId) === 0) {
      if (pendingConversationTargetLocateRef.current?.revision === target.revision) return
      let animationFrame = 0
      let remainingRenderAttempts = 3
      const reactionLocateController = new AbortController()
      const locateRenderedTarget = () => {
        const body = bodyRef.current
        const row = arkmeConversationTargetRow(body, target)
        if (body === null || row === undefined) {
          if (remainingRenderAttempts > 0) {
            remainingRenderAttempts -= 1
            animationFrame = requestAnimationFrame(locateRenderedTarget)
            return
          }
          if (messageActionStatusTimerRef.current !== undefined) window.clearTimeout(messageActionStatusTimerRef.current)
          if (target.firstUnread && unreadLocateBannerRef.current?.scopeKey === conversationKey) setUnreadLocateBanner(undefined)
          if (!finishCalendarNavigation(target.revision, '已加载对应快记，但暂时无法定位到它')) {
            setMessageActionStatus('已加载对应快记，但暂时无法定位到它')
          }
          messageActionStatusTimerRef.current = window.setTimeout(() => {
            setMessageActionStatus('')
            messageActionStatusTimerRef.current = undefined
          }, MESSAGE_ACTION_NOTICE_MS)
          arkmeUi.consumeConversationTarget(target.revision)
          return
        }
        const locate = () => {
          // Explicit message navigation supersedes a cached conversation's bottom/reading restore.
          // Match the around-message path even when the target was already cached.
          pendingViewportRestoreRef.current = undefined
          viewportRestoreIntentRef.current = false
          targetReactionAbortRef.current?.abort()
          targetReactionAbortRef.current = undefined
          reactionLayoutCorrectionRef.current?.()
          reactionLayoutCorrectionRef.current = undefined
          const calendarLocate = ownsCalendarNavigation(target.revision)
          cancelConversationFollow(body)
          const top = arkmeConversationTargetScrollTop(body, row, calendarLocate || target.firstUnread ? 'start' : 'center')
          const finish = () => {
            if (reactionLocateController.signal.aborted || arkmeUi.getSnapshot().conversationTarget?.revision !== target.revision) return
            if (target.firstUnread) {
              conversationCacheRef.current.storeViewport(conversationKey, arkmeConversationViewport(body, 'history'))
              unreadLocateReadScope.current = visibleUnreadLocateKey
              clearUnreadFallbackGuard(visibleUnreadLocateKey)
              setUnreadLocateBanner(current => current?.scopeKey === conversationKey ? undefined : current)
            }
            conversationTargetLocatedRevisionRef.current = target.revision
            const calendarFinished = finishCalendarNavigation(target.revision)
            if (!target.firstUnread) highlightLocatedMessage(body, row, highlightUid, target.transientHighlight === true, calendarFinished || target.transientHighlight === true)
            if (target.openDetail === true) openLocatedDetail(target, target.revision)
            arkmeUi.consumeConversationTarget(target.revision)
          }
          if (calendarLocate || target.contextRef || target.systemRef || target.firstUnread) {
            body.scrollTo({ top, behavior: 'auto' })
            finish()
          } else scrollConversationTo(body, top, finish)
        }
        // Scroll and highlight immediately; hydrate only the target message's reactions
        // at interactive priority and perform a bounded one-shot layout correction if needed.
        locate()
        if (target.transientHighlight) {
          const item = findConversationRecord(items, target, item => item)
          if (item && row.querySelector('[data-arkme-reaction-ready="false"]')) {
            targetReactionAbortRef.current?.abort()
            const reactionController = new AbortController()
            targetReactionAbortRef.current = reactionController
            void prepareTimelineReactions([item], reactionController.signal, { interactive: true }).catch(() => undefined)
            const calendarLocate = ownsCalendarNavigation(target.revision)
            reactionLayoutCorrectionRef.current?.()
            reactionLayoutCorrectionRef.current = watchReactionLayoutCorrection(body, row, () => {
              if (bodyRef.current !== body || isConversationFollowing(body)) return
              const correctedTop = arkmeConversationTargetScrollTop(body, row, calendarLocate || target.firstUnread ? 'start' : 'center')
              if (retargetConversationScroll(body, correctedTop)) return
              cancelConversationFollow(body)
              body.scrollTo({ top: correctedTop, behavior: 'auto' })
            })
          }
        }
      }
      locateRenderedTarget()
      return () => { reactionLocateController.abort(); if (animationFrame !== 0) cancelAnimationFrame(animationFrame) }
    }
    if (arkmeChatTimelineDelta.getSnapshotForSource(conversationKey).syncReset?.access === 'restricted') {
      if (target.firstUnread && unreadLocateBannerRef.current?.scopeKey === conversationKey) setUnreadLocateBanner(undefined)
      return
    }
    if ((source.kind === 'private_chat' || source.kind === 'group_chat')
      && (target.systemRef || target.contextRef || recordOwnerId(target.recordOwnerUserId) !== 0)
      && !conversationTargetPagingRef.current.aroundRequested) {
      conversationTargetPagingRef.current.aroundRequested = true
      const generation = timelineGenerationRef.current
      for (const request of timelineRequestsRef.current.values()) request.controller.abort()
      timelineRequestsRef.current.clear()
      const windowRevision = ++timelineWindowRevisionRef.current
      timelineWatermarksRef.current.clearScheduledRefreshReason(watermarkScopeKey(conversationKey))
      setLoadingOlder(false)
      setLoadingNewer(false)
      const controller = new AbortController()
      conversationTargetAbortRef.current?.abort()
      conversationTargetAbortRef.current = controller
      targetReactionAbortRef.current?.abort()
      targetReactionAbortRef.current = undefined
      reactionLayoutCorrectionRef.current?.()
      reactionLayoutCorrectionRef.current = undefined
      const finishScheduledRead = timelineRefreshScheduler.begin(false)
      const fallbackThrough = target.unreadLocate?.through ?? getConversationReadSource()?.readSequence
      const remainingBudgetMs = target.firstUnread
        ? (target.unreadLocate !== undefined ? target.unreadLocate.deadlineAt - Date.now() : 5_000)
        : undefined
      const fallbackToLatestFromUnreadTarget = () => {
        unreadLocalPreviewAbortRef.current?.abort()
        unreadLocalPreviewAbortRef.current = undefined
        if (unreadLocateBannerRef.current?.scopeKey === conversationKey) setUnreadLocateBanner(undefined)
        setLoadingOlder(false)
        setLoadingNewer(false)
        setUnreadMarker(undefined)
        activateUnreadFallbackGuard(visibleUnreadLocateKey, fallbackThrough)
        arkmeUi.consumeConversationTarget(target.revision)
        if (activeConversationRef.current) {
          void loadTimeline(undefined, false, 40, 'return-to-latest').catch(fallbackErr => {
            if (generation === timelineGenerationRef.current) {
              setTimelineLoadingKey(current => current === conversationKey ? '' : current)
              setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
              setTimelineError(errorMessage(fallbackErr))
            }
          })
        }
      }
      if (target.firstUnread && remainingBudgetMs !== undefined && remainingBudgetMs <= 0) {
        conversationTargetAbortRef.current = undefined
        if (pendingConversationTargetLocateRef.current?.revision === target.revision) {
          pendingConversationTargetLocateRef.current = undefined
        }
        finishScheduledRead()
        fallbackToLatestFromUnreadTarget()
        return
      }
      const aroundBudget = target.firstUnread
        ? createTimeoutBudget(remainingBudgetMs ?? 5_000)
        : undefined
      const aroundSignal = aroundBudget ? AbortSignal.any([controller.signal, aroundBudget.signal]) : controller.signal
      let readStartDeltas = new Map<string, ArkmeTimelineItem>()
      const aroundStartDelta = arkmeChatTimelineDelta.getSnapshotForSource(conversationKey)
      const aroundStartInterwoven = arkmeInterwovenInvalidation.getSnapshotForSource(conversationKey, source.canonicalChatSourceKey)
      void withArkmeReadDeadline(signal => retryArkmeRead<ArkmeTimelineAroundPage>(() => {
        readStartDeltas = new Map(arkmeChatTimelineDelta.getSnapshotForSource(conversationKey).items.map(item => [item.itemUid, item]))
        if (target.systemRef || target.contextRef) return callArkme<ArkmeTimelinePage>('source.timeline', {
          sourceRef: source.sourceRef, deferBotProfiles: true, cursor: { unified: { mode: 'around', ...(target.systemRef ? { systemRef: target.systemRef } : { contextRef: target.contextRef }), limit: 40 } },
        }, signal).then(page => {
          if (!page.unified) throw new Error(target.systemRef ? '系统通知定位暂不可用' : '线下交流定位暂不可用')
          return { ...page, anchorItemUid: target.itemUid, anchorIndex: -1, anchorSequence: 0,
            olderHasMore: page.unified.olderHasMore, newerHasMore: page.unified.newerHasMore,
            ...(page.unified.olderCursor ? { olderCursor: { unified: { mode: 'older' as const, cursor: page.unified.olderCursor } } } : {}),
            ...(page.unified.newerCursor ? { newerCursor: { unified: { mode: 'newer' as const, cursor: page.unified.newerCursor } } } : {}),
          }
        })
        return callArkme<ArkmeTimelineAroundPage>('source.timeline-around', {
          sourceRef: source.sourceRef,
          itemUid: target.itemUid,
          recordOwnerUserId: target.recordOwnerUserId,
          beforeLimit: 20,
          afterLimit: 20,
          deferBotProfiles: true,
          ...(conversationCacheRef.current.getTimeline(conversationKey) === undefined ? { firstPaint: true } : {}),
        }, signal)
      }, { signal }), aroundSignal).then(page => {
        if (controller.signal.aborted || generation !== timelineGenerationRef.current
          || windowRevision !== timelineWindowRevisionRef.current
          || cacheAccountKeyRef.current !== authenticatedAccountKey
          || arkmeUi.getSnapshot().conversationTarget?.revision !== target.revision) return
        const cached = conversationCacheRef.current.getTimeline(conversationKey)
        const delta = sourceIsChat ? arkmeChatTimelineDelta.getSnapshotForSource(conversationKey) : undefined
        const removedKeys = new Set(delta?.removedItemKeys ?? [])
        const syncChangesSnapshot = delta?.syncChanges
        const projectedUnified = page.unified
          ? (() => {
            let next = removeUnifiedTimelineItems(page.unified, removedKeys)
            if (syncChangesSnapshot?.size) next = projectCommittedChatWindow(next, syncChangesSnapshot, removedKeys)
            return next
          })()
          : undefined
        const rawPageItems = page.unified ? page.items : reconcileTimelinePage(cached?.items ?? [],
          delta, page.items, readStartDeltas)
        const rawItems = rawPageItems.flatMap(item => {
          if (item.timelineItemKey && removedKeys.has(item.timelineItemKey)) return []
          if (!syncChangesSnapshot?.size) return [item]
          const committed = projectCommittedChatMessage(item, syncChangesSnapshot)
          return committed ? [committed] : []
        })
        const items = page.unified ? rawItems : messageMerge.filterSuperseded(conversationKey, rawItems)
        const locatedRecord = target.systemRef || target.contextRef
          ? undefined
          : findConversationRecord(items, target, item => item)
        const locatedTarget = target.systemRef
          ? projectedUnified?.events.some(event => event.eventId === target.itemUid)
          : target.contextRef
          ? projectedUnified?.events.some(event => event.kind === 'offline-context' && event.entryRef === target.contextRef)
          : target.firstUnread
          ? (projectedUnified
            ? projectedUnified.events.some(event => event.kind === 'message'
              && event.contentStatus !== 'unavailable'
              && event.item.status === 1
              && matchesConversationRecord(event.item, target)
              && (!source || recordMutations.project(event.item, source, selfSources) !== undefined))
            : locatedRecord !== undefined
              && locatedRecord.status === 1
              && (!source || recordMutations.project(locatedRecord, source, selfSources) !== undefined))
          : locatedRecord !== undefined
        if (!locatedTarget) throw new Error(target.systemRef ? '该系统通知已不可用，请刷新后重试' : target.contextRef ? '该线下交流已不可用，请刷新后重试' : '未找到要定位的快记')
        // Commit messages immediately; only elevate the single anchor target's reaction read.
        if (target.transientHighlight && locatedRecord?.messageActionRef) {
          targetReactionAbortRef.current?.abort()
          const reactionController = new AbortController()
          targetReactionAbortRef.current = reactionController
          void prepareTimelineReactions([locatedRecord], reactionController.signal, { interactive: true }).catch(() => undefined)
        }
        unreadLocalPreviewAbortRef.current?.abort()
        unreadLocalPreviewAbortRef.current = undefined
        if (unreadLocateBannerRef.current?.scopeKey === conversationKey) setUnreadLocateBanner(undefined)
        timelineRequestsRef.current.get('initial')?.controller.abort()
        timelineRequestsRef.current.delete('initial')
        timelineWindowRevisionRef.current += 1
        olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
        newerPreloadRef.current = new ConversationHistoryPreload()
        newerTailCatchupRef.current = undefined
        pendingNewerAfterRefreshRef.current = undefined
        pendingManualNewerRef.current = undefined
        setLoadingOlder(false)
        setLoadingNewer(false)
        const nextAroundSequenceRange = arkmeConversationTimelineSequenceRange(items)
        const mode = target.firstUnread && projectedUnified?.newerHasMore === false ? 'latest' : 'around'
        const snapshot: ArkmeConversationTimelineSnapshot = {
          mode,
          ...(nextAroundSequenceRange === undefined ? {} : { aroundSequenceRange: nextAroundSequenceRange }),
          unified: projectedUnified,
          cache: page.cache,
          items,
          aiPolishNotices: cached?.aiPolishNotices ?? [],
          hasMore: page.olderHasMore,
          newerHasMore: page.newerHasMore,
          fetchedAtMillis: Date.now(),
          ...(sourceIsChat
            ? { latestSequence: Math.max(page.latestKnownSequence ?? 0, ...page.items.map(item => item.sequence ?? 0)) }
            : { recordRevision: sourceProjectionRevision }),
          ...(cached?.aiPolishSettings === undefined ? {} : { aiPolishSettings: cached.aiPolishSettings }),
          ...(page.olderCursor === undefined ? {} : { nextCursor: page.olderCursor }),
          ...(page.newerCursor === undefined ? {} : { newerCursor: page.newerCursor }),
        }
        const commitRevision = ++timelineCommitRevisionRef.current
        conversationCacheRef.current.storeTimeline(conversationKey, snapshot)
        const aroundScopeKey = watermarkScopeKey(conversationKey)
        const aroundTailOnly = Boolean(page.unified && mode === 'around' && snapshot.newerHasMore)
        const authoritativeAroundRead = (!page.unified || page.unified.complete) && page.cache?.stale !== true
        if (page.unified) {
          timelineWatermarksRef.current.commitUnifiedRead(aroundScopeKey, {
            direction: 'around',
            tailOnly: aroundTailOnly,
            authoritative: authoritativeAroundRead,
            deltaStart: aroundStartDelta,
            interwovenStart: aroundStartInterwoven,
          })
        } else {
          timelineWatermarksRef.current.commitLegacyRead(aroundScopeKey, {
            authoritative: authoritativeAroundRead,
            deltaStart: aroundStartDelta,
          })
        }
        const readIds = new Set(page.items.map(item => item.itemUid))
        conversationCacheRef.current.consumeTimelineDeltaItems(conversationKey, (delta?.items ?? []).filter(item => readIds.has(item.itemUid)))
        conversationTargetAbortRef.current = undefined
        pendingViewportRestoreRef.current = undefined
        setMemberEventWindowRevision(value => value+1)
        pendingConversationTargetLocateRef.current = {
          sourceKey: conversationKey,
          itemUid: target.itemUid,
          recordOwnerUserId: target.recordOwnerUserId,
          sequence: target.sequence,
          revision: target.revision,
          transientHighlight: target.transientHighlight === true,
          ...(target.firstUnread ? { firstUnread: true, fallbackThrough, commitRevision } : {}),
          ...(target.momentId ? { momentId: target.momentId } : {}),
          ...(target.contextRef ? { contextRef: target.contextRef } : {}),
          ...(target.systemRef ? { systemRef: target.systemRef } : {}),
        }
        setTimelineView({
          sourceKey: conversationKey,
          unified: snapshot.unified,
          cache: snapshot.cache,
          mode,
          aroundSequenceRange: snapshot.aroundSequenceRange,
          items: snapshot.items,
          aiPolishNotices: snapshot.aiPolishNotices,
          aiPolishSettings: snapshot.aiPolishSettings,
          nextCursor: snapshot.nextCursor,
          hasMore: snapshot.hasMore,
          newerCursor: snapshot.newerCursor,
          newerHasMore: snapshot.newerHasMore ?? false,
          commitRevision,
        })
        if (!target.firstUnread) {
          setTimelineLoadingKey(current => current === conversationKey ? '' : current)
          setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
        }
        const aroundMemberProfiles = page.unified
          ? timelineWatermarksRef.current.reconcileMemberProfiles(aroundScopeKey, {
            replacesWindow: true,
            pageEvents: page.unified,
            windowEvents: snapshot.unified,
            memberProfilesPending: page.cache?.memberProfilesPending === true,
          })
          : undefined
        const aroundNeedsRefresh = timelineWatermarksRef.current.needsRefreshAfterAround(aroundScopeKey, {
          isUnified: Boolean(page.unified),
          tailOnly: aroundTailOnly,
          latestDelta: arkmeChatTimelineDelta.getSnapshotForSource(conversationKey),
          latestInterwoven: arkmeInterwovenInvalidation.getSnapshotForSource(conversationKey, source.canonicalChatSourceKey),
        })
        if (aroundNeedsRefresh) {
          void loadTimeline(undefined, true, 40, 'refresh').catch(caught => { setTimelineError(errorMessage(caught)) })
        } else if (aroundMemberProfiles?.canSchedule) {
          timelineRefreshScheduler.requestMemberProfile(aroundScopeKey)
        }
      }).catch(caught => {
        const budgetTimedOut = aroundBudget !== undefined && aroundBudget.signal.aborted && !controller.signal.aborted
          && (caught === aroundBudget.reason || caught === aroundSignal.reason)
        if (!budgetTimedOut && isArkmeRequestAbort(caught, controller.signal)) return
        if (generation !== timelineGenerationRef.current || windowRevision !== timelineWindowRevisionRef.current
          || cacheAccountKeyRef.current !== authenticatedAccountKey
          || arkmeUi.getSnapshot().conversationTarget?.revision !== target.revision) return
        conversationTargetAbortRef.current = undefined
        if (pendingConversationTargetLocateRef.current?.revision === target.revision) {
          pendingConversationTargetLocateRef.current = undefined
        }
        if (target.firstUnread && !invalidatesTimelineAccess(caught, false)) {
          fallbackToLatestFromUnreadTarget()
          return
        }
        if (target.firstUnread) {
          if (unreadLocateBannerRef.current?.scopeKey === conversationKey) setUnreadLocateBanner(undefined)
          setUnreadMarker(undefined)
          setForegroundReadRevision(value => value + 1)
        }
        const message = errorMessage(caught) || '暂时无法定位这条快记'
        if (!finishCalendarNavigation(target.revision, message)) {
          if (messageActionStatusTimerRef.current !== undefined) window.clearTimeout(messageActionStatusTimerRef.current)
          setMessageActionStatus(message)
          messageActionStatusTimerRef.current = window.setTimeout(() => {
            setMessageActionStatus('')
            messageActionStatusTimerRef.current = undefined
          }, MESSAGE_ACTION_NOTICE_MS)
        }
        const cachedOnAroundFailure = conversationCacheRef.current.getTimeline(conversationKey)
        if (timelineWatermarksRef.current.needsRefreshAfterAroundFailure(watermarkScopeKey(conversationKey), {
          cachedIsLegacy: cachedOnAroundFailure !== undefined && cachedOnAroundFailure.unified === undefined,
          cachedTailOnly: Boolean(cachedOnAroundFailure?.unified && cachedOnAroundFailure.mode === 'around' && cachedOnAroundFailure.newerHasMore),
          latestDelta: arkmeChatTimelineDelta.getSnapshotForSource(conversationKey),
        })) {
          timelineRefreshScheduler.request(0)
        }
        arkmeUi.consumeConversationTarget(target.revision)
      }).finally(() => {
        aroundBudget?.cleanup()
        if (conversationTargetAbortRef.current === controller) conversationTargetAbortRef.current = undefined
        finishScheduledRead()
      })
      return
    }
    if (sourceIsChat && recordOwnerId(target.recordOwnerUserId) !== 0) return
    if (conversationCacheRef.current.getTimeline(conversationKey) === undefined) return
    if (loadingOlder) return
    if (!hasMore || nextCursor === undefined || conversationTargetPagingRef.current.pages >= 80) {
      const message = '暂未能在当前历史中定位该条消息'
      if (!finishCalendarNavigation(target.revision, message)) setError(message)
      arkmeUi.consumeConversationTarget(target.revision)
      return
    }
    conversationTargetPagingRef.current.pages += 1
    setLoadingOlder(true)
    void loadTimeline(nextCursor, true, 100)
      .catch(caught => {
        if (arkmeUi.getSnapshot().conversationTarget?.revision !== target.revision) return
        if (!finishCalendarNavigation(target.revision, errorMessage(caught))) setTimelineError(errorMessage(caught))
        arkmeUi.consumeConversationTarget(target.revision)
      })
      .finally(() => {
        if (conversationTargetPagingRef.current.revision === target.revision
          && conversationTargetPagingRef.current.generation === timelineGenerationRef.current) setLoadingOlder(false)
      })
  }, [activeConversation, activateUnreadFallbackGuard, authenticated, authenticatedAccountKey, clearUnreadFallbackGuard, conversationKey, hasMore, items, interwovenMoments, loadTimeline, prepareTimelineReactions, loadingOlder, nextCursor, source, sourceIsChat, sourceProjectionRevision, syncReset, timelineStateKey, ui.conversationTarget, visibleUnreadLocateKey, finishCalendarNavigation, getConversationReadSource, ownsCalendarNavigation, openLocatedDetail, timelineRefreshScheduler])

  useEffect(() => {
    const pending = pendingExtensionParentDetailRef.current
    if (pending !== undefined && ui.conversationTarget?.revision !== pending.revision) {
      pendingExtensionParentDetailRef.current = undefined
    }
  }, [ui.conversationTarget?.revision])

  useEffect(() => {
    if (!authStoreSnapshot.checked) void refreshAuth()
  }, [authStoreSnapshot.checked, refreshAuth, ui.authRevision])
  useLayoutEffect(() => {
    timelineGenerationRef.current += 1
    timelineWindowRevisionRef.current += 1
    newerPreloadRef.current = new ConversationHistoryPreload()
    newerTailCatchupRef.current = undefined
    pendingNewerAfterRefreshRef.current = undefined
    pendingManualNewerRef.current = undefined
    olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
    setLoadingOlder(false)
    setLoadingNewer(false)
    setNewerLoadFailure(undefined)
    setNewerAutoPaused(undefined)
    for (const request of timelineRequestsRef.current.values()) request.controller.abort()
    timelineRequestsRef.current.clear()
    conversationTargetAbortRef.current?.abort()
    conversationTargetAbortRef.current = undefined
    targetReactionAbortRef.current?.abort()
    targetReactionAbortRef.current = undefined
    reactionLayoutCorrectionRef.current?.()
    reactionLayoutCorrectionRef.current = undefined
    unreadLocalPreviewAbortRef.current?.abort()
    unreadLocalPreviewAbortRef.current = undefined
    unreadLocateUserScrolledRef.current = { scopeKey: '', scrolled: false }
    setUnreadLocateBanner(undefined)
    setRestoringSavedViewportKey('')
    conversationTargetPagingRef.current = {
      revision: 0,
      generation: timelineGenerationRef.current,
      pages: 0,
      aroundRequested: false,
    }
    pendingConversationTargetLocateRef.current = undefined
    const priorUnreadEntryInFlight = unreadEntryInFlightRef.current
    const priorPendingSyncResetLatest = pendingUnreadSyncResetLatestRef.current
    unreadEntryInFlightRef.current = undefined
    pendingUnreadSyncResetLatestRef.current = undefined
    setHighlightedTargetUid('')
    viewportPersistence.setScope(authenticatedAccountKey, conversationWindowRequested() ? `conversation:${conversationKey}` : 'main')
    const accountChanged = cacheAccountKeyRef.current !== authenticatedAccountKey
    let restoredBootstrapGuard: { readonly through?: number | undefined } | undefined
    if (accountChanged) {
      conversationCacheRef.current.clear()
      timelineWatermarksRef.current.clear()
      cacheAccountKeyRef.current = authenticatedAccountKey
      if (conversationBootstrap && conversationBootstrap.accountKey === authenticatedAccountKey && conversationBootstrap.sourceKey === conversationKey) {
        if (conversationBootstrap.content) {
          restoreConversationWindowContent(
            conversationCacheRef.current,
            conversationKey,
            conversationBootstrap.content,
            { allowTimeline: sourceIsChat },
          )
        }
        restoredBootstrapGuard = conversationBootstrap.unreadFallbackGuard ?? conversationBootstrap.content?.unreadFallbackGuard
        restoreConversationWindowUnreadFallbackGuard(
          conversationCacheRef.current,
          conversationKey,
          restoredBootstrapGuard,
        )
      }
    }
    const sourceKey = authenticated && conversationKey !== '' ? conversationKey : undefined
    if (sourceKey && syncReset && !appliedSyncResets.current.has(syncReset)) {
      appliedSyncResets.current.add(syncReset)
      const resetScope = `${authenticatedAccountKey}:${sourceKey}`
      const priorGuard = restoredBootstrapGuard
        ?? conversationCacheRef.current.getUnreadFallbackGuard(sourceKey)
        ?? (unreadFallbackGuardRef.current?.scope === resetScope
          ? (unreadFallbackGuardRef.current.through !== undefined ? { through: unreadFallbackGuardRef.current.through } : {})
          : undefined)
      conversationCacheRef.current.forgetTimeline(sourceKey)
      liveTimelineTail.clear()
      if (priorGuard !== undefined && syncReset.access !== 'restricted') {
        restoreConversationWindowUnreadFallbackGuard(conversationCacheRef.current, sourceKey, priorGuard)
        const restored = conversationCacheRef.current.getUnreadFallbackGuard(sourceKey)
        const next = restored !== undefined ? { scope: resetScope, ...restored } : undefined
        unreadFallbackGuardRef.current = next
        setUnreadFallbackGuard(next)
      }
      const uiSnapshot = arkmeUi.getSnapshot()
      const activeTarget = uiSnapshot.conversationTarget
      const selectedKey = uiSnapshot.selectedSource ? arkmeSourceIdentityKey(uiSnapshot.selectedSource) : ''
      const hasExplicitTarget = activeTarget !== undefined
        && activeTarget.firstUnread !== true
        && (selectedKey === '' || selectedKey === sourceKey)
      const hadUnreadEntryInFlight = priorUnreadEntryInFlight?.scope === resetScope
      const hadPendingSyncResetLatest = priorPendingSyncResetLatest?.scope === resetScope
      const hadFirstUnreadPhase1 = firstUnreadRequest.current !== undefined
      const hadFirstUnreadPhase2 = activeTarget?.firstUnread === true && (selectedKey === '' || selectedKey === sourceKey)
      const hadUnreadSelection = uiSnapshot.conversationUnreadSelection?.sourceKey === sourceKey
      if (hadUnreadEntryInFlight || hadPendingSyncResetLatest || hadFirstUnreadPhase1 || hadFirstUnreadPhase2 || hadUnreadSelection) {
        firstUnreadRequest.current?.abort()
        firstUnreadRequest.current = undefined
        unreadSelectionInFlight.current = undefined
        setUnreadMarker(undefined)
        if (hadFirstUnreadPhase2) arkmeUi.consumeConversationTarget(activeTarget.revision)
        if (hadUnreadSelection && uiSnapshot.conversationUnreadSelection) {
          arkmeUi.consumeConversationUnreadSelection(uiSnapshot.conversationUnreadSelection)
        }
        if (syncReset.access === 'restricted') {
          conversationCacheRef.current.setUnreadFallbackGuard(sourceKey, undefined)
          unreadFallbackGuardRef.current = undefined
          setUnreadFallbackGuard(undefined)
        } else if (!hasExplicitTarget) {
          // Readable syncReset interrupted unread locate (viewport hydrate, Phase 1, Phase 2,
          // or an in-flight syncReset return-to-latest handoff) with no newer explicit target:
          // arm the fallback guard and hand off to a bounded `return-to-latest` load.
          unreadEntryAttempt.current = resetScope
          const through = (hadFirstUnreadPhase2 ? activeTarget.unreadLocate?.through : undefined)
            ?? priorGuard?.through
            ?? getConversationReadSource()?.readSequence
          const stored = through !== undefined ? { through } : {}
          conversationCacheRef.current.setUnreadFallbackGuard(sourceKey, stored)
          const next = { scope: resetScope, ...stored }
          unreadFallbackGuardRef.current = next
          setUnreadFallbackGuard(next)
          pendingUnreadSyncResetLatestRef.current = {
            scope: resetScope,
            key: sourceKey,
            generation: timelineGenerationRef.current,
            started: false,
          }
        }
      } else if (syncReset.access === 'restricted') {
        conversationCacheRef.current.setUnreadFallbackGuard(sourceKey, undefined)
        unreadFallbackGuardRef.current = undefined
        setUnreadFallbackGuard(undefined)
      }
    }
    const cachedTimeline = sourceKey === undefined
      ? undefined
      : conversationCacheRef.current.getTimeline(sourceKey)
    const click = entryClickRef.current
    entryClickRef.current = undefined
    entryTraceRef.current = sourceIsChat && sourceKey && conversationEntryTracingEnabled()
      ? traceConversationEntry(click?.key === sourceKey ? click.at : performance.now(), cachedTimeline ? 'memory' : 'cold') : undefined
    if (sourceKey !== undefined && cachedTimeline !== undefined) {
      pendingViewportRestoreRef.current = {
        sourceKey,
        // Reopening a conversation restores reading; only explicit navigation
        // or a first entry without a saved viewport chooses a new position.
        viewport: conversationCacheRef.current.getViewport(sourceKey),
      }
    } else {
      pendingViewportRestoreRef.current = undefined
    }
    setTimelineView({
      sourceKey: sourceKey ?? '',
      unified: cachedTimeline?.unified,
      cache: cachedTimeline?.cache,
      mode: cachedTimeline?.mode ?? 'latest',
      aroundSequenceRange: cachedTimeline?.aroundSequenceRange,
      items: cachedTimeline?.items ?? [],
      aiPolishNotices: cachedTimeline?.aiPolishNotices ?? [],
      aiPolishSettings: cachedTimeline?.aiPolishSettings,
      nextCursor: cachedTimeline?.nextCursor,
      hasMore: cachedTimeline?.hasMore ?? false,
      newerCursor: cachedTimeline?.newerCursor,
      newerHasMore: cachedTimeline?.newerHasMore ?? false,
    })
    setTimelineLoadingKey(sourceKey !== undefined && cachedTimeline === undefined && syncReset?.access !== 'restricted' ? sourceKey : '')
    setTimelineSkeletonKey('')
    setDrawer(undefined); setGroupMembersOpen(false); setDetailTarget({ itemUid: '' }); setDetailBackStack([]); setShowOriginal(false)
    const pendingParent = pendingExtensionParentDetailRef.current
    if (arkmeUi.getSnapshot().conversationTarget?.revision !== pendingParent?.revision) {
      pendingExtensionParentDetailRef.current = undefined
    }
    setDraftPreview(undefined)
    setTimelineError(syncReset?.access === 'restricted' ? tr('你已无权查看此会话') : '')
    if (authenticated) setError('')
    setLongArticleCreating(false); setAddMenuOpen(false)
    setArticlePickerScope(undefined)
    setMentionTrigger(undefined)
    setRelatedMenuOpen(false)
    setRelatedPanelOpen(false)
    setRelatedDetail(undefined)
    interwovenRequestRef.current?.abort()
    interwovenGenerationRef.current += 1
    detailRequestRef.current?.abort()
    detailRequestMomentRef.current = ''
    momentRelatedGenerationRef.current += 1
    momentRelatedRequestRef.current?.abort()
    momentRelatedRequestRef.current = undefined
    momentRelatedDetailRequestRef.current?.abort()
    momentRelatedDetailRequestRef.current = undefined
    relatedGenerationRef.current += 1
    relatedPageAbortRef.current?.abort()
    relatedPageAbortRef.current = undefined
    snapshotRefreshControllerRef.current?.close()
    copyLinkDetailRequestRef.current?.abort()
    copyLinkDetailRequestRef.current = undefined
    copyLinkDetailScopeRef.current = { sending: false }
    forwardSubmissionScopeRef.current = { sending: false, commands:new Map() }
    forwardPickerScopeRef.current?.abort()
    forwardPickerScopeRef.current = undefined
    forwardPickerOriginRef.current = undefined
    if (copyLinkRefreshTimerRef.current !== undefined) {
      window.clearTimeout(copyLinkRefreshTimerRef.current)
      copyLinkRefreshTimerRef.current = undefined
    }
    if (messageActionStatusTimerRef.current !== undefined) {
      window.clearTimeout(messageActionStatusTimerRef.current)
      messageActionStatusTimerRef.current = undefined
    }
    if (forwardSuccessTimerRef.current !== undefined) {
      window.clearTimeout(forwardSuccessTimerRef.current)
      forwardSuccessTimerRef.current = undefined
    }
    setInterwovenMoments(sourceKey === undefined
      ? []
      : conversationCacheRef.current.getInterwovenMoments(sourceKey) ?? [])
    setInterwovenCalendarState(sourceKey === undefined ? 'loading' : conversationCacheRef.current.getInterwovenState(sourceKey) ?? 'loading')
    const restoredMomentRow = sourceKey === undefined ? undefined : conversationCacheRef.current.getViewport(sourceKey)?.anchorId
    const restoredMoment = sourceKey === undefined ? undefined : conversationCacheRef.current.getInterwovenMoments(sourceKey)
      ?.find(moment => `moment:${moment.momentId}` === restoredMomentRow)
    setCalendarMomentWindow(sourceKey !== undefined && restoredMoment !== undefined
      ? { sourceKey, fromMillis: restoredMoment.occurredAtMillis } : undefined)
    setSelectedMoment(undefined)
    setDetailState(undefined)
    setMomentRelatedView('source-detail')
    setMomentRelatedState({ kind: 'idle' })
    setMomentRelatedDetailState({ kind: 'idle' })
    setCopyLinkDetail(undefined)
    setCopyLinkDetailDraft('')
    setCopyLinkDetailSending(false)
    setCopyLinkDetailSendError('')
    setMemberMenu(undefined)
    setMessageMenu(undefined)
    setSnapshot(undefined)
    setMessageReportTarget(undefined)
    setMemberProfile(undefined)
    setMemberRecords(undefined)
    setPrivateChatBusy(false)
    setSelectMode(undefined)
    setForwardTargetPicker(undefined)
    setForwardSuccessFeedback(undefined)
    setMessageActionStatus('')
    setMessageActionBusy(undefined)
  }, [authenticated, authenticatedAccountKey, conversationKey, notificationActivationRevision, persistRecordReeditDraft, syncReset, liveTimelineTail])
  useEffect(() => {
    if (active && authenticatedAccountKey) void viewportPersistence.hydrate()
  }, [active, authenticatedAccountKey, conversationKey, viewportPersistence])
  useLayoutEffect(() => {
    if (!activeConversation || !authenticated || source === undefined || timelineStateKey !== conversationKey
      || !unifiedWindow) return
    const cached = conversationCacheRef.current.getTimeline(conversationKey)
    if (!cached?.unified) return
    const removedKeys = new Set(chatDelta.removedItemKeys)
    messageMerge.removeOccurrences(conversationKey, removedKeys)
    liveTimelineTail.remove(removedKeys)
    messageMerge.forget(conversationKey, cached.items.filter(item => removedKeys.has(item.timelineItemKey ?? '')).map(item => item.itemUid))
    const delta = conversationCacheRef.current.unappliedTimelineDeltaItems(conversationKey, chatDelta.items)
    const visible = removeUnifiedTimelineItems(cached.unified, removedKeys)
    const unified = liveTimelineTail.receive(visible, delta)
    if (unified === cached.unified) return
    if (unified !== visible) conversationCacheRef.current.consumeTimelineDeltaItems(conversationKey, delta)
    const nextItems = messageMerge.merge(conversationKey, unified.events.flatMap(event => event.kind === 'message' ? [event.item] : []), Date.now(), cached.items)
    const snapshot = { ...cached, unified, items: nextItems,
      latestSequence: Math.max(cached.latestSequence ?? 0, ...nextItems.map(item => item.sequence ?? 0)),
      cache: { origin: 'network' as const, persistence: 'deferred' as const, stale: true } }
    const viewport = bodyRef.current === null ? undefined : arkmeConversationViewport(bodyRef.current, 'latest-anchor')
    pendingViewportRestoreRef.current = { sourceKey: conversationKey, viewport, followLatest: true }
    conversationCacheRef.current.storeTimeline(conversationKey, snapshot)
    timelineWatermarksRef.current.markLiveTailProjected(watermarkScopeKey(conversationKey), chatDelta)
    // Rendering is immediate; coalesce only the durable all-source checkpoint.
    timelineRefreshScheduler.request(1000)
    setTimelineView(current => current.sourceKey !== conversationKey ? current : { ...current, ...snapshot,
      items: messageMerge.merge(conversationKey, snapshot.items, Date.now(), current.items) })
  }, [activeConversation, authenticated, source, timelineStateKey, conversationKey, unifiedWindow, timelineMode,
    chatDelta, liveTimelineTail, messageMerge, timelineRefreshScheduler])

  useEffect(() => {
    if (!activeConversation || !authenticated || !sourceIsChat || !source || !chatDelta.localCacheRevision
      || timelineStateKey !== conversationKey) return
    const controller = new AbortController()
    const generation = timelineGenerationRef.current, windowRevision = timelineWindowRevisionRef.current
    // Body commits wake only the mounted conversation and use SQLite's
    // separate admission. They never wait for an in-flight network refresh.
    void callArkme<ArkmeTimelinePage>('source.timeline', { sourceRef: source.sourceRef, limit: 40,
      cursor: { unified: { mode: 'initial', cacheOnly: true } } }, controller.signal).then(local => {
      if (controller.signal.aborted || generation !== timelineGenerationRef.current || windowRevision !== timelineWindowRevisionRef.current
        || !local.unified) return
      const cached = conversationCacheRef.current.getTimeline(conversationKey)
      if (!cached?.unified) return
      const removedKeys = new Set(arkmeChatTimelineDelta.getSnapshotForSource(conversationKey).removedItemKeys)
      let unified = removeUnifiedTimelineItems(local.unified, removedKeys)
      let nativeItems = unified.events.flatMap(event => event.kind === 'message' ? [event.item] : [])
      if (!nativeItems.length) return
      const projected = cached.unified && liveTimelineTail.receive(cached.unified, unified.events.flatMap(event => event.kind === 'message'
        ? [{ ...event.item, timelineEventId: event.eventId, timelineOrderTie: event.orderTie }] : []), { allowAuxiliaryGap: true })
      if (projected === cached.unified && Math.max(0, ...nativeItems.map(item => item.sequence ?? 0))
        <= (cached.unified ? unifiedTimelineMessageSequence(cached.unified) : Math.max(0, ...cached.items.map(item => item.sequence ?? 0)))) return
      if (projected && projected !== cached.unified) unified = projected
      else if (cached.mode !== 'latest' || conversationCacheRef.current.getViewport(conversationKey)?.stickToBottom === false
        || bodyRef.current && !arkmeConversationViewport(bodyRef.current).stickToBottom) return
      // A contiguous tail preserves the loaded history. A disconnected local
      // page can only replace a latest view whose reader is following the tail.
      nativeItems = unified.events.flatMap(event => event.kind === 'message' ? [event.item] : [])
      const { nextCursor: _previousNext, newerCursor: _previousNewer, ...cachedBase } = cached
      const next = unified === projected ? cached.nextCursor : local.nextCursor
      const newer = unified === projected ? cached.newerCursor
        : unified.newerCursor ? { unified: { mode: 'newer' as const, cursor: unified.newerCursor } } : undefined
      const snapshot: ArkmeConversationTimelineSnapshot = { ...cachedBase,
        cache: unified === projected ? { origin: 'local', persistence: 'deferred', stale: true } : local.cache, unified,
        items: messageMerge.merge(conversationKey, nativeItems, Date.now(), cached.items, unified),
        latestSequence: Math.max(0, ...nativeItems.map(item => item.sequence ?? 0)), hasMore: unified.olderHasMore,
        ...(next ? { nextCursor: next } : {}), ...(newer ? { newerCursor: newer } : {}), newerHasMore: unified.newerHasMore }
      pendingViewportRestoreRef.current = { sourceKey: conversationKey, followLatest: true,
        viewport: bodyRef.current ? arkmeConversationViewport(bodyRef.current, 'latest-anchor') : undefined }
      const replacedWindowGeneration = unified !== projected
      if (replacedWindowGeneration) {
        timelineCommitRevisionRef.current += 1
        timelineWindowRevisionRef.current += 1
        for (const [activeDirection, request] of timelineRequestsRef.current) {
          if (activeDirection === 'older' || activeDirection === 'newer') {
            request.controller.abort()
            timelineRequestsRef.current.delete(activeDirection)
          }
        }
        olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
        newerPreloadRef.current = new ConversationHistoryPreload()
        setLoadingOlder(false)
        setLoadingNewer(false)
      }
      conversationCacheRef.current.storeTimeline(conversationKey, snapshot)
      timelineRefreshScheduler.request(1000)
      setTimelineView(current => current.sourceKey === conversationKey ? { ...current, ...snapshot,
        nextCursor: snapshot.nextCursor, newerCursor: snapshot.newerCursor,
        items: messageMerge.merge(conversationKey, snapshot.items, Date.now(), current.items) } : current)
    }).catch(() => undefined)
    return () => controller.abort()
  }, [activeConversation, authenticated, sourceIsChat, source?.sourceRef, chatDelta.localCacheRevision,
    timelineStateKey, timelineMode, conversationKey, messageMerge, liveTimelineTail, timelineRefreshScheduler])

  useEffect(() => {
    if (!activeConversation || !authenticated || source === undefined || syncReset?.access === 'restricted') return
    const target = arkmeUi.getSnapshot().conversationTarget
    if (sourceIsChat && target) {
      unreadEntryAttempt.current = visibleUnreadLocateKey
      if (!target.firstUnread) {
        unreadEntryInFlightRef.current = undefined
        pendingUnreadSyncResetLatestRef.current = undefined
      }
    }
    if (sourceIsChat && (timelineStateKey !== conversationKey || firstUnreadRequest.current
      || target && (target.firstUnread || target.systemRef || target.contextRef || recordOwnerId(target.recordOwnerUserId) !== 0))) return
    const generation = timelineGenerationRef.current
    const pendingLatest = pendingUnreadSyncResetLatestRef.current
    if (sourceIsChat && !target && pendingLatest?.key === conversationKey && pendingLatest.generation === generation) {
      if (pendingLatest.started) return
      const handoff = { ...pendingLatest, started: true }
      pendingUnreadSyncResetLatestRef.current = handoff
      void loadTimeline(undefined, false, 40, 'return-to-latest').then(() => {
        if (pendingUnreadSyncResetLatestRef.current === handoff
          && conversationCacheRef.current.getTimeline(conversationKey) !== undefined) {
          pendingUnreadSyncResetLatestRef.current = undefined
        }
      }).catch(caught => {
        if (pendingUnreadSyncResetLatestRef.current === handoff) {
          pendingUnreadSyncResetLatestRef.current = undefined
        }
        if (generation === timelineGenerationRef.current) {
          setTimelineLoadingKey(current => current === conversationKey ? '' : current)
          setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
          setTimelineError(errorMessage(caught))
        }
      })
      return
    }
    const unreadSelection = ui.conversationUnreadSelection
    if (sourceIsChat && unreadSelection?.sourceKey === conversationKey) {
      if (unreadSelectionInFlight.current === unreadSelection) return
      if (getConversationReadSource()?.unreadCount && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        unreadEntryAttempt.current = visibleUnreadLocateKey
        unreadSelectionInFlight.current = unreadSelection
        const isCurrent = () => generation === timelineGenerationRef.current && activeConversationRef.current
          && arkmeUi.getSnapshot().conversationUnreadSelection === unreadSelection
        const openUnread = async () => {
          const readBeforeLocate = getConversationReadSource()?.readSequence
          if (conversationCacheRef.current.getTimeline(conversationKey) === undefined) {
            await hydrateUnreadLocalPreview(source.sourceRef, conversationKey, generation, readBeforeLocate)
          }
          if (!isCurrent()) return
          const cachedForUnread = conversationCacheRef.current.getTimeline(conversationKey)
          if (cachedForUnread !== undefined && readBeforeLocate !== undefined
            && !findCachedConversationFirstUnread(cachedForUnread.unified, readBeforeLocate)) {
            setUnreadLocateBanner({ scopeKey: conversationKey, phase: 'locating' })
          }
          let located = false
          try {
            located = await locateFirstUnread()
          } catch (caught) {
            setUnreadLocateBanner(current => current?.scopeKey === conversationKey && current.phase === 'locating' ? undefined : current)
            // Fall back to latest timeline on transient/content-pending unread-locate errors
            // instead of stranding the user on an empty error screen.
            if (!isCurrent() || invalidatesTimelineAccess(caught)) throw caught
          }
          if (located || !isCurrent()) return
          setUnreadLocateBanner(current => current?.scopeKey === conversationKey && current.phase === 'locating' ? undefined : current)
          activateUnreadFallbackGuard(visibleUnreadLocateKey, readBeforeLocate)
          await loadTimeline(undefined, false, 40, 'return-to-latest')
        }
        void openUnread().catch(caught => {
          if (!isCurrent()) return
          setTimelineLoadingKey(current => current === conversationKey ? '' : current)
          setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
          setTimelineError(errorMessage(caught))
        }).finally(() => {
          if (unreadSelectionInFlight.current === unreadSelection) unreadSelectionInFlight.current = undefined
          arkmeUi.consumeConversationUnreadSelection(unreadSelection)
        })
        return
      }
      arkmeUi.consumeConversationUnreadSelection(unreadSelection)
    }
    const cachedTimeline = conversationCacheRef.current.getTimeline(conversationKey)
    const hasCachedTimeline = cachedTimeline !== undefined
    const hasReadableCache = (cachedTimeline?.items.length ?? 0) > 0 || (cachedTimeline?.unified?.events.length ?? 0) > 0
    const conversationChanged = timelineForegroundRef.current.key !== conversationKey
    const foregroundChanged = conversationChanged || timelineForegroundRef.current.revision !== foregroundReadRevision
    const explicitlyRetried = entryRetryRef.current === conversationKey
    entryRetryRef.current = undefined
    timelineForegroundRef.current = { key: conversationKey, revision: foregroundReadRevision }
    if (sourceIsChat && unreadEntryAttempt.current !== visibleUnreadLocateKey) {
      unreadEntryAttempt.current = visibleUnreadLocateKey
      const readState = getConversationReadSource()
      // Small unread sequence spans (<= 20) always fit inside the standard 40-item latest page.
      // Skipping the extra remote locateFirstUnread + timeline-around serial round trips avoids
      // multi-second proxy stalls and lets visible messages clear unread immediately.
      const unreadSequenceSpan = readState?.latestSequence !== undefined && readState.readSequence !== undefined
        ? readState.latestSequence - readState.readSequence
        : undefined
      const needsRemoteUnreadLocate = unreadSequenceSpan === undefined || unreadSequenceSpan > 20
      if (!target && needsRemoteUnreadLocate
        && (!hasCachedTimeline || conversationCacheRef.current.getViewport(conversationKey)?.stickToBottom !== false)
        && readState?.unreadCount && readState.readSequence !== undefined
        && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const continueEntry = () => {
          if (generation === timelineGenerationRef.current && !arkmeUi.getSnapshot().conversationTarget) {
            setForegroundReadRevision(value => value + 1)
          }
        }
        const unreadThrough = readState.readSequence
        unreadEntryInFlightRef.current = { scope: visibleUnreadLocateKey, generation }
        const enter = async () => {
          try {
            // Cold entry must check durable history before choosing a new unread boundary.
            if (!hasCachedTimeline && !viewportPersistence.isHydrated()) {
              await withArkmeReadDeadline(signal => viewportPersistence.hydrate(signal), AbortSignal.timeout(120)).catch(() => undefined)
            }
            if (generation !== timelineGenerationRef.current || arkmeUi.getSnapshot().conversationTarget) return
            if (conversationCacheRef.current.getViewport(conversationKey)?.stickToBottom === false) {
              continueEntry()
            } else {
              if (!hasCachedTimeline) {
                await hydrateUnreadLocalPreview(source.sourceRef, conversationKey, generation, unreadThrough)
              }
              if (generation !== timelineGenerationRef.current || arkmeUi.getSnapshot().conversationTarget) return
              const cachedForUnread = conversationCacheRef.current.getTimeline(conversationKey)
              if (cachedForUnread !== undefined && !findCachedConversationFirstUnread(cachedForUnread.unified, unreadThrough)) {
                setUnreadLocateBanner({ scopeKey: conversationKey, phase: 'locating' })
              }
              if (!await locateFirstUnread()) {
                if (generation !== timelineGenerationRef.current || arkmeUi.getSnapshot().conversationTarget) return
                setUnreadLocateBanner(current => current?.scopeKey === conversationKey && current.phase === 'locating' ? undefined : current)
                activateUnreadFallbackGuard(visibleUnreadLocateKey, unreadThrough)
                continueEntry()
              }
            }
          } finally {
            if (unreadEntryInFlightRef.current?.generation === generation) {
              unreadEntryInFlightRef.current = undefined
            }
          }
        }
        void enter().catch(() => {
          if (generation !== timelineGenerationRef.current || arkmeUi.getSnapshot().conversationTarget) return
          activateUnreadFallbackGuard(visibleUnreadLocateKey, readState.readSequence)
          continueEntry()
        })
        return
      }
    }
    const invalidated = timelineWatermarksRef.current.isForegroundInvalidated(
      watermarkScopeKey(conversationKey),
      cachedTimeline?.unified !== undefined,
      chatDelta,
    )
    if (cachedTimeline?.mode === 'around') {
      // An explicit unread directory click requests current messages; a reaction locate keeps history.
      if (sourceIsChat && arkmeUi.getSnapshot().conversationTarget === undefined
        && arkmeChatDirectory.hasOptimisticRead(source.sourceRef, source.sourceKey, source.latestSequence ?? 0)) {
        if (timelineRequestsRef.current.get('initial')?.returnToLatest) return
        void loadTimeline(undefined, false, 40, 'return-to-latest').catch(caught => {
          arkmeChatDirectory.rejectOptimisticRead(source.sourceRef, source.sourceKey, source.latestSequence ?? 0)
          if (generation === timelineGenerationRef.current) setTimelineError(errorMessage(caught))
        })
        return
      }
      if (foregroundChanged && cachedTimeline.unified && (explicitlyRetried || invalidated || cachedTimeline.cache?.stale
        || !cachedTimeline.unified.complete || arkmeShouldRefreshChatTimeline(cachedTimeline, Date.now()))) {
        void loadTimeline(undefined, true, 40, 'refresh').catch(caught => {
          if (generation === timelineGenerationRef.current) setTimelineError(errorMessage(caught))
        })
      }
      setTimelineLoadingKey(current => current === conversationKey ? '' : current)
      setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
      return
    }
    const authoritativeLatestSequence = Math.max(
      source.latestSequence ?? 0,
      conversationReadSource?.latestSequence ?? 0,
      chatDelta.latestSequence ?? 0,
    )
    const realtimeCoversLatest = cachedTimeline?.unified === undefined && arkmeRealtimeDeltaCoversTimelineGap(
      cachedTimeline,
      chatDelta.items,
      authoritativeLatestSequence,
    )
    const shouldRefresh = sourceIsChat
      ? explicitlyRetried || !realtimeCoversLatest && (cachedTimeline?.unified?.complete === false || cachedTimeline?.cache?.stale === true || invalidated
        || arkmeShouldRefreshChatTimeline(cachedTimeline, Date.now(), authoritativeLatestSequence))
      : arkmeShouldRefreshRecordTimeline(cachedTimeline, Date.now(), sourceProjectionRevision)
    if (!shouldRefresh) {
      setTimelineLoadingKey(current => current === conversationKey ? '' : current)
      setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
      return
    }
    if (cachedTimeline?.unified && !foregroundChanged) {
      timelineRefreshScheduler.request(1000)
      return
    }
    const cachedWindow = cachedTimeline?.unified
    const sequenceGap = cachedWindow ? authoritativeLatestSequence - unifiedTimelineMessageSequence(cachedWindow) : 0
    if (sourceIsChat && !explicitlyRetried && !invalidated && !cachedTimeline?.cache?.stale && cachedWindow?.complete
      && cachedWindow.newerCursor && sequenceGap > 0 && sequenceGap <= 40 && timelineRequestsRef.current.size === 0
      && conversationCacheRef.current.getViewport(conversationKey)?.stickToBottom !== false && !arkmeUi.getSnapshot().conversationTarget) {
      void loadTimeline({ unified: { mode: 'newer', cursor: cachedWindow.newerCursor } }, true, 40, 'tail').catch(caught => {
        if (generation !== timelineGenerationRef.current) return
        if (isArkmeTransientReadFailure(caught)) timelineRefreshScheduler.request(1000)
        else setTimelineError(errorMessage(caught))
      })
      return
    }
    void loadTimeline(undefined, false, 40, (sourceIsChat ? hasReadableCache : hasCachedTimeline) ? 'background' : 'foreground').catch(caught => {
      arkmeChatDirectory.rejectOptimisticRead(source.sourceRef, source.sourceKey, source.latestSequence ?? 0)
      if (generation === timelineGenerationRef.current) {
        setTimelineLoadingKey(current => current === conversationKey ? '' : current)
        setTimelineSkeletonKey(current => current === conversationKey ? '' : current)
        if (conversationWindowRequested() || (sourceIsChat
          ? !hasReadableCache || !isArkmeTransientReadFailure(caught) : !hasCachedTimeline)) setTimelineError(errorMessage(caught))
      }
    })
  }, [activeConversation, activateUnreadFallbackGuard, authenticated, chatDelta.items, chatDelta.latestSequence, conversationKey, conversationReadSource?.latestSequence, foregroundReadRevision, hydrateUnreadLocalPreview, loadTimeline, notificationActivationRevision, source, sourceIsChat, sourceProjectionRevision, timelineRefreshScheduler, syncReset,
    timelineStateKey, ui.conversationTarget?.revision, ui.conversationUnreadSelection, visibleUnreadLocateKey, getConversationReadSource, locateFirstUnread, viewportPersistence])
  useEffect(() => {
    if (!authenticated || source === undefined || timelineStateKey !== conversationKey) return
    if (conversationCacheRef.current.getTimeline(conversationKey) === undefined) return
    conversationCacheRef.current.storeTimeline(conversationKey, {
      cache: timelineCache,
      unified: unifiedWindow,
      mode: timelineMode,
      ...(aroundSequenceRange === undefined ? {} : { aroundSequenceRange }),
      items,
      aiPolishNotices,
      hasMore,
      ...(aiPolishSettings === undefined ? {} : { aiPolishSettings }),
      ...(nextCursor === undefined ? {} : { nextCursor }),
      ...(newerCursor === undefined ? {} : { newerCursor }),
      newerHasMore,
    })
  }, [timelineCache, unifiedWindow, aiPolishNotices, aiPolishSettings, aroundSequenceRange, authenticated, conversationKey, hasMore, items, newerCursor, newerHasMore, nextCursor, source, timelineMode, timelineStateKey])
  useEffect(() => {
    if (!activeConversation || !authenticated || (!sourceIsChat && source?.kind !== 'send_to_self') || hideSyncWindow) return
    const refresh = () => timelineRefreshScheduler.request(0)
    window.addEventListener('online', refresh)
    return () => window.removeEventListener('online', refresh)
  }, [activeConversation, authenticated, sourceIsChat, source?.kind, hideSyncWindow, timelineRefreshScheduler])

  const ignoreTailOnlyAroundChange = unifiedWindow !== undefined && timelineMode === 'around' && snapshotNewerHasMore
  const consumedInterwovenRefreshRevisionRef = useRef(0)
  useEffect(() => {
    if (!activeConversation || !authenticated || !sourceIsChat || hideSyncWindow) return
    if (!conversationCacheRef.current.getTimeline(conversationKey)?.unified && !timelineError) return
    if (interwovenRefreshRevision <= consumedInterwovenRefreshRevisionRef.current) return
    // Consume before reading: publishing a refreshed window must not replay the
    // same notification and continuously clear mounted receipt state.
    consumedInterwovenRefreshRevisionRef.current = interwovenRefreshRevision
    if (liveTimelineTail.hasPending) { timelineRefreshScheduler.request(1000); return }
    void loadTimeline(undefined, true, 40, 'refresh').catch(caught => setTimelineError(errorMessage(caught)))
  }, [activeConversation, authenticated, conversationKey, sourceIsChat, interwovenRefreshRevision, unifiedWindow, loadTimeline, liveTimelineTail, timelineRefreshScheduler, hideSyncWindow, timelineError])
  const effectiveInterwovenRevision = ignoreTailOnlyAroundChange
    ? interwovenInvalidation.windowMutationRevision
    : interwovenInvalidation.revision
  const hasInterwovenRefreshTarget = unifiedWindow !== undefined || timelineError !== ''
  useEffect(() => {
    const observationKey = `${authenticatedAccountKey ?? 'logged-out'}:${conversationKey}`
    if (!timelineWatermarksRef.current.shouldScheduleInterwovenDebounce(
      observationKey,
      ignoreTailOnlyAroundChange,
      effectiveInterwovenRevision,
    )) return
    if (!activeConversation || !authenticated || !hasInterwovenRefreshTarget || typeof window === 'undefined') return
    const revision = effectiveInterwovenRevision
    const timer = setTimeout(() => {
      if (!timelineWatermarksRef.current.isInterwovenRevisionPending(observationKey, ignoreTailOnlyAroundChange, revision)) return
      if (!conversationCacheRef.current.getTimeline(conversationKey)?.unified && !timelineError) return
      // Only mark this revision as scheduled for debounce deduplication;
      // committed applied* watermarks advance exclusively when an authoritative read succeeds.
      timelineWatermarksRef.current.markInterwovenScheduled(observationKey, ignoreTailOnlyAroundChange, revision)
      setInterwovenRefreshRevision(value => value + 1)
    }, 250)
    return () => { clearTimeout(timer) }
  }, [activeConversation, authenticated, authenticatedAccountKey, conversationKey, hasInterwovenRefreshTarget, ignoreTailOnlyAroundChange, effectiveInterwovenRevision, timelineError])

  useEffect(() => {
    if (!activeConversation || !authenticated || source === undefined || timelineStateKey !== conversationKey) return
    if (unifiedWindow !== undefined) return
    const deltaItems = conversationCacheRef.current.unappliedTimelineDeltaItems(conversationKey, chatDelta.items)
    const removedItemKeys = new Set(chatDelta.removedItemKeys)
    const retainedItems = removedItemKeys.size === 0
      ? items
      : items.filter(item => !removedItemKeys.has(item.timelineItemKey ?? ''))
    const applicableDeltaItems = arkmeConversationTimelineDeltaItems(
      timelineMode, aroundSequenceRange, retainedItems, deltaItems,
    )
    if (applicableDeltaItems.length === 0 && retainedItems.length === items.length) return
    messageMerge.removeOccurrences(conversationKey, removedItemKeys)
    const nextItems = messageMerge.merge(conversationKey, mergeItems(retainedItems, applicableDeltaItems), Date.now(), retainedItems)
    conversationCacheRef.current.consumeTimelineDeltaItems(conversationKey, applicableDeltaItems)
    if (JSON.stringify(nextItems) === JSON.stringify(items)) return
    const body = bodyRef.current
    const viewport = body === null ? undefined : arkmeConversationViewport(body)
    pendingViewportRestoreRef.current = { sourceKey: conversationKey, viewport }
    setTimelineView(current => {
      if (current.sourceKey !== conversationKey) return current
      const retained = removedItemKeys.size === 0
        ? current.items
        : current.items.filter(item => !removedItemKeys.has(item.timelineItemKey ?? ''))
      const mergedItems = messageMerge.merge(conversationKey, mergeItems(retained, applicableDeltaItems), Date.now(), retained)
      return sameStateValue(current.items, mergedItems) ? current : { ...current, items: mergedItems }
    })
  }, [activeConversation, aroundSequenceRange, authenticated, chatDelta, conversationKey, items, source, timelineMode, timelineStateKey, unifiedWindow])

  const hasUnifiedWindow = unifiedWindow !== undefined
  const timelineChangeRevision = !hasUnifiedWindow
    ? chatDelta.invalidationRevision
    : ignoreTailOnlyAroundChange ? chatDelta.windowMutationRevision : chatDelta.revision
  useEffect(() => {
    if (!activeConversation || !authenticated || source === undefined || timelineChangeRevision <= 0) return
    if (!timelineWatermarksRef.current.hasPendingDeltaRevision(
      watermarkScopeKey(conversationKey),
      hasUnifiedWindow,
      ignoreTailOnlyAroundChange,
      timelineChangeRevision,
    )) return
    void loadTimeline(undefined, true, 40, 'refresh').catch(caught => { setTimelineError(errorMessage(caught)) })
  }, [activeConversation, authenticated, hasUnifiedWindow, ignoreTailOnlyAroundChange, timelineChangeRevision, conversationKey, loadTimeline, source])

  useEffect(() => {
    if (!activeConversation || !authenticated || source?.kind !== 'group_chat'
      || timelineStateKey !== conversationKey || timelineLoadingKey === conversationKey) return
    let cancelled = false
    let pending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    const browserDocument = typeof document === 'undefined' ? undefined : document
    const foreground = () => browserDocument?.visibilityState !== 'hidden'
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    }
    const refreshPresentation = async () => {
      if (cancelled || pending || !foreground()) return
      pending = true
      const request = new AbortController()
      controller = request
      try {
        const [settingsResult, noticesResult] = await Promise.allSettled([
          callArkme<ArkmeGroupAiPolishSnapshot>('source.ai-polish.settings', {
            sourceRef: source.sourceRef,
          }, request.signal, { priority: 'background' }),
          Promise.resolve<ArkmeGroupAiPolishNotice[]>([]),
        ])
        if (!cancelled && !request.signal.aborted) {
          if (settingsResult.status === 'fulfilled'
            && !sameStateValue(aiPolishSettingsRef.current, settingsResult.value)) {
            const snapshot = settingsResult.value
            aiPolishSettingsRef.current = snapshot
            setAiPolishSettings(snapshot)
          } else if (settingsResult.status === 'rejected' && source.accessKind === 'team_delegation'
            && isGroupAiPolishMembershipRequired(settingsResult.reason) && aiPolishSettingsRef.current !== undefined) {
            aiPolishSettingsRef.current = undefined
            setAiPolishSettings(undefined)
          }
          if (noticesResult.status === 'fulfilled'
            && !sameStateValue(aiPolishNoticesRef.current, noticesResult.value)) {
            const notices = noticesResult.value
            aiPolishNoticesRef.current = notices
            setAiPolishNotices(notices)
          }
        }
      } catch {
        // Keep the last owner snapshot on a transient presentation read failure.
      } finally {
        if (controller === request) controller = undefined
        pending = false
        if (!cancelled && foreground()) timer = setTimeout(() => { timer = undefined; void refreshPresentation() }, 3_000)
      }
    }
    const onVisibilityChange = () => {
      if (foreground()) void refreshPresentation()
      else { clearTimer(); controller?.abort() }
    }
    void refreshPresentation()
    browserDocument?.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      cancelled = true
      clearTimer()
      controller?.abort()
      browserDocument?.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [activeConversation, authenticated, conversationKey, timelineStateKey, timelineLoadingKey, source?.kind, source?.sourceRef, source?.accessKind])

  const loadOlderHistory = useCallback(async (trigger: 'prefetch' | 'manual' = 'manual') => {
    const state = olderLoadRef.current
    if (!activeConversation || !authenticated || timelineStateKey !== conversationKey || !hasMore || nextCursor === undefined
      || ui.conversationTarget !== undefined || loadingOlder || timelineRequestsRef.current.has('older')) return
    const generation = timelineGenerationRef.current
    const windowRevision = timelineWindowRevisionRef.current
    const timing = nextCursor.unified?.mode === 'older' ? HistoryPageTiming.start(trigger) : undefined
    state.error = ''
    setLoadingOlder(true)
    const current = () => state === olderLoadRef.current && generation === timelineGenerationRef.current
      && windowRevision === timelineWindowRevisionRef.current
    try {
      await loadTimeline(nextCursor, true, 40, 'history', 0, timing)
    } catch (caught) {
      timing?.finish('failed')
      if (current()) {
        state.error = errorMessage(caught)
      }
    } finally {
      if (timing && !timing.queued) timing.finish('skipped')
      if (state === olderLoadRef.current && generation === timelineGenerationRef.current) setLoadingOlder(false)
    }
  }, [activeConversation, authenticated, timelineStateKey, conversationKey, hasMore, nextCursor, loadingOlder, loadTimeline, ui.conversationTarget])

  const olderProgressRef = useRef(0)
  olderProgressRef.current = rawUnifiedWindow?.events.length ?? items.length
  const newerProgressRef = useRef<readonly number[]>([0, 0])
  newerProgressRef.current = [windowMessageSequence, rawUnifiedWindow?.events.length ?? items.length]

  useEffect(() => {
    const root = bodyRef.current; const sentinel = sentinelRef.current
    if (!activeConversation || !authenticated || ui.conversationTarget !== undefined
      || root === null || sentinel === null || loadingOlder || !hasMore || nextCursor === undefined
      || timelineStateKey !== conversationKey) return
    const state = olderLoadRef.current
    const cursorKey = JSON.stringify(nextCursor)
    return observeConversationHistory(root, sentinel, near => {
      if (olderLoadRef.current !== state || state.error !== '' || timelineRequestsRef.current.has('older')) return
      if (!near) { state.preload.leaveThreshold(); return }
      if (state.preload.shouldRequest(cursorKey, root.scrollHeight, olderProgressRef.current)) void loadOlderHistory('prefetch')
    })
  }, [activeConversation, authenticated, conversationKey, timelineStateKey, hasMore, loadOlderHistory,
    loadingOlder, nextCursor, ui.conversationTarget])

  const newerLoadFailed = newerLoadFailure?.generation === timelineGenerationRef.current
    && newerLoadFailure?.windowRevision === timelineWindowRevisionRef.current
  const newerAutoPausedActive = newerAutoPaused?.generation === timelineGenerationRef.current
    && newerAutoPaused?.windowRevision === timelineWindowRevisionRef.current
  const canLoadNewer = newerCursor !== undefined || canRefreshMissingNewerTail
  const canPreemptBackgroundRefreshForNewer = timelineMode === 'around' && newerHasMore && newerCursor !== undefined
  const hasActiveTimelineRefresh = () => {
    const initial = timelineRequestsRef.current.get('initial')
    if (initial !== undefined && !initial.controller.signal.aborted) return true
    if (canPreemptBackgroundRefreshForNewer) return false
    const refresh = timelineRequestsRef.current.get('refresh')
    return refresh !== undefined && !refresh.controller.signal.aborted
  }
  const loadNewerHistory = useCallback(async (manual = false) => {
    if (!activeConversation || !authenticated || timelineStateKey !== conversationKey || !newerHasMore || !canLoadNewer
      || ui.conversationTarget !== undefined || loadingNewer || timelineRequestsRef.current.has('newer')) return
    const generation = timelineGenerationRef.current
    const windowRevision = timelineWindowRevisionRef.current
    if (hasActiveTimelineRefresh()) {
      pendingNewerAfterRefreshRef.current = {
        generation,
        windowRevision,
        manual: manual || pendingNewerAfterRefreshRef.current?.manual === true,
      }
      return
    }
    if (canPreemptBackgroundRefreshForNewer) {
      const activeRefresh = timelineRequestsRef.current.get('refresh')
      if (activeRefresh !== undefined && !activeRefresh.controller.signal.aborted) {
        const preemptedReason = activeRefresh.scheduledReason
        activeRefresh.controller.abort()
        timelineRequestsRef.current.delete('refresh')
        if (preemptedReason === 'member-profile') {
          timelineRefreshScheduler.requestMemberProfile(watermarkScopeKey(conversationKey))
        } else {
          timelineRefreshScheduler.request()
        }
      }
    }
    pendingNewerAfterRefreshRef.current = undefined
    pendingManualNewerRef.current = undefined
    if (manual) newerPreloadRef.current.leaveThreshold()
    setNewerAutoPaused(undefined)
    const current = () => generation === timelineGenerationRef.current
      && windowRevision === timelineWindowRevisionRef.current
    const loadToken = ++newerLoadTokenRef.current
    setLoadingNewer(true)
    try {
      if (newerCursor !== undefined) await loadTimeline(newerCursor, true, 40, 'history')
      else await loadTimeline(undefined, true, 40, 'newer-refresh')
      if (current()) {
        newerContinuationReadyRef.current = { generation, windowRevision }
        setNewerLoadFailure(undefined)
      }
    } catch {
      if (current()) setNewerLoadFailure({ generation, windowRevision })
    } finally {
      if (generation === timelineGenerationRef.current && newerLoadTokenRef.current === loadToken) {
        setLoadingNewer(false)
      }
    }
  }, [activeConversation, authenticated, canPreemptBackgroundRefreshForNewer, timelineStateKey, conversationKey, newerHasMore, canLoadNewer, newerCursor,
    loadingNewer, loadTimeline, timelineRefreshScheduler, ui.conversationTarget])

  useEffect(() => {
    const pending = pendingManualNewerRef.current
    if (!pending) return
    pendingManualNewerRef.current = undefined
    if (pending.generation !== timelineGenerationRef.current || pending.windowRevision !== timelineWindowRevisionRef.current) return
    if (newerHasMore && canLoadNewer) void loadNewerHistory(true)
  }, [newerResumeRevision, newerHasMore, canLoadNewer, loadNewerHistory])

  const newerPreloadSequenceRef = useRef({ key: '', sequence: 0 })
  useEffect(() => {
    if (!newerHasMore) {
      newerPreloadRef.current.leaveThreshold()
      newerPreloadSequenceRef.current = { key: conversationKey, sequence: knownLatestSequence }
      pendingNewerAfterRefreshRef.current = undefined
      setNewerLoadFailure(current => current === undefined ? current : undefined)
      setNewerAutoPaused(current => current === undefined ? current : undefined)
      return
    }
    const previous = newerPreloadSequenceRef.current
    if (previous.key !== conversationKey || knownLatestSequence > previous.sequence) {
      newerPreloadRef.current.leaveThreshold()
      newerPreloadSequenceRef.current = { key: conversationKey, sequence: knownLatestSequence }
      setNewerAutoPaused(current => current === undefined ? current : undefined)
    }
  }, [conversationKey, knownLatestSequence, newerHasMore])

  const newerSentinelNearRef = useRef(false)
  const newerScrollTopRef = useRef<{ key: string; scrollTop: number }>()
  const maybePreloadNewerNearBottom = useCallback((fromContinuation = false) => {
    const root = bodyRef.current
    if (root === null) return
    const clientHeight = root.clientHeight
    if (clientHeight <= 0) return
    const scrollTop = root.scrollTop
    const previousScroll = newerScrollTopRef.current
    const scrollingDown = previousScroll?.key === conversationKey && scrollTop > previousScroll.scrollTop
    if (timelineStateKey === conversationKey) newerScrollTopRef.current = { key: conversationKey, scrollTop }
    if (!activeConversation || !authenticated || ui.conversationTarget !== undefined
      || loadingNewer || !newerHasMore || !canLoadNewer
      || newerLoadFailed || timelineStateKey !== conversationKey
      || timelineRequestsRef.current.has('newer')) return
    const distanceToBottom = root.scrollHeight - scrollTop - clientHeight
    const threshold = Math.max(clientHeight * 4, 2400)
    if (distanceToBottom > threshold) return
    if (!fromContinuation && !newerSentinelNearRef.current && !scrollingDown && distanceToBottom > 160) return
    const preload = newerPreloadRef.current
    if (hasActiveTimelineRefresh()) {
      pendingNewerAfterRefreshRef.current = {
        generation: timelineGenerationRef.current,
        windowRevision: timelineWindowRevisionRef.current,
        manual: pendingNewerAfterRefreshRef.current?.manual === true,
      }
      return
    }
    const cursorKey = JSON.stringify([newerCursor ?? 'refresh-local-tail', knownLatestSequence])
    if (preload.shouldRequest(cursorKey, root.scrollHeight, newerProgressRef.current)) void loadNewerHistory(false)
    else if (preload.isBlocked(cursorKey)) {
      const generation = timelineGenerationRef.current
      const windowRevision = timelineWindowRevisionRef.current
      setNewerAutoPaused(current => current?.generation === generation && current.windowRevision === windowRevision
        ? current : { generation, windowRevision })
    }
  }, [activeConversation, authenticated, canPreemptBackgroundRefreshForNewer, ui.conversationTarget, loadingNewer, newerHasMore, canLoadNewer,
    newerLoadFailed, timelineStateKey, conversationKey, newerCursor, knownLatestSequence, loadNewerHistory])
  const maybePreloadNewerRef = useRef(maybePreloadNewerNearBottom)
  maybePreloadNewerRef.current = maybePreloadNewerNearBottom

  useEffect(() => {
    const root = bodyRef.current; const sentinel = newerSentinelRef.current
    if (!activeConversation || !authenticated || ui.conversationTarget !== undefined
      || root === null || sentinel === null || loadingNewer || !newerHasMore || !canLoadNewer
      || newerLoadFailed || timelineStateKey !== conversationKey) return
    const preload = newerPreloadRef.current
    const cursorKey = JSON.stringify([newerCursor ?? 'refresh-local-tail', knownLatestSequence])
    const readyContinuation = newerContinuationReadyRef.current
    const canAutoContinue = readyContinuation?.generation === timelineGenerationRef.current
      && readyContinuation?.windowRevision === timelineWindowRevisionRef.current
    if (readyContinuation !== undefined) newerContinuationReadyRef.current = undefined
    const frame = canAutoContinue && typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => maybePreloadNewerRef.current(true))
      : undefined
    const stop = observeConversationHistory(root, sentinel, near => {
      if (newerPreloadRef.current !== preload || timelineRequestsRef.current.has('newer')) return
      newerSentinelNearRef.current = near
      if (!near) {
        pendingNewerAfterRefreshRef.current = undefined
        preload.leaveThreshold()
        setNewerAutoPaused(current => current === undefined ? current : undefined)
        return
      }
      if (hasActiveTimelineRefresh()) {
        pendingNewerAfterRefreshRef.current = {
          generation: timelineGenerationRef.current,
          windowRevision: timelineWindowRevisionRef.current,
          manual: pendingNewerAfterRefreshRef.current?.manual === true,
        }
        return
      }
      if (preload.shouldRequest(cursorKey, root.scrollHeight, newerProgressRef.current)) void loadNewerHistory(false)
      else if (preload.isBlocked(cursorKey)) {
        const generation = timelineGenerationRef.current
        const windowRevision = timelineWindowRevisionRef.current
        setNewerAutoPaused(current => current?.generation === generation && current.windowRevision === windowRevision
          ? current : { generation, windowRevision })
      }
    }, 'bottom')
    return () => {
      if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      stop()
    }
  }, [activeConversation, authenticated, canPreemptBackgroundRefreshForNewer, conversationKey, timelineStateKey, loadNewerHistory,
    loadingNewer, newerCursor, canLoadNewer, newerHasMore, newerLoadFailed, knownLatestSequence, newerResumeRevision, ui.conversationTarget])

  useEffect(() => {
    if (smsCountdown <= 0) return
    const timer = setTimeout(() => { setSmsCountdown(value => Math.max(0, value - 1)) }, 1000)
    return () => { clearTimeout(timer) }
  }, [smsCountdown])

  useEffect(() => {
    const ownsCurrentQrLogin = ownsQrLogin && ['jiwo', 'wechat'].includes(loginMode)
    if (!ownsCurrentQrLogin || !agreed || auth?.status !== 'pending' || auth.attemptId === undefined) return
    let stopped = false; let timer: ReturnType<typeof setTimeout>
    const operation = loginMode === 'jiwo' ? 'auth.app.poll' : 'auth.poll'
    const poll = async () => {
      try {
        const snapshot = await callArkme<ArkmeAuthSnapshot>(operation, { attemptId: auth.attemptId })
        if (stopped) return
        acceptAuthSnapshot(snapshot)
        if (snapshot.status === 'authenticated' || snapshot.status === 'expired') {
          if (loginMode === 'jiwo') currentJiwoAttemptRef.current = undefined
          setQr('')
          return
        }
      } catch (caught) { if (!stopped) setError(arkmeLoginErrorMessage(caught, t)) }
      if (!stopped) timer = setTimeout(() => { void poll() }, 1200)
    }
    timer = setTimeout(() => { void poll() }, 1200)
    return () => { stopped = true; clearTimeout(timer) }
  }, [agreed, auth?.attemptId, auth?.status, loginMode, ownsQrLogin, t])

  const beginWechat = async () => {
    const flowRevision = ++qrFlowRevisionRef.current
    if (!agreed) { setError(t('error.agreement.required')); return }
    setBusy(true); setError('')
    try {
      const snapshot = await callArkme<ArkmeAuthSnapshot>('auth.begin')
      if (flowRevision !== qrFlowRevisionRef.current) return
      acceptAuthSnapshot(snapshot)
      setQr(snapshot.qrContent === undefined ? '' : qrDataUrl(snapshot.qrContent))
    } catch (caught) {
      if (flowRevision === qrFlowRevisionRef.current) setError(arkmeLoginErrorMessage(caught, t))
    } finally {
      if (flowRevision === qrFlowRevisionRef.current) setBusy(false)
    }
  }

  const beginJiwo = async () => {
    const flowRevision = ++qrFlowRevisionRef.current
    if (!agreed) { setError(t('error.agreement.required')); return }
    setBusy(true); setError('')
    try {
      const snapshot = await callArkme<ArkmeAuthSnapshot>('auth.app.begin')
      if (flowRevision !== qrFlowRevisionRef.current) {
        if (snapshot.attemptId !== undefined) {
          void callArkme('auth.app.cancel', { attemptId: snapshot.attemptId }).catch(() => undefined)
        }
        return
      }
      currentJiwoAttemptRef.current = snapshot.attemptId
      acceptAuthSnapshot(snapshot)
      setQr(snapshot.qrContent === undefined ? '' : qrDataUrl(snapshot.qrContent))
    } catch (caught) {
      if (flowRevision === qrFlowRevisionRef.current) setError(arkmeLoginErrorMessage(caught, t))
    } finally {
      if (flowRevision === qrFlowRevisionRef.current) setBusy(false)
    }
  }

  const sendCode = async () => {
    if (!/^1[3-9]\d{9}$/.test(phone)) { setError(t('error.phone.eleven')); return }
    setBusy(true); setError('')
    try { const captcha = await verifyPhoneCaptcha(captchaId, phone); await callArkme('auth.phone.send', { phone, captcha }); setSmsCountdown(60) }
    catch (caught) { setError(arkmeLoginErrorMessage(caught, t)) } finally { setBusy(false) }
  }

  const verifyCode = async () => {
    if (!/^1[3-9]\d{9}$/.test(phone)) { setError(t('error.phone.invalid')); return }
    if (!/^\d{6}$/.test(smsCode)) { setError(t('error.code.invalid')); return }
    if (!agreed) { setError(t('error.agreement.required')); return }
    setBusy(true); setSubmitBusy(true); setError('')
    try {
      const snapshot = await callArkme<ArkmeAuthSnapshot>('auth.phone.verify', { phone, code: smsCode })
      acceptAuthSnapshot(snapshot)
      confirmPhoneBinding(snapshot, true)
    } catch (caught) { setError(arkmeLoginErrorMessage(caught, t)) } finally { setSubmitBusy(false); setBusy(false) }
  }

  const testLogin = async () => {
    const userId = Number(testUserId)
    if (!Number.isSafeInteger(userId) || userId <= 0) { setError(t('error.test.invalid')); return }
    if (!agreed) { setError(t('error.agreement.required')); return }
    setBusy(true); setError('')
    try {
      const snapshot = await callArkme<ArkmeAuthSnapshot>('auth.test.login', { userId })
      acceptAuthSnapshot(snapshot)
    } catch (caught) { setError(arkmeLoginErrorMessage(caught, t)) } finally { setBusy(false) }
  }

  const cancelBinding = async () => {
    setBusy(true); setError('')
    try {
      const snapshot = await callArkme<ArkmeAuthSnapshot>('auth.logout')
      if (!arkmeAuthStore.acceptHostAuthSnapshot(snapshot)) return
      ignoreStaleBindingAuthRef.current = true
      setPhone('')
      setSmsCode('')
      setQr('')
      setSubmitBusy(false)
      qrRequestStartedRef.current = false
      setLoginMode(jiwoScanLoginEnabled ? 'jiwo' : testLoginEnabled ? 'test' : 'wechat')
      arkmeUi.authChanged(false)
    } catch (caught) { setError(arkmeLoginErrorMessage(caught, t)) } finally { setBusy(false) }
  }

  useEffect(() => {
    qrRequestStartedRef.current = arkmeWechatRequestStartedAfterAuthStatus(
      qrRequestStartedRef.current,
      auth?.status,
    )
  }, [auth?.status])

  useEffect(() => {
    const shouldBegin = loginMode === 'jiwo'
      ? ownsQrLogin && jiwoScanLoginEnabled && authView === 'login' && auth !== undefined
        && ['logged-out', 'expired'].includes(auth.status) && agreed && qr === '' && !qrRequestStartedRef.current
      : arkmeShouldBeginWechat(auth, authView, loginMode, agreed, qr, qrRequestStartedRef.current, ownsQrLogin)
    if (!shouldBegin) return
    qrRequestStartedRef.current = true
    void (loginMode === 'jiwo' ? beginJiwo() : beginWechat())
  }, [agreed, auth, authView, jiwoScanLoginEnabled, loginMode, ownsQrLogin, qr])

  useEffect(() => () => {
    qrFlowRevisionRef.current += 1
    const attemptId = currentJiwoAttemptRef.current
    currentJiwoAttemptRef.current = undefined
    if (attemptId !== undefined) {
      void callArkme('auth.app.cancel', { attemptId }).catch(() => undefined)
    }
  }, [])

  const changeLoginMode = (mode: ArkmeLoginMode) => {
    if (submitBusy) return
    selectedLoginModeRef.current = mode
    qrFlowRevisionRef.current += 1
    const attemptId = currentJiwoAttemptRef.current
    currentJiwoAttemptRef.current = undefined
    if (attemptId !== undefined) {
      void callArkme('auth.app.cancel', { attemptId }).catch(() => undefined)
    }
    if (auth?.status === 'pending') {
      arkmeAuthStore.setAuth({ status: 'logged-out', environment: auth.environment })
    }
    setLoginMode(mode)
    setQr('')
    setError('')
    qrRequestStartedRef.current = false
  }

  const passwordLogin = usePasswordLogin({
    active: authView === 'login' && loginMode === 'password' && !phoneBindingRequired,
    agreed, busy, t, setBusy, setSubmitBusy, setError, acceptAuthSnapshot,
  })

  const uploadFavoriteSticker = async (file: File): Promise<ArkmeUploadedAsset> => await new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', '/arkme-self/api/upload')
    request.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    request.setRequestHeader('X-Arkme-File-Name', encodeURIComponent(file.name))
    request.onerror = () => { reject(new Error('文件上传网络错误')) }
    request.onload = () => {
      try {
        const payload = JSON.parse(request.responseText) as ArkmePluginResponse<ArkmeUploadedAsset>
        if (!payload.ok) { reject(new ArkmeClientError(payload.error)); return }
        resolve(payload.value)
      } catch (caught) { reject(caught) }
    }
    request.send(file)
  })

  const selectFiles = async (files: FileList | readonly File[] | null, pasted = false) => {
    if (activeRecordReeditComposer === undefined && directAdmission.blocked) return
    if (files === null || files.length === 0) return
    const reeditTarget = activeRecordReeditComposer
    if (reeditTarget?.snapshot?.maxAttachments === 0) return
    const targetDraftKey = composerDraftKey
    const targetUserId = authenticatedUserId
    if (targetDraftKey === undefined || targetUserId === undefined) return
    if (reeditTarget === undefined) {
      setAddMenuOpen(false)
      setError('')
      syncComposerUserInput(true)
      const picked = Array.from(files)
      if (fileInputRef.current) fileInputRef.current.value = ''
      try { prepareComposerAttachments(targetDraftKey, targetUserId, picked) }
      catch (error) { setError(errorMessage(error)) }
      if (!pasted) textareaRef.current?.focus()
      return
    }
    const preparationKey = reeditTarget === undefined ? targetDraftKey : arkmeRecordReeditPreparationKey(reeditTarget)
    if (reeditTarget !== undefined && (reeditTarget.snapshot === undefined || reeditTarget.loading
      || reeditTarget.busy || preparationJobs.current.has(preparationKey))) return
    const scope = captureComposerAsyncScope()
    const sameReeditTarget = () => reeditTarget !== undefined && sameComposerAsyncScope(scope)
      && recordReeditGenerationRef.current === reeditTarget.generation
      && sameArkmeRecordReeditSession(recordReeditComposerRef.current, reeditTarget)
    const showPreparationError = (message: string) => {
      if (reeditTarget === undefined) setError(message)
      else if (sameReeditTarget()) setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, reeditTarget)
        ? { ...current, error: message } : current)
    }
    if (reeditTarget === undefined) syncComposerUserInput(true)
    const picked = Array.from(files)
    const controller = new AbortController(); stageControllers.current.add(controller)
    setAddMenuOpen(false); showPreparationError(''); setPreparingKeys(current => new Set([...current, preparationKey]))
    if (fileInputRef.current !== null) fileInputRef.current.value = ''
    const job = (preparationJobs.current.get(preparationKey) ?? Promise.resolve(true)).catch(() => false).then(async () => {
      const sdk = createArkmeSdk()
      const policy = await sdk.fileCapabilities()
      const maxAttachments = Math.min(policy.maxAttachments, reeditTarget?.snapshot?.maxAttachments ?? policy.maxAttachments)
      const errors: string[] = []
      let reeditAttachmentCount = reeditTarget?.attachments.length ?? 0
      let added = false
      for (const file of picked) {
        controller.signal.throwIfAborted()
        if (reeditTarget !== undefined && !sameReeditTarget()) return false
        const limit = file.type.startsWith('image/') ? policy.maxImageBytes : policy.maxFileBytes
        const attachmentCount = reeditTarget === undefined ? arkmeComposerDraftStore.get(targetDraftKey).attachments.length : reeditAttachmentCount
        if (attachmentCount >= maxAttachments) { errors.push(tr("最多添加 {v0} 个附件：{v1}", { v0: maxAttachments, v1: file.name })); continue }
        if (file.size === 0 || file.size > limit) { errors.push(tr("{v0} 为空或超过 {v1} MiB", { v0: file.name, v1: Math.floor(limit / 1024 / 1024) })); continue }
        try {
          const localFile = await sdk.stageFile(file, { signal: controller.signal, expectedUserId: targetUserId, ...(reeditTarget ? { retention: 'references' as const } : {}) })
          const currentAuth = arkmeAuthStore.getSnapshot().auth
          if (currentAuth?.status !== 'authenticated' || currentAuth.userId !== targetUserId) return false
          if (reeditTarget === undefined) arkmeComposerDraftStore.appendAttachments(targetDraftKey, [{ localFile }], policy.maxAttachments)
          else {
            if (!sameReeditTarget()) return false
            reeditAttachmentCount += 1
            setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, reeditTarget)
              ? { ...current, attachments: [...current.attachments, { localFile, selection: { fileRef: localFile.fileRef } }] }
              : current)
          }
          added = true
        } catch (caught) { if (controller.signal.aborted) throw caught; errors.push(`${file.name}：${errorMessage(caught)}`) }
      }
      if (errors.length > 0) showPreparationError(errors.join('；'))
      return added
    }).catch(caught => { if (!controller.signal.aborted) showPreparationError(errorMessage(caught)); return false }).finally(() => {
      stageControllers.current.delete(controller)
      if (preparationJobs.current.get(preparationKey) === job) {
        preparationJobs.current.delete(preparationKey)
        setPreparingKeys(current => { const next = new Set(current); next.delete(preparationKey); return next })
      }
      // Paste restores its captured selection after the editable DOM commits.
      // Do not leave an unrelated tail-focus request that could replay later.
      if (!pasted) {
        if (reeditTarget === undefined) pendingComposerFocusDraftKeyRef.current = targetDraftKey
        else if (sameReeditTarget()) requestAnimationFrame(() => { textareaRef.current?.focus() })
      }
    })
    preparationJobs.current.set(preparationKey, job)
    await job
  }

  const rememberSentHashTags = useCallback((
    accountKey: string,
    itemUid: string,
    textContent: string,
    sendAtMillis: number,
    textFormat?: 'plain' | 'markdown',
  ) => {
    if (arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== accountKey) return
    setHashTagMemory(current => ({ accountKey, items: arkmeMergeHashTagSuggestions(current.accountKey === accountKey ? current.items : [], [{
      itemUid,
      textContent,
      textFormat: textFormat ?? 'plain',
      sendAtMillis,
    }]) }))
  }, [])

  const send = async () => {
    // Bare game commands are consumed; copied invitation sentences remain ordinary notes.
    if (composerDraftKey && activeRecordReeditComposer === undefined) {
      const gameDraft = arkmeComposerDraftStore.get(composerDraftKey)
      try {
        const command = parseGameCommand(serializeArkmeComposerDraft(gameDraft).text)
        if (command) {
          if (source?.kind !== 'group_chat') throw new Error('请在群聊输入框中使用游戏口令')
          if (gameDraft.attachments.length || gameDraft.extensionTarget || composerArticleStore.get(articleDraftKey)) throw new Error('请单独发送纯文本游戏口令，不要附带附件或引用')
          await openGame(command)
          if (arkmeComposerDraftStore.get(composerDraftKey) === gameDraft) arkmeComposerDraftStore.clear(composerDraftKey)
          return
        }
      } catch (caught) { setError(errorMessage(caught)); return }
    }
    const sendStartedAt = Date.now()
    const scope = captureComposerAsyncScope()
    const teamIdentityAtSendStart = selectedTeamIdentity
    const representationAtSendStart = teamIdentityAtSendStart?.selection
    const speakAsPersonalAtSendStart = speakAsPersonalInDelegatedGroup
    const roleAtSendStart = source !== undefined && isArkmeSelfWorkspaceSource(source) ? selectedSelfRole : undefined
    const checkSocialAccess = async () => {
      if (isSocialSource(source)) {
        const draft = composerDraftKey ? arkmeComposerDraftStore.get(composerDraftKey) : undefined
        const article = composerArticleStore.get(articleDraftKey)
        await requirePhoneForSocialAction('发送消息')
        if (!sameComposerAsyncScope(scope)) return false
        if ((composerDraftKey && arkmeComposerDraftStore.get(composerDraftKey) !== draft) || composerArticleStore.get(articleDraftKey) !== article) {
          throw new Error(tr('内容已更新，请再次发送'))
        }
      }
      return sameComposerAsyncScope(scope)
    }
    try {
      // Prompt before acquiring the shared sending state; recheck after draft sync.
      if (!await checkSocialAccess()) return
      await withConversationSend(composerDraftKey, async consumed => {
        if (await checkSocialAccess()) await sendCore(consumed, sendStartedAt, roleAtSendStart, representationAtSendStart, speakAsPersonalAtSendStart, teamIdentityAtSendStart)
      })
    }
    catch (caught) { if (!isSocialBindingRequired(caught)) setError(errorMessage(caught)) }
  }
  const sendCore = async (consumed: () => Promise<void>, sendStartedAt: number, roleAtSendStart?: ArkmeSelfRole, representation?: TeamRepresentationSelection, speakAsPersonal = false, teamIdentityAtSendStart?: TeamGroupIdentity) => {
    if (activeRecordReeditComposer === undefined && directAdmission.blocked) return
    if (activeRecordReeditComposer !== undefined) {
      await commitRecordReedit()
      return
    }
    if (source === undefined || composerDraftKey === undefined) return
    if (composerArticleStore.get(articleDraftKey) && articleDraftKey && authenticatedUserId !== undefined) {
      const scope = captureComposerAsyncScope()
      const auth = arkmeAuthStore.getSnapshot().auth
      if (!sameComposerAsyncScope(scope) || auth?.status !== 'authenticated') return
      messagePreparing.stop()
      const result = await composerArticleStore.send(articleDraftKey, source.sourceRef, authenticatedUserId, auth.environment, consumed, representation, speakAsPersonal)
      if (!result || !sameComposerAsyncScope(scope)) return
      // Read the canonical forwarded/published card; do not synthesize article text as a normal message.
      const page = await callArkme<ArkmeTimelinePage>('source.timeline', { sourceRef: source.sourceRef, limit: 50 }).catch(() => undefined)
      if (page && sameComposerAsyncScope(scope)) {
        setItems(current => mergeItems(current, page.items))
        const sent = page.items.find(item => item.itemUid === result.itemUid)
        if (sent) messageMerge.retain(conversationKey, sent)
      }
      if (sameComposerAsyncScope(scope)) { arkmeUi.recordChanged(); textareaRef.current?.focus() }
      return
    }
    const targetSource = source
    const targetDraftKey = composerDraftKey
    const targetUserId = authenticatedUserId
    const targetAccountKey = authenticatedAccountKey
    if (targetUserId === undefined || targetAccountKey === undefined) return
    const targetComposerScope = captureComposerAsyncScope()
    const sameTargetAccount = () => {
      const current = arkmeAuthStore.getSnapshot().auth
      return arkmeAuthenticatedAccountKey(current) === targetAccountKey
    }
    const sameTargetComposer = () => sameTargetAccount() && sameComposerAsyncScope(targetComposerScope)
    const preparation = preparationJobs.current.get(targetDraftKey)
    const preparationSucceeded = preparation === undefined ? true : await preparation
    if (preparationSucceeded === false) return
    if (!sameTargetAccount()) return
    const readyDraft = arkmeComposerDraftStore.get(targetDraftKey)
    if (arkmeAttachmentsPending(readyDraft.attachments)) return
    const extensionTarget = readyDraft.extensionTarget
    if (extensionTarget?.quote && (!quoteReplySupport.ready || extensionTarget.quote.text.length > quoteReplySupport.maxQuoteLength)) {
      if (sameTargetComposer()) setError(quoteReplySupport.ready ? `引用最多 ${quoteReplySupport.maxQuoteLength} 个字符，请缩小选区` : quoteReplySupport.message)
      return
    }
    const serializedDraft = serializeArkmeComposerDraft(readyDraft)
    const rawTextContent = serializedDraft.text
    const textFormat = serializedDraft.textFormat
    const textContent = textFormat === 'markdown' ? rawTextContent : rawTextContent.trim()
    if (textContent === '' && readyDraft.attachments.length === 0) return
    const canQueueText = isArkmeSelfWorkspaceSource(targetSource) || isArkmeChatDirectorySource(targetSource)
    let sendPolicy = fileSendPolicySnapshot(targetAccountKey, advertisedFilePolicy)
    if (canQueueText && !sendPolicy && !extensionTarget && !readyDraft.attachments.some(item => item.localFile)) {
      // A slow capability read is not a legacy Host. Leave the draft editable
      // until we know whether this message can be admitted to the local queue.
      sendPolicy = await fileSendPolicy(targetAccountKey)
      if (!sameTargetComposer()) return
      if (arkmeComposerDraftStore.get(targetDraftKey) !== readyDraft) throw new Error(tr('内容已更新，请再次发送'))
    }
    if (sameTargetComposer()) messagePreparing.stop()
    const inputStartedAtMillis = recordInputCaptureOwner.getStartedAtMillis(targetDraftKey)
    const locationCaptureRequested = arkmeSourceSupportsLocationCapture(targetSource.kind)
    messageMerge.assertCanBegin()
    const stableRepFingerprint = stableTeamRepresentationFingerprint(representation, teamIdentityAtSendStart)
    const { recordUid, relationUid, sendAtMillis: frozenSendAtMillis } = arkmeComposerDraftStore.beginFileSend(
      targetDraftKey,
      extensionTarget === undefined
        ? JSON.stringify(['send', stableRepFingerprint, speakAsPersonal])
        : JSON.stringify(['source-message-extension', targetDraftKey, extensionTarget.item.itemUid, extensionTarget.quote ?? null, stableRepFingerprint, speakAsPersonal]),
    )
    const mentionTrace = targetSource.kind === 'group_chat' && serializedDraft.mentions.some(mention => mention.mentionRef)
      ? groupInteractionTraceKey(recordUid) : undefined
    if (mentionTrace) groupInteractionTrace('send-click', { message: mentionTrace, startedAt: sendStartedAt })
    // Take the draft before any network await.  The next keystroke now belongs to a
    // fresh draft and can be sent independently instead of being swallowed by a busy lock.
    // Capture must detach synchronously before take() notifies React of the empty
    // composer; otherwise its effect clears the submitted draft's timer/audio.
    const capturePromise = recordInputCaptureOwner.finishForSubmit(targetDraftKey)
    void capturePromise.catch(() => undefined) // observed below, including early submission failures
    const pendingDraft = arkmeComposerDraftStore.take(targetDraftKey)
    try { await consumed() } catch (caught) {
      const capture = await capturePromise.catch(() => undefined)
      if (sameTargetAccount()) {
        if (capture !== undefined) recordInputCaptureOwner.restoreForRetry(targetDraftKey, capture)
        arkmeComposerDraftStore.restore(targetDraftKey, pendingDraft)
      } else releaseArkmeComposerDraft(pendingDraft)
      throw caught
    }
    if (extensionTarget !== undefined && !arkmeComposerDraftStore.isPersonalExtensionTargetValid(targetDraftKey, extensionTarget)) {
      const capture = await capturePromise.catch(() => undefined)
      if (sameTargetAccount()) {
        if (capture !== undefined) recordInputCaptureOwner.restoreForRetry(targetDraftKey, capture)
        arkmeComposerDraftStore.restore(targetDraftKey, pendingDraft)
        if (sameTargetComposer()) setError('所选延展内容已不可见，已为你保留输入内容')
      } else releaseArkmeComposerDraft(pendingDraft)
      return
    }
    // take/restore keep the parent, content and send identity in one snapshot.
    const restorePendingDraft = () => arkmeComposerDraftStore.restore(targetDraftKey, pendingDraft)
    setHashTagTrigger(undefined)
    setHashTagCandidateIndex(0)
    activeHashTagStartRef.current = undefined
    dismissedHashTagStartRef.current = undefined
    const pendingAttachments = [...pendingDraft.attachments]
    const pendingAssets = pendingAttachments.flatMap(attachment => attachment.asset === undefined ? [] : [attachment.asset])
    const pendingFileRefs = pendingAttachments.flatMap(attachment => attachment.localFile === undefined ? [] : [attachment.localFile.fileRef])
    pendingComposerFocusDraftKeyRef.current = targetDraftKey
    const now = frozenSendAtMillis ?? Date.now()
    const optimisticSenderName = selfProfile?.displayName.trim() || selfProfile?.nickname.trim() || '我'
    const optimisticAvatarRef = selfProfile?.avatarRef.trim()
    const optimisticMentions = optimisticTimelineMentionTargets(
      serializedDraft.mentions,
      conversationMembers,
      rawTextContent,
      textContent,
      textFormat,
    )
    let optimistic: ArkmeTimelineItem = {
      itemUid: recordUid, senderName: optimisticSenderName, isMe: true, sendAtMillis: now,
      ...(roleAtSendStart === undefined ? {} : { selfRole: {
        roleId: roleAtSendStart.roleId,
        name: roleAtSendStart.name,
        ...(roleAtSendStart.avatarRef === undefined ? {} : { avatarRef: roleAtSendStart.avatarRef }),
      } }),
      ...(optimisticAvatarRef === undefined || optimisticAvatarRef === '' ? {} : { avatarRef: optimisticAvatarRef }),
      title: '', textContent, textFormat: textFormat ?? 'plain', status: 0,
      contentBlocks: pendingAttachments.flatMap((attachment, index) => { const block = composerAttachmentBlock(attachment, index); return block ? [block] : [] }),
      ...(optimisticMentions.length === 0 ? {} : { mentions: optimisticMentions }),
      ...(inputStartedAtMillis === undefined ? {} : { recordDurationMillis: Math.max(0, now - inputStartedAtMillis) }),
      ...(extensionTarget === undefined ? {} : {
        extensionParentRecordUid: extensionTarget.item.itemUid,
        extensionParent: {
          ...(extensionTarget.quote === undefined ? {} : { quote: extensionTarget.quote, quoteState: 'available' as const }),
          itemUid: extensionTarget.item.itemUid,
          senderName: extensionTarget.item.senderName,
          title: extensionTarget.item.title,
          textContent: extensionTarget.item.textContent,
          textFormat: extensionTarget.item.textFormat ?? 'plain',
          ...(extensionTarget.item.recordOwnerUserId === undefined ? {} : { recordOwnerUserId: extensionTarget.item.recordOwnerUserId }),
          sendAtMillis: extensionTarget.item.sendAtMillis,
          ...(extensionTarget.item.contentBlocks === undefined ? {} : { contentBlocks: extensionTarget.item.contentBlocks }),
        },
        contentBlocks: pendingAttachments.flatMap((attachment, index) => { const block = composerAttachmentBlock(attachment, index); return block ? [block] : [] }),
      }),
      displayKind: 0,
    }
    if (sameTargetComposer()) {
      pendingViewportRestoreRef.current = { sourceKey: arkmeSourceIdentityKey(targetSource), viewport: undefined }
    }
    const pendingHumanMentions = serializedDraft.mentions.flatMap<ArkmeHumanMentionInput>(mention => {
      const base = { startIndex: mention.startIndex, length: mention.length }
      if (mention.all === true) return [{ ...base, all: true }]
      return mention.mentionRef === undefined ? [] : [{ ...base, mentionRef: mention.mentionRef }]
    })
    const pendingTeamMentions=serializedDraft.mentions.flatMap(m=>m.teamMentionRef?[{teamMentionRef:m.teamMentionRef,startIndex:m.startIndex,length:m.length}]:[])
    const pendingBotMentions = serializedDraft.mentions.flatMap<{ botRef: string; startIndex: number; length: number }>(mention => {
      if (mention.botRef === undefined) return []
      return [{ botRef: mention.botRef, startIndex: mention.startIndex, length: mention.length }]
    })
    const sendingSourceKey = arkmeSourceIdentityKey(targetSource)
    try { optimistic = messageMerge.begin(sendingSourceKey, optimistic, relationUid) } catch (caught) {
      const capture = await capturePromise.catch(() => undefined)
      if (sameTargetAccount()) {
        if (capture !== undefined) recordInputCaptureOwner.restoreForRetry(targetDraftKey, capture)
        restorePendingDraft()
      } else releaseArkmeComposerDraft(pendingDraft)
      throw caught
    }
    if (sameTargetComposer()) {
      setItems(current => mergeItems(current, [optimistic]))
    }
    if (sameTargetComposer()) setError('')
    let roleBound = false
    if (roleAtSendStart !== undefined) {
      try {
        const snapshot = await callArkme<NonNullable<ArkmeTimelineItem['selfRole']>>('self-roles.bind', {
          expectedUserId: targetUserId,
          sourceRef: targetSource.sourceRef,
          recordUid,
          roleId: roleAtSendStart.roleId,
        })
        roleBound = true
        optimistic = { ...optimistic, selfRole: snapshot }
        if (sameTargetComposer()) setItems(current => current.map(item => item.itemUid === recordUid
          ? { ...item, selfRole: snapshot } : item))
      } catch (caught) {
        messageMerge.releasePending(sendingSourceKey, recordUid)
      if (sameTargetComposer()) setItems(current => current.filter(item => item.itemUid !== recordUid))
        const capture = await capturePromise.catch(() => undefined)
        if (sameTargetAccount()) {
          if (capture !== undefined) recordInputCaptureOwner.restoreForRetry(targetDraftKey, capture)
          restorePendingDraft()
        }
        else releaseArkmeComposerDraft(pendingDraft)
        if (sameTargetComposer()) setError(`角色尚未保存，本条内容未发送：${errorMessage(caught)}`)
        return
      }
    }
    let inputCapture: ArkmeRecordInputCaptureResult
    try {
      inputCapture = await capturePromise
    } catch (caught) {
      let roleCleanupFailed = false
      if (roleBound && roleAtSendStart !== undefined && sameTargetAccount()) {
        try {
          await callArkme('self-roles.unbind', { expectedUserId: targetUserId, recordUid, roleId: roleAtSendStart.roleId })
        } catch { roleCleanupFailed = true }
      }
      messageMerge.releasePending(sendingSourceKey, recordUid)
      if (sameTargetComposer()) setItems(current => current.filter(item => item.itemUid !== recordUid))
      if (sameTargetAccount()) restorePendingDraft()
      else releaseArkmeComposerDraft(pendingDraft)
      if (sameTargetComposer()) setError(roleCleanupFailed
        ? `输入快照采集失败，角色状态清理未完成；请保持原角色重试：${errorMessage(caught)}`
        : errorMessage(caught) || '输入快照采集失败，请重试')
      return
    }
    if (!sameTargetAccount()) {
      releaseArkmeComposerDraft(pendingDraft)
      return
    }
    const recordDurationMillis = inputCapture.recordDurationMillis
    const captureContext = inputCapture.captureContext
    const locationCapturePromise = Promise.resolve<ArkmeRecordLocationForSendResult>(
      locationCaptureRequested && inputCapture.location ? { state: 'captured', location: inputCapture.location } : { state: 'disabled' })
    optimistic = { ...optimistic, recordDurationMillis, captureContext }
    if (sameTargetComposer()) setItems(current => current.map(item => item.itemUid === recordUid
      ? { ...item, recordDurationMillis, captureContext } : item))
    let durableFileSendUncertain = false
    let pendingFileAdmissionScope: string | undefined
    let providerWriteStarted = false
    let providerWriteSucceeded = false
    const rebindRole = async (sentRecordUid: string) => {
      if (!roleBound || sentRecordUid === recordUid || !sameTargetAccount()) return
      try {
        await callArkme('self-roles.rebind', {
          expectedUserId: targetUserId,
          recordUid,
          newRecordUid: sentRecordUid,
        })
      } catch (caught) {
        if (sameTargetComposer()) setError(`消息已发送，但角色展示暂未保存：${errorMessage(caught)}`)
      }
    }
    let stagedBackgroundFileRefs: string[] = []
    try {
      if (extensionTarget !== undefined) {
        if (!arkmeComposerDraftStore.isPersonalExtensionTargetValid(targetDraftKey, extensionTarget)) {
          let roleCleanupFailed = false
          if (roleBound && roleAtSendStart !== undefined && sameTargetAccount()) {
            try {
              await callArkme('self-roles.unbind', { expectedUserId: targetUserId, recordUid, roleId: roleAtSendStart.roleId })
            } catch { roleCleanupFailed = true }
          }
          messageMerge.forget(sendingSourceKey, [recordUid])
          if (sameTargetComposer()) setItems(current => current.filter(item => item.itemUid !== recordUid))
          if (sameTargetAccount()) {
            recordInputCaptureOwner.restoreForRetry(targetDraftKey, inputCapture)
            restorePendingDraft()
          } else releaseArkmeComposerDraft(pendingDraft)
          if (sameTargetComposer()) setError(roleCleanupFailed
            ? '所选延展内容已不可见，角色状态清理未完成；已为你保留输入内容'
            : '所选延展内容已不可见，已为你保留输入内容')
          return
        }
        providerWriteStarted = true
        const result = await callArkme<ArkmeSourceMessageExtendResult>('source.message-extension.extend', {
          sourceRef: targetSource.sourceRef,
          ...(representation?{representation}:{}), ...(speakAsPersonal?{speakAsPersonal:true}:{}), sendAtMillis:now,
          messageActionRef: arkmeTimelineMessageActionRef(extensionTarget.item),
          ...(extensionTarget.quote === undefined ? {} : { quote: extensionTarget.quote }),
          textContent,
          textFormat,
          humanMentions: pendingHumanMentions,
          botMentions: pendingBotMentions,...(pendingTeamMentions.length?{teamMentions:pendingTeamMentions}:{}),
          recordUid,
          relationUid,
          fileRefs: pendingFileRefs,
          ...(pendingAssets.length ? { assets: pendingAssets, attachmentOrder: pendingAttachments.map(attachment => attachment.localFile?.fileRef ?? attachment.asset!.fileAssetUid) } : {}),
        })
        providerWriteSucceeded = true
        if (!sameTargetAccount()) throw new Error('账号已切换，本次延展结果已丢弃')
        await rebindRole(result.recordUid)
        if (!arkmeComposerDraftStore.isPersonalExtensionTargetValid(targetDraftKey, extensionTarget)) {
          messageMerge.forget(sendingSourceKey, [recordUid])
          if (sameTargetComposer()) setItems(current => current.filter(item => item.itemUid !== recordUid))
          await Promise.allSettled(pendingFileRefs.map(fileRef => callArkme('files.local.remove', { fileRef })))
          releaseArkmeComposerDraft(pendingDraft)
          arkmeUi.chatChanged()
          arkmeUi.recordChanged()
          return
        }
        const targetSourceKey = arkmeSourceIdentityKey(targetSource)
        const cachedTimeline = conversationCacheRef.current.getTimeline(targetSourceKey)
        const extensionItems = messageMerge.confirm(
          sendingSourceKey, recordUid,
          {
            sourceRef: targetSource.sourceRef,
            itemUid: result.recordUid,
            status: result.status,
            localState: result.localState,
            ...(result.representation === undefined ? {} : { representation: result.representation }),
            ...(result.sequence === undefined ? {} : { sequence: result.sequence }),
          }, optimistic, cachedTimeline?.items ?? [],
        ).map(item => item.itemUid === result.recordUid
          ? { ...item, awaitingTimelineProjection: true as const }
          : item)
        const extensionItem = extensionItems.find(item => item.itemUid === result.recordUid)
        if (sameTargetComposer() && extensionItem) setItems(current => mergeItems(
          current.filter(item => item.timelineEventId || item.itemUid !== recordUid), [extensionItem]))
        if (cachedTimeline !== undefined) {
          conversationCacheRef.current.storeTimeline(targetSourceKey, {
            ...cachedTimeline,
            items: extensionItems,
            ...(result.sequence === undefined ? {} : {
              latestSequence: Math.max(cachedTimeline.latestSequence ?? 0, result.sequence),
            }),
          })
        }
        if (result.sequence !== undefined && isArkmeChatDirectorySource(targetSource)) {
          arkmeChatDirectory.upsert({
            ...targetSource,
            ...(targetSource.privacyLocked === true ? {} : {
              latestPreview: (extensionItem !== undefined ? arkmeTimelineConversationPreview(extensionItem, '') : '')
                || normalizePreviewDisplayText(textContent, { isMarkdown: textFormat === 'markdown', maxLength: 300 })
                || '[消息]',
              latestPreviewState: 'has_preview',
              latestPreviewUnavailable: false,
            }),
            activeAtMillis: now,
            latestSequence: result.sequence,
          }, targetSource.sourceKey)
        }
        rememberSentHashTags(targetAccountKey, result.recordUid, textContent, now, textFormat)
        await Promise.allSettled(pendingFileRefs.map(fileRef => callArkme('files.local.remove', { fileRef })))
        releaseArkmeComposerDraft(pendingDraft)
        arkmeUi.chatChanged()
        return
      }
      const sdk = createArkmeSdk()
      const allCapturedSegments = [...inputCapture.backgroundSound.segments]
      const backgroundCaptureAvailable = backgroundSoundSupported && backgroundSoundEligibilityReason === 'eligible'
      const capturedSegments = backgroundCaptureAvailable ? allCapturedSegments : []
      let backgroundCaptureFeedback = allCapturedSegments.length > 0 && !backgroundCaptureAvailable
        ? backgroundSoundEligibilityReason === 'membership-required'
          ? '文字仍会发送，但免费版暂不支持背景音，本条录音未随消息发送'
          : backgroundSoundEligibilityReason === 'membership-unavailable'
            ? '文字仍会发送，但暂时无法确认会员权益，本条录音未随消息发送'
            : '文字仍会发送，但当前运行环境不支持背景音，本条录音未随消息发送'
        : ''
      if (allCapturedSegments.length === 0 && inputCapture.backgroundSound.enabled) {
        const failure = arkmeBackgroundSoundCaptureFailureFeedback(inputCapture.backgroundSound.failure)
        if (failure !== '') backgroundCaptureFeedback = `文字仍会发送，但背景音未录入：${failure}`
      }
      const backgroundSoundFileRefs: string[] = []
      const backgroundSoundAssets: ArkmeUploadedAsset[] = []
      const backgroundSoundAmplitudes: number[] = []
      const sendBackgroundDirectly = pendingAssets.length > 0 && pendingFileRefs.length === 0
        || (locationCaptureRequested && pendingFileRefs.length === 0)
      if (capturedSegments.length > 0 && !sendBackgroundDirectly) {
        const maxAttachments = await boundedArkmeBackgroundTransfer(
          signal => sdk.fileCapabilities(signal).then(policy => policy.maxAttachments),
        ).catch(() => 9)
        const allowedSegments = capturedSegments.slice(0, Math.max(0, maxAttachments - pendingFileRefs.length - pendingAssets.length))
        if (allowedSegments.length < capturedSegments.length) {
          backgroundCaptureFeedback = allowedSegments.length === 0
            ? '消息已保留，但附件数量已满，本条背景音未随消息发送'
            : `消息已保留；背景音片段较多，仅发送前 ${String(allowedSegments.length)} 段`
        }
        for (const segment of allowedSegments) {
          try {
            if (!sameTargetAccount()) throw new Error('账号已切换，本条背景音未暂存')
            const localFile = await boundedArkmeBackgroundTransfer(signal => sdk.stageFile(segment.blob, {
              fileName: segment.fileName,
              signal,
              expectedUserId: targetUserId,
            }))
            if (!sameTargetAccount()) throw new Error('账号已切换，本条背景音暂存结果已丢弃')
            backgroundSoundFileRefs.push(localFile.fileRef)
            stagedBackgroundFileRefs.push(localFile.fileRef)
            backgroundSoundAmplitudes.push(...segment.amplitudes)
          } catch (caught) {
            backgroundCaptureFeedback = `文字仍会发送，但部分背景音暂存失败：${errorMessage(caught) || '请检查麦克风和本地空间'}`
          }
        }
      } else if (capturedSegments.length > 0) {
        const allowedSegments = capturedSegments.slice(0, Math.max(0, 20 - pendingAssets.length))
        if (allowedSegments.length < capturedSegments.length) {
          backgroundCaptureFeedback = allowedSegments.length === 0
            ? '文字和已有附件仍会发送，但附件数量已满，本条背景音未随消息发送'
            : `文字和已有附件仍会发送；背景音片段较多，仅发送前 ${String(allowedSegments.length)} 段`
        }
        const cachedAssets = backgroundDirectUploadCacheRef.current.get(recordUid) ?? []
        for (const [index, segment] of allowedSegments.entries()) {
          try {
            const cached = cachedAssets[index]
            if (cached !== undefined) {
              backgroundSoundAssets.push(cached)
              backgroundSoundAmplitudes.push(...segment.amplitudes)
              continue
            }
            if (!sameTargetAccount()) throw new Error('账号已切换，本条背景音未上传')
            const uploaded = await boundedArkmeBackgroundTransfer(signal => sdk.upload(segment.blob, {
              fileName: segment.fileName,
              signal,
              expectedUserId: targetUserId,
            }))
            if (!sameTargetAccount()) throw new Error('账号已切换，本条背景音上传结果已丢弃')
            backgroundSoundAssets.push(uploaded)
            cachedAssets[index] = uploaded
            backgroundDirectUploadCacheRef.current.set(recordUid, cachedAssets)
            if (backgroundDirectUploadCacheRef.current.size > 8) {
              const oldest = backgroundDirectUploadCacheRef.current.keys().next().value as string | undefined
              if (oldest !== undefined && oldest !== recordUid) backgroundDirectUploadCacheRef.current.delete(oldest)
            }
            backgroundSoundAmplitudes.push(...segment.amplitudes)
          } catch (caught) {
            backgroundCaptureFeedback = `文字和已有附件仍会发送，但部分背景音上传失败：${errorMessage(caught) || '请检查网络'}`
          }
        }
      }
      const allFileRefs = [...pendingFileRefs, ...backgroundSoundFileRefs]
      const durableText = allFileRefs.length === 0 && backgroundSoundAssets.length === 0
        && canQueueText && sendPolicy?.textMessagesVersion === 1
      if (allFileRefs.length > 0 || durableText) {
        if (!sameTargetAccount()) throw new Error('账号已切换，本次发送已取消')
        const locationCapture = await locationCapturePromise
        if (!sameTargetAccount()) throw new Error('账号已切换，本次位置采集结果已丢弃')
        const fileSendParams = {
          ...(representation?{representation}:{}), ...(speakAsPersonal?{speakAsPersonal:true}:{}), sendAtMillis:now,
          sourceRef: targetSource.sourceRef, recordUid, relationUid, fileRefs: allFileRefs, ...(pendingAssets.length ? { assets: pendingAssets, attachmentOrder: pendingAttachments.map(attachment => attachment.localFile?.fileRef ?? attachment.asset!.fileAssetUid) } : {}), title: '', textContent: rawTextContent, textFormat, displayKind: 0,
          expectedUserId: targetUserId,
          ...(recordDurationMillis === 0 ? {} : { recordDurationMillis }),
          captureContext,
          ...(backgroundSoundFileRefs.length === 0 ? {} : {
            backgroundSound: { fileRefs: backgroundSoundFileRefs, amplitudes: backgroundSoundAmplitudes },
          }),
          ...(locationCapture.state === 'captured' ? { location: locationCapture.location } : {}),
          ...(pendingHumanMentions.length === 0 ? {} : { humanMentions: pendingHumanMentions }),
          ...(pendingTeamMentions.length?{teamMentions:pendingTeamMentions}:{}),
          ...(pendingBotMentions.length === 0 ? {} : { botMentions: pendingBotMentions }),
        }
        let acceptedTask: ArkmeFileSendTask | undefined
        if (durableText) {
          const scope = JSON.stringify([targetAccountKey, arkmeSourceIdentityKey(targetSource)])
          rememberFileSendAdmission(scope, fileSendParams, {
            taskRef: `local-admission.${recordUid}`, sourceRef: targetSource.sourceRef, recordUid, relationUid, fileRefs: [], files: [],
            content: { sendAtMillis: now },
            createdAtMillis: now, state: 'uncertain', error: tr('本机接收结果待确认'),
          })
          if (sameTargetComposer()) liveTextSends.set(recordUid, optimistic)
          pendingFileAdmissionScope = scope
        }
        try {
          providerWriteStarted = true
          if (mentionTrace) groupInteractionTrace('submit-to-host', { message: mentionTrace, route: 'durable' })
          acceptedTask = await callArkme<ArkmeFileSendTask>('files.send', fileSendParams)
          if (mentionTrace) groupInteractionTrace('host-admission-returned', { message: mentionTrace })
        } catch (caught) {
          let taskLookupSucceeded = false
          if (sameTargetAccount()) {
            try {
              const tasks = await callArkme<ArkmeFileSendTask[]>('files.send.tasks', { sourceRef: targetSource.sourceRef })
              taskLookupSucceeded = true
              acceptedTask = tasks.find(task => task.recordUid === recordUid && task.relationUid === relationUid)
            } catch { /* an unreadable queue leaves acceptance uncertain */ }
          }
          if (acceptedTask === undefined) {
            const nonRetryable = isArkmeQueueOverflowError(caught)
              || (caught instanceof ArkmeClientError
                && caught.body.writeOutcomeUnknown !== true
                && (!caught.body.retryable || caught.body.writeOutcome === 'not_written'))
            durableFileSendUncertain = sameTargetAccount() && !taskLookupSucceeded && !nonRetryable
            if (pendingFileAdmissionScope && durableFileSendUncertain) fileTasks.refresh()
            if (!durableFileSendUncertain && sameTargetAccount()) {
              if (pendingFileAdmissionScope) forgetFileSendAdmissions(pendingFileAdmissionScope, new Set([recordUid]))
              await Promise.all(stagedBackgroundFileRefs.map(async fileRef => {
                await sdk.removeLocalFile(fileRef).catch(() => undefined)
              }))
              stagedBackgroundFileRefs = []
            }
            throw caught
          }
        }
        providerWriteSucceeded = true
        if (!sameTargetAccount()) throw new Error('账号已切换，本次发送结果已丢弃')
        await rebindRole(acceptedTask.recordUid)
        backgroundDirectUploadCacheRef.current.delete(recordUid)
        releaseArkmeComposerDraft(pendingDraft)
        fileTasks.accept(acceptedTask)
        if (durableText) messageMerge.releasePending(sendingSourceKey, recordUid)
        if (pendingFileAdmissionScope) forgetFileSendAdmissions(pendingFileAdmissionScope, new Set([recordUid]))
        if (sameTargetComposer()) setItems(current => current.filter(item => item.itemUid !== recordUid || item.status !== 0))
        rememberSentHashTags(targetAccountKey, acceptedTask.recordUid, rawTextContent, now, textFormat)
        const locationFeedback = locationCaptureFeedback(locationCapture)
        if (sameTargetComposer()) {
          if (locationFeedback !== undefined) setError(locationFeedback)
          else if (backgroundCaptureFeedback !== '') setError(backgroundCaptureFeedback)
        }
        return
      }
      if (!sameTargetAccount()) throw new Error('账号已切换，本次发送已取消')
      providerWriteStarted = true
      if (mentionTrace) groupInteractionTrace('submit-to-host', { message: mentionTrace, route: 'direct' })
      const result = textFormat === 'markdown' || pendingAssets.length > 0 || backgroundSoundAssets.length > 0 || (isArkmeSelfWorkspaceSource(targetSource) && pendingBotMentions.length > 0)
        ? await callArkme<ArkmeSourceSendResult>('source.send-rich', {
          ...(representation?{representation}:{}), ...(speakAsPersonal?{speakAsPersonal:true}:{}), sendAtMillis:now,
          sourceRef: targetSource.sourceRef, title: '', textContent: rawTextContent, textFormat, displayKind: 0,
          assets: pendingAssets, recordUid, relationUid, expectedUserId: targetUserId,
          ...(recordDurationMillis === 0 ? {} : { recordDurationMillis }),
          captureContext,
          ...(backgroundSoundAssets.length === 0 ? {} : {
            backgroundSound: { assets: backgroundSoundAssets, amplitudes: backgroundSoundAmplitudes },
          }),
          ...(pendingHumanMentions.length === 0 ? {} : { humanMentions: pendingHumanMentions }),
          ...(pendingTeamMentions.length?{teamMentions:pendingTeamMentions}:{}),
          ...(pendingBotMentions.length === 0 ? {} : { botMentions: pendingBotMentions }),
        })
        : await callArkme<ArkmeSourceSendResult>('source.send-text', {
          ...(representation?{representation}:{}), ...(speakAsPersonal?{speakAsPersonal:true}:{}), sendAtMillis:now,
          sourceRef: targetSource.sourceRef, textContent: rawTextContent, textFormat, recordUid, relationUid, expectedUserId: targetUserId,
          ...(recordDurationMillis === 0 ? {} : { recordDurationMillis }),
          captureContext,
          ...(pendingHumanMentions.length === 0 ? {} : { humanMentions: pendingHumanMentions }),
          ...(pendingTeamMentions.length?{teamMentions:pendingTeamMentions}:{}),
          ...(pendingBotMentions.length === 0 ? {} : { botMentions: pendingBotMentions }),
        })
      providerWriteSucceeded = true
      if (!sameTargetAccount()) throw new Error('账号已切换，本次发送结果已丢弃')
      if (mentionTrace) groupInteractionTrace('send-confirmed-in-ui', { message: mentionTrace, sequence: result.sequence })
      await rebindRole(result.itemUid)
      backgroundDirectUploadCacheRef.current.delete(recordUid)
      if (result.contentSuperseded) {
        applySupersededSend(sendingSourceKey, recordUid, result, sameTargetComposer())
        if (sameTargetComposer() && backgroundCaptureFeedback !== '') {
          setError(backgroundCaptureFeedback)
        }
        releaseArkmeComposerDraft(pendingDraft)
        if (isArkmeSelfWorkspaceSource(targetSource)) arkmeUi.recordChanged()
        else arkmeUi.chatChanged()
        if (sameTargetComposer()) timelineRefreshScheduler.request()
        return
      }
      if (result.localState !== 'failed') {
        rememberSentHashTags(targetAccountKey, result.itemUid, rawTextContent, now, textFormat)
      }
      const confirmedItems = messageMerge.confirm(sendingSourceKey, recordUid, result, optimistic,
        conversationCacheRef.current.getTimeline(sendingSourceKey)?.items ?? [])
      const confirmedItem = confirmedItems.find(item => item.itemUid === result.itemUid)
      const targetSourceKey = arkmeSourceIdentityKey(targetSource)
      if (result.localState === 'synced' && confirmedItem !== undefined) {
        messageMerge.retain(targetSourceKey, confirmedItem)
        if (targetSource.kind === 'group_chat' && pendingHumanMentions.length > 0) {
          arkmeInterwovenInvalidation.invalidate(targetSourceKey, [])
        }
      }
      if (sameTargetComposer() && confirmedItem) setItems(current => mergeItems(
        current.filter(item => item.timelineEventId || item.itemUid !== recordUid), [confirmedItem]))
      if (result.localState !== 'failed' && locationCaptureRequested) {
        if (sameTargetAccount()) void locationCapturePromise.then(locationCapture => {
          if (!sameTargetAccount()) return
          const feedback = locationCaptureFeedback(locationCapture)
          if (locationCapture.state !== 'captured') {
            if (feedback !== undefined && sameTargetComposer()) setError(feedback)
            return
          }
          const selectedLocation = locationCapture.location
          return callArkme('source.message-location.set', {
            sourceRef: targetSource.sourceRef,
            itemUid: result.itemUid,
            location: selectedLocation,
          }).then(() => {
            if (!sameTargetAccount()) return
            if (sameTargetComposer()) {
              setItems(current => current.map(item => item.itemUid === result.itemUid ? { ...item, locationCapture: selectedLocation } : item))
            }
            const cachedTimeline = conversationCacheRef.current.getTimeline(targetSourceKey)
            if (cachedTimeline !== undefined) {
              conversationCacheRef.current.storeTimeline(targetSourceKey, {
                ...cachedTimeline,
                items: cachedTimeline.items.map(item => item.itemUid === result.itemUid
                  ? { ...item, locationCapture: selectedLocation }
                  : item),
              })
            }
            if (confirmedItem !== undefined) {
              messageMerge.retain(targetSourceKey, { ...confirmedItem, locationCapture: selectedLocation })
            }
            if (sameTargetComposer()) {
              setSnapshot(current => current?.item.itemUid === result.itemUid
                ? {
                    ...current,
                    item: { ...current.item, locationCapture: selectedLocation },
                    ...(current.detail === undefined ? {} : {
                      detail: {
                        ...current.detail,
                        locationCapture: selectedLocation,
                        ...(selectedLocation.altitudeMeters === undefined ? {} : { altitudeMeters: selectedLocation.altitudeMeters }),
                      },
                    }),
                  }
                : current)
            }
          }).catch(caught => {
            if (sameTargetComposer()) setError(`消息已发送，但位置快照未写入：${errorMessage(caught) || '请稍后重试'}`)
          })
        })
      }
      if (result.localState !== 'failed' && isArkmeChatDirectorySource(targetSource)
        && result.sequence !== undefined) {
        const cachedTimeline = conversationCacheRef.current.getTimeline(targetSourceKey)
        if (cachedTimeline !== undefined) {
          conversationCacheRef.current.storeTimeline(targetSourceKey, {
            ...cachedTimeline,
            items: confirmedItems,
            latestSequence: Math.max(cachedTimeline.latestSequence ?? 0, result.sequence),
          })
        }
        arkmeMessageReadReceipts.provision({
          sourceRef: targetSource.sourceRef,
          sourceKey: targetSource.sourceKey ?? targetSource.sourceRef,
          conversationKind: targetSource.kind === 'private_chat' ? 'private_chat' : 'group_chat',
          itemUid: result.itemUid,
          sequence: result.sequence,
        })
      }
      releaseArkmeComposerDraft(pendingDraft)
      if (sameTargetComposer()) {
        if (result.localState === 'failed') setError(result.error ?? '内容已保存在本地，远端同步失败')
        else if (backgroundCaptureFeedback !== '') setError(backgroundCaptureFeedback)
      }
      if (result.localState !== 'failed' && isArkmeSelfWorkspaceSource(targetSource)) arkmeUi.recordChanged()
      if (result.aiPolish?.state === 'kept_original') {
        setTimeout(() => {
          if (!sameTargetComposer()) return
          setItems(current => current.map(item => {
            if (item.itemUid !== result.itemUid || item.aiPolish?.state !== 'kept_original') return item
            const { aiPolish: _keptOriginal, ...plainItem } = item
            return plainItem
          }))
        }, 1_500)
      }
      if (pendingAssets.length > 0 && sameTargetComposer()
        && (!isArkmeChatDirectorySource(targetSource) || targetSource.accessKind === 'team_delegation' || !result.sequence)) {
        timelineRefreshScheduler.request()
      }
    } catch (caught) {
      // A provider may have accepted the message before a later refresh failed.
      // Never restore that draft or remove its role in that case.
      if (providerWriteSucceeded) {
        releaseArkmeComposerDraft(pendingDraft)
        if (sameTargetComposer()) setError(`消息已发送，但后续处理失败：${errorMessage(caught)}`)
        return
      }
      const definitelyNotWritten = !providerWriteStarted
        || (!durableFileSendUncertain && isArkmeQueueOverflowError(caught))
        || (caught instanceof ArkmeClientError
          && !durableFileSendUncertain
          && caught.body.writeOutcomeUnknown !== true
          && (caught.body.retryable === false || caught.body.writeOutcome === 'not_written'))
      const revokedPersonalExtension = extensionTarget !== undefined
        && !arkmeComposerDraftStore.isPersonalExtensionTargetValid(targetDraftKey, extensionTarget)
      const localSendIdentity = {
        itemUid: recordUid,
        isMe: true,
        ...(relationUid === undefined ? {} : { timelineOrderTie: relationUid }),
      }
      const { extensionTarget: _droppedExt, fileSendIdentity: _droppedId, ...plainPendingDraft } = pendingDraft
      const recoverablePendingDraft: ArkmeComposerDraftSnapshot = revokedPersonalExtension
        ? plainPendingDraft
        : pendingDraft
      let roleCleanupFailed = false
      let confirmedByLiveDelta = false
      if (definitelyNotWritten || revokedPersonalExtension) {
        const alreadyConfirmed = revokedPersonalExtension
          ? undefined
          : messageMerge.confirmedSubmission(sendingSourceKey, recordUid, relationUid)
        if (alreadyConfirmed !== undefined) {
          const settled = messageMerge.settleNotWritten(sendingSourceKey, recordUid, relationUid)
          confirmedByLiveDelta = true
          if (sameTargetComposer() && settled.item !== undefined) setItems(current => mergeItems(current, [settled.item!]))
          releaseArkmeComposerDraft(pendingDraft)
        } else {
          // Complete any async role unbind BEFORE mutating merge state or reading the live composer draft,
          // so there is zero await between checking account/newer-draft state and restoring or isolating A.
          if (roleBound && roleAtSendStart !== undefined && definitelyNotWritten && sameTargetAccount()) {
            try {
              await callArkme('self-roles.unbind', { expectedUserId: targetUserId, recordUid, roleId: roleAtSendStart.roleId })
            } catch { roleCleanupFailed = true }
          }
          const canRestoreAfterCleanup = sameTargetAccount() && !durableFileSendUncertain
          const targetDraftHasNewerContent = canRestoreAfterCleanup
            && hasComposerDraftContent(arkmeComposerDraftStore.get(targetDraftKey))
          if (targetDraftHasNewerContent) {
            // The user already started a newer draft B in the composer (including during role unbind):
            // keep A as an isolated failed bubble with its own recoverable snapshot instead of losing A or mixing attachments into B.
            const failedItems = messageMerge.fail(sendingSourceKey, recordUid, errorMessage(caught), false, [])
            confirmedByLiveDelta = failedItems.some(item =>
              matchesConversationSend(localSendIdentity, item)
              && item.status === 1
              && conversationMessageSendFailure(item) === undefined)
            if (confirmedByLiveDelta) {
              if (sameTargetComposer()) setItems(current => mergeItems(current, failedItems))
              releaseArkmeComposerDraft(pendingDraft)
            } else {
              if (sameTargetComposer()) setItems(current => mergeItems(current, failedItems))
              if (caught instanceof ArkmeClientError && caught.body.directMessageAdmission !== undefined) invalidateDirectMessageAdmission()
              storeUncertainSendSnapshot({
                accountKey: targetAccountKey,
                sourceKey: sendingSourceKey,
                draftKey: targetDraftKey,
                recordUid,
                ...(relationUid === undefined ? {} : { relationUid }),
                draft: recoverablePendingDraft,
                inputCapture,
                ...(roleBound && roleAtSendStart !== undefined ? { role: roleAtSendStart } : {}),
                ...(targetSource.kind === 'group_chat' ? {
                  ...(teamIdentityAtSendStart === undefined ? {} : { teamIdentity: teamIdentityAtSendStart }),
                  speakAsPersonal,
                } : {}),
              })
            }
          } else {
            const settled = revokedPersonalExtension
              ? { confirmed: false as const }
              : messageMerge.settleNotWritten(sendingSourceKey, recordUid, relationUid)
            if (settled.confirmed) {
              confirmedByLiveDelta = true
              if (sameTargetComposer() && settled.item !== undefined) setItems(current => mergeItems(current, [settled.item!]))
              releaseArkmeComposerDraft(pendingDraft)
            } else {
              if (revokedPersonalExtension) messageMerge.forget(sendingSourceKey, [recordUid])
              removeUnconfirmedLocalSend(sendingSourceKey, localSendIdentity)
              if (caught instanceof ArkmeClientError && caught.body.directMessageAdmission !== undefined) invalidateDirectMessageAdmission()
              if (canRestoreAfterCleanup) {
                recordInputCaptureOwner.restoreForRetry(targetDraftKey, inputCapture)
                restorePendingDraft()
              } else {
                releaseArkmeComposerDraft(pendingDraft)
              }
            }
          }
        }
      } else if (durableFileSendUncertain) {
        removeUnconfirmedLocalSend(sendingSourceKey, localSendIdentity)
        if (caught instanceof ArkmeClientError && caught.body.directMessageAdmission !== undefined) invalidateDirectMessageAdmission()
        releaseArkmeComposerDraft(pendingDraft)
      } else {
        const failedItems = messageMerge.fail(sendingSourceKey, recordUid, errorMessage(caught), true, [])
        confirmedByLiveDelta = failedItems.some(item =>
          matchesConversationSend(localSendIdentity, item)
          && item.status === 1
          && conversationMessageSendFailure(item) === undefined)
        if (sameTargetComposer()) setItems(current => mergeItems(current, failedItems))
        if (caught instanceof ArkmeClientError && caught.body.directMessageAdmission !== undefined) invalidateDirectMessageAdmission()
        if (confirmedByLiveDelta || !sameTargetAccount()) {
          releaseArkmeComposerDraft(pendingDraft)
        } else {
          // Single-ownership recovery: keep the composer empty while the uncertain bubble owns the frozen snapshot.
          storeUncertainSendSnapshot({
            accountKey: targetAccountKey,
            sourceKey: sendingSourceKey,
            draftKey: targetDraftKey,
            recordUid,
            ...(relationUid === undefined ? {} : { relationUid }),
            draft: pendingDraft,
            inputCapture,
            ...(roleBound && roleAtSendStart !== undefined ? { role: roleAtSendStart } : {}),
            ...(targetSource.kind === 'group_chat' ? {
              ...(teamIdentityAtSendStart === undefined ? {} : { teamIdentity: teamIdentityAtSendStart }),
              speakAsPersonal,
            } : {}),
          })
        }
      }
      if (sameTargetComposer() && !confirmedByLiveDelta) {
        if (roleBound && !definitelyNotWritten && roleAtSendStart !== undefined) setSelectedSelfRole(roleAtSendStart)
        setError(roleCleanupFailed
          ? `角色状态清理未完成，请保持原角色重试：${errorMessage(caught)}`
          : roleBound && !definitelyNotWritten
            ? `${errorMessage(caught)}。发送结果尚未确认，请先检查历史消息；重试时保持原角色。`
            : errorMessage(caught))
      }
    } finally {
      messageMerge.releasePending(sendingSourceKey, recordUid)
    }
  }

  const updateComposerText = (text: string, emojis?: readonly ArkmeComposerEmoji[]) => {
    if (activeRecordReeditComposer === undefined && directAdmission.blocked) return
    if (activeRecordReeditComposer !== undefined) {
      if (activeRecordReeditComposer.busy
        || preparationJobs.current.has(arkmeRecordReeditPreparationKey(activeRecordReeditComposer))) return
      syncComposerUserInput(text.length > 0 || activeRecordReeditComposer.attachments.length > 0)
      setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer)
        ? { ...current, textContent: text, mentions: reconcileArkmeComposerMentions(current.textContent, text, current.mentions ?? [], current.snapshot?.textFormat ?? current.item.textFormat), error: current.snapshot === undefined || current.conflict ? current.error : '' }
        : current)
      return
    }
    const hasUserContent = text.length > 0 || attachments.length > 0
    syncComposerUserInput(hasUserContent)
    arkmeComposerDraftStore.setText(composerDraftKey, text, emojis)
  }

  const sendSuggestedPackSticker = async (suggestion: StickerKeywordSuggestion) => {
    if (
      source === undefined
      || (source.kind !== 'private_chat' && source.kind !== 'group_chat')
      || stickerSuggestSendingRef.current
      || activeSelectMode !== undefined
      || directAdmission.blocked
      || activeRecordReeditComposer !== undefined
      || archiveReadOnly
    ) {
      return
    }
    const expectedScope = captureComposerAsyncScope()
    const targetDraftKey = composerDraftKey
    const sentQuery = targetDraftKey === undefined ? draft : arkmeComposerDraftStore.get(targetDraftKey).text
    const targetSourceRef = source.sourceRef
    const targetRepresentation = selectedTeamIdentity?.selection
    const targetSpeakAsPersonal = speakAsPersonalInDelegatedGroup
    const caption = suggestion.sticker.caption?.trim() ?? ''
    stickerSuggestSendingRef.current = true
    setStickerSuggestSending(true)
    try {
      await callArkme<ArkmeSourceSendResult>('sticker-packs.send', {
        sourceRef: targetSourceRef,
        fileAssetUid: suggestion.sticker.file_asset_uid,
        fileName: `${suggestion.sticker.sticker_id}.webp`,
        mimeType: suggestion.sticker.mime_type || 'image/webp',
        stickerMeta: {
          packId: suggestion.packId,
          ...(suggestion.packVersion ? { packVersion: suggestion.packVersion } : {}),
          stickerId: suggestion.sticker.sticker_id,
          ...(caption === '' ? {} : { caption }),
          isAnimated: suggestion.sticker.is_animated,
        },
        recordUid: crypto.randomUUID(),
        relationUid: crypto.randomUUID(),
        sendAtMillis: Date.now(),
        ...(targetRepresentation === undefined ? {} : { representation: targetRepresentation }),
        ...(targetSpeakAsPersonal ? { speakAsPersonal: true } : {}),
      })
      if (
        targetDraftKey !== undefined
        && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === expectedScope.accountKey
        && arkmeComposerDraftStore.get(targetDraftKey).text === sentQuery
      ) {
        arkmeComposerDraftStore.setText(targetDraftKey, '')
        if (sameComposerAsyncScope(expectedScope)) {
          syncComposerUserInput(false)
        }
      }
      if (sameComposerAsyncScope(expectedScope)) {
        await loadTimeline(undefined, false, 40, 'return-to-latest')
      }
    } catch (caught) {
      if (sameComposerAsyncScope(expectedScope)) {
        setError(caught instanceof Error ? caught.message : tr('表情发送失败'))
      }
    } finally {
      stickerSuggestSendingRef.current = false
      setStickerSuggestSending(false)
    }
  }

  const retryAiPolish = async (item: ArkmeTimelineItem) => {
    const retryRef = item.aiPolish?.retryRef
    if (retryRef === undefined) return
    setItems(current => current.map(value => value.itemUid === item.itemUid
      ? { ...value, aiPolish: { ...value.aiPolish, state: 'polishing' } }
      : value))
    try {
      const result = await callArkme<ArkmeSourceSendResult>('source.ai-polish.retry', { retryRef })
      setItems(current => current.map(value => {
        if (value.itemUid !== item.itemUid || result.aiPolish === undefined) return value
        return {
          ...value,
          ...(result.aiPolish.state === 'polished' && result.aiPolish.polishedText !== undefined
            ? { textContent: result.aiPolish.polishedText }
            : {}),
          aiPolish: result.aiPolish,
        }
      }))
    } catch (caught) {
      setItems(current => current.map(value => value.itemUid === item.itemUid && item.aiPolish !== undefined
        ? { ...value, aiPolish: item.aiPolish }
        : value))
      setError(errorMessage(caught))
    }
  }

  const personalExtensionParents = usePersonalExtensionParents(
    `${authenticatedAccountKey}:${conversationKey}:${sourceProjectionRevision}`,
    activeConversation && source !== undefined && (isArkmeSelfWorkspaceSource(source) || source.kind === 'private_chat' || source.kind === 'group_chat') ? source.sourceRef : undefined, items, source?.sourceKey, source?.kind === 'private_chat' || source?.kind === 'group_chat',
  )
  const detailRawRow = findConversationRecord(items, detailTarget, item => item)
  const detailRow = detailRawRow && source ? recordMutations.project(detailRawRow, source, selfSources) : detailRawRow
  const personalDetail = usePersonalNoteDetail(detailRow,
    activeConversation && drawer === 'detail' && source !== undefined && isArkmeSelfWorkspaceSource(source)
      && detailRow?.callRecord === undefined && detailRow?.forwardRecords === undefined && detailRow?.sharedRecording === undefined,
    conversationKey, sourceProjectionRevision)
  const detailRecord = personalDetail.item
  const detailItem = detailRecord === undefined ? undefined : personalExtensionParents.has(detailRecord.itemUid)
    ? { ...detailRecord, extensionParent: personalExtensionParents.get(detailRecord.itemUid)! } : detailRecord
  const detailTopicPresentation = detailItem === undefined ? undefined
    : arkmeTimelineSelfTopicPresentation(detailItem, source, selfSources)
  const detailTopicPath = detailItem === undefined ? undefined
    : detailTopicPresentation?.displayLabel
      ?? detailItem.selfTopic?.title
      ?? (source?.kind === 'topic' ? source.displayName : undefined)
  const detailConversationBadge = source !== undefined && (source.kind === 'private_chat' || source.kind === 'group_chat')
    ? <ArkmeDetailConversationBadge name={source.displayName} avatar={<ArkmeDirectorySourceAvatar source={source} size={16} />}
      onClick={() => { setDrawer(undefined); setDetailBackStack([]); pendingExtensionParentDetailRef.current = undefined }} />
    : undefined
  const openExtensionParentDetail = (parent: NonNullable<ArkmeTimelineItem['extensionParent']>) => {
    if (source === undefined || detailItem === undefined || matchesConversationRecord(detailItem, parent)) return
    const from: ArkmeDetailBackTarget = {
      source, itemUid: detailItem.itemUid, recordOwnerUserId: detailItem.recordOwnerUserId, sequence: detailItem.sequence, sendAtMillis: detailItem.sendAtMillis,
    }
    if (findConversationRecord(items, parent, item => item)) {
      setDetailBackStack(current => [...current, from])
      setDetailTarget({ itemUid: parent.itemUid, recordOwnerUserId: parent.recordOwnerUserId, sequence: parent.sequence })
      setShowOriginal(sourceIsChat)
      return
    }
    // A topic view can contain an extension whose parent belongs to another
    // topic. The aggregate self feed is the existing cross-topic lookup path.
    const navigate = (targetSource: ArkmeSourceItem) => {
      arkmeUi.showConversationTarget(targetSource, parent.itemUid, parent.sendAtMillis ?? 0,
        conversationTargetIdentity(parent), undefined, false, true)
      const revision = arkmeUi.getSnapshot().conversationTarget?.revision
      if (revision !== undefined) pendingExtensionParentDetailRef.current = { revision, kind: 'push', from }
    }
    if (source.kind !== 'topic' && source.kind !== 'default_category') { navigate(source); return }
    const targetSource = aggregateSource ?? selfSources.find(candidate => candidate.kind === 'send_to_self')
    if (targetSource !== undefined) { navigate(targetSource); return }
    // A topic can be opened before its directory resolves. Ask the existing
    // self-target contract for the aggregate feed rather than searching only
    // inside the topic, where the source note may not exist.
    void callArkme<ArkmeSourceItem>('sources.self-target', {}).then(target => {
      const selected = arkmeUi.getSnapshot().selectedSource
      if (selected === undefined || arkmeSourceIdentityKey(selected) !== arkmeSourceIdentityKey(source)) return
      navigate(target)
    }, caught => {
      setMessageActionStatus(errorMessage(caught) || '暂时无法打开延展源')
    })
  }
  const openTimelineExtensionParent = (parent: NonNullable<ArkmeTimelineItem['extensionParent']>, from?: ArkmeTimelineItem) => {
    if (source === undefined || parent.quoteState === 'unavailable') return
    quoteNavigation.begin(parent, from)
    if (!isArkmeSelfWorkspaceSource(source)) {
      arkmeUi.showConversationTarget(source, parent.itemUid, parent.sendAtMillis ?? 0, conversationTargetIdentity(parent))
      return
    }
    const navigate = (target: ArkmeSourceItem) => arkmeUi.showConversationTarget(target, parent.itemUid,
      parent.sendAtMillis ?? 0, conversationTargetIdentity(parent), undefined, false, true)
    if (findConversationRecord(items, parent, item => item)) {
      navigate(source); return
    }
    const target = aggregateSource ?? selfSources.find(candidate => candidate.kind === 'send_to_self')
    if (target !== undefined) { navigate(target); return }
    void callArkme<ArkmeSourceItem>('sources.self-target', {}).then(target => {
      if (arkmeUi.getSnapshot().selectedSource?.sourceRef === source.sourceRef) navigate(target)
    }, caught => setMessageActionStatus(errorMessage(caught) || '暂时无法打开延展源'))
  }
  const detailSharedRecording = detailItem === undefined
    ? undefined
    : arkmeRelatedRecordingItemFromSharedRecording(detailItem)
  const acceptDetailExtension = useCallback((result: ArkmeSourceMessageExtendResult, submittedParent?: ArkmeTimelineItem) => {
    const targetSource = source
    const targetSourceKey = targetSource === undefined ? '' : arkmeSourceIdentityKey(targetSource)
    const parent = submittedParent ?? findConversationRecord(items, detailTarget, item => item)
    if (targetSource === undefined || parent === undefined || result.parentRecordUid !== parent.itemUid
      || activeSourceKeyRef.current !== targetSourceKey) return
    const projected = detailExtensionTimelineItem(parent, result)
    const applyProjection = (current: ArkmeTimelineItem[]) => mergeItems(current, [projected])
    if (submittedParent === undefined) pendingViewportRestoreRef.current = { sourceKey: targetSourceKey, viewport: undefined }
    setItems(applyProjection)
    const cachedTimeline = conversationCacheRef.current.getTimeline(targetSourceKey)
    const projectedAiPolishSettings = cachedTimeline?.aiPolishSettings ?? aiPolishSettings
    const projectedNextCursor = cachedTimeline?.nextCursor ?? nextCursor
    const projectedNewerCursor = cachedTimeline?.newerCursor ?? newerCursor
    conversationCacheRef.current.storeTimeline(targetSourceKey, {
      items: applyProjection(cachedTimeline?.items ?? items),
      aiPolishNotices: cachedTimeline?.aiPolishNotices ?? aiPolishNotices,
      hasMore: cachedTimeline?.hasMore ?? hasMore,
      ...(projectedAiPolishSettings === undefined ? {} : { aiPolishSettings: projectedAiPolishSettings }),
      ...(projectedNextCursor === undefined ? {} : { nextCursor: projectedNextCursor }),
      ...(projectedNewerCursor === undefined ? {} : { newerCursor: projectedNewerCursor }),
      newerHasMore: cachedTimeline?.newerHasMore ?? newerHasMore,
      latestSequence: Math.max(cachedTimeline?.latestSequence ?? 0, result.sequence ?? 0),
      fetchedAtMillis: cachedTimeline?.fetchedAtMillis ?? Date.now(),
      ...(!sourceIsChat ? { recordRevision: cachedTimeline?.recordRevision ?? sourceProjectionRevision } : {}),
    })
    const latestPreview = extensionConversationPreview(result.extension)
    if (result.sequence !== undefined && isArkmeChatDirectorySource(targetSource)) {
      arkmeChatDirectory.upsert({
        ...targetSource,
        ...(targetSource.privacyLocked === true ? {} : {
          latestPreview,
          latestPreviewState: 'has_preview',
          latestPreviewUnavailable: false,
        }),
        activeAtMillis: result.extension.sendAtMillis,
        latestSequence: result.sequence,
      }, targetSource.sourceKey)
    }
    arkmeUi.chatChanged()
    void loadTimeline(undefined, true).catch(caught => {
      if (activeSourceKeyRef.current === targetSourceKey) setError(errorMessage(caught))
    })
  }, [aiPolishNotices, aiPolishSettings, detailTarget, hasMore, items, loadTimeline, newerCursor, newerHasMore, nextCursor, source, sourceIsChat, sourceProjectionRevision])
  const activateSource = useCallback((nextSource: ArkmeTimelinePage['source']) => {
    if ((nextSource.kind === 'private_chat' || nextSource.kind === 'group_chat') && conversationEntryTracingEnabled()) {
      entryClickRef.current = { key: arkmeSourceIdentityKey(nextSource), at: performance.now() }
    }
    if (conversationWindowRequested()) {
      void navigateConversationWindow(nextSource).then(result => {
        if (result.destination === 'main') setError(`独立窗口打开失败（${result.reason}），已在主窗口打开该会话`)
      }).catch(caught => setError(errorMessage(caught)))
      return
    }

    // The directory owns the middle conversation list. Update it before selecting
    // the source so sources opened outside that list (for example, from World)
    // have an entry to select immediately instead of waiting for its cached refresh.
    // Personal categories and topics belong only to the send-to-self workspace;
    // selecting one must not promote it into the left conversation directory.
    if (isArkmeChatDirectorySource(nextSource)) arkmeChatDirectory.upsert(nextSource)
    arkmeUi.selectSource(nextSource)
    arkmeUi.chatChanged()
  }, [])
  const updateSourceProjection = useCallback((nextSource: ArkmeTimelinePage['source']) => {
    if (isArkmeChatDirectorySource(nextSource)) arkmeChatDirectory.upsert(nextSource)
    arkmeUi.updateSelectedSourceProjection(nextSource)
  }, [])
  const applyGroupMembershipChange = useCallback((targetSource: ArkmeSourceIdentityFacts) => {
    arkmeConversationMembers.clear(authenticatedAccountKey, targetSource)
    arkmeGroupMemberPresence.clear(authenticatedAccountKey, targetSource)
    const selectedSource = arkmeUi.getSnapshot().selectedSource
    if (selectedSource !== undefined
      && arkmeSourceIdentityKey(selectedSource) === arkmeSourceIdentityKey(targetSource)) {
      arkmeUi.chatChanged()
    }
    void arkmeChatDirectory.refreshRoot({ force: true }).catch(() => undefined)
  }, [authenticatedAccountKey])
  const updateSourceMessageDndProjection = useCallback((targetSource: ArkmeSourceIdentityFacts, result: ArkmeGroupNotificationResult) => {
    const sourceIdentity = arkmeSourceIdentityKey(targetSource)
    const selectedSource = arkmeUi.getSnapshot().selectedSource
    const directorySource = arkmeChatDirectory.getSnapshot().sources.find(item => arkmeSourceIdentityKey(item) === sourceIdentity)
    const selected = selectedSource !== undefined && arkmeSourceIdentityKey(selectedSource) === sourceIdentity
      ? selectedSource : undefined
    const currentSource = selected === undefined ? directorySource : retainNewerArkmeChatPolicy(directorySource, selected)
    if (currentSource === undefined) return result.messageDnd
    const projected = retainNewerArkmeChatPolicy(currentSource, {
      ...currentSource,
      ...projectArkmeChatAttentionFromMuted(currentSource.unreadCount, result.messageDnd),
      chatNotificationPolicyUpdatedAtMillis: result.chatNotificationPolicyUpdatedAtMillis,
    })
    updateSourceProjection(projected)
    return projected.isMuted === true
  }, [updateSourceProjection])
  const privateMessageDnd = usePrivateMessageDnd(authenticatedAccountKey, activeConversation ? source : undefined, relatedMenuOpen, updateSourceMessageDndProjection)
  const conversationMemberByRef = useMemo(
    () => new Map(conversationMembers.map(member => [member.memberRef, member])),
    [conversationMembers],
  )
  const selectedMemberTarget = memberProfile ?? memberMenu?.member
  const memberInteraction = useMemberInteraction(authenticatedAccountKey, activeConversation ? source : undefined,
    selectedMemberTarget, selectedMemberTarget ? conversationMemberByRef.get(selectedMemberTarget.memberRef) : undefined)
  const visibleMemberProfile = memberProfile ? memberInteraction.target ?? memberProfile : undefined
  const visibleMemberMenu = memberMenu ? memberInteraction.target ?? memberMenu.member : undefined
  const localReactionActors = useMemo(() => {
    const names = new Map<string, { displayName: string; avatarRef?: string }>()
    for (const item of items) if (item.memberRef && !item.selfRole && item.senderKind !== 'bot') {
      names.set(item.memberRef, { displayName: arkmeTimelineSenderName(item, selfProfile), ...(item.avatarRef ? { avatarRef: item.avatarRef } : {}) })
    }
    for (const member of conversationMembers) if (member.status === 'active' && member.displayName.trim() && member.displayName !== '群成员') {
      names.set(member.memberRef, { displayName: member.displayName, ...(member.avatarRef ? { avatarRef: member.avatarRef } : {}) })
    }
    return names
  }, [items, selfProfile, conversationMembers])
  const resolveReactionActor = useCallback((actor: import('../reaction-contract.js').ReactionActor) => {
    const self = conversationMembers.find(member => member.isSelf)
    const local = actor.userId === authenticatedUserId
      ? { displayName: (source?.kind === 'group_chat' ? self?.memberName : undefined) || selfProfile?.displayName || selfProfile?.nickname || '我', ...(selfProfile?.avatarRef ? { avatarRef: selfProfile.avatarRef } : {}) }
      : source?.kind === 'private_chat' && actor.userId === source.peerUserId
        ? { displayName: source.displayName, ...(source.avatarRef ? { avatarRef: source.avatarRef } : {}) }
        : actor.memberRef ? localReactionActors.get(actor.memberRef) : undefined
    return local ? { ...actor, ...local, presentationPending: false } : undefined
  }, [authenticatedUserId, source, selfProfile, conversationMembers, localReactionActors])
  const composerMentionsEnabled = source?.kind === 'group_chat' || source?.kind === 'private_chat' || isArkmeSelfWorkspaceSource(source)
  const mentionTeams=useGroupTeamMentions(authenticatedAccountKey??'',source?.kind==='group_chat'?source.sourceRef:undefined,mentionTrigger!==undefined)
  const mentionCandidates = useMemo(
    (): ArkmeMentionCandidate[] => {
      if (!composerMentionsEnabled || mentionTrigger === undefined) return []
      if (source?.kind === 'group_chat') {
        return arkmeGroupMentionCandidates(
          mentionTrigger.query,
          mentionBots.group,
          conversationMembers,mentionTeams.items,
        )
      } else if (source?.kind === 'private_chat') {
        return arkmePrivateMentionCandidates(mentionTrigger.query, mentionBots.private)
      }
      return arkmeReservedAsenMentionCandidate(mentionTrigger.query)
    },
    [composerMentionsEnabled, conversationMembers, mentionBots.group, mentionTrigger, mentionBots.private, source?.kind,mentionTeams.items],
  )
  const mentionLoading = sourceIsChat && (mentionBots.loading || (!mentionBots.ready && !mentionBots.error)
    || (source?.kind === 'group_chat' && (mentionTeams.loading || conversationMemberSnapshot.refreshing
      || (!conversationMemberSnapshot.ready && conversationMemberSnapshot.error === undefined))))
  const mentionSession = useMentionSuggestions(JSON.stringify([authenticatedAccountKey, conversationKey, activeRecordReeditComposer?.generation]), mentionTrigger, mentionCandidates, mentionLoading)
  const hashTagCandidates = useMemo(() => {
    if (hashTagTrigger === undefined) return []
    const query = hashTagTrigger.query.toLocaleLowerCase()
    const remote = hashTagRemote.key === hashTagSearchKey ? hashTagRemote.items : []
    return arkmeReconcileHashTagSuggestionSnapshots(remote, hashTagItems)
      .filter(item => arkmeHashTagMatches(item.tagText, hashTagTrigger.query))
      .sort((left, right) => Number(right.tagText.toLocaleLowerCase() === query) - Number(left.tagText.toLocaleLowerCase() === query)
        || right.latestSendAtMillis - left.latestSendAtMillis || left.normalizedTag.localeCompare(right.normalizedTag))
      .slice(0, 100)
  }, [hashTagItems, hashTagRemote, hashTagSearchKey, hashTagTrigger])
  const selfConversationMember = useMemo(
    () => conversationMembers.find(member => member.isSelf),
    [conversationMembers],
  )
  useEffect(() => { setHashTagCandidateIndex(0) }, [hashTagTrigger?.startIndex, hashTagTrigger?.endIndex, hashTagTrigger?.query])
  useLayoutEffect(() => {
    if (hashTagTrigger === undefined || hashTagCandidates.length === 0) return
    hashTagSuggestionListRef.current
      ?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [hashTagCandidateIndex, hashTagCandidates.length, hashTagTrigger?.endIndex, hashTagTrigger?.startIndex])
  useEffect(() => {
    setMentionTrigger(undefined)
    setHashTagTrigger(undefined)
    setHashTagCandidateIndex(0)
    activeHashTagStartRef.current = undefined
    dismissedHashTagStartRef.current = undefined
  }, [conversationKey, source?.kind, activeRecordReeditComposer?.generation])
  const closeMemberMenu = useCallback(() => { setMemberMenu(undefined) }, [])
  const closeBotMenu = useCallback(() => { setBotMenu(undefined) }, [])
  const openBotHover = useCallback((identity: ArkmeBotAvatarIdentity, anchor: HTMLElement, preferredSide?: 'left') => {
    if (source?.kind !== 'group_chat' || !anchor.isConnected || document.querySelector('[aria-modal="true"]')) return
    const rect = anchor.getBoundingClientRect()
    const host = panelRef.current?.getBoundingClientRect()
    const side = preferredSide ?? (host && rect.left > host.left + host.width / 2 ? 'left' : 'right')
    setMemberMenu(undefined)
    setBotMenu(current => current !== undefined && current.hoverAnchor === undefined ? current : {
      identity, hoverAnchor: anchor, hoverSide: side,
      position: { left: side === 'left' ? rect.left - 4 : rect.right + 4, top: rect.top - 4 },
    })
  }, [source?.kind])
  const openBotMenu = useCallback((identity: ArkmeBotAvatarIdentity, anchorRect: DOMRect) => {
    if (source?.kind !== 'group_chat') return
    setMemberMenu(undefined)
    setBotMenu({ identity, position: { left: anchorRect.left, top: anchorRect.bottom } })
  }, [source?.kind])
  const openBotProfile = useCallback((identity: ArkmeBotAvatarIdentity) => {
    setBotMenu(undefined)
    setBotProfile({ identity })
  }, [])
  const openBotRemoval = useCallback((identity: ArkmeBotAvatarIdentity, bot: ArkmeGroupBotItem) => {
    setBotMenu(undefined)
    setBotRemovalTarget({ identity, bot })
  }, [])
  const openBotChat = useCallback((bot: ArkmeBotSummary) => {
    setBotMenu(undefined)
    setBotProfile(undefined)
    void callArkme('conversation.directory.visibility.set', {
      entryKind: 'bot', entryRef: bot.botRef, hidden: false,
    }).then(() => { arkmeUi.openBotConversation(bot) }, caught => {
      setMessageActionStatus(errorMessage(caught) || '暂时无法打开 Bot 对话')
    })
  }, [])
  const openMemberHover = useCallback((member: MemberActionTarget, anchor: HTMLElement, preferredSide?: 'left') => {
    if ((source?.kind !== 'group_chat' && (source?.kind !== 'private_chat' || member.isSelf)) || !anchor.isConnected || document.querySelector('[aria-modal="true"]')) return
    const rect = anchor.getBoundingClientRect()
    const host = panelRef.current?.getBoundingClientRect()
    const side = preferredSide ?? (host && rect.left > host.left + host.width / 2 ? 'left' : 'right')
    // Merely hovering must not close a profile/records panel or steal a pinned right-click menu.
    setBotMenu(undefined)
    setMemberMenu(current => current !== undefined && current.hoverAnchor === undefined ? current : {
      member, hoverAnchor: anchor, hoverSide: side,
      position: { left: side === 'left' ? rect.left - 4 : rect.right + 4, top: rect.top - 4, placement: 'below' },
    })
  }, [source?.kind])
  const openMemberMenu = useCallback((member: MemberActionTarget, anchorRect: DOMRect) => {
    const host = panelRef.current
    if (host === null || source === undefined) return
    setMemberProfile(undefined)
    setBotMenu(undefined)
    setMemberEventProfile(undefined)
    setMemberRecords(undefined)
    setMemberMenu({
      member,
      position: { left: anchorRect.left, top: anchorRect.bottom, placement: 'below' },
    })
  }, [groupSelfRole, source])
  const openMemberProfile = useCallback((member: MemberActionTarget) => {
    setMemberContactError('')
    if (source?.kind !== 'group_chat' && (source?.kind !== 'private_chat' || member.isSelf)) return
    setMemberMenu(undefined)
    setBotMenu(undefined)
    setMemberEventProfile(undefined)
    setMemberRecords(undefined)
    setMemberProfile(member)
  }, [source?.kind])
  const mentionOpensMemberProfile = useCallback((mentionText: string, mentionTarget?: ArkmeTimelineMentionTarget): boolean => (
    source?.kind === 'group_chat'
    && arkmeMemberForMention(mentionText, conversationMembers, mentionTarget) !== undefined
  ), [conversationMembers, source?.kind])
  const openMentionMemberProfile = useCallback((mentionText: string, mentionTarget?: ArkmeTimelineMentionTarget) => {
    if (source?.kind !== 'group_chat') return
    const member = arkmeMemberForMention(mentionText, conversationMembers, mentionTarget)
    if (member === undefined) return
    openMemberProfile(member)
  }, [conversationMembers, openMemberProfile, source?.kind])
  const openMemberRecords = useCallback((member: MemberActionTarget, mode: ArkmeConversationMemberRecordMode) => {
    setMemberMenu(undefined)
    setMemberEventProfile(undefined)
    setMemberProfile(undefined)
    activateContextPanel('records')
    setBotRecords(undefined)
    setMemberRecords({ member, mode })
  }, [])
  const openBotRecords = useCallback((identity: ArkmeBotAvatarIdentity, mode: ArkmeConversationMemberRecordMode) => {
    setBotMenu(undefined)
    setBotProfile(undefined)
    activateContextPanel('records')
    setMemberRecords(undefined)
    setBotRecords({ identity, mode })
  }, [])
  const [editedComposerSelection, setEditedComposerSelection] = useState<{
    scope: ArkmeComposerAsyncScope
    reeditGeneration?: number | undefined
    request: ArkmeComposerSelectionRequest
  }>()
  const beginPasteFocus = useComposerPasteFocus({
    scope: composerAsyncScopeRef.current,
    generation: activeRecordReeditComposer?.generation,
    active: activeConversation,
    editor: textareaRef,
    container: composerRef,
    onReady: request => setEditedComposerSelection({
      scope: composerAsyncScopeRef.current,
      reeditGeneration: activeRecordReeditComposer?.generation,
      request,
    }),
  })
  const focusEditedComposer = useCallback((cursor: number) => {
    if (composerDraftKey === undefined) return
    const reedit = recordReeditComposerRef.current
    const text = reedit?.textContent ?? arkmeComposerDraftStore.get(composerDraftKey).text
    // The editor consumes this once, after its document has committed. A single
    // animation frame can run before a newly initialized editor is ready.
    setEditedComposerSelection({
      scope: composerAsyncScopeRef.current,
      reeditGeneration: reedit?.generation,
      request: { text, start: cursor, end: cursor },
    })
    messagePreparing.input(text)
  }, [composerDraftKey, messagePreparing.input])
  const insertReeditMentionAt = useCallback((identity: Pick<ArkmeComposerMention, 'mentionRef' | 'botRef' | 'teamMentionRef' | 'all'>,
    displayName: string, start: number, end: number) => {
    const target = activeRecordReeditComposer
    if (!target || target.loading || target.busy || !target.snapshot
      || preparationJobs.current.has(arkmeRecordReeditPreparationKey(target))) return
    const inserted = insertArkmeComposerMentionToken({ text: target.textContent, mentions: target.mentions ?? [], emojis: [] }, identity, displayName, start, end, target.snapshot.textFormat ?? target.item.textFormat)
    if (!inserted) return
    setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
      ? { ...current, textContent: inserted.text, mentions: inserted.mentions, error: '' } : current)
    setMentionTrigger(undefined)
    setMemberMenu(undefined)
    focusEditedComposer(inserted.caretIndex)
  }, [activeRecordReeditComposer, setRecordReeditComposer, focusEditedComposer])
  const insertMemberMentionAt = useCallback((
    member: MemberActionTarget,
    selectionStart: number,
    selectionEnd = selectionStart,
  ) => {
    if (composerDraftKey === undefined
      || member.isSelf
      || member.mentionRef === undefined
      || member.mentionDisplayName === undefined
      || !composerMentionsEnabled) return
    if (activeRecordReeditComposer !== undefined) {
      insertReeditMentionAt({ mentionRef: member.mentionRef }, member.mentionDisplayName, selectionStart, selectionEnd)
      return
    }
    syncComposerUserInput(true)
    const cursor = arkmeComposerDraftStore.insertMention(
      composerDraftKey,
      member.mentionRef,
      member.mentionDisplayName,
      selectionStart,
      selectionEnd,
    )
    setMemberMenu(undefined)
    setMentionTrigger(undefined)
    if (cursor === undefined) return
    focusEditedComposer(cursor)
  }, [activeRecordReeditComposer, insertReeditMentionAt, composerDraftKey, composerMentionsEnabled, focusEditedComposer, syncComposerUserInput])

  const insertEmoji = useCallback((emoji: ArkmeEmoji) => {
    if (composerDraftKey === undefined || busy) return
    syncComposerUserInput(true)
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? draft.length
    const end = textarea?.selectionEnd ?? start
    const caretIndex = arkmeComposerDraftStore.insertEmoji(composerDraftKey, emoji, start, end)
    if (caretIndex === undefined) return
    focusEditedComposer(caretIndex)
  }, [busy, composerDraftKey, draft, focusEditedComposer, syncComposerUserInput])
  const insertMemberMention = useCallback((member: MemberActionTarget) => {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? draft.length
    const end = textarea?.selectionEnd ?? start
    insertMemberMentionAt(member, start, end)
  }, [draft.length, insertMemberMentionAt])
  const insertBotMention = useCallback((botRef: string, displayName: string) => {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? draft.length
    const end = textarea?.selectionEnd ?? start
    if (activeRecordReeditComposer !== undefined) {
      insertReeditMentionAt({ botRef }, displayName, start, end)
      setBotMenu(undefined)
      return
    }
    if (composerDraftKey === undefined || !composerMentionsEnabled) return
    syncComposerUserInput(true)
    const cursor = arkmeComposerDraftStore.insertBotMention(composerDraftKey, botRef, displayName, start, end)
    setBotMenu(undefined)
    if (cursor !== undefined) focusEditedComposer(cursor)
  }, [activeRecordReeditComposer, composerDraftKey, composerMentionsEnabled, draft.length,
    focusEditedComposer, insertReeditMentionAt, syncComposerUserInput])
  const fillThoughtSuggestion = useCallback((text: string, mentionAsen?: boolean) => {
    if (!composerDraftKey || directAdmission.blocked || activeRecordReeditComposer || archiveReadOnly) return
    const current = arkmeComposerDraftStore.get(composerDraftKey).text
    syncComposerUserInput(true)
    let cursor: number | undefined
    if (mentionAsen) cursor = arkmeComposerDraftStore.insertBotMention(composerDraftKey, 'asen', '阿森', current.length, current.length)
    else {
      const next = current.trim() ? `${current}\n${text}` : text
      arkmeComposerDraftStore.setText(composerDraftKey, next)
      cursor = next.length
    }
    setDrawer(undefined); setDetailBackStack([]); pendingExtensionParentDetailRef.current = undefined
    if (cursor !== undefined) focusEditedComposer(cursor)
  }, [composerDraftKey, directAdmission.blocked, activeRecordReeditComposer, archiveReadOnly, syncComposerUserInput, focusEditedComposer])
  const insertMentionCandidate = useCallback((member: ArkmeMentionCandidate) => {
    if (mentionTrigger === undefined) return
    if (activeRecordReeditComposer !== undefined && member.kind !== 'member') {
      if (member.kind === 'all') insertReeditMentionAt({ all: true }, '所有人', mentionTrigger.startIndex, mentionTrigger.endIndex)
      else if(member.kind==='team')insertReeditMentionAt({teamMentionRef:member.teamMentionRef},member.displayName,mentionTrigger.startIndex,mentionTrigger.endIndex)
      else if (member.kind === 'bot') insertReeditMentionAt({ botRef: member.botRef }, member.displayName, mentionTrigger.startIndex, mentionTrigger.endIndex)
      return
    }
    if (member.kind === 'all') {
      if (composerDraftKey === undefined || !composerMentionsEnabled) return
      syncComposerUserInput(true)
      const cursor = arkmeComposerDraftStore.insertAllMention(
        composerDraftKey,
        mentionTrigger.startIndex,
        mentionTrigger.endIndex,
      )
      setMentionTrigger(undefined)
      if (cursor === undefined) return
      focusEditedComposer(cursor)
      return
    }
    if (member.kind === 'bot') {
      if (composerDraftKey === undefined || !composerMentionsEnabled) return
      syncComposerUserInput(true)
      const cursor = arkmeComposerDraftStore.insertBotMention(
        composerDraftKey,
        member.botRef,
        member.displayName,
        mentionTrigger.startIndex,
        mentionTrigger.endIndex,
      )
      setMentionTrigger(undefined)
      if (cursor === undefined) return
      focusEditedComposer(cursor)
      return
    }
    if(member.kind==='team') {
      if(composerDraftKey===undefined||!composerMentionsEnabled)return
      syncComposerUserInput(true)
      const cursor=arkmeComposerDraftStore.insertTeamMention(composerDraftKey,member.teamMentionRef,member.displayName,mentionTrigger.startIndex,mentionTrigger.endIndex)
      setMentionTrigger(undefined);if(cursor!==undefined)focusEditedComposer(cursor);return
    }
    insertMemberMentionAt(member, mentionTrigger.startIndex, mentionTrigger.endIndex)
  }, [activeRecordReeditComposer, insertReeditMentionAt, composerDraftKey, composerMentionsEnabled, focusEditedComposer, insertMemberMentionAt, mentionTrigger, syncComposerUserInput])
  const insertHashTagCandidate = useCallback((item: ArkmeRecordTagItem) => {
    if (activeRecordReeditComposer !== undefined || hashTagTrigger === undefined || composerDraftKey === undefined) return
    syncComposerUserInput(true)
    const cursor = arkmeComposerDraftStore.insertHashTag(
      composerDraftKey,
      item.tagText,
      hashTagTrigger.startIndex,
      hashTagTrigger.endIndex,
    )
    setHashTagTrigger(undefined)
    activeHashTagStartRef.current = undefined
    dismissedHashTagStartRef.current = undefined
    if (cursor === undefined) return
    focusEditedComposer(cursor)
  }, [activeRecordReeditComposer, composerDraftKey, focusEditedComposer, hashTagTrigger, syncComposerUserInput])
  const updateComposerRichTrigger = useCallback((text: string, selectionStart: number, selectionEnd: number) => {
    if (activeRecordReeditComposer !== undefined) {
      setHashTagTrigger(undefined)
      activeHashTagStartRef.current = undefined
      dismissedHashTagStartRef.current = undefined
      const trigger = composerMentionsEnabled ? arkmeComposerMentionTrigger(text, selectionStart, selectionEnd) : undefined
      const textFormat = activeRecordReeditComposer.snapshot?.textFormat ?? activeRecordReeditComposer.item.textFormat
      setMentionTrigger(trigger && textFormat === 'markdown'
        && !arkmeMarkdownTextRanges(text).some(range => trigger.startIndex >= range.start && trigger.endIndex <= range.end) ? undefined : trigger)
      return
    }
    const nextHashTagTrigger = arkmeHashTagTrigger(text, selectionStart, selectionEnd)
    if (nextHashTagTrigger === undefined) {
      activeHashTagStartRef.current = undefined
      dismissedHashTagStartRef.current = undefined
    }
    if (nextHashTagTrigger !== undefined && dismissedHashTagStartRef.current === nextHashTagTrigger.startIndex) {
      setHashTagTrigger(undefined)
      return
    }
    if (nextHashTagTrigger !== undefined && activeHashTagStartRef.current !== nextHashTagTrigger.startIndex) {
      activeHashTagStartRef.current = nextHashTagTrigger.startIndex
      setHashTagRefreshRevision(value => value + 1)
    }
    setHashTagTrigger(nextHashTagTrigger)
    if (nextHashTagTrigger !== undefined) {
      setMentionTrigger(undefined)
      return
    }
    if (!composerMentionsEnabled) {
      setMentionTrigger(undefined)
      return
    }
    setMentionTrigger(arkmeComposerMentionTrigger(text, selectionStart, selectionEnd))
  }, [activeRecordReeditComposer, composerMentionsEnabled])
  const resolveSendToSelfSource = useCallback(async (signal: AbortSignal): Promise<ArkmeSourceItem> => {
    if (aggregateSource !== undefined) return aggregateSource
    if (authenticatedUserId === undefined) {
      throw new Error('发给自己暂不可用，请稍后重试')
    }
    const page = await callArkme<ArkmeSourceList>('sources.list', {
      directory: 'send_to_self',
      limit: 100,
    }, signal)
    if (signal.aborted) throw new Error('发给自己已取消')
    const sendToSelfSource = arkmeSendToSelfRootSource(page.items)
    if (sendToSelfSource === undefined) {
      throw new Error('发给自己暂不可用，请稍后重试')
    }
    const defaultCategorySource = page.items.find(item => item.kind === 'default_category')
    if (defaultCategorySource !== undefined) {
      setSelfSourcesResolution({
        userId: authenticatedUserId,
        resolution: {
          status: 'ready',
          aggregateSource: sendToSelfSource,
          defaultCategorySource,
          sources: page.items,
          loading: false,
        },
      })
    }
    return sendToSelfSource
  }, [aggregateSource, authenticatedUserId])
  const openWorldForMember = useCallback((member: MemberActionTarget) => {
    if (!source || member.isSelf || !authenticatedAccountKey) return
    memberWorldAbortRef.current?.abort()
    const controller = new AbortController()
    memberWorldAbortRef.current = controller
    setMemberMenu(undefined)
    setError(''); setMessageActionStatus(tr('正在打开TA的世界…'))
    void callArkme<{ userId: number }>('chat.member.world-target', { sourceRef: source.sourceRef, memberRef: member.memberRef }, controller.signal)
      .then(result => {
        if (controller.signal.aborted || arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== authenticatedAccountKey) return
        if (typeof result.userId !== 'number' || !Number.isSafeInteger(result.userId) || result.userId <= 0) throw new Error(tr('当前世界接口暂不支持此用户标识'))
        arkmeUi.showUserWorld({ userId: result.userId, displayName: member.displayName, ...(member.avatarRef ? { avatarRef: member.avatarRef } : {}) })
      })
      .catch(caught => { if (!controller.signal.aborted) setError(errorMessage(caught) || '暂时无法打开TA的世界') })
      .finally(() => { if (memberWorldAbortRef.current === controller) { memberWorldAbortRef.current = undefined; setMessageActionStatus(old => old === tr('正在打开TA的世界…') ? '' : old) } })
  }, [authenticatedAccountKey, source])
  const openPrivateChatForMember = useCallback((member: MemberActionTarget) => {
    if (source === undefined || privateChatBusy || privateChatAbortRef.current !== undefined) return
    setMemberContactError(''); setMessageActionStatus(tr('正在打开私聊…'))
    setPrivateChatBusy(true)
    setMemberMenu(undefined)
    setError('')
    if (arkmeMemberConversationAction(member) === 'send_to_self') {
      const controller = new AbortController()
      privateChatAbortRef.current = controller
      void resolveSendToSelfSource(controller.signal)
        .then(result => {
          if (controller.signal.aborted) return
          setMemberProfile(undefined)
          setMemberRecords(undefined)
          activateSource(result)
        })
        .catch(caught => { if (!controller.signal.aborted) { setMemberContactError(errorMessage(caught)); setError(errorMessage(caught)) } })
        .finally(() => {
          if (privateChatAbortRef.current !== controller) return
          privateChatAbortRef.current = undefined
          setPrivateChatBusy(false); setMessageActionStatus(old => old === tr('正在打开私聊…') ? '' : old)
        })
      return
    }
    const controller = new AbortController()
    privateChatAbortRef.current = controller
    void callArkme<ArkmeOpenPrivateChatResult>('chat.member.private.open', {
      sourceRef: source.sourceRef,
      memberRef: member.memberRef,
    }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setMemberProfile(undefined)
        setMemberRecords(undefined)
        activateSource(result.source)
      })
      .catch(caught => { if (!controller.signal.aborted) { setMemberContactError(errorMessage(caught)); setError(errorMessage(caught)) } })
      .finally(() => {
        if (privateChatAbortRef.current !== controller) return
        privateChatAbortRef.current = undefined
        setPrivateChatBusy(false); setMessageActionStatus(old => old === tr('正在打开私聊…') ? '' : old)
      })
  }, [activateSource, privateChatBusy, resolveSendToSelfSource, source])
  useEffect(() => {
    if (memberMenu === undefined) return
    const close = () => { setMemberMenu(undefined) }
    const body = bodyRef.current
    body?.addEventListener('scroll', close, { passive: true })
    window.addEventListener('resize', close)
    return () => {
      body?.removeEventListener('scroll', close)
      window.removeEventListener('resize', close)
    }
  }, [memberMenu])
  const activateSelfSource = useCallback((nextSource: ArkmeTimelinePage['source']) => {
    activateSource(nextSource)
  }, [activateSource])
  const activateSendToSelf = useCallback(() => {
    arkmeUi.focusSendToSelf()
    arkmeUi.chatChanged()
  }, [])
  const acceptSelfSourcesResolution = useCallback((
    userId: number,
    resolution: ArkmeSelfSourcesResolution,
  ) => {
    setSelfSourcesResolution({ userId, resolution })
  }, [])
  const invalidateTopicSelection = useCallback(() => {
    arkmeUi.focusSendToSelf()
  }, [])

  const loadMomentRelated = async (moment: ArkmeInterwovenMention) => {
    if (source === undefined || source.kind !== 'private_chat') return
    momentRelatedRequestRef.current?.abort()
    const controller = new AbortController()
    const generation = ++momentRelatedGenerationRef.current
    momentRelatedRequestRef.current = controller
    setMomentRelatedState({ kind: 'loading' })
    try {
      const list = await loadRelatedQuickNotes('source.related-quick-notes.from-moment', {
        sourceRef: source.sourceRef,
        momentRef: moment.momentRef,
      }, controller.signal)
      if (controller.signal.aborted || momentRelatedRequestRef.current !== controller
        || generation !== momentRelatedGenerationRef.current) return
      setMomentRelatedState(list.items.length === 0 ? { kind: 'empty' } : { kind: 'success', list })
    } catch (caught) {
      if (controller.signal.aborted || momentRelatedRequestRef.current !== controller
        || generation !== momentRelatedGenerationRef.current) return
      setMomentRelatedState({ kind: 'error', message: errorMessage(caught) })
    } finally {
      if (momentRelatedRequestRef.current === controller) momentRelatedRequestRef.current = undefined
    }
  }

  const loadMomentRelatedDetail = async (relatedItem: ArkmeRelatedQuickNoteItem) => {
    if (source === undefined || source.kind !== 'private_chat') return
    momentRelatedDetailRequestRef.current?.abort()
    const controller = new AbortController()
    momentRelatedDetailRequestRef.current = controller
    setMomentRelatedView('related-detail')
    setMomentRelatedDetailState({ kind: 'loading' })
    try {
      const detail = await callArkme<ArkmeRelatedQuickNoteDetail>('source.related-quick-note.detail', {
        sourceRef: source.sourceRef,
        relatedRef: relatedItem.relatedRef,
      }, controller.signal)
      if (controller.signal.aborted || momentRelatedDetailRequestRef.current !== controller) return
      setMomentRelatedDetailState({ kind: 'success', item: relatedItem, detail })
    } catch (caught) {
      if (controller.signal.aborted || momentRelatedDetailRequestRef.current !== controller) return
      if (relatedQuickNoteReferenceExpired(caught)) {
        setMomentRelatedDetailState({ kind: 'idle' })
        setMomentRelatedView('related-list')
        if (selectedMoment !== undefined) await loadMomentRelated(selectedMoment)
        return
      }
      setMomentRelatedDetailState({ kind: 'error', item: relatedItem, message: errorMessage(caught) })
    } finally {
      if (momentRelatedDetailRequestRef.current === controller) momentRelatedDetailRequestRef.current = undefined
    }
  }

  const loadMomentDetail = async (moment: ArkmeInterwovenMention, force = false) => {
    if (source === undefined || source.kind !== 'private_chat') return
    if (!force && detailRequestMomentRef.current === moment.momentId) return
    detailRequestRef.current?.abort()
    momentRelatedGenerationRef.current += 1
    momentRelatedRequestRef.current?.abort()
    momentRelatedRequestRef.current = undefined
    momentRelatedDetailRequestRef.current?.abort()
    momentRelatedDetailRequestRef.current = undefined
    const controller = new AbortController()
    detailRequestRef.current = controller
    detailRequestMomentRef.current = moment.momentId
    setSelectedMoment(moment)
    setDetailState({ kind: 'loading' })
    setMomentRelatedView('source-detail')
    setMomentRelatedState({ kind: 'idle' })
    setMomentRelatedDetailState({ kind: 'idle' })
    try {
      const detail = await callArkme<ArkmeInterwovenDetail>('source.interwoven-detail', {
        sourceRef: source.sourceRef,
        momentRef: moment.momentRef,
      }, controller.signal)
      if (detailRequestRef.current !== controller) return
      setDetailState({ kind: 'success', detail })
      void loadMomentRelated(moment)
    } catch (caught) {
      if (detailRequestRef.current !== controller) return
      setDetailState({ kind: 'error', message: errorMessage(caught) })
    } finally {
      if (detailRequestRef.current === controller) {
        detailRequestRef.current = undefined
        detailRequestMomentRef.current = ''
      }
    }
  }

  const openMomentDetail = (moment: ArkmeInterwovenMention) => {
    if (selectedMoment?.momentId === moment.momentId
      && detailState !== undefined && detailState.kind !== 'error') return
    activateContextPanel('moment')
    void loadMomentDetail(moment)
  }

  const closeMomentDetail = () => {
    detailRequestRef.current?.abort()
    detailRequestRef.current = undefined
    detailRequestMomentRef.current = ''
    momentRelatedGenerationRef.current += 1
    momentRelatedRequestRef.current?.abort()
    momentRelatedRequestRef.current = undefined
    momentRelatedDetailRequestRef.current?.abort()
    momentRelatedDetailRequestRef.current = undefined
    setSelectedMoment(undefined)
    setDetailState(undefined)
    setMomentRelatedView('source-detail')
    setMomentRelatedState({ kind: 'idle' })
    setMomentRelatedDetailState({ kind: 'idle' })
  }

  const backMomentRelated = () => {
    if (momentRelatedView === 'related-detail') {
      momentRelatedDetailRequestRef.current?.abort()
      momentRelatedDetailRequestRef.current = undefined
    }
    setMomentRelatedView(relatedDrawerBackTarget(momentRelatedView))
  }

  useEffect(() => {
    if (!activeConversation || !source || !recordMutations.needsReconcile(source)) return
    let disposed = false, timer: ReturnType<typeof setTimeout> | undefined, pass = 0
    const delays = [0, 1_000, 3_000, 7_000, 15_000]
    const refresh = async () => {
      if (disposed || !recordMutations.needsReconcile(source)) return
      try { await loadTimeline(undefined, true, 40, 'refresh') } catch { /* The in-conversation receipt remains available. */ }
      if (!disposed && ++pass < delays.length) timer = setTimeout(() => { void refresh() }, delays[pass])
    }
    timer = setTimeout(() => { void refresh() }, 0)
    return () => { disposed = true; if (timer !== undefined) clearTimeout(timer) }
  }, [activeConversation, source?.sourceRef, recordMutations, recordMutationSnapshot.receipts, loadTimeline])

  const refreshCurrentWindow = useCallback(() => loadTimeline(undefined, true, 40, 'refresh'), [loadTimeline])
  const reeditSubmissions = useRecordReeditSubmissions(
    source?.sourceRef, authenticatedAccountKey, activeConversation,
    timelineStateKey === conversationKey ? items : [], refreshCurrentWindow, conversationKey,
  )
  const extensionSendTasks = useDetailExtensionSends(authenticatedAccountKey, conversationKey)
  const acceptedExtensionSends = useRef(new Set<string>())
  const shownPendingExtensionSends = useRef(new Set<string>())
  useLayoutEffect(() => {
    const pending = extensionSendTasks.filter(task => task.state === 'sending' && !shownPendingExtensionSends.current.has(`${task.accountKey}:${task.recordUid}`))
    if (pending.length === 0) return
    for (const task of pending) shownPendingExtensionSends.current.add(`${task.accountKey}:${task.recordUid}`)
    pendingViewportRestoreRef.current = { sourceKey: conversationKey, viewport: undefined }
  }, [conversationKey, extensionSendTasks])
  useEffect(() => {
    for (const task of extensionSendTasks) {
      if (task.state === 'sent' && items.some(item => item.itemUid === (task.result?.recordUid ?? task.recordUid) && item.awaitingTimelineProjection !== true)) {
        detailExtensionSends.acknowledge(task)
        continue
      }
      const key = `${task.accountKey}:${task.recordUid}`
      if (task.result && !acceptedExtensionSends.current.has(key)) {
        acceptedExtensionSends.current.add(key)
        acceptDetailExtension(task.result, task.parent)
      }
    }
  }, [extensionSendTasks, acceptDetailExtension, items])
  const seenTextReceipts = useRef<{ scope: string | undefined; ids: ReadonlySet<string> }>({ scope: undefined, ids: new Set() })
  useLayoutEffect(() => {
    const receipts = new Set(fileTasks.tasks.filter(task => !task.fileRefs.length).map(task => task.result?.itemUid ?? task.recordUid))
    const seen = seenTextReceipts.current.scope === fileAdmissionScope ? seenTextReceipts.current.ids : []
    const next = new Set([...seen].filter(uid => receipts.has(uid)))
    const hasSend = conversationSendIndex(items.filter(item => item.status !== 0))
    for (const task of fileTasks.tasks) {
      const uid = task.result?.itemUid ?? task.recordUid
      if (!task.fileRefs.length && hasSend(uid, task.relationUid)) next.add(uid)
    }
    seenTextReceipts.current = { scope: fileAdmissionScope, ids: next }
    if (liveTextSends.size) {
      const pending = new Set(visibleFileAdmissions.map(entry => entry.task.recordUid))
      for (const item of items) if (item.status === 0) pending.add(item.itemUid)
      for (const task of fileTasks.tasks) {
        if (!task.result?.contentSuperseded && !next.has(task.result?.itemUid ?? task.recordUid)) pending.add(task.recordUid)
      }
      for (const uid of liveTextSends.keys()) if (hideSyncWindow || !pending.has(uid) || next.has(uid)) liveTextSends.delete(uid)
    }
  }, [fileAdmissionScope, fileTasks.tasks, items, hideSyncWindow, liveTextSends, visibleFileAdmissions])

  const sendPlaceholdersRef = useRef(new Map<string, 'admission' | 'confirmed' | 'attachment-recovery'>())
  const { canonicalDisplayItems, sendPlaceholders } = useMemo(() => {
    const remoteIds = new Set(items.map(item => item.itemUid))
    const hasSend = conversationSendIndex(items)
    const remoteItems = items.map(item => bindSentFileTaskLocals(item, fileTasks.tasks))
    const extensionItems = publicTimelineExtensionSends(extensionSendTasks).filter(task => !remoteIds.has(task.result?.recordUid ?? task.recordUid)).map(detailExtensionSendTimelineItem)
    const sendPlaceholders = new Map<string, 'admission' | 'confirmed' | 'attachment-recovery'>()
    const taskItems = visibleFileTasks.flatMap(task => {
      const uid = task.result?.itemUid ?? task.recordUid
      if (hasSend(uid, task.relationUid)) return []
      if (task.result?.contentSuperseded) return []
      const live = liveTextSends.get(task.recordUid)
      if (task.taskRef.startsWith('local-admission.')) {
        if (live) return [live]
        sendPlaceholders.set(uid, 'admission')
        return [fileTaskTimelineItem(task)]
      }
      if (task.state !== 'sent') return [live ?? fileTaskTimelineItem(task)]
      if (task.fileRefs.length) {
        return !isArkmeSelfWorkspaceSource(source) || fileTasks.activeTaskKeys.has(task.taskRef) ? [fileTaskTimelineItem(task)] : []
      }
      if (timelineMode === 'around' || !fileTasks.activeTaskKeys.has(task.taskRef)
        || (seenTextReceipts.current.scope === fileAdmissionScope && seenTextReceipts.current.ids.has(uid))) return []
      sendPlaceholders.set(uid, 'confirmed')
      const receipt = task.result
      if (!live) return []
      const { auditStatus: _liveAuditStatus, ...liveBase } = live
      return [{ ...liveBase, itemUid: uid, status: receipt?.status ?? 1,
        ...(receipt?.sendAtMillis === undefined ? {} : { sendAtMillis: receipt.sendAtMillis }),
        ...(receipt?.auditStatus === undefined ? {} : { auditStatus: receipt.auditStatus }),
        ...(receipt?.sequence === undefined ? {} : { sequence: receipt.sequence }) }]
    })
    const displayItems = [...remoteItems, ...extensionItems, ...taskItems].sort(compareTimelineMessages)
    const visible = hideSyncWindow ? [] : syncChanges?.size
      ? displayItems.flatMap(item => {
        const committed = projectCommittedChatMessage(item, syncChanges)
        if (!committed) return []
        // Sync projections are wire items and do not carry local photo presentation.
        return [committed === item ? item : bindSentFileTaskLocals(committed, fileTasks.tasks)]
      }) : displayItems
    const projectedBase = source ? recordMutations.projectWindow(visible, source, selfSources) : visible
    const archivedUids = source !== undefined && isArkmeSelfWorkspaceSource(source) && authenticatedAccountKey !== undefined
      ? recordArchiveStore.archivedUids(authenticatedAccountKey)
      : undefined
    const visibleBase = archivedUids !== undefined && archivedUids.size > 0
      ? projectedBase.filter(item => !archivedUids.has(item.itemUid))
      : projectedBase
    const hasProjectedSend = conversationSendIndex(visibleBase)
    const supersededRecoveryItems: ArkmeTimelineItem[] = hideSyncWindow ? [] : visibleFileTasks.flatMap(task => {
      if (!task.result?.contentSuperseded || task.state === 'sent'
        || task.fileRefs.length === 0 || task.delivery !== 'progressive'
        || !fileTaskShowsInlineStatus(task, undefined)) return []
      const uid = task.result.itemUid ?? task.recordUid
      if (hasProjectedSend(uid, task.relationUid)) return []
      sendPlaceholders.set(uid, 'attachment-recovery')
      return [{
        itemUid: uid,
        ...(task.relationUid ? { timelineOrderTie: task.relationUid } : {}),
        title: '',
        textContent: '',
        textFormat: 'plain',
        sendAtMillis: task.result.sendAtMillis ?? task.content.sendAtMillis ?? task.createdAtMillis,
        senderName: '我',
        isMe: true,
        status: task.result.status,
        displayKind: 0,
      }]
    })
    const previousPlaceholders = sendPlaceholdersRef.current
    const stablePlaceholders = previousPlaceholders.size === sendPlaceholders.size
      && [...sendPlaceholders.entries()].every(([key, value]) => previousPlaceholders.get(key) === value)
      ? previousPlaceholders : (sendPlaceholdersRef.current = sendPlaceholders)
    const canonicalDisplayItems = supersededRecoveryItems.length
      ? [...visibleBase, ...supersededRecoveryItems].sort(compareTimelineMessages)
      : visibleBase.sort(compareTimelineMessages)
    return { canonicalDisplayItems, sendPlaceholders: stablePlaceholders }
  }, [items, hideSyncWindow, syncChanges, visibleFileTasks, fileTasks.tasks, fileTasks.activeTaskKeys, fileAdmissionScope, liveTextSends, timelineMode, recordMutations, recordMutationSnapshot, source, selfSources, extensionSendTasks, authenticatedAccountKey, recordArchiveRevision])
  const reeditItemsRef = useRef(new Set<ArkmeTimelineItem>())
  const { displayItems, reeditItems } = useMemo(() => {
    const nextReeditItems = new Set<ArkmeTimelineItem>()
    // Apply local edits last so same-version sync bodies cannot overwrite the preview.
    const projected = canonicalDisplayItems.map(item => {
      if (sendPlaceholders.get(item.itemUid) === 'attachment-recovery') return item
      const edited = projectRecordReedit(item, reeditSubmissions.jobs)
      if (edited !== item) nextReeditItems.add(edited)
      return edited
    })
    const previousReedits = reeditItemsRef.current
    const stableReedits = previousReedits.size === nextReeditItems.size
      && [...nextReeditItems].every(item => previousReedits.has(item))
      ? previousReedits : (reeditItemsRef.current = nextReeditItems)
    return { displayItems: projected, reeditItems: stableReedits }
  }, [canonicalDisplayItems, reeditSubmissions.jobs, sendPlaceholders])
  const waitingDeliveryKey = useMemo(() => {
    const waiting = new Set([...sendPlaceholders].filter(([, kind]) => kind === 'confirmed').map(([uid]) => uid))
    if (sourceIsChat && unifiedWindow && timelineMode !== 'around' && !hideSyncWindow) {
      const sequence = unifiedTimelineMessageSequence(unifiedWindow)
      for (const task of fileTasks.tasks) {
        // A restored receipt newer than the current window can still need catch-up.
        if (task.state !== 'sent' || !task.result?.sequence || task.result.sequence <= sequence) continue
        waiting.add(task.result.itemUid)
      }
    }
    return [...waiting].sort().join(',')
  }, [sendPlaceholders, sourceIsChat, timelineMode, unifiedWindow, hideSyncWindow, fileTasks.tasks])
  useEffect(() => {
    if (!waitingDeliveryKey || !activeConversation || typeof document === 'undefined') return
    const delays = [1500, 3500, 7000]
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const delay = delays.shift()
      if (delay === undefined || document.visibilityState === 'hidden') return
      timer = setTimeout(() => {
        if (document.visibilityState === 'hidden') return
        timelineRefreshScheduler.request(0)
        schedule()
      }, delay)
    }
    schedule()
    return () => clearTimeout(timer)
  }, [activeConversation, fileAdmissionScope, timelineRefreshScheduler, waitingDeliveryKey])

  useEffect(() => {
    for (const job of reeditSubmissions.jobs) {
      if (job.state === 'pending' || job.state === 'committing') pendingReeditHighlights.current.add(job.submissionId)
    }
    const committed = reeditSubmissions.jobs.filter(job => job.state === 'committed'
      && pendingReeditHighlights.current.has(job.submissionId) && !seenReeditCommits.current.has(job.submissionId))
    if (committed.length === 0) return
    for (const job of committed) seenReeditCommits.current.add(job.submissionId)
    const latest = committed[committed.length - 1]!
    if (recordReeditHighlightTimerRef.current !== undefined) window.clearTimeout(recordReeditHighlightTimerRef.current)
    setHighlightedTargetUid('')
    setRecordReeditHighlightUid(latest.itemUid)
    recordReeditHighlightTimerRef.current = window.setTimeout(() => {
      recordReeditHighlightTimerRef.current = undefined
      setRecordReeditHighlightUid('')
    }, ARKME_RECORD_REEDIT_HIGHLIGHT_MILLIS)
  }, [reeditSubmissions.jobs])
  const offlineMessageLinks = useOfflineContextMessageLinks(sourceIsChat ? source : undefined, displayItems,
    unifiedWindow?.events.filter(event => event.kind === 'offline-context').map(event => `${event.entryRef}:${event.revision}`).join('|') ?? '')
  const visibleConversationJoinEvents = useMemo(
    () => source?.kind === 'group_chat'
      ? arkmeConversationJoinEventsInLoadedWindow(conversationJoinEvents, displayItems, hasMore)
      : [],
    [conversationJoinEvents, displayItems, hasMore, source?.kind],
  )
  const memberEventScope = `${authenticatedAccountKey ?? ''}:${conversationKey}:${timelineMode}:${memberEventWindowRevision}`
  useEffect(() => { setMemberEventProfile(undefined) }, [activeConversation, authenticated, groupSelfRole, memberEventScope])
  const memberEventTimeline = useMemberEventTimeline({
    enabled: false,
    restoreCached: false,
    accessRevoked: source?.kind === 'group_chat' && groupSelfRole !== 'unknown' && groupSelfRole !== 'owner',
    accountKey:authenticatedAccountKey, sourceKey:conversationKey, sourceRef:source?.sourceRef ?? '',
    mode:timelineMode, windowRevision:memberEventWindowRevision,
    ready:timelineStateKey === conversationKey && timelineLoadingKey !== conversationKey,
    windowReady: timelineStateKey === conversationKey && (timelineLoadingKey !== conversationKey
      || (cacheAccountKeyRef.current === authenticatedAccountKey && conversationCacheRef.current.getTimeline(conversationKey) !== undefined)),
    items, hasMoreMessages:hasMore,
    paginationKey:JSON.stringify([nextCursor,newerCursor,hasMore,newerHasMore]),
    bodyRef,
    beforeChange:() => {
      const body=bodyRef.current
      if (body !== null && pendingViewportRestoreRef.current === undefined) {
        pendingViewportRestoreRef.current={sourceKey:conversationKey,viewport:arkmeConversationViewport(body)}
      }
    },
  })
  const openMemberEventProfile = (event:ArkmeMemberEvent) => {
    setMemberProfile(undefined)
    setMemberRecords(undefined)
    setMemberMenu(undefined)
    setMemberEventProfile({scope:memberEventScope,event})
  }
  const pendingRecall = withdrawalSubmitting && messageWithdrawalTarget?.sourceRef === source?.sourceRef
    ? messageWithdrawalTarget?.notice : undefined
  const displayWindow = useMemo(() => unifiedWindow && pendingRecall
    ? projectChatRecall(unifiedWindow, pendingRecall, !chatDelta.removedItemKeys.includes(pendingRecall.recall?.timelineItemKey ?? ''))
    : unifiedWindow, [unifiedWindow, pendingRecall, chatDelta.removedItemKeys])
  const interwovenWindow = useMemo(
    () => sourceIsChat ? { prelude: [], inline: interwovenMoments } : projectInterwovenWindow(displayItems, interwovenMoments, hasMore,
      calendarMomentWindow?.sourceKey === conversationKey ? calendarMomentWindow.fromMillis : undefined),
    [sourceIsChat, displayItems, interwovenMoments, hasMore, calendarMomentWindow, conversationKey],
  )
  const liveDisplayRows = useMemo<Array<ArkmeConversationRow | {
    kind: 'community-welcome'; id: string; occurredAtMillis: number; title: string
  } | {
    kind: 'notice'; id: string; occurredAtMillis: number; item: ArkmeGroupAiPolishNotice; systemRef?: string | undefined
    recallPending?: true
    retryContent?: true | undefined
    recallSender?: Pick<ArkmeTimelineItem, 'senderName' | 'memberRef' | 'isMe'>
    recall?: RecalledTimelineMessage
    recallPolicy?: RecallPolicyEvent
  } | {
    kind: 'member-join'; id: string; occurredAtMillis: number; item: ArkmeTimelineMemberJoinEvent; systemRef?: string | undefined
  } | {
    kind:'member-event-gap'; id:string; occurredAtMillis:number; gapId:string
  } | { kind: 'world-public'; id: string; occurredAtMillis: number; recordRef: string; authorName: string; isOwn?: boolean; memberRef?: string }
    | { kind: 'offline-context'; id: string; occurredAtMillis: number; entryRef: string; revision: string; title: string; summary: string }>>(
    () => {
      if (hideSyncWindow) return []
      if (displayWindow) {
        const messageByEvent = new Map(displayItems.filter(item => item.timelineEventId !== undefined).map(item => [item.timelineEventId, item]))
        const reeditByOccurrence = new Map([...reeditItems].map(item => [arkmeTimelineOccurrenceKey(item), item]))
        return [
          ...(communityWelcome !== undefined && source !== undefined && welcomeMatchesSource(communityWelcome, authenticatedAccountKey, source)
            && timelineMode !== 'around' ? [{ kind: 'community-welcome' as const, id: `community-welcome:${communityWelcome.occurredAtMillis}`,
              occurredAtMillis: communityWelcome.occurredAtMillis, title: source.displayName }] : []),
          ...mergeTimelineSendRows(displayWindow.events.filter(event => event.kind === 'message'
            ? event.contentStatus !== 'unavailable' && (!source || recordMutations.project(event.item, source, selfSources) !== undefined)
            : event.kind !== 'notice' || !event.hidden).map(event => {
            if (event.kind === 'message') {
              const occurrence = reeditByOccurrence.get(arkmeTimelineOccurrenceKey(event.item))
              const item = messageByEvent.get(event.eventId)
                ?? (event.item.status === 1 && occurrence && (occurrence.recordVersion ?? occurrence.version ?? 0) >= (event.item.recordVersion ?? event.item.version ?? 0) ? occurrence : undefined)
                ?? bindSentFileTaskLocals(source ? recordMutations.project(event.item, source, selfSources)! : event.item, fileTasks.tasks)
              return { kind: 'message' as const, id: unifiedTimelineEventRowId(event), renderKey: conversationMessageRenderKey(item.timelineEventId ? item : { ...item, timelineEventId: event.eventId }), occurredAtMillis: event.occurredAtMillis,
                readSequence: event.contentStatus === 'available' && event.item.status === 1 ? event.item.sequence : undefined, item }
            }
            const rowId = unifiedTimelineEventRowId(event)
            return event.kind === 'world-public' || event.kind === 'offline-context' ? { ...event, id: rowId }
            : event.kind === 'moment' ? { kind: 'moment' as const, id: rowId, occurredAtMillis: event.occurredAtMillis, item: event.item }
              : event.kind === 'member-event' || event.kind === 'member-join' ? { ...event, id: rowId }
                : { kind: 'notice' as const, id: rowId,
                  occurredAtMillis: event.occurredAtMillis, systemRef: event.systemRef,
                  ...(event === pendingRecall ? { recallPending: true as const } : {}),
                  ...(event.kind === 'notice' && event.retryable ? { retryContent: true as const } : {}),
                  ...(event.kind === 'notice' && event.recallSender ? { recallSender: event.recallSender } : {}),
                  ...(event.kind === 'notice' && event.recall ? { recall: event.recall } : {}),
                  ...(event.kind === 'notice' && event.recallPolicy ? { recallPolicy: event.recallPolicy } : {}),
                  item: { noticeUid: event.eventId, sourceKey: conversationKey, createdAtMillis: event.occurredAtMillis,
                    message: event.kind === 'external' ? `${event.title}：${event.text || '媒体内容'}`
                      : event.contentStatus === 'unavailable' ? tr(event.text) : event.text } }
          }),
          unifiedTimelineSendOverlay(displayWindow, displayItems, new Set(fileTasks.tasks
            .filter(task => task.state === 'sent' && !fileTasks.activeTaskKeys.has(task.taskRef))
            .map(task => task.result?.itemUid ?? task.recordUid)))
            .map(item => ({ kind: 'message' as const, id: `message:${item.itemUid}`, renderKey: conversationMessageRenderKey(item), occurredAtMillis: item.sendAtMillis, item }))),
        ]
      }
      return sourceIsChat ? displayItems.map(item => ({ kind: 'message' as const, id: `message:${item.itemUid}`, renderKey: conversationMessageRenderKey(item), occurredAtMillis: item.sendAtMillis, item,
        readSequence: item.status === 1 && !item.awaitingTimelineProjection ? item.sequence : undefined })) : [
      ...(communityWelcome !== undefined && source !== undefined && welcomeMatchesSource(communityWelcome, authenticatedAccountKey, source)
        && timelineMode !== 'around'
        ? [{ kind: 'community-welcome' as const, id: `community-welcome:${communityWelcome.occurredAtMillis}`,
          occurredAtMillis: communityWelcome.occurredAtMillis, title: source.displayName }] : []),
      ...mergeConversationRows(displayItems, interwovenWindow.inline, memberEventTimeline.events),
      ...memberEventTimeline.gaps.map(gap => ({kind:'member-event-gap' as const,id:`member-event-gap:${gap.id}`,occurredAtMillis:gap.at,gapId:gap.id})),
      ...aiPolishNotices.map(notice => ({
        kind: 'notice' as const,
        id: `notice:${notice.noticeUid}`,
        occurredAtMillis: notice.createdAtMillis,
        item: notice,
      })),
      ...visibleConversationJoinEvents.map(event => ({
        kind: 'member-join' as const,
        id: `member-join:${event.eventId}`,
        occurredAtMillis: event.occurredAtMillis,
        item: event,
      })),
    ].sort((left, right) => left.kind === 'message' && right.kind === 'message'
      ? compareTimelineMessages(left.item, right.item)
      : left.occurredAtMillis - right.occurredAtMillis || left.id.localeCompare(right.id))
    },
    [hideSyncWindow, displayWindow, pendingRecall, sourceIsChat, aiPolishNotices, displayItems, reeditItems, fileTasks.tasks, fileTasks.activeTaskKeys, interwovenWindow, visibleConversationJoinEvents,memberEventTimeline.events,memberEventTimeline.gaps, recordMutations, selfSources,
      communityWelcome, authenticatedAccountKey, source?.sourceRef, source?.sourceKey, source?.kind, source?.displayName, timelineMode],
  )
  const cachedWindowSyncFailed = conversationWindowRequested() && error === '' && timelineError !== '' && liveDisplayRows.length > 0
  const displayRowsCacheRef = useRef<{ scope: string; entries: Map<string, { row: (typeof liveDisplayRows)[number]; neighborSig: string }> }>({ scope: '', entries: new Map() })
  const displayRows = useMemo(() => {
    const scope = `${authenticatedAccountKey}:${conversationKey}:${displayTimeZone ?? ''}`
    const previousEntries = displayRowsCacheRef.current.scope === scope ? displayRowsCacheRef.current.entries : new Map<string, { row: (typeof liveDisplayRows)[number]; neighborSig: string }>()
    const nextEntries = new Map<string, { row: (typeof liveDisplayRows)[number]; neighborSig: string }>()
    const shallowRowEqual = (left: Record<string, unknown>, right: Record<string, unknown>): boolean => {
      const leftKeys = Object.keys(left)
      const rightKeys = Object.keys(right)
      if (leftKeys.length !== rightKeys.length) return false
      for (const key of leftKeys) if (!Object.is(left[key], right[key])) return false
      return true
    }
    let cachedOfflineRelinkSig: string | undefined
    const stabilized = liveDisplayRows.map((row, index) => {
      const previous = index === 0 ? undefined : liveDisplayRows[index - 1]
      const next = liveDisplayRows[index + 1]
      const startsDay = previous === undefined || dayKey(previous.occurredAtMillis) !== dayKey(row.occurredAtMillis)
      const prevIsMemberJoin = previous?.kind === 'member-join'
      const nextGapState = next === undefined ? 'end'
        : row.kind === 'message' ? (isSameDayConversationNotice(next, row.item.sendAtMillis) ? 'notice' : 'other')
        : row.kind === 'notice' ? (isSameDayConversationNotice(next, row.occurredAtMillis) ? 'notice' : 'other')
        : 'na'
      const relinkSig = row.kind === 'offline-context'
        ? (cachedOfflineRelinkSig ??= offlineRelinkOptions(displayItems).map(option => `${option.messageRef}:${option.label}`).join('\0'))
        : ''
      const neighborSig = `${startsDay ? 1 : 0}:${prevIsMemberJoin ? 1 : 0}:${nextGapState}:${relinkSig}`
      const cached = previousEntries.get(row.id)
      const chosen = cached && cached.neighborSig === neighborSig
        && shallowRowEqual(cached.row as unknown as Record<string, unknown>, row as unknown as Record<string, unknown>)
        ? cached.row : row
      nextEntries.set(row.id, { row: chosen, neighborSig })
      return chosen
    })
    displayRowsCacheRef.current = { scope, entries: nextEntries }
    return stabilized
  }, [liveDisplayRows, displayItems, authenticatedAccountKey, conversationKey, displayTimeZone])
  const displayRowsRef = useRef(displayRows)
  displayRowsRef.current = displayRows
  const displayItemsRef = useRef(displayItems)
  displayItemsRef.current = displayItems
  const [timelineMountedRanges, setTimelineMountedRanges] = useState<ReadonlyArray<{ start: number; end: number }> | undefined>(undefined)
  const timelineGroupPresenceEnabled = activeConversation
    && source?.kind === 'group_chat'
    && source.accessKind !== 'team_delegation'
  const timelineGroupPresenceRefs = useMemo(() => {
    if (!timelineGroupPresenceEnabled) return []
    const refs: string[] = []
    const seen = new Set<string>()
    const collectRow = (row: (typeof displayRows)[number] | undefined) => {
      if (!row) return
      if (row.kind === 'message') {
        const item = row.item
        if (item.isMe || item.senderKind === 'bot' || item.representation !== undefined || !item.memberRef) return
        if (seen.has(item.memberRef)) return
        seen.add(item.memberRef)
        refs.push(item.memberRef)
      } else if (row.kind === 'notice' && row.recall && !row.recall.own) {
        const memberRef = row.recallSender?.memberRef
        if (!memberRef || seen.has(memberRef)) return
        seen.add(memberRef)
        refs.push(memberRef)
      }
    }
    // Prioritize genuinely visible viewport chunks first (before forced tail chunk & history)
    // so scrolling past >300 senders still fetches visible avatars without truncation.
    if (timelineMountedRanges && timelineMountedRanges.length > 0 && displayRows.length > 0) {
      for (const range of timelineMountedRanges) {
        const start = Math.max(0, Math.min(displayRows.length, range.start))
        const end = Math.max(start, Math.min(displayRows.length, range.end))
        for (let i = end - 1; i >= start; i -= 1) collectRow(displayRows[i])
      }
    }
    for (let i = displayRows.length - 1; i >= 0; i -= 1) collectRow(displayRows[i])
    return refs
  }, [displayRows, timelineGroupPresenceEnabled, timelineMountedRanges])
  useGroupPresenceDemand(
    authenticatedAccountKey,
    source,
    'timeline',
    timelineGroupPresenceRefs,
    timelineGroupPresenceEnabled && timelineGroupPresenceRefs.length > 0,
    { priority: 2, debounceMs: 150 },
  )
  const hasPaintableEntry = displayRows.some(row => row.kind === 'message' && row.item.status === 1)
  useEffect(() => {
    const trace = entryTraceRef.current
    if (!trace || !activeConversation || timelineStateKey !== conversationKey || !hasPaintableEntry
      || typeof requestAnimationFrame === 'undefined') return
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => trace('first-paint')) })
    return () => cancelAnimationFrame(frame)
  }, [activeConversation, conversationKey, hasPaintableEntry, timelineStateKey])
  const attachmentScope=`${authenticatedAccountKey}:${conversationKey}`
  const attachmentMessages=useRef<{scope:string;items:Map<string,ArkmeTimelineItem>}>({scope:'',items:new Map()})
  const attachmentEntries=useMemo(()=>{
    const previous=attachmentMessages.current.scope===attachmentScope?attachmentMessages.current.items:new Map<string,ArkmeTimelineItem>()
    const current=new Map<string,ArkmeTimelineItem>(),entries:ArkmeAttachmentNavigationEntry[]=[]
    if(sourceIsChat)for(const row of displayRows){
      if(row.kind!=='message'||row.item.status!==1)continue
      const key=conversationMessageRenderKey(row.item)
      const item=reeditItems.has(row.item)?row.item:retainPartialTimelineMedia(previous.get(key),row.item)
      current.set(key,item)
      const blocks=[...(item.contentBlocks??[])].filter(isAttachmentNavigationBlock).sort((left,right)=>left.sortOrder-right.sortOrder)
      if(blocks.length)entries.push({key,source:`${conversationKey}:${key}`,version:String(item.recordVersion??item.version??''),blocks,
        ...(source&&item.messageActionRef?{load:async(signal:AbortSignal)=>{
          const detail=await callArkme<ArkmeMessageSnapshotDetail>('source.message-snapshot.detail',{sourceRef:source.sourceRef,actionRef:item.messageActionRef,includeAttachments:true},signal)
          signal.throwIfAborted()
          const auth=arkmeAuthStore.getSnapshot().auth
          if(auth?.status!=='authenticated'||`${auth.environment}:${auth.userId}`!==authenticatedAccountKey)throw new Error('账号已切换')
          if(detail.itemUid!==item.itemUid)throw new Error('原消息附件身份不匹配，请重试')
          return detail.contentBlocks??[]
        }}:{})})
    }
    attachmentMessages.current={scope:attachmentScope,items:current}
    return entries
  },[attachmentScope,conversationKey,displayRows,reeditItems,sourceIsChat,source,authenticatedAccountKey])
  useLayoutEffect(() => {
    const pending = pendingConversationTargetLocateRef.current
    const body = bodyRef.current
    if (pending === undefined || body === null || pending.sourceKey !== timelineStateKey) return
    const row = arkmeConversationTargetRow(body, pending)
    if (row === undefined) {
      if (pending.firstUnread && !hideSyncWindow
        && pending.commitRevision !== undefined
        && timelineView.commitRevision === pending.commitRevision
        && arkmeUi.getSnapshot().conversationTarget?.revision === pending.revision) {
        const generation = timelineGenerationRef.current
        const targetKey = pending.sourceKey
        const fallbackThrough = pending.fallbackThrough ?? getConversationReadSource()?.readSequence
        pendingConversationTargetLocateRef.current = undefined
        setUnreadMarker(undefined)
        activateUnreadFallbackGuard(visibleUnreadLocateKey, fallbackThrough)
        arkmeUi.consumeConversationTarget(pending.revision)
        if (activeConversationRef.current) {
          void loadTimeline(undefined, false, 40, 'return-to-latest').catch(fallbackErr => {
            if (generation === timelineGenerationRef.current) {
              setTimelineLoadingKey(current => current === targetKey ? '' : current)
              setTimelineSkeletonKey(current => current === targetKey ? '' : current)
              setTimelineError(errorMessage(fallbackErr))
            }
          })
        } else {
          setTimelineLoadingKey(current => current === targetKey ? '' : current)
          setTimelineSkeletonKey(current => current === targetKey ? '' : current)
        }
      }
      return
    }
    const calendarLocate = ownsCalendarNavigation(pending.revision)
    pendingConversationTargetLocateRef.current = undefined
    pendingViewportRestoreRef.current = undefined
    viewportRestoreIntentRef.current = false
    cancelConversationFollow(body)
    body.scrollTo({ top: arkmeConversationTargetScrollTop(body, row, calendarLocate || pending.firstUnread ? 'start' : 'center'), behavior: 'auto' })
    const highlightUid = pending.momentId ? `moment:${pending.momentId}` : pending.itemUid
    if (pending.firstUnread) {
      // The ready layout can restore the cached viewport before the scroll event fires.
      conversationCacheRef.current.storeViewport(pending.sourceKey, arkmeConversationViewport(body, 'history'))
      unreadLocateReadScope.current = visibleUnreadLocateKey
      clearUnreadFallbackGuard(visibleUnreadLocateKey)
      setTimelineLoadingKey(current => current === pending.sourceKey ? '' : current)
      setTimelineSkeletonKey(current => current === pending.sourceKey ? '' : current)
    }
    conversationTargetLocatedRevisionRef.current = pending.revision
    const calendarFinished = finishCalendarNavigation(pending.revision)
    if (!pending.firstUnread) highlightLocatedMessage(body, row, highlightUid, pending.transientHighlight === true, calendarFinished || pending.transientHighlight === true)
    if (pending.transientHighlight === true) {
      reactionLayoutCorrectionRef.current?.()
      reactionLayoutCorrectionRef.current = watchReactionLayoutCorrection(body, row, () => {
        if (bodyRef.current !== body) return
        body.scrollTo({ top: arkmeConversationTargetScrollTop(body, row, calendarLocate ? 'start' : 'center'), behavior: 'auto' })
      })
    }
    if (arkmeUi.getSnapshot().conversationTarget?.openDetail === true) openLocatedDetail(pending, pending.revision)
    arkmeUi.consumeConversationTarget(pending.revision)
  }, [displayRows, timelineStateKey, timelineView.commitRevision, hideSyncWindow, visibleUnreadLocateKey, clearUnreadFallbackGuard, activateUnreadFallbackGuard, getConversationReadSource, loadTimeline, finishCalendarNavigation, ownsCalendarNavigation, openLocatedDetail])
  const activeSelectMode = selectMode?.sourceKey === conversationKey ? selectMode : undefined
  const exitMessageSelectMode = useCallback(() => {
    const body = bodyRef.current
    if (activeSelectMode !== undefined && body !== null) {
      // Exit at the current reading position, including after scrolling in select
      // mode. Never restore the message that originally opened selection.
      pendingViewportRestoreRef.current = {
        sourceKey: timelineStateKey,
        viewport: arkmeConversationViewport(body, 'messages'),
      }
    }
    setSelectMode(undefined)
  }, [activeSelectMode, timelineStateKey])
  const selectedMessageItems = useMemo(
    () => activeSelectMode === undefined ? [] : arkmeSelectedTimelineItems(displayItems, activeSelectMode.selectedIds),
    [activeSelectMode, displayItems],
  )
  const selectedMessageCount = activeSelectMode?.selectedIds.size ?? 0
  const selectedMessagesWithinBatchLimit = selectedMessageCount > 0 && selectedMessageCount <= 100
  const selectedMessagesCanDelete = selectedMessagesWithinBatchLimit && selectedMessageItems.length === selectedMessageCount
    && selectedMessageItems.every(item => Boolean(sourceIsChat ? item.messageActionsV2 && item.messageActionRef : item.recordDeletionRef))
  const selectedMessagesHaveSnapshots = selectedMessageCount > 0 && selectedMessageItems.length === selectedMessageCount
    && selectedMessageItems.every(item => arkmeTimelineMessageActionRef(item) !== '')
  const selectedMessagesSupportSnapshotBatch = selectedMessagesWithinBatchLimit && selectedMessagesHaveSnapshots
  const selectedMessagesCanAskDsh = selectedMessagesSupportSnapshotBatch && selectedMessageItems.every(item => item.quickNoteDetailsSupported !== false)
  const forwardTargets = useMemo(() => arkmeForwardableTargetSources(
    forwardDirectory.chats, forwardDirectory.self, forwardTargetPicker?.selectedTargetKeys,
  ), [forwardDirectory.chats, forwardDirectory.self, forwardTargetPicker?.selectedTargetKeys])
  const forwardTargetsRef = useRef(forwardTargets)
  forwardTargetsRef.current = forwardTargets
  useEffect(() => {
    setForwardTargetPicker(current => {
      if (current === undefined) return current
      const keys = current.selectedTargetKeys.filter(key => forwardTargets.some(target => arkmeForwardTargetKey(target) === key))
      return keys.length === current.selectedTargetKeys.length ? current : { ...current, selectedTargetKeys: keys }
    })
  }, [forwardTargets])
  const forwardVisibleTargets = useMemo(
    () => forwardTargetPicker === undefined
      ? []
      : arkmeForwardTargetVisibleSources(forwardTargets, forwardTargetPicker.keyword),
    [forwardTargetPicker, forwardTargets],
  )
  const forwardSelectedTargets = useMemo(
    () => forwardTargetPicker === undefined
      ? []
      : forwardTargetPicker.selectedTargetKeys
        .map(key => forwardTargets.find(target => arkmeForwardTargetKey(target) === key))
        .filter((target): target is ArkmeSourceItem => target !== undefined),
    [forwardTargetPicker, forwardTargets],
  )
  const forwardSelfTarget = forwardVisibleTargets.find(target => target.kind === 'send_to_self')
  const renderForwardTargetButton = (target: ArkmeSourceItem) => {
    const selected = forwardTargetPicker?.selectedTargetKeys.includes(arkmeForwardTargetKey(target)) === true
    return (
      <button data-arkme-feedback="neutral"
        type="button"
        style={{ ...styles.forwardTargetRow, ...(selected ? styles.forwardTargetRowSelected : {}) }}
        aria-pressed={selected}
        onClick={() => { toggleForwardTarget(target) }}
      >
        {target.isPinned === true && <ArkmePinnedCorner />}
        <span
          style={{ ...styles.forwardTargetCheck, ...(selected ? styles.forwardTargetCheckSelected : {}) }}
          aria-hidden
        >✓</span>
        <ArkmeDirectorySourceAvatar source={target} size={38} />
        <span style={styles.forwardTargetText}>
          <span style={styles.forwardTargetName}><ArkmeRichText text={target.displayName} presentation="preview" /></span>
          <span style={styles.forwardTargetMeta}><ArkmeRichText text={target.latestPreview?.trim() || arkmeForwardTargetMeta(target)} presentation="preview" /></span>
        </span>
        <span style={styles.forwardTargetTime}>
          {arkmeForwardTargetTimeLabel(target.activeAtMillis)}
        </span>
      </button>
    )
  }
  const forwardPickerMessageItems = forwardTargetPicker?.items ?? []
  const messageMenuItem = useMemo(
    () => messageMenu === undefined
      ? undefined
      : displayItems.find(item => conversationMessageRenderKey(item) === messageMenu.renderKey),
    [displayItems, messageMenu],
  )
  useEffect(() => {
    const visibleOccurrenceKeys = new Set(displayItems.map(arkmeTimelineOccurrenceKey))
    setMessageMenu(current => current === undefined || displayItems.some(item => conversationMessageRenderKey(item) === current.renderKey) ? current : undefined)
    setSnapshot(current => current === undefined || visibleOccurrenceKeys.has(arkmeTimelineOccurrenceKey(current.item)) ? current : undefined)
    setMessageReportTarget(current => current === undefined || visibleOccurrenceKeys.has(arkmeTimelineOccurrenceKey(current.item)) ? current : undefined)
    if (!withdrawalSubmitting) setMessageWithdrawalTarget(current => current === undefined || visibleOccurrenceKeys.has(arkmeTimelineOccurrenceKey(current.item)) ? current : undefined)
    if (activeSelectMode !== undefined && activeSelectMode.selectedIds.size > 0
      && ![...activeSelectMode.selectedIds].some(key => visibleOccurrenceKeys.has(key))) {
      exitMessageSelectMode()
    } else setSelectMode(current => {
      if (current === undefined || current.sourceKey !== conversationKey) return current
      const selectedIds = new Set([...current.selectedIds].filter(key => visibleOccurrenceKeys.has(key)))
      if (selectedIds.size === current.selectedIds.size) return current
      return selectedIds.size === 0 ? undefined : { ...current, selectedIds }
    })
    setForwardTargetPicker(current => {
      if (current === undefined || current.native || current.sourceKey !== conversationKey) return current
      const items = current.items.filter(item => visibleOccurrenceKeys.has(arkmeTimelineOccurrenceKey(item)))
      if (items.length === current.items.length) return current
      return items.length === 0 ? undefined : { ...current, items, itemUids: items.map(item => item.itemUid) }
    })
  }, [activeSelectMode, conversationKey, displayItems, exitMessageSelectMode, withdrawalSubmitting])
  const showMessageActionStatus = useCallback((message: string, autoClear = true) => {
    if (messageActionStatusTimerRef.current !== undefined) {
      window.clearTimeout(messageActionStatusTimerRef.current)
      messageActionStatusTimerRef.current = undefined
    }
    setMessageActionStatus(message)
    if (message === '' || !autoClear) return
    messageActionStatusTimerRef.current = window.setTimeout(() => {
      setMessageActionStatus('')
      messageActionStatusTimerRef.current = undefined
    }, MESSAGE_ACTION_NOTICE_MS)
  }, [])
  const startConversationExport = useCallback((target: ArkmeSourceItem | undefined) => {
    if (target === undefined) return
    if (conversationExportAbortRef.current !== undefined) return
    const controller = new AbortController()
    const targetKey = arkmeSourceIdentityKey(target)
    const targetName = target.displayName.trim() || '当前对话'
    const exportedAt = new Date()
    conversationExportAbortRef.current = controller
    setConversationExportToast(undefined)
    setConversationExport({ sourceKey: targetKey, sourceName: targetName, processed: 0, status: 'downloading' })
    setRelatedMenuOpen(false)
    setSelfMenuOpen(false)
    void Promise.all([
      collectArkmeConversationExportItems(cursor => callArkme<ArkmeTimelinePage>('source.timeline', {
        sourceRef: target.sourceRef,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      }, controller.signal), controller.signal, progress => {
        if (conversationExportAbortRef.current !== controller) return
        setConversationExport(current => current?.status === 'downloading'
          ? { ...current, sourceKey: targetKey, sourceName: targetName, processed: progress.itemCount }
          : current)
      }),
      isArkmeSelfWorkspaceSource(target)
        ? collectArkmeConversationExportTopics(cursor => callArkme<ArkmeSourceList>('sources.list', {
          directory: 'send_to_self', limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        }, controller.signal), controller.signal)
        : Promise.resolve([] as ArkmeSourceItem[]),
    ]).then(([exportItems, topics]) => {
      if (controller.signal.aborted || conversationExportAbortRef.current !== controller) return
      const markdown = arkmeConversationExportMarkdown({ source: target, items: exportItems, topics, exportedAt })
      downloadArkmeConversationMarkdown(arkmeConversationExportFileName(target, exportedAt, topics), markdown)
      setConversationExport({
        sourceKey: targetKey,
        sourceName: targetName,
        processed: exportItems.length,
        itemCount: exportItems.length,
        status: 'success',
      })
      conversationExportToastSequenceRef.current += 1
      setConversationExportToast({
        sequence: conversationExportToastSequenceRef.current,
        kind: 'success',
        text: tr("已导出 {v0} 条内容，Markdown 文件已开始下载", { v0: String(exportItems.length) }),
      })
    }).catch(caught => {
      if (!isArkmeRequestAbort(caught, controller.signal)) {
        const failureMessage = errorMessage(caught) || '导出失败，请重试'
        setConversationExport({
          sourceKey: targetKey,
          sourceName: targetName,
          processed: 0,
          status: 'error',
          error: failureMessage,
        })
        conversationExportToastSequenceRef.current += 1
        setConversationExportToast({
          sequence: conversationExportToastSequenceRef.current,
          kind: 'error',
          text: failureMessage,
        })
      }
    }).finally(() => {
      if (conversationExportAbortRef.current !== controller) return
      conversationExportAbortRef.current = undefined
    })
  }, [])
  const showForwardSuccessFeedback = useCallback((targets: readonly ArkmeSourceItem[], successCount: number, failureCount: number) => {
    if (forwardSuccessTimerRef.current !== undefined) {
      window.clearTimeout(forwardSuccessTimerRef.current)
      forwardSuccessTimerRef.current = undefined
    }
    const message = failureCount > 0
      ? tr("已转发到 {v0} 个对象，{v1} 个失败", { v0: String(successCount), v1: String(failureCount) })
      : tr("已转发到 {v0} 个对象", { v0: String(successCount) })
    setForwardSuccessFeedback({ message, targets: [...targets] })
    forwardSuccessTimerRef.current = window.setTimeout(() => {
      setForwardSuccessFeedback(undefined)
      forwardSuccessTimerRef.current = undefined
    }, 4_000)
  }, [])
  const closeMessageMenu = useCallback(() => {
    setMessageMenu(undefined)
  }, [])
  const canAssignRecordTopics = (itemsToAssign: readonly ArkmeTimelineItem[]) => source !== undefined
    && isArkmeSelfWorkspaceSource(source) && messageActionBusy === undefined
    && itemsToAssign.length > 0 && itemsToAssign.length <= 100
    && itemsToAssign.every(item => Boolean(item.recordTopicAssignmentRef))
  const openRecordTopicAssignment = (itemsToAssign: readonly ArkmeTimelineItem[], anchor?: HTMLElement) => {
    if (!activeConversationRef.current || source === undefined || !canAssignRecordTopics(itemsToAssign)) return
    const currentTopicKey = source.kind === 'topic' ? source.topicHierarchyKey
      : itemsToAssign[0]?.recordTopicAssignmentTopicKey
    const allInCurrentTopic = currentTopicKey !== undefined && (source.kind === 'topic'
      || itemsToAssign.every(item => item.recordTopicAssignmentTopicKey === currentTopicKey))
    setTopicAssignment({ scopeKey: topicAssignmentScopeKey, source, anchor, items: [...itemsToAssign],
      ...(allInCurrentTopic ? { currentTopicKey } : {}),
      assignmentRefs: itemsToAssign.map(item => item.recordTopicAssignmentRef!),
      itemUids: itemsToAssign.map(item => item.itemUid),
    })
    closeMessageMenu()
  }
  const pendingExtensionMentionTargetRef = useRef<typeof composerExtensionTarget>()
  const startMessageExtension = useCallback((item: ArkmeTimelineItem, quote?: ArkmeMessageQuote) => {
    const actionRef = arkmeTimelineMessageActionRef(item)
    closeMessageMenu()
    if (source === undefined || actionRef === '') return
    if (activeRecordReeditComposer !== undefined) {
      showMessageActionStatus('请先完成编辑后再进行延展')
      return
    }
    arkmeComposerDraftStore.setExtensionTarget(composerDraftKey, item, quote)
    pendingExtensionMentionTargetRef.current = arkmeComposerDraftStore.get(composerDraftKey).extensionTarget
    setDrawer(undefined)
    requestAnimationFrame(() => { textareaRef.current?.focus() })
  }, [activeRecordReeditComposer, closeMessageMenu, composerDraftKey, showMessageActionStatus, source])
  useEffect(() => {
    // Default mentions belong to an explicit selection in this window. Restoring
    // or replicating a draft must not undo the user's mention edits.
    if (pendingExtensionMentionTargetRef.current !== composerExtensionTarget) {
      pendingExtensionMentionTargetRef.current = undefined
      return
    }
    if (composerExtensionTarget === undefined
      || source?.kind !== 'group_chat'
      || !activeConversation || activeRecordReeditComposer !== undefined) return
    const item = composerExtensionTarget.item
    const member = item.memberRef === undefined ? undefined : conversationMemberByRef.get(item.memberRef)
    if (member === undefined && !conversationMemberSnapshot.complete && conversationMemberSnapshot.error === undefined) return
    pendingExtensionMentionTargetRef.current = undefined
    if (item.isMe || member === undefined || member.isSelf || member.status !== 'active'
      || member.mentionRef === undefined || member.mentionDisplayName === undefined) return
    const current = arkmeComposerDraftStore.get(composerDraftKey)
    if (current.attachments.length > 0 || current.emojis.length > 0) return
    const mention = current.mentions.length === 1 ? current.mentions[0] : undefined
    const onlyMention = mention !== undefined && mention.all !== true
      && current.text.trim() === current.text.slice(mention.startIndex, mention.startIndex + mention.length).trim()
    if (current.text.trim() !== '' && !onlyMention) return
    insertMemberMentionAt(member, 0, current.text.length)
  }, [activeConversation, activeRecordReeditComposer, composerDraftKey, composerExtensionTarget,
    conversationMemberByRef, conversationMemberSnapshot.complete, conversationMemberSnapshot.error,
    insertMemberMentionAt, source])
  const closeRecordReedit = useCallback(() => {
    const target = recordReeditComposerRef.current
    if (target === undefined || target.busy || preparationJobs.current.has(arkmeRecordReeditPreparationKey(target))) return
    detachRecordReeditCandidate(target)
    persistRecordReeditBeforeContextExit(target, () => recordReeditComposerRef.current?.persisted !== target.persisted)
    requestAnimationFrame(() => { textareaRef.current?.focus({ preventScroll: true }) })
  }, [detachRecordReeditCandidate, persistRecordReeditBeforeContextExit])
  const commitRecordReedit = useCallback(async () => {
    const target = recordReeditComposerRef.current
    const targetSource = source
    if (target === undefined || target.busy || target.conflict || targetSource === undefined || recordInputCaptureDraftKey === undefined || authenticatedUserId === undefined || !target.accountKey
      || preparationJobs.current.has(arkmeRecordReeditPreparationKey(target))
      || target.persisted.exclusive
      || target.sourceKey !== arkmeSourceIdentityKey(targetSource)
      || target.accountKey !== arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth)) return
    const nextTitle = target.title.trim()
    const textFormat = target.snapshot?.textFormat ?? target.item.textFormat
    const nextText = textFormat === 'markdown' ? target.textContent : target.textContent.trim()
    const supportsTitle = (target.snapshot?.displayKind ?? target.item.displayKind) === 1
    if ((nextText.trim() === '' && target.attachments.length === 0 && !target.snapshot?.hasVoice) || (supportsTitle && nextTitle === '')) {
      setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
        ? { ...current, error: '请输入完整内容' }
        : current)
      return
    }
    if (nextTitle.length > 100 || nextText.length > (target.snapshot?.maxTextLength ?? 40000)) {
      setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
        ? { ...current, error: '标题或正文长度超出限制' }
        : current)
      return
    }
    const visibleItem = items.find(item => item.itemUid === target.item.itemUid)
    const visibleBaseVersion = Math.max(target.snapshot?.version ?? 0, target.item.recordVersion ?? target.item.version ?? 1,
      visibleItem?.recordVersion ?? visibleItem?.version ?? 0)
    const priorSubmission = recordReeditBackground.latest(target.accountKey, target.item.itemUid)
      ?? reeditSubmissions.jobs.find(job => job.itemUid === target.item.itemUid)
    const priorActive = priorSubmission && ['pending', 'committing', 'uncertain'].includes(priorSubmission.state) ? priorSubmission : undefined
    const projectionBaseVersion = priorActive
      ? Math.max(visibleBaseVersion + 1, priorActive.projectionBaseVersion ?? priorActive.baseVersion)
      : visibleBaseVersion
    target.persisted.exclusive = true
    // Freeze capture ownership before releasing this input; its completion must
    // not consume text/audio from the ordinary composer or another edit.
    const capturePromise = recordInputCaptureOwner.finishForSubmit(recordInputCaptureDraftKey)
    void capturePromise.catch(() => undefined)
    let inputCapture: ArkmeRecordInputCaptureResult | undefined
    let prepared = target
    const assertAccount = () => {
      if (target.accountKey !== arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth)) throw new Error('账号已切换，本次编辑已停止')
    }
    const queued = recordReeditBackground.start({
      accountKey: target.accountKey, sourceKey: target.sourceKey,
      view: { submissionId: `local-reedit:${crypto.randomUUID()}`, itemUid: target.item.itemUid,
        projectionBaseVersion,
        baseVersion: target.snapshot?.version ?? target.item.recordVersion ?? target.item.version ?? 1,
        state: 'pending', title: nextTitle, textContent: nextText, mentions: target.mentions ?? [],
        attachments: target.snapshot ? target.attachments : (target.item.contentBlocks ?? []).flatMap(block => block.fileAssetUid ? [{
          selection: { fileAssetUid: block.fileAssetUid }, block,
          asset: { fileAssetUid: block.fileAssetUid, fileName: block.fileName, mimeType: block.mimeType, size: block.size,
            fileKind: block.kind === 'image' ? 1 : block.kind === 'audio' ? 2 : block.kind === 'video' ? 3 : 4 },
        }] : []),
        ...(target.snapshot?.voiceBlock?.fileAssetUid ? { voiceBlock: target.snapshot.voiceBlock, voiceFileAssetUid: target.snapshot.voiceBlock.fileAssetUid } : {}),
      },
      run: async isCurrent => {
        const assertActive = () => {
          assertAccount()
          if (!isCurrent()) throw new Error('已被更新的编辑取代')
        }
        assertActive()
        const snapshot = target.snapshot ?? await target.persisted.readiness
        if (!snapshot) throw new Error('编辑详情读取失败，请恢复编辑后重试')
        prepared = target.snapshot ? target : hydrateRecordReeditEditor(target, snapshot, true)
        if (prepared.conflict) throw new Error(prepared.error)
        if (nextText.length > snapshot.maxTextLength || (snapshot.displayKind === 1 && !nextTitle)) throw new Error('标题或正文长度超出限制，请恢复编辑后检查')
        assertActive()
        await persistRecordReeditDraft(prepared, true)
        await target.persisted.saveTail
        assertActive()
        const finishedCapture = await capturePromise
        inputCapture = finishedCapture
        const refs: string[] = []
        const amplitudes: number[] = []
        const sdk = createArkmeSdk()
        const segments = inputCapture.backgroundSound.segments
        if (segments.length > 20) throw new Error('本次编辑背景音片段过多，请保留草稿后重试')
        for (const segment of segments) {
          assertActive()
          const file = await boundedArkmeBackgroundTransfer(signal => sdk.stageFile(segment.blob, {
            fileName: segment.fileName, expectedUserId: authenticatedUserId,
            retention: 'references', signal,
          }))
          refs.push(file.fileRef)
          amplitudes.push(...segment.amplitudes)
        }
        assertActive()
        const capture: ArkmeRecordReeditCapture = {
          completedAtMillis: inputCapture.completedAtMillis, captureContext: inputCapture.captureContext,
          ...(inputCapture.startedAtMillis === undefined ? {} : { startedAtMillis: inputCapture.startedAtMillis, durationMillis: inputCapture.recordDurationMillis }),
          ...(finishedCapture.location ? { location: finishedCapture.location } : {}),
          ...(refs.length ? { backgroundSound: { fileRefs: refs, amplitudes } } : {}),
        }
        const submitToHost = (expectedDraftRevision: number) => callArkme<ArkmeRecordReeditSubmissionView>('source.record-reedit.submit', {
          sourceRef: target.sourceRef,
          itemUid: target.item.itemUid,
          newText: nextText,
          expectedDraftRevision,
          attachments: prepared.attachments.map(attachment => attachment.selection),
          mentions: prepared.mentions ?? [],
          capture,
          ...(supportsTitle ? { newTitle: nextTitle } : {}),
        })
        const result = await submitToHost(target.persisted.draftRevision).catch(async caught => {
          assertActive()
          if (caught instanceof ArkmeClientError && caught.body.code === 'record-reedit-draft-changed' && target.persisted.draftRevision > 0) {
            const latest = await callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
              sourceRef: target.sourceRef, itemUid: target.item.itemUid,
            })
            assertActive()
            if (latest.draft === undefined) {
              target.persisted.draftRevision = 0
              return await submitToHost(0)
            }
          }
          throw caught
        }).catch(caught => {
          if (!isCurrent()) throw caught
          if (!(caught instanceof ArkmeClientError) || caught.body.code === 'local-network-unavailable') {
            throw new RecordReeditAcceptanceUnknown('保存任务接收结果待确认，请核对结果')
          }
          throw caught
        })
        return result
      },
      accepted: acceptedView => {
        reeditSubmissions.accepted(acceptedView)
        updateRecordReeditCandidate(target, () => undefined)
      },
      failed: caught => {
        void capturePromise.then(capture => {
          if (target.accountKey === arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth)) recordInputCaptureOwner.restoreForRetry(recordInputCaptureDraftKey, capture)
        }).catch(() => undefined)
        const failure = arkmeRecordReeditFailure(caught)
        updateRecordReeditCandidate(target, current => ({ ...current, snapshot: prepared.snapshot,
          attachments: prepared.attachments, loading: false, busy: false, ...failure,
          conflict: prepared.conflict ?? failure.conflict }))
        target.persisted.exclusive = false
      },
    })
    if (queued) {
      detachRecordReeditCandidate(target)
      recordReeditGenerationRef.current += 1
      requestAnimationFrame(() => { textareaRef.current?.focus({ preventScroll: true }) })
    } else {
      target.persisted.exclusive = false
    }
  }, [persistRecordReeditDraft, source, items, reeditSubmissions.accepted, updateRecordReeditCandidate, detachRecordReeditCandidate, recordInputCaptureDraftKey, recordInputCaptureOwner, authenticatedUserId])
  const recoverRecordReedit = useCallback(async () => {
    const target = recordReeditComposerRef.current
    if (target === undefined || target.busy || !target.recoveryConfirmation
      || preparationJobs.current.has(arkmeRecordReeditPreparationKey(target))
      || target.persisted.exclusive) return
    const sameTarget = () => {
      const selected = arkmeUi.getSnapshot().selectedSource
      return selected !== undefined && arkmeSourceIdentityKey(selected) === target.sourceKey
        && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === target.accountKey
        && sameArkmeRecordReeditSession(recordReeditComposerRef.current, target)
        && recordReeditGenerationRef.current === target.generation
    }
    if (!sameTarget()) return
    target.persisted.exclusive = true
    setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
      ? { ...current, busy: true, error: '' } : current)
    try {
      await target.persisted.saveTail
      if (!sameTarget()) return
      let snapshot = await callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
        sourceRef: target.sourceRef, itemUid: target.item.itemUid,
      })
      if (!sameTarget()) return
      const draftChanged = (snapshot.draft?.draftRevision ?? 0) !== target.persisted.draftRevision
      if (target.conflict !== 'draft' && !draftChanged && snapshot.draft !== undefined) {
        await callArkme('source.record-reedit.draft.delete', {
          sourceRef: target.sourceRef, itemUid: target.item.itemUid,
          expectedDraftRevision: target.persisted.draftRevision,
        })
        if (!sameTarget()) return
        snapshot = await callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
          sourceRef: target.sourceRef, itemUid: target.item.itemUid,
        })
      }
      if (!sameTarget()) return
      const title = snapshot.draft?.title ?? snapshot.title
      const textContent = snapshot.draft?.textContent ?? snapshot.textContent
      const mentions = snapshot.draft?.mentions ?? snapshot.mentions ?? []
      const attachments = snapshot.draft?.attachments ?? snapshot.attachments ?? []
      setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
        ? {
          ...current, snapshot, title, textContent, mentions, attachments,
          persisted: { candidateKey: arkmeRecordReeditCandidateKey(title, textContent, attachments, snapshot.textFormat ?? current.item.textFormat, mentions), draftRevision: snapshot.draft?.draftRevision ?? 0, saveTail: Promise.resolve() },
          busy: false, conflict: undefined, recoveryConfirmation: false,
          error: draftChanged ? '已重新载入其他入口更新的草稿，请检查后再决定是否放弃' : '',
        } : current)
      setDraftPreview(undefined)
    } catch (caught) {
      if (sameTarget()) setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
        ? { ...current, busy: false, ...arkmeRecordReeditFailure(caught) } : current)
    } finally {
      target.persisted.exclusive = false
      updateRecordReeditCandidate(target, current => current.busy ? { ...current, busy: false } : current)
    }
  }, [updateRecordReeditCandidate])
  const openRecordReedit = useCallback(async (item: ArkmeTimelineItem) => {
    closeMessageMenu()
    if (source === undefined || !arkmeCanReeditTimelineMessage(item)) return
    const submission = reeditSubmissions.jobs.find(job => job.itemUid === item.itemUid)
    const activeLocalEdit = (authenticatedAccountKey ? recordReeditBackground.latest(authenticatedAccountKey, item.itemUid) : undefined)
      ?? (submission && (submission.state !== 'committed' || !recordReeditProjectionSettled(item, submission)) ? submission : undefined)
    const focusReeditEnd = (generation: number) => setEditedComposerSelection({
      scope: composerAsyncScopeRef.current,
      reeditGeneration: generation,
      request: { atEnd: true },
    })
    const previous = recordReeditComposerRef.current
    if (previous !== undefined) {
      if (previous.accountKey === authenticatedAccountKey && previous.sourceKey === arkmeSourceIdentityKey(source)
        && previous.item.itemUid === item.itemUid && (previous.snapshot || previous.loading)) {
        focusReeditEnd(previous.generation)
        return
      }
      persistRecordReeditBeforeContextExit(previous, () => true)
    }
    const generation = ++recordReeditGenerationRef.current
    const retainedCandidate = findRecordReeditCandidate({ accountKey: authenticatedAccountKey,
      sourceKey: arkmeSourceIdentityKey(source), sourceRef: source.sourceRef }, item.itemUid)
    const retained = retainedCandidate?.persisted.exclusive ? undefined : retainedCandidate
    const baselineItem = activeLocalEdit ? items.find(candidate => candidate.itemUid === item.itemUid) ?? item : item
    const target: ArkmeRecordReeditComposerState = retained === undefined ? {
      generation,
      accountKey: authenticatedAccountKey,
      sourceKey: arkmeSourceIdentityKey(source),
      sourceRef: source.sourceRef,
      item: baselineItem,
      snapshot: undefined,
      title: activeLocalEdit?.title ?? item.title,
      textContent: activeLocalEdit?.textContent ?? item.textContent,
      mentions: activeLocalEdit?.mentions ?? [],
      attachments: activeLocalEdit?.attachments ?? [],
      persisted: { candidateKey: arkmeRecordReeditCandidateKey(item.title, item.textContent, [], item.textFormat), draftRevision: 0, saveTail: Promise.resolve(),
        ...((activeLocalEdit?.baseVersion ?? item.recordVersion ?? item.version ?? 0) > 0 ? { expectedVersion: activeLocalEdit?.baseVersion ?? item.recordVersion ?? item.version! } : {}),
        ...(activeLocalEdit ? { preserveInput: true } : {}) },
      loading: true,
      busy: false,
      error: '',
    } : { ...retained, generation }
    arkmeComposerDraftStore.setExtensionTarget(composerDraftKey, undefined)
    setAddMenuOpen(false)
    setHashTagTrigger(undefined)
    activeHashTagStartRef.current = undefined
    dismissedHashTagStartRef.current = undefined
    setMentionTrigger(undefined)
    setDraftPreview(undefined)
    setDrawer(undefined)
    setRecordReeditComposer(target)
    focusReeditEnd(generation)
    if (retained?.snapshot !== undefined || retained?.loading && retained.persisted.readiness) return
    target.persisted.readiness = withArkmeReadDeadline(signal => callArkme<ArkmeRecordReeditEditorSnapshot>('source.record-reedit.detail', {
      sourceRef: source.sourceRef, itemUid: item.itemUid,
    }, signal)).then(snapshot => {
      if (target.accountKey !== arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth)) throw new Error('账号已切换，请重新打开编辑')
      const title = snapshot.draft?.title ?? snapshot.title
      const text = snapshot.draft?.textContent ?? snapshot.textContent
      const mentions = snapshot.draft?.mentions ?? snapshot.mentions ?? []
      const attachments = snapshot.draft?.attachments ?? snapshot.attachments ?? []
      target.persisted.candidateKey = arkmeRecordReeditCandidateKey(title, text, attachments, snapshot.textFormat ?? item.textFormat, mentions)
      target.persisted.draftRevision = snapshot.draft?.draftRevision ?? 0
      return snapshot
    })
    try {
      const snapshot = await target.persisted.readiness
      const draftMatchesActiveEdit = activeLocalEdit !== undefined && snapshot.draft !== undefined
        && snapshot.draft.textContent === activeLocalEdit.textContent
        && (snapshot.draft.title ?? '') === (activeLocalEdit.title ?? '')
        && JSON.stringify((snapshot.draft.attachments ?? []).map(a => a.selection)) === JSON.stringify((activeLocalEdit.attachments ?? []).map(a => a.selection))
        && JSON.stringify(snapshot.draft.mentions ?? []) === JSON.stringify(activeLocalEdit.mentions ?? [])
      updateRecordReeditCandidate(target, current => {
        if (activeLocalEdit !== undefined && snapshot.draft !== undefined && !draftMatchesActiveEdit
          && current.textContent === activeLocalEdit.textContent && current.title === activeLocalEdit.title) {
          current.persisted.preserveInput = false
          return hydrateRecordReeditEditor({ ...current, title: current.item.title, textContent: current.item.textContent }, snapshot)
        }
        return hydrateRecordReeditEditor(current, snapshot)
      })
      if (snapshot.draft !== undefined && !draftMatchesActiveEdit && sameArkmeRecordReeditSession(recordReeditComposerRef.current, target)) showMessageActionStatus('已恢复本机重新编辑草稿')
    } catch (caught) {
      updateRecordReeditCandidate(target, current => ({ ...current, loading: false, error: errorMessage(caught) }))
    }
  }, [authenticatedAccountKey, closeMessageMenu, composerDraftKey, persistRecordReeditBeforeContextExit, findRecordReeditCandidate, showMessageActionStatus, source, reeditSubmissions.jobs, updateRecordReeditCandidate, items])
  const closeMessageSnapshot = useCallback(() => {
    activeSnapshotSessionRef.current = 0
    snapshotRefreshControllerRef.current?.close()
    setSnapshot(undefined)
  }, [])
  useEffect(() => () => {
    activeSnapshotSessionRef.current = 0
    snapshotRefreshControllerRef.current?.close()
  }, [])
  const fetchMessageSnapshotDetail = useCallback((
    sourceRef: string,
    actionRef: string,
    signal: AbortSignal,
  ) => callArkme<ArkmeMessageSnapshotDetail>('source.message-snapshot.detail', {
    sourceRef,
    actionRef,
  }, signal), [])
  const openMessageSnapshot = useCallback((item: ArkmeTimelineItem, options?: { redacted?: boolean }) => {
    if (!activeConversationRef.current) return
    closeMessageMenu()
    snapshotRefreshControllerRef.current?.close()
    activeSnapshotSessionRef.current = ++snapshotSessionSeqRef.current
    void arkmeMicrophonePermissionState()
    const actionRef = arkmeTimelineMessageActionRef(item)
    const initialState = beginArkmeMessageSnapshotLoad(item, actionRef, options?.redacted === true)
    setSnapshot(initialState)
    if (source === undefined) {
      setSnapshot(current => applyArkmeMessageSnapshotError(current, actionRef, undefined, '当前对话不可用，请刷新后重试'))
      return
    }
    if (actionRef === '') {
      setSnapshot(current => applyArkmeMessageSnapshotError(current, actionRef, undefined, '快记详情引用无效，请刷新后重试'))
      return
    }
    const openedLiveSignal = arkmeMessageSnapshotLiveSignal({
      sourceIsChat,
      item: initialState.item,
      chatDelta: sourceIsChat ? arkmeChatTimelineDelta.getSnapshotForSource(conversationKey) : chatDelta,
      itemChangeVersion: sourceIsChat
        ? arkmeChatTimelineDelta.getItemChangeVersion(conversationKey, initialState.item.timelineItemKey ?? '')
        : 0,
      chatUiRevision: sourceIsChat ? arkmeUi.getRecordRevision() + arkmeUi.getChatRevision() : 0,
      sourceProjectionRevision: !sourceIsChat ? arkmeUi.getRecordRevision() + arkmeUi.getSelfPrivacyRevision() : 0,
    })
    snapshotRefreshController().open({
      sourceRef: source.sourceRef,
      actionRef,
      liveSignal: openedLiveSignal,
      fetchDetail: fetchMessageSnapshotDetail,
      isActive: () => activeConversationRef.current,
      onDetail: detail => {
        setSnapshot(current => applyArkmeMessageSnapshotDetail(current, actionRef, detail))
      },
      onError: caught => {
        setSnapshot(current => applyArkmeMessageSnapshotError(current, actionRef, caught, errorMessage(caught) || '请稍后重试'))
      },
      onTargetDeleted: closeMessageSnapshot,
    })
  }, [chatDelta, closeMessageMenu, closeMessageSnapshot, conversationKey, fetchMessageSnapshotDetail, source, sourceIsChat])
  const snapshotActionRef = snapshot?.actionRef
  const snapshotHasUnresolvedBackground = snapshot?.detail === undefined
    ? undefined
    : arkmeSnapshotHasUnresolvedBackground(snapshot.detail)
  const snapshotItemChangeVersion = sourceIsChat && snapshot !== undefined
    ? arkmeChatTimelineDelta.getItemChangeVersion(conversationKey, snapshot.item.timelineItemKey ?? '')
    : 0
  const snapshotLiveSignal = arkmeMessageSnapshotLiveSignal({
    sourceIsChat,
    item: snapshot?.item,
    chatDelta,
    itemChangeVersion: snapshotItemChangeVersion,
    chatUiRevision: conversationArrangementRevision,
    sourceProjectionRevision,
  })
  useEffect(() => {
    snapshotRefreshControllerRef.current?.observe({
      active: activeConversation,
      sourceRef: source?.sourceRef,
      actionRef: snapshotActionRef,
      liveSignal: snapshotLiveSignal,
      hasUnresolvedBackground: snapshotHasUnresolvedBackground,
      fetchDetail: fetchMessageSnapshotDetail,
      isActive: () => activeConversationRef.current,
      onDetail: detail => {
        if (snapshotActionRef === undefined) return
        setSnapshot(current => applyArkmeMessageSnapshotDetail(current, snapshotActionRef, detail))
      },
      onError: caught => {
        if (snapshotActionRef === undefined) return
        setSnapshot(current => applyArkmeMessageSnapshotError(current, snapshotActionRef, caught, errorMessage(caught) || '请稍后重试'))
      },
      onTargetDeleted: closeMessageSnapshot,
    })
  }, [
    activeConversation,
    closeMessageSnapshot,
    fetchMessageSnapshotDetail,
    snapshotActionRef,
    snapshotHasUnresolvedBackground,
    snapshotLiveSignal.broadSignal,
    snapshotLiveSignal.observedTargetItemSig,
    snapshotLiveSignal.targetDeleted,
    snapshotLiveSignal.targetSignal,
    source?.sourceRef,
  ])
  const openMessageReport = useCallback((item: ArkmeTimelineItem) => {
    if (!activeConversationRef.current) return
    closeMessageMenu()
    if (!source||!arkmeCanReportTimelineMessage(source, item)) return
    setMessageReportTarget({item,sourceRef:source.sourceRef})
  }, [closeMessageMenu, source])
  const openMessageWithdrawal = useCallback((item: ArkmeTimelineItem) => {
    if (!activeConversationRef.current) return
    closeMessageMenu()
    if (!source || unavailableRecalls.has(arkmeTimelineOccurrenceKey(item)) || !arkmeCanWithdrawTimelineMessage(source, item, groupSelfRole)) return
    const event = unifiedWindow?.events.find(event => event.kind === 'message' && item.timelineItemKey && event.item.timelineItemKey === item.timelineItemKey)
    const notice: ChatRecallNotice | undefined = event && item.timelineItemKey ? {
      eventId: event.eventId, source: event.source, occurredAtMillis: event.occurredAtMillis,
      orderTie: event.orderTie, kind: 'notice', contentStatus: 'available', text: '',
      recall: { own: item.isMe, timelineItemKey: item.timelineItemKey },
      recallSender: { isMe: item.isMe, senderName: item.senderName, ...(item.memberRef ? { memberRef: item.memberRef } : {}) },
    } : undefined
    setMessageWithdrawalTarget({ item, sourceRef: source.sourceRef, notice })
  }, [closeMessageMenu, groupSelfRole, source, unavailableRecalls, unifiedWindow])
  const openMessageMenu = useCallback((item: ArkmeTimelineItem, event: Pick<MouseEvent, 'preventDefault' | 'stopPropagation' | 'clientX' | 'clientY'>, anchor?: HTMLElement) => {
    const point = captureMessageContextMenu(event, anchor)
    const host = panelRef.current
    if (host === null || source === undefined) return

    const task = point.selectedText === undefined ? visibleFileTasks.find(task =>
      matchesFileSendTask(item, task) && (task.state === 'failed' || task.state === 'uncertain')) : undefined
    if (task && retryingFileTasks.has(task.taskRef)) return
    setMemberMenu(undefined)
    setMessageMenu({
      // The merge owner retains this key when an optimistic send gains its canonical occurrence.
      renderKey: conversationMessageRenderKey(item),
      anchor: anchor ?? host,
      ...point,
      ...(task ? { recoveryTaskRef: task.taskRef } : {}),
    })
  }, [visibleFileTasks, retryingFileTasks, source])
  const openFileRecoveryMenu = (item: ArkmeTimelineItem, task: ArkmeFileSendTask, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect()
    setMemberMenu(undefined)
    setMessageMenu({ renderKey: conversationMessageRenderKey(item), anchor, left: rect.right, top: rect.bottom,
      selectedText: undefined, recoveryTaskRef: task.taskRef })
  }
  const runFileRecovery = async (task: ArkmeFileSendTask, operation: 'retry' | 'reconcile' | 'discard') => {
    closeMessageMenu()
    if (!authenticatedAccountKey) return
    const scope = captureComposerAsyncScope()
    if (operation === 'discard' && task.state === 'uncertain'
      && !window.confirm(tr('发送结果仍未确认。清除记录不会撤回可能已发送的消息，是否继续？'))) return
    if (operation !== 'discard') setRetryingFileTasks(current => new Set(current).add(task.taskRef))
    try {
      const admission = visibleFileAdmissions.find(entry => entry.task.taskRef === task.taskRef)
      if (admission) {
        if (operation !== 'discard') {
          const recovered = await retryFileSendAdmission(admission, authenticatedAccountKey)
          if (sameComposerAsyncScope(scope)) fileTasks.accept(recovered)
        }
        forgetFileSendAdmissions(admission.scope, new Set([task.recordUid]))
      } else if (operation === 'discard') await callArkme('files.send.discard', { taskRef: task.taskRef })
      else {
        const recovered = await callArkme<ArkmeFileSendTask>(`files.send.${operation}`, { taskRef: task.taskRef })
        if (recovered?.taskRef && sameComposerAsyncScope(scope)) fileTasks.accept(recovered)
      }
    } catch (caught) {
      if (!(caught instanceof ArkmeClientError && caught.body.code === 'file-send-uncertain')) setError(errorMessage(caught))
    } finally {
      fileTasks.refresh()
      if (operation !== 'discard') setRetryingFileTasks(current => {
        const next = new Set(current)
        next.delete(task.taskRef)
        return next
      })
    }
  }
  const copyMessageTextValue = useCallback(async (text: string) => {
    closeMessageMenu()
    if (text === '') {
      showMessageActionStatus('暂无可复制文本')
      return
    }
    try {
      await arkmeCopyTextToClipboard(text)
      showMessageActionStatus('已复制')
    } catch (caught) {
      showMessageActionStatus(errorMessage(caught) || '复制失败，请稍后重试')
    }
  }, [closeMessageMenu, showMessageActionStatus])
  const copyMessageText = useCallback((item: ArkmeTimelineItem) => copyMessageTextValue(arkmeMessageCopyText(item)), [copyMessageTextValue])
  useEffect(() => {
    archivingRecordUidsRef.current.clear()
    setArchivingRecordUids(new Set())
  }, [authenticatedAccountKey, ui.authRevision])

  const archiveTimelineRecord = useCallback(async (item: ArkmeTimelineItem) => {
    closeMessageMenu()
    if (!source || source.kind !== 'topic' || archiveReadOnly || activeTopicArchive.state?.effectiveArchived === true) return
    const actionRef = arkmeTimelineMessageActionRef(item)
    if (!item.isMe || actionRef === '' || archivingRecordUidsRef.current.has(item.itemUid)) return
    const snapshotAuth = arkmeAuthStore.getSnapshot().auth
    const accountKey = arkmeAuthenticatedAccountKey(snapshotAuth)
    const startAuthRevision = arkmeUi.getSnapshot().authRevision
    if (!snapshotAuth || snapshotAuth.status !== 'authenticated' || snapshotAuth.userId === undefined || accountKey === undefined) return
    const targetSource = source
    const targetConversationKey = conversationKey
    const targetUid = item.itemUid
    archivingRecordUidsRef.current.add(targetUid)
    setArchivingRecordUids(new Set(archivingRecordUidsRef.current))

    // Immediate optimistic UX: trigger archive lift/fade motion, hide across current topic / parent / 全部,
    // and show confirmation right away while the 1-RTT high-priority write runs in the background.
    if (activeSourceKeyRef.current === targetConversationKey) {
      deletionMotionRef.current?.cancel()
      if (bodyRef.current) {
        deletionMotionRef.current = captureMessageDeletion(bodyRef.current, candidate => candidate.itemUid === targetUid, 'archive')
      }
      setHighlightedTargetUid(current => current === targetUid ? '' : current)
      if (detailTarget?.itemUid === targetUid) {
        setDrawer(undefined)
        setDetailTarget({ itemUid: '' })
      }
      showMessageActionStatus(tr('已归档'))
    }
    const settleOptimistic = recordArchiveStore.beginOptimistic(accountKey, targetUid, true)

    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(new Error('timeout')) }, 30_000)
    const sameSession = () => arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === accountKey
      && arkmeUi.getSnapshot().authRevision === startAuthRevision
    try {
      await callArkme<import('../archive-contract.js').ArkmeRecordArchiveResult>(
        'archives.records.archive',
        { sourceRef: targetSource.sourceRef, messageActionRef: actionRef },
        controller.signal,
      )
      if (!sameSession()) {
        settleOptimistic(false)
        return
      }
      settleOptimistic(true)
      messageMerge.forget(targetConversationKey, [targetUid])
      let shouldBackfill = false
      const cached = conversationCacheRef.current.getTimeline(targetConversationKey)
      if (cached) {
        const remaining = cached.items.filter(candidate => candidate.itemUid !== targetUid)
        conversationCacheRef.current.storeTimeline(targetConversationKey, {
          ...cached,
          items: remaining,
        })
        shouldBackfill = cached.hasMore && remaining.length < 15
      }
      if (activeSourceKeyRef.current === targetConversationKey) {
        setTimelineView(current => {
          if (current.sourceKey !== targetConversationKey) return current
          const remaining = current.items.filter(candidate => candidate.itemUid !== targetUid)
          if (current.hasMore && remaining.length < 15) shouldBackfill = true
          return { ...current, items: remaining }
        })
      }
      recordArchiveStore.notifyChanged({
        scope: accountKey,
        sourceRef: targetSource.sourceRef,
        ...(targetSource.topicHierarchyKey === undefined ? {} : { topicHierarchyKey: targetSource.topicHierarchyKey }),
        recordUid: targetUid,
        archived: true,
      })
      if (item.selfTopic?.sourceRef && item.selfTopic.sourceRef !== targetSource.sourceRef) {
        recordArchiveStore.notifyChanged({
          scope: accountKey,
          sourceRef: item.selfTopic.sourceRef,
          topicHierarchyKey: item.selfTopic.topicHierarchyKey,
          recordUid: targetUid,
          archived: true,
        })
      }
      // Mark directory dirty lazily; Host SSE record projection invalidation reconciles other views without a reload storm.
      selfTopicDirectory(snapshotAuth.userId, snapshotAuth.environment).invalidate()
      if (shouldBackfill && activeSourceKeyRef.current === targetConversationKey) {
        void loadTimeline(undefined, true, 40, 'refresh').catch(() => undefined)
      }
    } catch (caught) {
      settleOptimistic(false)
      if (sameSession() && activeSourceKeyRef.current === targetConversationKey) {
        const mapped = recordArchiveErrorMessage(caught, 'archive')
        showMessageActionStatus(tr(mapped.message))
        if (mapped.conflict) {
          void loadTimeline(undefined, true, 40, 'refresh').catch(() => undefined)
        }
      }
    } finally {
      settleOptimistic(false)
      clearTimeout(timer)
      if (sameSession()) {
        archivingRecordUidsRef.current.delete(targetUid)
        setArchivingRecordUids(new Set(archivingRecordUidsRef.current))
      }
    }
  }, [activeTopicArchive.state?.effectiveArchived, archiveReadOnly, closeMessageMenu, conversationKey, detailTarget?.itemUid, loadTimeline, messageMerge, showMessageActionStatus, source])
  const copySelectedMessageText = useCallback(async () => {
    if (messageActionBusy !== undefined) return
    const item = selectedMessageItems[0]
    if (selectedMessageItems.length !== 1 || item === undefined) {
      showMessageActionStatus('请选择 1 条消息复制文本')
      return
    }
    const text = arkmeMessageCopyText(item)
    if (text === '') {
      showMessageActionStatus('暂无可复制文本')
      return
    }
    try {
      await arkmeCopyTextToClipboard(text)
      showMessageActionStatus('已复制')
    } catch (caught) {
      showMessageActionStatus(errorMessage(caught) || '复制失败，请稍后重试')
    }
  }, [messageActionBusy, selectedMessageItems, showMessageActionStatus])
  const copyMessageLink = useCallback(async (itemsToCopy: readonly ArkmeTimelineItem[]) => {
    if (source === undefined) return
    closeMessageMenu()
    if (messageActionBusy !== undefined) {
      showMessageActionStatus(messageActionBusy === 'copy-link' ? '正在生成链接' : '转发中', false)
      return
    }
    const sourceRef = source.sourceRef
    const sourceKey = conversationKey
    const actionRefs = itemsToCopy.map(arkmeTimelineMessageActionRef).filter(value => value !== '')
    if (actionRefs.length === 0 || actionRefs.length !== itemsToCopy.length) {
      showMessageActionStatus('当前消息暂不支持复制链接')
      return
    }
    if (itemsToCopy.length > 100) {
      showMessageActionStatus('最多选择 100 条消息执行此操作')
      return
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
    }, MESSAGE_ACTION_REQUEST_TIMEOUT_MS)
    setMessageActionBusy('copy-link')
    showMessageActionStatus('正在生成链接', false)
    setError('')
    try {
      const result = await callArkme<ArkmeMessageCopyLinkResult>('source.message-copy-link', {
        sourceRef,
        actionRefs,
      }, controller.signal)
      if (activeSourceKeyRef.current !== sourceKey) return
      await arkmeCopyTextToClipboard(result.url)
      if (activeSourceKeyRef.current !== sourceKey) return
      showMessageActionStatus('复制链接成功')
    } catch (caught) {
      if (activeSourceKeyRef.current === sourceKey) {
        showMessageActionStatus(controller.signal.aborted ? '复制链接失败，请稍后重试' : errorMessage(caught) || '复制链接失败，请稍后重试')
      }
    } finally {
      window.clearTimeout(timeout)
      setMessageActionBusy(undefined)
    }
  }, [closeMessageMenu, conversationKey, messageActionBusy, showMessageActionStatus, source])
  const loadMessageCopyLinkDetail = useCallback((sid: string, options: { preserveReady?: boolean } = {}) => {
    if (!activeConversationRef.current) return
    const normalizedSid = sid.trim()
    if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
      setCopyLinkDetail({ sid: normalizedSid, status: 'error', message: '链接暂不可用' })
      return
    }
    copyLinkDetailRequestRef.current?.abort()
    const controller = new AbortController()
    copyLinkDetailRequestRef.current = controller
    const timeout = window.setTimeout(() => {
      if (copyLinkDetailRequestRef.current !== controller || !activeConversationRef.current) return
      setCopyLinkDetail(current => current?.sid === normalizedSid
        ? options.preserveReady === true && current.status === 'ready'
          ? current
          : { sid: normalizedSid, status: 'error', message: '链接暂不可用' }
        : current)
      controller.abort()
    }, MESSAGE_ACTION_REQUEST_TIMEOUT_MS)
    if (options.preserveReady !== true) {
      setCopyLinkDetail({ sid: normalizedSid, status: 'loading' })
    } else {
      setCopyLinkDetail(current => current?.sid === normalizedSid && current.status === 'ready'
        ? current
        : { sid: normalizedSid, status: 'loading' })
    }
    void callArkme<ArkmeMessageCopyLinkResolveResult>('source.message-copy-link.resolve', { sid: normalizedSid }, controller.signal)
      .then(detail => {
        if (controller.signal.aborted || copyLinkDetailRequestRef.current !== controller || !activeConversationRef.current) return
        setCopyLinkDetail(current => current?.sid === normalizedSid
          ? { sid: normalizedSid, status: 'ready', detail }
          : current)
      })
      .catch(caught => {
        if (controller.signal.aborted || copyLinkDetailRequestRef.current !== controller || !activeConversationRef.current) return
        setCopyLinkDetail(current => current?.sid === normalizedSid
          ? options.preserveReady === true && current.status === 'ready'
            ? current
            : { sid: normalizedSid, status: 'error', message: errorMessage(caught) || '链接暂不可用' }
          : current)
      })
      .finally(() => {
        window.clearTimeout(timeout)
        if (copyLinkDetailRequestRef.current === controller) copyLinkDetailRequestRef.current = undefined
      })
  }, [])
  const closeMessageCopyLinkDetail = useCallback(() => {
    copyLinkDetailRequestRef.current?.abort()
    copyLinkDetailRequestRef.current = undefined
    copyLinkDetailScopeRef.current = { sending: false }
    setCopyLinkDetailSending(false)
    if (copyLinkRefreshTimerRef.current !== undefined) {
      window.clearTimeout(copyLinkRefreshTimerRef.current)
      copyLinkRefreshTimerRef.current = undefined
    }
    setDrawer(undefined)
    setCopyLinkDetail(undefined)
    setCopyLinkDetailDraft('')
    setCopyLinkDetailSendError('')
  }, [])
  const openMessageCopyLinkDetail = useCallback((sid: string) => {
    if (!activeConversationRef.current) return
    copyLinkDetailScopeRef.current = { sending: false }
    setCopyLinkDetailSending(false)
    if (copyLinkRefreshTimerRef.current !== undefined) {
      window.clearTimeout(copyLinkRefreshTimerRef.current)
      copyLinkRefreshTimerRef.current = undefined
    }
    closeMessageMenu()
    setMemberMenu(undefined)
    setCopyLinkDetailDraft('')
    setCopyLinkDetailSendError('')
    setDrawer('copyLink')
    loadMessageCopyLinkDetail(sid)
  }, [closeMessageMenu, loadMessageCopyLinkDetail])
  const shareCurrentCopyLinkDetail = useCallback(async () => {
    if (copyLinkDetail?.status !== 'ready') return
    try {
      await arkmeCopyTextToClipboard(copyLinkShareUrl(shareWebsite, copyLinkDetail.sid))
      showMessageActionStatus('已复制链接')
    } catch (caught) {
      showMessageActionStatus(errorMessage(caught) || '分享失败，请重试')
    }
  }, [copyLinkDetail, shareWebsite, showMessageActionStatus])
  const sendCopyLinkDetailThought = useCallback(async () => {
    const scope = copyLinkDetailScopeRef.current
    if (!activeConversationRef.current || copyLinkDetail?.status !== 'ready' || scope.sending) return
    const overlayGeneration = conversationOverlayScopeRef.current.generation
    const isCurrent = () => activeConversationRef.current
      && conversationOverlayScopeRef.current.generation === overlayGeneration
      && copyLinkDetailScopeRef.current === scope
    const target = copyLinkDetailExtensionTarget(copyLinkDetail.detail)
    if (target === undefined) {
      setCopyLinkDetailSendError('链接暂不可延展')
      return
    }
    const textContent = copyLinkDetailDraft.trim()
    if (textContent === '') return
    const recordUid = crypto.randomUUID()
    scope.sending = true
    setCopyLinkDetailSending(true)
    setCopyLinkDetailSendError('')
    try {
      const kind = copyLinkDetail.detail.items[target.itemIndex]?.sourceKind
      if (kind === 'private_chat' || kind === 'group_chat') await requirePhoneForSocialAction('发送消息')
      if (!isCurrent()) return
      await callArkme<ArkmeMessageCopyLinkExtendResult>('source.message-copy-link.extend', {
        sid: copyLinkDetail.sid,
        itemIndex: target.itemIndex,
        textContent,
        recordUid,
      })
      if (!isCurrent()) return
      setCopyLinkDetailDraft('')
      arkmeUi.chatChanged()
      copyLinkRefreshTimerRef.current = window.setTimeout(() => {
        copyLinkRefreshTimerRef.current = undefined
        if (!isCurrent()) return
        loadMessageCopyLinkDetail(copyLinkDetail.sid, { preserveReady: true })
      }, 550)
    } catch (caught) {
      if (isCurrent()) {
        setCopyLinkDetailSendError(errorMessage(caught) || '发送失败，请重试')
      }
    } finally {
      scope.sending = false
      if (isCurrent()) {
        setCopyLinkDetailSending(false)
      }
    }
  }, [
    copyLinkDetail,
    copyLinkDetailDraft,
    loadMessageCopyLinkDetail,
  ])
  const enterMessageSelectMode = useCallback((item: ArkmeTimelineItem) => {
    closeMessageMenu()
    if (source === undefined) {
      showMessageActionStatus('当前消息暂不支持多选')
      return
    }
    setAddMenuOpen(false)
    pendingComposerFocusDraftKeyRef.current = undefined
    const focused = typeof document === 'undefined' ? null : document.activeElement
    if (typeof HTMLElement !== 'undefined' && focused instanceof HTMLElement && composerRef.current?.contains(focused)) focused.blur()
    const body = bodyRef.current
    const anchorId = displayRows.find(row => row.kind === 'message' && arkmeTimelineOccurrenceKey(row.item) === arkmeTimelineOccurrenceKey(item))?.id
    const anchorOffset = body === null ? undefined : arkmeConversationAnchorOffset(body, anchorId)
    // Selection controls can reflow earlier messages. Let the timeline's viewport
    // owner restore the clicked occurrence instead of centering it or following the bottom.
    if (body !== null) pendingViewportRestoreRef.current = {
      sourceKey: timelineStateKey,
      viewport: {
        scrollTop: body.scrollTop,
        stickToBottom: false,
        ...(anchorId === undefined ? {} : { anchorId }),
        ...(anchorOffset === undefined ? {} : { anchorOffset }),
      },
    }
    setSelectMode({ sourceKey: conversationKey, selectedIds: new Set([arkmeTimelineOccurrenceKey(item)]) })
  }, [closeMessageMenu, conversationKey, displayRows, showMessageActionStatus, source, timelineStateKey])
  const commitMarqueeSelection = useCallback((keys: ReadonlySet<string>) => {
    if (source === undefined || messageActionBusy !== undefined) return
    const availableKeys = new Set(displayItems.map(arkmeTimelineOccurrenceKey))
    const covered = [...keys].filter(key => availableKeys.has(key))
    if (covered.length === 0) return
    closeMessageMenu()
    setAddMenuOpen(false)
    pendingComposerFocusDraftKeyRef.current = undefined
    const focused = typeof document === 'undefined' ? null : document.activeElement
    if (typeof HTMLElement !== 'undefined' && focused instanceof HTMLElement && composerRef.current?.contains(focused)) focused.blur()
    const body = bodyRef.current
    if (body !== null) pendingViewportRestoreRef.current = {
      sourceKey: timelineStateKey, viewport: arkmeConversationViewport(body, 'messages'),
    }
    setSelectMode(current => ({ sourceKey: conversationKey,
      selectedIds: new Set([...(current?.sourceKey === conversationKey ? current.selectedIds : []), ...covered]),
    }))
  }, [closeMessageMenu, conversationKey, displayItems, messageActionBusy, source, timelineStateKey])
  const toggleSelectedMessage = useCallback((item: ArkmeTimelineItem) => {
    if (source === undefined || messageActionBusy !== undefined) return
    setSelectMode(current => {
      const occurrenceKey = arkmeTimelineOccurrenceKey(item)
      if (current === undefined || current.sourceKey !== conversationKey) return { sourceKey: conversationKey, selectedIds: new Set([occurrenceKey]) }
      const selectedIds = new Set(current.selectedIds)
      if (selectedIds.has(occurrenceKey)) selectedIds.delete(occurrenceKey)
      else selectedIds.add(occurrenceKey)
      return { sourceKey: current.sourceKey, selectedIds }
    })
  }, [conversationKey, messageActionBusy, source])
  const openForwardTargetPicker = useCallback((itemsToForward: readonly ArkmeTimelineItem[] = selectedMessageItems) => {
    if (!activeConversationRef.current) return
    closeMessageMenu()
    // A local edit preview is not the saved content carried by its action ref.
    const savedItems = itemsToForward.map(item => {
      const saved = items.find(value => arkmeTimelineOccurrenceKey(value) === arkmeTimelineOccurrenceKey(item))
      return saved && projectRecordReedit(saved, reeditSubmissions.jobs) !== saved ? saved : item
    })
    const forwardableItems = savedItems.filter(item => arkmeTimelineMessageActionRef(item) !== '')
    if (source === undefined || forwardableItems.length === 0 || forwardableItems.length !== savedItems.length) {
      showMessageActionStatus('请选择要转发的快记')
      return
    }
    if (forwardableItems.length > 100) {
      showMessageActionStatus('最多选择 100 条快记')
      return
    }
    if (savedItems.some((saved, index) => saved !== itemsToForward[index])) {
      showMessageActionStatus('转发使用已保存内容，请核对预览；尚未同步的编辑不参与转发')
    }
    const sourceKey = conversationKey
    setForwardTargetPicker({
      sourceAttempt: new SourceForwardAttempt(source.sourceRef, forwardableItems.map(arkmeTimelineMessageActionRef), auth?.userId ?? 0, (command, signal) => callArkme<ArkmeSourceSendResult>('source.forward-messages', { ...command }, signal)),
      sourceKey,
      itemUids: forwardableItems.map(item => item.itemUid),
      items: [...forwardableItems],
      selectedTargetKeys: [],
      keyword: '',
      commentText: '',
      sendError: '',
    })
    forwardPickerScopeRef.current?.abort()
    const controller = new AbortController()
    forwardPickerScopeRef.current = controller
    forwardPickerOriginRef.current = sourceKey.startsWith('private_chat:') || sourceKey.startsWith('group_chat:') ? 'chat' : 'personal'
  }, [closeMessageMenu, conversationKey, items, reeditSubmissions.jobs, selectedMessageItems, showMessageActionStatus, source, auth?.userId])
  useEffect(() => {
    if (forwardPickerOpen) return
    forwardPickerScopeRef.current?.abort()
    forwardPickerScopeRef.current = undefined
    forwardPickerOriginRef.current = undefined
  }, [forwardPickerOpen])
  const toggleForwardTarget = useCallback((target: ArkmeSourceItem) => {
    if (forwardTargetPicker === undefined || messageActionBusy === 'forward') return
    const request = forwardPickerScopeRef.current
    const isCurrent = () => request !== undefined && !request.signal.aborted
      && forwardPickerScopeRef.current === request
      && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === authenticatedAccountKey
    const selected = forwardTargetPicker.selectedTargetKeys.includes(arkmeForwardTargetKey(target))
    if (!isCurrent()) return
    if (!selected && forwardTargetPicker.selectedTargetKeys.length >= MAX_FORWARD_TARGET_SELECTION) {
      showMessageActionStatus(tr("最多选择 {v0} 个转发对象", { v0: String(MAX_FORWARD_TARGET_SELECTION) }))
      return
    }
    setForwardTargetPicker(current => {
      if (current === undefined || current.items !== forwardTargetPicker.items) return current
      const key = arkmeForwardTargetKey(target)
      if (!forwardTargetsRef.current.some(item => arkmeForwardTargetKey(item) === key)) return current
      if (!selected && (current.selectedTargetKeys.includes(key) || current.selectedTargetKeys.length >= MAX_FORWARD_TARGET_SELECTION)) return current
      return { ...current, selectedTargetKeys: selected
        ? current.selectedTargetKeys.filter(value => value !== key)
        : [...current.selectedTargetKeys, key] }
    })
  }, [authenticatedAccountKey, forwardTargetPicker, forwardTargets, messageActionBusy, showMessageActionStatus])
  const forwardMessageItems = useCallback(async (
    itemsToForward: readonly ArkmeTimelineItem[],
    targetSources: readonly ArkmeSourceItem[],
    commentText = '',
  ) => {
    const native = forwardTargetPicker?.native
    if ((!native && (source === undefined || itemsToForward.length === 0)) || messageActionBusy !== undefined || forwardSubmissionScopeRef.current.sending) return
    const sourceRef = source?.sourceRef
    const sourceKey = conversationKey
    const actionRefs = itemsToForward.map(arkmeTimelineMessageActionRef).filter(value => value !== '')
    if ((!native && actionRefs.length === 0) || targetSources.length === 0) return
    const submissionScope = forwardSubmissionScopeRef.current
    submissionScope.sending = true
    const isCurrent = () => forwardSubmissionScopeRef.current === submissionScope
      && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === authenticatedAccountKey
      && (native ? nativeForwardRequestRef.current === native && !native.signal.aborted : activeSourceKeyRef.current === sourceKey)
    const normalizedCommentText = commentText.trim()
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
    }, MESSAGE_FORWARD_REQUEST_TIMEOUT_MS)
    const cancelNative = () => controller.abort()
    native?.signal.addEventListener('abort', cancelNative, { once: true })
    setMessageActionBusy('forward')
    showMessageActionStatus('转发中', false)
    setError('')
    setForwardTargetPicker(current => current === undefined ? current : { ...current, sendError: '' })
    try {
      const results = await Promise.allSettled(targetSources.map(async targetSource => {
        await requireDirectMessageSendAllowed(targetSource, controller.signal)
        if (!isCurrent()) controller.abort()
        controller.signal.throwIfAborted()
        const representation=forwardTargetPicker?.representations?.[arkmeForwardTargetKey(targetSource)]?.selection
        const fingerprint=JSON.stringify([sourceRef,actionRefs,targetSource.sourceRef,normalizedCommentText,representation??null])
        let command=submissionScope.commands.get(targetSource.sourceRef)
        if(!command||command.fingerprint!==fingerprint){command={fingerprint,recordUid:crypto.randomUUID(),relationUid:crypto.randomUUID(),sendAtMillis:Date.now()};submissionScope.commands.set(targetSource.sourceRef,command)}
        return {
          targetSource,
          result: native ? await native.delivery.send(targetSource, normalizedCommentText, controller.signal) : await callArkme<ArkmeSourceSendResult>('source.forward-messages', {
            sourceRef,
            targetSourceRef: targetSource.sourceRef,
            actionRefs,
            recordUid: command.recordUid,
            relationUid: command.relationUid,
            sendAtMillis:command.sendAtMillis,
            ...(representation?{representation}:{}),
            ...(normalizedCommentText === '' ? {} : { commentText: normalizedCommentText }),
          }, controller.signal),
        }
      }))
      if (!isCurrent()) return
      let successCount = 0
      let failureCount = 0
      let warningText = ''
      let needsTimelineRefresh = false
      for (const outcome of results) {
        if (outcome.status === 'rejected') {
          failureCount += 1
          continue
        }
        successCount += 1
        const { targetSource, result } = outcome.value
        if ((result.warningText ?? '') !== '') warningText = result.warningText ?? ''
        if (arkmeSourceIdentityKey(targetSource) === sourceKey) needsTimelineRefresh = true
      }
      if (successCount === 0) {
        const firstFailureMessage = results
          .find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
          ?.reason
        const message = controller.signal.aborted ? '转发失败，请稍后重试' : errorMessage(firstFailureMessage) || '发送失败，请重试'
        setForwardTargetPicker(current => current === undefined ? current : { ...current, sendError: message })
        showMessageActionStatus(message)
        return
      }
      const successfulTargets = results
        .filter((outcome): outcome is PromiseFulfilledResult<{ targetSource: ArkmeSourceItem; result: ArkmeSourceSendResult }> => outcome.status === 'fulfilled')
        .map(outcome => outcome.value.targetSource)
      if (native) {
        const retryTargets = results.flatMap((outcome, index) => outcome.status === 'rejected' || outcome.value.result.warningText
          ? [arkmeForwardTargetKey(targetSources[index]!)] : [])
        if (retryTargets.length) {
          const message = warningText || `已转发 ${successCount} 个目标，${failureCount} 个失败，可重试`
          setForwardTargetPicker(current => current?.native === native ? { ...current, selectedTargetKeys: retryTargets, sendError: message } : current)
          return
        }
        native.finish({ completed: true })
        setForwardTargetPicker(undefined)
        return
      }
      exitMessageSelectMode()
      setForwardTargetPicker(undefined)
      closeMessageMenu()
      showForwardSuccessFeedback(successfulTargets, successCount, failureCount)
      showMessageActionStatus(warningText)
      if (needsTimelineRefresh) await loadTimeline()
    } catch (caught) {
      if (isCurrent()) {
        const message = controller.signal.aborted ? '转发失败，请稍后重试' : errorMessage(caught) || '转发失败，请稍后重试'
        setForwardTargetPicker(current => current === undefined ? current : { ...current, sendError: message })
        showMessageActionStatus(message)
      }
    } finally {
      window.clearTimeout(timeout)
      native?.signal.removeEventListener('abort', cancelNative)
      submissionScope.sending = false
      if (forwardSubmissionScopeRef.current === submissionScope) setMessageActionBusy(undefined)
    }
  }, [authenticatedAccountKey, closeMessageMenu, conversationKey, exitMessageSelectMode, forwardTargetPicker, loadTimeline, messageActionBusy, showForwardSuccessFeedback, showMessageActionStatus, source])
  const confirmForwardTargets = useCallback(async () => {
    if (forwardTargetPicker === undefined) return
    if (!forwardTargetPicker.native && forwardTargetPicker.items.length === 0) {
      setForwardTargetPicker({ ...forwardTargetPicker, sendError: '请选择要转发的快记' })
      showMessageActionStatus('请选择要转发的快记')
      return
    }
    const targets = forwardTargetPicker.selectedTargetKeys
      .map(key => forwardTargets.find(item => arkmeForwardTargetKey(item) === key))
      .filter((item): item is ArkmeSourceItem => item !== undefined)
    if (targets.length === 0) {
      setForwardTargetPicker({ ...forwardTargetPicker, sendError: '请选择转发对象' })
      showMessageActionStatus('请选择转发对象')
      return
    }
    await forwardMessageItems(forwardPickerMessageItems, targets, forwardTargetPicker.commentText)
  }, [forwardMessageItems, forwardPickerMessageItems, forwardTargetPicker, forwardTargets, showMessageActionStatus])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const host = window as NativeCopyLinkWindow
    const entry = createNativeCopyLinkEntry(host, {
      isCurrentAccount: userId => Boolean(authenticatedAccountKey && authenticatedUserId === userId && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === authenticatedAccountKey),
      generate: (attempt, signal) => callArkme<ArkmeMessageCopyLinkResult>('native-chat.copy-link', { snapshot: attempt.snapshot, expectedUserId: attempt.userId }, signal),
      copyText: arkmeCopyTextToClipboard,
    })
    host[NATIVE_COPY_LINK_ENTRY] = entry
    return () => { if (host[NATIVE_COPY_LINK_ENTRY] === entry) delete host[NATIVE_COPY_LINK_ENTRY] }
  }, [authenticatedAccountKey, authenticatedUserId])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const host = window as NativeForwardWindow
    const entry: NativeForwardEntry = {
      async open(content, signal, caller) {
        const { snapshot, userId } = content
        if (host[NATIVE_FORWARD_ENTRY] !== entry || !isNativeForwardCaller(host, caller) || signal.aborted) throw new Error('DSH 对话已切换，请重新选择')
        if (!authenticatedAccountKey || authenticatedUserId !== userId || arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== authenticatedAccountKey) throw new Error('账号已变化，请重新选择')
        if (nativeForwardRequestRef.current || forwardPickerScopeRef.current || forwardSubmissionScopeRef.current.sending) throw new Error('请先完成当前转发')
        if (!snapshot.sessionId || !snapshot.messages.length || snapshot.messages.length > 100) throw new Error('请选择 1 至 100 条消息')
        const frozen = structuredClone(snapshot)
        return await new Promise<NativeForwardResult>(resolve => {
          let finished = false
          const cancel = () => {
            request.finish({ completed: false })
            setForwardTargetPicker(current => current?.native === request ? undefined : current)
          }
          const request: NativeForwardRequest = {
            preview: nativeForwardPreview(frozen), signal,
            delivery: content.delivery,
            finish(result) {
              if (finished) return
              finished = true
              signal.removeEventListener('abort', cancel)
              if (nativeForwardRequestRef.current === request) nativeForwardRequestRef.current = undefined
              resolve(result)
            },
          }
          nativeForwardRequestRef.current = request
          signal.addEventListener('abort', cancel, { once: true })
          forwardPickerScopeRef.current = new AbortController()
          forwardPickerOriginRef.current = 'native'
          setForwardTargetPicker({ native: request, sourceKey: '', items: [], itemUids: [], selectedTargetKeys: [], keyword: '', commentText: content.delivery.comment ?? '', sendError: '' })
        })
      },
    }
    host[NATIVE_FORWARD_ENTRY] = entry
    return () => {
      if (host[NATIVE_FORWARD_ENTRY] === entry) delete host[NATIVE_FORWARD_ENTRY]
      nativeForwardRequestRef.current?.finish({ completed: false })
    }
  }, [authenticatedAccountKey, authenticatedUserId])
  useEffect(() => registerLocalSnapshotForward((content, signal) => {
    if (signal.aborted || !authenticatedAccountKey || authenticatedUserId !== content.userId || arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== authenticatedAccountKey) throw new Error('账号已变化，请重新选择')
    if (nativeForwardRequestRef.current || forwardPickerScopeRef.current || forwardSubmissionScopeRef.current.sending) throw new Error('请先完成当前转发')
    return new Promise<NativeForwardResult>(resolve => {
      let finished = false
      const cancel = () => { request.finish({ completed: false }); setForwardTargetPicker(current => current?.native === request ? undefined : current) }
      const request: NativeForwardRequest = { preview: content.preview, signal, delivery: content.delivery, finish(result) {
        if (finished) return
        finished = true; signal.removeEventListener('abort', cancel)
        if (nativeForwardRequestRef.current === request) nativeForwardRequestRef.current = undefined
        resolve(result)
      } }
      nativeForwardRequestRef.current = request
      signal.addEventListener('abort', cancel, { once: true })
      forwardPickerScopeRef.current = new AbortController()
      forwardPickerOriginRef.current = 'native'
      setForwardTargetPicker({ native: request, sourceKey: '', items: [], itemUids: [], selectedTargetKeys: [], keyword: '', commentText: content.delivery.comment ?? '', sendError: '' })
    })
  }), [authenticatedAccountKey, authenticatedUserId])
  useEffect(() => {
    const request = nativeForwardRequestRef.current
    if (request && forwardTargetPicker?.native !== request) request.finish({ completed: false })
  }, [forwardTargetPicker])
  const { remember: rememberConversationViewport, cancelResume: cancelConversationResume, unreadAnchorId: resumedUnreadAnchorId } = useConversationViewport({
    // The loading placeholder has the right source key but no message geometry.
    // Restoring there would consume and overwrite the persisted history anchor.
    active: activeConversation && timelineLoadingKey !== conversationKey && (timelineError === '' || displayRows.length > 0),
    sourceKey: conversationKey,
    renderedSourceKey: timelineStateKey,
    bodyRef,
    store: conversationCacheRef.current,
    pendingRestore: pendingViewportRestoreRef,
    restoreIntent: viewportRestoreIntentRef,
    readState: sourceIsChat && conversationReadSource?.readSequence !== undefined ? {
      through: conversationReadSource.readSequence,
      latestSequence: Math.max(conversationReadSource.latestSequence ?? 0, chatDelta.latestSequence ?? 0, windowMessageSequence),
      window: unifiedWindow,
    } : undefined,
    navigationRevision: ui.conversationTarget?.revision,
  })
  useLayoutEffect(() => {
    if (!historyTimingEnabled) return
    return () => {
      pendingHistoryTiming.current = undefined
      for (const stop of historyObservers.current) stop()
    }
  }, [authenticatedAccountKey, conversationKey, activeConversation])
  useLayoutEffect(() => {
    const pending = pendingHistoryTiming.current
    const root = bodyRef.current
    if (!pending || !root || !activeConversation || timelineStateKey !== conversationKey || pending.window !== rawUnifiedWindow) return
    pendingHistoryTiming.current = undefined
    if (historyObservers.current.size >= 8) historyObservers.current.values().next().value?.()
    const stop = pending.sample.observe(root, pending.rows, () => historyObservers.current.delete(stop))
    historyObservers.current.add(stop)
  }, [activeConversation, conversationKey, rawUnifiedWindow, timelineStateKey])
  useConversationResizeAnchor(bodyRef, active && activeConversation ? conversationKey : undefined, endAccessoryRef, activeSelectMode !== undefined, recordsRef, viewportRestoreIntentRef)
  // Run after viewport restoration, before paint, so survivor motion starts at
  // the position the user actually saw rather than a stale scroll offset.
  useLayoutEffect(() => {
    const latest = recordMutationSnapshot.receipts.at(-1)
    if (latest?.phase === 'failed' || latest?.phase === 'uncertain') deletionMotionRef.current?.cancel()
    else deletionMotionRef.current?.afterRemoval()
  })
  const bottomVisibility = useScrollBottomVisibility(bodyRef, recordsRef, active && activeConversation, displayRows)
  const getCalendarReadingDate = useCallback(() => {
    if (!activeConversation || timelineStateKey !== conversationKey) return undefined
    return arkmeConversationReadingDate(bodyRef.current, [
      ...interwovenWindow.prelude.map(item => ({ id: `moment:${item.momentId}`, kind: 'moment', occurredAtMillis: item.occurredAtMillis })),
      ...displayRows,
    ], displayTimeZone)
  }, [activeConversation, timelineStateKey, conversationKey, displayRows, interwovenWindow.prelude, displayTimeZone])
  useEffect(() => {
    if (conversationMiniAppPanel !== 'calendar') {
      setSidebarReadingDate(undefined)
      return
    }
    const sync = () => {
      const next = getCalendarReadingDate()
      setSidebarReadingDate(prev => (prev === next ? prev : next))
    }
    sync()
    const el = bodyRef.current
    if (!el) return
    let rafId = 0
    const onScroll = () => {
      if (rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        sync()
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [conversationMiniAppPanel, getCalendarReadingDate])
  const updateScrollAffordances = useConversationScrollFrame(`${authenticatedAccountKey}:${conversationKey}:${activeConversation}`, () => {
    bottomVisibility.measure()
    maybePreloadNewerRef.current()
  })
  const readLoadedTail = !!unifiedWindow?.complete && !newerHasMore && !newerTailMissing && !!unifiedWindow.windowTokens.length && !timelineCache?.stale
    && unifiedWindow.sources.find(status => status.source === 'messages')?.status === 'ready'
  const loadedMessageSequences = useMemo(() => {
    const seqs: number[] = []
    for (const row of displayRows) {
      if (row.kind === 'message' && 'readSequence' in row && typeof row.readSequence === 'number' && Number.isSafeInteger(row.readSequence) && row.readSequence > 0) {
        seqs.push(row.readSequence)
      }
    }
    return seqs
  }, [displayRows])
  const confirmedReadSequence = conversationReadSource?.readSequence
  const unreadFallbackHasGap = useMemo(() => {
    const cachedGuard = activeConversation ? conversationCacheRef.current.getUnreadFallbackGuard(conversationKey) : undefined
    const guard = activeConversation && unreadFallbackGuard?.scope === visibleUnreadLocateKey
      ? unreadFallbackGuard
      : cachedGuard !== undefined ? { scope: visibleUnreadLocateKey, ...cachedGuard } : undefined
    if (guard === undefined) return false
    if (!isAuthoritativeUnreadCoverageWindow(unifiedWindow, timelineCache)) return true
    const effectiveThrough = guard.through ?? confirmedReadSequence
    if (effectiveThrough === undefined) return true
    if (loadedMessageSequences.length === 0) return true
    const maxLoaded = Math.max(...loadedMessageSequences)
    if (maxLoaded <= effectiveThrough) return false
    return maxLoaded > maxContiguousUnreadSequence(loadedMessageSequences, effectiveThrough)
  }, [activeConversation, conversationKey, unreadFallbackGuard, visibleUnreadLocateKey, unifiedWindow, timelineCache, confirmedReadSequence, loadedMessageSequences])
  const visibleReadScope = activeConversation && authenticated && sourceIsChat && timelineStateKey === conversationKey
    && timelineLoadingKey !== conversationKey && (timelineMode !== 'around' || unreadLocateReadScope.current === visibleUnreadLocateKey
      || readLoadedTail)
    && ui.conversationTarget === undefined && ui.conversationUnreadSelection === undefined && syncReset?.access !== 'restricted'
    && !unreadFallbackHasGap
    && !(unreadLocateBanner?.scopeKey === conversationKey && unreadLocateBanner.phase === 'locating')
    && restoringSavedViewportKey !== conversationKey
    && !unifiedWindow?.sources.some(status => status.source === 'messages' && status.status === 'gap')
    ? `${authenticatedAccountKey}:${conversationKey}` : undefined
  const marker = activeConversation && unreadMarker?.scope === visibleUnreadLocateKey ? unreadMarker : undefined
  const remainingUnread = activeConversation && sourceIsChat && syncReset?.access !== 'restricted'
    ? conversationReadSource?.unreadCount ?? 0 : 0
  const unreadCoverage = useMemo(() => {
    if (!visibleReadScope || confirmedReadSequence === undefined
      || unifiedWindow?.sources.find(status => status.source === 'messages')?.status !== 'ready'
      || !unifiedWindow.windowTokens.length) return undefined
    const coveredThrough = marker && marker.through <= confirmedReadSequence
      ? Math.max(confirmedReadSequence, marker.sequence - 1) : confirmedReadSequence
    return { ...buildConversationUnreadCoverage(displayRows.flatMap(row =>
      row.kind === 'message' && 'readSequence' in row && typeof row.readSequence === 'number' ? [{ readSequence: row.readSequence, item: row.item }] : []),
    coveredThrough), through: confirmedReadSequence }
  }, [visibleReadScope, displayRows, unifiedWindow, confirmedReadSequence, marker])

  const loadedTailReadSequence = useMemo(() => !readLoadedTail ? 0 : displayRows.reduce((sequence, row) =>
    row.kind === 'message' && isIncomingForRead(row.item) && 'readSequence' in row && typeof row.readSequence === 'number' && Number.isSafeInteger(row.readSequence)
      ? Math.max(sequence, row.readSequence) : sequence, 0), [displayRows, readLoadedTail])
  const measureVisibleRead = useVisibleMessageRead(visibleReadScope, bodyRef, recordsRef, displayRows,
    sequence => acknowledgeRead(sequence, unreadCoverage), loadedTailReadSequence)
  useEffect(() => { if (visibleReadScope) measureVisibleRead() },
    [visibleReadScope, conversationReadSource?.unreadCount, confirmedReadSequence, measureVisibleRead])
  useEffect(() => () => {
    firstUnreadRequest.current?.abort()
    firstUnreadRequest.current = undefined
    unreadLocalPreviewAbortRef.current?.abort()
    unreadLocalPreviewAbortRef.current = undefined
    unreadEntryInFlightRef.current = undefined
    unreadLocateReadScope.current = undefined
    unreadFallbackGuardRef.current = undefined
    unreadEntryAttempt.current = undefined
  }, [activeConversation, authenticatedAccountKey, conversationKey])
  useEffect(() => {
    if (ui.conversationTarget !== undefined) {
      firstUnreadRequest.current?.abort()
      if (!ui.conversationTarget.firstUnread) {
        unreadEntryInFlightRef.current = undefined
        pendingUnreadSyncResetLatestRef.current = undefined
      }
    }
  }, [ui.conversationTarget?.revision])
  useLayoutEffect(() => {
    setUnreadMarker(undefined)
    const restored = activeConversation ? conversationCacheRef.current.getUnreadFallbackGuard(conversationKey) : undefined
    const next = restored !== undefined ? { scope: visibleUnreadLocateKey, ...restored } : undefined
    unreadFallbackGuardRef.current = next
    setUnreadFallbackGuard(next)
  }, [activeConversation, conversationKey, visibleUnreadLocateKey])
  const markUnreadLocateUserScrolled = useCallback(() => {
    if (unreadLocateBannerRef.current?.scopeKey === conversationKey && unreadLocateBannerRef.current.phase === 'locating') {
      unreadLocateUserScrolledRef.current = { scopeKey: conversationKey, scrolled: true }
    }
  }, [conversationKey])
  const handleConversationScroll = useCallback(() => {
    // Capture synchronously: switching conversations before the next frame must
    // retain the outgoing reading position, never sample the replacement DOM.
    rememberConversationViewport()
    updateScrollAffordances()
    if (lastReadAckRef.current?.failed) lastReadAckRef.current = undefined
    measureVisibleRead()
  }, [rememberConversationViewport, updateScrollAffordances, measureVisibleRead])
  const returnToLatest = useCallback(async () => {
    cancelConversationResume()
    setCalendarMomentWindow(undefined)
    const body = bodyRef.current
    if (body === null || !activeConversation || timelineStateKey !== conversationKey) return
    const unreadFrontier = remainingUnread > 0
      ? Math.max(getConversationReadSource()?.latestSequence ?? 0, knownLatestSequence) || undefined
      : undefined
    // A directory update can lead the message window even when it has no newer cursor.
    const unreadTailMissing = unreadFrontier !== undefined && unreadFrontier > (rawUnifiedWindow
      ? windowMessageSequence : rawItems.reduce((latest, item) => Math.max(latest, item.sequence ?? 0), 0))
    if (timelineMode === 'around' || newerHasMore || unreadTailMissing || conversationTargetAbortRef.current !== undefined) {
      await loadTimeline(undefined, false, 40, 'return-to-latest')
      return
    }
    const target = arkmeUi.getSnapshot().conversationTarget
    if (target !== undefined) {
      timelineWindowRevisionRef.current += 1
      for (const request of timelineRequestsRef.current.values()) request.controller.abort()
      timelineRequestsRef.current.clear()
      pendingConversationTargetLocateRef.current = undefined
      olderLoadRef.current = { preload: new ConversationHistoryPreload(), error: '' }
      newerPreloadRef.current = new ConversationHistoryPreload()
      newerTailCatchupRef.current = undefined
      pendingNewerAfterRefreshRef.current = undefined
      pendingManualNewerRef.current = undefined
      setLoadingOlder(false)
      setLoadingNewer(false)
      arkmeUi.consumeConversationTarget(target.revision)
    }
    // Loaded latest window: no read request and no change to the 80px auto-follow policy.
    followConversationBottom(body, false, 'instant')
    conversationCacheRef.current.storeViewport(timelineStateKey, arkmeConversationViewport(body))
    setHighlightedTargetUid('')
    bottomVisibility.measure()
  }, [activeConversation, bottomVisibility.measure, conversationKey, getConversationReadSource, knownLatestSequence, loadTimeline, newerHasMore,
    rawItems, rawUnifiedWindow, remainingUnread, timelineMode, timelineStateKey, windowMessageSequence, cancelConversationResume])
  const detailGroupTarget = useMemo(
    () => detailState?.kind === 'success'
      ? resolveInterwovenGroupTarget(chatDirectory.sources, detailState.detail.groupName)
      : undefined,
    [chatDirectory, detailState],
  )
  const showMessageAvatars = arkmeSourceShowsMessageAvatars(source)
  const surfaceTitle = ui.mode === 'recording-favorites' ? tr('我收藏的录音') : ui.mode === 'recordings' ? '全天候录音'
    : ui.mode === 'arrangements' ? tr('安排')
    : ui.mode === 'recognized-speakers' ? '已识别说话人'
    : ui.mode === 'calls' ? '通话'
    : ui.mode === 'explore' ? '探索'
    : ui.mode === 'world' ? '世界'
    : ui.mode === 'search' ? '搜索'
    : ui.mode === 'extensions' ? '市集'
    : ui.mode === 'notifications' ? '通知'
    : ui.mode === 'voiceprint' ? '声纹管理'
    : ui.mode === 'wechat-import' ? '微信导入'
    : ui.mode === 'arko' || ui.mode === 'arko-home' ? 'Arko'
    : conversationBackdropVisible ? arkmeSourceDestinationLabel(selectedSource)
    : 'Arkme'
  const arkoContentVisible = authView === 'content' && (ui.mode === 'arko' || ui.mode === 'arko-home')
  const utilityContentVisible = authView === 'content'
    && (ui.mode === 'explore' || ui.mode === 'recordings' || ui.mode === 'recording-favorites' || ui.mode === 'arrangements' || ui.mode === 'recognized-speakers' || ui.mode === 'world' || ui.mode === 'search' || ui.mode === 'extensions' || ui.mode === 'notifications'
      || ui.mode === 'voiceprint' || ui.mode === 'calls' || ui.mode === 'wechat-import')
  const composerPlaceholder = arkmeComposerPlaceholderText(
    arkmeComposerPlaceholderTargetForSource(selectedSource, conversationMemberSnapshot.complete && conversationMemberSnapshot.error === undefined ? conversationMembers.length : 0),
  ) + (selectedTeamIdentity ? ` · ${tr('我 · {v0}团队', { v0: selectedTeamIdentity.team.name })}` : '')
  const effectiveComposerPlaceholder = activeRecordReeditComposer !== undefined
    ? '重新编辑快记…'
    : directAdmission.blocked ? directAdmission.message
    : composerExtensionTarget === undefined
      ? composerPlaceholder
      : tr("发送到「{v0}」…", { v0: source?.displayName ?? '' })
  const activeComposerTargetItem = activeRecordReeditComposer === undefined
    ? composerExtensionTarget?.item
    : {
      ...activeRecordReeditComposer.item,
      title: activeRecordReeditComposer.snapshot?.title ?? activeRecordReeditComposer.item.title,
      textContent: activeRecordReeditComposer.snapshot?.textContent ?? activeRecordReeditComposer.item.textContent,
    }
  const composerHasTarget = activeComposerTargetItem !== undefined
  // The desktop hint sits above the bordered input card. Keep its reserved
  // space outside that card so fading it never adds blank space above the text.
  const destinationName = source?.displayName ?? ''
  const destinationMemberCount = source?.kind === 'group_chat'
    ? arkmeComposerGroupMemberCount(conversationMemberSnapshot.complete && conversationMemberSnapshot.error === undefined
      ? conversationMembers.length : 0, source.groupAvatar?.memberCount)
    : undefined
  // Reserve the stats line even for an empty, unfocused self/topic draft so
  // focus changes cannot resize the message viewport and shift its scroll anchor.
  const composerInfoRow = <ArkmeComposerInfoRow focused={composerInputFocused}
    variant={source?.kind === 'private_chat' ? 'direct' : source?.kind === 'group_chat' ? 'group' : 'self'}
    {...(sourceIsChat ? { destination: destinationName } : {})}
    {...(destinationMemberCount === undefined ? {} : { memberCount: destinationMemberCount })}
    shortcuts={sourceIsChat && source ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <ArkmeConversationArrangements key={`${authenticatedAccountKey}:${source.sourceKey ?? source.sourceRef}`}
        source={source} accountScope={authenticatedAccountKey ?? ''} active={active && activeConversation} refreshRevision={conversationArrangementRevision} />
      {source.kind === 'private_chat' && source.privacyLocked !== true && authenticatedAccountKey && <ArkmeConversationMiniAppStrip
        accountKey={authenticatedAccountKey}
        active={active && activeConversation}
        kind="direct"
        sourceRef={source.sourceRef}
        {...(sidebarMiniApp ? { activeExtensionId: sidebarMiniApp.extensionId } : {})}
        onOpenSidebar={(item) => {
          if (sidebarMiniApp?.extensionId === item.extensionId) {
            setSidebarMiniApp(undefined)
            return
          }
          activateContextPanel('miniapp-sidebar')
          setSidebarMiniApp(item)
        }}
      />}
    </div> : undefined}>
    <ArkmeComposerInputStats
      active={activeConversation}
      visible={composerStatsVisible}
      textLength={composerTextLength}
      {...(composerInputStartedAtMillis === undefined ? {} : { startedAtMillis: composerInputStartedAtMillis })}
      showsInputTime={composerShowsInputTime}
      onToggle={() => {
        const next = !composerShowsInputTime
        setComposerShowsInputTime(next)
        textareaRef.current?.focus()
      }}
    />
  </ArkmeComposerInfoRow>
  const effectiveConversationMiniApp = (() => {
    if (!activeConversation || source === undefined || !sourceIsChat || conversationMiniAppPanel === undefined) return undefined
    if (source.accessKind === 'team_delegation' || source.privacyLocked === true) return undefined
    const miniAppEnv = auth?.environment ?? authStoreSnapshot.config?.environment
    const pref = conversationMiniAppPanel === 'calendar'
      ? arkmeConversationCalendarMiniAppPref
      : arkmeConversationStatisticsMiniAppPref
    if (!pref.isEnabled(authenticatedAccountKey) || pref.isUninstalled(authenticatedAccountKey)) return undefined
    const extId = pref.resolveExtensionId(miniAppEnv)
    if (!extId) return undefined
    return { kind: conversationMiniAppPanel, extId }
  })()
  useEffect(() => {
    if (conversationMiniAppPanel !== undefined && effectiveConversationMiniApp === undefined) {
      setConversationMiniAppPanel(undefined)
    }
  }, [conversationMiniAppPanel, effectiveConversationMiniApp])

  const localNotificationBlockingOverlayOpen = addMenuOpen
    || longArticleCreating
    || articlePickerOpen
    || groupMembersOpen
    || drawer !== undefined
    || selectedMoment !== undefined
    || relatedMenuOpen
    || privateGroupCreateOpen
    || identityShareRequest?.accountScope === authenticatedAccountKey && identityShareRequest !== undefined
    || selfMenuOpen
    || conversationLocationOpen
    || offlineContextOpen
    || relatedPanelOpen
    || sidebarMiniApp !== undefined
    || effectiveConversationMiniApp !== undefined
    || relatedDetail !== undefined
    || memberMenu !== undefined
    || messageMenu !== undefined
    || snapshot !== undefined
    || messageReportTarget !== undefined
    || memberProfile !== undefined
    || memberEventProfile?.scope === memberEventScope
    || memberRecords !== undefined
    || forwardTargetPicker !== undefined

  const selfTour = useSendToSelfTour({
    root: panelRef,
    composer: textareaRef,
    auth,
    active: activeConversation && ui.mode === 'source' && isArkmeSelfWorkspaceSource(selectedSource),
    blocked: authView !== 'content' || busy || ui.webLoginDialogOpen === true
      || localNotificationBlockingOverlayOpen || activeSelectMode !== undefined || activeRecordReeditComposer !== undefined,
    deepLink: ui.conversationTarget !== undefined,
    notificationRevision: notificationActivationRevision,
  })

  useLayoutEffect(() => {
    const target = notificationActivation.source
    if (target === undefined || typeof document === 'undefined') return
    const revision = notificationActivation.revision
    const targetIdentity = arkmeSourceIdentityKey(target)
    let resolved = false
    let stopWatching: () => void = () => undefined
    const tryCommit = () => {
      const current = arkmeNotificationActivation.getSnapshot()
      if (resolved || current.revision !== revision || current.source === undefined
        || arkmeSourceIdentityKey(current.source) !== targetIdentity) {
        stopWatching()
        return
      }
      if (localNotificationBlockingOverlayOpen) return
      const ready = takeArkmeNotificationSurfaceCommit({
        store: arkmeNotificationActivation,
        revision,
        targetIdentity,
        activeConversation,
        sourceIdentity: conversationKey,
        panel: panelRef.current,
        documentScope: document,
      })
      if (ready === undefined) return
      resolved = true
      stopWatching()
      if (ready.activationId !== undefined) {
        void arkmeDesktopNotifications.completeActivationV2(ready.activationId, 'resolved')
      }
    }
    tryCommit()
    if (!resolved && typeof MutationObserver !== 'undefined' && document.body !== null) {
      stopWatching = observeArkmeNotificationBlockingOverlayChanges(document.body, tryCommit)
      // Close the race where a portal was removed between the first query and observer registration.
      tryCommit()
    }
    return stopWatching
  }, [
    activeConversation, conversationKey, localNotificationBlockingOverlayOpen,
    notificationActivation.navigationApplied, notificationActivation.revision,
    notificationActivation.source, notificationActivation.surfaceCommitted,
  ])

  const selfWorkspaceSelected = conversationBackdropVisible && isArkmeSelfWorkspaceSource(selectedSource)
  const selfTopicDirectoryOwner = authenticated && auth?.userId !== undefined
    && (selfWorkspaceSelected || selfTopicPreviewRequested)
    ? <ArkmeTopicDirectoryPopover
      key={`self-topic-directory:${auth.environment}:${String(auth.userId)}`}
      userId={auth.userId}
      environment={auth.environment}
      selectedSource={active && selfWorkspaceSelected ? selectedSource : undefined}
      trigger="none"
      onSelect={activateSelfSource}
      onSelectionRefreshed={updateSourceProjection}
      onSelectionInvalidated={invalidateTopicSelection}
      onSelfSourcesResolution={acceptSelfSourcesResolution}
      onCreateWarning={message => { showMessageActionStatus(message, false) }}
      onCreateTopicReady={open => { selfTopicCreateRef.current = open }}
      retryRevision={selfSourcesRetryRevision}
    />
    : null
  const selfTopicMenuOwner = authenticated && auth?.userId !== undefined
    ? <ArkmeSourceBreadcrumb
      key={`source-breadcrumb:${auth.environment}:${String(auth.userId)}`}
      userId={auth.userId}
      environment={auth.environment}
      selectedSource={selfWorkspaceSelected ? selectedSource : undefined}
      sources={selfSources}
      trigger={active && selfWorkspaceSelected ? 'visible' : 'none'}
      showRootTitle={false}
      topicArchiveState={activeTopicArchive.state}
      useControlledTopicArchiveState={activeConversation && source?.kind === 'topic' && selectedSource?.sourceRef === source.sourceRef && !archiveReadOnly}
      tourOpen={active && selfWorkspaceSelected ? selfTour.topicMenuOpen : undefined}
      loading={selfSourcesLoading || (selfTopicPreviewRequested && activeSelfSourcesResolution === undefined)}
      countsReady={activeSelfSourcesResolution?.status === 'ready' ? activeSelfSourcesResolution.complete : false}
      {...(selfSourcesError === undefined ? {} : { error: selfSourcesError })}
      onSelect={activateSelfSource}
      onSelectAggregate={activateSendToSelf}
      onOpen={() => { if (auth.userId !== undefined) void selfTopicDirectory(auth.userId, auth.environment).ensure() }}
      onCreateTopic={() => { selfTopicCreateRef.current?.() }}
      onCreateChildTopic={(parent, parentLevel) => { selfTopicCreateRef.current?.(parent, parentLevel) }}
      onRenameTopic={async (topic, title) => {
        const result = await callArkme<{ sourceRef: string; displayName: string }>('topic.rename', {
          sourceRef: topic.sourceRef,
          title,
        })
        if (auth.userId !== undefined) selfTopicDirectory(auth.userId, auth.environment).upsert({ ...topic, sourceRef: result.sourceRef, displayName: result.displayName })
        setSelfSourcesRetryRevision(value => value + 1)
        return { ...topic, sourceRef: result.sourceRef, displayName: result.displayName }
      }}
      onDissolveTopic={async (topic, parent, children, onProgress) => {
        const requestId = globalThis.crypto?.randomUUID?.() ?? `topic-dissolve-${String(Date.now())}`
        let polling = true
        const reportProgress = async () => {
          if (!polling) return
          const progress = await callArkme<ArkmeTopicDissolveTask | null>('topic.dissolve.status', { requestId })
          if (progress !== null) {
            onProgress(progress)
            publishActiveTopicDissolve(progress)
          }
        }
        const timer = globalThis.setInterval(() => { void reportProgress().catch(() => undefined) }, 250)
        try {
          await callArkme('topic.dissolve', {
            sourceRef: topic.sourceRef,
            ...(parent === undefined ? {} : { parentSourceRef: parent.sourceRef }),
            childSourceRefs: children.map(child => child.sourceRef),
            requestId,
            expectedRecordCount: Math.max(0, topic.recordCount ?? 0),
          })
          await reportProgress()
          setSelfSourcesRetryRevision(value => value + 1)
        } finally {
          polling = false
          globalThis.clearInterval(timer)
        }
      }}
      {...(activeTopicDissolve === undefined ? {} : { activeDissolve: activeTopicDissolve })}
      onRetry={() => { setSelfSourcesRetryRevision(value => value + 1) }}
      onMoveTopic={async (topic, currentParent, nextParent, insertBefore) => {
        await callArkme<ArkmeTopicHierarchyMoveResult>('topic.hierarchy.move', {
          sourceRef: topic.sourceRef,
          ...(currentParent === undefined ? {} : { currentParentSourceRef: currentParent.sourceRef }),
          ...(nextParent === undefined ? {} : { nextParentSourceRef: nextParent.sourceRef }),
          ...(insertBefore === undefined ? {} : { insertBeforeSourceRef: insertBefore.sourceRef }),
        })
        setSelfSourcesRetryRevision(value => value + 1)
      }}
    />
    : null

  const recordingImportOwner = authView === 'content' && authenticatedUserId !== undefined
    && authStoreSnapshot.config?.recordingWorkbenchEnabled !== false
    ? <ArkmeRecordingImportDialog
      key={`recording-import:${authenticatedAccountKey ?? 'unknown'}`}
      ref={recordingImportDialogRef}
      importPath={authStoreSnapshot.config?.recordingImportPath ?? '/arkme-self/api/recording/import'}
      defaultStartAtMillis={recordingImportDefaultStartAtMillis}
      currentUserId={authenticatedUserId}
      accountKey={authenticatedAccountKey ?? `prod:${authenticatedUserId}`}
      foreground={recordingImportForeground}
      onFeedbackChange={updateRecordingImportFeedback}
      onAccepted={() => { setRecordingRefreshRevision(value => value + 1) }}
    />
    : null

  const openWorldDetail = (item: ArkmeWorldFeedItem, timelineRecordRef: string) => {
    activateContextPanel('world')
    setWorldDetail({ timelineRecordRef, item })
  }

  const reconcileUncertainSend = useCallback(async (item: ArkmeTimelineItem) => {
    const uid = item.itemUid
    setReconcilingUncertainUids(current => {
      if (current.has(uid)) return current
      const next = new Set(current)
      next.add(uid)
      return next
    })
    try {
      await loadTimeline(undefined, true, 40, 'refresh')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setReconcilingUncertainUids(current => {
        if (!current.has(uid)) return current
        const next = new Set(current)
        next.delete(uid)
        return next
      })
    }
  }, [loadTimeline])

  const recoverUncertainSend = useCallback((item: ArkmeTimelineItem) => {
    if (activeRecordReeditComposer !== undefined || archiveReadOnly || directAdmission.blocked) return
    const snapshot = uncertainSendSnapshotsRef.current.get(item.itemUid)
    if (snapshot === undefined
      || snapshot.accountKey !== authenticatedAccountKey
      || snapshot.sourceKey !== conversationKey) return
    const localIdentity = {
      itemUid: snapshot.recordUid,
      isMe: true,
      ...(snapshot.relationUid === undefined ? {} : { timelineOrderTie: snapshot.relationUid }),
    }
    if (!matchesConversationSend(localIdentity, item)) return
    let recoveredTeamIdentity = snapshot.teamIdentity
    if (source?.kind === 'group_chat') {
      // Match recovery ownership via stable accountKey + sourceKey + draftKey (NOT rotating sourceRef),
      // then verify identity eligibility against the CURRENT sourceRef's ready group context.
      const expectedRecoveredDraftKey = baseComposerDraftKey === undefined
        ? undefined
        : snapshot.teamIdentity !== undefined && source.accessKind !== 'team_delegation'
          ? `${baseComposerDraftKey}:team:${snapshot.teamIdentity.team.key ?? snapshot.teamIdentity.team.jotmoId}`
          : baseComposerDraftKey
      if (expectedRecoveredDraftKey !== snapshot.draftKey) return
      const requiresGroupIdentityVerification = snapshot.teamIdentity !== undefined
        || (snapshot.speakAsPersonal === true && source.accessKind === 'team_delegation')
      if (requiresGroupIdentityVerification) {
        const latestState = teamGroupContextState.scope === teamIdentityScope ? teamGroupContextState.state : undefined
        if (latestState === undefined || latestState.refreshing) {
          setError(tr('正在核验发言身份，请稍后重试取回编辑'))
          return
        }
        if (latestState.error !== undefined || latestState.value?.state !== 'ready') {
          setError(tr('团队发言身份暂不可用，请核验后重试取回编辑'))
          return
        }
        const latestGroupContext = latestState.value
        if (snapshot.teamIdentity !== undefined) {
          const matchedFixed = teamIdentityMatches(latestGroupContext.fixedIdentity, snapshot.teamIdentity)
            ? latestGroupContext.fixedIdentity
            : undefined
          const matchedTeam = matchedFixed === undefined
            ? latestGroupContext.teams.find(team =>
              team.representation !== undefined
              && team.key === snapshot.teamIdentity!.team.key
              && team.jotmoId === snapshot.teamIdentity!.team.jotmoId
              && teamSelectionMatches(team.representation, snapshot.teamIdentity!.selection))
            : undefined
          const resolved = matchedFixed ?? (matchedTeam?.representation ? { team: matchedTeam, selection: matchedTeam.representation } : undefined)
          if (resolved === undefined) {
            setError(tr('原团队发言身份已失效，请重新选择后再编辑'))
            return
          }
          recoveredTeamIdentity = resolved
        } else if (snapshot.speakAsPersonal === true && source.accessKind === 'team_delegation' && latestGroupContext.canSpeakPersonal !== true) {
          setError(tr('原个人发言身份已失效，请核对后再试'))
          return
        }
      }
    } else if (snapshot.draftKey !== composerDraftKey) {
      return
    }
    const currentDraft = arkmeComposerDraftStore.get(snapshot.draftKey)
    const hasExistingDraft = hasComposerDraftContent(currentDraft)
    if (hasExistingDraft && !window.confirm(tr('输入框已有新内容，取回编辑将替换当前草稿，是否继续？'))) return
    uncertainSendSnapshotsRef.current.delete(item.itemUid)
    syncUncertainSendSnapshotUids()
    messageMerge.discardFailedSubmission(snapshot.sourceKey, snapshot.recordUid, snapshot.relationUid)
    removeUnconfirmedLocalSend(snapshot.sourceKey, localIdentity, { onlyWithFailure: true })
    if (source?.kind === 'group_chat') {
      setTeamIdentityState({
        scope: teamIdentityScope,
        ...(recoveredTeamIdentity !== undefined
          ? { value: recoveredTeamIdentity }
          : snapshot.speakAsPersonal === true
            ? { explicitPersonal: true }
            : {}),
      })
    }
    if (hasExistingDraft) arkmeComposerDraftStore.clear(snapshot.draftKey)
    recordInputCaptureOwner.restoreForRetry(snapshot.draftKey, snapshot.inputCapture, { replaceExisting: true })
    arkmeComposerDraftStore.restore(snapshot.draftKey, snapshot.draft)
    if (snapshot.role !== undefined) setSelectedSelfRole(snapshot.role)
    setError('')
    textareaRef.current?.focus()
  }, [activeRecordReeditComposer, archiveReadOnly, authenticatedAccountKey, baseComposerDraftKey, composerDraftKey, conversationKey, directAdmission.blocked, messageMerge, recordInputCaptureOwner, removeUnconfirmedLocalSend, source?.accessKind, source?.kind, syncUncertainSendSnapshotUids, teamGroupContextState.scope, teamGroupContextState.state, teamIdentityScope])

  const mediaRetryRefreshAtRef = useRef(0)
  useEffect(() => { mediaRetryRefreshAtRef.current = 0 }, [conversationKey])
  const retryMessageMedia = useCallback((attempt: number) => {
    // Attempt 1 lets Host media_ref_recovery re-sign directly; team delegation sourceBound refs
    // or a second manual retry refresh the current timeline window to obtain fresh handles.
    if (attempt < 2 && source?.accessKind !== 'team_delegation') return
    const now = Date.now()
    if (now - mediaRetryRefreshAtRef.current < 5_000) return
    mediaRetryRefreshAtRef.current = now
    void refreshCurrentWindow().catch(() => undefined)
  }, [refreshCurrentWindow, source?.accessKind])

  // Draft updates must not rebuild every loaded message. Event handlers read the
  // latest committed actions; render dependencies below contain only timeline facts.
  const timelineActionValues = { activateSelfSource, openChatMessage, openMemberEventProfile, openMemberHover, openMemberMenu, openMemberProfile, openBotHover, openBotMenu, openBotProfile, openMentionMemberProfile, openMessageCopyLinkDetail, openMessageMenu, openFileRecoveryMenu, openMomentDetail, openNoteDetail, openWorldDetail, openRecordReedit, reconcileUncertainSend, recoverUncertainSend, retryAiPolish, retryMessageMedia, toggleSelectedMessage, updateComposerText,
    openTimelineExtensionParent, refreshReedits: reeditSubmissions.refresh }
  const timelineActions = useRef(timelineActionValues)
  useLayoutEffect(() => { timelineActions.current = timelineActionValues })
  const timelineReediting = activeRecordReeditComposer !== undefined
  const timelineFileTasks = visibleFileTasks
  const timelineFileTasksByItem = useMemo(() => {
    const byItem = new Map<string, ArkmeFileSendTask[]>()
    for (const task of timelineFileTasks) {
      const uid = task.result?.itemUid ?? task.recordUid
      const tasks = byItem.get(uid)
      if (tasks) tasks.push(task)
      else byItem.set(uid, [task])
    }
    return byItem
  }, [timelineFileTasks])
  const messageMenuTask = messageMenu?.recoveryTaskRef === undefined ? undefined : timelineFileTasks.find(task =>
    task.taskRef === messageMenu.recoveryTaskRef && (task.state === 'failed' || task.state === 'uncertain'))
  const canRetryMessageMenuTask = messageMenuTask !== undefined && messageMenuTask.retryable !== false && !directAdmission.blocked
  useEffect(() => {
    if (messageMenu?.recoveryTaskRef !== undefined && messageMenuTask === undefined) closeMessageMenu()
  }, [messageMenu?.recoveryTaskRef, messageMenuTask, closeMessageMenu])
  const timelineReeditJobs = reeditSubmissions.jobs
  const renderMessageRow = useCallback((index: number) => {
    const rows = displayRowsRef.current
    const row = rows[index]
    if (source === undefined || row === undefined) return null
                const previous = index === 0 ? undefined : rows[index - 1]
                const startsDay = previous === undefined
                  || dayKey(previous.occurredAtMillis) !== dayKey(row.occurredAtMillis)
                if (row.kind === 'community-welcome') return <Fragment key={row.id}>
                  {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                  <li data-arkme-conversation-row={row.id}>
                  <ArkmeBetaCommunityWelcome title={row.title}
                    disabled={composerFilesDisabled || timelineReediting || archiveReadOnly}
                    onChoose={text => {
                      if (!composerDraftKey || composerFilesDisabled || timelineReediting || archiveReadOnly) return
                      const current = arkmeComposerDraftStore.get(composerDraftKey)
                      const previous = welcomeSuggestionRef.current
                      const suggestionKey = `${authenticatedAccountKey}:${composerDraftKey}`
                      const next = welcomeDraft(current.text, previous?.key === suggestionKey ? previous.text : undefined, text)
                      if (current.attachments.length === 0 && next !== current.text) {
                        timelineActions.current.updateComposerText(next)
                        welcomeSuggestionRef.current = { key: suggestionKey, text: next }
                      }
                      textareaRef.current?.focus()
                      const focusedEditor = document.activeElement
                      // The controlled editor renders the new draft after this click.
                      // Position the caret after that render, without stealing focus
                      // if the user has switched conversations or focused elsewhere.
                      requestAnimationFrame(() => {
                        const editor = textareaRef.current
                        if (!focusedEditor?.isConnected || document.activeElement !== focusedEditor || !editor || editor.disabled) return
                        editor.setSelectionRange(editor.value.length, editor.value.length)
                      })
                    }} />
                  </li>
                </Fragment>
                if (row.kind === 'member-event-gap') return <li key={row.id} data-arkme-member-event-gap={row.gapId} aria-hidden style={{height:1,width:'100%'}}/>
                if (row.kind === 'member-event') return <ArkmeMemberLeaveNotice key={row.id} rowId={row.id} systemRef={row.systemRef} event={row.item} onOpen={(...args) => timelineActions.current.openMemberEventProfile(...args)}/>
                if (row.kind === 'member-join') return <ArkmeMemberJoinNotice
                  key={row.id}
                  rowId={row.id}
                  systemRef={row.systemRef}
                  event={row.item}
                  membersByRef={conversationMemberByRef}
                  startsGroup={previous?.kind !== 'member-join'}
                  onOpenMember={(...args) => timelineActions.current.openMemberProfile(...args)}
                />
                if (row.kind === 'offline-context') return <Fragment key={row.id}>
                  {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                  <li data-arkme-conversation-row={row.id} data-offline-context-ref={row.entryRef} style={{ listStyle: 'none' }}><OfflineContextConnected entryRef={row.entryRef} revision={row.revision} title={row.title} source={source} relinkOptions={offlineRelinkOptions(displayItemsRef.current)} onChanged={() => { void loadTimeline(undefined, true, 40, 'refresh').catch(() => {}) }} /></li>
                </Fragment>
                if (row.kind === 'world-public') {
                  const worldMember = row.memberRef !== undefined
                    ? conversationMemberByRef.get(row.memberRef)
                    : row.isOwn === true ? selfConversationMember : undefined
                  const worldAvatarRef = row.isOwn === true
                    ? selfProfile?.avatarRef
                    : worldMember?.avatarRef || (source?.kind === 'private_chat' ? source.avatarRef : undefined)
                  return <Fragment key={row.id}>
                    {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                    <li data-arkme-conversation-row={row.id} style={{ listStyle: 'none' }}>
                      <ArkmeTimelinePublicNote
                        recordRef={row.recordRef}
                        authorName={row.authorName}
                        occurredAtMillis={row.occurredAtMillis}
                        isGroup={source?.kind === 'group_chat'}
                        isOwn={row.isOwn === true}
                        {...(worldMember?.displayName ? { memberName: worldMember.displayName } : {})}
                        {...(worldAvatarRef === undefined ? {} : { avatarRef: worldAvatarRef })}
                        showAvatar={showMessageAvatars}
                        accountKey={authenticatedAccountKey ?? ''}
                        selected={worldDetail?.timelineRecordRef === row.recordRef}
                        {...(source?.kind === 'private_chat' && row.isOwn !== true && source.peerUserId !== undefined && source.peerUserId > 0 ? {
                          onOpenAuthor: () => arkmeUi.showUserWorld({
                            userId: source.peerUserId!,
                            displayName: source.displayName || row.authorName || tr('即我用户'),
                            ...(source.avatarRef ? { avatarRef: source.avatarRef } : {}),
                          }),
                        } : {})}
                        onOpenDetail={(item, timelineRef) => timelineActions.current.openWorldDetail(item, timelineRef)}
                      />
                    </li>
                  </Fragment>
                }
                if (row.kind === 'notice' && row.recall) {
                  const detailRef = row.recall.snapshotRef
                  const memberRef = row.recallSender?.memberRef
                  const member = memberRef ? conversationMemberByRef.get(memberRef) : row.recall.own ? selfConversationMember : undefined
                  const sender = row.recall.own ? selfProfile?.displayName || tr('我')
                    : member?.displayName || row.recallSender?.senderName || source?.displayName || tr('对方')
                  const avatarRef = row.recall.own ? selfProfile?.avatarRef : member?.avatarRef || (source?.kind === 'private_chat' ? source.avatarRef : undefined)
                  const presentation = { isMe: row.recall.own, senderName: sender,
                    ...(memberRef ? { memberRef } : {}), ...(avatarRef ? { avatarRef } : {}) }
                  const memberTarget = messageMemberTarget(presentation, member)
                  const next = rows[index + 1]
                  const recallAvatarNode = showMessageAvatars ? <MessageAvatar label={sender}
                    {...(avatarRef ? { avatarRef } : {})} {...(memberTarget ? { member: memberTarget } : {})}
                    profileEnabled={source?.kind === 'group_chat' || (source?.kind === 'private_chat' && memberTarget?.isSelf === false)}
                    hoverEnabled={source?.kind === 'group_chat' || (source?.kind === 'private_chat' && memberTarget?.isSelf === false)}
                    onOpen={(...args) => timelineActions.current.openMemberProfile(...args)}
                    onContextMenu={(...args) => timelineActions.current.openMemberMenu(...args)}
                    onHover={(...args) => timelineActions.current.openMemberHover(...args)} /> : null
                  const showRecallPresence = recallAvatarNode !== null
                    && source?.kind === 'group_chat'
                    && source.accessKind !== 'team_delegation'
                    && !row.recall.own
                    && memberTarget !== undefined
                    && !memberTarget.isSelf
                  return <Fragment key={row.id}>
                    {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                    <li data-arkme-conversation-row={row.id} style={{ ...styles.row, ...(row.recall.own ? styles.rowMe : styles.rowOther) }}>
                      <ArkmeRecalledMessage own={row.recall.own} pending={row.recallPending} sentAt={row.occurredAtMillis}
                        bottomGap={!next || isSameDayConversationNotice(next, row.occurredAtMillis) ? 0 : undefined}
                        header={source?.kind === 'group_chat' && !row.recall.own ? <ArkmeTimelineMessageHeader item={presentation} /> : undefined}
                        avatar={showRecallPresence
                          ? <span style={{ position: 'relative', display: 'inline-flex', alignSelf: 'flex-start', flex: 'none' }}>
                              {recallAvatarNode}
                              <ArkmeGroupMemberPresenceDot
                                account={authenticatedAccountKey}
                                source={source}
                                memberRef={memberTarget.memberRef}
                                size={9}
                                ringColor={arkmeTheme.base}
                                style={{ pointerEvents: 'none' }}
                              />
                            </span>
                          : recallAvatarNode}
                        senderLabel={row.item.message} onDetail={detailRef && source && activeSelectMode === undefined
                          ? () => setRecallDetail({ scope: recallScope, target: { sourceRef: source.sourceRef, snapshotRef: detailRef } }) : undefined} />
                    </li>
                  </Fragment>
                }
                if (row.kind === 'notice' && row.recallPolicy && source) {
                  return <Fragment key={`${row.id}:${row.recallPolicy.status}`}>
                    {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                    <li data-arkme-conversation-row={row.id} style={source.kind === 'group_chat' ? arkmeConversationMessageLayout.notice : undefined}>
                      {source.kind === 'private_chat' ? <ArkmeRecallPolicyCard event={row.recallPolicy} sourceRef={source.sourceRef} participant={source.displayName} />
                        : recallPolicyUpdatedText(row.recallPolicy.mode)}
                    </li>
                  </Fragment>
                }
                if (row.kind === 'notice') return <Fragment key={row.id}>
                  {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                  <li data-arkme-conversation-row={row.id} data-arkme-system-anchor-ref={row.systemRef} style={arkmeConversationMessageLayout.notice}>{row.recallSender
                    ? row.recallSender.isMe ? tr('你撤回了一条消息') : tr('{v0}撤回了一条消息', { v0: arkmeTimelineMessageName(row.recallSender, selfProfile,
                      row.recallSender.memberRef ? conversationMemberByRef.get(row.recallSender.memberRef) : undefined) })
                    : row.item.message}
                    {row.retryContent && <button type="button" style={styles.linkButton} onClick={() => timelineRefreshScheduler.request(0)}>{tr('重试')}</button>}
                  </li>
                </Fragment>
                if (row.kind === 'moment') {
                  return <Fragment key={row.id}>
                    {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
                    <ArkmeInterwovenMentionCard moment={row.item} rowId={row.id} onOpen={(...args) => timelineActions.current.openMomentDetail(...args)}
                      highlighted={highlightedTargetUid === row.id} />
                  </Fragment>
                }
                const item = presentTimelineBotSender(personalExtensionParents.has(row.item.itemUid)
                  ? { ...row.item, extensionParent: personalExtensionParents.get(row.item.itemUid)! } : row.item, timelineBotPresentations)
                const selfTopicPresentation = arkmeTimelineSelfTopicPresentation(item, source, selfSources)
                const selfWorkspace = isArkmeSelfWorkspaceSource(source)
                // A self-role is only a presentation identity. Keep item.isMe as
                // the real author/permission fact, and choose the left lane here.
                const role = arkmeSelfRoleForPresentation(item, source.kind)
                const presentationIsMe = item.isMe && role === undefined
                const roleFallback = role === undefined ? undefined : arkmeSelfRoleAvatarFallback(role)
                const avatarProfile = selfProfile ?? (conversationBootstrap && conversationBootstrap.accountKey === authenticatedAccountKey
                  && conversationBootstrap.content?.selfAvatarRef ? {avatarRef: conversationBootstrap.content.selfAvatarRef} : undefined)
                const avatarRef = selfWorkspace
                  ? arkmePersonalAvatarRef(item, avatarProfile)
                  : arkmeTimelineAvatarRef(item, avatarProfile)
                const messageMember = messageMemberTarget(item, item.memberRef === undefined
                  ? (item.isMe ? selfConversationMember : undefined)
                  : conversationMemberByRef.get(item.memberRef))
                const messageHeader = presentationIsMe || source.kind === 'private_chat' ? null : <ArkmeTimelineMessageHeader
                  item={item}
                  {...(selfProfile === undefined ? {} : { profile: selfProfile })}
                  {...(source.kind === 'group_chat' && messageMember !== undefined ? { member: messageMember } : {})}
                />
                const polishStatus = aiPolishStatus(item)
                const selectedForAction = activeSelectMode?.selectedIds.has(arkmeTimelineOccurrenceKey(item)) === true
                const isForwardMessageCard = item.forwardRecords !== undefined
                const isSharedRecordingCard = item.sharedRecording !== undefined
                const isStructuredMessageCard = isForwardMessageCard || isSharedRecordingCard
                const isExtensionMessage = !isSharedRecordingCard && item.extensionParent !== undefined
                const personalMessageAvatar = showMessageAvatars && !isSharedRecordingCard
                  ? <MessageAvatar senderKind={item.senderKind} label={arkmeTimelineSenderName(item, selfProfile)}
                    {...(avatarRef === undefined ? {} : { avatarRef })}
                    {...(roleFallback === undefined ? {} : { fallback: roleFallback, label: `${role?.name ?? ''}的角色头像` })}
                    {...(messageMember === undefined ? {} : { member: messageMember })}
                    {...(source?.kind !== 'group_chat' || item.senderKind !== 'bot' ? {} : { bot: {
                      itemUid: item.itemUid, name: item.senderName,
                      ...(item.senderBotDirectoryKey === undefined ? {} : { directoryKey: item.senderBotDirectoryKey }),
                      ...(avatarRef === undefined ? {} : { avatarRef }),
                    } })}
                    profileEnabled={source?.kind === 'group_chat' || (source?.kind === 'private_chat' && messageMember?.isSelf === false)}
                    hoverEnabled={source.kind === 'group_chat' || (source.kind === 'private_chat' && messageMember?.isSelf === false)}
                    onOpen={(...args) => timelineActions.current.openMemberProfile(...args)}
                    onContextMenu={(...args) => timelineActions.current.openMemberMenu(...args)}
                    onHover={(...args) => timelineActions.current.openMemberHover(...args)}
                    onBotHover={(...args) => timelineActions.current.openBotHover(...args)}
                    onBotMenu={(...args) => timelineActions.current.openBotMenu(...args)}
                    onBotOpen={(...args) => timelineActions.current.openBotProfile(...args)}
                  />
                  : null
                const showGroupMessagePresence = personalMessageAvatar !== null
                  && item.representation === undefined
                  && source.kind === 'group_chat'
                  && source.accessKind !== 'team_delegation'
                  && !presentationIsMe
                  && item.senderKind !== 'bot'
                  && messageMember !== undefined
                  && !messageMember.isSelf
                const messageAvatar = personalMessageAvatar && item.representation
                  ? <span style={{ position: 'relative', display: 'inline-flex', alignSelf: 'flex-start' }}>
                    {personalMessageAvatar}<TeamRepresentationBadge value={item.representation} compact side={presentationIsMe ? 'left' : 'right'} />
                  </span>
                  : showGroupMessagePresence
                    ? <span style={{ position: 'relative', display: 'inline-flex', alignSelf: 'flex-start', flex: 'none' }}>
                      {personalMessageAvatar}
                      <ArkmeGroupMemberPresenceDot
                        account={authenticatedAccountKey}
                        source={source}
                        memberRef={messageMember.memberRef}
                        size={9}
                        ringColor={arkmeTheme.base}
                        style={{ pointerEvents: 'none' }}
                      />
                    </span>
                    : personalMessageAvatar
                const selectionAnchor = arkmeMessageSelectionAnchor(item)
                const isHighlighted = highlightedTargetUid === row.id || recordReeditHighlightUid === item.itemUid
                const next = rows[index + 1]
                const messageBottomGap = !next || isSameDayConversationNotice(next, item.sendAtMillis) ? 0 : isSharedRecordingCard ? 42 : 18
                return <Fragment key={conversationMessageRenderKey(item)}>
                  {startsDay && <li style={styles.date}><ArkmeConversationDate at={item.sendAtMillis} /></li>}
                  <li data-arkme-width-anchor={row.id} data-arkme-width-preview={(item.conversationPreview || item.textContent || item.title).slice(0, 320)}
                    data-arkme-width-avatar={avatarRef}
                    data-arkme-width-sender={role?.name ?? arkmeTimelineSenderName(item, selfProfile)}
                    data-arkme-width-sender-kind={item.senderKind ?? 'human'}
                    data-arkme-selection-key={arkmeTimelineOccurrenceKey(item)} data-arkme-conversation-row={row.id} data-arkme-message-item-uid={item.itemUid}
                    data-arkme-message-version={item.recordVersion ?? 0} data-arkme-message-sequence={item.sequence}
                    data-arkme-read-sequence={row.kind === 'message' && isIncomingForRead(row.item) && 'readSequence' in row ? row.readSequence : undefined}
                    data-arkme-message-owner-id={item.recordOwnerUserId}
                    aria-description={item.representation ? tr('代表{v0}发言', { v0: item.representation.name }) : undefined} style={{
                    ...styles.row,
                    ...(activeSelectMode === undefined
                      ? isSharedRecordingCard
                        ? styles.sharedRecordingRow
                        : presentationIsMe ? styles.rowMe : styles.rowOther
                      : selectionAnchor === 'avatar'
                        ? styles.rowSelectAvatarMode
                        : styles.rowSelectCardCenterMode),
                    ...(activeSelectMode !== undefined ? { marginBottom: messageBottomGap } : {}),
                    ...(selectedForAction ? styles.rowSelectedForAction : {}),
                    ...(isHighlighted ? styles.rowSearchTarget : {}),
                  }}
                    onClickCapture={event => {
                      if (activeSelectMode === undefined) return
                      if (!arkmeShouldToggleMessageSelectFromRowClick(event.target)) return
                      event.preventDefault()
                      event.stopPropagation()
                      timelineActions.current.toggleSelectedMessage(item)
                    }}
                  >
                    {isHighlighted && <span
                      key={`highlight:${conversationTargetLocatedRevisionRef.current}`}
                      aria-hidden="true"
                      data-arkme-highlight-backdrop="true"
                      style={{ ...styles.rowSearchTargetBackdrop, bottom: (activeSelectMode === undefined ? messageBottomGap : 0) - 6, ...(highlightedTargetUid === row.id && transientReactionHighlightRef.current ? { animation: 'arkme-reaction-highlight 2s ease-out both' } : {}) }}
                    />}
                    {activeSelectMode !== undefined && <ArkmeMessageSelectionControl
                      anchor={selectionAnchor}
                      checked={selectedForAction}
                      disabled={messageActionBusy !== undefined}
                      onToggle={() => { timelineActions.current.toggleSelectedMessage(item) }}
                    />}
                    <div
                      data-arkme-message-line={presentationIsMe && !isSharedRecordingCard ? 'self' : 'other'}
                      style={{
                      ...styles.messageLine,
                      ...(activeSelectMode !== undefined && selectionAnchor === 'avatar' ? styles.messageLineSelectAvatarMode : {}),
                      ...(presentationIsMe && !isSharedRecordingCard ? styles.messageLineMe : {}),
                      ...(isForwardMessageCard ? styles.forwardMessageLine : {}),
                      ...(isSharedRecordingCard ? styles.sharedRecordingMessageLine : {}),
                      ...(activeSelectMode !== undefined && selectionAnchor === 'card-center' ? styles.messageLineSelectCardCenterMode : {}),
                      // The viewport already supplies the gap above the composer.
                      marginBottom: activeSelectMode === undefined ? messageBottomGap : 0,
                    }}>
                      {!isExtensionMessage && messageAvatar}
                      <div style={{
                        ...styles.messageBody,
                        ...(presentationIsMe && !isSharedRecordingCard ? styles.messageBodyMe : {}),
                        ...(isForwardMessageCard ? styles.forwardMessageBody : {}),
                        ...(isSharedRecordingCard ? styles.sharedRecordingMessageBody : {}),
                      }}>
                        {!isSharedRecordingCard && !isExtensionMessage && messageHeader}
                        {(() => {
                          const reactionTarget = { resolveActor: resolveReactionActor, sourceKey: source.sourceKey, itemUid: item.itemUid, id: `${conversationKey}:${arkmeTimelineOccurrenceKey(item)}`, sourceRef: source.sourceRef, messageActionRef: item.messageActionRef ?? '', source: source.displayName, sourceKind: source.kind, text: item.textContent ?? '' }
                          const canReact = !!item.messageActionRef
                          const openMessageDetail = () => timelineActions.current.openNoteDetail(item)
                          const sendPlaceholder = item.isMe && !item.timelineEventId ? sendPlaceholders.get(item.itemUid) : undefined
                          const openMessageBubble = selfWorkspace ? openMessageDetail : () => timelineActions.current.openChatMessage(item)
                          const messageTimestamp = source && item.offlineContextMessageRef && offlineMessageLinks.has(item.offlineContextMessageRef)
                            ? <div className="arkme-offline-message-footer"><OfflineContextMessageLink onOpen={() => {
                              const entry = offlineMessageLinks.get(item.offlineContextMessageRef!)!
                              arkmeUi.showConversationTarget(source, entry.id, entry.startAtMillis, undefined, undefined, false, false, entry.id)
                            }} /><MessageQuoteThreadTimestamp item={item} /></div>
                            : <MessageQuoteThreadTimestamp item={item} />
                          const messageBubble = <ArkmeConversationMessageBubble
                            direction={role === undefined ? item.isMe ? 'self' : 'other' : 'self-role'}
                            role={sendPlaceholder ? undefined : "button"}
                            tabIndex={sendPlaceholder ? undefined : 0}
                            data-arkme-send-placeholder={sendPlaceholder}
                            style={{
                              ...(isSharedRecordingCard ? styles.sharedRecordingBubble : {}),
                              ...(isForwardMessageCard ? styles.forwardBubble : {}),
                              ...(item.callRecord ? arkmeCallRecordBubbleStyle(presentationIsMe) : {}),
                            }}
                            onClick={event => {
                              if (sendPlaceholder) return
                              // Portal clicks follow the React tree but do not belong to this bubble's DOM.
                              if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
                              if (event.target.closest('button,a,audio,video,input,select,textarea,[contenteditable],[role=link],[role=slider]')) return
                              if (window.getSelection()?.toString()) return
                              event.currentTarget.focus({ preventScroll: true })
                              openMessageBubble()
                            }}
                            onKeyDown={event => {
                              if (sendPlaceholder || event.target !== event.currentTarget) return
                              if (event.key !== 'Enter' && event.key !== ' ') return
                              event.preventDefault(); openMessageBubble()
                            }}
                            onContextMenu={event => { if (sendPlaceholder !== 'confirmed') timelineActions.current.openMessageMenu(item, event, event.currentTarget) }}
                            aria-label={sendPlaceholder ? item.textContent : item.callRecord ? '打开通话详情' : isSharedRecordingCard ? '打开录音详情' : tr("打开快记详情")}
                          ><MessageWorldPublicationBadge item={item} sourceRef={canPublishSelfNote(source, item) ? source.sourceRef : undefined} />{polishStatus !== '' && <span style={styles.polishMeta}>
                            {item.aiPolish?.state === 'failed' ? <button data-arkme-feedback="neutral"
                              type="button" style={styles.retry} onClick={event => { event.stopPropagation(); void timelineActions.current.retryAiPolish(item) }}
                            >{polishStatus}</button> : polishStatus}
                          </span>}
                            <ArkmeMessageContent
                              key={`message-content:${conversationOverlayKey}`}
                              sessionAttachmentPreview
                              attachmentNavigationKey={conversationMessageRenderKey(item)}
                              item={item}
                              mediaSelectionIsExplicit={reeditItems.has(item)}
                              onCallDetailOpen={videoUrl => { timelineActions.current.openNoteDetail(item, videoUrl) }}
                              sourceRef={source.sourceRef}
                              sourceIdentityKey={conversationKey}
                              sourceDisplayName={source.displayName}
                              highlightMentions
                              shareWebsite={shareWebsite}
                              onMessageCopyLinkOpen={(...args) => timelineActions.current.openMessageCopyLinkDetail(...args)}
                              onMentionClick={(...args) => timelineActions.current.openMentionMemberProfile(...args)}
                              isMentionClickable={mentionOpensMemberProfile}
                              onStickerForward={() => { openForwardTargetPicker([item]) }}
                              onLaunchStickerWorkshop={context => { arkmeStickerPackStore.openWorkshop(context) }}
                              onMediaRetry={(_block, attempt) => { timelineActions.current.retryMessageMedia(attempt) }}
                              onLongArticleUpdated={detail => {
                                setItems(current => current.map(candidate => candidate.itemUid === detail.itemUid
                                  ? {
                                    ...candidate,
                                    title: detail.title,
                                    textContent: detail.textContent,
                                    textFormat: detail.textFormat ?? 'plain',
                                    sendAtMillis: detail.sendAtMillis,
                                    updateAtMillis: detail.updateAtMillis,
                                    templateKind: 1,
                                    displayKind: 1,
                                    version: detail.version,
                                    recordDurationMillis: detail.recordDurationMillis,
                                    editDurationMillis: detail.editDurationMillis,
                                  }
                                  : candidate))
                              }}
                            />
                            {!isSharedRecordingCard && <ArkmeTimelineAgentSourceBadge item={item} />}
                            {canReact && authenticatedAccountKey && <ArkmeReactionSelections scope={authenticatedAccountKey} target={reactionTarget}
                              actorName={selfProfile?.displayName.trim() || selfProfile?.nickname.trim() || '我'}
                              actorGroupNickname={source.kind === 'group_chat' ? selfConversationMember?.memberName : undefined}
                              actorAvatarRef={selfProfile?.avatarRef}
                              onAdd={() => setReactionMenuRequest({ scope: authenticatedAccountKey, occurrenceKey: arkmeTimelineOccurrenceKey(item), toggle: true })} />}
                            {extensionSendTasks.filter(task => (task.result?.recordUid ?? task.recordUid) === item.itemUid).map(task => <DetailExtensionSendStatus key={task.recordUid} task={task} />)}
                            {timelineReeditJobs.filter(job => job.itemUid === item.itemUid && (job.state === 'failed' || job.state === 'uncertain')).map(job => <div key={job.submissionId} role="status" aria-label={tr("重新编辑保存状态")} style={styles.polishMeta}>
                              {job.state === 'failed' ? tr("保存失败：{v0}", { v0: job.error ?? '请恢复编辑后重试' }) : '保存结果待确认'}
                              {job.state === 'failed' && <button data-arkme-feedback="neutral" type="button" style={styles.retry} onClick={event => { event.stopPropagation(); void timelineActions.current.openRecordReedit(item) }}>{tr("恢复编辑")}</button>}
                              {job.state === 'uncertain' && <button data-arkme-feedback="neutral" type="button" style={styles.retry} onClick={event => { event.stopPropagation(); void timelineActions.current.refreshReedits(true).catch(caught => setError(errorMessage(caught))) }}>{tr("核对结果")}</button>}
                            </div>)}
                            {(selfWorkspace || sourceIsChat) && activeSelectMode === undefined
                              ? <RecordThoughtMessageFooter item={item} onOpen={openMessageDetail}>{messageTimestamp}</RecordThoughtMessageFooter>
                              : messageTimestamp}
                          </ArkmeConversationMessageBubble>
                          const messageFileTasks = timelineFileTasksByItem.get(item.itemUid)?.filter(task => matchesFileSendTask(item, task)) ?? []
                          const statusOnlyPlaceholder = sendPlaceholder === 'admission' || sendPlaceholder === 'attachment-recovery'
                          const chatSendAccessory = sourceIsChat && source.accessKind !== 'team_delegation'
                            && presentationIsMe && !statusOnlyPlaceholder
                          const pendingTask = chatSendAccessory ? messageFileTasks.find(task => task.result?.localState !== 'synced'
                            && (task.state === 'queued' || task.state === 'uploading' || task.state === 'sending'
                              || retryingFileTasks.has(task.taskRef))) : undefined
                          const defaultUnread = conversationMessageDefaultUnread(item)
                          const photoShowsProgress = item.contentBlocks?.some(block => block.kind === 'image'
                            && (block.attachmentState === 'pending' || block.uploadProgress && block.uploadProgress.phase !== 'ready'))
                          const sendingLabel = photoShowsProgress ? undefined : pendingTask
                            ? tr(pendingTask.state === 'queued' ? '等待发送' : '正在发送…')
                            : chatSendAccessory && !messageFileTasks.length && defaultUnread && item.status === 0
                              ? tr('正在发送…') : undefined
                          const hideReceipt = chatSendAccessory && messageFileTasks.some(task => task.state !== 'sent'
                            && task.result?.localState !== 'synced')
                          const fileSendStatus = messageFileTasks
                            .filter(task => task.state !== 'sent' && fileTaskShowsInlineStatus(task, statusOnlyPlaceholder ? undefined : item.contentBlocks)
                              && (task !== pendingTask || task.state === 'uploading' && task.fileRefs.length > 0))
                            .map(task => {
                              const working = retryingFileTasks.has(task.taskRef)
                              const needsRecovery = task.state === 'failed' || task.state === 'uncertain'
                              const compact = (selfWorkspace || sourceIsChat) && task.fileRefs.length === 0
                              if (compact && selfWorkspace && (!needsRecovery || working)) return null
                              const waiting = task.nextRetryAtMillis !== undefined
                              let statusText: string
                              if (working) statusText = tr(task.state === 'uncertain' ? '正在确认…' : '正在发送…')
                              else if (waiting) statusText = tr('等待重试')
                              else if (task.state === 'uncertain') statusText = tr('发送结果待确认')
                              else if (task.state === 'failed') statusText = tr(task.result && task.delivery === 'progressive' ? '附件上传失败，消息已发送' : '发送失败')
                              else if (task.state === 'queued') statusText = tr(task.fileRefs.length ? '等待上传' : '等待发送')
                              else statusText = tr(task.state === 'uploading' && task.fileRefs.length ? '正在上传' : '正在发送…')
                              return <ArkmeSendTaskStatus label={tr(task.fileRefs.length ? '附件发送状态' : '消息发送状态')} key={task.taskRef} state={task.state} own={presentationIsMe}>
                                {needsRecovery && !working
                                  ? <button type="button" aria-haspopup="menu" data-arkme-send-recovery-trigger
                                      aria-label={tr('{status}，打开消息操作', { status: statusText })} title={task.error ?? statusText}
                                      style={{ ...styles.fileTaskAction, color: task.state === 'failed' && !waiting ? arkmeTheme.danger : undefined }}
                                      onClick={event => {
                                        event.stopPropagation()
                                        timelineActions.current.openFileRecoveryMenu(item, task, event.currentTarget)
                                      }}>
                                      <WarningCircleIcon size={15} aria-hidden />{compact && !statusOnlyPlaceholder ? null : statusText}
                                    </button>
                                  : <span>{statusText}</span>}
                              </ArkmeSendTaskStatus>
                            })
                          if (statusOnlyPlaceholder) return <div data-arkme-send-placeholder={sendPlaceholder}>{fileSendStatus}</div>
                          const sendFailure = selfWorkspace && messageFileTasks.length ? undefined : conversationMessageSendFailure(item)
                          const uncertainReconciling = sendFailure?.state === 'uncertain' && reconcilingUncertainUids.has(item.itemUid)
                          const canRecoverFailedSend = sendFailure !== undefined && uncertainSendSnapshotUids.has(item.itemUid)
                          const textSendStatus = sendFailure && <ArkmeSendTaskStatus label={tr('消息发送状态')} state={sendFailure.state} own={presentationIsMe}>
                            {sendFailure.state === 'uncertain' ? tr('发送结果待确认') : tr('发送失败')}：{sendFailure.message}
                            {sendFailure.state === 'uncertain' && <>
                              {' '}
                              <button
                                data-arkme-feedback="neutral"
                                data-arkme-uncertain-reconcile="true"
                                type="button"
                                disabled={uncertainReconciling}
                                style={{ ...styles.retry, color: arkmeTheme.info, marginLeft: 6 }}
                                onClick={event => {
                                  event.stopPropagation()
                                  void timelineActions.current.reconcileUncertainSend(item)
                                }}
                              >
                                {tr(uncertainReconciling ? '核对中…' : '核对结果')}
                              </button>
                            </>}
                            {canRecoverFailedSend && <button
                              data-arkme-feedback="neutral"
                              data-arkme-uncertain-recover="true"
                              type="button"
                              disabled={uncertainReconciling || timelineReediting || archiveReadOnly || directAdmission.blocked}
                              style={{ ...styles.retry, color: arkmeTheme.text, marginLeft: 8 }}
                              onClick={event => {
                                event.stopPropagation()
                                timelineActions.current.recoverUncertainSend(item)
                              }}
                            >
                              {tr('取回编辑')}
                            </button>}
                          </ArkmeSendTaskStatus>
                          const auditStatusNode = !sendingLabel && !sendFailure
                            ? <ArkmeMessageAuditStatus source={source} item={item} own={presentationIsMe} />
                            : null
                          const messageContentLine = isSharedRecordingCard
                            ? messageBubble
                            : <ArkmeMessageReadReceiptLine
                              key={`read-receipt:${conversationOverlayKey}`}
                              source={source}
                              item={item}
                              defaultUnread={defaultUnread}
                              {...(sendingLabel === undefined ? {} : { sendingLabel })}
                              hideReceipt={hideReceipt}
                              wide={isStructuredMessageCard}
                              onOpenMember={(...args) => timelineActions.current.openMemberProfile(...args)}
                            >
                              {messageBubble}
                            </ArkmeMessageReadReceiptLine>
                          const topicBadge = selfTopicPresentation === undefined
                            ? null
                            : <ArkmeTimelineSelfTopicBadge
                                topic={selfTopicPresentation.topic}
                                {...(selfTopicPresentation.displayLabel === undefined ? {} : { displayLabel: selfTopicPresentation.displayLabel })}
                                onSelect={(...args) => timelineActions.current.activateSelfSource(...args)}
                              />
                          const reactionMessageLine = authenticatedAccountKey
                              ? <ArkmeReactionPreview
                                key={`reaction:${conversationKey}:${conversationMessageRenderKey(item)}`}
                                enabled={canReact && activeSelectMode === undefined}
                                isMe={presentationIsMe}
                                scope={authenticatedAccountKey}
                                openRequested={reactionMenuRequest?.scope === authenticatedAccountKey && reactionMenuRequest?.occurrenceKey === arkmeTimelineOccurrenceKey(item)}
                                toggleRequested={reactionMenuRequest?.toggle === true}
                                onOpenHandled={() => setReactionMenuRequest(undefined)}
                                target={reactionTarget}>{messageContentLine}</ArkmeReactionPreview> : messageContentLine
                          if (!isExtensionMessage || item.extensionParent === undefined) return <>
                            {reactionMessageLine}
                            {fileSendStatus}
                            {textSendStatus}
                            {auditStatusNode}
                            {topicBadge}
                          </>
                          return <div
                            data-arkme-extension-message-cluster="true"
                            style={{
                              ...styles.extensionMessageGroup,
                              ...(presentationIsMe ? styles.extensionMessageGroupMe : {}),
                            }}
                          >
                            <ArkmeExtensionParentPreview
                              parent={item.extensionParent}
                              isMe={presentationIsMe}
                              onSelect={() => {
                                if (item.extensionParent !== undefined) timelineActions.current.openTimelineExtensionParent(item.extensionParent, item)
                              }}
                            />
                            <div
                              data-arkme-extension-child-line="true"
                              style={{
                                ...styles.extensionChildLine,
                                ...(presentationIsMe ? styles.extensionChildLineMe : {}),
                              }}
                            >
                              {messageAvatar}
                              <div style={{
                                ...styles.extensionChildBody,
                                ...(presentationIsMe ? styles.extensionChildBodyMe : {}),
                              }}>
                                {messageHeader}
                                {reactionMessageLine}
                                {fileSendStatus}
                                {textSendStatus}
                                {auditStatusNode}
                                {topicBadge}
                              </div>
                            </div>
                          </div>
                        })()}
                      </div>
                    </div>
                  </li>
                </Fragment>
  }, [offlineMessageLinks, personalExtensionParents, source, selfSources, selfProfile, conversationBootstrap, selfConversationMember, conversationMemberByRef, resolveReactionActor,
    activeSelectMode, archiveReadOnly, authenticatedAccountKey, composerDraftKey, composerFilesDisabled, directAdmission.blocked,
    timelineReediting, conversationKey, conversationOverlayKey, timelineFileTasksByItem, retryingFileTasks, sendPlaceholders,
    highlightedTargetUid, mentionOpensMemberProfile, messageActionBusy, recordReeditHighlightUid,
    reeditItems, timelineReeditJobs, shareWebsite, showMessageAvatars, locale, displayTimeZone, reactionMenuRequest, extensionSendTasks, timelineBotPresentations, worldDetail?.timelineRecordRef,
    uncertainSendSnapshotUids, reconcilingUncertainUids])
  const unwindowedMessageRows = useMemo(() => source && !unifiedWindow
    ? displayRows.map((_, index) => renderMessageRow(index)) : null,
  [source, unifiedWindow, displayRows, renderMessageRow])

  const directRecordingNotice = ui.mode !== 'recordings' || !active ? <ArkmeDirectRecordingStatus floating /> : null

  const forwardDialogContent=forwardTargetPicker?.sourceAttempt && authenticatedAccountKey && activeConversation ? <UnifiedForwardDialog
    key={forwardTargetPicker.sourceKey} accountKey={authenticatedAccountKey} attempt={forwardTargetPicker.sourceAttempt} groupIdentity
    preflightSelection={false}
    previewTitle={arkmeForwardPreviewTitle(forwardPickerMessageItems, source)} previewSubtitle={arkmeForwardPreviewSubtitle(forwardPickerMessageItems)}
    onClose={() => setForwardTargetPicker(undefined)} onComplete={targets => {
      exitMessageSelectMode(); setForwardTargetPicker(undefined); closeMessageMenu()
      showForwardSuccessFeedback(targets.flatMap(target => target.kind === 'source' ? [target.source] : []), targets.length, 0)
      showMessageActionStatus('')
      arkmeUi.chatChanged()
      if (targets.some(target => target.kind === 'source' && arkmeSourceIdentityKey(target.source) === conversationKey)) void loadTimeline()
    }}/>
    : forwardTargetPicker!==undefined&&(activeConversation||forwardTargetPicker.native!==undefined)?<ArkmeForwardTargetDialog
    fixed={forwardTargetPicker.native!==undefined} keyword={forwardTargetPicker.keyword} busy={messageActionBusy==='forward'}
    onClose={()=>{if(messageActionBusy!=='forward')setForwardTargetPicker(undefined)}}
    onKeywordChange={keyword=>setForwardTargetPicker(current=>current?{...current,keyword}:current)}
    previewTitle={forwardTargetPicker.native?.preview.title??arkmeForwardPreviewTitle(forwardPickerMessageItems,source)}
    previewSubtitle={forwardTargetPicker.native?.preview.subtitle??arkmeForwardPreviewSubtitle(forwardPickerMessageItems)}
    previewContent={forwardTargetPicker.native?.preview.quote ? <div data-arkme-selected-forward-preview style={{ margin: '8px 2px', padding: '6px 10px', borderLeft: `2px solid ${arkmeTheme.accent}`, background: arkmeTheme.extensionSource, borderRadius: 4 }}>
      <div style={{ whiteSpace: 'pre-wrap', color: arkmeTheme.secondary, fontSize: 11 }}>{forwardTargetPicker.native.preview.title}</div>
      <blockquote style={{ margin: '5px 0 0', maxHeight: 100, overflowY: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13 }}>{forwardTargetPicker.native.preview.quote.text}</blockquote>
      <div style={{ marginTop: 5, fontSize: 11, color: arkmeTheme.tertiary }}>仅发送选中文字与附言，原文访问权限不变。</div>
    </div> : undefined}
    identityControls={!forwardTargetPicker.native&&authenticatedAccountKey?forwardSelectedTargets.filter(target=>target.kind==='group_chat').map(target=><div key={target.sourceRef} style={{display:'flex',alignItems:'center',gap:8}}><span>{target.displayName}</span><TeamGroupIdentityPicker accountKey={authenticatedAccountKey} sourceRef={target.sourceRef} value={forwardTargetPicker.representations?.[arkmeForwardTargetKey(target)]} disabled={messageActionBusy==='forward'} onSelect={value=>setForwardTargetPicker(current=>{if(!current)return current;const representations={...current.representations};const key=arkmeForwardTargetKey(target);if(value)representations[key]=value;else delete representations[key];return {...current,representations}})}/></div>):undefined}
    selectedAvatars={forwardSelectedTargets.length?<>{forwardSelectedTargets.slice(0,6).map(target=><ArkmeDirectorySourceAvatar key={target.sourceRef} source={target} size={26}/>)}</>:undefined}
    comment={forwardTargetPicker.native?.delivery.comment??forwardTargetPicker.commentText} commentFrozen={forwardTargetPicker.native?.delivery.comment!==undefined}
    onCommentChange={commentText=>setForwardTargetPicker(current=>current?{...current,commentText}:current)} error={forwardTargetPicker.sendError}
    onSubmit={()=>{void confirmForwardTargets()}}>
              <ul style={styles.forwardTargetList} aria-label={tr("转发对象列表")}>
                {(forwardSelfTarget !== undefined || forwardTargetPicker.keyword.trim() === '') && <li key="send_to_self">
                  {forwardSelfTarget !== undefined ? renderForwardTargetButton(forwardSelfTarget) : <div
                    aria-disabled="true" aria-label={tr("发给自己暂不可用")} style={{ ...styles.forwardTargetRow, cursor: 'default' }}>
                    <span style={styles.forwardTargetCheck} aria-hidden />
                    <ArkmeDirectorySourceAvatar source={{ kind: 'send_to_self' }} size={38} />
                    <span style={styles.forwardTargetText}>
                      <span style={styles.forwardTargetName}>{tr("发给自己")}</span>
                      <span style={styles.forwardTargetMeta}>{tr("默认分类")}</span>
                    </span>
                  </div>}
                </li>}
                {forwardVisibleTargets.filter(target => target.kind !== 'send_to_self').map(target =>
                  <li key={arkmeForwardTargetKey(target)}>{renderForwardTargetButton(target)}</li>)}
                {forwardVisibleTargets.length === 0 && <li role="status" style={styles.forwardTargetStatus}>
                  {forwardDirectory.loading ? '正在加载转发对象...' : '暂无可转发对象'}
                </li>}
              </ul>
              {forwardDirectory.error !== '' && <div role="alert" style={styles.forwardTargetStatus}>{forwardDirectory.error}</div>}
  </ArkmeForwardTargetDialog>:null

  const forwardDialog = forwardTargetPicker?.native && forwardDialogContent ? createPortal(forwardDialogContent, document.body) : forwardDialogContent
  const retainedCallPage = authView === 'content' && <ArkmeRetainedCallPage
    key={`calls:${auth?.status}:${auth?.environment}:${auth?.userId}`}
    active={active && ui.mode === 'calls'}
  />

  // Keep providers and keyed surfaces at one React position across suspension.
  // Hidden work remains inactive; account changes still reset retained pages.
  const surfaceContent = !active ? <>
    {forwardDialog}
    <div
      key="conversation-surface"
      className="arkme-conversation-surface"
      ref={surfaceRef}
      data-arkme-owned="product-surface"
      data-arkme-surface-suspended="true"
      style={{
        ...styles.surface,
        ...(floating ? styles.floatingSurface : {}),
        ...(productChrome && compactNavigation ? styles.compactSurface : {}),
      }}
      aria-hidden
    >
      <section key="conversation-panel" className="arkme-conversation-panel" style={styles.panel}>
        {retainedCallPage}
      </section>
    </div>
    {selfTopicDirectoryOwner}
    {selfTopicMenuOwner}
    {recordingImportOwner}
    {directRecordingNotice}
  </> : <>
    <ArkmeBotIdentityStyles />
    {messageUnderlines.layer}
    {ui.mode !== 'arko' && ui.mode !== 'team' && <ArkmeMessageTextSelectionToolbar key={`${authenticatedAccountKey}:${ui.mode}:${conversationKey}`}
      replySourceRef={activeConversation && source && (sourceIsChat || isArkmeSelfWorkspaceSource(source)) ? source.sourceRef : undefined}
      selfNote={{ sourceLabel: source?.displayName || '发给自己', ...(authenticatedAccountKey ? { accountKey: authenticatedAccountKey } : {}) }}
      replyLabel={sourceIsChat ? '回复' : '延展'}
      markStorage={messageMarkStorage}
      onMarkStorageChange={setMessageMarkStorage}
      markAudience={sourceIsChat ? 'conversation' : 'self'}
      onUnderline={messageUnderlines.mark}
      getMarks={messageUnderlines.getMarks}
      onRemoveMark={messageUnderlines.remove}
      canReplace={target => arkmeCanReeditTimelineMessage(target.item)}
      prepareReplace={(target, quote, signal) => {
        const activeSubmission = (authenticatedAccountKey ? recordReeditBackground.latest(authenticatedAccountKey, target.item.itemUid) : undefined)
          ?? reeditSubmissions.jobs.find(job => job.itemUid === target.item.itemUid && ['pending', 'committing', 'uncertain'].includes(job.state))
        return prepareRecordSelectedTextReplace(target, quote, signal, () => {
          if (!source || target.sourceRef !== source.sourceRef || !arkmeCanReeditTimelineMessage(target.item)
            || authenticatedAccountKey !== arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth)) throw new Error('对话或账号已变化，请重新选择')
          const existingCandidate = findRecordReeditCandidate({ accountKey: authenticatedAccountKey, sourceKey: conversationKey, sourceRef: source.sourceRef }, target.item.itemUid)
          if (existingCandidate && !existingCandidate.persisted.exclusive) {
            throw new Error('这条消息正在重新编辑，请先处理已有草稿')
          }
        }, reeditSubmissions.accepted, activeSubmission)
      }}
      onReply={(target, quote) => {
        if (!source || source.sourceRef !== target.sourceRef || (!sourceIsChat && !isArkmeSelfWorkspaceSource(source))) return
        const oldQuote = composerExtensionTarget?.quote
        startMessageExtension(target.item, quote)
        if (oldQuote) showMessageActionStatus('已更换引用')
      }} />}
    {selfTour.panel}
    {activeConversation && sourceIsChat && recordDeletion?.scopeKey === topicAssignmentScopeKey && <ArkmeConfirmDialog
      titleId="arkme-chat-delete-title" title={tr('删除消息')}
      description={tr('仅从你的会话中删除，其他人仍可查看。')}
      confirmLabel={tr('确认删除')} busyLabel={tr('删除中…')} busy={nativeMessageActionBusy === 'delete'} confirmTone="danger"
      onClose={() => setRecordDeletion(undefined)}
      onConfirm={() => {
        if (nativeMessageActionBusy || personalDeletionRunning.current) return
        personalDeletionRunning.current = true
        const selection = recordDeletion
        const account = arkmeAuthStore.getSnapshot().auth
        const selectedSource = conversationKey
        setMessageActionBusy('delete')
        void (async () => {
          let confirmed = 0
          for (const item of selection.items) {
            const current = arkmeAuthStore.getSnapshot().auth
            if (current?.userId !== account?.userId || current?.environment !== account?.environment) return
            try {
              const result = await callArkme<import('../chat-message-actions.js').ChatMessageActionResult>('source.chat-message-action', {
                sourceRef: selection.sourceRef, actionRef: item.messageActionRef, action: 'delete',
              }, AbortSignal.timeout(10_000))
              const afterWrite = arkmeAuthStore.getSnapshot().auth
              if (afterWrite?.userId !== account?.userId || afterWrite?.environment !== account?.environment) return
              arkmeChatTimelineDelta.applyTimelineChange({
                sourceKey: selectedSource, timelineItemKey: result.timelineItemKey, changeKind: 'deleted',
                changeVersion: result.changedAtMillis, relationTerminal: true, throughSequence: item.sequence ?? 0,
              })
              confirmed++
            } catch { break }
          }
          const current = arkmeAuthStore.getSnapshot().auth
          if (current?.userId !== account?.userId || current?.environment !== account?.environment) return
          arkmeUi.chatChanged()
          if (activeMessageMutationScope.current !== selection.scopeKey) return
          setRecordDeletion(previous => previous === selection ? undefined : previous)
          exitMessageSelectMode()
          showMessageActionStatus(confirmed === selection.items.length ? '已删除所选消息' : `已确认删除 ${confirmed} 条，其余请刷新核对`)
        })().finally(() => {
          personalDeletionRunning.current = false
          setMessageActionBusy(previous => previous === 'delete' ? undefined : previous)
        })
      }} />}
    {activeConversation && !sourceIsChat && recordDeletion?.scopeKey === topicAssignmentScopeKey && <ArkmeRecordDeletionDialog
      key={recordDeletion.scopeKey} sourceRef={recordDeletion.sourceRef}
      deletionRefs={recordDeletion.items.map(item => item.recordDeletionRef!)}
      onSubmit={() => {
        if (!source) return
        const selected = recordDeletion.items
        const ids = new Set(selected.map(item => item.itemUid))
        deletionMotionRef.current?.cancel()
        if (bodyRef.current) deletionMotionRef.current = captureMessageDeletion(bodyRef.current, item => ids.has(item.itemUid))
        const id = recordMutations.begin('delete', source, selected)
        setRecordDeletion(undefined)
        exitMessageSelectMode()
        void submitRecordMutation(recordMutations, id, 'delete', source, selected)
      }}
      onCancel={() => { setRecordDeletion(undefined) }}
      onRefresh={() => { setRecordDeletion(undefined); void loadTimeline(undefined, true, 40, 'refresh').catch(() => undefined) }}
      onResult={() => { /* The parent-owned submission settles in RecordMutationFeedback. */ }}
    />}
    {activeConversation && auth?.userId !== undefined && topicAssignment?.scopeKey === topicAssignmentScopeKey && <ArkmeRecordTopicAssignmentDialog
      key={topicAssignmentScopeKey}
      userId={auth.userId} environment={auth.environment} anchor={topicAssignment.anchor}
      source={topicAssignment.source} assignmentRefs={topicAssignment.assignmentRefs}
      {...(topicAssignment.currentTopicKey === undefined ? {} : { currentTopicKey: topicAssignment.currentTopicKey })}
      onSubmit={target => {
        const selected = topicAssignment.items, origin = topicAssignment.source
        const ids = new Set(selected.map(item => item.itemUid))
        deletionMotionRef.current?.cancel()
        if (bodyRef.current) deletionMotionRef.current = topicMutationBelongs(origin, target, selfSources)
          ? emphasizeMessageTopic(bodyRef.current, ids)
          : captureMessageDeletion(bodyRef.current, item => ids.has(item.itemUid), 'lift')
        const id = recordMutations.begin('topic', origin, selected, target, selfSources)
        setTopicAssignment(undefined)
        exitMessageSelectMode()
        void submitRecordMutation(recordMutations, id, 'topic', origin, selected, target)
      }}
      onCancel={() => { setTopicAssignment(undefined) }}
      onRefresh={() => {
        if (topicAssignment.source.kind !== 'send_to_self') messageMerge.forget(conversationKey, topicAssignment.itemUids)
        exitMessageSelectMode()
        setTopicAssignment(undefined)
        setSelfSourcesRetryRevision(value => value + 1)
        arkmeUi.recordChanged()
      }}
      onAssigned={() => { /* The parent-owned submission settles in RecordMutationFeedback. */ }}
    />}
    <div
      key="conversation-surface"
      className="arkme-conversation-surface"
      ref={surfaceRef}
      data-arkme-owned="product-surface"
      style={{
        ...styles.surface,
        ...(floating ? styles.floatingSurface : {}),
        ...(productChrome && compactNavigation ? styles.compactSurface : {}),
      }}
    >
      {productChrome && productNavigation && authView === 'content' && <ArkmeProductNavigation
        compact={compactNavigation}
        currentSessionId={currentSessionId}
      />}
      {productChrome && authView === 'content' && (conversationBackdropVisible || ui.mode === 'arko' || ui.mode === 'arko-home') && <aside
        data-arkme-owned="directory-pane"
        style={{ ...styles.directoryPane, ...(compactNavigation ? styles.compactDirectoryPane : {}) }}
        aria-label={tr("Arkme 对话目录")}
      >
        <ArkmeNavigation
          currentSessionId={currentSessionId}
          embeddedProductShell
          {...(aggregateSource === undefined ? {} : { sendToSelfSource: aggregateSource })}
          {...(directoryLead === undefined ? {} : { directoryLead })}
          {...(onCreateTask === undefined ? {} : { onCreateTask })}
          {...(onActivateSurface === undefined ? {} : { onActivateSurface })}
          {...(renderSlot === undefined ? {} : { renderSlot })}
        />
      </aside>}
      <section
        key="conversation-panel"
        className="arkme-conversation-panel"
        ref={panelRef}
        data-arkme-active-conversation-identity={activeConversation ? conversationKey : undefined}
        style={styles.panel}
        role="region"
        aria-label={surfaceTitle}
      >
        {selfTopicDirectoryOwner}
        {!selfWorkspaceSelected && selfTopicMenuOwner}
        {authView !== 'login' && !arkoContentVisible && !utilityContentVisible && !botConversationVisible && <header data-arkme-window-drag-region="conversation" className="arkme-conversation-header"
          data-arkme-centered-header={selfWorkspaceSelected ? 'self' : undefined}
          style={{ ...styles.header, ...(selfWorkspaceSelected ? {
            display: 'grid', gridTemplateColumns: SELF_CONVERSATION_HEADER_COLUMNS, paddingLeft: 20, paddingRight: 20,
          } : {}) }}>
          {authenticated && conversationBackdropVisible && source?.kind === 'group_chat' && <span style={styles.headerAvatar}>
            <ArkmeDirectorySourceAvatar source={source} size={34} />
          </span>}
          <div data-arkme-window-drag-region="conversation" style={styles.titleGroup}>
            {selfWorkspaceSelected
              ? <h2 style={styles.title}>{tr("发给自己")}</h2>
              : <div style={styles.titleBlock}>
                <span style={styles.titleLine}>
                  <h2 style={styles.title}>{surfaceTitle}</h2>
                  {authenticated && conversationBackdropVisible && source?.kind === 'private_chat'
                    && <ArkmeMembershipBadge memberType={source.peerMemberType} />}
                  {authenticated && conversationBackdropVisible && source?.kind === 'private_chat' && source.peerUserId !== undefined && source.peerUserId > 0 && <button
                    type="button"
                    data-private-open-world="true"
                    aria-label={tr('进入 TA 的世界')}
                    onClick={() => arkmeUi.showUserWorld({
                      userId: source.peerUserId!,
                      displayName: source.displayName || tr('即我用户'),
                      ...(source.avatarRef ? { avatarRef: source.avatarRef } : {}),
                    })}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 999, padding: '2px 9px', background: arkmeTheme.subtle, color: arkmeTheme.accent, font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: 'pointer', flexShrink: 0 }}
                  ><Globe size={13} aria-hidden /><span>{tr('TA的世界')}</span></button>}
                  {authenticated && conversationBackdropVisible && source?.kind === 'private_chat' && (
                    <ArkmeChatDingTalkHeaderEntry
                      key={`dt-bound-hdr:${conversationOverlayKey}`}
                      sourceRef={source.sourceRef}
                      {...(auth?.userId !== undefined ? { currentUserId: auth.userId } : {})}
                    />
                  )}
                  {isArkmeOfficialAuthor(source) && <ArkmeTopicTagBadge label={tr("官方")} />}
                  {source?.isMuted === true && <span style={styles.titleMuteIcon}><ArkmeMuteIcon size={16} /></span>}
                </span>
                {authenticated && conversationBackdropVisible && source?.kind === 'group_chat'
                  && aiPolishSettings?.enabled === true
                  && <span style={styles.headerSubtitle}>{tr("AI润色已开启")}{aiPolishSettings.activeRuleName.trim() === '' ? '' : ` · ${aiPolishSettings.activeRuleName}`}</span>}
              </div>}
            {authenticated && selfWorkspaceSelected
              && source?.isMuted === true && <span style={styles.titleMuteIcon}><ArkmeMuteIcon size={16} /></span>}
          </div>
          {selfWorkspaceSelected && <div data-arkme-header-selector="self" style={{
            gridColumn: 2, gridRow: 1, justifySelf: 'center', minWidth: 0, maxWidth: '100%',
          }}>{selfTopicMenuOwner}</div>}
          {authenticated && activeConversation && sourceIsChat && source !== undefined && (() => {
            void conversationMiniAppPrefRev
            const miniAppEnv = auth?.environment ?? authStoreSnapshot.config?.environment
            const eligible = source.accessKind !== 'team_delegation' && source.privacyLocked !== true
            const calExtId = arkmeConversationCalendarMiniAppPref.resolveExtensionId(miniAppEnv)
            const useCalMiniApp = eligible && calExtId !== '' && arkmeConversationCalendarMiniAppPref.isEnabled(authenticatedAccountKey)
            if (useCalMiniApp) {
              if (arkmeConversationCalendarMiniAppPref.isUninstalled(authenticatedAccountKey)) return null
              return <ArkmeConversationHeaderIconButton
                buttonRef={calendarMiniAppButtonRef}
                label={tr('对话日历')}
                hasPopup="dialog"
                expanded={conversationMiniAppPanel === 'calendar'}
                onClick={() => {
                  if (conversationMiniAppPanel === 'calendar') setConversationMiniAppPanel(undefined)
                  else {
                    setSidebarReadingDate(getCalendarReadingDate())
                    activateContextPanel('calendar-miniapp')
                  }
                }}
              ><CalendarBlank size={16} aria-hidden /></ArkmeConversationHeaderIconButton>
            }
            return <ArkmeChatCalendar
              key={`chat-calendar:${authenticatedAccountKey}:${conversationKey}`}
              sourceRef={source.sourceRef} scopeKey={conversationKey} accountScope={authenticatedAccountKey}
              deferPrefetch={timelineLoadingKey === conversationKey || timelineStateKey !== conversationKey}
              backgroundPrefetch
              getReadingDate={getCalendarReadingDate}
              interactions={source.kind === 'private_chat' ? { moments: interwovenMoments, state: interwovenCalendarState,
                retry: () => setInterwovenRefreshRevision(value => value + 1) } : undefined}
              onSelect={calendarNavigation.select} onOpen={calendarNavigation.cancel} />
          })()}
          {authenticated && activeConversation && source !== undefined && sourceIsChat && <ArkmeConversationSearch
            key={`chat-search:${authenticatedAccountKey}:${conversationOverlayKey}`} source={source} host={panelRef} accountKey={authenticatedAccountKey ?? ''} />}
          {authenticated && activeConversation && sourceIsChat && source !== undefined && (() => {
            void conversationMiniAppPrefRev
            const miniAppEnv = auth?.environment ?? authStoreSnapshot.config?.environment
            const eligible = source.accessKind !== 'team_delegation' && source.privacyLocked !== true
            const statsExtId = arkmeConversationStatisticsMiniAppPref.resolveExtensionId(miniAppEnv)
            const useStatsMiniApp = eligible && statsExtId !== '' && arkmeConversationStatisticsMiniAppPref.isEnabled(authenticatedAccountKey)
            if (useStatsMiniApp) {
              if (arkmeConversationStatisticsMiniAppPref.isUninstalled(authenticatedAccountKey)) return null
              return <ArkmeConversationHeaderIconButton
                buttonRef={statisticsMiniAppButtonRef}
                label={tr('对话统计')}
                hasPopup="dialog"
                expanded={conversationMiniAppPanel === 'statistics'}
                onClick={() => {
                  if (conversationMiniAppPanel === 'statistics') setConversationMiniAppPanel(undefined)
                  else activateContextPanel('statistics-miniapp')
                }}
              ><ChartBar size={22} aria-hidden /></ArkmeConversationHeaderIconButton>
            }
            return <ConversationAnalysis
              key={`chat-words:${authenticatedAccountKey}:${conversationOverlayKey}`} source={source} host={panelRef}
              accountScope={authenticatedAccountKey ?? ''}
              refreshRevision={`${source.latestSequence ?? 0}:${chatDelta.latestSequence ?? 0}:${chatDelta.revision}`} />
          })()}
          {authenticated && conversationBackdropVisible && source?.kind === 'private_chat' && <ArkmePrivateCallMenu
            key={`private-call:${conversationOverlayKey}`}
            sourceRef={source.sourceRef}
            displayName={source.displayName}
            assetBasePath={authStoreSnapshot.config?.callAssetBasePath ?? '/arkme-self/api/call'}
          />}
          {authenticated && conversationBackdropVisible && source?.kind === 'group_chat' && <ArkmeGroupChatControls
            key={`group-controls:${conversationOverlayKey}`}
            source={source}
            accountScope={authenticatedAccountKey}
            selfRole={groupSelfRole}
            overlayHostRef={panelRef}
            aiPolishSettings={aiPolishSettings}
            onAiPolishSettingsChanged={setAiPolishSettings}
            onSourceProjectionUpdated={updateSourceProjection}
            onMembershipChanged={applyGroupMembershipChange}
            onMessageDndUpdated={updateSourceMessageDndProjection}
            membersOpen={groupMembersOpen}
            onMembersOpenChange={open => { if (open) activateContextPanel('members'); else setGroupMembersOpen(false) }}
            onMemberOpen={openMemberProfile}
            onMemberContextMenu={openMemberMenu}
            onMemberHover={openMemberHover}
            onBotOpen={openBotProfile}
            onBotContextMenu={openBotMenu}
            onBotHover={openBotHover}
            onStatus={showMessageActionStatus}
            onError={setError}
            onExport={() => { startConversationExport(source) }}
            onLocation={() => { setConversationLocationOpen(true) }}
            onOfflineContext={() => { setOfflineContextOpen(true) }}
            {...(canOpenRecallPolicy ? { onRecallPolicy: () => setRecallPolicyOpen(true) } : {})}
            exportBusy={conversationExport?.status === 'downloading'}
            exportProcessed={conversationExport?.processed ?? 0}
          />}
          {authenticated && activeConversation && isArkmeSelfWorkspaceSource(source) && <div style={{ ...ARKME_CONVERSATION_HEADER_ACTIONS_STYLE, gridColumn: 3, gridRow: 1, justifySelf: 'end' }}>
            <ArkmeConversationHeaderIconButton
              label={tr("按日期查看发给自己")}
              buttonRef={selfCalendarButtonRef}
              hasPopup="dialog"
              expanded={selfCalendarOpen}
              onClick={() => {
                setRelatedMenuOpen(false)
                setSelfMenuOpen(false)
                setSelfHeaderPanel(undefined)
                if (!selfCalendarOpen) calendarNavigation.cancel()
                setSelfCalendarOpen(value => !value)
              }}
            ><CalendarBlank size={24} aria-hidden /></ArkmeConversationHeaderIconButton>
            <ArkmeSelfCalendarPopover
              key={`self-calendar:${authenticatedAccountKey}:${conversationKey}`}
              accountScope={authenticatedAccountKey}
              scopeKey={source.kind === 'topic' ? conversationKey : source.kind}
              sourceRef={source.sourceRef}
              open={selfCalendarOpen}
              getReadingDate={getCalendarReadingDate}
              anchor={selfCalendarButtonRef}
              onClose={() => { setSelfCalendarOpen(false) }}
              onSelectDate={calendarNavigation.select}
              onSelectRecord={(item: ArkmeCalendarRecordItem) => {
                arkmeUi.showConversationTarget(source, item.recordUid, item.sendAtMillis)
              }}
            />
            <ArkmeConversationSearch key={`self-search:${authenticatedAccountKey}:${conversationOverlayKey}`}
              source={source} host={panelRef} accountKey={authenticatedAccountKey ?? ''} label={tr('搜索发给自己')}
              open={selfHeaderPanel === 'search'} onOpenChange={open => openSelfHeaderPanel('search', open)} />
            <ArkmeConversationHeaderIconButton
              label={tr('发给自己统计')}
              onClick={() => {
                setRelatedMenuOpen(false)
                setSelfMenuOpen(false)
                setSelfCalendarOpen(false)
                setSelfHeaderPanel(undefined)
                arkmeUi.showStatistics()
              }}
            ><ChartBar size={22} aria-hidden /></ArkmeConversationHeaderIconButton>
            {source.kind === 'topic' && !archiveReadOnly && <ArkmeArchivedTopicRecordsDrawer
              key={`self-archived-records:${authenticatedAccountKey}:${conversationOverlayKey}`}
              source={source}
              host={panelRef}
              open={selfHeaderPanel === 'archived-records'}
              onClose={() => openSelfHeaderPanel('archived-records', false)}
              returnFocusTo={selfMenuButtonRef}
              actorName={selfProfile?.displayName.trim() || selfProfile?.nickname.trim() || tr('我')}
              actorAvatarRef={selfProfile?.avatarRef}
            />}
            <ConversationActionsMenu
              items={[
                ...(source.kind === 'topic' && !archiveReadOnly ? [{
                  id: 'archived-records',
                  label: tr('已归档快记'),
                  icon: <Archive size={20} aria-hidden />,
                  invoke: () => { openSelfHeaderPanel('archived-records', true) },
                }] : []),
                { id: 'location', label: tr('位置'), icon: <MapPin size={20} aria-hidden />, invoke: () => { setConversationLocationOpen(true) } },
                conversationExportActionItem({
                  busy: conversationExport?.status === 'downloading',
                  processed: conversationExport?.processed ?? 0,
                  invoke: () => { startConversationExport(source) },
                }),
              ]}
              anchor={selfMenuButtonRef}
              label={tr("更多发给自己操作")}
              onClose={() => { setSelfMenuOpen(false) }}
              trigger={{
                open: selfMenuOpen,
                busy: conversationExport?.status === 'downloading',
                onOpenChange: open => {
                  setRelatedMenuOpen(false)
                  setSelfCalendarOpen(false)
                  if (open) setSelfHeaderPanel(undefined)
                  setSelfMenuOpen(open)
                },
              }}
            />
            <ArkmeCloseButton
              data-arkme-feedback="neutral"
              data-arkme-exit-conversation="true"
              type="button"
              aria-label={tr('回到 Arko 首页')}
              title={tr('回到 Arko 首页 (Esc)')}
              onClick={() => { arkmeUi.showArkoHome({ resetVisit: true }) }}
            />
          </div>}
          {shouldShowPrivateChatActions(authenticated, source?.kind) && <div style={{
            ...ARKME_CONVERSATION_HEADER_ACTIONS_STYLE,
            visibility: relatedPanelOpen ? 'hidden' : 'visible',
          }}>
            {sharePrivateChatOpen && source && <SharePrivateChat key={source.sourceRef} sourceRef={source.sourceRef} name={source.displayName} onClose={()=>setSharePrivateChatOpen(false)}/>}
            {source?.kind === 'private_chat' && source.peerUserId !== undefined && source.peerUserId > 0 && <ArkmeConversationHeaderIconButton label={tr('发起群聊')} hasPopup="dialog" expanded={privateGroupCreateOpen} onClick={() => { setRelatedMenuOpen(false); setPrivateGroupCreateOpen(true) }}><UserPlus size={22} aria-hidden /></ArkmeConversationHeaderIconButton>}
            <ConversationActionsMenu items={[...(source?.kind === 'private_chat' && source.peerUserId !== undefined && source.peerUserId > 0 ? [{ id: 'open-peer-world', label: tr('进入 TA 的世界'), icon: <Globe size={20} aria-hidden />, invoke: () => { arkmeUi.showUserWorld({ userId: source.peerUserId!, displayName: source.displayName || tr('即我用户'), ...(source.avatarRef ? { avatarRef: source.avatarRef } : {}) }) } }] : []), conversationRecognitionAction, ...(canOpenRecallPolicy ? [recallPolicyMenuItem(() => setRecallPolicyOpen(true))] : []), ...(source?.kind === 'private_chat' && authenticatedAccountKey ? [{ id: 'copy-person-link', label: tr('复制对方链接'), icon: <span aria-hidden>↗</span>, invoke: () => { void copyIdentityShareLink(authenticatedAccountKey, { kind: 'source', sourceRef: source.sourceRef }).then(() => showMessageActionStatus(tr('链接已复制'))).catch(error => showMessageActionStatus(errorMessage(error))) } }] : []), { id: 'location', label: tr('位置'), icon: <MapPin size={20} aria-hidden />, invoke: () => { setConversationLocationOpen(true) } }, { id: 'offline-context', label: tr('线下交流'), icon: <Waveform size={20} aria-hidden />, invoke: () => { setOfflineContextOpen(true) } }, {id:'team-external-share',label:'共享为对外私聊',icon:<span>↗</span>,invoke:()=>setSharePrivateChatOpen(true)},...(privateMessageDnd ? [privateMessageDnd] : []), ...privateChatActionItems(privateActions, directAdmission, openRelatedPanel, {
              busy: conversationExport?.status === 'downloading',
              processed: conversationExport?.processed ?? 0,
              invoke: () => { startConversationExport(source) },
            }, (() => {
              const commonGroupsExtId = authenticatedAccountKey ? resolveCommonGroupsMiniAppExtensionId(authenticatedAccountKey) : undefined
              if (
                source?.kind !== 'private_chat' ||
                source.privacyLocked === true ||
                source.peerUserId === undefined ||
                source.peerUserId <= 0 ||
                !commonGroupsExtId ||
                isCommonGroupsShortcutDismissed(authenticatedAccountKey)
              ) {
                return undefined
              }
              return () => {
                activateContextPanel('miniapp-sidebar')
                setSidebarMiniApp({ extensionId: commonGroupsExtId, name: COMMON_GROUPS_MINIAPP_DISPLAY_NAME })
              }
            })())]}
              anchor={relatedMenuButtonRef}
              onClose={() => { setRelatedMenuOpen(false) }}
              trigger={{
                open: relatedMenuOpen,
                busy: conversationExport?.status === 'downloading',
                onOpenChange: open => {
                  setSelfMenuOpen(false)
                  setSelfCalendarOpen(false)
                  if (open === relatedMenuOpen) return
                  if (open) toggleRelatedMenu()
                  else setRelatedMenuOpen(false)
                },
              }}
            />
          </div>}
          {authenticated && activeConversation && !selfWorkspaceSelected && <ArkmeCloseButton
            data-arkme-feedback="neutral"
            data-arkme-exit-conversation="true"
            type="button"
            aria-label={tr('回到 Arko 首页')}
            title={tr('回到 Arko 首页 (Esc)')}
            onClick={() => { arkmeUi.showArkoHome({ resetVisit: true }) }}
          />}
        </header>}
        {activeConversation && !hideSyncWindow && recallPolicyOpen && canOpenRecallPolicy
          && (source?.kind === 'private_chat' || source?.kind === 'group_chat') && <ArkmeRecallPolicyPanel
            key={conversationOverlayKey} target={{ sourceRef: source.sourceRef }} context={source.kind}
            revision={recallPolicyRevision} onClose={() => setRecallPolicyOpen(false)} />}
        {activeConversation && !hideSyncWindow && recallDetail?.scope === recallScope && <ArkmeRecallDetail key={conversationOverlayKey}
          target={recallDetail.target} onClose={() => setRecallDetail(undefined)} />}
        {conversationLocationOpen && authenticated && source && <ArkmeLocationDialog key={`conversation-location:${authenticatedAccountKey}:${conversationKey}`}
          initialSource={source} onClose={() => { setConversationLocationOpen(false) }} />}
        {offlineContextOpen && authenticated && activeConversation && sourceIsChat && source && <OfflineContextDirectory
          key={`offline-directory:${authenticatedAccountKey}:${conversationKey}`} source={source} items={displayItems}
          onClose={() => setOfflineContextOpen(false)}
          onChanged={() => { void loadTimeline(undefined, true, 40, 'refresh').catch(() => {}) }} />}
        {privateGroupCreateOpen && authenticatedAccountKey && source?.kind === 'private_chat' && <PrivateGroupCreateDialog accountScope={authenticatedAccountKey} source={source} onClose={() => setPrivateGroupCreateOpen(false)} onCreated={activateSource} />}
        {activeConversation && calendarNavigation.status !== undefined && <ArkmeCalendarNavigationStatus
          status={calendarNavigation.status} onCancel={calendarNavigation.cancel} onRetry={calendarNavigation.retry}
        />}
        {conversationExport?.status === 'downloading' && <div
          role="status"
          aria-live="polite"
          data-arkme-conversation-export-progress="true"
          style={styles.conversationExportProgress}
        >
          <IconLoadingOutlineMedium className="arkme-icon-spin" />
          <span style={styles.conversationExportProgressName}>{conversationExport.sourceName}</span>
          <span style={styles.conversationExportProgressCount}>{conversationExport.processed > 0
            ? tr("已处理 {v0} 条", { v0: String(conversationExport.processed) })
            : '正在准备'}</span>
        </div>}
        {conversationExportToast !== undefined && <Toast
          key={conversationExportToast.sequence}
          text={conversationExportToast.text}
          anchor={panelRef.current}
          icon={conversationExportToast.kind === 'success'
            ? <span style={{ color: 'var(--dsw-alias-state-success-primary, #16a34a)' }}><IconCheckOutlineMedium /></span>
            : <span style={{ color: 'var(--dsw-alias-state-error-primary, #ef4444)' }}><IconWarningOutlineMedium /></span>}
          onDone={() => {
            setConversationExportToast(current => current?.sequence === conversationExportToast.sequence ? undefined : current)
          }}
        />}
        {retainedCallPage}
        {authView === 'login' ? <div style={styles.loginBody}><ArkmeLogin
          t={t}
          mode={loginMode}
          phoneBindingRequired={phoneBindingRequired}
          agreed={agreed}
          busy={busy}
          submitBusy={submitBusy}
          error={error}
          phone={phone}
          passwordLogin={passwordLogin}
          smsCode={smsCode}
          smsCountdown={smsCountdown}
          testLoginEnabled={testLoginEnabled}
          jiwoScanLoginEnabled={jiwoScanLoginEnabled}
          testUserId={testUserId}
          qrDataUrl={qr}
          onModeChange={changeLoginMode}
          onAgreementChange={setAgreed}
          onPhoneChange={setPhone}
          onSmsCodeChange={setSmsCode}
          onTestUserIdChange={setTestUserId}
          onSendCode={() => { void sendCode() }}
          onVerifyCode={() => { void verifyCode() }}
          onTestLogin={() => { void testLogin() }}
          onWechatLogin={() => { void beginWechat() }}
          onJiwoLogin={() => { void beginJiwo() }}
          onCancelBinding={() => { void cancelBinding() }}
        /></div> : ui.mode === 'calls' ? null
          : ui.mode === 'notifications' ? <ArkmeNotificationCenter />
          : ui.mode === 'arrangements' ? <ArkmeArrangementSurface initialArrangementRef={ui.arrangementTargetRef}
            accountScope={auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''}
          />
          : ui.mode === 'recording-favorites' ? <RecordingFavorites key={`favorites:${authenticatedAccountKey}:${ui.recordingFavorite?.favoriteRef ?? 'list'}`} accountKey={authenticatedAccountKey ?? ''} mediaPath={authStoreSnapshot.config?.mediaPath ?? '/arkme-self/api/media'} initialRef={ui.recordingFavorite?.favoriteRef} fromNotifications={ui.recordingFavorite?.fromNotifications} />
          : ui.mode === 'recordings' ? <ArkmeRecordingSurface
            active={active}
            key={`recordings:${auth?.status ?? 'unknown'}:${auth?.environment ?? 'unknown'}:${String(auth?.userId ?? 0)}`}
            onOpenRecordingImport={openRecordingImport}
            recordingRefreshRevision={recordingRefreshRevision}
            recordingImportFeedback={currentRecordingImportFeedback}
          />
          : ui.mode === 'recognized-speakers' ? <ArkmeRecognizedSpeakersSurface
            key={`recognized-speakers:${auth?.environment ?? 'unknown'}:${String(auth?.userId ?? 0)}`}
            accountKey={`${auth?.environment ?? 'unknown'}:${String(auth?.userId ?? 0)}`}
            onBack={() => { const dateStamp = ui.recordingReturnDateStamp; if (dateStamp === undefined) arkmeUi.showRecordings(); else arkmeUi.showRecordingTarget(dateStamp, dateStamp) }}
          />
          : ui.mode === 'explore' ? <ExploreSurface key={`explore:${auth?.environment}:${auth?.userId}:${ui.exploreModule}`} module={ui.exploreModule ?? 'profile'} accountScope={`${auth?.environment}:${auth?.userId}`} />
          : ui.mode === 'world' ? <>
          <div style={{ display: ui.worldTeamTarget ? 'none' : 'flex', flex: 1, minHeight: 0, minWidth: 0 }}>
          <ArkmeWorldSurface
            accountScope={authenticatedAccountKey}
            active={!ui.worldTeamTarget}
            key={`world:${auth?.environment}:${auth?.userId}`}
            navigationRevision={ui.worldNavigationRevision ?? 0}
            initialScope={ui.worldInitialScope ?? 'all'}
            actorName={selfProfile?.displayName || selfProfile?.nickname || '我'} actorAvatarRef={selfProfile?.avatarRef}
            {...(ui.worldInteractionRef === undefined ? {} : { notificationRef: ui.worldInteractionRef })}
            {...(ui.worldTarget === undefined ? {} : { target: ui.worldTarget })}
            {...(auth?.status !== 'authenticated' ? {} : { currentUserId: auth.userId })}
            onBackToWorld={() => { arkmeUi.backFromWorld() }}
            onSourceActivated={activateSource}
          />
          </div>
          {ui.worldTeamTarget && authenticatedAccountKey && <TeamWorldSurface
            accountKey={authenticatedAccountKey} target={ui.worldTeamTarget}
            actorName={selfProfile?.displayName || selfProfile?.nickname || '我'} actorAvatarRef={selfProfile?.avatarRef}
            onBack={() => arkmeUi.backFromWorld()} />}
          </>
          : ui.mode === 'search' ? <div style={styles.utilityBody}><ArkmeSearchSurface
            {...(ui.searchTarget === undefined ? {} : {
              initialQuery: ui.searchTarget.query,
              initialQueryRevision: ui.searchTarget.revision,
            })}
          /></div>
          : ui.mode === 'extensions' ? <ArkmeUnifiedMarketPage
            {...(currentSessionId === undefined ? {} : { currentSessionId })}
            {...(auth?.status !== 'authenticated' ? {} : { currentUserId: auth.userId })}
            {...(selfProfile?.avatarRef.trim() ? { currentUserAvatarRef: selfProfile.avatarRef.trim() } : {})}
            {...(ui.extensionShareRef === undefined ? {} : { shareRef: ui.extensionShareRef })}
            {...(ui.extensionShareAction === undefined ? {} : { shareAction: ui.extensionShareAction })}
            {...(ui.extensionDetailId === undefined ? {} : { initialExtensionId: ui.extensionDetailId })}
            {...(ui.extensionAuthorFilter === undefined ? {} : { initialAuthorFilter: ui.extensionAuthorFilter })}
            {...(ui.extensionMarketplaceIntent === undefined ? {} : { initialMarketplaceIntent: ui.extensionMarketplaceIntent })}
            onShareResolved={extensionId => { arkmeUi.showExtensionDetail(extensionId) }}
            onShareExit={() => { arkmeUi.dismissExtensionShare() }}
            onPrivateChatOpened={activateSource}
          />
          : ui.mode === 'voiceprint' ? <ArkmeVoiceprintSurface onBack={() => { arkmeUi.showRecordings() }} />
          : ui.mode === 'wechat-import' ? <ArkmeWechatImportSurface
            accountScope={`${auth?.environment ?? 'unknown'}:${String(auth?.userId ?? 0)}`}
            target={ui.wechatImportTarget}
            onOpenBoundSource={source => {
              arkmeUi.closeWechatImportDirectory()
              activateSource(source)
            }}
            onSelectConversationRef={conversation => {
              arkmeUi.showWechatImport({ kind: 'conversation', conversation })
            }}
            onBackToDirectory={() => { arkmeUi.openWechatImportDirectory() }}
          />
          : ui.mode === 'arko' && ui.arkoThreadSessionId !== undefined ? <ArkmeArkoThreadPane
            key={`${arkmeArkoSurfaceKey(auth)}:thread:${ui.arkoThreadSessionId}`}
            sessionId={ui.arkoThreadSessionId}
            {...(ui.arkoThreadTitle === undefined ? {} : { title: ui.arkoThreadTitle })}
          />
          : ui.mode === 'arko' || ui.mode === 'arko-home' ? <ArkmeArkoSurface
            key={arkmeArkoSurfaceKey(auth)}
            homeMode={ui.mode === 'arko-home'}
            visitRevision={ui.arkoHomeVisitRevision ?? 0}
          />
          : botConversationVisible && ui.selectedBot !== undefined ? <ArkmeBotConversationSurface
            key={ui.selectedBot.botRef} bot={ui.selectedBot} onConversationActivity={bot => { arkmeUi.openBotConversation(bot) }} onDeleted={() => { arkmeUi.showHarness() }}
          />
          : source === undefined ? <div className="arkme-conversation-body" style={styles.body}>
            {activeSelfSourcesResolution?.status === 'error'
              ? <div role="alert" style={styles.loading}>
                <div style={styles.error}>{activeSelfSourcesResolution.message}</div>
                <button data-arkme-feedback="neutral" type="button" style={{ ...styles.retry, marginTop: 8, fontSize: 12 }}
                  onClick={() => { setSelfSourcesRetryRevision(value => value + 1) }}>{tr("重试")}</button>
              </div>
              : <div role="status" style={styles.loading}>{tr("正在加载发给自己的内容…")}</div>}
          </div> : <ArkmeWideConversation
            enabled={active && activeConversation && (source.kind === 'private_chat' || source.kind === 'group_chat')}
            scopeKey={conversationKey} viewportRef={bodyRef} controlsHidden={activeSelectMode !== undefined}>
          <ArkmeInterwovenReadProvider sourceRef={source.sourceRef} scope={`${authenticatedAccountKey}:${conversationKey}`}
            enabled={activeConversation && authenticated && source.kind === 'private_chat'}>
          <div style={{ position: 'relative', display: 'flex', flex: 1, minHeight: 0 }}>
          {recordMutationSnapshot.receipts.filter(receipt => receipt.source.sourceKey && source.sourceKey
            ? receipt.source.sourceKey === source.sourceKey : receipt.source.sourceRef === source.sourceRef).slice(-1).map(receipt => <RecordMutationReceipt
            key={receipt.id} receipt={receipt} owner={recordMutations} onView={activateSource}
            onRefresh={() => { void loadTimeline(undefined, true, 40, 'refresh').catch(() => undefined) }} />)}
          <div className="arkme-conversation-body" data-arkme-width-viewport ref={bodyRef} style={{
            ...styles.body,
            ...(displayRows.length === 0 && interwovenWindow.prelude.length === 0 ? { display: 'flex', flexDirection: 'column' as const } : {}),
          }} onScroll={handleConversationScroll}
            onWheel={markUnreadLocateUserScrolled}
            onTouchStart={markUnreadLocateUserScrolled}
            onPointerDown={markUnreadLocateUserScrolled}>
            {unreadLocateBanner?.scopeKey === conversationKey && displayRows.length > 0 && <div
              role="status"
              data-arkme-unread-locate-banner={unreadLocateBanner.phase}
              style={{ ...styles.notice, position: 'sticky', top: 0, zIndex: 5 }}
            >
              {unreadLocateBanner.phase === 'locating'
                ? tr('正在定位未读消息…')
                : <>
                  {tr('已定位到首条未读')}
                  {unreadLocateBanner.target && source && <button type="button" style={styles.retry} onClick={() => {
                    const target = unreadLocateBanner.target!
                    unreadLocateUserScrolledRef.current = { scopeKey: '', scrolled: false }
                    setUnreadLocateBanner(undefined)
                    arkmeUi.showConversationTarget(source, target.itemUid, target.sendAtMillis, target.recordOwnerUserId,
                      undefined, false, false, undefined, undefined, true,
                      { deadlineAt: Date.now() + 5_000, ...(target.through === undefined ? {} : { through: target.through }) })
                  }}>{tr('点击跳转')}</button>}
                  <button type="button" aria-label={tr('关闭提示')} style={styles.retry} onClick={() => {
                    setUnreadLocateBanner(undefined)
                  }}>×</button>
                </>}
            </div>}
            {restoringSavedViewportKey === conversationKey && displayRows.length > 0 && <div
              role="status"
              data-arkme-viewport-restore-banner="true"
              style={{ ...styles.notice, position: 'sticky', top: 0, zIndex: 5 }}
            >{tr('正在恢复上次阅读位置…')}</div>}
            {conversationError !== '' && <div role="alert" style={cachedWindowSyncFailed ? styles.notice : styles.error}>
              {cachedWindowSyncFailed ? tr('同步失败，已有内容仍可阅读') : conversationError}
              {cachedWindowSyncFailed && <button type="button" style={styles.retry} onClick={() => {
                setTimelineError('')
                void loadTimeline(undefined, true, 40, 'refresh').catch(caught => setTimelineError(errorMessage(caught)))
              }}>{tr('重试')}</button>}
            </div>}
            {unifiedWindow && !unifiedWindow.complete && displayRows.length === 0 && timelineLoadingKey !== conversationKey && <div role="status" style={styles.notice}>
              部分时间线内容暂未加载，已确认内容仍可阅读。
              <button type="button" style={styles.retry} onClick={() => { void loadTimeline(undefined, true, 40, 'refresh').catch(caught => setTimelineError(errorMessage(caught))) }}>重试</button>
            </div>}
            {timelineError !== '' && displayRows.length === 0 && timelineLoadingKey !== conversationKey && <button data-arkme-feedback="neutral"
              type="button" style={styles.retry} onClick={() => {
                setTimelineError('')
                setTimelineLoadingKey(conversationKey)
                entryRetryRef.current = conversationKey
                setForegroundReadRevision(value => value + 1)
              }}>{tr("重新加载")}</button>}
            {interwovenWindow.prelude.length > 0 && <ArkmeInterwovenPrelude
              key={conversationKey} moments={interwovenWindow.prelude} onOpen={openMomentDetail} />}
            <div ref={sentinelRef} style={styles.sentinel} />
            {hasMore && <ConversationHistoryStatus loading={loadingOlder} error={olderLoadError} canLoad={nextCursor !== undefined}
              onLoad={() => { void loadOlderHistory() }} />}
            {timelineSkeletonKey === conversationKey && displayRows.length === 0 && <div
              role="status"
              aria-label={tr("正在加载会话内容")}
              style={styles.timelineSkeleton}
            >{[58, 44, 66, 50, 61].map((width, index) => <div
              key={`${width}:${index}`}
              aria-hidden
              style={{ ...styles.timelineSkeletonRow, ...(index % 3 === 1 ? styles.timelineSkeletonRowMe : {}) }}
            >
              <span style={styles.timelineSkeletonAvatar} />
              <span style={{ ...styles.timelineSkeletonBubble, width: `${width}%` }} />
            </div>)}</div>}
            <ArkmeAttachmentNavigationProvider scopeKey={attachmentScope} entries={attachmentEntries}>{displayRows.length > 0 && <ul ref={recordsRef} data-arkme-message-selection-scope data-arkme-message-selecting={activeSelectMode !== undefined} className="arkme-conversation-records" style={styles.records}>

              {source && (unifiedWindow ? <WindowedTimelineRows key={`${authenticatedAccountKey}:${conversationKey}`}
                rowIds={displayRows} scrollport={bodyRef} renderRow={renderMessageRow}
                onMountedRangeChange={setTimelineMountedRanges}
                anchorId={ui.conversationTarget?.itemUid
                  ? arkmeConversationTargetAnchor(displayRows, ui.conversationTarget)
                  : resumedUnreadAnchorId !== undefined ? resumedUnreadAnchorId
                  : pendingViewportRestoreRef.current?.sourceKey === conversationKey
                  ? pendingViewportRestoreRef.current.viewport?.anchorId
                  : conversationCacheRef.current.getViewport(conversationKey)?.anchorId} />
                : unwindowedMessageRows)}

            </ul>}</ArkmeAttachmentNavigationProvider>
            <div ref={newerSentinelRef} style={styles.sentinel} />
            {newerHasMore && (newerLoadFailed || (newerAutoPausedActive && canLoadNewer && !loadingNewer)) && <div
              role={newerLoadFailed ? 'alert' : 'status'}
              data-arkme-newer-status={newerLoadFailed ? 'error' : 'paused'}
              data-arkme-newer-load-error={newerLoadFailed || undefined}
              data-arkme-newer-paused={!newerLoadFailed && newerAutoPausedActive || undefined}
              style={{ minHeight: 36, padding: '6px 0 14px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                fontSize: 11, color: newerLoadFailed ? arkmeTheme.danger : arkmeTheme.secondary }}>
              {newerLoadFailed ? <>{tr('暂时无法加载后续消息')}
                <button type="button" disabled={loadingNewer} onClick={() => { void loadNewerHistory(true) }}
                  style={{ border: 0, padding: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>
                  {loadingNewer ? tr('正在重试…') : tr('重试加载')}
                </button></>
                : <button type="button" onClick={() => { void loadNewerHistory(true) }}
                  style={{ border: 0, padding: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>
                  {tr('继续加载后续消息')}
                </button>}
            </div>}
            <div ref={endAccessoryRef} data-arkme-conversation-end-accessory aria-hidden={activeSelectMode !== undefined || undefined}
              style={{ flexShrink: 0, visibility: activeSelectMode === undefined ? 'visible' : 'hidden', ...(displayRows.length === 0 ? { marginTop: 'auto' } : {}) }}>
              {activeConversation
                && (source?.kind === 'private_chat' || source?.kind === 'group_chat')
                && source.sourceKey !== undefined && authenticatedAccountKey !== undefined
                && <ArkmeMessagePreparingIndicator sourceKey={source.sourceKey} accountScope={authenticatedAccountKey} />}
            </div>
          </div>
          <RegionMarquee getStartArea={() => selectionStartAreaRef.current && composerRef.current
            ? { element: selectionStartAreaRef.current, boundary: composerRef.current } : undefined} viewportRef={bodyRef} scopeKey={`${authenticatedAccountKey}:${conversationKey}`}
            enabled={active && activeConversation && timelineStateKey === conversationKey && messageActionBusy === undefined
              && forwardTargetPicker === undefined && topicAssignment === undefined && drawer === undefined}
            getItems={() => [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-arkme-selection-key]') ?? [])]
              .map(element => ({ key: element.dataset.arkmeSelectionKey!, element }))}
            onCommit={commitMarqueeSelection}
            style={{ border: `1px solid ${arkmeTheme.accent}`, background: `color-mix(in srgb, ${arkmeTheme.accent} 16%, transparent)` }}
          />
          {active && activeConversation && timelineStateKey === conversationKey && <ArkmeConversationBottomControl
            key={`${authenticatedAccountKey}:${conversationKey}`}
            showBackToBottom={bottomVisibility.visible || timelineMode === 'around' || newerHasMore || unreadFallbackHasGap}
            {...(sourceIsChat ? { unreadCount: remainingUnread } : {})}
            historical={unifiedWindow !== undefined && (timelineMode === 'around' || newerHasMore)}
            onReturnToLatest={async () => {
              if (firstUnreadRequest.current || arkmeUi.getSnapshot().conversationUnreadSelection
                || arkmeUi.getSnapshot().conversationTarget?.firstUnread) return
              const generation = timelineGenerationRef.current
              const viewport = bodyRef.current
              if (sourceIsChat && remainingUnread > 0 && (
                unreadFallbackHasGap
                || (viewport && visibleMessageReadSequence(viewport) <= (getConversationReadSource()?.readSequence ?? 0))
              )) {
                const readBeforeLocate = getConversationReadSource()?.readSequence
                let located = false
                try {
                  located = await locateFirstUnread()
                } catch (caught) {
                  if (generation !== timelineGenerationRef.current || !activeConversationRef.current) return
                  if (invalidatesTimelineAccess(caught)) {
                    setTimelineError(errorMessage(caught))
                    return
                  }
                }
                if (located) return
                if (generation !== timelineGenerationRef.current || !activeConversationRef.current) return
                activateUnreadFallbackGuard(visibleUnreadLocateKey, readBeforeLocate)
              }
              if (generation === timelineGenerationRef.current && activeConversationRef.current) await returnToLatest()
            }}
          />}
          </div>
          {isArkmeOfficialAuthor(source) && timelineStateKey === conversationKey
            && timelineLoadingKey !== conversationKey && error === ''
            && conversationCacheRef.current.getTimeline(conversationKey) !== undefined
            && displayRows.length === 0 && !hasMore && !newerHasMore
            && (source?.latestSequence ?? 0) === 0
            && <ArkmeOfficialAuthorGuide />}
          {activeConversation && forwardSuccessFeedback !== undefined && <ArkmeForwardSuccessBanner
            message={forwardSuccessFeedback.message}
            avatars={forwardSuccessFeedback.targets.slice(0, 4).map(target => <ArkmeDirectorySourceAvatar key={target.sourceRef} source={target} size={30} />)}
            onOpen={() => {
              if (forwardSuccessTimerRef.current !== undefined) {
                window.clearTimeout(forwardSuccessTimerRef.current)
                forwardSuccessTimerRef.current = undefined
              }
              const target = forwardSuccessFeedback.targets[0]
              setForwardSuccessFeedback(undefined)
              if (target !== undefined) activateSource(target)
            }} />}
          {((activeSelectMode === undefined && askDsh.status) || messageActionStatus) && <div role="status" aria-live="polite" style={styles.messageActionToast}>{(activeSelectMode === undefined && askDsh.status) || messageActionStatus}</div>}
          {/* The mounted composer and its info row own the selection overlay's height. */}
          <div ref={selectionStartAreaRef} className="arkme-conversation-input-slot" style={{ position: 'relative', flex: 'none', ...(activeSelectMode !== undefined && archiveReadOnly && activeRecordReeditComposer === undefined ? { minHeight: askDsh.status ? 160 : 130 } : {}) }}>
          {archiveReadOnly && source !== undefined && <div
            aria-hidden={activeSelectMode !== undefined || undefined}
            {...(activeSelectMode === undefined ? {} : { inert: '' })}
            style={{ visibility: activeSelectMode === undefined ? 'visible' : 'hidden' }}>
            <ArkmeTopicReadOnlyNotice />
          </div>}
          {(!archiveReadOnly || activeRecordReeditComposer !== undefined) && <footer data-arkme-width-composer className="arkme-conversation-composer"
            aria-hidden={activeSelectMode !== undefined || undefined}
            {...(activeSelectMode === undefined ? {} : { inert: '' })}
            style={{ ...styles.composer, ...(activeSelectMode === undefined ? {} : { visibility: 'hidden', pointerEvents: 'none' }) }}
            onClick={event => { focusArkmeComposerFromClick(textareaRef.current, event) }}
            onDragOver={event => { if (!composerFileAddingDisabled && Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' } }}
            onDrop={event => { if (!composerFileAddingDisabled && event.dataTransfer.files.length > 0) { event.preventDefault(); void selectFiles(event.dataTransfer.files) } }}
          ><div style={styles.composerStack}>
            {activeRecordReeditComposer !== undefined && activeRecordReeditComposer.error !== ''
              && <div role="alert" style={styles.error}>{activeRecordReeditComposer.error}</div>}
            {activeRecordReeditComposer !== undefined && (activeRecordReeditComposer.conflict !== undefined
              || (activeRecordReeditComposer.snapshot?.draft !== undefined
                && activeRecordReeditComposer.snapshot.draft.baseVersion !== undefined
                && activeRecordReeditComposer.snapshot.draft.baseVersion !== activeRecordReeditComposer.snapshot.version)) && <button data-arkme-feedback="neutral"
              type="button" style={styles.retry} disabled={composerFilesDisabled}
              aria-label={activeRecordReeditComposer.conflict === 'draft' ? '重新载入草稿' : '放弃草稿并重新载入'}
              onClick={() => setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer)
                ? { ...current, recoveryConfirmation: true } : current)}
            >{activeRecordReeditComposer.conflict === 'draft' ? '重新载入草稿' : '放弃草稿并重新载入'}</button>}
            {activeRecordReeditComposer?.recoveryConfirmation && <ArkmeConfirmDialog
              titleId="arkme-reedit-recovery-title"
              title={activeRecordReeditComposer.conflict === 'draft' ? '重新载入最新草稿？' : '放弃草稿并重新载入？'}
              description={activeRecordReeditComposer.conflict === 'draft'
                ? '当前输入区将替换为其他入口保存的最新草稿。不会删除草稿或修改已保存的快记。'
                : '本机这份重新编辑草稿中的正文和附件改动将被放弃，重新载入已保存的快记。此操作不会删除线上附件。'}
              busy={activeRecordReeditComposer.busy}
              error={activeRecordReeditComposer.error}
              confirmTone={activeRecordReeditComposer.conflict === 'draft' ? 'primary' : 'danger'}
              confirmLabel={activeRecordReeditComposer.conflict === 'draft' ? '重新载入' : '放弃并重新载入'}
              busyLabel={tr("正在重新载入…")}
              onClose={() => setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer) && !current.busy
                ? { ...current, recoveryConfirmation: false } : current)}
              onConfirm={() => { void recoverRecordReedit() }}
            />}
            {composerInfoRow}
            {(quoteNavigation.back || quoteNavigation.notice) && <div role="status" style={{ padding: '4px 10px', fontSize: 12, color: arkmeTheme.secondary }}>
              {quoteNavigation.notice}
              {quoteNavigation.back && <button type="button" onClick={() => { const back = quoteNavigation.back; quoteNavigation.clear(); if (source && back) arkmeUi.showConversationTarget(source, back.itemUid, back.sendAtMillis, conversationTargetIdentity(back)) }} style={{ border: 0, background: 'transparent', color: arkmeTheme.text, cursor: 'pointer', font: 'inherit' }}>返回回复位置</button>}
            </div>}
            {activeComposerTargetItem !== undefined && <ArkmeComposerTargetPreview
              mode={activeRecordReeditComposer === undefined ? 'extension' : 'reedit'}
              {...(activeRecordReeditComposer === undefined ? composerExtensionTarget?.quote ? { label: sourceIsChat ? `回复 ${arkmeTimelineDetailSenderText(activeComposerTargetItem, conversationMembers)}` : '延展片段' } : {} : { label: tr('重新编辑:') })}
              text={activeRecordReeditComposer === undefined && composerExtensionTarget?.quote ? composerExtensionTarget.quote.text : activeComposerTargetItem.textContent.trim() || activeComposerTargetItem.title.trim()}
              quote={activeRecordReeditComposer === undefined && !!composerExtensionTarget?.quote}
              closeLabel={activeRecordReeditComposer === undefined ? composerExtensionTarget?.quote ? '取消引用' : '取消延展' : '关闭重新编辑'}
              disabled={activeRecordReeditComposer?.busy === true || preparingReeditFiles}
              onClose={() => {
                if (activeRecordReeditComposer === undefined) { arkmeComposerDraftStore.setExtensionTarget(composerDraftKey, undefined); textareaRef.current?.focus() }
                else void closeRecordReedit()
              }}>
                {(activeRecordReeditComposer !== undefined || !composerExtensionTarget?.quote) && <ArkmeComposerTargetAttachments blocks={activeComposerTargetItem.contentBlocks ?? []} />}
            </ArkmeComposerTargetPreview>}
            {activeRecordReeditComposer === undefined && composerExtensionTarget?.quote && !quoteReplySupport.ready && <div role="status" data-arkme-quote-support style={{ padding: '6px 10px', fontSize: 12, color: arkmeTheme.secondary }}>
              {quoteReplySupport.message} <button type="button" onClick={quoteReplySupport.retry} style={{ font: 'inherit', color: arkmeTheme.text, border: 0, background: 'transparent', cursor: 'pointer' }}>重新检查</button>
            </div>}
            {sourceIsChat
              && activeRecordReeditComposer === undefined
              && !directAdmission.blocked
              && activeSelectMode === undefined
              && !archiveReadOnly
              && hashTagTrigger === undefined
              && mentionTrigger === undefined
              && attachments.length === 0
              && pendingArticle === undefined
              && subscribedStickerPacks.accountKey === authenticatedAccountKey
              && subscribedStickerPacks.items.length > 0
              && <ArkmeStickerKeywordSuggestBar
                query={visibleComposerText}
                subscriptions={subscribedStickerPacks.items}
                packItemsById={stickerPackItemsById.accountKey === authenticatedAccountKey ? stickerPackItemsById.itemsById : {}}
                disabled={composerTextDisabled || stickerSuggestSending}
                onSelect={sendSuggestedPackSticker}
              />}
            {source?.directPairKey?.startsWith('pending_email:') ? <button
              type="button"
              data-arkme-pending-email-reply-bar="true"
              onClick={() => {
                const to = source.counterpartEmail?.trim()
                arkmeMailMiniApp.open({ route: 'compose', ...(to ? { to } : {}) })
              }}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                padding: '12px 16px',
                borderRadius: 12,
                border: `1px solid ${colors.border}`,
                background: 'var(--arkme-surface, #f9fafb)',
                color: 'var(--arkme-accent, #2563eb)',
                fontSize: 14,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              ✉️ {tr('点击通过即我邮箱回复')}{source.counterpartEmail ? ` (${source.counterpartEmail})` : ''}…
            </button> : <ArkmeComposerCard focused={composerInputFocused} hasTarget={composerHasTarget} highlighted={composerResize.highlighted} borderColor={colors.border}
              ref={composerRef}
              className="arkme-conversation-composer-inner"
              data-arkme-primary-composer="true"
              data-arkme-composer-focused={composerInputFocused ? 'true' : 'false'}
              data-arkme-composer-resize-highlighted={composerResize.highlighted ? 'true' : undefined}
              style={{
              ...styles.composerInner,
              }}
            >
            {composerResize.handle}
            {addMenuOpen && <ArkmeActionMenu label={tr("添加内容")} side="top"
              getAnchorRect={() => addMenuTriggerRef.current?.getBoundingClientRect() ?? null}
              onClose={() => setAddMenuOpen(false)} actions={[
                { id: 'files', label: '本地文件', icon: <IconPaperclipOutlineMedium />, onSelect: () => { setAddMenuOpen(false); fileInputRef.current?.click() } },
                activeRecordReeditComposer === undefined && { id: 'cloud', label: '云端文件', icon: <Cloud />, onSelect: () => { setResourcePicker({ kind: 'file', scope: captureComposerAsyncScope() }); setAddMenuOpen(false) } },
                activeRecordReeditComposer === undefined && { id: 'article', label: '即我文档', icon: <Article />, disabled: pendingArticle?.sending === true, onSelect: () => { if (pendingArticle?.sending) return; setArticlePickerScope(captureComposerAsyncScope()); setAddMenuOpen(false) } },
                activeRecordReeditComposer === undefined && { id: 'gallery', label: '视图库', icon: <Images />, onSelect: () => { setResourcePicker({ kind: 'gallery', scope: captureComposerAsyncScope() }); setAddMenuOpen(false) } },
                activeRecordReeditComposer === undefined && source?.kind === 'private_chat' && { id: 'write-email', label: '邮件', icon: <Article />, onSelect: () => { setAddMenuOpen(false); arkmeMailMiniApp.open({ route: 'compose', ...(source?.counterpartEmail ? { to: source.counterpartEmail } : {}) }) } },
              ]} />}
            <input ref={fileInputRef} type="file" multiple hidden onChange={event => { void selectFiles(event.currentTarget.files) }} />
            <div className="arkme-conversation-input-card">
            {pendingArticle && <div data-arkme-pending-article="true" style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '8px 12px', padding: '10px 12px', border: `1px solid ${arkmeTheme.border}`, borderRadius: 10, background: arkmeTheme.layer1, color: arkmeTheme.text }}>
              <IconEditOutlineMedium />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600 }}>{pendingArticle.article.kind === 'existing' ? pendingArticle.article.detail.title : pendingArticle.article.draft.title}</div>
                <div style={{ color: arkmeTheme.secondary, fontSize: 12, marginTop: 4 }}>{pendingArticle.sending ? '长文发送中…' : '长文将单独发送，原文字和附件保留'}</div>
                {pendingArticle.error && <div role="alert" style={{ color: arkmeTheme.danger, fontSize: 12 }}>{pendingArticle.error} {tr("· 点击发送重试")}</div>}
              </div>
              <button type="button" aria-label={tr("移除待发送长文")} disabled={pendingArticle.sending} style={{ color: arkmeTheme.secondary, background: 'transparent', border: 0, cursor: 'pointer', fontSize: 20 }} onClick={() => { if (articleDraftKey) composerArticleStore.remove(articleDraftKey) }}>×</button>
            </div>}
            {visibleComposerAttachments.length > 0 && <ArkmeAttachmentStrip attachments={visibleComposerAttachments} disabled={composerFilesDisabled}
              onMove={(from, to) => {
                if (composerFilesDisabled) return
                if (activeRecordReeditComposer === undefined) arkmeComposerDraftStore.moveAttachment(composerDraftKey, from, to)
                else setRecordReeditComposer(current => {
                  if (!sameArkmeRecordReeditSession(current, activeRecordReeditComposer)) return current
                  const next = [...current.attachments]
                  const attachment = next[from]
                  if (attachment === undefined || to < 0 || to >= next.length) return current
                  next.splice(from, 1); next.splice(to, 0, attachment)
                  return { ...current, attachments: next, error: '' }
                })
              }}
              canPreview={attachment => activeRecordReeditComposer === undefined
                ? attachment.localFile !== undefined || attachment.resourceMediaRef !== undefined
                : activeRecordReeditComposer.attachments.some(view => arkmeAttachmentId(view) === arkmeAttachmentId(attachment)
                  && arkmeRecordReeditAttachmentBlock(view) !== undefined)}
              onPreview={attachment => {
                if (activeRecordReeditComposer === undefined) {
                  const block = composerAttachmentBlock(attachment, 0)
                  if (block) {
                    if (attachmentPreviewBridge()?.version === 1) {
                      try { openSessionAttachmentPreview(attachments.flatMap((value, index) => { const item = composerAttachmentBlock(value, index); return item ? [item] : [] }), block, 'composer') }
                      catch { setError('无法创建预览窗口，请再次点击附件重试') }
                    } else setDraftPreview(block)
                  }
                } else {
                  const view = activeRecordReeditComposer.attachments.find(view => arkmeAttachmentId(view) === arkmeAttachmentId(attachment))
                  if (view !== undefined) {
                    const block = arkmeRecordReeditAttachmentBlock(view)
                    if (block !== undefined && attachmentPreviewBridge()?.version === 1) {
                      try { openSessionAttachmentPreview(activeRecordReeditComposer.attachments.flatMap(value => { const item = arkmeRecordReeditAttachmentBlock(value); return item === undefined ? [] : [item] }), block, 'composer-reedit') }
                      catch { setError('无法创建预览窗口，请再次点击附件重试') }
                    } else setDraftPreview(block)
                  }
                }
              }}
              onRemove={attachment => {
                if (composerFilesDisabled) return
                if (activeRecordReeditComposer !== undefined) {
                  setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer)
                    ? { ...current, attachments: current.attachments.filter(view => arkmeAttachmentId(view) !== arkmeAttachmentId(attachment)), error: '' }
                    : current)
                  setDraftPreview(undefined)
                  return
                }
                arkmeComposerDraftStore.removeAttachment(composerDraftKey, arkmeAttachmentId(attachment))
                if (attachment.localFile !== undefined) void callArkme('files.local.remove', { fileRef: attachment.localFile.fileRef }).catch(caught => setError(errorMessage(caught)))
              }}
            />}
            {activeRecordReeditComposer?.attachments.some(attachment => attachment.unavailable) && <div role="status" style={styles.error}>{tr("部分附件不可用，请移除后重新添加")}</div>}
            {activeConversation && draftPreview !== undefined && typeof document !== 'undefined' && createPortal(<ArkmeMediaPreview selected={draftPreview} blocks={activeRecordReeditComposer === undefined
              ? attachments.flatMap((attachment, index) => { const block = composerAttachmentBlock(attachment, index); return block ? [block] : [] })
              : activeRecordReeditComposer.attachments.flatMap(attachment => { const block = arkmeRecordReeditAttachmentBlock(attachment); return block === undefined ? [] : [block] })} onSelect={setDraftPreview} onClose={() => setDraftPreview(undefined)} openLocalFile={false} />, document.body)}
            {activeRecordReeditComposer === undefined && hashTagTrigger !== undefined && <div ref={hashTagSuggestionListRef} style={styles.mentionSuggestions} role="listbox" aria-label={tr("选择标签")}>
              {hashTagCandidates.length === 0 && !hashTagError
                ? <div style={styles.mentionSuggestionsEmpty}>{hashTagLoading ? '正在加载标签…' : '暂无匹配标签，可继续输入创建新标签'}</div>
                : hashTagCandidates.map((item, index) => <button data-arkme-feedback="neutral"
                  key={`${item.normalizedTag}:${item.tagText}`}
                  type="button"
                  role="option"
                  aria-selected={index === hashTagCandidateIndex}
                  style={{
                    ...styles.mentionSuggestionRow,
                    ...(index === hashTagCandidateIndex ? styles.mentionSuggestionRowActive : {}),
                  }}
                  onMouseEnter={() => { setHashTagCandidateIndex(index) }}
                  onMouseDown={event => {
                    event.preventDefault()
                    insertHashTagCandidate(item)
                  }}
                >
                  <span style={{ ...styles.mentionSuggestionBotAvatar, flex: 'none', fontWeight: 600 }} aria-hidden>#</span>
                  <span style={styles.mentionSuggestionText}>
                    <span style={styles.mentionSuggestionName}>{item.tagText}</span>
                    <span style={styles.mentionSuggestionSecondary}>{tr("使用")} {item.recordCount} {tr("次")}</span>
                  </span>
                </button>)}
              {hashTagError && <div role="status" style={styles.mentionSuggestionsEmpty}>{tr("标签加载失败，")}<button type="button" onMouseDown={event => event.preventDefault()} onClick={() => hashTagRetryRef.current?.()}>{tr("重试")}</button>
              </div>}
            </div>}
            {mentionTrigger !== undefined && <ArkmeMentionSuggestions session={mentionSession}
              style={styles.mentionSuggestions!}
              loading={mentionLoading}
              error={sourceIsChat && (mentionBots.error||mentionTeams.error)} onRetry={()=>{mentionBots.retry();mentionTeams.retry()}} onSelect={insertMentionCandidate}
              rowStyles={{ row: styles.mentionSuggestionRow!, rowActive: styles.mentionSuggestionRowActive!,
                avatar: styles.mentionSuggestionAvatar!, botAvatar: styles.mentionSuggestionBotAvatar!,
                text: styles.mentionSuggestionText!, name: styles.mentionSuggestionName!, secondary: styles.mentionSuggestionSecondary! }}
            />}
            <ArkmeRichComposerInput textFormat={activeRecordReeditComposer?.snapshot?.textFormat ?? activeRecordReeditComposer?.item.textFormat ?? 'plain'} markdownEnabled={activeRecordReeditComposer === undefined && markdownQuickNotesEnabled} key={activeRecordReeditComposer === undefined ? composerDraftKey : `record-reedit:${activeRecordReeditComposer.generation}`} className="arkme-conversation-textarea" ref={textareaRef} style={{ ...styles.textarea!, ...composerResize.editorStyle }} value={visibleComposerText} mentions={activeRecordReeditComposer === undefined ? composerDraft.mentions : activeRecordReeditComposer.mentions ?? []} emojis={activeRecordReeditComposer === undefined ? composerDraft.emojis : []} maxLength={activeRecordReeditComposer?.snapshot?.maxTextLength ?? (activeRecordReeditComposer?.item.displayKind === 1 ? 40000 : 20000)} placeholder={effectiveComposerPlaceholder} ariaLabel={activeRecordReeditComposer === undefined ? effectiveComposerPlaceholder : '重新编辑快记'} disabled={composerTextDisabled}
              selectionRequest={activeConversation && !composerTextDisabled
                && editedComposerSelection?.scope === composerAsyncScopeRef.current
                && authenticatedAccountKey === editedComposerSelection.scope.accountKey
                && activeRecordReeditComposer?.generation === editedComposerSelection.reeditGeneration
                ? editedComposerSelection.request : undefined}
              markdown={activeRecordReeditComposer === undefined && !directAdmission.blocked ? composerDraft.markdown : undefined}
              onMarkdownChange={(markdown, text, mentions, emojis) => {
                if (activeRecordReeditComposer === undefined && !directAdmission.blocked) arkmeComposerDraftStore.setMarkdown(composerDraftKey, markdown, text, mentions, emojis)
              }}
              onTextChange={updateComposerText}
              onInputActivity={text => {
                messagePreparing.input(text)
                if (text.trim() && recordInputCaptureDraftKey) recordInputCaptureOwner.beginUserInput(recordInputCaptureDraftKey)
              }}
              onFocus={() => { messagePreparing.focus(true); setComposerInputFocused(true) }}
              onBlur={() => { messagePreparing.focus(false); setComposerInputFocused(false) }}
              onSelectionChange={updateComposerRichTrigger}
              onPaste={event => {
                if (composerFileAddingDisabled) return
                const files = arkmeClipboardFiles(event.clipboardData)
                if (files.length === 0) return
                event.preventDefault()
                const restoreFocus = beginPasteFocus()
                setEditedComposerSelection(undefined)
                void selectFiles(files, true).finally(restoreFocus)
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (activeRecordReeditComposer === undefined && hashTagTrigger !== undefined) {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    dismissedHashTagStartRef.current = hashTagTrigger.startIndex
                    setHashTagTrigger(undefined)
                    return
                  }
                  if (event.key === 'ArrowDown' && hashTagCandidates.length > 0) {
                    event.preventDefault()
                    setHashTagCandidateIndex(index => (index + 1) % hashTagCandidates.length)
                    return
                  }
                  if (event.key === 'ArrowUp' && hashTagCandidates.length > 0) {
                    event.preventDefault()
                    setHashTagCandidateIndex(index => (index + hashTagCandidates.length - 1) % hashTagCandidates.length)
                    return
                  }
                  if ((event.key === 'Enter' || event.key === 'Tab') && hashTagCandidates.length > 0) {
                    event.preventDefault()
                    const selectedCandidate = hashTagCandidates[Math.min(hashTagCandidateIndex, hashTagCandidates.length - 1)]
                    if (selectedCandidate !== undefined) insertHashTagCandidate(selectedCandidate)
                    return
                  }
                }
                if (mentionTrigger !== undefined && !event.nativeEvent.isComposing) {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setMentionTrigger(undefined)
                    return
                  }
                  if (event.key === 'ArrowDown' && mentionCandidates.length > 0) {
                    event.preventDefault()
                    mentionSession.move(1)
                    return
                  }
                  if (event.key === 'ArrowUp' && mentionCandidates.length > 0) {
                    event.preventDefault()
                    mentionSession.move(-1)
                    return
                  }
                  if ((event.key === 'Enter' || event.key === 'Tab') && mentionSession.rows.length > 0) {
                    event.preventDefault()
                    const selectedCandidate = mentionSession.activeCandidate
                    if (selectedCandidate !== undefined) insertMentionCandidate(selectedCandidate)
                    return
                  }
                }
                if (activeRecordReeditComposer !== undefined && !event.nativeEvent.isComposing && (event.key === 'Backspace' || event.key === 'Delete')) {
                  const deletion = arkmeComposerAtomicDeletion(visibleComposerText, activeRecordReeditComposer.mentions ?? [],
                    textareaRef.current?.selectionStart ?? visibleComposerText.length,
                    textareaRef.current?.selectionEnd ?? visibleComposerText.length,
                    event.key === 'Backspace' ? 'backward' : 'forward')
                  if (deletion) {
                    event.preventDefault()
                    updateComposerText(deletion.text)
                    focusEditedComposer(deletion.caretIndex)
                    return
                  }
                }
                if (activeRecordReeditComposer === undefined && !event.nativeEvent.isComposing && (event.key === 'Backspace' || event.key === 'Delete')) {
                  const caret = arkmeComposerDraftStore.deleteMentionAtSelection(
                    composerDraftKey,
                    textareaRef.current?.selectionStart ?? draft.length,
                    textareaRef.current?.selectionEnd ?? draft.length,
                    event.key === 'Backspace' ? 'backward' : 'forward',
                  )
                  if (caret !== undefined) {
                    event.preventDefault()
                    focusEditedComposer(caret)
                    return
                  }
                }
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  if (canSend) void send()
                }
              }} />
            </div>
            <div data-arkme-composer-footer="tools" style={styles.tools}><div style={styles.toolGroup}><ArkmeComposerToolButton ref={addMenuTriggerRef} onPointerDown={event => event.stopPropagation()} aria-label={tr("添加内容")} aria-haspopup="menu" aria-expanded={addMenuOpen} disabled={composerFileAddingDisabled} onClick={() => { setAddMenuOpen(value => !value) }}>{activeRecordReeditComposer !== undefined && preparingReeditFiles ? <ArkmeFilePreparingIndicator /> : <ArkmeComposerPlusIcon />}</ArkmeComposerToolButton><ArkmeEmojiPicker
              representation={selectedTeamIdentity?.selection}
              speakAsPersonal={speakAsPersonalInDelegatedGroup}
              key={`emoji-picker:${authenticatedAccountKey}:${conversationOverlayKey}`}
              accountKey={authenticatedAccountKey}
              disabled={activeSelectMode !== undefined || directAdmission.blocked || activeRecordReeditComposer !== undefined}
              scopeKey={composerDraftKey}
              stickerPacksEnabled
              {...(source?.kind === 'private_chat' || source?.kind === 'group_chat' ? { sourceRef: source.sourceRef } : {})}
              onOpenStickerMarket={() => { arkmeUi.showMarketplace({ section: 'published', category: 'sticker' }) }}
              onLaunchWorkshop={context => { arkmeStickerPackStore.openWorkshop(context) }}
              getCaretGeometry={() => textareaRef.current?.getCaretGeometry()}
              getEditorGeometry={() => textareaRef.current?.getEditorGeometry()}
              onSelect={insertEmoji}
              onUploadSticker={async file => {
                if (composerDraftKey === undefined) throw new Error('请先选择聊天')
                return await uploadFavoriteSticker(file)
              }}
              onStickerSent={async () => {
                if (!sameComposerAsyncScope(renderedComposerAsyncScope)) return
                await loadTimeline(undefined, false, 40, 'return-to-latest')
              }}
              onError={message => { setError(message) }}
            />{authenticatedUserId !== undefined && activeRecordReeditComposer === undefined && arkmeSourceSupportsRecordInputCapture(source?.kind) && <ArkmeComposerScreenshotButton
              userId={authenticatedUserId}
              scope={composerAsyncScopeRef.current}
              active={activeConversation}
              disabled={composerFileAddingDisabled || activeSelectMode !== undefined || !activeConversation}
              isCurrent={() => sameComposerAsyncScope(renderedComposerAsyncScope) && recordReeditComposerRef.current === undefined}
              onBegin={options => {
                syncComposerUserInput(true)
                textareaRef.current?.focus({ preventScroll: true })
                return beginPasteFocus({ nativeDialog: true, ...options })
              }}
              onFile={file => selectFiles([file], true)}
              onError={message => setError(message)}
            />}<ArkmeDictationButton key={`dictation:${composerDraftKey}:${activeRecordReeditComposer?.item.itemUid ?? ''}`} scopeKey={composerDraftKey} active={activeConversation && activeSelectMode === undefined} disabled={composerFilesDisabled || directAdmission.blocked} getTarget={() => textareaRef.current?.createDictationTarget?.()} onBusyChange={setDictationBusy} /></div><div style={styles.composerSendArea}>
              {authenticatedUserId !== undefined && authenticatedAccountKey !== undefined
                && source !== undefined && isArkmeSelfWorkspaceSource(source)
                && activeRecordReeditComposer === undefined && <ArkmeSelfRolePicker
                  accountKey={authenticatedAccountKey}
                  userId={authenticatedUserId}
                  selectedRole={selectedSelfRole}
                  onSelect={setSelectedSelfRole}
                  selfAvatarRef={selfProfile?.avatarRef}
                  disabled={composerFilesDisabled || activeSelectMode !== undefined}
                />}
              {authenticatedAccountKey !== undefined && source?.kind === 'group_chat'
                && activeRecordReeditComposer === undefined && <TeamGroupIdentityPicker
                  key={JSON.stringify([authenticatedAccountKey, source.sourceRef])}
                  accountKey={authenticatedAccountKey} sourceRef={source.sourceRef} selfAvatarRef={selfProfile?.avatarRef}
                  value={selectedTeamIdentity} onSelect={selectTeamIdentity} onContextChange={handleTeamGroupContextChange}
                  disabled={composerFilesDisabled || activeSelectMode !== undefined}
                />}
              <ArkmeComposerSendButton
                disabled={!canSend}
                ariaLabel={activeRecordReeditComposer === undefined ? pendingArticle ? '发送长文' : tr("发送消息") : '保存重新编辑'}
                shortcutHint={attachmentPreparationHint(visibleComposerAttachments) ?? tr("Enter发送 / Shift+Enter换行")}
                onClick={() => { void send() }}
              />
            </div></div>
            {arkmeSourceSupportsRecordInputCapture(source?.kind) && <ArkmeBackgroundSoundWaveform
              owner={recordInputCaptureOwner}
              draftKey={recordInputCaptureDraftKey}
            />}
          </ArkmeComposerCard>}
          </div></footer>}
          {activeSelectMode !== undefined && <ArkmeMessageSelectionBar style={styles.selectBar} count={selectedMessageCount} actions={[
            source !== undefined && isArkmeSelfWorkspaceSource(source) && {
              id: 'assign', label: tr('指定主题'), icon: <ArkmeSelectActionIcon kind="assign" size={20} />,
              disabled: messageActionBusy !== undefined || !canAssignRecordTopics(selectedMessageItems) || selectedMessageItems.length !== selectedMessageCount,
              onSelect: anchor => { if (selectedMessageItems.length === selectedMessageCount) openRecordTopicAssignment(selectedMessageItems, anchor) },
            },
            { id: 'copy', label: ARKME_MESSAGE_SELECT_ACTION_LABELS[0], icon: <ArkmeSelectActionIcon kind="copy" />,
              disabled: !arkmeCanCopySelectedMessageText(selectedMessageItems.length, messageActionBusy !== undefined), onSelect: () => { void copySelectedMessageText() } },
            { id: 'link', label: ARKME_MESSAGE_SELECT_ACTION_LABELS[1], icon: <ArkmeSelectActionIcon kind="link" />,
              disabled: !selectedMessagesSupportSnapshotBatch || messageActionBusy !== undefined, onSelect: () => { void copyMessageLink(selectedMessageItems) } },
            { id: 'forward', label: messageActionBusy === 'forward' ? '转发中' : ARKME_MESSAGE_SELECT_ACTION_LABELS[2], icon: <ArkmeSelectActionIcon kind="forward" />,
              disabled: !selectedMessagesSupportSnapshotBatch || messageActionBusy !== undefined, onSelect: () => { openForwardTargetPicker() } },
            { id: 'ask-dsh', label: askDsh.busy ? '准备中' : '问 DSH', icon: <AskDshIcon size={22} />,
              reason: selectedMessagesCanAskDsh ? '将所选快记及原件添加到 DSH 新对话，等待手动发送' : '请选择 1 至 100 条可读取的快记',
              disabled: !selectedMessagesCanAskDsh || messageActionBusy !== undefined,
              onSelect: () => { if (source) void askDsh.run(source.sourceRef, askDshNotesWithLocalNames(selectedMessageItems, source, conversationMemberByRef, selfProfile)) } },
            { id: 'delete', label: tr('删除'), icon: <Trash size={22} />, danger: true,
              reason: selectedMessagesCanDelete ? tr('删除') : '包含暂不可删除的消息', disabled: !selectedMessagesCanDelete || messageActionBusy !== undefined,
              onSelect: () => { if (source && selectedMessagesCanDelete && messageActionBusy === undefined) setRecordDeletion({ scopeKey: topicAssignmentScopeKey, sourceRef: source.sourceRef, items: [...selectedMessageItems] }) } },
            { id: 'close', label: ARKME_MESSAGE_SELECT_ACTION_LABELS[3], icon: <ArkmeSelectActionIcon kind="close" size={18} />,
              disabled: messageActionBusy !== undefined, onSelect: exitMessageSelectMode },
          ]}>
            {selectedMessageCount > 0 && !selectedMessagesSupportSnapshotBatch && <div
              role="status" style={{ flexBasis: '100%', boxSizing: 'border-box', padding: '6px 16px', textAlign: 'center', color: arkmeTheme.secondary, fontSize: 12 }}
            >{selectedMessageCount > 100 ? `已选择 ${selectedMessageCount} 条消息，批量操作最多支持 100 条，请减少选择后操作`
              : '选中的消息包含暂不支持复制链接或转发的内容，可取消这些消息后操作'}</div>}
            {askDsh.status && <div role="status" aria-live="polite" style={{ flexBasis: '100%', textAlign: 'center', color: arkmeTheme.secondary, fontSize: 12, overflowWrap: 'anywhere' }}>{askDsh.status}</div>}
          </ArkmeMessageSelectionBar>}
          </div>
        </ArkmeInterwovenReadProvider>
        </ArkmeWideConversation>}
        {forwardDialog}
        {worldPublishLayer}
        {activeConversation && messageMenu !== undefined && messageMenuItem !== undefined
          && (messageMenu.recoveryTaskRef === undefined || messageMenuTask !== undefined) && <ArkmeMessageContextMenu
          selectedText={messageMenu.selectedText} copyIcon={<ArkmeMessageActionIcon kind="copy" />}
          onCopySelection={text => { void copyMessageTextValue(text) }} onCopyMessage={() => { void copyMessageText(messageMenuItem) }}
          point={{ x: messageMenu.left, y: messageMenu.top }} pointAnchor={messageMenu.anchor} onClose={closeMessageMenu}
          autoFocus={messageMenuTask !== undefined}
          actions={messageMenuTask !== undefined ? [
            canRetryMessageMenuTask && { id: 'retry-send', label: tr('重试发送'), icon: <ArrowClockwiseIcon size={16} />, onSelect: () => { void runFileRecovery(messageMenuTask, 'retry') } },
            !canRetryMessageMenuTask && messageMenuTask.state === 'uncertain' && { id: 'check-send', label: tr('检查发送结果'), icon: <ArrowClockwiseIcon size={16} />, onSelect: () => { void runFileRecovery(messageMenuTask, 'reconcile') } },
            { id: 'discard-send', label: tr('清除本地记录'), icon: <TrashIcon size={16} />, danger: true, onSelect: () => { void runFileRecovery(messageMenuTask, 'discard') } },
          ] : conversationMessageMenu([
            !!messageMenuItem.messageActionRef && authenticatedAccountKey !== undefined && activeSelectMode === undefined && { id: 'reaction', label: '表态', icon: <ReactionAddIcon />, onSelect: () => {
              setReactionMenuRequest({ scope: authenticatedAccountKey, occurrenceKey: arkmeTimelineOccurrenceKey(messageMenuItem) })
              closeMessageMenu()
            } },
            { id: 'copy', label: ARKME_MESSAGE_ACTION_MENU_LABELS[0], icon: <ArkmeMessageActionIcon kind="copy" />, onSelect: () => { void copyMessageText(messageMenuItem) } },
            { id: 'link', label: ARKME_MESSAGE_ACTION_MENU_LABELS[1], icon: <ArkmeMessageActionIcon kind="link" />, disabled: arkmeTimelineMessageActionRef(messageMenuItem) === '', onSelect: () => { void copyMessageLink([messageMenuItem]) } },
            !archiveReadOnly && { id: 'extend', label: ARKME_MESSAGE_ACTION_MENU_LABELS[2], icon: <ArkmeDesktopExtensionIcon />, disabled: arkmeTimelineMessageActionRef(messageMenuItem) === '', onSelect: () => startMessageExtension(messageMenuItem) },
            arkmeCanReeditTimelineMessage(messageMenuItem) && { id: 'edit', label: ARKME_MESSAGE_REEDIT_ACTION_LABEL, icon: <ArkmeMessageActionIcon kind="edit" />, onSelect: () => openRecordReedit(messageMenuItem) },
            source !== undefined && isArkmeSelfWorkspaceSource(source) && { id: 'assign', label: '指定主题', icon: <ArkmeSelectActionIcon kind="assign" size={16} />, disabled: !canAssignRecordTopics([messageMenuItem]), onSelect: () => openRecordTopicAssignment([messageMenuItem], messageMenu.anchor) },
            { id: 'select', label: ARKME_MESSAGE_ACTION_MENU_LABELS[3], icon: <ArkmeMessageActionIcon kind="select" />, onSelect: () => enterMessageSelectMode(messageMenuItem) },
            { id: 'forward', label: ARKME_MESSAGE_ACTION_MENU_LABELS[4], icon: <ArkmeMessageActionIcon kind="forward" />, disabled: arkmeTimelineMessageActionRef(messageMenuItem) === '', onSelect: () => openForwardTargetPicker([messageMenuItem]) },
            canPublishSelfNote(source, messageMenuItem) && authenticatedAccountKey !== undefined && { id: 'world', label: '发到世界', icon: <Globe size={16} />, onSelect: () => {
              if (!source) return
              openWorldPublish({ accountKey: authenticatedAccountKey, privacyScope: 'self', origin: { sourceRef: source.sourceRef, itemUid: messageMenuItem.itemUid } }); closeMessageMenu()
            } },
            { id: 'ask-dsh', label: askDsh.busy ? '准备中' : '问 DSH', icon: <AskDshIcon size={20} />,
              disabled: source === undefined || arkmeTimelineMessageActionRef(messageMenuItem) === '' || messageMenuItem.quickNoteDetailsSupported === false || messageActionBusy !== undefined,
              onSelect: () => {
                if (!source || messageActionBusy !== undefined || arkmeTimelineMessageActionRef(messageMenuItem) === '' || messageMenuItem.quickNoteDetailsSupported === false) return
                closeMessageMenu()
                void askDsh.run(source.sourceRef, askDshNotesWithLocalNames([messageMenuItem], source, conversationMemberByRef, selfProfile))
              },
            },
            arkmeCanReportTimelineMessage(source, messageMenuItem) && { id: 'report', label: ARKME_MESSAGE_REPORT_ACTION_LABEL, icon: <ArkmeMessageActionIcon kind="report" />, onSelect: () => openMessageReport(messageMenuItem) },
            source?.kind === 'topic' && !archiveReadOnly && activeTopicArchive.state?.effectiveArchived !== true
              && messageMenuItem.isMe && arkmeTimelineMessageActionRef(messageMenuItem) !== ''
              && !sendPlaceholders.has(messageMenuItem.itemUid) && {
                id: 'archive',
                label: tr('归档'),
                icon: <Archive size={16} aria-hidden />,
                disabled: archivingRecordUids.has(messageMenuItem.itemUid),
                onSelect: () => { void archiveTimelineRecord(messageMenuItem) },
              },
            arkmeCanOpenMessageSnapshot(messageMenuItem) && { id: 'detail', onSelect: () => openMessageSnapshot(messageMenuItem) },
            ...(!unavailableRecalls.has(arkmeTimelineOccurrenceKey(messageMenuItem)) &&
              arkmeCanWithdrawTimelineMessage(source, messageMenuItem, groupSelfRole) ? [
                { type: 'separator' as const, id: 'withdraw-divider' },
                { id: 'withdraw', label: '撤回', icon: <ArkmeMessageActionIcon kind="withdraw" />, danger: true, onSelect: () => openMessageWithdrawal(messageMenuItem) },
              ] : []),
          ])}
        />}
        {activeConversation && messageReportTarget !== undefined && <ArkmeMessageReportDialog
          item={messageReportTarget.item}
          sourceRef={messageReportTarget.sourceRef}
          onClose={() => { setMessageReportTarget(undefined) }}
          onSubmitted={() => {
            setMessageReportTarget(undefined)
            showMessageActionStatus('举报已提交')
          }}
        />}
        {activeConversation && !hideSyncWindow && messageWithdrawalTarget && messageWithdrawalTarget.sourceRef === source?.sourceRef && <ArkmeMessageWithdrawalDialog
          item={messageWithdrawalTarget.item}
          sourceRef={messageWithdrawalTarget.sourceRef}
          onClose={() => { setMessageWithdrawalTarget(undefined) }}
          onSubmitting={setWithdrawalSubmitting}
          onUnavailable={() => {
            const key = arkmeTimelineOccurrenceKey(messageWithdrawalTarget.item)
            setUnavailableRecalls(current => new Set([...current].slice(-63).concat(key)))
            setMessageWithdrawalTarget(undefined)
            showMessageActionStatus(tr(RECALL_UNAVAILABLE_MESSAGE))
          }}
          onWithdrawn={result => {
            const previous = messageWithdrawalTarget.notice
            if (previous?.recall?.timelineItemKey === result.timelineItemKey) {
              const notice = { ...previous, recall: { ...previous.recall, ...(result.snapshotRef ? { snapshotRef: result.snapshotRef } : {}) } }
              if (messageWithdrawalTarget.item.isMe) recentRecall.current = { sourceKey: conversationKey,
                generation: timelineGenerationRef.current, windowRevision: timelineWindowRevisionRef.current, confirmedAt: Date.now(), notice }
              const cached = conversationCacheRef.current.getTimeline(conversationKey)
              if (cached?.unified) conversationCacheRef.current.storeTimeline(conversationKey, {
                ...cached, unified: projectChatRecall(cached.unified, notice),
                items: cached.items.filter(item => item.timelineItemKey !== result.timelineItemKey),
              })
              setTimelineView(current => current.sourceKey !== conversationKey || !current.unified ? current : ({
                ...current, unified: projectChatRecall(current.unified, notice),
                items: current.items.filter(item => item.timelineItemKey !== result.timelineItemKey),
              }))
            }
            arkmeChatTimelineDelta.applyTimelineChange({
              sourceKey: conversationKey,
              timelineItemKey: result.timelineItemKey,
              changeKind: 'deleted',
              changeVersion: result.withdrawnAtMillis,
              relationTerminal: true,
              throughSequence: messageWithdrawalTarget.item.sequence ?? source?.latestSequence ?? 0,
            })
            setMessageWithdrawalTarget(undefined)
            showMessageActionStatus(result.alreadyWithdrawn ? '消息已撤回' : '已撤回')
            timelineRefreshScheduler.request(0)
          }}
        />}
        {activeConversation && snapshot !== undefined && <ArkmeMessageSnapshotDialog
          {...(snapshot.redactPreview ? {} : { item: snapshot.item })}
          {...(snapshot.detail === undefined ? {} : { detail: snapshot.detail })}
          loading={snapshot.loading}
          {...(snapshot.loadError === undefined ? {} : { loadError: snapshot.loadError })}
          backgroundSoundEnabled={backgroundSoundSupported && backgroundSoundEligibilityReason === 'eligible'
            && backgroundSoundCaptureEnabled}
          backgroundSoundMicrophonePermission={backgroundSoundMicrophonePermission}
          backgroundSoundSupported={backgroundSoundCapabilityKnown ? backgroundSoundSupported : true}
          backgroundSoundEligibilityReason={backgroundSoundEligibilityReason}
          onEnableBackgroundSound={() => {
            closeMessageSnapshot()
            arkmeUi.openDshSettings('general')
          }}
          onAuthorizeBackgroundSound={() => {
            const openedSession = activeSnapshotSessionRef.current
            const targetAccountKey = authenticatedAccountKey
            const targetConversationKey = conversationKey
            const sameOpenedSnapshot = () => {
              const currentAuth = arkmeAuthStore.getSnapshot().auth
              const currentAccountKey = currentAuth?.status === 'authenticated'
                ? `${currentAuth.environment}:${String(currentAuth.userId)}`
                : undefined
              return openedSession !== 0
                && activeSnapshotSessionRef.current === openedSession
                && currentAccountKey === targetAccountKey
                && activeConversationRef.current
                && activeSourceKeyRef.current === targetConversationKey
            }
            void requestArkmeBackgroundSoundPermission().then(() => {
              if (sameOpenedSnapshot()) showMessageActionStatus(tr('背景音麦克风已授权，后续输入时自动记录'))
            }).catch(() => {
              if (sameOpenedSnapshot() && arkmeMicrophoneCapturePermissionState() === 'prompt') {
                closeMessageSnapshot()
                arkmeUi.openDshSettings('general')
              }
            })
          }}
          onRetry={() => { openMessageSnapshot(snapshot.item, { redacted: snapshot.redactPreview === true }) }}
          onClose={closeMessageSnapshot}
        />}
        {activeConversation && source !== undefined && memberMenu !== undefined && visibleMemberMenu !== undefined && <ArkmeMemberActionMenu
          member={visibleMemberMenu}
          sourceKind={source.kind}
          position={memberMenu.position}
          hoverAnchor={memberMenu.hoverAnchor}
          hoverSide={memberMenu.hoverSide}
          onMention={() => { insertMemberMention(visibleMemberMenu) }}
          onPrivateChat={() => { openPrivateChatForMember(visibleMemberMenu) }}
          onWorld={() => { openWorldForMember(visibleMemberMenu) }}
          onRecords={mode => { openMemberRecords(visibleMemberMenu, mode) }}
          canRemove={source.kind === 'group_chat' && groupSelfRole === 'owner' && memberInteraction.member?.status === 'active' && !visibleMemberMenu.isSelf && memberInteraction.member?.isOwner === false}
          onRemove={() => { if (memberInteraction.member) setMemberRemovalTarget(memberInteraction.member); closeMemberMenu() }}
          canMention={composerDraftKey !== undefined && composerMentionsEnabled}
          loading={memberInteraction.loading} error={memberInteraction.error} onRetry={memberInteraction.retry}
          onClose={closeMemberMenu}
        />}
        {activeConversation && source?.kind === 'group_chat' && authenticatedAccountKey !== undefined && botMenu !== undefined && <ArkmeBotAvatarActionMenu
          key={`${authenticatedAccountKey}:${source.sourceRef}:${botMenu.identity.itemUid}`}
          accountKey={authenticatedAccountKey}
          sourceRef={source.sourceRef}
          identity={botMenu.identity}
          hoverAnchor={botMenu.hoverAnchor}
          hoverSide={botMenu.hoverSide}
          position={botMenu.position}
          onMention={insertBotMention}
          onRecords={mode => { openBotRecords(botMenu.identity, mode) }}
          canRemove={groupSelfRole === 'owner'}
          onRemove={bot => { openBotRemoval(botMenu.identity, bot) }}
          onClose={closeBotMenu}
        />}
        {activeConversation && source?.kind === 'group_chat' && botRemovalTarget !== undefined && <ArkmeBotRemoveDialog
          sourceRef={source.sourceRef}
          bot={botRemovalTarget.bot}
          onClose={() => { setBotRemovalTarget(undefined) }}
          onRemoved={() => {
            if (authenticatedAccountKey && botRemovalTarget.identity.directoryKey) {
              arkmeInvalidateBotAvatarResolution(authenticatedAccountKey, source.sourceRef, botRemovalTarget.identity.directoryKey)
            }
            arkmeGroupBotsChanged(authenticatedAccountKey, source.sourceRef, botRemovalTarget.bot.botRef)
            setBotRemovalTarget(undefined)
            showMessageActionStatus(tr('Bot 已移出群聊'))
          }}
        />}
        {activeConversation && source?.kind === 'group_chat' && memberRemovalTarget !== undefined && <ArkmeGroupMemberRemoveDialog
          sourceRef={source.sourceRef}
          member={memberRemovalTarget}
          onClose={() => { setMemberRemovalTarget(undefined) }}
          onRemoved={result => {
            setMemberRemovalTarget(undefined)
            arkmeConversationMembers.remove(authenticatedAccountKey, source, result.memberRef)
            arkmeGroupMemberPresence.removeMember(authenticatedAccountKey, source, result.memberRef)
            showMessageActionStatus(result.joinRestricted ? '已移出群聊，并禁止再次加入' : '已移出群聊')
          }}
        />}
        {activeConversation && visibleMemberProfile !== undefined && <ArkmeMemberProfileCard
          copyLinkTarget={visibleMemberProfile.isSelf ? { kind: 'self' } : source?.kind === 'private_chat' ? { kind: 'source', sourceRef: source.sourceRef } : source ? { kind: 'member', sourceRef: source.sourceRef, memberRef: visibleMemberProfile.memberRef } : undefined}
          member={visibleMemberProfile}
          showTopicNickname={source?.kind === 'group_chat'}
          hideSend={source?.kind === 'private_chat' && !visibleMemberProfile.isSelf}
          busy={privateChatBusy}
          error={memberContactError || undefined}
          closeWhileBusy
          onClose={closeMemberProfile}
          onSend={() => { openPrivateChatForMember(visibleMemberProfile) }}
          teamContact={!conversationWindowRequested() && !visibleMemberProfile.isSelf && source && authenticatedAccountKey ? {
            accountKey: authenticatedAccountKey, person: {
              recipient: { kind: 'chat-member', sourceRef: source.sourceRef, memberRef: visibleMemberProfile.memberRef },
              displayName: visibleMemberProfile.displayName, avatarRef: visibleMemberProfile.avatarRef,
            },
          } : undefined}
        />}
        {activeConversation && source !== undefined && authenticatedAccountKey !== undefined && botProfile !== undefined && <ArkmeBotAvatarProfileCard
          key={`${authenticatedAccountKey}:${source.sourceRef}:${botProfile.identity.itemUid}`}
          accountKey={authenticatedAccountKey}
          sourceRef={source.sourceRef}
          identity={botProfile.identity}
          onChat={openBotChat}
          onClose={() => { setBotProfile(undefined) }}
        />}
        {activeConversation && source?.kind === 'group_chat' && groupSelfRole === 'owner' && !memberEventTimeline.unavailable
          && memberEventProfile?.scope === memberEventScope && <ArkmeMemberEventProfileDialog
            key={`${memberEventScope}:${memberEventProfile.event.eventId}`}
            sourceRef={source.sourceRef} event={memberEventProfile.event}
            onClose={() => { setMemberEventProfile(undefined) }}
            onUnavailable={() => { memberEventTimeline.revoke() }}
            onError={setError}
            onOpen={result => { setMemberEventProfile(undefined); activateSource(result.source) }}
          />}
        {activeConversation && source !== undefined && memberRecords !== undefined && <ArkmeMemberRecordsPanel
          accountKey={authenticatedAccountKey}
          sourceName={source.kind === 'private_chat' ? tr('与TA的私聊') : source.displayName}
          source={source}
          onOpenOrigin={(item, origin) => { setMemberRecords(undefined); arkmeUi.showConversationTarget(origin ?? source, item.itemUid, item.sendAtMillis, item.recordOwnerUserId) }}
          sourceRef={source.sourceRef}
          sourceIdentityKey={conversationKey}
          member={memberRecords.member}
          mode={memberRecords.mode}
          onClose={() => { setMemberRecords(undefined) }}
        />}
        {activeConversation && source?.kind === 'group_chat' && botRecords !== undefined && <ArkmeLoadedBotRecordsPanel
          sourceRef={source.sourceRef}
          sourceIdentityKey={conversationKey}
          botName={botRecords.identity.name}
          mode={botRecords.mode}
          items={loadedBotRecords}
          onClose={() => { setBotRecords(undefined) }}
        />}
        {activeConversation && worldDetail !== undefined && <ArkmeWorldRecordDetail
          key={worldDetail.timelineRecordRef}
          item={worldDetail.item}
          readRecordRef={worldDetail.timelineRecordRef}
          shellStyle={{}}
          onClose={() => {
            if (authenticatedAccountKey) {
              timelineWorldCardStore.revalidate(authenticatedAccountKey, worldDetail.timelineRecordRef)
            }
            setWorldDetail(undefined)
          }}
          onUnavailable={() => {
            if (authenticatedAccountKey) {
              timelineWorldCardStore.markUnavailable(authenticatedAccountKey, worldDetail.timelineRecordRef)
            }
          }}
          onRevalidated={updated => {
            if (authenticatedAccountKey) {
              timelineWorldCardStore.recordLoaded(authenticatedAccountKey, worldDetail.timelineRecordRef, updated)
            }
          }}
          renderAvatar={item => <WorldAuthorAvatar item={item} />}
          renderContent={item => <>
            <WorldStructuredDetailFallback item={item} />
            <WorldCard
              item={item}
              detail
              playable={false}
              voiceprintActive={false}
              voiceprintLoading={false}
              interactionsOpen
              onOpenInteractions={() => {}}
              onInteractionCreated={() => {
                if (authenticatedAccountKey) {
                  timelineWorldCardStore.revalidate(authenticatedAccountKey, worldDetail.timelineRecordRef)
                }
              }}
              onToggleVoiceprint={() => {}}
            />
          </>}
        />}
        {activeConversation && drawer === 'detail' && detailItem !== undefined && <>
          <ArkmeConversationDetailDismiss onClose={() => setDrawer(undefined)} />
          {detailItem.forwardRecords !== undefined && <ForwardRecordsDetail
            key={detailItem.itemUid}
            item={detailItem}
            sourceBadge={detailConversationBadge}
            onPrivateChatOpened={activateSource}
            onClose={() => { setDrawer(undefined) }}
          />}
          {detailSharedRecording !== undefined && <RelatedRecordingDetail
            key={detailItem.itemUid}
            item={detailSharedRecording}
            thoughts={<RecordThoughtContent item={detailItem}/>}
            showReadOnlyLabel={false}
            {...(detailSharedRecording.sharedRecordingDetailRef === undefined ? {} : {
              loadDetail: async (_item: ArkmeRelatedRecordingItem, signal?: AbortSignal) => arkmeRelatedRecordingItemFromSharedRecordingPreview(
                await callArkme<ArkmeSharedRecordingPreview>(
                  'source.shared-recording-detail',
                  { detailRef: detailSharedRecording.sharedRecordingDetailRef, sourceRef: source!.sourceRef },
                  signal,
                ),
                detailItem,
              ),
            })}
            onClose={() => { setDrawer(undefined) }}
          />}
        </>}
        {activeConversation && drawer === 'detail' && detailItem?.callRecord !== undefined && <ArkmeCallDetailDrawer
          key={`${authenticatedAccountKey}:${conversationOverlayKey}:${detailItem.itemUid}`}
          item={detailItem}
          initialVideoUrl={detailCallVideoUrl}
          onClose={() => { setDrawer(undefined) }}
        />}
        {activeConversation && drawer === 'detail' && detailItem !== undefined && detailItem.callRecord === undefined && detailItem.forwardRecords === undefined && detailSharedRecording === undefined && <ArkmeTimelineDetailDrawer
          key={`${authenticatedAccountKey ?? 'signed-out'}:${detailItem.itemUid}`}
          item={projectRecordReedit(detailItem, reeditSubmissions.jobs)}
          detailLoading={personalDetail.loading}
          detailError={personalDetail.error}
          onRetryDetail={personalDetail.retry}
          sourceBadge={detailConversationBadge}
          sourceRef={source?.sourceRef}
          sourceIdentityKey={conversationKey}
          canExtend={!archiveReadOnly}
          sourceKind={source?.kind}
          {...(detailTopicPath === undefined ? {} : { selfTopicPath: detailTopicPath })}
          {...(detailTopicPresentation !== undefined ? { selfTopicSource: detailTopicPresentation.topic }
            : source?.kind === 'topic' ? { selfTopicSource: source } : {})}
          onOpenSelfTopic={topic => { setDrawer(undefined); activateSelfSource(topic) }}
          onOpenExtensionParent={parent => { if (parent.quote) { setDrawer(undefined); openTimelineExtensionParent(parent, detailItem) } else openExtensionParentDetail(parent) }}
          {...(detailBackStack.length === 0 ? {} : { onBackToExtension: () => {
            const previous = detailBackStack[detailBackStack.length - 1]
            if (previous === undefined) return
            if (arkmeSourceIdentityKey(previous.source) === conversationKey
              && findConversationRecord(items, previous, item => item)) {
              setDetailBackStack(current => current.slice(0, -1))
              setDetailTarget({ itemUid: previous.itemUid, recordOwnerUserId: previous.recordOwnerUserId, sequence: previous.sequence })
              setShowOriginal(sourceIsChat)
            } else {
              arkmeUi.showConversationTarget(previous.source, previous.itemUid, previous.sendAtMillis,
                conversationTargetIdentity(previous), undefined, false, true)
              const revision = arkmeUi.getSnapshot().conversationTarget?.revision
              if (revision !== undefined) pendingExtensionParentDetailRef.current = {
                revision, kind: 'restore', stack: detailBackStack.slice(0, -1),
              }
            }
          } })}
          {...(selfProfile === undefined ? {} : { currentSelfProfile: selfProfile })}
          {...(authenticatedUserId === undefined || authenticatedAccountKey === undefined || source === undefined || !isArkmeSelfWorkspaceSource(source)
            ? {} : { selfRoleSelection: {
              accountKey: authenticatedAccountKey,
              userId: authenticatedUserId,
              selectedRole: selectedSelfRole,
              selfAvatarRef: selfProfile?.avatarRef,
              onSelect: setSelectedSelfRole,
            } })}
          conversationMembers={conversationMembers}
          showOriginal={showOriginal}
          onClose={() => { setDrawer(undefined); setDetailBackStack([]); pendingExtensionParentDetailRef.current = undefined }}
          onToggleOriginal={() => { setShowOriginal(value => !value) }}
          shareWebsite={shareWebsite}
          onMessageCopyLinkOpen={openMessageCopyLinkDetail}
          onOpenPrivateChatMember={openPrivateChatForMember}
          messageCreationBlocked={directAdmission.blocked}
          messageCreationRestriction={directAdmission.blocked ? directAdmission.message : ''}
          onToast={showMessageActionStatus}
        />}
        {activeConversation && drawer === 'copyLink' && copyLinkDetail !== undefined && <>
          <div
            style={styles.forwardDrawerDismiss}
            aria-hidden="true"
            onClick={closeMessageCopyLinkDetail}
          />
          <CopyLinkDetailDrawer
            state={copyLinkDetail}
            onClose={closeMessageCopyLinkDetail}
            onRetry={() => { loadMessageCopyLinkDetail(copyLinkDetail.sid) }}
            onShare={() => { void shareCurrentCopyLinkDetail() }}
            draft={copyLinkDetailDraft}
            onDraftChange={value => {
              setCopyLinkDetailDraft(value)
              if (copyLinkDetailSendError !== '') setCopyLinkDetailSendError('')
            }}
            onSendDraft={() => { void sendCopyLinkDetailThought() }}
            sendBusy={copyLinkDetailSending}
            sendDisabled={copyLinkDetailSending || copyLinkDetailDraft.trim() === '' || copyLinkDetail.status !== 'ready' || copyLinkDetailExtensionTarget(copyLinkDetail.detail) === undefined}
            sendError={copyLinkDetailSendError}
            shareWebsite={shareWebsite}
          />
        </>}
        {authView === 'content' && ui.mode === 'contact-add' && <div
          style={styles.contactBackdrop}
          role="presentation"
          onMouseDown={event => { if (event.target === event.currentTarget) arkmeUi.showConversations() }}
        >
          <section style={styles.contactDialog} role="dialog" aria-modal="true" aria-labelledby="arkme-contact-add-title">
            <header style={styles.contactDialogHeader}>
              <h2 id="arkme-contact-add-title" style={styles.contactDialogTitle}>{tr("添加联系人")}</h2>
              <ArkmeCloseButton data-arkme-feedback="neutral" type="button" style={styles.contactDialogClose} aria-label={tr("关闭添加联系人")} onClick={() => { arkmeUi.showConversations() }} />
            </header>
            <div style={styles.contactDialogBody}>
              <ArkmeContactAddSurface
                compact
                shareWebsite={shareWebsite}
                onSourceActivated={activateSource}
              />
            </div>
          </section>
        </div>}
      </section>
      {activeConversation && sidebarMiniApp !== undefined && source?.kind === 'private_chat' && source.privacyLocked !== true && authenticatedAccountKey && <ArkmeMiniAppSidebarPanel
        key={`${authenticatedAccountKey}:${conversationKey}:${sidebarMiniApp.extensionId}`}
        accountKey={authenticatedAccountKey}
        extensionId={sidebarMiniApp.extensionId}
        title={sidebarMiniApp.name}
        conversationContext={{ kind: 'direct', sourceRef: source.sourceRef, ...(source.displayName ? { titleHint: source.displayName } : {}) }}
        returnFocusRef={relatedMenuButtonRef}
        onClose={() => setSidebarMiniApp(undefined)}
        onOpenConversationSource={(target, dismiss) => {
          activateSource(target)
          if (dismiss) setSidebarMiniApp(undefined)
        }}
      />}
      {effectiveConversationMiniApp !== undefined && source !== undefined && (
        <ArkmeConversationMiniAppSidebar
          key={`${authenticatedAccountKey}:${conversationKey}:${effectiveConversationMiniApp.kind}`}
          kind={effectiveConversationMiniApp.kind}
          extensionId={effectiveConversationMiniApp.extId}
          accountKey={authenticatedAccountKey ?? ''}
          source={source}
          readingDate={effectiveConversationMiniApp.kind === 'calendar' ? sidebarReadingDate : undefined}
          returnFocusRef={effectiveConversationMiniApp.kind === 'calendar' ? calendarMiniAppButtonRef : statisticsMiniAppButtonRef}
          onClose={() => setConversationMiniAppPanel(undefined)}
          onFallbackNative={() => {
            if (authenticatedAccountKey) {
              if (effectiveConversationMiniApp.kind === 'calendar') {
                arkmeConversationCalendarMiniAppPref.setEnabled(authenticatedAccountKey, false)
              } else {
                arkmeConversationStatisticsMiniAppPref.setEnabled(authenticatedAccountKey, false)
              }
            }
            setConversationMiniAppPanel(undefined)
          }}
        />
      )}
      {activeConversation && relatedPanelOpen && source?.kind === 'private_chat' && <RelatedRecordingsPanel
        contactName={source.displayName}
        {...(source.avatarRef === undefined ? {} : { contactAvatarRef: source.avatarRef })}
        state={relatedState}
        stateMessage={relatedStateMessage}
        error={relatedError}
        items={relatedItems}
        hasMore={relatedHasMore}
        loadingMore={relatedLoadingMore}
        monthBuckets={relatedMonths}
        selectedMonth={relatedMonth}
        onClose={closeRelatedPanel}
        onRetry={() => { reloadRelated('') }}
        onLoadMore={loadMoreRelated}
        onMonthChange={selectRelatedMonth}
        onSelect={setRelatedDetail}
        shareStatuses={relatedSharing.statuses}
        onShare={item => relatedSharing.mutate(item, 'share')}
      />}
      {activeConversation && relatedDetail !== undefined && <RelatedRecordingDetail
        item={relatedDetail}
        loadDetail={loadRelatedRecordingDetail}
        {...(relatedSharing.statuses[relatedDetail.recordingRef] === undefined ? {} : { shareStatus: relatedSharing.statuses[relatedDetail.recordingRef]! })}
        onShare={item => relatedSharing.mutate(item, 'share')}
        onWithdraw={item => relatedSharing.mutate(item, 'withdraw')}
        onClose={() => { setRelatedDetail(undefined) }}
      />}
      {activeConversation && selectedMoment !== undefined && detailState !== undefined && <ArkmeInterwovenDetailAside
        state={detailState}
        relatedView={momentRelatedView}
        relatedState={momentRelatedState}
        relatedDetailState={momentRelatedDetailState}
        shareWebsite={shareWebsite}
        {...(source === undefined ? {} : { sourceRef: source.sourceRef })}
        onClose={closeMomentDetail}
        onRetry={() => { void loadMomentDetail(selectedMoment, true) }}
        onOpenRelated={() => { setMomentRelatedView('related-list') }}
        onSelectRelated={item => { void loadMomentRelatedDetail(item) }}
        onBackRelated={backMomentRelated}
        onRetryRelated={() => { void loadMomentRelated(selectedMoment) }}
        onRetryRelatedDetail={item => { void loadMomentRelatedDetail(item) }}
        {...(detailGroupTarget === undefined ? {} : { groupTarget: detailGroupTarget, onOpenGroup: () => {
          closeMomentDetail()
          arkmeUi.selectSource(detailGroupTarget)
        } })}
      />}
      {resourcePicker && sameComposerAsyncScope(resourcePicker.scope) && authenticatedAccountKey && authenticatedUserId !== undefined && composerDraftKey && typeof document !== 'undefined' && createPortal(
        <ArkmeComposerResourcePicker kind={resourcePicker.kind} accountKey={authenticatedAccountKey} userId={authenticatedUserId}
          limit={Math.max(0, 9 - attachments.length)} existingAssetUids={attachments.flatMap(item => item.asset ? [item.asset.fileAssetUid] : [])}
          onClose={() => { setResourcePicker(undefined); if (sameComposerAsyncScope(resourcePicker.scope)) textareaRef.current?.focus() }}
          onSelect={items => { if (!sameComposerAsyncScope(resourcePicker.scope)) return
            arkmeComposerDraftStore.appendAttachments(composerDraftKey, items.map(item => ({ asset: item.asset, ...(item.mediaRef ? { resourceMediaRef: item.mediaRef } : {}), ...(item.mediaRef && item.asset.fileKind === 1 ? { previewUrl: createArkmeSdk().mediaUrl(item.mediaRef) } : {}) })), 9)
          }} />, document.body)}
      {articlePickerOpen && source !== undefined && authenticatedUserId !== undefined && typeof document !== 'undefined' && createPortal(
        <ArkmeArticlePicker key={`${articleDraftKey}:${articlePickerScope.generation}`} sourceRef={source.sourceRef} userId={authenticatedUserId}
          draftScope={`composer:${articleDraftKey}`}
          composition={selectedTeamComposition}
          onClose={() => { setArticlePickerScope(undefined); if (sameComposerAsyncScope(articlePickerScope)) textareaRef.current?.focus() }}
          onSelect={article => { if (articleDraftKey && sameComposerAsyncScope(articlePickerScope)) composerArticleStore.set(articleDraftKey, article) }} />,
        document.body,
      )}
      {activeConversation && longArticleCreating && source !== undefined && typeof document !== 'undefined' && createPortal(
        <ArkmeLongArticleDialog
          key={composerDraftKey}
          sourceRef={source.sourceRef}
          draftScope={selectedTeamComposition?.draftScope}
          representation={selectedTeamComposition?.representation}
          speakAsPersonal={speakAsPersonalInDelegatedGroup}
          sendOnConfirm
          onClose={() => { setLongArticleCreating(false) }}
          onCreated={item => {
            pendingViewportRestoreRef.current = { sourceKey: conversationKey, viewport: undefined }
            messageMerge.retain(conversationKey, item)
            setItems(current => mergeItems(current, [item]))
            if (isArkmeSelfWorkspaceSource(source)) arkmeUi.recordChanged()
          }}
        />,
        document.body,
      )}
    </div>
    {recordingImportOwner}
    {directRecordingNotice}
    {stickerPackUiState.marketOpen && <ArkmeStickerMarketModal
      onClose={() => { arkmeStickerPackStore.closeMarket() }}
      onLaunchWorkshop={context => {
        arkmeStickerPackStore.closeMarket()
        arkmeStickerPackStore.openWorkshop(context)
      }}
    />}
    {stickerPackUiState.detailTarget !== undefined && <ArkmeStickerDetailModal
      packId={stickerPackUiState.detailTarget.packId}
      {...(stickerPackUiState.detailTarget.packVersion === undefined ? {} : { packVersion: stickerPackUiState.detailTarget.packVersion })}
      onClose={() => { arkmeStickerPackStore.closeDetail() }}
      onLaunchWorkshop={context => {
        arkmeStickerPackStore.closeDetail()
        arkmeStickerPackStore.openWorkshop(context)
      }}
      onPublishedToMarket={target => {
        arkmeStickerPackStore.closeDetail()
        arkmeUi.showMarketplace({
          section: 'published',
          category: 'all',
          forceLatestSort: true,
          highlight: { category: 'sticker', id: target.packId, title: target.title },
        })
      }}
    />}
    {stickerPackUiState.workshopContext !== undefined && <ArkmeStickerWorkshopSheet
      context={stickerPackUiState.workshopContext}
      onClose={() => { arkmeStickerPackStore.closeWorkshop() }}
    />}
  </>

  return (
    <RecordThoughtsProvider accountScope={authenticatedAccountKey} enabled={active && activeConversation && authenticated && (isArkmeSelfWorkspaceSource(source) || sourceIsChat)}
      chat={sourceIsChat} source={source} sourceRef={source?.sourceRef} sourceKey={conversationKey}
      onFill={composerTextDisabled || activeRecordReeditComposer || archiveReadOnly ? undefined : fillThoughtSuggestion}>
      <MessageQuoteThreadsProvider scope={`${authenticatedAccountKey}:${conversationKey}`} sourceRef={active && activeConversation ? source?.sourceRef : undefined}
        accessKind={source?.accessKind} chat={sourceIsChat} items={items} onOpenComments={item => { timelineActions.current.openNoteDetail(item) }}>
        {surfaceContent}
      </MessageQuoteThreadsProvider>
    </RecordThoughtsProvider>
  )
}
