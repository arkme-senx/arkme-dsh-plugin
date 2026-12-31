// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md
// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道私聊双层秒开、防闪骨架屏与撤权失效契约)
// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：统一联系人备注、个人备注叠加与隐私隔离)
import { subscribeContactRemarksInvalidated } from './contact-remark-events.js'
import { GlobeHemisphereEast } from '@phosphor-icons/react/dist/icons/GlobeHemisphereEast'
import { EnvelopeSimple } from '@phosphor-icons/react/dist/icons/EnvelopeSimple'
import { arkmeMailMiniApp } from './mail-miniapp-controller.js'
import { ArkmeTimelinePublicNote } from './ArkmeTimelinePublicNote.js'
import { ArkmeRecallDetail, ArkmeRecallPolicyPanel } from './ArkmeConversationRecall.js'
import { RECALL_UNAVAILABLE_CODE, type RecallSnapshotTarget } from '../conversation-recall.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import {ArkmeMentionSuggestions} from './ArkmeMentionSuggestions.js'
import {useMentionSuggestions} from './use-mention-suggestions.js'
import {useTeamMentionCandidates} from './use-team-mention-candidates.js'
import {arkmeComposerMentionTrigger,type ArkmeComposerMentionTrigger,type ArkmeMentionCandidate} from './mention-candidates.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import {TeamGroupSourceCards} from './TeamGroupSourceCards.js'
import { Images } from '@phosphor-icons/react/dist/icons/Images'
import { Article } from '@phosphor-icons/react/dist/icons/Article'
import { ArkmeArticlePicker } from './ArkmeArticlePicker.js'
import { ArkmeComposerResourcePicker } from './ArkmeComposerResourcePicker.js'
import { TeamEntryRemovalList } from './TeamEntryRemovalFeedback.js'
import {boundedArkmeBackgroundTransfer,arkmeBackgroundSoundCaptureFailureFeedback} from './record-input-transfer.js'
import type {ArkmeRecordInputCaptureResult} from './record-input-capture.js'
import {useArkmeRecordInputPolicy} from './use-record-input-policy.js'
import {ArkmeRecordInputCaptureOwner,arkmeBackgroundSoundCaptureEnabled,arkmeMicrophoneCapturePermissionState,arkmeMicrophonePermissionState,requestArkmeBackgroundSoundPermission} from './record-input-capture.js'
import {ArkmeBackgroundSoundWaveform} from './ArkmeBackgroundSoundWaveform.js'
import { TeamSourceReadScope } from './TeamSourceReadScope.js'
import { formatTeamConversationPreview } from '../message-preview.js'
import { mergeTeamMessages, teamMessageProjection, withoutTeamConversationMaterial } from '../team-message-projection.js'
import {invalidateTeamMessageRead,isTeamAccessDenied,teamChangeAffectsConversationPreview,teamChangeInConversation,TeamSendReadFence} from './team-source-read.js'
import {prepareTeamCapture} from './team-message-snapshot.js'
import {useTeamMessageSnapshot} from './use-team-message-snapshot.js'
import type {TeamEditReceipt} from '../team-snapshot-contract.js'
import { teamComposerDraft, teamMentions, rebaseTeamMentions } from './team-mentions.js'
import { ArkmeConversationBottomControl } from './ArkmeConversationBottomControl.js'
import { useConversationResizeAnchor } from './conversation-resize-anchor.js'
import { useScrollBottomVisibility } from './use-scroll-bottom-visibility.js'
import { ArkmeComposerTargetAttachments } from './ArkmeComposerTargetAttachments.js'
import { ArkmeComposerCard } from './ArkmeComposerCard.js'
import { ArkmeDictationButton } from './ArkmeDictationButton.js'
import { ArkmeForwardSuccessBanner } from './ArkmeForwardSuccessBanner.js'
import { ConversationHistoryStatus } from './ConversationHistoryStatus.js'
import type { ResolvedForwardTarget } from './unified-forward-targets.js'
import { ForwardTargetAvatar, openResolvedForwardTarget } from './UnifiedForwardDialog.js'
import {TeamForwardDialog} from './TeamForwardDialog.js'
import { mediaPresentationStore } from './media-presentation-store.js'
import { rememberGalleryImageDimensions } from './media-gallery-layout.js'
import {TeamForwardAttempt} from './team-forward-attempt.js'
import {TeamForwardDetail} from './TeamForwardDetail.js'
import {prepareTeamAskDshNotes,canAskDshTeamMessage} from './team-ask-dsh.js'
import type { ArkmeMessageQuote } from '../message-quote.js'
import { useMessageQuoteNavigation } from './use-message-quote-navigation.js'
import { arkmeAuthStore } from './auth-store.js'
import { ArkmeMuteIcon } from './ArkmeMuteIcon.js'
import { mergeTeamNotificationPolicy } from '../team-notification-contract.js'
import { teamMessageActionUnavailable } from './team-message-action-availability.js'
import { useAskDsh } from './use-ask-dsh.js'
import { ArkmeComposerInfoRow } from './ArkmeComposerInfoRow.js'
import { ArkmeConversationMiniAppStrip } from './ArkmeConversationMiniAppStrip.js'
import { ArkmeMiniAppSidebarPanel } from './ArkmeMiniAppSidebarPanel.js'
import { ArkmeConversationArrangements } from './ArkmeConversationArrangements.js'
import { ArkmeComposerInputStats, useArkmeComposerInputTimePreference } from './ArkmeComposerInputStats.js'
import { ArkmeMessageSnapshotDialog } from './ArkmeMessageSnapshotDialog.js'
import { useTeamMessageSelection } from './use-team-message-selection.js'
import { ArkmeMessageSelectionBar } from './ArkmeMessageSelectionBar.js'
import { ArkmeDetailConversationBadge } from './ArkmeDetailSourceBadgeVisuals.js'
import { ArkmeConversationDetailDismiss } from './ArkmeDetailShell.js'
import { ArkmeSelectActionIcon } from './message-selection-presentation.js'
import { RegionMarquee } from './selection/RegionMarquee.js'
import { TeamDetailReplyComposer } from './TeamDetailReplyComposer.js'
import { openLongArticleWindow } from './long-article-window.js'
import { TeamMessageDetail } from './TeamMessageDetail.js'
import { useTeamPersonNames } from './use-team-person-names.js'
import { useTeamReactionActors } from './use-team-reaction-actors.js'
import { TeamMessageContent, teamMessagePresentation, teamReplyPresentation, teamPendingReply,teamAttachmentNavigationEntries } from './TeamMessageContent.js'
import {ArkmeAttachmentNavigationProvider} from './attachment-preview-navigation.js'
import { arkmeMessageCopyText } from './message-copy-text.js'
import { copyText } from './clipboard-text.js'
import { AskDshIcon } from './AskDshIcon.js'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { TeamReceiptDetails } from './TeamReadReceipts.js'
import { acquireTeamReceiptStore, evictTeamReceiptStore, emptyTeamReceipt } from './team-read-receipts.js'
import { ArkmeTeamMemberPresenceDot } from './ArkmePresenceDot.js'
import { useTeamPresenceDemand, type TeamPresenceTarget } from './team-member-presence-store.js'
import { ArkmeConversationDate } from './ArkmeConversationDate.js'
import { requirePhoneForSocialAction, isSocialBindingRequired } from './social-action-guard.js'
import { arkmeClipboardFiles } from './clipboard-files.js'
import { teamTaskShowsInlineStatus, useTeamSendTasks } from './team-send-tasks.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { ArkmeSendTaskStatus } from './ArkmeSendTaskStatus.js'
import { createPortal } from 'react-dom'
import { attachmentPreviewBridge } from './attachment-preview-window.js'
import { localFileBlock } from './file-send-tasks.js'
import type { TeamSendTask } from '../team-send-contract.js'
import { ConfirmedSendRetentionOwner } from './confirmed-send-retention.js'
import { ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS } from './conversation-memory-cache.js'
import { ArkmeDirectorySourceAvatar, ArkmeUserAvatar } from './ArkmeAvatar.js'
import { ArkmeTopicTagBadge } from './ArkmeTopicTagBadge.js'
import { TeamVisitorMembership } from './TeamVisitorMembership.js'
import { TeamPublicCardDialog } from './TeamPublicCardDialog.js'
import { useTeamVisitorActions } from './TeamVisitorActions.js'
import { TeamVisitorRecords } from './TeamVisitorRecords.js'
import { ArkmePinnedCorner } from './ArkmePinnedCorner.js'
import { useTeamConversationEntryActions } from './TeamConversationEntryActions.js'
import { teamEntryHidden, teamEntryPinned, useTeamDirectoryPreferences } from './team-directory-preferences.js'
import { useVisibleMessageRead } from './visible-message-read.js'
import { ConversationReadAckQueue } from './conversation-read-ack-queue.js'
import { teamAvatarImages } from './team-avatar-image-runtime.js'
import { ArkmeTeamChannelAvatar } from './ArkmeTeamAvatar.js'
import { arkmeConversationAnchorOffset, arkmeConversationViewport } from './conversation-viewport.js'
import { arkmeConversationRestoredScrollTop, type ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'
import { raceInitialConversationCache, type InitialCacheRaceHandle } from './conversation-timeline-refresh.js'
import { evictTeamTimelineCacheEntry, readTeamTimelineCache, saveTeamTimelineViewport, teamTimelineCacheGeneration, writeTeamTimelineCache, type TeamTimelineCacheEntry } from './team-timeline-cache.js'
import { ArkmeComposerTargetPreview } from './ArkmeComposerTargetPreview.js'
import { Toast, IconCheckOutlineMedium, IconWarningOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { Copy } from '@phosphor-icons/react/dist/icons/Copy'
import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { arkmeUi } from './ui-controller.js'
import { conversationDirectoryStyles as directoryStyles, conversationTimeLabel } from './conversation-directory-presentation.js'
import { LinkSimple } from '@phosphor-icons/react/dist/icons/LinkSimple'
import { Paperclip } from '@phosphor-icons/react/dist/icons/Paperclip'
import { markTeamDirectoryRead, startTeamDirectory, subscribeTeamDirectory, readTeamDirectory, refreshTeamDirectory, discardTeamDirectory } from './team-conversation-directory.js'
import { startOfficialTeamMembership } from './official-team-membership.js'
import { startTeamAttention } from './team-attention-store.js'
import { showBrowserNotification } from './browser-notification.js'
import { teamText as tr } from './team-messaging-i18n.js'
import { useArkmeLocale } from './locale.js'
import { useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArkmeClientError, callArkme } from './api.js'
import { createArkmeSdk } from '../sdk/index.js'
import type { ArkmeContentBlock, ArkmeUploadedAsset } from '../types.js'
import type { ArkmeLocalFile } from '../file-transfer-contract.js'
import type { TeamApplication, TeamChannel, TeamContent, TeamConversation, TeamIdentity, TeamMessage, TeamPage, TeamTimeline, TeamWorldPost } from '../team-app-contract.js'

const mergeTeamWorldPosts = (
  existing?: readonly TeamWorldPost[],
  incoming?: readonly TeamWorldPost[],
): TeamWorldPost[] | undefined => {
  if (!existing?.length && !incoming?.length) return undefined
  const byKey = new Map<string, TeamWorldPost>()
  for (const post of existing ?? []) {
    byKey.set(post.recordRef || `${post.alertSeq}:${post.publishedAt}`, post)
  }
  for (const post of incoming ?? []) {
    byKey.set(post.recordRef || `${post.alertSeq}:${post.publishedAt}`, post)
  }
  return [...byKey.values()].sort((a, b) => a.publishedAt - b.publishedAt || a.alertSeq - b.alertSeq)
}
import { invalidateTeamMessageKeys, openTeamMessages, refreshPublishedTeamMessages, revokeTeamConversationRead, subscribeTeamMessageChanges, type TeamMessageIntent } from './team-messaging-events.js'
import { loadTeamDraft, persistTeamDraft, restoreTeamDraftContent, updateTeamDraftText, validTeamDraftStart, teamDraftStartForInput, type TeamDraft as Draft } from './team-message-draft.js'
import { loadTeamEntryOpen, openConfirmedTeamContact, retryTeamEntryOpen } from './team-entry-navigation.js'
import { TeamConversationMessage } from './TeamConversationMessage.js'
import { ArkmeMessageTextSelectionToolbar } from './ArkmeMessageTextSelection.js'
import { TeamConversationTools } from './TeamConversationTools.js'
import { teamHistoryDate } from './team-history-browser.js'
import { applyMessageTextReplacement, resolveMessageTextReplacement } from './message-text-replacement.js'
import { useMessageUnderlines } from './ArkmeMessageUnderlines.js'
import { teamMessageMarkTransport,teamSharedMarkTransport } from './team-message-marks.js'
import { arkmeConversationMessageLayout as messageLayout, dayKey } from './conversation-message-presentation.js'
import { arkmeConversationComposerLayout as composerLayout } from './conversation-composer-presentation.js'
import { ArkmeRichComposerInput, type ArkmeRichComposerHandle } from './ArkmeRichComposerInput.js'
import { ArkmeComposerSendButton } from './ArkmeComposerSendButton.js'
import { ArkmeComposerToolButton } from './ArkmeComposerToolButton.js'
import { ArkmeAttachmentDraftTile, ArkmeMediaPreview, openSessionAttachmentPreview } from './ArkmeRichContent.js'
import { attachmentPreparationHint, AttachmentPreparationQueue } from './attachment-preparation.js'
import { ArkmeAttachmentStrip } from './ArkmeAttachmentStrip.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { arkmeTheme } from './arkme-theme.js'
import { WindowedTimelineRows } from './WindowedTimelineRows.js'
import { ArkmeReadReceiptPanel } from './ArkmeReadReceiptPanel.js'

import { ArkmeComposerPlusIcon } from './ArkmeComposerToolIcon.js'
import { ArkmeEmojiPicker } from './ArkmeEmojiPicker.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import { ArkmeComposerScreenshotButton } from './ArkmeComposerScreenshotButton.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { arkmeComposerPlaceholderText } from './composer-placeholder.js'
import { useResizableComposer } from './use-resizable-composer.js'
import { focusArkmeComposerFromClick } from './composer-focus.js'
import { useComposerPasteFocus } from './composer-paste-focus.js'
import type { ArkmeComposerSelectionRequest } from './composer-selection-request.js'
import { arkmeComposerAtomicDeletion, insertArkmeComposerMentionToken, reconcileArkmeComposerMentions, arkmeAttachmentsPending, arkmeAttachmentId, releaseArkmeComposerAttachment, type ArkmeComposerAttachment, arkmeComposerDraftFromText, insertArkmeComposerEmoji, reconcileArkmeComposerEmojis, serializeArkmeComposerDraft } from './composer-draft-store.js'


function errorText(error: unknown): string { return error instanceof Error ? tr(error.message) : tr("操作失败，请重试") }

// The accepted command is immutable; text typed afterwards belongs to the next draft.
function pendingTeamMessage(draft: Draft, conversation: TeamConversation, media: Map<string, string>, sender?: TeamIdentity): TeamMessage | undefined {
  const attempt = draft.attempt
  if (!attempt) return undefined
  return {
    key: attempt.uid, ref: '', seq: 0, revision: 0, side: conversation.side,
    sender: sender ?? { nickname: '' }, own: true, state: 'sending',

    createdAt: attempt.createdAt ?? Date.now(), canEdit: false, canDelete: false, version: 0,
    contentStatus: 'available', content: attempt.content, reply: teamPendingReply(attempt.reply),
    media: [...draft.assets.map(asset => ({
      ref: asset.fileAssetUid, key: asset.fileAssetUid, url: media.get(asset.fileAssetUid) ?? '',
      name: asset.fileName, mimeType: asset.mimeType, size: asset.size, kind: asset.fileKind,
    })), ...(draft.localFiles ?? []).map(file => ({ ref: file.fileRef, key: file.fileRef, url: createArkmeSdk().localFileUrl(file.fileRef), name: file.fileName, mimeType: file.mimeType, size: file.size, kind: file.fileKind }))],
  }
}

export function TeamAvatar({ identity, size, lazy = false }: { identity: TeamIdentity; size?: number; lazy?: boolean }) {
  return <ArkmeUserAvatar avatarRef={identity.imageRef} imageKey={identity.imageKey}
    {...(identity.avatarFallback ? { fallback: identity.avatarFallback } : {})}
    imagePort={teamAvatarImages} size={size ?? 32} label={identity.nickname} lazy={lazy} />
}

export function TeamExternalEmailAvatar({ size = 32 }: { size?: number }) {
  const iconSize = Math.max(14, Math.round(size * 0.52))
  return <span aria-hidden="true" data-team-external-email-avatar="true" style={{
    width: size,
    height: size,
    borderRadius: '50%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'var(--arkme-accent, #2563eb)',
    color: 'var(--arkme-on-accent, #ffffff)',
    flexShrink: 0,
  }}><EnvelopeSimple size={iconSize} weight="fill" /></span>
}

function peerTeamAvatarChannel(conversation: TeamConversation): TeamChannel {
  const peer = conversation.peerTeam!
  const { avatar: _ignoredAvatar, imageRef: _ignoredRef, imageKey: _ignoredKey, ...base } = conversation.channel
  return {
    ...base,
    name: peer.name || base.name,
    ...(peer.jotmoId ? { jotmoId: peer.jotmoId } : {}),
    ...(peer.imageRef ? { imageRef: peer.imageRef } : {}),
    ...(peer.imageKey ? { imageKey: peer.imageKey } : {}),
  }
}

export function TeamConversationRow({ conversation: c, accountKey, selected = false, showTeamName = true, role, onClick }: {
  conversation: TeamConversation; accountKey?: string; selected?: boolean; showTeamName?: boolean; role?: 'treeitem'; onClick(): void
}) {
  const actions = useTeamConversationEntryActions(accountKey, { kind: 'conversation', conversation: c })
  const [remarkOverride, setRemarkOverride] = useState<{ key: string; remark: string }>()
  useEffect(() => {
    if (c.side !== 'team' || c.channelKind === 'team_subscription' || c.isExternalEmail) return
    return subscribeContactRemarksInvalidated(event => {
      if (accountKey !== undefined && event.accountScope !== undefined && event.accountScope !== accountKey) return
      if (event.origin === 'local' && event.teamConversationKey === c.key && event.remark !== undefined) {
        setRemarkOverride({ key: c.key, remark: event.remark.trim() })
      } else if (event.origin === 'realtime') {
        setRemarkOverride(undefined)
      }
    })
  }, [accountKey, c.key, c.side, c.channelKind, c.isExternalEmail])
  const previewResult = formatTeamConversationPreview(c)
  const preview = previewResult.text ? tr(previewResult.text) : ''
  const effectiveRemark = c.side === 'team' && c.channelKind !== 'team_subscription' && !c.isExternalEmail
    ? (remarkOverride?.key === c.key ? remarkOverride.remark : (c.visitor?.remark?.trim() ?? ''))
    : ''
  const visitorDisplayName = effectiveRemark || c.visitor?.publicNickname || c.visitor?.nickname || tr('用户')
  return <><button className="team-conversation-row" data-team-conversation-key={c.key} data-arkme-removal-phase={actions.phase} aria-disabled={!!actions.phase} tabIndex={actions.phase ? -1 : undefined} data-team-side={c.side} type="button" role={role}
    {...(role === 'treeitem' ? { 'aria-selected': selected } : {})} data-arkme-feedback="neutral"
    style={{ ...directoryStyles.chatRow, ...(selected ? { background: arkmeTheme.active } : {}), ...actions.rowStyle }} onContextMenu={actions.onContextMenu} onClick={() => actions.open(onClick)}>
    {actions.pinned && <ArkmePinnedCorner />}
    <span style={directoryStyles.sourceAvatarWrap}>
      {c.side === 'team'
        ? (c.channelKind === 'team_subscription' && c.peerTeam
          ? <ArkmeTeamChannelAvatar size={directoryStyles.sourceAvatarWrap.width} channel={peerTeamAvatarChannel(c)} lazy />
          : c.isExternalEmail
            ? <TeamExternalEmailAvatar size={directoryStyles.sourceAvatarWrap.width} />
            : <TeamAvatar size={directoryStyles.sourceAvatarWrap.width} identity={c.visitor ?? { nickname: tr('用户') }} lazy />)
        : <ArkmeTeamChannelAvatar size={directoryStyles.sourceAvatarWrap.width} channel={c.channel} lazy />}
      {c.unread > 0 && <span style={directoryStyles.mentionUnread}>{c.unread > 99 ? '99+' : c.unread}</span>}
    </span>
    <span data-arkme-conversation-content style={directoryStyles.chatContent}>
      <span style={directoryStyles.chatTop}>
        <span style={directoryStyles.entryName}>{c.side === 'team' ? (c.channelKind === 'team_subscription' ? c.peerTeam?.name ?? c.visitor?.nickname ?? tr('即我团队') : c.isExternalEmail ? (c.visitor?.nickname || c.externalName || c.externalEmail || tr('外部邮箱')) : visitorDisplayName) : c.channel.name}</span>
        {c.channelKind !== 'team_subscription' && !c.isExternalEmail && <TeamVisitorMembership conversation={c} />}
        <ArkmeTopicTagBadge label={c.side === 'team' ? `${showTeamName ? `${c.channel.name} · ` : ''}${tr(c.channelKind === 'team_subscription' ? '订阅团队' : c.isExternalEmail ? '外部邮箱' : '外部用户')}` : c.channel.name} selected={selected} truncate />
        <span style={{ ...directoryStyles.chatTime, marginLeft: 'auto' }}>{conversationTimeLabel(c.updatedAt)}</span>
      </span>
      <span style={directoryStyles.chatBottom}>
        <span style={directoryStyles.preview} data-arkme-preview-muted={previewResult.isMuted ? 'true' : undefined}><ArkmeRichText text={preview} presentation="preview" emojiSize={20} /></span>
        {c.notificationPolicy?.muted && <span style={directoryStyles.muteIcon}><ArkmeMuteIcon size={15} /></span>}
      </span>
    </span>
    {actions.feedback}
  </button>{actions.overlays}</>
}

export function TeamMessagingMount({ accountKey, active }: { accountKey: string; active: boolean }) {
  useArkmeLocale()
  useEffect(() => {
    if (!active) return
    let live = true
    const notices = new Set<() => void>()
    const stopDirectory = startTeamDirectory(accountKey)
    const stopMembership = startOfficialTeamMembership(accountKey)
    const stop = startTeamAttention(accountKey, value => {
      if (document.visibilityState === 'visible' && document.hasFocus()) return
      const close = showBrowserNotification(tr('团队消息'), tr('有待处理的团队加入申请'), `arkme-team-${accountKey}`, () => {
        if (live) openTeamMessages({ kind: 'inbox', side: 'team' })
      })
      if (close) { for (const previous of notices) previous(); notices.clear(); notices.add(close) }
    })
    return () => {
      live = false; stop(); stopDirectory(); stopMembership(); for (const close of notices) close()
    }
  }, [accountKey, active])
  return null
}

/** The existing workspace owns navigation. Team owns only its conversation content. */
export function TeamMessagingPanel({ accountKey, intent }: { accountKey: string; intent: TeamMessageIntent }) {
  useArkmeLocale()
  const preferences = useTeamDirectoryPreferences(accountKey)
  const directory = useSyncExternalStore(subscribeTeamDirectory, () => readTeamDirectory(accountKey), () => readTeamDirectory(accountKey))
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot)
  const [opened, setOpened] = useState<{ accountKey: string; intent: TeamMessageIntent; conversation: TeamConversation }>()
  const selected = intent.kind === 'conversation' ? intent.conversation
    : opened?.accountKey === accountKey && opened.intent === intent ? opened.conversation : undefined
  const [channel, setChannel] = useState<TeamChannel>()
  const [error, setError] = useState(''), [loading, setLoading] = useState(false), [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setOpened(undefined); setChannel(undefined); setError(''); setLoading(true)
    const run = async () => {
      if (intent.kind === 'conversation') return
      if (intent.kind === 'inbox') { void refreshTeamDirectory(accountKey); return }
      if (intent.kind === 'team') return
      const value = await loadTeamEntryOpen(accountKey, intent, controller.signal)
      if (controller.signal.aborted) return
      setChannel(value.channel)
      if (value.conversation) {
        setOpened({ accountKey, intent, conversation: value.conversation })
      }
      else if (value.openInbox === true) openTeamMessages({kind:'team',teamRef:value.channel.teamRef,channel:value.channel})
      else throw new Error(tr('暂时无法打开对话，请重试'))
      void refreshTeamDirectory(accountKey)
    }
    void run().catch(e => { if (!controller.signal.aborted) setError(errorText(e)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => { controller.abort() }
  }, [accountKey, intent, attempt])
  if (selected) return <div className="team-message-panel">
    <TeamConversationPane key={`${accountKey}:${selected.side}:${selected.key}`} accountKey={accountKey} conversation={selected}
      onReadChanged={() => { void refreshTeamDirectory(accountKey, false, true) }}
      onAccessLost={() => { discardTeamDirectory(accountKey, selected); arkmeUi.forgetTeamConversation(selected.channel) }} />
  </div>
  if (intent.kind === 'team' || intent.kind === 'inbox' && intent.side === 'team') return <section className="team-message-panel" aria-label={tr('团队对话')}>
    <header style={messageLayout.header}>
<strong style={messageLayout.title}>{ui.teamDirectory?.channel?.name ?? tr('团队对话')}</strong></header>
    <div className="team-empty">{tr('选择一个对话，查看消息')}</div>
  </section>
  const directoryAllowed = intent.kind === 'inbox'
  const initialDirectoryLoad = directory.loading && !directory.hasLoaded
  const items = (directoryAllowed ? directory.items : [])
    .filter(c => !teamEntryHidden(preferences, { kind: 'conversation', conversation: c }) && (channel ? c.side === 'team' && c.channel.jotmoId === channel.jotmoId : intent.kind !== 'inbox' || !intent.side || c.side === intent.side))
    .sort((a, b) => Number(teamEntryPinned(preferences, { kind: 'conversation', conversation: b })) - Number(teamEntryPinned(preferences, { kind: 'conversation', conversation: a })))
  return <section className="team-message-panel" aria-label={tr('团队对话')}>
    <header style={messageLayout.header}><div style={messageLayout.titleBlock}><strong style={messageLayout.title}>{channel?.name ?? tr(intent.kind === 'official' ? '联系作者' : '团队对话')}</strong>{channel && <small style={messageLayout.headerSubtitle}>{tr('团队对话')}</small>}</div></header>
    {loading ? <div className="team-empty" role="status">{tr('正在打开对话…')}</div>
      : error ? <div className="team-opening-error" role="alert"><p>{error}</p><button onClick={() => { retryTeamEntryOpen(accountKey, intent); setAttempt(v => v + 1) }}>{tr('重试')}</button></div>
      : <div className="team-conversation-directory">
        {directory.error && <div className="team-opening-error" role="alert"><p>{tr(directory.error)}</p><button disabled={directory.loading} onClick={() => { void refreshTeamDirectory(accountKey) }}>{tr('重试')}</button></div>}
        <div role="list" aria-label={tr('团队对话')}><TeamEntryRemovalList accountKey={accountKey}
          targets={directory.items.map(conversation => ({kind:'conversation', conversation}))}
          visible={items.map(conversation => ({kind:'conversation', conversation}))}>
          {rows => rows.map(target => target.kind === 'conversation' && <div role="listitem" key={`${target.conversation.side}:${target.conversation.key}`}><TeamConversationRow accountKey={accountKey} conversation={target.conversation} showTeamName={!channel}
            onClick={() => { openTeamMessages({ kind: 'conversation', conversation: target.conversation }) }} /></div>)}
        </TeamEntryRemovalList></div>
        {items.length === 0 && !directory.error && <p className="team-empty" role={initialDirectoryLoad ? 'status' : undefined}>{tr(initialDirectoryLoad ? '正在加载团队对话…' : '还没有团队对话')}</p>}
        {directory.hasMore && <button disabled={directory.loading} onClick={() => { void refreshTeamDirectory(accountKey, true) }}>{tr('加载更多对话')}</button>}
      </div>}
  </section>
}

export function teamDraftContent(draft: Pick<Draft, 'text' | 'assets' | 'mentions'>): TeamContent {
  return { ...(draft.mentions?.length ? {mentions:draft.mentions} : {}), text_content: draft.text, template_kind: draft.assets.length ? 2 : 1,
    ...(draft.assets.length ? { content_payload: { payload_kind: 2, schema_version: 1, text_state: draft.text.trim() ? 1 : 3,
      media_refs: draft.assets.map((f, index) => ({ file_asset_uid: f.fileAssetUid, render_role: 1, sort_order: index, file_name: f.fileName })) } } : {}) }
}
function withFreshConversationState(cached: TeamTimeline, current: TeamConversation): TeamTimeline {
  const {
    sourceOnly: _cachedSourceOnly,
    externalEmail: _cachedExternalEmail,
    externalName: _cachedExternalName,
    isExternalEmail: _cachedIsExternalEmail,
    canSendTeamMail: _cachedCanSendTeamMail,
    ...rest
  } = cached.conversation
  return {
    ...cached,
    conversation: {
      ...rest,
      ref: current.ref,
      blocked: current.blocked,
      ...(current.sourceOnly === undefined ? {} : { sourceOnly: current.sourceOnly }),
      ...(current.externalEmail !== undefined ? { externalEmail: current.externalEmail } : {}),
      ...(current.externalName !== undefined ? { externalName: current.externalName } : {}),
      ...(current.isExternalEmail !== undefined ? { isExternalEmail: current.isExternalEmail } : {}),
      ...(current.canSendTeamMail !== undefined ? { canSendTeamMail: current.canSendTeamMail } : {}),
      channel: current.channel,
    },
  }
}

export function TeamConversationPane({ conversation, accountKey, onReadChanged, onAccessLost }: { conversation: TeamConversation; accountKey: string; onReadChanged?(): void; onAccessLost?(): void }) {
  const workspace = useSyncExternalStore(subscribeTeamDirectory, () => readTeamDirectory(accountKey), () => readTeamDirectory(accountKey))
  useArkmeLocale()
  const [markScope,setMarkScope]=useState<'local'|'team'|'conversation'>('local')
  const markTransport=useMemo(()=>markScope==='local'?teamMessageMarkTransport:teamSharedMarkTransport(markScope),[markScope])
  const messageMarks = useMessageUnderlines(`${accountKey}:team:${conversation.key}:${markScope}`, conversation.ref, Number(accountKey.split(':').at(-1)), markTransport,markScope==='local'?'local':'cloud')
  const [composerFocused, setComposerFocused] = useState(false)
  const [detailKey, setDetailKey] = useState<string>()
  const [forwardDetailKey, setForwardDetailKey] = useState<string>()
  const detailOpenRequest = useRef(0)
  const [snapshotKey, setSnapshotKey] = useState<string>()
  const snapshotSessionSeqRef = useRef(0)
  const activeSnapshotSessionRef = useRef(0)
  const [recallTarget,setRecallTarget]=useState<TeamMessage>()
  const [recallPolicyOpen, setRecallPolicyOpen] = useState(false)
  const [recallPolicyRevision, setRecallPolicyRevision] = useState(0)
  const [recallDetail, setRecallDetail] = useState<{ scope: string; target: RecallSnapshotTarget }>()
  const [sidebarMiniApp, setSidebarMiniApp] = useState<{ extensionId: string; name: string; iconRef?: string }>()
  const recallScope = JSON.stringify([accountKey, conversation.key, conversation.side])
  useEffect(() => { setRecallPolicyOpen(false); setRecallDetail(undefined); setSidebarMiniApp(undefined) }, [accountKey, conversation.key])
  const [captureNotice,setCaptureNotice]=useState('')
  const [teamCardOpen, setTeamCardOpen] = useState(false)
  useEffect(() => { setTeamCardOpen(false) }, [accountKey, conversation.key])
  const openSnapshot = useCallback((key: string) => {
    activeSnapshotSessionRef.current = ++snapshotSessionSeqRef.current
    setSnapshotKey(key)
  }, [])
  const closeSnapshot = useCallback(() => {
    activeSnapshotSessionRef.current = 0
    setSnapshotKey(undefined)
  }, [])
  const [showsInputTime, setShowsInputTime] = useArkmeComposerInputTimePreference()
  const [recordMode, setRecordMode] = useState<'owner'|'mentioned'>('owner')
  const [visitorRecords, setVisitorRecords] = useState(false), [recordPerson, setRecordPerson] = useState<TeamIdentity>(), [locatedKey, setLocatedKey] = useState<string>()
  const paneHost = useRef<HTMLElement>(null)
  const historyWindow = useRef(0)
  const [newMessageCount, setNewMessageCount] = useState(0)
  const [olderLoading, setOlderLoading] = useState(false)
  const [olderError, setOlderError] = useState('')
  const olderSentinel = useRef<HTMLDivElement>(null)
  const olderLoadingRef = useRef(false)
  const delivery = useTeamSendTasks(conversation.ref, accountKey)
  const sendReadFence = useMemo(() => new TeamSendReadFence(conversation.key), [accountKey, conversation.key])
  const storageKey = `arkme.team.draft:${accountKey}:${conversation.key}`
  const [contentPicker, setContentPicker] = useState<'document' | 'file' | 'gallery'>()
  const initialCachedTimeline = useRef<TeamTimelineCacheEntry | null | undefined>(undefined)
  if (initialCachedTimeline.current === undefined) {
    initialCachedTimeline.current = conversation.sourceOnly === true
      ? null
      : (readTeamTimelineCache(accountKey, conversation.key, conversation.side) ?? null)
  }
  const [draft, setDraft] = useState<Draft>(() => loadTeamDraft(localStorage, storageKey)), [timeline, setTimeline] = useState<TeamTimeline | undefined>(() => initialCachedTimeline.current?.timeline ? withFreshConversationState(initialCachedTimeline.current.timeline, conversation) : undefined)
  const [showSkeleton, setShowSkeleton] = useState(false)
  const privateOpenRequest=useRef('')
  const sourceOnly=(timeline?.conversation??conversation).sourceOnly===true
  const [error, setError] = useState(''), [loadError, setLoadError] = useState(''), [busy, setBusy] = useState(false)
  const draftAttachments = draft.attachments ?? (draft.localFiles ?? []).map(localFile => ({ localFile }))
  const uploading = arkmeAttachmentsPending(draftAttachments)
  const [draftPreview, setDraftPreview] = useState<ArkmeContentBlock>()
  const [outgoing, setOutgoing] = useState<TeamMessage | undefined>(() => pendingTeamMessage(draft, conversation, new Map()))
  const localMedia = useRef(new Map<string, string>())
  useEffect(() => () => {
    for (const url of localMedia.current.values()) URL.revokeObjectURL(url)
  }, [])
  useEffect(() => {
    // Retain upload previews only while the draft or a local message uses them.
    // Authorized, versioned media takes over after publication.
    const active = new Set([
      ...draft.assets.map(asset => asset.fileAssetUid),
      ...(outgoing?.media ?? []).map(asset => asset.key),
      ...(timeline?.messages ?? []).flatMap(message => message.media
        .filter(asset => asset.url.startsWith('blob:')).map(asset => asset.key)),
    ])
    for (const [key, url] of localMedia.current) {
      if (!active.has(key)) { URL.revokeObjectURL(url); localMedia.current.delete(key) }
    }
  }, [draft.assets, outgoing, timeline])
  const confirmed = useRef(new ConfirmedSendRetentionOwner<TeamMessage>({
    maxItems: 64,
    ttlMillis: ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4,
    key: message => message.key,
    canRetain: message => message.own && ['published','recalled'].includes(message.state),
    isTerminal: message => message.state === 'recalled',
    isAuthoritative: message => message.state === 'recalled' || message.version > 0 || message.contentStatus === 'deleted',
    merge: mergeTeamMessages,
  }))
  const [receiptEpoch, setReceiptEpoch] = useState(0)
  const receiptStore = useMemo(() => {
    void receiptEpoch
    return acquireTeamReceiptStore(accountKey, conversation.key)
  }, [accountKey, conversation.key, receiptEpoch])
  useLayoutEffect(() => {
    const initial = initialCachedTimeline.current?.timeline
    if (initial?.localReceiptSummaries) {
      receiptStore.hydrateLocal(initial.localReceiptSummaries, initial.messages)
    }
  }, [receiptStore])
  const [receiptMessage, setReceiptMessage] = useState<TeamMessage>()
  const receiptState = useSyncExternalStore(receiptStore.subscribe, () => receiptMessage ? receiptStore.get(receiptMessage.key) : emptyTeamReceipt, () => emptyTeamReceipt)
  useEffect(() => receiptStore.retain(), [receiptStore])
  useEffect(() => receiptMessage ? receiptStore.watchDetail(receiptMessage) : undefined, [receiptStore, receiptMessage])
  useEffect(() => {
    const update = () => { if (document.visibilityState === 'visible' && document.hasFocus()) receiptStore.refreshVisible() }
    const timer = window.setInterval(update, 15_000)
    document.addEventListener('visibilitychange', update)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update) }
  }, [receiptStore])
  const [editing, setEditing] = useState<{ message: TeamMessage; text: string; mentions?: import('../team-app-contract.js').TeamMention[]; startedAtMillis?: number; needsReload?: boolean; latestText?: string }>()
  const ctrl = useRef(new AbortController()), generation = useRef(0), scroller = useRef<HTMLDivElement>(null), read = useRef(conversation.myReadSeq)
  const recordsRef = useRef<HTMLDivElement>(null)
  const bottomVisibility = useScrollBottomVisibility(scroller, recordsRef, timeline !== undefined, timeline)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dictationBusy, setDictationBusy] = useState(false)
  const editor = useRef<ArkmeRichComposerHandle>(null), composer = useRef<HTMLDivElement>(null)
  const addTrigger = useRef<HTMLButtonElement>(null), [addOpen, setAddOpen] = useState(false)
  const [selectionRequest, setSelectionRequest] = useState<ArkmeComposerSelectionRequest>()
  const composerScope = useMemo(() => ({}), [accountKey, conversation.key, editing?.message.key])
  const currentScope = useRef(composerScope); currentScope.current = composerScope
  const resize = useResizableComposer(composer, `${storageKey}:${editing?.message.key ?? ''}`, scroller)
  const beginPasteFocus = useComposerPasteFocus({ scope: composerScope, active: !editing, editor, container: composer, onReady: setSelectionRequest })
  const richDraft = teamComposerDraft(editing?.text ?? draft.text,editing ? editing.mentions : draft.mentions)
  const [capturePreparing,setCapturePreparing]=useState(false)
  const userId = Number(accountKey.split(':').at(-1))
  const propertiesScope = `${accountKey}:${conversation.key}`
  const [recordPropertiesCapability,setRecordPropertiesCapability] = useState<{scope:string;ready:boolean}>({scope:'',ready:false})
  const recordPropertiesReady = recordPropertiesCapability.scope === propertiesScope && recordPropertiesCapability.ready
  useEffect(() => {
    const controller = new AbortController()
    setRecordPropertiesCapability({scope:propertiesScope,ready:false})
    void callArkme<{recordPropertiesVersion?:number}>('team.app.snapshot.capabilities',{expectedAccountKey:accountKey},controller.signal,{priority:'background'})
      .then(cap => {if (!controller.signal.aborted) setRecordPropertiesCapability({scope:propertiesScope,ready:cap.recordPropertiesVersion === 1})})
      .catch(() => {})
    return () => controller.abort()
  },[accountKey,conversation.key,propertiesScope])
  const recordPropertiesReadyRef = useRef(recordPropertiesReady); recordPropertiesReadyRef.current = recordPropertiesReady
  const recordPolicy = useArkmeRecordInputPolicy(accountKey, userId, true)
  const recordPolicyRef = useRef(recordPolicy); recordPolicyRef.current = recordPolicy
  const recordEditingRef = useRef(!!editing); recordEditingRef.current = !!editing
  const recordCapture = useMemo(() => new ArkmeRecordInputCaptureOwner({accountId:accountKey,
    locationEnabled: () => recordPropertiesReadyRef.current,
    backgroundSoundEnabled: () => !recordEditingRef.current && recordPropertiesReadyRef.current && recordPolicyRef.current.backgroundSoundSupported && recordPolicyRef.current.backgroundSoundEligibilityReason === 'eligible' && arkmeBackgroundSoundCaptureEnabled(accountKey)}),[accountKey])
  const recordDraftKey = `${accountKey}:team:${conversation.key}`
  const inputCaptureKey = editing ? `${recordDraftKey}:edit:${editing.message.key}` : recordDraftKey
  useEffect(() => {recordCapture.activate(); return () => recordCapture.deactivate()},[recordCapture])
  useEffect(() => {recordCapture.sync({draftKey:inputCaptureKey,
    isActive:!!timeline && recordPropertiesReady && composerFocused && !busy && !capturePreparing && conversation.channel.enabled && !conversation.blocked,
    hasUserContent:editing ? !!editing.text.trim() || !!editing.message.media.length : !!draft.text.trim() || !!draft.assets.length || !!draft.localFiles?.length})},
    [recordCapture,inputCaptureKey,!!timeline,recordPropertiesReady,composerFocused,editing,busy,capturePreparing,conversation.channel.enabled,conversation.blocked,draft.text,draft.assets.length,draft.localFiles?.length])
  const updateText = (text: string, mentions?: import('../team-app-contract.js').TeamMention[]) => {
    if (capturePreparing || editing && draftRef.current.pendingEdit) return
    if (text.trim()) recordCapture.beginUserInput(inputCaptureKey)
    if (editing) setEditing({ ...editing, text, mentions:mentions ?? rebaseTeamMentions(editing.text,text,editing.mentions), startedAtMillis: editing.startedAtMillis ?? Date.now() })
    else { const next = updateTeamDraftText(draftRef.current, text); if (mentions) next.mentions=mentions; draftRef.current = next; setDraft(next) }
  }
  const editorSelection = useRef({start:0,end:0})
  const captureSelection = () => { if (editor.current) editorSelection.current = {start:editor.current.selectionStart,end:editor.current.selectionEnd} }
  useEffect(() => { setAddOpen(false); setSelectionRequest(undefined); setDraftPreview(undefined) }, [composerScope])
  useEffect(() => {
    if (draftPreview && !draft.localFiles?.some(file => file.fileRef === draftPreview.localFileRef)) setDraftPreview(undefined)
  }, [draft.localFiles, draftPreview])
  const confirmedRead = useRef(conversation.myReadSeq)
  const viewport = useRef<ArkmeConversationViewportSnapshot | undefined>(initialCachedTimeline.current?.viewport)
  const viewportRestoreIntent = useRef<boolean>()
  const attachmentQueue = useRef<AttachmentPreparationQueue>()
  const sendBusy = useRef(false)
  const latest = useRef(timeline); latest.current = timeline
  const draftRef = useRef(draft); draftRef.current = draft
  const resumeSend = useRef<() => Promise<void>>(async () => {})
  const recovering = useRef(false), recoverAgain = useRef(false), recoveryStarted = useRef(false)
  const accessLost = useRef(onAccessLost); accessLost.current = onAccessLost
  useEffect(() => {
    if (timeline !== undefined || loadError || sourceOnly) {
      setShowSkeleton(false)
      return
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 120)
    return () => window.clearTimeout(timer)
  }, [timeline, loadError, sourceOnly])
  useEffect(() => { try { persistTeamDraft(localStorage, storageKey, draft) } catch { setError(tr("草稿未能保存到本机，请勿关闭窗口")) } }, [storageKey, draft])
  useEffect(() => () => { saveTeamTimelineViewport(accountKey, conversation.key, viewport.current, conversation.side); activeSnapshotSessionRef.current = 0; ctrl.current.abort(); attachmentQueue.current?.dispose(); for (const item of draftRef.current.attachments ?? []) releaseArkmeComposerAttachment(item) }, [accountKey, conversation.key, conversation.side])
  const revokeAccess = useCallback(() => {
    generation.current++
    evictTeamTimelineCacheEntry(accountKey, conversation.key)
    evictTeamReceiptStore(accountKey, conversation.key)
    recordCapture.sync({draftKey:recordDraftKey,isActive:false,hasUserContent:false})
    accessLost.current?.(); confirmed.current.clear(); setOutgoing(undefined);
    latest.current = undefined; setTimeline(undefined); receiptRef.current = undefined;
    setReceiptMessage(undefined); setEditing(undefined); setRecallDetail(undefined); setRecallPolicyOpen(false);
  }, [accountKey, conversation.key, recordCapture, recordDraftKey])
  useEffect(() => receiptStore.subscribeReadState(state => {
    const old = latest.current
    // A receipt read started before a new message cannot clear its unread count.
    confirmedRead.current = Math.max(confirmedRead.current, state.myReadSeq)
    if (!old || state.lastSeq < old.conversation.lastSeq || state.myReadSeq < Math.max(read.current,old.conversation.myReadSeq)) return
    read.current = state.myReadSeq
    const next = {...old,conversation:{...old.conversation,myReadSeq:state.myReadSeq,unread:state.unread,notificationPolicy:mergeTeamNotificationPolicy(old.conversation.notificationPolicy,state.notificationPolicy)}}
    latest.current=next;setTimeline(next)
  }),[receiptStore])
  const receiptRef = useRef(receiptMessage); receiptRef.current = receiptMessage
  const receiptAnchor = useRef<HTMLElement | null>(null)
  const replyBack=useRef<{ref:string;key:string}>()
  const refresh = useCallback(async (beforeSeq = 0, replace = false, refreshReceipts = true) => {
    if(sourceOnly) {
      const empty:TeamTimeline={conversation,messages:[],hasMore:false,beforeSeq:0}
      latest.current=empty;setTimeline(empty);return empty
    }
    const token = ++generation.current
    const windowBefore = historyWindow.current
    const cacheGen = teamTimelineCacheGeneration(accountKey, conversation.key)
    const isColdInitialHead = !beforeSeq && !windowBefore && !replace && !latest.current
    try {
      let data: TeamTimeline | undefined
      if (isColdInitialHead) {
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false
        let networkSettled = false
        let localRace: InitialCacheRaceHandle<TeamTimeline> | undefined
        const applyLocal = (localPage: TeamTimeline) => {
          if (networkSettled || ctrl.current.signal.aborted || token !== generation.current || latest.current) return
          if (cacheGen !== teamTimelineCacheGeneration(accountKey, conversation.key)) return
          const hydratedLocal = withFreshConversationState(localPage, conversation)
          for (const msg of hydratedLocal.messages) {
            for (const media of msg.media) {
              if (media.mimeType.startsWith('image/') && media.width && media.height) {
                rememberGalleryImageDimensions(`team:${media.key}`, media.width, media.height)
              }
            }
          }
          if (localPage.localReceiptSummaries) {
            receiptStore.hydrateLocal(localPage.localReceiptSummaries, hydratedLocal.messages)
          }
          latest.current = hydratedLocal
          setTimeline(hydratedLocal)
          setLoadError('')
          writeTeamTimelineCache(accountKey, conversation.key, hydratedLocal, {
            fromLocalCache: true,
            viewport: viewport.current,
            expectedGeneration: cacheGen,
          })
        }
        try {
          localRace = raceInitialConversationCache(
            signal => callArkme<TeamTimeline>('team.app.timeline', {
              conversationRef: conversation.ref,
              expectedAccountKey: accountKey,
              beforeSeq: 0,
              cacheOnly: true,
            }, signal),
            ctrl.current.signal,
            offline,
            120,
          )
          const fast = await localRace.fastResult
          if (ctrl.current.signal.aborted || token !== generation.current) {
            localRace.cancel()
            return
          }
          if (fast) {
            if (fast.cache?.origin === 'local') {
              applyLocal(fast)
              if (offline) return fast
            } else {
              data = fast
              networkSettled = true
            }
          } else if (!offline) {
            void localRace.lateResult.then(late => {
              if (late && late.cache?.origin === 'local') applyLocal(late)
            })
          }
        } catch (caught) {
          localRace?.cancel()
          if (ctrl.current.signal.aborted || token !== generation.current) return
          if (isTeamAccessDenied(caught)) throw caught
          if (offline) {
            if (caught instanceof ArkmeClientError && caught.body.code === 'team-timeline-cache-miss') {
              throw new Error(tr('本机没有已保存的聊天记录，联网后重试'))
            }
            throw caught
          }
        }
        if (!data) {
          try {
            data = await callArkme<TeamTimeline>('team.app.timeline', { conversationRef: conversation.ref, expectedAccountKey: accountKey, beforeSeq: 0 }, ctrl.current.signal)
            networkSettled = true
            localRace?.cancel()
          } catch (caught) {
            networkSettled = true
            localRace?.cancel()
            throw caught
          }
        }
      } else {
        data = await callArkme<TeamTimeline>('team.app.timeline', { conversationRef: conversation.ref, expectedAccountKey: accountKey, beforeSeq: beforeSeq || windowBefore }, ctrl.current.signal)
      }
      if (beforeSeq && data.hasMore && (!data.beforeSeq || data.beforeSeq >= beforeSeq)) throw new Error(tr('消息分页异常，请重试'))
      const head = data.conversation, old = replace ? undefined : latest.current, oldest = old?.messages[0]?.seq ?? 0
      const messages = new Map((beforeSeq && old ? [...old.messages, ...data.messages] : data.messages).map(m => [m.key, m]))
      let mergedWorldPosts = beforeSeq ? mergeTeamWorldPosts(old?.worldPosts, data.worldPosts) : mergeTeamWorldPosts(undefined, data.worldPosts)
      const headReadOnly = data.readOnly
      while (!beforeSeq && oldest > 0 && data.hasMore && data.beforeSeq > oldest) {
        const before: number = data.beforeSeq
        if (ctrl.current.signal.aborted || token !== generation.current) return
        data = await callArkme<TeamTimeline>('team.app.timeline', { conversationRef: conversation.ref, expectedAccountKey: accountKey, beforeSeq: before }, ctrl.current.signal)
        if (data.hasMore && (!data.beforeSeq || data.beforeSeq >= before)) throw new Error(tr("消息分页异常，请重试"))
        for (const message of data.messages) messages.set(message.key, message)
        mergedWorldPosts = mergeTeamWorldPosts(mergedWorldPosts, data.worldPosts)
      }
      if (ctrl.current.signal.aborted || token !== generation.current) return
      for (const message of beforeSeq ? data.messages : messages.values()) sendReadFence.observeRead(message)
      const resolvedReadOnly = headReadOnly !== undefined ? headReadOnly : (beforeSeq ? old?.readOnly : false)
      const { worldPosts: _droppedWorldPosts, ...restData } = data
      data = {
        ...restData,
        ...(mergedWorldPosts?.length ? { worldPosts: mergedWorldPosts } : {}),
        ...(resolvedReadOnly !== undefined ? { readOnly: resolvedReadOnly } : {}),
        conversation: {...head,notificationPolicy:mergeTeamNotificationPolicy(latest.current?.conversation.notificationPolicy,head.notificationPolicy)},
        messages: confirmed.current.merge(conversation.key, mergeTeamMessages(latest.current?.messages ?? [], [...messages.values()]).filter(message=>messages.has(message.key))),
      }
      if (scroller.current && old) viewport.current = arkmeConversationViewport(scroller.current)
      if (!beforeSeq && old && viewport.current?.stickToBottom === false) {
        const count = windowBefore ? Math.max(0, head.unread - old.conversation.unread)
          : data.messages.filter(message => !message.own && message.seq > old.conversation.lastSeq).length
        if (count) setNewMessageCount(value => value + count)
      }
      if (data.localReceiptSummaries) {
        receiptStore.hydrateLocal(data.localReceiptSummaries, data.messages)
      }
      receiptStore.noteConversationRevision(data.conversation.revision)
      latest.current = data
      setTimeline(data)
      setLoadError('')
      void mediaPresentationStore.hydrateTeamMessages(accountKey, conversation.key, data.messages, ctrl.current.signal)
      if (!beforeSeq && !windowBefore) {
        writeTeamTimelineCache(accountKey, conversation.key, data, {
          fromLocalCache: false,
          viewport: viewport.current,
          expectedGeneration: cacheGen,
        })
      }
      const openedReceipt = receiptRef.current && data.messages.find(m => m.key === receiptRef.current?.key)
      if (openedReceipt && (openedReceipt.state !== 'published' || openedReceipt.contentStatus !== 'available')) {
        receiptRef.current = undefined; setReceiptMessage(undefined)
      }
      if (refreshReceipts) {
        if (receiptStore.inactive) setReceiptEpoch(epoch => epoch + 1)
        else receiptStore.refreshVisible(true)
      }
      if (!windowBefore && beforeSeq && head.lastSeq > (data.messages.at(-1)?.seq ?? 0)) void refresh()
      return data
    } catch (e) {
      if (ctrl.current.signal.aborted || token !== generation.current) return
      if (isTeamAccessDenied(e)) revokeTeamConversationRead(accountKey, conversation.key)
      else if (beforeSeq) { setOlderError(errorText(e)); return }
      else setTimeline(old=>old && old.conversation.visitor ? {...old,conversation:{...old.conversation,visitor:{...old.conversation.visitor,memberType:'unknown'}}}:old)
      setLoadError(errorText(e))
    }
  }, [accountKey, conversation.key, conversation.ref, receiptStore, sourceOnly])
  // A receipt denial may concern one occurrence. Only the timeline can revoke
  // conversation access. This confirmation must not restart the failed receipts.
  useEffect(() => receiptStore.subscribeAccessLost(() => { void refresh(0, false, false) }), [receiptStore, refresh])
  const loadOlder = useCallback(async () => {
    const page = latest.current
    if (olderLoadingRef.current || !page?.hasMore || !page.beforeSeq) return
    olderLoadingRef.current = true
    setOlderLoading(true)
    setOlderError('')
    try { await refresh(page.beforeSeq) }
    finally { olderLoadingRef.current = false; setOlderLoading(false) }
  }, [refresh])
  useEffect(() => {
    const root = scroller.current
    const sentinel = olderSentinel.current
    if (!root || !sentinel || !timeline?.hasMore || olderError || typeof IntersectionObserver === 'undefined') return
    let armed = false
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) { armed = true; return }
      if (armed) { armed = false; void loadOlder() }
    }, { root, rootMargin: '800px 0px 0px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [loadOlder, timeline?.hasMore, olderError])
  const readReceipts = (message: TeamMessage, more = false) => {
    receiptRef.current = message; setReceiptMessage(message)
    if (receiptStore.inactive) return refresh()
    return receiptStore.load(message, more, true)
  }
  const returnToLatest = async () => {
    if (historyWindow.current) {
      const previousWindow = historyWindow.current
      historyWindow.current = 0
      viewport.current = undefined
      const fresh = await refresh(0, true)
      if (!fresh) {
        historyWindow.current = previousWindow
        throw new Error('Latest messages unavailable')
      }
      setLocatedKey(undefined)
    }
    replyBack.current = undefined
    quoteNavigation.clear()
    const body = scroller.current
    if (body) {
      body.scrollTop = body.scrollHeight
      viewport.current = arkmeConversationViewport(body)
    }
    setNewMessageCount(0)
    bottomVisibility.measure()
  }
  const recover = useCallback(async () => {
    if (ctrl.current.signal.aborted) return
    if (recovering.current) { recoverAgain.current = true; return }
    recovering.current = true
    try {
      do {
        recoverAgain.current = false
        // The delivery owner already starts its first read on mount.
        if (recoveryStarted.current) delivery.refresh()
        recoveryStarted.current = true
        const fresh = await refresh()
        const attempt = draftRef.current.attempt
        if (fresh && attempt && fresh.conversation.channel.enabled && !fresh.conversation.blocked
          && ['', 'network_unavailable', 'dependency_unavailable', 'preparing', 'reply_conflict'].includes(attempt.reason ?? '')) {
          await resumeSend.current()
        }
      } while (recoverAgain.current && !ctrl.current.signal.aborted)
    } finally { recovering.current = false }
  }, [refresh])
  useLayoutEffect(() => subscribeTeamMessageChanges((account, receiptOnly, change) => {
    if (account !== accountKey || !teamChangeInConversation(change, conversation.key)) return
    if (change?.kind === 'team.recall-policy.changed') {
      setRecallPolicyRevision(value => value + 1)
      return
    }
    if (receiptOnly) {
      receiptStore.noteConversationRevision(change?.conversationRevision)
      receiptStore.refreshVisible(true)
      return
    }
    sendReadFence.invalidate(change)
    if (change?.kind === 'team.access.revoked') {
      setLoadError(tr('你已无权访问该团队消息，请刷新列表'))
      revokeAccess()
      return
    }
    generation.current++
    const old = latest.current
    if (old && change?.kind !== 'team.message.published') {
      const messages = old.messages.map(row => {
        const next = invalidateTeamMessageRead(row, change, conversation.key)
        if (row.own && next !== row) confirmed.current.retain(conversation.key, next)
        return next
      })
      const next = {...old, conversation:teamChangeAffectsConversationPreview(change,old.conversation)?withoutTeamConversationMaterial(old.conversation):old.conversation, messages}
      latest.current = next
      setTimeline(next)
    }
    void recover()
  }), [recover, accountKey, conversation.key, receiptStore, revokeAccess, sendReadFence])
  useLayoutEffect(() => { void recover() }, [recover])
  useEffect(() => {
    const recoverOnline = () => { void recover() }
    window.addEventListener('focus', recoverOnline)
    window.addEventListener('online', recoverOnline)
    return () => { window.removeEventListener('focus', recoverOnline); window.removeEventListener('online', recoverOnline) }
  }, [recover])
  const quoteNavigation = useMessageQuoteNavigation(`${accountKey}:${conversation.key}`)
  const pendingJump = useRef<string>()
  const chooseReply = (message:TeamMessage, quote?:ArkmeMessageQuote) => {
    if (capturePreparing || busy || editing || draftRef.current.attempt || message.contentStatus !== 'available' || message.state !== 'published') return
    const next:Draft = {...draftRef.current,reply:{messageRef:message.ref,messageKey:message.key,version:message.version,
      text:quote?.text ?? message.content?.text_content ?? '',title:message.content?.title ?? '',media:message.media,senderName:message.sender.nickname,...(quote ? {quote} : {})}}
    try {persistTeamDraft(localStorage,storageKey,next);draftRef.current=next;setDraft(next);editor.current?.focus();return true}
    catch {setError(tr('草稿未能保存到本机，请勿关闭窗口'))}
  }
  const readLocatedMessage = async (ref: string, key: string, signal: AbortSignal) => {
    const token = ++generation.current
    const requestSignal = AbortSignal.any([signal, ctrl.current.signal])
    requestSignal.throwIfAborted()
    const page = await callArkme<TeamTimeline>('team.app.locate', { conversationRef: conversation.ref, messageRef: ref }, requestSignal).catch(error => {
      // The locate endpoint also denies individual occurrences. Only the page
      // endpoint can confirm whether the entire conversation lost access.
      if (!requestSignal.aborted && token === generation.current && isTeamAccessDenied(error)) invalidateTeamMessageKeys(accountKey, conversation.key, [key])
      throw error
    })
    requestSignal.throwIfAborted()
    if (token !== generation.current) throw new Error(tr('消息窗口已更新，请重新定位'))
    const found = page.messages.find(message => message.key === key)
    if (!found || found.state !== 'published' || found.contentStatus !== 'available') {
      invalidateTeamMessageKeys(accountKey, conversation.key, [key])
      throw new Error(tr('原消息已删除或暂时无法访问'))
    }
    historyWindow.current = (page.messages.at(-1)?.seq ?? 0) < page.conversation.lastSeq ? (page.messages.at(-1)?.seq ?? 0) + 1 : 0
    // One authorized window for every history entry; never scan intervening pages.
    pendingJump.current = key; latest.current = page; setTimeline(page)
    setDetailKey(undefined); setLocatedKey(key)
  }
  const locateMessage = async (ref: string, key: string) => {
    try { await readLocatedMessage(ref, key, ctrl.current.signal) }
    catch (error) { if (!ctrl.current.signal.aborted) setError(errorText(error)) }
  }
  const locateReply = async (message:TeamMessage) => {
    const parent=teamReplyPresentation(message)
    if (!parent || message.reply?.state === 'unavailable') return
    quoteNavigation.begin(parent,teamMessagePresentation(message))
    replyBack.current={ref:message.ref,key:message.key}
    await locateMessage(message.reply!.ref,message.reply!.key)
  }
  // Same before-paint scroll restoration as ordinary conversation previews.
  // A refresh must never paint at the wrong position then jump on the next frame.
  useLayoutEffect(() => {
    const node = scroller.current
    if (!node || !timeline) return
    if (pendingJump.current) {
      const key=pendingJump.current
      const row=[...node.querySelectorAll<HTMLElement>('[data-team-message-key]')].find(element=>element.dataset.teamMessageKey===key)
      if (row) {row.scrollIntoView?.({block:'center'});quoteNavigation.located(row,key,node);pendingJump.current=undefined;viewport.current=arkmeConversationViewport(node);viewportRestoreIntent.current=false;return}
    }
    viewportRestoreIntent.current = viewport.current?.stickToBottom !== false
    const offset = arkmeConversationAnchorOffset(node, viewport.current?.anchorId)
    node.scrollTop = arkmeConversationRestoredScrollTop(viewport.current, {
      currentScrollTop: node.scrollTop, scrollHeight: node.scrollHeight,
      ...(offset === undefined ? {} : { anchorOffset: offset }),
    })
    viewport.current = arkmeConversationViewport(node)
  }, [timeline, outgoing, delivery.tasks])
  const readQueue = useMemo(() => new ConversationReadAckQueue(), [accountKey, conversation.key])
  useEffect(() => () => readQueue.close(), [readQueue])
  const loadedTeamTailSequence = useMemo(() => {
    if (!timeline || historyWindow.current || pendingJump.current) return 0
    return timeline.messages.reduce((maxSeq, msg) => (
      (msg.state === 'published' || msg.state === 'recalled') && Number.isSafeInteger(msg.seq) && msg.seq > maxSeq
        ? msg.seq : maxSeq
    ), 0)
  }, [timeline])
  const measureVisibleRead = useVisibleMessageRead(
    timeline && !historyWindow.current && !pendingJump.current
      ? `${accountKey}:${conversation.key}` : undefined,
    scroller, recordsRef, timeline?.messages, sequence => {
      const current = latest.current
      const signal = ctrl.current.signal
      if (signal.aborted || !current || sequence > current.conversation.lastSeq
        || sequence <= Math.max(read.current, current.conversation.myReadSeq)) return
      read.current = sequence
      const rollback = sequence === current.conversation.lastSeq
        ? markTeamDirectoryRead(accountKey, conversation.key, sequence) : undefined
      // If this request is replaced before the queue runs it, the newer cursor
      // covers this one and owns the projection.
      void readQueue.enqueue(sequence, async () => {
        try {
          await callArkme('team.app.read', { conversationRef: conversation.ref, readSeq: sequence, expectedAccountKey: accountKey })
          confirmedRead.current = Math.max(confirmedRead.current, sequence)
          onReadChanged?.()
        } catch {
          if (read.current === sequence) read.current = Math.max(confirmedRead.current, latest.current?.conversation.myReadSeq ?? 0)
          rollback?.()
        }
      })
    },
    loadedTeamTailSequence,
  )
  const observedCompletions = useRef(new Set<string>())
  useLayoutEffect(() => {
    let changed = false
    const changedKeys: string[] = []
    for (const task of delivery.tasks) {
      if (task.state !== 'sent' || !task.message || observedCompletions.current.has(task.taskRef)) continue
      observedCompletions.current.add(task.taskRef)
      changed = true
      if (Date.now() - (task.completedAtMillis ?? task.createdAtMillis) > ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4) continue
      if (task.message.state === 'recalled') {
        changedKeys.push(task.message.key)
        confirmed.current.retain(conversation.key, teamMessageProjection(task.message))
        continue
      }
      // A minimal send ACK omits parent details. Keep the accepted reply until
      // an authorized timeline snapshot replaces this local presentation.
      const readable = !task.message.contentStatus || task.message.contentStatus === 'available'
      if (!readable) changedKeys.push(task.message.key)
      const reply = readable ? task.message.reply ?? teamPendingReply(task.reply) : undefined
      const {content: _content, reply: _reply, ...identity} = task.message
      confirmed.current.retain(conversation.key, sendReadFence.projectAcknowledgement({ ...identity, ...(readable ? {content: task.message.content ?? task.sendContent ?? task.content} : {}), contentStatus: task.message.contentStatus || 'available',
        ...(!task.message.contentStatus ? {own:true,side:conversation.side,createdAt:task.message.createdAt || task.createdAtMillis} : {}),
        ...(reply ? {reply} : {}),
        media: !readable ? [] : task.message.contentStatus ? task.message.media : task.files.filter(file => !task.backgroundSound?.fileRefs.includes(file.fileRef)).map(file => ({ref:file.fileRef,key:file.fileRef,url:createArkmeSdk().localFileUrl(file.fileRef),name:file.fileName,mimeType:file.mimeType,size:file.size,kind:file.fileKind})) }, task.clientUid, readable ? latest.current?.messages.find(row => row.key === task.message!.key) : undefined))
    }
    if (changed) {
      const old = latest.current
      if (old) {
        const next = { ...old, messages: confirmed.current.merge(conversation.key, old.messages) }
        latest.current = next; setTimeline(next)
      }
      if (changedKeys.length) invalidateTeamMessageKeys(accountKey, conversation.key, changedKeys)
      else refreshPublishedTeamMessages(accountKey, conversation.key)
      measureVisibleRead()
    }
  }, [delivery.tasks, accountKey, conversation.key, sendReadFence, measureVisibleRead])
  const recall = async () => {
    if (!recallTarget || busy) return
    const scope=currentScope.current, target=recallTarget
    setBusy(true);setError('')
    try {
      const result=await callArkme<import('../team-message-contract.js').TeamRecallResult>('team.app.recall',{conversationRef:conversation.ref,messageRef:target.ref,expectedAccountKey:accountKey},ctrl.current.signal)
      if (scope!==currentScope.current || ctrl.current.signal.aborted) return
      confirmed.current.retain(conversation.key,result.message)
      const old=latest.current
      if (old) { const next={...old,messages:mergeTeamMessages(old.messages,[result.message])};latest.current=next;setTimeline(next) }
      setRecallTarget(undefined)
      invalidateTeamMessageKeys(accountKey, conversation.key, [result.message.key])
    } catch (error) {
      if (scope !== currentScope.current || ctrl.current.signal.aborted) return
      const unavailable = (error as { body?: { code?: string } })?.body?.code === RECALL_UNAVAILABLE_CODE
      const accessDenied = isTeamAccessDenied(error)
      if (unavailable) {
        const old = latest.current
        if (old) {
          const next = { ...old, messages: old.messages.map(message => message.key === target.key ? { ...message, canRecall: false } : message) }
          latest.current = next
          setTimeline(next)
        }
      }
      if (unavailable || accessDenied) setRecallTarget(undefined)
      if (accessDenied) invalidateTeamMessageKeys(accountKey, conversation.key, [target.key])
      setError(errorText(error))
    }
    finally {if(scope===currentScope.current)setBusy(false)}
  }
  const sendDocument = async () => {
    const document = draftRef.current.document
    const currentTimeline = latest.current
    if (!document || document.sending || sendBusy.current || !currentTimeline || !currentTimeline.conversation.channel.enabled || currentTimeline.conversation.blocked) return
    const selectedAccount = accountKey
    const sameAccount = () => { const auth = arkmeAuthStore.getSnapshot().auth; return !ctrl.current.signal.aborted && auth?.status === 'authenticated' && `${auth.environment}:${auth.userId}` === selectedAccount }
    const setDocument = (change: (value: NonNullable<Draft['document']>) => Draft['document']) => {
      if (!sameAccount() || draftRef.current.document?.uid !== document.uid) return
      const next = { ...draftRef.current }; const value = change(draftRef.current.document)
      if (value) next.document = value; else delete next.document
      persistTeamDraft(localStorage, storageKey, next); draftRef.current = next; setDraft(next)
    }
    try {
      sendReadFence.begin(document.uid)
      setDocument(value => ({ ...value, sending: true, error: '' }))
      await requirePhoneForSocialAction('发送消息', ctrl.current.signal)
      if (!sameAccount()) return
      const article = document.article
      const prepared = document.prepared ?? await callArkme<import('../services/composer-document.js').PreparedComposerDocument>('composer.document.prepare', {
        expectedUserId: Number(accountKey.split(':').at(-1)), kind: article.kind,
        ...(article.kind === 'existing' ? { itemUid: article.detail.itemUid, version: article.detail.version }
          : { title: article.draft.title, textContent: article.draft.textContent, textFormat: article.draft.textFormat, images: article.draft.images }),
      }, ctrl.current.signal)
      if (!sameAccount()) return
      setDocument(value => ({ ...value, prepared }))
      const task = await callArkme<TeamSendTask>('team.app.send.enqueue', { expectedAccountKey: accountKey,
        conversationRef: conversation.ref, clientUid: document.uid, expectedReplySeq: 0, content: prepared.content, fileRefs: prepared.fileRefs }, ctrl.current.signal)
      if (!sameAccount()) return
      if (task?.clientUid !== document.uid || !task.taskRef || !Array.isArray(task.files)) throw new Error('发送状态暂时无法确认，请使用原请求重试')
      delivery.accept(task)
      setDocument(() => undefined)
      if (article.kind === 'new') void callArkme('source.long-article.draft.delete', { sourceRef: article.draft.sourceRef, draftScope: article.draft.draftScope, expectedRecordUid: article.draft.recordUid }).catch(() => {})
      editor.current?.focus()
    } catch (error) { if (sameAccount()) { try { setDocument(value => ({ ...value, sending: false, error: errorText(error) })) } catch { setError(tr('草稿未能保存到本机，请勿关闭窗口')) } } }
  }
  const send = async () => {
    if (dictationBusy) return
    if (draftRef.current.document) { await sendDocument(); return }
    const timeline = latest.current, draft = draftRef.current
    if (draft.pendingEdit) {setError(tr('请先核对上次编辑的保存结果'));return}
    if (!timeline || sendBusy.current || arkmeAttachmentsPending(draft.attachments ?? []) || busy) return
    if (!draft.attempt && ((!draft.text.trim() && !draft.assets.length && !draft.localFiles?.length) || !timeline.conversation.channel.enabled || timeline.conversation.blocked)) return
    sendBusy.current = true
    try { await requirePhoneForSocialAction('发送消息', ctrl.current.signal) }
    catch (e) { if (!ctrl.current.signal.aborted && !isSocialBindingRequired(e)) setError(errorText(e)); return }
    finally { sendBusy.current = false }
    if (ctrl.current.signal.aborted || latest.current?.conversation.ref !== timeline.conversation.ref || draftRef.current !== draft) return
    // Preflight can yield while a refresh revokes sending. Keep the editable
    // draft intact rather than consume its reply into a rejected queue item.
    if (!latest.current.conversation.channel.enabled || latest.current.conversation.blocked) return
    const target = draft.reply
    let attempt = draft.attempt ?? { ...(target ? {reply:structuredClone(target)} : {}), uid: crypto.randomUUID(), createdAt: Date.now(), startedAtMillis: draft.startedAtMillis, content: teamDraftContent(draft), expectedReplySeq: timeline.conversation.latestTeamReplySeq, fileRefs: (draft.localFiles ?? []).map(file => file.fileRef) }
    let frozenInput: ArkmeRecordInputCaptureResult | undefined
    if (!draft.attempt) {
      sendBusy.current=true;setCapturePreparing(true)
      try {
        const inputCapture = await recordCapture.finishForSubmit(recordDraftKey)
        frozenInput = inputCapture
        let backgroundFeedback = ''
        const [prepared] = await Promise.all([
          prepareTeamCapture({accountKey,conversationRef:conversation.ref,operationUid:attempt.uid,completeAt:attempt.createdAt!,context:inputCapture.captureContext,...(inputCapture.location?{location:inputCapture.location}:{}),...(attempt.startedAtMillis===undefined?{}:{startedAt:attempt.startedAtMillis})},ctrl.current.signal),
          (async () => {
            const failure = arkmeBackgroundSoundCaptureFailureFeedback(inputCapture.backgroundSound.failure)
            backgroundFeedback = failure ? `文字仍会发送，但背景音未录入：${failure}` : ''
            const background = [] as ArkmeLocalFile[], amplitudes = [] as number[]
            if (inputCapture.backgroundSound.segments.length > Math.max(0,9 - draft.assets.length - (draft.localFiles?.length ?? 0))) backgroundFeedback = '文字仍会发送，但背景音片段超过附件上限，已保留可发送片段'
            for (const segment of inputCapture.backgroundSound.segments.slice(0, Math.max(0, 9 - draft.assets.length - (draft.localFiles?.length ?? 0)))) {
              try {
                const file = await boundedArkmeBackgroundTransfer(signal => createArkmeSdk().stageFile(segment.blob, {fileName:segment.fileName,expectedUserId:userId,signal}),20_000,ctrl.current.signal)
                ctrl.current.signal.throwIfAborted()
                background.push(file); amplitudes.push(...segment.amplitudes)
              } catch(e) {ctrl.current.signal.throwIfAborted(); backgroundFeedback = `文字仍会发送，但背景音未完整保存：${errorText(e)}`}
            }
            if (background.length) attempt = {...attempt,fileRefs:[...(attempt.fileRefs ?? []),...background.map(file => file.fileRef)],backgroundSound:{fileRefs:background.map(file => file.fileRef),amplitudes:amplitudes.slice(-4096)}}
          })(),
        ])
        if(ctrl.current.signal.aborted||draftRef.current!==draft||!latest.current?.conversation.channel.enabled||latest.current.conversation.blocked){if(frozenInput&&!ctrl.current.signal.aborted)recordCapture.restoreForRetry(recordDraftKey,frozenInput);return}
        attempt={...attempt,...(prepared.metadataRef?{metadataRef:prepared.metadataRef}:{}),snapshotStatus:[prepared.notice,backgroundFeedback].filter(Boolean).join("；")}
      } catch(e) {if(!ctrl.current.signal.aborted){if(frozenInput)recordCapture.restoreForRetry(recordDraftKey,frozenInput);setError(errorText(e))};return} finally {sendBusy.current=false;setCapturePreparing(false)}
    }
    const acceptedDraft = { ...draft, startedAtMillis: draft.attempt ? draft.startedAtMillis : undefined, text: draft.attempt ? draft.text : '', attempt }
    // The frozen attempt owns this reply now; the live composer is the next draft.
    delete acceptedDraft.reply
    if(!draft.attempt) delete acceptedDraft.mentions
    try { persistTeamDraft(localStorage, storageKey, acceptedDraft) } catch { if(frozenInput)recordCapture.restoreForRetry(recordDraftKey,frozenInput);setError(tr('无法保存发送请求，请释放本机存储后再发送')); return }
    sendBusy.current = true; draftRef.current = acceptedDraft; setDraft(acceptedDraft); setBusy(true); setError('')
    setOutgoing(outgoing ?? pendingTeamMessage(acceptedDraft, conversation, localMedia.current, timeline.messages.findLast(m => m.own)?.sender))
    sendReadFence.begin(attempt.uid)
    try {
      const task = await callArkme<TeamSendTask>('team.app.send.enqueue', { conversationRef: conversation.ref, clientUid: attempt.uid, content: attempt.content, expectedReplySeq: attempt.expectedReplySeq, fileRefs: attempt.fileRefs ?? [], ...(attempt.backgroundSound?{backgroundSound:attempt.backgroundSound}:{}), ...(attempt.metadataRef?{metadataRef:attempt.metadataRef}:{}), ...(attempt.reply ? {reply:attempt.reply} : {}) }, ctrl.current.signal)
      if (ctrl.current.signal.aborted) return
      if (task?.clientUid !== attempt.uid || !task.taskRef || !Array.isArray(task.files)) throw new Error(tr('发送状态暂时无法确认，请重试'))
      delivery.accept(task)
      setCaptureNotice(attempt.snapshotStatus ?? '')
      const next = { text: draftRef.current.text, ...(draftRef.current.mentions?.length ? {mentions:draftRef.current.mentions} : {}), startedAtMillis: draftRef.current.startedAtMillis, assets: [] }
      // Host admission is durable even if browser draft cleanup fails. The old
      // on-disk attempt keeps its UID so a remount can only replay the same send.
      try { persistTeamDraft(localStorage, storageKey, next) }
      catch { setError(tr('消息已加入发送队列，草稿未能更新到本机')) }
      for (const item of draftRef.current.attachments ?? []) releaseArkmeComposerAttachment(item)
      draftRef.current = next; setDraft(next); setOutgoing(undefined)
    } catch (e) {
      if (!ctrl.current.signal.aborted) {
        setError(errorText(e))
        const code = (e as { body?: { code?: string } })?.body?.code
        const failed = {...draftRef.current, attempt:{...attempt, reason:code === 'local-network-unavailable' ? 'network_unavailable' : code?.replace(/^team-/, '') ?? 'network_unavailable'}}
        try { persistTeamDraft(localStorage, storageKey, failed); draftRef.current = failed; setDraft(failed) }
        catch { setError(tr('草稿未能保存到本机，请勿关闭窗口')); return }
        // Lost local acceptance is retried with the same identity. Do not turn it into a second send.
        if (['social-phone-binding-required', 'team-invalid_request', 'team-invalid_recipient', 'team-queue-full', 'file-local-missing', 'team-channel_paused', 'team-conversation_blocked'].includes(code ?? '')) {
          const kept = { ...(attempt.reply ? {reply:attempt.reply} : {}), startedAtMillis: attempt.startedAtMillis ?? draftRef.current.startedAtMillis, ...restoreTeamDraftContent(attempt.content,draftRef.current), assets: draft.assets, ...(draft.localFiles ? {localFiles:draft.localFiles} : {}) }
          try { persistTeamDraft(localStorage, storageKey, kept); draftRef.current = kept; setDraft(kept); setOutgoing(undefined) }
          catch { setError(tr('草稿未能保存到本机，请勿关闭窗口')) }
        }
      }
    } finally { sendBusy.current = false; if (!ctrl.current.signal.aborted) setBusy(false) }
  }
  resumeSend.current = send
  const updateAttachments = (change: (files: readonly ArkmeComposerAttachment[]) => readonly ArkmeComposerAttachment[]) => {
    const current = draftRef.current
    const attachments = change(current.attachments ?? (current.localFiles ?? []).map(localFile => ({ localFile })))
    const next = updateTeamDraftText({ ...current, startedAtMillis:teamDraftStartForInput(current), attachments, localFiles: attachments.flatMap(item => item.localFile ? [item.localFile] : []) }, current.text)
    const previousFiles = current.localFiles ?? []
    if (previousFiles.length !== next.localFiles!.length || previousFiles.some((file, index) => file !== next.localFiles![index])) persistTeamDraft(localStorage, storageKey, next)
    draftRef.current = next; setDraft(next)
  }
  const changeDraftAttachments = (change: (files: readonly ArkmeComposerAttachment[]) => readonly ArkmeComposerAttachment[], removed?: ArkmeComposerAttachment) => {
    if (capturePreparing) return
    try {
      updateAttachments(change)
      if (removed) releaseArkmeComposerAttachment(removed)
    } catch (error) { setError(errorText(error)) }
  }
  const upload = async (files: FileList | readonly File[] | null) => {
    if (!files?.length || capturePreparing || editing || busy || draftRef.current.attempt || !latest.current?.conversation.channel.enabled || latest.current.conversation.blocked) return
    if (!attachmentQueue.current) {
      const sdk = createArkmeSdk(), userId = Number(accountKey.split(':').at(-1))
      attachmentQueue.current = new AttachmentPreparationQueue({
        get: () => draftRef.current.attachments ?? (draftRef.current.localFiles ?? []).map(localFile => ({ localFile })),
        update: updateAttachments,
        current: () => { const auth = arkmeAuthStore.getSnapshot().auth; return !ctrl.current.signal.aborted && auth?.status === 'authenticated' && `${auth.environment}:${auth.userId}` === accountKey },
        policy: async signal => { const policy = await sdk.fileCapabilities(signal); return { ...policy, maxAttachments: Math.max(0, policy.maxAttachments - draftRef.current.assets.length) } },
        stage: (file, signal) => sdk.stageFile(file, { signal, expectedUserId: userId }),
        discard: file => sdk.removeLocalFile(file.fileRef),
      })
    }
    try { attachmentQueue.current.add(Array.from(files)) }
    catch (error) { setError(errorText(error)) }
  }
  const selectFiles = (files: FileList | readonly File[] | null, pasted = false) => {
    if (!files?.length || capturePreparing || editing || busy || draft.attempt || !latest.current?.conversation.channel.enabled || latest.current.conversation.blocked) return
    if (!pasted) editor.current?.focus({ preventScroll: true })
    const restoreFocus = beginPasteFocus()
    setSelectionRequest(undefined)
    void upload(files).finally(restoreFocus)
  }
  const previewLocalFile = (file: ArkmeLocalFile) => {
    const block = localFileBlock(file)
    if (attachmentPreviewBridge()?.version === 1) {
      try { openSessionAttachmentPreview((draftRef.current.localFiles ?? []).map(localFileBlock), block, 'composer') }
      catch { setError(tr('无法创建预览窗口，请再次点击附件重试')) }
    } else setDraftPreview(block)
  }
  const actOnTask = async (task: TeamSendTask, action: 'retry' | 'cancel') => {
    try {
      const result = await callArkme<TeamSendTask>(action === 'cancel' ? 'team.app.send.cancel-task' : 'team.app.send.retry-task', {
        conversationRef: conversation.ref, taskRef: task.taskRef,
      }, ctrl.current.signal)
      if (!ctrl.current.signal.aborted) { delivery.accept(result); setError('') }
    } catch (e) { if (!ctrl.current.signal.aborted) setError(errorText(e)) }
  }
  const mutateMessage = async () => {
    if (dictationBusy) return
    if (busy || editing?.needsReload || (editing && (!latest.current?.conversation.channel.enabled || latest.current.conversation.blocked || (!editing.text.trim() && !editing.message.media.length)))) return
    setBusy(true)
    try {
      if (editing?.message.content) {
        let command=draftRef.current.pendingEdit
        if (!command) {
          const revisionUid=crypto.randomUUID(),completeAt=Date.now()
          const inputCapture=await recordCapture.finishForSubmit(inputCaptureKey)
          const prepared=await prepareTeamCapture({accountKey,conversationRef:conversation.ref,messageRef:editing.message.ref,operationUid:revisionUid,completeAt,context:inputCapture.captureContext,...(inputCapture.location?{location:inputCapture.location}:{}),...(editing.startedAtMillis===undefined?{}:{startedAt:editing.startedAtMillis})},ctrl.current.signal)
          command={messageRef:editing.message.ref,messageKey:editing.message.key,version:editing.message.version,content:{...editing.message.content,text_content:editing.text,mentions:editing.mentions??[]},revisionUid,protocolVersion:prepared.protocolVersion,...(prepared.metadataRef?{metadataRef:prepared.metadataRef}:{})}
          const next={...draftRef.current,pendingEdit:command}
          persistTeamDraft(localStorage,storageKey,next);draftRef.current=next;setDraft(next)
          setCaptureNotice(prepared.notice??'')
        } else if(command.protocolVersion===1) {
          const receipt=await callArkme<TeamEditReceipt>('team.app.snapshot.receipt',{conversationRef:conversation.ref,messageRef:command.messageRef,revisionUid:command.revisionUid,expectedAccountKey:accountKey},ctrl.current.signal)
          if(receipt.revisionUid!==command.revisionUid)throw new Error(tr('编辑回执不一致，请重试核对'))
          if(receipt.accepted){
            const next={...draftRef.current};delete next.pendingEdit;persistTeamDraft(localStorage,storageKey,next);draftRef.current=next;setDraft(next);setEditing(undefined)
            if (!ctrl.current.signal.aborted) invalidateTeamMessageKeys(accountKey, conversation.key, [command.messageKey])
            return
          }
        }
        await callArkme('team.app.edit',{conversationRef:conversation.ref,messageRef:command.messageRef,version:command.version,content:command.content,...(command.protocolVersion===1?{revisionUid:command.revisionUid}:{}),...(command.metadataRef?{metadataRef:command.metadataRef}:{}),expectedAccountKey:accountKey},ctrl.current.signal)
        if (ctrl.current.signal.aborted) return
        const next={...draftRef.current};delete next.pendingEdit;persistTeamDraft(localStorage,storageKey,next);draftRef.current=next;setDraft(next)
        invalidateTeamMessageKeys(accountKey, conversation.key, [command.messageKey])
      }
      setEditing(undefined)
    } catch (e) {
      if (!ctrl.current.signal.aborted) {
        setError(errorText(e))
        if (editing && isTeamAccessDenied(e)) invalidateTeamMessageKeys(accountKey, conversation.key, [editing.message.key])
        if ((e as { body?: { code?: string } })?.body?.code === 'team-version_conflict') {
          const pending=draftRef.current.pendingEdit
          let notAccepted=!pending||pending.protocolVersion===0
          if(pending?.protocolVersion===1) {
            try {const receipt=await callArkme<TeamEditReceipt>('team.app.snapshot.receipt',{conversationRef:conversation.ref,messageRef:pending.messageRef,revisionUid:pending.revisionUid,expectedAccountKey:accountKey},ctrl.current.signal);notAccepted=receipt.revisionUid===pending.revisionUid&&!receipt.accepted} catch {}
          }
          if(notAccepted){try{const next={...draftRef.current};delete next.pendingEdit;persistTeamDraft(localStorage,storageKey,next);draftRef.current=next;setDraft(next);setEditing(v=>v?{...v,needsReload:true}:v)}catch{setError(tr('无法保存核对结果，请保留当前编辑后重试'))}}
        }
      }
    } finally { if (!ctrl.current.signal.aborted) setBusy(false) }
  }
  const readMessageForEdit = async (target: TeamMessage, signal: AbortSignal) => {
    const token = generation.current, request = AbortSignal.any([signal,ctrl.current.signal])
    const page = await callArkme<TeamTimeline>('team.app.timeline', {
      conversationRef:conversation.ref, expectedAccountKey:accountKey, beforeSeq:target.seq + 1,
    }, request).catch(error => {
      if (!request.aborted && token === generation.current && isTeamAccessDenied(error)) revokeTeamConversationRead(accountKey, conversation.key)
      throw error
    })
    request.throwIfAborted()
    if (token !== generation.current) throw new Error(tr('消息已变化或不可编辑，请重新选择'))
    return page.messages.find(row => row.key === target.key)
  }
  const reloadEdit = async () => {
    if (!editing || busy) return
    setBusy(true)
    try {
      const current = await readMessageForEdit(editing.message,ctrl.current.signal)
      if (!current?.canEdit || current.state !== 'published' || current.contentStatus !== 'available' || !current.content) throw new Error(tr("此消息已不可编辑，草稿已保留"))
      if (!ctrl.current.signal.aborted) { setEditing({ ...editing, message: current, needsReload: false, latestText: current.content.text_content ?? '' }); setError('') }
    } catch (e) { if (!ctrl.current.signal.aborted) setError(errorText(e)) }
    finally { if (!ctrl.current.signal.aborted) setBusy(false) }
  }
  const taskRows = delivery.tasks.filter(task => !['sent', 'cancelled'].includes(task.state))
  const visibleMessages = [...(timeline?.messages ?? [])]
  for (const task of taskRows) {
    if (visibleMessages.some(message => message.key === task.message?.key)) continue
    visibleMessages.push({
      key: task.message?.key ?? task.clientUid, ref: task.message?.ref ?? '', seq: 0, revision: 0,
      side: conversation.side, sender: timeline?.messages.findLast(message => message.own)?.sender ?? {nickname:''},
      own: true, state: 'sending',  createdAt: task.createdAtMillis, canEdit:false, canDelete:false, version:0,
      contentStatus:'available', content:task.sendContent ?? task.content, reply: task.message?.reply ?? teamPendingReply(task.reply),
      media: task.files.filter(file => !task.backgroundSound?.fileRefs.includes(file.fileRef)).map(file => ({ref:file.fileRef,key:file.fileRef,url:createArkmeSdk().localFileUrl(file.fileRef),name:file.fileName,mimeType:file.mimeType,size:file.size,kind:file.fileKind})),
    })
  }
  if (outgoing && !taskRows.some(task => task.clientUid === outgoing.key)) visibleMessages.push(outgoing)
  const availableCurrent = timeline?.conversation ?? conversation
  const rawCurrent = loadError && availableCurrent.visitor ? {...availableCurrent,visitor:{...availableCurrent.visitor,memberType:'unknown' as const}} : availableCurrent
  const rawVisitor = rawCurrent.visitor
  const withVisitorIdentity = rawVisitor
  const personName = useTeamPersonNames(rawCurrent, accountKey, [...visibleMessages.map(m => m.sender), ...(receiptState.value?.members ?? []), ...(withVisitorIdentity ? [withVisitorIdentity] : [])])
  const current = withVisitorIdentity ? { ...rawCurrent, visitor: personName(withVisitorIdentity) } : rawCurrent
  const [timelineMountedRanges, setTimelineMountedRanges] = useState<ReadonlyArray<{ start: number; end: number }> | undefined>(undefined)
  const teamPresenceKey = current.channel.teamKey ?? (current.channel.jotmoId ? `jotmo:${current.channel.jotmoId}` : current.channel.teamRef)
  const receiptPresenceTargets = useMemo<TeamPresenceTarget[]>(() => {
    if (current.side !== 'team' || !current.channel.teamKey || !receiptMessage || !receiptState.value?.members?.length) return []
    const targets: TeamPresenceTarget[] = []
    const seen = new Set<string>()
    for (const member of receiptState.value.members) {
      if (member.isMe || member.presenceEligible !== true || !member.personKey || !member.personRef || seen.has(member.personKey)) continue
      seen.add(member.personKey)
      targets.push({ personKey: member.personKey, targetRef: member.personRef, teamRef: current.channel.teamRef, conversationRef: current.ref })
    }
    return targets
  }, [current.channel.teamKey, current.channel.teamRef, current.ref, current.side, receiptMessage, receiptState.value?.members])
  useTeamPresenceDemand(
    accountKey,
    teamPresenceKey,
    `receipt:${conversation.key}:${receiptMessage?.key ?? ''}`,
    receiptPresenceTargets,
    current.side === 'team' && receiptMessage !== undefined && receiptPresenceTargets.length > 0,
    { priority: 1, debounceMs: 0 },
  )
  const [mentionInput,setMentionInput]=useState<{scope:object;trigger:ArkmeComposerMentionTrigger}|undefined>()
  const [dismissedMention,setDismissedMention]=useState('')
  const mentionTrigger=mentionInput?.scope===composerScope?mentionInput.trigger:undefined
  const mentionKey=mentionTrigger?JSON.stringify([mentionTrigger.startIndex,mentionTrigger.query]):''
  const mentionsAvailable=current.side==='team'&&current.channel.enabled&&!current.blocked&&!loadError&&!sourceOnly
  const mentionsEnabled=mentionsAvailable&&!capturePreparing&&!busy&&!draft.attempt&&!draft.pendingEdit
  const mentionOpen=mentionsEnabled&&composerFocused&&!!mentionTrigger&&dismissedMention!==mentionKey
  const dismissMention=()=>{setDismissedMention(mentionKey);setMentionInput(undefined)}
  const mentionCandidates=useTeamMentionCandidates(current,accountKey,composerScope,mentionOpen,mentionTrigger?.query??'',dismissMention,mentionsAvailable)
  const mentionSession=useMentionSuggestions(`${accountKey}:${conversation.key}:${mentionCandidates.pageKey}`,mentionOpen?mentionTrigger:undefined,mentionCandidates.candidates,mentionCandidates.loading)
  const selectMention=(candidate:ArkmeMentionCandidate)=>{
    if(!mentionTrigger||candidate.kind!=='member'||!mentionCandidates.canSelect(candidate))return
    const inserted=insertArkmeComposerMentionToken(richDraft,{mentionRef:candidate.mentionRef},candidate.displayName,mentionTrigger.startIndex,mentionTrigger.endIndex)
    if(!inserted)return
    const serialized=serializeArkmeComposerDraft({...richDraft,...inserted})
    if(serialized.text.length>20_000)return
    updateText(serialized.text,teamMentions(serialized.mentions));dismissMention();editor.current?.focus()
    setSelectionRequest({text:inserted.text,start:inserted.caretIndex,end:inserted.caretIndex})
  }
  const updateRichText = (text: string, emojis?: typeof richDraft.emojis) => {
    const value = serializeArkmeComposerDraft({
      ...richDraft, text,
      mentions: reconcileArkmeComposerMentions(richDraft.text, text, richDraft.mentions),
      emojis: emojis ?? reconcileArkmeComposerEmojis(richDraft.text, text, richDraft.emojis),
    })
    updateText(value.text, teamMentions(value.mentions))
  }
  const personRecordsRevision = useMemo(() => JSON.stringify([timeline?.conversation.revision ?? conversation.revision,
    (timeline?.messages ?? []).map(message => [message.key,message.version,message.contentStatus,message.state])]), [timeline,conversation.revision])
  const visitorActions = useTeamVisitorActions({ conversation: current, accountKey,
    onOpen: () => { setVisitorRecords(false); receiptRef.current = undefined; setReceiptMessage(undefined) },
    resolveIdentity: personName,
    onError: setError,
    onRecords: (person,mode='owner') => { setDetailKey(undefined); setRecordMode(mode); setRecordPerson(person); setVisitorRecords(true) },
    onMention: person => {
      if (!person.personRef || editing && busy || !current.channel.enabled || current.blocked) return
      const inserted=insertArkmeComposerMentionToken(richDraft,{mentionRef:person.personRef},person.nickname,editorSelection.current.start,editorSelection.current.end)
      if (!inserted) return
      const serialized=serializeArkmeComposerDraft({...richDraft,...inserted})
      if (serialized.text.length>20_000) return
      updateText(serialized.text,teamMentions(serialized.mentions)); editor.current?.focus()
      setSelectionRequest({text:inserted.text,start:inserted.caretIndex,end:inserted.caretIndex})
    },
  })
  const openMentionPerson = current.side === 'team' ? (person: TeamIdentity) => {
    const known = [current.visitor, ...visibleMessages.map(message => message.sender), ...(receiptState.value?.members ?? [])]
      .find(identity => identity?.personRef === person.personRef)
    visitorActions.openProfile(known ?? person)
  } : undefined
  const locateVisitorRecord = (message: TeamMessage, signal: AbortSignal) => readLocatedMessage(message.ref, message.key, signal)
  useLayoutEffect(() => {
    if (!locatedKey) return
    const row = Array.from(scroller.current?.querySelectorAll<HTMLElement>('[data-team-message-key]') ?? []).find(node => node.dataset.teamMessageKey === locatedKey)
    row?.scrollIntoView({ block: 'center' })
    viewportRestoreIntent.current = false
    if (scroller.current) viewport.current = arkmeConversationViewport(scroller.current)
  }, [locatedKey])
  useEffect(() => {
    if (!locatedKey) return
    const timer = setTimeout(() => setLocatedKey(undefined), 2400)
    return () => clearTimeout(timer)
  }, [locatedKey])
  const selection = useTeamMessageSelection({ accountKey, conversationKey: conversation.key, conversationRef: conversation.ref, messages: timeline?.messages ?? [], viewport: scroller, signal: ctrl.current.signal })
  useConversationResizeAnchor(scroller, timeline ? storageKey : undefined, undefined, selection.ids !== undefined, recordsRef, viewportRestoreIntent)
  const displayedMessages = visibleMessages.filter(selection.keeps).map(m => { const sender = personName(m.sender); return sender === m.sender ? m : { ...m, sender } })
  const displayedWorldPosts = selection.ids ? [] : [...(timeline?.worldPosts ?? [])].sort((a, b) => a.publishedAt - b.publishedAt || a.alertSeq - b.alertSeq || a.recordRef.localeCompare(b.recordRef))
  type TeamTimelineEntry =
    | { kind: 'message'; id: string; renderKey: string; at: number; message: TeamMessage }
    | { kind: 'world-post'; id: string; renderKey: string; at: number; post: import('../team-app-contract.js').TeamWorldPost }
  const timelineEntries: TeamTimelineEntry[] = []
  let postIdx = 0
  for (const message of displayedMessages) {
    while (postIdx < displayedWorldPosts.length && displayedWorldPosts[postIdx]!.publishedAt <= message.createdAt) {
      const post = displayedWorldPosts[postIdx++]!
      timelineEntries.push({
        kind: 'world-post',
        id: `world-post:${post.recordRef}:${post.alertSeq}`,
        renderKey: `world-post:${post.recordRef}:${post.alertSeq}`,
        at: post.publishedAt,
        post,
      })
    }
    timelineEntries.push({
      kind: 'message',
      id: `message:${message.key}`,
      renderKey: delivery.tasks.find(task => task.message?.key === message.key)?.clientUid ?? message.key,
      at: message.createdAt,
      message,
    })
  }
  while (postIdx < displayedWorldPosts.length) {
    const post = displayedWorldPosts[postIdx++]!
    timelineEntries.push({
      kind: 'world-post',
      id: `world-post:${post.recordRef}:${post.alertSeq}`,
      renderKey: `world-post:${post.recordRef}:${post.alertSeq}`,
      at: post.publishedAt,
      post,
    })
  }
  const timelineRowIds = timelineEntries.map(entry => ({ id: entry.id, renderKey: entry.renderKey }))
  const timelinePresenceTargets = useMemo<TeamPresenceTarget[]>(() => {
    if (current.side !== 'team' || !current.channel.teamKey || !timeline?.messages?.length) return []
    const targets: TeamPresenceTarget[] = []
    const seen = new Set<string>()
    const collectMessage = (m: TeamMessage | undefined) => {
      if (!m || m.state === 'recalled' || m.side !== 'team' || m.own || m.sender.isMe || m.sender.presenceEligible !== true) return
      const personKey = m.sender.personKey
      const personRef = m.sender.personRef
      if (!personKey || !personRef || seen.has(personKey)) return
      seen.add(personKey)
      targets.push({ personKey, targetRef: personRef, teamRef: current.channel.teamRef, conversationRef: current.ref })
    }
    if (timelineMountedRanges && timelineMountedRanges.length > 0 && timelineEntries.length > 0) {
      for (const range of timelineMountedRanges) {
        const start = Math.max(0, Math.min(timelineEntries.length, range.start))
        const end = Math.max(start, Math.min(timelineEntries.length, range.end))
        for (let i = end - 1; i >= start; i -= 1) {
          const entry = timelineEntries[i]
          if (entry?.kind === 'message') collectMessage(entry.message)
        }
      }
    }
    for (let i = timeline.messages.length - 1; i >= 0; i -= 1) collectMessage(timeline.messages[i])
    return targets
  }, [current.channel.teamKey, current.channel.teamRef, current.ref, current.side, timeline?.messages, timelineEntries, timelineMountedRanges])
  useTeamPresenceDemand(
    accountKey,
    teamPresenceKey,
    `timeline:${conversation.key}`,
    timelinePresenceTargets,
    current.side === 'team' && timelinePresenceTargets.length > 0,
    { priority: 2, debounceMs: 150 },
  )
  const isExternalEmailConversation = current.isExternalEmail === true
  const teamMailContext = {
    ...(current.side === 'team' ? { teamRef: current.channel.teamRef } : {}),
    canReply: current.side !== 'team' || (current.canSendTeamMail === true && current.channel.enabled && !current.blocked),
  }
  const isReadOnlyChannel = timeline?.readOnly === true || current.channelKind === 'team_subscription'
  useEffect(() => {
    if (isReadOnlyChannel || isExternalEmailConversation || current.blocked) setSidebarMiniApp(undefined)
  }, [isReadOnlyChannel, isExternalEmailConversation, current.blocked])
  useEffect(() => {
    if (detailKey || recallPolicyOpen || recallDetail) setSidebarMiniApp(undefined)
  }, [detailKey, recallPolicyOpen, recallDetail])
  const canOpenCounterpartWorld = !isExternalEmailConversation && (current.side === 'external'
    || (current.channelKind === 'team_subscription' ? Boolean(current.peerTeam?.jotmoId) : true))
  const worldActionLabel = current.side === 'team' && current.channelKind !== 'team_subscription' ? tr('TA的世界') : tr('团队的世界')
  const [worldBusy, setWorldBusy] = useState(false)
  const openCounterpartWorld = useCallback(async () => {
    if (worldBusy || ctrl.current.signal.aborted) return
    if (current.channelKind === 'team_subscription' && current.peerTeam?.jotmoId) {
      arkmeUi.showTeamWorld({ jotmoId: current.peerTeam.jotmoId, name: current.peerTeam.name || current.visitor?.nickname || tr('即我团队') })
      return
    }
    if (current.side === 'external') {
      arkmeUi.showTeamWorld({ jotmoId: current.channel.jotmoId, name: current.channel.name, avatar: current.channel.avatar })
      return
    }
    setWorldBusy(true); setError('')
    try {
      const result = await callArkme<{ userId: number | string }>('team.app.visitor.world-target', {
        conversationRef: conversation.ref, expectedAccountKey: accountKey,
      }, ctrl.current.signal)
      if (ctrl.current.signal.aborted) return
      const uid = Number(result.userId)
      if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error(tr('当前世界接口暂不支持此用户标识'))
      arkmeUi.showUserWorld({
        userId: uid,
        displayName: current.visitor?.nickname || tr('即我用户'),
        ...(current.visitor?.imageRef ? { avatarRef: current.visitor.imageRef } : {}),
      })
    } catch (caught) {
      if (!ctrl.current.signal.aborted) setError(errorText(caught))
    } finally {
      if (!ctrl.current.signal.aborted) setWorldBusy(false)
    }
  }, [accountKey, conversation.ref, current.channel, current.channelKind, current.peerTeam, current.side, current.visitor, worldBusy])

  const reactionActors = useTeamReactionActors(accountKey,
    [...displayedMessages.map(message => message.sender), ...(receiptState.value?.members ?? []).map(personName)],
    displayedMessages.findLast(message => message.own)?.sender)
  useEffect(()=>{
    const pending=draftRef.current.pendingEdit
    if(!pending||editing||busy)return
    const target=displayedMessages.find(message=>message.key===pending.messageKey&&message.own&&message.contentStatus==='available')
    if(target){setEditing({message:target,text:pending.content.text_content,...(pending.content.mentions?{mentions:pending.content.mentions}:{})});setError(tr('上次编辑的结果待确认，请点击保存核对。'))}
  },[timeline?.messages,editing,busy])
  const snapshot = displayedMessages.find(message => message.key === snapshotKey && message.own && message.state === 'published' && message.contentStatus === 'available')
  if (snapshot === undefined) activeSnapshotSessionRef.current = 0
  useEffect(() => { if (snapshotKey && !snapshot) closeSnapshot() }, [snapshotKey, !!snapshot, closeSnapshot])
  useEffect(() => { if (snapshot !== undefined) void arkmeMicrophonePermissionState() }, [snapshot?.key])
  const snapshotState=useTeamMessageSnapshot(accountKey,conversation.ref,snapshot,closeSnapshot)
  const detail = displayedMessages.find(message => message.key === detailKey && (message.state === 'recalled' || message.state === 'published' && ['available','revalidating'].includes(message.contentStatus)))
  useEffect(() => { if (detailKey && !detail) setDetailKey(undefined) }, [detailKey, !!detail])
  const openMessageDetail = (message: TeamMessage) => {
    const request = ++detailOpenRequest.current
    const showDrawer = () => {
      if (ctrl.current.signal.aborted || request !== detailOpenRequest.current) return
      setForwardDetailKey(message.forwardRecords ? message.key : undefined)
      setDetailKey(message.key)
    }
    const item = teamMessagePresentation(message)
    if (message.forwardRecords || message.contentStatus !== 'available' || item.templateKind !== 8 && item.displayKind !== 1) {
      showDrawer()
      return
    }
    void openLongArticleWindow({
      sourceRef: conversation.ref, sourceKey: `team:${conversation.key}:${message.version}`, displayName: current.channel.name,
    }, { mode: 'snapshot', item: { itemUid: message.key, senderName: '', isMe: false, sendAtMillis: 0, title: '', textContent: '', status: 0 },
      teamRead: { conversationKey: conversation.key, messageRef: message.ref, version: message.version } })
      .then(opened => { if (!opened) showDrawer() }, () => showDrawer())
  }
  const [forwardAttempt,setForwardAttempt]=useState<{attempt:TeamForwardAttempt;messages:TeamMessage[]}>()
  const [forwardSuccess, setForwardSuccess] = useState<readonly ResolvedForwardTarget[]>()
  useEffect(() => {
    if (!forwardSuccess) return
    const timer = window.setTimeout(() => setForwardSuccess(undefined), 4_000)
    return () => window.clearTimeout(timer)
  }, [forwardSuccess])
  const openTeamForward=(messages:TeamMessage[])=>{
    if(!messages.length||messages.length>100||ctrl.current.signal.aborted)return
    setForwardAttempt({messages:[...messages],attempt:new TeamForwardAttempt(conversation.ref,messages.map(message=>({messageRef:message.ref,version:message.version})),(input,signal)=>createArkmeSdk().forwardTeamMessages(input,signal))})
  }
  const [copyLinkBusy,setCopyLinkBusy]=useState(false)
  const [copyLinkNotice,setCopyLinkNotice]=useState('')
  const copyLinkInFlight=useRef(false)
  const copyTeamLink=async(messages:TeamMessage[])=>{
    if(!messages.length||messages.length>100||copyLinkInFlight.current||ctrl.current.signal.aborted)return
    const requestSignal=ctrl.current.signal
    copyLinkInFlight.current=true;setCopyLinkBusy(true);setCopyLinkNotice('')
    try{
      const result=await createArkmeSdk().createTeamMessageCopyLink(conversation.ref,messages.map(message=>({messageRef:message.ref,version:message.version})),requestSignal)
      if(requestSignal.aborted)return
      await copyText(result.url)
      if(!requestSignal.aborted)setCopyLinkNotice(tr('链接已复制'))
    }catch(error){if(!requestSignal.aborted)setError(errorText(error))}
    finally{copyLinkInFlight.current=false;if(!requestSignal.aborted)setCopyLinkBusy(false)}
  }
  const copySelected = async () => {
    if (!selection.ready || selection.selected.length !== 1 || selection.busy) return
    try { await copyText(arkmeMessageCopyText(teamMessagePresentation(selection.selected[0]!))) }
    catch { if (!ctrl.current.signal.aborted) setError(tr('复制失败，请重试')) }
  }
  const askDsh = useAskDsh(JSON.stringify([accountKey, conversation.key, [...selection.ids ?? []].sort()]), () => {
    selection.exit(); setDetailKey(undefined); arkmeUi.showHarness()
  })
  const askMessages = (messages: readonly TeamMessage[]) => {
    if (selection.busy || askDsh.busy) return
    const selected = messages.map(message => ({ ...message, sender: personName(message.sender) }))
    void askDsh.runPrepared(JSON.stringify(selected.map(message => [message.key, message.version])),
      (signal, progress) => prepareTeamAskDshNotes(current.ref, selected, current.side==='team'?`${current.channel.name} · ${current.visitor?.nickname??tr('外部用户')}`:current.channel.name, signal, progress))
  }
  const attachToExtension = (message: TeamMessage, files: FileList) => {
    if (capturePreparing || busy || editing || draftRef.current.attempt || !current.channel.enabled || current.blocked) { setError(tr('请先完成当前编辑或发送')); return }
    if (!chooseReply(message)) return
    selectFiles(files)
    setDetailKey(undefined)
  }
  const openPrivateComposer=async()=>{
    if(busy)return
    privateOpenRequest.current ||= crypto.randomUUID()
    setBusy(true);setError('')
    try {
      const result=await callArkme<import('../team-outbound-contract.js').TeamOutboundOpenResult>('team.app.outbound.open',{expectedAccountKey:accountKey,teamRef:conversation.channel.teamRef,recipient:{kind:'team-customer',conversationRef:conversation.ref},requestUid:privateOpenRequest.current},ctrl.current.signal)
      if(ctrl.current.signal.aborted)return
      if(result.state!=='ready'||result.conversation.key!==conversation.key)throw new Error(tr('私信入口返回异常，请重试'))
      if(!openConfirmedTeamContact(accountKey,result.conversation))throw new Error(tr('登录账号已变化，请重新打开此窗口'))
      const next={conversation:result.conversation,messages:latest.current?.messages??[],hasMore:false,beforeSeq:0};latest.current=next;setTimeline(next)
    }catch(e){if(!ctrl.current.signal.aborted)setError(errorText(e))}
    finally{if(!ctrl.current.signal.aborted)setBusy(false)}
  }
  const conversationComposer = () => {
    if (isReadOnlyChannel) {
      return <div className="arkme-conversation-composer" data-team-readonly-channel="true" style={{ ...composerLayout.composer, alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 16px' }}>
        <span style={{ color: arkmeTheme.secondary, fontSize: 13 }}>{tr('此通道仅用于接收对方团队的世界动态')}</span>
        {canOpenCounterpartWorld && <button type="button" disabled={worldBusy} onClick={() => { void openCounterpartWorld() }} style={{ border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 8, padding: '6px 12px', background: arkmeTheme.base, color: arkmeTheme.accent, font: 'inherit', fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>{tr('进入团队的世界')}</button>}
      </div>
    }
    if (isExternalEmailConversation) {
      const latestInboundMailUid = [...displayedMessages].reverse().find(
        m => m.state === 'published' && m.contentStatus === 'available' && (m.version > 0 || m.mailCard !== undefined) && m.mailCard?.mailUid && m.mailCard.direction === 'inbound',
      )?.mailCard?.mailUid
      if (current.canSendTeamMail !== true) {
        return <div className="arkme-conversation-composer" data-team-external-email-readonly="true" style={{ ...composerLayout.composer, alignItems: 'center', justifyContent: 'center', padding: '12px 16px' }}>
          <span style={{ color: arkmeTheme.secondary, fontSize: 13 }}>{tr('仅管理员或授权成员可代表团队回复邮件')}</span>
        </div>
      }
      if (!current.channel.enabled || current.blocked) {
        return <div className="arkme-conversation-composer" data-team-external-email-readonly="true" style={{ ...composerLayout.composer, alignItems: 'center', justifyContent: 'center', padding: '12px 16px' }}>
          <span style={{ color: arkmeTheme.secondary, fontSize: 13 }}>{tr(current.blocked ? '此对话已被屏蔽，暂时无法回复邮件' : '团队已暂停接收新消息')}</span>
        </div>
      }
      const replyBarDisabled = !timeline
      return <div className="arkme-conversation-composer" style={{ ...composerLayout.composer, padding: '10px 16px' }}>
        <button
          type="button"
          data-team-external-email-reply-bar="true"
          disabled={replyBarDisabled}
          onClick={() => {
            if (!timeline) return
            if (latestInboundMailUid) {
              arkmeMailMiniApp.open({ route: 'reply', mail_uid: latestInboundMailUid, team_ref: current.channel.teamRef })
            } else {
              arkmeMailMiniApp.open({ route: 'compose', ...(current.externalEmail ? { to: current.externalEmail } : {}), team_ref: current.channel.teamRef })
            }
          }}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            padding: '12px 16px',
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.border}`,
            background: 'var(--arkme-surface, #f9fafb)',
            color: 'var(--arkme-accent, #2563eb)',
            fontSize: 14,
            fontWeight: 500,
            cursor: replyBarDisabled ? 'default' : 'pointer',
            opacity: replyBarDisabled ? 0.6 : 1,
          }}
        >
          ✉️ {tr('点击通过即我邮箱回复')}{current.externalEmail ? ` (${current.externalEmail})` : ''}…
        </button>
      </div>
    }
    return sourceOnly
    ?<div className="arkme-conversation-composer" style={composerLayout.composer}><p>{tr('此客户来自群聊互动，回复请使用上方来源群卡片。')}</p><button type="button" disabled={busy} onClick={()=>{void openPrivateComposer()}}>{tr('改为私信此用户')}</button></div>
    :<div className="arkme-conversation-composer" data-arkme-width-composer onClick={event => { focusArkmeComposerFromClick(editor.current, event) }} onDragOver={event => { if (!editing && !busy && !draft.attempt && current.channel.enabled && !current.blocked && event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={event => { if (event.dataTransfer.files.length && !editing && !busy && !draft.attempt && current.channel.enabled && !current.blocked) { event.preventDefault(); selectFiles(event.dataTransfer.files) } }}
      style={{...composerLayout.composer, flexDirection: 'column', ...(selection.ids ? { visibility: 'hidden', pointerEvents: 'none' } : {})}}
      aria-hidden={selection.ids ? true : undefined} {...(selection.ids ? { inert: '' } : {})} data-team-composer={editing ? 'reedit' : 'message'}>
      <ArkmeComposerInfoRow destination={current.side === 'team' ? `${current.visitor?.nickname ?? tr('用户')}（${current.channel.name}）` : current.channel.name} focused={composerFocused}
        shortcuts={!editing ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 auto', minWidth: 0 }}>
          <ArkmeConversationArrangements teamConversation={current} accountScope={accountKey} active refreshRevision={current.revision} />
          {!isReadOnlyChannel && !current.blocked && <ArkmeConversationMiniAppStrip
            accountKey={accountKey}
            active
            kind="team_channel"
            conversationRef={current.ref}
            teamSide={current.side}
            {...(sidebarMiniApp ? { activeExtensionId: sidebarMiniApp.extensionId } : {})}
            onOpenSidebar={(item) => {
              if (sidebarMiniApp?.extensionId === item.extensionId) {
                setSidebarMiniApp(undefined)
                return
              }
              setDetailKey(undefined)
              setRecallPolicyOpen(false)
              setRecallDetail(undefined)
              setSidebarMiniApp(item)
            }}
          />}
        </div> : undefined}>
        <ArkmeComposerInputStats active visible={composerFocused || !!richDraft.text || !!draft.localFiles?.length || !!draft.assets.length}
          textLength={Array.from(richDraft.text).length} startedAtMillis={validTeamDraftStart(editing ? editing.startedAtMillis : draft.startedAtMillis)}
          showsInputTime={showsInputTime} onToggle={() => setShowsInputTime(!showsInputTime)} />
      </ArkmeComposerInfoRow>
      {!editing && draft.reply && <TeamSourceReadScope accountKey={accountKey} conversationRef={conversation.ref} messageRef={draft.reply.messageRef} messageKey={draft.reply.messageKey} conversationKey={conversation.key} version={draft.reply.version}>{sourceReadable=><ArkmeComposerTargetPreview mode="extension" quote={!!draft.reply!.quote} {...(draft.reply!.quote ? {label:`回复 ${draft.reply!.senderName}`} : {})} text={sourceReadable ? draft.reply!.text || draft.reply!.title || '' : tr('引用内容当前不可用')} closeLabel={tr(draft.reply!.quote?'取消引用':'取消延展')} disabled={capturePreparing || busy || !!draft.attempt} onClose={()=>{if(capturePreparing)return;const next={...draftRef.current};delete next.reply;draftRef.current=next;setDraft(next)}} >
        {sourceReadable && !draft.reply!.quote && <ArkmeComposerTargetAttachments blocks={(draft.reply!.media ?? []).map((media,sortOrder)=>({kind:media.mimeType.startsWith('image/')?'image' as const:media.mimeType.startsWith('video/')?'video' as const:'file' as const,mediaRef:media.ref,fileName:media.name,mimeType:media.mimeType,size:media.size,sortOrder}))} url={block => draft.reply?.media?.find(media=>media.ref===block.mediaRef)?.url ?? ''} />}
      </ArkmeComposerTargetPreview>}</TeamSourceReadScope>}
      {draft.pendingEdit && <div className="team-error" role="status">
        <span>{tr('编辑结果待核对；关闭待核对项不会撤销已保存的修改。')}</span>
        <button type="button" disabled={busy} onClick={() => {
          try {
            const next={...draftRef.current};delete next.pendingEdit
            persistTeamDraft(localStorage,storageKey,next);draftRef.current=next;setDraft(next);setEditing(undefined);setError('')
          } catch {setError(tr('无法保存核对结果，请保留当前编辑后重试'))}
        }}>{tr('关闭待核对项')}</button>
      </div>}
      {editing && <TeamSourceReadScope accountKey={accountKey} conversationRef={conversation.ref} messageRef={editing.message.ref} messageKey={editing.message.key} conversationKey={conversation.key} version={editing.message.version} revision={editing.message.revision}>{readable=><ArkmeComposerTargetPreview mode="reedit" label={tr('重新编辑:')} text={readable ? editing.latestText ?? editing.message.content?.text_content ?? '' : tr('引用内容当前不可用')} closeLabel={tr('关闭重新编辑')} disabled={capturePreparing || busy} onClose={() => {if(draftRef.current.pendingEdit){setError(tr('编辑结果待确认，请先点击保存核对'));return}setEditing(undefined);setError('')}} />}</TeamSourceReadScope>}
      <ArkmeComposerCard ref={composer} className="arkme-conversation-composer-inner"
        focused={composerFocused} hasTarget={!!editing || !!draft.reply} highlighted={resize.highlighted}>
        {resize.handle}
        {addOpen && <ArkmeActionMenu label={tr('添加内容')} getAnchorRect={() => addTrigger.current?.getBoundingClientRect() ?? null} side="top" onClose={() => setAddOpen(false)} actions={[
          {id:'file',label:tr('本地文件'),icon:<Paperclip />,onSelect:()=>{setAddOpen(false);fileInput.current?.click()}},
          !editing && {id:'cloud',label:tr('云端文件'),icon:<Cloud />,onSelect:()=>{setAddOpen(false);setContentPicker('file')}},
          !editing && {id:'document',label:tr('即我文档'),icon:<Article />,disabled:!!draft.document?.sending,onSelect:()=>{setAddOpen(false);setContentPicker('document')}},
          !editing && {id:'gallery',label:tr('视图库'),icon:<Images />,onSelect:()=>{setAddOpen(false);setContentPicker('gallery')}},
          !editing && current.side === 'team' && current.canSendTeamMail === true && {id:'write-email',label:tr('邮件'),icon:<EnvelopeSimple />,onSelect:()=>{setAddOpen(false);arkmeMailMiniApp.open({route:'compose',...(current.externalEmail?{to:current.externalEmail}:{}),team_ref:current.channel.teamRef})}},
        ]} />}
        {contentPicker === 'document' && createPortal(<ArkmeArticlePicker userId={Number(accountKey.split(':').at(-1))} draftScope={`composer:team:${conversation.key}`}
          onClose={() => { setContentPicker(undefined); editor.current?.focus() }} onSelect={article => {
            const auth = arkmeAuthStore.getSnapshot().auth
            if (auth?.status !== 'authenticated' || `${auth.environment}:${auth.userId}` !== accountKey || ctrl.current.signal.aborted) return
            const next = { ...draftRef.current, document: { article, uid: article.kind === 'new' ? article.draft.recordUid : crypto.randomUUID() } }
            persistTeamDraft(localStorage, storageKey, next); draftRef.current = next; setDraft(next)
          }} />, document.body)}
        {(contentPicker === 'file' || contentPicker === 'gallery') && createPortal(<ArkmeComposerResourcePicker kind={contentPicker} accountKey={accountKey} userId={Number(accountKey.split(':').at(-1))}
          existingAssetUids={draft.assets.map(asset => asset.fileAssetUid)} limit={Math.max(0, 9 - draft.assets.length - draftAttachments.length)}
          onClose={() => { setContentPicker(undefined); editor.current?.focus() }} onSelect={items => {
            const auth = arkmeAuthStore.getSnapshot().auth
            if (auth?.status !== 'authenticated' || `${auth.environment}:${auth.userId}` !== accountKey || ctrl.current.signal.aborted) return
            const unique = new Map(draftRef.current.assets.map(asset => [asset.fileAssetUid, asset]))
            for (const item of items) { if (unique.size + (draftRef.current.localFiles?.length ?? 0) >= 9) break; unique.set(item.asset.fileAssetUid, item.asset)
              if (item.mediaRef) localMedia.current.set(item.asset.fileAssetUid, createArkmeSdk().mediaUrl(item.mediaRef)) }
            const next = { ...draftRef.current, assets: [...unique.values()] }; persistTeamDraft(localStorage, storageKey, next); draftRef.current = next; setDraft(next)
          }} />, document.body)}
        {!editing && draft.document && <div data-team-pending-document style={{ display: 'flex', alignItems: 'center', gap: 12, margin: 12, padding: 12, border: `1px solid ${arkmeTheme.border}`, borderRadius: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}><strong>{draft.document.article.kind === 'existing' ? draft.document.article.detail.title : draft.document.article.draft.title}</strong>
            <div style={{ color: arkmeTheme.secondary, fontSize: 12 }}>{tr(draft.document.sending ? '文档发送中…' : '文档将单独发送，原文字和附件保留')}</div>
            {draft.document.error && <div role="alert">{draft.document.error}</div>}</div>
          <button type="button" aria-label={tr('移除待发送文档')} disabled={draft.document.sending} onClick={() => { const next = { ...draftRef.current }; delete next.document; persistTeamDraft(localStorage, storageKey, next); draftRef.current = next; setDraft(next) }}>×</button>
        </div>}
        {(!current.channel.enabled || current.blocked) && <p>{tr(current.blocked ? '此对话已被屏蔽，双方暂时不能发送或编辑消息' : '团队已暂停接收新消息')}</p>}
        <div className="arkme-conversation-input-card" style={{position:'relative'}}>
        {mentionOpen&&<div style={{position:'absolute',left:0,right:0,bottom:'calc(100% + 8px)',zIndex:22,padding:6,border:`1px solid ${arkmeTheme.border}`,borderRadius:12,background:arkmeTheme.layer1,boxShadow:'0 8px 24px rgba(0,0,0,.15)'}}>
          <ArkmeMentionSuggestions session={mentionSession} style={{}} loading={mentionCandidates.loading} error={mentionCandidates.error} onRetry={mentionCandidates.retry} onSelect={selectMention}
            rowStyles={{row:{width:'100%',height:40,display:'flex',alignItems:'center',gap:8,border:0,padding:'4px 8px',background:'transparent',color:arkmeTheme.text,textAlign:'left',cursor:'pointer'},rowActive:{background:arkmeTheme.hover},avatar:{width:28,height:28},botAvatar:{width:28,height:28},text:{display:'flex',flexDirection:'column',minWidth:0},name:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',fontSize:13},secondary:{fontSize:11}}}/>
          {(mentionCandidates.hasMore||mentionCandidates.hasPrevious)&&<div style={{display:'flex',justifyContent:'space-between',gap:8,fontSize:12}} onMouseDown={event=>event.preventDefault()}>
            <span>{tr('筛选当前页成员')}</span>
            {mentionCandidates.hasPrevious&&<button type="button" disabled={mentionCandidates.loading} onClick={mentionCandidates.first}>{tr('回到第一页')}</button>}
            {mentionCandidates.hasMore&&<button type="button" aria-label={tr('下一页成员')} disabled={mentionCandidates.loading} onClick={mentionCandidates.next}>{tr('下一页成员')}</button>}
          </div>}
        </div>}
        <ArkmeRichComposerInput ref={editor} className="arkme-conversation-textarea" key={editing ? editing.message.key : 'draft'} ariaLabel={tr(editing ? '修改消息内容' : '团队消息内容')} placeholder={arkmeComposerPlaceholderText({kind:'team_conversation',recipient:current.side === 'team' ? 'person' : 'team',displayName:current.side === 'team' ? current.visitor?.nickname ?? '' : current.channel.name})} value={richDraft.text} mentions={richDraft.mentions} emojis={richDraft.emojis} maxLength={20_000 - ((editing?.text ?? draft.text).length - richDraft.text.length)}
          disabled={capturePreparing || !!editing && (busy || !!draft.pendingEdit)}
          style={{ ...composerLayout.textarea, ...resize.editorStyle, background: 'transparent', color: arkmeTheme.text }}
          selectionRequest={selectionRequest} onSelectionChange={(text,start,end) => {
            editorSelection.current = {start,end}
            const trigger=arkmeComposerMentionTrigger(text,start,end)
            const insideToken=trigger&&reconcileArkmeComposerMentions(richDraft.text,text,richDraft.mentions).some(mention=>trigger.startIndex>=mention.startIndex&&trigger.startIndex<mention.startIndex+mention.length)
            setMentionInput(trigger&&!insideToken?{scope:composerScope,trigger}:undefined)
            if(!trigger||JSON.stringify([trigger.startIndex,trigger.query])!==dismissedMention)setDismissedMention('')
          }}
          onFocus={() => {setComposerFocused(true);mentionCandidates.prepare()}} onBlur={() => setComposerFocused(false)}
          onTextChange={updateRichText}
          onKeyDown={event => {
            if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return
            if(mentionOpen){
              if(event.key==='Escape'){event.preventDefault();event.stopPropagation();dismissMention();return}
              if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();mentionSession.move(event.key==='ArrowDown'?1:-1);return}
              if((event.key==='Enter'||event.key==='Tab')&&!event.shiftKey){event.preventDefault();if(mentionSession.activeCandidate)selectMention(mentionSession.activeCandidate);return}
            }
            if (event.key === 'Backspace' || event.key === 'Delete') {
              const deletion = arkmeComposerAtomicDeletion(
                richDraft.text, richDraft.mentions,
                editor.current?.selectionStart ?? richDraft.text.length,
                editor.current?.selectionEnd ?? richDraft.text.length,
                event.key === 'Backspace' ? 'backward' : 'forward',
              )
              if (deletion) {
                event.preventDefault()
                updateRichText(deletion.text)
                setSelectionRequest({text:deletion.text,start:deletion.caretIndex,end:deletion.caretIndex})
                return
              }
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (editing) void mutateMessage(); else void send() } }}
          onPaste={event => {
            if (editing || busy || draft.attempt || !current.channel.enabled || current.blocked) return
            const files = arkmeClipboardFiles(event.clipboardData)
            if (files.length) { event.preventDefault(); selectFiles(files, true) }
          }} /></div>
        {!editing && !draft.attempt && draft.assets.length > 0 && <div style={{ display: 'flex', gap: 8, overflowX: 'auto' }}>{draft.assets.map((asset, index) => <ArkmeAttachmentDraftTile key={`${asset.fileAssetUid}:${index}`} asset={asset} {...(localMedia.current.has(asset.fileAssetUid) ? {previewUrl: localMedia.current.get(asset.fileAssetUid)!} : {})} disabled={capturePreparing || !!draft.attempt || busy} onRemove={() => {if(capturePreparing)return;setDraft(value => updateTeamDraftText({ ...value, assets: value.assets.filter((_, i) => i !== index) },value.text))} } />)}</div>}
        {!editing && !draft.attempt && draftAttachments.length > 0 && <ArkmeAttachmentStrip
          attachments={draftAttachments} disabled={capturePreparing || busy}
          onPreview={attachment => { if (attachment.localFile) previewLocalFile(attachment.localFile) }}
          onRemove={attachment => changeDraftAttachments(files => files.filter(file => arkmeAttachmentId(file) !== arkmeAttachmentId(attachment)), attachment)}
          onMove={(from,to) => changeDraftAttachments(files => {
            const next = [...files], file = next[from]
            if (!file || to < 0 || to >= next.length) return files
            next.splice(from,1); next.splice(to,0,file); return next
          })} />}
        <div data-arkme-composer-footer="tools" style={composerLayout.tools}>
          <div style={{display:'flex',alignItems:'center',gap:2}}>
          {!editing && <><ArkmeComposerToolButton ref={addTrigger} title={tr('添加内容')} aria-label={tr('添加内容')} aria-haspopup="menu" aria-expanded={addOpen} disabled={capturePreparing || !!draft.attempt || busy || !current.channel.enabled || current.blocked} onClick={() => setAddOpen(value => !value)}><ArkmeComposerPlusIcon /></ArkmeComposerToolButton>
          <input ref={fileInput} aria-label={tr('选择附件')} hidden type="file" multiple disabled={capturePreparing || !!draft.attempt || busy || !current.channel.enabled || current.blocked} onChange={e => { selectFiles(e.target.files); e.target.value = '' }} /></>}
          <ArkmeEmojiPicker mode="text" stickerPacksEnabled accountKey={accountKey} scopeKey={storageKey} disabled={capturePreparing || busy || !!editing || !current.channel.enabled || current.blocked}
            onLaunchWorkshop={context => { arkmeStickerPackStore.openWorkshop(context) }}
            getCaretGeometry={() => editor.current?.getCaretGeometry()} getEditorGeometry={() => editor.current?.getEditorGeometry()} onBeforeToggle={captureSelection}
            onSelect={emoji => {
              const {start,end} = editorSelection.current
              const inserted = insertArkmeComposerEmoji(richDraft,emoji,start,end)
              if (!inserted) return false
              const value=serializeArkmeComposerDraft(inserted.snapshot);updateText(value.text,teamMentions(value.mentions))
              const capturedScope = composerScope
              setSelectionRequest({text:inserted.snapshot.text,start:inserted.caretIndex,end:inserted.caretIndex,canApply:()=>currentScope.current === capturedScope})
              return true
            }} onError={setError} />
          {!editing && Number(accountKey.split(':').at(-1)) > 0 && <ArkmeComposerScreenshotButton userId={Number(accountKey.split(':').at(-1))} scope={composerScope}
            disabled={capturePreparing || !!draft.attempt || busy || !current.channel.enabled || current.blocked}
            isCurrent={() => !ctrl.current.signal.aborted && currentScope.current === composerScope}
            onBegin={options => { editor.current?.focus({preventScroll:true}); return beginPasteFocus({nativeDialog:true,...options}) }}
            onFile={file => upload([file])} onError={setError} />}
          <ArkmeDictationButton scopeKey={`${storageKey}:${editing?.message.key ?? ''}`} disabled={capturePreparing || busy || !!draft.attempt || !current.channel.enabled || current.blocked} getTarget={() => editor.current?.createDictationTarget?.()} onBusyChange={setDictationBusy} />
          </div>
          {editing && !editing.needsReload && <span />}
          {editing?.needsReload && <ArkmeComposerToolButton disabled={capturePreparing || busy} onClick={() => { void reloadEdit() }}>{tr('读取最新版本')}</ArkmeComposerToolButton>}
          {editing ? <ArkmeComposerSendButton ariaLabel={tr(editing.latestText !== undefined ? '确认覆盖最新版本' : '保存修改')} disabled={capturePreparing || dictationBusy || busy || !!editing.needsReload || !current.channel.enabled || current.blocked || (!editing.text.trim() && !editing.message.media.length)} onClick={() => { void mutateMessage() }} /> : <ArkmeComposerSendButton shortcutHint={attachmentPreparationHint(draftAttachments) ?? tr('Enter发送 / Shift+Enter换行')} ariaLabel={draft.document ? tr('发送文档') : draft.attempt ? tr('重试') : tr('发送')} disabled={!!draft.document?.sending || capturePreparing || dictationBusy || busy || uploading || !timeline || (!draft.document && !draft.attempt && !draft.text.trim() && !draft.assets.length && !draft.localFiles?.length) || (!draft.attempt && (!current.channel.enabled || current.blocked))} onClick={() => { void send() }} />}

        </div>
        {!editing && <ArkmeBackgroundSoundWaveform owner={recordCapture} draftKey={recordDraftKey} />}
      </ArkmeComposerCard>
    </div>
  }
  return <section ref={paneHost} className="team-conversation-pane" data-arkme-active-conversation-identity={`team:${conversation.side}:${conversation.key}`} style={{ position: 'relative', minHeight: 0 }}>
    {messageMarks.layer}
    {forwardAttempt&&forwardAttempt.messages[0]&&<TeamSourceReadScope accountKey={accountKey} conversationRef={conversation.ref} messageRef={forwardAttempt.messages[0].ref} messageKey={forwardAttempt.messages[0].key} conversationKey={conversation.key} version={forwardAttempt.messages[0].version} revision={forwardAttempt.messages[0].revision}>{readable=><TeamForwardDialog accountKey={accountKey} attempt={forwardAttempt.attempt} previewTitle={tr('转发 {v0} 条团队消息',{v0:forwardAttempt.messages.length})} previewSubtitle={readable ? forwardAttempt.messages[0]?.content?.text_content??'' : tr('引用内容当前不可用')} onClose={()=>setForwardAttempt(undefined)} onComplete={targets=>{
      setForwardAttempt(undefined);selection.exit();setForwardSuccess(targets);arkmeUi.chatChanged()
      if (targets.some(target => target.kind === 'team' && target.conversation.key === conversation.key && target.conversation.side === conversation.side)) void refresh()
    }}/>}</TeamSourceReadScope>}
    {copyLinkNotice&&<div role="status">{copyLinkNotice}</div>}
    {!selection.ids && <ArkmeMessageTextSelectionToolbar key={`text-selection:${accountKey}:${conversation.key}`} replySourceRef={conversation.ref} selfNote={{ sourceLabel: `团队消息 · ${conversation.channel.name}`, accountKey }}
      onReply={(target,quote)=>{const message=timeline?.messages.find(m=>m.key===target.item.itemUid);if(message)chooseReply(message,quote)}}
      markScopeControl={<div role="group" aria-label={tr('标记范围')} style={{display:'flex',alignItems:'center',gap:2,padding:'2px 5px'}}>
        {(['local',...(conversation.side==='team'?['team' as const]:[]),'conversation'] as const).map(scope=><button key={scope} type="button" aria-pressed={markScope===scope}
          style={{border:0,borderRadius:5,padding:'5px 7px',font:'inherit',fontSize:11,cursor:'pointer',color:markScope===scope?arkmeTheme.info:arkmeTheme.secondary,background:markScope===scope?arkmeTheme.active:'transparent'}}
          onClick={()=>setMarkScope(scope)}>{tr(scope==='local'?'仅本机':scope==='team'?'团队内部':'本会话双方')}</button>)}
      </div>}
      markStorage={markScope==='local'?'local':'cloud'} onUnderline={messageMarks.mark} getMarks={messageMarks.getMarks} onRemoveMark={messageMarks.remove}

      canReplace={target => !!latest.current?.messages.find(message => message.key === target.item.itemUid)?.canEdit && current.channel.enabled && !current.blocked}
      prepareReplace={async (target, quote, signal) => {
        const old = latest.current?.messages.find(message => message.key === target.item.itemUid)
        if (!old || editing || busy || !old.canEdit || !current.channel.enabled || current.blocked) throw new Error('请先完成当前编辑，并确认此消息仍可编辑')
        const range = resolveMessageTextReplacement(target.item, quote)
        const message = await readMessageForEdit(old,signal)
        if (!message?.canEdit || message.state !== 'published' || message.contentStatus !== 'available' || !message.content
          || message.version !== old.version || message.content.text_content !== target.item.textContent) throw new Error('消息已变化或不可编辑，请重新选择')
        const content = message.content
        return { save: async value => {
          signal.throwIfAborted()
          const next = applyMessageTextReplacement(content.text_content, range, value)
          if (!next.text.trim() && !message.media.length) throw new Error('消息内容不能为空')
          if (next.text.length > 20_000) throw new Error('消息最多 20000 个字符')
          if (next.text === content.text_content) return
          await callArkme('team.app.edit', { messageRef: message.ref, expectedAccountKey: accountKey, version: message.version, content: { ...content, text_content: next.text } }, signal)
          if (signal.aborted) return
          invalidateTeamMessageKeys(accountKey, conversation.key, [message.key])
        } }
      }} />}
    <header style={messageLayout.header}>
      <div style={messageLayout.titleGroup}><div style={messageLayout.titleBlock}>
        <div style={messageLayout.titleLine}>
          <strong style={messageLayout.title}>{current.side === 'team' ? (current.channelKind === 'team_subscription' ? current.peerTeam?.name ?? current.visitor?.nickname : isExternalEmailConversation ? (current.visitor?.nickname || current.externalName || current.externalEmail || tr('外部邮箱')) : current.visitor?.nickname) : current.channel.name}</strong>
          {current.channelKind !== 'team_subscription' && !isExternalEmailConversation && <TeamVisitorMembership conversation={current} />}
          {current.side === 'external' && <button type="button" aria-label={tr('查看团队资料与功能介绍')} aria-haspopup="dialog" aria-expanded={teamCardOpen}
            style={{ border: 0, padding: 0, background: 'transparent', cursor: 'pointer', flexShrink: 0 }} onClick={() => {
              setDetailKey(undefined); closeSnapshot(); setVisitorRecords(false); receiptRef.current = undefined; setReceiptMessage(undefined); setTeamCardOpen(true)
            }}><ArkmeTopicTagBadge label={tr('团队')} /></button>}
          {canOpenCounterpartWorld && <button type="button" data-team-open-world="true" disabled={worldBusy} aria-label={tr(current.side === 'team' && current.channelKind !== 'team_subscription' ? '进入 TA 的世界' : '进入团队的世界')}
            onClick={() => { void openCounterpartWorld() }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 999, padding: '2px 9px', background: arkmeTheme.subtle, color: arkmeTheme.accent, font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: worldBusy ? 'default' : 'pointer', flexShrink: 0 }}>
            <GlobeHemisphereEast size={13} weight="fill" aria-hidden />
            <span>{worldActionLabel}</span>
          </button>}
        </div>
        <small style={messageLayout.headerSubtitle}>{current.side === 'team' ? `${current.channel.name} · ${isExternalEmailConversation ? (current.externalEmail || tr('外部邮箱')) : tr(current.channelKind === 'team_subscription' ? '订阅团队' : '外部用户')}` : tr('团队对话')}</small>
      </div></div>
      <TeamConversationTools onRecallPolicy={current.side === 'team' && current.channel.canManage
        ? () => setRecallPolicyOpen(true) : undefined}
        onOpenWorld={canOpenCounterpartWorld ? () => { void openCounterpartWorld() } : undefined}
        worldLabel={current.side === 'team' && current.channelKind !== 'team_subscription' ? tr('进入 TA 的世界') : tr('进入团队的世界')}
        key={`${accountKey}:${conversation.key}`} conversation={current} accountKey={accountKey} host={paneHost}
        overlayOpen={!!(teamCardOpen || detailKey || snapshotKey || visitorRecords || receiptMessage || recallPolicyOpen || recallDetail || sidebarMiniApp)} resolveIdentity={personName} onOpenPanel={() => { setTeamCardOpen(false); setDetailKey(undefined); setSidebarMiniApp(undefined); closeSnapshot(); setVisitorRecords(false); receiptRef.current = undefined; setReceiptMessage(undefined) }}
        getReadingDate={() => {
          const node = scroller.current
          if (!node) return undefined
          const top = node.getBoundingClientRect().top
          const row = [...node.querySelectorAll<HTMLElement>('[data-team-message-key]')].find(el => el.getBoundingClientRect().bottom > top)
          const message = latest.current?.messages.find(m => m.key === row?.dataset.teamMessageKey)
          return message ? teamHistoryDate(message.createdAt) : undefined
        }}
        onLocate={locateVisitorRecord}/>

    </header>
    {conversation.side==='team'&&!isExternalEmailConversation&&(workspace.workspaceSupported===true||conversation.sourceOnly||conversation.hasGroupSources)&&<TeamGroupSourceCards key={`group-sources:${accountKey}:${conversation.key}`} accountKey={accountKey} conversation={conversation} defer={!timeline && !sourceOnly}/>}
    {Boolean(quoteNavigation.notice || replyBack.current) && <div role="status">{quoteNavigation.notice}
      {replyBack.current && <button type="button" onClick={()=>{const back=replyBack.current!;replyBack.current=undefined;quoteNavigation.clear();void locateMessage(back.ref,back.key)}}>{tr('返回回复位置')}</button>}
    </div>}
    {teamCardOpen && current.side === 'external' && <TeamPublicCardDialog key={`public-card:${accountKey}:${conversation.key}`} accountKey={accountKey}
      jotmoId={current.channel.jotmoId} currentChannel={current.channel} onClose={() => setTeamCardOpen(false)} />}
    {loadError && <div role="alert" className="team-error">{loadError} <button type="button" onClick={() => { void recover() }}>{tr('重试')}</button></div>}
    {error && <div role="alert" className="team-error">{error}</div>}
    {captureNotice && <div role="status" className="team-notice">{tr(captureNotice)}</div>}
    {askDsh.status && <div role="status" aria-live="polite" style={{ padding: '8px 16px', color: arkmeTheme.secondary, fontSize: 12 }}>{askDsh.status}</div>}
    {(selection.status || selection.error) && <div role={selection.error ? 'alert' : 'status'} style={{ padding: '8px 16px', color: selection.error ? arkmeTheme.danger : arkmeTheme.secondary, fontSize: 12 }}>
      {selection.status} {selection.error}
      {selection.error && <button type="button" disabled={selection.busy} onClick={() => { void recover() }}>{tr('刷新核对')}</button>}
      {!selection.busy && <ArkmeCloseButton type="button" aria-label={tr('关闭操作提示')} onClick={selection.clearStatus} />}
    </div>}
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
    <div ref={scroller} className="team-message-list" data-arkme-width-viewport data-arkme-message-selection-scope onScroll={() => { if (scroller.current) { viewport.current = arkmeConversationViewport(scroller.current); saveTeamTimelineViewport(accountKey, conversation.key, viewport.current, conversation.side); if (viewport.current.stickToBottom && !historyWindow.current) setNewMessageCount(0) } bottomVisibility.measure(); measureVisibleRead() }} aria-label={tr("团队消息记录")}>
      <div ref={recordsRef}>
      <div ref={olderSentinel} style={{ height: 1 }} />
      {timeline?.hasMore && <ConversationHistoryStatus loading={olderLoading} error={olderError}
        canLoad={!!timeline.beforeSeq} onLoad={() => { void loadOlder() }} />}
      {!timeline && !loadError && timelineEntries.length === 0 && (showSkeleton
        ? <div data-team-timeline-skeleton="true" role="status" aria-label={tr('正在加载对话…')} style={{ display: 'flex', flexDirection: 'column', gap: 24, padding: '16px 20px 20px' }}>
            {[62, 46, 74, 52, 38].map((width, index) => <div key={index} style={{ display: 'flex', alignItems: 'flex-start', gap: 11, ...(index % 3 === 1 ? { flexDirection: 'row-reverse' } : {}) }}>
              <span style={{ width: 34, height: 34, flex: 'none', borderRadius: '50%', background: arkmeTheme.subtle }} />
              <span style={{ height: 54, borderRadius: 14, background: arkmeTheme.subtle, width: `${width}%` }} />
            </div>)}
          </div>
        : null)}
      {timeline && !loadError && timelineEntries.length === 0 && <div className="team-empty">{tr('暂无消息')}</div>}
      <ArkmeAttachmentNavigationProvider scopeKey={JSON.stringify([accountKey,conversation.side,conversation.key])} entries={teamAttachmentNavigationEntries(displayedMessages,current,accountKey,{
        onLocate: async message => {
          if (ctrl.current.signal.aborted) throw new Error(tr('所属会话已关闭，无法定位原消息'))
          await readLocatedMessage(message.ref, message.key, ctrl.current.signal)
          return true
        },
      })}>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
      <WindowedTimelineRows rowIds={timelineRowIds} scrollport={scroller}
        onMountedRangeChange={setTimelineMountedRanges}
        anchorId={pendingJump.current ? `message:${pendingJump.current}` : viewport.current?.anchorId}>
      {timelineEntries.map((entry, index) => {
        const startsDay = index === 0 || dayKey(entry.at) !== dayKey(timelineEntries[index - 1]!.at)
        if (entry.kind === 'world-post') {
          const post = entry.post
          const isTeamSub = current.channelKind === 'team_subscription'
          const authorDisplayName = isTeamSub
            ? (post.authorKind === 'team' ? (current.peerTeam?.name || post.authorName) : (post.authorName || tr('即我用户')))
            : post.authorKind === 'team'
              ? (current.channel.name || post.authorName)
              : (current.side === 'team' ? current.visitor?.nickname : undefined) || post.authorName
          const postAvatarRef = isTeamSub
            ? (post.authorKind === 'team' ? current.peerTeam?.imageRef : undefined)
            : post.authorKind === 'person'
              ? (current.side === 'team' ? current.visitor?.imageRef : undefined)
              : current.channel.imageRef
          const canOpenPostAuthor = isTeamSub
            ? (post.authorKind === 'team' && canOpenCounterpartWorld)
            : (post.authorKind === 'team' ? current.side === 'external' : current.side === 'team') && canOpenCounterpartWorld
          return <li key={entry.renderKey} data-arkme-conversation-row={entry.id} style={{ listStyle: 'none' }}>
            {startsDay && <div style={{ ...messageLayout.date, textAlign: 'center' }}><ArkmeConversationDate at={entry.at} /></div>}
            <ArkmeTimelinePublicNote
              recordRef={post.recordRef}
              authorName={authorDisplayName}
              occurredAtMillis={post.publishedAt}
              {...(postAvatarRef ? { avatarRef: postAvatarRef } : {})}
              accountKey={accountKey}
              fallbackPreviewText={post.previewText}
              {...(canOpenPostAuthor ? { onOpenAuthor: () => { void openCounterpartWorld() } } : {})}
            />
          </li>
        }
        const m = entry.message
        const showTeamSenderPresence = current.side === 'team' && m.side === 'team' && !m.own && !m.sender.isMe && m.state !== 'recalled' && Boolean(m.sender.personKey)
        const baseTeamAvatar = isExternalEmailConversation && m.side === 'external'
          ? <TeamExternalEmailAvatar size={messageLayout.messageAvatar.width as number} />
          : <TeamAvatar identity={m.sender} size={messageLayout.messageAvatar.width as number} />
        const interactiveTeamAvatar = current.side === 'team' && !selection.ids && !(isExternalEmailConversation && m.side === 'external')
          ? visitorActions.avatar(baseTeamAvatar, m.side === 'external' ? undefined : m.sender)
          : baseTeamAvatar
        const teamMessageAvatar = showTeamSenderPresence
          ? <span style={{ position: 'relative', display: 'inline-flex', alignSelf: 'flex-start', flex: 'none' }}>
              {interactiveTeamAvatar}
              <ArkmeTeamMemberPresenceDot
                account={accountKey}
                teamKey={teamPresenceKey}
                personKey={m.sender.personKey}
                enabled={showTeamSenderPresence}
                size={9}
                ringColor={arkmeTheme.base}
                style={{ pointerEvents: 'none' }}
              />
            </span>
          : interactiveTeamAvatar
        return <li key={entry.renderKey} style={{ listStyle: 'none' }}>
        {startsDay && <div style={{ ...messageLayout.date, textAlign: 'center' }}><ArkmeConversationDate at={m.createdAt} /></div>}
        <TeamConversationMessage conversationSide={current.side} mailContext={teamMailContext} onOpenPerson={openMentionPerson} attachmentNavigationKey={m.key} reactionSelfName={reactionActors.selfName} reactionSelfAvatarRef={reactionActors.selfAvatarRef} resolveReactionActor={reactionActors.resolveActor} accountKey={accountKey} conversationKey={conversation.key} message={m} conversationRef={conversation.ref} located={locatedKey === m.key}
          avatar={teamMessageAvatar} writable={current.channel.enabled && !current.blocked && !isExternalEmailConversation}
          showReceipts={current.side === 'team'} receiptStore={receiptStore} busy={busy || selection.busy || copyLinkBusy || askDsh.busy}
          selecting={selection.ids !== undefined} selected={selection.ids?.has(m.key) ?? false}
          onSelect={() => { setDetailKey(undefined); selection.enter(new Set([m.key])) }} onToggle={() => selection.toggle(m.key)} onDetail={() => openMessageDetail(m)} onSnapshot={() => { setDetailKey(undefined); openSnapshot(m.key) }}
          onCopyLink={()=>{void copyTeamLink([m])}} onForward={()=>openTeamForward([m])}
          onAsk={canAskDshTeamMessage(m)?()=>{void askMessages([m])}:undefined} askBusy={askDsh.busy}
          {...(isExternalEmailConversation ? {} : { onReply: () => chooseReply(m) })} onOpenReply={()=>{void locateReply(m)}}
          onRecall={()=>setRecallTarget(m)}
          onRecallDetail={() => setRecallDetail({ scope: recallScope, target: { conversationRef: conversation.ref, messageRef: m.ref } })}
          onEdit={() => {
            if (capturePreparing) return
            setError('')
            setEditing({ message: m, text: m.content?.text_content ?? '', mentions: m.content?.mentions ?? [] })
            setSelectionRequest({ atEnd: true })
          }}
          onReceipts={anchor => { if (receiptRef.current?.key === m.key) { receiptRef.current = undefined; setReceiptMessage(undefined) } else { receiptAnchor.current = anchor; void readReceipts(m) } }} onError={setError} />
        {taskRows.filter(task => (task.message?.key ?? task.clientUid) === m.key && teamTaskShowsInlineStatus(task)).map(task => <ArkmeSendTaskStatus label={tr('发送状态')} key={task.taskRef} own state={task.state}>
          {tr(task.cancelRequested ? '正在取消…' : task.state === 'failed' ? task.error ?? '发送失败' : task.state === 'retrying' || task.state === 'queued' ? '等待发送' : task.state === 'uploading' ? '正在上传…' : '正在发送…')}
          {(task.state === 'failed' && task.cancelRequested) && <button type="button" data-arkme-feedback="neutral" onClick={() => {void actOnTask(task,'retry')}}>{tr('重试')}</button>}
          {!task.cancelRequested && task.state === 'failed' && <button type="button" data-arkme-feedback="neutral" onClick={() => {void actOnTask(task,'cancel')}}>{tr('取消发送')}</button>}
        </ArkmeSendTaskStatus>)}
      </li>
      })}
      </WindowedTimelineRows>
      </ul>
      </ArkmeAttachmentNavigationProvider>
      </div>
    </div>
    <ArkmeConversationBottomControl showBackToBottom={bottomVisibility.visible || historyWindow.current > 0}
      historical={historyWindow.current > 0} newMessageCount={newMessageCount} onReturnToLatest={returnToLatest} />
    <RegionMarquee viewportRef={scroller} scopeKey={`${accountKey}:${conversation.key}`} enabled={!busy && !selection.busy && !editing && !selection.confirm && !detail}
      getItems={() => [...scroller.current?.querySelectorAll<HTMLElement>('[data-team-selectable]') ?? []].map(element => ({ key: element.dataset.teamSelectable!, element }))}
      onCommit={selection.enter} style={{ border: `1px solid ${arkmeTheme.accent}`, background: arkmeTheme.active }} />
    </div>
    {recallPolicyOpen && current.side === 'team' && current.channel.canManage && <ArkmeRecallPolicyPanel
      key={`${accountKey}:${conversation.key}`} target={{ conversationRef: conversation.ref }} context="team"
      revision={recallPolicyRevision} onClose={() => setRecallPolicyOpen(false)} />}
    {sidebarMiniApp && !isReadOnlyChannel && !current.blocked && <ArkmeMiniAppSidebarPanel
      key={`${accountKey}:${conversation.key}:${sidebarMiniApp.extensionId}`}
      accountKey={accountKey}
      extensionId={sidebarMiniApp.extensionId}
      title={sidebarMiniApp.name}
      conversationContext={{
        kind: 'team_channel',
        conversationRef: current.ref,
        teamSide: current.side,
        titleHint: current.side === 'team' ? (current.visitor?.nickname ?? tr('外部用户')) : current.channel.name,
      }}
      onClose={() => setSidebarMiniApp(undefined)}
      onOpenConversationSource={(target, dismiss) => {
        arkmeUi.selectSource(target)
        if (dismiss) setSidebarMiniApp(undefined)
      }}
    />}
    {recallDetail?.scope === recallScope && !sourceOnly && <ArkmeRecallDetail target={recallDetail.target} onClose={() => setRecallDetail(undefined)} />}
    {recallTarget && <ArkmeConfirmDialog titleId="team-recall-title" title={tr('撤回消息')} description={tr('撤回后，此对话中将无法查看这条消息；你的原始快记会保留。')} confirmLabel={tr('确认撤回')} busyLabel={tr('正在撤回…')} confirmTone="danger" busy={busy} onConfirm={()=>{void recall()}} onClose={()=>{if(!busy)setRecallTarget(undefined)}} />}
    {selection.confirm && <ArkmeConfirmDialog titleId="team-selected-delete-title" title={tr('删除消息')}
      description={tr('仅从你的会话中删除，其他人仍可查看。')}
      confirmLabel={tr('确认删除')} busyLabel={tr('正在保存…')} confirmTone="danger" busy={selection.busy}
      onConfirm={() => { void selection.remove() }} onClose={selection.closeConfirm} />}
    {snapshot && <ArkmeMessageSnapshotDialog item={teamMessagePresentation(snapshot)}
      {...(snapshotState.value ? {detail:snapshotState.value.detail} : {})} loading={snapshotState.loading} {...(snapshotState.error?{loadError:snapshotState.error}:{})} onRetry={snapshotState.retry}
      backgroundSoundEnabled={recordPolicy.backgroundSoundSupported && recordPolicy.backgroundSoundEligibilityReason === 'eligible' && recordPolicy.backgroundSoundCaptureEnabled}
      backgroundSoundMicrophonePermission={recordPolicy.backgroundSoundMicrophonePermission}
      backgroundSoundSupported={recordPolicy.backgroundSoundCapabilityKnown ? recordPolicy.backgroundSoundSupported : true}
      backgroundSoundEligibilityReason={recordPolicy.backgroundSoundEligibilityReason}
      onEnableBackgroundSound={() => { closeSnapshot(); arkmeUi.openDshSettings('general') }}
      onAuthorizeBackgroundSound={() => {
        const openedSession = activeSnapshotSessionRef.current
        const sameOpenedSnapshot = () => {
          const auth = arkmeAuthStore.getSnapshot().auth
          return openedSession !== 0
            && activeSnapshotSessionRef.current === openedSession
            && !ctrl.current.signal.aborted
            && auth?.status === 'authenticated'
            && `${auth.environment}:${String(auth.userId)}` === accountKey
        }
        void requestArkmeBackgroundSoundPermission().then(() => {
          if (sameOpenedSnapshot()) setCaptureNotice(tr('背景音麦克风已授权，后续输入时自动记录'))
        }).catch(() => {
          if (sameOpenedSnapshot() && arkmeMicrophoneCapturePermissionState() === 'prompt') {
            closeSnapshot()
            arkmeUi.openDshSettings('general')
          }
        })
      }} onClose={closeSnapshot} />}
    {detail && <ArkmeConversationDetailDismiss onClose={() => setDetailKey(undefined)} />}
    {detail && (detail.key === forwardDetailKey ? <TeamForwardDetail key={detail.key} message={detail} conversationRef={conversation.ref} conversationKey={conversation.key}
      sourceBadge={<ArkmeDetailConversationBadge name={current.side === 'team' ? current.visitor?.nickname ?? current.channel.name : current.channel.name}
        avatar={current.side === 'team' && current.visitor ? <TeamAvatar identity={current.visitor} size={16} /> : <ArkmeTeamChannelAvatar channel={current.channel} size={16} />}
        onClick={() => setDetailKey(undefined)} />}
      onPrivateChatOpened={source => arkmeUi.selectSource(source)} onClose={() => setDetailKey(undefined)} /> : <TeamMessageDetail key={`${accountKey}:${detail.key}`} accountKey={accountKey} message={detail} conversation={current} mailContext={teamMailContext} onOpenPerson={openMentionPerson} displayIdentity={personName}
      footer={(target, readable) => !isExternalEmailConversation && target.state === 'published' && target.version > 0 && !sourceOnly ? <TeamDetailReplyComposer key={target.key} accountKey={accountKey}
        conversationKey={conversation.key} messageKey={target.key} version={target.version} expectedReplySeq={current.latestTeamReplySeq} disabled={!readable || !current.channel.enabled || current.blocked}
        onAttach={busy || editing || capturePreparing || draft.attempt ? undefined : files => attachToExtension(target, files)}
        onSend={async (text, { uid: clientUid, expectedReplySeq }) => {
          const signal = ctrl.current.signal
          await requirePhoneForSocialAction('发送消息', signal)
          signal.throwIfAborted()
          const active = latest.current?.conversation
          if (!active || active.isExternalEmail || !active.channel.enabled || active.blocked) throw new Error(tr('当前会话不可发送'))
          const task = await callArkme<TeamSendTask>('team.app.send.enqueue', {
            conversationRef: conversation.ref, clientUid, content: teamDraftContent({ text, assets: [] }),
            expectedReplySeq, fileRefs: [],
            reply: { messageRef: target.ref, messageKey: target.key, version: target.version, senderName: target.sender.nickname, text: target.content?.text_content ?? '' },
          }, signal)
          signal.throwIfAborted()
          if (task?.clientUid !== clientUid || !task.taskRef || !Array.isArray(task.files)) throw new Error(tr('发送状态暂时无法确认，请重试'))
          delivery.accept(task)
        }} /> : undefined}
      avatar={visitorActions.avatar(<TeamAvatar identity={detail.sender} size={40} />, detail.side === 'external' ? undefined : detail.sender)}
      onClose={() => setDetailKey(undefined)} onLocate={(target = detail) => { setDetailKey(undefined); if(target.key===detail.key)setLocatedKey(target.key);else void locateMessage(target.ref,target.key) }} />)}

    {receiptMessage && <ArkmeReadReceiptPanel anchor={receiptAnchor.current} label={tr('查看阅读状态')}
      onClose={() => { receiptRef.current = undefined; setReceiptMessage(undefined) }}>
      <TeamReceiptDetails key={receiptMessage.key} message={receiptMessage} state={{ ...receiptState, ...(receiptState.value ? { value: { ...receiptState.value, members: receiptState.value.members.map(personName) } } : {}) }} visitor={current.visitor}
        onRetry={() => { void readReceipts(receiptMessage) }} onMore={() => { void readReceipts(receiptMessage, true) }}
        renderAvatar={identity => <TeamAvatar identity={identity} size={24} />}
        renderVisitorAvatar={identity => <TeamAvatar identity={identity} size={24} />}
        renderPresenceDot={identity => <ArkmeTeamMemberPresenceDot
          account={accountKey}
          teamKey={teamPresenceKey}
          personKey={identity.personKey}
          enabled={current.side === 'team' && !identity.isMe && Boolean(identity.personKey)}
          size={8}
          ringColor={arkmeTheme.base}
        />}
        onOpenMember={identity => {
          receiptRef.current = undefined
          setReceiptMessage(undefined)
          visitorActions.openProfile(identity)
        }}
        onMemberContextMenu={(identity, event) => {
          event.preventDefault()
          event.stopPropagation()
          receiptRef.current = undefined
          setReceiptMessage(undefined)
          visitorActions.openMenu({ x: event.clientX, y: event.clientY }, identity)
        }}
        onOpenVisitor={() => {
          receiptRef.current = undefined
          setReceiptMessage(undefined)
          visitorActions.openProfile()
        }}
        onVisitorContextMenu={event => {
          event.preventDefault()
          event.stopPropagation()
          receiptRef.current = undefined
          setReceiptMessage(undefined)
          visitorActions.openMenu({ x: event.clientX, y: event.clientY })
        }} />
    </ArkmeReadReceiptPanel>}
    {visitorActions.layer}
    {visitorRecords && current.side === 'team' && <TeamVisitorRecords key={`${accountKey}:${conversation.key}:${recordPerson?.personKey ?? "external"}:${recordMode}:${personRecordsRevision}`} mode={recordMode} person={recordPerson ? personName(recordPerson) : undefined} conversation={current}
      accountKey={accountKey} onClose={() => setVisitorRecords(false)} onLocate={locateVisitorRecord} />}



    {!!forwardSuccess?.length && <ArkmeForwardSuccessBanner message={tr('已转发到 {v0} 个对象', { v0: String(forwardSuccess.length) })}
      avatars={forwardSuccess.slice(0, 4).map((target, index) => <ForwardTargetAvatar key={index} target={target} size={30} />)}
      onOpen={() => {
        const target = forwardSuccess[0]!
        setForwardSuccess(undefined)
        openResolvedForwardTarget(target)
      }} />}
    <div className="arkme-conversation-input-slot" style={{ position: 'relative', flex: 'none' }}>
      {conversationComposer()}
    {selection.ids && <ArkmeMessageSelectionBar style={{ position: 'absolute', inset: 0, zIndex: 35 }} count={selection.ids.size} actions={[
      { id: 'copy', label: tr('复制文本'), icon: <ArkmeSelectActionIcon kind="copy" />, disabled: !selection.ready || selection.selected.length !== 1 || selection.busy, reason: selection.selected.length !== 1 ? tr('请选择一条消息复制文本') : undefined, onSelect: () => { void copySelected() } },
      { id: 'link', label: tr('复制链接'), icon: <ArkmeSelectActionIcon kind="link" />, disabled: !selection.ready || selection.busy || copyLinkBusy, onSelect(){void copyTeamLink(selection.selected)} },
      { id: 'forward', label: tr('转发'), icon: <ArkmeSelectActionIcon kind="forward" />, disabled: !selection.ready || selection.busy, onSelect(){openTeamForward(selection.selected)} },
      { id: 'ask-dsh', label: '问 DSH', icon: <AskDshIcon size={22} />, disabled: askDsh.busy || selection.busy || !selection.ready || selection.selected.some(message=>!canAskDshTeamMessage(message)), onSelect:()=>{void askMessages(selection.selected)} },
      { id: 'delete', label: tr('删除'), icon: <Trash size={22} />, disabled: !selection.canDelete || selection.busy || busy, reason: !selection.canDelete ? tr('请选择 1 至 100 条有权删除的消息') : undefined, danger: true, onSelect: selection.requestDelete },
      { id: 'close', label: tr('退出多选'), icon: <ArkmeSelectActionIcon kind="close" size={18} />, disabled: selection.busy, onSelect: selection.exit },
    ]} />}
    </div>
    {draftPreview && !editing && typeof document !== 'undefined' && createPortal(<ArkmeMediaPreview
      selected={draftPreview} blocks={(draft.localFiles ?? []).map(localFileBlock)} onSelect={setDraftPreview}
      onClose={() => setDraftPreview(undefined)} openLocalFile={false} />, document.body)}
  </section>
}

export function TeamChannelSettings({ teamRef, accountKey, onChanged }: { teamRef: string; accountKey: string; onChanged(): void }) {
  useArkmeLocale()
  const [channel, setChannel] = useState<TeamChannel>(), [applications, setApplications] = useState<TeamPage<TeamApplication>>()
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; failed: boolean; sequence: number }>()
  const settingsRef = useRef<HTMLElement>(null), noticeSequence = useRef(0)
  const dismissNotice = useCallback(() => setNotice(undefined), [])
  const [confirm, setConfirm] = useState<{ label: string; run(): Promise<unknown> }>()
  const ctrl = useRef(new AbortController()), generation = useRef(0)
  useEffect(() => () => { ctrl.current.abort() }, [])
  const loaded = useRef({applications}); loaded.current={applications}
  const loadApplications = async (cursor?: string, token = generation.current) => {
    let page = await callArkme<TeamPage<TeamApplication>>('team.app.applications',{teamRef,...(cursor?{cursor}:{})},ctrl.current.signal)
    const previous=loaded.current.applications,items=[...(cursor?previous?.items??[]:[]),...page.items],seen=new Set<string>()
    while(!cursor && items.length<(previous?.items.length??0) && page.hasMore) {
      if(!page.nextCursor || seen.has(page.nextCursor)) throw new Error(tr('消息分页异常，请重试'))
      seen.add(page.nextCursor)
      if(ctrl.current.signal.aborted || token!==generation.current)return
      page=await callArkme<TeamPage<TeamApplication>>('team.app.applications',{teamRef,cursor:page.nextCursor},ctrl.current.signal);items.push(...page.items)
    }
    if(!ctrl.current.signal.aborted && token===generation.current) setApplications({...page,items})
  }
  const refresh = async () => {
    const token = ++generation.current
    try {
      const data = await callArkme<TeamChannel>('team.app.channel', {teamRef}, ctrl.current.signal)
      if (ctrl.current.signal.aborted || token !== generation.current) return
      setChannel(data)
      if (ctrl.current.signal.aborted || token !== generation.current) return
      if(data.canManage) await loadApplications(undefined,token)
      else setApplications(undefined)
      if (!ctrl.current.signal.aborted && token===generation.current) setError('')
    } catch (e) { if (!ctrl.current.signal.aborted && token===generation.current) {setError(errorText(e)); if(isTeamAccessDenied(e)){setChannel(undefined);setApplications(undefined)}} }
  }
  useEffect(() => { void refresh(); return subscribeTeamMessageChanges((account, receiptOnly) => { if (account === accountKey && !receiptOnly) void refresh() }) }, [teamRef, accountKey])
  const mutate = async (run: () => Promise<unknown>) => { setBusy(true); try { await run(); if (ctrl.current.signal.aborted) return; setConfirm(undefined); await refresh(); onChanged() } catch (e) { if (!ctrl.current.signal.aborted) setError(errorText(e)) } finally { if (!ctrl.current.signal.aborted) setBusy(false) } }
  const configure = (enabled: boolean, rotate = false) => callArkme('team.app.channel.configure', { teamRef, revision: channel?.revision ?? 0, enabled, rotate }, ctrl.current.signal)
  const copyLink = async () => {
    if (!channel?.link) return
    try { await navigator.clipboard.writeText(channel.link); if (!ctrl.current.signal.aborted) setNotice({text: tr('链接已复制'), failed: false, sequence: ++noticeSequence.current}) }
    catch { if (!ctrl.current.signal.aborted) setNotice({text: tr('复制失败，请手动复制链接'), failed: true, sequence: ++noticeSequence.current}) }
  }
  const pendingCount = applications?.items.filter(a => a.state === 'pending').length ?? 0
  return <section ref={settingsRef} className="team-settings" aria-label={tr('接收外部消息')}>
    {error && <div role="alert" className="team-error">{error}<button type="button" disabled={busy} onClick={() => { void refresh() }}>{tr('重试')}</button></div>}
    {!channel && !error && <p role="status">{tr('正在加载…')}</p>}
    {channel && <div className="team-channel-card">
      <div className="team-channel-state">
        <span className="team-channel-icon" aria-hidden><LinkSimple size={22} /></span>
        <div><h2>{tr('接收外部消息')}</h2></div>
        {(channel.canPause ?? channel.canManage) && <button type="button" role="switch" className="team-channel-switch" aria-checked={channel.enabled}
          aria-label={tr('接收外部消息')} disabled={busy}
          onClick={() => {
            if (!channel.publicRef) setConfirm({ label: tr('建立通道后，现有成员均可查看全部团队对话。请核对团队成员名单；此后新成员须经所有者审批。确认建立？'), run: () => configure(true) })
            else void mutate(() => configure(!channel.enabled))
          }}><span /></button>}
      </div>
      {channel.publicRef && <div className="team-channel-sharing">
        <div className="team-channel-link-row">
          <input aria-label={tr('团队消息分享链接')} readOnly value={channel.link} onFocus={e => e.currentTarget.select()} />
          <button type="button" className="arkme-team-action" onClick={() => { void copyLink() }}><Copy size={16} />{tr('复制链接')}</button>
          {channel.canManage && <ArkmeComposerToolButton className="team-link-reset" aria-label={tr('重置链接')} title={tr('重置链接')} disabled={busy}
            onClick={() => { setConfirm({ label: tr('重置后旧链接失效，已存在的会话继续保留。确认重置？'), run: () => configure(channel.enabled, true) }) }}><ArrowClockwise size={18} aria-hidden /></ArkmeComposerToolButton>}
        </div>
        <p className="team-channel-link-help">{tr('外部用户可通过链接发消息')}</p>
      </div>}

    </div>}
    {channel?.canManage && pendingCount > 0 &&
      <details className="team-setting-disclosure" open={pendingCount > 0}>
        <summary><span>{tr('加入申请')}</span><small>{pendingCount > 0 ? tr('{v0} 条待处理', { v0: pendingCount }) : tr('没有待处理申请')}</small></summary>
        <div className="team-setting-disclosure-body">
          {applications?.items.map(a => <div className="team-member-row" key={a.ref}>
            <span><strong>{a.name}</strong><small>{formatArkmeDateTime(a.requestedAt)}</small></span>
            {a.state === 'pending' && <div className="team-application-actions"><button disabled={busy} onClick={() => { void mutate(() => callArkme('team.app.application.decide', { applicationRef: a.ref, approve: false }, ctrl.current.signal)) }}>{tr('拒绝')}</button>
              <button className="arkme-team-action" disabled={busy} onClick={() => { setConfirm({ label: tr('同意 {name} 加入后，对方可查看全部团队对话历史并代表团队回复。确认同意？', { name: a.name }), run: () => callArkme('team.app.application.decide', { applicationRef: a.ref, approve: true }, ctrl.current.signal) }) }}>{tr('同意')}</button></div>}
          </div>)}
          {applications?.hasMore && <button disabled={busy} onClick={() => { void loadApplications(applications.nextCursor, ++generation.current).catch(e => { setError(errorText(e)) }) }}>{tr('更多申请')}</button>}
        </div>
      </details>}
    {notice && <Toast key={notice.sequence} text={notice.text} anchor={settingsRef.current} icon={notice.failed ? <IconWarningOutlineMedium /> : <IconCheckOutlineMedium />} onDone={dismissNotice} />}
    {confirm && <div className="team-confirm" role="alert"><p>{confirm.label}</p><button disabled={busy} onClick={() => { setConfirm(undefined) }}>{tr('取消')}</button><button className="arkme-team-action" disabled={busy} onClick={() => { void mutate(confirm.run) }}>{tr('确认')}</button></div>}
  </section>
}
