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
import { publishThoughtInvalidation } from '../src/client/thought-invalidations.js'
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

  it('ArkmeArkoThreadPane reconciles terminal history and refreshes workrooms before clearing activeRun, and drops stale post-switch reconciliations', async () => {
    vi.useFakeTimers()
    const terminalHistory = deferred<{
      items: Array<Record<string, unknown>>
      hasMore: boolean
      scanned: number
      consistency: 'live'
    }>()
    const terminalSignals: Array<AbortSignal | undefined> = []
    let msgCall = 0
    const refreshSpy = vi.spyOn(arkoWorkroomsStore, 'refresh').mockResolvedValue(undefined)

    vi.mocked(callArkme).mockImplementation(async (op, _params, signal) => {
      if (op === 'arko.messages') {
        msgCall += 1
        if (msgCall === 1) {
          return {
            items: [{
              sessionId: 88,
              messageId: 10,
              role: 'assistant',
              text: '',
              reasoning: '',
              status: 2,
              createdAtMillis: 1_000,
              runUid: 'run-term-1',
              runStatus: 'running',
              createdRecordUids: [],
            }],
            hasMore: false,
            scanned: 1,
            consistency: 'live',
          } as never
        }
        if (msgCall === 2) {
          terminalSignals.push(signal)
          return terminalHistory.promise as never
        }
        return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      }
      if (op === 'arko.run.status') {
        return {
          sessionId: 88,
          runUid: 'run-term-1',
          status: 'completed',
          sequence: 5,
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

    refreshSpy.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_400)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Terminal history fetch must NOT be aborted before it settles!
    expect(terminalSignals).toHaveLength(1)
    expect(terminalSignals[0]?.aborted).toBe(false)
    expect(refreshSpy).not.toHaveBeenCalled()

    await act(async () => {
      terminalHistory.resolve({
        items: [{
          sessionId: 88,
          messageId: 10,
          role: 'assistant',
          text: '最终对账回复',
          reasoning: '',
          status: 1,
          createdAtMillis: 1_000,
          runUid: 'run-term-1',
          runStatus: 'completed',
          createdRecordUids: [],
        }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(host.textContent).toContain('最终对账回复')
    expect(refreshSpy).toHaveBeenCalledWith('test:101', { silent: true })

    // Second scenario: account switch while waiting for terminal history must abort & drop stale data
    const lateTerminalHistory = deferred<{
      items: Array<Record<string, unknown>>
      hasMore: boolean
      scanned: number
      consistency: 'live'
    }>()
    let secondRunSignal: AbortSignal | undefined
    let secondPhaseCall = 0
    refreshSpy.mockClear()
    vi.mocked(callArkme).mockImplementation(async (op, _params, signal) => {
      if (op === 'arko.messages') {
        secondPhaseCall += 1
        if (secondPhaseCall === 1) {
          return {
            items: [{
              sessionId: 89,
              messageId: 20,
              role: 'assistant',
              text: '',
              reasoning: '',
              status: 2,
              createdAtMillis: 2_000,
              runUid: 'run-term-2',
              runStatus: 'running',
              createdRecordUids: [],
            }],
            hasMore: false,
            scanned: 1,
            consistency: 'live',
          } as never
        }
        if (secondPhaseCall === 2) {
          secondRunSignal = signal
          return lateTerminalHistory.promise as never
        }
        return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      }
      if (op === 'arko.run.status') {
        return {
          sessionId: 89,
          runUid: 'run-term-2',
          status: 'completed',
          sequence: 6,
          surfaceAssistantMsgId: 20,
          retryable: false,
          imageInputSupported: false,
        } as never
      }
      return { items: [], hasMore: false } as never
    })

    await act(async () => {
      root.render(<ArkmeArkoThreadPane sessionId={89} title="分支切换测试" />)
      await Promise.resolve()
      await Promise.resolve()
    })
    refreshSpy.mockClear()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_400)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(secondRunSignal?.aborted).toBe(false)

    await act(async () => {
      arkmeAuthStore.setAuth(authSnapshot(202))
      await Promise.resolve()
    })
    expect(secondRunSignal?.aborted).toBe(true)

    refreshSpy.mockClear()
    await act(async () => {
      lateTerminalHistory.resolve({
        items: [{
          sessionId: 89,
          messageId: 20,
          role: 'assistant',
          text: 'LEAKED_TERMINAL_REPLY',
          reasoning: '',
          status: 1,
          createdAtMillis: 2_000,
          runUid: 'run-term-2',
          runStatus: 'completed',
          createdRecordUids: [],
        }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.textContent).not.toContain('LEAKED_TERMINAL_REPLY')
    expect(refreshSpy).not.toHaveBeenCalledWith('test:101', { silent: true })
  })

  it('ArkmeArkoSurface shares one callback-ref ResizeObserver across home modal mount, empty-to-first-message mount, and subsequent appends', async () => {
    vi.useFakeTimers()
    const observed = new Set<Element>()
    const observersByElement = new Map<Element, Set<MockRo>>()
    const callbacks: Array<() => void> = []
    class MockRo {
      disconnects = 0
      unobserves = 0
      private readonly cb: () => void
      constructor(cb: () => void) {
        this.cb = cb
        callbacks.push(cb)
      }
      observe(el: Element) {
        observed.add(el)
        let set = observersByElement.get(el)
        if (!set) { set = new Set(); observersByElement.set(el, set) }
        set.add(this)
      }
      unobserve(el: Element) {
        this.unobserves += 1
        observed.delete(el)
        observersByElement.get(el)?.delete(this)
      }
      disconnect() {
        this.disconnects += 1
        for (const [el, set] of observersByElement.entries()) {
          set.delete(this)
          if (set.size === 0) observed.delete(el)
        }
      }
    }
    vi.stubGlobal('ResizeObserver', MockRo)

    const fireResize = async () => {
      await act(async () => {
        for (const cb of callbacks) cb()
      })
    }

    let messageItems: Array<Record<string, unknown>> = []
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
        return {
          items: messageItems,
          hasMore: false,
          scanned: messageItems.length,
          consistency: 'live',
        } as never
      }
      if (op === 'arko.lifecycle.query') return { revision: 1, items: [] } as never
      if (op === 'arko.conversations.list') return { items: [], hasMore: false, nextOffset: 0, summary: { runningCount: 0, waitingUserCount: 0, unreadCompletedCount: 0, unreadFailedCount: 0 } } as never
      return { items: [], hasMore: false } as never
    })

    // 1. Full conversation starts EMPTY (records <ul> not yet mounted)
    await act(async () => {
      root.render(<ArkmeArkoSurface />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    const fullBody = host.querySelector<HTMLDivElement>('[data-arko-message-viewport]')!
    expect(fullBody).not.toBeNull()
    expect(observed.has(fullBody)).toBe(true)
    expect(host.querySelector('ul[data-arkme-message-selection-scope]')).toBeNull()
    const bodyObservers = new Set(observersByElement.get(fullBody))
    expect(bodyObservers.size).toBeGreaterThanOrEqual(1)

    // Append FIRST message after loading=false -> records <ul> mounts and must share the SAME observer as fullBody
    messageItems = [{
      sessionId: 88, messageId: 1, role: 'assistant', text: 'first-msg', reasoning: '',
      status: 1, sourceType: 1, type: 1, createdAtMillis: 1_000, orderAtMillis: 1_000, createdRecordUids: [],
    }]
    await act(async () => {
      publishThoughtInvalidation({ accountScope: 'test:101' })
      await vi.advanceTimersByTimeAsync(220)
      await Promise.resolve()
      await Promise.resolve()
    })

    const firstList = host.querySelector<HTMLUListElement>('ul[data-arkme-message-selection-scope]')!
    expect(firstList).not.toBeNull()
    expect(observed.has(firstList)).toBe(true)
    const listObservers = observersByElement.get(firstList) ?? new Set<MockRo>()
    const sharedObserver = [...listObservers].find(obs => bodyObservers.has(obs))!
    expect(sharedObserver).toBeDefined()
    const baselineDisconnects = sharedObserver.disconnects
    const baselineUnobserves = sharedObserver.unobserves

    let currentScrollHeight = 900
    Object.defineProperty(fullBody, 'scrollHeight', { get: () => currentScrollHeight, configurable: true })
    Object.defineProperty(fullBody, 'clientHeight', { get: () => 300, configurable: true })
    fullBody.scrollTop = 0
    await fireResize()
    expect(fullBody.scrollTop).toBe(900)

    // Append MORE messages -> ArkmeArkoSurface's shared callback-ref ResizeObserver is NEVER torn down or rebuilt
    messageItems = [
      ...messageItems,
      {
        sessionId: 88, messageId: 2, role: 'user', text: 'second-msg', reasoning: '',
        status: 1, sourceType: 1, type: 1, createdAtMillis: 2_000, orderAtMillis: 2_000, createdRecordUids: [],
      },
      {
        sessionId: 88, messageId: 3, role: 'assistant', text: 'third-msg', reasoning: '',
        status: 1, sourceType: 1, type: 1, createdAtMillis: 3_000, orderAtMillis: 3_000, createdRecordUids: [],
      },
    ]
    await act(async () => {
      publishThoughtInvalidation({ accountScope: 'test:101' })
      await vi.advanceTimersByTimeAsync(220)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(sharedObserver.disconnects).toBe(baselineDisconnects)
    expect(sharedObserver.unobserves).toBe(baselineUnobserves)
    expect(observersByElement.get(fullBody)?.has(sharedObserver)).toBe(true)
    expect(observersByElement.get(firstList)?.has(sharedObserver)).toBe(true)
    currentScrollHeight = 1400
    await fireResize()
    expect(fullBody.scrollTop).toBe(1400)

    // 2. Home mode: modal viewport mounts AFTER loading=false -> callback ref binds & auto-follows
    await act(async () => {
      root.unmount()
    })
    observed.clear()
    observersByElement.clear()
    callbacks.length = 0
    arkoTimelineMemory.clear()
    root = createRoot(host)
    messageItems = [{
      sessionId: 88, messageId: 10, role: 'assistant', text: '', reasoning: '',
      status: 2, sourceType: 1, type: 1, createdAtMillis: 4_000, orderAtMillis: 4_000,
      runUid: 'run-home-resize', runStatus: 'running', createdRecordUids: [],
    }]

    await act(async () => {
      root.render(<ArkmeArkoSurface homeMode />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(host.querySelector('[data-arko-message-viewport]')).toBeNull()
    const reopenBtn = host.querySelector<HTMLButtonElement>('button[data-arkme-home-task-strip-reopen="true"]')!
    expect(reopenBtn).not.toBeNull()

    await act(async () => {
      reopenBtn.click()
      await Promise.resolve()
    })

    const modalBody = host.querySelector<HTMLDivElement>('[data-arko-message-viewport]')!
    const modalList = host.querySelector<HTMLUListElement>('ul[data-arkme-message-selection-scope]')!
    expect(modalBody).not.toBeNull()
    expect(modalList).not.toBeNull()
    expect(observed.has(modalBody)).toBe(true)
    expect(observed.has(modalList)).toBe(true)
    const modalBodyObservers = observersByElement.get(modalBody) ?? new Set()
    const modalListObservers = observersByElement.get(modalList) ?? new Set()
    expect([...modalListObservers].some(obs => modalBodyObservers.has(obs))).toBe(true)

    let modalScrollHeight = 1200
    Object.defineProperty(modalBody, 'scrollHeight', { get: () => modalScrollHeight, configurable: true })
    Object.defineProperty(modalBody, 'clientHeight', { get: () => 400, configurable: true })
    modalBody.scrollTop = 0
    await fireResize()
    expect(modalBody.scrollTop).toBe(1200)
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
