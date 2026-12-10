import type { ArkmeTimelineCursor, ArkmeTimelinePage } from '../types.js'
import { mergeUnifiedTimelineWindow, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../unified-chat-timeline.js'

export const MAX_ACTIVE_TIMELINE_EVENTS = 2000
export const MAX_ACTIVE_TIMELINE_TOKENS = 500

type LocatableMessageEvent = Extract<ArkmeUnifiedTimelineEvent, { kind: 'message' }>

function hasNonEmptyId(value: string | number | undefined): boolean {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0
  return typeof value === 'string' && value.trim().length > 0
}

function isLocatableMessage(event: ArkmeUnifiedTimelineEvent): event is LocatableMessageEvent {
  return event.kind === 'message' && hasNonEmptyId(event.item.itemUid) && hasNonEmptyId(event.item.recordOwnerUserId)
}

function matchesTimelineAnchor(event: ArkmeUnifiedTimelineEvent, id: string): boolean {
  if (id === event.eventId || id === `message:${event.eventId}`) return true
  if (event.kind === 'message') {
    return id === `message:${event.item.timelineItemKey}` || id === `message:${event.item.itemUid}`
  }
  if (event.kind === 'moment') return id === `moment:${event.item.momentId}`
  return false
}

function matchesLocatableMessage(event: ArkmeUnifiedTimelineEvent, anchor: LocatableMessageEvent): boolean {
  return matchesTimelineAnchor(event, `message:${anchor.eventId}`)
    || event.kind === 'message' && (event.item.itemUid === anchor.item.itemUid
      || anchor.item.timelineItemKey !== undefined && event.item.timelineItemKey === anchor.item.timelineItemKey)
}

function findNearestLocatableMessage(
  events: readonly ArkmeUnifiedTimelineEvent[],
  anchorId: string | undefined,
): { message: LocatableMessageEvent | undefined; matchedEvent: ArkmeUnifiedTimelineEvent | undefined; exact: boolean } {
  if (anchorId !== undefined) {
    const index = events.findIndex(event => matchesTimelineAnchor(event, anchorId))
    if (index >= 0) {
      const matchedEvent = events[index]!
      if (isLocatableMessage(matchedEvent)) return { message: matchedEvent, matchedEvent, exact: true }
      for (let distance = 1; index - distance >= 0 || index + distance < events.length; distance += 1) {
        const after = index + distance < events.length ? events[index + distance]! : undefined
        if (after && isLocatableMessage(after)) return { message: after, matchedEvent, exact: false }
        const before = index - distance >= 0 ? events[index - distance]! : undefined
        if (before && isLocatableMessage(before)) return { message: before, matchedEvent, exact: false }
      }
      return { message: undefined, matchedEvent, exact: false }
    }
  }
  const locatable = events.filter(isLocatableMessage)
  return { message: locatable[Math.floor(locatable.length / 2)], matchedEvent: undefined, exact: false }
}

/** Build a remote around cursor from the oldest locatable event when a local-only older page misses cache. */
export function localOnlyOlderRecoveryCursor(window: ArkmeUnifiedTimelineWindow | undefined): ArkmeTimelineCursor | undefined {
  if (!window?.events.length) return undefined
  const oldestMessage = window.events.find(isLocatableMessage)
  if (oldestMessage) {
    return { unified: { mode: 'around', itemUid: oldestMessage.item.itemUid, recordOwnerUserId: oldestMessage.item.recordOwnerUserId! } }
  }
  for (const event of window.events) {
    if (event.systemRef) return { unified: { mode: 'around', systemRef: event.systemRef } }
    if (event.kind === 'offline-context' && event.entryRef) return { unified: { mode: 'around', contextRef: event.entryRef } }
  }
  return undefined
}

/** Recover a remote timeline window when a local-only older cursor exhausts or misses local cache. */
export async function recoverLocalOnlyOlderWindow(
  currentWindow: ArkmeUnifiedTimelineWindow | undefined,
  readCloud: (cursor?: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  isMissingAnchorError: (error: unknown) => boolean,
): Promise<{ page: ArkmeTimelinePage; rebuiltAround: boolean }> {
  const recoveryCursor = localOnlyOlderRecoveryCursor(currentWindow)
  try {
    return {
      page: await readCloud(recoveryCursor),
      rebuiltAround: recoveryCursor?.unified?.mode === 'around',
    }
  } catch (error) {
    if (!recoveryCursor || !isMissingAnchorError(error)) throw error
    return {
      page: await readCloud(undefined),
      rebuiltAround: false,
    }
  }
}

/** Host owns pagination and the durable commit; Browser only applies the completed projection. */
export async function refreshUnifiedTimelineWindow(
  previous: ArkmeUnifiedTimelineWindow,
  read: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  followTail: boolean,
  readingAnchor?: () => string | undefined,
): Promise<ArkmeTimelinePage> {
  signal.throwIfAborted()
  if (previous.windowTokens.length === 0) {
    // Message-only slices carry no remote coverage. Locate the same history.
    const requestedAnchor = readingAnchor?.()
    const { message: anchor, matchedEvent, exact } = findNearestLocatableMessage(previous.events, requestedAnchor)
    const aroundQuery = anchor
      ? { mode: 'around' as const, itemUid: anchor.item.itemUid, recordOwnerUserId: anchor.item.recordOwnerUserId! }
      : matchedEvent?.systemRef
        ? { mode: 'around' as const, systemRef: matchedEvent.systemRef }
        : matchedEvent?.kind === 'offline-context' && matchedEvent.entryRef
          ? { mode: 'around' as const, contextRef: matchedEvent.entryRef }
          : undefined
    if (!followTail && !aroundQuery) throw new Error('已保留当前阅读位置，暂时无法恢复线上窗口')
    const page = await read({ unified: !followTail && aroundQuery ? aroundQuery : { mode: 'initial' } })
    signal.throwIfAborted()
    const currentAnchor = readingAnchor?.()
    if (currentAnchor) {
      const returnedEvents = page.unified?.events ?? []
      const hasCurrent = returnedEvents.some(event => matchesTimelineAnchor(event, currentAnchor))
      if (!hasCurrent) {
        const fallbackConfirmed = !followTail && !exact && currentAnchor === requestedAnchor
          && anchor !== undefined && returnedEvents.some(event => matchesLocatableMessage(event, anchor))
        const movedNearReturned = !fallbackConfirmed && currentAnchor !== requestedAnchor && (() => {
          const currentNearest = findNearestLocatableMessage(previous.events, currentAnchor)
          return currentNearest.message !== undefined && !currentNearest.exact
            && returnedEvents.some(event => matchesLocatableMessage(event, currentNearest.message!))
        })()
        if (!fallbackConfirmed && !movedNearReturned) {
          throw new Error('阅读位置已变化，已保留当前窗口')
        }
      }
    }
    return page
  }
  if (previous.windowTokens.length > MAX_ACTIVE_TIMELINE_TOKENS) throw new Error('已加载历史较多，请重新定位后继续')
  const page = await read({ unified: { mode: 'refresh', windowTokens: previous.windowTokens, reconcile: true,
    ...(followTail && previous.newerCursor ? { newerCursor: previous.newerCursor } : {}) } })
  signal.throwIfAborted()
  if (!page.unified) throw new Error('统一时间线响应缺失')
  const combined = mergeUnifiedTimelineWindow(previous, page.unified, 'refresh')
  if (followTail && previous.newerCursor) {
    combined.newerCursor = page.unified.newerCursor
    combined.newerHasMore = page.unified.newerHasMore
  }
  if (combined.events.length > MAX_ACTIVE_TIMELINE_EVENTS || combined.windowTokens.length > MAX_ACTIVE_TIMELINE_TOKENS) throw new Error('已加载历史较多，请重新定位后继续')
  const { nextCursor: _next, ...metadata } = page
  return { ...metadata, unified: combined, items: combined.events.flatMap(event => event.kind === 'message' ? [event.item] : []),
    hasMore: combined.olderHasMore, ...(combined.olderCursor ? { nextCursor: { unified: { mode: 'older' as const, cursor: combined.olderCursor } } } : {}) }
}
