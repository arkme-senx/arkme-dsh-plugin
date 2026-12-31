import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../../src/unified-chat-timeline.js'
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
    ArkmeClientError: class ArkmeClientError extends Error {
      constructor(readonly body: { code: string; message: string; retryable: boolean; recovery?: { owner: string } }) {
        super(body.message)
      }
    },
  }
})

import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import {
  ArkmeChatTimelineDeltaStore,
  ArkmeInterwovenInvalidationStore,
  arkmeChatDirectory,
  arkmeChatTimelineDelta,
  arkmeInterwovenInvalidation,
} from '../../src/client/chat-directory-store.js'
import { useArkmeRealtimeClientEvents } from '../../src/client/realtime-client-events.js'
import { arkmeSelfPrivacyAuthority } from '../../src/client/self-privacy-authority.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

function deferred<Value>() {
  let resolve!: (value: Value) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function renderedText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(renderedText).join('')
  if (value !== null && typeof value === 'object' && 'children' in value) {
    return renderedText((value as { children?: unknown }).children)
  }
  return ''
}

function makeMessage(sequence: number, text = `body-${sequence}`): ArkmeTimelineItem {
  return {
    itemUid: `msg-${sequence}`,
    sequence,
    recordOwnerUserId: 7,
    senderName: 'peer',
    isMe: false,
    status: 1,
    sendAtMillis: 1_700_000_000_000 + sequence * 1000,
    title: '',
    textContent: text,
    timelineEventId: `msg-${sequence}`,
    timelineOrderTie: String(sequence).padStart(12, '0'),
    timelineItemKey: `key-${sequence}`,
  }
}

function makeTeamMembershipNotice(eventId: string, text: string, occurredAtMillis = 1_700_000_099_500, windowToken = 'tok-around-stale'): ArkmeUnifiedTimelineEvent {
  return {
    kind: 'notice',
    eventId,
    source: 'team_membership',
    occurredAtMillis,
    orderTie: eventId,
    windowToken,
    contentStatus: 'available',
    text,
  }
}

function makeAroundPage(
  source: ArkmeSourceItem,
  items: ArkmeTimelineItem[],
  opts: {
    olderHasMore?: boolean
    olderCursor?: string
    newerHasMore: boolean
    newerCursor?: string
    windowTokens?: string[]
    extraEvents?: ArkmeUnifiedTimelineEvent[]
    teamMembershipStatus?: 'ready' | 'gap'
    worldPublicStatus?: 'ready' | 'gap' | 'not_applicable'
    groupMetadataStatus?: 'ready' | 'gap'
    cache?: { origin: 'local' | 'network'; persistence: 'committed' | 'unavailable' | 'deferred'; revision?: number; stale: boolean; memberProfilesPending?: boolean }
  },
) {
  const windowTokens = opts.windowTokens ?? ['tok-around-1']
  const primaryToken = windowTokens[0]
  const extraEvents = opts.extraEvents ?? []
  const teamMembershipStatus = opts.teamMembershipStatus ?? 'ready'
  const worldPublicStatus = opts.worldPublicStatus ?? 'ready'
  const groupMetadataStatus = opts.groupMetadataStatus ?? 'ready'
  const teamMembershipCount = extraEvents.filter(event => event.source === 'team_membership').length
  const worldPublicCount = extraEvents.filter(event => event.source === 'world_public').length
  const groupMetadataCount = extraEvents.filter(event => event.source === 'group_metadata').length
  const olderHasMore = opts.olderHasMore ?? false
  const unified: ArkmeUnifiedTimelineWindow = {
    protocolVersion: 2,
    events: [
      ...items.map(item => ({
        kind: 'message' as const,
        eventId: item.itemUid,
        source: 'messages' as const,
        occurredAtMillis: item.sendAtMillis,
        orderTie: String(item.sequence ?? 0).padStart(12, '0'),
        ...(primaryToken ? { windowToken: primaryToken } : {}),
        contentStatus: 'available' as const,
        item: { ...item, timelineEventId: item.itemUid },
      })),
      ...extraEvents,
    ],
    sources: CHAT_TIMELINE_SOURCES.map(src => ({
      source: src,
      status: src === 'team_membership' ? teamMembershipStatus : src === 'world_public' ? worldPublicStatus : src === 'group_metadata' ? groupMetadataStatus : 'ready' as const,
      itemCount: src === 'messages' ? items.length : src === 'team_membership' ? teamMembershipCount : src === 'world_public' ? worldPublicCount : src === 'group_metadata' ? groupMetadataCount : 0,
    })),
    complete: teamMembershipStatus === 'ready' && worldPublicStatus !== 'gap' && groupMetadataStatus === 'ready',
    windowTokens,
    hasMore: olderHasMore,
    olderHasMore,
    ...(opts.olderCursor ? { olderCursor: opts.olderCursor } : {}),
    newerHasMore: opts.newerHasMore,
    ...(opts.newerCursor ? { newerCursor: opts.newerCursor } : {}),
  }
  return {
    source,
    items,
    unified,
    ...(opts.cache ? { cache: opts.cache } : {}),
    anchorItemUid: items[0]?.itemUid ?? '',
    anchorIndex: 0,
    anchorSequence: items[0]?.sequence ?? 0,
    hasMore: olderHasMore,
    olderHasMore,
    ...(opts.olderCursor ? { olderCursor: { unified: { mode: 'older' as const, cursor: opts.olderCursor } } } : {}),
    newerHasMore: opts.newerHasMore,
    ...(opts.newerCursor ? { newerCursor: { unified: { mode: 'newer' as const, cursor: opts.newerCursor } } } : {}),
  }
}

describe('ArkmeChatTimelineDeltaStore windowMutationRevision', () => {
  it('separates tail-only publish arrivals from in-window mutations and invalidations', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.activateAccount(42)
    const source: ArkmeSourceItem = {
      sourceRef: 'src-group',
      sourceKey: 'chat:group-delta',
      kind: 'group_chat',
      displayName: '测试群',
      activeAtMillis: 100,
      unreadCount: 0,
      latestSequence: 100,
    }

    store.publish([{ source, items: [makeMessage(100)] }])
    const afterPublish = store.getSnapshotForSource(source.sourceKey!)
    expect(afterPublish.revision).toBe(1)
    expect(afterPublish.invalidationRevision).toBe(0)
    expect(afterPublish.windowMutationRevision).toBe(0)

    // Deleted change must increment windowMutationRevision even though invalidationRevision stays unchanged.
    store.applyTimelineChange({
      sourceKey: source.sourceKey!,
      timelineItemKey: 'key-50',
      changeKind: 'deleted',
      changeVersion: 1,
      relationTerminal: true,
      throughSequence: 100,
    })
    const afterDelete = store.getSnapshotForSource(source.sourceKey!)
    expect(afterDelete.revision).toBe(2)
    expect(afterDelete.invalidationRevision).toBe(0)
    expect(afterDelete.windowMutationRevision).toBe(1)

    // Reedit increments both invalidationRevision and windowMutationRevision.
    store.applyTimelineChange({
      sourceKey: source.sourceKey!,
      timelineItemKey: 'key-51',
      changeKind: 'reedited',
      changeVersion: 2,
      relationTerminal: false,
      throughSequence: 100,
    })
    const afterEdit = store.getSnapshotForSource(source.sourceKey!)
    expect(afterEdit.revision).toBe(3)
    expect(afterEdit.invalidationRevision).toBe(1)
    expect(afterEdit.windowMutationRevision).toBe(2)

    // Explicit window invalidation increments both invalidationRevision and windowMutationRevision.
    store.invalidateWindows([source.sourceKey!])
    const afterInvalidate = store.getSnapshotForSource(source.sourceKey!)
    expect(afterInvalidate.revision).toBe(4)
    expect(afterInvalidate.invalidationRevision).toBe(2)
    expect(afterInvalidate.windowMutationRevision).toBe(3)
  })

  it('tracks interwoven windowMutationRevision separately from tail session-delta notifications while preserving directory listeners', () => {
    const store = new ArkmeInterwovenInvalidationStore()
    store.activateAccount('test:42')
    const dirEvents: Array<[readonly string[] | undefined, boolean | undefined, string | undefined]> = []
    const stop = store.subscribeDirectory((peers, revalidate, reason) => {
      dirEvents.push([peers, revalidate, reason])
    })
    try {
      store.invalidate('chat:group-1', [], false, 'session-delta-unscoped')
      expect(store.getSnapshotForSource('chat:group-1')).toEqual({ revision: 1, windowMutationRevision: 0 })

      store.invalidate('chat:group-1', undefined, false, 'group-session-delta-unscoped')
      expect(store.getSnapshotForSource('chat:group-1')).toEqual({ revision: 2, windowMutationRevision: 0 })
      expect(dirEvents).toEqual([[undefined, false, 'group-session-delta-unscoped']])

      // Real interwoven or in-window invalidations advance both revision and windowMutationRevision.
      store.invalidate('chat:group-1', undefined, false, 'team-group-event')
      expect(store.getSnapshotForSource('chat:group-1')).toEqual({ revision: 3, windowMutationRevision: 3 })

      // Global invalidation also advances windowMutationRevision.
      store.invalidate(undefined, undefined, false, 'realtime-reconcile')
      expect(store.getSnapshotForSource('chat:group-1')).toEqual({ revision: 4, windowMutationRevision: 4 })
    } finally {
      stop()
    }
  })
})

describe('ArkmeSurface bottom newer-loading UX and refresh unblocking', () => {
  const group: ArkmeSourceItem = {
    sourceRef: 'source-group-ux',
    sourceKey: 'chat:group-ux',
    kind: 'group_chat',
    displayName: '产品研发群',
    latestPreview: '最新消息',
    activeAtMillis: 1_700_000_999_000,
    unreadCount: 5,
    latestSequence: 200,
    readSequence: 100,
  }

  let renderer: ReactTestRenderer | undefined
  let newerObservers: IntersectionObserverCallback[] = []

  function createBodyMock() {
    const view = Object.assign(new EventTarget(), {
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
      cancelAnimationFrame: clearTimeout,
      performance: { now: () => 0 },
    })
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      hasFocus: () => false,
      defaultView: view,
    })
    const locatedRow = {
      dataset: {
        arkmeConversationRow: 'message:msg-100',
        arkmeMessageItemUid: 'msg-100',
        arkmeRecordOwnerUserId: '7',
        arkmeReadSequence: '100',
      },
      classList: { add: () => {}, remove: () => {} },
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      getBoundingClientRect: () => ({ top: 200, bottom: 260, height: 60 }),
      querySelector: () => null,
    }
    return {
      scrollTop: 400,
      scrollHeight: 1600,
      clientHeight: 600,
      ownerDocument: doc,
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      scrollTo: vi.fn(),
      querySelector: (selector: string) => selector.includes('msg-100') ? locatedRow : null,
      querySelectorAll: () => [locatedRow],
    }
  }

  beforeEach(() => {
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
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    state.callArkme.mockReset()
    arkmeSelfPrivacyAuthority.reset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatTimelineDelta.activateAccount(undefined)
    arkmeChatTimelineDelta.activateAccount('test:42')
    arkmeInterwovenInvalidation.activateAccount(undefined)
    arkmeInterwovenInvalidation.activateAccount('test:42')
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)
  })

  afterEach(async () => {
    if (renderer !== undefined) {
      await act(async () => { renderer?.unmount() })
    }
    renderer = undefined
    arkmeSelfPrivacyAuthority.reset()
    arkmeUi.showLogin()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  function mountSurface(body = createBodyMock()) {
    return create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body'
        ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1
          ? {}
          : null,
    })
  }

  it('hides idle and loading bottom newer prompts while keeping jump-to-latest control and showing error retry only on failure', async () => {
    const newerPending = deferred<ReturnType<typeof makeAroundPage>>()
    let newerCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        if (newerCalls === 1) return newerPending.promise
        return makeAroundPage(group, [makeMessage(102)], {
          newerHasMore: false,
          windowTokens: ['tok-newer-2'],
        })
      }
      if (operation === 'source.timeline') {
        return makeAroundPage(group, [makeMessage(100)], { newerHasMore: false })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Idle in around mode with newerHasMore=true: no redundant idle button or loading strip; FAB still present.
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-100' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('继续加载更新消息')
    expect(renderedText(renderer!.toJSON())).not.toContain('正在加载更新消息')
    expect(renderer!.root.findAll(n => n.props['data-arkme-newer-status'] !== undefined)).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-bottom-controls': true })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'aria-label': '向下浏览未读消息 · 5' })).toHaveLength(1)

    // Trigger automatic newer load via bottom sentinel: loading state also renders no text strip.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve()
    })
    expect(newerCalls).toBe(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('正在加载更新消息')
    expect(renderedText(renderer!.toJSON())).not.toContain('继续加载更新消息')
    expect(renderer!.root.findAll(n => n.props['data-arkme-newer-status'] !== undefined)).toHaveLength(0)

    // When newer fails, show error alert + retry button, and recover on retry click.
    await act(async () => {
      newerPending.reject(new Error('network boom'))
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    const errorBanner = renderer!.root.findByProps({ 'data-arkme-newer-load-error': true })
    expect(errorBanner.props['data-arkme-newer-status']).toBe('error')
    expect(renderedText(errorBanner.toJSON?.() ?? renderer!.toJSON())).toContain('暂时无法加载后续消息')
    const retryButton = errorBanner.findByType('button')
    expect(renderedText(retryButton.children)).toContain('重试加载')

    await act(async () => {
      retryButton.props.onClick()
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(newerCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-newer-load-error': true })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)
  })

  it('ignores tail-only publish arrivals in around mode, still refreshes on in-window mutations, and preempts in-flight refresh for newer paging', async () => {
    // Pre-existing tail publish before around opens must NOT trigger an immediate spurious refresh.
    arkmeChatTimelineDelta.publish([{
      source: { ...group, latestSequence: 201 },
      items: [makeMessage(201, 'tail-before-around')],
    }])

    const refreshDeferred = deferred<ReturnType<typeof makeAroundPage>>()
    let refreshSignal: AbortSignal | undefined
    let refreshCalls = 0
    let newerCalls = 0
    const refreshTokensSeen: string[][] = []

    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-1'],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        refreshTokensSeen.push([...(params.cursor.unified.windowTokens ?? [])])
        if (refreshCalls === 1) {
          refreshSignal = signal
          return refreshDeferred.promise
        }
        return makeAroundPage(
          group,
          params.cursor.unified.windowTokens?.includes('tok-newer-1')
            ? [makeMessage(99), makeMessage(100, 'edited-100'), makeMessage(101), makeMessage(102)]
            : [makeMessage(99), makeMessage(100, 'edited-100'), makeMessage(101)],
          { newerHasMore: true, newerCursor: 'after-102', windowTokens: params.cursor.unified.windowTokens },
        )
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        return makeAroundPage(group, [makeMessage(102, 'newer-unblocked')], {
          newerHasMore: true,
          newerCursor: 'after-102',
          windowTokens: ['tok-newer-1'],
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(refreshCalls).toBe(0)

    // Subsequent tail-only publish while in around (newerHasMore=true) must NOT trigger full-window refresh.
    await act(async () => {
      arkmeChatTimelineDelta.publish([{
        source: { ...group, latestSequence: 202 },
        items: [makeMessage(202, 'tail-while-around')],
      }])
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(refreshCalls).toBe(0)

    // An in-window edit DOES trigger a background refresh.
    await act(async () => {
      arkmeChatTimelineDelta.applyTimelineChange({
        sourceKey: group.sourceKey!,
        timelineItemKey: 'key-100',
        changeKind: 'reedited',
        changeVersion: 2,
        relationTerminal: false,
        throughSequence: 202,
      })
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(refreshCalls).toBe(1)
    expect(refreshSignal?.aborted).toBe(false)

    // Scrolling to the bottom sentinel while that refresh is still hanging must preempt refresh and run newer immediately.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(refreshSignal?.aborted).toBe(true)
    expect(newerCalls).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)

    // Release aborted refresh promise and verify rescheduled refresh runs afterwards with updated windowTokens.
    await act(async () => {
      const abortErr = new Error('aborted')
      abortErr.name = 'AbortError'
      refreshDeferred.reject(abortErr)
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(refreshCalls).toBe(2)
    expect(refreshTokensSeen[1]).toContain('tok-newer-1')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('edited-100')
  })

  it('reveals a one-click continuation button after two consecutive empty cursor-advancing newer pages and resumes loading visible messages', async () => {
    const requestedCursors: string[] = []
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-1'],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        const cursor = String(params.cursor.unified.cursor)
        requestedCursors.push(cursor)
        if (cursor === 'after-101') {
          return makeAroundPage(group, [], { newerHasMore: true, newerCursor: 'after-120', windowTokens: ['tok-empty-1'] })
        }
        if (cursor === 'after-120') {
          return makeAroundPage(group, [], { newerHasMore: true, newerCursor: 'after-140', windowTokens: ['tok-empty-2'] })
        }
        if (cursor === 'after-140') {
          return makeAroundPage(group, [makeMessage(150, 'after-deleted-gap')], {
            newerHasMore: false,
            windowTokens: ['tok-visible-3'],
          })
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    body.scrollTop = 980
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderer!.root.findAll(n => n.props['data-arkme-newer-status'] !== undefined)).toHaveLength(0)

    // Enter bottom sentinel: auto-preload advances across two empty filtered pages, then pauses on the third.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(requestedCursors).toEqual(['after-101', 'after-120'])
    const pausedBanner = renderer!.root.findByProps({ 'data-arkme-newer-paused': true })
    expect(pausedBanner.props['data-arkme-newer-status']).toBe('paused')
    const continueButton = pausedBanner.findByType('button')
    expect(renderedText(continueButton.children)).toContain('继续加载后续消息')

    // Clicking the manual continuation button resets the preload block and loads the visible page.
    await act(async () => {
      continueButton.props.onClick()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(requestedCursors).toEqual(['after-101', 'after-120', 'after-140'])
    expect(renderer!.root.findAllByProps({ 'data-arkme-newer-paused': true })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-150' })).toHaveLength(1)
  })

  it('does not trigger full-window refresh past the 250ms debounce for real group sessions-delta frames in around mode, while still refreshing on interwoven-invalidated', async () => {
    let socket!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onclose: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { socket = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-1'],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-1'],
        })
      }
      if (operation === 'chat.unread') return { totalUnreadCount: 5 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    function RealtimeHarness() {
      useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false)
      return <ArkmeSurface productChrome={false} productNavigation={false} />
    }
    const body = createBodyMock()
    await act(async () => {
      renderer = create(<RealtimeHarness />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? {}
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(refreshCalls).toBe(0)

    const deliver = (event: object) => socket.onmessage?.({
      data: JSON.stringify({ providerInstanceId: 'host-1', ...event }),
    } as MessageEvent<string>)

    // Establish realtime baseline before opening around, then deliver genuine group sessions-delta frames
    // (both empty and non-empty interactionSourceKeys) and wait past 250ms debounce.
    await act(async () => {
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 0, connected: true, resumed: true, refresh: 'if-stale' })
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    const refreshCallsBeforeDelta = refreshCalls
    await act(async () => {
      deliver({
        type: 'sessions-delta',
        revision: 1,
        updates: [{
          sourceKey: group.sourceKey,
          source: { ...group, latestSequence: 201, unreadCount: 6, activeAtMillis: 1_700_001_000_000 },
          timelineItems: [makeMessage(201, 'live-tail-1')],
          interactionSourceKeys: [],
        }],
      })
      deliver({
        type: 'sessions-delta',
        revision: 2,
        updates: [{
          sourceKey: group.sourceKey,
          source: { ...group, latestSequence: 202, unreadCount: 7, activeAtMillis: 1_700_001_001_000 },
          timelineItems: [makeMessage(202, 'live-tail-2')],
          interactionSourceKeys: ['chat:peer-9'],
        }],
      })
    })
    // Prove the real sessions-delta frames landed in both stores and bumped revision without windowMutationRevision.
    expect(arkmeChatTimelineDelta.getSnapshotForSource(group.sourceKey!).revision).toBeGreaterThanOrEqual(2)
    expect(arkmeChatTimelineDelta.getSnapshotForSource(group.sourceKey!).windowMutationRevision).toBe(0)
    expect(arkmeInterwovenInvalidation.getSnapshotForSource(group.sourceKey!).revision).toBeGreaterThanOrEqual(2)
    expect(arkmeInterwovenInvalidation.getSnapshotForSource(group.sourceKey!).windowMutationRevision).toBe(0)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(refreshCalls).toBe(refreshCallsBeforeDelta)

    // Real interwoven invalidation (via message-sync-progress interactionSourceKeys) still refreshes the historical window after the 250ms debounce.
    await act(async () => {
      deliver({
        type: 'message-sync-progress',
        revision: 3,
        progress: { accountKey: 'test:42', state: 'idle', pendingCount: 0 },
        interactionSourceKeys: [group.sourceKey],
      })
    })
    expect(arkmeInterwovenInvalidation.getSnapshotForSource(group.sourceKey!).windowMutationRevision).toBeGreaterThan(0)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(refreshCalls).toBe(refreshCallsBeforeDelta + 1)
  })

  it('preempts an in-flight refresh for newer paging in a caught-up around window when directory latestSequence advances', async () => {
    const caughtUpGroup: ArkmeSourceItem = { ...group, latestSequence: 101, unreadCount: 0, readSequence: 101 }
    arkmeChatDirectory.publish([caughtUpGroup])
    arkmeUi.showConversationTarget(caughtUpGroup, 'msg-100', 1_700_000_100_000, 7)

    const refreshDeferred = deferred<ReturnType<typeof makeAroundPage>>()
    let refreshSignal: AbortSignal | undefined
    let refreshCalls = 0
    let newerCalls = 0
    const refreshTokensSeen: string[][] = []

    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: caughtUpGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(caughtUpGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: false,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-tail'],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        refreshTokensSeen.push([...(params.cursor.unified.windowTokens ?? [])])
        if (refreshCalls === 1) {
          refreshSignal = signal
          return refreshDeferred.promise
        }
        return makeAroundPage(
          caughtUpGroup,
          params.cursor.unified.windowTokens?.includes('tok-newer-205')
            ? [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(205, 'arrived-after-catchup')]
            : [makeMessage(99), makeMessage(100), makeMessage(101)],
          { newerHasMore: false, newerCursor: 'after-205', windowTokens: params.cursor.unified.windowTokens },
        )
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        return makeAroundPage(caughtUpGroup, [makeMessage(205, 'arrived-after-catchup')], {
          newerHasMore: false,
          newerCursor: 'after-205',
          windowTokens: ['tok-newer-205'],
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Start a slow refresh via an in-window edit, and advance directory latestSequence ahead of 101 so newerHasMore flips true.
    await act(async () => {
      arkmeChatTimelineDelta.applyTimelineChange({
        sourceKey: caughtUpGroup.sourceKey!,
        timelineItemKey: 'key-100',
        changeKind: 'reedited',
        changeVersion: 2,
        relationTerminal: false,
        throughSequence: 101,
      })
      arkmeChatDirectory.publish([{ ...caughtUpGroup, latestSequence: 205, unreadCount: 1 }])
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(refreshCalls).toBe(1)
    expect(refreshSignal?.aborted).toBe(false)

    // Intersecting bottom sentinel must preempt the slow refresh even though snapshotNewerHasMore was false.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(refreshSignal?.aborted).toBe(true)
    expect(newerCalls).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-205' })).toHaveLength(1)

    await act(async () => {
      const abortErr = new Error('aborted')
      abortErr.name = 'AbortError'
      refreshDeferred.reject(abortErr)
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(refreshCalls).toBe(2)
    expect(refreshTokensSeen[1]).toContain('tok-newer-205')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-205' })).toHaveLength(1)
  })

  it.each(['during-debounce', 'after-refresh-timeout', 'after-partial-gap-refresh', 'after-partial-gap-refresh-stale-around'] as const)('preserves a real members-invalidated event when final newer page reaches latestSequence (%s)', async scenario => {
    // Keep directory latestSequence === 102 (equal to the final newer page) so no sequence-gap catchup can mask the test.
    const exactGroup: ArkmeSourceItem = { ...group, latestSequence: 102, unreadCount: 1, readSequence: 100 }
    arkmeChatDirectory.publish([exactGroup])
    arkmeUi.showConversationTarget(exactGroup, 'msg-100', 1_700_000_100_000, 7)

    let socket!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onclose: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { socket = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const staleMembershipNotice = makeTeamMembershipNotice('tm-stale-1', 'stale-member-notice')
    let refreshCalls = 0
    let failRefresh = scenario === 'after-refresh-timeout'
    let partialGapRefresh = scenario === 'after-partial-gap-refresh' || scenario === 'after-partial-gap-refresh-stale-around'
    let newerCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: exactGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'chat.unread') return { totalUnreadCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-stale'],
          extraEvents: [staleMembershipNotice],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        return makeAroundPage(exactGroup, [makeMessage(102, 'final-newer-page')], {
          newerHasMore: false,
          newerCursor: 'after-102',
          windowTokens: ['tok-final-newer'],
          cache: scenario === 'after-partial-gap-refresh-stale-around'
            ? { origin: 'network', persistence: 'committed', stale: true }
            : { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (failRefresh) {
          throw new ArkmeClientError({ code: 'arkme-timeout', message: 'timeout', retryable: false })
        }
        if (partialGapRefresh) {
          // Real Host/merge semantics: a refresh with team_membership=gap retains the previous team_membership notice.
          return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
            newerHasMore: true,
            newerCursor: 'after-101',
            windowTokens: params.cursor.unified.windowTokens,
            extraEvents: [staleMembershipNotice],
            teamMembershipStatus: 'gap',
          })
        }
        // Reconciled window has team_membership=ready with the stale notice removed while retaining msg-100..msg-102.
        return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102, 'final-newer-page')], {
          newerHasMore: false,
          newerCursor: 'after-102',
          windowTokens: params.cursor.unified.windowTokens,
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    function RealtimeHarness() {
      useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false)
      return <ArkmeSurface productChrome={false} productNavigation={false} />
    }
    const body = createBodyMock()
    await act(async () => {
      renderer = create(<RealtimeHarness />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? {}
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    const deliver = (event: object) => socket.onmessage?.({
      data: JSON.stringify({ providerInstanceId: `host-member-${scenario}`, ...event }),
    } as MessageEvent<string>)

    await act(async () => {
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 0, connected: true, resumed: true, refresh: 'if-stale' })
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const refreshesBefore = refreshCalls
    expect(renderedText(renderer!.toJSON())).toContain('stale-member-notice')

    // 1. Real wire event `members-invalidated` arrives and bumps windowMutationRevision.
    await act(async () => {
      deliver({
        type: 'members-invalidated',
        revision: 1,
        sourceKey: exactGroup.sourceKey,
      })
    })
    expect(arkmeInterwovenInvalidation.getSnapshotForSource(exactGroup.sourceKey!).windowMutationRevision).toBeGreaterThan(0)

    if (scenario !== 'during-debounce') {
      // Wait past 250ms debounce so first refresh fires and either fails or returns team_membership=gap (retaining stale notice).
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
      expect(refreshCalls).toBe(refreshesBefore + 1)
      expect(renderedText(renderer!.toJSON())).toContain('stale-member-notice')
      failRefresh = false
      partialGapRefresh = false
    } else {
      expect(refreshCalls).toBe(refreshesBefore)
    }

    // 2. Final newer page completes (matching latestSequence === 102); even if cache.stale=true keeps mode=around,
    // snapshotNewerHasMore flips false so the pending members-invalidated compensation still executes.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(newerCalls).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)

    // 3. Pending members-invalidated must NOT be swallowed: reconciliation refresh runs and drops stale notice.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(refreshCalls).toBe(scenario === 'during-debounce' ? refreshesBefore + 1 : refreshesBefore + 2)
    expect(renderedText(renderer!.toJSON())).not.toContain('stale-member-notice')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)
  })

  it.each(['gap-then-recover-in-place', 'timeout-then-recover-in-place', 'bounded-gap-then-page-recovers'] as const)('retries failed or partial-gap historical around reconciliation without leaving around mode (%s)', async scenario => {
    const exactGroup: ArkmeSourceItem = { ...group, latestSequence: 200, unreadCount: 0, readSequence: 100 }
    arkmeChatDirectory.publish([exactGroup])
    arkmeUi.showConversationTarget(exactGroup, 'msg-100', 1_700_000_100_000, 7)

    let socket!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onclose: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { socket = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)

    const { ArkmeReadTimeoutError } = await import('../../src/client/read-deadline.js')
    const staleMembershipNotice = makeTeamMembershipNotice('tm-stay-around', 'stale-stay-around-notice')
    let refreshCalls = 0
    let failRefresh = scenario === 'timeout-then-recover-in-place'
    let partialGapRefresh = scenario !== 'timeout-then-recover-in-place'
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: exactGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'chat.unread') return { totalUnreadCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-stay'],
          extraEvents: [staleMembershipNotice],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        return makeAroundPage(exactGroup, [makeMessage(102, 'still-historical-102')], {
          newerHasMore: true,
          newerCursor: 'after-102',
          windowTokens: ['tok-newer-102'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (failRefresh) {
          throw new ArkmeReadTimeoutError('timeout')
        }
        if (partialGapRefresh) {
          return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
            newerHasMore: true,
            newerCursor: 'after-101',
            windowTokens: params.cursor.unified.windowTokens,
            extraEvents: [staleMembershipNotice],
            teamMembershipStatus: 'gap',
          })
        }
        const items = params.cursor.unified.windowTokens?.includes('tok-newer-102')
          ? [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102, 'still-historical-102')]
          : [makeMessage(99), makeMessage(100), makeMessage(101)]
        return makeAroundPage(exactGroup, items, {
          newerHasMore: true,
          newerCursor: params.cursor.unified.windowTokens?.includes('tok-newer-102') ? 'after-102' : 'after-101',
          windowTokens: params.cursor.unified.windowTokens,
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    function RealtimeHarness() {
      useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false)
      return <ArkmeSurface productChrome={false} productNavigation={false} />
    }
    const body = createBodyMock()
    await act(async () => {
      renderer = create(<RealtimeHarness />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? body
          : element.props.style?.width === '100%' && element.props.style?.height === 1
            ? {}
            : null,
      })
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    const deliver = (event: object) => socket.onmessage?.({
      data: JSON.stringify({ providerInstanceId: `host-stay-${scenario}`, ...event }),
    } as MessageEvent<string>)

    await act(async () => {
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 0, connected: true, resumed: true, refresh: 'if-stale' })
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const refreshesBefore = refreshCalls
    expect(renderedText(renderer!.toJSON())).toContain('stale-stay-around-notice')

    await act(async () => {
      deliver({ type: 'members-invalidated', revision: 1, sourceKey: exactGroup.sourceKey })
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(refreshCalls).toBe(refreshesBefore + 1)
    expect(renderedText(renderer!.toJSON())).toContain('stale-stay-around-notice')

    if (scenario === 'bounded-gap-then-page-recovers') {
      // Persistent gap stops after bounded retries (initial + 2 retries = 3 total) without spinning.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)) })
      expect(refreshCalls).toBe(refreshesBefore + 3)
      expect(renderedText(renderer!.toJSON())).toContain('stale-stay-around-notice')

      // Once upstream recovers, paging to another historical page (still newerHasMore=true) triggers reconciliation and clears the stale notice.
      partialGapRefresh = false
      await act(async () => {
        newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
        await new Promise(resolve => setTimeout(resolve, 30))
      })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
      expect(refreshCalls).toBe(refreshesBefore + 4)
      expect(renderedText(renderer!.toJSON())).not.toContain('stale-stay-around-notice')
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)
    } else {
      // Upstream recovers while user stays in historical around mode: bounded retry reconciles in place.
      failRefresh = false
      partialGapRefresh = false
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
      expect(refreshCalls).toBe(refreshesBefore + 2)
      expect(renderedText(renderer!.toJSON())).not.toContain('stale-stay-around-notice')
    }
  })

  it.each([true, false] as const)('does not commit invalidation watermarks on stale around read (aroundTailOnly=%s)', async aroundTailOnly => {
    const targetGroup: ArkmeSourceItem = { ...group, latestSequence: aroundTailOnly ? 200 : 101, unreadCount: 0, readSequence: 100 }
    arkmeChatDirectory.publish([targetGroup])
    // Record a pre-existing window invalidation before the stale around page arrives.
    arkmeInterwovenInvalidation.invalidate(targetGroup.sourceKey!, undefined, false, 'team-group-event')
    arkmeUi.showConversationTarget(targetGroup, 'msg-100', 1_700_000_100_000, 7)

    const staleNotice = makeTeamMembershipNotice('tm-stale-around', 'stale-around-notice')
    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: targetGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(targetGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: aroundTailOnly,
          newerCursor: 'after-101',
          windowTokens: ['tok-stale-around'],
          extraEvents: [staleNotice],
          cache: { origin: 'local', persistence: 'committed', stale: true },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        return makeAroundPage(targetGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: aroundTailOnly,
          newerCursor: 'after-101',
          windowTokens: ['tok-fresh-around'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })

    // Because the initial around page was stale=true, watermarks stayed uncommitted and reconciliation refresh ran.
    expect(refreshCalls).toBeGreaterThanOrEqual(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('stale-around-notice')
  })

  it('shows manual continue button when server returns newerHasMore=false with unchanged cursor while directory latestSequence is still ahead', async () => {
    const laggingGroup: ArkmeSourceItem = { ...group, latestSequence: 105, unreadCount: 1, readSequence: 100 }
    arkmeChatDirectory.publish([laggingGroup])
    arkmeUi.showConversationTarget(laggingGroup, 'msg-100', 1_700_000_100_000, 7)

    let newerCalls = 0
    let refreshCalls = 0
    let serverCaughtUp = false
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: laggingGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(laggingGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-lag-1'],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        if (!serverCaughtUp) {
          // Server reports newerHasMore=false and echoes the same cursor without advancing sequence past 101.
          return makeAroundPage(laggingGroup, [], {
            newerHasMore: false,
            newerCursor: 'after-101',
            windowTokens: ['tok-lag-same'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        return makeAroundPage(laggingGroup, [makeMessage(105, 'caught-up-105')], {
          newerHasMore: false,
          newerCursor: 'after-105',
          windowTokens: ['tok-lag-105'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        // Bounded 250ms catchup refresh still lags behind directory seq 105.
        return makeAroundPage(laggingGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: false,
          newerCursor: 'after-101',
          windowTokens: ['tok-lag-1'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    body.scrollTop = 1000
    body.scrollHeight = 1600
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // First bottom intersection loads the unchanged-cursor page; auto-dedup must NOT loop, and manual continue button must surface.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(newerCalls).toBe(1)
    expect(refreshCalls).toBe(1)

    // Intersecting again with the same cursor stays deduped (still 1 auto call) and exposes the in-place continue button.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(newerCalls).toBe(1)
    const pausedBanner = renderer!.root.findByProps({ 'data-arkme-newer-paused': true })
    expect(pausedBanner.props['data-arkme-newer-status']).toBe('paused')
    const continueButton = pausedBanner.findByType('button')
    expect(renderedText(continueButton.children)).toContain('继续加载后续消息')

    // Clicking the manual continue button bypasses auto-dedup and fetches the missing tail message 105.
    serverCaughtUp = true
    await act(async () => {
      continueButton.props.onClick()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(newerCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-105' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-newer-paused': true })).toHaveLength(0)
  })

  it('caps retries on persistent retryable chat-timeline-stale without resetting scheduler budget', async () => {
    const exactGroup: ArkmeSourceItem = { ...group, latestSequence: 200, unreadCount: 0, readSequence: 100 }
    arkmeChatDirectory.publish([exactGroup])
    arkmeUi.showConversationTarget(exactGroup, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const staleNotice = makeTeamMembershipNotice('tm-stale-cap', 'stale-cap-notice')
    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: exactGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-stale-cap'],
          extraEvents: [staleNotice],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        throw new ArkmeClientError({
          code: 'chat-timeline-stale',
          message: 'window stale',
          retryable: true,
          recovery: { owner: 'host' },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    await act(async () => {
      arkmeInterwovenInvalidation.invalidate(exactGroup.sourceKey!, undefined, false, 'team-group-event')
    })
    // First wait past 250ms debounce so React flushes interwovenRefreshRevision and fires the initial refresh.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(refreshCalls).toBe(1)
    // Wait long enough for 2 bounded retries (+250ms, +250ms) + extra margin to prove no ping-pong loop.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1000)) })
    expect(refreshCalls).toBe(3)
    expect(renderedText(renderer!.toJSON())).toContain('stale-cap-notice')
  })

  it('recovers a previously exhausted historical around member invalidation when user pages older', async () => {
    const exactGroup: ArkmeSourceItem = { ...group, latestSequence: 200, unreadCount: 0, readSequence: 100 }
    arkmeChatDirectory.publish([exactGroup])
    arkmeUi.showConversationTarget(exactGroup, 'msg-100', 1_700_000_100_000, 7)

    const staleNotice = makeTeamMembershipNotice('tm-older-recover', 'stale-older-recover-notice')
    let refreshCalls = 0
    let olderCalls = 0
    let partialGapRefresh = true
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: exactGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          olderHasMore: true,
          olderCursor: 'before-99',
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-older-1'],
          extraEvents: [staleNotice],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        olderCalls += 1
        return makeAroundPage(exactGroup, [makeMessage(98, 'older-page-98')], {
          olderHasMore: true,
          olderCursor: 'before-98',
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-older-98'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (partialGapRefresh) {
          return makeAroundPage(exactGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
            olderHasMore: true,
            olderCursor: 'before-99',
            newerHasMore: true,
            newerCursor: 'after-101',
            windowTokens: params.cursor.unified.windowTokens,
            extraEvents: [staleNotice],
            teamMembershipStatus: 'gap',
          })
        }
        return makeAroundPage(exactGroup, [makeMessage(98, 'older-page-98'), makeMessage(99), makeMessage(100), makeMessage(101)], {
          olderHasMore: true,
          olderCursor: 'before-98',
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: params.cursor.unified.windowTokens,
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('stale-older-recover-notice')

    // Trigger member invalidation and let bounded gap retries exhaust (1 + 2 = 3 refreshes).
    await act(async () => {
      arkmeInterwovenInvalidation.invalidate(exactGroup.sourceKey!, undefined, false, 'team-group-event')
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(refreshCalls).toBe(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)) })
    expect(refreshCalls).toBe(3)
    expect(renderedText(renderer!.toJSON())).toContain('stale-older-recover-notice')

    // Upstream recovers; user clicks to load older history (still in historical around mode).
    partialGapRefresh = false
    const olderButton = renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息')
    await act(async () => {
      olderButton.props.onClick()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(olderCalls).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-98' })).toHaveLength(1)

    // Bounded reconciliation refresh runs after older paging succeeds and removes the stale team_membership notice.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
    expect(refreshCalls).toBe(4)
    expect(renderedText(renderer!.toJSON())).not.toContain('stale-older-recover-notice')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-98' })).toHaveLength(1)
  })

  it('does not advance applied watermarks when source.timeline-around fails and still reconciles pending delta via refresh', async () => {
    const exactGroup: ArkmeSourceItem = { ...group, latestSequence: 101, unreadCount: 0, readSequence: 100 }
    arkmeChatDirectory.publish([exactGroup])
    arkmeChatTimelineDelta.invalidateWindows([exactGroup.sourceKey!])
    arkmeUi.showConversationTarget(exactGroup, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeReadTimeoutError } = await import('../../src/client/read-deadline.js')
    let aroundCalls = 0
    let fallbackRefreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: exactGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        aroundCalls += 1
        throw new ArkmeReadTimeoutError('around timed out')
      }
      if (operation === 'source.timeline') {
        fallbackRefreshCalls += 1
        return makeAroundPage(exactGroup, [makeMessage(100, 'recovered-after-around-fail'), makeMessage(101)], {
          newerHasMore: false,
          newerCursor: 'after-101',
          windowTokens: ['tok-recovered-after-fail'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })

    expect(aroundCalls).toBe(1)
    expect(fallbackRefreshCalls).toBeGreaterThanOrEqual(1)
    expect(renderedText(renderer!.toJSON())).toContain('recovered-after-around-fail')
  })

  it.each(['rebuilds-around-nearest-with-row', 'world-card-filtered-falls-back-to-neighbor', 'preserves-window-when-both-omitted', 'bottom-stuck-uses-initial'] as const)('recovers safely on chat-timeline-window-invalid during refresh (%s) (R5-003/R5-004/R1-003)', async scenario => {
    const caughtUpGroup: ArkmeSourceItem = { ...group, latestSequence: 101, unreadCount: 0, readSequence: 101 }
    arkmeChatDirectory.publish([caughtUpGroup])
    arkmeUi.showConversationTarget(caughtUpGroup, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const worldCard: ArkmeUnifiedTimelineEvent = {
      kind: 'world-public',
      eventId: 'world-card-100',
      source: 'world_public',
      occurredAtMillis: 1_700_000_100_500,
      orderTie: 'world-card-100',
      windowToken: 'tok-around-expired',
      contentStatus: 'available',
      recordRef: 'rec-world-100',
      authorName: 'author',
    }
    const timelineModesSeen: string[] = []
    const aroundAnchorUids: string[] = []
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: caughtUpGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(caughtUpGroup, [makeMessage(10, 'oldest-10'), makeMessage(100, 'near-100'), makeMessage(101, 'near-101')], {
          newerHasMore: false,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-expired'],
          extraEvents: [worldCard],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline') {
        const reqMode = params?.cursor?.unified?.mode ?? 'initial'
        timelineModesSeen.push(reqMode)
        if (reqMode === 'refresh') {
          throw new ArkmeClientError({ code: 'chat-timeline-window-invalid', message: 'window expired', retryable: false })
        }
        if (reqMode === 'around') {
          aroundAnchorUids.push(String(params.cursor.unified.itemUid))
          if (scenario === 'preserves-window-when-both-omitted') {
            return makeAroundPage(caughtUpGroup, [makeMessage(500, 'unrelated-500')], {
              newerHasMore: false,
              newerCursor: 'after-500',
              windowTokens: ['tok-unrelated'],
              cache: { origin: 'network', persistence: 'committed', stale: false },
            })
          }
          return makeAroundPage(caughtUpGroup, [makeMessage(100, 'near-100'), makeMessage(101, 'near-101'), makeMessage(102, 'recovered-102')], {
            newerHasMore: false,
            newerCursor: 'after-102',
            windowTokens: ['tok-rebuilt-around'],
            extraEvents: scenario === 'rebuilds-around-nearest-with-row' ? [worldCard] : [],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        if (reqMode === 'initial') {
          return makeAroundPage(caughtUpGroup, [makeMessage(100, 'near-100'), makeMessage(101, 'near-101'), makeMessage(102, 'initial-tail-102')], {
            newerHasMore: false,
            newerCursor: 'after-102',
            windowTokens: ['tok-rebuilt-initial'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        throw new Error(`unexpected timeline mode: ${reqMode}`)
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    if (scenario === 'bottom-stuck-uses-initial') {
      body.scrollTop = 1000
      body.scrollHeight = 1600
      body.clientHeight = 600
      body.ownerDocument.hasFocus = () => true
      body.querySelectorAll = () => []
    } else {
      body.querySelectorAll = () => [{
        dataset: { arkmeConversationRow: 'world-card-100' },
        getBoundingClientRect: () => ({ top: 20, bottom: 120, height: 100 }),
      }]
    }

    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    await act(async () => {
      arkmeChatTimelineDelta.invalidateWindows([caughtUpGroup.sourceKey!])
      await new Promise(resolve => setTimeout(resolve, 100))
    })

    if (scenario === 'bottom-stuck-uses-initial') {
      expect(timelineModesSeen).toEqual(['refresh', 'initial'])
      expect(aroundAnchorUids).toEqual([])
      expect(renderedText(renderer!.toJSON())).toContain('initial-tail-102')
    } else if (scenario === 'rebuilds-around-nearest-with-row') {
      expect(timelineModesSeen).toEqual(['refresh', 'around'])
      // Must pick nearest neighbor (msg-101 or msg-100), NEVER oldest-10!
      expect(aroundAnchorUids).not.toContain('msg-10')
      expect(['msg-100', 'msg-101']).toContain(aroundAnchorUids[0])
      expect(renderedText(renderer!.toJSON())).toContain('recovered-102')
    } else if (scenario === 'world-card-filtered-falls-back-to-neighbor') {
      // Filtered world card with anchor neighbor present commits the fresh window (clears stale card/cursor).
      expect(timelineModesSeen).toEqual(['refresh', 'around'])
      expect(aroundAnchorUids).not.toContain('msg-10')
      expect(['msg-100', 'msg-101']).toContain(aroundAnchorUids[0])
      expect(renderedText(renderer!.toJSON())).toContain('recovered-102')
      expect(renderedText(renderer!.toJSON())).not.toContain('oldest-10')
    } else {
      // Rebuilt window omitted BOTH world-card-100 and anchor neighbor -> preserves existing cached window!
      expect(timelineModesSeen).toEqual(['refresh', 'around'])
      expect(aroundAnchorUids).not.toContain('msg-10')
      expect(renderedText(renderer!.toJSON())).toContain('oldest-10')
      expect(renderedText(renderer!.toJSON())).not.toContain('unrelated-500')
    }
  })

  it('revokes cached chat window directly on arkme-code-2001 during foreground-entry tail check (R1-001/R1-002)', async () => {
    const caughtUpGroup: ArkmeSourceItem = { ...group, latestSequence: 101, unreadCount: 0, readSequence: 101 }
    const otherGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-other',
      sourceKey: 'chat:group-other',
      displayName: '其他群',
      latestSequence: 10,
      unreadCount: 0,
      readSequence: 10,
    }
    arkmeChatDirectory.publish([caughtUpGroup, otherGroup])
    arkmeUi.selectSource(caughtUpGroup)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const timelineModesSeen: string[] = []
    let revoked = false
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: caughtUpGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        if (params?.sourceRef === otherGroup.sourceRef) {
          return makeAroundPage(otherGroup, [makeMessage(10, 'other-chat-msg')], {
            newerHasMore: false,
            newerCursor: 'after-10',
            windowTokens: ['tok-other'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        const reqMode = params?.cursor?.unified?.mode ?? 'initial'
        if (!revoked && reqMode === 'initial') {
          return makeAroundPage(caughtUpGroup, [makeMessage(100, 'secret-group-body-100'), makeMessage(101)], {
            newerHasMore: false,
            newerCursor: 'after-101',
            windowTokens: ['tok-revoked-1'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        timelineModesSeen.push(reqMode)
        if (reqMode === 'newer' || reqMode === 'refresh' || reqMode === 'initial') {
          throw new ArkmeClientError({ code: 'arkme-code-2001', message: '你已不在该群聊中', retryable: false })
        }
        throw new Error(`unexpected timeline mode: ${reqMode}`)
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    body.scrollTop = 1000
    body.ownerDocument.hasFocus = () => true
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('secret-group-body-100')

    // Switch away to another conversation, then membership is revoked while latestSequence advances to 102.
    await act(async () => {
      arkmeUi.selectSource(otherGroup)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    revoked = true
    await act(async () => {
      arkmeChatDirectory.publish([{ ...caughtUpGroup, latestSequence: 102 }, otherGroup])
      arkmeUi.selectSource({ ...caughtUpGroup, latestSequence: 102 })
      await new Promise(resolve => setTimeout(resolve, 80))
    })

    // Foreground-entry `mode=newer` 2001 revokes the cached chat window directly without extra round-trip.
    expect(timelineModesSeen).toEqual(['newer'])
    expect(renderedText(renderer!.toJSON())).not.toContain('secret-group-body-100')
    expect(renderedText(renderer!.toJSON())).toContain('你已不在该群聊中')
  })

  it('does not deadlock loadingNewer when an in-flight newer page is aborted by a failing conversation target locate (R1-003)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeReadTimeoutError } = await import('../../src/client/read-deadline.js')
    const firstNewerDeferred = deferred<ReturnType<typeof makeAroundPage>>()
    let firstNewerSignal: AbortSignal | undefined
    let aroundCalls = 0
    let newerCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        aroundCalls += 1
        if (aroundCalls === 1) {
          return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
            newerHasMore: true,
            newerCursor: 'after-101',
            windowTokens: ['tok-around-initial'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        // Second locate fails after aborting in-flight newer paging and incrementing windowRevision!
        throw new ArkmeReadTimeoutError('locate failed')
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        if (newerCalls === 1) {
          firstNewerSignal = signal
          return firstNewerDeferred.promise
        }
        return makeAroundPage(group, [makeMessage(102, 'resumed-after-locate-fail-102')], {
          newerHasMore: true,
          newerCursor: 'after-102',
          windowTokens: ['tok-newer-102'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // 1. Start an in-flight bottom newer page.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(newerCalls).toBe(1)
    expect(firstNewerSignal?.aborted).toBe(false)

    // 2. User triggers another search/calendar locate while newer is in flight -> aborts newer, bumps windowRevision, and fails.
    await act(async () => {
      arkmeUi.showConversationTarget(group, 'msg-50', 1_700_000_050_000, 7)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(firstNewerSignal?.aborted).toBe(true)
    await act(async () => {
      const abortErr = new Error('aborted')
      abortErr.name = 'AbortError'
      firstNewerDeferred.reject(abortErr)
      await new Promise(resolve => setTimeout(resolve, 30))
    })

    // 3. Bottom newer paging must NOT be deadlocked by stale loadingNewer=true; intersecting bottom loads msg-102 cleanly.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(newerCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-102' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('resumed-after-locate-fail-102')
  })

  it('clears revoked group window immediately when history mode=newer paging returns arkme-code-2001 (R1-001/R1-006)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100, 'revoked-history-100'), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-revoked'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        throw new ArkmeClientError({ code: 'arkme-code-2001', message: '你已不在该群聊中', retryable: false })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('revoked-history-100')

    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    const text = renderedText(renderer!.toJSON())
    expect(text).not.toContain('revoked-history-100')
    expect(text).toContain('你已不在该群聊中')
    expect(text).not.toContain('重试加载')
  })

  it('commits fresh private-chat window, restores anchor viewport, and continues paging with fresh cursor after world_public subscription scope change (R1-002/R1-003)', async () => {
    const privateChat: ArkmeSourceItem = {
      sourceRef: 'source-private-world',
      sourceKey: 'private_chat:peer-9',
      kind: 'private_chat',
      displayName: '私聊好友',
      latestPreview: '最新消息',
      activeAtMillis: 1_700_000_999_000,
      unreadCount: 0,
      latestSequence: 120,
      readSequence: 100,
    }
    arkmeChatDirectory.publish([privateChat])
    arkmeUi.showConversationTarget(privateChat, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const worldCard: ArkmeUnifiedTimelineEvent = {
      kind: 'world-public',
      eventId: 'world-private-100',
      source: 'world_public',
      occurredAtMillis: 1_700_000_100_500,
      orderTie: 'world-private-100',
      windowToken: 'tok-private-old',
      contentStatus: 'available',
      recordRef: 'rec-private-world',
      authorName: '好友公开快记',
    }
    const newerCursorsSeen: string[] = []
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: privateChat, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(privateChat, [makeMessage(99), makeMessage(100, 'private-100'), makeMessage(101, 'private-101')], {
          newerHasMore: true,
          newerCursor: 'expired-cursor-101',
          windowTokens: ['tok-private-old'],
          extraEvents: [worldCard],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        const cursor = String(params.cursor.unified.cursor)
        newerCursorsSeen.push(cursor)
        if (cursor === 'expired-cursor-101') {
          throw new ArkmeClientError({ code: 'chat-timeline-window-invalid', message: 'subscription scope changed', retryable: false })
        }
        return makeAroundPage(privateChat, [makeMessage(103, 'fresh-page-103')], {
          newerHasMore: false,
          newerCursor: 'fresh-cursor-103',
          windowTokens: ['tok-private-103'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'around') {
        // Subscription scope removed worldCard; server returns valid messages + fresh newerCursor.
        return makeAroundPage(privateChat, [makeMessage(100, 'private-100'), makeMessage(101, 'private-101'), makeMessage(102, 'rebuilt-102')], {
          newerHasMore: true,
          newerCursor: 'fresh-cursor-102',
          windowTokens: ['tok-private-rebuilt'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    let aroundResolved = false
    let capturedPreCommitOffset = false
    const neighborRow = {
      dataset: { arkmeConversationRow: 'message:msg-101', arkmeMessageItemUid: 'msg-101', arkmeRecordOwnerUserId: '7' },
      classList: { add: () => {}, remove: () => {} },
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      getBoundingClientRect: () => {
        if (aroundResolved && capturedPreCommitOffset) return { top: 60, bottom: 120, height: 60 }
        if (aroundResolved) capturedPreCommitOffset = true
        return { top: 180, bottom: 240, height: 60 }
      },
      querySelector: () => null,
    }
    const worldRow = {
      dataset: { arkmeConversationRow: 'world-private-100' },
      getBoundingClientRect: () => ({ top: 40, bottom: 100, height: 60 }),
    }
    const body = createBodyMock()
    body.scrollTop = 300
    body.scrollHeight = 2000

    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('发到了世界')

    // User has world-private-100 at top=40 and neighbor msg-101 at top=180 in view when newer paging hits window-invalid.
    body.querySelectorAll = () => [worldRow, neighborRow] as any
    // After the rebuilt around window resolves, pre-commit fallbackOffset reads msg-101 at top=180,
    // and post-commit layout (world-private-100 dropped) shifts msg-101 up to top=60.
    const origMock = state.callArkme.getMockImplementation()!
    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      const result = await origMock(operation, params, signal)
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'around') {
        aroundResolved = true
      }
      return result
    })

    // 1. Paging newer with expired cursor hits chat-timeline-window-invalid -> rebuilds around neighbor msg-101,
    // commits fresh window (dropping filtered worldCard), and restores anchor viewport (900 + (60 - 180) = 780)!
    body.scrollTop = 900
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(renderedText(renderer!.toJSON())).toContain('rebuilt-102')
    expect(renderedText(renderer!.toJSON())).not.toContain('发到了世界')
    // Viewport restore ran for the rebuilt window using neighbor msg-101's pre-rebuild offset (180 -> 60 => 780).
    expect(body.scrollTop).toBe(780)

    // 2. Subsequent newer paging MUST use the fresh cursor (never stuck retrying expired-cursor-101).
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(newerCursorsSeen).toEqual(['expired-cursor-101', 'fresh-cursor-102'])
    expect(renderedText(renderer!.toJSON())).toContain('fresh-page-103')
  })

  it('preserves cached chat window when around recovery after chat-timeline-window-invalid returns arkme-code-2001 for a deleted anchor message', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100, 'preserved-anchor-100'), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'expired-cursor-del',
          windowTokens: ['tok-del-old'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        throw new ArkmeClientError({ code: 'chat-timeline-window-invalid', message: 'window expired', retryable: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'around') {
        throw new ArkmeClientError({ code: 'arkme-code-2001', message: '记录不存在', retryable: false })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('preserved-anchor-100')

    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    // A 2001 from mode=around recovery means the anchor message disappeared, NOT group revocation.
    expect(renderedText(renderer!.toJSON())).toContain('preserved-anchor-100')
    expect(renderedText(renderer!.toJSON())).toContain('重试加载')
  })

  it('schedules a coalesced follow-up refresh when foreground-entry tail check hits a transient failure with no further realtime events (R1-004/R2-006)', async () => {
    const caughtUpGroup: ArkmeSourceItem = { ...group, latestSequence: 101, unreadCount: 0, readSequence: 101 }
    const otherGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-other-tail',
      sourceKey: 'chat:group-other-tail',
      displayName: '其他群',
      latestSequence: 10,
      unreadCount: 0,
      readSequence: 10,
    }
    arkmeChatDirectory.publish([caughtUpGroup, otherGroup])
    arkmeUi.selectSource(caughtUpGroup)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    let transientDown = true
    let newerTailCalls = 0
    let scheduledRefreshCalls = 0
    let initialized = false
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: caughtUpGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        if (params?.sourceRef === otherGroup.sourceRef) {
          return makeAroundPage(otherGroup, [makeMessage(10, 'other-msg')], {
            newerHasMore: false, newerCursor: 'after-10', windowTokens: ['tok-other'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        const reqMode = params?.cursor?.unified?.mode ?? 'initial'
        if (!initialized && reqMode === 'initial') {
          initialized = true
          return makeAroundPage(caughtUpGroup, [makeMessage(100, 'cached-100'), makeMessage(101, 'cached-101')], {
            newerHasMore: false, newerCursor: 'after-101', windowTokens: ['tok-cached-101'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        if (reqMode === 'newer') {
          newerTailCalls += 1
          if (transientDown) {
            // Non-retryable client network error exhausts loadTimeline immediately (does not succeed inside retryArkmeRead).
            throw new ArkmeClientError({ code: 'arkme-read-exhausted', message: 'upstream down', retryable: true })
          }
        }
        scheduledRefreshCalls += 1
        return makeAroundPage(caughtUpGroup, [makeMessage(100, 'cached-100'), makeMessage(101, 'cached-101'), makeMessage(102, 'recovered-gap-102')], {
          newerHasMore: false, newerCursor: 'after-102', windowTokens: ['tok-recovered-102'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    body.scrollTop = 1000
    body.ownerDocument.hasFocus = () => true
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    await act(async () => {
      arkmeUi.selectSource(otherGroup)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Re-enter with sequenceGap=1 while upstream is down -> foreground tail fails out of loadTimeline,
    // keeps cached rows visible, and schedules coalesced 1000ms refresh without needing realtime events.
    await act(async () => {
      arkmeChatDirectory.publish([{ ...caughtUpGroup, latestSequence: 102 }, otherGroup])
      arkmeUi.selectSource({ ...caughtUpGroup, latestSequence: 102 })
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    expect(newerTailCalls).toBeGreaterThanOrEqual(1)
    expect(scheduledRefreshCalls).toBe(0)
    expect(renderedText(renderer!.toJSON())).toContain('cached-100')
    expect(renderedText(renderer!.toJSON())).not.toContain('recovered-gap-102')

    // Upstream recovers with zero further realtime events; only the 1000ms scheduled refresh fetches msg-102.
    transientDown = false
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1150)) })
    expect(scheduledRefreshCalls).toBe(1)
    expect(renderedText(renderer!.toJSON())).toContain('recovered-gap-102')
  })

  it('retries member-profile compensation when first refresh also times out, hydrates real name on recovery, and stays bounded (R1-005/R2-003)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const makeJoinNotice = (name: string): ArkmeUnifiedTimelineEvent => ({
      kind: 'member-join',
      eventId: 'join-102',
      source: 'group_metadata',
      occurredAtMillis: 1_700_000_102_000,
      orderTie: 'join-102',
      windowToken: 'tok-join-102',
      contentStatus: 'available',
      item: {
        eventId: 'join-102',
        action: 'join',
        occurredAtMillis: 1_700_000_102_000,
        invitees: [{ displayName: name, isSelf: false }],
      },
    })

    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-join'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        // Direct newer timed out its 30ms member-join profile budget -> returns generic name + memberProfilesPending=true.
        return makeAroundPage(group, [makeMessage(102)], {
          newerHasMore: true,
          newerCursor: 'after-102',
          windowTokens: ['tok-newer-stale-join'],
          extraEvents: [makeJoinNotice('群成员')],
          cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (refreshCalls === 1) {
          // First 400ms compensation refresh ALSO times out -> keeps memberProfilesPending=true so a 2nd bounded retry runs!
          return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102)], {
            newerHasMore: true,
            newerCursor: 'after-102',
            windowTokens: ['tok-refreshed-still-pending'],
            extraEvents: [makeJoinNotice('群成员')],
            cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
          })
        }
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102)], {
          newerHasMore: true,
          newerCursor: 'after-102',
          windowTokens: ['tok-refreshed-hydrated-join'],
          extraEvents: [makeJoinNotice('Alice')],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(renderedText(renderer!.toJSON())).toContain('群成员')

    // 1st compensation refresh runs at ~250ms (still timed out), 2nd runs at ~500ms and hydrates 'Alice'.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)) })
    expect(refreshCalls).toBe(2)
    expect(renderedText(renderer!.toJSON())).toContain('Alice')
    // No further retries after hydration succeeds.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
    expect(refreshCalls).toBe(2)
  })

  it('does not trigger extra full-window refresh for ordinary auxiliary source gaps on mode=newer and bounds member-profile retries across cursor changes (R2-003)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    let newerPage = 0
    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-gap-only'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerPage += 1
        if (newerPage === 1) {
          // Auxiliary source gap ONLY (cache.stale=true, NO memberProfilesPending) -> must NOT schedule full-window refresh!
          return makeAroundPage(group, [makeMessage(102)], {
            newerHasMore: true,
            newerCursor: 'after-102',
            windowTokens: ['tok-gap-102'],
            teamMembershipStatus: 'gap',
            cache: { origin: 'network', persistence: 'committed', stale: true },
          })
        }
        // Subsequent pages have persistent memberProfilesPending across changing cursors -> budget must NOT reset per cursor.
        return makeAroundPage(group, [makeMessage(101 + newerPage)], {
          newerHasMore: true,
          newerCursor: `after-${101 + newerPage}`,
          windowTokens: [`tok-pending-${101 + newerPage}`],
          cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102), makeMessage(103)], {
          newerHasMore: true,
          newerCursor: `after-${101 + newerPage}`,
          windowTokens: [`tok-refresh-pending-${refreshCalls}`],
          cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Page 1: ordinary auxiliary source gap (no memberProfilesPending) -> zero full-window refresh.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(newerPage).toBe(1)
    expect(refreshCalls).toBe(0)

    // Pages 2, 3, 4: changing cursors all return memberProfilesPending=true -> shared retry key caps total refreshes at <= 2!
    for (let step = 0; step < 3; step += 1) {
      await act(async () => {
        newerObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
        newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
        await new Promise(resolve => setTimeout(resolve, 350))
      })
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
    expect(newerPage).toBeGreaterThanOrEqual(4)
    expect(refreshCalls).toBeLessThanOrEqual(2)
  })

  it('preserves user scroll position made while around recovery is in flight instead of yanking back to pre-request anchor (R2-002)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const aroundPending = deferred<ReturnType<typeof makeAroundPage>>()
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100, 'pre-scroll-100'), makeMessage(101, 'in-flight-scroll-101')], {
          newerHasMore: true,
          newerCursor: 'expired-cursor-scroll',
          windowTokens: ['tok-scroll-old'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        throw new ArkmeClientError({ code: 'chat-timeline-window-invalid', message: 'window expired', retryable: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'around') {
        return aroundPending.promise
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    let row100Top = 40
    let row101Top = 200
    const row100 = {
      dataset: { arkmeConversationRow: 'message:msg-100', arkmeMessageItemUid: 'msg-100', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: row100Top, bottom: row100Top + 60, height: 60 }),
    }
    const row101 = {
      dataset: { arkmeConversationRow: 'message:msg-101', arkmeMessageItemUid: 'msg-101', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: row101Top, bottom: row101Top + 60, height: 60 }),
    }
    const body = createBodyMock()
    body.scrollTop = 300
    body.scrollHeight = 2000

    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Start newer paging while msg-100 is at top=40 -> triggers delayed around recovery.
    body.querySelectorAll = () => [row100, row101] as any
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 30))
    })

    // While around recovery is still in flight, the user scrolls down so msg-101 is now visible at top=30 (scrollTop=1050).
    body.scrollTop = 1050
    row100Top = -120
    row101Top = 30
    body.querySelectorAll = () => [row101] as any

    // Resolve rebuilt around window containing both msg-100 and msg-101 -> must stay anchored on msg-101 at scrollTop=1050!
    await act(async () => {
      aroundPending.resolve(makeAroundPage(group, [makeMessage(100, 'pre-scroll-100'), makeMessage(101, 'in-flight-scroll-101'), makeMessage(102, 'rebuilt-102')], {
        newerHasMore: true,
        newerCursor: 'fresh-cursor-scroll',
        windowTokens: ['tok-scroll-rebuilt'],
        cache: { origin: 'network', persistence: 'committed', stale: false },
      }))
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(renderedText(renderer!.toJSON())).toContain('rebuilt-102')
    expect(body.scrollTop).toBe(1050)
  })

  it('preserves cached window instead of dropping visible world_public card when around rebuild omits it due to transient source gap (R2-004)', async () => {
    const privateChat: ArkmeSourceItem = {
      sourceRef: 'source-private-gap',
      sourceKey: 'private_chat:peer-gap',
      kind: 'private_chat',
      displayName: '私聊好友Gap',
      latestPreview: '最新消息',
      activeAtMillis: 1_700_000_999_000,
      unreadCount: 0,
      latestSequence: 120,
      readSequence: 100,
    }
    arkmeChatDirectory.publish([privateChat])
    arkmeUi.showConversationTarget(privateChat, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const worldCard: ArkmeUnifiedTimelineEvent = {
      kind: 'world-public',
      eventId: 'world-gap-100',
      source: 'world_public',
      occurredAtMillis: 1_700_000_100_500,
      orderTie: 'world-gap-100',
      windowToken: 'tok-gap-old',
      contentStatus: 'available',
      recordRef: 'rec-gap-world',
      authorName: '好友公开快记',
    }
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: privateChat, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(privateChat, [makeMessage(99), makeMessage(100, 'gap-kept-100'), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'expired-gap-cursor',
          windowTokens: ['tok-gap-old'],
          extraEvents: [worldCard],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        throw new ArkmeClientError({ code: 'chat-timeline-window-invalid', message: 'window invalid', retryable: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'around') {
        // world_public timed out (status='gap'), so card absence is NOT authoritative scope filtering!
        return makeAroundPage(privateChat, [makeMessage(100, 'gap-kept-100'), makeMessage(101), makeMessage(102, 'gap-rebuilt-102')], {
          newerHasMore: true,
          newerCursor: 'fresh-gap-cursor',
          windowTokens: ['tok-gap-rebuilt'],
          worldPublicStatus: 'gap',
          cache: { origin: 'network', persistence: 'committed', stale: true },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('发到了世界')

    body.querySelectorAll = () => [{
      dataset: { arkmeConversationRow: 'world-gap-100' },
      getBoundingClientRect: () => ({ top: 40, bottom: 100, height: 60 }),
    }] as any
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    // Existing visible world card MUST be preserved when world_public was only a transient gap.
    expect(renderedText(renderer!.toJSON())).toContain('发到了世界')
    expect(renderedText(renderer!.toJSON())).not.toContain('gap-rebuilt-102')
  })

  it('preserves live recalled-message row and offset when user scrolls to a recalled row while around recovery is in flight (R3-003)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const aroundPending = deferred<ReturnType<typeof makeAroundPage>>()
    const recallNotice: ArkmeUnifiedTimelineEvent = {
      kind: 'notice',
      eventId: 'recall-101',
      source: 'messages',
      occurredAtMillis: 1_700_000_101_000,
      orderTie: '000000000101',
      windowToken: 'tok-recall-old',
      contentStatus: 'available',
      text: '对方撤回了一条消息',
      recall: { own: false, timelineItemKey: 'key-101' },
    }
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100, 'pre-recall-100')], {
          newerHasMore: true,
          newerCursor: 'expired-recall-cursor',
          windowTokens: ['tok-recall-old'],
          extraEvents: [recallNotice],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        throw new ArkmeClientError({ code: 'chat-timeline-window-invalid', message: 'window expired', retryable: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'around') {
        return aroundPending.promise
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const row100 = {
      dataset: { arkmeConversationRow: 'message:msg-100', arkmeMessageItemUid: 'msg-100', arkmeMessageOwnerId: '7' },
      getBoundingClientRect: () => ({ top: 40, bottom: 100, height: 60 }),
    }
    const recallRow = {
      dataset: { arkmeConversationRow: 'message:recall-101' },
      getBoundingClientRect: () => ({ top: 35, bottom: 95, height: 60 }),
    }
    const body = createBodyMock()
    body.scrollTop = 300
    body.scrollHeight = 2000

    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    body.querySelectorAll = () => [row100] as any
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 30))
    })

    // While around recovery is in flight, user scrolls to recalled row (virtual list unmounted row100).
    body.scrollTop = 1120
    body.querySelectorAll = () => [recallRow] as any

    await act(async () => {
      aroundPending.resolve(makeAroundPage(group, [makeMessage(100, 'pre-recall-100'), makeMessage(102, 'rebuilt-after-recall-102')], {
        newerHasMore: true,
        newerCursor: 'fresh-recall-cursor',
        windowTokens: ['tok-recall-rebuilt'],
        extraEvents: [{ ...recallNotice, windowToken: 'tok-recall-rebuilt' }],
        cache: { origin: 'network', persistence: 'committed', stale: false },
      }))
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(renderedText(renderer!.toJSON())).toContain('rebuilt-after-recall-102')
    // Must stay anchored on the recalled message row at scrollTop=1120, NOT yanked back to unmounted row100 (scrollTop=300)!
    expect(body.scrollTop).toBe(1120)
  })

  it('does not reset member-profile compensation retry budget when unrelated clean adjacent pages or scheduler retries interleave with pending pages (R3-004/R4-002)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const { ArkmeClientError } = await import('../../src/client/api.js')
    const makeJoin = (id: string, seq: number): ArkmeUnifiedTimelineEvent => ({
      kind: 'member-join',
      eventId: id,
      source: 'group_metadata',
      occurredAtMillis: 1_700_000_000_000 + seq * 1000,
      orderTie: id,
      windowToken: `tok-${id}`,
      contentStatus: 'available',
      item: { eventId: id, action: 'join', occurredAtMillis: 1_700_000_000_000 + seq * 1000, invitees: [{ displayName: '群成员', isSelf: false }] },
    })

    let newerCall = 0
    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-interleave'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCall += 1
        if (newerCall === 1) {
          return makeAroundPage(group, [makeMessage(102)], {
            newerHasMore: true,
            newerCursor: 'after-102',
            windowTokens: ['tok-102'],
            extraEvents: [makeJoin('join-102', 102)],
            cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
          })
        }
        if (newerCall === 2) {
          // Retryable stale error (host-owned, matching real Host error shape) triggers timelineRefreshScheduler.retry(staleKey),
          // overwriting the scheduler's retryKey slot without retrying inside retryArkmeRead!
          throw new ArkmeClientError({ code: 'chat-timeline-stale', message: 'version race', retryable: true, recovery: { owner: 'host' } })
        }
        if (newerCall === 3) {
          // Unrelated clean newer page with NO member_join events -> must NOT reset the exhausted retry budget!
          return makeAroundPage(group, [makeMessage(103, 'clean-middle-103')], {
            newerHasMore: true,
            newerCursor: 'after-103',
            windowTokens: ['tok-103'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        return makeAroundPage(group, [makeMessage(104)], {
          newerHasMore: true,
          newerCursor: 'after-104',
          windowTokens: ['tok-104'],
          extraEvents: [makeJoin('join-104', 104)],
          cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (refreshCalls <= 2) {
          return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102)], {
            newerHasMore: true,
            newerCursor: 'after-102',
            windowTokens: [`tok-refresh-${refreshCalls}`],
            extraEvents: [makeJoin('join-102', 102)],
            cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
          })
        }
        // Normal scheduler retry refresh runs with group_metadata='gap' so join-102 remains unhydrated without triggering a new member-profile retry.
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101), makeMessage(102)], {
          newerHasMore: true,
          newerCursor: 'after-102',
          windowTokens: [`tok-refresh-${refreshCalls}`],
          extraEvents: [makeJoin('join-102', 102)],
          groupMetadataStatus: 'gap',
          cache: { origin: 'network', persistence: 'committed', stale: true },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // 1. Page 1 hits memberProfilesPending=true and exhausts both bounded compensation refreshes (refreshCalls=2).
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 750))
    })
    expect(refreshCalls).toBe(2)

    // 2. Retryable stale newer page overwrites TimelineRefreshScheduler.retryKey and triggers 1 normal refresh (refreshCalls=3),
    // then clean unrelated newer page 3 merges into the window while join-102 is still unhydrated.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(refreshCalls).toBe(3)
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(renderedText(renderer!.toJSON())).toContain('clean-middle-103')

    // 3. Another pending newer page 4 arrives -> window-owned retry budget MUST stay exhausted (still 3, NEVER reopened!).
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 450))
    })
    expect(newerCall).toBe(4)
    expect(refreshCalls).toBe(3)
  })

  it('schedules bounded member-profile hydration when standalone around target locate returns memberProfilesPending=true with zero invalidations (R3-005)', async () => {
    arkmeChatDirectory.publish([group])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    const makeJoinNotice = (name: string): ArkmeUnifiedTimelineEvent => ({
      kind: 'member-join',
      eventId: 'join-around-100',
      source: 'group_metadata',
      occurredAtMillis: 1_700_000_100_500,
      orderTie: 'join-around-100',
      windowToken: 'tok-around-join-100',
      contentStatus: 'available',
      item: {
        eventId: 'join-around-100',
        action: 'join',
        occurredAtMillis: 1_700_000_100_500,
        invitees: [{ displayName: name, isSelf: false }],
      },
    })

    let refreshCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-pending'],
          extraEvents: [makeJoinNotice('群成员')],
          cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (refreshCalls === 1) {
          return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
            newerHasMore: true,
            newerCursor: 'after-101',
            windowTokens: ['tok-around-still-pending'],
            extraEvents: [makeJoinNotice('群成员')],
            cache: { origin: 'network', persistence: 'deferred', stale: true, memberProfilesPending: true },
          })
        }
        return makeAroundPage(group, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-around-hydrated'],
          extraEvents: [makeJoinNotice('Bob')],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(renderedText(renderer!.toJSON())).toContain('群成员')

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)) })
    expect(refreshCalls).toBe(2)
    expect(renderedText(renderer!.toJSON())).toContain('Bob')
  })

  it('breaks infinite rotating-cursor mode=newer storm, clears unread for inverted display_order_at, and unblocks when seq=51 arrives (R2-F4)', async () => {
    const invertedGroup: ArkmeSourceItem = {
      ...group,
      sourceRef: 'src-group-102',
      sourceKey: 'group_chat:chat_session_102',
      displayName: '新用户群102',
      latestSequence: 50,
      readSequence: 49,
      unreadCount: 1,
    }
    arkmeChatDirectory.publish([invertedGroup])
    arkmeUi.selectSource(invertedGroup)

    let initialCalls = 0
    let newerCalls = 0
    let refreshCalls = 0
    let seq51Published = false
    const markReadSequences: number[] = []
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: invertedGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.mark-read') {
        markReadSequences.push(params.readSequence)
        return {
          effectiveReadSequence: params.readSequence,
          unreadCount: params.readSequence >= (seq51Published ? 51 : 50) ? 0 : 1,
          latestSequence: seq51Published ? 51 : 50,
        }
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        if (seq51Published) {
          return makeAroundPage({ ...invertedGroup, latestSequence: 51 }, [makeMessage(51, 'fresh-normal-51')], {
            newerHasMore: false,
            newerCursor: 'after-51',
            windowTokens: ['tok-newer-51'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        // Server rotates newerCursor with wall-clock `now` on every 0-item response.
        return makeAroundPage(invertedGroup, [], {
          newerHasMore: false,
          newerCursor: `after-now-${newerCalls}`,
          windowTokens: [`tok-newer-${newerCalls}`],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        if (seq51Published) {
          return makeAroundPage({ ...invertedGroup, latestSequence: 51 }, [makeMessage(48), makeMessage(49), makeMessage(51, 'fresh-normal-51')], {
            newerHasMore: false,
            newerCursor: 'after-51',
            windowTokens: ['tok-refresh-51'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        return makeAroundPage(invertedGroup, [makeMessage(48), makeMessage(49)], {
          newerHasMore: false,
          newerCursor: `after-refresh-${refreshCalls}`,
          windowTokens: [`tok-refresh-${refreshCalls}`],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && params?.cursor === undefined) {
        initialCalls += 1
        if (seq51Published) {
          return makeAroundPage({ ...invertedGroup, latestSequence: 51 }, [makeMessage(48), makeMessage(49), makeMessage(51, 'fresh-normal-51')], {
            newerHasMore: false,
            newerCursor: 'after-51',
            windowTokens: ['tok-initial-51'],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        return makeAroundPage(invertedGroup, [makeMessage(48), makeMessage(49)], {
          newerHasMore: false,
          newerCursor: `after-initial-${initialCalls}`,
          windowTokens: [`tok-initial-102-${initialCalls}`],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation} (${JSON.stringify(params)})`)
    })

    const body = createBodyMock()
    body.ownerDocument.hasFocus = () => true
    body.scrollTop = 1000
    body.scrollHeight = 1600
    body.clientHeight = 600
    body.querySelectorAll = () => [{
      dataset: {
        arkmeConversationRow: 'message:msg-49',
        arkmeMessageItemUid: 'msg-49',
        arkmeRecordOwnerUserId: '7',
        arkmeReadSequence: '49',
      },
      classList: { add: () => {}, remove: () => {} },
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      getBoundingClientRect: () => ({ top: 200, bottom: 260, height: 60 }),
      querySelector: () => null,
    }]
    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    // Trigger bottom intersection -> 1 bounded newer + 1 250ms catchup latest refresh -> latches tail exhausted.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })

    const callsAfterLatch = { initialCalls, newerCalls, refreshCalls }
    // Repeated intersections after exhaustion must NOT trigger ANY more newer/refresh/initial requests.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        newerObservers.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
        await new Promise(resolve => setTimeout(resolve, 40))
      })
    }

    expect(newerCalls).toBe(1)
    expect(initialCalls + refreshCalls).toBe(2) // 1 initial mount + 1 250ms catchup refresh
    expect({ initialCalls, newerCalls, refreshCalls }).toEqual(callsAfterLatch)
    expect(markReadSequences).toContain(50)

    // When a real new message seq=51 arrives, exhaustion automatically unblocks and fetches msg-51!
    seq51Published = true
    await act(async () => {
      arkmeChatDirectory.publish([{ ...invertedGroup, latestSequence: 51, readSequence: 50, unreadCount: 1 }])
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await act(async () => {
      newerObservers.at(-1)?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-51' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('fresh-normal-51')
  })

  it('preserves manual continue and refuses exhausted-tail absorption on around-origin lagging window with rotating cursor (R2-F5)', async () => {
    const laggingAroundGroup: ArkmeSourceItem = {
      ...group,
      latestSequence: 105,
      readSequence: 101,
      unreadCount: 4,
    }
    arkmeChatDirectory.publish([laggingAroundGroup])
    arkmeUi.showConversationTarget(laggingAroundGroup, 'msg-100', 1_700_000_100_000, 7)

    let newerCalls = 0
    let refreshCalls = 0
    let serverCaughtUp = false
    const markReadSequences: number[] = []
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: laggingAroundGroup, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.mark-read') {
        markReadSequences.push(params.readSequence)
        return { effectiveReadSequence: params.readSequence, unreadCount: 4, latestSequence: 105 }
      }
      if (operation === 'source.timeline-around') {
        return makeAroundPage(laggingAroundGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: true,
          newerCursor: 'after-101',
          windowTokens: ['tok-rot-around'],
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        if (!serverCaughtUp) {
          // Cursor rotates with wall-clock `now` even though server still hasn't returned seq 105.
          return makeAroundPage(laggingAroundGroup, [], {
            newerHasMore: false,
            newerCursor: `after-rot-now-${newerCalls}`,
            windowTokens: [`tok-rot-newer-${newerCalls}`],
            cache: { origin: 'network', persistence: 'committed', stale: false },
          })
        }
        return makeAroundPage(laggingAroundGroup, [makeMessage(105, 'around-caught-up-105')], {
          newerHasMore: false,
          newerCursor: 'after-105',
          windowTokens: ['tok-rot-105'],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      if (operation === 'source.timeline' && (params?.cursor?.unified?.mode === 'refresh' || params?.cursor === undefined)) {
        refreshCalls += 1
        return makeAroundPage(laggingAroundGroup, [makeMessage(99), makeMessage(100), makeMessage(101)], {
          newerHasMore: false,
          newerCursor: `after-rot-refresh-${refreshCalls}`,
          windowTokens: [`tok-rot-refresh-${refreshCalls}`],
          cache: { origin: 'network', persistence: 'committed', stale: false },
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const body = createBodyMock()
    body.ownerDocument.hasFocus = () => true
    body.scrollTop = 1000
    body.scrollHeight = 1600
    body.clientHeight = 600

    await act(async () => {
      renderer = mountSurface(body)
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    // First bottom intersection promotes around -> latest with rotating cursor; bounded catchup runs.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })

    // Must NOT absorb seq 105 (around-origin protected!) and must NOT latch exhausted;
    // subsequent bottom intersections hit no-growth pause and expose manual continue.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        newerObservers.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    expect(markReadSequences).not.toContain(105)
    expect(refreshCalls).toBeGreaterThanOrEqual(1)
    const pausedBanner = renderer!.root.findByProps({ 'data-arkme-newer-paused': true })
    const continueButton = pausedBanner.findByType('button')

    // Manual continue works and loads seq 105 once server catches up.
    serverCaughtUp = true
    await act(async () => {
      continueButton.props.onClick()
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'msg-105' })).toHaveLength(1)
  })
})
