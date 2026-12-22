import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeService } from '../src/arkme-service.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { builtinDirectoryPreferences } from '../src/client/builtin-directory-preferences.js'
import { notificationDirectoryPreferences } from '../src/client/notification-directory-preferences.js'
import { teamDirectoryPreferences } from '../src/client/team-directory-preferences.js'
import { callArkme } from '../src/client/api.js'
import { ArkmeStateStore } from '../src/state-store.js'
import {
  LocalDirectoryPreferenceStore,
  attachLocalDirectoryPreferenceHydration,
  readLegacyDirectoryPreferences,
} from '../src/client/local-directory-preferences.js'
import { normalizeLocalDirectoryPreferences } from '../src/local-directory-preferences.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
vi.mock('../src/client/api.js',()=>({callArkme:vi.fn()}))
const pin={pinned:true,pinnedAt:100},unpin={pinned:false,pinnedAt:0}
const keys=['builtin:self','builtin:arko','builtin:harness','notification','team:["folder","arkme"]','team:["conversation","team","arkme","visitor-1"]','team:["conversation","external","arkme","visitor-1"]']
it('survives a Host database reopen and an entirely new browser origin; old origins cannot revive unpins',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'arkme-directory-pins-'))
 let db=new ArkmeLocalDatabase(directory,new ArkmeStateStore(directory))
 const transport=async(op:string,p:Record<string,unknown>)=>db.localDirectoryPreferences(p.accountKey as string,p.entries as never,op.endsWith('migrate'))
 try {
  const first=new LocalDirectoryPreferenceStore(transport)
  await first.hydrate('prod:11')
  for(const key of keys)await first.set('prod:11',key,pin)
  await first.set('prod:11','builtin:self',unpin)
  db.close();db=new ArkmeLocalDatabase(directory,new ArkmeStateStore(directory))
  const freshOrigin=new LocalDirectoryPreferenceStore(transport,()=>({'builtin:self':pin}))
  await freshOrigin.hydrate('prod:11')
  expect(freshOrigin.read('prod:11')['builtin:self']).toEqual(unpin)
  for(const key of keys.slice(1))expect(freshOrigin.read('prod:11')[key]).toEqual(pin)
  expect(await db.localDirectoryPreferences('test:11')).toEqual({})
  expect(await db.localDirectoryPreferences('prod:12')).toEqual({})
  const service=Object.assign(Object.create(ArkmeService.prototype),{config:{environment:'prod'},stateStore:db,runtime:{requireSession:async()=>({userId:11})}}) as ArkmeService
  await expect(dispatchArkmeHostOperation(service,'directory.preferences.set',{accountKey:'prod:12',entries:{notification:pin}})).rejects.toMatchObject({code:'directory-account-changed'})
  await expect(dispatchArkmeHostOperation(service,'directory.preferences.set',{accountKey:'prod:11',entries:{invalid:pin}})).rejects.toMatchObject({code:'directory-preference-invalid'})
  await dispatchArkmeHostOperation(service,'directory.preferences.set',{accountKey:'prod:11',entries:{notification:unpin}})
  expect((await dispatchArkmeHostOperation(service,'directory.preferences.read',{accountKey:'prod:11'}) as Record<string,unknown>).notification).toEqual(unpin)
 }finally{db.close();await rm(directory,{recursive:true,force:true})}
})
it('keeps optimistic changes through late hydration and serializes quick pin/unpin without resurrection',async()=>{
 let finish!:(v:unknown)=>void
 const transport=vi.fn().mockImplementationOnce(()=>new Promise(r=>{finish=r}))
   .mockResolvedValueOnce({'builtin:self':pin}).mockResolvedValueOnce({'builtin:self':unpin})
 const store=new LocalDirectoryPreferenceStore(transport)
 const load=store.hydrate('prod:11');await Promise.resolve()
 const first=store.set('prod:11','builtin:self',pin),second=store.set('prod:11','builtin:self',unpin)
 expect(store.read('prod:11')['builtin:self']).toEqual(unpin)
 expect(store.read('prod:12')).toEqual({})
 await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));finish({})
 await load;expect(store.read('prod:11')['builtin:self']).toEqual(unpin)
 await Promise.all([first,second]);expect(store.read('prod:11')['builtin:self']).toEqual(unpin)
})
it('rolls failed saves back and reports failure instead of relying on a renderer-only copy',async()=>{
 const store=new LocalDirectoryPreferenceStore(vi.fn().mockResolvedValueOnce({'builtin:self':pin}).mockRejectedValueOnce(new Error('disk full')))
 await store.hydrate('prod:11')
 const saved=store.set('prod:11','builtin:self',unpin)
 expect(store.read('prod:11')['builtin:self']).toEqual(unpin)
 await expect(saved).rejects.toThrow('保存未确认')
 expect(store.read('prod:11')['builtin:self']).toEqual(pin)
})
it('migrates readable old preferences without credentials or message payloads',()=>{
 const data=new Map([['arkme.builtin.directory.pins.v1:prod:11','{"self":123,"arko":456}'],['arkme.notification.directory.pin.v1:prod:11','false'],['arkme.team.directory.preferences.v1:prod:11',JSON.stringify({'["folder","arkme"]':{pinned:true},'["conversation","team","arkme","v"]':{pinned:false,removal:{at:10,sequences:{'["conversation","team","arkme","v"]':3}}}})]])
 const entries=readLegacyDirectoryPreferences('prod:11',{getItem:k=>data.get(k)??null})
 expect(entries['builtin:self']).toEqual({pinned:true,pinnedAt:123})
 expect(entries.notification).toEqual(unpin)
 expect(entries['team:["conversation","team","arkme","v"]']?.removal?.at).toBe(10)
 expect(normalizeLocalDirectoryPreferences({'arbitrary':pin,'builtin:self':{...pin,token:'secret'}})).toEqual({'builtin:self':pin})
})

it('retains local storage for unrelated built-in and notification entries',async()=>{
 let saved:Record<string,unknown>={}
 vi.mocked(callArkme).mockImplementation(async(op,input)=>{if(op==='directory.preferences.set') saved={...saved,...input.entries as object};return saved as never})
 await builtinDirectoryPreferences.pin('prod:77','harness',true)
 await notificationDirectoryPreferences.pin('prod:77',true)
 expect(JSON.parse(builtinDirectoryPreferences.snapshot('prod:77')).harness).toBeGreaterThan(0)
 expect(notificationDirectoryPreferences.read('prod:77')).toBe(true)
 expect(vi.mocked(callArkme).mock.calls.filter(([op])=>op==='directory.preferences.set')).toHaveLength(2)
})

it('retries a read that was still pending at reconnect without replaying writes', async () => {
  let failRead!: (error: Error) => void
  const transport = vi.fn()
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { failRead = reject }))
    .mockResolvedValueOnce({ 'builtin:self': pin })
    .mockRejectedValueOnce(new Error('disk full'))
  const store = new LocalDirectoryPreferenceStore(transport)
  const failed = store.hydrate('test:3016').catch(() => {})
  await vi.waitFor(() => expect(failRead).toBeTypeOf('function'))
  const signal = new AbortController().signal
  const recovered = store.recoverRead('test:3016', signal)
  failRead(new Error('offline'))
  await Promise.all([failed, recovered])
  expect(store.read('test:3016')['builtin:self']).toEqual(pin)
  await expect(store.set('test:3016', 'builtin:self', unpin)).rejects.toThrow('保存未确认')
  await store.recoverRead('test:3016', signal)
  expect(transport.mock.calls.map(([operation]) => operation)).toEqual([
    'directory.preferences.read', 'directory.preferences.read', 'directory.preferences.set',
  ])
})

it('preserves already-loaded preferences and avoids surfacing errors when a background/forced refresh fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const transport = vi.fn()
    .mockResolvedValueOnce({ 'builtin:self': pin })
    .mockRejectedValueOnce(new Error('timeout'))
  const store = new LocalDirectoryPreferenceStore(transport)
  await store.hydrate('prod:11')
  expect(store.isLoaded('prod:11')).toBe(true)
  expect(store.read('prod:11')['builtin:self']).toEqual(pin)
  expect(store.error('prod:11')).toBe('')

  // Background/forced refresh fails after initial load: must preserve trusted state and NOT set error/readFailed.
  await expect(store.hydrate('prod:11', true, { silent: true })).rejects.toThrow('timeout')
  expect(store.read('prod:11')['builtin:self']).toEqual(pin)
  expect(store.error('prod:11')).toBe('')
  expect(store.hasReadFailed('prod:11')).toBe(false)
  expect(warn).toHaveBeenCalledWith(
    'dsh-arkme: local_directory_preferences_failed',
    expect.objectContaining({ operation: 'directory.preferences.read', loaded: true, silent: true, message: 'timeout' }),
  )
})

it('deduplicates focus listeners across multiple mounts, enforces 30s cooldown, and auto-recovers cold failures with backoff', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const listeners = new Map<string, Set<() => void>>()
  vi.stubGlobal('window', {
    addEventListener: (event: string, fn: () => void) => {
      let set = listeners.get(event)
      if (!set) { set = new Set(); listeners.set(event, set) }
      set.add(fn)
    },
    removeEventListener: (event: string, fn: () => void) => {
      listeners.get(event)?.delete(fn)
    },
  })
  const fire = (event: string) => {
    for (const fn of [...(listeners.get(event) ?? [])]) fn()
  }

  let calls = 0
  const transport = vi.fn(async () => {
    calls += 1
    if (calls <= 2) throw new Error(`cold-fail-${calls}`)
    return { 'builtin:self': pin }
  })
  const store = new LocalDirectoryPreferenceStore(transport)

  // Three components attach hydration for the same account concurrently (mirrors real workspace).
  const detach1 = attachLocalDirectoryPreferenceHydration('prod:11', store)
  const detach2 = attachLocalDirectoryPreferenceHydration('prod:11', store)
  const detach3 = attachLocalDirectoryPreferenceHydration('prod:11', store)

  // Exactly one focus listener and one online listener should be registered.
  expect(listeners.get('focus')?.size).toBe(1)
  expect(listeners.get('online')?.size).toBe(1)

  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toBe(1)
  expect(store.hasReadFailed('prod:11')).toBe(true)

  // First cold-start retry after 1s also fails, scheduling second retry at 3s.
  await vi.advanceTimersByTimeAsync(1_000)
  expect(calls).toBe(2)
  expect(store.hasReadFailed('prod:11')).toBe(true)

  // Second retry after 3s succeeds and clears failure state.
  await vi.advanceTimersByTimeAsync(3_000)
  expect(calls).toBe(3)
  expect(store.isLoaded('prod:11')).toBe(true)
  expect(store.hasReadFailed('prod:11')).toBe(false)
  expect(store.read('prod:11')['builtin:self']).toEqual(pin)

  // Rapid focus events within 30s cooldown must NOT trigger extra Host RPCs.
  fire('focus')
  await vi.advanceTimersByTimeAsync(10_000)
  fire('focus')
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toBe(3)

  // After 30s cooldown passes, focus refreshes once (single listener across 3 subscribers).
  await vi.advanceTimersByTimeAsync(20_001)
  fire('focus')
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toBe(4)

  // Detaching 2 of 3 keeps listener alive; detaching the 3rd removes listeners & clears timers.
  detach1()
  detach1() // idempotent double-detach
  detach2()
  expect(listeners.get('focus')?.size).toBe(1)
  detach3()
  expect(listeners.get('focus')?.size ?? 0).toBe(0)
  expect(listeners.get('online')?.size ?? 0).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // React StrictMode mount -> unmount -> remount sequence restores a single clean listener without leaks.
  const strictFirst = attachLocalDirectoryPreferenceHydration('prod:11', store)
  strictFirst()
  expect(listeners.get('focus')?.size ?? 0).toBe(0)
  const strictSecond = attachLocalDirectoryPreferenceHydration('prod:11', store)
  expect(listeners.get('focus')?.size).toBe(1)
  strictSecond()
  expect(listeners.get('focus')?.size ?? 0).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
