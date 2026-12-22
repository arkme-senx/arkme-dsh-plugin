import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONVERSATION_PREWARM_IDLE_MS,
  CONVERSATION_PREWARM_LIMIT,
  CONVERSATION_PREWARM_STEP_MS,
  ConversationCachePrewarmer,
} from '../../src/client/conversation-cache-prewarm.js'
import { ArkmeClientError } from '../../src/client/api.js'
import type { ArkmeSourceItem, ArkmeTimelinePage } from '../../src/types.js'

function makeSource(index: number, overrides: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem {
  return {
    sourceRef: `ref-${index}`,
    sourceKey: `group_chat:${index}`,
    kind: 'group_chat',
    displayName: `Group ${index}`,
    unreadCount: 0,
    activeAtMillis: 1_700_000_000_000 + index * 1000,
    ...overrides,
  }
}

function makeCachedPage(sourceRef: string, eventCount = 1): ArkmeTimelinePage {
  return {
    source: makeSource(1, { sourceRef }),
    items: [],
    hasMore: false,
    unified: {
      protocolVersion: 2,
      complete: true,
      windowTokens: ['tok'],
      olderHasMore: false,
      newerHasMore: false,
      hasMore: false,
      sources: [],
      events: Array.from({ length: eventCount }, (_, idx) => ({
        kind: 'notice' as const,
        eventId: `ev-${idx}`,
        source: 'interwoven' as const,
        occurredAtMillis: 1_700_000_000_000,
        orderTie: `ev-${idx}`,
        contentStatus: 'available' as const,
        text: 'hello',
      })),
    },
  }
}

const cacheMissError = () => new ArkmeClientError({
  code: 'chat-timeline-cache-miss',
  message: 'cache miss',
  retryable: false,
})

describe('ConversationCachePrewarmer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('probes local cache first, warms only uncached chats strictly serially up to 10 conversations, and skips active/delegated/non-chat sources', async () => {
    const cachedRefs = new Set(['ref-14', 'ref-12'])
    const localProbes: string[] = []
    const remoteWarms: string[] = []
    let activeRemote = 0
    let maxConcurrentRemote = 0

    const prewarmer = new ConversationCachePrewarmer({
      isOnline: () => true,
      isVisible: () => true,
      readLocalCache: async sourceRef => {
        localProbes.push(sourceRef)
        if (cachedRefs.has(sourceRef)) return makeCachedPage(sourceRef)
        throw cacheMissError()
      },
      warmRemote: async sourceRef => {
        activeRemote++
        maxConcurrentRemote = Math.max(maxConcurrentRemote, activeRemote)
        remoteWarms.push(sourceRef)
        await new Promise(resolve => setTimeout(resolve, 25))
        activeRemote--
        return makeCachedPage(sourceRef)
      },
    })

    prewarmer.setAccount('prod:11')
    prewarmer.noteForegroundActivity('group_chat:15') // Most recent chat is already active -> skipped.

    const sources: ArkmeSourceItem[] = [
      ...Array.from({ length: 15 }, (_, idx) => makeSource(idx + 1)),
      makeSource(99, { kind: 'send_to_self', sourceKey: 'send_to_self:99', activeAtMillis: 9_999_999_999_999 }),
      makeSource(98, { accessKind: 'team_delegation', sourceKey: 'group_chat:98', activeAtMillis: 9_999_999_999_998 }),
    ]
    prewarmer.setSources(sources)

    // Nothing runs before the idle window elapses.
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS - 10)
    expect(localProbes).toEqual([])
    expect(remoteWarms).toEqual([])

    // Run through the entire bounded top-10 queue.
    await vi.advanceTimersByTimeAsync(20_000)

    expect(maxConcurrentRemote).toBe(1)
    expect(localProbes).toHaveLength(CONVERSATION_PREWARM_LIMIT)
    expect(localProbes[0]).toBe('ref-14') // Highest activeAtMillis after skipping active ref-15 & delegated ref-98 & send_to_self ref-99.
    expect(localProbes).not.toContain('ref-15')
    expect(localProbes).not.toContain('ref-98')
    expect(localProbes).not.toContain('ref-99')
    // Already-cached ref-14 and ref-12 MUST cost zero network warm calls!
    expect(remoteWarms).not.toContain('ref-14')
    expect(remoteWarms).not.toContain('ref-12')
    expect(remoteWarms).toHaveLength(CONVERSATION_PREWARM_LIMIT - 2)

    prewarmer.dispose()
  })

  it('aborts in-flight prewarm immediately on foreground activity, offline, or hidden visibility and resumes after idle', async () => {
    let online = true
    let visible = true
    let abortedCount = 0
    const remoteCalls: string[] = []

    const prewarmer = new ConversationCachePrewarmer({
      isOnline: () => online,
      isVisible: () => visible,
      readLocalCache: async () => { throw cacheMissError() },
      warmRemote: (sourceRef, signal) => new Promise((resolve, reject) => {
        remoteCalls.push(sourceRef)
        const onAbort = () => {
          abortedCount++
          reject(new DOMException('aborted', 'AbortError'))
        }
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
        setTimeout(() => {
          signal.removeEventListener('abort', onAbort)
          resolve(makeCachedPage(sourceRef))
        }, 500)
      }),
    })

    prewarmer.setAccount('prod:11')
    prewarmer.setSources([makeSource(1), makeSource(2), makeSource(3)])

    // Kick off first warm after idle window.
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 10)
    expect(remoteCalls).toEqual(['ref-3'])

    // User switches conversation mid-warm -> immediate abort!
    prewarmer.noteForegroundActivity('group_chat:3')
    expect(abortedCount).toBe(1)

    // Going offline suppresses any further work even after idle passes.
    online = false
    prewarmer.noteEnvironmentChange()
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS * 2)
    expect(remoteCalls).toEqual(['ref-3'])

    // Coming back online while hidden also stays paused.
    online = true
    visible = false
    prewarmer.noteEnvironmentChange()
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS * 2)
    expect(remoteCalls).toEqual(['ref-3'])

    // Visible + online resumes after idle and warms remaining candidates (ref-2, ref-1).
    visible = true
    prewarmer.noteEnvironmentChange()
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 500 + CONVERSATION_PREWARM_STEP_MS + 600)
    expect(remoteCalls).toEqual(['ref-3', 'ref-2', 'ref-1'])

    prewarmer.dispose()
  })

  it('does not retry failed prewarms, resets attempts on account switch, and clears timers on dispose', async () => {
    const remoteCalls: string[] = []
    const prewarmer = new ConversationCachePrewarmer({
      isOnline: () => true,
      isVisible: () => true,
      readLocalCache: async () => { throw cacheMissError() },
      warmRemote: async sourceRef => {
        remoteCalls.push(sourceRef)
        throw new Error('transient network failure')
      },
    })

    prewarmer.setAccount('prod:11')
    prewarmer.setSources([makeSource(1)])
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 1000)
    expect(remoteCalls).toEqual(['ref-1'])

    // Re-setting sources in the same account session must NOT retry failed ref-1.
    prewarmer.setSources([makeSource(1)])
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 1000)
    expect(remoteCalls).toEqual(['ref-1'])

    // Switching account resets session attempts cleanly.
    prewarmer.setAccount('prod:22')
    prewarmer.setSources([makeSource(1)])
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 100)
    expect(remoteCalls).toEqual(['ref-1', 'ref-1'])

    // Dispose cancels pending timers completely.
    prewarmer.setAccount('prod:33')
    prewarmer.setSources([makeSource(2)])
    prewarmer.dispose()
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS * 2)
    expect(remoteCalls).toEqual(['ref-1', 'ref-1'])
  })
})
