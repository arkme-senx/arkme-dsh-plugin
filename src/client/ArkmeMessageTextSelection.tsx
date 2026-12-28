import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { captureMessageTextSelection, excerptOriginalSelector } from './message-text-selection.js'
import { copyText } from './clipboard-text.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import type { ArkmeTimelineItem } from '../types.js'
import { quoteSourceContent, type ArkmeMessageQuote } from '../message-quote.js'
import type { MessageUnderline } from '../message-annotations.js'
import { captureQuoteAnchor, quoteDigest } from './message-quote-selection.js'
import { findSelectedMessageText } from './message-selection-search.js'
import { ArkmeSelectedTextReplace, type PrepareSelectedTextReplace } from './ArkmeSelectedTextReplace.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { forwardSelectedText } from './selected-text-forward.js'
import type { SelectedTextNoteQuote } from '../selected-text-note.js'
import { arkmeAuthStore } from './auth-store.js'

export interface MessageSelectionTarget {
  item: ArkmeTimelineItem; sourceRef: string
  excerptSource?:import('../record-excerpt.js').RecordExcerptSource
  excerptOrigin?:{kind:'recording'|'team_message'|'dsh'|'call';itemRef:string}
  /** Owner-local authority is never passed to ordinary Chat actions. */
  selectionDomain?: 'transcript' | 'native'
  localMarkRef?: string
  /** Team-owned selection authority; never an ordinary Chat action reference. */
  cloudMarkRef?:string
}
export function messageSelectionReference(target: MessageSelectionTarget, storage?:'local'|'cloud'): string | undefined {
  if(storage==='cloud'&&target.cloudMarkRef)return target.cloudMarkRef
  return target.localMarkRef ?? target.item.messageActionRef
}
const targets = new WeakMap<HTMLElement, { copyText: string; reply?: MessageSelectionTarget | undefined }>()
/** Current registered source is used to verify the full digest before quote navigation highlights. */
export function messageSelectionTarget(element: HTMLElement): MessageSelectionTarget | undefined { return targets.get(element)?.reply }
/** Additive registration for native Harness bodies; never replace their renderer. */
export function registerMessageTextSelectionTarget(element: HTMLElement, text: string, target: MessageSelectionTarget) {
  const entry = { copyText: text, reply: target }
  targets.set(element, entry)
  element.setAttribute('data-arkme-text-selection', '')
  return () => {
    if (targets.get(element) !== entry) return
    targets.delete(element)
    element.removeAttribute('data-arkme-text-selection')
  }
}
export function registeredMessageTargets(sourceRef: string) {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-arkme-text-selection]')).flatMap(element => {
    const target = targets.get(element)?.reply
    if (target?.sourceRef !== sourceRef || target.item.status !== 1) return []
    // Measuring skipped transcript descendants would defeat content-visibility on long days.
    if (target.selectionDomain === 'transcript' && element.checkVisibility && !element.checkVisibility({ contentVisibilityAuto: true })) return []
    return [{ element, target }]
  })
}
const targetSelector = '[data-arkme-text-selection]'
const scopeSelector = '[data-arkme-note-detail], [data-arkme-message-selection-scope]'
const excludedSelector = `input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],button,[data-arkme-mention-read],${excerptOriginalSelector}`

/** Ref registration adds no layout wrapper and no per-message document listener. */
export function useMessageTextSelectionTarget(text: string, reply?: MessageSelectionTarget) {
  const replyRef = useRef(reply)
  replyRef.current = reply
  const previous = useRef<HTMLElement | null>(null)
  return useCallback((element: HTMLElement | null) => {
    if (previous.current) {
      targets.delete(previous.current)
      previous.current.removeAttribute('data-arkme-text-selection')
    }
    previous.current = element
    if (element) {
      targets.set(element, { copyText: text, get reply() { return replyRef.current } })
      element.setAttribute('data-arkme-text-selection', '')
    }
  }, [text, reply?.sourceRef, reply?.item.itemUid, reply?.item.recordVersion, reply?.item.status, reply?.item.messageActionRef, reply?.localMarkRef])
}

export function ArkmeSelectableMessageText({ text, children, style, target }: { text: string; children: ReactNode; style?: CSSProperties; target?: MessageSelectionTarget | undefined }) {
  const ref = useMessageTextSelectionTarget(text, target)
  return <div ref={ref} data-arkme-message-content="message" style={style}>{children}</div>
}

function elementFor(node: Node | null): Element | null { return node?.nodeType === 1 ? node as Element : node?.parentElement ?? null }
function targetFor(node: Node | null): HTMLElement | undefined {
  const element = elementFor(node)
  if (element?.closest(excludedSelector)) return undefined
  const target = element?.closest<HTMLElement>(targetSelector)
  return target && targets.has(target) ? target : undefined
}

const openMarkEvent = 'arkme:open-message-mark'
/** Use the same native selection and toolbar for an existing, precisely verified mark. */
export function openMarkedMessageSelection(element: HTMLElement, range: Range, quote: ArkmeMessageQuote): boolean {
  const entry = targets.get(element)
  if (!entry?.reply || !element.isConnected) return false
  const event = new CustomEvent(openMarkEvent, { cancelable: true, detail: { element, range, quote, entry } })
  return !document.dispatchEvent(event)
}
type Snapshot = NonNullable<ReturnType<typeof captureSelection>>
function captureSelection(doc: Document) {
  const selection = doc.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return undefined
  const start = targetFor(selection.anchorNode), end = targetFor(selection.focusNode)
  if (!start || !end) return undefined
  const sameMessage = start === end
  const scope = start.closest<HTMLElement>(scopeSelector)
  if (!sameMessage && (!scope || scope !== end.closest(scopeSelector))) return undefined
  const text = captureMessageTextSelection(sameMessage ? start : scope!)
  if (!text) return undefined
  const range = selection.getRangeAt(0).cloneRange()
  const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0)
  // Anchor at the end the user just dragged, including backwards selections.
  const backwards = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
  const rect = (backwards ? rects[0] : rects.at(-1)) ?? range.getBoundingClientRect()
  if (!rect || rect.height === 0) return undefined
  return { text, whole: sameMessage ? targets.get(start)!.copyText : undefined, start, end,
    startEntry: targets.get(start), endEntry: targets.get(end), range, rect }
}

function selectedRange(selection: Selection | null): Range | undefined {
  return selection && !selection.isCollapsed && selection.rangeCount === 1 ? selection.getRangeAt(0) : undefined
}

function sameRange(previous: Range, next: Range | undefined) {
  return !!next && previous.startContainer === next.startContainer && previous.startOffset === next.startOffset
    && previous.endContainer === next.endContainer && previous.endOffset === next.endOffset
}

function stillValid(snapshot: Snapshot) {
  return snapshot.start.isConnected && snapshot.end.isConnected
    && targets.get(snapshot.start) === snapshot.startEntry && targets.get(snapshot.end) === snapshot.endEntry
}

/** Keep selection within this message's prose, excluding trailing attachment controls. */
function wholeMessageRange(element: HTMLElement): Range | undefined {
  const prose = targets.get(element)?.reply?.selectionDomain === 'native'
    ? Array.from(element.querySelectorAll<HTMLElement>('[data-arkme-quote-prose]')).flatMap(body => wholeMessageRange(body) ?? []) : []
  if (prose.length) {
    const range = element.ownerDocument.createRange()
    range.setStart(prose[0]!.startContainer, prose[0]!.startOffset)
    range.setEnd(prose[prose.length - 1]!.endContainer, prose[prose.length - 1]!.endOffset)
    return range
  }
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node instanceof Element) {
        if (node.matches(`${excludedSelector},style,script,[aria-hidden="true"]`)) return NodeFilter.FILTER_REJECT
        return node.matches('br,img[data-arkme-rich-emoji]') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      }
      return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    },
  })
  const first = walker.nextNode()
  if (!first) return undefined
  let last = first, next: Node | null
  while ((next = walker.nextNode())) last = next
  const range = element.ownerDocument.createRange()
  range.setStartBefore(first)
  range.setEndAfter(last)
  return range
}

/** One host per product surface; only explicitly registered message bodies participate. */
export function ArkmeMessageTextSelectionToolbar({ replySourceRef, onReply, replyLabel = '回复', onUnderline, getMarks, onRemoveMark, markStorage, markScopeControl, onMarkStorageChange, markAudience = 'self', canMark: canMarkTarget, canReplace, prepareReplace, selectionDomain, getViewport, selfNote }: {
  selfNote?: { sourceLabel: string; accountKey?: string } | undefined
  /** Embedded native chat may occupy only part of a full-window clipped iframe. */
  getViewport?: (() => { left: number; right: number; top: number; bottom: number }) | undefined
  selectionDomain?: 'transcript' | 'native' | undefined
  replySourceRef?: string | undefined
  markStorage?: 'local' | 'cloud' | undefined
  markScopeControl?: ReactNode
  onMarkStorageChange?: ((storage: 'local' | 'cloud') => void) | undefined
  markAudience?: 'self' | 'conversation' | undefined
  replyLabel?: string | undefined
  onReply?: ((target: MessageSelectionTarget, quote: ArkmeMessageQuote) => void) | undefined
  onUnderline?: ((target: MessageSelectionTarget, quote: ArkmeMessageQuote) => Promise<string | undefined>) | undefined
  getMarks?: ((target: MessageSelectionTarget) => MessageUnderline[]) | undefined
  onRemoveMark?: ((target: MessageSelectionTarget, mark: MessageUnderline) => Promise<string | undefined>) | undefined
  canMark?: ((target: MessageSelectionTarget) => boolean) | undefined
  canReplace?: ((target: MessageSelectionTarget) => boolean) | undefined
  prepareReplace?: PrepareSelectedTextReplace | undefined
} = {}) {
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const accountKey = selfNote?.accountKey ?? (auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : '')
  const [selfController, setSelfController] = useState<AbortController>()
  useEffect(() => {
    const controller = new AbortController()
    setSelfController(controller)
    return () => controller.abort()
  }, [accountKey, replySourceRef])
  const [forwardFeedback, setForwardFeedback] = useState<{ text: string; failed: boolean }>()
  useEffect(() => { setForwardFeedback(undefined) }, [accountKey, replySourceRef])
  useEffect(() => {
    if (!forwardFeedback) return
    const timer = setTimeout(() => setForwardFeedback(undefined), 3500)
    return () => clearTimeout(timer)
  }, [forwardFeedback])
  const forwarding = useRef<Snapshot>()
  const [replacing, setReplacing] = useState<{ target: MessageSelectionTarget; quote: ArkmeMessageQuote; rect: DOMRect }>()
  const [verified, setVerified] = useState<{ snapshot: Snapshot; quote: ArkmeMessageQuote }>()
  const [snapshot, setRenderedSnapshot] = useState<Snapshot>()
  const current = useRef<Snapshot>()
  const setSnapshot = useCallback((next: Snapshot | undefined) => {
    current.current = next
    setRenderedSnapshot(next)
  }, [])
  const [notice, setNotice] = useState('')
  const [markScopeOpen, setMarkScopeOpen] = useState(false)
  const markScopeMenu = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const toolbar = useRef<HTMLDivElement>(null)
  const anchors = useRef(new WeakMap<Snapshot, { source: string; quote: ArkmeMessageQuote }>())
  useEffect(() => {
    let dragging = false
    let rangeBeforeMouseDown: Range | undefined
    const insideToolbar = (target: EventTarget | null) => target instanceof Node
      && (toolbar.current?.contains(target) || markScopeMenu.current?.contains(target))
    const dismiss = () => { setSnapshot(undefined) }
    const scroll = (event: Event) => { if (!insideToolbar(event.target)) dismiss() }
    const capture = () => { const next = captureSelection(document); return next && next.startEntry?.reply?.selectionDomain === selectionDomain && (selectionDomain === undefined || next.startEntry?.reply?.sourceRef === replySourceRef) ? next : undefined }
    const show = () => { setNotice(''); setSnapshot(capture()) }
    const down = (event: MouseEvent) => {
      if (insideToolbar(event.target)) return
      dragging = event.button === 0
      rangeBeforeMouseDown = dragging && !targetFor(event.target as Node) ? selectedRange(document.getSelection())?.cloneRange() : undefined
      dismiss()
    }
    const up = (event: MouseEvent) => {
      if (insideToolbar(event.target)) return
      dragging = false
      const previousRange = rangeBeforeMouseDown
      rangeBeforeMouseDown = undefined
      if (event.button !== 0 || elementFor(event.target as Node)?.closest(`${excludedSelector},a,[role="link"]`)) return
      // An outside click on non-selectable UI can leave the old browser selection intact.
      if (previousRange && sameRange(previousRange, selectedRange(document.getSelection()))) return
      show()
    }
    const context = (event: MouseEvent) => {
      const clicked = targetFor(event.target as Node)
      if (!clicked) return
      const next = capture()
      if (!next || !next.range.intersectsNode(clicked)) return
      event.preventDefault()
      event.stopPropagation()
      setNotice(''); setSnapshot(next)
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && current.current) {
        if (markScopeMenu.current) return // The native menu consumes the first Escape.
        event.preventDefault(); event.stopPropagation(); dismiss()
      }
    }
    const keyup = (event: KeyboardEvent) => {
      if (event.shiftKey && /^(Arrow|Home|End)/u.test(event.key)) show()
    }
    const selectionChanged = () => {
      if (dragging || insideToolbar(document.activeElement)) return
      const range = selectedRange(document.getSelection())
      if (current.current && !sameRange(current.current.range, range)) dismiss()
    }
    document.addEventListener('mousedown', down, true)
    document.addEventListener('mouseup', up)
    document.addEventListener('contextmenu', context, true)
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('keyup', keyup)
    document.addEventListener('selectionchange', selectionChanged)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('mouseup', up)
      document.removeEventListener('contextmenu', context, true)
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('keyup', keyup)
      document.removeEventListener('selectionchange', selectionChanged)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [selectionDomain, replySourceRef, setSnapshot])
  useEffect(() => { setMarkScopeOpen(false) }, [snapshot])
  useEffect(() => {
    const open = (event: Event) => {
      const { element, range, quote, entry } = (event as CustomEvent<{ element: HTMLElement; range: Range; quote: ArkmeMessageQuote; entry: ReturnType<typeof targets.get> }>).detail
      if (!entry?.reply || entry.reply.sourceRef !== replySourceRef || targets.get(element) !== entry || !element.isConnected) return
      const selection = document.getSelection()
      if (!selection) return
      selection.removeAllRanges(); selection.addRange(range)
      const next = captureSelection(document)
      if (!next || next.start !== element || next.end !== element) return
      event.preventDefault()
      anchors.current.set(next, { source: JSON.stringify([quoteSourceContent(entry.reply.item), entry.reply.item.recordVersion]), quote })
      setNotice(''); setSnapshot(next); setVerified({ snapshot: next, quote })
    }
    document.addEventListener(openMarkEvent, open)
    return () => document.removeEventListener(openMarkEvent, open)
  }, [replySourceRef, setSnapshot])
  useEffect(() => {
    if (!snapshot || !getMarks || snapshot.start !== snapshot.end) return
    const target = snapshot.startEntry?.reply
    if (!target || target.sourceRef !== replySourceRef) return
    let disposed = false
    void (async () => {
      try {
        const source = JSON.stringify([quoteSourceContent(target.item), target.item.recordVersion])
        const cached = anchors.current.get(snapshot)
        const quote = cached?.source === source ? cached.quote : {
          ...captureQuoteAnchor(snapshot.start, snapshot.range, snapshot.text, target.item), sourceDigest: await quoteDigest(target.item),
        }
        if (disposed || current.current !== snapshot || !stillValid(snapshot)) return
        anchors.current.set(snapshot, { source, quote }); setVerified({ snapshot, quote })
      } catch { /* Copy remains available when the source cannot be precisely anchored. */ }
    })()
    return () => { disposed = true }
  }, [snapshot, replySourceRef, !!getMarks])
  useEffect(() => {
    if (!snapshot) return
    const observer = new MutationObserver(() => {
      if (current.current === snapshot && !stillValid(snapshot)) setSnapshot(undefined)
    })
    const scopedRoots = new Set<HTMLElement>()
    const ancestorRoots = new Set<HTMLElement>()
    let hasNarrowContainer = false
    for (const node of [snapshot.start, snapshot.end]) {
      const container = node.closest<HTMLElement>(scopeSelector)
        ?? (node.parentElement && node.parentElement !== document.body && node.parentElement !== document.documentElement
          ? node.parentElement
          : null)
      if (container && container !== document.body && container !== document.documentElement) {
        hasNarrowContainer = true
        scopedRoots.add(container)
        let ancestor = container.parentElement
        while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
          ancestorRoots.add(ancestor)
          ancestor = ancestor.parentElement
        }
        if (ancestor === document.body) {
          // Only watch direct children so removal of the container itself dismisses the toolbar without subtree churn.
          observer.observe(document.body, { childList: true, subtree: false })
        }
      }
    }
    if (hasNarrowContainer) {
      for (const root of scopedRoots) {
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-arkme-text-selection'] })
      }
      for (const ancestor of ancestorRoots) {
        if (!scopedRoots.has(ancestor)) observer.observe(ancestor, { childList: true, subtree: false })
      }
    } else {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-arkme-text-selection'] })
    }
    return () => observer.disconnect()
  }, [snapshot, setSnapshot])
  useLayoutEffect(() => {
    if (!snapshot || !toolbar.current) return
    const element = toolbar.current
    const reposition = () => {
      const viewport = getViewport?.() ?? { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight }
      element.style.maxWidth = `${Math.max(80, viewport.right - viewport.left - 16)}px`
      const box = element.getBoundingClientRect(), rect = snapshot.rect
      const left = Math.max(viewport.left + 8, Math.min(viewport.right - box.width - 8, rect.right - box.width))
      const preferredTop = rect.top - box.height - 8 >= viewport.top + 8 ? rect.top - box.height - 8 : rect.bottom + 8
      const top = Math.max(viewport.top + 8, Math.min(viewport.bottom - box.height - 8, preferredTop))
      setPosition(previous => previous.left === left && previous.top === top ? previous : { left, top })
    }
    reposition()
    // Realtime authors can resize an open menu without changing its selection.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(reposition)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [snapshot, notice, verified, getViewport])
  if (typeof document === 'undefined') return null
  if (replacing && prepareReplace) return <ArkmeSelectedTextReplace key={`${replacing.target.sourceRef}:${replacing.target.item.itemUid}`}
    {...replacing} prepare={prepareReplace} onClose={() => setReplacing(undefined)} />
  if (!snapshot) return forwardFeedback ? createPortal(<div role={forwardFeedback.failed ? 'alert' : 'status'}
    style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 12000, padding: '8px 14px', borderRadius: 8,
      background: arkmeTheme.menu, color: forwardFeedback.failed ? arkmeTheme.danger : arkmeTheme.text, boxShadow: arkmeTheme.shadow }}>
    {forwardFeedback.text}
  </div>, document.body) : null
  const replyTarget = snapshot.start === snapshot.end ? snapshot.startEntry?.reply : undefined
  const quote = verified?.snapshot === snapshot ? verified.quote : undefined
  const marks = quote && replyTarget ? (getMarks?.(replyTarget) ?? []).filter(mark => mark.state === 'available'
    && mark.anchor?.sourceDigest === quote.sourceDigest && mark.anchor!.start < quote.end && mark.anchor!.end > quote.start) : []
  // A partial overlap is not permission to delete a larger mark. Cancel only an exact selection.
  const ownMark = marks.find(mark => mark.mine && mark.anchor!.start === quote?.start && mark.anchor!.end === quote?.end)
  const authors = [...new Set(marks.map(mark => mark.mine ? '你' : mark.actorName))]
  const canMark = !!onUnderline && replyTarget?.sourceRef === replySourceRef && replyTarget?.item.status === 1 && (!canMarkTarget || canMarkTarget(replyTarget))
  const chooseMarkScope = canMark && !!onMarkStorageChange
  const localScope = chooseMarkScope && markStorage === 'local'
  const markLabel = ownMark ? localScope ? '取消标记（仅此电脑）' : '取消标记'
    : localScope ? '标记（仅此电脑）' : chooseMarkScope && markAudience === 'conversation' ? '共享标记' : '标记'
  const cloudScopeLabel = markAudience === 'conversation' ? '会话成员可见' : '在我的设备间同步'
  const scopeLabel = markStorage === 'local' ? '仅此电脑可见' : cloudScopeLabel
  const removeMark = async () => {
    if (!ownMark || !onRemoveMark || !replyTarget || !stillValid(snapshot)) return
    try {
      const message = await onRemoveMark(replyTarget, ownMark)
      if (current.current !== snapshot) return
      if (message) { setNotice(message); return }
      document.getSelection()?.removeAllRanges(); setSnapshot(undefined)
    } catch (error) { if (current.current === snapshot) setNotice(error instanceof Error ? error.message : '取消标记失败，请重试') }
  }
  const canReply = !!onReply && !!replyTarget && replyTarget.sourceRef === replySourceRef
    && replyTarget.item.status === 1 && (!!replyTarget.item.messageActionRef || !!replyTarget.cloudMarkRef
      || (selectionDomain === 'native' && !!replyTarget.localMarkRef))
  const canForward = !!selfNote && !!accountKey && !!replyTarget && replyTarget.item.status === 1 && replyTarget.sourceRef === replySourceRef
  const find = () => {
    if (!stillValid(snapshot) || !replySourceRef) return
    if (!findSelectedMessageText(replySourceRef, snapshot.text)) { setNotice('当前对话暂不支持查找'); return }
    document.getSelection()?.removeAllRanges(); setSnapshot(undefined)
  }
  const replace = async () => {
    if (!replyTarget || replyTarget.sourceRef !== replySourceRef || !canReplace?.(replyTarget) || !prepareReplace || !stillValid(snapshot)) return
    try {
      const item = { ...replyTarget.item }, source = quoteSourceContent(item)
      const anchor = { ...captureQuoteAnchor(snapshot.start, snapshot.range, snapshot.text, item), sourceDigest: await quoteDigest(item) }
      if (!stillValid(snapshot) || current.current !== snapshot || quoteSourceContent(snapshot.startEntry!.reply!.item) !== source) return
      setReplacing({ target: { ...replyTarget, item }, quote: anchor, rect: snapshot.rect })
      document.getSelection()?.removeAllRanges(); setSnapshot(undefined)
    } catch (error) {
      if (current.current === snapshot) setNotice(error instanceof Error ? error.message : tr('无法读取选区，请重新选择'))
    }
  }
  const runQuoteAction = async (action: 'reply' | 'mark' | 'forward') => {
    if (!replyTarget || replyTarget.sourceRef !== replySourceRef || current.current !== snapshot || !stillValid(snapshot)) return
    if (action === 'reply' && !canReply) return
    const forwardSignal = action === 'forward' ? selfController?.signal : undefined
    if (action === 'forward') {
      if (!canForward || !forwardSignal || forwardSignal.aborted || forwarding.current === snapshot) return
      forwarding.current = snapshot
      setForwardFeedback(undefined)
      setNotice('')
    }
    try {
      const sourceItem = replyTarget.item
      const source = JSON.stringify([quoteSourceContent(sourceItem), sourceItem.recordVersion])
      const cached = anchors.current.get(snapshot)
      // A background presentation refresh can replace text nodes while the same menu is open.
      // Reuse only an already verified anchor for the exact same source content/version.
      const quote = cached?.source === source ? cached.quote : {
        ...captureQuoteAnchor(snapshot.start, snapshot.range, snapshot.text, sourceItem),
        sourceDigest: await quoteDigest(sourceItem),
      }
      const freshTarget = snapshot.startEntry?.reply
      // Presentation objects can be replaced by receipt/annotation refreshes.
      // Validate identity, authority and content instead of object allocation.
      if (!stillValid(snapshot) || current.current !== snapshot || !freshTarget
        || freshTarget.sourceRef !== replyTarget.sourceRef || messageSelectionReference(freshTarget) !== messageSelectionReference(replyTarget)
        || freshTarget.item.itemUid !== sourceItem.itemUid || freshTarget.item.status !== 1
        || JSON.stringify([quoteSourceContent(freshTarget.item), freshTarget.item.recordVersion]) !== source) return
      anchors.current.set(snapshot, { source, quote })
      if (action === 'mark') {
        if (canMarkTarget && !canMarkTarget(freshTarget)) return
        const message = await onUnderline?.(freshTarget, quote)
        if (current.current !== snapshot) return
        if (message) { setNotice(message); return }
      } else if (action === 'forward') {
        if (!selfNote || !forwardSignal || forwardSignal.aborted) return
        const frozen: SelectedTextNoteQuote = {
          version: 1, sourceSelection:{projection:quote.projection,source_digest:quote.sourceDigest,start:quote.start,end:quote.end,...(quote.recordVersion===undefined?{}:{record_version:quote.recordVersion})},sourceLabel: selfNote.sourceLabel, senderName: freshTarget.item.senderName || '原作者',
          sourceAtMillis: freshTarget.item.sendAtMillis || 0, text: quote.text,...(freshTarget.excerptOrigin?{origin:freshTarget.excerptOrigin}:{}),...((freshTarget.excerptSource??freshTarget.item.excerptSource)?{source:(freshTarget.excerptSource??freshTarget.item.excerptSource)!}:{}),
        }
        // A synchronous refusal leaves the current selection available for retry.
        const request = forwardSelectedText(accountKey, frozen, forwardSignal)
        setSnapshot(undefined)
        document.getSelection()?.removeAllRanges()
        try {
          const result = await request
          if (!forwardSignal.aborted && forwarding.current === snapshot && result.completed) {
            setForwardFeedback({ text: tr('已转发'), failed: false })
          }
        } catch (error) {
          if (!forwardSignal.aborted && forwarding.current === snapshot && !current.current) {
            setForwardFeedback({ text: error instanceof Error ? error.message : tr('转发失败，请重新选择'), failed: true })
          }
        }
        return
      } else onReply!(freshTarget, quote)
      document.getSelection()?.removeAllRanges()
      setSnapshot(undefined)
    } catch (error) {
      if (current.current === snapshot && !forwardSignal?.aborted) {
        const fallback = action === 'forward' ? tr('转发失败，请重试') : tr('引用失败，请重新选择')
        setNotice(error instanceof Error ? error.message : fallback)
      }
    } finally {
      if (action === 'forward' && forwarding.current === snapshot) forwarding.current = undefined
    }
  }
  const copy = async (value: string) => {
    if (!stillValid(snapshot)) { setSnapshot(undefined); return }
    try {
      await copyText(value)
      if (current.current === snapshot) setSnapshot(undefined)
    } catch {
      if (current.current === snapshot) setNotice(tr('复制失败，请重试'))
    }
  }
  const selectAll = () => {
    if (!stillValid(snapshot)) { setSnapshot(undefined); return }
    const range = wholeMessageRange(snapshot.start)
    const selection = snapshot.start.ownerDocument.getSelection()
    if (!range || !selection) return
    selection.removeAllRanges()
    selection.addRange(range)
    const next = captureSelection(snapshot.start.ownerDocument)
    // Keep the menu beside the user's initial selection, even for a long message.
    setNotice('')
    setSnapshot(next ? { ...next, rect: snapshot.rect } : undefined)
  }
  return createPortal(<div ref={toolbar} role="toolbar" aria-label={tr('选中文字操作')}
    data-arkme-text-selection-toolbar
    onFocus={() => queueMicrotask(() => {
      // Native menu keyboard focus must keep the original prose selection visible.
      if (current.current !== snapshot || !stillValid(snapshot)) return
      const selection = document.getSelection()
      if (selection?.isCollapsed) {
        selection.removeAllRanges(); selection.addRange(snapshot.range)
      }
    })}
    onPointerDown={event => { event.preventDefault(); event.stopPropagation() }}
    onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
    onClick={event => event.stopPropagation()}
    style={{ position: 'fixed', ...position, zIndex: 12000, display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 2,
      maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)', padding: 4, borderRadius: 9, border: `1px solid ${arkmeTheme.border}`,
      background: arkmeTheme.menu, color: arkmeTheme.text, boxShadow: arkmeTheme.shadow, userSelect: 'none' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
    <button type="button" style={buttonStyle} onClick={() => { void copy(snapshot.text) }}>{tr('复制')}</button>
    {snapshot.whole !== undefined && snapshot.whole !== '' && <>
      <span aria-hidden style={{ width: 1, height: 14, background: arkmeTheme.border }} />
      <button type="button" style={buttonStyle} onClick={selectAll}>{tr('全选')}</button>
    </>}
    {canMark && <span style={{ display: 'inline-flex', alignItems: 'center' }}><button type="button" aria-pressed={!!ownMark} disabled={!!ownMark?.pending}
      title={ownMark ? `取消你对“${ownMark.anchor!.text}”的标记` : undefined}
      style={{ ...buttonStyle, ...(ownMark ? { color: arkmeTheme.info, background: arkmeTheme.active } : {}) }}
      onClick={() => { void (ownMark && onRemoveMark ? removeMark() : runQuoteAction('mark')) }}>{ownMark && <span aria-hidden>✓ </span>}{tr(markLabel)}</button>
      {chooseMarkScope && <><style>{'[data-arkme-mark-scope-menu] { z-index: 12001; }'}</style><ArkmeActionMenu open={markScopeOpen} label={tr('标记范围')} autoFocus
        onClose={() => setMarkScopeOpen(false)} selectedIds={[markStorage ?? 'cloud']}
        anchor={<button type="button" aria-label={tr('标记范围')} aria-haspopup="menu" aria-expanded={markScopeOpen}
          title={tr('标记范围：{v0}', { v0: tr(scopeLabel) })} style={{ ...buttonStyle, padding: '6px 5px' }}
          onClick={() => setMarkScopeOpen(value => !value)}><span aria-hidden>▾</span></button>}
        actions={(['cloud', 'local'] as const).map(storage => ({ id: storage,
          label: <span ref={node => {
            const menu = node?.closest<HTMLElement>('[role="menu"]') ?? null
            markScopeMenu.current = menu
            menu?.setAttribute('data-arkme-mark-scope-menu', '')
          }}>{tr(storage === 'cloud' ? cloudScopeLabel : '仅此电脑可见')}</span>,
          onSelect: () => { setMarkScopeOpen(false); onMarkStorageChange(storage) },
        }))} /></>}
    </span>}
    {replySourceRef && snapshot.startEntry?.reply?.sourceRef === replySourceRef && snapshot.endEntry?.reply?.sourceRef === replySourceRef
      && <button type="button" style={buttonStyle} onClick={find}>{tr('查找')}</button>}
    {prepareReplace && replyTarget && replyTarget.sourceRef === replySourceRef && canReplace?.(replyTarget)
      && <button type="button" style={buttonStyle} onClick={() => { void replace() }}>{tr('替换')}</button>}
    {canReply && <button type="button" style={buttonStyle} onClick={() => { void runQuoteAction('reply') }}>{tr(replyLabel)}</button>}
    {canForward && <button type="button" style={buttonStyle} onClick={() => { void runQuoteAction('forward') }}>{tr('转发')}</button>}
    </div>
    {canMark && markScopeControl}
    {(authors.length > 0 || (markStorage === 'local' && !onMarkStorageChange && canMark)) && <div data-arkme-mark-authors tabIndex={0} aria-label="标记作者" style={{ padding: '2px 9px 4px', fontSize: 11, color: arkmeTheme.secondary, minHeight: 0, maxHeight: 'min(160px, 35vh)', overflowY: 'auto', overflowWrap: 'anywhere' }}>{authors.length > 0 ? `${authors.join('、')}标记了选区中的内容` : ''}{markStorage === 'local' && !onMarkStorageChange ? `${authors.length > 0 ? ' · ' : ''}仅本机` : ''}</div>}
    {notice && <span role="alert" style={{ fontSize: 12, color: arkmeTheme.danger }}>{notice}</span>}
  </div>, document.body)
}

const buttonStyle: CSSProperties = { border: 0, borderRadius: 5, padding: '6px 9px', background: 'transparent', color: 'inherit',
  font: 'inherit', fontSize: 12, lineHeight: '18px', whiteSpace: 'nowrap', cursor: 'pointer' }
