// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: mocks.call,
  ArkmeClientError: class extends Error {
    constructor(readonly body: { code: string; message?: string }) {
      super(body.message ?? body.code)
    }
  },
}))

describe('Slice 1 B17 & B22b client regressions', () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    mocks.call.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.head.innerHTML = ''
    document.body.innerHTML = ''
    delete (window as { initGeetest4?: unknown }).initGeetest4
  })

  it('B17a: removes failed geetest script element so retry injects a new script and succeeds', async () => {
    const { verifyPhoneCaptcha } = await import('../src/client/geetest.js')
    const firstAttempt = verifyPhoneCaptcha('captcha-id-1', '13800138000')
    const firstScript = document.querySelector<HTMLScriptElement>('script[data-dsh-arkme-geetest]')
    expect(firstScript).not.toBeNull()
    firstScript!.dispatchEvent(new Event('error'))
    await expect(firstAttempt).rejects.toThrow('安全验证组件加载失败')
    expect(document.querySelector('script[data-dsh-arkme-geetest]')).toBeNull()

    const secondAttempt = verifyPhoneCaptcha('captcha-id-1', '13800138000')
    const secondScript = document.querySelector<HTMLScriptElement>('script[data-dsh-arkme-geetest]')
    expect(secondScript).not.toBeNull()
    expect(secondScript).not.toBe(firstScript)
    ;(window as { initGeetest4?: unknown }).initGeetest4 = (_opts: unknown, ready: (inst: unknown) => void) => {
      let onReadyCb: (() => void) | undefined
      let onSuccessCb: (() => void) | undefined
      ready({
        onReady: (cb: () => void) => { onReadyCb = cb },
        onSuccess: (cb: () => void) => { onSuccessCb = cb },
        onError: () => {},
        getValidate: () => ({ lot_number: 'lot', captcha_output: 'out', pass_token: 'pass', gen_time: '1' }),
        showCaptcha: () => { onSuccessCb?.() },
        destroy: () => {},
      })
      onReadyCb?.()
    }
    secondScript!.dispatchEvent(new Event('load'))
    await expect(secondAttempt).resolves.toEqual({
      lot_number: 'lot',
      captcha_output: 'out',
      pass_token: 'pass',
      gen_time: '1',
    })
  })

  it('B17b: rememberFileSendAdmission catches localStorage QuotaExceededError without blocking send', async () => {
    const { rememberFileSendAdmission, forgetFileSendAdmissions } = await import('../src/client/file-send-admission.js')
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    expect(() => rememberFileSendAdmission('prod:11', { recordUid: 'rec-1' }, {
      taskRef: 'task-quota-1',
      recordUid: 'rec-1',
      status: 'pending',
    } as never)).not.toThrow()
    expect(setItemSpy).toHaveBeenCalledOnce()
    forgetFileSendAdmissions('prod:11', new Set(['rec-1']))
  })

  it('B22b-pins: resets saving=false and rolls back optimistic items on team-account-changed', async () => {
    const { saveShortcutPins, readShortcutPinsState } = await import('../src/client/team-phase1/team-shortcut-pins-store.js')
    mocks.call.mockRejectedValueOnce(Object.assign(new Error('account changed'), { code: 'team-account-changed', status: 409 }))
    const ok = await saveShortcutPins('prod:77', [{
      id: 'p1',
      kind: 'external_chat',
      target: 'team:1',
      sort_order: 0,
      label: 'Test',
    } as never])
    expect(ok).toBe(false)
    const state = readShortcutPinsState('prod:77')
    expect(state.saving).toBe(false)
    expect(state.items).toEqual([])
  })

  it('B22b-dialog: does not tick the 1s duration interval while dialogOpen is false', async () => {
    vi.useFakeTimers()
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.import.list') {
        return {
          owner: { state: 'available' },
          items: [{
            kind: 'owner',
            taskKey: 'task-1',
            sessionRef: 'sess-1',
            ownership: 'self',
            fileName: 'a.wav',
            fileSize: 100,
            parsedSize: 100,
            createdAtMillis: 1_000,
            updatedAtMillis: 2_000,
            startAtMillis: 1_000,
            endAtMillis: 6_000,
            durationMillis: 5_000,
            progress: 0.5,
            status: 'processing',
            statusDetail: '',
            importProgress: {
              status: 'processing',
              totalDurationMillis: 1_000,
              serverNowMillis: 2_000,
              observedAtMillis: 2_000,
              rows: [{
                code: 'transcribe',
                status: 'processing',
                startedAtMillis: 1_000,
                endedAtMillis: 0,
                durationMillis: 1_000,
                provider: '',
                model: '',
                modelVersion: '',
                modelDurationMillis: 0,
                nextRelation: '',
                relationDurationMillis: 0,
              }],
            },
          }],
        }
      }
      if (op === 'recordings.import.history') return { items: [], hasMore: false }
      return {}
    })
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: async (_name: string, _opts: unknown, work: () => Promise<void>) => await work() },
    })

    const { ArkmeRecordingImportDialog } = await import('../src/client/recordings/ArkmeRecordingImportDialog.js')
    const host = document.createElement('div')
    document.body.append(host)
    const root: Root = createRoot(host)
    const handle = createRef<import('../src/client/recordings/ArkmeRecordingImportDialog.js').ArkmeRecordingImportDialogHandle>()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    try {
      await act(async () => {
        root.render(
          <ArkmeRecordingImportDialog
            ref={handle}
            importPath="/arkme-self/api/recording/import"
            defaultStartAtMillis={1_000}
            currentUserId={42}
            journal={{ list: async () => [], change: async () => {} }}
            onAccepted={() => {}}
          />,
        )
      })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      const dialog = host.querySelector('dialog')!
      dialog.showModal = () => { dialog.setAttribute('open', '') }
      dialog.close = () => { dialog.removeAttribute('open') }

      // Closed dialog must NOT start the 1s live-duration interval even when processing tasks exist.
      const beforeOpenCalls = setIntervalSpy.mock.calls.filter(([, ms]) => ms === 1_000).length
      expect(beforeOpenCalls).toBe(0)

      await act(async () => { handle.current!.open() })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      const afterOpenCalls = setIntervalSpy.mock.calls.filter(([, ms]) => ms === 1_000).length
      expect(afterOpenCalls).toBe(1)

      await act(async () => { handle.current!.close() })
      expect(clearIntervalSpy).toHaveBeenCalled()
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
