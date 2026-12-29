export const ARKO_BOTTOM_FOLLOW_THRESHOLD_PX = 80

export interface ArkoScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface ArkoScrollSnapRecord {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface ArkoScrollDecision {
  followTail: boolean
  resnapToBottom: boolean
  clearProgrammaticSnap: boolean
}

export function isNearArkoBottom(
  metrics: ArkoScrollMetrics,
  thresholdPx = ARKO_BOTTOM_FOLLOW_THRESHOLD_PX,
): boolean {
  return metrics.scrollHeight - metrics.clientHeight - metrics.scrollTop < thresholdPx
}

export function readArkoScrollMetrics(node: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>): ArkoScrollMetrics {
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }
}

export function snapArkoViewportToBottom(
  node: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
): ArkoScrollSnapRecord {
  node.scrollTop = node.scrollHeight
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }
}

/**
 * Evaluate a `scroll` event on an Arko message viewport.
 *
 * Programmatic bottom-snaps and virtual-list synthetic `scroll` events (such as
 * `WindowedTimelineRows` dispatching `new Event('scroll')` right after images,
 * Markdown, or newly mounted chunks expand `scrollHeight`) must not disengage
 * an active `followTail` state when `scrollTop` never moved away from the last
 * programmatic bottom position. Any genuine user scroll away from the bottom
 * immediately disengages `followTail`.
 */
export function evaluateArkoViewportScroll(input: {
  metrics: ArkoScrollMetrics
  inHistoryWindow: boolean
  wasFollowingTail: boolean
  pendingBottomSnap: boolean
  lastProgrammaticSnap: ArkoScrollSnapRecord | undefined
}): ArkoScrollDecision {
  const { metrics, inHistoryWindow, wasFollowingTail, pendingBottomSnap, lastProgrammaticSnap } = input
  if (inHistoryWindow) {
    return { followTail: false, resnapToBottom: false, clearProgrammaticSnap: true }
  }
  if (pendingBottomSnap) {
    return { followTail: true, resnapToBottom: true, clearProgrammaticSnap: false }
  }
  if (isNearArkoBottom(metrics)) {
    return { followTail: true, resnapToBottom: false, clearProgrammaticSnap: false }
  }
  const layoutExpandedWithoutUserMove = wasFollowingTail
    && lastProgrammaticSnap !== undefined
    && Math.abs(metrics.scrollTop - lastProgrammaticSnap.scrollTop) <= 1
    && (metrics.scrollHeight > lastProgrammaticSnap.scrollHeight
      || metrics.clientHeight < lastProgrammaticSnap.clientHeight)
  if (layoutExpandedWithoutUserMove) {
    return { followTail: true, resnapToBottom: true, clearProgrammaticSnap: false }
  }
  return { followTail: false, resnapToBottom: false, clearProgrammaticSnap: true }
}

/**
 * Guard against the top earlier-history sentinel firing prematurely before the
 * viewport has settled at the bottom on entry or while following the tail on an
 * overflowing list.
 */
export function shouldAllowArkoEarlierSentinel(input: {
  metrics: ArkoScrollMetrics
  followTail: boolean
  pendingBottomSnap: boolean
}): boolean {
  if (input.pendingBottomSnap) return false
  if (input.followTail && input.metrics.scrollHeight > input.metrics.clientHeight + ARKO_BOTTOM_FOLLOW_THRESHOLD_PX) {
    return false
  }
  return true
}

export function hasArkoOriginLocator(
  origin: { messageId?: number; runUid?: string } | undefined,
): boolean {
  if (!origin) return false
  return origin.messageId !== undefined || (origin.runUid !== undefined && origin.runUid.trim() !== '')
}

export function shouldStartArkoEntryAtBottom(input: {
  hasPendingOriginAnchor: boolean
  hasActiveLocationTarget?: boolean
}): boolean {
  return !input.hasPendingOriginAnchor && input.hasActiveLocationTarget !== true
}
