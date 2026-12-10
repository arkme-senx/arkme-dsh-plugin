import { setArkmeDisplayTimeZone } from '../src/client/display-time-zone.js'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { DirectRecordingStore, directRecordingLimit, type DirectRecordingDependencies } from '../src/client/recordings/direct-recording-store.js'
import { microphoneWorkletSource, type MicrophoneCaptureOptions } from '../src/client/recordings/direct-recording-capture.js'
import {
  IndexedMicrophoneJournal,
  checkAnyPendingLocalMicrophoneRecordings,
  pcmWaveHeader,
  type LocalMicrophoneRecording,
  type MicrophoneJournal,
} from '../src/client/recordings/direct-recording-journal.js'
import {
  installDesktopRuntimeRefreshBridge,
  isDesktopRuntimeRefreshFrozen,
  registerDesktopRuntimeRefreshGuardHandler,
  setDesktopRuntimeUnauthenticatedState,
  type ArkmeRuntimeRefreshGuardHandler,
  type ArkmeRuntimeUpdateSnapshot,
} from '../src/client/app-update-store.js'
import type { ArkmeMembership } from '../src/types.js'
import { probeRecordingImportSource } from '../src/recording-import-probe.js'

const member = (memberType: 0 | 1 | 2 = 0): ArkmeMembership => ({ userId: 42, memberType, expireAtMillis: null, lifetime: false, gifted: false })
const account = { key: 'prod:42', userId: 42, importPath: '/test/import' }
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
class MemoryJournal implements MicrophoneJournal {
  records = new Map<string, LocalMicrophoneRecording>()
  chunks = new Map<string, ArrayBuffer[]>()
  async list(key: string) { return [...this.records.values()].filter(record => record.accountKey === key).map(record => ({ ...record })) }
  async create(record: LocalMicrophoneRecording) { this.records.set(record.id, { ...record }); this.chunks.set(record.id, []) }
  async append(id: string, pcm: ArrayBuffer) { const record = this.records.get(id)!; record.bytes += pcm.byteLength; record.chunks++; this.chunks.get(id)!.push(pcm) }
  async finish(id: string) { this.records.get(id)!.finished = true }
  async remove(id: string) { this.records.delete(id); this.chunks.delete(id) }
  async file(id: string, tail: readonly ArrayBuffer[] = []) {
    const record = this.records.get(id)!; const parts = [...this.chunks.get(id)!, ...tail]
    const bytes = parts.reduce((sum, part) => sum + part.byteLength, 0)
    if (!bytes) throw new Error('empty')
    return new File([pcmWaveHeader(bytes, record.sampleRate), ...parts], record.fileName, { type: 'audio/wav' })
  }
}
async function setup() {
  const journal = new MemoryJournal()
  let options!: MicrophoneCaptureOptions
  const stop = vi.fn(async () => undefined), release = vi.fn()
  const capture = vi.fn(async (input: MicrophoneCaptureOptions) => { options = input; await input.onReady(16000); return { stop } })
  const upload = vi.fn(async () => ({ id: 'accepted-job' })) as unknown as ReturnType<typeof vi.fn<DirectRecordingDependencies['upload']>>
  const membership = vi.fn(async () => member())
  let id = 0
  const deps: DirectRecordingDependencies = { journal, capture, upload, membership, lock: vi.fn(async () => release), now: () => 1790000000000, id: () => `record-${++id}` }
  const store = new DirectRecordingStore(deps)
  store.configure(account); await flush()
  return { store, deps, journal, capture, upload, membership, stop, release, chunk: (bytes = 32000) => options.onChunk(new ArrayBuffer(bytes), .4), interrupt: (reason: string) => options.onInterrupted(reason), get options() { return options } }
}

describe('direct microphone recording lifecycle', () => {
  it('records and uploads new work without a client-selected strategy', async () => {
    const h = await setup()
    await h.store.start(); h.chunk()
    expect([...h.journal.records.values()][0]!).not.toHaveProperty('strategy')
    const capturedDevice = [...h.journal.records.values()][0]!.recordingDevice
    expect(capturedDevice).toMatchObject({ platform: 'desktop' })
    await h.store.stop()
    expect(h.upload.mock.calls[0]![4]).not.toHaveProperty('strategy')
    expect(h.upload.mock.calls[0]![4]?.recordingDevice).toEqual(capturedDevice)
  })
  it('freezes the archive timezone at capture even when the display preference changes before upload',async()=>{
    setArkmeDisplayTimeZone('Asia/Shanghai')
    try {
      const h=await setup();await h.store.start();h.chunk();await flush()
      const id=h.store.getSnapshot().recordingId!
      expect(h.journal.records.get(id)?.timeZone).toBe('Asia/Shanghai')
      setArkmeDisplayTimeZone('America/Los_Angeles')
      await h.store.stop()
      expect(h.upload.mock.calls[0]![2]).toBe(h.deps.now())
      expect(h.upload.mock.calls[0]![4]).toMatchObject({timeZone:'Asia/Shanghai'})
    }finally{setArkmeDisplayTimeZone('system')}
  })
  it('freezes the local device name when recording starts, not when uploading', async () => {
    const h = await setup()
    h.deps.device = vi.fn(async () => ({ platform: 'desktop', name: '录音时的 MacBook' }))
    await h.store.start(); h.chunk()
    h.deps.device = vi.fn(async () => ({ platform: 'desktop', name: '后来改名的 MacBook' }))
    await h.store.stop()
    expect(h.upload.mock.calls[0]![4]?.recordingDevice).toEqual({ platform: 'desktop', name: '录音时的 MacBook' })
  })
  it('still records when native device metadata is unavailable', async () => {
    const h = await setup()
    h.deps.device = vi.fn(async () => { throw new Error('bridge unavailable') })
    await h.store.start(); h.chunk(); await h.store.stop()
    expect(h.upload.mock.calls[0]![4]?.recordingDevice).toEqual({ platform: 'desktop' })
  })
  it('uses Flutter free/VIP/SVIP duration limits and falls back for expired membership', () => {
    expect([0, 1, 2].map(type => directRecordingLimit(member(type as 0 | 1 | 2), 100))).toEqual([300000, 3600000, 7200000])
    expect(directRecordingLimit({ ...member(2), expireAtMillis: 99 }, 100)).toBe(300000)
  })
  it('does not record on mount; records only after explicit start and stops/uploads with real time and owner', async () => {
    const h = await setup(); expect(h.capture).not.toHaveBeenCalled()
    await h.store.start(); expect(h.store.getSnapshot().phase).toBe('recording')
    expect(h.options.maxMillis).toBe(300000)
    h.chunk(); h.chunk(16000); await flush()
    expect(h.store.getSnapshot().elapsedMillis).toBe(1500)
    expect(h.upload).not.toHaveBeenCalled()
    await h.store.stop()
    expect(h.stop).toHaveBeenCalledOnce(); expect(h.upload).toHaveBeenCalledOnce()
    const [path, file, time, user, options] = h.upload.mock.calls[0]!
    expect([path, time, user]).toEqual(['/test/import', 1790000000000, 42])
    expect(options).toMatchObject({ recordingKind: 1 })
    expect(file.type).toBe('audio/wav'); expect(file.size).toBe(48044)
    expect(h.store.getSnapshot().pending).toHaveLength(0)
    expect(h.store.getSnapshot().acceptedRevision).toBe(1)
  })
  it('reports real PCM capture and stops presence before waiting for local save', async () => {
    const h = await setup()
    const facts: Array<{ operation: string; elapsedMillis: number }> = []
    h.deps.presence = vi.fn(async (_key, fact) => { facts.push(fact) })
    let complete!: () => void
    vi.spyOn(h.journal, 'finish').mockImplementationOnce(async () => await new Promise<void>(resolve => { complete = resolve }))
    await h.store.start(); expect(facts).toEqual([])
    h.chunk(32000); await flush()
    expect(facts[0]).toMatchObject({ operation: 'start', elapsedMillis: 1000 })
    const recordingId = h.store.getSnapshot().recordingId
    const stopping = h.store.stop(); await flush()
    expect(h.store.getSnapshot().stoppedRecordingIds).toContain(recordingId)
    expect(facts.at(-1)).toMatchObject({ operation: 'stop', elapsedMillis: 1000 })
    complete(); await stopping
    expect(h.store.getSnapshot().stoppedRecordingIds).toContain(recordingId)
    h.store.configure(undefined)
    expect(h.store.getSnapshot().stoppedRecordingIds).toEqual([])
  })
  it('reports a terminal capture error even if microphone stop throws', async () => {
    const h = await setup()
    const facts: Array<{ operation: string; reason?: string }> = []
    h.deps.presence = vi.fn(async (_key, fact) => { facts.push(fact) })
    h.stop.mockRejectedValueOnce(new Error('device failure'))
    await h.store.start(); h.chunk(); await flush(); await h.store.stop(); await flush()
    expect(facts.at(-1)).toMatchObject({ operation: 'stop', reason: 'capture_error' })
    expect(h.store.getSnapshot().error).toContain('device failure')
  })
  it('retries a failed local start with the same recording ID before stopping', async () => {
    const h = await setup()
    const reports: Array<{ operation: string; recordingId: string; elapsedMillis: number }> = []
    let failed = false
    h.deps.presence = vi.fn(async (_key, fact) => {
      reports.push(fact)
      if (fact.operation === 'start' && !failed) { failed = true; throw new Error('host unavailable') }
    })
    await h.store.start(); h.chunk(); await flush(); h.chunk(); await flush(); await h.store.stop(); await flush()
    expect(reports.map(item => item.operation)).toEqual(['start', 'start', 'stop'])
    expect(new Set(reports.map(item => item.recordingId)).size).toBe(1)
    expect(reports.at(-1)!.elapsedMillis).toBe(2000)
  })
  it('prevents double start and double stop', async () => {
    const h = await setup(); await Promise.all([h.store.start(), h.store.start()]); h.chunk()
    await Promise.all([h.store.stop(), h.store.stop()])
    expect(h.capture).toHaveBeenCalledOnce(); expect(h.stop).toHaveBeenCalledOnce(); expect(h.upload).toHaveBeenCalledOnce()
  })
  it('exposes only the current local recording ID and clears it after capture is saved', async () => {
    const h = await setup(); expect(h.store.getSnapshot().recordingId).toBeUndefined()
    await h.store.start(); expect(h.store.getSnapshot().recordingId).toBe('record-1')
    h.chunk(); await h.store.stop()
    expect(h.store.getSnapshot().recordingId).toBeUndefined()
  })
  it('keeps submitted coverage until same-account cloud chunks cover the whole recording', async () => {
    const h = await setup(); await h.store.start(); h.chunk(); h.chunk(); await h.store.stop()
    const start = 1790000000000
    const range = (from: number, to: number) => ({ startAtMillis: start + from, endAtMillis: start + to })
    expect(h.store.getSnapshot().submitted).toHaveLength(1)
    h.store.confirmSubmittedCoverage('prod:43', [range(0, 2000)])
    expect(h.store.getSnapshot().submitted).toHaveLength(1)
    h.store.confirmSubmittedCoverage(account.key, [range(0, 999), range(1000, 2000)])
    expect(h.store.getSnapshot().submitted).toHaveLength(1)
    h.store.confirmSubmittedCoverage(account.key, [range(0, 1000), range(1000, 2000)])
    expect(h.store.getSnapshot().submitted).toHaveLength(0)
    h.store.confirmSubmittedCoverage(account.key, [])
    expect(h.store.getSnapshot().submitted).toHaveLength(0)
  })
  it('restores a legacy recording and retries its original strategy without recapturing', async () => {
    const h = await setup(); h.upload.mockRejectedValueOnce(new Error('网络离线'))
    await h.journal.create({ id: 'legacy', accountKey: account.key, userId: 42, startedAt: 1790000000000,
      sampleRate: 16000, bytes: 0, chunks: 0, finished: false, fileName: 'legacy.wav', strategy: 'baseline-sd-asr/20261026' })
    await h.journal.append('legacy', new ArrayBuffer(32000)); await h.journal.finish('legacy')
    const store = new DirectRecordingStore(h.deps); store.configure(account); await flush()
    await store.upload('legacy')
    expect(store.getSnapshot().error).toContain('录音仍保留在本机')
    const file = await store.download('legacy'); expect(file?.size).toBe(32044)
    await store.upload('legacy')
    expect(h.upload.mock.calls[0]![1].name).toBe(h.upload.mock.calls[1]![1].name)
    expect(h.upload.mock.calls.map(call => call[4])).toEqual([
      expect.objectContaining({ recordingKind: 1, strategy: 'baseline-sd-asr/20261026' }),
      expect.objectContaining({ recordingKind: 1, strategy: 'baseline-sd-asr/20261026' }),
    ])
    expect(h.capture).not.toHaveBeenCalled(); expect(h.journal.records.size).toBe(0)
  })
  it('restores interrupted local recordings without automatically uploading or starting capture', async () => {
    const h = await setup(); await h.store.start(); h.chunk(); await flush()
    const second = new DirectRecordingStore(h.deps); second.configure(account); await flush()
    expect(second.getSnapshot().pending).toHaveLength(1)
    expect(second.getSnapshot().pending[0]!.finished).toBe(false)
    expect(h.upload).not.toHaveBeenCalled(); expect(h.capture).toHaveBeenCalledOnce()
  })
  it('does not interrupt capture when the same account is configured on page changes', async () => {
    const h = await setup(); await h.store.start(); h.store.configure({ ...account }); h.chunk(); await flush()
    expect(h.stop).not.toHaveBeenCalled(); expect(h.store.getSnapshot().phase).toBe('recording')
  })
  it('stops and retains the old account recording, never uploads it into the new account', async () => {
    const h = await setup(); await h.store.start(); h.chunk(); await flush()
    h.store.configure({ ...account, key: 'prod:43', userId: 43 }); await flush()
    expect(h.store.getSnapshot().recordingId).toBeUndefined()
    expect(h.stop).toHaveBeenCalledOnce(); expect(h.options.signal.aborted).toBe(true)
    expect(h.upload).not.toHaveBeenCalled(); expect(h.store.getSnapshot().pending).toHaveLength(0)
    expect((await h.journal.list('prod:42'))[0]!.bytes).toBe(32000)
  })
  it('fences a late microphone permission grant after account changes', async () => {
    const h = await setup(); let resolve!: (value: { stop: () => Promise<void> }) => void
    h.capture.mockImplementationOnce(async options => { await options.onReady(16000); return await new Promise(done => { resolve = done }) })
    const starting = h.store.start(); await flush()
    h.store.configure({ ...account, key: 'prod:43', userId: 43 }); await flush()
    resolve({ stop: h.stop }); await starting
    expect(h.stop).toHaveBeenCalled(); expect(h.store.getSnapshot().phase).toBe('idle'); expect(h.upload).not.toHaveBeenCalled()
  })
  it('aborts uploads on logout and keeps the local copy when the host has not accepted', async () => {
    const h = await setup(); await h.store.start(); h.chunk()
    h.upload.mockImplementationOnce(async (_path, _file, _start, _owner, options) => await new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('aborted')))))
    const stopping = h.store.stop(); await flush(); expect(h.store.getSnapshot().phase).toBe('uploading')
    h.store.configure(undefined); await stopping
    expect(h.journal.records.size).toBe(1); expect(h.store.getSnapshot().accountKey).toBeUndefined()
  })
  it('fails closed when membership cannot be verified or belongs to a different account', async () => {
    const h = await setup(); h.membership.mockRejectedValueOnce(new Error('会员状态未确认'))
    await h.store.start(); expect(h.capture).not.toHaveBeenCalled(); expect(h.release).toHaveBeenCalled()
    h.membership.mockResolvedValueOnce({ ...member(), userId: 43 }); await h.store.start()
    expect(h.capture).not.toHaveBeenCalled(); expect(h.store.getSnapshot().error).toContain('账号已变化')
  })
  it('does not capture if storage or the cross-tab lock is unavailable', async () => {
    const h = await setup(); vi.spyOn(h.deps, 'lock').mockRejectedValueOnce(new Error('其他窗口正在录音'))
    await h.store.start(); expect(h.capture).not.toHaveBeenCalled(); expect(h.store.getSnapshot().phase).toBe('idle')
    const second = new DirectRecordingStore({ ...h.deps, journal: { ...h.journal, list: async () => { throw new Error('blocked') } } as never })
    second.configure(account); await flush(); await second.start(); expect(h.capture).not.toHaveBeenCalled()
  })
  it('keeps interrupted microphone content and lets user decide when to submit', async () => {
    const h = await setup(); await h.store.start(); h.chunk(); h.interrupt('麦克风断开'); await flush()
    expect(h.stop).toHaveBeenCalledOnce(); expect(h.upload).not.toHaveBeenCalled()
    expect(h.store.getSnapshot().error).toBe('麦克风断开'); expect(h.store.getSnapshot().pending[0]!.bytes).toBe(32000)
  })
  it('preserves failed-to-persist tail in memory for download and stops immediately', async () => {
    const h = await setup(); await h.store.start(); h.chunk(); await flush()
    vi.spyOn(h.journal, 'append').mockRejectedValueOnce(new Error('quota'))
    h.chunk(8000); await flush()
    expect(h.store.getSnapshot().error).toContain('勿关闭页面'); expect(h.stop).toHaveBeenCalledOnce()
    expect(h.upload).not.toHaveBeenCalled()
    const file = await h.store.download(h.store.getSnapshot().pending[0]!.id)
    expect(file?.size).toBe(40044)
  })
  it('does not leave an unuploadable empty recording after immediate stop or failed permission', async () => {
    const h = await setup(); await h.store.start(); await h.store.stop()
    expect(h.journal.records.size).toBe(0); expect(h.upload).not.toHaveBeenCalled(); expect(h.store.getSnapshot().error).toContain('录音过短')
    h.capture.mockRejectedValueOnce(new Error('麦克风权限未获允许')); await h.store.start()
    expect(h.store.getSnapshot().phase).toBe('idle'); expect(h.store.getSnapshot().error).toContain('权限')
  })
  it('enforces fail-closed refresh guard on journal error and freezes new recordings while refresh lock is held (R4)', async () => {
    const h = await setup()
    // 1. Acquire lock while idle -> freezes start() until released.
    expect(h.store.acquireRefreshGuard()).toEqual({ ok: true })
    expect(h.store.isRefreshLocked()).toBe(true)
    await h.store.start()
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.store.getSnapshot().phase).toBe('idle')

    h.store.releaseRefreshGuard()
    expect(h.store.isRefreshLocked()).toBe(false)
    await h.store.start()
    expect(h.capture).toHaveBeenCalledOnce()
    // Active recording rejects refresh guard.
    expect(h.store.acquireRefreshGuard()).toEqual({ ok: false, reason: 'recording-busy' })
    await h.store.stop()

    // 2. IndexedDB list() error sets journalError=true and fails closed.
    const broken = new DirectRecordingStore({
      ...h.deps,
      journal: { ...h.journal, list: async () => { throw new Error('IndexedDB denied') } } as never,
    })
    broken.configure(account)
    await flush()
    expect(broken.getSnapshot().journalError).toBe(true)
    expect(broken.acquireRefreshGuard()).toEqual({ ok: false, reason: 'journal-error' })

    // 3. Cross-account pending recordings in the same Origin fail closed even when current account has 0 pending (P1-4).
    const crossAccount = new DirectRecordingStore({
      ...h.deps,
      journal: {
        ...h.journal,
        list: async () => [],
        countAll: async () => 1,
      } as never,
    })
    crossAccount.configure(account)
    await flush()
    expect(crossAccount.getSnapshot().pending).toEqual([])
    expect(crossAccount.getSnapshot().originHasPending).toBe(true)
    expect(crossAccount.acquireRefreshGuard()).toEqual({ ok: false, reason: 'pending-recordings' })
  })

  it('preserves login-to-workspace refresh freeze across journal loading (F3) and inherits refreshing state on new documents (F2)', async () => {
    let bridgeGuard!: ArkmeRuntimeRefreshGuardHandler
    let emitRuntimeChanged!: (state: ArkmeRuntimeUpdateSnapshot | null) => void
    let runtimeSnapshot: ArkmeRuntimeUpdateSnapshot | null = null
    vi.stubGlobal('arkmeDesktop', {
      runtimeUpdate: {
        snapshot: vi.fn(async () => runtimeSnapshot),
        onChanged: vi.fn((listener: typeof emitRuntimeChanged) => { emitRuntimeChanged = listener; return vi.fn() }),
        open: vi.fn(async () => true),
        onRefreshGuard: vi.fn((handler: ArkmeRuntimeRefreshGuardHandler) => { bridgeGuard = handler; return vi.fn() }),
      },
    })
    const teardownBridge = installDesktopRuntimeRefreshBridge()
    try {
      // F3: Acquire lock on login screen -> workspace mounts while journal is loading -> handoff fails with journal-loading
      // -> journal finishes loading -> store MUST remain frozen until explicit release!
      setDesktopRuntimeUnauthenticatedState('ready')
      expect(bridgeGuard('acquire')).toEqual({ ok: true })
      expect(isDesktopRuntimeRefreshFrozen()).toBe(true)

      let resolveList!: (items: LocalMicrophoneRecording[]) => void
      const lockSpy = vi.fn(async () => vi.fn())
      const captureSpy = vi.fn(async () => ({ stop: vi.fn(async () => undefined) }))
      const store = new DirectRecordingStore({
        journal: {
          list: () => new Promise(resolve => { resolveList = resolve }),
          countAll: async () => 0,
          create: vi.fn(async () => undefined),
          append: vi.fn(async () => undefined),
          finish: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
          file: vi.fn(),
        },
        capture: captureSpy,
        membership: vi.fn(async () => member()),
        upload: vi.fn(async () => ({ id: 'job' })) as never,
        lock: lockSpy,
        now: () => 1790000000000,
        id: () => 'rec-f3',
        isRefreshFrozen: isDesktopRuntimeRefreshFrozen,
      })

      // Workspace mounts: configure sets journalLoading=true, then registers handler.
      store.configure(account)
      expect(store.getSnapshot().journalLoading).toBe(true)
      const unregister = registerDesktopRuntimeRefreshGuardHandler(action => (
        action === 'acquire' ? store.acquireRefreshGuard() : (store.releaseRefreshGuard(), { ok: true })
      ))

      // Journal finishes loading -> page is ready, yet recording MUST still be blocked!
      resolveList([])
      await flush()
      expect(store.getSnapshot().journalLoading).toBe(false)
      expect(store.isRefreshLocked()).toBe(true)
      await store.start()
      expect(lockSpy).not.toHaveBeenCalled()
      expect(captureSpy).not.toHaveBeenCalled()
      expect(store.getSnapshot().phase).toBe('idle')

      // Explicit release unlocks recording cleanly.
      expect(bridgeGuard('release')).toEqual({ ok: true })
      expect(isDesktopRuntimeRefreshFrozen()).toBe(false)
      expect(store.isRefreshLocked()).toBe(false)
      await store.start()
      expect(lockSpy).toHaveBeenCalledOnce()
      expect(captureSpy).toHaveBeenCalledOnce()
      unregister()
    } finally {
      teardownBridge()
      vi.unstubAllGlobals()
    }

    // F2: Newly booted document inheriting runtimeUpdate.snapshot().kind === 'refreshing' freezes start() immediately!
    runtimeSnapshot = { schemaVersion: 1, messageId: 'm:refreshing', kind: 'refreshing', visible: true, activationMode: 'refresh' }
    vi.stubGlobal('arkmeDesktop', {
      runtimeUpdate: {
        snapshot: vi.fn(async () => runtimeSnapshot),
        onChanged: vi.fn((listener: typeof emitRuntimeChanged) => { emitRuntimeChanged = listener; return vi.fn() }),
        open: vi.fn(async () => true),
        onRefreshGuard: vi.fn((handler: ArkmeRuntimeRefreshGuardHandler) => { bridgeGuard = handler; return vi.fn() }),
      },
    })
    const teardownReloaded = installDesktopRuntimeRefreshBridge()
    try {
      await flush()
      expect(isDesktopRuntimeRefreshFrozen()).toBe(true)
      const h = await setup()
      const lockedStore = new DirectRecordingStore({ ...h.deps, isRefreshFrozen: isDesktopRuntimeRefreshFrozen })
      lockedStore.configure(account)
      await flush()
      await lockedStore.start()
      expect(h.capture).not.toHaveBeenCalled()
      expect(lockedStore.getSnapshot().phase).toBe('idle')

      emitRuntimeChanged(null)
      expect(isDesktopRuntimeRefreshFrozen()).toBe(false)
    } finally {
      teardownReloaded()
      vi.unstubAllGlobals()
    }
  })

  it('exercises real IndexedMicrophoneJournal and checkAnyPendingLocalMicrophoneRecordings against a stateful IndexedDB stub (cross-account + errors)', async () => {
    const createStatefulIndexedDbStub = () => {
      const stores = new Map<string, { keyPath: string | string[]; indexes: Map<string, string>; rows: Map<string, Record<string, unknown>> }>()
      let failOpen = false
      let failTx = false
      let dbCreated = false

      const makeKey = (keyPath: string | string[], row: Record<string, unknown>): string => (
        Array.isArray(keyPath) ? keyPath.map(k => String(row[k])).join(':') : String(row[keyPath])
      )

      const makeDb = () => ({
        objectStoreNames: { contains: (name: string) => stores.has(name) },
        createObjectStore: (name: string, opts: { keyPath: string | string[] }) => {
          const store = { keyPath: opts.keyPath, indexes: new Map<string, string>(), rows: new Map<string, Record<string, unknown>>() }
          stores.set(name, store)
          return { createIndex: (idxName: string, field: string) => { store.indexes.set(idxName, field) } }
        },
        close: vi.fn(),
        transaction: (storeNames: string | string[], mode: IDBTransactionMode = 'readonly') => {
          const allowedStores = new Set(Array.isArray(storeNames) ? storeNames : [storeNames])
          let pendingOps = 0
          let completed = false
          let aborted = false
          const maybeComplete = () => {
            if (completed || aborted || pendingOps > 0) return
            completed = true
            tx.oncomplete?.()
          }
          const tx: {
            error?: Error
            oncomplete?: () => void
            onabort?: () => void
            onerror?: () => void
            abort: () => void
            objectStore: (name: string) => unknown
          } = {
            abort: () => {
              if (aborted || completed) return
              aborted = true
              tx.error = tx.error ?? new Error('aborted')
              queueMicrotask(() => { tx.onabort?.() })
            },
            objectStore: (name: string) => {
              if (!allowedStores.has(name)) throw new Error(`ObjectStore ${name} outside transaction scope`)
              const store = stores.get(name)
              if (!store) throw new Error(`Missing objectStore ${name}`)
              const assertWritable = () => {
                if (mode !== 'readwrite') throw new Error(`Transaction mode ${mode} is read-only`)
              }
              const scheduleOp = (exec: () => unknown) => {
                const req: { result?: unknown; error?: Error; onsuccess?: () => void; onerror?: () => void } = {}
                pendingOps += 1
                queueMicrotask(() => {
                  pendingOps -= 1
                  if (aborted) return
                  if (failTx) {
                    aborted = true
                    req.error = new Error('IDB transaction failed')
                    tx.error = req.error
                    req.onerror?.()
                    tx.onerror?.()
                    tx.onabort?.()
                    return
                  }
                  req.result = exec()
                  req.onsuccess?.()
                  queueMicrotask(maybeComplete)
                })
                return req
              }
              return {
                add: (row: Record<string, unknown>) => {
                  assertWritable()
                  return scheduleOp(() => { store.rows.set(makeKey(store.keyPath, row), { ...row }); return undefined })
                },
                put: (row: Record<string, unknown>) => {
                  assertWritable()
                  return scheduleOp(() => { store.rows.set(makeKey(store.keyPath, row), { ...row }); return undefined })
                },
                get: (key: string) => scheduleOp(() => store.rows.get(String(key))),
                delete: (key: string) => {
                  assertWritable()
                  return scheduleOp(() => { store.rows.delete(String(key)); return undefined })
                },
                count: () => scheduleOp(() => store.rows.size),
                index: (idxName: string) => {
                  const field = store.indexes.get(idxName)
                  if (!field) throw new Error(`Missing index ${idxName}`)
                  return {
                    getAll: (key: unknown) => scheduleOp(() => [...store.rows.values()].filter(r => r[field] === key)),
                    openCursor: (key: unknown) => {
                      const matching = [...store.rows.entries()].filter(([, r]) => r[field] === key)
                      let cursorIdx = 0
                      const req: { result?: unknown; onsuccess?: () => void } = {}
                      const step = () => {
                        pendingOps += 1
                        queueMicrotask(() => {
                          pendingOps -= 1
                          if (aborted) return
                          if (cursorIdx >= matching.length) {
                            req.result = null
                            req.onsuccess?.()
                            queueMicrotask(maybeComplete)
                            return
                          }
                          const [rowKey] = matching[cursorIdx++]!
                          req.result = {
                            delete: () => { assertWritable(); store.rows.delete(rowKey) },
                            continue: () => { step() },
                          }
                          req.onsuccess?.()
                          queueMicrotask(maybeComplete)
                        })
                      }
                      step()
                      return req
                    },
                  }
                },
              }
            },
          }
          queueMicrotask(maybeComplete)
          return tx
        },
      })

      const openedDbs: Array<ReturnType<typeof makeDb>> = []
      vi.stubGlobal('indexedDB', {
        open: (dbName: string, version: number) => {
          expect(dbName).toBe('arkme.microphone-recordings.v1')
          expect(version).toBe(1)
          const req: { result?: ReturnType<typeof makeDb>; error?: Error; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = {}
          queueMicrotask(() => {
            if (failOpen) {
              req.error = new Error('IDB open failed')
              req.onerror?.()
              return
            }
            const db = makeDb()
            openedDbs.push(db)
            req.result = db
            if (!dbCreated) {
              dbCreated = true
              req.onupgradeneeded?.()
            }
            req.onsuccess?.()
          })
          return req
        },
      })
      return {
        setFailOpen: (v: boolean) => { failOpen = v },
        setFailTx: (v: boolean) => { failTx = v },
        openedDbs,
      }
    }

    const idb = createStatefulIndexedDbStub()
    try {
      const journal = new IndexedMicrophoneJournal()
      // Empty database: countAll=0 and checkAnyPendingLocalMicrophoneRecordings='none'.
      expect(await journal.countAll()).toBe(0)
      expect(await checkAnyPendingLocalMicrophoneRecordings()).toBe('none')

      // Write a real pending recording + PCM chunk under Account A (prod:101).
      const recordA: LocalMicrophoneRecording = {
        id: 'rec-account-a',
        accountKey: 'prod:101',
        userId: 101,
        startedAt: 1790000000000,
        sampleRate: 16000,
        bytes: 0,
        chunks: 0,
        finished: false,
        fileName: 'account-a.wav',
      }
      await journal.create(recordA)
      await journal.append(recordA.id, new ArrayBuffer(32000))
      await journal.finish(recordA.id)
      const exported = await journal.file(recordA.id)
      expect(exported.size).toBe(32044)
      expect(await journal.list('prod:101')).toHaveLength(1)
      expect(await journal.list('prod:202')).toHaveLength(0)
      expect(await journal.countAll()).toBe(1)
      expect(await checkAnyPendingLocalMicrophoneRecordings()).toBe('has-pending')

      // Real DirectRecordingStore wired to real IndexedMicrophoneJournal on Account B (prod:202):
      // current account pending is empty, yet cross-account originHasPending blocks refresh!
      const storeB = new DirectRecordingStore({
        journal,
        capture: vi.fn(),
        membership: vi.fn(async () => member()),
        upload: vi.fn() as never,
        lock: vi.fn(async () => vi.fn()),
        now: () => 1790000000000,
        id: () => 'rec-b',
      })
      storeB.configure({ key: 'prod:202', userId: 202, importPath: '/test/import' })
      await flush()
      expect(storeB.getSnapshot().pending).toEqual([])
      expect(storeB.getSnapshot().originHasPending).toBe(true)
      expect(storeB.acquireRefreshGuard()).toEqual({ ok: false, reason: 'pending-recordings' })

      // Clearing Account A's recording unblocks Account B and unauthenticated check!
      await journal.remove('rec-account-a')
      expect(await journal.countAll()).toBe(0)
      expect(await checkAnyPendingLocalMicrophoneRecordings()).toBe('none')
      storeB.configure(undefined)
      storeB.configure({ key: 'prod:202', userId: 202, importPath: '/test/import' })
      await flush()
      expect(storeB.getSnapshot().originHasPending).toBe(false)
      expect(storeB.acquireRefreshGuard()).toEqual({ ok: true })
      storeB.releaseRefreshGuard()

      // Transaction error fails closed.
      idb.setFailTx(true)
      await expect(journal.countAll()).rejects.toThrow('IDB transaction failed')
      expect(await checkAnyPendingLocalMicrophoneRecordings()).toBe('error')
      idb.setFailTx(false)

      // Open failure fails closed.
      idb.setFailOpen(true)
      expect(await checkAnyPendingLocalMicrophoneRecordings()).toBe('error')
      expect(idb.openedDbs.some(db => db.close.mock.calls.length > 0)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('streaming WAV capture format', () => {
  it('passes the real host audio-import format and duration validation', async () => {
    const buffer = new Uint8Array(await new Blob([pcmWaveHeader(48000, 16000), new ArrayBuffer(48000)]).arrayBuffer())
    const result = await probeRecordingImportSource({ size: buffer.byteLength, read: async (offset, length) => buffer.slice(offset, offset + length) }, { fileName: 'direct.wav', mimeType: 'audio/wav', fileSize: buffer.byteLength })
    expect(result).toEqual({ kind: 'wav', durationMillis: 1500 })
  })
  it('encodes valid mono PCM headers and rejects invalid sizes', () => {
    const header = pcmWaveHeader(32000, 16000); const data = new DataView(header)
    expect(new TextDecoder().decode(header.slice(0, 4))).toBe('RIFF')
    expect(data.getUint32(4, true)).toBe(32036); expect(data.getUint32(40, true)).toBe(32000)
    expect(data.getUint32(24, true)).toBe(16000); expect(data.getUint16(22, true)).toBe(1)
    expect(() => pcmWaveHeader(3, 16000)).toThrow(); expect(() => pcmWaveHeader(2, 0)).toThrow()
  })
  function worklet(maxMillis = 10000) {
    const messages: { pcm?: ArrayBuffer; stopped?: boolean; limit?: boolean; level?: number }[] = []
    let constructor: any
    runInNewContext(microphoneWorkletSource, { AudioWorkletProcessor: class { port = { postMessage: (message: any) => messages.push(message), onmessage: undefined } }, sampleRate: 16000, registerProcessor: (_name: string, value: any) => { constructor = value } })
    return { processor: new constructor({ processorOptions: { maxMillis } }), messages }
  }
  it('journals each second, clips samples and flushes a final partial second before stop acknowledgement', () => {
    const { processor, messages } = worklet()
    processor.process([[new Float32Array(16000).fill(2)]]); processor.process([[new Float32Array(8000).fill(-2)]])
    expect(messages).toHaveLength(1); expect(messages[0]!.pcm!.byteLength).toBe(32000)
    expect(new DataView(messages[0]!.pcm!).getInt16(0, true)).toBe(32767)
    processor.port.onmessage(); expect(messages).toHaveLength(3)
    expect(new DataView(messages[1]!.pcm!).getInt16(0, true)).toBe(-32768)
    expect(messages[2]!.stopped).toBe(true)
    processor.process([[new Float32Array(16000)]]); expect(messages).toHaveLength(3)
  })
  it('enforces the duration limit in the audio thread even when UI timers are throttled', () => {
    const { processor, messages } = worklet(500)
    processor.process([[new Float32Array(16000)]])
    expect(messages[0]!.pcm!.byteLength).toBe(16000); expect(messages[1]!.limit).toBe(true)
    processor.process([[new Float32Array(16000)]]); expect(messages).toHaveLength(2)
  })
})
