import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineWindow } from '../src/unified-chat-timeline.js'
import type { ArkmeSourceItem, ArkmeTimelineItem, ArkmeTimelinePage } from '../src/types.js'

vi.mock('../src/client/recordings/recording-import-journal.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/recordings/recording-import-journal.js')>(),
  createImportJournal: () => ({ list: async () => [], change: async () => undefined }),
}))

vi.mock('../src/client/message-copy-text.js', async original => {
  const actual = await original<typeof import('../src/client/message-copy-text.js')>()
  return { arkmeMessageCopyText: (item: ArkmeTimelineItem) => actual.arkmeMessageCopyText({ title: '', textContent: '', ...item }) }
})

vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('react-dom', () => ({
  createPortal: (children: unknown) => children,
}))

vi.mock('../src/client/conversation-menu-layer.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/conversation-menu-layer.js')>(),
  conversationMenuLayer: () => document.body,
}))

vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/ArkmeRichContent.js')>().catch(() => ({}))
  return { ...actual, useEditor: () => null }
})

const mocks = vi.hoisted(() => ({ callArkme: vi.fn(), localTimeline: vi.fn() }))

vi.mock('../src/client/api.js', async () => {
  const { memberPageFixture, emptyTimelineCacheFixture } = await import('./helpers/member-page-fixture.js')
  const remote = emptyTimelineCacheFixture(memberPageFixture(mocks.callArkme))
  return {
    callArkme: async (operation: string, ...args: any[]) => {
      if (operation === 'source.timeline' && args[0]?.cursor?.unified?.cacheOnly && mocks.localTimeline.getMockImplementation()) {
        return mocks.localTimeline(...args)
      }
      try {
        return await remote(operation, ...args)
      } catch (error) {
        if (operation === 'files.capabilities' && (error as Error).message === 'unexpected operation files.capabilities') {
          return { version: 1 }
        }
        throw error
      }
    },
    ArkmeClientError: class ArkmeClientError extends Error {
      constructor(readonly body: { code: string; message: string; retryable: boolean }) {
        super(body.message)
      }
    },
  }
})

import { ArkmeSurface } from '../src/client/ArkmeSidebar.js'
import { ArkmeClientError } from '../src/client/api.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation } from '../src/client/chat-directory-store.js'
import { arkmeConversationMembers } from '../src/client/conversation-members-store.js'
import { arkmeMessageReadReceipts } from '../src/client/message-read-receipt-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'

function makeMessage(sequence: number, overrides: Partial<ArkmeTimelineItem> = {}): ArkmeTimelineItem {
  const uid = `msg-${sequence}`
  return {
    itemUid: uid,
    timelineEventId: uid,
    timelineOrderTie: String(sequence).padStart(12, '0'),
    timelineItemKey: `key:${uid}`,
    recordOwnerUserId: 99,
    sequence,
    senderName: '同事',
    isMe: false,
    sendAtMillis: 1_700_000_000_000 + sequence * 1000,
    title: '',
    textContent: `内容-${sequence}`,
    status: 1,
    ...overrides,
  }
}

function makeUnifiedPage(
  source: ArkmeSourceItem,
  items: ArkmeTimelineItem[],
  options: {
    hasMore?: boolean
    olderCursor?: string
    windowTokens?: string[]
    complete?: boolean
    gapSources?: Array<ArkmeUnifiedTimelineWindow['sources'][number]['source']>
    cache?: ArkmeTimelinePage['cache']
  } = {},
): ArkmeTimelinePage {
  const hasMore = options.hasMore ?? false
  const gapSet = new Set(options.gapSources ?? [])
  const complete = options.complete ?? (gapSet.size === 0)
  const windowTokens = options.windowTokens ?? ['tok-server']
  const unified: ArkmeUnifiedTimelineWindow = {
    protocolVersion: 2,
    events: items.map(item => ({
      kind: 'message' as const,
      eventId: item.timelineEventId ?? item.itemUid,
      source: 'messages' as const,
      occurredAtMillis: item.sendAtMillis,
      orderTie: item.timelineOrderTie ?? String(item.sequence ?? 0).padStart(12, '0'),
      contentStatus: 'available' as const,
      item: { ...item, timelineEventId: item.timelineEventId ?? item.itemUid },
    })),
    sources: CHAT_TIMELINE_SOURCES.map(src => ({
      source: src,
      status: gapSet.has(src) ? 'gap' as const : 'ready' as const,
      itemCount: src === 'messages' ? items.length : 0,
    })),
    complete,
    windowTokens,
    hasMore,
    olderHasMore: hasMore,
    newerHasMore: false,
    ...(options.olderCursor ? { olderCursor: options.olderCursor, nextCursor: options.olderCursor } : {}),
  }
  return {
    source,
    items,
    unified,
    hasMore,
    ...(options.olderCursor ? { nextCursor: { unified: { mode: 'older' as const, cursor: options.olderCursor } } } : {}),
    ...(options.cache ? { cache: options.cache } : {}),
  }
}

describe('unread locate fallback & tokenless local tail bridge', () => {
  let renderer: ReactTestRenderer | undefined

  function setupGlobals() {
    const localStorage = new Map<string, string>()
    const sessionStorage = new Map<string, string>()
    const doc = Object.assign(new EventTarget(), {
      body: {},
      activeElement: null,
      visibilityState: 'visible',
      hasFocus: () => true,
    })
    vi.stubGlobal('document', doc)
    const win = Object.assign(new EventTarget(), {
      setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) => globalThis.setTimeout(...args),
      clearTimeout: (...args: Parameters<typeof globalThis.clearTimeout>) => globalThis.clearTimeout(...args),
      setInterval: (...args: Parameters<typeof globalThis.setInterval>) => globalThis.setInterval(...args),
      clearInterval: (...args: Parameters<typeof globalThis.clearInterval>) => globalThis.clearInterval(...args),
      open: vi.fn(),
      confirm: vi.fn(() => true),
      localStorage: {
        getItem: (key: string) => localStorage.get(key) ?? null,
        setItem: (key: string, value: string) => { localStorage.set(key, value) },
        removeItem: (key: string) => { localStorage.delete(key) },
      },
      sessionStorage: {
        getItem: (key: string) => sessionStorage.get(key) ?? null,
        setItem: (key: string, value: string) => { sessionStorage.set(key, value) },
        removeItem: (key: string) => { sessionStorage.delete(key) },
      },
    })
    vi.stubGlobal('window', win)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  }

  function defaultOperationResponse(operation: string, activeSource: ArkmeSourceItem) {
    if (operation === 'sources.self-target') {
      return { sourceRef: 'source-self', sourceKey: 'record:self', kind: 'send_to_self', displayName: '发给自己', activeAtMillis: 1, unreadCount: 0 }
    }
    if (operation === 'team.app.group.context') return { state: 'ready', membershipPolicy: 'independent', groupJoinAt: 1, teams: [] }
    if (operation === 'provider.instance') return { instanceId: 'unread-fallback-test' }
    if (operation === 'user.profile' || operation === 'user.profile.refresh') {
      return {
        profile: {
          userId: 42, displayName: '测试', nickname: '测试', avatarRef: '', arkmeId: 'tester', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
    }
    if (operation === 'source.members') return { source: activeSource, items: [], total: 0, activeCount: 0 }
    if (operation === 'sources.list') return { directory: 'root', items: [activeSource], hasMore: false }
    if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
    if (operation === 'source.related-quick-notes.from-message') return { total: 0, items: [] }
    if (operation === 'source.read-receipts.summary-list') {
      return { sourceRef: activeSource.sourceRef, conversationKind: activeSource.kind, items: [] }
    }
    return undefined
  }

  function createBodyMock(getRenderer: () => ReactTestRenderer | undefined) {
    return {
      scrollTop: 0,
      scrollHeight: 600,
      clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: (selector: string) => {
        if (selector !== '[data-arkme-read-sequence]') return []
        return getRenderer()?.root
          .findAll(node => typeof node.type === 'string' && node.props['data-arkme-read-sequence'] !== undefined)
          .map(row => ({
            dataset: { arkmeReadSequence: row.props['data-arkme-read-sequence'] },
            getBoundingClientRect: () => ({ top: 540, bottom: 560 }),
          })) ?? []
      },
      scrollTo: vi.fn(),
    }
  }

  beforeEach(() => {
    setupGlobals()
    arkmeChatDirectory.clear()
    arkmeChatTimelineDelta.publish([])
    arkmeChatDirectory.activateAccount('test:42')
    arkmeInterwovenInvalidation.activateAccount('test:42')
    arkmeConversationMembers.activateAccount('test:42')
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeMessageReadReceipts.activateAccount(42)
    mocks.callArkme.mockReset()
    mocks.localTimeline.mockReset()
  })

  afterEach(() => {
    if (renderer) {
      act(() => { renderer!.unmount() })
      renderer = undefined
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('falls back to latest timeline on unread-locate 503 without auto-marking skipped unread messages as read', async () => {
    const unreadSource: ArkmeSourceItem = {
      sourceRef: 'source-unread-gap',
      sourceKey: 'chat:unread-gap',
      kind: 'group_chat',
      displayName: '未读回退群',
      activeAtMillis: 50_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([unreadSource])
    arkmeUi.selectSource(unreadSource, { seekUnread: true })

    const latestItem = makeMessage(50)
    mocks.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        throw new ArkmeClientError({ code: 'chat-timeline-content-pending', message: 'content pending', retryable: true })
      }
      if (operation === 'source.timeline') {
        return makeUnifiedPage(unreadSource, [latestItem], { hasMore: true, olderCursor: 'older:50' })
      }
      if (operation === 'source.mark-read') {
        return { effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 }
      }
      return defaultOperationResponse(operation, unreadSource)
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    await act(async () => {
      await vi.waitFor(() => {
        expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestItem.itemUid })).toHaveLength(1)
      }, { timeout: 2500 })
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    expect(arkmeChatDirectory.unreadCount(unreadSource.sourceRef)).toBe(40)
  })

  it('enforces a shared 5s budget across firstUnread and source.timeline-around and falls back to latest without marking skipped unread', async () => {
    vi.useFakeTimers()
    const unreadSource: ArkmeSourceItem = {
      sourceRef: 'source-around-timeout',
      sourceKey: 'chat:around-timeout',
      kind: 'group_chat',
      displayName: '定位超时群',
      activeAtMillis: 50_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([unreadSource])
    arkmeUi.selectSource(unreadSource, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    const latestItem = makeMessage(50)
    let aroundAborted = false
    let latestRequests = 0

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: unreadSource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aroundAborted = true
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        latestRequests += 1
        return Promise.resolve(makeUnifiedPage(unreadSource, [latestItem], { hasMore: true, olderCursor: 'older:50' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 })
      }
      return Promise.resolve(defaultOperationResponse(operation, unreadSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(latestRequests).toBe(0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_100)
    })

    expect(aroundAborted).toBe(true)
    expect(latestRequests).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestItem.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('adopts an anchored server window with auxiliary gap while bridging a contiguous leading local tail', async () => {
    vi.useFakeTimers()
    const chatSource: ArkmeSourceItem = {
      sourceRef: 'source-bridge-gap',
      sourceKey: 'chat:bridge-gap',
      kind: 'group_chat',
      displayName: '桥接缺口群',
      activeAtMillis: 101_000,
      unreadCount: 0,
      readSequence: 101,
      latestSequence: 101,
    }
    arkmeChatDirectory.publish([chatSource])
    arkmeUi.selectSource(chatSource)

    const msg100 = makeMessage(100)
    const msg101 = makeMessage(101)
    const localTokenlessSlice = makeUnifiedPage(chatSource, [msg100, msg101], {
      windowTokens: [],
      complete: false,
      hasMore: false,
      cache: { origin: 'local', persistence: 'sqlite', stale: true },
    })
    mocks.localTimeline.mockResolvedValue(localTokenlessSlice)

    const remoteCalls: Array<any> = []
    mocks.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'source.timeline') {
        remoteCalls.push(params)
        if (remoteCalls.length <= 2) {
          return makeUnifiedPage(chatSource, [msg100], {
            windowTokens: ['tok-server-100'],
            complete: false,
            gapSources: ['world_public'],
            hasMore: true,
            olderCursor: 'older:100',
          })
        }
        return makeUnifiedPage(chatSource, [msg100, msg101], {
          windowTokens: ['tok-server-101'],
          complete: true,
          hasMore: true,
          olderCursor: 'older:100',
        })
      }
      return defaultOperationResponse(operation, chatSource)
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(50)
    })

    // Both seq 100 (from server) and seq 101 (bridged from local tail) remain visible after adopting server tokens.
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg100.itemUid })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg101.itemUid })).toHaveLength(1)

    // Subsequent calibration refresh reconciles with the adopted server windowTokens (`mode: 'refresh'`) instead of looping on `mode: 'initial'`.
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(100)
    })
    const refreshCall = remoteCalls.find(call => call?.cursor?.unified?.mode === 'refresh')
    expect(refreshCall).toBeDefined()
    expect(refreshCall?.cursor?.unified?.windowTokens).toContain('tok-server-100')
    expect(remoteCalls.some(call => call?.cursor?.unified?.mode === 'initial')).toBe(false)
  })
})
