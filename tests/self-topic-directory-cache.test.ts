import { afterEach, describe, expect, it, vi } from 'vitest'
import { SelfTopicDirectoryCache, invalidateSelfTopicDirectories, resetSelfTopicDirectories } from '../src/client/self-topic-directory-cache.js'
import { readNavigationCache, writeNavigationCache, type ArkmeNavigationCache } from '../src/client/navigation-cache.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import { reconcileSelfPrivacyHostState, resetSelfPrivacyForProviderInstanceChange } from '../src/client/self-privacy-coordinator.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../src/types.js'

const source = (sourceRef: string, kind: ArkmeSourceItem['kind'], recordCount = 1): ArkmeSourceItem => ({
  sourceRef, kind, displayName: sourceRef, recordCount, activeAtMillis: 0, unreadCount: 0,
  ...(kind === 'topic' ? { topicHierarchyKey: sourceRef } : {}),
})
const base = [source('self', 'send_to_self'), source('default', 'default_category'), source('a', 'topic', 10), source('b', 'topic', 20)]
const page = (items = base, nextCursor?: string): ArkmeSourceList => ({ directory: 'send_to_self', items, hasMore: !!nextCursor, ...(nextCursor ? { nextCursor } : {}) })
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture(seed?: Partial<ArkmeNavigationCache>, initialTime = 100_000) {
  let now = initialTime
  let saved: ArkmeNavigationCache | undefined = seed ? {
    version: 1, userId: 42, directory: 'root', updatedAtMillis: now,
    sources: { send_to_self: base }, selfTopics: { complete: true, environment: 'prod', refreshedAtMillis: now }, ...seed,
  } : undefined
  const load = vi.fn<(cursor: string | undefined, signal: AbortSignal, refresh: boolean) => Promise<ArkmeSourceList>>().mockResolvedValue(page())
  const write = vi.fn((value: ArkmeNavigationCache) => { saved = value })
  const make = (environment: 'prod' | 'test' = 'prod') => new SelfTopicDirectoryCache(42, environment, load, () => saved, write, () => now)
  return { load, write, make, advance: (ms: number) => { now += ms }, getSaved: () => saved }
}
afterEach(() => {
  resetSelfTopicDirectories()
  arkmeSelfPrivacyAuthority.reset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('shared topic directory cache', () => {
  it('hides overlapping subtrees immediately and rolls back only the failed intent', async () => {
    const tree = [...base, { ...source('child', 'topic'), parentTopicHierarchyKey: 'a' },
      { ...source('grandchild', 'topic'), parentTopicHierarchyKey: 'child' }]
    const f = fixture(), cache = f.make()
    f.load.mockResolvedValueOnce(page(tree))
    await cache.ensure()
    f.write.mockClear()
    const child = cache.beginArchive(tree[4]!)!
    const parent = cache.beginArchive(base[2]!)!
    expect(cache.getSnapshot().sources.map(identity => identity.sourceRef)).toEqual(['self', 'default', 'b'])
    expect(cache.getConfirmedSnapshot().sources).toEqual(tree)
    expect(f.write).not.toHaveBeenCalled()
    child(true)
    parent(false)
    expect(cache.getSnapshot().sources.map(identity => identity.sourceRef)).toEqual(['self', 'default', 'a', 'b'])
    expect(f.getSaved()?.sources.send_to_self?.map(identity => identity.sourceRef)).toEqual(['self', 'default', 'a', 'b'])
  })
  it('keeps pending removals across older reads, does not persist them, and uses latest data on failure', async () => {
    const f = fixture({}), cache = f.make(), old = deferred<ArkmeSourceList>()
    f.load.mockReturnValueOnce(old.promise)
    const read = cache.ensure(true)
    const settle = cache.beginArchive(base[2]!)!
    const renamed = {...base[2]!, sourceRef: 'a-new-ref', displayName: '新名称'}
    old.resolve(page([...base.slice(0, 2), renamed, base[3]!])); await read
    expect(cache.getSnapshot().sources).not.toContainEqual(renamed)
    expect(f.getSaved()?.sources.send_to_self).toContainEqual(renamed)
    settle(false)
    expect(cache.getSnapshot().sources).toContainEqual(renamed)
  })
  it('retains successful removals against pre-commit reads and retires them after a fresh owner read', async () => {
    const f = fixture({}), cache = f.make(), old = deferred<ArkmeSourceList>()
    f.load.mockReturnValueOnce(old.promise)
    const read = cache.ensure(true)
    const settle = cache.beginArchive(base[2]!)!
    settle(true)
    old.resolve(page()); await read
    expect(cache.getSnapshot().sources).not.toContainEqual(base[2])
    expect(f.getSaved()?.sources.send_to_self).not.toContainEqual(base[2])
    // Another device can legitimately restore it before our next authoritative read.
    await cache.ensure(true)
    expect(cache.getSnapshot().sources).toContainEqual(base[2])
  })
  it('hides newly loaded descendants while a parent is pending and never restores rows cleared by privacy', async () => {
    const f = fixture({}), cache = f.make()
    const settle = cache.beginArchive(base[2]!)!
    f.load.mockResolvedValue(page([...base, {...source('child', 'topic'), parentTopicHierarchyKey: 'a'}]))
    await cache.ensure(true)
    expect(cache.getSnapshot().sources.map(item => item.sourceRef)).toEqual(['self', 'default', 'b'])
    cache.invalidate(true)
    settle(false)
    expect(cache.getSnapshot().sources).toEqual([])
    cache.dispose()
  })
  it('coalesces background mutation refreshes after an older read, even without a mounted menu', async () => {
    const f = fixture({}), cache = f.make(), old = deferred<ArkmeSourceList>()
    f.load.mockReturnValueOnce(old.promise)
    const first = cache.ensure(true)
    const refresh1 = cache.refreshAfterMutation(), refresh2 = cache.refreshAfterMutation()
    cache.upsert(source('new', 'topic'))
    old.resolve(page())
    await Promise.all([first, refresh1, refresh2])
    expect(f.load).toHaveBeenCalledTimes(2)
    expect(cache.getSnapshot().sources).toEqual(base)
    cache.dispose()
  })
  it('clears cached rows on an explicit privacy error during background revalidation', async () => {
    const f = fixture({}), cache = f.make()
    f.load.mockRejectedValue(Object.assign(Error('locked'), { body: { code: 'topic-privacy-locked' } }))
    await cache.refreshAfterMutation()
    expect(cache.getSnapshot()).toMatchObject({ sources: [], complete: false, error: 'locked' })
  })
  it('keeps all confirmed sibling ranks against a directory read started before creation', async () => {
    const f = fixture({}), cache = f.make(), pending = deferred<ArkmeSourceList>()
    f.load.mockReturnValue(pending.promise)
    const read = cache.ensure(true)
    const created = { ...source('new-topic', 'topic', 0), siblingOrder: 1024 }
    const reordered = base.map((item, index) => ({ ...item, siblingOrder: (index + 2) * 1024 }))
    cache.upsert(created, reordered)
    pending.resolve(page()); await read
    expect(cache.getSnapshot().sources).toEqual([...reordered, created])
    expect(f.getSaved()?.sources.send_to_self).toEqual([...reordered, created])
  })
  it('deduplicates initial reads and keeps the flight across menu unmounts', async () => {
    const f = fixture(), cache = f.make(), pending = deferred<ArkmeSourceList>()
    f.load.mockReturnValue(pending.promise)
    const off = cache.subscribe(() => {}), first = cache.ensure()
    off()
    expect(cache.ensure()).toBe(first)
    await Promise.resolve(); expect(f.load).toHaveBeenCalledTimes(1)
    expect(f.load.mock.calls[0]![1].aborted).toBe(false)
    pending.resolve(page()); await first
    await cache.ensure(); expect(f.load).toHaveBeenCalledTimes(1)
    expect(cache.getSnapshot()).toMatchObject({ complete: true, loading: false })
  })
  it('hydrates only fixed entries after restart, revalidates once against the current Host, and then skips reads within the freshness window', async () => {
    const f = fixture(), first = f.make()
    await first.ensure()
    const restarted = f.make()
    expect(restarted.getSnapshot().sources).toEqual(base.slice(0, 2))
    expect(restarted.getSnapshot().complete).toBe(false)
    await restarted.ensure()
    expect(restarted.getSnapshot().sources).toEqual(base)
    expect(restarted.getSnapshot().complete).toBe(true)
    expect(f.load).toHaveBeenCalledTimes(2)
    await restarted.ensure()
    expect(f.load).toHaveBeenCalledTimes(2)
  })
  it('retains a complete list and its persisted copy through all refresh pages', async () => {
    const f = fixture(), cache = f.make(), last = deferred<ArkmeSourceList>()
    await cache.ensure()
    f.write.mockClear()
    f.load.mockClear()
    f.advance(61_000)
    f.load.mockImplementation(async cursor => cursor ? last.promise : page(base.slice(0, 3), 'next'))
    const pending = cache.ensure(); await vi.waitFor(() => expect(f.load).toHaveBeenCalledTimes(2))
    expect(cache.getSnapshot()).toMatchObject({ sources: base, loading: true, complete: true })
    expect(f.write).not.toHaveBeenCalled()
    last.resolve(page([source('b', 'topic', 21)])); await pending
    expect(cache.getSnapshot().sources.at(-1)?.recordCount).toBe(21)
    expect(f.write).toHaveBeenCalledTimes(1)
  })
  it('publishes cold first pages as incomplete and never persists them as full results', async () => {
    const f = fixture(), cache = f.make(), last = deferred<ArkmeSourceList>()
    f.load.mockImplementation(async cursor => cursor ? last.promise : page(base.slice(0, 3), 'next'))
    const pending = cache.ensure(); await vi.waitFor(() => expect(f.load).toHaveBeenCalledTimes(2))
    expect(cache.getSnapshot()).toMatchObject({ sources: base.slice(0, 3), complete: false, loading: true })
    expect(f.write).not.toHaveBeenCalled()
    last.resolve(page(base.slice(3))); await pending
    expect(f.getSaved()?.selfTopics?.complete).toBe(true)
  })
  it('keeps confirmed creation/rename results against an older in-flight refresh', async () => {
    const f = fixture({}), cache = f.make(), pending = deferred<ArkmeSourceList>()
    f.load.mockReturnValue(pending.promise)
    const task = cache.ensure(true)
    cache.upsert({ ...base[2]!, sourceRef: 'new-ref', displayName: 'renamed' })
    cache.upsert(source('new-topic', 'topic', 0))
    pending.resolve(page()); await task
    expect(cache.getSnapshot().sources.filter(item => item.topicHierarchyKey === 'a')).toEqual([
      expect.objectContaining({ sourceRef: 'new-ref', displayName: 'renamed', recordCount: 10 }),
    ])
    expect(cache.getSnapshot().sources.at(-1)?.sourceRef).toBe('new-topic')
  })
  it('retains known counts on network failure, and manual retry really revalidates', async () => {
    const f = fixture(), cache = f.make()
    await cache.ensure()
    f.load.mockRejectedValueOnce(Error('offline'))
    await cache.ensure(true)
    expect(cache.getSnapshot()).toMatchObject({ sources: base, complete: true, error: 'offline', loading: false })
    await cache.ensure(true)
    expect(f.load.mock.lastCall?.[2]).toBe(true)
    expect(cache.getSnapshot().error).toBe('')
  })
  it('clears visibility immediately on hard invalidation and rejects late old results', async () => {
    const f = fixture({}), cache = f.make(), pending = deferred<ArkmeSourceList>()
    f.load.mockReturnValueOnce(pending.promise)
    const task = cache.ensure(true); await Promise.resolve()
    cache.invalidate(true)
    expect(cache.getSnapshot()).toMatchObject({ sources: [], complete: false })
    pending.resolve(page()); await task
    expect(cache.getSnapshot().sources).toEqual([])
    await cache.ensure()
    expect(cache.getSnapshot().complete).toBe(true)
  })
  it('coalesces mutation bursts and refreshes after an in-flight read without losing the invalidation', async () => {
    vi.useFakeTimers()
    const f = fixture({}), cache = f.make(), pending = deferred<ArkmeSourceList>()
    f.load.mockReturnValueOnce(pending.promise)
    const off = cache.subscribe(() => {})
    const task = cache.ensure(true); await Promise.resolve()
    cache.invalidate(); cache.invalidate(); cache.invalidate()
    await vi.advanceTimersByTimeAsync(250)
    expect(f.load).toHaveBeenCalledTimes(1)
    pending.resolve(page()); await task
    await vi.advanceTimersByTimeAsync(250)
    expect(f.load).toHaveBeenCalledTimes(2)
    off(); cache.dispose()
  })
  it('rejects foreign-environment, incomplete, legacy and expired freshness metadata', async () => {
    const f = fixture({})
    expect(f.make('test').getSnapshot().sources).toEqual([])
    const legacy = fixture({ selfTopics: undefined })
    expect(legacy.make().getSnapshot().complete).toBe(false)
    const incomplete = fixture({ selfTopics: { complete: false, environment: 'prod', refreshedAtMillis: 100_000 } })
    await incomplete.make().ensure(); expect(incomplete.load).toHaveBeenCalledOnce()
    f.advance(8 * 86_400_000)
    expect(f.make().getSnapshot().sources).toEqual([])
  })
  it('reports malformed pagination and stops the spinner instead of declaring partial counts complete', async () => {
    const f = fixture(), cache = f.make()
    f.load.mockResolvedValue({ ...page(), hasMore: true })
    await cache.ensure()
    expect(cache.getSnapshot()).toMatchObject({ loading: false, complete: false, error: '主题加载未完成，请重试' })
    expect(f.write).not.toHaveBeenCalled()
  })

  it('strips persisted send_to_self latestPreview on cold start, revalidates fresh disk cache against the current Host, and wipes unmounted disk caches on provider reset', async () => {
    const store = new Map<string, string>()
    const memoryStorage: Storage = {
      get length() { return store.size },
      clear() { store.clear() },
      getItem(key) { return store.get(key) ?? null },
      key(index) { return [...store.keys()][index] ?? null },
      removeItem(key) { store.delete(key) },
      setItem(key, value) { store.set(key, value) },
    }
    vi.stubGlobal('window', { localStorage: memoryStorage })

    const now = 100_000
    const rawPreLockItems: ArkmeSourceItem[] = [
      { ...source('self', 'send_to_self'), latestPreview: '离线前秘密摘要' },
      { ...source('default', 'default_category'), latestPreview: '未分类秘密摘要' },
      { ...source('locked-topic', 'topic', 3), latestPreview: '已加锁主题秘密摘要' },
    ]
    // Simulate legacy or pre-restart localStorage payload written 5s ago (< FRESH_MS=60s) carrying plaintext latestPreview.
    memoryStorage.setItem('dsh-arkme:navigation:v1:user:42', JSON.stringify({
      version: 1,
      userId: 42,
      directory: 'root',
      updatedAtMillis: now - 5_000,
      sources: { send_to_self: rawPreLockItems },
      selfTopics: { environment: 'prod', complete: true, refreshedAtMillis: now - 5_000 },
    }))

    // 1) Same-Provider cold start with fresh disk cache: constructor MUST strip latestPreview immediately,
    // and ensure() MUST NOT skip revalidation via FRESH_MS.
    const pendingRead = deferred<ArkmeSourceList>()
    const load = vi.fn<(cursor: string | undefined, signal: AbortSignal, refresh: boolean) => Promise<ArkmeSourceList>>()
      .mockReturnValueOnce(pendingRead.promise)
    const coldCache = new SelfTopicDirectoryCache(42, 'prod', load, readNavigationCache, writeNavigationCache, () => now)
    expect(coldCache.getSnapshot().sources.map(item => item.kind)).toEqual(['send_to_self', 'default_category'])
    expect(coldCache.getSnapshot().sources.map(item => item.latestPreview)).toEqual([undefined, undefined])

    const ensureTask = coldCache.ensure()
    await vi.waitFor(() => { expect(load).toHaveBeenCalledTimes(1) })
    // While sources.list is hanging, pre-lock summaries remain absent.
    expect(coldCache.getSnapshot().sources.some(item => item.latestPreview !== undefined)).toBe(false)

    // Current Host returns post-lock epoch 0:0:1 without locked-topic.
    const postLockItems: ArkmeSourceItem[] = [
      { ...source('self', 'send_to_self'), latestPreview: '核验后公开摘要' },
      { ...source('default', 'default_category'), latestPreview: '核验后未分类' },
    ]
    pendingRead.resolve({ directory: 'send_to_self', items: postLockItems, hasMore: false, selfPrivacyEpoch: '0:0:1' })
    await ensureTask
    expect(coldCache.getSnapshot().sources).toEqual(postLockItems)
    // Persisted localStorage copy must also omit plaintext latestPreview for send_to_self.
    expect(readNavigationCache(42)?.sources.send_to_self?.map(item => item.latestPreview)).toEqual([undefined, undefined])
    // Once verified in this Host instance, a subsequent ensure() within FRESH_MS skips redundant fetches.
    await coldCache.ensure()
    expect(load).toHaveBeenCalledTimes(1)
    coldCache.dispose()

    // 2) If auth.status already established epoch 0:0:2 before construction, stale 0:0:1 disk cache is rejected outright.
    reconcileSelfPrivacyHostState({ accountScope: 'prod:42', epoch: '0:0:2', fresh: true, unverified: false }, { userId: 42 })
    // Re-seed stale 0:0:1 metadata as if user hadn't mounted the topic cache when 0:0:2 arrived.
    memoryStorage.setItem('dsh-arkme:navigation:v1:user:42', JSON.stringify({
      version: 1,
      userId: 42,
      directory: 'root',
      updatedAtMillis: now,
      sources: { send_to_self: rawPreLockItems },
      selfTopics: { environment: 'prod', complete: true, refreshedAtMillis: now, privacyEpoch: '0:0:1' },
    }))
    const afterAuthCache = new SelfTopicDirectoryCache(42, 'prod', load, readNavigationCache, writeNavigationCache, () => now)
    expect(afterAuthCache.getSnapshot().sources).toEqual([])
    expect(afterAuthCache.getSnapshot().complete).toBe(false)
    afterAuthCache.dispose()

    // 3) Provider restart (resetSelfPrivacyForProviderInstanceChange without userId) wipes unmounted localStorage send_to_self caches.
    memoryStorage.setItem('dsh-arkme:navigation:v1:user:99', JSON.stringify({
      version: 1,
      userId: 99,
      directory: 'root',
      updatedAtMillis: now,
      sources: { send_to_self: rawPreLockItems },
      selfTopics: { environment: 'prod', complete: true, refreshedAtMillis: now, privacyEpoch: '0:0:0' },
    }))
    resetSelfPrivacyForProviderInstanceChange()
    expect(readNavigationCache(99)?.sources.send_to_self).toBeUndefined()
    expect(readNavigationCache(99)?.selfTopics).toBeUndefined()
    invalidateSelfTopicDirectories(true)
  })

  it('exposes only fixed entries before first Host verification, scrubs legacy plaintext in raw localStorage on read, and withholds unverified topics while first read hangs or fails', async () => {
    const store = new Map<string, string>()
    const memoryStorage: Storage = {
      get length() { return store.size },
      clear() { store.clear() },
      getItem(key) { return store.get(key) ?? null },
      key(index) { return [...store.keys()][index] ?? null },
      removeItem(key) { store.delete(key) },
      setItem(key, value) { store.set(key, value) },
    }
    vi.stubGlobal('window', { localStorage: memoryStorage })

    const now = 200_000
    const rawKey = 'dsh-arkme:navigation:v1:user:42'
    memoryStorage.setItem(rawKey, JSON.stringify({
      version: 1,
      userId: 42,
      directory: 'root',
      updatedAtMillis: now - 3_000,
      sources: {
        root: [{ ...source('self', 'send_to_self'), latestPreview: '根目录旧明文' }],
        send_to_self: [
          { ...source('self', 'send_to_self'), latestPreview: '旧版盘内明文' },
          { ...source('default', 'default_category'), latestPreview: '未分类旧明文' },
          { ...source('locked-topic', 'topic', 7), displayName: '私密主题', latestPreview: '锁前主题密文' },
        ],
      },
      selfTopics: { environment: 'prod', complete: true, refreshedAtMillis: now - 3_000 },
    }))

    const hangingFirstRead = deferred<ArkmeSourceList>()
    const load = vi.fn<(cursor: string | undefined, signal: AbortSignal, refresh: boolean) => Promise<ArkmeSourceList>>()
      .mockReturnValueOnce(hangingFirstRead.promise)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({
        directory: 'send_to_self',
        items: [
          { ...source('self', 'send_to_self'), latestPreview: '核验后发给自己' },
          { ...source('default', 'default_category'), latestPreview: '核验后未分类' },
          { ...source('public-topic', 'topic', 2), displayName: '公开主题', latestPreview: '核验后主题摘要' },
        ],
        hasMore: false,
        selfPrivacyEpoch: '0:0:1',
      })

    // 1) Cold-start constructor: MUST expose ONLY fixed entries (no unverified topic rows), complete=false,
    // AND reading legacy localStorage MUST immediately scrub raw plaintext in-place!
    const cache = new SelfTopicDirectoryCache(42, 'prod', load, readNavigationCache, writeNavigationCache, () => now)
    expect(cache.getSnapshot().complete).toBe(false)
    expect(cache.getSnapshot().sources.map(item => item.kind)).toEqual(['send_to_self', 'default_category'])
    expect(JSON.stringify(cache.getSnapshot())).not.toContain('私密主题')
    expect(JSON.stringify(cache.getSnapshot())).not.toContain('旧版盘内明文')
    const rawAfterRead = memoryStorage.getItem(rawKey) ?? ''
    expect(rawAfterRead).not.toContain('旧版盘内明文')
    expect(rawAfterRead).not.toContain('未分类旧明文')
    expect(rawAfterRead).not.toContain('锁前主题密文')
    expect(rawAfterRead).not.toContain('根目录旧明文')

    // 2) While first read hangs: unverified topic rows stay hidden.
    const firstAttempt = cache.ensure()
    await vi.waitFor(() => { expect(load).toHaveBeenCalledTimes(1) })
    expect(cache.getSnapshot().sources.map(item => item.kind)).toEqual(['send_to_self', 'default_category'])
    expect(JSON.stringify(cache.getSnapshot())).not.toContain('私密主题')

    // 3) First read fails -> unverified topics still stay hidden and complete stays false.
    hangingFirstRead.reject(new Error('timeout'))
    await firstAttempt
    expect(cache.getSnapshot().complete).toBe(false)
    expect(JSON.stringify(cache.getSnapshot())).not.toContain('私密主题')

    // Second read also fails -> still hidden.
    await cache.ensure()
    expect(load).toHaveBeenCalledTimes(2)
    expect(cache.getSnapshot().complete).toBe(false)
    expect(JSON.stringify(cache.getSnapshot())).not.toContain('私密主题')

    // 4) Third read verifies against current Host -> verified public topic appears, raw storage still omits latestPreview.
    await cache.ensure()
    expect(load).toHaveBeenCalledTimes(3)
    expect(cache.getSnapshot().complete).toBe(true)
    expect(cache.getSnapshot().sources.map(item => item.sourceRef)).toEqual(['self', 'default', 'public-topic'])
    expect(memoryStorage.getItem(rawKey) ?? '').not.toContain('核验后主题摘要')
    cache.dispose()
  })

  it('removes oversized legacy navigation cache (>2MB) containing personal plaintext on cold start even when initial Host read fails', async () => {
    const store = new Map<string, string>()
    const memoryStorage: Storage = {
      get length() { return store.size },
      clear() { store.clear() },
      getItem(key) { return store.get(key) ?? null },
      key(index) { return [...store.keys()][index] ?? null },
      removeItem(key) { store.delete(key) },
      setItem(key, value) { store.set(key, value) },
    }
    vi.stubGlobal('window', { localStorage: memoryStorage })

    const rawKey = 'dsh-arkme:navigation:v1:user:42'
    const hugePadding = '密'.repeat(2_100_000)
    memoryStorage.setItem(rawKey, JSON.stringify({
      version: 1,
      userId: 42,
      directory: 'send_to_self',
      updatedAtMillis: 100_000,
      sources: {
        send_to_self: [
          { ...source('self', 'send_to_self'), latestPreview: `超大旧盘隐私明文-${hugePadding}` },
        ],
      },
      selfTopics: { environment: 'prod', complete: true, refreshedAtMillis: 100_000 },
    }))
    expect((memoryStorage.getItem(rawKey) ?? '').length).toBeGreaterThan(2_000_000)

    const load = vi.fn<(cursor: string | undefined, signal: AbortSignal, refresh: boolean) => Promise<ArkmeSourceList>>()
      .mockRejectedValue(new Error('host unavailable'))
    const cache = new SelfTopicDirectoryCache(42, 'prod', load, readNavigationCache, writeNavigationCache, () => 200_000)
    await cache.ensure()
    expect(memoryStorage.getItem(rawKey)).toBeNull()
    expect(readNavigationCache(42, memoryStorage)).toBeUndefined()
    cache.dispose()
  })
})
