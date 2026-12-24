import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { reactionNotifications } from './reaction-notifications.js'
import { useVisibleReactionNotification } from './ArkmeReactionNotification.js'
import { Toast, IconCheckOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArkmeReactionActorCard } from './ArkmeReactionActorCard.js'
import { reactionLibrary as defaultReactionLibrary, type ReactionLibraryStore } from './reaction-library.js'
import { ArkmeReactionPhrases } from './ArkmeReactionPhrases.js'
import { arkmeDefaultEmojis } from './arkme-emoji.js'
import { ReactionLabel, reactionLabelText, reactionPhraseStyle } from './ReactionLabel.js'
import { useState, useCallback, useSyncExternalStore, useRef, useLayoutEffect, useEffect, type CSSProperties, type ReactNode } from 'react'
import { expressionIdentity, expressionLabel } from './reaction-expression.js'
import type { ReactionActor, ReactionActorPage, ReactionGroupPage, ReactionExpression } from '../reaction-contract.js'
import { createPortal } from 'react-dom'
import { reactionPreview as defaultReactionPreview, type ReactionPreviewStore, type ReactionPreviewTarget } from './reaction-preview-store.js'
import { arkmeTheme as c } from './arkme-theme.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { watchVisibleReactionTarget } from './reaction-visible-target.js'

const button: CSSProperties = { border: `1px solid ${c.border}`, borderRadius: 9, padding: '5px 10px', background: c.base, color: c.text, font: 'inherit', cursor: 'pointer' }
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }
const SYNC_TOOLBAR_UPDATE_LIMIT = 12

function quantizeHalfPixel(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 2) / 2
  return Object.is(rounded, -0) ? 0 : rounded
}

function normalizeToolbarStyle(style: CSSProperties): CSSProperties {
  const next: CSSProperties = {}
  if (typeof style.left === 'number') next.left = quantizeHalfPixel(style.left)
  else if (style.left !== undefined) next.left = style.left
  if (typeof style.right === 'number') next.right = quantizeHalfPixel(style.right)
  else if (style.right !== undefined) next.right = style.right
  if (typeof style.top === 'number') next.top = quantizeHalfPixel(style.top)
  else if (style.top !== undefined) next.top = style.top
  if (typeof style.bottom === 'number') next.bottom = quantizeHalfPixel(style.bottom)
  else if (style.bottom !== undefined) next.bottom = style.bottom
  if (typeof style.paddingLeft === 'number') next.paddingLeft = quantizeHalfPixel(style.paddingLeft)
  if (typeof style.paddingRight === 'number') next.paddingRight = quantizeHalfPixel(style.paddingRight)
  if (typeof style.paddingTop === 'number') next.paddingTop = quantizeHalfPixel(style.paddingTop)
  if (typeof style.paddingBottom === 'number') next.paddingBottom = quantizeHalfPixel(style.paddingBottom)
  return next
}

function sameToolbarStyle(left: CSSProperties, right: CSSProperties): boolean {
  return left.left === right.left
    && left.right === right.right
    && left.top === right.top
    && left.bottom === right.bottom
    && left.paddingLeft === right.paddingLeft
    && left.paddingRight === right.paddingRight
    && left.paddingTop === right.paddingTop
    && left.paddingBottom === right.paddingBottom
}

function normalizePanelPosition(style: CSSProperties): CSSProperties {
  const next: CSSProperties = {}
  if (typeof style.left === 'number') next.left = quantizeHalfPixel(style.left)
  if (typeof style.top === 'number') next.top = quantizeHalfPixel(style.top)
  if (typeof style.bottom === 'number') next.bottom = quantizeHalfPixel(style.bottom)
  if (typeof style.maxHeight === 'number') next.maxHeight = quantizeHalfPixel(style.maxHeight)
  return next
}

function samePanelPosition(left: CSSProperties, right: CSSProperties): boolean {
  return left.left === right.left
    && left.top === right.top
    && left.bottom === right.bottom
    && left.maxHeight === right.maxHeight
}

function hasFiniteBubbleRect(rect: { left: number; right: number; bottom: number }): boolean {
  return Number.isFinite(rect.left) && Number.isFinite(rect.right) && Number.isFinite(rect.bottom)
}

function hasFiniteParentRect(rect: { left: number; top: number }): boolean {
  return Number.isFinite(rect.left) && Number.isFinite(rect.top)
}

function hasFiniteReceiptRect(rect: { left: number; right: number; top: number }): boolean {
  return Number.isFinite(rect.left) && Number.isFinite(rect.right) && Number.isFinite(rect.top)
}

function reactionViewportEdges(root: HTMLElement): { left: number; right: number } {
  const viewport = root.closest<HTMLElement>('[data-arkme-width-viewport]')
  const viewportRect = viewport?.getBoundingClientRect()
  const rawInnerWidth = typeof window === 'undefined' ? undefined : window.innerWidth
  const innerWidth = typeof rawInnerWidth === 'number' && Number.isFinite(rawInnerWidth) ? rawInnerWidth : undefined
  if (viewport && viewportRect && Number.isFinite(viewportRect.left) && Number.isFinite(viewportRect.right)) {
    // Exclude vertical scrollbar width so placing the toolbar below a bubble
    // cannot shrink content width while keeping the outer right edge fixed.
    const clientLeft = Number.isFinite(viewport.clientLeft) ? viewport.clientLeft : 0
    const clientWidth = Number.isFinite(viewport.clientWidth) ? viewport.clientWidth : 0
    const contentLeft = clientWidth > 0 ? viewportRect.left + clientLeft : viewportRect.left
    const contentRight = clientWidth > 0 ? contentLeft + clientWidth : viewportRect.right
    const rightBound = innerWidth === undefined ? contentRight : Math.min(contentRight, innerWidth)
    return {
      left: Math.max(contentLeft, 0) + 8,
      right: rightBound - 8,
    }
  }
  return { left: 8, right: (innerWidth ?? 0) - 8 }
}

function scheduleMicrotaskReset(reset: () => void): void {
  if (typeof queueMicrotask === 'function') queueMicrotask(reset)
  else void Promise.resolve().then(reset)
}

export function reactionToolbarPosition(isMe: boolean, box: { left: number; right: number; bottom: number }, parent: { left: number; top: number }, edges: { left: number; right: number }, receipt?: { left: number; right: number; top: number }): CSSProperties {
  const receiptCenter = receipt ? (receipt.left + receipt.right) / 2 : 0
  // Team messages expose incoming receipts too; mirror the group outgoing rule.
  const aboveLeft = isMe ? Math.min(receiptCenter - 13, box.left - 32)
    : Math.max(receiptCenter - 13, box.right + 6)
  if (receipt && aboveLeft >= edges.left && aboveLeft + 26 <= edges.right) {
    return { left: aboveLeft - parent.left, top: receipt.top - parent.top - 32, paddingBottom: 6 }
  }
  const beside = !receipt && (isMe ? box.left - 32 >= edges.left : box.right + 32 <= edges.right)
  const left = beside ? (isMe ? box.left - parent.left - 32 : box.right - parent.left)
    : Math.max(0, (isMe ? box.left : box.right - 26) - parent.left)
  const top = box.bottom - parent.top - (beside ? 26 : 0)
  return { left, top,
    paddingLeft: beside && !isMe ? 6 : 0, paddingRight: beside && isMe ? 6 : 0,
    paddingTop: beside ? 0 : 4 }
}

export function reactionPanelPosition(box: { left: number; top: number; bottom: number }, width: number, viewport: { width: number; height: number }, preferredHeight = 180): CSSProperties {
  const above = Math.max(0, box.top - 16), below = Math.max(0, viewport.height - box.bottom - 16)
  const left = Math.max(8, Math.min(box.left, viewport.width - width - 8))
  return above >= preferredHeight || above >= below
    ? { left, bottom: Math.max(8, viewport.height - box.top + 8), maxHeight: above }
    : { left, top: Math.max(8, box.bottom + 8), maxHeight: below }
}

export function ReactionAddIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20.4 11.2a8.7 8.7 0 1 0-8.9 9.2" />
    <circle cx="8.2" cy="9.3" r=".75" fill="currentColor" stroke="none" />
    <circle cx="14.5" cy="9.3" r=".75" fill="currentColor" stroke="none" />
    <path d="M7.8 13.2c.7 1.5 1.9 2.3 3.6 2.3 1.2 0 2.2-.4 2.9-1.2M18.5 14v8M14.5 18h8" />
  </svg>
}

export function ArkmeReactionPreview({ scope, target, children, isMe = false, openRequested = false, toggleRequested = false, onOpenHandled, standalone = false, enabled = true, store: reactionPreview = defaultReactionPreview, library = defaultReactionLibrary, triggerText, panelNote, readOnly: forcedReadOnly = false }: { scope: string; target: ReactionPreviewTarget; children?: ReactNode; isMe?: boolean; openRequested?: boolean; toggleRequested?: boolean; onOpenHandled?: () => void; standalone?: boolean; enabled?: boolean; store?: ReactionPreviewStore; library?: ReactionLibraryStore; triggerText?: string; panelNote?: string; readOnly?: boolean }) {
  useSyncExternalStore(reactionPreview.subscribe, reactionPreview.getSnapshot, reactionPreview.getSnapshot)
  const activeScope = reactionPreview.isScope(scope)
  const latestTarget = useRef(target)
  latestTarget.current = target
  // A conversation reference also carries its latest message sequence. Updating it
  // must not dispose the subscription (and erase reactions) for this message.
  useEffect(() => enabled ? watchVisibleReactionTarget(message.current, () => reactionPreview.watch(scope, latestTarget.current)) : undefined, [enabled, activeScope, scope, target.id])
  useEffect(() => { if (enabled) reactionPreview.updateTarget(scope, target) }, [enabled, activeScope, scope, target])
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!enabled) setOpen(false) }, [enabled])
  const [status, setStatus] = useState('')
  const [notice, setNotice] = useState<{ text: string; sequence: number }>()
  useEffect(() => { setNotice(undefined) }, [scope, target.id])
  const anchor = useRef<HTMLButtonElement>(null)
  const message = useVisibleReactionNotification(scope, target.sourceKey, target.itemUid, reactionPreview.snapshot(target.id)?.groups.map(group => group.key) ?? [])
  const activeAnchor = () => (!standalone ? message.current?.querySelector<HTMLButtonElement>('[data-arkme-reaction-toggle]') : undefined) ?? anchor.current
  const [toolbar, setToolbar] = useState<CSSProperties>(() => ({ ...(isMe ? { right: '100%' } : { left: '100%' }), bottom: 0 }))
  const toolbarRef = useRef<CSSProperties>(toolbar)
  const syncBurstRef = useRef<{ count: number; scheduled: boolean }>({ count: 0, scheduled: false })
  const positionToolbar = useCallback(() => {
    if (!enabled || standalone) return
    const root = message.current
    if (!root || root.isConnected === false) return
    const bubble = root.querySelector<HTMLElement>('[data-arkme-message-direction]') ?? root
    const box = bubble.getBoundingClientRect(), parent = root.getBoundingClientRect()
    if (!hasFiniteBubbleRect(box) || !hasFiniteParentRect(parent)) return
    const edges = reactionViewportEdges(root)
    if (!Number.isFinite(edges.left) || !Number.isFinite(edges.right)) return
    const rawReceipt = root.querySelector<HTMLElement>('[data-arkme-read-receipt-indicator]')?.getBoundingClientRect()
    const receipt = rawReceipt && hasFiniteReceiptRect(rawReceipt) ? rawReceipt : undefined
    const next = normalizeToolbarStyle(reactionToolbarPosition(isMe, box, parent, edges, receipt))
    // Do not enqueue same-value updates while other surface updates are pending.
    if (sameToolbarStyle(toolbarRef.current, next)) return
    const burst = syncBurstRef.current
    if (burst.count >= SYNC_TOOLBAR_UPDATE_LIMIT) return
    if (!burst.scheduled) {
      burst.scheduled = true
      scheduleMicrotaskReset(() => {
        burst.count = 0
        burst.scheduled = false
      })
    }
    burst.count += 1
    toolbarRef.current = next
    setToolbar(next)
  }, [enabled, standalone, isMe])
  useLayoutEffect(() => {
    if (!enabled || standalone) return
    positionToolbar()
    const root = message.current
    if (!root) return
    const viewport = root.closest('[data-arkme-width-viewport]')
    const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(positionToolbar)
    resizeObserver?.observe(root)
    if (viewport && viewport !== root) resizeObserver?.observe(viewport)
    let observedBubble: Element | null = null
    let observedReceipt: Element | null = null
    const syncObservedTargets = (): boolean => {
      const nextBubble = root.querySelector('[data-arkme-message-direction]')
      const bubbleTarget = nextBubble && nextBubble !== root && nextBubble !== viewport ? nextBubble : null
      const nextReceipt = root.querySelector('[data-arkme-read-receipt-indicator]')
      const receiptTarget = nextReceipt && nextReceipt !== root && nextReceipt !== viewport && nextReceipt !== bubbleTarget ? nextReceipt : null
      let changed = false
      if (bubbleTarget !== observedBubble) {
        if (observedBubble) resizeObserver?.unobserve?.(observedBubble)
        if (bubbleTarget) resizeObserver?.observe(bubbleTarget)
        observedBubble = bubbleTarget
        changed = true
      }
      if (receiptTarget !== observedReceipt) {
        if (observedReceipt) resizeObserver?.unobserve?.(observedReceipt)
        if (receiptTarget) resizeObserver?.observe(receiptTarget)
        observedReceipt = receiptTarget
        changed = true
      }
      return changed
    }
    syncObservedTargets()
    const mutationObserver = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(records => {
      let hasAttributeChange = false
      let hasRelevantChildList = false
      for (const record of records) {
        if (record.type === 'attributes') {
          hasAttributeChange = true
          continue
        }
        if (record.type === 'childList') {
          if (record.target instanceof Element && record.target.closest('.arkme-reaction-hover-toolbar')) continue
          hasRelevantChildList = true
        }
      }
      const targetsChanged = (hasAttributeChange || hasRelevantChildList) ? syncObservedTargets() : false
      if (hasAttributeChange || targetsChanged) positionToolbar()
    })
    mutationObserver?.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-arkme-read-receipt-indicator', 'data-arkme-message-direction'],
    })
    return () => {
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
    }
  }, [enabled, standalone, positionToolbar, target.id])
  useLayoutEffect(() => {
    if (!enabled || !openRequested) return
    positionToolbar()
    setOpen(current => toggleRequested ? !current : true)
    onOpenHandled?.()
  }, [enabled, openRequested])
  const panel = useRef<HTMLElement>(null)
  const [position, setPosition] = useState<CSSProperties>({ left: 8, top: 8 })
  const positionRef = useRef<CSSProperties>(position)
  useLayoutEffect(() => {
    const entry = activeAnchor()
    if (!open || !entry || !panel.current) return
    // Keep this opening anchored to its initial position while reaction rows grow.
    const box = entry.getBoundingClientRect()
    const reposition = () => {
      if (!panel.current) return
      const size = panel.current.getBoundingClientRect()
      if (!Number.isFinite(box.left) || !Number.isFinite(box.top) || !Number.isFinite(box.bottom) || !Number.isFinite(size.width)) return
      const next = normalizePanelPosition(reactionPanelPosition(box, size.width, { width: window.innerWidth, height: window.innerHeight }, Math.max(180, size.height || 0)))
      if (samePanelPosition(positionRef.current, next)) return
      positionRef.current = next
      setPosition(next)
    }
    reposition()
    // The portaled picker owns Escape only while keyboard focus is inside it.
    panel.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && (panel.current?.contains(event.target) || anchor.current?.contains(event.target))) return
      if (event.target instanceof Element && message.current?.contains(event.target) && event.target.closest('[data-arkme-reaction-toggle]')) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    window.addEventListener('resize', reposition)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('resize', reposition)
    }
  }, [open])
  const selected = reactionPreview.isScope(scope) ? reactionPreview.snapshot(target.id)?.mine.selections.filter(item => !item.expression.color).map(item => expressionLabel(item.expression)) ?? [] : []
  const toggle = async (label: string, expression?: ReactionExpression) => {
    setStatus('')
    const accepted = await reactionPreview.toggle(scope, target, label, expression)
    setStatus(accepted
      ? ''
      : reactionPreview.error(target.id) ?? '暂时无法添加表态。')
    if (accepted) { setOpen(false); activeAnchor()?.focus({ preventScroll: true }) }
    return accepted
  }
  const busy = reactionPreview.busy(target.id)
  const readOnly = forcedReadOnly || reactionPreview.snapshot(target.id)?.private === true
  const overlay = enabled && open && !readOnly && <section ref={panel} role="dialog" aria-label="表态面板" aria-busy={busy} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); activeAnchor()?.focus() } }} style={{ position: 'fixed', zIndex: 120, background: c.menu, color: c.text, fontSize: 12, border: `1px solid ${c.border}`, boxShadow: c.shadow, borderRadius: 12, padding: 14, width: 'min(340px, calc(100vw - 16px))', maxHeight: 'calc(100vh - 16px)', ...position, display: 'flex', flexDirection: 'column', overflow: 'hidden', boxSizing: 'border-box' }}>
      <div role="group" aria-label="全部表情" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4, height: 206, minHeight: 38, flexShrink: 1, alignContent: 'start', scrollSnapType: 'y mandatory', overflowY: 'auto' }}>
        {arkmeDefaultEmojis.map(emoji => <button type="button" key={emoji.id} aria-label={emoji.label} title={emoji.label}
          disabled={busy} aria-pressed={selected.includes(emoji.token)} onClick={() => toggle(emoji.token)}
          style={{ ...button, padding: 5, height: 38, scrollSnapAlign: 'start', borderColor: 'transparent', background: selected.includes(emoji.token) ? `color-mix(in srgb, ${c.secondary} 12%, ${c.base})` : c.base }}>
          <img src={emoji.assetUrl} alt="" width={28} height={28} draggable={false} style={{ maxWidth: '100%', objectFit: 'contain' }} />
        </button>)}
      </div>
      <div role="group" aria-label="短语" style={{ minHeight: 0, flexShrink: 1, maxHeight: '55%', overflowY: 'auto', marginTop: 8, paddingTop: 8, borderTop: `1px solid ${c.border}` }}>
      <ArkmeReactionPhrases key={scope} scope={scope} library={library} selected={reactionPreview.isScope(scope) ? reactionPreview.snapshot(target.id)?.mine.selections.map(item => item.expression) ?? [] : []} onUse={toggle} onNotice={text => setNotice(current => ({ text, sequence: (current?.sequence ?? 0) + 1 }))} />
      </div>
      {(busy || status || reactionPreview.error(target.id)) && <div role="status" style={{ marginTop: 6, color: c.secondary }}>{busy ? '正在提交表态…' : status || reactionPreview.error(target.id)}</div>}
      {panelNote && <p style={{ margin: '8px 0 0', color: c.tertiary, fontSize: 11, flexShrink: 0 }}>{panelNote}</p>}
    </section>
  return <div ref={message} data-arkme-reaction-preview data-arkme-reaction-ready={reactionPreview.snapshot(target.id) !== undefined || reactionPreview.error(target.id) !== undefined ? 'true' : 'false'} data-open={open} onMouseEnter={positionToolbar} onFocus={positionToolbar} style={{ position: 'relative', maxWidth: '100%', fontSize: 12 }}>
    {children}
    {enabled && <div className={standalone ? undefined : 'arkme-reaction-hover-toolbar'} style={standalone ? {} : { position: 'absolute', ...toolbar, zIndex: 5 }}>
      <button ref={anchor} className={standalone ? undefined : 'arkme-reaction-hover-trigger'} type="button" title={standalone ? "表态" : undefined} aria-label={readOnly ? "已设为私密" : "表态"} disabled={readOnly} aria-expanded={open && !readOnly} onClick={() => { setStatus(''); setOpen(!open) }} style={{ ...button, display: 'flex', alignItems: 'center', justifyContent: 'center', width: triggerText ? undefined : standalone ? 32 : 26, height: triggerText ? 28 : standalone ? 32 : 26, padding: 3, gap: 5, borderRadius: 6, color: c.secondary }}><ReactionAddIcon />{triggerText && <span>{triggerText}</span>}</button>
    </div>}
    {notice && (typeof document === 'undefined' ? <div role="status">{notice.text}</div> : <Toast key={notice.sequence} text={notice.text} anchor={message.current} icon={<IconCheckOutlineMedium />} onDone={() => setNotice(undefined)} />)}
    {overlay && (typeof document === 'undefined' ? overlay : createPortal(overlay, document.body))}
  </div>
}

function warmActorAvatar(actor: ReactionActor) {
  if (actor.avatarRef) void arkmeAvatarImages.load(actor.avatarRef).catch(() => undefined)
}

export function ArkmeReactionSelections({ scope, target, onAdd, actorName = '我', actorGroupNickname, actorAvatarRef, store: reactionPreview = defaultReactionPreview, readOnly = false }: { scope: string; target: ReactionPreviewTarget; onAdd?: () => void; actorName?: string; actorGroupNickname?: string | undefined; actorAvatarRef?: string | undefined; store?: ReactionPreviewStore; readOnly?: boolean }) {
  useSyncExternalStore(reactionPreview.subscribe, reactionPreview.getSnapshot, reactionPreview.getSnapshot)
  useSyncExternalStore(reactionNotifications.subscribe, reactionNotifications.getSnapshot, reactionNotifications.getSnapshot)
  const highlight = reactionNotifications.highlights(scope, target.sourceKey, target.itemUid)
  const snapshot = reactionPreview.isScope(scope) ? reactionPreview.snapshot(target.id) : undefined
  const [groupPage, setGroupPage] = useState<ReactionGroupPage>()
  const groupScope = useRef('')
  const viewScope = JSON.stringify([scope, target.id])
  const [groupBusy, setGroupBusy] = useState(false)
  const [groupError, setGroupError] = useState('')
  const groupAbort = useRef<AbortController>()
  useEffect(() => { setGroupPage(undefined); return () => groupAbort.current?.abort() }, [scope, target.id])
  const currentGroupPage = groupScope.current === viewScope ? groupPage : undefined
  const groups = snapshot ? currentGroupPage?.items ?? snapshot.groups : []
  const actorIdentity = (actor: ReactionActor): ReactionActor =>
    actor.userId === Number(scope.split(':').at(-1)) && actor.displayName === '我'
      ? { ...actor, displayName: actorGroupNickname?.trim() || actorName,
        ...(actorGroupNickname ? { groupNickname: actorGroupNickname } : {}),
        ...(actorAvatarRef ? { avatarRef: actorAvatarRef } : {}) }
      : target.resolveActor?.(actor) ?? actor
  const loadGroups = async () => {
    if (groupBusy) return
    const controller = new AbortController(); groupAbort.current = controller
    setGroupBusy(true); setGroupError('')
    try { const page = await reactionPreview.groups(scope, target, groups.at(-1)?.key ?? '', controller.signal); if (!controller.signal.aborted) { groupScope.current = viewScope; setGroupPage(page) } }
    catch (error) { if (!controller.signal.aborted) setGroupError(error instanceof Error ? error.message : '加载失败') }
    finally { if (!controller.signal.aborted) setGroupBusy(false) }
  }
  const [profileActor, setProfileActor] = useState<ReactionActor>()
  useEffect(() => { setProfileActor(undefined) }, [scope, target.id, snapshot?.actors_visible])
  const [actorKey, setActorKey] = useState<string>()
  const [actors, setActors] = useState<ReactionActorPage>()
  const [actorError, setActorError] = useState('')
  const [actorBusy, setActorBusy] = useState(false)
  const actorAbort = useRef<AbortController>()
  const actorScope = useRef('')
  useEffect(() => { setActorKey(undefined); setActors(undefined); setActorBusy(false); return () => actorAbort.current?.abort() }, [scope, target.id])
  const loadActors = async (key: string, more = false) => {
    if (actorBusy) return
    actorAbort.current?.abort(); const controller = new AbortController(); actorAbort.current = controller
    setActorKey(key); setActorBusy(true); setActorError('')
    actorScope.current = viewScope
    if (!more) setActors(undefined)
    try {
      const result = await reactionPreview.actors(scope, target, key, more ? actors?.items.at(-1)?.userId : 0, controller.signal)
      if (!controller.signal.aborted) setActors({ ...result, items: more ? [...(actors?.items ?? []), ...result.items] : result.items })
    } catch (error) { if (!controller.signal.aborted) setActorError(error instanceof Error ? error.message : '加载失败') }
    finally { if (!controller.signal.aborted) setActorBusy(false) }
  }
  const selectionsRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = selectionsRef.current
    if (!element) return
    const fitRows = () => {
      element.style.width = 'max-content'
      const box = element.getBoundingClientRect()
      const right = Math.max(box.left, ...Array.from(element.children, child => child.getBoundingClientRect().right))
      if (right > box.left) element.style.width = `${Math.ceil(right - box.left)}px`
    }
    fitRows()
    const viewport = element.closest('[data-arkme-width-viewport]')
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fitRows)
    if (viewport) observer?.observe(viewport)
    window.addEventListener('resize', fitRows)
    return () => { observer?.disconnect(); window.removeEventListener('resize', fitRows) }
  }, [snapshot, target.text, currentGroupPage])
  if (!groups.length) return null
  return <div ref={selectionsRef} data-arkme-message-reactions style={{ ...row, width: 'max-content', maxWidth: '100%', gap: 4, marginTop: 8, fontSize: 12 }}>
    {groups.map(group => { const label = expressionLabel(group.expression), mine = snapshot?.mine.selections.some(item => item.key === group.key); const newActors = new Set(highlight?.rows.filter(notice => notice.selections.some(selection => selection.key === group.key)).map(notice => notice.actorUserId)); const newGroup = highlight?.expressionIdentity === expressionIdentity(group.expression) || newActors.size > 0 && newActors.size >= group.count; return <span key={`${group.key}:${highlight?.revision ?? 0}`} data-arkme-new-reaction={newGroup ? 'group' : undefined} className={newGroup ? 'arkme-new-reaction' : undefined} style={{ display: 'inline-flex', alignItems: 'center', padding: '3px 5px', borderRadius: 6, minHeight: 28, boxSizing: 'border-box', maxWidth: '100%', flexShrink: 0, background: `color-mix(in srgb, ${c.secondary} 10%, transparent)` }}>
      <button type="button" data-arkme-hover="none" disabled={readOnly || snapshot?.private || reactionPreview.busy(target.id)} aria-busy={reactionPreview.busy(target.id)} aria-pressed={mine} aria-label={`${mine ? '取消我的' : '添加'}${reactionLabelText(label)}`}
        onClick={event => { event.stopPropagation(); void reactionPreview.toggle(scope, target, label, group.expression) }}
        style={{ ...button, border: 0, background: 'transparent', ...reactionPhraseStyle(label, false, group.expression.color), borderRadius: 3, padding: '1px 4px', overflowWrap: 'anywhere' }}>
        <ReactionLabel label={label} />
      </button>
      <span style={{ color: c.secondary, borderLeft: `1px solid ${c.border}`, marginLeft: 6, padding: '0 2px 0 7px', lineHeight: '16px' }}>
        {snapshot?.actors_visible ? <>
          {(group.actors?.length ? group.actors : mine ? [{ userId: Number(scope.split(':').at(-1)), displayName: '我' }] : []).map((actor, index) => {
            const identity = actorIdentity(actor)
            const name = identity.displayName
            return <span key={actor.userId}>{index > 0 && '、'}<button type="button" aria-label={`查看${name}的资料`} data-arkme-new-reaction={!newGroup && newActors.has(actor.userId) ? 'actor' : undefined} className={!newGroup && newActors.has(actor.userId) ? 'arkme-new-reaction' : undefined}
              onClick={event => { event.stopPropagation(); setProfileActor(identity) }}
              onPointerEnter={() => warmActorAvatar(identity)} onFocus={() => warmActorAvatar(identity)}
              style={{ ...button, background: 'transparent', border: 0, borderRadius: 0, padding: 0, color: 'inherit' }}>{name}</button></span>
          })}
          {group.count > (group.actors?.length ?? (mine ? 1 : 0)) && <button type="button" aria-label={`查看 ${group.count} 位表态者`} className={!newGroup && [...newActors].some(id => !group.actors?.some(actor => actor.userId === id)) ? 'arkme-new-reaction' : undefined}
            onClick={event => { event.stopPropagation(); void loadActors(group.key) }}
            style={{ ...button, background: 'transparent', border: 0, padding: 0, color: 'inherit' }}> 等{group.count}人</button>}
        </> : `${group.count}人`}
      </span>
    </span>})}
    {currentGroupPage && <button type="button" style={button} onClick={() => setGroupPage(undefined)}>返回</button>}
    {(currentGroupPage?.has_more ?? snapshot?.has_more) && <button type="button" disabled={groupBusy} style={button} onClick={() => void loadGroups()}>更多表态</button>}
    {groupError && <div role="alert">{groupError}</div>}
    {actorKey && snapshot?.actors_visible && actorScope.current === viewScope && <div role="region" aria-label="表态者" style={{ flexBasis: '100%', padding: 6, border: `1px solid ${c.border}`, borderRadius: 6 }}>
      <ArkmeCloseButton type="button" aria-label="关闭表态者" style={button} onClick={() => { actorAbort.current?.abort(); setActorKey(undefined); setActorBusy(false) }} />
      {actors?.items.map(actorIdentity).map(actor => <button type="button" key={actor.userId} aria-label={`查看${actor.displayName}的资料`} className={highlight?.rows.some(notice => notice.actorUserId === actor.userId && notice.selections.some(selection => selection.key === actorKey)) ? 'arkme-new-reaction' : undefined} style={{ ...button, margin: 6 }} onPointerEnter={() => warmActorAvatar(actor)} onFocus={() => warmActorAvatar(actor)} onClick={event => { event.stopPropagation(); setProfileActor(actor) }}>{actor.displayName}</button>)}
      {actorBusy && <span role="status">加载中…</span>}
      {actorError && <button type="button" style={button} onClick={() => void loadActors(actorKey)}>{actorError} · 重试</button>}
      {actors?.has_more && <button type="button" disabled={actorBusy} style={button} onClick={() => void loadActors(actorKey, true)}>更多</button>}
    </div>}
    {profileActor && snapshot?.actors_visible && <ArkmeReactionActorCard key={`${scope}:${profileActor.userId}`} scope={scope} actor={profileActor} onClose={() => setProfileActor(undefined)} />}
    {reactionPreview.error(target.id) && <div role="alert">{reactionPreview.error(target.id)}</div>}
    {onAdd && !readOnly && !snapshot?.private && <button type="button" data-arkme-reaction-toggle aria-label="继续表态" onClick={event => { event.stopPropagation(); onAdd() }}
      style={{ ...button, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, padding: 3, border: 0, borderRadius: 6, color: c.secondary, background: `color-mix(in srgb, ${c.secondary} 10%, transparent)` }}><ReactionAddIcon /></button>}
  </div>
}
