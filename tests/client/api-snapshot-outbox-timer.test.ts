import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>()
  get length(): number { return this.map.size }
  clear(): void { this.map.clear() }
  getItem(key: string): string | null { return this.map.get(key) ?? null }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null }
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
  let callArkmeMock: ReturnType<typeof vi.fn>
  let setIntervalSpy: ReturnType<typeof vi.spyOn>
  let clearIntervalSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    storage = new MemoryStorage()
    authState = { status: 'unauthenticated' }
    authListeners = new Set()
    callArkmeMock = vi.fn().mockResolvedValue({})
    setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    vi.stubGlobal('window', {})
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
  })
})
