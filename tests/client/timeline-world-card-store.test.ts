// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeWorldFeedItem } from '../../src/types.js'
import { ArkmeClientError } from '../../src/sdk/index.js'
import {
  collectWorldItemMediaRefs,
  isWorldRecordUnavailableError,
  TimelineWorldCardStore,
} from '../../src/client/timeline-world-card-store.js'
import * as worldImageCache from '../../src/client/world-image-cache.js'

function makeItem(recordRef: string, overrides: Partial<ArkmeWorldFeedItem> = {}): ArkmeWorldFeedItem {
  return {
    recordRef,
    authorName: '小明',
    headline: '',
    textContent: `正文 ${recordRef}`,
    tags: [],
    templateKind: 1,
    createdAtMillis: 1000,
    publishedAtMillis: 2000,
    imageRefs: [],
    imageCount: 0,
    videoCount: 0,
    voiceCount: 0,
    extendCount: 0,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('TimelineWorldCardStore', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('deduplicates single-flight consumers and only aborts when the last consumer leaves', async () => {
    const signals: AbortSignal[] = []
    const pending = deferred<ArkmeWorldFeedItem>()
    const readRecord = vi.fn((_ref: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal)
      return pending.promise
    })
    const store = new TimelineWorldCardStore({ readRecord, debounceMillis: 0, bindGlobals: false })
    try {
      const r1 = store.retain('prod:1', 'ref-a')
      const r2 = store.retain('prod:1', 'ref-a')
      expect(readRecord).toHaveBeenCalledTimes(1)
      expect(store.getSnapshot('prod:1', 'ref-a').status).toBe('loading')

      // Releasing one of two consumers keeps the shared read alive.
      r1()
      expect(signals[0]?.aborted).toBe(false)

      // Releasing the last consumer aborts cleanly and resets stats.
      r2()
      expect(signals[0]?.aborted).toBe(true)
      expect(store.stats().inFlight).toBe(0)
      expect(store.stats().consumers).toBe(0)
    } finally {
      store.dispose()
    }
  })

  it('cancels debounced requests when a card unmounts quickly during scroll', () => {
    const readRecord = vi.fn(async (ref: string) => makeItem(ref))
    const store = new TimelineWorldCardStore({ readRecord, debounceMillis: 150, bindGlobals: false })
    try {
      const release = store.retain('prod:1', 'ref-fast')
      vi.advanceTimersByTime(100)
      release()
      vi.advanceTimersByTime(100)
      expect(readRecord).not.toHaveBeenCalled()
      expect(store.stats().timers).toBe(0)
      expect(store.stats().queued).toBe(0)
      expect(store.stats().entries).toBe(0)
    } finally {
      store.dispose()
    }
  })

  it('enforces maxConcurrency and hydrates viewport-closest cards first', async () => {
    const active = new Map<string, ReturnType<typeof deferred<ArkmeWorldFeedItem>>>()
    const startedOrder: string[] = []
    let maxObservedConcurrency = 0
    const readRecord = vi.fn((ref: string) => {
      startedOrder.push(ref)
      const d = deferred<ArkmeWorldFeedItem>()
      active.set(ref, d)
      maxObservedConcurrency = Math.max(maxObservedConcurrency, active.size)
      return d.promise
    })
    const store = new TimelineWorldCardStore({ readRecord, maxConcurrency: 2, debounceMillis: 100, bindGlobals: false })
    try {
      // Retain 5 cards with different viewport distances; debounce fires together.
      const releases = [
        store.retain('prod:1', 'far-1', { priority: () => 900 }),
        store.retain('prod:1', 'mid-1', { priority: () => 300 }),
        store.retain('prod:1', 'near-1', { priority: () => 20 }),
        store.retain('prod:1', 'near-2', { priority: () => 50 }),
        store.retain('prod:1', 'mid-2', { priority: () => 400 }),
      ]
      // Shared flush timer ranks ALL 5 cards by viewport distance before dispatching:
      // closest two ('near-1', 'near-2') MUST claim the first 2 slots immediately!
      vi.advanceTimersByTime(100)
      expect(maxObservedConcurrency).toBe(2)
      expect(store.stats().inFlight).toBe(2)
      expect(store.stats().queued).toBe(3)
      expect(startedOrder).toEqual(['near-1', 'near-2'])

      // Complete first slot -> next closest ('mid-1', priority 300) starts next!
      active.get('near-1')!.resolve(makeItem('near-1'))
      active.delete('near-1')
      await Promise.resolve()
      await Promise.resolve()
      expect(startedOrder[2]).toBe('mid-1')
      expect(maxObservedConcurrency).toBe(2)

      // Complete second slot -> next closest ('mid-2', priority 400) starts next!
      active.get('near-2')!.resolve(makeItem('near-2'))
      active.delete('near-2')
      await Promise.resolve()
      await Promise.resolve()
      expect(startedOrder[3]).toBe('mid-2')

      releases.forEach(fn => fn())
    } finally {
      store.dispose()
    }
  })

  it('evicts withdrawn 404/10004 posts, invalidates post media images, respects negative TTL, and recovers on publication change', async () => {
    const invalidateSpy = vi.spyOn(worldImageCache, 'invalidateWorldImages')
    let nowMillis = 10_000
    const initial = makeItem('world-1', {
      imageRefs: ['img-1'],
      videoPreviews: [{ previewRef: 'vid-cover-1', durationSeconds: 12 }],
      musicPublication: { title: '歌', description: 'desc', lyricPreview: '', coverRef: 'music-cover-1' },
    })
    const readRecord = vi.fn<(_ref: string, _signal?: AbortSignal) => Promise<ArkmeWorldFeedItem>>()
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new ArkmeClientError({ code: 'arkme-code-10004', message: '已不可查看', retryable: false }))
      .mockResolvedValueOnce(makeItem('world-1', { textContent: '重新公开' }))

    const store = new TimelineWorldCardStore({
      readRecord,
      now: () => nowMillis,
      loadedTtlMillis: 5_000,
      unavailableTtlMillis: 60_000,
      debounceMillis: 0,
      bindGlobals: false,
    })
    try {
      const release = store.retain('prod:1', 'ref-1')
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'ref-1')).toMatchObject({ status: 'loaded', item: initial })
      release()

      // Expire loaded TTL -> next retain triggers revalidation -> authoritative 10004 revocation.
      nowMillis += 6_000
      const release2 = store.retain('prod:1', 'ref-1')
      await Promise.resolve(); await Promise.resolve()
      const revoked = store.getSnapshot('prod:1', 'ref-1')
      expect(revoked.status).toBe('unavailable')
      expect(revoked.item).toBeUndefined()
      expect(invalidateSpy).toHaveBeenCalledWith(['img-1', 'vid-cover-1', 'music-cover-1'])
      release2()

      // Within 60s negative TTL, scrolling back must NOT hammer 404 again.
      nowMillis += 10_000
      const release3 = store.retain('prod:1', 'ref-1')
      expect(readRecord).toHaveBeenCalledTimes(2)
      release3()

      // Publication change clears negative cache and recovers when republished.
      store.invalidateAll()
      const release4 = store.retain('prod:1', 'ref-1')
      await Promise.resolve(); await Promise.resolve()
      expect(readRecord).toHaveBeenCalledTimes(3)
      expect(store.getSnapshot('prod:1', 'ref-1').item?.textContent).toBe('重新公开')
      release4()
    } finally {
      store.dispose()
    }
  })

  it('distinguishes transient transport errors from authoritative revocation and preserves loaded card during SWR failure', async () => {
    let nowMillis = 10_000
    const readRecord = vi.fn<(_ref: string, _signal?: AbortSignal) => Promise<ArkmeWorldFeedItem>>()
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce(makeItem('world-2', { textContent: '恢复成功' }))
      .mockRejectedValueOnce(new Error('Temporary offline'))

    const store = new TimelineWorldCardStore({
      readRecord,
      now: () => nowMillis,
      loadedTtlMillis: 5_000,
      debounceMillis: 0,
      bindGlobals: false,
    })
    try {
      const release = store.retain('prod:1', 'ref-2')
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'ref-2')).toMatchObject({ status: 'error', errorMessage: 'Network timeout' })

      store.retry('prod:1', 'ref-2')
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'ref-2')).toMatchObject({ status: 'loaded', item: expect.objectContaining({ textContent: '恢复成功' }) })
      release()

      // Expire TTL then fail transiently: keep previously valid loaded card instead of wiping it.
      nowMillis += 6_000
      const release2 = store.retain('prod:1', 'ref-2')
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'ref-2')).toMatchObject({ status: 'loaded', item: expect.objectContaining({ textContent: '恢复成功' }) })
      release2()
    } finally {
      store.dispose()
    }
  })

  it('clears cache, heights, and aborts in-flight reads on account switch and enforces LRU bounds', async () => {
    const signals: AbortSignal[] = []
    const slow = deferred<ArkmeWorldFeedItem>()
    const readRecord = vi.fn((ref: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal)
      if (ref === 'slow') return slow.promise
      return Promise.resolve(makeItem(ref))
    })
    const store = new TimelineWorldCardStore({
      readRecord,
      maxEntries: 2,
      maxHeights: 2,
      debounceMillis: 0,
      bindGlobals: false,
    })
    try {
      store.recordLoaded('prod:1', 'r1', makeItem('r1'))
      store.recordLoaded('prod:1', 'r2', makeItem('r2'))
      store.recordLoaded('prod:1', 'r3', makeItem('r3'))
      expect(store.stats().entries).toBe(2)
      expect(store.getSnapshot('prod:1', 'r1').status).toBe('idle')

      store.recordMeasuredHeight('prod:1', 'r1', 120)
      store.recordMeasuredHeight('prod:1', 'r2', 140)
      store.recordMeasuredHeight('prod:1', 'r3', 160)
      expect(store.stats().heights).toBe(2)
      expect(store.getMeasuredHeight('prod:1', 'r1')).toBeUndefined()
      expect(store.getMeasuredHeight('prod:1', 'r3')).toBe(160)

      const rel = store.retain('prod:1', 'slow')
      expect(signals[0]?.aborted).toBe(false)

      // Account switch aborts in-flight read and resets scope cleanly.
      store.retain('prod:2', 'other')
      expect(signals[0]?.aborted).toBe(true)
      expect(store.getSnapshot('prod:1', 'r3').status).toBe('idle')
      expect(store.getMeasuredHeight('prod:1', 'r3')).toBeUndefined()

      // Late resolution from previous account is dropped.
      slow.resolve(makeItem('stale-item'))
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:2', 'slow').status).toBe('idle')
      rel()
    } finally {
      store.dispose()
    }
    expect(store.stats()).toEqual({ accountKey: '', entries: 0, heights: 0, queued: 0, inFlight: 0, timers: 0, consumers: 0, listeners: 0 })
  })

  it('continues pumping queued reads when markUnavailable aborts active in-flight slots', async () => {
    const started: string[] = []
    const pending = new Map<string, ReturnType<typeof deferred<ArkmeWorldFeedItem>>>()
    const readRecord = vi.fn((ref: string) => {
      started.push(ref)
      const d = deferred<ArkmeWorldFeedItem>()
      pending.set(ref, d)
      return d.promise
    })
    const store = new TimelineWorldCardStore({ readRecord, maxConcurrency: 2, debounceMillis: 0, bindGlobals: false })
    try {
      const releases = [
        store.retain('prod:1', 'a'),
        store.retain('prod:1', 'b'),
        store.retain('prod:1', 'c'),
        store.retain('prod:1', 'd'),
      ]
      expect(started).toEqual(['a', 'b'])
      expect(store.stats().inFlight).toBe(2)
      expect(store.stats().queued).toBe(2)

      // Both active in-flight requests are revoked externally via detail drawer onUnavailable.
      store.markUnavailable('prod:1', 'a')
      store.markUnavailable('prod:1', 'b')

      expect(started).toEqual(['a', 'b', 'c', 'd'])
      expect(store.stats().inFlight).toBe(2)
      expect(store.stats().queued).toBe(0)

      pending.get('c')!.resolve(makeItem('c'))
      pending.get('d')!.resolve(makeItem('d'))
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'c').status).toBe('loaded')
      expect(store.getSnapshot('prod:1', 'd').status).toBe('loaded')
      releases.forEach(fn => fn())
    } finally {
      store.dispose()
    }
  })

  it('keeps global publication listeners active while cached entries exist and aborts pre-invalidation in-flight reads', async () => {
    const first = deferred<ArkmeWorldFeedItem>()
    const second = deferred<ArkmeWorldFeedItem>()
    const signals: AbortSignal[] = []
    let callCount = 0
    const readRecord = vi.fn((ref: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal)
      callCount += 1
      if (ref === 'cached-unmounted') return Promise.resolve(makeItem(ref, { textContent: '旧内容' }))
      return callCount === 2 ? first.promise : second.promise
    })
    const store = new TimelineWorldCardStore({ readRecord, debounceMillis: 0, bindGlobals: true })
    try {
      // Hydrate a card and then unmount it (e.g. user navigates away from chat to World tab).
      const relUnmounted = store.retain('prod:1', 'cached-unmounted')
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'cached-unmounted').status).toBe('loaded')
      relUnmounted()
      expect(store.stats().consumers).toBe(0)
      expect(store.stats().entries).toBe(1)

      // Start an in-flight read for a mounted card before a withdrawal event arrives.
      const relMounted = store.retain('prod:1', 'in-flight-card')
      expect(signals).toHaveLength(2)
      expect(signals[1]?.aborted).toBe(false)

      // Global publication-changed event must evict unmounted cache, abort pre-invalidation read, and re-fetch mounted card.
      window.dispatchEvent(new Event('arkme-world-publications-changed'))
      expect(store.getSnapshot('prod:1', 'cached-unmounted').status).toBe('idle')
      expect(signals[1]?.aborted).toBe(true)

      // Even if the stale pre-invalidation promise resolves later, it must be ignored.
      first.resolve(makeItem('in-flight-card', { textContent: '撤回前旧响应' }))
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'in-flight-card').item?.textContent).not.toBe('撤回前旧响应')

      // Post-invalidation response succeeds cleanly.
      second.resolve(makeItem('in-flight-card', { textContent: '最新公开内容' }))
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'in-flight-card')).toMatchObject({
        status: 'loaded',
        item: expect.objectContaining({ textContent: '最新公开内容' }),
      })
      relMounted()
    } finally {
      store.dispose()
    }
  })

  it('protects actively mounted consumers from LRU eviction and trims excess entries on unmount', async () => {
    const readRecord = vi.fn((ref: string) => Promise.resolve(makeItem(ref)))
    const store = new TimelineWorldCardStore({ readRecord, maxEntries: 2, debounceMillis: 0, bindGlobals: false })
    try {
      const rel1 = store.retain('prod:1', 'm1')
      const rel2 = store.retain('prod:1', 'm2')
      const rel3 = store.retain('prod:1', 'm3')
      await Promise.resolve(); await Promise.resolve()
      // All 3 mounted cards remain hydrated instead of silently dropping into stuck idle skeletons.
      expect(store.getSnapshot('prod:1', 'm1').status).toBe('loaded')
      expect(store.getSnapshot('prod:1', 'm2').status).toBe('loaded')
      expect(store.getSnapshot('prod:1', 'm3').status).toBe('loaded')
      expect(store.stats().entries).toBe(3)

      // Unmounting a consumer immediately trims excess idle entries back to maxEntries.
      rel1()
      expect(store.stats().entries).toBe(2)
      expect(store.getSnapshot('prod:1', 'm1').status).toBe('idle')
      expect(store.getSnapshot('prod:1', 'm2').status).toBe('loaded')
      expect(store.getSnapshot('prod:1', 'm3').status).toBe('loaded')
      rel2()
      rel3()
    } finally {
      store.dispose()
    }
  })

  it('classifies unavailable errors safely including null/undefined/malformed ArkmeClientError and collects media refs accurately', () => {
    expect(isWorldRecordUnavailableError(new ArkmeClientError({ code: 'world-record-unavailable', message: 'gone', retryable: false }))).toBe(true)
    expect(isWorldRecordUnavailableError(new ArkmeClientError({ code: 'arkme-code-10004', message: 'gone', retryable: false }))).toBe(true)
    expect(isWorldRecordUnavailableError(new ArkmeClientError({ code: 'arkme-code-500', message: 'boom', retryable: true }))).toBe(false)
    const malformed = Object.create(ArkmeClientError.prototype) as ArkmeClientError
    const nullBody = Object.assign(Object.create(ArkmeClientError.prototype), { body: null }) as ArkmeClientError
    expect(() => isWorldRecordUnavailableError(malformed)).not.toThrow()
    expect(isWorldRecordUnavailableError(malformed)).toBe(false)
    expect(() => isWorldRecordUnavailableError(nullBody)).not.toThrow()
    expect(isWorldRecordUnavailableError(nullBody)).toBe(false)
    expect(isWorldRecordUnavailableError(null)).toBe(false)
    expect(isWorldRecordUnavailableError(undefined)).toBe(false)
    expect(isWorldRecordUnavailableError({ body: null })).toBe(false)
    expect(isWorldRecordUnavailableError(new Error('Network error'))).toBe(false)
    expect(collectWorldItemMediaRefs(makeItem('x', {
      avatarRef: 'avatar-should-not-be-included',
      imageRefs: ['i1'],
      videoPreviews: [{ previewRef: 'v1', durationSeconds: 5 }, { durationSeconds: 9 }],
      videoPublication: { title: 'v', description: '', coverRef: 'vc1' },
    }))).toEqual(['i1', 'v1', 'vc1'])
  })

  it('coalesces simultaneous mounts behind one shared flush timer, prioritizes viewport-closest cards into batches, and evicts null slots', async () => {
    vi.useFakeTimers()
    const invalidateSpy = vi.spyOn(worldImageCache, 'invalidateWorldImages').mockImplementation(() => {})
    const batches: string[][] = []
    const batchDeferreds: Array<ReturnType<typeof deferred<(ArkmeWorldFeedItem | null)[]>>> = []
    const readRecordsBatch = vi.fn((refs: string[]) => {
      batches.push([...refs])
      const d = deferred<(ArkmeWorldFeedItem | null)[]>()
      batchDeferreds.push(d)
      return d.promise
    })
    const store = new TimelineWorldCardStore({
      readRecordsBatch,
      batchSize: 3,
      maxConcurrency: 1,
      debounceMillis: 50,
      requestTimeoutMillis: 0,
      bindGlobals: false,
    })
    try {
      // Seed c4 with media ref first and advance past loadedTtlMillis so SWR re-fetch includes c4
      // in the coalesced batch and a null slot triggers revocation image invalidation.
      store.recordLoaded('prod:1', 'c4', makeItem('c4', { imageRefs: ['revoked-img-1'] }))
      vi.advanceTimersByTime(5 * 60 * 1000 + 1)

      // Simulate 5 cards mounting in DOM order where the bottom two (c4, c5) are in the viewport
      // while c1..c3 are thousands of pixels offscreen above.
      const releases = [
        store.retain('prod:1', 'c1', { priority: () => 4000 }),
        store.retain('prod:1', 'c2', { priority: () => 3000 }),
        store.retain('prod:1', 'c3', { priority: () => 2000 }),
        store.retain('prod:1', 'c4', { priority: () => 20 }),
        store.retain('prod:1', 'c5', { priority: () => 10 }),
      ]
      // Only one shared flush timer exists (never 5 competing per-card timers).
      expect(store.stats().timers).toBe(1)
      expect(batches).toEqual([])

      vi.advanceTimersByTime(50)
      expect(batches).toEqual([['c5', 'c4', 'c3']])

      batchDeferreds[0]!.resolve([makeItem('c5', { textContent: '视口第一' }), null, makeItem('c3', { textContent: '屏上第三' })])
      await Promise.resolve(); await Promise.resolve()

      expect(store.getSnapshot('prod:1', 'c5')).toMatchObject({ status: 'loaded', item: expect.objectContaining({ textContent: '视口第一' }) })
      expect(store.getSnapshot('prod:1', 'c4').status).toBe('unavailable')
      expect(invalidateSpy).toHaveBeenCalledWith(['revoked-img-1'])
      expect(batches).toEqual([['c5', 'c4', 'c3'], ['c2', 'c1']])

      batchDeferreds[1]!.resolve([makeItem('c2'), makeItem('c1')])
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'c1').status).toBe('loaded')
      releases.forEach(fn => fn())
    } finally {
      store.dispose()
      vi.useRealTimers()
    }
  })

  it('falls back transparently to single readRecord when Host reports operation-unknown and enforces request timeout', async () => {
    vi.useFakeTimers()
    const readRecordsBatch = vi.fn(() => Promise.reject(new ArkmeClientError({
      code: 'operation-unknown',
      message: '不支持的Arkme 插件操作',
      retryable: false,
    })))
    const readRecord = vi.fn((ref: string, signal?: AbortSignal) => {
      if (ref === 'slow-timeout') {
        return new Promise<ArkmeWorldFeedItem>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
      }
      return Promise.resolve(makeItem(ref, { textContent: `fallback:${ref}` }))
    })
    const store = new TimelineWorldCardStore({
      readRecordsBatch,
      readRecord,
      debounceMillis: 0,
      requestTimeoutMillis: 5_000,
      bindGlobals: false,
    })
    try {
      const rel1 = store.retain('prod:1', 'ok-ref')
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
      expect(readRecordsBatch).toHaveBeenCalledTimes(1)
      expect(readRecord).toHaveBeenCalledWith('ok-ref', expect.any(AbortSignal))
      expect(store.getSnapshot('prod:1', 'ok-ref')).toMatchObject({
        status: 'loaded',
        item: expect.objectContaining({ textContent: 'fallback:ok-ref' }),
      })

      // Subsequent reads skip batch directly and honor requestTimeoutMillis instead of hanging forever.
      const rel2 = store.retain('prod:1', 'slow-timeout')
      expect(readRecordsBatch).toHaveBeenCalledTimes(1)
      expect(store.getSnapshot('prod:1', 'slow-timeout').status).toBe('loading')
      vi.advanceTimersByTime(5_000)
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'slow-timeout')).toMatchObject({
        status: 'error',
        errorMessage: '加载超时，请重试',
      })
      rel1()
      rel2()
    } finally {
      store.dispose()
      vi.useRealTimers()
    }
  })

  it('settles hung batches/single reads independently on timeout even if reader ignores AbortSignal and discards late resolutions', async () => {
    vi.useFakeTimers()
    const hungBatch = deferred<(ArkmeWorldFeedItem | null)[]>()
    const nextBatch = deferred<(ArkmeWorldFeedItem | null)[]>()
    let batchCalls = 0
    const readRecordsBatch = vi.fn(() => {
      batchCalls += 1
      // Intentionally ignore AbortSignal: promise never rejects on abort.
      return batchCalls === 1 ? hungBatch.promise : nextBatch.promise
    })
    const store = new TimelineWorldCardStore({
      readRecordsBatch,
      batchSize: 1,
      maxConcurrency: 1,
      debounceMillis: 0,
      requestTimeoutMillis: 3_000,
      bindGlobals: false,
    })
    try {
      const rel1 = store.retain('prod:1', 'hung-1')
      const rel2 = store.retain('prod:1', 'next-2')
      expect(batchCalls).toBe(1)
      expect(store.stats().inFlight).toBe(1)
      expect(store.stats().queued).toBe(1)

      // Timeout fires -> must free the concurrency slot, mark hung-1 error, and pump next-2 immediately!
      vi.advanceTimersByTime(3_000)
      expect(store.getSnapshot('prod:1', 'hung-1')).toMatchObject({
        status: 'error',
        errorMessage: '加载超时，请重试',
      })
      expect(batchCalls).toBe(2)

      // Late resolution of timed-out batch must be discarded cleanly.
      hungBatch.resolve([makeItem('hung-1', { textContent: '迟到结果不应写入' })])
      nextBatch.resolve([makeItem('next-2', { textContent: '正常完成' })])
      await Promise.resolve(); await Promise.resolve()
      expect(store.getSnapshot('prod:1', 'hung-1').status).toBe('error')
      expect(store.getSnapshot('prod:1', 'next-2')).toMatchObject({
        status: 'loaded',
        item: expect.objectContaining({ textContent: '正常完成' }),
      })
      rel1()
      rel2()
    } finally {
      store.dispose()
      vi.useRealTimers()
    }
  })
})
