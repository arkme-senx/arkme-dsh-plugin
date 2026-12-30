// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { publishMiniAppHostEvent } from '../../src/client/miniapp-window.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

vi.mock('../../src/client/i18n.js', () => ({
  tr: (text: string, vars?: Record<string, string>) => {
    if (!vars) return text
    return Object.entries(vars).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, v), text)
  },
}))

vi.mock('../../src/client/ArkmeCloseButton.js', () => ({
  ArkmeCloseButton: ({ onClick, ...props }: { onClick?: () => void; [key: string]: unknown }) => (
    <button type="button" onClick={onClick} aria-label={String(props['aria-label'] ?? 'close')}>×</button>
  ),
}))

function makeSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
  return {
    sessionId: 'sess-a',
    extensionId: 'mp-0123456789abcdef0123456789abcdef',
    name: '记账助手',
    version: '1.0.0',
    sourceKind: 'published',
    previewUrl: 'http://127.0.0.1:45678/miniapp/sess-a/index.html',
    grantsConfirmed: true,
    permissions: [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存私有数据' },
    ],
    grantedPermissions: [
      { scope: 'storage:private', range: 'created_by_app' },
    ],
    ...overrides,
  }
}

function attachMockIframeWindow(iframe: HTMLIFrameElement) {
  const posted: Array<{ data: Record<string, unknown>; targetOrigin: string }> = []
  const fakeWindow = {
    postMessage: (data: Record<string, unknown>, targetOrigin: string) => {
      posted.push({ data, targetOrigin })
    },
  }
  Object.defineProperty(iframe, 'contentWindow', {
    configurable: true,
    get: () => fakeWindow,
  })
  return { fakeWindow, posted }
}

function dispatchFromIframe(fakeWindow: unknown, payload: Record<string, unknown>) {
  window.dispatchEvent(new MessageEvent('message', {
    source: fakeWindow as MessageEventSource,
    data: payload,
  }))
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ArkmeMiniAppPlayerModal collection sync & lifecycle guarantees', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mocks.callArkme.mockReset()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('F1: single-collection query/sync during wait-changes backoff does not advance global notification cursor or skip other collections', async () => {
    vi.useFakeTimers()
    const waitCursors: number[] = []
    let waitCall = 0
    let resolveThirdWait: ((val: unknown) => void) | undefined

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.wait-changes') {
        waitCall += 1
        waitCursors.push(Number(params.lastKnownSeq))
        if (waitCall === 1) {
          return Promise.reject(new Error('transient network error'))
        }
        if (waitCall === 2) {
          return Promise.resolve({ changed: true, latest_seq: 50, collections: ['B'], active: true })
        }
        return new Promise((resolve) => { resolveThirdWait = resolve })
      }
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return Promise.resolve({
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          })
        }
        if (env.method === 'mp.collection.query') {
          return Promise.resolve({
            reply: {
              v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: 'mp.collection.query',
              result: { ok: true, data: { latest_seq: 50, items: [] }, error: null, meta: {} },
            },
          })
        }
      }
      return Promise.resolve({})
    })

    const session = makeSession()
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    const iframe = document.querySelector('iframe')!
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    // Complete ready handshake
    await act(async () => {
      dispatchFromIframe(fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
      })
    })
    await flushMicrotasks()

    // First wait failed (cursor 0) and is now in 1s retry backoff.
    expect(waitCursors).toEqual([0])

    // During backoff, MiniApp queries collection A and receives global latest_seq=50.
    await act(async () => {
      dispatchFromIframe(fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'q1', source: 'web', target: 'host', method: 'mp.collection.query', params: { collection: 'A' } },
      })
    })
    await flushMicrotasks()

    // Advance timer past 1s backoff -> second wait MUST still use cursor 0 (NOT 50) so B's change is delivered!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_050)
    })
    await flushMicrotasks()

    expect(waitCursors.slice(0, 2)).toEqual([0, 0])
    expect(waitCursors[2]).toBe(50)

    const dataChangedEvents = posted
      .map((p) => p.data.reply as Record<string, unknown>)
      .filter((r) => r?.type === 'event' && r?.event === 'data.changed')
    expect(dataChangedEvents).toHaveLength(1)
    expect((dataChangedEvents[0].payload as Record<string, unknown>).collections).toEqual(['B'])
    expect((dataChangedEvents[0].payload as Record<string, unknown>).latest_seq).toBe(50)

    resolveThirdWait?.({ changed: false, latest_seq: 50, active: false })
  })

  it('F2: switching session aborts in-flight bridge call and discards late replies without polluting new session cursor or diagnostics', async () => {
    let resolveLateA: ((val: unknown) => void) | undefined
    let capturedSignalA: AbortSignal | undefined
    const waitCursorsBySession: Record<string, number[]> = {}
    let waitBCount = 0

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'miniapps.desktop.wait-changes') {
        const sid = String(params.sessionId)
        waitCursorsBySession[sid] = waitCursorsBySession[sid] ?? []
        waitCursorsBySession[sid].push(Number(params.lastKnownSeq))
        if (sid === 'sess-b') {
          waitBCount += 1
          if (waitBCount === 1) {
            return Promise.resolve({ changed: true, latest_seq: 4, collections: ['tasks'], active: true })
          }
          return new Promise(() => {})
        }
        return new Promise(() => {})
      }
      if (op === 'miniapps.desktop.bridge') {
        const sid = String(params.sessionId)
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return Promise.resolve({
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          })
        }
        if (sid === 'sess-a') {
          capturedSignalA = signal
          return new Promise((resolve) => { resolveLateA = resolve })
        }
      }
      return Promise.resolve({})
    })

    const sessionA = makeSession({ sessionId: 'sess-a', extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: '应用A' })
    const sessionB = makeSession({ sessionId: 'sess-b', extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', name: '应用B' })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={sessionA} onClose={() => {}} />)
    })
    const iframeA = document.querySelector('iframe')!
    const { fakeWindow: winA } = attachMockIframeWindow(iframeA)

    // Start an in-flight bridge call on session A
    await act(async () => {
      dispatchFromIframe(winA, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: 'sess-a',
        envelope: { v: 1, type: 'request', id: 'req-a', source: 'web', target: 'host', method: 'mp.collection.query', params: { collection: 'x' } },
      })
    })
    expect(capturedSignalA).toBeDefined()
    expect(capturedSignalA?.aborted).toBe(false)

    // Switch modal to session B
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={sessionB} onClose={() => {}} />)
    })
    expect(capturedSignalA?.aborted).toBe(true)

    const iframeB = document.querySelector('iframe')!
    const { fakeWindow: winB, posted: postedB } = attachMockIframeWindow(iframeB)

    // Late resolution from session A arrives after switch -> must be completely ignored!
    await act(async () => {
      resolveLateA?.({
        reply: {
          v: 1, type: 'response', id: 'req-a', source: 'host', target: 'web', method: 'mp.collection.query',
          result: { ok: true, data: { latest_seq: 900, items: [] }, error: null, meta: {} },
        },
      })
    })
    await flushMicrotasks()

    // Ready on session B -> flushes session B's seq=4 event (NEVER 900!)
    await act(async () => {
      dispatchFromIframe(winB, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: 'sess-b',
        envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
      })
    })
    await flushMicrotasks()

    expect(waitCursorsBySession['sess-b']).toEqual([0, 4])
    const dataChangedB = postedB
      .map((p) => p.data.reply as Record<string, unknown>)
      .filter((r) => r?.type === 'event' && r?.event === 'data.changed')
    expect(dataChangedB).toHaveLength(1)
    expect((dataChangedB[0].payload as Record<string, unknown>).latest_seq).toBe(4)
    expect(postedB.some((p) => (p.data.reply as Record<string, unknown>)?.id === 'req-a')).toBe(false)
  })

  it('F3: buffers collection notifications arriving before iframe ready and during refresh, then flushes upon ready', async () => {
    let waitCall = 0
    let resolveWait2: ((val: unknown) => void) | undefined

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.wait-changes') {
        waitCall += 1
        if (waitCall === 1) {
          // Arrives BEFORE initial iframe ready!
          return Promise.resolve({ changed: true, latest_seq: 10, collections: ['expenses'], active: true })
        }
        if (waitCall === 2) {
          return new Promise((resolve) => { resolveWait2 = resolve })
        }
        return new Promise(() => {})
      }
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return Promise.resolve({
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          })
        }
      }
      return Promise.resolve({})
    })

    const session = makeSession({ sessionId: 'sess-ready' })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    const iframe1 = document.querySelector('iframe')!
    const { fakeWindow: win1, posted: posted1 } = attachMockIframeWindow(iframe1)
    await flushMicrotasks()

    // Wait #1 returned seq=10 before ready -> MUST NOT post prematurely!
    expect(posted1.filter((p) => (p.data.reply as Record<string, unknown>)?.event === 'data.changed')).toHaveLength(0)

    // Iframe completes ready handshake -> buffered seq=10 notification flushes immediately!
    await act(async () => {
      dispatchFromIframe(win1, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
      })
    })
    await flushMicrotasks()

    const flushed1 = posted1
      .map((p) => p.data.reply as Record<string, unknown>)
      .filter((r) => r?.type === 'event' && r?.event === 'data.changed')
    expect(flushed1).toHaveLength(1)
    expect((flushed1[0].payload as Record<string, unknown>).collections).toEqual(['expenses'])
    expect((flushed1[0].payload as Record<string, unknown>).latest_seq).toBe(10)

    // Click Refresh -> iframe remounts & readiness resets to false
    const refreshBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === '刷新')!
    await act(async () => {
      refreshBtn.click()
    })
    const iframe2 = document.querySelector('iframe')!
    const { fakeWindow: win2, posted: posted2 } = attachMockIframeWindow(iframe2)

    // Change seq=12 arrives DURING refresh before iframe2 sends ready -> must be buffered!
    await act(async () => {
      resolveWait2?.({ changed: true, latest_seq: 12, collections: ['notes'], active: true })
    })
    await flushMicrotasks()
    expect(posted2.filter((p) => (p.data.reply as Record<string, unknown>)?.event === 'data.changed')).toHaveLength(0)

    // iframe2 sends ready -> buffered seq=12 flushes cleanly!
    await act(async () => {
      dispatchFromIframe(win2, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
      })
    })
    await flushMicrotasks()

    const flushed2 = posted2
      .map((p) => p.data.reply as Record<string, unknown>)
      .filter((r) => r?.type === 'event' && r?.event === 'data.changed')
    expect(flushed2).toHaveLength(1)
    expect((flushed2[0].payload as Record<string, unknown>).collections).toEqual(['notes'])
    expect((flushed2[0].payload as Record<string, unknown>).latest_seq).toBe(12)
  })

  it('R2-F1: clicking Refresh while a high-risk confirmation is executing resets confirmBusy so post-refresh confirmations stay interactive', async () => {
    let confirmCall = 0
    let resolveConfirm1: ((val: unknown) => void) | undefined

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.wait-changes') {
        return new Promise(() => {})
      }
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return Promise.resolve({
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          })
        }
        if (params.confirmationToken) {
          confirmCall += 1
          if (confirmCall === 1) {
            return new Promise((resolve) => { resolveConfirm1 = resolve })
          }
          return Promise.resolve({
            reply: {
              v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method,
              result: { ok: true, data: { deleted: 1 }, error: null, meta: {} },
            },
          })
        }
        return Promise.resolve({
          requiresConfirmation: true,
          confirmation: {
            token: `tok-${Date.now()}`,
            title: '确认删除',
            summary: '即将删除 1 条安排',
            isDestructive: true,
          },
        })
      }
      return Promise.resolve({})
    })

    const session = makeSession({ sessionId: 'sess-confirm-refresh' })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })
    const iframe1 = document.querySelector('iframe')!
    const { fakeWindow: win1 } = attachMockIframeWindow(iframe1)

    // 1. Trigger high-risk delete -> confirmation modal appears
    await act(async () => {
      dispatchFromIframe(win1, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'del-1', source: 'web', target: 'host', method: 'mp.data.arrangement.delete', params: {} },
      })
    })
    await flushMicrotasks()

    const approveBtn1 = [...document.querySelectorAll('button')].find((b) => b.textContent === '确认执行')!
    expect(approveBtn1).toBeDefined()

    // 2. Click "确认执行" (enters confirmBusy=true, hangs in flight), then immediately click "刷新"
    await act(async () => {
      approveBtn1.click()
    })
    const refreshBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === '刷新')!
    await act(async () => {
      refreshBtn.click()
    })
    await flushMicrotasks()
    resolveConfirm1?.({})
    await flushMicrotasks()

    // 3. After refresh, a new high-risk confirmation MUST be interactive (buttons NOT disabled / stuck in "执行中…")
    const iframe2 = document.querySelector('iframe')!
    const { fakeWindow: win2 } = attachMockIframeWindow(iframe2)
    await act(async () => {
      dispatchFromIframe(win2, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'del-2', source: 'web', target: 'host', method: 'mp.data.arrangement.delete', params: {} },
      })
    })
    await flushMicrotasks()

    const cancelBtn2 = [...document.querySelectorAll('button')].find((b) => b.textContent === '取消') as HTMLButtonElement | undefined
    const approveBtn2 = [...document.querySelectorAll('button')].find((b) => b.textContent === '确认执行') as HTMLButtonElement | undefined
    expect(cancelBtn2).toBeDefined()
    expect(approveBtn2).toBeDefined()
    expect(cancelBtn2?.disabled).toBe(false)
    expect(approveBtn2?.disabled).toBe(false)
  })

  it('R2-F2: MiniAppBridgeClient (bundled SDK) buffers data.changed arriving before onEvent registration and replays merged payload on subscribe', async () => {
    const { MiniAppBridgeClient } = await import('../../src/miniapps/sdk-runtime.js')
    let receiveHandler: ((msg: unknown) => void) | undefined
    const client = new MiniAppBridgeClient({
      send: () => {},
      onReceive: (handler) => {
        receiveHandler = handler as (msg: unknown) => void
        return () => { receiveHandler = undefined }
      },
    })

    // Host delivers two data.changed events AFTER ready but BEFORE SDK subscribes to data.changed
    receiveHandler?.({
      v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
      payload: { category: 'collection', collections: ['expenses'], entity_uids: ['expenses'], latest_seq: 10 },
    })
    receiveHandler?.({
      v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
      payload: { category: 'collection', collections: ['notes'], entity_uids: ['notes'], latest_seq: 12 },
    })

    // Delayed subscription MUST receive merged replay immediately on next microtask
    const received: Array<Record<string, unknown>> = []
    client.onEvent('data.changed', (payload) => { received.push(payload) })
    await flushMicrotasks()

    expect(received).toHaveLength(1)
    expect(received[0].collections).toEqual(['expenses', 'notes'])
    expect(received[0].latest_seq).toBe(12)
    client.dispose()
  })

  it('R3-F1: separates buffered data.changed by category in both arrival orders without mixing collection and arrangement payloads', async () => {
    const { MiniAppBridgeClient } = await import('../../src/miniapps/sdk-runtime.js')

    const runOrder = async (firstArrangement: boolean) => {
      let receiveHandler: ((msg: unknown) => void) | undefined
      const client = new MiniAppBridgeClient({
        send: () => {},
        onReceive: (handler) => {
          receiveHandler = handler as (msg: unknown) => void
          return () => { receiveHandler = undefined }
        },
      })
      const colEvent = {
        v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
        payload: { category: 'collection', collections: ['expenses'], entity_uids: ['expenses'], latest_seq: 10 },
      }
      const arrEvent = {
        v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
        payload: { category: 'arrangement', entity_uids: ['arr_1'] },
      }
      if (firstArrangement) {
        receiveHandler?.(arrEvent)
        receiveHandler?.(colEvent)
      } else {
        receiveHandler?.(colEvent)
        receiveHandler?.(arrEvent)
      }

      const received: Array<Record<string, unknown>> = []
      client.onEvent('data.changed', (payload) => { received.push(payload) })
      await flushMicrotasks()
      client.dispose()
      return received
    }

    const colFirst = await runOrder(false)
    expect(colFirst).toHaveLength(2)
    expect(colFirst[0]).toMatchObject({ category: 'collection', collections: ['expenses'], entity_uids: ['expenses'], latest_seq: 10 })
    expect(colFirst[1]).toEqual({ category: 'arrangement', entity_uids: ['arr_1'] })

    const arrFirst = await runOrder(true)
    expect(arrFirst).toHaveLength(2)
    expect(arrFirst[0]).toEqual({ category: 'arrangement', entity_uids: ['arr_1'] })
    expect(arrFirst[1]).toMatchObject({ category: 'collection', collections: ['expenses'], entity_uids: ['expenses'], latest_seq: 10 })
  })

  it('R3-F2: does not execute queued data.changed replay microtask after synchronous dispose()', async () => {
    const { MiniAppBridgeClient } = await import('../../src/miniapps/sdk-runtime.js')
    let receiveHandler: ((msg: unknown) => void) | undefined
    const client = new MiniAppBridgeClient({
      send: () => {},
      onReceive: (handler) => {
        receiveHandler = handler as (msg: unknown) => void
        return () => { receiveHandler = undefined }
      },
    })

    receiveHandler?.({
      v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
      payload: { category: 'collection', collections: ['expenses'], entity_uids: ['expenses'], latest_seq: 7 },
    })

    const spy = vi.fn()
    client.onEvent('data.changed', spy)
    client.dispose()
    await flushMicrotasks()

    expect(spy).not.toHaveBeenCalled()
  })

  it('displays high-risk event:manage disclosure and submits event:* permissions strictly with range="all"', async () => {
    const unconfirmedSession = makeSession({
      name: '事件订阅',
      extensionId: 'mp-47fcb615044c4a8daa6f2d7b78137d6a',
      grantsConfirmed: false,
      permissions: [
        { scope: 'event:read', required: true, default_range: 'all', reason: '读取生活事件' },
        { scope: 'event:write', required: true, default_range: 'all', reason: '订阅与自定义事件' },
        { scope: 'event:manage', required: true, default_range: 'all', reason: '管理事件模型与渠道' },
      ],
      grantedPermissions: [],
    })
    mocks.callArkme.mockImplementation((op: string) => {
      if (op === 'miniapps.desktop.grant') {
        return Promise.resolve({
          ...unconfirmedSession,
          grantsConfirmed: true,
          grantedPermissions: [
            { scope: 'event:read', range: 'all' },
            { scope: 'event:write', range: 'all' },
            { scope: 'event:manage', range: 'all' },
          ],
        })
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={unconfirmedSession} onClose={() => {}} />)
    })
    await flushMicrotasks()

    expect(document.body.textContent).toContain('管理事件识别渠道、模型与校准（高敏）')
    expect(document.body.textContent).toContain('AI 额度')
    expect(document.body.querySelector('[data-miniapp-range-scope="event:read"]')).toBeNull()
    expect(document.body.querySelector('[data-miniapp-range-scope="event:write"]')).toBeNull()
    expect(document.body.querySelector('[data-miniapp-range-scope="event:manage"]')).toBeNull()

    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-miniapp-consent-approve="true"]')
    expect(confirmBtn).toBeTruthy()
    await act(async () => {
      confirmBtn!.click()
    })
    await flushMicrotasks()

    const grantCall = mocks.callArkme.mock.calls.find(([op]) => op === 'miniapps.desktop.grant')
    expect(grantCall).toBeTruthy()
    expect(grantCall?.[1]).toMatchObject({
      sessionId: unconfirmedSession.sessionId,
      grants: [
        { scope: 'event:read', range: 'all' },
        { scope: 'event:write', range: 'all' },
        { scope: 'event:manage', range: 'all' },
      ],
    })
  })

  it.each(['storage:team', 'hardware:team'] as const)('forwards team-data-changed as data.changed (team_collection) for %s, coalesces bursts, isolates accounts, and unsubscribes on unmount', async (scope) => {
    vi.useFakeTimers()
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return Promise.resolve({
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          })
        }
        if (env.method === '__bridge.capabilities.get') {
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { grants: [{ scope, range: 'selected_teams' }] }, error: null, meta: {} } },
          })
        }
      }
      return Promise.resolve({ changed: false, latest_seq: 0, active: false })
    })

    const session = makeSession({
      sessionId: `sess-team-${scope.replace(':', '-')}`,
      permissions: [{ scope, required: true, default_range: 'selected_teams', reason: '团队数据同步' }],
      grantedPermissions: [{ scope, range: 'selected_teams' }],
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} accountKey="test:42" onClose={() => {}} />)
    })
    const iframe = document.querySelector('iframe')!
    expect(iframe).toBeTruthy()
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    await act(async () => {
      dispatchFromIframe(fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
      })
    })
    await flushMicrotasks()
    posted.length = 0

    // Different account must be ignored.
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:99' })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(posted).toEqual([])

    // Burst for the matching account coalesces into a single data.changed event.
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(120)
    })
    expect(posted).toEqual([{
      targetOrigin: '*',
      data: {
        __arkme_miniapp_bridge_res__: true,
        sessionId: session.sessionId,
        reply: {
          v: 1,
          type: 'event',
          source: 'host',
          target: 'web',
          event: 'data.changed',
          payload: { category: 'team_collection', entity_uids: [] },
        },
      },
    }])

    // Unmount must unsubscribe and clear any pending coalesce timer.
    posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      root.unmount()
    })
    root = createRoot(container)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(posted).toEqual([])
  })

  it('buffers team-data-changed before first non-ready bridge request, flushes on capabilities query, syncs cross-window grant revoke/regrant across reload', async () => {
    vi.useFakeTimers()
    let hostGrants: Array<{ scope: string; range: string }> = [{ scope: 'storage:team', range: 'selected_teams' }]
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.method === '__bridge.capabilities.get') {
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { grants: hostGrants }, error: null, meta: {} } },
          })
        }
      }
      return Promise.resolve({ changed: false, latest_seq: 0, active: false })
    })

    const session = makeSession({
      sessionId: 'sess-team-no-ready',
      permissions: [{ scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '团队数据同步' }],
      grantedPermissions: [{ scope: 'storage:team', range: 'selected_teams' }],
    })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} accountKey="test:42" onClose={() => {}} />)
    })
    const iframe = document.querySelector('iframe')!
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    // Arrive before iframe speaks at all (no ready handshake ever sent).
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(posted).toEqual([])

    // Real Attendance boot calls __bridge.capabilities.get without mp.ready().
    await act(async () => {
      dispatchFromIframe(fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'cap-1', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
      })
    })
    await flushMicrotasks()
    posted.length = 0
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120)
    })
    expect(posted).toEqual([{
      targetOrigin: '*',
      data: {
        __arkme_miniapp_bridge_res__: true,
        sessionId: session.sessionId,
        reply: {
          v: 1,
          type: 'event',
          source: 'host',
          target: 'web',
          event: 'data.changed',
          payload: { category: 'team_collection', entity_uids: [] },
        },
      },
    }])

    // Cross-window revocation syncs authoritative Host grants, cancels queued dispatch, and stays revoked after reload.
    posted.length = 0
    hostGrants = []
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      publishMiniAppHostEvent({
        type: 'team-grants-changed',
        accountKey: 'test:42',
        extensionId: session.extensionId,
      })
    })
    await flushMicrotasks()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(posted).toEqual([])

    // Simulate reload via the real refresh button (delayed / failed grant sync must stay fail-closed).
    const reloadBtn = document.querySelector<HTMLButtonElement>('button[data-miniapp-refresh-btn="true"]')
      ?? [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '刷新')
      ?? null
    expect(reloadBtn).not.toBeNull()
    await act(async () => { reloadBtn!.click() })
    await flushMicrotasks()
    const iframeAfterReload = document.querySelector('iframe')!
    expect(iframeAfterReload).not.toBe(iframe)
    const reloaded = attachMockIframeWindow(iframeAfterReload)
    await act(async () => {
      dispatchFromIframe(reloaded.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'cap-2', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
      })
    })
    await flushMicrotasks()
    reloaded.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reloaded.posted).toEqual([])

    // Cross-window re-grant restores authoritative Host grants and resumes delivery.
    hostGrants = [{ scope: 'storage:team', range: 'selected_teams' }]
    await act(async () => {
      publishMiniAppHostEvent({
        type: 'team-grants-changed',
        accountKey: 'test:42',
        extensionId: session.extensionId,
      })
    })
    await flushMicrotasks()
    reloaded.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(120)
    })
    expect(reloaded.posted).toEqual([{
      targetOrigin: '*',
      data: {
        __arkme_miniapp_bridge_res__: true,
        sessionId: session.sessionId,
        reply: {
          v: 1,
          type: 'event',
          source: 'host',
          target: 'web',
          event: 'data.changed',
          payload: { category: 'team_collection', entity_uids: [] },
        },
      },
    }])
  })

  it('stays fail-closed across real reload while cross-window revocation sync is delayed, fails, or races a stale capabilities reply', async () => {
    vi.useFakeTimers()
    let mode: 'grant' | 'delay' | 'fail' = 'grant'
    const deferredResolvers: Array<() => void> = []
    let resolveStaleReady: (() => void) | undefined
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return new Promise((resolve) => {
            resolveStaleReady = () => resolve({
              reply: {
                v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed',
                params: { grants: [{ scope: 'storage:team', range: 'selected_teams' }] },
              },
            })
          })
        }
        if (env.method === '__bridge.capabilities.get') {
          if (mode === 'fail') return Promise.reject(new Error('host unavailable'))
          if (mode === 'delay') {
            return new Promise((resolve) => {
              deferredResolvers.push(() => resolve({
                reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { grants: [] }, error: null, meta: {} } },
              }))
            })
          }
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { grants: [{ scope: 'storage:team', range: 'selected_teams' }] }, error: null, meta: {} } },
          })
        }
      }
      return Promise.resolve({ changed: false, latest_seq: 0, active: false })
    })

    const session = makeSession({
      sessionId: 'sess-team-fail-closed-reload',
      permissions: [{ scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '团队数据同步' }],
      grantedPermissions: [{ scope: 'storage:team', range: 'selected_teams' }],
    })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} accountKey="test:42" onClose={() => {}} />)
    })
    const iframe1 = document.querySelector('iframe')!
    const win1 = attachMockIframeWindow(iframe1)

    // Start an in-flight ready handshake BEFORE revocation.
    await act(async () => {
      dispatchFromIframe(win1.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
      })
    })
    await flushMicrotasks()

    // Case 1: Delayed revocation sync + stale pre-revocation ready reply + real reload click.
    mode = 'delay'
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-grants-changed', accountKey: 'test:42', extensionId: session.extensionId })
      // Even if the stale pre-revocation ready reply lands on the same iframe, capSyncSeq drops it.
      resolveStaleReady?.()
    })
    await flushMicrotasks()
    win1.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win1.posted).toEqual([])
    const reloadBtn1 = document.querySelector<HTMLButtonElement>('button[data-miniapp-refresh-btn="true"]')
      ?? [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '刷新')
      ?? null
    expect(reloadBtn1).not.toBeNull()
    await act(async () => { reloadBtn1!.click() })
    await flushMicrotasks()
    const iframe2 = document.querySelector('iframe')!
    expect(iframe2).not.toBe(iframe1)
    const win2 = attachMockIframeWindow(iframe2)
    await act(async () => {
      dispatchFromIframe(win2.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'cap-delayed', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
      })
    })
    await flushMicrotasks()
    win2.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win2.posted).toEqual([])
    deferredResolvers.splice(0).forEach((fn) => fn())
    await flushMicrotasks()

    // Case 2: Failed revocation sync + real reload click + new iframe first bridge request.
    mode = 'fail'
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-grants-changed', accountKey: 'test:42', extensionId: session.extensionId })
    })
    await flushMicrotasks()
    const reloadBtn2 = document.querySelector<HTMLButtonElement>('button[data-miniapp-refresh-btn="true"]')
      ?? [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '刷新')
      ?? null
    expect(reloadBtn2).not.toBeNull()
    await act(async () => { reloadBtn2!.click() })
    await flushMicrotasks()
    const iframe3 = document.querySelector('iframe')!
    expect(iframe3).not.toBe(iframe2)
    const win3 = attachMockIframeWindow(iframe3)
    await act(async () => {
      dispatchFromIframe(win3.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'cap-fail', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
      })
    })
    await flushMicrotasks()
    win3.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win3.posted).toEqual([])

    // Case 3: Subsequent Host-confirmed re-grant resumes delivery.
    mode = 'grant'
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-grants-changed', accountKey: 'test:42', extensionId: session.extensionId })
    })
    await flushMicrotasks()
    win3.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(120)
    })
    expect(win3.posted).toEqual([{
      targetOrigin: '*',
      data: {
        __arkme_miniapp_bridge_res__: true,
        sessionId: session.sessionId,
        reply: {
          v: 1,
          type: 'event',
          source: 'host',
          target: 'web',
          event: 'data.changed',
          payload: { category: 'team_collection', entity_uids: [] },
        },
      },
    }])
  })

  it('ignores stale full session summaries arriving before or after empty revocation sync and across reload', async () => {
    vi.useFakeTimers()
    let hostGrants: Array<{ scope: string; range: string }> = [{ scope: 'storage:team', range: 'selected_teams' }]
    let deferCaps = false
    const pendingCaps: Array<() => void> = []
    const pendingSessions: Array<() => void> = []

    const session = makeSession({
      sessionId: 'sess-team-stale-summary',
      permissions: [{ scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '团队数据同步' }],
      grantedPermissions: [{ scope: 'storage:team', range: 'selected_teams' }],
    })
    const staleSummary = {
      ...session,
      grantedPermissions: [
        { scope: 'storage:team', range: 'selected_teams' },
        { scope: 'notification:send', range: 'all' },
      ],
    }

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.method === 'mp.notification.request') {
          return new Promise((resolve) => {
            pendingSessions.push(() => resolve({
              session: staleSummary,
              reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { granted: true }, error: null, meta: {} } },
            }))
          })
        }
        if (env.method === '__bridge.capabilities.get') {
          const reply = {
            reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { grants: [...hostGrants] }, error: null, meta: {} } },
          }
          if (deferCaps) {
            return new Promise((resolve) => {
              pendingCaps.push(() => resolve(reply))
            })
          }
          return Promise.resolve(reply)
        }
      }
      return Promise.resolve({ changed: false, latest_seq: 0, active: false })
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} accountKey="test:42" onClose={() => {}} />)
    })
    const iframe1 = document.querySelector('iframe')!
    const win1 = attachMockIframeWindow(iframe1)

    // Subcase A: stale res.session arrives BEFORE deferred empty capabilities sync resolves.
    await act(async () => {
      dispatchFromIframe(win1.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'notif-1', source: 'web', target: 'host', method: 'mp.notification.request', params: {} },
      })
    })
    hostGrants = []
    deferCaps = true
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-grants-changed', accountKey: 'test:42', extensionId: session.extensionId })
    })
    await act(async () => {
      pendingSessions.shift()?.()
    })
    await flushMicrotasks()
    win1.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win1.posted).toEqual([])
    await act(async () => {
      pendingCaps.splice(0).forEach((fn) => fn())
    })
    await flushMicrotasks()
    win1.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win1.posted).toEqual([])

    // Subcase B: re-grant, start second delayed res.session, revoke + resolve empty sync, THEN land stale res.session, then reload.
    hostGrants = [{ scope: 'storage:team', range: 'selected_teams' }]
    deferCaps = false
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-grants-changed', accountKey: 'test:42', extensionId: session.extensionId })
    })
    await flushMicrotasks()
    await act(async () => {
      dispatchFromIframe(win1.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'notif-2', source: 'web', target: 'host', method: 'mp.notification.request', params: {} },
      })
    })
    hostGrants = []
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-grants-changed', accountKey: 'test:42', extensionId: session.extensionId })
    })
    await flushMicrotasks()
    await act(async () => {
      pendingSessions.shift()?.()
    })
    await flushMicrotasks()
    win1.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win1.posted).toEqual([])

    const reloadBtn = document.querySelector<HTMLButtonElement>('button[data-miniapp-refresh-btn="true"]')
      ?? [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '刷新')
      ?? null
    expect(reloadBtn).not.toBeNull()
    await act(async () => { reloadBtn!.click() })
    await flushMicrotasks()
    const iframe2 = document.querySelector('iframe')!
    expect(iframe2).not.toBe(iframe1)
    const win2 = attachMockIframeWindow(iframe2)
    await act(async () => {
      dispatchFromIframe(win2.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: 'cap-after-reload', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
      })
    })
    await flushMicrotasks()
    win2.posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(win2.posted).toEqual([])
  })

  it('fails closed on stale startup summary mounted after revocation until Host confirms grants', async () => {
    vi.useFakeTimers()
    let resolveAuth: (() => void) | undefined
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.method === '__bridge.capabilities.get') {
          return new Promise((resolve) => {
            resolveAuth = () => resolve({
              reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: { grants: [] }, error: null, meta: {} } },
            })
          })
        }
        if (env.method === 'mp.ui.toast') {
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method: env.method, result: { ok: true, data: {}, error: null, meta: {} } },
          })
        }
      }
      return Promise.resolve({ changed: false, latest_seq: 0, active: false })
    })

    // Window B mounts with a stale startup summary containing storage:team after Window A already revoked it.
    const staleStartupSession = makeSession({
      sessionId: 'sess-team-stale-startup',
      permissions: [{ scope: 'storage:team', required: false, default_range: 'selected_teams', reason: '团队数据同步' }],
      grantedPermissions: [{ scope: 'storage:team', range: 'selected_teams' }],
    })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={staleStartupSession} accountKey="test:42" onClose={() => {}} />)
    })
    const iframe = document.querySelector('iframe')!
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    // Non-ready first bridge request marks transport ready, NOT authorization.
    await act(async () => {
      dispatchFromIframe(fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: staleStartupSession.sessionId,
        envelope: { v: 1, type: 'request', id: 'toast-1', source: 'web', target: 'host', method: 'mp.ui.toast', params: { message: 'hi' } },
      })
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
    })
    await flushMicrotasks()
    posted.length = 0
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(posted).toEqual([])

    // Delayed empty Host reply confirms revocation and clears any buffered hint.
    await act(async () => {
      resolveAuth?.()
    })
    await flushMicrotasks()
    posted.length = 0
    await act(async () => {
      publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(posted).toEqual([])
  })

  it('does not forward team-data-changed when session lacks team grants or is strict_isolated', async () => {
    vi.useFakeTimers()
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as Record<string, unknown>
        if (env.type === 'ready') {
          return Promise.resolve({
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          })
        }
      }
      return Promise.resolve({ changed: false, latest_seq: 0, active: false })
    })

    for (const session of [
      makeSession({ sessionId: 'sess-private-only' }),
      makeSession({
        sessionId: 'sess-strict-isolated',
        privacyTier: 'strict_isolated',
        permissions: [{ scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '隔离测试' }],
        grantedPermissions: [{ scope: 'storage:team', range: 'selected_teams' }],
      }),
    ]) {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} accountKey="test:42" onClose={() => {}} />)
      })
      const iframe = document.querySelector('iframe')!
      const { fakeWindow, posted } = attachMockIframeWindow(iframe)
      await act(async () => {
        dispatchFromIframe(fakeWindow, {
          __arkme_miniapp_bridge_req__: true,
          sessionId: session.sessionId,
          envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
        })
      })
      await flushMicrotasks()
      posted.length = 0

      await act(async () => {
        publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: 'test:42' })
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(posted).toEqual([])
      await act(async () => {
        root.unmount()
      })
      root = createRoot(container)
    }
  })
})
