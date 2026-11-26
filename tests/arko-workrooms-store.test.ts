// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeArkoConversation, ArkmeArkoConversationPage } from '../src/types.js'
import type { DshAccountDesktopList, DshAccountSessionPage } from '../src/dsh-remote/account-session-types.js'

const callArkmeMock = vi.fn()

vi.mock('../src/client/api.js', () => ({
  callArkme: (...args: unknown[]) => callArkmeMock(...args),
}))

import { ArkoWorkroomsStore } from '../src/client/arko-workrooms-store.js'

function makeConversation(overrides: Partial<ArkmeArkoConversation> = {}): ArkmeArkoConversation {
  return {
    sessionId: 101,
    title: '分支任务',
    createdAtMillis: 1_700_000_000_000,
    updatedAtMillis: 1_700_000_010_000,
    status: 'completed',
    waitingReason: '',
    progressHint: '',
    summaryPreview: '已完成',
    unreadInMain: false,
    origin: 'user_manual',
    executorKind: 'cloud_camellia',
    ...overrides,
  }
}

describe('ArkoWorkroomsStore', () => {
  const originalDesktop = (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop

  beforeEach(() => {
    callArkmeMock.mockReset()
    delete (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalDesktop === undefined) {
      delete (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop
    } else {
      ;(window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop = originalDesktop
    }
  })

  it('tolerates undefined, empty, and partial RPC responses without throwing', async () => {
    const store = new ArkoWorkroomsStore()
    const unsubscribe = store.subscribe(() => undefined)
    try {
      // Round 1: all endpoints resolve to undefined
      callArkmeMock.mockResolvedValue(undefined)
      await store.refresh('prod:1')
      expect(store.getSnapshot()).toMatchObject({
        accountKey: 'prod:1',
        cloudItems: [],
        cloudHasMore: false,
        cloudNextOffset: 0,
        cloudSummary: {
          runningCount: 0,
          waitingUserCount: 0,
          unreadCompletedCount: 0,
          unreadFailedCount: 0,
        },
        cloudLoading: false,
        cloudError: undefined,
        desktopItems: [],
        desktopTargets: [],
        desktopLoaded: true,
      })

      // Round 2: partial/malformed summary and non-array items
      callArkmeMock.mockImplementation(async (operation: string) => {
        if (operation === 'arko.conversations.list') {
          return { items: null, hasMore: 'yes', nextOffset: 'bad', summary: { runningCount: 'x' } }
        }
        return {}
      })
      await store.refresh('prod:1')
      expect(store.getSnapshot().cloudItems).toEqual([])
      expect(store.getSnapshot().cloudHasMore).toBe(false)
      expect(store.getSnapshot().cloudNextOffset).toBe(0)
      expect(store.getSnapshot().cloudSummary).toEqual({
        runningCount: 0,
        waitingUserCount: 0,
        unreadCompletedCount: 0,
        unreadFailedCount: 0,
      })
    } finally {
      unsubscribe()
    }
  })

  it('starts active polling on running/waiting_user workrooms and stops on completion or unsubscribe', async () => {
    vi.useFakeTimers()
    const store = new ArkoWorkroomsStore()
    let refreshCount = 0
    callArkmeMock.mockImplementation(async (operation: string) => {
      if (operation === 'arko.conversations.list') {
        refreshCount += 1
        const running = refreshCount === 1
        const page: ArkmeArkoConversationPage = {
          items: [makeConversation({ sessionId: 201, status: running ? 'running' : 'completed' })],
          hasMore: false,
          nextOffset: 1,
          summary: {
            runningCount: running ? 1 : 0,
            waitingUserCount: 0,
            unreadCompletedCount: running ? 0 : 1,
            unreadFailedCount: 0,
          },
          unsupported: false,
        }
        return page
      }
      return { items: [] }
    })

    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    await store.refresh('prod:42')
    expect(refreshCount).toBe(1)
    expect(store.getSnapshot().cloudSummary.runningCount).toBe(1)

    // 12s active poll interval triggers second refresh, which completes the run.
    await vi.advanceTimersByTimeAsync(12_000)
    expect(refreshCount).toBe(2)
    expect(store.getSnapshot().cloudSummary.runningCount).toBe(0)

    // Once no active runs remain, polling stops.
    await vi.advanceTimersByTimeAsync(36_000)
    expect(refreshCount).toBe(2)

    // Re-enter active state (waiting_user), then unsubscribe to ensure timer is cleared.
    callArkmeMock.mockImplementation(async (operation: string) => {
      if (operation === 'arko.conversations.list') {
        refreshCount += 1
        return {
          items: [makeConversation({ sessionId: 202, status: 'waiting_user' })],
          hasMore: false,
          nextOffset: 1,
          summary: { runningCount: 0, waitingUserCount: 1, unreadCompletedCount: 0, unreadFailedCount: 0 },
          unsupported: false,
        }
      }
      return { items: [] }
    })
    await store.refresh('prod:42')
    expect(refreshCount).toBe(3)
    unsubscribe()
    await vi.advanceTimersByTimeAsync(36_000)
    expect(refreshCount).toBe(3)
  })

  it('deduplicates loadMore pages, guards concurrent calls, and tolerates malformed responses', async () => {
    const store = new ArkoWorkroomsStore()
    callArkmeMock.mockImplementation(async (operation: string) => {
      if (operation === 'arko.conversations.list') {
        return {
          items: [
            makeConversation({ sessionId: 1, title: '会话一' }),
            makeConversation({ sessionId: 2, title: '会话二' }),
          ],
          hasMore: true,
          nextOffset: 2,
          summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 },
          unsupported: false,
        }
      }
      return { items: [] }
    })
    await store.refresh('prod:7')
    expect(store.getSnapshot().cloudItems.map(item => item.sessionId)).toEqual([1, 2])

    let resolvePage2!: (value: unknown) => void
    callArkmeMock.mockImplementationOnce(() => new Promise(resolve => { resolvePage2 = resolve }))
    const p1 = store.loadMore('prod:7')
    const p2 = store.loadMore('prod:7') // ignored while cloudLoading === true
    expect(callArkmeMock).toHaveBeenCalledTimes(4) // 3 from refresh + 1 from loadMore

    resolvePage2({
      items: [
        makeConversation({ sessionId: 2, title: '重复会话二' }),
        makeConversation({ sessionId: 3, title: '会话三' }),
      ],
      hasMore: true,
      nextOffset: 3,
      summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 },
    })
    await Promise.all([p1, p2])
    expect(store.getSnapshot().cloudItems.map(item => item.sessionId)).toEqual([1, 2, 3])
    expect(store.getSnapshot().cloudNextOffset).toBe(3)

    // Subsequent malformed undefined response keeps existing items intact and clears hasMore/loading.
    callArkmeMock.mockResolvedValueOnce(undefined)
    await store.loadMore('prod:7')
    expect(store.getSnapshot().cloudItems.map(item => item.sessionId)).toEqual([1, 2, 3])
    expect(store.getSnapshot().cloudHasMore).toBe(false)
    expect(store.getSnapshot().cloudLoading).toBe(false)
  })

  it('discards stale async refresh responses after account switch or reset', async () => {
    const store = new ArkoWorkroomsStore()
    let resolveStale!: (value: unknown) => void
    callArkmeMock.mockImplementation((operation: string) => {
      if (operation === 'arko.conversations.list') {
        return new Promise(resolve => { resolveStale = resolve })
      }
      return Promise.resolve({ items: [] })
    })

    const pending = store.refresh('prod:old')
    store.reset('prod:new')
    resolveStale({
      items: [makeConversation({ sessionId: 999, title: '旧账号对话' })],
      hasMore: false,
      nextOffset: 1,
      summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 },
    })
    await pending

    expect(store.getSnapshot().accountKey).toBe('prod:new')
    expect(store.getSnapshot().cloudItems).toEqual([])
    expect(store.getSnapshot().cloudLoading).toBe(false)
  })

  it('merges multi-device desktop targets and updates local computer name on rename', async () => {
    ;(window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop = {
      device: {
        snapshot: async () => ({ computerName: 'Tison 的 Mac Studio' }),
      },
    }
    const store = new ArkoWorkroomsStore()
    callArkmeMock.mockImplementation(async (operation: string) => {
      if (operation === 'arko.conversations.list') {
        return {
          items: [],
          hasMore: false,
          nextOffset: 0,
          summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 },
        }
      }
      if (operation === 'remote.sessions.list') {
        const page: DshAccountSessionPage = {
          items: [],
          localRuntimeRef: 'rt-local',
        }
        return page
      }
      if (operation === 'remote.desktops.list') {
        const list: DshAccountDesktopList = {
          localRuntimeRef: 'rt-local',
          items: [
            { runtimeRef: 'rt-local', desktopRef: 'd-1', desktopName: '', local: true, online: true, presence: 'online', workspaces: [] },
            { runtimeRef: 'rt-remote', desktopRef: 'd-2', desktopName: '工作室电脑', local: false, online: true, presence: 'online', workspaces: [] },
          ],
        }
        return list
      }
      if (operation === 'remote.renameDesktop') {
        return { displayName: '主力开发机' }
      }
      return undefined
    })

    await store.refresh('prod:88')
    expect(store.getSnapshot().localDesktopName).toBe('Tison 的 Mac Studio')
    expect(store.getSnapshot().desktopTargets.map(t => [t.runtimeRef, t.desktopName, t.local])).toEqual([
      ['rt-local', 'Tison 的 Mac Studio', true],
      ['rt-remote', '工作室电脑', false],
    ])

    const saved = await store.renameLocalDesktop('主力开发机')
    expect(saved).toBe('主力开发机')
    expect(store.getSnapshot().localDesktopName).toBe('主力开发机')
    expect(store.getSnapshot().desktopTargets.find(t => t.local)?.desktopName).toBe('主力开发机')
  })
})
