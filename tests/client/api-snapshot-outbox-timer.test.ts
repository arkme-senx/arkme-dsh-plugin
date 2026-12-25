import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>()
  keyCalls = 0
  getItemCalls = 0
  get length(): number { return this.map.size }
  clear(): void { this.map.clear() }
  getItem(key: string): string | null {
    this.getItemCalls += 1
    return this.map.get(key) ?? null
  }
  key(index: number): string | null {
    this.keyCalls += 1
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string): void { this.map.delete(key) }
  setItem(key: string, value: string): void { this.map.set(key, value) }
}

function makePendingEntry(accountKey: string, key: string, importRef: string) {
  return JSON.stringify({
    key,
    accountKey,
    importRef,
    pending: false,
    sent: false,
    owner: 'owner-1',
    recoverAfter: 0,
    location: { status: 'unsupported', coordinate_system: 'wgs84' },
  })
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

describe('recordingSnapshotOutbox demand-driven 30s timer', () => {
  let storage: MemoryStorage
  let authState: { status: 'unauthenticated' } | { status: 'authenticated'; environment: 'prod'; userId: number }
  let authListeners: Set<() => void>
  let windowListeners: Map<string, Set<(event: unknown) => void>>
  let callArkmeMock: ReturnType<typeof vi.fn>
  let setIntervalSpy: ReturnType<typeof vi.spyOn>
  let clearIntervalSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    storage = new MemoryStorage()
    authState = { status: 'unauthenticated' }
    authListeners = new Set()
    windowListeners = new Map()
    callArkmeMock = vi.fn().mockResolvedValue({})
    setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    vi.stubGlobal('window', {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const set = windowListeners.get(type) ?? new Set()
        set.add(listener)
        windowListeners.set(type, set)
      },
      removeEventListener: (type: string, listener: (event: unknown) => void) => {
        windowListeners.get(type)?.delete(listener)
      },
      dispatchStorage: (key: string | null) => {
        for (const listener of [...(windowListeners.get('storage') ?? [])]) {
          listener({ key })
        }
      },
    })
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('navigator', {
      locks: {
        request: async <T,>(_name: string, _options: unknown, op: (lock: object) => Promise<T>) => await op({}),
      },
    })

    vi.doMock('../../src/client/auth-store.js', () => ({
      arkmeAuthStore: {
        getSnapshot: () => ({ auth: authState, config: {} }),
        subscribe: (listener: () => void) => {
          authListeners.add(listener)
          return () => { authListeners.delete(listener) }
        },
        refresh: async () => undefined,
      },
    }))
    vi.doMock('../../src/sdk/index.js', () => ({
      ArkmeClientError: class extends Error {},
      callArkme: callArkmeMock,
    }))
  })

  afterEach(async () => {
    const api = await import('../../src/client/api.js')
    api.stopRecordingSnapshotOutbox()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('starts no 30s interval on module import when signed out or storage is empty', async () => {
    await import('../../src/client/api.js')
    await vi.advanceTimersByTimeAsync(120_000)

    expect(setIntervalSpy).not.toHaveBeenCalled()
    expect(callArkmeMock).not.toHaveBeenCalled()
    expect(authListeners.size).toBe(0)
  })

  it('starts the 30s interval only for pending authenticated work and stops immediately once drained or signed out', async () => {
    const entryKey = `arkme.recording-snapshot.v2:${JSON.stringify(['prod:42', 'task-1'])}`
    storage.setItem(entryKey, makePendingEntry('prod:42', 'task-1', 'imp-1'))
    authState = { status: 'authenticated', environment: 'prod', userId: 42 }

    // Fail first two attempts transiently, then succeed on the third.
    callArkmeMock
      .mockRejectedValueOnce(new Error('offline-1'))
      .mockRejectedValueOnce(new Error('offline-2'))
      .mockResolvedValueOnce({})

    const api = await import('../../src/client/api.js')
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()

    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(callArkmeMock).toHaveBeenCalledTimes(1)

    // After 30s, retries once and stays active while still unsent.
    await vi.advanceTimersByTimeAsync(30_000)
    await flushMicrotasks()
    expect(callArkmeMock).toHaveBeenCalledTimes(2)
    expect(clearIntervalSpy).not.toHaveBeenCalled()

    // Signing out immediately stops the interval without waiting for another tick.
    authState = { status: 'unauthenticated' }
    for (const listener of [...authListeners]) listener()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(2)

    // Signing back in restarts the interval, flushes, succeeds, and auto-stops permanently.
    authState = { status: 'authenticated', environment: 'prod', userId: 42 }
    for (const listener of [...authListeners]) listener()
    await flushMicrotasks()
    expect(callArkmeMock).toHaveBeenCalledTimes(3)
    expect(setIntervalSpy).toHaveBeenCalledTimes(2)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(120_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(3)

    api.stopRecordingSnapshotOutbox()
    expect(authListeners.size).toBe(0)
    expect(windowListeners.get('storage')?.size ?? 0).toBe(0)
  })

  it('wakes on cross-window storage events from both empty-start and drained-stopped states and stops once flushed (R1-005)', async () => {
    authState = { status: 'authenticated', environment: 'prod', userId: 77 }
    const win = globalThis.window as unknown as { dispatchStorage: (key: string | null) => void }
    const api = await import('../../src/client/api.js')
    await vi.advanceTimersByTimeAsync(0)
    expect(setIntervalSpy).not.toHaveBeenCalled()

    // Window B writes entry 1 while Window A started completely empty.
    const key1 = `arkme.recording-snapshot.v2:${JSON.stringify(['prod:77', 'winb-1'])}`
    storage.setItem(key1, makePendingEntry('prod:77', 'winb-1', 'imp-b1'))
    win.dispatchStorage(key1)
    await flushMicrotasks()
    expect(callArkmeMock).toHaveBeenCalledTimes(1)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)

    // Window A is now drained and stopped; Window B writes entry 2 later.
    const key2 = `arkme.recording-snapshot.v2:${JSON.stringify(['prod:77', 'winb-2'])}`
    storage.setItem(key2, makePendingEntry('prod:77', 'winb-2', 'imp-b2'))
    win.dispatchStorage(key2)
    await flushMicrotasks()
    expect(callArkmeMock).toHaveBeenCalledTimes(2)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(120_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(2)
    api.stopRecordingSnapshotOutbox()
  })

  it('short-circuits hasPendingWork and avoids per-entry O(N^2) rescanning during batch flush (R1-006)', async () => {
    const { RecordingSnapshotOutbox } = await import('../../src/client/recordings/recording-snapshot-outbox.js')
    for (let i = 0; i < 40; i += 1) {
      const id = `arkme.recording-snapshot.v2:${JSON.stringify(['prod:9', `sent-${i}`])}`
      storage.setItem(id, JSON.stringify({
        key: `sent-${i}`,
        accountKey: 'prod:9',
        importRef: `imp-sent-${i}`,
        pending: false,
        sent: true,
        owner: 'owner-1',
        recoverAfter: 0,
      }))
    }
    for (let i = 0; i < 5; i += 1) {
      const id = `arkme.recording-snapshot.v2:${JSON.stringify(['prod:9', `pending-${i}`])}`
      storage.setItem(id, makePendingEntry('prod:9', `pending-${i}`, `imp-p-${i}`))
    }

    const onWorkChange = vi.fn()
    let sendCount = 0
    const box = new RecordingSnapshotOutbox({
      storage,
      account: () => 'prod:9',
      capture: async () => ({ status: 'unsupported', coordinate_system: 'wgs84' }),
      send: async () => {
        sendCount += 1
        if (sendCount === 5) throw { body: { code: 'recording-snapshot-rejected' } }
        return {}
      },
      locks: {
        request: async <T,>(_name: string, _options: unknown, op: (lock: object) => Promise<T>) => await op({}),
      },
      onWorkChange,
    })

    storage.keyCalls = 0
    storage.getItemCalls = 0
    onWorkChange.mockClear()

    await box.flush()
    expect(sendCount).toBe(5)
    // Batch flush must NOT fire onWorkChange once per settled/rejected entry.
    expect(onWorkChange).toHaveBeenCalledTimes(0)
    // Single entries() scan (45 keys) + per-entry reads for 5 pending entries — far below O(N^2) = 2025 reads.
    expect(storage.keyCalls).toBe(45)
    expect(box.hasPendingWork('prod:9')).toBe(false)

    // Add one pending entry at the start of storage and confirm hasPendingWork short-circuits immediately.
    const earlyKey = `arkme.recording-snapshot.v2:${JSON.stringify(['prod:9', 'early-pending'])}`
    const orderedStorage = new MemoryStorage()
    orderedStorage.setItem(earlyKey, makePendingEntry('prod:9', 'early-pending', 'imp-early'))
    for (let i = 0; i < 40; i += 1) {
      orderedStorage.setItem(`arkme.recording-snapshot.v2:${JSON.stringify(['prod:9', `old-${i}`])}`, JSON.stringify({
        key: `old-${i}`, accountKey: 'prod:9', importRef: `imp-old-${i}`, pending: false, sent: true, owner: 'o', recoverAfter: 0,
      }))
    }
    const shortBox = new RecordingSnapshotOutbox({
      storage: orderedStorage,
      account: () => 'prod:9',
      capture: async () => ({ status: 'unsupported', coordinate_system: 'wgs84' }),
      send: async () => ({}),
    })
    orderedStorage.keyCalls = 0
    expect(shortBox.hasPendingWork('prod:9')).toBe(true)
    // Short-circuits directly from in-memory map / first matching key without scanning all 41 keys.
    expect(orderedStorage.keyCalls).toBeLessThanOrEqual(1)
  })
})
