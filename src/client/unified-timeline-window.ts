import { recordOwnerId } from '../record-owner-id.js'
import type { ArkmeTimelineCursor, ArkmeTimelinePage } from '../types.js'
import { mergeUnifiedTimelineWindow, unifiedTimelineEventMatchesAnchorId, unifiedTimelineEventRowId, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../unified-chat-timeline.js'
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
  return unifiedTimelineEventRowId(event)
}

export function matchesUnifiedTimelineAnchor(event: ArkmeUnifiedTimelineEvent, id: string): boolean {
  return unifiedTimelineEventMatchesAnchorId(event, id) || id === event.eventId || id === `message:${event.eventId}`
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
export type UnifiedTimelineWindowSourceState = Pick<ArkmeUnifiedTimelineWindow, 'sources' | 'complete'>

export type CanRestoreViewportCallback = (
  events: readonly ArkmeUnifiedTimelineEvent[],
  nextMode: 'latest' | 'around',
  nextWindow?: UnifiedTimelineWindowSourceState,
  candidatePage?: ArkmeTimelinePage,
) => boolean

const ACCESS_INVALIDATING_PROBE_CODES = new Set([
  'arkme-code-2001', 'arkme-code-1004', 'auth-http-401', 'auth-http-403',
  'login-required', 'login-expired', 'source-ref-invalid', 'read-account-changed',
  'chat-timeline-source-invalid', 'team-source-access-changed', 'team-account-changed',
])

function isTimelineAccessProbeError(error: unknown): boolean {
  return error instanceof ArkmeClientError && ACCESS_INVALIDATING_PROBE_CODES.has(error.body.code)
}

function isTimelineSourceAuthoritative(
  window: UnifiedTimelineWindowSourceState | undefined,
  source: ArkmeUnifiedTimelineEvent['source'] | undefined,
): boolean {
  if (window === undefined) return true
  if (source === undefined) return window.complete
  const status = window.sources.find(entry => entry.source === source)
  return status !== undefined ? status.status !== 'gap' : window.complete
}

async function probeConversationAccessAfterAmbiguous2001(
  readInitial: () => Promise<ArkmeTimelinePage>,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await readInitial()
  } catch (probeError) {
    signal?.throwIfAborted()
    if (isTimelineAccessProbeError(probeError)) throw probeError
  }
}

export function resolveRestorableViewportForEvents(
  root: Pick<HTMLDivElement, 'getBoundingClientRect' | 'querySelectorAll'> | null,
  viewport: ArkmeConversationViewportSnapshot | undefined,
  nextEvents: readonly ArkmeUnifiedTimelineEvent[],
  options?: {
    readonly nextMode?: 'latest' | 'around'
    readonly nextWindow?: UnifiedTimelineWindowSourceState | undefined
    readonly previousEvents?: readonly ArkmeUnifiedTimelineEvent[] | undefined
  },
): ResolvedViewportRestore {
  if (!viewport || viewport.stickToBottom) return { ok: true, viewport }
  if (!viewport.anchorId) return { ok: false }
  const renderable = nextEvents.filter(isRenderableTimelineEvent)
  if (renderable.some(event => matchesUnifiedTimelineAnchor(event, viewport.anchorId!))) {
    return { ok: true, viewport }
  }
  const originalEvent = options?.previousEvents?.find(event => matchesUnifiedTimelineAnchor(event, viewport.anchorId!))
  if (originalEvent !== undefined && !isTimelineSourceAuthoritative(options?.nextWindow, originalEvent.source)) {
    return { ok: false }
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

function inferredOlderRecoveryMode(unified: ArkmeUnifiedTimelineWindow | undefined): 'latest' | 'around' {
  if (!unified || unified.newerHasMore || !unified.complete || unified.windowTokens.length === 0) return 'around'
  return 'latest'
}

function readingAnchorRestorable(
  returnedWindow: ArkmeUnifiedTimelineWindow | undefined,
  currentAnchor: string,
  requestedAnchor: string | undefined,
  usedCandidate: AroundCandidate | undefined,
  nextMode: 'latest' | 'around',
  previousEvents?: readonly ArkmeUnifiedTimelineEvent[],
): boolean {
  const returnedEvents = returnedWindow?.events ?? []
  const renderable = returnedEvents.filter(isRenderableTimelineEvent)
  if (renderable.some(event => matchesUnifiedTimelineAnchor(event, currentAnchor))) return true
  const originalEvent = previousEvents?.find(event => matchesUnifiedTimelineAnchor(event, currentAnchor))
  if (originalEvent !== undefined && returnedWindow !== undefined
    && !isTimelineSourceAuthoritative(returnedWindow, originalEvent.source)) {
    return false
  }
  if (nextMode === 'latest' && currentAnchor === requestedAnchor && currentAnchor.startsWith('community-welcome:')
    && usedCandidate !== undefined && !usedCandidate.exact && usedCandidate.message !== undefined
    && renderable.some(event => matchesLocatableMessage(event, usedCandidate.message!))) {
    return true
  }
  return false
}

async function recoverAroundCandidates(options: {
  readonly candidates: readonly AroundCandidate[]
  readonly previousEvents: readonly ArkmeUnifiedTimelineEvent[]
  readonly read: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>
  readonly isMissingAnchorError: (error: unknown) => boolean
  readonly signal?: AbortSignal | undefined
  readonly requestedAnchor: string | undefined
  readonly readingAnchor?: (() => string | undefined) | undefined
  readonly canRestoreViewport?: CanRestoreViewportCallback | undefined
  readonly requireAnchorWithoutCallback: boolean
  readonly targetModeForPage: (page: ArkmeTimelinePage) => 'latest' | 'around'
  readonly exhaustedError: string
}): Promise<ArkmeTimelinePage> {
  const {
    candidates,
    previousEvents,
    read,
    isMissingAnchorError,
    signal,
    requestedAnchor,
    readingAnchor,
    canRestoreViewport,
    requireAnchorWithoutCallback,
    targetModeForPage,
    exhaustedError,
  } = options
  let unresolvedMissingAnchor = false
  let sawUnrestorablePage = false
  let candidateFailure: unknown
  for (const candidate of candidates) {
    signal?.throwIfAborted()
    let candidatePage: ArkmeTimelinePage
    try {
      candidatePage = await read({ unified: candidate.query })
    } catch (error) {
      signal?.throwIfAborted()
      if (isMissingAnchorError(error)) {
        unresolvedMissingAnchor = true
        continue
      }
      if (!unresolvedMissingAnchor
        || isTimelineAccessProbeError(error)
        || (error instanceof Error && error.name === 'AbortError')) {
        throw error
      }
      candidateFailure = error
      break
    }
    signal?.throwIfAborted()
    unresolvedMissingAnchor = false
    if (!readingAnchor && !canRestoreViewport) {
      return candidatePage
    }
    if (previousEvents.length === 0 && !canRestoreViewport) {
      return candidatePage
    }
    const currentAnchor = readingAnchor?.()
    const nextMode = targetModeForPage(candidatePage)
    const renderable = (candidatePage.unified?.events ?? []).filter(isRenderableTimelineEvent)
    const preserved = canRestoreViewport
      ? canRestoreViewport(renderable, nextMode, candidatePage.unified, candidatePage)
      : currentAnchor === undefined
        ? !requireAnchorWithoutCallback
        : readingAnchorRestorable(
            candidatePage.unified,
            currentAnchor,
            requestedAnchor,
            candidate,
            nextMode,
            previousEvents,
          )
    if (preserved) {
      return candidatePage
    }
    sawUnrestorablePage = true
    // Stop trying further anchors if the reader has already moved outside the recovered slice.
    if (currentAnchor === undefined) {
      if (!canRestoreViewport && requireAnchorWithoutCallback) break
    } else if (currentAnchor !== requestedAnchor
      && !currentAnchor.startsWith('community-welcome:')
      && !previousEvents.some(event => matchesUnifiedTimelineAnchor(event, currentAnchor))) {
      break
    }
  }
  if (unresolvedMissingAnchor) {
    await probeConversationAccessAfterAmbiguous2001(
      () => read({ unified: { mode: 'initial', accessProbe: true } }),
      signal,
    )
  }
  if (candidateFailure !== undefined) {
    throw candidateFailure
  }
  if (sawUnrestorablePage) {
    throw new Error('阅读位置已变化，已保留当前窗口')
  }
  throw new Error(exhaustedError)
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
  canRestoreViewport?: CanRestoreViewportCallback,
  signal?: AbortSignal,
): Promise<{ page: ArkmeTimelinePage; rebuiltAround: boolean }> {
  signal?.throwIfAborted()
  const candidates = localOnlyOlderRecoveryCursors(currentWindow, MAX_AROUND_RECOVERY_ATTEMPTS)
    .map<AroundCandidate>(cursor => ({ query: cursor.unified!, exact: false }))
  if (candidates.length === 0) {
    throw new Error('已保留当前阅读位置，暂时无法加载更早消息，请重试')
  }
  const page = await recoverAroundCandidates({
    candidates,
    previousEvents: currentWindow?.events ?? [],
    read: readCloud,
    isMissingAnchorError,
    signal,
    requestedAnchor: readingAnchor?.(),
    readingAnchor,
    canRestoreViewport,
    requireAnchorWithoutCallback: true,
    targetModeForPage: candidatePage => inferredOlderRecoveryMode(candidatePage.unified),
    exhaustedError: '已保留当前阅读位置，暂时无法加载更早消息，请重试',
  })
  return { page, rebuiltAround: true }
}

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

export async function refreshUnifiedTimelineWindow(
  previous: ArkmeUnifiedTimelineWindow,
  read: (cursor: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  followTail: boolean,
  readingAnchor?: () => string | undefined,
  canRestoreViewport?: CanRestoreViewportCallback,
  targetMode: 'latest' | 'around' = 'latest',
): Promise<ArkmeTimelinePage> {
  signal.throwIfAborted()
  if (previous.windowTokens.length === 0) {
    // Message-only slices carry no remote coverage. Locate the same history.
    const requestedAnchor = readingAnchor?.()
    const { candidates } = collectAroundCandidates(previous.events, requestedAnchor)
    if (!followTail && candidates.length === 0) throw new Error('已保留当前阅读位置，暂时无法恢复线上窗口')
    if (followTail) {
      const page = await read({ unified: { mode: 'initial' } })
      signal.throwIfAborted()
      const currentAnchor = readingAnchor?.()
      const renderable = (page.unified?.events ?? []).filter(isRenderableTimelineEvent)
      const preserved = canRestoreViewport
        ? canRestoreViewport(renderable, targetMode, page.unified, page)
        : !currentAnchor || readingAnchorRestorable(page.unified, currentAnchor, requestedAnchor, undefined, targetMode, previous.events)
      if (!preserved) {
        throw new Error('阅读位置已变化，已保留当前窗口')
      }
      return page
    }
    return await recoverAroundCandidates({
      candidates,
      previousEvents: previous.events,
      read,
      isMissingAnchorError: isAroundAnchorNotFoundError,
      signal,
      requestedAnchor,
      readingAnchor,
      canRestoreViewport,
      requireAnchorWithoutCallback: false,
      targetModeForPage: () => targetMode,
      exhaustedError: '已保留当前阅读位置，暂时无法恢复线上窗口',
    })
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
