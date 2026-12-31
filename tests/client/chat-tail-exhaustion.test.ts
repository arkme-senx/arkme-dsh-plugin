import { describe, expect, it } from 'vitest'
import {
  canAbsorbExhaustedTailReadSequence,
  isNewerTailExhaustedForSequence,
  resolveNextNewerTailExhaustedState,
} from '../../src/client/chat-tail-exhaustion.js'
import { arkmeShouldRefreshChatTimeline, type ArkmeConversationTimelineSnapshot } from '../../src/client/conversation-memory-cache.js'

describe('chat-tail-exhaustion circuit breaker and read-tail safety', () => {
  const baseParams = {
    sourceIsChat: true,
    sourceKey: 'group_chat:chat_session_102',
    windowRevision: 2,
    previousWindowRevision: 2,
    mode: 'latest' as const,
    previousMode: 'latest' as const,
    intent: 'history',
    hasNewerCursor: true,
    authoritativeRead: true,
    unifiedComplete: true,
    messagesStatus: 'ready',
    newerHasMore: false,
    latestAfterRead: 50,
    unifiedMessageSequence: 49,
    previousMessageSequence: 49,
    priorCatchup: undefined,
    currentExhausted: undefined,
    currentAroundOriginProtect: undefined,
  }

  it('allows one 250ms catchup refresh on first zero-progress newer read, then latches exhausted on refresh', () => {
    const firstNewer = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      windowRevision: 1,
      previousWindowRevision: 1,
    })
    expect(firstNewer).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: true,
      nextAroundOriginProtect: undefined,
    })

    // Catchup refresh runs (advancing windowRevision from 1 to 2) and still cannot reach seq 50.
    const catchupRefresh = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'refresh',
      intent: 'refresh',
      windowRevision: 2,
      previousWindowRevision: 1,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 1, sequence: 50 },
    })
    expect(catchupRefresh).toEqual({
      exhausted: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: undefined,
    })

    // Exhausted covers knownLatestSequence=50, and immediately unblocks when real seq=51 arrives.
    expect(isNewerTailExhaustedForSequence(catchupRefresh.exhausted, baseParams.sourceKey, 2, 50)).toBe(true)
    expect(isNewerTailExhaustedForSequence(catchupRefresh.exhausted, baseParams.sourceKey, 2, 51)).toBe(false)
    expect(isNewerTailExhaustedForSequence(catchupRefresh.exhausted, baseParams.sourceKey, 3, 50)).toBe(false)
  })

  it('also latches on a second zero-progress newer read when priorCatchup already covered the same windowRevision and sequence', () => {
    const secondNewer = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
    })
    expect(secondNewer).toEqual({
      exhausted: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: undefined,
    })
  })

  it('does not prematurely latch when newer read made forward sequence progress or priorCatchup belonged to an older windowRevision (R2-F3)', () => {
    // Forward progress (48 -> 49 toward 50) schedules another catchup instead of latching exhausted.
    const forwardProgress = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      previousMessageSequence: 48,
      unifiedMessageSequence: 49,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
    })
    expect(forwardProgress).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: true,
      nextAroundOriginProtect: undefined,
    })

    // Stale catchup from an earlier windowRevision (1 vs current 3) does NOT short-circuit catchup.
    const staleRevisionCatchup = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      windowRevision: 3,
      previousWindowRevision: 3,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 1, sequence: 50 },
    })
    expect(staleRevisionCatchup).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: true,
      nextAroundOriginProtect: undefined,
    })
  })

  it('never latches on around windows (protects unread backlogs from false tail absorption)', () => {
    const around = resolveNextNewerTailExhaustedState({
      ...baseParams,
      mode: 'around',
      direction: 'refresh',
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
    })
    expect(around).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: undefined,
    })
  })

  it('never latches when read is non-authoritative, incomplete, has messages gap, or newerHasMore is true', () => {
    expect(resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'refresh',
      authoritativeRead: false,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
    })).toEqual({ exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect: undefined })

    expect(resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'refresh',
      messagesStatus: 'gap',
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
    })).toEqual({ exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect: undefined })

    expect(resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      newerHasMore: true,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
    })).toEqual({ exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect: undefined })
  })

  it('preserves exhausted state during older history pagination and clears once latest window catches up', () => {
    const latched = { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 }
    const afterOlder = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'older',
      currentExhausted: latched,
    })
    expect(afterOlder).toEqual({
      exhausted: latched,
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: undefined,
    })

    const afterCaughtUp = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      unifiedMessageSequence: 51,
      latestAfterRead: 51,
      currentExhausted: latched,
    })
    expect(afterCaughtUp).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: undefined,
    })
  })

  it('prevents arkmeShouldRefreshChatTimeline from infinitely refreshing exhausted tail within TTL while refreshing for new seq > exhausted', () => {
    const now = 1_798_713_600_000
    const snapshot: ArkmeConversationTimelineSnapshot = {
      items: [],
      aiPolishNotices: [],
      hasMore: false,
      fetchedAtMillis: now - 1_000,
      latestSequence: 49,
      exhaustedLatestSequence: 50,
    }
    expect(arkmeShouldRefreshChatTimeline(snapshot, now, 50)).toBe(false)
    expect(arkmeShouldRefreshChatTimeline(snapshot, now, 51)).toBe(true)
    expect(arkmeShouldRefreshChatTimeline(snapshot, now + 20_000, 50)).toBe(true)
  })

  it('persists around-origin protection across catchup refresh and subsequent newer/refresh reads until catchup or explicit latest reset (R2-F1)', () => {
    // 1. First newer read promotes an around window to latest while lagging behind seq 50 -> marks aroundOriginProtect.
    const promoted = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      mode: 'latest',
      previousMode: 'around',
      windowRevision: 1,
      previousWindowRevision: 1,
    })
    expect(promoted).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: true,
      nextAroundOriginProtect: { sourceKey: baseParams.sourceKey, windowRevision: 1 },
    })

    // 2. Catchup refresh runs (bumping windowRevision to 2) -> still protected, does NOT latch exhausted, carries protection forward.
    const afterCatchup = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'refresh',
      mode: 'latest',
      previousMode: 'latest',
      windowRevision: 2,
      previousWindowRevision: 1,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 1, sequence: 50 },
      currentAroundOriginProtect: promoted.nextAroundOriginProtect,
    })
    expect(afterCatchup).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: { sourceKey: baseParams.sourceKey, windowRevision: 2 },
    })

    // 3. Even after priorCatchup is cleared and another lagging newer read occurs (e.g. rotating cursor or manual continue),
    // protection survives and never latches exhausted!
    const followUpNewer = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      mode: 'latest',
      previousMode: 'latest',
      windowRevision: 2,
      previousWindowRevision: 2,
      priorCatchup: { sourceKey: baseParams.sourceKey, windowRevision: 2, sequence: 50 },
      currentAroundOriginProtect: afterCatchup.nextAroundOriginProtect,
    })
    expect(followUpNewer).toEqual({
      exhausted: undefined,
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: { sourceKey: baseParams.sourceKey, windowRevision: 2 },
    })

    // 4. Explicit return-to-latest or genuine catchup clears aroundOriginProtect.
    const resetByReturn = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'refresh',
      intent: 'return-to-latest',
      windowRevision: 3,
      previousWindowRevision: 2,
      currentAroundOriginProtect: followUpNewer.nextAroundOriginProtect,
    })
    expect(resetByReturn.nextAroundOriginProtect).toBeUndefined()

    const caughtUp = resolveNextNewerTailExhaustedState({
      ...baseParams,
      direction: 'newer',
      unifiedMessageSequence: 50,
      latestAfterRead: 50,
      currentAroundOriginProtect: followUpNewer.nextAroundOriginProtect,
    })
    expect(caughtUp.nextAroundOriginProtect).toBeUndefined()
  })

  it('unconditionally blocks tail absorption when loaded sequences do not cover confirmedReadSequence without fallback guard (F1)', () => {
    // Valid: confirmedRead=49, loaded=[48, 49], exhausted=50 -> absorbs 50.
    expect(canAbsorbExhaustedTailReadSequence({
      readLoadedTail: true,
      timelineMode: 'latest',
      tailExhaustedForKnownLatest: true,
      exhaustedSequence: 50,
      unreadFallbackHasGap: false,
      confirmedReadSequence: 49,
      olderHasMore: true,
      loadedMessageSequences: [48, 49],
    })).toBe(50)

    // Unviewed unread gap above window (read=100, loaded=[111..150], exhausted=151, NO fallback guard) -> MUST return 0!
    expect(canAbsorbExhaustedTailReadSequence({
      readLoadedTail: true,
      timelineMode: 'latest',
      tailExhaustedForKnownLatest: true,
      exhaustedSequence: 151,
      unreadFallbackHasGap: false,
      confirmedReadSequence: 100,
      olderHasMore: true,
      loadedMessageSequences: [111, 120, 150],
    })).toBe(0)

    // Window entirely below readSequence (read=100, loaded=[11..49], exhausted=151) -> MUST return 0!
    expect(canAbsorbExhaustedTailReadSequence({
      readLoadedTail: true,
      timelineMode: 'latest',
      tailExhaustedForKnownLatest: true,
      exhaustedSequence: 151,
      unreadFallbackHasGap: false,
      confirmedReadSequence: 100,
      olderHasMore: true,
      loadedMessageSequences: [11, 49],
    })).toBe(0)

    // Uninitialized readSequence (undefined) -> MUST return 0!
    expect(canAbsorbExhaustedTailReadSequence({
      readLoadedTail: true,
      timelineMode: 'latest',
      tailExhaustedForKnownLatest: true,
      exhaustedSequence: 50,
      unreadFallbackHasGap: false,
      confirmedReadSequence: undefined,
      olderHasMore: false,
      loadedMessageSequences: [48, 49],
    })).toBe(0)
  })
})
