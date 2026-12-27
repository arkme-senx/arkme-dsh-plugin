import { ArkmeRecalledMessage } from './ArkmeConversationRecall.js'
import { ArkmeConversationMessageBubble } from './ArkmeConversationMessageBubble.js'
import { TeamSourceReadScope } from './TeamSourceReadScope.js'
import {Toast,IconCheckOutlineMedium} from '@deepseek-ai/dsh-client-ui-primitives'
import {ArkmeMessageReportDialog} from './ArkmeMessageReportDialog.js'
import {createArkmeSdk} from '../sdk/index.js'
import {ArkmeReactionPreview,ArkmeReactionSelections} from './ArkmeReactionPreview.js'
import type {ReactionPreviewTarget} from './reaction-preview-store.js'
import type {ReactionActor} from '../reaction-contract.js'
import { ArkmeExtensionParentPreview } from './ArkmeExtensionParentPreview.js'
import { TeamMessageMediaScope } from './TeamMessageContent.js'
import { conversationMessageMenu } from './conversation-message-actions.js'
import { ArkmeMessageSelectionControl, messageSelectionStyles } from './message-selection-presentation.js'
import { teamMessageSelectable } from './use-team-message-selection.js'
import { TeamReceiptBadge } from './TeamReadReceipts.js'
import { emptyTeamReceipt, type TeamReceiptStore } from './team-read-receipts.js'
import { ArkmeReadReceiptControl, readReceiptLineStyle } from './ArkmeReadReceiptControl.js'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Copy } from '@phosphor-icons/react/dist/icons/Copy'
import type { TeamMessage, TeamIdentity, TeamSide } from '../team-app-contract.js'
import { ArkmeMessageContextMenu } from './ArkmeMessageContextMenu.js'
import { ArkmeMessageTimestamp } from './ArkmeMessageTimestamp.js'
import { captureMessageContextMenu, captureMessageTextSelection } from './message-text-selection.js'
import { copyText } from './clipboard-text.js'
import { arkmeMessageCopyText } from './message-copy-text.js'
import type { ArkmeMailCardContext } from './ArkmeRichContent.js'
import { TeamMessageContent, teamMessagePresentation, teamReplyPresentation } from './TeamMessageContent.js'
import { arkmeConversationMessageLayout as layout } from './conversation-message-presentation.js'
import { teamText as tr } from './team-messaging-i18n.js'
import type { ReactNode } from 'react'

export function TeamConversationMessage({ message, conversationSide, mailContext, conversationRef, avatar, writable, showReceipts, receiptStore, busy, onEdit, onRecall, onRecallDetail, onReceipts, onError, selecting = false, selected = false, onSelect, onToggle, onDetail, onReply, onOpenReply, accountKey, conversationKey, onAsk, askBusy, onCopyLink, onForward, located = false, onSnapshot, reactionSelfName, reactionSelfAvatarRef, resolveReactionActor,attachmentNavigationKey, onOpenPerson }: {
  message: TeamMessage; conversationSide?: TeamSide; mailContext?: ArkmeMailCardContext | undefined; avatar: ReactNode; writable: boolean; showReceipts: boolean; receiptStore: TeamReceiptStore; busy: boolean
  selecting?: boolean; selected?: boolean; onSelect?(): void; onToggle?(): void; onDetail?(): void
  accountKey?:string;conversationKey?:string
  onOpenPerson?: ((person: TeamIdentity) => void) | undefined
  attachmentNavigationKey?:string|undefined
  reactionSelfName?: string | undefined; reactionSelfAvatarRef?: string | undefined
  resolveReactionActor?: ((actor: ReactionActor) => ReactionActor | undefined) | undefined
  located?: boolean; onSnapshot?(): void
  conversationRef?: string | undefined
  onAsk?: (()=>void) | undefined;askBusy?:boolean
 onCopyLink?():void
 onForward?():void
  onReply?(): void; onOpenReply?(): void
  onRecall?(): void
  onRecallDetail?(): void
  onEdit(): void; onReceipts(anchor: HTMLElement | null): void; onError(error: string): void
}) {
  const [reporting,setReporting]=useState(false)
  const [reported,setReported]=useState(false)
  const [reactionRequest,setReactionRequest]=useState<'open'|'toggle'>()
  const [menu, setMenu] = useState<ReturnType<typeof captureMessageContextMenu>>()
  const bubble = useRef<HTMLDivElement>(null)
  const checkedSize = useRef<{width: number; height: number} | undefined>(undefined)
  const receiptButton = useRef<HTMLButtonElement>(null)
  const select = (action: () => void) => { setMenu(undefined); action() }
  const receipt = useSyncExternalStore(receiptStore.subscribe, () => receiptStore.get(message.key), () => emptyTeamReceipt)
  const recipientRead = !showReceipts ? receipt.value?.teamRead ?? message.recipientRead : message.recipientRead
  const alignSelf = message.own && (conversationSide === undefined || message.side === conversationSide)
  useEffect(() => {
    if (showReceipts || !alignSelf || message.state !== 'published' || !receiptButton.current) return
    let stop: (() => void) | undefined
    const observer = new IntersectionObserver(entries => { if (entries.some(e=>e.isIntersecting)) stop ??= receiptStore.watch(message); else {stop?.();stop=undefined} })
    observer.observe(receiptButton.current)
    return () => {observer.disconnect();stop?.()}
  },[showReceipts,message.key,message.ref,alignSelf,message.state,recipientRead,receiptStore])
  const published = message.state === 'published', available = (published || message.state === 'sending') && message.contentStatus === 'available'
  const checking = published && message.contentStatus === 'revalidating'
  useLayoutEffect(() => {
    if (!available || !bubble.current) return
    const rect = bubble.current.getBoundingClientRect()
    checkedSize.current = {width: rect.width, height: rect.height}
  }, [available, message.key, message.version])

  useEffect(() => { setMenu(undefined) }, [message.key, message.version, message.state, message.contentStatus, selecting])
  const copy = (text: string) => select(() => { void copyText(text).catch(() => onError(tr('复制失败，请重试'))) })
  const reactionTarget:ReactionPreviewTarget|undefined=accountKey&&conversationRef&&conversationKey&&published&&available?{id:`team:${conversationKey}:${message.key}`,teamConversationRef:conversationRef,teamMessageRef:message.ref,source:'团队会话',text:message.content?.text_content ?? message.content?.title ?? '',...(resolveReactionActor?{resolveActor:resolveReactionActor}:{})}:undefined
  const copyMessage = () => copy(arkmeMessageCopyText(teamMessagePresentation(message)))
  const recallAction = { id:'withdraw' as const, disabled:busy || !onRecall, onSelect:()=>select(()=>onRecall?.()) }
  const rowStyle = { ...layout.row, ...(alignSelf ? layout.rowMe : layout.rowOther) }
  const senderHeader = !alignSelf && <div style={layout.messageHeader}><strong style={layout.sender}>{message.sender.nickname}</strong></div>
  const messageAvatar = <div style={layout.messageAvatar}>{avatar}</div>
  if (message.state === 'recalled') {
    return <article data-arkme-conversation-row={`message:${message.key}`} data-team-message-key={message.key} style={rowStyle}
      data-arkme-read-sequence={!selecting && message.seq > 0 ? message.seq : undefined}
      data-arkme-message-item-uid={message.key} data-arkme-message-version={message.version} data-arkme-message-sequence={message.seq}>
      <ArkmeRecalledMessage own={alignSelf} avatar={messageAvatar} header={senderHeader} sentAt={message.createdAt}
        senderLabel={alignSelf ? undefined : tr('{v0}撤回了一条消息', { v0: message.sender.nickname })}
        onDetail={alignSelf && !selecting ? onRecallDetail : undefined} />
    </article>
  }
  const openMessage = () => { if (available && !selecting) onDetail?.() }
  return <article data-arkme-message-item-uid={message.key} data-arkme-message-version={message.version} data-arkme-message-sequence={message.seq}
    data-team-selectable={teamMessageSelectable(message) ? message.key : undefined}
    data-arkme-read-sequence={published && message.seq > 0 && !selecting ? message.seq : undefined}
    onClickCapture={event => { if (selecting) { event.preventDefault(); event.stopPropagation(); if (!busy) onToggle?.() } }}
    data-arkme-conversation-row={`message:${message.key}`} data-team-message-key={message.key} style={{ ...rowStyle, ...(selecting ? { ...messageSelectionStyles.rowSelectAvatarMode, marginBottom: 0 } : {}), ...(selected ? messageSelectionStyles.rowSelectedForAction : {}) }}>
    {selecting && <ArkmeMessageSelectionControl anchor="avatar" checked={selected} disabled={busy || !teamMessageSelectable(message)} onToggle={() => onToggle?.()} />}
    <div data-arkme-extension-message-cluster={available && message.reply ? 'true' : undefined} style={{minWidth:0,maxWidth:'100%',display:'flex',flexDirection:'column',alignItems:alignSelf?'flex-end':'flex-start'}}>
      {available && message.reply && <TeamMessageMediaScope conversationRef={conversationRef} conversationKey={conversationKey} message={{...message,ref:message.reply.ref,key:message.reply.key,revision:0,version:message.reply.version,media:message.reply.media ?? []}}>
        {message.state === 'sending' || message.version === 0 ? <TeamSourceReadScope accountKey={accountKey} conversationRef={conversationRef} messageRef={message.reply.ref} messageKey={message.reply.key} conversationKey={conversationKey} version={message.reply.version}>{authorized=><ArkmeExtensionParentPreview parent={authorized ? teamReplyPresentation(message)! : {itemUid:message.reply!.key,senderName:'',title:'',textContent:'',quoteState:'unavailable'}} isMe={alignSelf} onSelect={authorized && !selecting ? onOpenReply : undefined} />}</TeamSourceReadScope> : <ArkmeExtensionParentPreview parent={teamReplyPresentation(message)!} isMe={alignSelf} onSelect={selecting ? undefined : onOpenReply} />}
      </TeamMessageMediaScope>}
    <div style={{ ...layout.messageLine, ...(alignSelf ? layout.messageLineMe : {}) }}>
      {messageAvatar}
      <div style={{ ...layout.messageBody, ...(alignSelf ? layout.messageBodyMe : {}) }}>
        {senderHeader}
        <ArkmeReactionPreview scope={accountKey??''} target={reactionTarget??{id:message.key,teamConversationRef:'',teamMessageRef:'',source:'团队会话',text:''}} isMe={alignSelf} enabled={!!reactionTarget&&!selecting} openRequested={reactionRequest!==undefined} toggleRequested={reactionRequest==='toggle'} onOpenHandled={()=>setReactionRequest(undefined)}>
        <div style={{ ...readReceiptLineStyle, justifyContent: alignSelf ? 'flex-end' : 'flex-start' }}>
        {showReceipts && alignSelf && published && available && <TeamReceiptBadge message={message} store={receiptStore} onClick={onReceipts} />}
        {!showReceipts && alignSelf && published && recipientRead !== true && <ArkmeReadReceiptControl buttonRef={receiptButton}
          state={recipientRead === undefined ? 'error' : 'unread'}
          label={tr(recipientRead === undefined ? '已读状态同步中' : showReceipts ? '未读，查看阅读状态' : '团队尚未查阅')}
          {...(showReceipts ? { onClick: () => onReceipts(receiptButton.current) } : {})} />}
        <ArkmeConversationMessageBubble ref={bubble} direction={alignSelf ? 'self' : 'other'} data-team-message-located={located || undefined} style={{ ...(checking && checkedSize.current ? {width:checkedSize.current.width,minHeight:checkedSize.current.height} : {}), ...(message.forwardRecords ? layout.forwardBubble : {}), cursor: selecting ? 'pointer' : 'text', ...(selecting ? { userSelect: 'none' } : {}), ...(located ? { outline: '2px solid var(--dsw-alias-state-business-primary, #8295e8)', outlineOffset: 3 } : {}) }} role={available && !selecting ? 'button' : undefined} tabIndex={0}
          aria-label={tr('消息操作')} aria-busy={checking || undefined}
          onClick={event => {
            if (!available || selecting || captureMessageTextSelection(bubble.current ?? undefined)
              || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
            const control = event.target.closest('a,button,input,video,audio,[role="button"],[data-arkme-message-mark]')
            if (control && control !== event.currentTarget) return
            openMessage()
          }}
          onContextMenu={event => { if (selecting || !published || (!available && !message.canRecall)) return; setMenu(captureMessageContextMenu(event, event.currentTarget)) }}
          onKeyDown={event => {
            if (available && !selecting && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault()
              openMessage()
              return
            }
            if (!selecting && published && (available || message.canRecall) && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
            const rect = event.currentTarget.getBoundingClientRect()
            setMenu(captureMessageContextMenu({ clientX: rect.left, clientY: rect.bottom, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() }, event.currentTarget))
          } }}>
          {available ? <TeamMessageContent key={`${message.key}:${message.version}`} message={message} mailContext={mailContext} onOpenPerson={selecting ? undefined : onOpenPerson} attachmentNavigationKey={attachmentNavigationKey} conversationKey={conversationKey} onOpenArticle={onDetail} conversationRef={selecting ? undefined : conversationRef} /> : <p style={layout.text}>{tr(message.contentStatus === 'deleted' ? '消息已删除' : message.contentStatus === 'revalidating' ? '正在确认…' : '内容当前不可用')}</p>}
          {reactionTarget&&!selecting&&<ArkmeReactionSelections scope={accountKey!} target={reactionTarget}
            actorName={reactionSelfName || (message.own ? message.sender.nickname : '') || '我'} actorAvatarRef={reactionSelfAvatarRef}
            onAdd={()=>setReactionRequest('toggle')} />}
          <ArkmeMessageTimestamp at={message.createdAt} />
        </ArkmeConversationMessageBubble>
        {showReceipts && !alignSelf && published && available && <TeamReceiptBadge message={message} store={receiptStore} onClick={onReceipts} />}
        </div>
        </ArkmeReactionPreview>
        {/* A point menu must not create another flex gap and move the message. */}
        {menu && published && (available || message.canRecall) && <div style={{ position: 'fixed', width: 0, height: 0 }}><ArkmeMessageContextMenu
          selectedText={menu.selectedText} copyIcon={<Copy />} onCopySelection={copy} onCopyMessage={copyMessage}
          point={{ x: menu.left, y: menu.top }} autoFocus onClose={() => setMenu(undefined)} actions={conversationMessageMenu(available ? [
          {id:'reaction',disabled:busy||!reactionTarget,onSelect:()=>select(()=>setReactionRequest('open'))},
          { id: 'copy', onSelect: copyMessage }, {id:'link',disabled:busy||!onCopyLink,onSelect:()=>select(()=>onCopyLink?.())}, {id:'extend',disabled:busy || !writable || !onReply,onSelect:()=>select(()=>onReply?.())},
          message.canEdit && writable && { id: 'edit', disabled: busy, onSelect: () => select(onEdit) },
          { id: 'select', disabled: busy || !onSelect, onSelect: () => select(() => onSelect?.()) },
          {id:'forward',disabled:busy||!onForward,onSelect:()=>select(()=>onForward?.())}, {id:'ask-dsh',disabled:busy||askBusy||!onAsk,onSelect:()=>select(()=>onAsk?.())}, !message.own && {id:'report',disabled:busy||!conversationRef,onSelect:()=>select(()=>setReporting(true))},
          message.own && { id: 'detail', disabled: !onSnapshot, onSelect: () => select(() => onSnapshot?.()) },
          showReceipts && { id: 'receipts', onSelect: () => select(() => onReceipts(bubble.current)) },
          message.canRecall && { type: 'separator', id: 'withdraw-divider' }, message.canRecall && recallAction,
        ] : [message.canRecall && recallAction])} /></div>}
      </div>
    </div>
    {reporting && conversationRef && <ArkmeMessageReportDialog item={{...teamMessagePresentation(message),messageRef:message.ref}}
      submitReport={(input,signal)=>createArkmeSdk().reportTeamMessage(conversationRef,message.ref,message.version,({1:'spam',2:'illegal',3:'harassment',4:'other'} as const)[input.reportType],input.reason??'',signal)}
      onClose={()=>setReporting(false)} onSubmitted={()=>{setReporting(false);setReported(true)}} />}
    {reported && <Toast text={tr('举报已提交')} anchor={bubble.current} icon={<IconCheckOutlineMedium />} onDone={()=>setReported(false)} />}
    </div>
  </article>
}
