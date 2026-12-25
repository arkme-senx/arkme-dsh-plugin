import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../../src/client/api.js'
import { ConversationCachePrewarmer } from '../../src/client/conversation-cache-prewarm.js'
import { TeamChannelPrewarmer } from '../../src/client/team-channel-prewarm.js'
import type { TeamTimeline } from '../../src/team-app-contract.js'
import type { TeamWorkspaceEntry } from '../../src/team-group-contract.js'
import type { ArkmeSourceItem, ArkmeTimelinePage } from '../../src/types.js'

function makeSource(id: string): ArkmeSourceItem {
  return {
    sourceRef: `ref-${id}`,
    sourceKey: `group_chat:${id}`,
    kind: 'group_chat',
    displayName: `Group ${id}`,
    unreadCount: 0,
    activeAtMillis: 1000,
  }
}

function makeDmRow(id: string): TeamWorkspaceEntry {
  return {
    kind: 'customer',
    key: `row-${id}`,
    activityAt: 1000,
    conversation: {
      ref: `dm-ref-${id}`,
      key: `dm-key-${id}`,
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
      visitor: { nickname: `访客${id}` },
      lastSeq: 1,
      latestTeamReplySeq: 1,
      myReadSeq: 1,
      unread: 0,
      needsReply: false,
      blocked: false,
      revision: 1,
      updatedAt: 1000,
    },
  }
}

describe('SerialIdlePrewarmScheduler stale epoch fencing (R1-009)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('ignores late resolution from a cancelled generation in ConversationCachePrewarmer without clearing next-gen attempts', async () => {
    let resolveStaleLocal!: (page: ArkmeTimelinePage) => void
    let localCalls = 0
    const remoteCalls: string[] = []
    const prewarmer = new ConversationCachePrewarmer({
      idleMs: 100,
      stepMs: 50,
      maxConversations: 1,
      readLocalCache: async () => {
        localCalls += 1
        if (localCalls === 1) {
          return await new Promise<ArkmeTimelinePage>(resolve => { resolveStaleLocal = resolve })
        }
        throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemote: async sourceRef => {
        remoteCalls.push(sourceRef)
        return { source: makeSource('1'), items: [], hasMore: false }
      },
    })

    prewarmer.setAccount('prod:1')
    prewarmer.setSources([makeSource('1')])
    await vi.advanceTimersByTimeAsync(100)
    expect(localCalls).toBe(1)

    // Cancel epoch 1 and start epoch 2 on the same key.
    prewarmer.noteForegroundActivity('other')
    await vi.advanceTimersByTimeAsync(100)
    expect(localCalls).toBe(2)
    expect(remoteCalls).toEqual(['ref-1'])

    // Late resolution from epoch 1 must NOT clear epoch 2's attempted mark or trigger a duplicate warm.
    resolveStaleLocal({ source: makeSource('1'), items: [], hasMore: false })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(500)
    expect(remoteCalls).toEqual(['ref-1'])
    prewarmer.dispose()
  })

  it('ignores late resolution from a cancelled generation in TeamChannelPrewarmer without clearing next-gen attempts', async () => {
    let resolveStaleLocal!: (page: TeamTimeline) => void
    let localCalls = 0
    const remoteCalls: string[] = []
    const prewarmer = new TeamChannelPrewarmer({
      idleMs: 100,
      stepMs: 50,
      maxEntries: 1,
      hasMemoryDm: () => false,
      getMemoryDmGeneration: () => 1,
      seedMemoryDm: () => {},
      readLocalDm: async () => {
        localCalls += 1
        if (localCalls === 1) {
          return await new Promise<TeamTimeline>(resolve => { resolveStaleLocal = resolve })
        }
        throw new ArkmeClientError({ code: 'team-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemoteDm: async (_account, ref) => {
        remoteCalls.push(ref)
        const row = makeDmRow('1')
        if (row.kind !== 'customer') throw new Error('unexpected')
        return { conversation: row.conversation, messages: [], hasMore: false, beforeSeq: 0 }
      },
    })

    prewarmer.setScope('prod:1', 'team-1')
    prewarmer.setRows([makeDmRow('1')])
    await vi.advanceTimersByTimeAsync(100)
    expect(localCalls).toBe(1)

    prewarmer.noteForegroundActivity('other')
    await vi.advanceTimersByTimeAsync(100)
    expect(localCalls).toBe(2)
    expect(remoteCalls).toEqual(['dm-ref-1'])

    const row = makeDmRow('1')
    if (row.kind !== 'customer') throw new Error('unexpected')
    resolveStaleLocal({ conversation: row.conversation, messages: [], hasMore: false, beforeSeq: 0 })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(500)
    expect(remoteCalls).toEqual(['dm-ref-1'])
    prewarmer.dispose()
  })

  it('releases the attempt slot when a personal remote prewarm is cancelled so it retries on next idle (R2-005/R2-006)', async () => {
    let visible = true
    let remoteCalls = 0
    let rejectFirstRemote!: (err: Error) => void
    const prewarmer = new ConversationCachePrewarmer({
      idleMs: 100,
      stepMs: 50,
      maxConversations: 1,
      isVisible: () => visible,
      readLocalCache: async () => {
        throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
      },
      warmRemote: async (_ref, signal) => {
        remoteCalls += 1
        if (remoteCalls === 1) {
          return await new Promise<void>((_, reject) => {
            rejectFirstRemote = reject
            signal.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
          })
        }
      },
    })

    prewarmer.setAccount('prod:1')
    prewarmer.setSources([makeSource('1')])
    await vi.advanceTimersByTimeAsync(100)
    expect(remoteCalls).toBe(1)

    // Hide window while remote warm is in flight -> cancels epoch 1 and releases attempt slot.
    visible = false
    prewarmer.noteEnvironmentChange()
    await Promise.resolve()

    // Return to foreground -> retries once and completes.
    visible = true
    prewarmer.noteEnvironmentChange()
    await vi.advanceTimersByTimeAsync(100)
    expect(remoteCalls).toBe(2)

    // Late rejection from epoch 1 must not clear epoch 2's completed mark.
    rejectFirstRemote(new Error('late'))
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(500)
    expect(remoteCalls).toBe(2)
    prewarmer.dispose()
  })
})
