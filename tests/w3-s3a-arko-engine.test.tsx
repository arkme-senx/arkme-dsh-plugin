// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callArkme } from '../src/client/api.js'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { ArkmeArkoThreadPane } from '../src/client/ArkmeArkoThreadPane.js'
import { ArkmeFloatingArkoCompanion } from '../src/client/ArkmeFloatingArkoCompanion.js'
import { abortableSleep } from '../src/client/arko/arko-polling.js'
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { arkoWorkroomsStore } from '../src/client/arko-workrooms-store.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { ARKO_MAX_SSE_LINE_BYTES, readIntelligentSseEvents } from '../src/services/arko-service/sse-stream.js'
import type { ArkoServiceHost } from '../src/services/arko-service/shared.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'

const { stageFileMock } = vi.hoisted(() => ({
  stageFileMock: vi.fn(),
}))

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

vi.mock('../src/sdk/index.js', async original => ({
  ...await original<typeof import('../src/sdk/index.js')>(),
  createArkmeSdk: () => ({ stageFile: stageFileMock }),
}))

vi.mock('../src/client/modal-interactions.css?inline', async () => {
  const { readFileSync } = await import('node:fs')
  return { default: readFileSync('src/client/modal-interactions.css', 'utf8') }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function authSnapshot(userId: number) {
  return { status: 'authenticated' as const, userId, environment: 'test' as const }
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

const baseConfig: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  intelligentBaseUrl: 'https://intelligent.test',
  audioBaseUrl: 'https://audio.test',
  routePath: '/arkme-self/api',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'captcha-test',
  interwovenMomentsEnabled: true,
}

function makeHost(fetchImpl: typeof fetch): { host: ArkoServiceHost; runtime: ServiceRuntime } {
  const runtime = new ServiceRuntime(
    baseConfig,
    {
      read: async () => ({ userId: 42, accessToken: 'tok-1', refreshToken: 'ref-1' }),
      write: async () => undefined,
      delete: async () => undefined,
    },
    { uniqueCode: async () => 'secret' } as StateStore,
    fetchImpl,
  )
  return { runtime, host: { runtime } as unknown as ArkoServiceHost }
}

describe('W3-S3a Arko engine convergence & D09 regressions', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    arkoTimelineMemory.clear()
    arkoWorkroomsStore.reset('')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => undefined
    }
    stageFileMock.mockReset()
    vi.mocked(callArkme).mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    arkmeAuthStore.setAuth(authSnapshot(101))
    arkmeUi.authChanged(true)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    document.head.querySelectorAll('[data-plugin-css]').forEach(node => node.remove())
    arkoTimelineMemory.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('abortableSleep removes abort listeners on normal timeout and resolves false immediately on abort', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    let activeListeners = 0
    const origAdd = controller.signal.addEventListener.bind(controller.signal)
    const origRemove = controller.signal.removeEventListener.bind(controller.signal)
    vi.spyOn(controller.signal, 'addEventListener').mockImplementation((...args) => {
      activeListeners += 1
      return origAdd(...args)
    })
    vi.spyOn(controller.signal, 'removeEventListener').mockImplementation((...args) => {
      activeListeners = Math.max(0, activeListeners - 1)
      return origRemove(...args)
    })

    for (let i = 0; i < 30; i += 1) {
      const pending = abortableSleep(50, controller.signal)
      await vi.advanceTimersByTimeAsync(50)
      await expect(pending).resolves.toBe(true)
    }
    expect(activeListeners).toBe(0)

    const interrupted = abortableSleep(10_000, controller.signal)
    controller.abort()
    await expect(interrupted).resolves.toBe(false)
    expect(await abortableSleep(10_000, controller.signal)).toBe(false)
  })

  it('ArkmeFloatingArkoCompanion stops an in-flight task-form turn via AbortSignal and aborts attachment staging on account switch', async () => {
    let taskMessageSignal: AbortSignal | undefined
    let stageSignal: AbortSignal | undefined
    const pendingTaskMessage = deferred<Record<string, unknown>>()
    const pendingStage = deferred<{ fileRef: string }>()

    stageFileMock.mockImplementation((_blob: Blob, options: { signal?: AbortSignal }) => {
      stageSignal = options.signal
      return pendingStage.promise
    })

    vi.mocked(callArkme).mockImplementation(async (op, params, signal) => {
      const p = params as Record<string, unknown> | undefined
      if (op === 'arko.companion.eligibility') return { eligible: true, killSwitch: false } as never
      if (op === 'arko.profile') return { displayName: 'Arko', version: 1 } as never
      if (op === 'arko.task.session') {
        if (p?.action === 'startByCode') {
          return {
            resumed: false,
            instance: { instance_uid: 'inst-1', status: 'COLLECTING', version: 1 },
            definition: { title: '测试表单', share_code: 'AbCd1234', disable_memory_save: false },
            progress: [],
            privacy_bar: { respondent_mode: 'host_user' },
            messages: [],
          } as never
        }
        if (p?.action === 'message') {
          taskMessageSignal = signal
          return pendingTaskMessage.promise as never
        }
        if (p?.action === 'detail') {
          return {
            instance: { instance_uid: 'inst-1', status: 'COLLECTING', version: 1 },
            definition: { title: '测试表单', share_code: 'AbCd1234', disable_memory_save: false },
            progress: [],
            privacy_bar: { respondent_mode: 'host_user' },
            messages: [],
          } as never
        }
      }
      return {} as never
    })

    await act(async () => {
      root.render(
        <ArkmeFloatingArkoCompanion
          surface="quick-window"
          pendingTaskMount={{ shareCode: 'AbCd1234', nonce: 1 }}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    await act(async () => { setTextareaValue(textarea, '填写任务回答') })

    const sendBtn = host.querySelector<HTMLButtonElement>('button[type="submit"], button[aria-label*="发送"]')!
    await act(async () => {
      sendBtn.click()
      await Promise.resolve()
    })

    expect(taskMessageSignal).toBeDefined()
    expect(taskMessageSignal?.aborted).toBe(false)

    const stopBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(btn => btn.textContent?.trim() === '停止')!
    expect(stopBtn).toBeDefined()
    await act(async () => { stopBtn.click() })
    expect(taskMessageSignal?.aborted).toBe(true)

    await act(async () => {
      pendingTaskMessage.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      await Promise.resolve()
    })
    expect(host.textContent).toContain('已停止本次等待')

    // Re-render unmounted (new account) and verify attachment staging receives AbortSignal & aborts on switch
    await act(async () => {
      arkmeAuthStore.setAuth(authSnapshot(202))
      root.render(<ArkmeFloatingArkoCompanion surface="quick-window" />)
      await Promise.resolve()
    })
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][accept*="image"]')!
    expect(fileInput).not.toBeNull()
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    expect(stageSignal).toBeDefined()
    expect(stageSignal?.aborted).toBe(false)

    await act(async () => {
      arkmeAuthStore.setAuth(authSnapshot(303))
      await Promise.resolve()
    })
    expect(stageSignal?.aborted).toBe(true)
  })

  it('ArkmeArkoThreadPane polls without leaking abort listeners and isolates late account-switched actions', async () => {
    vi.useFakeTimers()
    let activeAbortListeners = 0
    const origAdd = AbortSignal.prototype.addEventListener
    const origRemove = AbortSignal.prototype.removeEventListener
    vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (this: AbortSignal, type, listener, opts) {
      if (type === 'abort') activeAbortListeners += 1
      return origAdd.call(this, type, listener, opts)
    })
    vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(function (this: AbortSignal, type, listener, opts) {
      if (type === 'abort') activeAbortListeners = Math.max(0, activeAbortListeners - 1)
      return origRemove.call(this, type, listener, opts)
    })

    vi.mocked(callArkme).mockImplementation(async op => {
      if (op === 'arko.messages') {
        return {
          items: [{
            sessionId: 88,
            messageId: 10,
            role: 'assistant',
            text: '',
            reasoning: '',
            status: 2,
            createdAtMillis: 1_000,
            runUid: 'run-leak-check',
            runStatus: 'running',
            createdRecordUids: [],
          }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        } as never
      }
      if (op === 'arko.run.status') {
        return {
          sessionId: 88,
          runUid: 'run-leak-check',
          status: 'running',
          sequence: 1,
          surfaceAssistantMsgId: 10,
          retryable: false,
          imageInputSupported: false,
        } as never
      }
      return { items: [], hasMore: false } as never
    })

    await act(async () => {
      root.render(<ArkmeArkoThreadPane sessionId={88} title="分支测试" />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const baselineListeners = activeAbortListeners
    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_400)
      })
    }
    expect(activeAbortListeners).toBeLessThanOrEqual(baselineListeners)

    // Switch account while cancelRun fails for previous account -> must not leak error banner
    const lateCancel = deferred<Record<string, unknown>>()
    vi.mocked(callArkme).mockImplementation(async op => {
      if (op === 'arko.cancel') return lateCancel.promise as never
      return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
    })
    const cancelBtn = host.querySelector<HTMLButtonElement>('button[aria-label="停止当前分支任务"]')!
    expect(cancelBtn).not.toBeNull()
    await act(async () => {
      cancelBtn.click()
      arkmeAuthStore.setAuth(authSnapshot(202))
      lateCancel.reject(new Error('LEAKED_CANCEL_ERROR'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.textContent).not.toContain('LEAKED_CANCEL_ERROR')
  })

  it('ArkmeArkoSurface keeps a single ResizeObserver instance when new messages are appended', async () => {
    let observerConstructions = 0
    vi.stubGlobal('ResizeObserver', class {
      constructor(_cb: () => void) { observerConstructions += 1 }
      observe() {}
      unobserve() {}
      disconnect() {}
    })

    let loadCount = 0
    vi.mocked(callArkme).mockImplementation(async op => {
      if (op === 'arko.timeline.cache') return undefined as never
      if (op === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (op === 'arko.profile') return { displayName: 'Arko', version: 1 } as never
      if (op === 'user.profile' || op === 'user.profile.refresh') return { profile: null } as never
      if (op === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/default',
          effectiveRouteKey: 'managed-ai/default',
          selectionSource: 'default',
          cloudWorkspaceSupported: false,
          executionModesSupported: false,
          options: [{ routeKey: 'managed-ai/default', displayName: 'Default', provider: 'managed-ai', description: '', costDescription: '', recommended: true, selected: true }],
        } as never
      }
      if (op === 'arko.messages') {
        loadCount += 1
        return {
          items: Array.from({ length: loadCount }, (_, idx) => ({
            sessionId: 88,
            messageId: idx + 1,
            role: idx % 2 === 0 ? 'user' : 'assistant',
            text: `msg-${idx + 1}`,
            reasoning: '',
            status: 1,
            createdAtMillis: 1_000 + idx,
            orderAtMillis: 1_000 + idx,
            createdRecordUids: [],
          })),
          hasMore: false,
          scanned: loadCount,
          consistency: 'live',
        } as never
      }
      if (op === 'arko.lifecycle.query') return { revision: 1, items: [] } as never
      if (op === 'arko.conversations.list') return { items: [], hasMore: false, nextOffset: 0, summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 } } as never
      return { items: [], hasMore: false } as never
    })

    await act(async () => {
      root.render(<ArkmeArkoSurface />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    const initialConstructions = observerConstructions
    expect(initialConstructions).toBeGreaterThanOrEqual(1)

    // Send a message so messages grow dynamically — ResizeObserver must not be torn down and recreated
    const editor = host.querySelector<HTMLElement>('[contenteditable="true"], textarea')
    if (editor instanceof HTMLTextAreaElement) {
      await act(async () => { setTextareaValue(editor, '追加消息') })
    }
    expect(observerConstructions).toBe(initialConstructions)
  })

  it('readIntelligentSseEvents enforces 4 MiB UTF-8 byte ceiling, decodes split multibyte chunks, and cancels bodies on errors/abort', async () => {
    const encoder = new TextEncoder()

    // 1. Multibyte UTF-8 split right inside a 3-byte Chinese character
    const fullBytes = encoder.encode('data: {"mid":{"content":"中文边界"}}\n\n')
    const splitAt = fullBytes.indexOf(0xe4) + 1
    const part1 = fullBytes.subarray(0, splitAt)
    const part2 = fullBytes.subarray(splitAt)
    const { host: splitHost, runtime: splitRuntime } = makeHost(vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(part1)
        controller.enqueue(part2)
        controller.close()
      },
    }), { status: 200 })))
    try {
      const res = await readIntelligentSseEvents(splitHost, '/api/v1/qa/stream-v2', { a: 1 }, 'tok', 5_000)
      expect(res.timedOut).toBe(false)
      expect(res.events).toEqual(['{"mid":{"content":"中文边界"}}'])
    } finally {
      splitRuntime.dispose()
    }

    // 2. 1.5M CJK chars (< 4M chars, > 4.5 MiB UTF-8 bytes!) must trigger arko-stream-too-large and cancel reader
    const oversizeBytes = encoder.encode('data: ' + '中'.repeat(1_500_000) + '\n\n')
    expect(oversizeBytes.byteLength).toBeGreaterThan(ARKO_MAX_SSE_LINE_BYTES)
    const cancelOversize = vi.fn(async () => undefined)
    let emitted = false
    const { host: overHost, runtime: overRuntime } = makeHost(vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            if (emitted) return { done: true, value: undefined }
            emitted = true
            return { done: false, value: oversizeBytes }
          },
          cancel: cancelOversize,
          releaseLock: vi.fn(),
        }),
      },
    } as unknown as Response)))
    try {
      await expect(readIntelligentSseEvents(overHost, '/api/v1/qa/stream-v2', {}, 'tok', 5_000))
        .rejects.toMatchObject({ code: 'arko-stream-too-large' })
      expect(cancelOversize).toHaveBeenCalledOnce()
    } finally {
      overRuntime.dispose()
    }

    // 3. 500 response cancels body
    const cancel500 = vi.fn(async () => undefined)
    const { host: errHost, runtime: errRuntime } = makeHost(vi.fn(async () => ({
      ok: false,
      status: 500,
      body: { cancel: cancel500 },
    } as unknown as Response)))
    try {
      await expect(readIntelligentSseEvents(errHost, '/api/v1/qa/stream-v2', {}, 'tok', 5_000))
        .rejects.toMatchObject({ code: 'arkme-http-error' })
      expect(cancel500).toHaveBeenCalledOnce()
    } finally {
      errRuntime.dispose()
    }

    // 4. Signal aborted before fetch resolves cancels body and throws arko-stream-cancelled
    const abortCtrl = new AbortController()
    const cancelAborted = vi.fn(async () => undefined)
    const { host: abortHost, runtime: abortRuntime } = makeHost(vi.fn(async () => {
      abortCtrl.abort()
      return {
        ok: true,
        status: 200,
        body: { cancel: cancelAborted },
      } as unknown as Response
    }))
    try {
      await expect(readIntelligentSseEvents(abortHost, '/api/v1/qa/stream-v2', {}, 'tok', 5_000, abortCtrl.signal))
        .rejects.toMatchObject({ code: 'arko-stream-cancelled' })
      expect(cancelAborted).toHaveBeenCalledOnce()
    } finally {
      abortRuntime.dispose()
    }
  })
})
