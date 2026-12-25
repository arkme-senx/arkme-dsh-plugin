// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callArkmeMock = vi.fn()
const renameLocalDesktopMock = vi.fn()

vi.mock('../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/api.js')>()
  return {
    ...actual,
    callArkme: (...args: unknown[]) => callArkmeMock(...args),
  }
})

vi.mock('../src/client/arko-workrooms-store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/arko-workrooms-store.js')>()
  return {
    ...actual,
    arkoWorkroomsStore: {
      ...actual.arkoWorkroomsStore,
      renameLocalDesktop: (...args: unknown[]) => renameLocalDesktopMock(...args),
      refresh: vi.fn(async () => undefined),
    },
  }
})

import { ArkmeAppearanceSettings } from '../src/client/ArkmeAppearanceSettings.js'
import { ArkmeArkoThreadPane } from '../src/client/ArkmeArkoThreadPane.js'
import { clearRememberedVideoDurationsForAccount } from '../src/client/ArkmeRichContent.js'
import { ArkmeWebRemoteSessionSurface } from '../src/client/ArkmeWebRemoteSessionSurface.js'
import {
  cachedWorldVoiceprintPlayableRefs,
  cachedWorldVoiceprintResolvedRefs,
  clearWorldVoiceprintAvailabilityCache,
  rememberWorldVoiceprintAvailability,
} from '../src/client/ArkmeWorldSurface.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { InMemoryArkmeAvatarImageStore } from '../src/client/avatar-image-store.js'
import { clearClientAccountState } from '../src/client/client-account-reset.js'
import { clearFileSendAdmissionsForAccount } from '../src/client/file-send-admission.js'
import {
  RECORDING_ORIGIN_INDICATORS_STORAGE_KEY,
  readOriginIndicatorsPreference,
  writeOriginIndicatorsPreference,
} from '../src/client/recordings/recording-origin-presentation.js'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function authSnapshot(userId: number, environment: 'prod' | 'test' = 'test') {
  return {
    status: 'authenticated' as const,
    environment,
    userId,
    expiresAtMillis: Date.now() + 3600_000,
  }
}

describe('W2-S1 client account reset and stale async guards', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    callArkmeMock.mockReset()
    renameLocalDesktopMock.mockReset()
    window.localStorage.clear()
    clearWorldVoiceprintAvailabilityCache()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    window.localStorage.clear()
    clearWorldVoiceprintAvailabilityCache()
    vi.unstubAllGlobals()
  })

  it('clears avatar store scope and persistent cache without wiping a newly activated account', async () => {
    const persistentCache = {
      read: vi.fn(async () => undefined),
      write: vi.fn(async () => undefined),
      clearScope: vi.fn(async () => undefined),
    }
    const reader = vi.fn(async (ref: string) => ({ mediaType: 'image/png', dataBase64: btoa(ref) }))
    const store = new InMemoryArkmeAvatarImageStore({ reader, persistentCache })
    store.activateScope('test:1')
    await store.load('avatar-a')
    expect(store.current('avatar-a')).toBeDefined()

    const listener = vi.fn()
    store.subscribe('avatar-a', listener)
    store.clearScope('test:1')
    expect(store.current('avatar-a')).toBeUndefined()
    expect(listener).toHaveBeenCalledWith(undefined)
    expect(persistentCache.clearScope).toHaveBeenCalledWith('test:1')

    // Switch to account 2 and ensure late clearScope('test:1') does NOT wipe account 2's avatars.
    store.activateScope('test:2')
    await store.load('avatar-b')
    store.clearScope('test:1')
    expect(store.current('avatar-b')).toBeDefined()
    expect(persistentCache.clearScope).toHaveBeenCalledTimes(2)
  })

  it('selectively clears only departed account entries across all 5 localStorage journals and tolerates storage errors', () => {
    window.localStorage.setItem('unrelated-pref', 'keep')
    window.localStorage.setItem('arkme.detail-extension-sends.v1', JSON.stringify([
      { accountKey: 'test:1', sourceKey: 's1', recordUid: 'r1' },
      { accountKey: 'test:2', sourceKey: 's2', recordUid: 'r2' },
    ]))
    window.localStorage.setItem('arkme.record-reedit.pending.v1', JSON.stringify([
      { accountKey: 'test:1', sourceKey: 's1', view: { itemUid: 'i1' }, phase: 'failed' },
      { accountKey: 'test:2', sourceKey: 's2', view: { itemUid: 'i2' }, phase: 'failed' },
    ]))
    window.localStorage.setItem('arkme.file-send-admission.v1:t1', JSON.stringify({ scope: 'test:1', params: { recordUid: 'r1' }, task: { taskRef: 't1', recordUid: 'r1' } }))
    window.localStorage.setItem('arkme.file-send-admission.v1:t2', JSON.stringify({ scope: 'test:2', params: { recordUid: 'r2' }, task: { taskRef: 't2', recordUid: 'r2' } }))
    window.localStorage.setItem('arkme:video-durations:v1', JSON.stringify([
      ['test:1\0vid-1', 12],
      ['test:2\0vid-2', 34],
    ]))
    writeOriginIndicatorsPreference(false, 'test:1')
    writeOriginIndicatorsPreference(false, 'test:2')
    expect(readOriginIndicatorsPreference('test:1')).toBe(false)
    expect(readOriginIndicatorsPreference('test:2')).toBe(false)

    clearClientAccountState('test:1', window.localStorage)
    clearRememberedVideoDurationsForAccount('test:1', window.localStorage)
    clearFileSendAdmissionsForAccount('test:1', window.localStorage)

    expect(window.localStorage.getItem('unrelated-pref')).toBe('keep')
    expect(JSON.parse(window.localStorage.getItem('arkme.detail-extension-sends.v1')!)).toHaveLength(1)
    expect(JSON.parse(window.localStorage.getItem('arkme.detail-extension-sends.v1')!)[0].accountKey).toBe('test:2')
    expect(JSON.parse(window.localStorage.getItem('arkme.record-reedit.pending.v1')!)[0].accountKey).toBe('test:2')
    expect(window.localStorage.getItem('arkme.file-send-admission.v1:t1')).toBeNull()
    expect(window.localStorage.getItem('arkme.file-send-admission.v1:t2')).not.toBeNull()
    expect(JSON.parse(window.localStorage.getItem('arkme:video-durations:v1')!)).toEqual([['test:2\0vid-2', 34]])
    expect(readOriginIndicatorsPreference('test:1')).toBe(true)
    expect(readOriginIndicatorsPreference('test:2')).toBe(false)

    // Legacy global origin indicator key falls back cleanly and is cleared on logout.
    window.localStorage.removeItem(`${RECORDING_ORIGIN_INDICATORS_STORAGE_KEY}:test:2`)
    window.localStorage.setItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY, '0')
    expect(readOriginIndicatorsPreference('test:3')).toBe(false)
    clearClientAccountState('test:3', window.localStorage)
    expect(window.localStorage.getItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY)).toBeNull()

    // Throwing storage must never throw out of clearClientAccountState.
    const throwingStorage = {
      length: 1,
      key: () => { throw new Error('blocked') },
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
      removeItem: () => { throw new Error('blocked') },
    }
    expect(() => clearClientAccountState('test:1', throwingStorage)).not.toThrow()
  })

  it('scopes and bounds worldVoiceprintAvailabilityCache to 500 entries', () => {
    rememberWorldVoiceprintAvailability({ items: [{ recordRef: 'r-shared', playable: true }] }, 'test:1')
    expect(cachedWorldVoiceprintPlayableRefs('test:1').has('r-shared')).toBe(true)
    expect(cachedWorldVoiceprintPlayableRefs('test:2').has('r-shared')).toBe(false)

    clearWorldVoiceprintAvailabilityCache('test:1')
    expect(cachedWorldVoiceprintResolvedRefs('test:1').has('r-shared')).toBe(false)

    const many = Array.from({ length: 520 }, (_, i) => ({ recordRef: `ref-${i}`, playable: true }))
    rememberWorldVoiceprintAvailability({ items: many }, 'test:2')
    const resolved = cachedWorldVoiceprintResolvedRefs('test:2')
    expect(resolved.size).toBe(500)
    expect(resolved.has('ref-0')).toBe(false)
    expect(resolved.has('ref-519')).toBe(true)
  })

  it('resets ArkmeAppearanceSettings drafts on account switch and ignores stale rename responses', async () => {
    const renameGate = deferred<string>()
    renameLocalDesktopMock.mockImplementationOnce(() => renameGate.promise)
    await act(async () => { arkmeAuthStore.setAuth(authSnapshot(1)) })
    await act(async () => { root.render(<ArkmeAppearanceSettings />) })

    const shareBtn = host.querySelector<HTMLButtonElement>('[data-arkme-open-theme-share="true"]')!
    await act(async () => { shareBtn.click() })
    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder*="电脑"]')
    if (nameInput) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(nameInput, 'Alice Desktop')
        nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const saveBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('保存'))
      if (saveBtn) await act(async () => { saveBtn.click() })
    }

    await act(async () => { arkmeAuthStore.setAuth(authSnapshot(2)) })
    await act(async () => {
      renameGate.resolve('Alice Desktop')
      await Promise.resolve()
    })

    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Alice Desktop')
    const inputAfter = host.querySelector<HTMLInputElement>('input[placeholder*="电脑"]')
    if (inputAfter) expect(inputAfter.value).toBe('')
  })

  it('resets ArkmeArkoThreadPane on accountKey change and drops late old-account responses', async () => {
    const oldLoad = deferred<{ items: Array<Record<string, unknown>> }>()
    let oldSignal: AbortSignal | undefined
    callArkmeMock.mockImplementation((op: string, _params: unknown, signal?: AbortSignal) => {
      if (op === 'arko.messages') {
        if (!oldSignal) {
          oldSignal = signal
          return oldLoad.promise
        }
        return Promise.resolve({ items: [] })
      }
      return Promise.resolve({ items: [] })
    })

    await act(async () => { arkmeAuthStore.setAuth(authSnapshot(1)) })
    await act(async () => { root.render(<ArkmeArkoThreadPane sessionId={88} />) })

    const textarea = host.querySelector('textarea')
    if (textarea) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        setter.call(textarea, 'secret draft for user 1')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }

    await act(async () => { arkmeAuthStore.setAuth(authSnapshot(2)) })
    expect(oldSignal?.aborted).toBe(true)

    await act(async () => {
      oldLoad.resolve({
        items: [{
          sessionId: 88,
          messageId: 1,
          role: 'assistant',
          text: 'LEAKED_FROM_ACCOUNT_1',
          createdAtMillis: 1,
        }],
      })
      await Promise.resolve()
    })

    expect(host.textContent).not.toContain('LEAKED_FROM_ACCOUNT_1')
    const textareaAfter = host.querySelector('textarea')
    if (textareaAfter) expect(textareaAfter.value).toBe('')
  })

  it('resets ArkmeWebRemoteSessionSurface on accountScope change and ignores late old-account reads', async () => {
    const oldRead = deferred<Record<string, unknown>>()
    let firstSignal: AbortSignal | undefined
    callArkmeMock.mockImplementation((op: string, _params: unknown, signal?: AbortSignal) => {
      if (op === 'remote.session.read') {
        if (!firstSignal) {
          firstSignal = signal
          return oldRead.promise
        }
        return Promise.resolve({ nodes: [], online: false, complete: true })
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<ArkmeWebRemoteSessionSurface runtimeRef="rt_1" sessionRef="s_1" accountScope="test:1" />)
    })

    const textarea = host.querySelector('textarea')
    if (textarea) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        setter.call(textarea, 'user 1 draft')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }

    await act(async () => {
      root.render(<ArkmeWebRemoteSessionSurface runtimeRef="rt_1" sessionRef="s_1" accountScope="test:2" />)
    })
    expect(firstSignal?.aborted).toBe(true)

    await act(async () => {
      oldRead.resolve({
        online: true,
        complete: false,
        warning: 'OLD_WARNING',
        nodes: [{ node_ref: 'n1', kind: 'user', text: 'LEAKED_REMOTE_TEXT', anchor_seq: 1, ordinal: 0, time: 1 }],
      })
      await Promise.resolve()
    })

    expect(host.textContent).not.toContain('LEAKED_REMOTE_TEXT')
    expect(host.textContent).not.toContain('OLD_WARNING')
    const textareaAfter = host.querySelector('textarea')
    if (textareaAfter) expect(textareaAfter.value).toBe('')
  })
})
