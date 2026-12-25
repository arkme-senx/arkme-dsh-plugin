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
    useArkoWorkrooms: (scope?: string) => {
      const snap = actual.useArkoWorkrooms(scope)
      return {
        ...snap,
        desktopTargets: [
          ...snap.desktopTargets,
          { runtimeRef: 'rt_populated', desktopName: 'Desk', local: false, online: true },
          { runtimeRef: 'rt_empty', desktopName: 'Desk', local: false, online: true },
        ],
      }
    },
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
import { DetailExtensionSendQueue } from '../src/client/detail-extension-send.js'
import { clearFileSendAdmissionsForAccount, forgetFileSendAdmissions, rememberFileSendAdmission, useFileSendAdmissions } from '../src/client/file-send-admission.js'
import { RecordReeditBackgroundQueue } from '../src/client/record-reedit-background.js'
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

  it('preserves unconfirmed delivery journals and persistent account preferences across A -> B -> A while clearing rebuildable caches', async () => {
    window.localStorage.setItem('unrelated-pref', 'keep')
    window.localStorage.setItem('arkme:video-durations:v1', JSON.stringify([
      ['test:1\0vid-1', 12],
      ['test:2\0vid-2', 34],
    ]))
    writeOriginIndicatorsPreference(false, 'test:1')
    writeOriginIndicatorsPreference(true, 'test:2')

    // Durable file-send-admission uses real production JSON composite scope [accountKey, sourceKey].
    const scopeA = JSON.stringify(['test:1', 'src-a'])
    const scopeB = JSON.stringify(['test:2', 'src-b'])
    rememberFileSendAdmission(scopeA, { recordUid: 'r1' }, {
      taskRef: 'local-admission.r1', sourceRef: 's-a', recordUid: 'r1', relationUid: 'rel-1',
      fileRefs: [], files: [], content: { sendAtMillis: 1 }, createdAtMillis: 1, state: 'uncertain',
    })
    rememberFileSendAdmission(scopeB, { recordUid: 'r2' }, {
      taskRef: 'local-admission.r2', sourceRef: 's-b', recordUid: 'r2', relationUid: 'rel-2',
      fileRefs: [], files: [], content: { sendAtMillis: 2 }, createdAtMillis: 2, state: 'uncertain',
    })

    // Durable extension sends & record reedit entries stay intact on disk across A -> B -> A.
    const extQueue = new DetailExtensionSendQueue(window.localStorage)
    window.localStorage.setItem('arkme.detail-extension-sends.v1', JSON.stringify([
      {
        accountKey: 'test:1', sourceKey: 'src-a', sourceRef: 's-a', rootRecordUid: 'root-1',
        parent: { itemUid: 'p1', senderName: 'A', isMe: true, sendAtMillis: 1, title: '', textContent: 'p', status: 1 },
        messageActionRef: 'act-1', recordUid: 'ext-uid-1', relationUid: 'rel-1', textContent: 'draft A', fileRefs: [],
        extension: { recordUid: 'ext-uid-1', senderDisplayName: 'A', sendAtMillis: 1, title: '', textContent: 'draft A' },
        state: 'sending',
      },
      {
        accountKey: 'test:2', sourceKey: 'src-b', sourceRef: 's-b', rootRecordUid: 'root-2',
        parent: { itemUid: 'p2', senderName: 'B', isMe: true, sendAtMillis: 2, title: '', textContent: 'p', status: 1 },
        messageActionRef: 'act-2', recordUid: 'ext-uid-2', relationUid: 'rel-2', textContent: 'draft B', fileRefs: [],
        extension: { recordUid: 'ext-uid-2', senderDisplayName: 'B', sendAtMillis: 2, title: '', textContent: 'draft B' },
        state: 'failed', error: 'fail B',
      },
    ]))
    const extRestored = new DetailExtensionSendQueue(window.localStorage)
    extRestored.clearAccount('test:1')
    expect(extRestored.views('test:2', 'src-b').map(t => t.recordUid)).toEqual(['ext-uid-2'])
    expect(extRestored.views('test:1', 'src-a').map(t => [t.recordUid, t.state])).toEqual([['ext-uid-1', 'uncertain']])
    void extQueue

    const reeditQueue = new RecordReeditBackgroundQueue(window.localStorage)
    const reeditGate = deferred<never>()
    let isCurrentCheck: (() => boolean) | undefined
    reeditQueue.start({
      accountKey: 'test:1',
      sourceKey: 'src-a',
      view: {
        submissionId: 'sub-1', itemUid: 'item-a', baseVersion: 1, title: 'T', textContent: 'Body A',
        attachments: [], state: 'pending', updatedAtMillis: 1,
      },
      run: isCurrent => { isCurrentCheck = isCurrent; return reeditGate.promise },
      failed: () => {},
    })
    await Promise.resolve()
    expect(isCurrentCheck?.()).toBe(true)
    reeditQueue.clearAccount('test:1')
    expect(isCurrentCheck?.()).toBe(false)
    expect(reeditQueue.views('test:2', 'src-a')).toEqual([])
    expect(JSON.parse(window.localStorage.getItem('arkme.record-reedit.pending.v1')!)[0].view.itemUid).toBe('item-a')
    expect(reeditQueue.views('test:1', 'src-a').map(v => [v.itemUid, v.state])).toEqual([['item-a', 'uncertain']])
    // Matching Host receipt clears the interrupted uncertain candidate (never shadows Host acceptance).
    reeditQueue.observe('test:1', 'src-a', [{
      submissionId: 'host-sub-1', itemUid: 'item-a', baseVersion: 1, title: 'T', textContent: 'Body A',
      attachments: [], state: 'committing', updatedAtMillis: 2,
    }], true)
    expect(reeditQueue.views('test:1', 'src-a')).toEqual([])

    clearClientAccountState('test:1', window.localStorage)
    clearRememberedVideoDurationsForAccount('test:1', window.localStorage)
    clearFileSendAdmissionsForAccount('test:1')

    expect(window.localStorage.getItem('unrelated-pref')).toBe('keep')
    expect(JSON.parse(window.localStorage.getItem('arkme:video-durations:v1')!)).toEqual([['test:2\0vid-2', 34]])
    // Unconfirmed file-send-admission records stay persisted on disk for both A and B.
    expect(window.localStorage.getItem('arkme.file-send-admission.v1:local-admission.r1')).not.toBeNull()
    expect(window.localStorage.getItem('arkme.file-send-admission.v1:local-admission.r2')).not.toBeNull()
    // Persistent recording-origin preference survives logout/re-login for A.
    expect(readOriginIndicatorsPreference('test:1')).toBe(false)
    expect(readOriginIndicatorsPreference('test:2')).toBe(true)
    // Legacy global key still falls back cleanly when scoped key is absent.
    window.localStorage.setItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY, '0')
    expect(readOriginIndicatorsPreference('test:3')).toBe(false)
    expect(readOriginIndicatorsPreference('test:2')).toBe(false)
    // Cleanup shared module-level admissions created in this test.
    forgetFileSendAdmissions(scopeA, new Set(['r1']))
    forgetFileSendAdmissions(scopeB, new Set(['r2']))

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

  it('skips 3.5s silent polls while a slow initial read (>3.5s) is still in flight so loading converges', async () => {
    vi.useFakeTimers()
    try {
      const slowRead = deferred<Record<string, unknown>>()
      const signals: AbortSignal[] = []
      callArkmeMock.mockImplementation((op: string, _params: unknown, signal?: AbortSignal) => {
        if (op === 'remote.session.read') {
          if (signal) signals.push(signal)
          return slowRead.promise
        }
        return Promise.resolve({})
      })

      await act(async () => {
        root.render(<ArkmeWebRemoteSessionSurface runtimeRef="rt_1" sessionRef="s_1" accountScope="test:1" />)
      })
      expect(signals).toHaveLength(1)

      // Advance past the 3.5s silent polling tick while the initial read is still in flight.
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
      expect(signals).toHaveLength(1)
      expect(signals[0]!.aborted).toBe(false)

      await act(async () => {
        slowRead.resolve({
          online: true,
          complete: true,
          nodes: [{
            node_ref: 'n-slow',
            kind: 'assistant',
            presentation: { title: 'SLOW_READ_COMPLETED' },
            anchor_seq: 1,
            ordinal: 0,
            time: 1,
          }],
        })
        await Promise.resolve()
      })
      expect(host.textContent).toContain('SLOW_READ_COMPLETED')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps file-send-admission recovery entries visible across A -> B -> A under a persistent subscription', async () => {
    const scopeA = JSON.stringify(['test:1', 'src-a'])
    const scopeB = JSON.stringify(['test:2', 'src-b'])
    let latestSnapshot: ReturnType<typeof useFileSendAdmissions> = []
    function Probe() {
      latestSnapshot = useFileSendAdmissions()
      return null
    }
    await act(async () => { root.render(<Probe />) })
    await act(async () => {
      rememberFileSendAdmission(scopeA, { recordUid: 'rec-keep-1', relationUid: 'rel-keep-1', textContent: 'hello A' }, {
        taskRef: 'local-admission.rec-keep-1', sourceRef: 'src-a', recordUid: 'rec-keep-1', relationUid: 'rel-keep-1',
        fileRefs: [], files: [], content: { sendAtMillis: 1 }, createdAtMillis: 1, state: 'uncertain',
      })
    })
    const visibleFor = (acct: string) => latestSnapshot.filter(e => JSON.parse(e.scope)[0] === acct)
    expect(visibleFor('test:1')).toHaveLength(1)
    expect(visibleFor('test:2')).toHaveLength(0)

    await act(async () => { clearFileSendAdmissionsForAccount('test:1') })
    expect(visibleFor('test:2')).toHaveLength(0)
    expect(visibleFor('test:1')).toHaveLength(1)
    expect(visibleFor('test:1')[0]?.params).toMatchObject({ recordUid: 'rec-keep-1', relationUid: 'rel-keep-1', textContent: 'hello A' })
    expect(visibleFor('test:1')[0]?.task.recordUid).toBe('rec-keep-1')
    forgetFileSendAdmissions(scopeA, new Set(['rec-keep-1']))
    forgetFileSendAdmissions(scopeB, new Set())
  })

  it('distinguishes pre-write failed vs post-write uncertain on A -> B -> A, survives QuotaExceededError, and preserves 101 reedit candidates', async () => {
    const roleGate = deferred<never>()
    const extendGate = deferred<never>()
    callArkmeMock.mockImplementation((op: string, _params: unknown, signal?: AbortSignal) => {
      if (op === 'self-roles.bind') {
        return new Promise((_res, rej) => {
          signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })
          void roleGate.promise
        })
      }
      if (op === 'source.message-extension.extend') {
        return new Promise((_res, rej) => {
          signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })
          void extendGate.promise
        })
      }
      return Promise.resolve({})
    })

    // 1. QuotaExceededError storage must never lose in-memory extension or reedit candidates.
    const quotaStorage = {
      getItem: () => null,
      setItem: () => { throw new DOMException('quota', 'QuotaExceededError') },
      removeItem: () => {},
    }
    await act(async () => { arkmeAuthStore.setAuth(authSnapshot(1)) })
    const extQueue = new DetailExtensionSendQueue(quotaStorage)
    extQueue.enqueue({
      accountKey: 'test:1', sourceKey: 's1', sourceRef: 'sr1', rootRecordUid: 'root1',
      parent: { itemUid: 'p1', senderName: 'A', isMe: true, sendAtMillis: 1, title: '', textContent: 'p', status: 1 },
      messageActionRef: 'act1', recordUid: 'ext-prewrite', relationUid: 'rel1', textContent: 'prewrite body', fileRefs: [],
      role: { userId: 1, roleId: 'role-1' },
      extension: { recordUid: 'ext-prewrite', senderDisplayName: 'A', sendAtMillis: 1, title: '', textContent: 'prewrite body' },
    })
    await Promise.resolve()
    await Promise.resolve()
    await vi.waitFor(() => expect(callArkmeMock).toHaveBeenCalledWith('self-roles.bind', expect.anything(), expect.anything()))

    extQueue.enqueue({
      accountKey: 'test:1', sourceKey: 's1', sourceRef: 'sr1', rootRecordUid: 'root1',
      parent: { itemUid: 'p1', senderName: 'A', isMe: true, sendAtMillis: 1, title: '', textContent: 'p', status: 1 },
      messageActionRef: 'act1', recordUid: 'ext-postwrite', relationUid: 'rel2', textContent: 'postwrite body', fileRefs: [],
      extension: { recordUid: 'ext-postwrite', senderDisplayName: 'A', sendAtMillis: 1, title: '', textContent: 'postwrite body' },
    })
    await vi.waitFor(() => expect(callArkmeMock).toHaveBeenCalledWith('source.message-extension.extend', expect.anything(), expect.anything()))

    // Switch A -> B: pre-write becomes retryable 'failed'; post-write stays 'uncertain'.
    await act(async () => {
      arkmeAuthStore.setAuth(authSnapshot(2))
      extQueue.clearAccount('test:1')
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(extQueue.views('test:2', 's1')).toEqual([])
    await act(async () => { arkmeAuthStore.setAuth(authSnapshot(1)) })
    const restoredTasks = new Map(extQueue.views('test:1', 's1').map(t => [t.recordUid, t]))
    expect(restoredTasks.get('ext-prewrite')?.state).toBe('failed')
    expect(restoredTasks.get('ext-postwrite')?.state).toBe('uncertain')

    // Retrying pre-write reuses the exact original recordUid.
    const callsBeforeRetry = callArkmeMock.mock.calls.filter(([op]) => op === 'self-roles.bind').length
    extQueue.retry(restoredTasks.get('ext-prewrite')!)
    await vi.waitFor(() => expect(callArkmeMock.mock.calls.filter(([op]) => op === 'self-roles.bind').length).toBe(callsBeforeRetry + 1))
    // Retrying uncertain post-write is ignored.
    const extendCallsBefore = callArkmeMock.mock.calls.filter(([op]) => op === 'source.message-extension.extend').length
    extQueue.retry(restoredTasks.get('ext-postwrite')!)
    expect(callArkmeMock.mock.calls.filter(([op]) => op === 'source.message-extension.extend').length).toBe(extendCallsBefore)
    extQueue.clear()

    // 2. RecordReeditBackgroundQueue survives QuotaExceededError in memory, reconciles uncertain -> failed when Host has no receipt,
    //    prevents switched-away runs from starting, and preserves 101 candidates without truncation.
    const reeditQuota = new RecordReeditBackgroundQueue(quotaStorage)
    const runSpy = vi.fn(() => deferred<never>().promise)
    const failedCb = vi.fn()
    reeditQuota.start({
      accountKey: 'test:1', sourceKey: 's1',
      view: { submissionId: 'q-1', itemUid: 'item-q', baseVersion: 1, title: 'T', textContent: 'quota body', attachments: [], state: 'pending', updatedAtMillis: 1 },
      run: runSpy,
      failed: failedCb,
    })
    reeditQuota.clearAccount('test:1')
    await Promise.resolve()
    expect(runSpy).not.toHaveBeenCalled()
    expect(reeditQuota.views('test:2', 's1')).toEqual([])
    expect(reeditQuota.views('test:1', 's1')[0]).toMatchObject({ itemUid: 'item-q', state: 'uncertain', textContent: 'quota body' })
    // Reconciling against Host with no matching receipt transitions uncertain -> failed so recovery() restores editor text.
    reeditQuota.observe('test:1', 's1', [], true)
    expect(reeditQuota.views('test:1', 's1')[0]).toMatchObject({ itemUid: 'item-q', state: 'failed', textContent: 'quota body' })
    expect(reeditQuota.recovery('test:1', 'item-q')).toMatchObject({ itemUid: 'item-q', textContent: 'quota body' })
    expect(failedCb).not.toHaveBeenCalled()
    reeditQuota.clear()

    const reedit101 = new RecordReeditBackgroundQueue(window.localStorage)
    for (let i = 0; i < 101; i += 1) {
      reedit101.start({
        accountKey: 'test:1', sourceKey: 's1',
        view: { submissionId: `sub-${i}`, itemUid: `item-${i}`, baseVersion: 1, title: `T${i}`, textContent: `Body ${i}`, attachments: [], state: 'pending', updatedAtMillis: i },
        run: () => deferred<never>().promise,
        failed: () => {},
      })
    }
    await Promise.resolve()
    reedit101.clearAccount('test:1')
    // Account B writes into the same storage; candidate #101 (item-100) for account A MUST NOT be truncated.
    reedit101.start({
      accountKey: 'test:2', sourceKey: 's2',
      view: { submissionId: 'sub-b', itemUid: 'item-b', baseVersion: 1, title: 'TB', textContent: 'Body B', attachments: [], state: 'pending', updatedAtMillis: 200 },
      run: () => deferred<never>().promise,
      failed: () => {},
    })
    await Promise.resolve()
    expect(reedit101.views('test:1', 's1')).toHaveLength(101)
    expect(reedit101.latest('test:1', 'item-100')).toMatchObject({ itemUid: 'item-100', textContent: 'Body 100' })
    const saved = JSON.parse(window.localStorage.getItem('arkme.record-reedit.pending.v1')!) as Array<{ accountKey: string; view: { itemUid: string } }>
    expect(saved.some(e => e.accountKey === 'test:1' && e.view.itemUid === 'item-100')).toBe(true)
    reedit101.clear()
  })

  it('clears history read error on subsequent silent poll success for both populated and empty sessions without clearing action errors', async () => {
    vi.useFakeTimers()
    try {
      for (const mode of ['populated', 'empty'] as const) {
        let callIndex = 0
        callArkmeMock.mockImplementation((op: string) => {
          if (op === 'remote.session.read') {
            callIndex += 1
            if (callIndex === 1) return Promise.reject(new Error('网络暂时不可用'))
            if (mode === 'populated') {
              return Promise.resolve({
                online: true, complete: true,
                nodes: [{ node_ref: 'n1', kind: 'assistant', presentation: { title: 'RECOVERED_NODE' }, anchor_seq: 1, ordinal: 0, time: 1 }],
              })
            }
            return Promise.resolve({ online: true, complete: true, nodes: [] })
          }
          return Promise.reject(new Error('发送失败'))
        })

        await act(async () => {
          root.render(<ArkmeWebRemoteSessionSurface runtimeRef={`rt_${mode}`} sessionRef={`s_${mode}`} accountScope="test:1" />)
          await Promise.resolve()
        })
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('网络暂时不可用')

        // Wait for the real 3.5s silent poll (canExecute is true via online directory target).
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_600)
          await Promise.resolve()
        })
        expect(callIndex).toBeGreaterThanOrEqual(2)
        expect(host.querySelector('[role="alert"]')).toBeNull()
        if (mode === 'populated') {
          expect(host.textContent).toContain('RECOVERED_NODE')
          // Trigger independent sendPrompt failure, then advance 3.5s silent poll and verify actionError persists.
          const textarea = host.querySelector('textarea')!
          await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
            setter.call(textarea, 'hello')
            textarea.dispatchEvent(new Event('input', { bubbles: true }))
          })
          const sendBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('发送'))
          if (sendBtn) {
            await act(async () => { sendBtn.click(); await Promise.resolve() })
            expect(host.querySelector('[role="alert"]')?.textContent).toContain('发送失败')
            await act(async () => { await vi.advanceTimersByTimeAsync(3_600); await Promise.resolve() })
            expect(host.querySelector('[role="alert"]')?.textContent).toContain('发送失败')
          }
        } else {
          expect(host.textContent).toContain('远程工作间已就绪')
        }
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
