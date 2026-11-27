// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'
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

  it('Stage4-F1: preserves selected_chats default for chat:read, blocks empty allowed_chat_session_uids, and submits explicit UIDs', async () => {
    const grantCalls: Array<Record<string, unknown>> = []
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.grant') {
        grantCalls.push(params)
        return Promise.resolve({
          ...session,
          grantsConfirmed: true,
          grantedPermissions: params.grants,
        })
      }
      if (op === 'miniapps.desktop.wait-changes') {
        return new Promise(() => {})
      }
      return Promise.resolve({})
    })

    const session = makeSession({
      sessionId: 'sess-chat-consent',
      grantsConfirmed: false,
      permissions: [
        { scope: 'chat:read', required: true, default_range: 'selected_chats', reason: '读取指定聊天中的纪念日线索' },
      ],
      grantedPermissions: [],
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    // (a) Default selected_chats stays selected_chats (never silently widened to direct_only)
    const rangeSelect = document.querySelector<HTMLSelectElement>('[data-miniapp-chat-range="true"]')!
    expect(rangeSelect).toBeTruthy()
    expect(rangeSelect.value).toBe('selected_chats')
    expect([...rangeSelect.options].map((o) => o.value)).toEqual(['selected_chats', 'direct_only', 'group_only', 'all'])

    const sessionsTextarea = document.querySelector<HTMLTextAreaElement>('[data-miniapp-chat-sessions="true"]')!
    expect(sessionsTextarea).toBeTruthy()

    // (b) Clicking approve with empty allowed_chat_session_uids blocks submission with alert error
    const approveBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-consent-approve="true"]')!
    await act(async () => {
      approveBtn.click()
    })
    await flushMicrotasks()
    expect(grantCalls).toHaveLength(0)
    const alertEl = document.querySelector('[role="alert"]')
    expect(alertEl?.textContent).toContain('会话 UID')

    // (c) Filling explicit chat session UIDs submits selected_chats + deduplicated allowed_chat_session_uids
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      nativeSetter.call(sessionsTextarea, 'chat_alpha, chat_beta\nchat_alpha')
      sessionsTextarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      approveBtn.click()
    })
    await flushMicrotasks()

    expect(grantCalls).toHaveLength(1)
    expect(grantCalls[0]).toEqual({
      sessionId: 'sess-chat-consent',
      grants: [
        {
          scope: 'chat:read',
          range: 'selected_chats',
          allowed_chat_session_uids: ['chat_alpha', 'chat_beta'],
        },
      ],
    })
  })

  it('Stage4-F1b: defaults omitted/invalid chat:read default_range to selected_chats and allows explicit manual range change', async () => {
    const grantCalls: Array<Record<string, unknown>> = []
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.grant') {
        grantCalls.push(params)
        return Promise.resolve({ ...session, grantsConfirmed: true, grantedPermissions: params.grants })
      }
      if (op === 'miniapps.desktop.wait-changes') return new Promise(() => {})
      return Promise.resolve({})
    })

    const session = makeSession({
      sessionId: 'sess-chat-omitted',
      grantsConfirmed: false,
      permissions: [
        { scope: 'chat:read', required: true, default_range: '', reason: '读取聊天消息' },
      ],
      grantedPermissions: [],
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    const rangeSelect = document.querySelector<HTMLSelectElement>('[data-miniapp-chat-range="true"]')!
    expect(rangeSelect.value).toBe('selected_chats')

    // User explicitly switches to direct_only -> textarea hides & grant submits direct_only
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    await act(async () => {
      selectSetter.call(rangeSelect, 'direct_only')
      rangeSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(document.querySelector('[data-miniapp-chat-sessions="true"]')).toBeNull()

    const approveBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-consent-approve="true"]')!
    await act(async () => {
      approveBtn.click()
    })
    await flushMicrotasks()

    expect(grantCalls).toEqual([
      {
        sessionId: 'sess-chat-omitted',
        grants: [{ scope: 'chat:read', range: 'direct_only' }],
      },
    ])
  })
})
