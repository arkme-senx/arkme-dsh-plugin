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
import { ArkmeReadTimeoutError, withArkmeReadDeadline } from '../../src/client/read-deadline.js'
import { ArkmeRequestQueueOverflowError } from '../../src/request-coordinator.js'
import { createArkmeSdk, type ArkmeSdkTransportOptions } from '../../src/sdk/index.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import {
  arkmeChatDirectory,
  arkmeChatTimelineDelta,
  arkmeInterwovenInvalidation,
} from '../../src/client/chat-directory-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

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

function makeJoinEvent(eventId: string, displayName: string): ArkmeUnifiedTimelineEvent {
  return {
    kind: 'member-join',
    eventId,
    source: 'group_metadata',
    occurredAtMillis: 1_700_000_100_500,
    orderTie: eventId,
    windowToken: 'tok-window',
    contentStatus: 'available',
    item: { eventId, action: 'join', occurredAtMillis: 1_700_000_100_500, invitees: [{ displayName, isSelf: false }] },
  }
}

function makePage(
  source: ArkmeSourceItem,
  items: ArkmeTimelineItem[],
  opts: {
    extraEvents?: ArkmeUnifiedTimelineEvent[]
    teamMembershipStatus?: 'ready' | 'gap'
    memberProfilesPending?: boolean
    stale?: boolean
    olderHasMore?: boolean
    olderCursor?: string
    newerHasMore?: boolean
    newerCursor?: string
    windowToken?: string
  },
) {
  const extraEvents = opts.extraEvents ?? []
  const teamMembershipStatus = opts.teamMembershipStatus ?? 'ready'
  const windowToken = opts.windowToken ?? 'tok-window'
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
        windowToken,
        contentStatus: 'available' as const,
        item: { ...item, timelineEventId: item.itemUid },
      })),
      ...extraEvents,
    ],
    sources: CHAT_TIMELINE_SOURCES.map(src => ({
      source: src,
      status: src === 'team_membership' ? teamMembershipStatus : 'ready' as const,
      itemCount: src === 'messages' ? items.length : src === 'group_metadata' ? extraEvents.length : 0,
    })),
    complete: teamMembershipStatus === 'ready',
    windowTokens: [windowToken],
    hasMore: olderHasMore,
    olderHasMore,
    ...(opts.olderCursor ? { olderCursor: opts.olderCursor } : {}),
    newerHasMore: opts.newerHasMore ?? false,
    ...(opts.newerCursor ? { newerCursor: opts.newerCursor } : {}),
  }
  return {
    source,
    items,
    unified,
    cache: {
      origin: 'network' as const,
      persistence: opts.memberProfilesPending ? 'deferred' as const : 'committed' as const,
      stale: opts.stale ?? (opts.memberProfilesPending === true || teamMembershipStatus === 'gap'),
      ...(opts.memberProfilesPending ? { memberProfilesPending: true } : {}),
    },
    anchorItemUid: items[0]?.itemUid ?? '',
    anchorIndex: 0,
    anchorSequence: items[0]?.sequence ?? 0,
    hasMore: olderHasMore,
    olderHasMore,
    ...(opts.olderCursor ? { olderCursor: { unified: { mode: 'older' as const, cursor: opts.olderCursor } }, nextCursor: { unified: { mode: 'older' as const, cursor: opts.olderCursor } } } : {}),
    newerHasMore: opts.newerHasMore ?? false,
    ...(opts.newerCursor ? { newerCursor: { unified: { mode: 'newer' as const, cursor: opts.newerCursor } } } : {}),
  }
}

describe('ArkmeSurface member-profile compensation retry budget (R5-003)', () => {
  const group: ArkmeSourceItem = {
    sourceRef: 'source-group-member-budget',
    sourceKey: 'chat:group-member-budget',
    kind: 'group_chat',
    displayName: '成员资料预算测试群',
    latestPreview: '最新消息',
    activeAtMillis: 1_700_000_999_000,
    unreadCount: 0,
    latestSequence: 100,
    readSequence: 100,
  }

  let renderer: ReactTestRenderer | undefined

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
    const makeLocatedRow = (uid: string, seq: string) => ({
      dataset: {
        arkmeConversationRow: `message:${uid}`,
        arkmeMessageItemUid: uid,
        arkmeRecordOwnerUserId: '7',
        arkmeReadSequence: seq,
      },
      classList: { add: () => {}, remove: () => {} },
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      getBoundingClientRect: () => ({ top: 200, bottom: 260, height: 60 }),
      querySelector: () => null,
    })
    const row50 = makeLocatedRow('msg-50', '50')
    const row100 = makeLocatedRow('msg-100', '100')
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
      querySelector: (selector: string) => selector.includes('msg-50') ? row50 : selector.includes('msg-100') ? row100 : null,
      querySelectorAll: () => [row50, row100],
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
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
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
    arkmeChatDirectory.publish([group])
  })

  afterEach(async () => {
    if (renderer !== undefined) {
      await act(async () => { renderer?.unmount() })
    }
    renderer = undefined
    arkmeUi.showLogin()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  function mountSurface() {
    const body = createBodyMock()
    return create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body'
        ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1
          ? {}
          : null,
    })
  }

  it('does not burn member-profile budget while normal reconcile retries run, and still schedules up to 2 member-profile retries once normal reconcile exhausts (R5-003)', async () => {
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)
    let refreshCalls = 0
    const pendingJoin = makeJoinEvent('join-r5-003-reconcile', '群成员')
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makePage(group, [makeMessage(100)], { stale: false })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        // Every refresh has BOTH team_membership=gap (so normal reconcile retries run first) AND memberProfilesPending=true:
        // - Refresh #1 (triggered by interwoven invalidation debounce) -> normal retry #1 (member budget 0/2)
        // - Refresh #2 (normal retry #1) -> normal retry #2 (member budget 0/2)
        // - Refresh #3 (normal retry #2) -> normal retry returns false -> member retry #1 (1/2)
        // - Refresh #4 (member retry #1) -> normal retry returns false -> member retry #2 (2/2)
        // - Refresh #5 (member retry #2) -> both budgets exhausted -> stops cleanly at 5!
        return makePage(group, [makeMessage(100)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          teamMembershipStatus: 'gap',
          stale: true,
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(refreshCalls).toBe(0)

    await act(async () => {
      arkmeInterwovenInvalidation.invalidate(group.sourceKey!, undefined, false, 'team-group-event')
    })

    // Flush the 250ms interwoven debounce state update so Refresh #1 dispatches.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    // Allow 2 normal reconcile retries + 2 member-profile retries (250ms each) + settle buffer.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1500))
    })

    expect(refreshCalls).toBe(5)
  })

  it('does not burn member-profile retry budget on standalone around when aroundNeedsRefresh already dispatches a refresh (R5-003)', async () => {
    // Delta window invalidation makes aroundNeedsRefresh=true without scheduling a second interwoven debounce timer.
    arkmeChatTimelineDelta.invalidateWindows([group.sourceKey!])
    arkmeUi.showConversationTarget(group, 'msg-100', 1_700_000_100_000, 7)

    let refreshCalls = 0
    const pendingJoin = makeJoinEvent('join-r5-003-around', '群成员')
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        // Standalone around returns memberProfilesPending=true while aroundNeedsRefresh=true:
        // aroundNeedsRefresh triggers Refresh #1, so member-profile budget MUST remain 0/2.
        return makePage(group, [makeMessage(100)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        // Refresh #1..#5: 1 aroundNeedsRefresh + 2 normal delta reconcile retries + 2 member-profile retries = 5 total.
        // If standalone around had prematurely consumed 1 member-profile slot, refreshCalls would only reach 4.
        return makePage(group, [makeMessage(100)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1800))
    })

    expect(refreshCalls).toBe(5)
  })

  it('consumes only one retry slot when concurrent older and newer pages coalesce into a single refresh, allowing a second compensation retry if the first times out (R6-003)', async () => {
    const olderObservers: IntersectionObserverCallback[] = []
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })

    arkmeUi.showConversationTarget(group, 'msg-50', 1_700_000_050_000, 7)

    const olderGate = Promise.withResolvers<ReturnType<typeof makePage>>()
    const newerGate = Promise.withResolvers<ReturnType<typeof makePage>>()
    let olderCalls = 0
    let newerCalls = 0
    let refreshCalls = 0
    const olderJoinPending = makeJoinEvent('join-r6-003-older', '群成员')
    const newerJoinPending = makeJoinEvent('join-r6-003-newer', '群成员')

    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makePage(group, [makeMessage(50)], {
          stale: false,
          olderHasMore: true,
          olderCursor: 'cur-older-1',
          newerHasMore: true,
          newerCursor: 'cur-newer-1',
          windowToken: 'tok-around',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        olderCalls += 1
        return await olderGate.promise
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        return await newerGate.promise
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        // Both compensation refreshes time out:
        // - Coalesced Refresh #1 consumes 1/2 -> times out -> schedules Refresh #2
        // - Refresh #2 consumes 2/2 -> times out -> stops cleanly at 2!
        return makePage(group, [makeMessage(49), makeMessage(50), makeMessage(51)], {
          extraEvents: [olderJoinPending, newerJoinPending],
          memberProfilesPending: true,
          stale: true,
          olderHasMore: false,
          newerHasMore: true,
          newerCursor: 'cur-newer-2',
          windowToken: 'tok-around',
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    expect(newerObservers.length).toBeGreaterThanOrEqual(1)
    // Trigger concurrent older and newer pagination simultaneously via both sentinels.
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(olderCalls).toBe(1)
    expect(newerCalls).toBe(1)

    // Both pages resolve with memberProfilesPending=true and coalesce into a single scheduled refresh.
    await act(async () => {
      olderGate.resolve(makePage(group, [makeMessage(49)], {
        extraEvents: [olderJoinPending],
        memberProfilesPending: true,
        stale: true,
        olderHasMore: false,
        windowToken: 'tok-older',
      }))
      newerGate.resolve(makePage(group, [makeMessage(51)], {
        extraEvents: [newerJoinPending],
        memberProfilesPending: true,
        stale: true,
        newerHasMore: true,
        newerCursor: 'cur-newer-2',
        windowToken: 'tok-newer',
      }))
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Wait for Refresh #1 (after 250ms) and Refresh #2 (after another 250ms) + settle buffer.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 900))
    })

    // Previously both older & newer eagerly burned 1 retry each (2/2) for one coalesced refresh, leaving refreshCalls === 1.
    // Now the coalesced refresh burns 1/2 on dispatch, so a timeout still triggers the 2nd retry and stops cleanly at 2!
    expect(refreshCalls).toBe(2)
  })

  it('does not burn member-profile budget when the client goes offline before the scheduled timer fires (R7-003)', async () => {
    const olderObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    let isOnline = true
    vi.stubGlobal('navigator', { get onLine() { return isOnline } })

    arkmeUi.showConversationTarget(group, 'msg-50', 1_700_000_050_000, 7)

    let refreshCalls = 0
    const pendingJoin = makeJoinEvent('join-r7-003-offline', '群成员')
    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makePage(group, [makeMessage(50)], {
          stale: false,
          olderHasMore: true,
          olderCursor: 'cur-older-offline',
          newerHasMore: true,
          newerCursor: 'cur-newer-offline',
          windowToken: 'tok-around-offline',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        return makePage(group, [makeMessage(49)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
          olderHasMore: false,
          windowToken: 'tok-older-offline',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        return makePage(group, [makeMessage(49), makeMessage(50)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
          olderHasMore: false,
          newerHasMore: true,
          newerCursor: 'cur-newer-offline',
          windowToken: 'tok-around-offline',
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    // Trigger older page with memberProfilesPending=true -> queues 250ms member-profile timer.
    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Client goes offline BEFORE the 250ms timer fires -> early offline return MUST NOT dispatch or burn a retry slot!
    isOnline = false
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(refreshCalls).toBe(0)

    // Client comes back online -> online recovery refresh (#1, reason='other', budget still 0/2) times out,
    // followed by the full 2 member-profile retries (#2 and #3), stopping cleanly at 3!
    isOnline = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await new Promise(resolve => setTimeout(resolve, 1100))
    })
    expect(refreshCalls).toBe(3)
  })

  it('keeps ordinary reconcile priority when one side queues reconcile retry before the other side registers member-profile compensation (R7-003)', async () => {
    const olderObservers: IntersectionObserverCallback[] = []
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })

    arkmeUi.showConversationTarget(group, 'msg-50', 1_700_000_050_000, 7)

    const olderGate = Promise.withResolvers<ReturnType<typeof makePage>>()
    const newerGate = Promise.withResolvers<ReturnType<typeof makePage>>()
    let refreshCalls = 0
    const pendingJoin = makeJoinEvent('join-r7-003-order', '群成员')

    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makePage(group, [makeMessage(50)], {
          stale: false,
          olderHasMore: true,
          olderCursor: 'cur-older-order',
          newerHasMore: true,
          newerCursor: 'cur-newer-order',
          windowToken: 'tok-around-order',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        return await olderGate.promise
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        return await newerGate.promise
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        refreshCalls += 1
        // Refresh #1: coalesced ordinary catchup queued by older (newer's concurrent member-profile MUST keep reason='other', budget 0/2)
        // Refresh #2: interwoven debounce refresh (budget 0/2)
        // Refresh #3: normal reconcile retry #1 (budget 0/2)
        // Refresh #4: normal reconcile retry #2 (budget 0/2)
        // Refresh #5: member-profile retry #1 (budget 1/2) -> still times out
        // Refresh #6: member-profile retry #2 (budget 2/2) -> hydrates real display name '赵六'!
        const hydrated = refreshCalls >= 6
        return makePage(group, [makeMessage(49), makeMessage(50), makeMessage(51)], {
          extraEvents: [hydrated ? makeJoinEvent('join-r7-003-order', '赵六') : pendingJoin],
          memberProfilesPending: !hydrated,
          teamMembershipStatus: hydrated ? 'ready' : 'gap',
          stale: !hydrated,
          olderHasMore: false,
          newerHasMore: true,
          newerCursor: 'cur-newer-order-2',
          windowToken: 'tok-around-order',
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    expect(olderObservers.length).toBeGreaterThanOrEqual(1)
    expect(newerObservers.length).toBeGreaterThanOrEqual(1)

    // 1. Start older first (before interwoven invalidation so older sees needsPostReadCatchup=true).
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    // 2. Emit an interwoven invalidation (not yet debounced/scheduled), THEN start newer so newer has
    // interwovenStart === latestInterwoven (needsPostReadCatchup=false & shouldRetryAfterPaging=false)
    // and therefore enters `requestMemberProfile` when it finishes!
    await act(async () => {
      arkmeInterwovenInvalidation.invalidate(group.sourceKey!, undefined, false, 'team-group-event')
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    // 3. older resolves FIRST -> queues ordinary catchup refresh (`other`),
    // then newer resolves SECOND -> calls `requestMemberProfile` on the SAME pending timer!
    await act(async () => {
      olderGate.resolve(makePage(group, [makeMessage(49)], {
        stale: false,
        olderHasMore: false,
        windowToken: 'tok-older-order',
      }))
      await new Promise(resolve => setTimeout(resolve, 20))
      newerGate.resolve(makePage(group, [makeMessage(51)], {
        extraEvents: [pendingJoin],
        memberProfilesPending: true,
        stale: true,
        newerHasMore: true,
        newerCursor: 'cur-newer-order-2',
        windowToken: 'tok-newer-order',
      }))
      await new Promise(resolve => setTimeout(resolve, 30))
    })

    // Wait for Refresh #1 (coalesced ordinary catchup) + Refresh #2 (interwoven debounce) + 2 normal reconcile retries + 2 member-profile retries = 6 total.
    // If newer's concurrent member-profile registration had hijacked Refresh #1's reason, Refresh #6 would never fire and '赵六' would stay unhydrated!
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(refreshCalls).toBe(6)
    expect(JSON.stringify(renderer!.toJSON())).toContain('赵六')
  })

  it('does not burn member-profile budget when queued refreshes are preempted/aborted by newer pagination twice, and still executes up to 2 real retries afterwards (R8-001)', async () => {
    const olderObservers: IntersectionObserverCallback[] = []
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })

    arkmeUi.showConversationTarget(group, 'msg-50', 1_700_000_050_000, 7)

    let queuedRefreshAttempts = 0
    let abortedRefreshAttempts = 0
    let completedRefreshAttempts = 0
    let newerCalls = 0
    const pendingJoin = makeJoinEvent('join-r8-001-preempt', '群成员')

    state.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline-around') {
        return makePage(group, [makeMessage(50)], {
          stale: false,
          olderHasMore: true,
          olderCursor: 'cur-older-preempt',
          newerHasMore: true,
          newerCursor: 'cur-newer-preempt-1',
          windowToken: 'tok-around-preempt',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'older') {
        return makePage(group, [makeMessage(49)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
          olderHasMore: false,
          windowToken: 'tok-older-preempt',
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'newer') {
        newerCalls += 1
        return makePage(group, [makeMessage(50 + newerCalls)], {
          stale: false,
          newerHasMore: true,
          newerCursor: `cur-newer-preempt-${newerCalls + 1}`,
          windowToken: `tok-newer-preempt-${newerCalls}`,
        })
      }
      if (operation === 'source.timeline' && params?.cursor?.unified?.mode === 'refresh') {
        queuedRefreshAttempts += 1
        // Simulate first TWO refresh attempts sitting in the browser request queue until preempted/aborted by newer paging!
        if (queuedRefreshAttempts <= 2) {
          return await new Promise<ReturnType<typeof makePage>>((_resolve, reject) => {
            const onAbort = () => {
              abortedRefreshAttempts += 1
              reject(new DOMException('The operation was aborted', 'AbortError'))
            }
            if (signal?.aborted) onAbort()
            else signal?.addEventListener('abort', onAbort, { once: true })
          })
        }
        completedRefreshAttempts += 1
        // Once unpreempted: real attempt #1 times out (budget 1/2), real attempt #2 hydrates '钱七' (budget 2/2)!
        const hydrated = completedRefreshAttempts >= 2
        return makePage(group, [makeMessage(49), makeMessage(50), makeMessage(51), makeMessage(52)], {
          extraEvents: [hydrated ? makeJoinEvent('join-r8-001-preempt', '钱七') : pendingJoin],
          memberProfilesPending: !hydrated,
          stale: !hydrated,
          olderHasMore: false,
          newerHasMore: true,
          newerCursor: 'cur-newer-preempt-3',
          windowToken: 'tok-around-preempt',
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    // 1. older returns memberProfilesPending=true -> schedules member-profile refresh.
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 320))
    })
    expect(queuedRefreshAttempts).toBe(1)

    // 2. Preempt queued refresh #1 via newer paging -> aborted at 0 completed requests, budget remains 0/2!
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 340))
    })
    expect(abortedRefreshAttempts).toBe(1)
    expect(queuedRefreshAttempts).toBe(2)

    // 3. Preempt queued refresh #2 via newer paging -> aborted at 0 completed requests, budget STILL 0/2!
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await new Promise(resolve => setTimeout(resolve, 1000))
    })
    expect(abortedRefreshAttempts).toBe(2)
    // After preemption stops, BOTH real member-profile retries (#1 timeout -> #2 hydrates '钱七') run and stop at 2!
    expect(completedRefreshAttempts).toBe(2)
    expect(JSON.stringify(renderer!.toJSON())).toContain('钱七')
  })

  it('consumes queued other reason on cacheless initial online recovery so subsequent member-profile retries still cap strictly at 2 (R8-001)', async () => {
    let isOnline = false
    vi.stubGlobal('navigator', { get onLine() { return isOnline } })

    arkmeUi.selectSource(group)

    let initialCalls = 0
    let refreshCalls = 0
    const pendingJoin = makeJoinEvent('join-r8-001-initial', '群成员')

    state.callArkme.mockImplementation(async (operation: string, params?: any) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.mode === 'refresh') {
          refreshCalls += 1
          return makePage(group, [makeMessage(100)], {
            extraEvents: [pendingJoin],
            memberProfilesPending: true,
            stale: true,
          })
        }
        initialCalls += 1
        return makePage(group, [makeMessage(100)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    // 1. Open conversation while offline with NO cache -> initial local read misses; conversation stays cacheless.
    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(initialCalls).toBe(0)

    // 2. Client comes online -> online event schedules `other` refresh which takes the cacheless `initial` branch!
    // `initial` MUST consume `other` (leaving reason='none') so the ensuing pure member-profile retries run
    // strictly 2 times (never 3 times from a leaked `other` reason)!
    isOnline = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await new Promise(resolve => setTimeout(resolve, 1100))
    })

    expect(initialCalls).toBe(1)
    expect(refreshCalls).toBe(2)
  })

  it('reports onTransportStart=false on real SDK browser queue overflow, queue cancellation, and queue deadline timeout (R9-003)', async () => {
    const admissionKey = Symbol.for('arkme.browser-loopback-admission.v1')
    const sharedWindow = window as unknown as Record<symbol, unknown>
    const previousPool = sharedWindow[admissionKey]
    const previousLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { origin: 'http://127.0.0.1:4173', protocol: 'http:' },
    })
    delete sharedWindow[admissionKey]

    const inFlightFetches: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
    let fetchCalls = 0
    const sdk = createArkmeSdk({
      route: '/api/arkme',
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls += 1
        const gate = Promise.withResolvers<Response>()
        inFlightFetches.push(gate)
        const onAbort = () => gate.reject(new DOMException('The operation was aborted', 'AbortError'))
        if (init?.signal?.aborted) onAbort()
        else init?.signal?.addEventListener('abort', onAbort, { once: true })
        return await gate.promise
      }) as typeof fetch,
    })

    const fillers: Array<Promise<unknown>> = []
    const fillerControllers: AbortController[] = []
    try {
      // Saturate the 4 active 'image' lane slots + 256 queued entries in runArkmeBrowserRequest.
      for (let i = 0; i < 4 + 256; i += 1) {
        const c = new AbortController()
        fillerControllers.push(c)
        fillers.push(sdk.call('source.timeline', { fill: i }, c.signal).catch(() => undefined))
      }
      await vi.waitFor(() => expect(fetchCalls).toBe(4))

      // 1. Browser queue overflow MUST throw ArkmeRequestQueueOverflowError BEFORE onTransportStart / fetchImpl!
      let overflowEntered = 0
      let overflowStarted = 0
      await expect(sdk.call('source.timeline', { probe: 'overflow' }, undefined, {
        transportLifecycle: {
          onQueueEnter: () => { overflowEntered += 1 },
          onTransportStart: () => { overflowStarted += 1 },
        },
      })).rejects.toBeInstanceOf(ArkmeRequestQueueOverflowError)
      expect(overflowEntered).toBe(1)
      expect(overflowStarted).toBe(0)
      expect(fetchCalls).toBe(4)

      // Free 2 queue slots so we can test queue cancellation and queue deadline timeout while queued behind active fetches.
      fillerControllers[4]!.abort()
      fillerControllers[5]!.abort()
      await Promise.resolve()

      // 2. Queue cancellation MUST abort BEFORE onTransportStart / fetchImpl!
      let cancelEntered = 0
      let cancelStarted = 0
      const cancelController = new AbortController()
      const cancelledCall = sdk.call('source.timeline', { probe: 'cancel' }, cancelController.signal, {
        transportLifecycle: {
          onQueueEnter: () => { cancelEntered += 1 },
          onTransportStart: () => { cancelStarted += 1 },
        },
      })
      cancelController.abort()
      await expect(cancelledCall).rejects.toMatchObject({ name: 'AbortError' })
      expect(cancelEntered).toBe(1)
      expect(cancelStarted).toBe(0)
      expect(fetchCalls).toBe(4)

      // 3. Queue deadline timeout MUST reject with ArkmeReadTimeoutError BEFORE onTransportStart / fetchImpl!
      let timeoutEntered = 0
      let timeoutStarted = 0
      const timeoutController = new AbortController()
      const timedOutCall = withArkmeReadDeadline(
        readSignal => sdk.call('source.timeline', { probe: 'timeout' }, readSignal, {
          transportLifecycle: {
            onQueueEnter: () => { timeoutEntered += 1 },
            onTransportStart: () => { timeoutStarted += 1 },
          },
        }),
        timeoutController.signal,
      )
      timeoutController.abort(new ArkmeReadTimeoutError())
      await expect(timedOutCall).rejects.toBeInstanceOf(ArkmeReadTimeoutError)
      expect(timeoutEntered).toBe(1)
      expect(timeoutStarted).toBe(0)
      expect(fetchCalls).toBe(4)

      // 4. Release all fillers; once queue recovers, a real call fires onTransportStart AND fetchImpl!
      for (const c of fillerControllers) c.abort()
      await Promise.all(fillers)
      const previousCalls = fetchCalls
      let realEntered = 0
      let realStarted = 0
      const realCall = sdk.call('source.timeline', { probe: 'real' }, undefined, {
        transportLifecycle: {
          onQueueEnter: () => { realEntered += 1 },
          onTransportStart: () => { realStarted += 1 },
        },
      })
      await vi.waitFor(() => expect(fetchCalls).toBe(previousCalls + 1))
      inFlightFetches.at(-1)!.resolve(new Response(JSON.stringify({ ok: true, value: { ok: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      await expect(realCall).resolves.toEqual({ ok: 1 })
      expect(realEntered).toBe(1)
      expect(realStarted).toBe(1)
    } finally {
      for (const c of fillerControllers) c.abort()
      await Promise.all(fillers)
      Object.defineProperty(window, 'location', { configurable: true, value: previousLocation })
      if (previousPool === undefined) delete sharedWindow[admissionKey]
      else sharedWindow[admissionKey] = previousPool
    }
  })

  it('does not burn member-profile retry budget on browser queue overflow or queue timeout, preserves member-profile reason, and executes strictly 2 real retries after queue recovery (R9-003)', async () => {
    arkmeUi.selectSource(group)

    const pendingJoin = makeJoinEvent('join-r9-003-queue', '群成员')
    let refreshAttempt = 0
    let queueRejections = 0
    let queueTimeouts = 0
    let realTransportRefreshes = 0

    state.callArkme.mockImplementation(async (
      operation: string,
      params?: any,
      _signal?: AbortSignal,
      options?: { transportLifecycle?: ArkmeSdkTransportOptions['transportLifecycle'] },
    ) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.mode === 'refresh') {
          refreshAttempt += 1
          options?.transportLifecycle?.onQueueEnter?.()
          // Attempt #1: browser queue overflow BEFORE fetch starts -> 0 transport calls, 0 budget charged, preserves 'member-profile'!
          if (refreshAttempt === 1) {
            queueRejections += 1
            throw new ArkmeRequestQueueOverflowError('image', 'other')
          }
          // Attempt #2: deadline timeout while waiting in browser queue BEFORE fetch starts -> 0 transport calls, 0 budget charged, preserves 'member-profile'!
          if (refreshAttempt === 2) {
            queueTimeouts += 1
            throw new ArkmeReadTimeoutError()
          }
          // Attempts #3 and #4 (after queue recovers): REAL remote transports!
          // Both still return memberProfilesPending=true: if queue failures burned budget we'd see 0 real retries;
          // if queue failures upgraded reason to 'other' we'd see 3 real retries. Must be STRICTLY 2!
          options?.transportLifecycle?.onTransportStart?.()
          realTransportRefreshes += 1
          return makePage(group, [makeMessage(100)], {
            extraEvents: [realTransportRefreshes === 2 ? makeJoinEvent('join-r9-003-queue', '孙八') : pendingJoin],
            memberProfilesPending: true,
            stale: true,
          })
        }
        return makePage(group, [makeMessage(100)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 1600))
    })

    expect(queueRejections).toBe(1)
    expect(queueTimeouts).toBe(1)
    expect(realTransportRefreshes).toBe(2)
    expect(JSON.stringify(renderer!.toJSON())).toContain('孙八')
  })

  it('survives 2 consecutive browser queue overflows with 0 transport calls and still executes 2 full real retries after queue recovery (R9-003)', async () => {
    arkmeUi.selectSource(group)

    const pendingJoin = makeJoinEvent('join-r9-003-double-overflow', '群成员')
    let refreshAttempt = 0
    let queueRejections = 0
    let realTransportRefreshes = 0

    state.callArkme.mockImplementation(async (
      operation: string,
      params?: any,
      _signal?: AbortSignal,
      options?: { transportLifecycle?: ArkmeSdkTransportOptions['transportLifecycle'] },
    ) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.mode === 'refresh') {
          refreshAttempt += 1
          options?.transportLifecycle?.onQueueEnter?.()
          if (refreshAttempt <= 2) {
            queueRejections += 1
            throw new ArkmeRequestQueueOverflowError('image', 'other')
          }
          options?.transportLifecycle?.onTransportStart?.()
          realTransportRefreshes += 1
          const hydrated = realTransportRefreshes >= 2
          return makePage(group, [makeMessage(100)], {
            extraEvents: [hydrated ? makeJoinEvent('join-r9-003-double-overflow', '周九') : pendingJoin],
            memberProfilesPending: !hydrated,
            stale: !hydrated,
          })
        }
        return makePage(group, [makeMessage(100)], {
          extraEvents: [pendingJoin],
          memberProfilesPending: true,
          stale: true,
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = mountSurface()
      await new Promise(resolve => setTimeout(resolve, 1600))
    })

    expect(queueRejections).toBe(2)
    expect(realTransportRefreshes).toBe(2)
    expect(JSON.stringify(renderer!.toJSON())).toContain('周九')
  })
})
