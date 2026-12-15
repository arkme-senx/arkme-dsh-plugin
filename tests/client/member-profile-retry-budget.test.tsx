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
    newerHasMore?: boolean
    newerCursor?: string
  },
) {
  const extraEvents = opts.extraEvents ?? []
  const teamMembershipStatus = opts.teamMembershipStatus ?? 'ready'
  const unified: ArkmeUnifiedTimelineWindow = {
    protocolVersion: 2,
    events: [
      ...items.map(item => ({
        kind: 'message' as const,
        eventId: item.itemUid,
        source: 'messages' as const,
        occurredAtMillis: item.sendAtMillis,
        orderTie: String(item.sequence ?? 0).padStart(12, '0'),
        windowToken: 'tok-window',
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
    windowTokens: ['tok-window'],
    hasMore: false,
    olderHasMore: false,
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
    hasMore: false,
    olderHasMore: false,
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
})
