// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md
import { Fragment, memo, useSyncExternalStore, type CSSProperties, type MouseEvent, type MutableRefObject, type RefObject } from 'react'
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle'
import type {
  ArkmeConversationMemberItem,
  ArkmeGroupAiPolishNotice,
  ArkmeInterwovenMention,
  ArkmeLongArticleDetail,
  ArkmeMemberEvent,
  ArkmeSourceItem,
  ArkmeTimelineItem,
  ArkmeTimelineMentionTarget,
  ArkmeUserProfile,
  ArkmeWorldFeedItem,
} from '../types.js'
import type { ArkmeFileSendTask } from '../file-transfer-contract.js'
import type { ArkmeTimelineMemberJoinEvent, RecalledTimelineMessage } from '../unified-chat-timeline.js'
import type { RecallPolicyEvent, RecallSnapshotTarget } from '../conversation-recall.js'
import type { ReactionActor } from '../reaction-contract.js'
import { isArkmeSelfWorkspaceSource } from './source-list.js'
import { canPublishSelfNote } from '../world-publish-source.js'
import type { ConversationWindowBootstrap } from './conversation-window-bootstrap.js'
import { ArkmeBetaCommunityWelcome } from './ArkmeBetaCommunityWelcome.js'
import type { ArkmeBotAvatarIdentity } from './ArkmeBotAvatarActions.js'
import { ArkmeConversationDate } from './ArkmeConversationDate.js'
import { ArkmeConversationMessageBubble } from './ArkmeConversationMessageBubble.js'
import { ArkmeExtensionParentPreview } from './ArkmeExtensionParentPreview.js'
import { ArkmeMessageAuditStatus, ArkmeMessageReadReceiptLine } from './ArkmeMessageReadReceipt.js'
import { resolveConversationSendingTiming } from './sending-spinner-delay.js'
import { ArkmeGroupMemberPresenceDot } from './ArkmePresenceDot.js'
import { ArkmeReactionPreview, ArkmeReactionSelections } from './ArkmeReactionPreview.js'
import { ArkmeRecallPolicyCard, ArkmeRecalledMessage, recallPolicyUpdatedText } from './ArkmeConversationRecall.js'
import { ArkmeMessageContent } from './ArkmeRichContent.js'
import { ArkmeTagClickContext } from './ArkmeRichText.js'
import type { ArkmeRichComposerHandle } from './ArkmeRichComposerInput.js'
import { ArkmeSendTaskStatus } from './ArkmeSendTaskStatus.js'
import { ArkmeTimelinePublicNote } from './ArkmeTimelinePublicNote.js'
import { MessageAvatar } from './MessageAvatar.js'
import { MessageQuoteThreadTimestamp, MessageWorldPublicationBadge } from './MessageQuoteThreads.js'
import { RecordThoughtMessageFooter } from './RecordThoughts.js'
import { TeamRepresentationBadge } from './TeamRepresentationBadge.js'
import { arkmeCallRecordBubbleStyle } from './ArkmeCallRecordContent.js'
import { welcomeDraft } from './beta-community-welcome.js'
import { arkmeComposerDraftStore } from './composer-draft-store.js'
import {
  conversationMessageDefaultUnread,
  conversationMessageRenderKey,
  conversationMessageSendFailure,
} from './conversation-message-merge.js'
import { arkmeConversationMessageLayout, dayKey } from './conversation-message-presentation.js'
import {
  aiPolishStatus,
  ArkmeMemberJoinNotice,
  ArkmeMemberLeaveNotice,
  arkmeMessageSelectionAnchor,
  arkmeShouldToggleMessageSelectFromRowClick,
  ArkmeTimelineAgentSourceBadge,
  arkmeTimelineAvatarRef,
  ArkmeTimelineMessageHeader,
  arkmeTimelineMessageName,
  arkmeTimelineOccurrenceKey,
  arkmeTimelineSelfTopicPresentation,
  ArkmeTimelineSelfTopicBadge,
  arkmeTimelineSenderName,
  isSameDayConversationNotice,
} from './conversation-row-helpers.js'
import type { ConversationRowOverlayStore, ConversationRowReactionMenuRequest } from './conversation-row-overlay-store.js'
import { isIncomingForRead } from './conversation-unread.js'
import { DetailExtensionSendStatus, type useDetailExtensionSends } from './detail-extension-send.js'
import { fileTaskShowsInlineStatus, matchesFileSendTask } from './file-send-tasks.js'
import { tr } from './locale.js'
import { ArkmeInterwovenMentionCard } from './interwoven-moments.js'
import { messageMemberTarget, type MemberActionTarget } from './member-interaction.js'
import { ArkmeMessageSelectionControl, messageSelectionStyles } from './message-selection-presentation.js'
import { OfflineContextConnected, offlineRelinkOptions } from './offline-context/OfflineContextConnected.js'
import { OfflineContextMessageLink } from './offline-context/OfflineContextMessageLink.js'
import type { RecordReeditPresentationView } from './record-reedit-background.js'
import { arkmePersonalAvatarRef, arkmeSelfRoleAvatarFallback, arkmeSelfRoleForPresentation } from './self-role-presentation.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { presentTimelineBotSender, type useTimelineBotPresentations } from './timeline-bot-presentations.js'
import { arkmeUi } from './ui-controller.js'

export type ArkmeConversationDisplayRow =
  | { kind: 'community-welcome'; id: string; occurredAtMillis: number; title: string }
  | { kind: 'message'; id: string; renderKey?: string; occurredAtMillis: number; item: ArkmeTimelineItem; readSequence?: number | undefined }
  | { kind: 'moment'; id: string; occurredAtMillis: number; item: ArkmeInterwovenMention }
  | { kind: 'member-event'; id: string; occurredAtMillis: number; item: ArkmeMemberEvent; systemRef?: string | undefined }
  | {
    kind: 'notice'
    id: string
    occurredAtMillis: number
    item: ArkmeGroupAiPolishNotice
    systemRef?: string | undefined
    recallPending?: true
    retryContent?: true | undefined
    recallSender?: Pick<ArkmeTimelineItem, 'senderName' | 'memberRef' | 'isMe'>
    recall?: RecalledTimelineMessage
    recallPolicy?: RecallPolicyEvent
  }
  | { kind: 'member-join'; id: string; occurredAtMillis: number; item: ArkmeTimelineMemberJoinEvent; systemRef?: string | undefined }
  | { kind: 'member-event-gap'; id: string; occurredAtMillis: number; gapId: string }
  | { kind: 'world-public'; id: string; occurredAtMillis: number; recordRef: string; authorName: string; isOwn?: boolean; memberRef?: string }
  | { kind: 'offline-context'; id: string; occurredAtMillis: number; entryRef: string; revision: string; title: string; summary: string }

export function collectTimelineGroupPresenceRefs(options: {
  enabled: boolean
  displayRows: ReadonlyArray<ArkmeConversationDisplayRow>
  selfMemberRef?: string | undefined
  conversationMemberByRef?: ReadonlyMap<string, Pick<ArkmeConversationMemberItem, 'isSelf'>> | undefined
  mountedRanges?: ReadonlyArray<{ start: number; end: number }> | undefined
}): string[] {
  if (!options.enabled || options.displayRows.length === 0) return []
  const refs: string[] = []
  const seen = new Set<string>()
  const isSelfMemberRef = (memberRef: string): boolean =>
    memberRef === options.selfMemberRef || options.conversationMemberByRef?.get(memberRef)?.isSelf === true
  const collectRow = (row: ArkmeConversationDisplayRow | undefined) => {
    if (!row) return
    if (row.kind === 'message') {
      const item = row.item
      if (item.isMe || item.senderKind === 'bot' || item.representation !== undefined || !item.memberRef) return
      if (isSelfMemberRef(item.memberRef) || seen.has(item.memberRef)) return
      seen.add(item.memberRef)
      refs.push(item.memberRef)
    } else if (row.kind === 'notice' && row.recall && !row.recall.own) {
      const memberRef = row.recallSender?.memberRef
      if (!memberRef || isSelfMemberRef(memberRef) || seen.has(memberRef)) return
      seen.add(memberRef)
      refs.push(memberRef)
    } else if (row.kind === 'world-public' && row.isOwn !== true) {
      const memberRef = row.memberRef
      if (!memberRef || isSelfMemberRef(memberRef) || seen.has(memberRef)) return
      seen.add(memberRef)
      refs.push(memberRef)
    }
  }
  // Prioritize genuinely visible viewport chunks first (before forced tail chunk & history)
  // so scrolling past >300 senders still fetches visible avatars without truncation.
  if (options.mountedRanges && options.mountedRanges.length > 0) {
    for (const range of options.mountedRanges) {
      const start = Math.max(0, Math.min(options.displayRows.length, range.start))
      const end = Math.max(start, Math.min(options.displayRows.length, range.end))
      for (let i = end - 1; i >= start; i -= 1) collectRow(options.displayRows[i])
    }
  }
  for (let i = options.displayRows.length - 1; i >= 0; i -= 1) collectRow(options.displayRows[i])
  return refs
}

export interface ConversationRowActions {
  activateSelfSource: (source: ArkmeSourceItem) => void
  openChatMessage: (item: ArkmeTimelineItem) => void
  openMemberEventProfile: (event: ArkmeMemberEvent) => void
  openMemberHover: (member: MemberActionTarget, anchor: HTMLElement, preferredSide?: 'left') => void
  openMemberMenu: (member: MemberActionTarget, anchorRect: DOMRect) => void
  openMemberProfile: (member: MemberActionTarget) => void
  openBotHover: (identity: ArkmeBotAvatarIdentity, anchor: HTMLElement, preferredSide?: 'left') => void
  openBotMenu: (identity: ArkmeBotAvatarIdentity, anchorRect: DOMRect) => void
  openBotProfile: (identity: ArkmeBotAvatarIdentity) => void
  openMentionMemberProfile: (mentionText: string, mentionTarget?: ArkmeTimelineMentionTarget) => void
  openMessageCopyLinkDetail: (sid: string) => void
  openMessageMenu: (item: ArkmeTimelineItem, event: MouseEvent<HTMLElement>, anchor: HTMLElement) => void
  openFileRecoveryMenu: (item: ArkmeTimelineItem, task: ArkmeFileSendTask, anchor: HTMLElement) => void
  openMomentDetail: (moment: ArkmeInterwovenMention) => void
  openNoteDetail: (item: ArkmeTimelineItem, videoUrl?: string) => void
  openWorldDetail: (item: ArkmeWorldFeedItem, timelineRecordRef: string) => void
  openRecordReedit: (item: ArkmeTimelineItem) => Promise<void>
  reconcileUncertainSend: (item: ArkmeTimelineItem) => Promise<void>
  recoverUncertainSend: (item: ArkmeTimelineItem) => void
  retryAiPolish: (item: ArkmeTimelineItem) => Promise<void>
  retryMessageMedia: (attempt: number) => void
  toggleSelectedMessage: (item: ArkmeTimelineItem) => void
  updateComposerText: (text: string) => void
  openTimelineExtensionParent: (parent: NonNullable<ArkmeTimelineItem['extensionParent']>, child: ArkmeTimelineItem) => void
  refreshReedits: (force?: boolean) => Promise<void>
  openForwardTargetPicker: (items?: ArkmeTimelineItem[]) => void
  refreshTimelineAfterOfflineContext: () => void
  retryTimelineNotice: () => void
  openRecallDetail: (target: RecallSnapshotTarget) => void
  openTagSpace?: (item: ArkmeTimelineItem, tagText: string) => void
  openMemberRemovalFromWarning?: (memberRef: string, displayName: string) => void
  setReactionMenuRequest: (request: ConversationRowReactionMenuRequest | undefined) => void
  onLongArticleUpdated: (detail: ArkmeLongArticleDetail) => void
  setError: (message: string) => void
}

export interface ConversationMessageRowProps {
  row: ArkmeConversationDisplayRow
  previous: ArkmeConversationDisplayRow | undefined
  next: ArkmeConversationDisplayRow | undefined
  source: ArkmeSourceItem
  sourceIsChat: boolean
  selfSources: readonly ArkmeSourceItem[]
  selfProfile: ArkmeUserProfile | undefined
  conversationBootstrap: ConversationWindowBootstrap | undefined
  selfConversationMember: ArkmeConversationMemberItem | undefined
  conversationMemberByRef: ReadonlyMap<string, ArkmeConversationMemberItem>
  resolveReactionActor: (actor: ReactionActor) => ReactionActor | undefined
  activeSelectMode: { sourceKey: string; selectedIds: Set<string> } | undefined
  archiveReadOnly: boolean
  authenticatedAccountKey: string | undefined
  composerDraftKey: string | undefined
  composerFilesDisabled: boolean
  directAdmissionBlocked: boolean
  timelineReediting: boolean
  conversationKey: string
  conversationOverlayKey: string
  timelineFileTasksByItem: ReadonlyMap<string, ArkmeFileSendTask[]>
  sendPlaceholders: ReadonlyMap<string, 'admission' | 'attachment-recovery' | 'confirmed'>
  mentionOpensMemberProfile: (mentionText: string, mentionTarget?: ArkmeTimelineMentionTarget) => boolean
  messageActionBusy: string | undefined
  reeditItems: ReadonlySet<ArkmeTimelineItem>
  timelineReeditJobs: readonly RecordReeditPresentationView[]
  shareWebsite: string
  showMessageAvatars: boolean
  extensionSendTasks: ReturnType<typeof useDetailExtensionSends>
  timelineBotPresentations: ReturnType<typeof useTimelineBotPresentations>
  offlineMessageLinks: ReadonlyMap<string, { id: string; startAtMillis: number }>
  personalExtensionParents: ReadonlyMap<string, NonNullable<ArkmeTimelineItem['extensionParent']>>
  displayItemsRef: RefObject<ArkmeTimelineItem[]>
  textareaRef: RefObject<ArkmeRichComposerHandle>
  welcomeSuggestionRef: MutableRefObject<{ key: string; text: string } | undefined>
  timelineActions: MutableRefObject<ConversationRowActions>
  overlayStore: ConversationRowOverlayStore
  locale?: string
  timeZone?: string
}

const styles: Record<string, CSSProperties> = {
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
  forwardBubble: arkmeConversationMessageLayout.forwardBubble,
  sharedRecordingBubble: {
    width: '100%', maxWidth: '100%', minWidth: 0, padding: '18px 21px',
    borderRadius: 12, background: arkmeTheme.base, borderColor: arkmeTheme.border,
    boxShadow: 'none', '--arkme-bubble-fade': arkmeTheme.base,
  } as CSSProperties,
  polishMeta: { minHeight: 14, marginBottom: 2, color: arkmeTheme.secondary, fontSize: 10, lineHeight: '14px', display: 'flex', gap: 8, alignItems: 'center' },
  fileTaskAction: { display: 'inline-flex', alignItems: 'center', gap: 4, border: 0, padding: '2px 0', borderRadius: 4, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' },
  retry: { border: 0, padding: 0, background: 'transparent', color: arkmeTheme.danger, cursor: 'pointer', fontSize: 11 },
  linkButton: { border: 0, padding: 0, marginLeft: 6, background: 'transparent', color: arkmeTheme.info, cursor: 'pointer', font: 'inherit' },
}

export const WorldPublicTimelineRow = memo(function WorldPublicTimelineRow({
  row,
  startsDay,
  source,
  selfProfile,
  selfConversationMember,
  conversationMemberByRef,
  activeSelectMode,
  showMessageAvatars,
  authenticatedAccountKey,
  timelineActions,
  overlayStore,
  locale: _locale,
  timeZone: _timeZone,
}: {
  row: Extract<ArkmeConversationDisplayRow, { kind: 'world-public' }>
  startsDay: boolean
  source: ArkmeSourceItem
  selfProfile: ArkmeUserProfile | undefined
  selfConversationMember: ArkmeConversationMemberItem | undefined
  conversationMemberByRef: ReadonlyMap<string, ArkmeConversationMemberItem>
  activeSelectMode?: { sourceKey: string; selectedIds: Set<string> } | undefined
  showMessageAvatars: boolean
  authenticatedAccountKey: string | undefined
  timelineActions: MutableRefObject<ConversationRowActions>
  overlayStore: ConversationRowOverlayStore
  locale?: string | undefined
  timeZone?: string | undefined
}) {
  const selected = useSyncExternalStore(
    overlayStore.subscribe,
    () => overlayStore.getSnapshot().worldDetailTimelineRecordRef === row.recordRef,
    () => false,
  )
  const worldMember = row.memberRef !== undefined
    ? conversationMemberByRef.get(row.memberRef)
    : row.isOwn === true ? selfConversationMember : undefined
  const worldAvatarRef = row.isOwn === true
    ? selfProfile?.avatarRef
    : worldMember?.avatarRef || (source.kind === 'private_chat' ? source.avatarRef : undefined)
  const useUnifiedChatAvatar = source.kind === 'group_chat' || source.kind === 'private_chat'
  return <Fragment>
    {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
    <li data-arkme-conversation-row={row.id} style={{ listStyle: 'none' }}>
      <ArkmeTimelinePublicNote
        recordRef={row.recordRef}
        authorName={row.authorName}
        occurredAtMillis={row.occurredAtMillis}
        isGroup={source.kind === 'group_chat'}
        isOwn={row.isOwn === true}
        {...(worldMember?.displayName ? { memberName: worldMember.displayName } : {})}
        {...(worldAvatarRef === undefined ? {} : { avatarRef: worldAvatarRef })}
        showAvatar={showMessageAvatars}
        accountKey={authenticatedAccountKey ?? ''}
        selected={selected}
        {...(useUnifiedChatAvatar ? {
          renderAvatar: (defaultAvatarNode, { effectiveIsOwn, resolvedAuthorName }) => {
            const memberTarget = messageMemberTarget({
              senderKind: 'human',
              ...(row.memberRef === undefined ? {} : { memberRef: row.memberRef }),
              senderName: resolvedAuthorName,
              isMe: effectiveIsOwn,
              ...(worldAvatarRef === undefined ? {} : { avatarRef: worldAvatarRef }),
            }, worldMember)
            const interactive = activeSelectMode === undefined
              && memberTarget !== undefined
              && (source.kind === 'group_chat' || (source.kind === 'private_chat' && !effectiveIsOwn && memberTarget.isSelf !== true))
            if (memberTarget === undefined) {
              if (source.kind === 'private_chat' && !effectiveIsOwn && source.peerUserId !== undefined && source.peerUserId > 0) {
                return (
                  <div style={arkmeConversationMessageLayout.messageAvatar}>
                    <button
                      type="button"
                      aria-label={tr('进入 {v0} 的世界', { v0: resolvedAuthorName })}
                      title={tr('进入 {v0} 的世界', { v0: resolvedAuthorName })}
                      onClick={event => {
                        event.stopPropagation()
                        if (activeSelectMode !== undefined) return
                        arkmeUi.showUserWorld({
                          userId: source.peerUserId!,
                          displayName: source.displayName || resolvedAuthorName || tr('即我用户'),
                          ...(source.avatarRef ? { avatarRef: source.avatarRef } : {}),
                        })
                      }}
                      style={{ padding: 0, border: 0, background: 'transparent', borderRadius: 999, cursor: activeSelectMode === undefined ? 'pointer' : 'default', display: 'inline-flex' }}
                    >
                      {defaultAvatarNode}
                    </button>
                  </div>
                )
              }
              return (
                <div style={arkmeConversationMessageLayout.messageAvatar}>
                  {defaultAvatarNode}
                </div>
              )
            }
            const avatarNode = (
              <MessageAvatar
                senderKind="human"
                customAvatar={defaultAvatarNode}
                label={resolvedAuthorName}
                member={memberTarget}
                profileEnabled={interactive}
                hoverEnabled={interactive}
                onOpen={(...args) => timelineActions.current.openMemberProfile(...args)}
                onContextMenu={(...args) => {
                  if (activeSelectMode !== undefined) return
                  timelineActions.current.openMemberMenu(...args)
                }}
                onHover={(...args) => timelineActions.current.openMemberHover(...args)}
              />
            )
            const showGroupWorldPresence = source.kind === 'group_chat'
              && source.accessKind !== 'team_delegation'
              && !effectiveIsOwn
              && !memberTarget.isSelf
            return showGroupWorldPresence
              ? (
                <span style={{ position: 'relative', display: 'inline-flex', alignSelf: 'flex-start', flex: 'none' }}>
                  {avatarNode}
                  <ArkmeGroupMemberPresenceDot
                    account={authenticatedAccountKey}
                    source={source}
                    memberRef={memberTarget.memberRef}
                    size={9}
                    ringColor={arkmeTheme.base}
                    style={{ pointerEvents: 'none' }}
                  />
                </span>
              )
              : avatarNode
          },
        } : {})}
        onOpenDetail={(item, timelineRef) => {
          if (activeSelectMode !== undefined) return
          timelineActions.current.openWorldDetail(item, timelineRef)
        }}
      />
    </li>
  </Fragment>
})

const MomentTimelineRow = memo(function MomentTimelineRow({
  row,
  startsDay,
  timelineActions,
  overlayStore,
  locale: _locale,
  timeZone: _timeZone,
}: {
  row: Extract<ArkmeConversationDisplayRow, { kind: 'moment' }>
  startsDay: boolean
  timelineActions: MutableRefObject<ConversationRowActions>
  overlayStore: ConversationRowOverlayStore
  locale?: string | undefined
  timeZone?: string | undefined
}) {
  const highlighted = useSyncExternalStore(
    overlayStore.subscribe,
    () => overlayStore.getSnapshot().highlightedTargetUid === row.id,
    () => false,
  )
  return <Fragment>
    {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
    <ArkmeInterwovenMentionCard
      moment={row.item}
      rowId={row.id}
      onOpen={(...args) => timelineActions.current.openMomentDetail(...args)}
      highlighted={highlighted}
    />
  </Fragment>
})

const MessageItemTimelineRow = memo(function MessageItemTimelineRow(props: ConversationMessageRowProps & {
  row: Extract<ArkmeConversationDisplayRow, { kind: 'message' }>
  startsDay: boolean
}) {
  const {
    row, next, startsDay, source, sourceIsChat, selfSources, selfProfile, conversationBootstrap,
    selfConversationMember, conversationMemberByRef, resolveReactionActor, activeSelectMode,
    archiveReadOnly, authenticatedAccountKey, directAdmissionBlocked, timelineReediting,
    conversationKey, conversationOverlayKey, timelineFileTasksByItem, sendPlaceholders,
    mentionOpensMemberProfile, messageActionBusy, reeditItems, timelineReeditJobs, shareWebsite,
    showMessageAvatars, extensionSendTasks, timelineBotPresentations, offlineMessageLinks,
    personalExtensionParents, timelineActions, overlayStore,
  } = props

  const item = presentTimelineBotSender(personalExtensionParents.has(row.item.itemUid)
    ? { ...row.item, extensionParent: personalExtensionParents.get(row.item.itemUid)! } : row.item, timelineBotPresentations)
  const occurrenceKey = arkmeTimelineOccurrenceKey(item)
  const rawMessageFileTasks = timelineFileTasksByItem.get(item.itemUid)?.filter(task => matchesFileSendTask(item, task)) ?? []

  // Row-scoped primitive subscriptions: toggling highlights, reaction menus, retries, or
  // uncertain-send reconciliation on one row leaves all sibling rows untouched.
  const highlightSig = useSyncExternalStore(
    overlayStore.subscribe,
    () => {
      const snap = overlayStore.getSnapshot()
      const matchedTarget = snap.highlightedTargetUid === row.id
      const matchedReedit = snap.recordReeditHighlightUid === item.itemUid
      if (!matchedTarget && !matchedReedit) return ''
      return `${String(snap.highlightBackdropKey)}:${matchedTarget && snap.transientReactionHighlight ? '1' : '0'}`
    },
    () => '',
  )
  const reactionMenuSig = useSyncExternalStore(
    overlayStore.subscribe,
    () => {
      if (!authenticatedAccountKey) return 0
      const req = overlayStore.getSnapshot().reactionMenuRequest
      if (req === undefined || req.scope !== authenticatedAccountKey || req.occurrenceKey !== occurrenceKey) return 0
      return req.toggle === true ? 2 : 1
    },
    () => 0,
  )
  const retryingTaskSig = useSyncExternalStore(
    overlayStore.subscribe,
    () => {
      if (rawMessageFileTasks.length === 0) return ''
      const retrying = overlayStore.getSnapshot().retryingFileTasks
      if (retrying.size === 0) return ''
      let mask = ''
      for (const task of rawMessageFileTasks) {
        if (retrying.has(task.taskRef)) mask += `${task.taskRef}\0`
      }
      return mask
    },
    () => '',
  )
  const uncertainSig = useSyncExternalStore(
    overlayStore.subscribe,
    () => {
      const snap = overlayStore.getSnapshot()
      const reconciling = snap.reconcilingUncertainUids.has(item.itemUid)
      const recoverable = snap.uncertainSendSnapshotUids.has(item.itemUid)
      return (reconciling ? 2 : 0) | (recoverable ? 1 : 0)
    },
    () => 0,
  )

  const isHighlighted = highlightSig !== ''
  const [highlightBackdropKeyText, transientHighlightFlag] = isHighlighted ? highlightSig.split(':') : ['', '0']
  const transientReactionHighlight = transientHighlightFlag === '1'
  const reactionMenuOpen = reactionMenuSig > 0
  const reactionMenuToggle = reactionMenuSig === 2
  const isRetryingTask = (taskRef: string) => retryingTaskSig !== '' && retryingTaskSig.includes(`${taskRef}\0`)
  const hasUncertainReconciling = (uncertainSig & 2) !== 0
  const hasUncertainSnapshot = (uncertainSig & 1) !== 0

  const selfTopicPresentation = arkmeTimelineSelfTopicPresentation(item, source, selfSources)
  const selfWorkspace = isArkmeSelfWorkspaceSource(source)
  // A self-role is only a presentation identity. Keep item.isMe as
  // the real author/permission fact, and choose the left lane here.
  const role = arkmeSelfRoleForPresentation(item, source.kind)
  const presentationIsMe = item.isMe && role === undefined
  const roleFallback = role === undefined ? undefined : arkmeSelfRoleAvatarFallback(role)
  const avatarProfile = selfProfile ?? (conversationBootstrap && conversationBootstrap.accountKey === authenticatedAccountKey
    && conversationBootstrap.content?.selfAvatarRef ? { avatarRef: conversationBootstrap.content.selfAvatarRef } : undefined)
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
  const selectedForAction = activeSelectMode?.selectedIds.has(occurrenceKey) === true
  const isForwardMessageCard = item.forwardRecords !== undefined
  const isSharedRecordingCard = item.sharedRecording !== undefined
  const isStructuredMessageCard = isForwardMessageCard || isSharedRecordingCard
  const isExtensionMessage = !isSharedRecordingCard && item.extensionParent !== undefined
  const personalMessageAvatar = showMessageAvatars && !isSharedRecordingCard
    ? <MessageAvatar senderKind={item.senderKind} label={arkmeTimelineSenderName(item, selfProfile)}
      {...(avatarRef === undefined ? {} : { avatarRef })}
      {...(roleFallback === undefined ? {} : { fallback: roleFallback, label: `${role?.name ?? ''}的角色头像` })}
      {...(messageMember === undefined ? {} : { member: messageMember })}
      {...(source.kind !== 'group_chat' || item.senderKind !== 'bot' ? {} : {
        bot: {
          itemUid: item.itemUid, name: item.senderName,
          ...(item.senderBotDirectoryKey === undefined ? {} : { directoryKey: item.senderBotDirectoryKey }),
          ...(avatarRef === undefined ? {} : { avatarRef }),
        },
      })}
      profileEnabled={source.kind === 'group_chat' || (source.kind === 'private_chat' && messageMember?.isSelf === false)}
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
  const messageBottomGap = !next || isSameDayConversationNotice(next, item.sendAtMillis) ? 0 : isSharedRecordingCard ? 42 : 18

  return <Fragment>
    {startsDay && <li style={styles.date}><ArkmeConversationDate at={item.sendAtMillis} /></li>}
    <li data-arkme-width-anchor={row.id} data-arkme-width-preview={(item.conversationPreview || item.textContent || item.title).slice(0, 320)}
      data-arkme-width-avatar={avatarRef}
      data-arkme-width-sender={role?.name ?? arkmeTimelineSenderName(item, selfProfile)}
      data-arkme-width-sender-kind={item.senderKind ?? 'human'}
      data-arkme-selection-key={occurrenceKey} data-arkme-conversation-row={row.id} data-arkme-message-item-uid={item.itemUid}
      data-arkme-message-version={item.recordVersion ?? 0} data-arkme-message-sequence={item.sequence}
      data-arkme-read-sequence={isIncomingForRead(row.item) && 'readSequence' in row ? row.readSequence : undefined}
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
        key={`highlight:${highlightBackdropKeyText}`}
        aria-hidden="true"
        data-arkme-highlight-backdrop="true"
        style={{ ...styles.rowSearchTargetBackdrop, bottom: (activeSelectMode === undefined ? messageBottomGap : 0) - 6, ...(transientReactionHighlight ? { animation: 'arkme-reaction-highlight 2s ease-out both' } : {}) }}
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
            const reactionTarget = { resolveActor: resolveReactionActor, sourceKey: source.sourceKey, itemUid: item.itemUid, id: `${conversationKey}:${occurrenceKey}`, sourceRef: source.sourceRef, messageActionRef: item.messageActionRef ?? '', source: source.displayName, sourceKind: source.kind, text: item.textContent ?? '' }
            const canReact = !!item.messageActionRef
            const openMessageDetail = () => timelineActions.current.openNoteDetail(item)
            const sendPlaceholder = item.isMe && !item.timelineEventId ? sendPlaceholders.get(item.itemUid) : undefined
            const openMessageBubble = selfWorkspace ? openMessageDetail : () => timelineActions.current.openChatMessage(item)
            const messageTimestamp = item.offlineContextMessageRef && offlineMessageLinks.has(item.offlineContextMessageRef)
              ? <div className="arkme-offline-message-footer"><OfflineContextMessageLink onOpen={() => {
                const entry = offlineMessageLinks.get(item.offlineContextMessageRef!)!
                arkmeUi.showConversationTarget(source, entry.id, entry.startAtMillis, undefined, undefined, false, false, entry.id)
              }} /><MessageQuoteThreadTimestamp item={item} /></div>
              : <MessageQuoteThreadTimestamp item={item} />
            const messageBubble = <ArkmeConversationMessageBubble
              direction={role === undefined ? item.isMe ? 'self' : 'other' : 'self-role'}
              role={sendPlaceholder ? undefined : 'button'}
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
                event.preventDefault()
                openMessageBubble()
              }}
              onContextMenu={event => { if (sendPlaceholder !== 'confirmed') timelineActions.current.openMessageMenu(item, event, event.currentTarget) }}
              aria-label={sendPlaceholder ? item.textContent : item.callRecord ? '打开通话详情' : isSharedRecordingCard ? '打开录音详情' : tr('打开快记详情')}
            ><MessageWorldPublicationBadge item={item} sourceRef={canPublishSelfNote(source, item) ? source.sourceRef : undefined} />{polishStatus !== '' && <span style={styles.polishMeta}>
              {item.aiPolish?.state === 'failed' ? <button data-arkme-feedback="neutral"
                type="button" style={styles.retry} onClick={event => { event.stopPropagation(); void timelineActions.current.retryAiPolish(item) }}
              >{polishStatus}</button> : polishStatus}
            </span>}
              <ArkmeTagClickContext.Provider value={tagText => {
                if (source.privacyLocked === true) return
                if (timelineActions.current.openTagSpace) {
                  timelineActions.current.openTagSpace(item, tagText)
                } else {
                  arkmeUi.showTagSearch(tagText)
                }
              }}>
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
                onStickerForward={() => { timelineActions.current.openForwardTargetPicker([item]) }}
                onLaunchStickerWorkshop={context => { arkmeStickerPackStore.openWorkshop(context) }}
                onMediaRetry={(_block, attempt) => { timelineActions.current.retryMessageMedia(attempt) }}
                onLongArticleUpdated={detail => { timelineActions.current.onLongArticleUpdated(detail) }}
              />
              </ArkmeTagClickContext.Provider>
              {!isSharedRecordingCard && <ArkmeTimelineAgentSourceBadge item={item} />}
              {canReact && authenticatedAccountKey && <ArkmeReactionSelections scope={authenticatedAccountKey} target={reactionTarget}
                actorName={selfProfile?.displayName.trim() || selfProfile?.nickname.trim() || '我'}
                actorGroupNickname={source.kind === 'group_chat' ? selfConversationMember?.memberName : undefined}
                actorAvatarRef={selfProfile?.avatarRef}
                onAdd={() => timelineActions.current.setReactionMenuRequest({ scope: authenticatedAccountKey, occurrenceKey, toggle: true })} />}
              {extensionSendTasks.filter(task => (task.result?.recordUid ?? task.recordUid) === item.itemUid).map(task => <DetailExtensionSendStatus key={task.recordUid} task={task} />)}
              {timelineReeditJobs.filter(job => job.itemUid === item.itemUid && (job.state === 'failed' || job.state === 'uncertain')).map(job => <div key={job.submissionId} role="status" aria-label={tr('重新编辑保存状态')} style={styles.polishMeta}>
                {job.state === 'failed' ? tr('保存失败：{v0}', { v0: job.error ?? '请恢复编辑后重试' }) : '保存结果待确认'}
                {job.state === 'failed' && <button data-arkme-feedback="neutral" type="button" style={styles.retry} onClick={event => { event.stopPropagation(); void timelineActions.current.openRecordReedit(item) }}>{tr('恢复编辑')}</button>}
                {job.state === 'uncertain' && <button data-arkme-feedback="neutral" type="button" style={styles.retry} onClick={event => { event.stopPropagation(); void timelineActions.current.refreshReedits(true).catch(caught => timelineActions.current.setError(caught instanceof Error ? caught.message : String(caught))) }}>{tr('核对结果')}</button>}
              </div>)}
              {(selfWorkspace || sourceIsChat) && activeSelectMode === undefined
                ? <RecordThoughtMessageFooter item={item} onOpen={openMessageDetail}>{messageTimestamp}</RecordThoughtMessageFooter>
                : messageTimestamp}
            </ArkmeConversationMessageBubble>
            const messageFileTasks = rawMessageFileTasks
            const statusOnlyPlaceholder = sendPlaceholder === 'admission' || sendPlaceholder === 'attachment-recovery'
            const chatSendAccessory = sourceIsChat && presentationIsMe && !statusOnlyPlaceholder
            const pendingTask = chatSendAccessory ? messageFileTasks.find(task => task.result?.localState !== 'synced'
              && (task.state === 'queued' || task.state === 'uploading' || task.state === 'sending'
                || isRetryingTask(task.taskRef))) : undefined
            const defaultUnread = conversationMessageDefaultUnread(item)
            const photoShowsProgress = item.contentBlocks?.some(block => block.kind === 'image'
              && (block.attachmentState === 'pending' || block.uploadProgress && block.uploadProgress.phase !== 'ready'))
            const sendingLabel = photoShowsProgress ? undefined : pendingTask
              ? tr(pendingTask.state === 'queued' ? '等待发送' : '正在发送…')
              : chatSendAccessory && !messageFileTasks.length && defaultUnread && item.status === 0
                ? tr('正在发送…') : undefined
            const sendingTiming = sendingLabel === undefined
              ? undefined
              : resolveConversationSendingTiming(item.itemUid, item.sendAtMillis, pendingTask)
            const sendingKey = sendingTiming?.sendingKey
            const sendingStartedAtMillis = sendingTiming?.sendingStartedAtMillis
            const hideReceipt = chatSendAccessory && messageFileTasks.some(task => task.state !== 'sent'
              && task.result?.localState !== 'synced')
            const fileSendStatus = messageFileTasks
              .filter(task => task.state !== 'sent' && fileTaskShowsInlineStatus(task, statusOnlyPlaceholder ? undefined : item.contentBlocks)
                && (task !== pendingTask || task.state === 'uploading' && task.fileRefs.length > 0))
              .map(task => {
                const working = isRetryingTask(task.taskRef)
                const needsRecovery = task.state === 'failed' || task.state === 'uncertain'
                const compact = (selfWorkspace || sourceIsChat) && task.fileRefs.length === 0
                if (compact && selfWorkspace && (!needsRecovery || working)) return null
                const waiting = task.nextRetryAtMillis !== undefined
                const offlineSavedLocal = selfWorkspace
                  && typeof navigator !== 'undefined'
                  && navigator.onLine === false
                  && task.state === 'failed'
                  && task.retryable !== false
                  && (task.errorCode === undefined || task.errorCode === 'arkme-network-error' || task.errorCode === 'arkme-timeout')
                let statusText: string
                if (working) statusText = tr(task.state === 'uncertain' ? '正在确认…' : '正在发送…')
                else if (offlineSavedLocal) statusText = tr('已存本机，联网后同步')
                else if (waiting) statusText = tr('等待重试')
                else if (task.state === 'uncertain') statusText = tr('发送结果待确认')
                else if (task.state === 'failed') statusText = tr(task.result && task.delivery === 'progressive' ? '附件上传失败，消息已发送' : '发送失败')
                else if (task.state === 'queued') statusText = tr(task.fileRefs.length ? '等待上传' : '等待发送')
                else statusText = tr(task.state === 'uploading' && task.fileRefs.length ? '正在上传' : '正在发送…')
                return <ArkmeSendTaskStatus label={tr(task.fileRefs.length ? '附件发送状态' : '消息发送状态')} key={task.taskRef} state={task.state} own={presentationIsMe}>
                  {needsRecovery && !working
                    ? <button type="button" aria-haspopup="menu" data-arkme-send-recovery-trigger
                        aria-label={tr('{status}，打开消息操作', { status: statusText })} title={offlineSavedLocal ? statusText : (task.error ?? statusText)}
                        style={{ ...styles.fileTaskAction, color: task.state === 'failed' && !waiting && !offlineSavedLocal ? arkmeTheme.danger : undefined }}
                        onClick={event => {
                          event.stopPropagation()
                          timelineActions.current.openFileRecoveryMenu(item, task, event.currentTarget)
                        }}>
                        <WarningCircleIcon size={15} aria-hidden />{compact && !statusOnlyPlaceholder && !offlineSavedLocal ? null : statusText}
                      </button>
                    : <span>{statusText}</span>}
                </ArkmeSendTaskStatus>
              })
            if (statusOnlyPlaceholder) return <div data-arkme-send-placeholder={sendPlaceholder}>{fileSendStatus}</div>
            const sendFailure = selfWorkspace && messageFileTasks.length ? undefined : conversationMessageSendFailure(item)
            const uncertainReconciling = sendFailure?.state === 'uncertain' && hasUncertainReconciling
            const canRecoverFailedSend = sendFailure !== undefined && hasUncertainSnapshot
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
                disabled={uncertainReconciling || timelineReediting || archiveReadOnly || directAdmissionBlocked}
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
                {...(sendingKey === undefined ? {} : { sendingKey })}
                {...(sendingStartedAtMillis === undefined ? {} : { sendingStartedAtMillis })}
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
                openRequested={reactionMenuOpen}
                toggleRequested={reactionMenuToggle}
                onOpenHandled={() => timelineActions.current.setReactionMenuRequest(undefined)}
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
})

export const ConversationMessageRow = memo(function ConversationMessageRow(props: ConversationMessageRowProps) {
  const {
    row, previous, next, source, selfProfile, selfConversationMember, conversationMemberByRef,
    activeSelectMode, archiveReadOnly, authenticatedAccountKey, composerDraftKey,
    composerFilesDisabled, timelineReediting, showMessageAvatars, displayItemsRef, textareaRef,
    welcomeSuggestionRef, timelineActions, overlayStore, locale, timeZone,
  } = props
  const startsDay = previous === undefined || dayKey(previous.occurredAtMillis, timeZone) !== dayKey(row.occurredAtMillis, timeZone)

  if (row.kind === 'community-welcome') {
    return <Fragment>
      {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
      <li data-arkme-conversation-row={row.id}>
        <ArkmeBetaCommunityWelcome title={row.title}
          disabled={composerFilesDisabled || timelineReediting || archiveReadOnly}
          onChoose={text => {
            if (!composerDraftKey || composerFilesDisabled || timelineReediting || archiveReadOnly) return
            const current = arkmeComposerDraftStore.get(composerDraftKey)
            const prevSuggestion = welcomeSuggestionRef.current
            const suggestionKey = `${authenticatedAccountKey}:${composerDraftKey}`
            const nextText = welcomeDraft(current.text, prevSuggestion?.key === suggestionKey ? prevSuggestion.text : undefined, text)
            if (current.attachments.length === 0 && nextText !== current.text) {
              timelineActions.current.updateComposerText(nextText)
              welcomeSuggestionRef.current = { key: suggestionKey, text: nextText }
            }
            textareaRef.current?.focus()
            const focusedEditor = document.activeElement
            requestAnimationFrame(() => {
              const editor = textareaRef.current
              if (!focusedEditor?.isConnected || document.activeElement !== focusedEditor || !editor || editor.disabled) return
              editor.setSelectionRange(editor.value.length, editor.value.length)
            })
          }} />
      </li>
    </Fragment>
  }
  if (row.kind === 'member-event-gap') {
    return <li data-arkme-member-event-gap={row.gapId} aria-hidden style={{ height: 1, width: '100%' }} />
  }
  if (row.kind === 'member-event') {
    return <ArkmeMemberLeaveNotice rowId={row.id} systemRef={row.systemRef} event={row.item} onOpen={(...args) => timelineActions.current.openMemberEventProfile(...args)} />
  }
  if (row.kind === 'member-join') {
    return <ArkmeMemberJoinNotice
      rowId={row.id}
      systemRef={row.systemRef}
      event={row.item}
      membersByRef={conversationMemberByRef}
      startsGroup={previous?.kind !== 'member-join'}
      onOpenMember={(...args) => timelineActions.current.openMemberProfile(...args)}
      onRemoveMember={(memberRef, displayName) => timelineActions.current.openMemberRemovalFromWarning?.(memberRef, displayName)}
    />
  }
  if (row.kind === 'offline-context') {
    return <Fragment>
      {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
      <li data-arkme-conversation-row={row.id} data-offline-context-ref={row.entryRef} style={{ listStyle: 'none' }}>
        <OfflineContextConnected
          entryRef={row.entryRef}
          revision={row.revision}
          title={row.title}
          source={source}
          relinkOptions={offlineRelinkOptions(displayItemsRef.current ?? [])}
          onChanged={() => { timelineActions.current.refreshTimelineAfterOfflineContext() }}
        />
      </li>
    </Fragment>
  }
  if (row.kind === 'world-public') {
    return <WorldPublicTimelineRow
      row={row}
      startsDay={startsDay}
      source={source}
      selfProfile={selfProfile}
      selfConversationMember={selfConversationMember}
      conversationMemberByRef={conversationMemberByRef}
      activeSelectMode={activeSelectMode}
      showMessageAvatars={showMessageAvatars}
      authenticatedAccountKey={authenticatedAccountKey}
      timelineActions={timelineActions}
      overlayStore={overlayStore}
      locale={locale}
      timeZone={timeZone}
    />
  }
  if (row.kind === 'notice' && row.recall?.recalledByRole === 'owner') {
    return <Fragment>
      {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
      <li
        data-arkme-conversation-row={row.id}
        data-arkme-owner-recall-notice="true"
        style={arkmeConversationMessageLayout.notice}
      >{tr('消息已被群主撤回')}</li>
    </Fragment>
  }
  if (row.kind === 'notice' && row.recall) {
    const detailRef = row.recall.snapshotRef
    const memberRef = row.recallSender?.memberRef
    const member = memberRef ? conversationMemberByRef.get(memberRef) : row.recall.own ? selfConversationMember : undefined
    const sender = row.recall.own ? selfProfile?.displayName || tr('我')
      : member?.displayName || row.recallSender?.senderName || source.displayName || tr('对方')
    const avatarRef = row.recall.own ? selfProfile?.avatarRef : member?.avatarRef || (source.kind === 'private_chat' ? source.avatarRef : undefined)
    const presentation = {
      isMe: row.recall.own, senderName: sender,
      ...(memberRef ? { memberRef } : {}), ...(avatarRef ? { avatarRef } : {}),
    }
    const memberTarget = messageMemberTarget(presentation, member)
    const recallAvatarNode = showMessageAvatars ? <MessageAvatar label={sender}
      {...(avatarRef ? { avatarRef } : {})} {...(memberTarget ? { member: memberTarget } : {})}
      profileEnabled={source.kind === 'group_chat' || (source.kind === 'private_chat' && memberTarget?.isSelf === false)}
      hoverEnabled={source.kind === 'group_chat' || (source.kind === 'private_chat' && memberTarget?.isSelf === false)}
      onOpen={(...args) => timelineActions.current.openMemberProfile(...args)}
      onContextMenu={(...args) => timelineActions.current.openMemberMenu(...args)}
      onHover={(...args) => timelineActions.current.openMemberHover(...args)} /> : null
    const showRecallPresence = recallAvatarNode !== null
      && source.kind === 'group_chat'
      && source.accessKind !== 'team_delegation'
      && !row.recall.own
      && memberTarget !== undefined
      && !memberTarget.isSelf
    return <Fragment>
      {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
      <li data-arkme-conversation-row={row.id} style={{ ...styles.row, ...(row.recall.own ? styles.rowMe : styles.rowOther) }}>
        <ArkmeRecalledMessage own={row.recall.own} pending={row.recallPending} sentAt={row.occurredAtMillis}
          bottomGap={!next || isSameDayConversationNotice(next, row.occurredAtMillis) ? 0 : undefined}
          header={source.kind === 'group_chat' && !row.recall.own ? <ArkmeTimelineMessageHeader item={presentation} /> : undefined}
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
          senderLabel={row.item.message}
          onDetail={detailRef && activeSelectMode === undefined
            ? () => timelineActions.current.openRecallDetail({ sourceRef: source.sourceRef, snapshotRef: detailRef }) : undefined} />
      </li>
    </Fragment>
  }
  if (row.kind === 'notice' && row.recallPolicy) {
    return <Fragment>
      {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
      <li data-arkme-conversation-row={row.id} style={source.kind === 'group_chat' ? arkmeConversationMessageLayout.notice : undefined}>
        {source.kind === 'private_chat' ? <ArkmeRecallPolicyCard event={row.recallPolicy} sourceRef={source.sourceRef} participant={source.displayName} />
          : recallPolicyUpdatedText(row.recallPolicy.mode)}
      </li>
    </Fragment>
  }
  if (row.kind === 'notice') {
    return <Fragment>
      {startsDay && <li style={styles.date}><ArkmeConversationDate at={row.occurredAtMillis} /></li>}
      <li data-arkme-conversation-row={row.id} data-arkme-system-anchor-ref={row.systemRef} style={arkmeConversationMessageLayout.notice}>{row.recallSender
        ? row.recallSender.isMe ? tr('你撤回了一条消息') : tr('{v0}撤回了一条消息', {
          v0: arkmeTimelineMessageName(row.recallSender, selfProfile,
            row.recallSender.memberRef ? conversationMemberByRef.get(row.recallSender.memberRef) : undefined),
        })
        : row.item.message}
        {row.retryContent && <button type="button" style={styles.linkButton} onClick={() => timelineActions.current.retryTimelineNotice()}>{tr('重试')}</button>}
      </li>
    </Fragment>
  }
  if (row.kind === 'moment') {
    return <MomentTimelineRow row={row} startsDay={startsDay} timelineActions={timelineActions} overlayStore={overlayStore} locale={locale} timeZone={timeZone} />
  }
  return <MessageItemTimelineRow {...props} row={row} startsDay={startsDay} />
})
