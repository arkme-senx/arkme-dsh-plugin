import { MAX_ACTIVE_TIMELINE_TOKENS } from './unified-timeline-window.js'

export type ConversationHistoryPreloadProgress = number | readonly number[]

function hasPreloadProgress(
  previous: ConversationHistoryPreloadProgress | undefined,
  next: ConversationHistoryPreloadProgress | undefined,
): boolean {
  if (previous === undefined || next === undefined) return false
  if (typeof next === 'number') return typeof previous === 'number' && next > previous
  return Array.isArray(previous) && next.some((value, index) => value > (previous[index] ?? 0))
}

const PRELOAD_NO_GROWTH_RECOVERY_MS = 3_000

export class ConversationHistoryPreload {
  private readonly requested = new Set<string>()
  private lastHeight: number | undefined
  private lastProgress: ConversationHistoryPreloadProgress | undefined
  private noGrowth = 0
  private blockedAt: number | undefined

  leaveThreshold(): void {
    this.requested.clear()
    this.lastHeight = undefined
    this.lastProgress = undefined
    this.noGrowth = 0
    this.blockedAt = undefined
  }

  isBlocked(cursor?: string): boolean {
    return this.blockedAt !== undefined
      || this.requested.size >= MAX_ACTIVE_TIMELINE_TOKENS
      || (cursor !== undefined && this.requested.has(cursor))
  }

  shouldRequest(cursor: string, scrollHeight: number, progress?: ConversationHistoryPreloadProgress, nowMillis = Date.now()): boolean {
    if (this.blockedAt !== undefined && nowMillis - this.blockedAt >= PRELOAD_NO_GROWTH_RECOVERY_MS) {
      this.noGrowth = 0
      this.blockedAt = undefined
    }
    if (this.requested.has(cursor) || this.requested.size >= MAX_ACTIVE_TIMELINE_TOKENS) return false
    // Filtered or overlapping pages may advance the cursor without extending the view.
    // Short or virtualized lists can load real rows without increasing scrollHeight.
    const grew = this.lastHeight === undefined || scrollHeight > this.lastHeight
      || hasPreloadProgress(this.lastProgress, progress)
    const noGrowth = grew ? 0 : this.noGrowth + 1
    if (noGrowth >= 2) {
      this.blockedAt ??= nowMillis
      return false
    }
    this.noGrowth = noGrowth
    this.blockedAt = undefined
    this.lastHeight = scrollHeight
    this.lastProgress = Array.isArray(progress) ? [...progress] : progress
    this.requested.add(cursor)
    return true
  }
}

export function observeConversationHistory(root: HTMLElement, sentinel: HTMLElement, onIntersection: (near: boolean) => void, edge: 'top' | 'bottom' = 'top'): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {}
  let observer: IntersectionObserver | undefined
  let currentHeight = 0
  let disposed = false
  const observe = () => {
    if (disposed || root.clientHeight === currentHeight) return
    currentHeight = root.clientHeight
    observer?.disconnect()
    observer = undefined
    if (currentHeight <= 0) return
    const next = new IntersectionObserver(([entry]) => {
      if (!disposed && observer === next) onIntersection(entry?.isIntersecting === true)
    }, { root, rootMargin: edge === 'top' ? `${currentHeight * 2}px 0px 0px` : `0px 0px ${currentHeight * 2}px` })
    observer = next
    next.observe(sentinel)
  }
  observe()
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(observe)
  resize?.observe(root)
  return () => { disposed = true; observer?.disconnect(); resize?.disconnect() }
}
