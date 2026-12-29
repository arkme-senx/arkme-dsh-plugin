// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeArkoTimelineCache } from '../src/arko-timeline-contract.js'
import { callArkme } from '../src/client/api.js'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { ArkmeArkoThreadPane } from '../src/client/ArkmeArkoThreadPane.js'
import {
  evaluateArkoViewportScroll,
  shouldAllowArkoEarlierSentinel,
} from '../src/client/arko/arko-viewport-scroll.js'
import { arkoModelCache } from '../src/client/arko-model-cache.js'
import { arkmeArkoProfileStore } from '../src/client/arko-profile-store.js'
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { arkoWorkroomsStore } from '../src/client/arko-workrooms-store.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { publishThoughtInvalidation } from '../src/client/thought-invalidations.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import type { ArkmeArkoHistoryItem } from '../src/types.js'
import { installArkoPendingHostMock } from './helpers/arko-pending-host.js'

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

function historyItem(id: number, role: 'user' | 'assistant' = id % 2 === 0 ? 'assistant' : 'user'): ArkmeArkoHistoryItem {
  return {
    messageId: id,
    sessionId: 88,
    role,
    text: `消息 ${id}`,
    reasoning: '',
    createdAtMillis: 1_786_000_000_000 + id * 1_000,
    orderAtMillis: 1_786_000_000_000 + id * 1_000,
    status: 1,
    createdRecordUids: [],
  }
}

function cachedMessages(count: number): ArkmeArkoTimelineCache['messages'] {
  return Array.from({ length: count }, (_, idx) => {
    const id = idx + 1
    return {
      id: `history:${id}`,
      messageId: id,
      sessionId: 88,
      role: id % 2 === 0 ? 'assistant' as const : 'user' as const,
      text: `缓存消息 ${id}`,
      status: 'done' as const,
      createdAtMillis: 1_786_000_000_000 + id * 1_000,
      orderAtMillis: 1_786_000_000_000 + id * 1_000,
    }
  })
}

describe('arko-viewport-scroll pure decision invariants', () => {
  it('keeps followTail and requests resnap when layout expands without user scroll movement', () => {
    const decision = evaluateArkoViewportScroll({
      metrics: { scrollTop: 2400, scrollHeight: 3600, clientHeight: 600 },
      inHistoryWindow: false,
      wasFollowingTail: true,
      pendingBottomSnap: false,
      lastProgrammaticSnap: { scrollTop: 2400, scrollHeight: 3000, clientHeight: 600 },
    })
    expect(decision).toEqual({
      followTail: true,
      resnapToBottom: true,
      clearProgrammaticSnap: false,
    })
  })

  it('disengages followTail immediately when the user scrolls away from the bottom', () => {
    const decision = evaluateArkoViewportScroll({
      metrics: { scrollTop: 1800, scrollHeight: 3000, clientHeight: 600 },
      inHistoryWindow: false,
      wasFollowingTail: true,
      pendingBottomSnap: false,
      lastProgrammaticSnap: { scrollTop: 2400, scrollHeight: 3000, clientHeight: 600 },
    })
    expect(decision).toEqual({
      followTail: false,
      resnapToBottom: false,
      clearProgrammaticSnap: true,
    })
  })

  it('disengages followTail if user wheel/touch cleared programmatic snap before layout expanded', () => {
    const decision = evaluateArkoViewportScroll({
      metrics: { scrollTop: 2400, scrollHeight: 3600, clientHeight: 600 },
      inHistoryWindow: false,
      wasFollowingTail: true,
      pendingBottomSnap: false,
      lastProgrammaticSnap: undefined,
    })
    expect(decision).toEqual({
      followTail: false,
      resnapToBottom: false,
      clearProgrammaticSnap: true,
    })
  })

  it('blocks top history sentinel while pending bottom snap or following tail on an overflowing list', () => {
    expect(shouldAllowArkoEarlierSentinel({
      metrics: { scrollTop: 0, scrollHeight: 3000, clientHeight: 600 },
      followTail: true,
      pendingBottomSnap: true,
    })).toBe(false)
    expect(shouldAllowArkoEarlierSentinel({
      metrics: { scrollTop: 0, scrollHeight: 3000, clientHeight: 600 },
      followTail: true,
      pendingBottomSnap: false,
    })).toBe(false)
    expect(shouldAllowArkoEarlierSentinel({
      metrics: { scrollTop: 0, scrollHeight: 300, clientHeight: 600 },
      followTail: true,
      pendingBottomSnap: false,
    })).toBe(true)
    expect(shouldAllowArkoEarlierSentinel({
      metrics: { scrollTop: 40, scrollHeight: 3000, clientHeight: 600 },
      followTail: false,
      pendingBottomSnap: false,
    })).toBe(true)
  })
})

describe('Arko entry scroll-to-bottom DOM regressions', () => {
  const viewSelector = '[data-arko-message-viewport],[data-arko-thread-viewport]'
  const isView = (node: Element) => node.matches(viewSelector)
  let host: HTMLDivElement
  let root: Root
  let frames: FrameRequestCallback[]
  let resizeObservers: Array<{ callback: ResizeObserverCallback; targets: Set<Element> }>
  let intersectionObservers: Array<{ callback: IntersectionObserverCallback; targets: Set<Element>; options?: IntersectionObserverInit }>
  let extraHeight: number
  let scrollIntoViewMock: ReturnType<typeof vi.fn>
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')

  const getView = () => host.querySelector<HTMLDivElement>(viewSelector)!
  const rowCount = (body: Element) => {
    const mainRows = body.querySelectorAll('[data-arkme-conversation-row]').length
    if (mainRows > 0) return mainRows
    return body.querySelectorAll('[data-arkme-thread-message-id]').length
  }
  const flushFrames = async () => {
    await act(async () => {
      const batch = frames.splice(0)
      for (const fn of batch) fn(performance.now())
    })
  }
  const fireResize = async () => {
    await act(async () => {
      for (const obs of resizeObservers) obs.callback([], {} as ResizeObserver)
    })
  }

  beforeEach(() => {
    arkoTimelineMemory.clear()
    arkoWorkroomsStore.reset('')
    arkoModelCache.clear()
    arkmeArkoProfileStore.activateUser(undefined)
    localStorage.clear()
    frames = []
    resizeObservers = []
    intersectionObservers = []
    extraHeight = 0
    scrollIntoViewMock = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoViewMock })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('ResizeObserver', class {
      entry: typeof resizeObservers[number]
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() }
        resizeObservers.push(this.entry)
      }
      observe(target: Element) { this.entry.targets.add(target) }
      unobserve(target: Element) { this.entry.targets.delete(target) }
      disconnect() { this.entry.targets.clear() }
    })
    vi.stubGlobal('IntersectionObserver', class {
      entry: typeof intersectionObservers[number]
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.entry = { callback, targets: new Set(), ...(options ? { options } : {}) }
        intersectionObservers.push(this.entry)
      }
      observe(target: Element) { this.entry.targets.add(target) }
      unobserve(target: Element) { this.entry.targets.delete(target) }
      disconnect() { this.entry.targets.clear() }
    })

    const scrollTops = new WeakMap<Element, number>()
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return isView(this) ? 400 : 0
    })
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return isView(this) ? rowCount(this) * 200 + extraHeight : 0
    })
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return scrollTops.get(this) ?? 0
    })
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, value: number) {
      scrollTops.set(this, isView(this) ? Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight))) : value)
    })

    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 10001 })
    arkmeUi.authChanged(true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    arkoTimelineMemory.clear()
    arkmeArkoProfileStore.activateUser(undefined)
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    if (originalScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView)
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it('lands at the bottom immediately on entry even when cached viewport was poisoned with scrollTop=0, followTail=false and incremental sync returns 0 new items', async () => {
    vi.useFakeTimers()
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now(),
      messages: cachedMessages(10),
      interactions: [],
      session: { sessionId: 88, name: 'Arko', created: false },
      historyCursor: 'older-cursor',
      viewport: { scrollTop: 0, followTail: false, anchorId: 'history:1', anchorOffset: 0 },
    })

    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'user.profile') return { profile: {} } as never
      if (method === 'arko.models') return { options: [] } as never
      if (method === 'arko.timeline.cache') return undefined as never
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    // 10 rows * 200 - 400 clientHeight = 1600; must land at bottom synchronously before rAF!
    expect(getView().scrollTop).toBe(1600)
    expect(host.querySelector('button[aria-label="回到底部"]')).toBeNull()

    // After 700ms coalesce timer, the poisoned disk/memory viewport is healed to followTail=true
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })
    expect(arkoTimelineMemory.get('test:10001')?.viewport?.followTail).toBe(true)
  })

  it('lands at the bottom when entering full Arko from arko-home via sidebar (homeMode true -> false without unmount) and rebinds earlier-history sentinel', async () => {
    vi.useFakeTimers()
    const items = Array.from({ length: 10 }, (_, idx) => historyItem(idx + 1))
    const earlierQueries: unknown[] = []
    vi.mocked(callArkme).mockImplementation(async (method, params: any) => {
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'user.profile') return { profile: {} } as never
      if (method === 'arko.models') return { options: [] } as never
      if (method === 'arko.messages') {
        if (params?.cursor === 'older-page') {
          earlierQueries.push(params)
          return { items: [historyItem(0)], hasMore: false, scanned: 1, consistency: 'live' } as never
        }
        return { items, hasMore: true, nextCursor: 'older-page', scanned: items.length, consistency: 'live' } as never
      }
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    // Start in default arko-home (body viewport does not exist yet)
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={true} />) })
    expect(host.querySelector('[data-arko-message-viewport]')).toBeNull()
    // Let 700ms cache timer run while in arko-home
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })

    // User clicks Arko in left sidebar -> same component flips homeMode: true -> false (no openFullMainFromHome!)
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    expect(getView().scrollTop).toBe(1600)

    // Sentinel observer must be bound after homeMode -> full, and guarded while still following tail
    const sentinelObs = intersectionObservers.filter(o => o.options?.rootMargin === '120px 0px 0px').at(-1)
    expect(sentinelObs).toBeDefined()
    await act(async () => { sentinelObs!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(earlierQueries).toHaveLength(0)

    // Once user genuinely scrolls up near the top, sentinel loads earlier history
    await act(async () => {
      getView().scrollTop = 20
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await act(async () => { sentinelObs!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(earlierQueries).toHaveLength(1)
  })

  it('snaps to bottom on cold load before arko.session resolves, survives synthetic scroll after layout growth, and still yields to genuine user scroll-up', async () => {
    const items = Array.from({ length: 10 }, (_, idx) => historyItem(idx + 1))
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.messages') return { items, hasMore: true, nextCursor: 'older', scanned: items.length, consistency: 'live' } as never
      if (method === 'arko.session') return new Promise(() => {}) as never // intentionally slow/pending
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'user.profile') return { profile: {} } as never
      if (method === 'arko.models') return { options: [] } as never
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    // Even while arko.session is still pending, messages must already be at bottom!
    expect(getView().scrollTop).toBe(1600)

    // Simulate late image/chunk layout expansion + synthetic scroll event (like WindowedTimelineRows) BEFORE ResizeObserver
    extraHeight = 600 // scrollHeight becomes 2600 -> max scrollTop = 2200 while scrollTop is still 1600
    await act(async () => {
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    // Must stay following tail and resnap to the new bottom (2200) instead of killing followTail!
    expect(getView().scrollTop).toBe(2200)

    // Now user genuinely scrolls up to read earlier messages
    await act(async () => {
      getView().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))
      getView().scrollTop = 500
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    // Subsequent rAF and ResizeObserver growth must NOT yank the user back down
    extraHeight = 1000
    await flushFrames()
    await fireResize()
    expect(getView().scrollTop).toBe(500)
  })

  it('respects explicit arkoOriginAnchor navigation instead of snapping to bottom', async () => {
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now(),
      messages: cachedMessages(10),
      interactions: [],
      session: { sessionId: 88, name: 'Arko', created: false },
    })
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'user.profile') return { profile: {} } as never
      if (method === 'arko.models') return { options: [] } as never
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    arkmeUi.showArkoOrigin({ surface: 'arko_main', messageId: 1 })
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    await flushFrames()
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'center' })
    expect(getView().scrollTop).toBe(0)
  })

  it('lands at the bottom in ArkmeArkoThreadPane on entry and keeps following late growth until user scrolls up', async () => {
    vi.useFakeTimers()
    const items = Array.from({ length: 8 }, (_, idx) => ({ ...historyItem(idx + 1), sessionId: 99 }))
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.messages') return { items, hasMore: false, scanned: items.length, consistency: 'live' } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      return { items: [], hasMore: false } as never
    })

    await act(async () => { root.render(<ArkmeArkoThreadPane sessionId={99} title="测试分支" />) })
    // 8 rows * 200 - 400 = 1200; must land at bottom synchronously
    expect(getView().scrollTop).toBe(1200)

    // Late markdown/image resize keeps thread pinned to bottom
    extraHeight = 400
    await fireResize()
    expect(getView().scrollTop).toBe(1600)

    // User scrolls up; background thought invalidation reload must NOT yank user back to bottom
    await act(async () => {
      getView().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))
      getView().scrollTop = 300
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await act(async () => {
      publishThoughtInvalidation({ accountScope: 'test:10001' })
      await vi.advanceTimersByTimeAsync(220)
    })
    await flushFrames()
    expect(getView().scrollTop).toBe(300)
  })
})
