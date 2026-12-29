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
  hasArkoOriginLocator,
  shouldAllowArkoEarlierSentinel,
  shouldStartArkoEntryAtBottom,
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

  it('recognizes origin anchors with locators vs legacy anchors without messageId/runUid', () => {
    expect(hasArkoOriginLocator(undefined)).toBe(false)
    expect(hasArkoOriginLocator({})).toBe(false)
    expect(hasArkoOriginLocator({ runUid: '   ' })).toBe(false)
    expect(hasArkoOriginLocator({ messageId: 42 })).toBe(true)
    expect(hasArkoOriginLocator({ runUid: 'run-1' })).toBe(true)
    expect(shouldStartArkoEntryAtBottom({ hasPendingOriginAnchor: false })).toBe(true)
    expect(shouldStartArkoEntryAtBottom({ hasPendingOriginAnchor: true })).toBe(false)
    expect(shouldStartArkoEntryAtBottom({ hasPendingOriginAnchor: false, hasActiveLocationTarget: true })).toBe(false)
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
  let rowHeight: number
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
    rowHeight = 200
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
      return isView(this) ? rowCount(this) * rowHeight + extraHeight : 0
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

  it('lands at the bottom immediately on entry and drops legacy poisoned viewport across home round-trip writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const cacheWrites: Array<Record<string, unknown>> = []
    const poisonedDiskCache: ArkmeArkoTimelineCache = {
      schemaVersion: 1,
      savedAtMillis: Date.now() - 5_000,
      messages: cachedMessages(10),
      interactions: [],
      session: { sessionId: 88, name: 'Arko', created: false },
      historyCursor: 'older-cursor',
      viewport: { scrollTop: 0, followTail: false, anchorId: 'history:1', anchorOffset: 0 },
    }

    vi.mocked(callArkme).mockImplementation(async (method, params: any) => {
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'user.profile') return { profile: {} } as never
      if (method === 'arko.models') return { options: [] } as never
      if (method === 'arko.timeline.cache') {
        if (params?.value !== undefined) {
          cacheWrites.push(params.value)
          return params.value as never
        }
        return poisonedDiskCache as never
      }
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    // Start in arko-home with poisoned disk cache, wait for 700ms coalesce write,
    // enter full Arko, verify bottom landing, return to arko-home, and unmount.
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={true} />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })

    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    // 10 rows * 200 - 400 clientHeight = 1600; must land at bottom synchronously before rAF!
    expect(getView().scrollTop).toBe(1600)
    expect(host.querySelector('button[aria-label="回到底部"]')).toBeNull()

    await act(async () => { root.render(<ArkmeArkoSurface homeMode={true} />) })
    await act(async () => { root.unmount() })
    root = createRoot(host)

    expect(cacheWrites.length).toBeGreaterThanOrEqual(2)
    for (const written of cacheWrites) {
      expect(written.viewport).toBeUndefined()
    }
    expect(arkoTimelineMemory.get('test:10001')?.viewport).toBeUndefined()
  })

  it('lands at the bottom when entering full Arko from arko-home via sidebar (homeMode true -> false without unmount) and loads earlier on both slightly-overflowing and long lists', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    // 10 rows * 50 = 500px scrollHeight vs 400px clientHeight -> 100px overflow
    // (sentinel stays continuously intersecting inside 120px rootMargin from bottom to top!)
    rowHeight = 50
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
          return { items: [historyItem(0)], hasMore: true, nextCursor: 'older-page-2', scanned: 1, consistency: 'live' } as never
        }
        if (params?.cursor === 'older-page-2') {
          earlierQueries.push(params)
          return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
        }
        return { items, hasMore: true, nextCursor: 'older-page', scanned: items.length, consistency: 'live' } as never
      }
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    // Start in default arko-home (body viewport does not exist yet)
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={true} />) })
    expect(host.querySelector('[data-arko-message-viewport]')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })

    // User clicks Arko in left sidebar -> same component flips homeMode: true -> false
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    expect(getView().scrollTop).toBe(100)

    // Initial intersection while pinned at bottom must NOT load earlier or alter scrollTop
    const sentinelObs = intersectionObservers.filter(o => o.options?.rootMargin === '120px 0px 0px').at(-1)
    expect(sentinelObs).toBeDefined()
    await act(async () => { sentinelObs!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(earlierQueries).toHaveLength(0)
    expect(getView().scrollTop).toBe(100)

    // User scrolls to top with NO second IntersectionObserver callback (browser keeps sentinel intersecting!)
    await act(async () => {
      getView().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))
      getView().scrollTop = 0
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(earlierQueries).toHaveLength(1)

    // On a long list where the sentinel enters the preload zone only after scrolling up, IO still loads once
    rowHeight = 200
    const nextSentinelObs = intersectionObservers.filter(o => o.options?.rootMargin === '120px 0px 0px').at(-1)
    expect(nextSentinelObs).toBeDefined()
    await act(async () => {
      getView().scrollTop = 40
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await act(async () => { nextSentinelObs!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(earlierQueries).toHaveLength(2)
  })

  it('preserves user reading position during latest-history retry and keeps following if user returned to bottom', async () => {
    const initial = cachedMessages(10)
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now(),
      messages: initial,
      interactions: [],
      session: { sessionId: 88, name: 'Arko', created: false },
    })

    let resolveRetry: ((page: any) => void) | undefined
    let messageCalls = 0
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'user.profile') return { profile: {} } as never
      if (method === 'arko.models') return { options: [] } as never
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.messages') {
        messageCalls += 1
        if (messageCalls === 1) throw new Error('network failed')
        if (messageCalls === 2) {
          return await new Promise(resolve => { resolveRetry = resolve }) as never
        }
        return { items: [...Array.from({ length: 10 }, (_, idx) => historyItem(idx + 1)), historyItem(11)], hasMore: false, scanned: 11, consistency: 'live' } as never
      }
      return { items: [], hasMore: false } as never
    })
    installArkoPendingHostMock(vi.mocked(callArkme))

    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    expect(getView().scrollTop).toBe(1600)

    // Trigger retry ("重新加载"), then scroll up to read middle while retry is in flight
    const retryBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('重新加载'))!
    expect(retryBtn).toBeDefined()
    await act(async () => { retryBtn.click() })
    await act(async () => {
      getView().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))
      getView().scrollTop = 500
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })

    // Retry resolves with duplicate items -> must keep reading position at 500!
    await act(async () => {
      resolveRetry!({
        items: Array.from({ length: 10 }, (_, idx) => historyItem(idx + 1)),
        hasMore: false,
        scanned: 10,
        consistency: 'live',
      })
    })
    await flushFrames()
    expect(getView().scrollTop).toBe(500)

    // Now test the second sub-case: user scrolls back to bottom while retry is in flight -> stays pinned to new bottom
    await act(async () => { root.unmount() })
    root = createRoot(host)
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now(),
      messages: cachedMessages(10),
      interactions: [],
      session: { sessionId: 88, name: 'Arko', created: false },
    })
    messageCalls = 0
    resolveRetry = undefined
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    const retryBtn2 = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('重新加载'))!
    expect(retryBtn2).toBeDefined()
    await act(async () => { retryBtn2.click() })
    // User scrolls up then returns to bottom before retry resolves
    await act(async () => {
      getView().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))
      getView().scrollTop = 500
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await act(async () => {
      getView().scrollTop = 1600
      getView().dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await act(async () => {
      resolveRetry!({
        items: [...Array.from({ length: 10 }, (_, idx) => historyItem(idx + 1)), historyItem(11)],
        hasMore: false,
        scanned: 11,
        consistency: 'live',
      })
    })
    await flushFrames()
    // 11 rows * 200 - 400 = 1800
    expect(getView().scrollTop).toBe(1800)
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

  it('respects explicit arkoOriginAnchor navigation (including from homeMode) and falls back to bottom for legacy or deleted origin targets', async () => {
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

    // 1. Valid origin anchor on full mount scrolls to center and does not snap to bottom
    arkmeUi.showArkoOrigin({ surface: 'arko_main', messageId: 1 })
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    await flushFrames()
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'center' })
    expect(getView().scrollTop).toBe(0)

    // 2. Valid origin anchor triggered while in arko-home transitions to full without snapping to bottom
    await act(async () => { root.unmount() })
    root = createRoot(host)
    scrollIntoViewMock.mockClear()
    arkmeUi.showArkoOrigin({ surface: 'arko_main', messageId: 1 })
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={true} />) })
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    await flushFrames()
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'center' })
    expect(getView().scrollTop).toBe(0)

    // 3. Legacy origin without messageId/runUid lands at bottom
    await act(async () => { root.unmount() })
    root = createRoot(host)
    scrollIntoViewMock.mockClear()
    arkmeUi.showArkoOrigin({ surface: 'arko_main', label: '手机主对话 Arko' })
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    await flushFrames()
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(getView().scrollTop).toBe(1600)

    // 4. Deleted/unmatched origin target falls back to bottom instead of sticking at top
    await act(async () => { root.unmount() })
    root = createRoot(host)
    scrollIntoViewMock.mockClear()
    arkmeUi.showArkoOrigin({ surface: 'arko_main', messageId: 9999 })
    await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
    await flushFrames()
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(getView().scrollTop).toBe(1600)
  })

  it('lands at the bottom in ArkmeArkoThreadPane on entry, falls back to bottom on deleted origin anchor, and keeps following late growth until user scrolls up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const items = Array.from({ length: 8 }, (_, idx) => ({ ...historyItem(idx + 1), sessionId: 99 }))
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.messages') return { items, hasMore: false, scanned: items.length, consistency: 'live' } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 2 } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      return { items: [], hasMore: false } as never
    })

    // 1. Deleted/missing origin target in thread pane must degrade to bottom (1200), not stay at 0
    arkmeUi.showArkoOrigin({ surface: 'arko_thread', sessionId: 99, messageId: 9999 })
    await act(async () => { root.render(<ArkmeArkoThreadPane sessionId={99} title="测试分支" />) })
    await flushFrames()
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(getView().scrollTop).toBe(1200)

    // 2. Valid origin target in thread pane centers matched message and stays off bottom
    await act(async () => { root.unmount() })
    root = createRoot(host)
    scrollIntoViewMock.mockClear()
    arkmeUi.showArkoOrigin({ surface: 'arko_thread', sessionId: 99, messageId: 1 })
    await act(async () => { root.render(<ArkmeArkoThreadPane sessionId={99} title="测试分支" />) })
    await flushFrames()
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
    expect(getView().scrollTop).toBe(0)

    // 3. Normal thread entry lands at bottom, follows late growth, and yields to genuine scroll-up
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await act(async () => { root.render(<ArkmeArkoThreadPane sessionId={99} title="测试分支" />) })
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
