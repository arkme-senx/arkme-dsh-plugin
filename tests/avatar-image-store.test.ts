import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { ARKME_AVATAR_LOAD_BACKOFF_CODE, InMemoryArkmeAvatarImageStore, isArkmeAvatarBackoffError } from '../src/client/avatar-image-store.js'

function imagePayload(value: string) {
  return {
    mediaType: 'image/png',
    dataBase64: Buffer.from(value).toString('base64'),
  }
}

function imageDataUrl(value: string): string {
  return `data:image/png;base64,${Buffer.from(value).toString('base64')}`
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function clientSourceFiles(directory: URL, prefix = ''): Array<{ name: string; source: string }> {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = `${prefix}${entry.name}`
    if (entry.isDirectory()) return clientSourceFiles(new URL(`${entry.name}/`, directory), `${name}/`)
    if (!entry.isFile() || !/\.(?:ts|tsx)$/.test(entry.name)) return []
    return [{ name, source: readFileSync(new URL(entry.name, directory), 'utf8') }]
  })
}

describe('InMemoryArkmeAvatarImageStore', () => {
  it('serves a visible mutable avatar from disk while a download and a prewarm are queued', async () => {
    const download = deferred<ReturnType<typeof imagePayload>>()
    const warming = deferred<undefined>()
    const reader = vi.fn(() => download.promise)
    const cachedReader = vi.fn(async (ref: string) => ref === 'visible' ? imagePayload('disk') : undefined)
    const warmReader = vi.fn().mockReturnValueOnce(warming.promise).mockResolvedValue(undefined)
    const store = new InMemoryArkmeAvatarImageStore({ reader, cachedReader, warmReader, canProbeCache: () => true, concurrency: 1 })
    store.activateScope('test:1')
    const cold = store.load('miss')
    await vi.waitFor(() => expect(reader).toHaveBeenCalledOnce())
    const warm = store.warmFromDisk('test:1', 'warm', 'warm')
    const queuedWarm = store.warmFromDisk('test:1', 'queued-warm', 'queued-warm')
    const visible = store.load('visible')
    warming.resolve(undefined)
    await expect(visible).resolves.toBe(imageDataUrl('disk'))
    expect(cachedReader.mock.invocationCallOrder[1]).toBeLessThan(warmReader.mock.invocationCallOrder[1]!)
    expect(reader).toHaveBeenCalledOnce()
    download.resolve(imagePayload('network'))
    await Promise.all([warm, queuedWarm, cold])
  })

  it('warms only from disk and drops in-flight warmups on account change', async () => {
    const disk = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn(async () => imagePayload('network'))
    const warmReader = vi.fn().mockResolvedValueOnce(imagePayload('disk')).mockReturnValueOnce(disk.promise)
    const store = new InMemoryArkmeAvatarImageStore({ reader, warmReader })
    store.activateScope('test:1')
    await store.warmFromDisk('test:1', 'grant-a', 'avatar-a')
    await expect(store.load('new-grant-a', 'avatar-a')).resolves.toBe(imageDataUrl('disk'))
    const warming = store.warmFromDisk('test:1', 'grant-b', 'avatar-b')
    store.activateScope('test:2')
    disk.resolve(imagePayload('old-account'))
    await warming
    expect(store.current('avatar-a')).toBeUndefined()
    expect(store.current('avatar-b')).toBeUndefined()
    expect(reader).not.toHaveBeenCalled()
  })

  it('forces a targeted mutable refresh and removes a revoked image', async () => {
    const revoked = new Error('revoked')
    const reader = vi.fn().mockResolvedValueOnce(imagePayload('disk')).mockRejectedValueOnce(revoked)
    const store = new InMemoryArkmeAvatarImageStore({ reader, invalidateOnError: error => error === revoked })
    await store.load('profile')
    const listener = vi.fn()
    const stop = store.subscribe('profile', listener)
    await store.revalidateActive(['profile'])
    expect(reader).toHaveBeenLastCalledWith('profile', true)
    expect(store.current('profile')).toBeUndefined()
    expect(listener).toHaveBeenLastCalledWith(undefined)
    stop()
  })
  it('shares twenty rotating Team grants by display identity and revalidates with the latest grant', async () => {
    const pending = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValue(imagePayload('new'))
    const store = new InMemoryArkmeAvatarImageStore({ reader })
    store.activateScope('test:1999')
    const loads = Array.from({length:20}, (_, i) => store.load(`grant-${i}`, 'member-avatar'))
    expect(reader).toHaveBeenCalledTimes(1)
    pending.resolve(imagePayload('old'))
    await Promise.all(loads)
    expect(store.current('member-avatar')).toBe(imageDataUrl('old'))
    const stop = store.subscribe('member-avatar', () => undefined)
    await store.revalidateActive()
    expect(reader.mock.calls[1]![0]).toBe('grant-19')
    expect(store.current('member-avatar')).toBe(imageDataUrl('new'))
    store.activateScope('test:1998')
    expect(store.current('member-avatar')).toBeUndefined()
    stop()
  })

  it('reports one failure for a shared load without adding retries or changing the rejection', async () => {
    let now = 100
    const pending = deferred<ReturnType<typeof imagePayload>>()
    const error = new Error('offline')
    const onLoadFailure = vi.fn()
    const reader = vi.fn(async () => await pending.promise)
    const store = new InMemoryArkmeAvatarImageStore({ reader, onLoadFailure, now: () => now })
    store.activateScope('prod:42')
    const first = store.load('avatar-a')
    const duplicate = store.load('avatar-a')
    now = 175
    pending.reject(error)
    const results = await Promise.allSettled([first, duplicate])
    expect(results).toEqual([{ status: 'rejected', reason: error }, { status: 'rejected', reason: error }])
    expect(onLoadFailure).toHaveBeenCalledExactlyOnceWith({
      imageRef: 'avatar-a', scopeKey: 'prod:42', error, trigger: 'load', hasCachedImage: false, durationMillis: 75,
    })
    expect(reader).toHaveBeenCalledOnce()
    expect(store.current('avatar-a')).toBeUndefined()
  })

  it('reports revalidation failures while preserving the last successful image', async () => {
    const error = new Error('offline')
    const onLoadFailure = vi.fn(() => { throw new Error('diagnostic sink failed') })
    const reader = vi.fn().mockResolvedValueOnce(imagePayload('old')).mockRejectedValueOnce(error)
    const store = new InMemoryArkmeAvatarImageStore({ reader, onLoadFailure })
    await store.load('avatar-a')
    store.subscribe('avatar-a', () => undefined)
    expect(onLoadFailure).not.toHaveBeenCalled()
    await expect(store.revalidateActive()).resolves.toBeUndefined()
    expect(onLoadFailure).toHaveBeenCalledWith(expect.objectContaining({ error, trigger: 'revalidate', hasCachedImage: true }))
    expect(store.current('avatar-a')).toBe(imageDataUrl('old'))
  })

  it('does not report expected cancellation when the account scope changes', async () => {
    const pending = deferred<ReturnType<typeof imagePayload>>()
    const onLoadFailure = vi.fn()
    const store = new InMemoryArkmeAvatarImageStore({ reader: async () => await pending.promise, onLoadFailure })
    store.activateScope('prod:42')
    const load = store.load('avatar-a')
    store.activateScope('prod:43')
    pending.resolve(imagePayload('old-account'))
    await expect(load).rejects.toThrow('Avatar image scope changed')
    expect(onLoadFailure).not.toHaveBeenCalled()
  })

  it('single-flights concurrent loads and caches the successful image', async () => {
    const pending = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn(async () => await pending.promise)
    const store = new InMemoryArkmeAvatarImageStore({ reader })

    const first = store.load('avatar-a')
    const concurrent = store.load('avatar-a')
    expect(reader).toHaveBeenCalledTimes(1)

    pending.resolve(imagePayload('first'))
    await expect(Promise.all([first, concurrent])).resolves.toEqual([
      imageDataUrl('first'),
      imageDataUrl('first'),
    ])
    expect(store.current('avatar-a')).toBe(imageDataUrl('first'))
  })

  it('keeps the stale image visible while a changed active image is revalidated', async () => {
    let now = 1_000
    const pending = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn()
      .mockResolvedValueOnce(imagePayload('old'))
      .mockImplementationOnce(async () => await pending.promise)
    const store = new InMemoryArkmeAvatarImageStore({
      reader,
      now: () => now,
      ttlMillis: 100,
      jitterMillis: () => 0,
    })
    await store.load('avatar-a')
    const listener = vi.fn()
    store.subscribe('avatar-a', listener)
    listener.mockClear()
    now += 101

    const refresh = store.revalidateActive()
    expect(store.current('avatar-a')).toBe(imageDataUrl('old'))
    expect(listener).not.toHaveBeenCalled()

    pending.resolve(imagePayload('new'))
    await refresh
    expect(store.current('avatar-a')).toBe(imageDataUrl('new'))
    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith(imageDataUrl('new'))
  })

  it('does not notify subscribers when revalidation returns identical content', async () => {
    const reader = vi.fn(async () => imagePayload('same'))
    const store = new InMemoryArkmeAvatarImageStore({ reader })
    await store.load('avatar-a')
    const listener = vi.fn()
    store.subscribe('avatar-a', listener)

    await store.revalidateActive()

    expect(reader).toHaveBeenCalledTimes(2)
    expect(listener).not.toHaveBeenCalled()
  })

  it('keeps the last successful image when active revalidation fails', async () => {
    const reader = vi.fn()
      .mockResolvedValueOnce(imagePayload('old'))
      .mockRejectedValueOnce(new Error('offline'))
    const store = new InMemoryArkmeAvatarImageStore({ reader })
    await store.load('avatar-a')
    const listener = vi.fn()
    store.subscribe('avatar-a', listener)

    await store.revalidateActive()

    expect(store.current('avatar-a')).toBe(imageDataUrl('old'))
    expect(listener).not.toHaveBeenCalled()
  })

  it('revalidates subscribed references only and deduplicates shared references', async () => {
    const reader = vi.fn(async (imageRef: string) => imagePayload(imageRef))
    const store = new InMemoryArkmeAvatarImageStore({ reader })
    await Promise.all([
      store.load('avatar-active'),
      store.load('avatar-inactive'),
    ])
    const disposeFirst = store.subscribe('avatar-active', () => undefined)
    const disposeSecond = store.subscribe('avatar-active', () => undefined)
    reader.mockClear()

    await store.revalidateActive()

    expect(reader).toHaveBeenCalledOnce()
    expect(reader).toHaveBeenCalledWith('avatar-active')
    disposeFirst()
    disposeSecond()
  })

  it('clears account-scoped values and tells mounted subscribers to discard old images', async () => {
    const store = new InMemoryArkmeAvatarImageStore({
      reader: async () => imagePayload('old-account'),
    })
    store.activateScope('prod:1001')
    await store.load('avatar-a')
    const listener = vi.fn()
    store.subscribe('avatar-a', listener)

    store.activateScope('prod:2002')

    expect(store.current('avatar-a')).toBeUndefined()
    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith(undefined)
  })

  it('reloads mounted references after an authenticated scope change', async () => {
    let accountImage = 'first-account'
    const store = new InMemoryArkmeAvatarImageStore({ reader: async () => imagePayload(accountImage) })
    store.activateScope('prod:1001')
    await store.load('avatar-a')
    const listener = vi.fn()
    store.subscribe('avatar-a', listener)
    accountImage = 'second-account'

    store.activateScope('prod:2002')

    await vi.waitFor(() => { expect(store.current('avatar-a')).toBe(imageDataUrl('second-account')) })
    expect(listener.mock.calls).toEqual([[undefined], [imageDataUrl('second-account')]])
  })

  it('does not let an old-account in-flight read repopulate the cleared store', async () => {
    const pending = deferred<ReturnType<typeof imagePayload>>()
    const store = new InMemoryArkmeAvatarImageStore({
      reader: async () => await pending.promise,
    })
    store.activateScope('prod:1001')

    const staleLoad = store.load('avatar-a')
    store.activateScope('prod:2002')
    pending.resolve(imagePayload('old-account'))

    await expect(staleLoad).rejects.toThrow('Avatar image scope changed')
    expect(store.current('avatar-a')).toBeUndefined()
  })

  it('drops queued old-account reads so they cannot block the new account', async () => {
    const firstPending = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn(async (imageRef: string) => {
      if (imageRef === 'old-a') return await firstPending.promise
      return imagePayload(imageRef)
    })
    const store = new InMemoryArkmeAvatarImageStore({ reader, concurrency: 1 })
    store.activateScope('prod:1001')

    const firstOldLoad = store.load('old-a')
    const queuedOldLoad = store.load('old-b')
    store.activateScope('prod:2002')
    const newLoad = store.load('new-a')
    firstPending.resolve(imagePayload('old-a'))

    await expect(firstOldLoad).rejects.toThrow('Avatar image scope changed')
    await expect(queuedOldLoad).rejects.toThrow('Avatar image scope changed')
    await expect(newLoad).resolves.toBe(imageDataUrl('new-a'))
    expect(reader.mock.calls.map(([imageRef]) => imageRef)).toEqual(['old-a', 'new-a'])
  })

  it('does not invalidate values when the same account scope is activated again', async () => {
    const store = new InMemoryArkmeAvatarImageStore({ reader: async () => imagePayload('same-account') })
    store.activateScope('prod:1001')
    await store.load('avatar-a')
    const listener = vi.fn()
    store.subscribe('avatar-a', listener)

    store.activateScope('prod:1001')

    expect(store.current('avatar-a')).toBe(imageDataUrl('same-account'))
    expect(listener).not.toHaveBeenCalled()
  })

  it('bounds parallel Browser reads without serializing independent avatars', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<ReturnType<typeof imagePayload>>>>()
    let active = 0
    let peak = 0
    const reader = vi.fn(async (imageRef: string) => {
      active += 1
      peak = Math.max(peak, active)
      const operation = deferred<ReturnType<typeof imagePayload>>()
      pending.set(imageRef, operation)
      try { return await operation.promise }
      finally { active -= 1 }
    })
    const store = new InMemoryArkmeAvatarImageStore({ reader, concurrency: 2 })

    const loads = ['avatar-a', 'avatar-b', 'avatar-c', 'avatar-d'].map(async imageRef => await store.load(imageRef))
    expect(reader).toHaveBeenCalledTimes(2)
    expect(peak).toBe(2)

    pending.get('avatar-a')?.resolve(imagePayload('avatar-a'))
    pending.get('avatar-b')?.resolve(imagePayload('avatar-b'))
    await vi.waitFor(() => { expect(reader).toHaveBeenCalledTimes(4) })
    expect(peak).toBe(2)

    pending.get('avatar-c')?.resolve(imagePayload('avatar-c'))
    pending.get('avatar-d')?.resolve(imagePayload('avatar-d'))
    await expect(Promise.all(loads)).resolves.toEqual([
      imageDataUrl('avatar-a'), imageDataUrl('avatar-b'), imageDataUrl('avatar-c'), imageDataUrl('avatar-d'),
    ])
  })
})

describe('avatar image ownership boundary', () => {
  it('keeps image.read behind its avatar and private-original owners', () => {
    const clientDirectory = new URL('../src/client/', import.meta.url)
    const directReaders = clientSourceFiles(clientDirectory)
      // Match invocations, not the read-only transport scheduling allowlist.
      .filter(file => /\(\s*['"]image\.read['"]/.test(file.source))
      .map(file => file.name)

    // Private team originals must reauthorize reads instead of using the persistent avatar cache.
    expect(directReaders.sort()).toEqual(['TeamWorldImages.tsx', 'avatar-image-runtime.ts'].sort())
  })
})

it('bounds inactive avatar retention while protecting a mounted row', async () => {
  const store = new InMemoryArkmeAvatarImageStore({ reader: async () => ({ mediaType: 'image/png', dataBase64: 'AA==' }) })
  store.activateScope('test:1')
  const stop = store.subscribe('mounted', () => undefined)
  await store.load('mounted')
  for (let index = 0; index < 300; index++) await store.load(`past-${index}`)
  expect(store.current('past-0')).toBeUndefined()
  expect(store.current('mounted')).toBeDefined()
  expect(store.current('past-299')).toBeDefined()
  stop()
})


describe('persistent immutable avatar fast path', () => {
  it('restores a new page store before slow remote avatars release their permits', async () => {
    const disk = new Map<string, ReturnType<typeof imagePayload>>()
    const persistentCache = {
      read: vi.fn(async (scope: string, ref: string) => disk.get(`${scope}/${ref}`)),
      write: vi.fn(async (scope: string, ref: string, payload: ReturnType<typeof imagePayload>) => { disk.set(`${scope}/${ref}`, payload) }),
    }
    const ref = 'file_asset://avatar-cached-role'
    const beforeReload = new InMemoryArkmeAvatarImageStore({ reader: async () => imagePayload('role'), persistentCache })
    beforeReload.activateScope('prod:4')
    await beforeReload.load(ref)
    const slow = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn(async () => await slow.promise)
    const afterReload = new InMemoryArkmeAvatarImageStore({ reader, persistentCache, concurrency: 1 })
    afterReload.activateScope('prod:4')
    const blocked = afterReload.load('remote-profile')
    await expect(afterReload.load(ref)).resolves.toBe(imageDataUrl('role'))
    expect(reader).toHaveBeenCalledExactlyOnceWith('remote-profile')
    slow.resolve(imagePayload('remote'))
    await blocked
  })

  it('deduplicates disk misses and falls back when browser storage is unavailable', async () => {
    const reader = vi.fn(async () => imagePayload('host'))
    const persistentCache = { read: vi.fn().mockRejectedValue(new Error('storage denied')), write: vi.fn().mockRejectedValue(new Error('quota')) }
    const store = new InMemoryArkmeAvatarImageStore({ reader, persistentCache })
    store.activateScope('prod:4')
    const ref = 'file_asset://avatar-cached-role'
    await expect(Promise.all([store.load(ref), store.load(ref)])).resolves.toEqual([imageDataUrl('host'),imageDataUrl('host')])
    expect(reader).toHaveBeenCalledTimes(1)
    expect(persistentCache.read).toHaveBeenCalledExactlyOnceWith('prod:4', ref)
  })

  it('rejects an old-account disk result before displaying or fetching it', async () => {
    const disk = deferred<ReturnType<typeof imagePayload>>()
    const reader = vi.fn()
    const store = new InMemoryArkmeAvatarImageStore({ reader, persistentCache: { read: async () => await disk.promise, write: vi.fn() } })
    store.activateScope('prod:4')
    const stale = store.load('file_asset://avatar-cached-role')
    store.activateScope('prod:5')
    disk.resolve(imagePayload('private'))
    await expect(stale).rejects.toThrow('Avatar image scope changed')
    expect(reader).not.toHaveBeenCalled()
    expect(store.current('file_asset://avatar-cached-role')).toBeUndefined()
  })
})

it('reserves Host-cache read capacity even before this browser has cached the file asset', async () => {
  const slow = deferred<ReturnType<typeof imagePayload>>()
  const reader = vi.fn(async (ref: string) => ref.startsWith('file_asset://') ? imagePayload('host-local') : await slow.promise)
  const store = new InMemoryArkmeAvatarImageStore({ reader, concurrency: 1 })
  const profile = store.load('slow-profile')
  await expect(store.load('file_asset://avatar-local-host')).resolves.toBe(imageDataUrl('host-local'))
  expect(reader).toHaveBeenCalledTimes(2)
  slow.resolve(imagePayload('profile'))
  await profile
})

it('probes Host cache outside the two occupied immutable download permits', async () => {
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const reader = vi.fn(async () => { await slow; return imagePayload('download') })
  const cachedReader = vi.fn(async (ref: string) => ref.endsWith('cached') ? imagePayload('local') : undefined)
  const store = new InMemoryArkmeAvatarImageStore({ reader, cachedReader })
  store.activateScope('prod:4')
  const cold = [store.load('file_asset://cold-one'),store.load('file_asset://cold-two')]
  await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(2))
  try {
    await expect(store.load('file_asset://host-cached')).resolves.toBe(imageDataUrl('local'))
    expect(reader).toHaveBeenCalledTimes(2)
  } finally { release(); await Promise.all(cold) }
})

it('does not deliver an old account cache probe after switching accounts', async () => {
 const disk=deferred<ReturnType<typeof imagePayload>>()
 const reader=vi.fn()
 const store=new InMemoryArkmeAvatarImageStore({reader,cachedReader:async()=>await disk.promise})
 store.activateScope('prod:4')
 const old=store.load('file_asset://host-cached')
 await new Promise(resolve=>setTimeout(resolve,0))
 store.activateScope('prod:5')
 disk.resolve(imagePayload('old account'))
 await expect(old).rejects.toThrow('Avatar image scope changed')
 expect(reader).not.toHaveBeenCalled()
 expect(store.current('file_asset://host-cached')).toBeUndefined()
})

describe('cross-window avatar projections', () => {
  it('restores target-only same-account images synchronously without starting reads', async () => {
    const mainReader = vi.fn(async () => imagePayload('cached'))
    const main = new InMemoryArkmeAvatarImageStore({reader:mainReader})
    main.activateScope('prod:7')
    await main.load('target-avatar'); await main.load('unrelated-avatar')
    const snapshot = main.snapshot('prod:7',['target-avatar','pending-avatar'])
    expect(snapshot.map(image=>image.reference)).toEqual(['target-avatar'])
    expect(main.snapshot('test:7',['target-avatar'])).toEqual([])
    const childReader = vi.fn(async () => imagePayload('remote'))
    const child = new InMemoryArkmeAvatarImageStore({reader:childReader})
    child.activateScope('prod:7'); child.restore('test:7',snapshot)
    expect(child.current('target-avatar')).toBeUndefined()
    child.restore('prod:7',snapshot)
    expect(child.current('target-avatar')).toBe(imageDataUrl('cached'))
    await expect(child.load('target-avatar')).resolves.toBe(imageDataUrl('cached'))
    expect(childReader).not.toHaveBeenCalled()
    expect(child.current('unrelated-avatar')).toBeUndefined()
    child.activateScope('prod:8'); expect(child.current('target-avatar')).toBeUndefined()
  })
  it('preserves stale bytes during a failed refresh without replacing a newer local image', async () => {
    let now=10
    const main = new InMemoryArkmeAvatarImageStore({reader:async()=>imagePayload('old'),now:()=>now,ttlMillis:5,jitterMillis:0})
    main.activateScope('prod:7'); await main.load('ref')
    now=20
    const reader=vi.fn(async()=>{throw new Error('offline')})
    const child=new InMemoryArkmeAvatarImageStore({reader,now:()=>now})
    child.activateScope('prod:7'); child.restore('prod:7',main.snapshot('prod:7',['ref']))
    expect(child.current('ref')).toBe(imageDataUrl('old'))
    await expect(child.load('ref')).rejects.toThrow('offline')
    expect(child.current('ref')).toBe(imageDataUrl('old'))
    const fresh={cacheKey:'ref',reference:'ref',value:imageDataUrl('new'),expiresAtMillis:100}
    child.restore('prod:7',[fresh]); expect(child.current('ref')).toBe(imageDataUrl('old'))
  })
  it('does not wait for unresolved images and bounds or rejects transferred payloads', async () => {
    const pending=deferred<ReturnType<typeof imagePayload>>()
    const store=new InMemoryArkmeAvatarImageStore({reader:async()=>await pending.promise})
    store.activateScope('prod:7'); const load=store.load('pending')
    expect(store.snapshot('prod:7',['pending'])).toEqual([])
    store.restore('prod:7',[{cacheKey:'invalid',reference:'invalid',value:'https://remote/image.png',expiresAtMillis:100}])
    expect(store.current('invalid')).toBeUndefined()
    pending.resolve(imagePayload('x'.repeat(140_000))); await load
    expect(store.snapshot('prod:7',['pending'])).toEqual([])
  })
})

describe('avatar failure exponential backoff', () => {
  it('enforces exponential cooldown steps, suppresses duplicate reads during cooldown, and resets on success/scope/refresh', async () => {
    let now = 1_000
    const timeoutErr = Object.assign(new Error('timeout'), { body: { code: 'image-download-timeout', retryable: true } })
    const onLoadFailure = vi.fn()
    let shouldFail = true
    const reader = vi.fn(async () => {
      if (shouldFail) throw timeoutErr
      return imagePayload('recovered')
    })
    const store = new InMemoryArkmeAvatarImageStore({
      reader,
      onLoadFailure,
      now: () => now,
      failureBackoffMs: [5_000, 15_000, 30_000, 60_000],
    })
    store.activateScope('prod:11')

    // 1st failure -> 5_000ms backoff (until 6_000)
    await expect(store.load('avatar-slow')).rejects.toBe(timeoutErr)
    expect(reader).toHaveBeenCalledTimes(1)
    expect(onLoadFailure).toHaveBeenCalledTimes(1)
    expect(store.failureBackoffUntil('avatar-slow')).toBe(6_000)

    // Repeated loads during cooldown reject immediately with backoff code without calling reader or onLoadFailure.
    now = 5_999
    const blockedErr = await store.load('avatar-slow').catch(err => err)
    expect(isArkmeAvatarBackoffError(blockedErr)).toBe(true)
    expect(blockedErr.body.code).toBe(ARKME_AVATAR_LOAD_BACKOFF_CODE)
    expect(reader).toHaveBeenCalledTimes(1)
    expect(onLoadFailure).toHaveBeenCalledTimes(1)

    // After cooldown expires -> 2nd failure escalates to 15_000ms (until 21_000), not reset to 5_000ms.
    now = 6_000
    await expect(store.load('avatar-slow')).rejects.toBe(timeoutErr)
    expect(reader).toHaveBeenCalledTimes(2)
    expect(store.failureBackoffUntil('avatar-slow')).toBe(21_000)

    // Explicit targeted revalidateActive([ref]) (refresh = true) bypasses cooldown and clears backoff on success.
    const stop = store.subscribe('avatar-slow', () => undefined)
    shouldFail = false
    now = 7_000
    await store.revalidateActive(['avatar-slow'])
    expect(reader).toHaveBeenCalledTimes(3)
    expect(store.current('avatar-slow')).toBe(imageDataUrl('recovered'))
    expect(store.failureBackoffUntil('avatar-slow')).toBeUndefined()
    stop()

    // Account switch clears backoff immediately.
    shouldFail = true
    await expect(store.load('avatar-switch')).rejects.toBe(timeoutErr)
    expect(store.failureBackoffUntil('avatar-switch')).toBe(12_000)
    store.activateScope('prod:22')
    expect(store.failureBackoffUntil('avatar-switch')).toBeUndefined()
  })

  it('bounds failure backoff entries via LRU eviction (<= 256)', async () => {
    let now = 1_000
    const reader = vi.fn(async () => { throw new Error('offline') })
    const store = new InMemoryArkmeAvatarImageStore({
      reader,
      now: () => now,
      failureBackoffMs: [5_000],
    })
    store.activateScope('prod:11')
    for (let i = 0; i < 270; i += 1) {
      await expect(store.load(`bad-${String(i)}`)).rejects.toThrow('offline')
    }
    expect(store.failureBackoffUntil('bad-0')).toBeUndefined()
    expect(store.failureBackoffUntil('bad-269')).toBe(6_000)
  })

  it('auto-recovers visible subscribers once backoff expires using the latest rotating grant, allows local cache probes during cooldown, and cancels timers on unmount/scope change', async () => {
    vi.useFakeTimers()
    try {
      let now = 1_000
      let shouldFail = true
      const readerCalls: string[] = []
      const reader = vi.fn(async (ref: string) => {
        readerCalls.push(ref)
        if (shouldFail) throw Object.assign(new Error('network blip'), { body: { code: 'image-download-timeout', retryable: true } })
        return imagePayload(`ok:${ref}`)
      })
      let diskHit: ReturnType<typeof imagePayload> | undefined
      const cachedReader = vi.fn(async () => diskHit)
      const store = new InMemoryArkmeAvatarImageStore({
        reader,
        cachedReader,
        canProbeCache: () => true,
        now: () => now,
        failureBackoffMs: [5_000, 15_000],
      })
      store.activateScope('prod:11')

      const cacheKey = 'a'.repeat(64)
      const subA = vi.fn()
      const subB = vi.fn()
      const unsubA = store.subscribe(cacheKey, subA)
      const unsubB = store.subscribe(cacheKey, subB)

      // Two subscribers share one initial transient failure with grant-v1.
      const [r1, r2] = await Promise.allSettled([
        store.load('team-app-image.grant-v1', cacheKey),
        store.load('team-app-image.grant-v1', cacheKey),
      ])
      expect(r1.status).toBe('rejected')
      expect(r2.status).toBe('rejected')
      expect(readerCalls).toEqual(['team-app-image.grant-v1'])

      // During cooldown, a newer rotating grant arrives; remote is blocked, but the latest grant is retained.
      now = 3_000
      await expect(store.load('team-app-image.grant-v2', cacheKey)).rejects.toMatchObject({
        body: { code: ARKME_AVATAR_LOAD_BACKOFF_CODE },
      })
      expect(readerCalls).toEqual(['team-app-image.grant-v1'])

      // Advance to cooldown expiry (5_000ms after t=1_000 -> t=6_000): Store auto-recovers ONCE using latest grant-v2.
      shouldFail = false
      now = 6_000
      await vi.advanceTimersByTimeAsync(5_000)
      expect(readerCalls).toEqual(['team-app-image.grant-v1', 'team-app-image.grant-v2'])
      expect(store.current(cacheKey)).toBe(imageDataUrl('ok:team-app-image.grant-v2'))
      expect(subA).toHaveBeenLastCalledWith(imageDataUrl('ok:team-app-image.grant-v2'))
      expect(subB).toHaveBeenLastCalledWith(imageDataUrl('ok:team-app-image.grant-v2'))
      unsubA()
      unsubB()

      // Verify local cache probe (e.g. syncActiveFromCache) still succeeds during remote cooldown and clears backoff.
      shouldFail = true
      const cacheKey2 = 'b'.repeat(64)
      const sub2 = vi.fn()
      const unsub2 = store.subscribe(cacheKey2, sub2)
      await expect(store.load('team-app-image.grant-c1', cacheKey2)).rejects.toThrow('network blip')
      expect(store.failureBackoffUntil(cacheKey2)).toBe(11_000)
      diskHit = imagePayload('host-disk-hit')
      now = 7_000
      await store.syncActiveFromCache([cacheKey2])
      expect(store.current(cacheKey2)).toBe(imageDataUrl('host-disk-hit'))
      expect(store.failureBackoffUntil(cacheKey2)).toBeUndefined()
      expect(sub2).toHaveBeenLastCalledWith(imageDataUrl('host-disk-hit'))
      unsub2()

      // Verify unsubscribing last listener cancels scheduled recovery timer (no background polling after unmount).
      diskHit = undefined
      const cacheKey3 = 'c'.repeat(64)
      const unsub3 = store.subscribe(cacheKey3, () => undefined)
      await expect(store.load('team-app-image.grant-d1', cacheKey3)).rejects.toThrow('network blip')
      const countBeforeUnmount = reader.mock.calls.length
      unsub3()
      now = 20_000
      await vi.advanceTimersByTimeAsync(20_000)
      expect(reader.mock.calls.length).toBe(countBeforeUnmount)
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers immediately when a fresh rotating grant replaces an expired grant that failed with team-reference-invalid, both during cooldown and while in-flight (R2-002)', async () => {
    let now = 1_000
    const invalidGrantErr = Object.assign(new Error('expired signed url'), {
      body: { code: 'team-reference-invalid', retryable: false },
    })
    const calls: string[] = []
    let releaseFirst!: () => void
    const firstPending = new Promise<void>(resolve => { releaseFirst = resolve })
    const reader = vi.fn(async (ref: string) => {
      calls.push(ref)
      if (ref === 'team-grant.expired-1' || ref === 'team-grant.expired-2') throw invalidGrantErr
      if (ref === 'team-grant.inflight-expired') {
        await firstPending
        throw invalidGrantErr
      }
      return imagePayload(`ok:${ref}`)
    })
    const store = new InMemoryArkmeAvatarImageStore({
      reader,
      now: () => now,
      failureBackoffMs: [5_000, 15_000],
      invalidateOnError: error => (error as { body?: { code?: string } })?.body?.code === 'team-reference-invalid',
    })
    store.activateScope('prod:11')

    // Case 1: expired-1 fails permanently -> same expired-1 stays suppressed during cooldown,
    // but a newly rotated valid grant-2 bypasses the expired grant's permanent backoff and recovers.
    const key1 = 'd'.repeat(64)
    const sub1 = vi.fn()
    const unsub1 = store.subscribe(key1, sub1)
    await expect(store.load('team-grant.expired-1', key1)).rejects.toBe(invalidGrantErr)
    now = 2_000
    await expect(store.load('team-grant.expired-1', key1)).rejects.toMatchObject({
      body: { code: ARKME_AVATAR_LOAD_BACKOFF_CODE },
    })
    await expect(store.load('team-grant.valid-2', key1)).resolves.toBe(imageDataUrl('ok:team-grant.valid-2'))
    expect(sub1).toHaveBeenLastCalledWith(imageDataUrl('ok:team-grant.valid-2'))
    expect(store.failureBackoffUntil(key1)).toBeUndefined()
    unsub1()

    // Case 2: valid-3 arrives WHILE inflight-expired is still running; when inflight-expired rejects with
    // team-reference-invalid, it does not poison valid-3 and valid-3 recovers automatically.
    const key2 = 'e'.repeat(64)
    const sub2 = vi.fn()
    const unsub2 = store.subscribe(key2, sub2)
    const oldLoad = store.load('team-grant.inflight-expired', key2)
    const rotatedLoad = store.load('team-grant.valid-3', key2)
    releaseFirst()
    await expect(oldLoad).rejects.toBe(invalidGrantErr)
    await expect(rotatedLoad).resolves.toBe(imageDataUrl('ok:team-grant.valid-3'))
    expect(sub2).toHaveBeenLastCalledWith(imageDataUrl('ok:team-grant.valid-3'))
    expect(store.failureBackoffUntil(key2)).toBeUndefined()
    unsub2()

    // Case 3: if two distinct grants both fail permanently, re-submitting the first failed grant stays suppressed (no ping-pong).
    const key3 = 'f'.repeat(64)
    await expect(store.load('team-grant.expired-1', key3)).rejects.toBe(invalidGrantErr)
    await expect(store.load('team-grant.expired-2', key3)).rejects.toBe(invalidGrantErr)
    now = 3_000
    await expect(store.load('team-grant.expired-1', key3)).rejects.toMatchObject({
      body: { code: ARKME_AVATAR_LOAD_BACKOFF_CODE },
    })
    expect(calls).toEqual([
      'team-grant.expired-1',
      'team-grant.valid-2',
      'team-grant.inflight-expired',
      'team-grant.valid-3',
      'team-grant.expired-1',
      'team-grant.expired-2',
    ])
  })
})
