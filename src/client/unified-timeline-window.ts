import type { ArkmeTimelineCursor, ArkmeTimelinePage } from '../types.js'
import { mergeUnifiedTimelineWindow, type ArkmeUnifiedTimelineWindow } from '../unified-chat-timeline.js'
import { isLocalSliceRecoveryAcceptable, locateLocalSliceAroundAnchor } from './conversation-timeline-coordinator.js'

export const MAX_ACTIVE_TIMELINE_EVENTS = 2000
export const MAX_ACTIVE_TIMELINE_TOKENS = 500

/** Host owns pagination and the durable commit; Browser only applies the completed projection. */
export class UnifiedTimelineWindowLimitError extends Error {
  constructor(message = '已加载历史较多，请重新定位后继续') {
    super(message)
    this.name = 'UnifiedTimelineWindowLimitError'
  }
}

export function isUnifiedTimelineWindowLimitError(error: unknown): boolean {
  return error instanceof UnifiedTimelineWindowLimitError
}

export async function recoverLocalOnlyOlderWindow(
  previous: ArkmeUnifiedTimelineWindow | undefined,
  read: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  readingAnchor?: () => string | undefined,
): Promise<{
  readonly page: ArkmeTimelinePage
  readonly rebuiltAround: boolean
  readonly fallbackAnchorId?: string
}> {
  signal.throwIfAborted()
  if (!previous || previous.windowTokens.length > 0 || previous.events.length === 0) {
    throw new Error('已保留当前阅读位置，暂时无法加载更早消息')
  }
  const requestedAnchor = readingAnchor?.()
  const plan = locateLocalSliceAroundAnchor(previous.events, requestedAnchor, { defaultIndex: 'oldest' })
  if (!plan) {
    throw new Error('已保留当前阅读位置，暂时无法加载更早消息')
  }
  const page = await read({ unified: plan.cursor })
  signal.throwIfAborted()
  if (!page.unified || page.unified.windowTokens.length === 0) {
    throw new Error('已保留当前阅读位置，暂时无法加载更早消息')
  }
  const currentAnchor = readingAnchor?.()
  if (currentAnchor) {
    const currentPlan = currentAnchor === plan.anchorId
      ? plan
      : locateLocalSliceAroundAnchor(previous.events, currentAnchor)
    const nextMode = !page.unified.newerHasMore && page.unified.complete && page.cache?.stale !== true
      ? 'latest' as const
      : 'around' as const
    if (!isLocalSliceRecoveryAcceptable(
      page.unified,
      currentAnchor,
      currentPlan?.fallbackAnchorId,
      currentPlan?.fallbackSource,
      { nextMode },
    )) {
      throw new Error('阅读位置已变化，已保留当前窗口')
    }
  }
  return {
    page,
    rebuiltAround: true,
    ...(plan.fallbackAnchorId ? { fallbackAnchorId: plan.fallbackAnchorId } : {}),
  }
}

export async function refreshUnifiedTimelineWindow(
  previous: ArkmeUnifiedTimelineWindow,
  read: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  followTail: boolean,
  readingAnchor?: () => string | undefined,
): Promise<ArkmeTimelinePage> {
  signal.throwIfAborted()
  if (previous.windowTokens.length === 0) {
    // Pure local-only slices carry no remote window tokens. Pick one deterministic online
    // anchor (using the nearest anchorable neighbor for non-message rows) and let membership
    // / 2001 errors propagate directly along the caller's existing access-invalidation path.
    const requestedAnchor = readingAnchor?.()
    const plan = !followTail ? locateLocalSliceAroundAnchor(previous.events, requestedAnchor) : undefined
    if (!followTail && !plan) throw new Error('已保留当前阅读位置，暂时无法恢复线上窗口')
    const page = await read({ unified: plan ? plan.cursor : { mode: 'initial' } })
    signal.throwIfAborted()
    const currentAnchor = readingAnchor?.()
    if (currentAnchor) {
      const currentPlan = plan && currentAnchor === plan.anchorId
        ? plan
        : locateLocalSliceAroundAnchor(previous.events, currentAnchor)
      const nextMode = page.unified?.newerHasMore ? 'around' as const : 'latest' as const
      if (!isLocalSliceRecoveryAcceptable(
        page.unified,
        currentAnchor,
        currentPlan?.fallbackAnchorId,
        currentPlan?.fallbackSource,
        { nextMode },
      )) {
        throw new Error('阅读位置已变化，已保留当前窗口')
      }
    }
    return page
  }
  if (previous.windowTokens.length > MAX_ACTIVE_TIMELINE_TOKENS) throw new UnifiedTimelineWindowLimitError()
  const page = await read({ unified: { mode: 'refresh', windowTokens: previous.windowTokens, reconcile: true,
    ...(followTail && previous.newerCursor ? { newerCursor: previous.newerCursor } : {}) } })
  signal.throwIfAborted()
  if (!page.unified) throw new Error('统一时间线响应缺失')
  const combined = mergeUnifiedTimelineWindow(previous, page.unified, 'refresh')
  if (followTail && previous.newerCursor) {
    combined.newerCursor = page.unified.newerCursor
    combined.newerHasMore = page.unified.newerHasMore
  }
  if (combined.events.length > MAX_ACTIVE_TIMELINE_EVENTS || combined.windowTokens.length > MAX_ACTIVE_TIMELINE_TOKENS) throw new UnifiedTimelineWindowLimitError()
  const { nextCursor: _next, ...metadata } = page
  return { ...metadata, unified: combined, items: combined.events.flatMap(event => event.kind === 'message' ? [event.item] : []),
    hasMore: combined.olderHasMore, ...(combined.olderCursor ? { nextCursor: { unified: { mode: 'older' as const, cursor: combined.olderCursor } } } : {}) }
}
