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
import { betaCommunityWelcomeStore } from '../../src/client/beta-community-welcome.js'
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

function makeMessage(sequence: number, text = `msg-${sequence}`): Extract<ArkmeUnifiedTimelineEvent, { kind: 'message' }> {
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
  let newerObservers: IntersectionObserverCallback[] = []

  beforeEach(() => {
    olderObservers = []
    newerObservers = []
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
        else if (options?.rootMargin?.startsWith('0px 0px ')) newerObservers.push(cb)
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
    const seenModes: Array<{ mode?: string; accessProbe?: boolean; limit?: number }> = []
    let servedInitialLocal = false

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor; limit?: number }) => {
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
        seenModes.push({ mode: u?.mode, accessProbe: u?.accessProbe, limit: params?.limit })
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

    expect(seenModes.map(entry => entry.mode)).toContain('older')
    expect(seenModes.map(entry => entry.mode)).toContain('around')
    expect(seenModes.at(-1)).toEqual({ mode: 'initial', accessProbe: true, limit: 1 })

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

  it('probes access and clears cache when earlier around candidate fails restorability and later candidate returns 2001 (R2-001)', async () => {
    arkmeUi.selectSource(group)
    const localSlice = makeLocalOnlySlice(group, [makeMessage(1, '交错撤权消息1'), makeMessage(2, '交错撤权消息2')])
    const seenProbes: Array<{ mode?: string; accessProbe?: boolean; limit?: number }> = []
    let servedInitialLocal = false
    let aroundAttempt = 0

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor; limit?: number }) => {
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
          aroundAttempt += 1
          if (aroundAttempt === 1) {
            const miss = makeMessage(99, '不包含可见行的候选1')
            return {
              source: group,
              items: [miss.item],
              hasMore: false,
              unified: {
                events: [miss],
                windowTokens: ['tok-miss'],
                olderHasMore: false,
                newerHasMore: true,
                complete: true,
                sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 1 : 0 })),
              },
            }
          }
          throw clientError('arkme-code-2001', 'revoked mid-loop')
        }
        if (u?.mode === 'initial' && u.accessProbe === true) {
          seenProbes.push({ mode: u.mode, accessProbe: u.accessProbe, limit: params?.limit })
          throw clientError('arkme-code-2001', '无权限访问该会话')
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock(300, 1600, 400)
    body.querySelectorAll = () => [
      { dataset: { arkmeConversationRow: 'message:ev-msg-2' }, getBoundingClientRect: () => ({ top: 100, bottom: 160 }) },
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
    expect(renderedText(renderer!.toJSON())).toContain('交错撤权消息2')

    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(aroundAttempt).toBe(2)
    expect(seenProbes).toEqual([{ mode: 'initial', accessProbe: true, limit: 1 }])
    expect(renderedText(renderer!.toJSON())).not.toContain('交错撤权消息2')
  })

  it('tries the second around candidate on newer-refresh when scrolled to the local bottom of a tokenless around slice (R2-002)', async () => {
    const historyGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-newer-refresh-r2',
      sourceKey: 'chat:group-newer-refresh-r2',
      latestSequence: 20,
      readSequence: 20,
    }
    arkmeChatDirectory.publish([historyGroup])
    arkmeUi.selectSource(historyGroup)

    const msg1 = makeMessage(1, '历史切片消息1')
    const msg2 = makeMessage(2, '历史切片底部消息2')
    const msg3 = makeMessage(3, '向新翻页新消息3')
    const localAroundSlice: ArkmeTimelinePage = {
      ...makeLocalOnlySlice(historyGroup, [msg1, msg2]),
      unified: {
        ...makeLocalOnlySlice(historyGroup, [msg1, msg2]).unified!,
        newerHasMore: true,
      },
    }
    const aroundRequests: string[] = []
    let servedInitialLocal = false

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: historyGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'conversation.viewport.read') {
        return [
          [
            historyGroup.sourceKey,
            {
              scrollTop: 1200,
              stickToBottom: false,
              anchorId: 'message:ev-msg-2',
              anchorOffset: 300,
            },
          ],
        ]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) {
          servedInitialLocal = true
          return localAroundSlice
        }
        if (u?.mode === 'around') {
          if (!servedInitialLocal) throw new Error('unexpected early around')
          // Initial cold-entry background refresh fails transiently so the tokenless around slice remains mounted.
          if (aroundRequests.length === 0) {
            aroundRequests.push(`initial-refresh:${u.itemUid}`)
            throw clientError('arkme-network-error', 'offline', false)
          }
          aroundRequests.push(`newer-refresh:${u.itemUid}`)
          if (aroundRequests.length === 2) {
            // Candidate 1 succeeds with HTTP 200 but omits currently visible bottom rows.
            const disjoint = makeMessage(99, '不覆盖可见行的候选1')
            return {
              source: historyGroup,
              items: [disjoint.item],
              hasMore: false,
              unified: {
                events: [disjoint],
                windowTokens: ['tok-cand-1'],
                olderHasMore: true,
                olderCursor: 'older-1',
                newerHasMore: true,
                newerCursor: 'newer-1',
                complete: true,
                sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 1 : 0 })),
              },
            }
          }
          // Candidate 2 preserves visible bottom row msg2 and advances into msg3.
          return {
            source: historyGroup,
            items: [msg2.item, msg3.item],
            hasMore: false,
            unified: {
              events: [msg2, msg3],
              windowTokens: ['tok-cand-2'],
              olderHasMore: true,
              olderCursor: 'older-2',
              newerHasMore: false,
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 2 : 0 })),
            },
          }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    // Local container scrolled to bottom (`1600 - 1200 - 400 = 0 <= 80`), so auto-mode records stickToBottom=true.
    const body = createBodyMock(1200, 1600, 400)
    body.querySelectorAll = () => [
      { dataset: { arkmeConversationRow: 'message:ev-msg-2' }, getBoundingClientRect: () => ({ top: 420, bottom: 480 }) },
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
    expect(renderedText(renderer!.toJSON())).toContain('历史切片底部消息2')

    // Trigger scroll at the local bottom so saved viewport records stickToBottom=true and newer-refresh fires.
    const scrollContainer = renderer!.root.findByProps({ className: 'arkme-conversation-body' })
    await act(async () => {
      scrollContainer.props.onScroll?.({ currentTarget: body })
      newerObservers.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(aroundRequests.filter(entry => entry.startsWith('newer-refresh:'))).toHaveLength(2)
    expect(renderedText(renderer!.toJSON())).toContain('向新翻页新消息3')
    expect(renderedText(renderer!.toJSON())).not.toContain('不覆盖可见行的候选1')
  })

  it('rejects stale first candidate on welcome-card older recovery when commit mode degrades to around and commits fresh second candidate (R2-002)', async () => {
    const welcomeGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-welcome-r2',
      sourceKey: 'chat:group-welcome-r2',
      displayName: '欢迎卡片测试群',
      latestSequence: 2,
      readSequence: 2,
    }
    arkmeChatDirectory.publish([welcomeGroup])
    betaCommunityWelcomeStore.joined({ status: 'joined', source: welcomeGroup }, 'test:42', 'test:42')
    const welcomeRowId = `community-welcome:${betaCommunityWelcomeStore.getSnapshot()!.occurredAtMillis}`
    arkmeUi.selectSource(welcomeGroup)

    const msg1 = makeMessage(1, '首条消息1')
    const msg2 = makeMessage(2, '次条消息2')
    const localSlice = makeLocalOnlySlice(welcomeGroup, [msg1, msg2])
    let servedInitialLocal = false
    let aroundAttempts = 0

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: welcomeGroup, items: [], total: 0, activeCount: 0 }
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
          aroundAttempts += 1
          if (aroundAttempts === 1) {
            // Candidate 1 has complete=true & newerHasMore=false, BUT cache.stale=true -> commit mode degrades to 'around'!
            return {
              source: welcomeGroup,
              items: [msg1.item, msg2.item],
              hasMore: false,
              cache: { origin: 'network', persistence: 'committed', stale: true },
              unified: {
                events: [msg1, msg2],
                windowTokens: ['tok-stale-1'],
                olderHasMore: false,
                newerHasMore: false,
                complete: true,
                sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 2 : 0 })),
              },
            }
          }
          // Candidate 2 is fresh & reaches latestSequence=2 -> commit mode promotes to 'latest', preserving welcome card!
          const msg0 = makeMessage(0, '补齐更早消息0')
          return {
            source: welcomeGroup,
            items: [msg0.item, msg1.item, msg2.item],
            hasMore: false,
            cache: { origin: 'network', persistence: 'committed', stale: false },
            unified: {
              events: [msg0, msg1, msg2],
              windowTokens: ['tok-fresh-2'],
              olderHasMore: false,
              newerHasMore: false,
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 3 : 0 })),
            },
          }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    // Only community-welcome is visible inside the viewport; message rows sit off-screen below.
    const body = createBodyMock(0, 1600, 400)
    body.querySelectorAll = () => [
      { dataset: { arkmeConversationRow: welcomeRowId }, getBoundingClientRect: () => ({ top: 100, bottom: 480 }) },
      { dataset: { arkmeConversationRow: 'message:ev-msg-1' }, getBoundingClientRect: () => ({ top: 520, bottom: 580 }) },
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
    expect(renderedText(renderer!.toJSON())).toContain('首条消息1')

    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(aroundAttempts).toBe(2)
    expect(renderedText(renderer!.toJSON())).toContain('补齐更早消息0')
  })

  it('probes access and clears cache when candidate 1 is unrestorable, candidate 2 returns 2001, and candidate 3 times out (R3-001)', async () => {
    const timeoutGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-r3-timeout',
      sourceKey: 'chat:group-r3-timeout',
    }
    arkmeChatDirectory.publish([timeoutGroup])
    arkmeUi.selectSource(timeoutGroup)

    const localSlice = makeLocalOnlySlice(timeoutGroup, [
      makeMessage(1, '超时撤权消息1'),
      makeMessage(2, '超时撤权消息2'),
      makeMessage(3, '超时撤权消息3'),
    ])
    let servedInitialLocal = false
    let aroundAttempt = 0
    let probed = false

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: timeoutGroup, items: [], total: 0, activeCount: 0 }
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
          aroundAttempt += 1
          if (aroundAttempt === 1) {
            const miss = makeMessage(99, '不匹配候选1')
            return {
              source: timeoutGroup,
              items: [miss.item],
              hasMore: false,
              unified: {
                events: [miss],
                windowTokens: ['tok-miss-r3'],
                olderHasMore: false,
                newerHasMore: true,
                complete: true,
                sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 1 : 0 })),
              },
            }
          }
          if (aroundAttempt === 2) throw clientError('arkme-code-2001', 'revoked mid-loop')
          throw clientError('arkme-timeout', 'timeout on candidate 3', false)
        }
        if (u?.mode === 'initial' && u.accessProbe === true) {
          probed = true
          throw clientError('arkme-code-2001', '无权限访问该会话')
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock(300, 1600, 400)
    body.querySelectorAll = () => [
      { dataset: { arkmeConversationRow: 'message:ev-msg-3' }, getBoundingClientRect: () => ({ top: 100, bottom: 160 }) },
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
    expect(renderedText(renderer!.toJSON())).toContain('超时撤权消息3')

    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(aroundAttempt).toBe(3)
    expect(probed).toBe(true)
    expect(renderedText(renderer!.toJSON())).not.toContain('超时撤权消息3')
  })

  it('uses saved history anchor instead of empty cold-start container when SQLite returns a sparse local slice before DOM rows commit (R3-003)', async () => {
    const coldGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-cold-anchor-r3',
      sourceKey: 'chat:group-cold-anchor-r3',
      latestSequence: 30,
      readSequence: 30,
    }
    arkmeChatDirectory.publish([coldGroup])
    arkmeUi.selectSource(coldGroup)

    // 10-message local slice: midpoint candidates would be rec-6/rec-7/rec-5, NOT the saved anchor rec-10.
    const events = Array.from({ length: 10 }, (_, idx) => makeMessage(idx + 1, `冷启切片消息${idx + 1}`))
    const savedMsg = events[9]!
    const remoteExtra = makeMessage(11, '线上恢复成功消息11')
    const localSlice: ArkmeTimelinePage = {
      ...makeLocalOnlySlice(coldGroup, events),
      unified: {
        ...makeLocalOnlySlice(coldGroup, events).unified!,
        newerHasMore: true,
      },
    }
    const requestedAroundUids: string[] = []

    // Empty DOM container while cold-start loading placeholder is mounted (0 rendered rows yet).
    const body = createBodyMock(0, 400, 400)
    const mountedRows: unknown[] = []
    let mountedRowCountAtFirstAround = -1
    body.querySelectorAll = () => mountedRows
    body.querySelector = (selector: string) => {
      if (selector.includes('message:ev-msg-10') && mountedRows.length > 0) return mountedRows[0] as never
      return null
    }
    const mountRenderedRows = () => {
      body.scrollHeight = 1600
      mountedRows.splice(0, mountedRows.length, {
        dataset: { arkmeConversationRow: 'message:ev-msg-10', arkmeMessageItemUid: 'rec-10', arkmeMessageOwnerId: '7' },
        getBoundingClientRect: () => ({ top: 100 + 340 - body.scrollTop, bottom: 100 + 390 - body.scrollTop, height: 50 }),
      })
    }

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: coldGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'conversation.viewport.read') {
        return [
          [
            coldGroup.sourceKey,
            {
              scrollTop: 900,
              stickToBottom: false,
              anchorId: 'message:ev-msg-10',
              anchorOffset: 40,
            },
          ],
        ]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) {
          return localSlice
        }
        if (u?.mode === 'around') {
          if (mountedRowCountAtFirstAround === -1) mountedRowCountAtFirstAround = mountedRows.length
          requestedAroundUids.push(String(u.itemUid ?? ''))
          if (u.itemUid === 'rec-10') {
            return {
              source: coldGroup,
              items: [savedMsg.item, remoteExtra.item],
              hasMore: false,
              unified: {
                events: [savedMsg, remoteExtra],
                windowTokens: ['tok-cold-anchor-10'],
                olderHasMore: true,
                olderCursor: 'older-10',
                newerHasMore: true,
                newerCursor: 'newer-10',
                complete: true,
                sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 2 : 0 })),
              },
            }
          }
          // If midpoint candidates were mistakenly chosen, return a disjoint window that fails recovery.
          const wrong = makeMessage(99, '错误中点候选')
          return {
            source: coldGroup,
            items: [wrong.item],
            hasMore: false,
            unified: {
              events: [wrong],
              windowTokens: ['tok-wrong-mid'],
              olderHasMore: true,
              olderCursor: 'older-mid',
              newerHasMore: true,
              newerCursor: 'newer-mid',
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 1 : 0 })),
            },
          }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        unstable_isConcurrent: true,
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-body') return body
          if (element.props.className === 'arkme-conversation-records') {
            mountRenderedRows()
            return {}
          }
          if (element.props.style?.width === '100%' && element.props.style?.height === 1) {
            return { getBoundingClientRect: () => ({ top: 0, bottom: 1 }) }
          }
          return null
        },
      } as Parameters<typeof create>[1])
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    // First around request MUST fire while DOM rows are not yet committed (0 rows),
    // target saved anchor rec-10 (NOT midpoint rec-6), commit cleanly, and restore
    // the exact saved pixel offset (content top 340 - anchorOffset 40 => scrollTop 300).
    expect(mountedRowCountAtFirstAround).toBe(0)
    expect(requestedAroundUids[0]).toBe('rec-10')
    expect(body.scrollTop).toBe(300)
    expect(renderedText(renderer!.toJSON())).toContain('线上恢复成功消息11')
    expect(renderedText(renderer!.toJSON())).not.toContain('错误中点候选')
  })
})
