import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../../src/client/api.js'
import { TeamChannelPrewarmer } from '../../src/client/team-channel-prewarm.js'
import {
  patchTeamTimelineCacheForChange,
  readTeamTimelineCache,
  resetTeamTimelineCache,
} from '../../src/client/team-timeline-cache.js'
import type { TeamConversation, TeamTimeline } from '../../src/team-app-contract.js'
import type { TeamWorkspaceEntry } from '../../src/team-group-contract.js'
import type { ArkmeSourceItem, ArkmeTimelinePage } from '../../src/types.js'

function makeDmRow(index: number, overrides: Partial<TeamConversation> = {}): TeamWorkspaceEntry {
  const conversation: TeamConversation = {
    ref: `dm-ref-${index}`,
    key: `dm-key-${index}`,
    side: 'team',
    channel: {
      teamRef: 'team-ref',
      name: '测试团队',
      jotmoId: 'team-1',
      publicRef: 'pub',
      link: '',
      enabled: true,
      revision: 1,
      canManage: true,
    },
    visitor: { nickname: `访客${index}` },
    lastSeq: 10,
    latestTeamReplySeq: 10,
    myReadSeq: 10,
    unread: 0,
    needsReply: false,
    blocked: false,
    revision: 1,
    updatedAt: 1000 - index,
    ...overrides,
  }
  return { kind: 'customer', key: `row-dm-${index}`, activityAt: 1000 - index, conversation }
}

function makeGroupRow(index: number, overrides: Partial<ArkmeSourceItem> = {}): TeamWorkspaceEntry {
  const source: ArkmeSourceItem = {
    sourceRef: `group-ref-${index}`,
    sourceKey: `group-key-${index}`,
    kind: 'group_chat',
    displayName: `团队群${index}`,
    accessKind: 'team_delegation',
    unreadCount: 0,
    activeAtMillis: 900 - index,
    ...overrides,
  }
  return { kind: 'group', key: `row-group-${index}`, activityAt: 900 - index, source, isOwner: false }
}

function makeDmTimeline(index: number, origin: 'local' | 'network'): TeamTimeline {
  const row = makeDmRow(index)
  if (row.kind !== 'customer') throw new Error('unexpected')
  return {
    conversation: row.conversation,
    messages: [],
    hasMore: false,
    beforeSeq: 0,
    cache: { origin, stale: origin === 'local' },
  }
}

function makeGroupPage(sourceRef: string, hasEvents = true): ArkmeTimelinePage {
  return {
    source: { sourceRef, sourceKey: sourceRef, kind: 'group_chat', displayName: '团队群', accessKind: 'team_delegation', unreadCount: 0 },
    items: [],
    hasMore: false,
    unified: {
      protocolVersion: 3,
      events: hasEvents ? [{ eventId: 'ev-1', kind: 'notice', source: 'team_membership', occurredAtMillis: 100, orderTie: '1', text: 'joined' }] : [],
      sources: [],
      complete: true,
      windowTokens: [],
      olderHasMore: false,
      newerHasMore: false,
      hasMore: false,
    },
  }
}

describe('TeamChannelPrewarmer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('serially prewarms top-6 mixed DM and group rows, skipping already-cached, active, sourceOnly, and privacyLocked entries', async () => {
    let activeCalls = 0
    let maxConcurrency = 0
    const localDmProbes: string[] = []
    const remoteDmWarms: string[] = []
    const localGroupProbes: string[] = []
    const remoteGroupWarms: string[] = []
    const seeded: Array<{ key: string; fromLocal: boolean }> = []

    const prewarmer = new TeamChannelPrewarmer({
      idleMs: 1500,
      stepMs: 350,
      maxEntries: 6,
      hasMemoryDm: () => false,
      getMemoryDmGeneration: () => 1,
      seedMemoryDm: (_account, key, _page, fromLocal) => { seeded.push({ key, fromLocal }) },
      readLocalDm: async (_account, ref) => {
        activeCalls++; maxConcurrency = Math.max(maxConcurrency, activeCalls)
        localDmProbes.push(ref)
        await Promise.resolve()
        activeCalls--
        if (ref === 'dm-ref-1') return makeDmTimeline(1, 'local') // already in SQLite -> 0 remote!
        throw new ArkmeClientError({ code: 'team-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemoteDm: async (_account, ref) => {
        activeCalls++; maxConcurrency = Math.max(maxConcurrency, activeCalls)
        remoteDmWarms.push(ref)
        await Promise.resolve()
        activeCalls--
        return makeDmTimeline(2, 'network')
      },
      readLocalGroup: async ref => {
        activeCalls++; maxConcurrency = Math.max(maxConcurrency, activeCalls)
        localGroupProbes.push(ref)
        await Promise.resolve()
        activeCalls--
        if (ref === 'group-ref-1') return makeGroupPage(ref, true) // already in SQLite -> 0 remote!
        throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemoteGroup: async ref => {
        activeCalls++; maxConcurrency = Math.max(maxConcurrency, activeCalls)
        remoteGroupWarms.push(ref)
        await Promise.resolve()
        activeCalls--
        return makeGroupPage(ref, true)
      },
    })

    prewarmer.setScope('prod:11', 'team-1')
    prewarmer.noteForegroundActivity('dm-key-0') // active -> skipped
    prewarmer.setRows([
      makeDmRow(0),
      makeDmRow(1),
      makeDmRow(99, { sourceOnly: true }),
      makeGroupRow(1),
      makeGroupRow(98, { privacyLocked: true }),
      makeDmRow(2),
      makeGroupRow(2),
      makeDmRow(3),
      makeGroupRow(3),
      makeDmRow(4), // 7th eligible -> beyond maxEntries=6
    ])

    await vi.advanceTimersByTimeAsync(10_000)
    expect(maxConcurrency).toBe(1)
    expect(localDmProbes).toEqual(['dm-ref-1', 'dm-ref-2', 'dm-ref-3'])
    expect(remoteDmWarms).toEqual(['dm-ref-2', 'dm-ref-3'])
    expect(localGroupProbes).toEqual(['group-ref-1', 'group-ref-2', 'group-ref-3'])
    expect(remoteGroupWarms).toEqual(['group-ref-2', 'group-ref-3'])
    expect(seeded).toEqual([
      { key: 'dm-key-1', fromLocal: true },
      { key: 'dm-key-2', fromLocal: false },
      { key: 'dm-key-3', fromLocal: false },
    ])
    prewarmer.dispose()
  })

  it('aborts immediately on foreground navigation and rolls back attempted slot for aborted work', async () => {
    let remoteSignals: AbortSignal[] = []
    let releaseFirst!: () => void
    let attempts = 0

    const prewarmer = new TeamChannelPrewarmer({
      idleMs: 1000,
      stepMs: 200,
      maxEntries: 1,
      hasMemoryDm: () => false,
      getMemoryDmGeneration: () => 1,
      seedMemoryDm: () => {},
      readLocalDm: async () => {
        throw new ArkmeClientError({ code: 'team-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemoteDm: async (_account, _ref, signal) => {
        attempts++
        remoteSignals.push(signal)
        if (attempts === 1) {
          await new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
            releaseFirst = () => reject(new Error('unexpected'))
          })
        }
        return makeDmTimeline(1, 'network')
      },
    })

    prewarmer.setScope('prod:11', 'team-1')
    prewarmer.setRows([makeDmRow(1)])
    await vi.advanceTimersByTimeAsync(1000)
    expect(attempts).toBe(1)
    expect(remoteSignals[0]!.aborted).toBe(false)

    // Foreground switch aborts in-flight prewarm and resets idle window.
    prewarmer.noteForegroundActivity('other-key')
    expect(remoteSignals[0]!.aborted).toBe(true)

    // After another idle window, the rolled-back item can be warmed once.
    await vi.advanceTimersByTimeAsync(1000)
    expect(attempts).toBe(2)
    expect(releaseFirst).toBeDefined()
    prewarmer.dispose()
  })

  it('stops prewarming denied conversations and fences out late remote writes after team.access.revoked', async () => {
    resetTeamTimelineCache()
    let remoteCalls: string[] = []
    let resolveInFlightRemote!: (timeline: TeamTimeline) => void

    const prewarmer = new TeamChannelPrewarmer({
      idleMs: 1000,
      stepMs: 200,
      maxEntries: 2,
      readLocalDm: async (_account, ref) => {
        if (ref === 'dm-ref-1') {
          throw new ArkmeClientError({ code: 'team-not_accessible', message: 'denied', retryable: false })
        }
        throw new ArkmeClientError({ code: 'team-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemoteDm: async (_account, ref) => {
        remoteCalls.push(ref)
        return await new Promise<TeamTimeline>(resolve => { resolveInFlightRemote = resolve })
      },
    })

    prewarmer.setScope('prod:11', 'team-1')
    prewarmer.setRows([makeDmRow(1), makeDmRow(2)])

    // Step 1: dm-ref-1 fails with team-not_accessible -> zero remote calls, moves to dm-ref-2.
    await vi.advanceTimersByTimeAsync(1000)
    expect(remoteCalls).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    expect(remoteCalls).toEqual(['dm-ref-2'])

    // While dm-ref-2 remote warm is in flight, revocation arrives -> generation fence increments.
    patchTeamTimelineCacheForChange('prod:11', {
      kind: 'team.access.revoked',
      conversationKeys: ['dm-key-2'],
    })
    resolveInFlightRemote(makeDmTimeline(2, 'network'))
    await Promise.resolve()
    await Promise.resolve()

    // Late remote write must be rejected by generation fence; no retry on dm-ref-1 either.
    expect(readTeamTimelineCache('prod:11', 'dm-key-2', 'team')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5000)
    expect(remoteCalls).toEqual(['dm-ref-2'])
    prewarmer.dispose()
    resetTeamTimelineCache()
  })
})
