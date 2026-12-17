import { describe, expect, it, vi } from 'vitest'
import { RecordingSnapshotOutbox, captureRecordingUploadLocation, type SnapshotLocks } from '../src/client/recordings/recording-snapshot-outbox.js'

class MemoryStorage {
  values = new Map<string, string>()
  get length() { return this.values.size }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
  rows() { return [...this.values.entries()].filter(([key]) => key.startsWith('arkme.recording-snapshot.v2:')).map(([, value]) => JSON.parse(value)) }
}
/** Cross-window FIFO lock fixture, including browser releasing locks on a crashed document. */
class SharedLocks implements SnapshotLocks {
  private held = new Map<string, object>()
  private waiting = new Map<string, Array<() => void>>()
  request<T>(name: string, options: { ifAvailable: boolean }, operation: (lock: unknown | null) => Promise<T>): Promise<T | undefined> {
    if (this.held.has(name) && options.ifAvailable) return operation(null)
    return new Promise((resolve, reject) => {
      const start = () => {
        const token = {}; this.held.set(name, token)
        void operation(token).then(resolve, reject).finally(() => { if (this.held.get(name) === token) this.release(name) })
      }
      if (this.held.has(name)) this.waiting.set(name, [...(this.waiting.get(name) ?? []), start]); else start()
    })
  }
  private release(name: string) { this.held.delete(name); const next = this.waiting.get(name)?.shift(); next?.() }
  crashCapture() { for (const name of this.held.keys()) if (name.endsWith(':capture')) this.release(name) }
}
const location = { status: 'available' as const, coordinate_system: 'wgs84' as const, latitude: 31, longitude: 121, captured_at: 123 }
const turn = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
const setup = () => ({ storage: new MemoryStorage(), locks: new SharedLocks(), account: () => 'test:1', capture: vi.fn(async () => location), send: vi.fn().mockResolvedValue({}) })

describe('recording snapshot independent outbox', () => {
  it('persists attempt before capture and binds receipt even while location is hung', async () => {
    const deps = setup(); deps.capture.mockImplementation(() => new Promise(() => {}))
    const box = new RecordingSnapshotOutbox(deps)
    box.begin('a', 'test:1', { platform: 'desktop' }); box.accepted('a', 'test:1', 'ref'); await turn()
    expect(deps.storage.rows()[0]).toMatchObject({ pending: true, importRef: 'ref' })
    expect(deps.send).not.toHaveBeenCalled(); expect(deps.capture).toHaveBeenCalledOnce()
  })
  it('durably checkpoints coordinates while geocoding and preserves them after exit', async () => {
    const deps = setup(); let now = 0
    const capture = vi.fn(async (checkpoint: (value: typeof location) => Promise<void>) => {
      await checkpoint(location)
      return await new Promise<typeof location>(() => {})
    })
    const box = new RecordingSnapshotOutbox({ ...deps, capture, now: () => now })
    box.begin('address', 'test:1'); box.accepted('address', 'test:1', 'ref'); await turn()
    expect(deps.storage.rows()[0]).toMatchObject({ pending: true, location, importRef: 'ref' })
    expect(deps.send).not.toHaveBeenCalled()
    deps.locks.crashCapture(); now = 20_000
    const recovered = new RecordingSnapshotOutbox({ ...deps, now: () => now })
    await recovered.flush()
    expect(deps.send).toHaveBeenCalledWith(expect.objectContaining({ upload_location: location }))
    expect(deps.storage.rows()[0]).toMatchObject({ pending: false, sent: true, location })
    expect(deps.capture).not.toHaveBeenCalled()
  })
  it('retries unchanged metadata after failure without recapturing', async () => {
    const deps = setup(); deps.send.mockRejectedValueOnce(new Error('offline'))
    const box = new RecordingSnapshotOutbox(deps)
    box.begin('a', 'test:1', { platform: 'desktop' }); box.accepted('a', 'test:1', 'ref')
    await turn(); await box.flush()
    expect(deps.send).toHaveBeenCalledTimes(2)
    expect(deps.send.mock.calls[0]).toEqual(deps.send.mock.calls[1])
    box.begin('a', 'test:1', { platform: 'changed' }); await box.flush()
    expect(deps.capture).toHaveBeenCalledOnce(); expect(deps.send).toHaveBeenCalledTimes(2)
  })
  it('does not let two windows overwrite different entries or classify live capture as interrupted', async () => {
    const deps = setup(); let now = 0; let finish!: (value: typeof location) => void
    deps.capture.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const a = new RecordingSnapshotOutbox({ ...deps, now: () => now })
    a.begin('a', 'test:1', { platform: 'desktop' }); a.accepted('a', 'test:1', 'ref-a'); await turn()
    const b = new RecordingSnapshotOutbox({ ...deps, now: () => now })
    b.begin('b', 'test:1'); b.accepted('b', 'test:1', 'ref-b'); await turn()
    now = 20_000; await b.flush()
    expect(deps.storage.rows()).toHaveLength(2)
    expect(deps.storage.rows().find(e => e.key === 'a')).toMatchObject({ pending: true, importRef: 'ref-a' })
    finish(location); await turn(); await b.flush()
    expect(deps.storage.rows().find(e => e.key === 'a')).toMatchObject({ pending: false, importRef: 'ref-a', location, sent: true })
    expect(deps.storage.rows().find(e => e.key === 'b')).toMatchObject({ importRef: 'ref-b', sent: true })
    expect(deps.send.mock.calls.map(([e]) => e.importRef).sort()).toEqual(['ref-a', 'ref-b'])
  })
  it('preserves location completed before the receipt and never replaces an existing binding', async () => {
    const deps = setup(); const box = new RecordingSnapshotOutbox(deps)
    box.begin('a', 'test:1'); await turn()
    expect(deps.storage.rows()[0]).toMatchObject({ location, pending: false })
    expect(deps.send).not.toHaveBeenCalled()
    box.accepted('a', 'test:1', 'first-ref'); await turn()
    box.accepted('a', 'test:1', 'different-ref'); await turn()
    expect(deps.storage.rows()[0].importRef).toBe('first-ref')
    expect(deps.send).toHaveBeenCalledOnce()
  })
  it('elects a single owner when first-attempt writes interleave across windows', async () => {
    const deps = setup(), a = new RecordingSnapshotOutbox(deps), b = new RecordingSnapshotOutbox(deps)
    const write = deps.storage.setItem.bind(deps.storage); let interleaved = false
    deps.storage.setItem = (key, value) => {
      if (!interleaved && key.startsWith('arkme.recording-snapshot-attempt')) { interleaved = true; b.begin('same', 'test:1') }
      write(key, value)
    }
    a.begin('same', 'test:1'); await turn(); a.accepted('same', 'test:1', 'ref'); await turn()
    expect(deps.capture).toHaveBeenCalledOnce()
    expect(deps.storage.rows()).toHaveLength(1)
    expect(deps.storage.rows()[0]).toMatchObject({ location, importRef: 'ref', sent: true })
  })
  it('recovers true exit as interrupted after bounded grace and ignores a late obsolete capture result', async () => {
    const deps = setup(); let now = 0; let finish!: (value: typeof location) => void
    deps.capture.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const first = new RecordingSnapshotOutbox({ ...deps, now: () => now })
    first.begin('a', 'test:1', { platform: 'original' }); first.accepted('a', 'test:1', 'ref'); await turn()
    deps.locks.crashCapture(); now = 16_000
    const restored = new RecordingSnapshotOutbox({ ...deps, now: () => now })
    restored.begin('a', 'test:1', { platform: 'later' }); await restored.flush()
    expect(deps.capture).toHaveBeenCalledOnce()
    expect(deps.send).toHaveBeenCalledWith({ accountKey: 'test:1', importRef: 'ref', recording_device: { platform: 'original' }, upload_location: { status: 'interrupted', coordinate_system: 'wgs84' } })
    finish(location); await turn()
    expect(deps.storage.rows()[0].location.status).toBe('interrupted')
  })
  it('isolates account switch and never adds device metadata to an ordinary import', async () => {
    const deps = setup(); let account = 'test:1'
    const box = new RecordingSnapshotOutbox({ ...deps, account: () => account })
    box.begin('a', account); account = 'test:2'; box.accepted('a', 'test:1', 'ref'); await turn(); await box.flush()
    expect(deps.send).not.toHaveBeenCalled()
    account = 'test:1'; await box.flush(); expect(deps.send).toHaveBeenCalledOnce()
    expect(deps.send.mock.calls[0]![0].recording_device).toBeUndefined()
  })
  it('without Web Locks disables capture and does not mutate another instance pending entry', async () => {
    const deps = setup(); const box = new RecordingSnapshotOutbox({ ...deps, locks: null })
    box.begin('a', 'test:1'); await turn()
    expect(deps.capture).not.toHaveBeenCalled()
    expect(deps.storage.rows()[0].location.status).toBe('unsupported')
    const foreign = { ...deps.storage.rows()[0], key: 'foreign', pending: true, owner: 'another-document', recoverAfter: 0 }
    deps.storage.setItem('arkme.recording-snapshot.v2:' + JSON.stringify(['test:1','foreign']), JSON.stringify(foreign))
    await box.flush()
    expect(deps.storage.rows().find(e => e.key === 'foreign').pending).toBe(true)
  })
  it('turns unsupported browser capture into explicit status', async () => {
    expect(await captureRecordingUploadLocation()).toMatchObject({ status: 'unsupported', coordinate_system: 'wgs84' })
  })
  it('settles permanent server rejections instead of retrying forever while keeping transient and account errors retryable', async () => {
    const deps = setup()
    deps.send
      .mockRejectedValueOnce({ body: { code: 'recording-snapshot-pending', retryable: true } })
      .mockRejectedValueOnce({ body: { code: 'account-changed', retryable: false } })
      .mockRejectedValueOnce({ body: { code: 'recording-snapshot-rejected', retryable: false } })
    const box = new RecordingSnapshotOutbox(deps)
    box.begin('perm', 'test:1', { platform: 'desktop' }); box.accepted('perm', 'test:1', 'ref-perm')
    await turn()
    expect(deps.storage.rows()[0].sent).toBeFalsy()
    await box.flush()
    expect(deps.storage.rows()[0].sent).toBeFalsy()
    await box.flush()
    expect(deps.storage.rows()[0].sent).toBe(true)
    const callsAfterSettle = deps.send.mock.calls.length
    await box.flush()
    expect(deps.send).toHaveBeenCalledTimes(callsAfterSettle)
  })
})

it('bounds a hung browser permission promise independently of geolocation timeout', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: vi.fn() }, permissions: { query: () => new Promise(() => {}) } })
  try {
    const pending = captureRecordingUploadLocation(); await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toMatchObject({ status: 'timeout', coordinate_system: 'wgs84' })
  } finally { vi.unstubAllGlobals(); vi.useRealTimers() }
})
