import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UnifiedChatTimelineService } from '../../src/services/unified-chat-timeline-service.js'
import { UnifiedTimelineCache } from '../../src/unified-timeline-cache.js'
import type { TimelineCacheCommand, TimelineCachePort } from '../../src/timeline-cache-port.js'
import { CHAT_TIMELINE_SOURCES } from '../../src/unified-chat-timeline.js'
import type { ArkmeSourceItem, ArkmeTimelineItem } from '../../src/types.js'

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
  const { memberPageFixture, emptyTimelineCacheFixture } = await import('../helpers/member-page-fixture.js')
  const wrapped = emptyTimelineCacheFixture(memberPageFixture(state.callArkme))
  return {
    ...actual,
    callArkme: wrapped,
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

function upstreamMessage(sequence: number, text = `msg-${sequence}`) {
  return {
    event_id: `ev-msg-${sequence}`,
    kind: 'message',
    source: 'messages',
    occurred_at: 1_700_000_000_000 + sequence * 1000,
    order_tie: String(sequence).padStart(12, '0'),
    content_status: 'available',
    payload: {
      relation: {
        rel_uid: `rel-${sequence}`,
        record_uid: `rec-${sequence}`,
        record_owner_user_id: 7,
        seq: sequence,
      },
      text,
    },
  }
}

function upstreamResponse(
  sequences: number[],
  opts: {
    windowToken: string
    olderHasMore?: boolean
    olderCursor?: string
    newerHasMore?: boolean
    newerCursor?: string
    refreshHasMore?: boolean
  },
) {
  const olderHasMore = opts.olderHasMore ?? false
  const newerHasMore = opts.newerHasMore ?? false
  const hasMore = opts.refreshHasMore ?? olderHasMore
  return {
    protocol_version: 3,
    chat_session_uid: 'chat-gen-iso',
    timeline_items: sequences.map(seq => upstreamMessage(seq)),
    sources: CHAT_TIMELINE_SOURCES.map(src => ({
      source: src,
      status: 'ready' as const,
      item_count: src === 'messages' ? sequences.length : 0,
    })),
    complete: true,
    window_token: opts.windowToken,
    older_has_more: olderHasMore,
    ...(opts.olderCursor ? { older_cursor: opts.olderCursor } : {}),
    newer_has_more: newerHasMore,
    ...(opts.newerCursor ? { newer_cursor: opts.newerCursor } : {}),
    has_more: hasMore,
    ...(hasMore && opts.olderCursor ? { next_cursor: opts.olderCursor } : {}),
  }
}

function createRealHost(group: ArkmeSourceItem, authenticatedChatPost: ReturnType<typeof vi.fn>) {
  const directory = mkdtempSync(join(tmpdir(), 'arkme gen-iso '))
  const store = new UnifiedTimelineCache(directory)
  const port: TimelineCachePort = {
    isClosed: false,
    async call<T>(command: TimelineCacheCommand): Promise<T> {
      let result: unknown
      switch (command.kind) {
        case 'sync': result = store.sync(command.command); break
        case 'reserve': result = store.reserve(); break
        case 'invalidate-all': store.invalidateAll(); break
        case 'retire-all-windows': store.retireAllWindows(); break
        case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
        case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
        case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
        case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
        case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
        case 'write': {
          const access = { restored: false }
          const accepted = store.write(command.scope, command.request, command.page, command.options, access)
          const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
          result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
          break
        }
        case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
        case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
      }
      return result as T
    },
    close() {},
  }
  const service = new UnifiedChatTimelineService(
    {
      config: { environment: 'test', fileStateDirectory: directory },
      stateStore: { uniqueCode: async () => 'gen-iso-secret' },
      requireSession: async () => ({ userId: 42, refreshToken: 'tok-42' }),
      authenticatedChatPost,
    } as never,
    {
      openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat-gen-iso' }),
      sourceItem: async () => group,
      chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation,
    } as never,
    {
      projectChatTimelineItems: async (payloads: Array<{ relation: { rel_uid: string; record_uid: string; seq: number }; text: string }>) =>
        payloads.map<ArkmeTimelineItem>(p => ({
          itemUid: p.relation.record_uid,
          sequence: p.relation.seq,
          recordOwnerUserId: 7,
          senderName: 'peer',
          isMe: false,
          status: 1,
          sendAtMillis: 1_700_000_000_000 + p.relation.seq * 1000,
          title: '',
          textContent: p.text,
          timelineItemKey: p.relation.rel_uid,
        })),
    } as never,
    {} as never,
    () => port,
  )
  return {
    service,
    cleanup: () => {
      service.dispose()
      store.close()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

describe('ArkmeSurface window-generation refresh isolation (R6-002)', () => {
  const group: ArkmeSourceItem = {
    sourceRef: 'source-group-gen-iso',
    sourceKey: 'chat:group-gen-iso',
    kind: 'group_chat',
    displayName: '窗口世代隔离测试群',
    latestPreview: 'msg-100',
    activeAtMillis: 1_700_000_100_000,
    unreadCount: 0,
    latestSequence: 100,
    readSequence: 100,
  }

  let renderer: ReactTestRenderer | undefined
  let hostCleanup: (() => void) | undefined

  function createBodyMock(scrollTop: number, scrollHeight = 1600, clientHeight = 600) {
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
      scrollTop,
      scrollHeight,
      clientHeight,
      ownerDocument: doc,
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ top: 0, bottom: clientHeight, height: clientHeight }),
      scrollTo: vi.fn(),
      querySelector: () => null,
      querySelectorAll: () => [],
    }
  }

  beforeEach(() => {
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
    if (renderer !== undefined) {
      await act(async () => { renderer?.unmount() })
    }
    renderer = undefined
    hostCleanup?.()
    hostCleanup = undefined
    arkmeUi.showLogin()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('discards a late older page from the previous generation after a follow-latest refresh replaces the window, so subsequent reconcile passes Host generation validation (R6-002)', async () => {
    const olderObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })

    const refreshInitialGate = Promise.withResolvers<ReturnType<typeof upstreamResponse>>()
    const staleOlderGate = Promise.withResolvers<ReturnType<typeof upstreamResponse>>()
    let initialCalls = 0
    let olderCalls = 0
    let refreshReconcileCalls = 0
    const hostErrorCodes: string[] = []

    const upstreamPost = vi.fn(async (_route: string, body: { mode: string; cursor?: string; window_tokens?: string[] }) => {
      if (body.mode === 'initial') {
        initialCalls += 1
        if (initialCalls === 1) {
          return upstreamResponse([99, 100], {
            windowToken: 'win-gen1',
            olderHasMore: true,
            olderCursor: 'cur-gen1-older',
          })
        }
        return await refreshInitialGate.promise
      }
      if (body.mode === 'older') {
        olderCalls += 1
        if (body.cursor === 'cur-gen1-older') return await staleOlderGate.promise
        return upstreamResponse([97, 98], {
          windowToken: 'win-gen2-older',
          olderHasMore: false,
        })
      }
      if (body.mode === 'refresh') {
        refreshReconcileCalls += 1
        return upstreamResponse([97, 98, 99, 100, 101], {
          windowToken: 'win-gen2-reconciled',
          olderHasMore: false,
        })
      }
      throw new Error(`unexpected upstream mode: ${body.mode}`)
    })

    const host = createRealHost(group, upstreamPost)
    hostCleanup = host.cleanup

    // Start stuck at bottom (`scrollTop + clientHeight === scrollHeight`) so follow-latest refresh uses `mode='initial'`.
    const body = createBodyMock(1000, 1600, 600)
    arkmeUi.selectSource(group)

    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        try {
          return await host.service.read(params.sourceRef, params.cursor?.unified ?? {}, signal)
        } catch (caught: any) {
          if (caught?.code) {
            hostErrorCodes.push(caught.code)
            throw new ArkmeClientError(caught.status ?? 409, {
              code: caught.code,
              message: caught.message ?? caught.code,
              retryable: Boolean(caught.retryable),
            })
          }
          throw caught
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? {}
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    expect(initialCalls).toBe(1)

    // 1. Trigger a follow-latest refresh (which calls Host mode='initial' and mints generation G2).
    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([group.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(initialCalls).toBe(2)

    // 2. While the G2 initial refresh is still in flight, start an older prefetch issued against G1!
    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(olderCalls).toBe(1)

    // 3. G2 refresh commits FIRST (advancing windowRevision & discarding in-flight G1 older),
    // then the late G1 older resolves right after!
    await act(async () => {
      refreshInitialGate.resolve(upstreamResponse([99, 100, 101], {
        windowToken: 'win-gen2-init',
        olderHasMore: true,
        olderCursor: 'cur-gen2-older',
      }))
      await new Promise(resolve => setTimeout(resolve, 40))
      staleOlderGate.resolve(upstreamResponse([95, 96], {
        windowToken: 'win-gen1-older',
        olderHasMore: true,
        olderCursor: 'cur-gen1-older-2',
      }))
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    // The late G1 older page (msg-95 / msg-96) MUST NOT be merged into the G2 window!
    const textAfterRefresh = JSON.stringify(renderer!.toJSON())
    expect(textAfterRefresh).toContain('msg-101')
    expect(textAfterRefresh).not.toContain('msg-95')
    expect(textAfterRefresh).not.toContain('msg-96')

    // 4. User scrolls into history (stickToBottom=false), loads G2 older, and triggers a reconcile refresh.
    // Because no G1 token leaked into the window, Host's strict generation check MUST pass with zero 409/window-invalid!
    body.scrollTop = 100
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    expect(olderCalls).toBe(2)
    expect(JSON.stringify(renderer!.toJSON())).toContain('msg-97')

    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([group.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 400))
    })

    expect(refreshReconcileCalls).toBeGreaterThanOrEqual(1)
    expect(hostErrorCodes).not.toContain('chat-timeline-window-invalid')
    expect(initialCalls).toBe(2)
    expect(JSON.stringify(renderer!.toJSON())).toContain('msg-97')
    expect(JSON.stringify(renderer!.toJSON())).toContain('msg-101')
  })

  it('preserves concurrent same-generation older pagination when a reconcile refresh commits without replacing the window (R6-002)', async () => {
    const olderObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })

    const reconcileGate = Promise.withResolvers<ReturnType<typeof upstreamResponse>>()
    const sameGenOlderGate = Promise.withResolvers<ReturnType<typeof upstreamResponse>>()
    let refreshReconcileCalls = 0
    let olderCalls = 0
    const hostErrorCodes: string[] = []

    const upstreamPost = vi.fn(async (_route: string, body: { mode: string }) => {
      if (body.mode === 'initial') {
        return upstreamResponse([99, 100], {
          windowToken: 'win-same-gen',
          olderHasMore: true,
          olderCursor: 'cur-same-gen-older',
        })
      }
      if (body.mode === 'refresh') {
        refreshReconcileCalls += 1
        if (refreshReconcileCalls === 1) return await reconcileGate.promise
        return upstreamResponse([97, 98, 99, 100], {
          windowToken: 'win-same-gen-reconciled-2',
          olderHasMore: false,
        })
      }
      if (body.mode === 'older') {
        olderCalls += 1
        return await sameGenOlderGate.promise
      }
      throw new Error(`unexpected upstream mode: ${body.mode}`)
    })

    const host = createRealHost(group, upstreamPost)
    hostCleanup = host.cleanup

    // User scrolled up (`scrollTop=100`, `stickToBottom=false`) so refresh uses same-generation reconcile.
    const body = createBodyMock(100, 1600, 600)
    arkmeUi.selectSource(group)

    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        try {
          return await host.service.read(params.sourceRef, params.cursor?.unified ?? {}, signal)
        } catch (caught: any) {
          if (caught?.code) {
            hostErrorCodes.push(caught.code)
            throw new ArkmeClientError(caught.status ?? 409, {
              code: caught.code,
              message: caught.message ?? caught.code,
              retryable: Boolean(caught.retryable),
            })
          }
          throw caught
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? {}
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    // Simulate the user scrolling up into history (`stickToBottom=false`) so refresh uses same-generation reconcile.
    body.scrollTop = 100
    await act(async () => {
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll?.()
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    // Start same-generation reconcile refresh, then concurrently start same-generation older pagination.
    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([group.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(refreshReconcileCalls).toBe(1)

    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(olderCalls).toBe(1)

    // Reconcile commits FIRST, then same-generation older returns -> MUST still merge cleanly!
    await act(async () => {
      reconcileGate.resolve(upstreamResponse([99, 100], {
        windowToken: 'win-same-gen-reconciled',
        olderHasMore: true,
        olderCursor: 'cur-same-gen-older',
        refreshHasMore: false,
      }))
      await new Promise(resolve => setTimeout(resolve, 40))
      sameGenOlderGate.resolve(upstreamResponse([97, 98], {
        windowToken: 'win-same-gen-older',
        olderHasMore: false,
      }))
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    const mergedText = JSON.stringify(renderer!.toJSON())
    expect(mergedText).toContain('msg-97')
    expect(mergedText).toContain('msg-100')

    // A subsequent reconcile refresh with both tokens passes Host generation validation cleanly.
    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([group.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(refreshReconcileCalls).toBe(2)
    expect(hostErrorCodes).not.toContain('chat-timeline-window-invalid')
  })
})
