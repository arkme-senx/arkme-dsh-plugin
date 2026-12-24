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
import { readConversationWindowBootstrap } from '../src/client/conversation-window-bootstrap.js'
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
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const controller = new AbortController()
      const timer = globalThis.setTimeout(() => {
        controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      }, ms)
      ;(timer as { unref?: () => void }).unref?.()
      return controller.signal
    })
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
        if (selector === '[data-arkme-message-item-uid]') {
          return getRenderer()?.root
            .findAll(node => typeof node.type === 'string' && node.props['data-arkme-message-item-uid'] !== undefined)
            .map(row => ({
              dataset: {
                arkmeMessageItemUid: row.props['data-arkme-message-item-uid'],
                arkmeMessageOwnerId: row.props['data-arkme-message-owner-id'],
                arkmeMessageSequence: row.props['data-arkme-message-sequence'],
              },
              getBoundingClientRect: () => ({ top: 200, bottom: 240, height: 40 }),
            })) ?? []
        }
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

  it('falls back to latest timeline on explicit seekUnread 503 without auto-marking skipped, tokenless, or middle-gap unread messages as read', async () => {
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
    arkmeUi.selectSource(unreadSource, false, { seekUnread: true })

    // Middle gap ([11, 50]) + tokenless/hasMore=false sparse slice ([50]) must both stay guarded.
    const msg11 = makeMessage(11)
    const msg50 = makeMessage(50)
    mocks.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        throw new ArkmeClientError({ code: 'chat-timeline-content-pending', message: 'content pending', retryable: true })
      }
      if (operation === 'source.timeline') {
        return makeUnifiedPage(unreadSource, [msg11, msg50], {
          hasMore: false,
          windowTokens: ['tok-50'],
        })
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
        expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg50.itemUid })).toHaveLength(1)
      }, { timeout: 2500 })
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    expect(arkmeChatDirectory.unreadCount(unreadSource.sourceRef)).toBe(40)
  })

  it('keeps unread fallback guard active on tokenless local sparse slice (hasMore=false, windowTokens=[]) and when around returns 2001 missing anchor', async () => {
    // Subcase A: tokenless local sparse slice after unread-locate 503 with hasMore=false and only seq 50.
    const sparseSource: ArkmeSourceItem = {
      sourceRef: 'source-tokenless-sparse',
      sourceKey: 'chat:tokenless-sparse',
      kind: 'group_chat',
      displayName: '本地稀疏回退群',
      activeAtMillis: 50_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([sparseSource])
    arkmeUi.selectSource(sparseSource, false, { seekUnread: true })

    const msg50 = makeMessage(50)
    mocks.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        throw new ArkmeClientError({ code: 'arkme-timeout', message: 'timeout', retryable: true })
      }
      if (operation === 'source.timeline') {
        return makeUnifiedPage(sparseSource, [msg50], {
          hasMore: false,
          windowTokens: [],
          complete: false,
          cache: { origin: 'local', persistence: 'sqlite', stale: true },
        })
      }
      if (operation === 'source.mark-read') {
        return { effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 }
      }
      return defaultOperationResponse(operation, sparseSource)
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    await act(async () => {
      await vi.waitFor(() => {
        expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg50.itemUid })).toHaveLength(1)
      }, { timeout: 2500 })
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)

    // Subcase B: around returns arkme-code-2001 (missing anchor message, NOT session access denial) -> fallback with read guard intact.
    act(() => { renderer!.unmount(); renderer = undefined })
    mocks.callArkme.mockReset()
    const around2001Source: ArkmeSourceItem = {
      sourceRef: 'source-around-2001',
      sourceKey: 'chat:around-2001',
      kind: 'group_chat',
      displayName: '锚点缺失群',
      activeAtMillis: 50_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([around2001Source])
    arkmeUi.selectSource(around2001Source, false, { seekUnread: true })
    const firstUnreadItem = makeMessage(11)

    mocks.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return { source: around2001Source, items: [firstUnreadItem], hasMore: false }
      }
      if (operation === 'source.timeline-around') {
        throw new ArkmeClientError({ code: 'arkme-code-2001', message: 'anchor missing', retryable: false })
      }
      if (operation === 'source.timeline') {
        return makeUnifiedPage(around2001Source, [msg50], { hasMore: true, olderCursor: 'older:50' })
      }
      if (operation === 'source.mark-read') {
        return { effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 }
      }
      return defaultOperationResponse(operation, around2001Source)
    })

    const body2 = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body2 : null,
      })
    })
    await act(async () => {
      await vi.waitFor(() => {
        expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg50.itemUid })).toHaveLength(1)
      }, { timeout: 2500 })
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    expect(arkmeChatDirectory.unreadCount(around2001Source.sourceRef)).toBe(40)
  })

  it('shares one atomic 5s deadline across Phase 1 (4s) and Phase 2 (aborts at 5s total) and falls back without marking skipped unread', async () => {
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
    arkmeUi.selectSource(unreadSource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    const latestItem = makeMessage(50)
    let aroundStartedAt: number | undefined
    let aroundAbortedAt: number | undefined
    let latestRequests = 0
    const startNow = Date.now()

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve({ source: unreadSource, items: [firstUnreadItem], hasMore: false }), 4_000)
          signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline-around') {
        aroundStartedAt = Date.now() - startNow
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aroundAbortedAt = Date.now() - startNow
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
    })

    // Advance 4,050ms: Phase 1 finishes at 4,000ms and Phase 2 starts with ~1,000ms remaining.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_050)
    })
    expect(aroundStartedAt).toBeDefined()
    expect(aroundAbortedAt).toBeUndefined()
    expect(latestRequests).toBe(0)

    // Advance only 1,050ms more (5,100ms total — far less than 4,000 + 5,000 = 9,000ms!).
    // Phase 2 must abort at the shared 5,000ms deadline, NOT get a fresh 5,000ms window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_050)
    })

    expect(aroundAbortedAt).toBeDefined()
    expect(aroundAbortedAt!).toBeLessThanOrEqual(5_050)
    expect(latestRequests).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestItem.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('exits skeleton loading state and surfaces retry error when return-to-latest fallback also fails after Phase 2 timeout', async () => {
    vi.useFakeTimers()
    const unreadSource: ArkmeSourceItem = {
      sourceRef: 'source-fallback-fail',
      sourceKey: 'chat:fallback-fail',
      kind: 'group_chat',
      displayName: '回退失败群',
      activeAtMillis: 50_000,
      unreadCount: 15,
      readSequence: 10,
      latestSequence: 25,
    }
    arkmeChatDirectory.publish([unreadSource])
    arkmeUi.selectSource(unreadSource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: unreadSource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(new ArkmeClientError({ code: 'chat-timeline-content-pending', message: '正文同步中，请稍后重试', retryable: true }))
          }, 100)
        })
      }
      return Promise.resolve(defaultOperationResponse(operation, unreadSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })

    const renderedText = JSON.stringify(renderer!.toJSON())
    expect(renderedText).toContain('正文同步中，请稍后重试')
    expect(renderedText).toContain('重新加载')
    expect(renderedText).not.toContain('正在加载会话内容')
  })

  it('adopts an anchored server window with auxiliary gap while bridging a contiguous leading local tail and refreshes via token without extra initial read', async () => {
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
        if (remoteCalls.length === 1) {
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

    const callsBeforeOnline = remoteCalls.length
    // Subsequent calibration refresh must use `mode: 'refresh'` with adopted `tok-server-100`
    // directly without issuing an extra cursorless (`initial`) read first.
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(100)
    })
    const postAdoptionCalls = remoteCalls.slice(callsBeforeOnline)
    expect(postAdoptionCalls.length).toBeGreaterThanOrEqual(1)
    const firstPostAdoptionMode = postAdoptionCalls[0]?.cursor?.unified?.mode ?? 'initial'
    expect(firstPostAdoptionMode).toBe('refresh')
    expect(postAdoptionCalls[0]?.cursor?.unified?.windowTokens).toContain('tok-server-100')
    expect(postAdoptionCalls.some(call => (call?.cursor?.unified?.mode ?? 'initial') === 'initial')).toBe(false)
  })

  it('guards cross-gap mark-read when bottom unread button times out from historical around view and falls back to latest', async () => {
    vi.useFakeTimers()
    const historySource: ArkmeSourceItem = {
      sourceRef: 'source-bottom-unread-timeout',
      sourceKey: 'chat:bottom-unread-timeout',
      kind: 'group_chat',
      displayName: '底部未读按钮超时群',
      activeAtMillis: 100_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    arkmeChatDirectory.publish([historySource])
    const historyMsg5 = makeMessage(5)
    const latestMsg100 = makeMessage(100)
    // Open historical message from search (`around` mode with newerHasMore=true).
    arkmeUi.showConversationTarget(historySource, historyMsg5.itemUid, historyMsg5.sendAtMillis, historyMsg5.recordOwnerUserId)

    let firstUnreadCalls = 0
    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline-around') {
        const page = makeUnifiedPage(historySource, [historyMsg5], { hasMore: true, olderCursor: 'older:5' })
        return Promise.resolve({
          ...page,
          unified: { ...page.unified!, newerHasMore: true, newerCursor: 'newer:5' },
          anchorItemUid: historyMsg5.itemUid,
          anchorIndex: 0,
          anchorSequence: 5,
          olderHasMore: true,
          newerHasMore: true,
          newerCursor: { unified: { mode: 'newer', cursor: 'newer:5' } },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        firstUnreadCalls += 1
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(historySource, [latestMsg100], { hasMore: true, olderCursor: 'older:100' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, historySource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })

    // Historical msg-5 is mounted, and the bottom unread button is visible.
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': historyMsg5.itemUid })).toHaveLength(1)
    const bottomButton = renderer!.root.find(node => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].includes('向下浏览未读消息'))

    // Click bottom unread button -> Phase 1 hangs and hits 5s timeout -> falls back to latest [100].
    await act(async () => {
      bottomButton.props.onClick()
      await vi.advanceTimersByTimeAsync(5_200)
    })

    expect(firstUnreadCalls).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg100.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    expect(arkmeChatDirectory.unreadCount(historySource.sourceRef)).toBe(90)
  })

  it('exits skeleton loading state when return-to-latest receives retryable chat-timeline-stale and scheduled retries exhaust', async () => {
    vi.useFakeTimers()
    const staleSource: ArkmeSourceItem = {
      sourceRef: 'source-stale-exhaust',
      sourceKey: 'chat:stale-exhaust',
      kind: 'group_chat',
      displayName: '陈旧重试耗尽群',
      activeAtMillis: 50_000,
      unreadCount: 15,
      readSequence: 10,
      latestSequence: 25,
    }
    arkmeChatDirectory.publish([staleSource])
    arkmeUi.selectSource(staleSource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    let latestAttempts = 0
    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: staleSource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        latestAttempts += 1
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-stale', message: '时间线数据已过期，请重新加载', retryable: true }))
      }
      return Promise.resolve(defaultOperationResponse(operation, staleSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await Promise.resolve()
    })

    // Advance past Phase 2 timeout (5s) + scheduled retry backoff exhaustion.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000)
    })

    expect(latestAttempts).toBeGreaterThanOrEqual(2)
    const renderedText = JSON.stringify(renderer!.toJSON())
    expect(renderedText).toContain('时间线数据已过期，请重新加载')
    expect(renderedText).toContain('重新加载')
    expect(renderedText).not.toContain('正在加载会话内容')
  })

  it('preserves unread fallback guard across switching away and reopening a cached fallback window via notification', async () => {
    vi.useFakeTimers()
    const historySource: ArkmeSourceItem = {
      sourceRef: 'source-reopen-guard',
      sourceKey: 'chat:reopen-guard',
      kind: 'group_chat',
      displayName: '重入保卫群',
      activeAtMillis: 100_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    const otherSource: ArkmeSourceItem = {
      sourceRef: 'source-other-chat',
      sourceKey: 'chat:other-chat',
      kind: 'group_chat',
      displayName: '其他群',
      activeAtMillis: 90_000,
      unreadCount: 0,
      readSequence: 5,
      latestSequence: 5,
    }
    arkmeChatDirectory.publish([historySource, otherSource])
    const historyMsg5 = makeMessage(5)
    const latestMsg80 = makeMessage(80)
    const latestMsg100 = makeMessage(100)
    const otherMsg5 = makeMessage(5, { itemUid: 'other-5', timelineEventId: 'other-5', timelineItemKey: 'key:other-5' })

    arkmeUi.showConversationTarget(historySource, historyMsg5.itemUid, historyMsg5.sendAtMillis, historyMsg5.recordOwnerUserId)

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [historySource, otherSource], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        const page = makeUnifiedPage(historySource, [historyMsg5], { hasMore: true, olderCursor: 'older:5' })
        return Promise.resolve({
          ...page,
          unified: { ...page.unified!, newerHasMore: true, newerCursor: 'newer:5' },
          anchorItemUid: historyMsg5.itemUid,
          anchorIndex: 0,
          anchorSequence: 5,
          olderHasMore: true,
          newerHasMore: true,
          newerCursor: { unified: { mode: 'newer', cursor: 'newer:5' } },
        })
      }
      if (operation === 'source.timeline' && params?.sourceRef === otherSource.sourceRef) {
        return Promise.resolve(makeUnifiedPage(otherSource, [otherMsg5], { hasMore: false }))
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(historySource, [latestMsg80, latestMsg100], { hasMore: true, olderCursor: 'older:80' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, historySource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })

    const bottomButton = renderer!.root.find(node => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].includes('向下浏览未读消息'))
    await act(async () => {
      bottomButton.props.onClick()
      await vi.advanceTimersByTimeAsync(5_200)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)

    // Scroll up inside the fallback latest window to save a non-bottom viewport, switch away, then reopen via notification.
    body.scrollTop = 100
    body.scrollHeight = 1400
    await act(async () => {
      arkmeUi.selectSource(otherSource)
      await vi.advanceTimersByTimeAsync(100)
    })
    await act(async () => {
      arkmeUi.activateNotificationSource(historySource)
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    expect(arkmeChatDirectory.unreadCount(historySource.sourceRef)).toBe(90)
  })

  it('falls back to latest and exits skeleton when Phase 2 around returns an unavailable placeholder for the first unread anchor', async () => {
    vi.useFakeTimers()
    const unavailableSource: ArkmeSourceItem = {
      sourceRef: 'source-around-unavailable',
      sourceKey: 'chat:around-unavailable',
      kind: 'group_chat',
      displayName: '占位回退群',
      activeAtMillis: 50_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([unavailableSource])
    arkmeUi.selectSource(unavailableSource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    const latestMsg50 = makeMessage(50)

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: unavailableSource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        const placeholder = makeMessage(11, { status: 0, textContent: '' })
        const page = makeUnifiedPage(unavailableSource, [placeholder], { hasMore: true, olderCursor: 'older:11' })
        page.unified!.events[0] = {
          ...page.unified!.events[0]!,
          contentStatus: 'unavailable',
        }
        return Promise.resolve({
          ...page,
          anchorItemUid: placeholder.itemUid,
          anchorIndex: 0,
          anchorSequence: 11,
          olderHasMore: true,
          newerHasMore: true,
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(unavailableSource, [latestMsg50], { hasMore: true, olderCursor: 'older:50' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 })
      }
      return Promise.resolve(defaultOperationResponse(operation, unavailableSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg50.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('preserves unread fallback guard across standalone conversation window bootstrap after scroll-up and prevents gap-skipping mark-read', async () => {
    vi.useFakeTimers()
    const historySource: ArkmeSourceItem = {
      sourceRef: 'source-standalone-guard',
      sourceKey: 'chat:standalone-guard',
      kind: 'group_chat',
      displayName: '独立窗口守卫群',
      activeAtMillis: 100_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    arkmeChatDirectory.publish([historySource])
    const oldHistoryMsg5 = makeMessage(5)
    const latestMsg80 = makeMessage(80)
    const latestMsg100 = makeMessage(100)
    arkmeUi.showConversationTarget(historySource, oldHistoryMsg5.itemUid, oldHistoryMsg5.sendAtMillis, oldHistoryMsg5.recordOwnerUserId)

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [historySource], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        const page = makeUnifiedPage(historySource, [oldHistoryMsg5], { hasMore: true, olderCursor: 'older:5' })
        return Promise.resolve({
          ...page,
          unified: { ...page.unified!, newerHasMore: true, newerCursor: 'newer:5' },
          anchorItemUid: oldHistoryMsg5.itemUid,
          anchorIndex: 0,
          anchorSequence: 5,
          olderHasMore: true,
          newerHasMore: true,
          newerCursor: { unified: { mode: 'newer', cursor: 'newer:5' } },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(historySource, [latestMsg80, latestMsg100], { hasMore: true, olderCursor: 'older:80' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, historySource))
    })

    const mainBody = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? mainBody : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })

    const bottomButton = renderer!.root.find(node => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].includes('向下浏览未读消息'))
    await act(async () => {
      bottomButton.props.onClick()
      await vi.advanceTimersByTimeAsync(5_200)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)

    // Scroll up inside the guarded fallback window so the standalone window bootstrap carries a history viewport.
    mainBody.scrollTop = 100
    mainBody.scrollHeight = 1400
    const auth = arkmeAuthStore.getSnapshot().auth!
    const accountKey = `${auth.environment}:${auth.userId}`
    const bootstrap = readConversationWindowBootstrap(accountKey, historySource.sourceKey!, historySource)
    expect(bootstrap?.content?.unreadFallbackGuard).toEqual({ through: 10 })
    expect(bootstrap?.content?.viewport?.stickToBottom).toBe(false)

    // Mount an independent conversation window seeded by the bootstrap snapshot (fresh in-memory cache).
    let standaloneRenderer: ReactTestRenderer | undefined
    const standaloneBody = createBodyMock(() => standaloneRenderer)
    try {
      await act(async () => {
        standaloneRenderer = create(
          <ArkmeSurface productChrome={false} ownsQrLogin={false} conversationBootstrap={bootstrap} />,
          {
            createNodeMock: element => element.props.className === 'arkme-conversation-body' ? standaloneBody : null,
          },
        )
        await vi.advanceTimersByTimeAsync(300)
      })
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg100.itemUid })).toHaveLength(1)
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
      expect(arkmeChatDirectory.unreadCount(historySource.sourceRef)).toBe(90)
    } finally {
      if (standaloneRenderer) {
        await act(async () => { standaloneRenderer!.unmount() })
      }
    }
  })

  it('falls back to guarded latest and exits skeleton when Phase 2 around anchor is deleted by committed sync projection before around returns', async () => {
    vi.useFakeTimers()
    const syncDeleteSource: ArkmeSourceItem = {
      sourceRef: 'source-around-sync-deleted',
      sourceKey: 'chat:around-sync-deleted',
      kind: 'group_chat',
      displayName: '同步删除回退群',
      activeAtMillis: 50_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([syncDeleteSource])
    arkmeUi.selectSource(syncDeleteSource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    const latestMsg50 = makeMessage(50)
    let resolveAround: ((page: any) => void) | undefined

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: syncDeleteSource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        const page = makeUnifiedPage(syncDeleteSource, [firstUnreadItem], { hasMore: true, olderCursor: 'older:11' })
        return new Promise(resolve => {
          resolveAround = () => resolve({
            ...page,
            anchorItemUid: firstUnreadItem.itemUid,
            anchorIndex: 0,
            anchorSequence: 11,
            olderHasMore: true,
            newerHasMore: true,
          })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(syncDeleteSource, [latestMsg50], { hasMore: true, olderCursor: 'older:50' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 })
      }
      return Promise.resolve(defaultOperationResponse(operation, syncDeleteSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(resolveAround).toBeDefined()

    // Interleave a committed sync deletion for the Phase 2 anchor before `source.timeline-around` resolves.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: syncDeleteSource.sourceKey!,
        changes: [{
          itemKey: firstUnreadItem.timelineItemKey!,
          revision: 1,
          version: 2,
        }],
      }])
      resolveAround!(undefined)
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg50.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('preserves unread fallback guard in session-only standalone bootstrap when oversized content exceeds 2MB', async () => {
    vi.useFakeTimers()
    const oversizedSource: ArkmeSourceItem = {
      sourceRef: 'source-oversized-guard',
      sourceKey: 'chat:oversized-guard',
      kind: 'group_chat',
      displayName: '超限快照守卫群',
      activeAtMillis: 100_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    arkmeChatDirectory.publish([oversizedSource])
    const oldHistoryMsg5 = makeMessage(5)
    const oversizedMsg80 = makeMessage(80, { textContent: 'A'.repeat(2_200_000) })
    const latestMsg100 = makeMessage(100)
    arkmeUi.showConversationTarget(oversizedSource, oldHistoryMsg5.itemUid, oldHistoryMsg5.sendAtMillis, oldHistoryMsg5.recordOwnerUserId)

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [oversizedSource], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        const page = makeUnifiedPage(oversizedSource, [oldHistoryMsg5], { hasMore: true, olderCursor: 'older:5' })
        return Promise.resolve({
          ...page,
          unified: { ...page.unified!, newerHasMore: true, newerCursor: 'newer:5' },
          anchorItemUid: oldHistoryMsg5.itemUid,
          anchorIndex: 0,
          anchorSequence: 5,
          olderHasMore: true,
          newerHasMore: true,
          newerCursor: { unified: { mode: 'newer', cursor: 'newer:5' } },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(oversizedSource, [oversizedMsg80, latestMsg100], { hasMore: true, olderCursor: 'older:80' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, oversizedSource))
    })

    const mainBody = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? mainBody : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })

    const bottomButton = renderer!.root.find(node => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].includes('向下浏览未读消息'))
    await act(async () => {
      bottomButton.props.onClick()
      await vi.advanceTimersByTimeAsync(5_200)
    })

    mainBody.scrollTop = 100
    mainBody.scrollHeight = 1400
    const auth = arkmeAuthStore.getSnapshot().auth!
    const accountKey = `${auth.environment}:${auth.userId}`
    const bootstrap = readConversationWindowBootstrap(accountKey, oversizedSource.sourceKey!, oversizedSource)
    expect(bootstrap?.content).toBeUndefined()
    expect(bootstrap?.unreadFallbackGuard).toEqual({ through: 10 })

    // Standalone window receives session-only bootstrap (content dropped due to >2MB) and loads latest
    // from Host after skipping unread locate; guard must still block cross-gap source.mark-read.
    const compactMsg80 = makeMessage(80)
    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [oversizedSource], hasMore: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: oversizedSource, items: [], hasMore: false })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(oversizedSource, [compactMsg80, latestMsg100], { hasMore: true, olderCursor: 'older:80' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, oversizedSource))
    })

    let standaloneRenderer: ReactTestRenderer | undefined
    const standaloneBody = createBodyMock(() => standaloneRenderer)
    try {
      await act(async () => {
        standaloneRenderer = create(
          <ArkmeSurface productChrome={false} ownsQrLogin={false} conversationBootstrap={bootstrap} />,
          {
            createNodeMock: element => element.props.className === 'arkme-conversation-body' ? standaloneBody : null,
          },
        )
        await vi.advanceTimersByTimeAsync(300)
      })
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': compactMsg80.itemUid })).toHaveLength(1)
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg100.itemUid })).toHaveLength(1)
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    } finally {
      if (standaloneRenderer) {
        await act(async () => { standaloneRenderer!.unmount() })
      }
    }
  })

  it('recovers to guarded latest without stalling on skeleton when readable syncReset and anchor deletion interleave with in-flight Phase 2 around', async () => {
    vi.useFakeTimers()
    const resetSource: ArkmeSourceItem = {
      sourceRef: 'source-around-sync-reset',
      sourceKey: 'chat:around-sync-reset',
      kind: 'group_chat',
      displayName: '同步重置回退群',
      activeAtMillis: 60_000,
      unreadCount: 40,
      readSequence: 10,
      latestSequence: 50,
    }
    arkmeChatDirectory.publish([resetSource])
    arkmeUi.selectSource(resetSource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    const latestMsg50 = makeMessage(50)
    let aroundStarted = false

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: resetSource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        aroundStarted = true
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(resetSource, [latestMsg50], { hasMore: true, olderCursor: 'older:50' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 })
      }
      return Promise.resolve(defaultOperationResponse(operation, resetSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(aroundStarted).toBe(true)

    // Interleave a readable syncReset + anchor deletion while Phase 2 `around` is still in flight.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: resetSource.sourceKey!,
        reset: 'accessible',
        changes: [{
          itemKey: firstUnreadItem.timelineItemKey!,
          revision: 1,
          version: 2,
        }],
      }])
      await vi.advanceTimersByTimeAsync(400)
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg50.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('bridges two consecutive local body commits onto a tokened auxiliary-gap window without dropping windowTokens or issuing cursorless initial', async () => {
    vi.useFakeTimers()
    const bridgeSource: ArkmeSourceItem = {
      sourceRef: 'source-consecutive-local-bridge',
      sourceKey: 'chat:consecutive-local-bridge',
      kind: 'group_chat',
      displayName: '连续本地桥接群',
      activeAtMillis: 70_000,
      unreadCount: 0,
      readSequence: 10,
      latestSequence: 10,
    }
    arkmeChatDirectory.publish([bridgeSource])
    arkmeUi.selectSource(bridgeSource)

    const msg10 = makeMessage(10)
    const msg11 = makeMessage(11)
    const msg12 = makeMessage(12)
    let localItems: ArkmeTimelineItem[] = [msg10]
    const networkModes: Array<string> = []

    mocks.localTimeline.mockImplementation(() => Promise.resolve(makeUnifiedPage(bridgeSource, localItems, {
      windowTokens: [],
      gapSources: ['moments'],
      cache: { origin: 'local', persistence: 'durable', stale: true },
    })))

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'source.timeline') {
        const mode = params?.cursor?.unified?.mode ?? 'initial'
        networkModes.push(mode)
        if (mode === 'refresh') {
          return Promise.resolve(makeUnifiedPage(bridgeSource, [msg10, msg11, msg12], {
            windowTokens: ['tok-server'],
            gapSources: ['moments'],
          }))
        }
        return Promise.resolve(makeUnifiedPage(bridgeSource, [msg10], {
          windowTokens: ['tok-server'],
          gapSources: ['moments'],
        }))
      }
      return Promise.resolve(defaultOperationResponse(operation, bridgeSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(networkModes).toEqual(['initial'])
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg10.itemUid })).toHaveLength(1)

    // Commit #1: local SQLite body seq=11 arrives on tokened auxiliary-gap window.
    localItems = [msg10, msg11]
    await act(async () => {
      arkmeChatTimelineDelta.localCacheUpdated([bridgeSource.sourceKey!])
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg11.itemUid })).toHaveLength(1)

    // Commit #2: next contiguous local SQLite body seq=12 arrives before scheduled refresh fires.
    localItems = [msg10, msg11, msg12]
    await act(async () => {
      arkmeChatTimelineDelta.localCacheUpdated([bridgeSource.sourceKey!])
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': msg12.itemUid })).toHaveLength(1)
    // Scheduled refresh must stay on token `refresh` and never regress to a second cursorless `initial`.
    expect(networkModes.filter(mode => mode === 'initial')).toHaveLength(1)
    expect(networkModes).toContain('refresh')
  })

  it('carries unread fallback guard in standalone bootstrap even before any timeline content is cached and skips standalone unread locate without cross-gap mark-read', async () => {
    vi.useFakeTimers()
    const guardOnlySource: ArkmeSourceItem = {
      sourceRef: 'source-guard-no-content',
      sourceKey: 'chat:guard-no-content',
      kind: 'group_chat',
      displayName: '无正文快照守卫群',
      activeAtMillis: 120_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    arkmeChatDirectory.publish([guardOnlySource])
    arkmeUi.selectSource(guardOnlySource, false, { seekUnread: true })

    const firstUnreadItem = makeMessage(11)
    const latestMsg80 = makeMessage(80)
    const latestMsg100 = makeMessage(100)
    let resolveLatest: ((page: ArkmeTimelinePage) => void) | undefined

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [guardOnlySource], hasMore: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: guardOnlySource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        // Keep latest page pending in main window so timeline cache is still empty when bootstrap is captured.
        return new Promise(resolve => { resolveLatest = resolve })
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, guardOnlySource))
    })

    const mainBody = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? mainBody : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })

    // Readable syncReset clears timeline cache and arms guard while latest page is still pending.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: guardOnlySource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(resolveLatest).toBeDefined()

    const auth = arkmeAuthStore.getSnapshot().auth!
    const accountKey = `${auth.environment}:${auth.userId}`
    const bootstrap = readConversationWindowBootstrap(accountKey, guardOnlySource.sourceKey!, guardOnlySource)
    expect(bootstrap?.content).toBeUndefined()
    expect(bootstrap?.unreadFallbackGuard).toEqual({ through: 10 })

    // Open standalone window offline so it skips its own Phase 1 unread locate and loads cached tail directly;
    // the bootstrap guard alone must prevent cross-gap source.mark-read.
    const originalOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    let firstUnreadCallsInStandalone = 0
    mocks.localTimeline.mockImplementation(() => Promise.resolve(makeUnifiedPage(guardOnlySource, [latestMsg80, latestMsg100], {
      hasMore: true,
      olderCursor: 'older:80',
      windowTokens: ['tok-host'],
    })))
    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [guardOnlySource], hasMore: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        firstUnreadCallsInStandalone += 1
        return Promise.resolve({ source: guardOnlySource, items: [firstUnreadItem], hasMore: false })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(guardOnlySource, [latestMsg80, latestMsg100], {
          hasMore: true,
          olderCursor: 'older:80',
          windowTokens: ['tok-host'],
        }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, guardOnlySource))
    })

    let standaloneRenderer: ReactTestRenderer | undefined
    const standaloneBody = createBodyMock(() => standaloneRenderer)
    try {
      await act(async () => {
        standaloneRenderer = create(
          <ArkmeSurface productChrome={false} ownsQrLogin={false} conversationBootstrap={bootstrap} />,
          {
            createNodeMock: element => element.props.className === 'arkme-conversation-body' ? standaloneBody : null,
          },
        )
        await vi.advanceTimersByTimeAsync(300)
      })
      expect(firstUnreadCallsInStandalone).toBe(0)
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg100.itemUid })).toHaveLength(1)
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    } finally {
      if (originalOnLine) Object.defineProperty(navigator, 'onLine', originalOnLine)
      else Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      if (standaloneRenderer) {
        await act(async () => { standaloneRenderer!.unmount() })
      }
    }
  })

  it('recovers cleanly to guarded latest via return-to-latest when readable syncReset interrupts history-viewport Phase 2 and cold-start Phase 1', async () => {
    vi.useFakeTimers()
    // Part A: History viewport + bottom unread button -> Phase 2 around in-flight -> readable syncReset.
    const histResetSource: ArkmeSourceItem = {
      sourceRef: 'source-hist-phase2-reset',
      sourceKey: 'chat:hist-phase2-reset',
      kind: 'group_chat',
      displayName: '历史视口重置群',
      activeAtMillis: 130_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    arkmeChatDirectory.publish([histResetSource])
    const histMsg5 = makeMessage(5)
    const firstUnread11 = makeMessage(11)
    const latestMsg100 = makeMessage(100)
    arkmeUi.showConversationTarget(histResetSource, histMsg5.itemUid, histMsg5.sendAtMillis, histMsg5.recordOwnerUserId)

    let aroundCalls = 0
    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [histResetSource], hasMore: false })
      }
      if (operation === 'source.timeline-around') {
        aroundCalls += 1
        if (aroundCalls === 1) {
          const page = makeUnifiedPage(histResetSource, [histMsg5], { hasMore: true, olderCursor: 'older:5' })
          return Promise.resolve({
            ...page,
            unified: { ...page.unified!, newerHasMore: true, newerCursor: 'newer:5' },
            anchorItemUid: histMsg5.itemUid,
            anchorIndex: 0,
            anchorSequence: 5,
            olderHasMore: true,
            newerHasMore: true,
            newerCursor: { unified: { mode: 'newer', cursor: 'newer:5' } },
          })
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.resolve({ source: histResetSource, items: [firstUnread11], hasMore: false })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(histResetSource, [latestMsg100], { hasMore: true, olderCursor: 'older:100' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, histResetSource))
    })

    const bodyA = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? bodyA : null,
      })
      await vi.advanceTimersByTimeAsync(100)
    })
    // Settle the initial history target (createBodyMock only stubs read-sequence selectors)
    // and save a non-bottom history viewport before clicking bottom unread button.
    const settledTarget = arkmeUi.getSnapshot().conversationTarget
    if (settledTarget) {
      await act(async () => { arkmeUi.consumeConversationTarget(settledTarget.revision) })
    }
    bodyA.scrollTop = 100
    bodyA.scrollHeight = 1400
    const bottomBtn = renderer!.root.find(node => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].includes('向下浏览未读消息'))
    await act(async () => {
      bottomBtn.props.onClick()
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(aroundCalls).toBe(2)

    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: histResetSource.sourceKey!,
        reset: 'accessible',
        changes: [{ itemKey: firstUnread11.timelineItemKey!, revision: 1, version: 2 }],
      }])
      await vi.advanceTimersByTimeAsync(400)
    })
    // Must not re-issue a 3rd historical around for msg5; must load guarded latest and exit skeleton.
    expect(aroundCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg100.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)

    await act(async () => { renderer!.unmount() })
    renderer = undefined

    // Part B: Cold start Phase 1 (`firstUnread`) in-flight -> readable syncReset.
    const coldResetSource: ArkmeSourceItem = {
      sourceRef: 'source-cold-phase1-reset',
      sourceKey: 'chat:cold-phase1-reset',
      kind: 'group_chat',
      displayName: '冷启动Phase1重置群',
      activeAtMillis: 140_000,
      unreadCount: 30,
      readSequence: 20,
      latestSequence: 50,
    }
    const latestMsg50 = makeMessage(50)
    let phase1Started = false
    arkmeChatDirectory.publish([coldResetSource])
    arkmeUi.selectSource(coldResetSource)
    mocks.callArkme.mockClear()
    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [coldResetSource], hasMore: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        phase1Started = true
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(coldResetSource, [latestMsg50], { hasMore: true, olderCursor: 'older:50' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 50 })
      }
      return Promise.resolve(defaultOperationResponse(operation, coldResetSource))
    })

    const bodyB = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? bodyB : null,
      })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(phase1Started).toBe(true)

    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: coldResetSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg50.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('preserves an already-active unread fallback guard in cache and standalone bootstrap across a readable syncReset with no locate in flight', async () => {
    vi.useFakeTimers()
    const settledSource: ArkmeSourceItem = {
      sourceRef: 'source-settled-guard-reset',
      sourceKey: 'chat:settled-guard-reset',
      kind: 'group_chat',
      displayName: '已生效守卫重置群',
      activeAtMillis: 150_000,
      unreadCount: 90,
      readSequence: 10,
      latestSequence: 100,
    }
    arkmeChatDirectory.publish([settledSource])
    arkmeUi.selectSource(settledSource, false, { seekUnread: true })

    const latestMsg80 = makeMessage(80)
    const latestMsg100 = makeMessage(100)
    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [settledSource], hasMore: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        return Promise.reject(new ArkmeClientError({ code: 'upstream-503', message: 'busy', retryable: true }))
      }
      if (operation === 'source.timeline') {
        return Promise.resolve(makeUnifiedPage(settledSource, [latestMsg80, latestMsg100], { hasMore: true, olderCursor: 'older:80' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 100 })
      }
      return Promise.resolve(defaultOperationResponse(operation, settledSource))
    })

    const mainBody = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? mainBody : null,
      })
      await vi.advanceTimersByTimeAsync(200)
    })
    // Main window now has settled fallback [80, 100] + active guard { through: 10 }, with NO locate in flight.
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)

    // Readable syncReset arrives while no Phase 1/2 locate or unreadSelection is in flight.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: settledSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      await vi.advanceTimersByTimeAsync(200)
    })

    const auth = arkmeAuthStore.getSnapshot().auth!
    const accountKey = `${auth.environment}:${auth.userId}`
    const bootstrap = readConversationWindowBootstrap(accountKey, settledSource.sourceKey!, settledSource)
    expect(bootstrap?.unreadFallbackGuard).toEqual({ through: 10 })

    // Offline standalone window receives the bootstrap and loads latest tail without running firstUnread;
    // the preserved guard must still block cross-gap source.mark-read.
    const originalOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    mocks.localTimeline.mockImplementation(() => Promise.resolve(makeUnifiedPage(settledSource, [latestMsg80, latestMsg100], {
      hasMore: true,
      olderCursor: 'older:80',
      windowTokens: ['tok-host'],
    })))
    let standaloneRenderer: ReactTestRenderer | undefined
    const standaloneBody = createBodyMock(() => standaloneRenderer)
    try {
      await act(async () => {
        standaloneRenderer = create(
          <ArkmeSurface productChrome={false} ownsQrLogin={false} conversationBootstrap={bootstrap} />,
          {
            createNodeMock: element => element.props.className === 'arkme-conversation-body' ? standaloneBody : null,
          },
        )
        await vi.advanceTimersByTimeAsync(300)
      })
      expect(standaloneRenderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg80.itemUid })).toHaveLength(1)
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    } finally {
      if (originalOnLine) Object.defineProperty(navigator, 'onLine', originalOnLine)
      else Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      if (standaloneRenderer) {
        await act(async () => { standaloneRenderer!.unmount() })
      }
    }
  })

  it('takes over cold-start unread entry with guard and single return-to-latest across consecutive readable syncResets with real historical viewport DTO', async () => {
    vi.useFakeTimers()
    const hydrateSource: ArkmeSourceItem = {
      sourceRef: 'source-hydrate-reset',
      sourceKey: 'chat:hydrate-reset',
      kind: 'group_chat',
      displayName: '视口水合重置群',
      activeAtMillis: 160_000,
      unreadCount: 80,
      readSequence: 10,
      latestSequence: 90,
    }
    const oldHistoryMsg5 = makeMessage(5)
    const latestMsg90 = makeMessage(90)
    let firstUnreadCalls = 0
    let aroundCalls = 0
    let latestCalls = 0
    let resolveViewportRead: ((value: unknown) => void) | undefined
    let resolveSecondLatest: ((value: unknown) => void) | undefined

    arkmeChatDirectory.publish([hydrateSource])
    arkmeUi.selectSource(hydrateSource)

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [hydrateSource], hasMore: false })
      }
      if (operation === 'conversation.viewport.read') {
        return new Promise(resolve => { resolveViewportRead = resolve })
      }
      if (operation === 'source.timeline-around' || params?.cursor?.unified?.mode === 'around') {
        aroundCalls += 1
        return Promise.resolve(makeUnifiedPage(hydrateSource, [oldHistoryMsg5], { hasMore: true, olderCursor: 'older:5' }))
      }
      if (operation === 'source.timeline' && params?.cursor?.firstUnread) {
        firstUnreadCalls += 1
        return Promise.resolve({ source: hydrateSource, items: [], hasMore: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false }))
      }
      if (operation === 'source.timeline') {
        latestCalls += 1
        const callIndex = latestCalls
        return new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
          if (callIndex === 2) {
            resolveSecondLatest = resolve
          }
        })
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 90 })
      }
      return Promise.resolve(defaultOperationResponse(operation, hydrateSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      // Advance 20ms (inside the 120ms viewportPersistence.hydrate window, BEFORE Phase 1 starts).
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(firstUnreadCalls).toBe(0)

    // 1st readable syncReset arrives while viewportPersistence.hydrate is still pending;
    // then hydrate resolves with a REAL historical viewport tuple (stickToBottom: false + messageAnchor).
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: hydrateSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      resolveViewportRead?.([[hydrateSource.sourceKey!, {
        scrollTop: 240,
        stickToBottom: false,
        anchorId: `message:${oldHistoryMsg5.itemUid}`,
        messageAnchor: {
          itemUid: oldHistoryMsg5.itemUid,
          recordOwnerUserId: oldHistoryMsg5.recordOwnerUserId,
        },
      }]])
      await vi.advanceTimersByTimeAsync(40)
    })
    expect(latestCalls).toBe(1)
    expect(aroundCalls).toBe(0)

    // 2nd readable syncReset arrives BEFORE the 1st return-to-latest request commits (R9-001):
    // must hand off return-to-latest to the new generation instead of falling back to around(oldHistoryMsg5).
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: hydrateSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      await vi.advanceTimersByTimeAsync(40)
    })
    expect(latestCalls).toBe(2)
    expect(aroundCalls).toBe(0)

    await act(async () => {
      resolveSecondLatest?.(makeUnifiedPage(hydrateSource, [latestMsg90], { hasMore: true, olderCursor: 'older:90' }))
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(firstUnreadCalls).toBe(0)
    expect(aroundCalls).toBe(0)
    expect(latestCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg90.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('preserves a newer explicit conversation target (without recordOwnerUserId) when readable syncReset arrives during viewport hydration', async () => {
    vi.useFakeTimers()
    const explicitSource: ArkmeSourceItem = {
      sourceRef: 'source-hydrate-explicit-target',
      sourceKey: 'chat:hydrate-explicit-target',
      kind: 'group_chat',
      displayName: '显式定位优先群',
      activeAtMillis: 170_000,
      unreadCount: 50,
      readSequence: 10,
      latestSequence: 60,
    }
    const targetMsg55 = makeMessage(55)
    const latestMsg60 = makeMessage(60)
    let resolveViewportRead: ((value: unknown) => void) | undefined
    let resolveTimeline: ((value: unknown) => void) | undefined

    arkmeChatDirectory.publish([explicitSource])
    arkmeUi.selectSource(explicitSource)

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [explicitSource], hasMore: false })
      }
      if (operation === 'conversation.viewport.read') {
        return new Promise(resolve => { resolveViewportRead = resolve })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false }))
      }
      if (operation === 'source.timeline') {
        return new Promise(resolve => { resolveTimeline = resolve })
      }
      return Promise.resolve(defaultOperationResponse(operation, explicitSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(20)
    })

    // User initiates an explicit message locate WITHOUT recordOwnerUserId (e.g. from Explore)
    // for the same conversation while viewport hydration is still in flight (R9-002).
    await act(async () => {
      arkmeUi.showConversationTarget(explicitSource, targetMsg55.itemUid, targetMsg55.sendAtMillis)
    })
    const targetRevision = arkmeUi.getSnapshot().conversationTarget?.revision
    expect(targetRevision).toBeDefined()

    // Readable syncReset arrives right after in a separate commit: must NOT wipe the explicit target!
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: explicitSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      resolveViewportRead?.([])
      await vi.advanceTimersByTimeAsync(40)
    })

    expect(arkmeUi.getSnapshot().conversationTarget?.revision).toBe(targetRevision)
    expect(arkmeUi.getSnapshot().conversationTarget?.itemUid).toBe(targetMsg55.itemUid)

    // Once the timeline page resolves containing the target message, the target locates cleanly.
    await act(async () => {
      resolveTimeline?.(makeUnifiedPage(explicitSource, [targetMsg55, latestMsg60], { hasMore: true, olderCursor: 'older:55' }))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': targetMsg55.itemUid })).toHaveLength(1)
  })

  it('preserves a newer explicit conversation target WITH recordOwnerUserId when readable syncReset arrives during viewport hydration', async () => {
    vi.useFakeTimers()
    const explicitOwnerSource: ArkmeSourceItem = {
      sourceRef: 'source-hydrate-explicit-owner',
      sourceKey: 'chat:hydrate-explicit-owner',
      kind: 'group_chat',
      displayName: '带所有者显式定位优先群',
      activeAtMillis: 175_000,
      unreadCount: 50,
      readSequence: 10,
      latestSequence: 60,
    }
    const targetMsg25 = makeMessage(25)
    let resolveViewportRead: ((value: unknown) => void) | undefined
    let aroundCalls = 0
    let latestCalls = 0

    arkmeChatDirectory.publish([explicitOwnerSource])
    arkmeUi.selectSource(explicitOwnerSource)

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [explicitOwnerSource], hasMore: false })
      }
      if (operation === 'conversation.viewport.read') {
        return new Promise(resolve => { resolveViewportRead = resolve })
      }
      if (operation === 'source.timeline-around') {
        aroundCalls += 1
        const page = makeUnifiedPage(explicitOwnerSource, [targetMsg25], { hasMore: true, olderCursor: 'older:25' })
        return Promise.resolve({
          ...page,
          anchorItemUid: targetMsg25.itemUid,
          anchorIndex: 0,
          anchorSequence: 25,
          olderHasMore: true,
          newerHasMore: true,
          newerCursor: { unified: { mode: 'newer', cursor: 'newer:25' } },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false }))
      }
      if (operation === 'source.timeline') {
        latestCalls += 1
        return Promise.resolve(makeUnifiedPage(explicitOwnerSource, [makeMessage(60)], { hasMore: true, olderCursor: 'older:60' }))
      }
      return Promise.resolve(defaultOperationResponse(operation, explicitOwnerSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(20)
    })

    // User initiates an explicit message locate WITH recordOwnerUserId + readable syncReset in the same turn.
    await act(async () => {
      arkmeUi.showConversationTarget(explicitOwnerSource, targetMsg25.itemUid, targetMsg25.sendAtMillis, targetMsg25.recordOwnerUserId)
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: explicitOwnerSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      resolveViewportRead?.([])
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(aroundCalls).toBe(1)
    expect(latestCalls).toBe(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': targetMsg25.itemUid })).toHaveLength(1)
  })

  it('retains syncReset return-to-latest handoff across retryable chat-timeline-stale backoff and a second readable syncReset without issuing historical around', async () => {
    vi.useFakeTimers()
    const staleResetSource: ArkmeSourceItem = {
      sourceRef: 'source-stale-backoff-reset',
      sourceKey: 'chat:stale-backoff-reset',
      kind: 'group_chat',
      displayName: '冲突退避重置群',
      activeAtMillis: 180_000,
      unreadCount: 80,
      readSequence: 10,
      latestSequence: 90,
    }
    const oldHistoryMsg5 = makeMessage(5)
    const latestMsg90 = makeMessage(90)
    let aroundCalls = 0
    let latestCalls = 0
    let resolveViewportRead: ((value: unknown) => void) | undefined

    arkmeChatDirectory.publish([staleResetSource])
    arkmeUi.selectSource(staleResetSource)

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [staleResetSource], hasMore: false })
      }
      if (operation === 'conversation.viewport.read') {
        return new Promise(resolve => { resolveViewportRead = resolve })
      }
      if (operation === 'source.timeline-around' || params?.cursor?.unified?.mode === 'around') {
        aroundCalls += 1
        return Promise.resolve(makeUnifiedPage(staleResetSource, [oldHistoryMsg5], { hasMore: true, olderCursor: 'older:5' }))
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false }))
      }
      if (operation === 'source.timeline') {
        latestCalls += 1
        if (latestCalls === 1) {
          return Promise.reject(new ArkmeClientError({
            code: 'chat-timeline-stale',
            message: 'stale',
            retryable: true,
            recovery: { owner: 'host' },
          } as never))
        }
        return Promise.resolve(makeUnifiedPage(staleResetSource, [latestMsg90], { hasMore: true, olderCursor: 'older:90' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 90 })
      }
      return Promise.resolve(defaultOperationResponse(operation, staleResetSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(20)
    })

    // 1st readable syncReset triggers return-to-latest, which fails with retryable chat-timeline-stale
    // and queues backoff retry while real historical viewport DTO arrives.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: staleResetSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      resolveViewportRead?.([[staleResetSource.sourceKey!, {
        scrollTop: 320,
        stickToBottom: false,
        anchorId: `message:${oldHistoryMsg5.itemUid}`,
        messageAnchor: {
          itemUid: oldHistoryMsg5.itemUid,
          recordOwnerUserId: oldHistoryMsg5.recordOwnerUserId,
        },
      }]])
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(latestCalls).toBe(1)
    expect(aroundCalls).toBe(0)

    // 2nd readable syncReset arrives DURING the stale retry backoff window before the retry fires (R10-001).
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: staleResetSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      await vi.advanceTimersByTimeAsync(1_500)
    })

    expect(aroundCalls).toBe(0)
    expect(latestCalls).toBeGreaterThanOrEqual(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg90.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })

  it('re-issues an in-flight explicit around target after readable syncReset, locates the row, consumes the target, and exits loading', async () => {
    vi.useFakeTimers()
    const inFlightExplicitSource: ArkmeSourceItem = {
      sourceRef: 'source-inflight-explicit-reset',
      sourceKey: 'chat:inflight-explicit-reset',
      kind: 'group_chat',
      displayName: '在途显式定位重置群',
      activeAtMillis: 185_000,
      unreadCount: 50,
      readSequence: 10,
      latestSequence: 60,
    }
    const targetMsg25 = makeMessage(25)
    let resolveViewportRead: ((value: unknown) => void) | undefined
    let aroundCalls = 0
    let firstAroundAborted = false
    let resolveSecondAround: ((value: unknown) => void) | undefined

    arkmeChatDirectory.publish([inFlightExplicitSource])
    arkmeUi.selectSource(inFlightExplicitSource)

    mocks.callArkme.mockImplementation((operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [inFlightExplicitSource], hasMore: false })
      }
      if (operation === 'conversation.viewport.read') {
        return new Promise(resolve => { resolveViewportRead = resolve })
      }
      if (operation === 'source.timeline-around') {
        aroundCalls += 1
        const callIndex = aroundCalls
        return new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () => {
            if (callIndex === 1) firstAroundAborted = true
            reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
          if (callIndex === 2) {
            resolveSecondAround = resolve
          }
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false }))
      }
      return Promise.resolve(defaultOperationResponse(operation, inFlightExplicitSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(20)
    })

    // Step 1: explicit target WITH recordOwnerUserId starts `source.timeline-around` #1 (remains in flight).
    await act(async () => {
      arkmeUi.showConversationTarget(inFlightExplicitSource, targetMsg25.itemUid, targetMsg25.sendAtMillis, targetMsg25.recordOwnerUserId)
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(aroundCalls).toBe(1)
    expect(firstAroundAborted).toBe(false)

    // Step 2: readable syncReset arrives in a LATER commit while around #1 is in flight (R10-002).
    // Must abort #1 and re-issue #2 in the new generation instead of hanging with aroundRequested=true.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: inFlightExplicitSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      resolveViewportRead?.([])
      await vi.advanceTimersByTimeAsync(40)
    })
    expect(firstAroundAborted).toBe(true)
    expect(aroundCalls).toBe(2)

    // Step 3: resolve around #2 -> target row renders, target is consumed, loading exits cleanly.
    const page2 = makeUnifiedPage(inFlightExplicitSource, [targetMsg25], { hasMore: true, olderCursor: 'older:25' })
    await act(async () => {
      resolveSecondAround?.({
        ...page2,
        anchorItemUid: targetMsg25.itemUid,
        anchorIndex: 0,
        anchorSequence: 25,
        olderHasMore: true,
        newerHasMore: true,
        newerCursor: { unified: { mode: 'newer', cursor: 'newer:25' } },
      })
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': targetMsg25.itemUid })).toHaveLength(1)
    expect(body.scrollTo).toHaveBeenCalled()
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
  })

  it('promotes same-generation realtime invalidation refresh during stale backoff into return-to-latest without issuing historical around (R11-001)', async () => {
    vi.useFakeTimers()
    const preemptSource: ArkmeSourceItem = {
      sourceRef: 'source-stale-preempt-refresh',
      sourceKey: 'chat:stale-preempt-refresh',
      kind: 'group_chat',
      displayName: '实时失效合并接管群',
      activeAtMillis: 190_000,
      unreadCount: 80,
      readSequence: 10,
      latestSequence: 90,
    }
    const oldHistoryMsg5 = makeMessage(5)
    const latestMsg90 = makeMessage(90)
    let aroundCalls = 0
    let latestCalls = 0
    let resolveViewportRead: ((value: unknown) => void) | undefined

    arkmeChatDirectory.publish([preemptSource])
    arkmeUi.selectSource(preemptSource)

    mocks.callArkme.mockImplementation((operation: string, params?: any) => {
      if (operation === 'sources.list') {
        return Promise.resolve({ directory: 'root', items: [preemptSource], hasMore: false })
      }
      if (operation === 'conversation.viewport.read') {
        return new Promise(resolve => { resolveViewportRead = resolve })
      }
      if (operation === 'source.timeline-around' || params?.cursor?.unified?.mode === 'around') {
        aroundCalls += 1
        return Promise.resolve(makeUnifiedPage(preemptSource, [oldHistoryMsg5], { hasMore: true, olderCursor: 'older:5' }))
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.cacheOnly) {
        return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false }))
      }
      if (operation === 'source.timeline') {
        latestCalls += 1
        if (latestCalls === 1) {
          return Promise.reject(new ArkmeClientError({
            code: 'chat-timeline-stale',
            message: 'stale',
            retryable: true,
            recovery: { owner: 'host' },
          } as never))
        }
        return Promise.resolve(makeUnifiedPage(preemptSource, [latestMsg90], { hasMore: true, olderCursor: 'older:90' }))
      }
      if (operation === 'source.mark-read') {
        return Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0, latestSequence: 90 })
      }
      return Promise.resolve(defaultOperationResponse(operation, preemptSource))
    })

    const body = createBodyMock(() => renderer)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await vi.advanceTimersByTimeAsync(20)
    })

    // 1st readable syncReset triggers return-to-latest, hits retryable chat-timeline-stale,
    // and enters backoff while real historical viewport DTO arrives.
    await act(async () => {
      arkmeChatTimelineDelta.applySyncProjections([{
        sourceKey: preemptSource.sourceKey!,
        reset: 'accessible',
        changes: [],
      }])
      resolveViewportRead?.([[preemptSource.sourceKey!, {
        scrollTop: 320,
        stickToBottom: false,
        anchorId: `message:${oldHistoryMsg5.itemUid}`,
        messageAnchor: {
          itemUid: oldHistoryMsg5.itemUid,
          recordOwnerUserId: oldHistoryMsg5.recordOwnerUserId,
        },
      }]])
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(latestCalls).toBe(1)
    expect(aroundCalls).toBe(0)

    // A same-generation realtime invalidation (message edit/restore, NO 2nd syncReset) arrives
    // during the stale retry backoff window and triggers the timelineChangeRevision refresh effect.
    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([preemptSource.sourceKey!])
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(aroundCalls).toBe(0)
    expect(latestCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestMsg90.itemUid })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载会话内容')
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
  })
})
