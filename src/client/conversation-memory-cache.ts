// PARITY_SPEC: docs/feature-parity/chat-display-order-inversion.md
import type {
  ArkmeGroupAiPolishNotice,
  ArkmeGroupAiPolishSnapshot,
  ArkmeInterwovenMention,
  ArkmeInterwovenState,
  ArkmeTimelineCursor,
  ArkmeTimelineItem,
} from '../types.js'
import { unifiedTimelineMessageSequence } from './unified-timeline-send-overlay.js'

export interface ArkmeConversationTimelineSnapshot {
  cache?: import('../types.js').ArkmeTimelinePage['cache'] | undefined
  unified?: import('../unified-chat-timeline.js').ArkmeUnifiedTimelineWindow | undefined
  mode?: 'latest' | 'around'
  aroundSequenceRange?: ArkmeConversationTimelineSequenceRange
  items: ArkmeTimelineItem[]
  aiPolishNotices: ArkmeGroupAiPolishNotice[]
  aiPolishSettings?: ArkmeGroupAiPolishSnapshot
  nextCursor?: ArkmeTimelineCursor
  hasMore: boolean
  newerCursor?: ArkmeTimelineCursor
  newerHasMore?: boolean
  /** Client-only freshness metadata. It is never sent across the Host boundary. */
  fetchedAtMillis?: number
  /** Record-owner projection revision. Chat timelines must use latestSequence instead. */
  recordRevision?: number
  latestSequence?: number
  /** Highest known session sequence confirmed absent from the latest display tail (e.g. inverted display_order_at). */
  exhaustedLatestSequence?: number
}

export interface ArkmeConversationTimelineSequenceRange {
  minimumSequence: number
  maximumSequence: number
}

export type ArkmeConversationViewportSnapshot = import('../conversation-viewport-state.js').ConversationViewportState

export const ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS = 15_000

function latestTimelineSequence(items: readonly ArkmeTimelineItem[]): number {
  return items.reduce((latest, item) => Math.max(latest, item.sequence ?? 0), 0)
}

export function arkmeConversationTimelineContentEqual(
  left: ArkmeConversationTimelineSnapshot | undefined,
  right: ArkmeConversationTimelineSnapshot | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return JSON.stringify(left.unified) === JSON.stringify(right.unified)
    && left.cache?.origin === right.cache?.origin && left.cache?.persistence === right.cache?.persistence && left.cache?.stale === right.cache?.stale
    && (left.mode ?? 'latest') === (right.mode ?? 'latest')
    && JSON.stringify(left.aroundSequenceRange) === JSON.stringify(right.aroundSequenceRange)
    && left.hasMore === right.hasMore
    && left.newerHasMore === right.newerHasMore
    && JSON.stringify(left.nextCursor) === JSON.stringify(right.nextCursor)
    && JSON.stringify(left.newerCursor) === JSON.stringify(right.newerCursor)
    && JSON.stringify(left.items) === JSON.stringify(right.items)
    && JSON.stringify(left.aiPolishNotices) === JSON.stringify(right.aiPolishNotices)
    && JSON.stringify(left.aiPolishSettings) === JSON.stringify(right.aiPolishSettings)
}

export function arkmeConversationTimelineSequenceRange(
  items: readonly ArkmeTimelineItem[],
  previous?: ArkmeConversationTimelineSequenceRange,
): ArkmeConversationTimelineSequenceRange | undefined {
  const sequences = items.flatMap(item => item.sequence === undefined ? [] : [item.sequence])
  if (sequences.length === 0) return previous
  return {
    minimumSequence: Math.min(previous?.minimumSequence ?? Number.POSITIVE_INFINITY, ...sequences),
    maximumSequence: Math.max(previous?.maximumSequence ?? Number.NEGATIVE_INFINITY, ...sequences),
  }
}

export function arkmeConversationTimelineDeltaItems(
  mode: 'latest' | 'around',
  aroundSequenceRange: ArkmeConversationTimelineSequenceRange | undefined,
  currentItems: readonly ArkmeTimelineItem[],
  deltaItems: readonly ArkmeTimelineItem[],
): ArkmeTimelineItem[] {
  if (mode === 'latest') return [...deltaItems]
  const existingIds = new Set(currentItems.map(item => item.itemUid))
  return deltaItems.filter(item => existingIds.has(item.itemUid)
    || item.sequence !== undefined
      && aroundSequenceRange !== undefined
      && item.sequence >= aroundSequenceRange.minimumSequence
      && item.sequence <= aroundSequenceRange.maximumSequence)
}

function arkmeConversationTimelineExpired(
  snapshot: ArkmeConversationTimelineSnapshot | undefined,
  nowMillis: number,
): boolean {
  if (snapshot?.fetchedAtMillis === undefined) return true
  return nowMillis - snapshot.fetchedAtMillis >= ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS
}

export function arkmeShouldRefreshChatTimeline(
  snapshot: ArkmeConversationTimelineSnapshot | undefined,
  nowMillis: number,
  latestSequence?: number,
): boolean {
  if (arkmeConversationTimelineExpired(snapshot, nowMillis)) return true
  const cachedLatestSequence = Math.max(
    snapshot?.exhaustedLatestSequence ?? 0,
    snapshot?.unified ? unifiedTimelineMessageSequence(snapshot.unified)
      : Math.max(snapshot?.latestSequence ?? 0, latestTimelineSequence(snapshot?.items ?? [])),
  )
  return latestSequence !== undefined && latestSequence > cachedLatestSequence
}

export function arkmeShouldRefreshRecordTimeline(
  snapshot: ArkmeConversationTimelineSnapshot | undefined,
  nowMillis: number,
  recordRevision: number,
): boolean {
  if (arkmeConversationTimelineExpired(snapshot, nowMillis)) return true
  return snapshot?.recordRevision !== recordRevision
}

export function arkmeConversationRestoredScrollTop(
  snapshot: ArkmeConversationViewportSnapshot | undefined,
  layout: { currentScrollTop: number; scrollHeight: number; anchorOffset?: number },
): number {
  if (snapshot === undefined || snapshot.stickToBottom) return layout.scrollHeight
  const anchored = snapshot.anchorOffset !== undefined && layout.anchorOffset !== undefined
    ? layout.currentScrollTop + layout.anchorOffset - snapshot.anchorOffset
    : snapshot.scrollTop
  return Math.max(0, Math.min(layout.scrollHeight, anchored))
}

/**
 * Keeps conversation history immediately reusable while Arkme refreshes it in the background.
 * Interwoven moments are staged until the ordinary timeline has produced its first snapshot, so
 * they can never take over an otherwise empty conversation viewport during a cold load.
 */
export class ArkmeConversationMemoryCache {
  private readonly timelines = new Map<string, ArkmeConversationTimelineSnapshot>()
  private readonly interwovenMoments = new Map<string, ArkmeInterwovenMention[]>()
  private readonly interwovenStates = new Map<string, ArkmeInterwovenState>()
  private readonly interwovenRefreshRevisions = new Map<string, number>()
  private readonly pendingInterwovenMoments = new Map<string, ArkmeInterwovenMention[]>()
  private readonly pendingInterwovenRefreshRevisions = new Map<string, number>()
  private readonly viewports = new Map<string, ArkmeConversationViewportSnapshot>()
  private readonly recency = new Map<string, true>()
  private readonly appliedTimelineDeltas = new Map<string, WeakSet<ArkmeTimelineItem>>()
  private readonly unreadFallbackGuards = new Map<string, { readonly through?: number | undefined }>()

  private readonly timelineBytes = new Map<string, number>()
  constructor(private readonly maxSources = 20, private readonly viewportStore?: {
    getViewport(source: string): ArkmeConversationViewportSnapshot | undefined
    storeViewport(source: string, value: ArkmeConversationViewportSnapshot): void
  }) {}

  unappliedTimelineDeltaItems(conversationKey: string, items: readonly ArkmeTimelineItem[]): ArkmeTimelineItem[] {
    const applied = this.appliedTimelineDeltas.get(conversationKey)
    return items.filter(item => !applied?.has(item))
  }

  consumeTimelineDeltaItems(conversationKey: string, items: readonly ArkmeTimelineItem[]): void {
    if (items.length === 0) return
    const applied = this.appliedTimelineDeltas.get(conversationKey) ?? new WeakSet<ArkmeTimelineItem>()
    for (const item of items) applied.add(item)
    this.appliedTimelineDeltas.set(conversationKey, applied)
    this.touch(conversationKey)
  }

  getTimeline(conversationKey: string): ArkmeConversationTimelineSnapshot | undefined {
    const snapshot = this.timelines.get(conversationKey)
    if (snapshot !== undefined) this.touch(conversationKey)
    return snapshot
  }

  getUnreadFallbackGuard(conversationKey: string): { readonly through?: number | undefined } | undefined {
    return this.unreadFallbackGuards.get(conversationKey)
  }

  setUnreadFallbackGuard(conversationKey: string, guard: { readonly through?: number | undefined } | undefined): void {
    if (guard === undefined) {
      this.unreadFallbackGuards.delete(conversationKey)
      return
    }
    this.unreadFallbackGuards.set(conversationKey, guard)
    this.touch(conversationKey)
  }

  storeTimeline(
    conversationKey: string,
    snapshot: ArkmeConversationTimelineSnapshot,
  ): ArkmeInterwovenMention[] | undefined {
    const previous = this.timelines.get(conversationKey)
    const computedLatestSequence = latestTimelineSequence(snapshot.items)
    const mode = snapshot.mode ?? previous?.mode ?? 'latest'
    const { aroundSequenceRange: snapshotAroundSequenceRange, ...snapshotWithoutAroundSequenceRange } = snapshot
    const nextAroundSequenceRange = mode === 'around'
      ? snapshotAroundSequenceRange ?? previous?.aroundSequenceRange
      : undefined
    const latestSequence = snapshot.latestSequence === undefined
        && previous?.latestSequence === undefined
        && computedLatestSequence === 0
      ? undefined
      : Math.max(snapshot.latestSequence ?? 0, previous?.latestSequence ?? 0, computedLatestSequence)
    const next: ArkmeConversationTimelineSnapshot = {
      ...snapshotWithoutAroundSequenceRange,
      mode,
      ...(nextAroundSequenceRange === undefined ? {} : { aroundSequenceRange: nextAroundSequenceRange }),
      ...(snapshot.fetchedAtMillis === undefined && previous?.fetchedAtMillis !== undefined
        ? { fetchedAtMillis: previous.fetchedAtMillis }
        : {}),
      ...(snapshot.recordRevision === undefined && previous?.recordRevision !== undefined
        ? { recordRevision: previous.recordRevision }
        : {}),
      ...(latestSequence === undefined ? {} : { latestSequence }),
    }
    this.timelines.set(conversationKey, next)
    // Conservative UTF-16 upper bound; includes both unified and native projections.
    this.timelineBytes.set(conversationKey, JSON.stringify(next).length * 2)
    this.touch(conversationKey)
    const pending = this.pendingInterwovenMoments.get(conversationKey)
    if (pending === undefined) return undefined
    const pendingRevision = this.pendingInterwovenRefreshRevisions.get(conversationKey) ?? 0
    this.pendingInterwovenMoments.delete(conversationKey)
    this.pendingInterwovenRefreshRevisions.delete(conversationKey)
    this.interwovenMoments.set(conversationKey, pending)
    this.interwovenRefreshRevisions.set(conversationKey, pendingRevision)
    return pending
  }

  getInterwovenMoments(conversationKey: string): ArkmeInterwovenMention[] | undefined {
    const moments = this.interwovenMoments.get(conversationKey)
    if (moments !== undefined) this.touch(conversationKey)
    return moments
  }

  getInterwovenState(conversationKey: string): ArkmeInterwovenState | undefined {
    return this.interwovenStates.get(conversationKey)
  }

  storeInterwovenState(conversationKey: string, state: ArkmeInterwovenState): void {
    this.touch(conversationKey)
    this.interwovenStates.set(conversationKey, state)
  }

  /** Returns true only when the ordinary timeline is ready and the result may be revealed. */
  storeInterwovenMoments(conversationKey: string, moments: ArkmeInterwovenMention[], refreshRevision = 0): boolean {
    this.touch(conversationKey)
    if (!this.timelines.has(conversationKey)) {
      this.pendingInterwovenMoments.set(conversationKey, moments)
      this.pendingInterwovenRefreshRevisions.set(conversationKey, refreshRevision)
      return false
    }
    this.pendingInterwovenMoments.delete(conversationKey)
    this.pendingInterwovenRefreshRevisions.delete(conversationKey)
    this.interwovenMoments.set(conversationKey, moments)
    this.interwovenRefreshRevisions.set(conversationKey, refreshRevision)
    return true
  }

  isInterwovenFresh(conversationKey: string, refreshRevision: number): boolean {
    return this.interwovenMoments.has(conversationKey)
      && this.interwovenRefreshRevisions.get(conversationKey) === refreshRevision
  }

  getViewport(conversationKey: string): ArkmeConversationViewportSnapshot | undefined {
    const viewport = this.viewports.get(conversationKey) ?? this.viewportStore?.getViewport(conversationKey)
    if (viewport !== undefined) this.touch(conversationKey)
    return viewport
  }

  storeViewport(conversationKey: string, viewport: ArkmeConversationViewportSnapshot): void {
    this.viewports.set(conversationKey, viewport)
    this.viewportStore?.storeViewport(conversationKey, viewport)
    this.touch(conversationKey)
  }

  /** A Record mutation may affect several cached sources; preserve viewport and require fresh owner reads. */
  invalidateTimelines(): void {
    for (const [key, snapshot] of this.timelines) this.timelines.set(key, { ...snapshot, fetchedAtMillis: 0, recordRevision: -1 })
  }

  forgetTimeline(conversationKey: string): void {
    this.timelines.delete(conversationKey)
    this.timelineBytes.delete(conversationKey)
    this.appliedTimelineDeltas.delete(conversationKey)
    this.unreadFallbackGuards.delete(conversationKey)
  }

  forgetTimelinesMatching(predicate: (conversationKey: string) => boolean): void {
    for (const key of [...this.timelines.keys()]) {
      if (predicate(key)) this.forgetTimeline(key)
    }
  }

  clear(): void {
    this.timelines.clear()
    this.timelineBytes.clear()
    this.interwovenMoments.clear()
    this.interwovenStates.clear()
    this.interwovenRefreshRevisions.clear()
    this.pendingInterwovenMoments.clear()
    this.pendingInterwovenRefreshRevisions.clear()
    this.viewports.clear()
    this.recency.clear()
    this.appliedTimelineDeltas.clear()
    this.unreadFallbackGuards.clear()
  }

  private touch(conversationKey: string): void {
    this.recency.delete(conversationKey)
    this.recency.set(conversationKey, true)
    while (this.recency.size > Math.max(1, this.maxSources)
      || this.recency.size > 1 && [...this.timelineBytes.values()].reduce((sum, bytes) => sum + bytes, 0) > 32 * 1024 * 1024) {
      const oldest = this.recency.keys().next().value as string | undefined
      if (oldest === undefined) return
      this.recency.delete(oldest)
      this.timelines.delete(oldest)
      this.timelineBytes.delete(oldest)
      this.appliedTimelineDeltas.delete(oldest)
      this.unreadFallbackGuards.delete(oldest)
      this.interwovenMoments.delete(oldest)
      this.interwovenStates.delete(oldest)
      this.interwovenRefreshRevisions.delete(oldest)
      this.pendingInterwovenMoments.delete(oldest)
      this.pendingInterwovenRefreshRevisions.delete(oldest)
      this.viewports.delete(oldest)
    }
  }
}
