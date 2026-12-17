import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineEvent } from '../../src/unified-chat-timeline.js'
import type { ArkmeSourceItem, ArkmeTimelineCursor, ArkmeTimelineItem, ArkmeTimelinePage } from '../../src/types.js'

vi.mock('../../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return { ...actual, useEditor: () => null }
})

const state = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }))
vi.mock('../../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/api.js')>()
  const { memberPageFixture } = await import('../helpers/member-page-fixture.js')
  return {
    ...actual,
    callArkme: memberPageFixture(state.callArkme),
  }
})

import { ArkmeClientError } from '../../src/client/api.js'
import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import {
  arkmeChatDirectory,
  arkmeChatTimelineDelta,
  arkmeInterwovenInvalidation,
} from '../../src/client/chat-directory-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import { useChatPreviewTimeline } from '../../src/client/use-chat-preview-timeline.js'

function clientError(code: string, message: string, retryable = false): ArkmeClientError {
  return new ArkmeClientError({ ok: false, code, message, retryable })
}

function renderedText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(renderedText).join(' ')
  if (typeof node === 'object' && 'children' in node) return renderedText((node as { children?: unknown }).children)
  return ''
}

function makeMessage(sequence: number, text = `msg-${sequence}`): ArkmeUnifiedTimelineEvent {
  const item: ArkmeTimelineItem = {
    itemUid: `rec-${sequence}`,
    relationUid: `rel-${sequence}`,
    timelineEventId: `ev-msg-${sequence}`,
    timelineItemKey: `rel-${sequence}`,
    recordOwnerUserId: 7,
    title: '',
    textContent: text,
    sendAtMillis: 1_700_000_000_000 + sequence * 1000,
    senderName: '测试用户',
    isMe: false,
    status: 1,
    sequence,
  }
  return {
    eventId: `ev-msg-${sequence}`,
    kind: 'message',
    source: 'messages',
    occurredAtMillis: item.sendAtMillis,
    orderTie: String(sequence).padStart(12, '0'),
    contentStatus: 'available',
    item,
  }
}

function makeWorldCard(id: string, sequence: number, authorName = '测试作者'): ArkmeUnifiedTimelineEvent {
  return {
    eventId: id,
    kind: 'world-public',
    source: 'world_public',
    occurredAtMillis: 1_700_000_000_000 + sequence * 1000,
    orderTie: String(sequence).padStart(12, '0'),
    contentStatus: 'available',
    recordRef: `rec-${id}`,
    authorName,
  }
}

function makeLocalOnlySlice(source: ArkmeSourceItem, events: ArkmeUnifiedTimelineEvent[], olderCursor = 'local-older-1'): ArkmeTimelinePage {
  return {
    source,
    items: events.flatMap(event => event.kind === 'message' ? [event.item] : []),
    hasMore: true,
    nextCursor: { unified: { mode: 'older', cacheOnly: true, cursor: olderCursor } },
    cache: { origin: 'local', persistence: 'committed', stale: true },
    unified: {
      events,
      windowTokens: [],
      olderHasMore: true,
      olderCursor,
      newerHasMore: false,
      complete: false,
      sources: CHAT_TIMELINE_SOURCES.map(src => ({
        source: src,
        status: src === 'messages' || (src === 'world_public' && events.some(e => e.source === 'world_public')) ? 'ready' : 'not_applicable',
        itemCount: events.filter(e => e.source === src).length,
      })),
    },
  }
}

function createBodyMock(scrollTop = 300, scrollHeight = 1600, clientHeight = 400) {
  const view = Object.assign(new EventTarget(), {
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
    cancelAnimationFrame: clearTimeout,
    performance: { now: () => 0 },
  })
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    hasFocus: () => true,
    defaultView: view,
  })
  return {
    clientHeight,
    scrollHeight,
    scrollTop,
    ownerDocument: doc,
    style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
    getBoundingClientRect: () => ({ top: 100, bottom: 100 + clientHeight, height: clientHeight }),
    scrollTo: vi.fn(),
    querySelectorAll: () => [] as unknown[],
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
}

describe('Local-only slice window recovery R1-001/R1-003 end-to-end integration', () => {
  const group: ArkmeSourceItem = {
    sourceRef: 'source-group-local-recovery',
    sourceKey: 'chat:group-local-recovery',
    kind: 'group_chat',
    displayName: '测试大群',
    latestPreview: 'msg-10',
    activeAtMillis: 1_700_000_010_000,
    unreadCount: 0,
    latestSequence: 10,
    readSequence: 10,
  }

  let renderer: ReactTestRenderer | undefined
  let olderObservers: IntersectionObserverCallback[] = []

  beforeEach(() => {
    olderObservers = []
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      location: { protocol: 'http:', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
      cancelAnimationFrame: clearTimeout,
    }))
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin?.endsWith(' 0px 0px')) olderObservers.push(cb)
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    state.callArkme.mockReset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatTimelineDelta.activateAccount(undefined)
    arkmeChatTimelineDelta.activateAccount('test:42')
    arkmeInterwovenInvalidation.activateAccount(undefined)
    arkmeInterwovenInvalidation.activateAccount('test:42')
    arkmeChatDirectory.publish([group])
  })

  afterEach(async () => {
    if (renderer) {
      await act(async () => { renderer?.unmount() })
      renderer = undefined
    }
    arkmeUi.showLogin()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it.each(['revoked', 'accessible'] as const)('clears cached local slice on main session older cacheOnly miss when membership is %s (R1-001)', async outcome => {
    arkmeUi.selectSource(group)

    const localSlice = makeLocalOnlySlice(group, [makeMessage(1, '本地缓存旧消息1'), makeMessage(2, '本地缓存旧消息2')])
    const seenModes: Array<string | undefined> = []
    let servedInitialLocal = false

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) {
          servedInitialLocal = true
          return localSlice
        }
        if (u === undefined && servedInitialLocal) {
          throw clientError('arkme-network-error', 'offline', false)
        }
        seenModes.push(u?.mode)
        if (u?.mode === 'older' && u.cacheOnly === true) {
          throw clientError('chat-timeline-cache-miss', '没有已确认的本地时间线')
        }
        if (u?.mode === 'around') {
          throw clientError('arkme-code-2001', 'not found')
        }
        if (u?.mode === 'initial') {
          if (outcome === 'revoked') {
            throw clientError('arkme-code-2001', '无权限访问该会话')
          }
          return {
            source: group,
            items: [makeMessage(99, '不该被提交的最新页消息').item!],
            hasMore: false,
            unified: {
              events: [makeMessage(99, '不该被提交的最新页消息')],
              windowTokens: ['tok-initial-probe'],
              olderHasMore: false,
              newerHasMore: false,
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 1 : 0 })),
            },
          }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock(300, 1600, 400)
    body.querySelectorAll = () => [
      { dataset: { arkmeConversationRow: 'message:ev-msg-1' }, getBoundingClientRect: () => ({ top: 100, bottom: 160 }) },
    ]

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? { getBoundingClientRect: () => ({ top: 0, bottom: 1 }) }
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(renderedText(renderer!.toJSON())).toContain('本地缓存旧消息1')
    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    body.scrollTop = 300

    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(seenModes).toContain('older')
    expect(seenModes).toContain('around')
    expect(seenModes.at(-1)).toBe('initial')

    const text = renderedText(renderer!.toJSON())
    expect(text).not.toContain('不该被提交的最新页消息')
    if (outcome === 'revoked') {
      expect(text).not.toContain('本地缓存旧消息1')
    } else {
      expect(text).toContain('本地缓存旧消息1')
    }
  })

  it.each(['revoked', 'accessible'] as const)('handles preview timeline refresh on local-only around slice when membership is %s (R1-001)', async outcome => {
    const localAroundSlice = makeLocalOnlySlice(group, [makeMessage(1, '预览本地消息1')])
    const { readConversationTimelineWindow, invalidatesTimelineAccess } = await import('../../src/client/conversation-timeline-refresh.js')
    const previewRead = vi.fn(async (cursor?: ArkmeTimelineCursor) => {
      if (cursor?.unified?.mode === 'around') {
        throw clientError('arkme-code-2001', 'not found')
      }
      if (cursor?.unified?.mode === 'initial') {
        if (outcome === 'revoked') {
          throw clientError('arkme-code-2001', '无权限访问该会话')
        }
        return localAroundSlice
      }
      throw new Error('unexpected')
    })

    const caught = await readConversationTimelineWindow(
      { unified: localAroundSlice.unified, items: localAroundSlice.items, mode: 'around' },
      previewRead,
      new AbortController().signal,
    ).catch(e => e)

    expect(previewRead.mock.calls.map(([c]) => c?.unified?.mode)).toEqual(['around', 'initial'])
    if (outcome === 'revoked') {
      expect(invalidatesTimelineAccess(caught)).toBe(true)
    } else {
      expect(invalidatesTimelineAccess(caught)).toBe(false)
      expect((caught as Error).message).toContain('已保留当前阅读位置')
    }

    // Verify useChatPreviewTimeline clears preview page when initial refresh hits 2001.
    let latestPage: ArkmeTimelinePage | undefined
    const stablePort = {
      readLocal: async () => localAroundSlice,
      readPage: async () => {
        if (outcome === 'revoked') {
          throw clientError('arkme-code-2001', '无权限访问该会话')
        }
        throw new Error('已保留当前阅读位置，暂时无法恢复线上窗口')
      },
    }
    function PreviewHarness({ rev }: { rev: number }) {
      const value = useChatPreviewTimeline(group.sourceRef, rev, stablePort)
      latestPage = value.page
      return null
    }
    await act(async () => {
      renderer = create(<PreviewHarness rev={1} />)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    if (outcome === 'revoked') {
      expect(latestPage).toBeUndefined()
    } else {
      expect(latestPage?.items[0]?.textContent).toBe('预览本地消息1')
    }
  })

  it('preserves world_public card during local-slice older recovery on transient gap and commits neighbor offset once authoritative (R1-003)', async () => {
    arkmeUi.selectSource(group)
    const worldCard = makeWorldCard('world-pub-1', 1, '公开卡片作者')
    const msg2 = makeMessage(2, '相邻幸存消息2')
    const localSlice = makeLocalOnlySlice(group, [worldCard, msg2])
    let returnAuthoritative = false
    let servedInitialLocal = false

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) {
          servedInitialLocal = true
          return localSlice
        }
        if (u === undefined && servedInitialLocal) {
          throw clientError('arkme-network-error', 'offline', false)
        }
        if (u?.mode === 'older' && u.cacheOnly === true) {
          throw clientError('chat-timeline-cache-miss', '没有已确认的本地时间线')
        }
        if (u?.mode === 'around') {
          const rebuiltMsg = makeMessage(0, '更早历史消息0')
          const events = [rebuiltMsg, msg2]
          return {
            source: group,
            items: events.flatMap(e => e.kind === 'message' ? [e.item] : []),
            hasMore: false,
            unified: {
              events,
              windowTokens: ['tok-around-world-check'],
              olderHasMore: false,
              newerHasMore: true,
              newerCursor: 'newer-cur-1',
              complete: returnAuthoritative,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({
                source: src,
                status: src === 'messages' ? 'ready'
                  : src === 'world_public' ? (returnAuthoritative ? 'not_applicable' : 'gap')
                    : 'not_applicable',
                itemCount: src === 'messages' ? events.length : 0,
              })),
            },
          }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    let neighborTop = 172
    const body = createBodyMock(320, 1600, 400)
    body.querySelectorAll = () => [
      { dataset: { arkmeConversationRow: 'world-pub-1' }, getBoundingClientRect: () => ({ top: 100, bottom: 160 }) },
      { dataset: { arkmeConversationRow: 'message:ev-msg-2' }, getBoundingClientRect: () => ({ top: neighborTop, bottom: neighborTop + 60 }) },
    ]

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? { getBoundingClientRect: () => ({ top: 0, bottom: 1 }) }
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(renderedText(renderer!.toJSON())).toContain('公开卡片作者')
    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    body.scrollTop = 320

    // 1. world_public in gap -> MUST reject replacement and keep the world card on screen!
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    expect(renderedText(renderer!.toJSON())).toContain('公开卡片作者')
    expect(renderedText(renderer!.toJSON())).not.toContain('更早历史消息0')

    // 2. Once world_public returns not_applicable -> manual retry commits new window and preserves neighbor pixel offset!
    returnAuthoritative = true
    const retryButton = renderer!.root.findAllByType('button').find(btn => renderedText(btn.props.children).includes('重试加载更早消息'))
    expect(retryButton).toBeDefined()
    await act(async () => {
      retryButton!.props.onClick()
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    expect(renderedText(renderer!.toJSON())).toContain('更早历史消息0')
    expect(renderedText(renderer!.toJSON())).not.toContain('公开卡片作者')
  })
})
