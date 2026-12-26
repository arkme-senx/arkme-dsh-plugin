import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GroupMemberPresenceStore } from '../../src/client/group-member-presence-store.js'
import { TeamMemberPresenceStore, type TeamPresenceTarget } from '../../src/client/team-member-presence-store.js'
import type { ArkmeGroupMemberPresenceBatch, ArkmeSourceItem } from '../../src/types.js'

const GROUP_SOURCE: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'kind' | 'accessKind'> = {
  sourceRef: 'grp-ref-1',
  sourceKey: 'group_chat:1',
  kind: 'group_chat',
  accessKind: 'member',
}

const DELEGATED_SOURCE: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'kind' | 'accessKind'> = {
  sourceRef: 'grp-ref-delegated',
  sourceKey: 'group_chat:2',
  kind: 'group_chat',
  accessKind: 'team_delegation',
}

function makeBatch(
  items: Record<string, { tier: 'online' | 'push_reachable' | 'uncertain'; activityBucket: 'now' | 'today' | 'recent_3d' | 'recent_15d' | 'none' }>,
  overrides: Partial<ArkmeGroupMemberPresenceBatch> = {},
): ArkmeGroupMemberPresenceBatch {
  return {
    displayMode: 'full',
    items,
    failedMemberRefs: [],
    ...overrides,
  }
}

describe('shared MemberPresenceStoreCore behavior', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('deduplicates concurrent refreshes, runs queued follow-up for uncovered targets, and isolates account switches', async () => {
    let now = 10_000
    const pending: Array<{
      refs: readonly string[]
      signal: AbortSignal
      resolve: (batch: ArkmeGroupMemberPresenceBatch) => void
    }> = []

    const store = new TeamMemberPresenceStore({
      now: () => now,
      fetchPresence: (req, signal) => new Promise(resolve => {
        pending.push({ refs: req.targetRefs, signal, resolve })
      }),
    })

    const targetA: TeamPresenceTarget = { personKey: 'p-a', targetRef: 'ref-a', teamRef: 'team-1' }
    const targetB: TeamPresenceTarget = { personKey: 'p-b', targetRef: 'ref-b', teamRef: 'team-1' }
    const targetC: TeamPresenceTarget = { personKey: 'p-c', targetRef: 'ref-c', teamRef: 'team-1' }

    const listenerA = vi.fn()
    const listenerB = vi.fn()
    store.activateAccount('prod:1')
    const unsubA = store.subscribeMember('prod:1', 'team-1', 'p-a', listenerA)
    const unsubB = store.subscribeMember('prod:1', 'team-1', 'p-b', listenerB)

    // Initial sync triggers single flight for p-a.
    store.syncConsumer('prod:1', 'team-1', 'c1', [targetA])
    await Promise.resolve()
    expect(pending).toHaveLength(1)
    expect(pending[0]!.refs).toEqual(['ref-a'])

    // Adding p-b while p-a is in flight queues an uncovered follow-up instead of launching a parallel fetch.
    store.syncConsumer('prod:1', 'team-1', 'c2', [targetB])
    await Promise.resolve()
    expect(pending).toHaveLength(1)

    // First flight resolves with p-a online -> ONLY listenerA fires, and follow-up fetches p-b.
    pending[0]!.resolve(makeBatch({ 'ref-a': { tier: 'online', activityBucket: 'now' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(0)
    expect(store.getMember('prod:1', 'team-1', 'p-a')).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(pending).toHaveLength(2)
    expect(pending[1]!.refs).toEqual(['ref-b'])

    // Account switch aborts in-flight p-b and wipes prod:1 cache immediately.
    store.activateAccount('prod:2')
    expect(pending[1]!.signal.aborted).toBe(true)
    expect(store.getMember('prod:1', 'team-1', 'p-a')).toBeUndefined()
    expect(store.get('prod:2', 'team-1').size).toBe(0)

    // Stale resolution from aborted flight cannot repopulate cache.
    pending[1]!.resolve(makeBatch({ 'ref-b': { tier: 'online', activityBucket: 'now' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getMember('prod:2', 'team-1', 'p-b')).toBeUndefined()
    expect(listenerB).toHaveBeenCalledTimes(0)

    // Target C under prod:2 works independently.
    store.syncConsumer('prod:2', 'team-1', 'c3', [targetC])
    await Promise.resolve()
    expect(pending).toHaveLength(3)
    pending[2]!.resolve(makeBatch({ 'ref-c': { tier: 'push_reachable', activityBucket: 'today' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getMember('prod:2', 'team-1', 'p-c')).toEqual({ tier: 'push_reachable', activityBucket: 'today' })

    unsubA()
    unsubB()
    store.reset()
  })

  it('keeps team scope revocation immediate across multi-group batches and preserves group eligibility and expiry', async () => {
    let now = 50_000
    let teamCalls = 0
    const teamStore = new TeamMemberPresenceStore({
      now: () => now,
      fetchPresence: async req => {
        teamCalls += 1
        if (req.conversationRef === 'conv-2') {
          return makeBatch({}, { scopeRevoked: true })
        }
        return makeBatch({ 'm-1': { tier: 'online', activityBucket: 'now' } })
      },
    })

    teamStore.activateAccount('prod:1')
    teamStore.syncConsumer('prod:1', 'team-1', 'detail', [
      { personKey: 'p-1', targetRef: 'm-1', teamRef: 'team-1' },
      { personKey: 'p-2', targetRef: 'm-2', teamRef: 'team-1', conversationRef: 'conv-2' },
    ])
    await vi.advanceTimersByTimeAsync(0)
    expect(teamCalls).toBe(2)
    // Authoritative scopeRevoked on the second group wipes the first group's merged result immediately.
    expect(teamStore.get('prod:1', 'team-1').size).toBe(0)

    // Group store rejects team_delegation, notifies only changed member, and expires after TTL independently.
    const groupFetch = vi.fn(async () => makeBatch({
      'gm-1': { tier: 'online', activityBucket: 'now' },
      'gm-2': { tier: 'uncertain', activityBucket: 'none' },
    }))
    const groupStore = new GroupMemberPresenceStore({
      now: () => now,
      ttlMs: 1_000,
      refreshIntervalMs: 5_000,
      fetchPresence: groupFetch,
    })
    groupStore.activateAccount('prod:1')
    groupStore.syncConsumer('prod:1', DELEGATED_SOURCE, 'c1', ['gm-1'])
    await vi.advanceTimersByTimeAsync(0)
    expect(groupFetch).not.toHaveBeenCalled()

    const gm1Listener = vi.fn()
    const gm2Listener = vi.fn()
    const unsub1 = groupStore.subscribeMember('prod:1', GROUP_SOURCE, 'gm-1', gm1Listener)
    const unsub2 = groupStore.subscribeMember('prod:1', GROUP_SOURCE, 'gm-2', gm2Listener)
    groupStore.syncConsumer('prod:1', GROUP_SOURCE, 'c1', ['gm-1', 'gm-2'])
    await vi.advanceTimersByTimeAsync(0)
    expect(groupStore.getMember('prod:1', GROUP_SOURCE, 'gm-1')).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(groupStore.getMember('prod:1', GROUP_SOURCE, 'gm-2')).toBeUndefined()
    expect(gm1Listener).toHaveBeenCalledTimes(1)
    expect(gm2Listener).toHaveBeenCalledTimes(0)

    // Advance past TTL (1000ms + 250ms leeway): expiry timer prunes gm-1 cleanly without another fetch.
    now += 1_300
    await vi.advanceTimersByTimeAsync(1_300)
    expect(groupStore.getMember('prod:1', GROUP_SOURCE, 'gm-1')).toBeUndefined()
    expect(gm1Listener).toHaveBeenCalledTimes(2)
    expect(groupFetch).toHaveBeenCalledTimes(1)

    unsub1()
    unsub2()
    teamStore.reset()
    groupStore.reset()
  })

  it('reuses fresh positive and negative cache when reopening the group drawer within 45s without postponing the refresh timer (R1-007/R1-010)', async () => {
    let now = 100_000
    const requestedBatches: string[][] = []
    const fetchPresence = vi.fn(async (_sourceRef: string, memberRefs: readonly string[]) => {
      requestedBatches.push([...memberRefs])
      return makeBatch(
        memberRefs.includes('m-alice') ? { 'm-alice': { tier: 'online', activityBucket: 'now' } } : {},
      )
    })
    const groupStore = new GroupMemberPresenceStore({
      now: () => now,
      refreshIntervalMs: 45_000,
      ttlMs: 60_000,
      fetchPresence,
    })
    groupStore.activateAccount('prod:1')
    groupStore.syncConsumer('prod:1', GROUP_SOURCE, 'timeline', ['m-alice', 'm-bob'], { priority: 2, debounceMs: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(requestedBatches).toEqual([['m-alice', 'm-bob']])

    // Repeatedly reopen/close drawer within 45s: zero extra fetches!
    for (let i = 0; i < 3; i += 1) {
      now += 5_000
      await vi.advanceTimersByTimeAsync(5_000)
      const unsub = groupStore.subscribe('prod:1', GROUP_SOURCE, () => undefined)
      await vi.advanceTimersByTimeAsync(0)
      unsub()
    }
    expect(requestedBatches).toEqual([['m-alice', 'm-bob']])

    // Adding one uncovered member fetches ONLY that member incrementally.
    groupStore.syncConsumer('prod:1', GROUP_SOURCE, 'timeline', ['m-alice', 'm-bob', 'm-carol'], { priority: 2, debounceMs: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(requestedBatches).toEqual([['m-alice', 'm-bob'], ['m-carol']])

    // Original 45s refresh timer anchor (100_000 + 45_000 = 145_000) fires on schedule at +30s more.
    now += 30_000
    await vi.advanceTimersByTimeAsync(30_000)
    expect(requestedBatches).toHaveLength(3)
    expect(requestedBatches[2]).toEqual(['m-alice', 'm-bob', 'm-carol'])

    groupStore.reset()
  })
})
