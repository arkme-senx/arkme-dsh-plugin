import { recordOwnerId } from '../record-owner-id.js'
import type { ArkmeTimelineCursor, ArkmeTimelinePage } from '../types.js'
import {
  mergeUnifiedTimelineWindow,
  unifiedTimelineEventMatchesAnchorId,
  unifiedTimelineEventRowId,
  type ArkmeUnifiedTimelineEvent,
  type ArkmeUnifiedTimelineWindow,
} from '../unified-chat-timeline.js'
import type { ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'
import type { ArkmeVisibleRowAnchor } from './conversation-viewport.js'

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

export interface AnchorableEventLocator {
  readonly anchorId: string
  readonly messageAnchor?: { readonly itemUid: string; readonly recordOwnerUserId: number | string }
  readonly contextRef?: string
  readonly systemRef?: string
}

function isRenderableTimelineEvent(event: ArkmeUnifiedTimelineEvent): boolean {
  if (event.kind === 'message' && event.contentStatus === 'unavailable') return false
  if (event.kind === 'notice' && event.hidden === true) return false
  return true
}

export function unifiedWindowContainsAnchor(
  unified: Pick<ArkmeUnifiedTimelineWindow, 'events'> | undefined,
  anchorId: string,
): boolean {
  return unified?.events.some(event => isRenderableTimelineEvent(event) && unifiedTimelineEventMatchesAnchorId(event, anchorId)) === true
}

/**
 * Returns true when `source` is authoritatively accounted for in `unified` (i.e. not a transient `gap`),
 * allowing a missing non-anchorable card to be treated as filtered rather than timed out.
 */
export function unifiedWindowSourceAuthoritative(
  unified: Pick<ArkmeUnifiedTimelineWindow, 'sources' | 'complete'> | undefined,
  source: ArkmeUnifiedTimelineEvent['source'] | undefined,
): boolean {
  if (unified === undefined) return false
  if (source === undefined) return unified.complete
  const status = unified.sources.find(entry => entry.source === source)
  return status !== undefined ? status.status !== 'gap' : unified.complete
}

function eventAroundLocator(event: ArkmeUnifiedTimelineEvent): AnchorableEventLocator | undefined {
  if (!isRenderableTimelineEvent(event)) return undefined
  if (event.kind === 'message') {
    const itemUid = event.item.itemUid.trim()
    const owner = recordOwnerId(event.item.recordOwnerUserId)
    if (itemUid && owner) {
      return {
        anchorId: unifiedTimelineEventRowId(event),
        messageAnchor: { itemUid, recordOwnerUserId: owner },
      }
    }
    return undefined
  }
  if (event.kind === 'offline-context' && event.entryRef) {
    return {
      anchorId: unifiedTimelineEventRowId(event),
      contextRef: event.entryRef,
    }
  }
  if (event.systemRef) {
    return {
      anchorId: unifiedTimelineEventRowId(event),
      systemRef: event.systemRef,
    }
  }
  return undefined
}

export function findNearestAnchorableEvent(
  events: readonly ArkmeUnifiedTimelineEvent[],
  targetIndex: number,
): AnchorableEventLocator | undefined {
  for (let offset = 0; offset < events.length; offset += 1) {
    const forward = targetIndex + offset
    if (forward >= 0 && forward < events.length) {
      const locator = eventAroundLocator(events[forward]!)
      if (locator !== undefined) return locator
    }
    if (offset > 0) {
      const backward = targetIndex - offset
      if (backward >= 0 && backward < events.length) {
        const locator = eventAroundLocator(events[backward]!)
        if (locator !== undefined) return locator
      }
    }
  }
  return undefined
}

export interface LocalSliceAroundAnchorPlan {
  readonly cursor: NonNullable<ArkmeTimelineCursor['unified']>
  readonly anchorId: string
  readonly fallbackAnchorId?: string
  readonly fallbackSource?: ArkmeUnifiedTimelineEvent['source']
}

function locatorToAroundCursor(locator: AnchorableEventLocator): NonNullable<ArkmeTimelineCursor['unified']> {
  if (locator.messageAnchor) {
    return {
      mode: 'around',
      itemUid: locator.messageAnchor.itemUid,
      recordOwnerUserId: locator.messageAnchor.recordOwnerUserId,
    }
  }
  if (locator.contextRef) return { mode: 'around', contextRef: locator.contextRef }
  return { mode: 'around', systemRef: locator.systemRef! }
}

/**
 * Selects one deterministic `around` anchor for a tokenless local-only slice.
 * When the requested anchor is a non-anchorable row (e.g. `member-join`, `world-public`,
 * `notice`, or `community-welcome`), picks the nearest anchorable neighbor while keeping
 * the original row identity and source so callers can enforce authoritative continuity.
 */
export function locateLocalSliceAroundAnchor(
  events: readonly ArkmeUnifiedTimelineEvent[],
  requestedAnchorId?: string,
  options?: { readonly defaultIndex?: 'middle' | 'oldest' },
): LocalSliceAroundAnchorPlan | undefined {
  const defaultIndex = options?.defaultIndex === 'oldest' ? 0 : Math.floor(events.length / 2)
  if (requestedAnchorId) {
    const targetIndex = events.findIndex(event => unifiedTimelineEventMatchesAnchorId(event, requestedAnchorId))
    if (targetIndex >= 0) {
      const locator = findNearestAnchorableEvent(events, targetIndex)
      if (locator === undefined) return undefined
      return {
        cursor: locatorToAroundCursor(locator),
        anchorId: requestedAnchorId,
        ...(locator.anchorId !== requestedAnchorId ? {
          fallbackAnchorId: locator.anchorId,
          fallbackSource: events[targetIndex]!.source,
        } : {}),
      }
    }
    if (requestedAnchorId.startsWith('community-welcome:')) {
      const locator = findNearestAnchorableEvent(events, defaultIndex)
      if (locator === undefined) return undefined
      return {
        cursor: locatorToAroundCursor(locator),
        anchorId: requestedAnchorId,
        fallbackAnchorId: locator.anchorId,
      }
    }
    if (options?.defaultIndex !== 'oldest') {
      return undefined
    }
  }
  const locator = findNearestAnchorableEvent(events, defaultIndex)
  if (locator === undefined) return undefined
  return {
    cursor: locatorToAroundCursor(locator),
    anchorId: locator.anchorId,
  }
}

export function isLocalSliceRecoveryAcceptable(
  nextWindow: Pick<ArkmeUnifiedTimelineWindow, 'events' | 'sources' | 'complete'> | undefined,
  anchorId: string | undefined,
  fallbackAnchorId?: string,
  fallbackSource?: ArkmeUnifiedTimelineEvent['source'],
  options?: { readonly nextMode?: 'latest' | 'around' },
): boolean {
  if (nextWindow === undefined) return false
  if (anchorId === undefined) return true
  if (anchorId.startsWith('community-welcome:')) {
    if (options?.nextMode !== 'around') return true
    return fallbackAnchorId !== undefined && unifiedWindowContainsAnchor(nextWindow, fallbackAnchorId)
  }
  if (unifiedWindowContainsAnchor(nextWindow, anchorId)) return true
  return fallbackAnchorId !== undefined
    && unifiedWindowContainsAnchor(nextWindow, fallbackAnchorId)
    && unifiedWindowSourceAuthoritative(nextWindow, fallbackSource)
}

function findVisibleSurvivingAnchor(
  nextWindow: Pick<ArkmeUnifiedTimelineWindow, 'events'>,
  visibleRows: readonly ArkmeVisibleRowAnchor[],
  preferredAnchorId?: string,
): ArkmeVisibleRowAnchor | undefined {
  if (preferredAnchorId !== undefined) {
    const preferred = visibleRows.find(row => row.anchorId === preferredAnchorId)
    if (preferred !== undefined && unifiedWindowContainsAnchor(nextWindow, preferred.anchorId)) {
      return preferred
    }
  }
  return visibleRows.find(row => unifiedWindowContainsAnchor(nextWindow, row.anchorId))
}

/**
 * Produces the single commit-time viewport descriptor for replacing a tokenless local slice.
 * Only accepts the still-renderable original anchor or a surviving row that intersects the live
 * viewport right now (consuming its measured pixel offset directly). Cold-start commits keep the
 * persisted same-conversation viewport without inventing offscreen fallback offsets.
 */
export function resolveLocalSliceCommitViewport(params: {
  readonly previousWindow: Pick<ArkmeUnifiedTimelineWindow, 'events'> | undefined
  readonly previousMode: 'latest' | 'around' | undefined
  readonly nextWindow: Pick<ArkmeUnifiedTimelineWindow, 'events' | 'sources' | 'complete' | 'newerHasMore'>
  readonly nextMode: 'latest' | 'around'
  readonly rebuiltFromLocalOlder: boolean
  readonly viewport: ArkmeConversationViewportSnapshot | undefined
  readonly unmountedVirtualScroll: boolean
  readonly liveDomReady: boolean
  readonly visibleRows?: readonly ArkmeVisibleRowAnchor[] | undefined
  readonly preferredFallbackAnchorId?: string | undefined
}): { readonly acceptable: true; readonly viewport: ArkmeConversationViewportSnapshot | undefined }
  | { readonly acceptable: false } {
  const {
    previousWindow,
    previousMode,
    nextWindow,
    nextMode,
    rebuiltFromLocalOlder,
    viewport,
    unmountedVirtualScroll,
    liveDomReady,
    visibleRows,
    preferredFallbackAnchorId,
  } = params
  if (unmountedVirtualScroll) return { acceptable: false }
  if (previousMode === 'latest' && !rebuiltFromLocalOlder && viewport?.stickToBottom === true && nextWindow.newerHasMore) {
    return { acceptable: false }
  }
  const localAnchorId = viewport?.stickToBottom === false ? viewport.anchorId : undefined
  if (localAnchorId === undefined) {
    return { acceptable: true, viewport }
  }
  if (localAnchorId.startsWith('community-welcome:')) {
    if (nextMode !== 'around') {
      return { acceptable: true, viewport: { ...viewport!, stickToBottom: false } }
    }
    if (!liveDomReady || visibleRows === undefined) return { acceptable: false }
    const replacement = findVisibleSurvivingAnchor(nextWindow, visibleRows, preferredFallbackAnchorId)
    if (replacement === undefined) return { acceptable: false }
    return {
      acceptable: true,
      viewport: {
        scrollTop: viewport!.scrollTop,
        stickToBottom: false,
        anchorId: replacement.anchorId,
        anchorOffset: replacement.anchorOffset,
      },
    }
  }
  if (unifiedWindowContainsAnchor(nextWindow, localAnchorId)) {
    return { acceptable: true, viewport: { ...viewport!, stickToBottom: false } }
  }
  const previousEvent = previousWindow?.events.find(event => unifiedTimelineEventMatchesAnchorId(event, localAnchorId))
  if (!unifiedWindowSourceAuthoritative(nextWindow, previousEvent?.source)) {
    return { acceptable: false }
  }
  if (!liveDomReady || visibleRows === undefined) {
    return { acceptable: false }
  }
  const replacement = findVisibleSurvivingAnchor(nextWindow, visibleRows, preferredFallbackAnchorId)
  if (replacement === undefined) return { acceptable: false }
  return {
    acceptable: true,
    viewport: {
      scrollTop: viewport!.scrollTop,
      stickToBottom: false,
      anchorId: replacement.anchorId,
      anchorOffset: replacement.anchorOffset,
    },
  }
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
