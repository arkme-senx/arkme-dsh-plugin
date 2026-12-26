// PARITY_SPEC: docs/feature-parity/desktop-proxy-im-latency.md (跨端对齐必读：高延迟/全局代理下的传输连接复用、SSE续传与未读即时消除约定)
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useConversationScrollFrame } from './conversation-scroll-frame.js'
import { arkmeVisibleReadIntentAllowed, subscribeArkmeReadIntentAvailability } from './read-intent-visibility.js'

/** Only committed message rows can advance a read cursor. The list tail can contain other UI. */
export function visibleMessageReadSequence(viewport: HTMLElement, loadedTailSequence = 0): number {
  if (viewport.clientHeight <= 0) return 0
  const bounds = viewport.getBoundingClientRect()
  const top = Math.max(bounds.top + (viewport.clientTop || 0), 0)
  const bottom = Math.min(bounds.top + (viewport.clientTop || 0) + viewport.clientHeight, viewport.ownerDocument?.defaultView?.innerHeight ?? Infinity)
  if (bottom <= top) return 0
  // Offscreen chunks may be unmounted; the caller supplies the confirmed readable window's frontier.
  if (Number.isSafeInteger(loadedTailSequence) && loadedTailSequence > 0 && bottom - top >= viewport.clientHeight - 0.5
    && viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 0.5) return loadedTailSequence
  const viewportHeight = bottom - top
  let sequence = 0
  for (const row of viewport.querySelectorAll<HTMLElement>('[data-arkme-read-sequence]')) {
    const candidate = Number(row.dataset.arkmeReadSequence)
    if (!Number.isSafeInteger(candidate) || candidate <= sequence) continue
    const rect = row.getBoundingClientRect()
    const rowHeight = rect.bottom - rect.top
    if (rowHeight <= 0) continue
    const bottomVisible = rect.bottom > top && rect.bottom <= bottom + 0.5
    // Tall/clipped messages (e.g. long articles, tall images, multi-quote replies) can exceed or
    // fill the viewport so their bottom edge sits below the fold while the user is reading them.
    const overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top)
    const tallMostlyVisible = rowHeight >= viewportHeight * 0.75
      && overlap >= Math.min(rowHeight, viewportHeight) * 0.5
    if (bottomVisible || tallMostlyVisible) sequence = candidate
  }
  return sequence
}

export function useVisibleMessageRead(
  scope: string | undefined,
  viewport: RefObject<HTMLElement>,
  content: RefObject<HTMLElement>,
  rows: readonly unknown[] | undefined,
  onRead: (sequence: number) => void,
  loadedTailSequence = 0,
): () => void {
  const onReadRef = useRef(onRead)
  onReadRef.current = onRead
  const pendingObservedRef = useRef<{ scope: string; sequence: number; onRead: (sequence: number) => void } | undefined>()
  const previousScopeRef = useRef<string | undefined>(undefined)

  const clearPendingForScope = useCallback((targetScope: string | undefined): void => {
    if (targetScope !== undefined && pendingObservedRef.current?.scope === targetScope) {
      pendingObservedRef.current = undefined
    }
  }, [])

  // Returns true when scope/DOM is mounted and foreground read intent is allowed (even if no row is readable yet).
  const sampleCurrentViewport = useCallback((): boolean => {
    const node = viewport.current
    if (!scope || !node) return false
    if (!arkmeVisibleReadIntentAllowed(node.ownerDocument)) {
      clearPendingForScope(scope)
      return false
    }
    const sequence = visibleMessageReadSequence(node, loadedTailSequence)
    if (sequence <= 0) return true
    const current = pendingObservedRef.current
    pendingObservedRef.current = {
      scope,
      sequence: current?.scope === scope ? Math.max(current.sequence, sequence) : sequence,
      onRead: onReadRef.current,
    }
    return true
  }, [scope, viewport, loadedTailSequence, clearPendingForScope])

  const flushPendingForScope = useCallback((targetScope: string | undefined): void => {
    const pending = pendingObservedRef.current
    if (!targetScope || pending?.scope !== targetScope) return
    pendingObservedRef.current = undefined
    const ownerDoc = viewport.current?.ownerDocument ?? (typeof document === 'undefined' ? undefined : document)
    if (ownerDoc !== undefined && !arkmeVisibleReadIntentAllowed(ownerDoc)) return
    if (pending.sequence > 0) pending.onRead(pending.sequence)
  }, [viewport])

  const scheduleMeasure = useConversationScrollFrame(scope ?? '', () => {
    if (!sampleCurrentViewport()) return
    flushPendingForScope(scope)
  })

  const measure = useCallback(() => {
    if (!sampleCurrentViewport()) return
    scheduleMeasure()
  }, [sampleCurrentViewport, scheduleMeasure])

  // Flush synchronously sampled visibility ONLY on active conversation switches (chat:A -> chat:B)
  // before the replacement conversation cancels the pending rAF, without touching replacement DOM.
  // Transitioning to inactive (scope -> undefined) drops pending intent instead of marking read.
  useLayoutEffect(() => {
    const previousScope = previousScopeRef.current
    previousScopeRef.current = scope
    if (previousScope !== undefined && previousScope !== scope) {
      if (scope !== undefined) flushPendingForScope(previousScope)
      else clearPendingForScope(previousScope)
    }
  }, [scope, flushPendingForScope, clearPendingForScope])

  useLayoutEffect(() => { if (scope && viewport.current) measure() }, [scope, rows, measure, viewport, loadedTailSequence])

  const node = viewport.current
  const list = content.current
  useEffect(() => {
    if (!scope || typeof window === 'undefined' || typeof document === 'undefined') return
    const handleBlur = () => { clearPendingForScope(scope) }
    const stop = subscribeArkmeReadIntentAvailability(measure)
    window.addEventListener?.('focus', measure)
    window.addEventListener?.('blur', handleBlur)
    document.addEventListener?.('visibilitychange', measure)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (viewport.current) observer?.observe(viewport.current)
    if (content.current) observer?.observe(content.current)
    return () => {
      stop()
      observer?.disconnect()
      window.removeEventListener?.('focus', measure)
      window.removeEventListener?.('blur', handleBlur)
      document.removeEventListener?.('visibilitychange', measure)
    }
  }, [scope, node, list, viewport, content, measure, clearPendingForScope])
  return measure
}
