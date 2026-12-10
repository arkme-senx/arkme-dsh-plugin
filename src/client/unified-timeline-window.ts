import { recordOwnerId } from '../record-owner-id.js'
import type { ArkmeTimelineCursor, ArkmeTimelinePage } from '../types.js'
import { mergeUnifiedTimelineWindow, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../unified-chat-timeline.js'
import { ArkmeClientError } from './api.js'
import type { ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'

export const MAX_ACTIVE_TIMELINE_EVENTS = 2000
export const MAX_ACTIVE_TIMELINE_TOKENS = 500
const MAX_AROUND_RECOVERY_ATTEMPTS = 3

type LocatableMessageEvent = Extract<ArkmeUnifiedTimelineEvent, { kind: 'message' }>

type AroundCandidate = {
  readonly query: NonNullable<ArkmeTimelineCursor['unified']>
  readonly message?: LocatableMessageEvent
  readonly exact: boolean
}

export type ResolvedViewportRestore =
  | { readonly ok: true; readonly viewport: ArkmeConversationViewportSnapshot | undefined }
  | { readonly ok: false }

export function isRenderableTimelineEvent(event: ArkmeUnifiedTimelineEvent): boolean {
  return event.kind === 'message'
    ? event.contentStatus !== 'unavailable'
    : event.kind !== 'notice' || !event.hidden
}

function isLocatableMessage(event: ArkmeUnifiedTimelineEvent): event is LocatableMessageEvent {
  return event.kind === 'message'
    && event.contentStatus !== 'unavailable'
    && typeof event.item.itemUid === 'string' && event.item.itemUid.trim().length > 0
    && recordOwnerId(event.item.recordOwnerUserId) !== 0
}

function isAroundAnchorNotFoundError(error: unknown): boolean {
  return error instanceof ArkmeClientError && error.body.code === 'arkme-code-2001'
}

function eventAroundQuery(event: ArkmeUnifiedTimelineEvent): NonNullable<ArkmeTimelineCursor['unified']> | undefined {
  if (isLocatableMessage(event)) {
    return {
      mode: 'around',
      itemUid: event.item.itemUid.trim(),
      recordOwnerUserId: recordOwnerId(event.item.recordOwnerUserId),
    }
  }
  if (event.systemRef) return { mode: 'around', systemRef: event.systemRef }
  if (event.kind === 'offline-context' && event.entryRef) return { mode: 'around', contextRef: event.entryRef }
  return undefined
}

export function unifiedTimelineEventAnchorId(event: ArkmeUnifiedTimelineEvent): string {
  if (event.kind === 'message') return `message:${event.eventId}`
  if (event.kind === 'moment') return `moment:${event.item.momentId}`
  if (event.kind === 'notice' && event.recall) return `message:${event.eventId}`
  return event.eventId
}

export function matchesUnifiedTimelineAnchor(event: ArkmeUnifiedTimelineEvent, id: string): boolean {
  if (id === event.eventId || id === `message:${event.eventId}`) return true
  if (event.kind === 'message') {
    return event.item.timelineItemKey !== undefined && id === `message:${event.item.timelineItemKey}`
  }
  if (event.kind === 'moment') return id === `moment:${event.item.momentId}`
  return false
}

function matchesLocatableMessage(event: ArkmeUnifiedTimelineEvent, anchor: LocatableMessageEvent): boolean {
  if (!isRenderableTimelineEvent(event)) return false
  if (event.eventId === anchor.eventId) return true
  if (event.kind !== 'message') return false
  if (anchor.item.timelineItemKey !== undefined && event.item.timelineItemKey !== undefined) {
    return event.item.timelineItemKey === anchor.item.timelineItemKey
  }
  const anchorOwner = recordOwnerId(anchor.item.recordOwnerUserId)
  const eventOwner = recordOwnerId(event.item.recordOwnerUserId)
  return event.item.itemUid === anchor.item.itemUid
    && anchorOwner !== 0 && eventOwner === anchorOwner
    && event.occurredAtMillis === anchor.occurredAtMillis
    && event.orderTie === anchor.orderTie
}

function collectNearbyLocatableMessages(
  events: readonly ArkmeUnifiedTimelineEvent[],
  centerIndex: number,
  maxCount: number,
): LocatableMessageEvent[] {
  const result: LocatableMessageEvent[] = []
  for (let distance = 1; result.length < maxCount && (centerIndex - distance >= 0 || centerIndex + distance < events.length); distance += 1) {
    const after = centerIndex + distance < events.length ? events[centerIndex + distance]! : undefined
    if (after && isLocatableMessage(after)) result.push(after)
    if (result.length >= maxCount) break
    const before = centerIndex - distance >= 0 ? events[centerIndex - distance]! : undefined
    if (before && isLocatableMessage(before)) result.push(before)
  }
  return result
}

function collectAroundCandidates(
  events: readonly ArkmeUnifiedTimelineEvent[],
  anchorId: string | undefined,
): { candidates: AroundCandidate[]; matchedEvent: ArkmeUnifiedTimelineEvent | undefined } {
  const candidates: AroundCandidate[] = []
  const seen = new Set<string>()
  const push = (candidate: AroundCandidate) => {
    const key = JSON.stringify(candidate.query)
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(candidate)
  }

  if (anchorId !== undefined) {
    const index = events.findIndex(event => matchesUnifiedTimelineAnchor(event, anchorId))
    if (index >= 0) {
      const matchedEvent = events[index]!
      const direct = eventAroundQuery(matchedEvent)
      if (direct) {
        push({
          query: direct,
          ...(isLocatableMessage(matchedEvent) ? { message: matchedEvent } : {}),
          exact: true,
        })
      }
      for (const nearby of collectNearbyLocatableMessages(events, index, MAX_AROUND_RECOVERY_ATTEMPTS)) {
        const query = eventAroundQuery(nearby)
        if (query) push({ query, message: nearby, exact: false })
        if (candidates.length >= MAX_AROUND_RECOVERY_ATTEMPTS) break
      }
      return { candidates: candidates.slice(0, MAX_AROUND_RECOVERY_ATTEMPTS), matchedEvent }
    }
  }

  const locatable = events.filter(isLocatableMessage)
  if (locatable.length > 0) {
    // A synthetic welcome banner is rendered above the first timeline event.
    const order = anchorId?.startsWith('community-welcome:')
      ? [0, 1, 2].filter(idx => idx < locatable.length)
      : (() => {
        const mid = Math.floor(locatable.length / 2)
        return [mid, mid + 1, mid - 1].filter(idx => idx >= 0 && idx < locatable.length)
      })()
    for (const idx of order) {
      const msg = locatable[idx]!
      const query = eventAroundQuery(msg)
      if (query) push({ query, message: msg, exact: false })
      if (candidates.length >= MAX_AROUND_RECOVERY_ATTEMPTS) break
    }
  }
  return { candidates, matchedEvent: undefined }
}

/**
 * Unified admission and viewport-restoration descriptor for window replacement.
 * Returns `{ ok: true, viewport }` only when the incoming events can actually
 * render the original anchor or a currently visible surviving DOM row with its
 * exact pixel offset; otherwise returns `{ ok: false }` so callers keep the
 * current window instead of falling back to a stale scrollTop.
 */
export function resolveRestorableViewportForEvents(
  root: Pick<HTMLDivElement, 'getBoundingClientRect' | 'querySelectorAll'> | null,
  viewport: ArkmeConversationViewportSnapshot | undefined,
  nextEvents: readonly ArkmeUnifiedTimelineEvent[],
  options?: { readonly nextMode?: 'latest' | 'around' },
): ResolvedViewportRestore {
  if (!viewport || viewport.stickToBottom) return { ok: true, viewport }
  if (!viewport.anchorId) return { ok: false }
  const renderable = nextEvents.filter(isRenderableTimelineEvent)
  if (renderable.some(event => matchesUnifiedTimelineAnchor(event, viewport.anchorId!))) {
    return { ok: true, viewport }
  }
  // community-welcome is only rendered when timelineMode !== 'around'.
  // When transitioning to 'around' (or unknown mode), fall through to DOM visible row matching.
  if (viewport.anchorId.startsWith('community-welcome:') && options?.nextMode === 'latest') {
    if (renderable.some(isLocatableMessage)) return { ok: true, viewport }
  }
  if (root === null) return { ok: false }
  const rootRect = root.getBoundingClientRect()
  for (const row of root.querySelectorAll<HTMLElement>('[data-arkme-conversation-row]')) {
    const rowId = row.dataset.arkmeConversationRow
    if (!rowId) continue
    const rowRect = row.getBoundingClientRect()
    if (rowRect.bottom <= rootRect.top || rowRect.top >= rootRect.bottom) continue
    if (renderable.some(event => matchesUnifiedTimelineAnchor(event, rowId))) {
      return {
        ok: true,
        viewport: {
          ...viewport,
          anchorId: rowId,
          anchorOffset: rowRect.top - rootRect.top,
        },
      }
    }
  }
  return { ok: false }
}

function inferredNextWindowMode(unified: ArkmeUnifiedTimelineWindow | undefined, aroundRequested: boolean): 'latest' | 'around' {
  if (!aroundRequested) return 'latest'
  if (!unified || unified.newerHasMore || !unified.complete || unified.windowTokens.length === 0) return 'around'
  return 'latest'
}

function readingAnchorRestorable(
  returnedEvents: readonly ArkmeUnifiedTimelineEvent[],
  currentAnchor: string,
  requestedAnchor: string | undefined,
  usedCandidate: AroundCandidate | undefined,
  nextMode: 'latest' | 'around',
  canRestoreViewport?: (events: readonly ArkmeUnifiedTimelineEvent[], nextMode: 'latest' | 'around') => boolean,
): boolean {
  const renderable = returnedEvents.filter(isRenderableTimelineEvent)
  if (renderable.some(event => matchesUnifiedTimelineAnchor(event, currentAnchor))) return true
  if (nextMode === 'latest' && currentAnchor === requestedAnchor && currentAnchor.startsWith('community-welcome:')
    && usedCandidate !== undefined && !usedCandidate.exact && usedCandidate.message !== undefined
    && renderable.some(event => matchesLocatableMessage(event, usedCandidate.message!))) {
    return true
  }
  return canRestoreViewport ? canRestoreViewport(renderable, nextMode) : false
}

/** Build ordered remote around cursors from the oldest locatable events when a local-only older page misses cache. */
export function localOnlyOlderRecoveryCursors(
  window: ArkmeUnifiedTimelineWindow | undefined,
  maxCount = MAX_AROUND_RECOVERY_ATTEMPTS,
): ArkmeTimelineCursor[] {
  if (!window?.events.length || maxCount <= 0) return []
  const cursors: ArkmeTimelineCursor[] = []
  const seen = new Set<string>()
  const add = (query: NonNullable<ArkmeTimelineCursor['unified']>) => {
    const key = JSON.stringify(query)
    if (seen.has(key)) return
    seen.add(key)
    cursors.push({ unified: query })
  }
  for (const event of window.events) {
    if (!isLocatableMessage(event)) continue
    const query = eventAroundQuery(event)
    if (query) add(query)
    if (cursors.length >= maxCount) return cursors
  }
  for (const event of window.events) {
    if (isLocatableMessage(event)) continue
    const query = eventAroundQuery(event)
    if (query) add(query)
    if (cursors.length >= maxCount) return cursors
  }
  return cursors
}

/** Build a remote around cursor from the oldest locatable event when a local-only older page misses cache. */
export function localOnlyOlderRecoveryCursor(window: ArkmeUnifiedTimelineWindow | undefined): ArkmeTimelineCursor | undefined {
  return localOnlyOlderRecoveryCursors(window, 1)[0]
}

/** Recover a remote timeline window when a local-only older cursor exhausts or misses local cache. */
export async function recoverLocalOnlyOlderWindow(
  currentWindow: ArkmeUnifiedTimelineWindow | undefined,
  readCloud: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  isMissingAnchorError: (error: unknown) => boolean,
  readingAnchor?: () => string | undefined,
  canRestoreViewport?: (events: readonly ArkmeUnifiedTimelineEvent[], nextMode: 'latest' | 'around') => boolean,
): Promise<{ page: ArkmeTimelinePage; rebuiltAround: boolean }> {
  const candidates = localOnlyOlderRecoveryCursors(currentWindow, MAX_AROUND_RECOVERY_ATTEMPTS)
  if (candidates.length === 0) {
    throw new Error('已保留当前阅读位置，暂时无法加载更早消息，请重试')
  }
  let page: ArkmeTimelinePage | undefined
  for (const candidate of candidates) {
    try {
      page = await readCloud(candidate)
      break
    } catch (error) {
      if (!isMissingAnchorError(error)) throw error
    }
  }
  if (!page) {
    throw new Error('已保留当前阅读位置，暂时无法加载更早消息，请重试')
  }
  if (readingAnchor && currentWindow?.events.length) {
    const currentAnchor = readingAnchor()
    const returnedEvents = page.unified?.events ?? []
    const nextMode = inferredNextWindowMode(page.unified, true)
    const preserved = currentAnchor !== undefined && readingAnchorRestorable(
      returnedEvents,
      currentAnchor,
      currentAnchor,
      undefined,
      nextMode,
      canRestoreViewport,
    )
    if (!preserved) {
      throw new Error('阅读位置已变化，已保留当前窗口')
    }
  }
  return { page, rebuiltAround: true }
}

/** Host owns pagination and the durable commit; Browser only applies the completed projection. */
export async function refreshUnifiedTimelineWindow(
  previous: ArkmeUnifiedTimelineWindow,
  read: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  followTail: boolean,
  readingAnchor?: () => string | undefined,
  canRestoreViewport?: (events: readonly ArkmeUnifiedTimelineEvent[], nextMode: 'latest' | 'around') => boolean,
): Promise<ArkmeTimelinePage> {
  signal.throwIfAborted()
  if (previous.windowTokens.length === 0) {
    // Message-only slices carry no remote coverage. Locate the same history.
    const requestedAnchor = readingAnchor?.()
    const { candidates } = collectAroundCandidates(previous.events, requestedAnchor)
    if (!followTail && candidates.length === 0) throw new Error('已保留当前阅读位置，暂时无法恢复线上窗口')
    let page: ArkmeTimelinePage | undefined
    let usedCandidate: AroundCandidate | undefined
    if (followTail) {
      page = await read({ unified: { mode: 'initial' } })
    } else {
      for (const candidate of candidates) {
        try {
          page = await read({ unified: candidate.query })
          usedCandidate = candidate
          break
        } catch (error) {
          signal.throwIfAborted()
          if (!isAroundAnchorNotFoundError(error)) throw error
        }
      }
      if (!page) throw new Error('已保留当前阅读位置，暂时无法恢复线上窗口')
    }
    signal.throwIfAborted()
    const currentAnchor = readingAnchor?.()
    if (currentAnchor) {
      const returnedEvents = page.unified?.events ?? []
      const nextMode = inferredNextWindowMode(page.unified, !followTail)
      if (!readingAnchorRestorable(returnedEvents, currentAnchor, requestedAnchor, usedCandidate, nextMode, canRestoreViewport)) {
        throw new Error('阅读位置已变化，已保留当前窗口')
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
