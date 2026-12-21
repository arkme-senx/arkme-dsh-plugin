import { describe, expect, it, vi } from 'vitest'
import {
  ConversationTimelineWatermarkTracker,
  planWindowInvalidRecovery,
  resolveRebuiltViewport,
  unifiedWindowContainsAnchor,
  unifiedWindowSourceAuthoritative,
} from '../../src/client/conversation-timeline-coordinator.js'
import { readConversationTimelineEntry } from '../../src/client/conversation-timeline-refresh.js'
import {
  CHAT_TIMELINE_SOURCES,
  unifiedTimelineEventRowId,
  type ArkmeUnifiedTimelineEvent,
  type ArkmeUnifiedTimelineWindow,
} from '../../src/unified-chat-timeline.js'
import type { ArkmeSourceItem, ArkmeTimelineItem, ArkmeTimelinePage } from '../../src/types.js'

const source: ArkmeSourceItem = {
  sourceRef: 'src-coord',
  sourceKey: 'group_chat:coord',
  kind: 'group_chat',
  displayName: '测试群',
  activeAtMillis: 1000,
  unreadCount: 0,
  latestSequence: 200,
}

function makeMessageEvent(sequence: number, ownerId: number | undefined = 7): ArkmeUnifiedTimelineEvent {
  const item: ArkmeTimelineItem = {
    itemUid: `msg-${sequence}`,
    sequence,
    ...(ownerId !== undefined ? { recordOwnerUserId: ownerId } : {}),
    senderName: 'peer',
    isMe: false,
    status: 1,
    sendAtMillis: 1_700_000_000_000 + sequence * 1000,
    title: '',
    textContent: `body-${sequence}`,
    timelineEventId: `msg-${sequence}`,
    timelineOrderTie: String(sequence).padStart(12, '0'),
    timelineItemKey: `key-${sequence}`,
  }
  return {
    kind: 'message',
    eventId: item.itemUid,
    source: 'messages',
    occurredAtMillis: item.sendAtMillis,
    orderTie: item.timelineOrderTie!,
    windowToken: 'tok-1',
    contentStatus: 'available',
    item,
  }
}

function makeWorldPublicEvent(eventId: string, occurredAtMillis: number): ArkmeUnifiedTimelineEvent {
  return {
    kind: 'world-public',
    eventId,
    source: 'world_public',
    occurredAtMillis,
    orderTie: eventId,
    windowToken: 'tok-1',
    contentStatus: 'available',
    recordRef: `rec-${eventId}`,
    authorName: 'author',
  }
}

function makeWindow(
  events: ArkmeUnifiedTimelineEvent[],
  opts: {
    complete?: boolean
    newerHasMore?: boolean
    windowTokens?: string[]
  } = {},
): ArkmeUnifiedTimelineWindow {
  return {
    protocolVersion: 2,
    events,
    sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready' as const, itemCount: 0 })),
    complete: opts.complete ?? true,
    windowTokens: opts.windowTokens ?? ['tok-1'],
    hasMore: false,
    olderHasMore: false,
    newerHasMore: opts.newerHasMore ?? false,
    newerCursor: 'after-tail',
  }
}

describe('ConversationTimelineWatermarkTracker', () => {
  it('separates unified delta, legacy delta, windowMutation, and interwoven watermarks without cross-dimension drift', () => {
    const tracker = new ConversationTimelineWatermarkTracker()
    const key = 'test:42:group_chat:coord'

    // Tail-only publish advances revision to 5 while invalidationRevision and windowMutationRevision stay 0.
    const tailOnlyDelta = { revision: 5, invalidationRevision: 0, windowMutationRevision: 0 }
    const tailOnlyInterwoven = { revision: 5, windowMutationRevision: 0 }
    expect(tracker.isForegroundInvalidated(key, true, tailOnlyDelta)).toBe(false)
    expect(tracker.hasPendingDeltaRevision(key, true, true, tailOnlyDelta.windowMutationRevision)).toBe(false)
    expect(tracker.hasPendingDeltaRevision(key, true, false, tailOnlyDelta.revision)).toBe(true)

    // Historical around authoritative read commits mutations (0) but does NOT acknowledge tail revisions.
    tracker.commitUnifiedRead(key, {
      direction: 'around',
      tailOnly: true,
      authoritative: true,
      deltaStart: tailOnlyDelta,
      interwovenStart: tailOnlyInterwoven,
    })
    expect(tracker.hasPendingDeltaRevision(key, true, false, tailOnlyDelta.revision)).toBe(true)
    expect(tracker.shouldScheduleInterwovenDebounce(key, false, tailOnlyInterwoven.revision)).toBe(true)

    // Non-authoritative (stale / partial gap) read must NOT advance any watermark.
    const mutatedDelta = { revision: 6, invalidationRevision: 1, windowMutationRevision: 1 }
    const mutatedInterwoven = { revision: 6, windowMutationRevision: 1 }
    tracker.commitUnifiedRead(key, {
      direction: 'refresh',
      tailOnly: true,
      authoritative: false,
      deltaStart: mutatedDelta,
      interwovenStart: mutatedInterwoven,
    })
    expect(tracker.isForegroundInvalidated(key, true, mutatedDelta)).toBe(true)
    expect(tracker.hasPendingWindowMutation(key, mutatedDelta, mutatedInterwoven)).toBe(true)

    // Retry key stays strictly bound to windowMutationRevision so pure tail revisions never reset retry budget.
    const r1 = tracker.evaluateReconcile(key, false, { revision: 6, windowMutationRevision: 1 }, { revision: 6, windowMutationRevision: 1 })
    const r2 = tracker.evaluateReconcile(key, false, { revision: 99, windowMutationRevision: 1 }, { revision: 88, windowMutationRevision: 1 })
    expect(r1.retryKey).toBe(r2.retryKey)
    expect(r1.pending).toBe(true)
    expect(r1.hasPendingWindowMutation).toBe(true)

    // Final newer page reaching live tail does NOT swallow unapplied window mutation.
    tracker.commitUnifiedRead(key, {
      direction: 'newer',
      tailOnly: false,
      authoritative: true,
      deltaStart: mutatedDelta,
      interwovenStart: mutatedInterwoven,
    })
    expect(tracker.hasPendingDeltaRevision(key, true, false, mutatedDelta.revision)).toBe(true)
    expect(tracker.shouldScheduleInterwovenDebounce(key, false, mutatedInterwoven.revision)).toBe(true)

    // Authoritative refresh commits all watermarks and clears pending status.
    tracker.commitUnifiedRead(key, {
      direction: 'refresh',
      tailOnly: false,
      authoritative: true,
      deltaStart: mutatedDelta,
      interwovenStart: mutatedInterwoven,
    })
    expect(tracker.evaluateReconcile(key, false, mutatedDelta, mutatedInterwoven).pending).toBe(false)
    expect(tracker.isForegroundInvalidated(key, true, mutatedDelta)).toBe(false)

    // Legacy read tracks invalidationRevision independently without being masked by unified revision.
    expect(tracker.isForegroundInvalidated(key, false, mutatedDelta)).toBe(true)
    tracker.commitLegacyRead(key, { authoritative: true, deltaStart: mutatedDelta })
    expect(tracker.isForegroundInvalidated(key, false, mutatedDelta)).toBe(false)
  })

  it('bounds tracked sources with LRU eviction and clears cleanly on account switch', () => {
    const tracker = new ConversationTimelineWatermarkTracker()
    for (let i = 0; i < 140; i += 1) {
      tracker.markInterwovenScheduled(`acc:src-${i}`, true, 1)
    }
    expect(tracker.size).toBe(128)
    tracker.clear()
    expect(tracker.size).toBe(0)
  })
})

describe('planWindowInvalidRecovery', () => {
  it('picks nearest anchorable message for non-anchorable visible row while preserving original anchorId verification (R5-003)', async () => {
    const worldCard = makeWorldPublicEvent('world-public-95', 1_700_000_095_500)
    const events: ArkmeUnifiedTimelineEvent[] = [
      makeMessageEvent(10),
      makeMessageEvent(20),
      makeMessageEvent(95),
      worldCard,
      makeMessageEvent(96),
    ]
    const recoveryWindow = { mode: 'around' as const, unified: makeWindow(events, { newerHasMore: false }) }
    const plan = planWindowInvalidRecovery({
      recoveryWindow,
      savedReading: undefined,
      liveReading: { scrollTop: 400, stickToBottom: false, anchorId: 'world-public-95' },
    })

    expect(plan.kind).toBe('around')
    if (plan.kind !== 'around') throw new Error('expected around plan')
    // Must pick nearest anchorable neighbor (msg-96 or msg-95), NEVER the oldest message (msg-10),
    // keep anchorId as 'world-public-95' first, and expose fallbackAnchorId='message:msg-96' for filtered cards.
    expect(plan.viewport.messageAnchor?.itemUid).toBe('msg-96')
    expect(plan.viewport.anchorId).toBe('world-public-95')
    expect(plan.fallbackAnchorId).toBe('message:msg-96')
    expect(plan.fallbackSource).toBe('world_public')
    expect(unifiedWindowContainsAnchor(makeWindow([makeMessageEvent(95), makeMessageEvent(96)]), 'world-public-95')).toBe(false)
    expect(unifiedWindowContainsAnchor(makeWindow([makeMessageEvent(95), makeMessageEvent(96)]), 'message:msg-96')).toBe(true)
    expect(unifiedWindowSourceAuthoritative({
      complete: true,
      sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready' as const, itemCount: 0 })),
    }, 'world_public')).toBe(true)
    expect(unifiedWindowSourceAuthoritative({
      complete: false,
      sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: source === 'world_public' ? 'gap' as const : 'ready' as const, itemCount: 0 })),
    }, 'world_public')).toBe(false)

    // When rebuilt window includes 'world-public-95', recovery succeeds.
    const readWithCard = vi.fn(async (): Promise<ArkmeTimelinePage> => ({
      source,
      items: [],
      unified: makeWindow([makeMessageEvent(95), worldCard, makeMessageEvent(96)]),
      hasMore: false,
    }))
    const recovered = await readConversationTimelineEntry(plan.viewport, readWithCard, new AbortController().signal)
    expect(recovered.unified?.events.some(e => e.eventId === 'world-public-95')).toBe(true)

    // When rebuilt window omits 'world-public-95', readConversationTimelineEntry rejects to preserve existing window.
    const readWithoutCard = vi.fn(async (): Promise<ArkmeTimelinePage> => ({
      source,
      items: [],
      unified: makeWindow([makeMessageEvent(95), makeMessageEvent(96)]),
      hasMore: false,
    }))
    await expect(readConversationTimelineEntry(plan.viewport, readWithoutCard, new AbortController().signal))
      .rejects.toThrow('已保留阅读位置')
  })

  it('recovers stuck-at-bottom caught-up around as initial instead of jumping to oldest message (R5-004)', () => {
    const recoveryWindow = {
      mode: 'around' as const,
      unified: makeWindow([makeMessageEvent(10), makeMessageEvent(99), makeMessageEvent(100)], { newerHasMore: false }),
    }
    expect(planWindowInvalidRecovery({
      recoveryWindow,
      savedReading: undefined,
      liveReading: { scrollTop: 1000, stickToBottom: true },
    })).toEqual({ kind: 'initial' })

    // Live DOM scrolled back to bottom overrides stale savedReading from earlier scrolled-up state.
    expect(planWindowInvalidRecovery({
      recoveryWindow,
      savedReading: { scrollTop: 50, stickToBottom: false, anchorId: 'message:msg-10' },
      liveReading: { scrollTop: 1000, stickToBottom: true, anchorId: 'message:msg-100' },
    })).toEqual({ kind: 'initial' })
  })

  it('anchors at newest end instead of oldest index 0 when stuck at bottom of un-caught-up historical around without anchorId', () => {
    const recoveryWindow = {
      mode: 'around' as const,
      unified: makeWindow([makeMessageEvent(10), makeMessageEvent(50), makeMessageEvent(99)], { newerHasMore: true }),
    }
    const plan = planWindowInvalidRecovery({
      recoveryWindow,
      savedReading: undefined,
      liveReading: { scrollTop: 1000, stickToBottom: true },
    })
    expect(plan.kind).toBe('around')
    if (plan.kind !== 'around') throw new Error('expected around plan')
    expect(plan.viewport.messageAnchor?.itemUid).toBe('msg-99')
    expect(plan.viewport.anchorId).toBe('message:msg-99')
  })

  it('uses systemRef on member-join and member-event cards when no message anchor is present (R1-005)', () => {
    const memberJoin: ArkmeUnifiedTimelineEvent = {
      kind: 'member-join',
      eventId: 'mj-1',
      systemRef: 'sys-ref-member-join-1',
      source: 'team_membership',
      occurredAtMillis: 1_700_000_050_000,
      orderTie: 'mj-1',
      windowToken: 'tok-1',
      contentStatus: 'available',
      item: {
        eventId: 'mj-1',
        action: 'join',
        occurredAtMillis: 1_700_000_050_000,
        invitees: [{ name: 'Alice' }],
      },
    }
    const recoveryWindow = {
      mode: 'around' as const,
      unified: makeWindow([memberJoin], { newerHasMore: true }),
    }
    const plan = planWindowInvalidRecovery({
      recoveryWindow,
      savedReading: { scrollTop: 120, stickToBottom: false, anchorId: 'mj-1' },
      liveReading: undefined,
    })
    expect(plan.kind).toBe('around')
    if (plan.kind !== 'around') throw new Error('expected around plan')
    expect(plan.viewport.systemRef).toBe('sys-ref-member-join-1')
    expect(plan.viewport.anchorId).toBe('mj-1')
  })

  it('returns preserve-error when visible anchorId is missing from window or no anchorable event exists', () => {
    const recoveryWindow = {
      mode: 'around' as const,
      unified: makeWindow([makeWorldPublicEvent('world-only', 1000)], { newerHasMore: false }),
    }
    expect(planWindowInvalidRecovery({
      recoveryWindow,
      savedReading: { scrollTop: 100, stickToBottom: false, anchorId: 'world-only' },
      liveReading: undefined,
    }).kind).toBe('preserve-error')

    expect(planWindowInvalidRecovery({
      recoveryWindow: { mode: 'around', unified: makeWindow([makeMessageEvent(10)], { newerHasMore: false }) },
      savedReading: { scrollTop: 100, stickToBottom: false, anchorId: 'message:msg-gone' },
      liveReading: undefined,
    }).kind).toBe('preserve-error')
  })

  it('prefers the user live viewport over pre-request planned viewport when the user scrolled while rebuild was in flight (R2-002)', () => {
    const rebuiltWindow = makeWindow([makeMessageEvent(100), makeMessageEvent(101), makeMessageEvent(102)], { newerHasMore: true })
    // User started at msg-100 (offset 40), scrolled to msg-101 (offset 25, scrollTop 1050) while around was in flight.
    const resolved = resolveRebuiltViewport({
      rebuiltWindow,
      liveViewport: { scrollTop: 1050, stickToBottom: false, anchorId: 'message:msg-101', anchorOffset: 25 },
      plannedViewport: { scrollTop: 300, stickToBottom: false, anchorId: 'message:msg-100', anchorOffset: 40 },
      measureAnchorOffset: id => id === 'message:msg-100' ? -80 : 25,
    })
    expect(resolved).toEqual({
      scrollTop: 1050,
      stickToBottom: false,
      anchorId: 'message:msg-101',
      anchorOffset: 25,
    })

    // When live visible world card was filtered out, falls back to fallbackAnchorId measured live at commit time.
    const fallbackResolved = resolveRebuiltViewport({
      rebuiltWindow,
      liveViewport: { scrollTop: 900, stickToBottom: false, anchorId: 'world-filtered', anchorOffset: 40 },
      plannedViewport: { scrollTop: 300, stickToBottom: false, anchorId: 'world-filtered', anchorOffset: 40 },
      fallbackAnchorId: 'message:msg-101',
      measureAnchorOffset: id => id === 'message:msg-101' ? 180 : undefined,
    })
    expect(fallbackResolved).toMatchObject({
      scrollTop: 900,
      stickToBottom: false,
      anchorId: 'message:msg-101',
      anchorOffset: 180,
    })

    // Recalled notice events render as `message:<eventId>` and must be recognized as surviving live anchors (R3-003).
    const recallNotice: ArkmeUnifiedTimelineEvent = {
      kind: 'notice',
      eventId: 'recall-101',
      source: 'messages',
      occurredAtMillis: 1_700_000_101_000,
      orderTie: '000000000101',
      windowToken: 'tok-rebuilt',
      contentStatus: 'available',
      text: '对方撤回了一条消息',
      recall: { own: false, timelineItemKey: 'key-101' },
    }
    expect(unifiedTimelineEventRowId(recallNotice)).toBe('message:recall-101')
    const recallWindow = makeWindow([makeMessageEvent(100), recallNotice, makeMessageEvent(102)], { newerHasMore: true })
    expect(unifiedWindowContainsAnchor(recallWindow, 'message:recall-101')).toBe(true)
    expect(resolveRebuiltViewport({
      rebuiltWindow: recallWindow,
      liveViewport: { scrollTop: 1120, stickToBottom: false, anchorId: 'message:recall-101', anchorOffset: 35 },
      plannedViewport: { scrollTop: 300, stickToBottom: false, anchorId: 'message:msg-100', anchorOffset: 40 },
      measureAnchorOffset: () => undefined,
    })).toEqual({
      scrollTop: 1120,
      stickToBottom: false,
      anchorId: 'message:recall-101',
      anchorOffset: 35,
    })

    // Scrolling up during an initial fallback rebuild must not yank the user back to stickToBottom=true (R3-006).
    expect(resolveRebuiltViewport({
      rebuiltWindow,
      liveViewport: { scrollTop: 240, stickToBottom: false, anchorId: 'message:msg-50', anchorOffset: 20 },
      plannedViewport: { scrollTop: 0, stickToBottom: true },
    })).toEqual({ scrollTop: 240, stickToBottom: false })
  })

  it('tracks pending member-profile event IDs per window, prioritizes ordinary refreshes on the shared timer, and settles budget only after non-cancelled remote execution (R3-004, R5-003, R6-003, R7-003, R8-001)', () => {
    const tracker = new ConversationTimelineWatermarkTracker()
    const join102: ArkmeUnifiedTimelineEvent = {
      kind: 'member-join',
      eventId: 'join-102',
      source: 'group_metadata',
      occurredAtMillis: 1_700_000_102_000,
      orderTie: 'join-102',
      windowToken: 'tok-1',
      contentStatus: 'available',
      item: { eventId: 'join-102', action: 'join', occurredAtMillis: 1_700_000_102_000, invitees: [{ displayName: '群成员', isSelf: false }] },
    }
    const windowWithJoin = makeWindow([makeMessageEvent(100), join102], { newerHasMore: true })

    // Even when an ordinary refresh (`other`) is scheduled BEFORE any member-profile state exists,
    // a subsequent concurrent `member-profile` registration MUST NOT downgrade `other` (R7-003).
    expect(tracker.scheduleRefreshReason('s', 'other')).toBe(true)
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: false,
      pageEvents: makeWindow([join102]),
      windowEvents: windowWithJoin,
      memberProfilesPending: true,
    })).toEqual({ hasPending: true, canSchedule: true, cleared: false })
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    // Atomically taking the reason yields `other` and resets to `none` (so even an `initial` read clears `other`, R8-001).
    expect(tracker.takeScheduledRefreshReason('s')).toBe('other')
    expect(tracker.takeScheduledRefreshReason('s')).toBe('none')

    // Conversely, if `member-profile` queues first and `other` joins the same timer, `other` wins (R7-003).
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    expect(tracker.scheduleRefreshReason('s', 'other')).toBe(true)
    expect(tracker.takeScheduledRefreshReason('s')).toBe('other')

    // Taking `member-profile` without settling (e.g. cancelled/preempted in browser queue or offline) burns ZERO budget (R8-001).
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    expect(tracker.takeScheduledRefreshReason('s')).toBe('member-profile')
    expect(tracker.takeScheduledRefreshReason('s')).toBe('none')
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: false,
      pageEvents: makeWindow([join102]),
      windowEvents: windowWithJoin,
      memberProfilesPending: true,
    })).toEqual({ hasPending: true, canSchedule: true, cleared: false })

    // Clearing a queued member-profile reason never consumes budget.
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    tracker.clearScheduledRefreshReason('s')
    expect(tracker.takeScheduledRefreshReason('s')).toBe('none')

    // Multiple concurrent pages requesting member-profile compensation coalesce into ONE slot once settled (R6-003, R8-001).
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    expect(tracker.takeScheduledRefreshReason('s')).toBe('member-profile')
    expect(tracker.chargeMemberProfileRetry('s')).toBe(true)

    // Settling retries caps strictly at 2 inside the window-level state machine, independent of TimelineRefreshScheduler keys (R4-002).
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: true,
      pageEvents: windowWithJoin,
      windowEvents: windowWithJoin,
      memberProfilesPending: true,
    })).toEqual({ hasPending: true, canSchedule: true, cleared: false })
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    expect(tracker.takeScheduledRefreshReason('s')).toBe('member-profile')
    expect(tracker.chargeMemberProfileRetry('s')).toBe(true)
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(false)
    expect(tracker.chargeMemberProfileRetry('s')).toBe(false)
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: true,
      pageEvents: windowWithJoin,
      windowEvents: windowWithJoin,
      memberProfilesPending: true,
    })).toEqual({ hasPending: true, canSchedule: false, cleared: false })

    // Unrelated clean adjacent page does NOT cover join-102 -> must keep pending and NOT reset retry budget!
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: false,
      pageEvents: makeWindow([makeMessageEvent(103)]),
      windowEvents: makeWindow([makeMessageEvent(100), join102, makeMessageEvent(103)]),
      memberProfilesPending: false,
    })).toEqual({ hasPending: true, canSchedule: false, cleared: false })
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: false,
      pageEvents: makeWindow([join102]),
      windowEvents: makeWindow([makeMessageEvent(100), join102, makeMessageEvent(103)]),
      memberProfilesPending: true,
    })).toEqual({ hasPending: true, canSchedule: false, cleared: false })

    // Refresh with group_metadata gap also keeps join-102 pending.
    const gapPage: ArkmeUnifiedTimelineWindow = {
      ...makeWindow([makeMessageEvent(100)]),
      complete: false,
      sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: source === 'group_metadata' ? 'gap' : 'ready', itemCount: 0 })),
    }
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: true,
      pageEvents: gapPage,
      windowEvents: windowWithJoin,
      memberProfilesPending: false,
    })).toEqual({ hasPending: true, canSchedule: false, cleared: false })

    // Authoritative replacement with group_metadata ready clears pending state and resets retry budget for future rounds.
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: true,
      pageEvents: windowWithJoin,
      windowEvents: windowWithJoin,
      memberProfilesPending: false,
    })).toEqual({ hasPending: false, canSchedule: false, cleared: true })
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(false)
    expect(tracker.chargeMemberProfileRetry('s')).toBe(false)
    expect(tracker.reconcileMemberProfiles('s', {
      replacesWindow: false,
      pageEvents: makeWindow([join102]),
      windowEvents: windowWithJoin,
      memberProfilesPending: true,
    })).toEqual({ hasPending: true, canSchedule: true, cleared: false })
    expect(tracker.scheduleRefreshReason('s', 'member-profile')).toBe(true)
    expect(tracker.takeScheduledRefreshReason('s')).toBe('member-profile')
    expect(tracker.chargeMemberProfileRetry('s')).toBe(true)
  })
})
