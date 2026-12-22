// PARITY_SPEC: docs/feature-parity/reaction-notice-ux-and-fast-jump.md (跨端对齐必读：表态点击展开、就地分批已读、跳转非阻塞与自适应轮询)
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeSourceItem } from '../types.js'
import type { ReactionExpression, ReactionOriginalMessage, ReactionNotification } from '../reaction-contract.js'
import { arkmeAuthStore } from './auth-store.js'
import { reactionNotifications } from './reaction-notifications.js'
import { arkmeUi } from './ui-controller.js'
import { arkmeTheme as c } from './arkme-theme.js'
import { expressionIdentity, expressionLabel } from './reaction-expression.js'
import { ReactionLabel, reactionLabelText } from './ReactionLabel.js'
import { tr } from './locale.js'
import { conversationTimeLabel } from './conversation-directory-presentation.js'
import { formatConversationDate } from './conversation-date-format.js'
import { ConversationActionFeedbackContext } from './use-conversation-action-feedback.js'

function isUnreadReactionNotice(item: ReactionNotification) {
 return item.unread !== false && item.selections.length > 0
}

function useNotifications(source?: ArkmeSourceItem) {
 const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
 const scope = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
 const version = useSyncExternalStore(reactionNotifications.subscribe, reactionNotifications.getSnapshot, reactionNotifications.getSnapshot)
 return {
  scope,
  version,
  items: reactionNotifications.forSource(scope, source?.sourceKey),
  accountItems: typeof reactionNotifications.forAccount === 'function' ? reactionNotifications.forAccount(scope) : [],
  hasMore: typeof reactionNotifications.hasMoreForScope === 'function' ? reactionNotifications.hasMoreForScope(scope) : Boolean(reactionNotifications.hasMore),
 }
}

function ReactionDismissCheckIcon() {
 return <svg aria-hidden width={14} height={14} viewBox="0 0 16 16" fill="none">
  <path d="M3.25 8.5 6.5 11.75 12.75 4.75" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
 </svg>
}

export function openReactionNotification(source: ArkmeSourceItem, item: ReactionNotification) {
 reactionNotifications.beginViewing(item.sourceKey, item.itemUid)
 arkmeUi.showConversationTarget(source, item.itemUid, item.sendAtMillis, item.recordOwnerUserId, undefined, true)
}
export function openReactionHistory(message: ReactionOriginalMessage, expression?: ReactionExpression) {
 const auth = arkmeAuthStore.getSnapshot().auth
 if (auth?.status === 'authenticated' && expression) reactionNotifications.beginHistoryViewing(`${auth.environment}:${auth.userId}`, message.source.sourceKey, message.itemUid, expressionIdentity(expression))
 arkmeUi.showConversationTarget(message.source, message.itemUid, message.sendAtMillis, message.recordOwnerUserId, undefined, true)
}
function reactionAt(item: ReactionNotification) {
 return Math.max(0, ...item.selections.map(selection => selection.at))
}

/** Reading ordinary messages must never reveal an older reaction as their preview. */
export function ArkmeReactionNotificationPreview({ source, disabled = false }: { source: ArkmeSourceItem; disabled?: boolean }) {
 const { items, accountItems, hasMore, scope } = useNotifications(source)
 const notices = items.filter(isUnreadReactionNotice)
 if (!notices.length) return null
 const allUnread = accountItems.filter(isUnreadReactionNotice)
 return <ConversationReactionNotice
  key={`${scope}:${source.sourceKey ?? source.sourceRef}`}
  scope={scope}
  source={source}
  items={notices}
  allUnread={allUnread}
  hasMore={hasMore}
  disabled={disabled}
 />
}

function activeConversationToken(): string {
 if (typeof arkmeUi.getViewSnapshot !== 'function') return ''
 const view = arkmeUi.getViewSnapshot()
 return `${view.mode}:${view.selectedSource?.sourceKey ?? view.selectedSource?.sourceRef ?? view.selectedBot?.botRef ?? ''}`
}

function ConversationReactionNotice({
 scope,
 source,
 items,
 allUnread,
 hasMore,
 disabled,
}: {
 scope: string | undefined
 source: ArkmeSourceItem
 items: ReactionNotification[]
 allUnread: ReactionNotification[]
 hasMore: boolean
 disabled: boolean
}) {
 const anchor = useRef<HTMLButtonElement>(null)
 const panel = useRef<HTMLDivElement>(null)
 const notifyFeedback = useContext(ConversationActionFeedbackContext)
 const id = useId()
 const [open, setOpen] = useState(false)
 const [busy, setBusy] = useState(false)
 const [confirmClearAll, setConfirmClearAll] = useState(false)
 const [actionError, setActionError] = useState('')
 const [position, setPosition] = useState({ left: 0, top: 0 })
 const focusFirst = useRef(false)
 const alive = useRef(true)
 const sorted = [...items].sort((a, b) => reactionAt(b) - reactionAt(a) || a.id.localeCompare(b.id))
 const messageCount = new Set(items.map(item => `${item.recordOwnerUserId}:${item.itemUid}`)).size
 const distinctSources = new Set(allUnread.map(item => item.sourceKey)).size
 const summary = tr('{count} 条消息收到新表态', { count: messageCount })
 const close = () => { setOpen(false); setConfirmClearAll(false); setActionError('') }
 const toggle = () => {
  if (disabled) return
  setOpen(current => {
   if (current) { setConfirmClearAll(false); setActionError('') }
   return !current
  })
 }
 const inside = (target: EventTarget | null) => target instanceof Node && (anchor.current?.contains(target) || panel.current?.contains(target))

 useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
 useEffect(() => { if (disabled) close() }, [disabled])
 useEffect(() => {
  if (!open || typeof arkmeUi.subscribe !== 'function') return
  const initialToken = activeConversationToken()
  return arkmeUi.subscribe(() => {
   if (activeConversationToken() !== initialToken) close()
  })
 }, [open])

 useLayoutEffect(() => {
  if (!open || !anchor.current || !panel.current) return
  const bounds = anchor.current.getBoundingClientRect()
  const size = panel.current.getBoundingClientRect()
  const spaceBelow = window.innerHeight - bounds.bottom - 14
  const spaceAbove = bounds.top - 14
  const preferredTop = spaceBelow < size.height && spaceAbove > spaceBelow
   ? bounds.top - size.height - 6
   : bounds.bottom + 6
  setPosition({
   left: Math.max(8, Math.min(bounds.right - size.width, window.innerWidth - size.width - 8)),
   top: Math.max(8, Math.min(preferredTop, window.innerHeight - size.height - 8)),
  })
  if (focusFirst.current) { focusFirst.current = false; panel.current.querySelector<HTMLButtonElement>('.arkme-conversation-reaction-item, button')?.focus() }
 }, [open, items.length, confirmClearAll, actionError])

 useEffect(() => {
  if (!open || typeof document === 'undefined') return
  const outside = (event: PointerEvent) => { if (!inside(event.target)) close() }
  const scroll = (event: Event) => { if (!(event.target instanceof Node) || !panel.current?.contains(event.target)) close() }
  const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); anchor.current?.focus(); close() } }
  document.addEventListener('pointerdown', outside)
  document.addEventListener('scroll', scroll, true)
  document.addEventListener('keydown', escape)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
  return () => {
   document.removeEventListener('pointerdown', outside)
   document.removeEventListener('scroll', scroll, true)
   document.removeEventListener('keydown', escape)
   window.removeEventListener('resize', close)
   window.removeEventListener('blur', close)
  }
 }, [open])

 const dismissItems = async (targets: readonly ReactionNotification[], mode: 'single' | 'source' | 'account') => {
  if (!scope || !targets.length || busy) return
  const frozen = [...targets]
  setBusy(true)
  setActionError('')
  if (mode !== 'account') setConfirmClearAll(false)
  try {
   const result = await reactionNotifications.seen(scope, frozen)
   if (result && result.failed > 0) {
    const message = result.acknowledged > 0
     ? tr('已读 {done} 条，另有 {failed} 条标记失败，请重试', { done: result.acknowledged, failed: result.failed })
     : result.error || tr('表态标记已读失败，请重试')
    if (alive.current) setActionError(message)
    else notifyFeedback?.(message)
    return
   }
   if (!result || result.acknowledged === 0) return
   if (mode === 'account') {
    if (alive.current) close()
    notifyFeedback?.(tr('已清空 {count} 条表态提醒', { count: result.acknowledged }))
   } else if (mode === 'source') {
    if (alive.current) close()
    notifyFeedback?.(tr('已将当前会话表态标为已读'))
   }
  } finally {
   if (alive.current) setBusy(false)
  }
 }

 const dismissAllLabel = hasMore
  ? tr('已读当前 {count} 条', { count: sorted.length })
  : tr('全部已读')

 const overlay = open && !disabled ? <div ref={panel} id={id} role="dialog" tabIndex={-1} aria-label={tr('收到的表态')} data-arkme-reaction-notice-popover
  onBlur={event => { if (event.relatedTarget !== null && !inside(event.relatedTarget)) close() }}
  onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
  onPointerDown={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}
  onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { anchor.current?.focus(); close() } }}
  style={{ position: 'fixed', ...position, width: 320, maxWidth: 'calc(100vw - 16px)', maxHeight: 'min(380px, calc(100vh - 16px))', zIndex: 10000,
   boxSizing: 'border-box', padding: 6, border: `1px solid ${c.border}`, borderRadius: 10, background: c.menu, color: c.text, boxShadow: c.shadow, fontSize: 12, lineHeight: '18px', cursor: 'default',
   display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
  <div style={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '4px 6px 6px' }}>
   <span style={{ color: c.secondary, fontSize: 11, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
   <button type="button" className="arkme-conversation-reaction-action" data-arkme-reaction-dismiss-all disabled={busy}
    onClick={() => { void dismissItems(sorted, 'source') }}
    style={{ flex: 'none', padding: '2px 6px', border: 0, borderRadius: 5, background: 'transparent', color: c.secondary, font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: busy ? 'default' : 'pointer', opacity: busy ? .5 : 1 }}>
    {dismissAllLabel}
   </button>
  </div>
  {actionError !== '' && <div role="alert" style={{ flex: 'none', margin: '0 4px 6px', padding: '5px 8px', borderRadius: 6, background: c.warningSoft, color: c.warning, fontSize: 11, lineHeight: '16px' }}>{actionError}</div>}
  <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
   {sorted.map(item => {
    const at = reactionAt(item)
    const actor = source.kind === 'private_chat' && source.peerUserId === item.actorUserId ? source.displayName : item.actorName || tr('对方')
    const expressions = item.selections.map(selection => reactionLabelText(expressionLabel(selection.expression))).join(' · ')
    return <div key={item.id} className="arkme-conversation-reaction-row" style={{ display: 'flex', alignItems: 'flex-start', gap: 2, borderRadius: 6 }}>
     <button type="button" className="arkme-conversation-reaction-item" aria-label={tr('查看{actor}的表态：{expression}，{text}', { actor, expression: expressions, text: item.text || tr('查看原消息') })}
      onClick={() => { close(); openReactionNotification(source, item) }}
      style={{ flex: 1, minWidth: 0, display: 'block', padding: '7px 6px', border: 0, borderRadius: 6, background: 'transparent', color: c.text, font: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
       <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>{actor}</span>
       <time dateTime={at > 0 ? new Date(at).toISOString() : undefined} title={at > 0 ? formatConversationDate(new Date(at), 'full') : undefined} style={{ flex: 'none', color: c.caption, fontSize: 10 }}>{conversationTimeLabel(at)}</time>
      </span>
      <span style={{ display: 'flex', flexWrap: 'wrap', gap: 5, color: c.warning, margin: '2px 0' }}>{item.selections.map(selection => <ReactionLabel key={selection.key} label={expressionLabel(selection.expression)} size={16} />)}</span>
      <span style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', color: c.secondary }}>{item.text || tr('查看原消息')}</span>
     </button>
     <button type="button" className="arkme-conversation-reaction-dismiss" data-arkme-reaction-dismiss-item={item.id} disabled={busy}
      aria-label={tr('将{actor}的表态标为已读', { actor })} title={tr('标为已读')}
      onClick={event => { event.stopPropagation(); void dismissItems([item], 'single') }}
      style={{ flex: 'none', width: 24, height: 24, marginTop: 6, marginRight: 2, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 6, background: 'transparent', color: c.secondary, cursor: busy ? 'default' : 'pointer', opacity: busy ? .45 : undefined }}>
      <ReactionDismissCheckIcon />
     </button>
    </div>
   })}
  </div>
  {distinctSources >= 2 && <div style={{ flex: 'none', marginTop: 4, paddingTop: 6, borderTop: `1px solid ${c.border}`, paddingInline: 4 }}>
   {confirmClearAll ? <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '2px 2px' }}>
    <span style={{ fontSize: 11, color: c.secondary, flex: 1, minWidth: 0 }}>{tr('确认清空 {sources} 个会话的 {count} 条表态？', { sources: distinctSources, count: allUnread.length })}</span>
    <button type="button" className="arkme-conversation-reaction-action" data-arkme-reaction-cancel-clear-all disabled={busy}
     onClick={() => setConfirmClearAll(false)}
     style={{ flex: 'none', padding: '2px 7px', border: `1px solid ${c.border}`, borderRadius: 5, background: 'transparent', color: c.secondary, font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: busy ? 'default' : 'pointer' }}>
     {tr('取消')}
    </button>
    <button type="button" className="arkme-conversation-reaction-confirm" data-arkme-reaction-confirm-clear-all disabled={busy}
     onClick={() => { void dismissItems(allUnread, 'account') }}
     style={{ flex: 'none', padding: '2px 7px', border: 0, borderRadius: 5, background: c.warning, color: '#fff', font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: busy ? 'default' : 'pointer', opacity: busy ? .6 : 1 }}>
     {tr('确认清空')}
    </button>
   </div> : <button type="button" className="arkme-conversation-reaction-action" data-arkme-reaction-dismiss-account disabled={busy}
    onClick={() => { setActionError(''); setConfirmClearAll(true) }}
    style={{ width: '100%', padding: '4px 6px', border: 0, borderRadius: 6, background: 'transparent', color: c.secondary, font: 'inherit', fontSize: 11, lineHeight: '16px', textAlign: 'center', cursor: busy ? 'default' : 'pointer' }}>
    {hasMore ? tr('清空已加载的全部表态（{count} 条）', { count: allUnread.length }) : tr('清空所有会话表态（共 {count} 条）', { count: allUnread.length })}
   </button>}
  </div>}
 </div> : null

 return <>
  <button ref={anchor} type="button" disabled={disabled} data-arkme-reaction-notice aria-label={summary} aria-haspopup="dialog" aria-expanded={open && !disabled} aria-controls={open ? id : undefined}
   onBlur={event => { if (event.relatedTarget !== null && !inside(event.relatedTarget)) close() }}
   onClick={event => { event.stopPropagation(); toggle() }} onDoubleClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
   onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') close(); else if (event.key === 'ArrowDown') { event.preventDefault(); if (open) panel.current?.querySelector<HTMLButtonElement>('.arkme-conversation-reaction-item, button')?.focus(); else if (!disabled) { focusFirst.current = true; setOpen(true) } } }}
   style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 2, padding: '0 4px', border: 0, borderRadius: 4, background: c.warningSoft, color: c.warning, font: 'inherit', fontSize: 10, lineHeight: '16px', whiteSpace: 'nowrap', cursor: disabled ? 'default' : 'pointer' }}>
   {tr('表态')}{messageCount > 1 && <span>{messageCount}</span>}
  </button>
  {overlay && (typeof document === 'undefined' ? overlay : createPortal(overlay, document.body))}
 </>
}
/** Only explicitly opened, rendered reactions acknowledge their exact clicked revision. */
export function useVisibleReactionNotification(scope: string, sourceKey: string | undefined, itemUid: string | undefined, renderedKeys: readonly string[]) {
 const ref = useRef<HTMLDivElement>(null)
 const version = useSyncExternalStore(reactionNotifications.subscribe, reactionNotifications.getSnapshot, reactionNotifications.getSnapshot)
 const keySignature = renderedKeys.join(',')
 useEffect(() => {
  const node = ref.current
  if (!node || !itemUid || typeof IntersectionObserver === 'undefined') return
  const items = reactionNotifications.forSource(scope, sourceKey).filter(item => item.itemUid === itemUid && reactionNotifications.canAcknowledge(scope, item) && item.selections.every(selection => renderedKeys.includes(selection.key)))
  if (!items.length && !reactionNotifications.hasHistoryHighlight(scope, sourceKey, itemUid)) return
  let timer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let visible = false
  const viewport = node.closest('.arkme-conversation-body')
  const update = () => {
   clearTimeout(timer); clearTimeout(settleTimer)
   if (!visible || document.hidden || !document.hasFocus()) return
   // Scroll events reset this brief quiet period; travel time never uses up the accent.
   settleTimer = setTimeout(() => {
    if (!visible || document.hidden || !document.hasFocus()) return
    reactionNotifications.startHighlights(scope, sourceKey, itemUid)
    if (items.length) timer = setTimeout(() => { void reactionNotifications.seen(scope, items) }, 700)
   }, 180)
  }
  const observer = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= .99); update() }, { root: viewport, threshold: [.99] })
  // Observe the reactions themselves, not a tall image or the whole message bubble.
  observer.observe(node.querySelector?.('[data-arkme-message-reactions]') ?? node)
  viewport?.addEventListener('scroll', update, { passive: true })
  document.addEventListener('visibilitychange', update); window.addEventListener('focus', update); window.addEventListener('blur', update)
  return () => { clearTimeout(timer); clearTimeout(settleTimer); observer.disconnect(); viewport?.removeEventListener('scroll', update); document.removeEventListener('visibilitychange', update); window.removeEventListener('focus', update); window.removeEventListener('blur', update) }
 }, [scope, sourceKey, itemUid, version, keySignature])
 return ref
}
