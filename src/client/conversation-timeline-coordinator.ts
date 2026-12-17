import {
  unifiedTimelineEventMatchesAnchorId,
  unifiedTimelineEventRowId,
  type ArkmeUnifiedTimelineEvent,
  type ArkmeUnifiedTimelineWindow,
} from '../unified-chat-timeline.js'
import { recordOwnerId } from '../record-owner-id.js'
import type { ArkmeTimelineCursor } from '../types.js'
import type {
  ArkmeChatTimelineSourceDeltaSnapshot,
  ArkmeInterwovenSourceInvalidationSnapshot,
} from './chat-directory-store.js'
import type {
  ArkmeConversationTimelineSnapshot,
  ArkmeConversationViewportSnapshot,
} from './conversation-memory-cache.js'
import { conversationViewportAroundCursor } from './conversation-timeline-refresh.js'

const MAX_TRACKED_WATERMARK_SOURCES = 128
const MAX_MEMBER_PROFILE_RETRIES = 2

export type TimelineWatermarkReadDirection = 'initial' | 'refresh' | 'around' | 'older' | 'newer'

export interface TimelineReconcileStatus {
  readonly pending: boolean
  readonly deltaPending: boolean
  readonly interwovenPending: boolean
  readonly interwovenScheduled: boolean
  readonly hasPendingWindowMutation: boolean
  readonly retryKey: string
}

export type ScheduledTimelineRefreshReason = 'none' | 'member-profile' | 'other'

interface SourceWatermarkState {
  appliedUnifiedDelta: number
  appliedLegacyDelta: number
  appliedDeltaMutation: number
  appliedInterwoven: number
  scheduledInterwoven: number
  appliedInterwovenMutation: number
  scheduledInterwovenMutation: number
  pendingMemberProfileEventIds: Set<string>
  memberProfileRetries: number
  scheduledRefreshReason: ScheduledTimelineRefreshReason
}

function emptySourceWatermarkState(): SourceWatermarkState {
  return {
    appliedUnifiedDelta: 0,
    appliedLegacyDelta: 0,
    appliedDeltaMutation: 0,
    appliedInterwoven: 0,
    scheduledInterwoven: 0,
    appliedInterwovenMutation: 0,
    scheduledInterwovenMutation: 0,
    pendingMemberProfileEventIds: new Set<string>(),
    memberProfileRetries: 0,
    scheduledRefreshReason: 'none',
  }
}

export interface MemberProfileReconcileResult {
  readonly hasPending: boolean
  readonly canSchedule: boolean
  readonly cleared: boolean
}

const PENDING_MEMBER_PROFILE_SENTINEL = '__pending_member_profile__'

function memberJoinEventIds(unified: Pick<ArkmeUnifiedTimelineWindow, 'events'> | undefined): string[] {
  return unified?.events.flatMap(event => event.kind === 'member-join' ? [event.eventId] : []) ?? []
}

/**
 * Single source of truth for per-conversation timeline invalidation and mutation watermarks.
 * Keeps unified delta (`revision`), legacy delta (`invalidationRevision`), window-mutation
 * (`windowMutationRevision`), and interwoven committed vs scheduled watermarks strictly separated.
 */
export class ConversationTimelineWatermarkTracker {
  private readonly sources = new Map<string, SourceWatermarkState>()

  clear(): void {
    this.sources.clear()
  }

  get size(): number {
    return this.sources.size
  }

  private peek(sourceKey: string): SourceWatermarkState | undefined {
    return this.sources.get(sourceKey)
  }

  private touch(sourceKey: string): SourceWatermarkState {
    const existing = this.sources.get(sourceKey)
    if (existing !== undefined) {
      this.sources.delete(sourceKey)
      this.sources.set(sourceKey, existing)
      return existing
    }
    const created = emptySourceWatermarkState()
    this.sources.set(sourceKey, created)
    while (this.sources.size > MAX_TRACKED_WATERMARK_SOURCES) {
      const oldest = this.sources.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.sources.delete(oldest)
    }
    return created
  }

  isForegroundInvalidated(
    sourceKey: string,
    isUnified: boolean,
    delta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'windowMutationRevision' | 'invalidationRevision'>,
  ): boolean {
    const state = this.peek(sourceKey)
    if (isUnified) {
      return delta.windowMutationRevision > (state?.appliedDeltaMutation ?? 0)
    }
    return delta.invalidationRevision > (state?.appliedLegacyDelta ?? 0)
  }

  hasPendingWindowMutation(
    sourceKey: string,
    delta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'windowMutationRevision'>,
    interwoven?: Pick<ArkmeInterwovenSourceInvalidationSnapshot, 'windowMutationRevision'>,
  ): boolean {
    const state = this.peek(sourceKey)
    return delta.windowMutationRevision > (state?.appliedDeltaMutation ?? 0)
      || (interwoven?.windowMutationRevision ?? 0) > (state?.appliedInterwovenMutation ?? 0)
  }

  /**
   * Tracks per-window unhydrated `member-join` event IDs so unrelated adjacent `older`/`newer`
   * pages never reset the compensation retry budget while a pending row remains in the window.
   */
  reconcileMemberProfiles(
    sourceKey: string,
    params: {
      readonly replacesWindow: boolean
      readonly pageEvents: Pick<ArkmeUnifiedTimelineWindow, 'events' | 'sources'> | undefined
      readonly windowEvents: Pick<ArkmeUnifiedTimelineWindow, 'events'> | undefined
      readonly memberProfilesPending: boolean
    },
  ): MemberProfileReconcileResult {
    const existing = this.peek(sourceKey)
    const hadPending = (existing?.pendingMemberProfileEventIds.size ?? 0) > 0
    if (!hadPending && !params.memberProfilesPending) {
      return { hasPending: false, canSchedule: false, cleared: false }
    }
    const state = this.touch(sourceKey)
    const pending = state.pendingMemberProfileEventIds
    const pageJoinIds = memberJoinEventIds(params.pageEvents)
    const windowJoinIds = new Set(memberJoinEventIds(params.windowEvents))
    const groupMetadataGap = params.pageEvents?.sources.some(
      source => source.source === 'group_metadata' && source.status === 'gap',
    ) === true

    if (params.replacesWindow) {
      if (params.memberProfilesPending) {
        pending.clear()
        if (pageJoinIds.length > 0) {
          for (const id of pageJoinIds) pending.add(id)
        } else {
          pending.add(PENDING_MEMBER_PROFILE_SENTINEL)
        }
      } else if (!groupMetadataGap) {
        pending.clear()
      } else {
        for (const id of [...pending]) {
          if (id !== PENDING_MEMBER_PROFILE_SENTINEL && !windowJoinIds.has(id)) pending.delete(id)
        }
      }
    } else {
      for (const id of [...pending]) {
        if (id !== PENDING_MEMBER_PROFILE_SENTINEL && !windowJoinIds.has(id)) pending.delete(id)
      }
      if (params.memberProfilesPending) {
        if (pageJoinIds.length > 0) {
          for (const id of pageJoinIds) pending.add(id)
        } else {
          pending.add(PENDING_MEMBER_PROFILE_SENTINEL)
        }
      } else {
        for (const id of pageJoinIds) pending.delete(id)
      }
    }

    const cleared = hadPending && pending.size === 0
    if (pending.size === 0) {
      state.memberProfileRetries = 0
      if (state.scheduledRefreshReason === 'member-profile') state.scheduledRefreshReason = 'none'
    }
    const canSchedule = params.memberProfilesPending && state.memberProfileRetries < MAX_MEMBER_PROFILE_RETRIES

    return {
      hasPending: pending.size > 0,
      canSchedule,
      cleared,
    }
  }

  /**
   * Registers the coalesced refresh reason for a conversation window with strict priority:
   * ordinary reconcile/catchup/realtime refreshes (`other`) always take precedence over
   * `member-profile` so a shared timer never charges member-profile budget for an ordinary refresh.
   */
  scheduleRefreshReason(sourceKey: string, reason: 'member-profile' | 'other'): boolean {
    if (reason === 'other') {
      this.touch(sourceKey).scheduledRefreshReason = 'other'
      return true
    }
    const state = this.peek(sourceKey)
    if (state === undefined || state.pendingMemberProfileEventIds.size === 0) return false
    if (state.memberProfileRetries >= MAX_MEMBER_PROFILE_RETRIES) return false
    if (state.scheduledRefreshReason !== 'other') {
      state.scheduledRefreshReason = 'member-profile'
    }
    return true
  }

  /**
   * Atomically claims the pending coalesced refresh reason for one dispatched refresh (`initial` or
   * `refresh`) without charging retry budget yet. The caller settles member-profile budget only
   * once a real non-cacheOnly remote request actually completes or fails without preemption/abort.
   */
  takeScheduledRefreshReason(sourceKey: string): ScheduledTimelineRefreshReason {
    const state = this.peek(sourceKey)
    if (state === undefined) return 'none'
    const reason = state.scheduledRefreshReason
    state.scheduledRefreshReason = 'none'
    return reason
  }

  /**
   * Charges one member-profile retry slot after a member-profile-driven refresh executes a real
   * non-cacheOnly remote read (never when cancelled/preempted in the browser queue or offline).
   */
  chargeMemberProfileRetry(sourceKey: string): boolean {
    const state = this.peek(sourceKey)
    if (state === undefined || state.pendingMemberProfileEventIds.size === 0) return false
    if (state.memberProfileRetries >= MAX_MEMBER_PROFILE_RETRIES) return false
    state.memberProfileRetries += 1
    return true
  }

  /**
   * Clears any queued refresh reason when a scheduled timer is superseded, early-returned offline,
   * or cancelled on conversation/account reset (never consuming member-profile budget).
   */
  clearScheduledRefreshReason(sourceKey?: string): void {
    if (sourceKey !== undefined) {
      const state = this.peek(sourceKey)
      if (state !== undefined) state.scheduledRefreshReason = 'none'
      return
    }
    for (const state of this.sources.values()) {
      state.scheduledRefreshReason = 'none'
    }
  }

  clearPendingMemberProfiles(sourceKey: string): void {
    const state = this.peek(sourceKey)
    if (state === undefined) return
    state.pendingMemberProfileEventIds.clear()
    state.memberProfileRetries = 0
    if (state.scheduledRefreshReason === 'member-profile') state.scheduledRefreshReason = 'none'
  }

  hasPendingDeltaRevision(
    sourceKey: string,
    isUnified: boolean,
    tailOnly: boolean,
    revision: number,
  ): boolean {
    const state = this.peek(sourceKey)
    if (!isUnified) {
      return revision > (state?.appliedLegacyDelta ?? 0)
    }
    if (tailOnly) {
      return revision > (state?.appliedDeltaMutation ?? 0)
    }
    return revision > (state?.appliedUnifiedDelta ?? 0)
  }

  shouldScheduleInterwovenDebounce(
    sourceKey: string,
    tailOnly: boolean,
    effectiveRevision: number,
  ): boolean {
    const state = this.peek(sourceKey)
    const applied = tailOnly ? (state?.appliedInterwovenMutation ?? 0) : (state?.appliedInterwoven ?? 0)
    const scheduled = tailOnly ? (state?.scheduledInterwovenMutation ?? 0) : (state?.scheduledInterwoven ?? 0)
    return effectiveRevision > Math.max(applied, scheduled)
  }

  isInterwovenRevisionPending(sourceKey: string, tailOnly: boolean, revision: number): boolean {
    const state = this.peek(sourceKey)
    const applied = tailOnly ? (state?.appliedInterwovenMutation ?? 0) : (state?.appliedInterwoven ?? 0)
    return revision > applied
  }

  markInterwovenScheduled(sourceKey: string, tailOnly: boolean, revision: number): void {
    const state = this.touch(sourceKey)
    if (tailOnly) {
      state.scheduledInterwovenMutation = Math.max(state.scheduledInterwovenMutation, revision)
    } else {
      state.scheduledInterwoven = Math.max(state.scheduledInterwoven, revision)
    }
  }

  markLiveTailProjected(
    sourceKey: string,
    delta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'windowMutationRevision'>,
  ): void {
    const state = this.touch(sourceKey)
    if (delta.windowMutationRevision <= state.appliedDeltaMutation) {
      state.appliedUnifiedDelta = Math.max(state.appliedUnifiedDelta, delta.revision)
    }
  }

  commitUnifiedRead(
    sourceKey: string,
    params: {
      readonly direction: TimelineWatermarkReadDirection
      readonly tailOnly: boolean
      readonly authoritative: boolean
      readonly deltaStart: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'windowMutationRevision'>
      readonly interwovenStart: Pick<ArkmeInterwovenSourceInvalidationSnapshot, 'revision' | 'windowMutationRevision'>
    },
  ): void {
    if (!params.authoritative) return
    const state = this.touch(sourceKey)
    const { direction, tailOnly, deltaStart, interwovenStart } = params
    if (direction === 'initial' || direction === 'refresh' || direction === 'around') {
      state.appliedDeltaMutation = Math.max(state.appliedDeltaMutation, deltaStart.windowMutationRevision)
      state.appliedInterwovenMutation = Math.max(state.appliedInterwovenMutation, interwovenStart.windowMutationRevision)
      state.scheduledInterwovenMutation = Math.max(state.scheduledInterwovenMutation, interwovenStart.windowMutationRevision)
      if (!tailOnly) {
        state.appliedUnifiedDelta = Math.max(state.appliedUnifiedDelta, deltaStart.revision)
        state.appliedInterwoven = Math.max(state.appliedInterwoven, interwovenStart.revision)
        state.scheduledInterwoven = Math.max(state.scheduledInterwoven, interwovenStart.revision)
      }
      return
    }
    if (direction === 'newer' && !tailOnly) {
      // Reaching the live tail via newer satisfies pure tail arrivals, but must never
      // acknowledge an unapplied window-level mutation or interwoven invalidation.
      if (deltaStart.windowMutationRevision <= state.appliedDeltaMutation) {
        state.appliedUnifiedDelta = Math.max(state.appliedUnifiedDelta, deltaStart.revision)
      }
      if (interwovenStart.windowMutationRevision <= state.appliedInterwovenMutation) {
        state.appliedInterwoven = Math.max(state.appliedInterwoven, interwovenStart.revision)
        state.scheduledInterwoven = Math.max(state.scheduledInterwoven, interwovenStart.revision)
      }
    }
  }

  commitLegacyRead(
    sourceKey: string,
    params: {
      readonly authoritative: boolean
      readonly deltaStart: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'invalidationRevision' | 'windowMutationRevision'>
    },
  ): void {
    if (!params.authoritative) return
    const state = this.touch(sourceKey)
    state.appliedLegacyDelta = Math.max(state.appliedLegacyDelta, params.deltaStart.invalidationRevision)
    state.appliedDeltaMutation = Math.max(state.appliedDeltaMutation, params.deltaStart.windowMutationRevision)
  }

  evaluateReconcile(
    sourceKey: string,
    tailOnly: boolean,
    latestDelta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'windowMutationRevision'>,
    latestInterwoven: Pick<ArkmeInterwovenSourceInvalidationSnapshot, 'revision' | 'windowMutationRevision'>,
  ): TimelineReconcileStatus {
    const state = this.peek(sourceKey)
    const deltaTarget = tailOnly ? latestDelta.windowMutationRevision : latestDelta.revision
    const deltaApplied = tailOnly ? (state?.appliedDeltaMutation ?? 0) : (state?.appliedUnifiedDelta ?? 0)
    const interwovenTarget = tailOnly ? latestInterwoven.windowMutationRevision : latestInterwoven.revision
    const interwovenApplied = tailOnly ? (state?.appliedInterwovenMutation ?? 0) : (state?.appliedInterwoven ?? 0)
    const interwovenScheduled = tailOnly ? (state?.scheduledInterwovenMutation ?? 0) : (state?.scheduledInterwoven ?? 0)
    const deltaPending = deltaTarget > deltaApplied
    const interwovenPending = interwovenTarget > interwovenApplied
    const hasPendingWindowMutation = latestDelta.windowMutationRevision > (state?.appliedDeltaMutation ?? 0)
      || latestInterwoven.windowMutationRevision > (state?.appliedInterwovenMutation ?? 0)
    return {
      pending: deltaPending || interwovenPending,
      deltaPending,
      interwovenPending,
      interwovenScheduled: interwovenTarget <= interwovenScheduled,
      hasPendingWindowMutation,
      // Key retries strictly on window-level mutation revisions so live tail message arrivals
      // cannot keep resetting retry budgets during persistent upstream outages.
      retryKey: `${sourceKey}:reconcile:${tailOnly ? 'm' : 'r'}:${latestDelta.windowMutationRevision}:${latestInterwoven.windowMutationRevision}`,
    }
  }

  needsCatchupAfterUnifiedRead(
    sourceKey: string,
    params: {
      readonly tailOnly: boolean
      readonly deltaStart: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'windowMutationRevision'>
      readonly interwovenStart: Pick<ArkmeInterwovenSourceInvalidationSnapshot, 'revision' | 'windowMutationRevision'>
      readonly latestDelta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'windowMutationRevision'>
      readonly latestInterwoven: Pick<ArkmeInterwovenSourceInvalidationSnapshot, 'revision' | 'windowMutationRevision'>
    },
  ): boolean {
    const state = this.peek(sourceKey)
    const { tailOnly, deltaStart, interwovenStart, latestDelta, latestInterwoven } = params
    const deltaCatchup = tailOnly
      ? latestDelta.windowMutationRevision > Math.max(state?.appliedDeltaMutation ?? 0, deltaStart.windowMutationRevision)
      : latestDelta.revision > Math.max(state?.appliedUnifiedDelta ?? 0, deltaStart.revision)
    const interwovenCatchup = tailOnly
      ? latestInterwoven.windowMutationRevision > interwovenStart.windowMutationRevision
      : latestInterwoven.revision > interwovenStart.revision
    return deltaCatchup || interwovenCatchup
  }

  needsRefreshAfterAround(
    sourceKey: string,
    params: {
      readonly isUnified: boolean
      readonly tailOnly: boolean
      readonly latestDelta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'invalidationRevision' | 'windowMutationRevision'>
      readonly latestInterwoven: Pick<ArkmeInterwovenSourceInvalidationSnapshot, 'revision' | 'windowMutationRevision'>
    },
  ): boolean {
    const state = this.peek(sourceKey)
    if (!params.isUnified) {
      return params.latestDelta.invalidationRevision > (state?.appliedLegacyDelta ?? 0)
    }
    const deltaNeeds = params.tailOnly
      ? params.latestDelta.windowMutationRevision > (state?.appliedDeltaMutation ?? 0)
      : params.latestDelta.revision > (state?.appliedUnifiedDelta ?? 0)
    const interwovenNeeds = params.tailOnly
      ? params.latestInterwoven.windowMutationRevision > (state?.appliedInterwovenMutation ?? 0)
      : params.latestInterwoven.revision > (state?.appliedInterwoven ?? 0)
    return deltaNeeds || interwovenNeeds
  }

  needsRefreshAfterAroundFailure(
    sourceKey: string,
    params: {
      readonly cachedIsLegacy: boolean
      readonly cachedTailOnly: boolean
      readonly latestDelta: Pick<ArkmeChatTimelineSourceDeltaSnapshot, 'revision' | 'invalidationRevision' | 'windowMutationRevision'>
    },
  ): boolean {
    const state = this.peek(sourceKey)
    if (params.cachedIsLegacy) {
      return params.latestDelta.invalidationRevision > (state?.appliedLegacyDelta ?? 0)
    }
    if (params.cachedTailOnly) {
      return params.latestDelta.windowMutationRevision > (state?.appliedDeltaMutation ?? 0)
    }
    return params.latestDelta.revision > (state?.appliedUnifiedDelta ?? 0)
  }
}

export type WindowInvalidRecoveryPlan =
  | { readonly kind: 'initial' }
  | {
    readonly kind: 'around'
    readonly viewport: ArkmeConversationViewportSnapshot
    /** Nearest anchorable neighbor fallback when the visible row itself was a non-anchorable card (e.g. world_public). */
    readonly fallbackAnchorId?: string
    /** Timeline source of the original non-anchorable row so fallback commit distinguishes authoritative filtering from transient source gaps. */
    readonly fallbackSource?: ArkmeUnifiedTimelineEvent['source']
  }
  | { readonly kind: 'preserve-error'; readonly message: string }

const WINDOW_EXPIRED_PRESERVE_ERROR = '阅读窗口已过期，已保留当前位置，请通过搜索或日历重新定位'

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

/**
 * Resolves the viewport snapshot right before committing a rebuilt window so user scrolling
 * while the recovery request was in flight is preserved whenever the currently visible row
 * exists in the rebuilt window.
 */
export function resolveRebuiltViewport(params: {
  readonly rebuiltWindow: Pick<ArkmeUnifiedTimelineWindow, 'events'> | undefined
  readonly liveViewport: ArkmeConversationViewportSnapshot | undefined
  readonly plannedViewport: ArkmeConversationViewportSnapshot | undefined
  readonly fallbackAnchorId?: string | undefined
  readonly measureAnchorOffset?: ((anchorId: string) => number | undefined) | undefined
}): ArkmeConversationViewportSnapshot | undefined {
  const { rebuiltWindow, liveViewport, plannedViewport, fallbackAnchorId, measureAnchorOffset } = params
  if (liveViewport?.stickToBottom === true && plannedViewport?.stickToBottom === true) {
    return { scrollTop: 0, stickToBottom: true }
  }
  if (liveViewport?.anchorId && unifiedWindowContainsAnchor(rebuiltWindow, liveViewport.anchorId)) {
    return { ...liveViewport, stickToBottom: false }
  }
  if (plannedViewport?.anchorId && unifiedWindowContainsAnchor(rebuiltWindow, plannedViewport.anchorId)) {
    const liveOffset = measureAnchorOffset?.(plannedViewport.anchorId)
    const { anchorOffset: plannedOffset, ...basePlanned } = plannedViewport
    const nextOffset = liveOffset ?? plannedOffset
    return {
      ...basePlanned,
      ...(liveViewport === undefined ? {} : { scrollTop: liveViewport.scrollTop }),
      stickToBottom: false,
      ...(nextOffset === undefined ? {} : { anchorOffset: nextOffset }),
    }
  }
  if (fallbackAnchorId && unifiedWindowContainsAnchor(rebuiltWindow, fallbackAnchorId)) {
    const liveOffset = measureAnchorOffset?.(fallbackAnchorId)
    const { anchorOffset: _staleOffset, ...basePlanned } = plannedViewport ?? { scrollTop: liveViewport?.scrollTop ?? 0, stickToBottom: false }
    return {
      ...basePlanned,
      ...(liveViewport === undefined ? {} : { scrollTop: liveViewport.scrollTop }),
      stickToBottom: false,
      anchorId: fallbackAnchorId,
      ...(liveOffset === undefined ? {} : { anchorOffset: liveOffset }),
    }
  }
  if (!plannedViewport?.anchorId && liveViewport?.stickToBottom === false && Boolean(liveViewport.anchorId)) {
    return { scrollTop: liveViewport.scrollTop, stickToBottom: false }
  }
  return plannedViewport
}

interface AnchorableEventLocator {
  readonly anchorId: string
  readonly messageAnchor?: { readonly itemUid: string; readonly recordOwnerUserId: number | string }
  readonly contextRef?: string
  readonly systemRef?: string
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

function findNearestAnchorableEvent(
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

/**
 * Plans safe recovery from `chat-timeline-window-invalid` without losing the user's visible row
 * or jumping a bottom-stuck reader back to the oldest message in the window.
 *
 * When the visible row is not directly anchorable (e.g. a `world_public` card or `moment`),
 * selects the nearest anchorable neighbor by index distance while keeping `viewport.anchorId`
 * pointing to the original visible row so `readConversationTimelineEntry` verifies its presence
 * before committing the rebuilt window.
 */
export function planWindowInvalidRecovery(params: {
  readonly recoveryWindow: Pick<ArkmeConversationTimelineSnapshot, 'unified' | 'mode'> | undefined
  readonly savedReading: ArkmeConversationViewportSnapshot | undefined
  readonly liveReading: ArkmeConversationViewportSnapshot | undefined
}): WindowInvalidRecoveryPlan {
  const { recoveryWindow, savedReading, liveReading } = params
  if (recoveryWindow === undefined || recoveryWindow.unified === undefined) return { kind: 'initial' }
  const unified = recoveryWindow.unified

  const liveMatchesRestoredBottom = liveReading?.stickToBottom === true
    && !(savedReading?.stickToBottom === false && savedReading.scrollTop > 0 && liveReading.scrollTop === 0)
  const reading = liveMatchesRestoredBottom
    ? liveReading
    : liveReading?.anchorId
      ? (savedReading && savedReading.anchorId === liveReading.anchorId
        ? { ...savedReading, ...liveReading }
        : liveReading)
      : savedReading?.anchorId
        ? savedReading
        : liveReading ?? savedReading
  const isScrolledUp = reading?.stickToBottom === false && Boolean(reading.anchorId)
  const isHistoricalAround = recoveryWindow.mode === 'around' && unified.newerHasMore

  // A reader stuck at the live latest edge (or unfocused with no visible reading anchor in a caught-up window)
  // should rebuild the latest window directly instead of jumping back to an older history anchor.
  if (!isScrolledUp && !isHistoricalAround) {
    return { kind: 'initial' }
  }

  const baseReading: ArkmeConversationViewportSnapshot = reading ?? { scrollTop: 0, stickToBottom: false }
  const originalAnchorId = reading?.anchorId

  if (reading !== undefined && conversationViewportAroundCursor({ ...reading, stickToBottom: false }) !== undefined) {
    return {
      kind: 'around',
      viewport: { ...reading, stickToBottom: false },
    }
  }

  const events = unified.events
  if (originalAnchorId) {
    const targetIndex = events.findIndex(event => unifiedTimelineEventMatchesAnchorId(event, originalAnchorId))
    if (targetIndex < 0) {
      return { kind: 'preserve-error', message: WINDOW_EXPIRED_PRESERVE_ERROR }
    }
    const locator = findNearestAnchorableEvent(events, targetIndex)
    if (locator === undefined) {
      return { kind: 'preserve-error', message: WINDOW_EXPIRED_PRESERVE_ERROR }
    }
    return {
      kind: 'around',
      viewport: {
        ...baseReading,
        stickToBottom: false,
        // Keep the user's actual visible row identity first; if the non-anchorable row was filtered
        // out (e.g. private chat subscription scope change), the caller can fall back to `fallbackAnchorId`.
        anchorId: originalAnchorId,
        ...(locator.messageAnchor ? { messageAnchor: locator.messageAnchor } : {}),
        ...(locator.contextRef ? { contextRef: locator.contextRef } : {}),
        ...(locator.systemRef ? { systemRef: locator.systemRef } : {}),
      },
      ...(locator.anchorId !== originalAnchorId ? {
        fallbackAnchorId: locator.anchorId,
        fallbackSource: events[targetIndex]!.source,
      } : {}),
    }
  }

  // No DOM anchorId available while in an un-caught-up historical around window:
  // pick from the bottom edge when stickToBottom is true (never jump to oldest index 0),
  // or from the middle otherwise.
  const startIndex = reading?.stickToBottom === true ? Math.max(0, events.length - 1) : Math.floor(events.length / 2)
  const locator = findNearestAnchorableEvent(events, startIndex)
  if (locator === undefined) {
    return { kind: 'preserve-error', message: WINDOW_EXPIRED_PRESERVE_ERROR }
  }
  return {
    kind: 'around',
    viewport: {
      ...baseReading,
      stickToBottom: false,
      anchorId: locator.anchorId,
      ...(locator.messageAnchor ? { messageAnchor: locator.messageAnchor } : {}),
      ...(locator.contextRef ? { contextRef: locator.contextRef } : {}),
      ...(locator.systemRef ? { systemRef: locator.systemRef } : {}),
    },
  }
}
