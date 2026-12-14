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
  let sequence = 0
  for (const row of viewport.querySelectorAll<HTMLElement>('[data-arkme-read-sequence]')) {
    const candidate = Number(row.dataset.arkmeReadSequence)
    if (!Number.isSafeInteger(candidate) || candidate <= sequence) continue
    const rect = row.getBoundingClientRect()
    if (rect.bottom > rect.top && rect.bottom > top && rect.bottom <= bottom + 0.5) sequence = candidate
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

  const sampleCurrentViewport = useCallback((): void => {
    const node = viewport.current
    if (!scope || !node || !arkmeVisibleReadIntentAllowed(node.ownerDocument)) return
    const sequence = visibleMessageReadSequence(node, loadedTailSequence)
    if (sequence <= 0) return
    const current = pendingObservedRef.current
    pendingObservedRef.current = {
      scope,
      sequence: current?.scope === scope ? Math.max(current.sequence, sequence) : sequence,
      onRead: onReadRef.current,
    }
  }, [scope, viewport, loadedTailSequence])

  const flushPendingObserved = useCallback((): void => {
    const pending = pendingObservedRef.current
    if (!scope || pending?.scope !== scope) return
    pendingObservedRef.current = undefined
    if (pending.sequence > 0) pending.onRead(pending.sequence)
  }, [scope])

  const scheduleMeasure = useConversationScrollFrame(scope ?? '', () => {
    sampleCurrentViewport()
    flushPendingObserved()
  })

  const measure = useCallback(() => {
    sampleCurrentViewport()
    scheduleMeasure()
  }, [sampleCurrentViewport, scheduleMeasure])

  useLayoutEffect(() => { if (scope && viewport.current) measure() }, [scope, rows, measure, viewport, loadedTailSequence])
  // Flush any synchronously sampled visibility for the outgoing conversation before switching away,
  // avoiding lost read intent when useConversationScrollFrame cancels a pending rAF without touching replacement DOM.
  useLayoutEffect(() => {
    if (!scope) return
    return () => { flushPendingObserved() }
  }, [scope, flushPendingObserved])

  const node = viewport.current
  const list = content.current
  useEffect(() => {
    if (!scope || typeof window === 'undefined' || typeof document === 'undefined') return
    const stop = subscribeArkmeReadIntentAvailability(measure)
    window.addEventListener?.('focus', measure)
    document.addEventListener?.('visibilitychange', measure)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (viewport.current) observer?.observe(viewport.current)
    if (content.current) observer?.observe(content.current)
    return () => {
      stop()
      observer?.disconnect()
      window.removeEventListener?.('focus', measure)
      document.removeEventListener?.('visibilitychange', measure)
    }
  }, [scope, node, list, viewport, content, measure])
  return measure
}
