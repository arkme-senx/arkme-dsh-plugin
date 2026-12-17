import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../../src/client/api.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation } from '../../src/client/chat-directory-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import type { ArkmeSourceItem, ArkmeTimelineCursor, ArkmeTimelineItem, ArkmeTimelinePage } from '../../src/types.js'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineEvent } from '../../src/unified-chat-timeline.js'

const state = vi.hoisted(() => ({
  callArkme: vi.fn(),
  connectEvents: vi.fn(() => ({ close: vi.fn() })),
  notify: vi.fn(),
  requestForwardTargets: vi.fn(),
}))

vi.mock('../../src/client/api.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/client/api.js')>('../../src/client/api.js')
  return {
    ...actual,
    callArkme: (...args: unknown[]) => state.callArkme(...args),
    connectArkmeEvents: (...args: unknown[]) => state.connectEvents(...args),
  }
})

vi.mock('@deepseek-ai/dsh-client-sdk', () => ({
  dsh: {
    getCurrentLocale: () => 'zh-CN',
    onLocaleChange: () => () => {},
    onShowNotification: () => () => {},
    getTheme: () => 'light',
    onThemeChange: () => () => {},
    notify: (...args: unknown[]) => state.notify(...args),
    requestForwardTargets: (...args: unknown[]) => state.requestForwardTargets(...args),
  },
}))

vi.mock('../../src/client/read-deadline.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/client/read-deadline.js')>('../../src/client/read-deadline.js')
  return {
    ...actual,
    withArkmeReadDeadline: <T,>(run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal) =>
      run(signal ?? new AbortController().signal),
  }
})

import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'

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
      protocolVersion: 2,
      events,
      windowTokens: [],
      olderHasMore: true,
      olderCursor,
      newerHasMore: false,
      hasMore: true,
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
  const body = {
    clientHeight,
    scrollHeight,
    scrollTop,
    ownerDocument: doc,
    style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
    getBoundingClientRect: () => ({ top: 100, bottom: 100 + clientHeight, height: clientHeight }),
    scrollTo: vi.fn(),
    querySelectorAll: () => [] as unknown[],
    querySelector: () => null as unknown,
    contains: (node: unknown) => body.querySelectorAll().includes(node),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  return body
}

describe('Local-only slice deterministic window recovery integration', () => {
  const baseGroup: ArkmeSourceItem = {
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
      innerWidth: 1280,
      innerHeight: 800,
    }))
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true, addEventListener: () => {}, removeEventListener: () => {} })
    vi.stubGlobal('navigator', { onLine: true, clipboard: { writeText: vi.fn() } })
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin?.endsWith(' 0px 0px')) olderObservers.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    state.callArkme.mockReset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatTimelineDelta.activateAccount(undefined)
    arkmeChatTimelineDelta.activateAccount('test:42')
    arkmeInterwovenInvalidation.activateAccount(undefined)
    arkmeInterwovenInvalidation.activateAccount('test:42')
  })

  afterEach(async () => {
    if (renderer) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
    arkmeUi.showLogin()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('recovers cacheOnly older miss in one around request anchored on visible row #21 and upgrades nextCursor off cacheOnly', async () => {
    const group: ArkmeSourceItem = {
      ...baseGroup,
      sourceRef: 'source-group-older-21',
      sourceKey: 'chat:group-older-21',
      latestSequence: 40,
      readSequence: 40,
    }
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)

    const events = Array.from({ length: 40 }, (_, i) => makeMessage(i + 1, `切片消息${i + 1}`))
    const localSlice = makeLocalOnlySlice(group, events, 'local-older-1')
    const olderMessage = makeMessage(0, '云端更早消息0')
    const aroundUids: string[] = []
    let olderPhase = 0

    const body = createBodyMock(300, 2400, 400)
    const row21 = {
      dataset: { arkmeConversationRow: 'message:ev-msg-21', arkmeMessageItemUid: 'rec-21', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: 150, bottom: 200, height: 50 }),
    }
    body.querySelectorAll = () => [row21]
    body.querySelector = (selector: string) => selector.includes('message:ev-msg-21') ? row21 : null

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'conversation.viewport.read') {
        return [[group.sourceKey, { scrollTop: 300, stickToBottom: false, anchorId: 'message:ev-msg-21', anchorOffset: 50 }]]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) return localSlice
        if (u?.mode === 'around') {
          aroundUids.push(String(u.itemUid ?? ''))
          if (olderPhase === 0) {
            throw new ArkmeClientError({ code: 'arkme-network-error', message: 'offline', retryable: false })
          }
          return {
            source: group,
            items: [olderMessage.item, ...events.slice(1, 35).map(e => e.item)],
            hasMore: true,
            unified: {
              protocolVersion: 2,
              events: [olderMessage, ...events.slice(1, 35)],
              windowTokens: ['tok-srv-21'],
              olderHasMore: true,
              olderCursor: 'srv-older-21',
              newerHasMore: true,
              newerCursor: 'srv-newer-21',
              hasMore: true,
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 35 : 0 })),
            },
          }
        }
        if (u?.mode === 'older' && u.cacheOnly === true) {
          throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: '没有已确认的本地时间线', retryable: false })
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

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
    expect(renderedText(renderer!.toJSON())).toContain('切片消息21')

    olderPhase = 1
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(aroundUids.at(-1)).toBe('rec-21')
    expect(renderedText(renderer!.toJSON())).toContain('云端更早消息0')
  })

  it('clears cached local slice immediately when cacheOnly older recovery receives 2001 (revoked membership, no probe)', async () => {
    const group: ArkmeSourceItem = {
      ...baseGroup,
      sourceRef: 'source-group-older-2001',
      sourceKey: 'chat:group-older-2001',
    }
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)

    const m1 = makeMessage(1, '撤权前本地消息1')
    const m2 = makeMessage(2, '撤权前本地消息2')
    const localSlice = makeLocalOnlySlice(group, [m1, m2])
    let phase = 0
    let aroundCalls = 0

    const body = createBodyMock(200, 1200, 400)
    const row1 = {
      dataset: { arkmeConversationRow: 'message:ev-msg-1', arkmeMessageItemUid: 'rec-1', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: 140, bottom: 190, height: 50 }),
    }
    body.querySelectorAll = () => [row1]

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'conversation.viewport.read') {
        return [[group.sourceKey, { scrollTop: 200, stickToBottom: false, anchorId: 'message:ev-msg-1', anchorOffset: 40 }]]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) return localSlice
        if (u?.mode === 'around') {
          if (phase === 0) throw new ArkmeClientError({ code: 'arkme-network-error', message: 'offline', retryable: false })
          aroundCalls += 1
          throw new ArkmeClientError({ code: 'arkme-code-2001', message: '会话不存在或无权访问', retryable: false })
        }
        if (u?.mode === 'older' && u.cacheOnly === true) {
          throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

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
    expect(renderedText(renderer!.toJSON())).toContain('撤权前本地消息1')

    phase = 1
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(aroundCalls).toBe(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('撤权前本地消息1')
  })

  it('preserves world_public card during transient gap and commits surviving neighbor with live pixel offset when authoritative (R1-003)', async () => {
    const group: ArkmeSourceItem = {
      ...baseGroup,
      sourceRef: 'source-group-world-gap',
      sourceKey: 'chat:group-world-gap',
    }
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)

    const card = makeWorldCard('world-card-1', 1, '公开卡片作者')
    const m2 = makeMessage(2, '相邻存活消息2')
    const m0 = makeMessage(0, '更早权威消息0')
    const localSlice = makeLocalOnlySlice(group, [card, m2])
    let olderAttempt = 0

    const body = createBodyMock(200, 1600, 400)
    const cardRow = {
      dataset: { arkmeConversationRow: 'world-card-1' },
      getBoundingClientRect: () => ({ top: 120, bottom: 180, height: 60 }),
    }
    const msgRow = {
      dataset: { arkmeConversationRow: 'message:ev-msg-2', arkmeMessageItemUid: 'rec-2', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: 100 + 280 - body.scrollTop, bottom: 100 + 330 - body.scrollTop, height: 50 }),
    }
    body.querySelectorAll = () => [cardRow, msgRow]

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'conversation.viewport.read') {
        return [[group.sourceKey, { scrollTop: 200, stickToBottom: false, anchorId: 'world-card-1', anchorOffset: 20 }]]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) return localSlice
        if (u?.mode === 'older' && u.cacheOnly === true) {
          throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        }
        if (u?.mode === 'around') {
          olderAttempt += 1
          if (olderAttempt === 1) {
            return {
              source: group,
              items: [m2.item],
              hasMore: false,
              unified: {
                protocolVersion: 2,
                events: [m2],
                windowTokens: ['tok-gap'],
                olderHasMore: true,
                olderCursor: 'older-gap',
                newerHasMore: false,
                hasMore: false,
                complete: false,
                sources: CHAT_TIMELINE_SOURCES.map(src => ({
                  source: src,
                  status: src === 'world_public' ? 'gap' : src === 'messages' ? 'ready' : 'not_applicable',
                  itemCount: src === 'messages' ? 1 : 0,
                })),
              },
            }
          }
          return {
            source: group,
            items: [m0.item, m2.item],
            hasMore: false,
            unified: {
              protocolVersion: 2,
              events: [m0, m2],
              windowTokens: ['tok-auth'],
              olderHasMore: false,
              newerHasMore: false,
              hasMore: false,
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({
                source: src,
                status: src === 'messages' ? 'ready' : 'not_applicable',
                itemCount: src === 'messages' ? 2 : 0,
              })),
            },
          }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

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

    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    expect(renderedText(renderer!.toJSON())).toContain('更早权威消息0')
    expect(renderedText(renderer!.toJSON())).toContain('相邻存活消息2')
  })

  it('uses saved history anchor instead of empty cold-start container before DOM rows commit and restores pixel offset (R3-003)', async () => {
    const coldGroup: ArkmeSourceItem = {
      ...baseGroup,
      sourceRef: 'source-group-cold-anchor-r3',
      sourceKey: 'chat:group-cold-anchor-r3',
      latestSequence: 30,
      readSequence: 30,
    }
    arkmeChatDirectory.publish([coldGroup])
    arkmeUi.selectSource(coldGroup)

    const events = Array.from({ length: 10 }, (_, idx) => makeMessage(idx + 1, `冷启切片消息${idx + 1}`))
    const savedMsg = events[9]!
    const remoteExtra = makeMessage(11, '线上恢复成功消息11')
    const localSlice: ArkmeTimelinePage = {
      ...makeLocalOnlySlice(coldGroup, events),
      unified: { ...makeLocalOnlySlice(coldGroup, events).unified!, newerHasMore: true },
    }
    const requestedAroundUids: string[] = []

    const body = createBodyMock(0, 400, 400)
    const mountedRows: unknown[] = []
    let mountedRowCountAtFirstAround = -1
    body.querySelectorAll = () => mountedRows
    body.querySelector = (selector: string) => selector.includes('message:ev-msg-10') && mountedRows.length > 0 ? mountedRows[0] : null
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
        return [[coldGroup.sourceKey, { scrollTop: 900, stickToBottom: false, anchorId: 'message:ev-msg-10', anchorOffset: 40 }]]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) return localSlice
        if (u?.mode === 'around') {
          if (mountedRowCountAtFirstAround === -1) mountedRowCountAtFirstAround = mountedRows.length
          requestedAroundUids.push(String(u.itemUid ?? ''))
          return {
            source: coldGroup,
            items: [savedMsg.item, remoteExtra.item],
            hasMore: false,
            unified: {
              protocolVersion: 2,
              events: [savedMsg, remoteExtra],
              windowTokens: ['tok-cold-anchor-10'],
              olderHasMore: true,
              olderCursor: 'older-10',
              newerHasMore: true,
              newerCursor: 'newer-10',
              hasMore: false,
              complete: true,
              sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 2 : 0 })),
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

    expect(mountedRowCountAtFirstAround).toBe(0)
    expect(requestedAroundUids[0]).toBe('rec-10')
    expect(body.scrollTop).toBe(300)
    expect(renderedText(renderer!.toJSON())).toContain('线上恢复成功消息11')
  })

  it('does not snap back to the pre-scroll anchor when user drags a rendered virtualized slice into an unmounted chunk during recovery (R4-001)', async () => {
    const virtualGroup: ArkmeSourceItem = {
      ...baseGroup,
      sourceRef: 'source-group-virtual-drag-r4',
      sourceKey: 'chat:group-virtual-drag-r4',
      latestSequence: 120,
      readSequence: 120,
    }
    arkmeChatDirectory.publish([virtualGroup])
    arkmeUi.selectSource(virtualGroup)

    const events = Array.from({ length: 120 }, (_, idx) => makeMessage(idx + 1, `虚拟切片消息${idx + 1}`))
    const localSlice: ArkmeTimelinePage = {
      ...makeLocalOnlySlice(virtualGroup, events),
      unified: { ...makeLocalOnlySlice(virtualGroup, events).unified!, newerHasMore: true },
    }
    const remoteReplacementMsg = makeMessage(12, '不应回跳覆盖的新消息12')
    let resolveAround: ((page: ArkmeTimelinePage) => void) | undefined

    const body = createBodyMock(300, 12000, 400)
    const mountedRows = [{
      dataset: { arkmeConversationRow: 'message:ev-msg-10', arkmeMessageItemUid: 'rec-10', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: 100 + 340 - body.scrollTop, bottom: 100 + 390 - body.scrollTop, height: 50 }),
    }]
    body.querySelectorAll = () => mountedRows

    state.callArkme.mockImplementation(async (operation: string, params?: { cursor?: ArkmeTimelineCursor }) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: virtualGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'conversation.viewport.read') {
        return [[virtualGroup.sourceKey, { scrollTop: 300, stickToBottom: false, anchorId: 'message:ev-msg-10', anchorOffset: 40 }]]
      }
      if (operation === 'conversation.viewport.write') return { ok: true }
      if (operation === 'source.timeline') {
        const u = params?.cursor?.unified
        if (u?.mode === 'initial' && u.cacheOnly === true) return localSlice
        if (u?.mode === 'around') {
          return await new Promise<ArkmeTimelinePage>(resolve => { resolveAround = resolve })
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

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

    expect(resolveAround).toBeDefined()
    // User drags scrollbar into an unmounted virtual chunk BEFORE WindowedTimelineRows dispatches scroll!
    body.scrollTop = 8000

    await act(async () => {
      resolveAround!({
        source: virtualGroup,
        items: [events[9]!.item, remoteReplacementMsg.item],
        hasMore: false,
        unified: {
          protocolVersion: 2,
          events: [events[9]!, remoteReplacementMsg],
          windowTokens: ['tok-stale-old-anchor'],
          olderHasMore: true,
          olderCursor: 'older-10',
          newerHasMore: true,
          newerCursor: 'newer-10',
          hasMore: false,
          complete: true,
          sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', itemCount: src === 'messages' ? 2 : 0 })),
        },
      })
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(body.scrollTop).toBe(8000)
    expect(renderedText(renderer!.toJSON())).not.toContain('不应回跳覆盖的新消息12')
  })
})
