// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSourceItem } from '../../src/types.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'

const callArkmeMock = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('../../src/client/api.js', () => ({
  callArkme: callArkmeMock,
}))

const selectSourceMock = vi.hoisted(() => vi.fn())
const openEvidenceRecordMock = vi.hoisted(() => vi.fn())
const openMiniAppMock = vi.hoisted(() => vi.fn())
const showArkoWithPrefillMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/client/ui-controller.js', () => ({
  arkmeUi: {
    selectSource: selectSourceMock,
    openEvidenceRecord: openEvidenceRecordMock,
    openMiniApp: openMiniAppMock,
    showArkoWithPrefill: showArkoWithPrefillMock,
  },
}))

const authState = vi.hoisted(() => ({
  current: { status: 'authenticated', environment: 'prod', userId: 11 } as {
    status: string
    environment: string
    userId: number
  },
}))
vi.mock('../../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => ({ checked: true, auth: authState.current }),
    subscribe: () => () => {},
  },
}))

import {
  bindMiniAppWindowMainHost,
  isMiniAppWindowSessionCancelled,
  openMiniAppInWindowOrFallback,
  openPreloadedMiniAppSessionInWindowOrFallback,
  publishMiniAppHostEvent,
  subscribeMiniAppHostEvents,
  type MiniAppHostBroadcastEvent,
  type MiniAppWindowBridge,
  type MiniAppWindowClosedPayload,
} from '../../src/client/miniapp-window.js'

describe('common groups cross-window host events & conversation-bound window destruction', () => {
  let closedListeners: Array<(payload: MiniAppWindowClosedPayload) => void> = []
  let focusExistingResult = false

  beforeEach(() => {
    callArkmeMock.mockClear()
    selectSourceMock.mockClear()
    authState.current = { status: 'authenticated', environment: 'prod', userId: 11 }
    closedListeners = []
    focusExistingResult = false
    const fakeBridge: MiniAppWindowBridge = {
      version: 1,
      account: vi.fn(async () => true),
      focusExisting: vi.fn(async () => focusExistingResult),
      open: vi.fn(async () => true),
      context: vi.fn(async () => null),
      active: vi.fn(async () => true),
      visitStarted: vi.fn(async () => true),
      setTitle: vi.fn(async () => true),
      setBounds: vi.fn(async () => true),
      prefillArko: vi.fn(async () => true),
      close: vi.fn(async () => undefined),
      onContextChanged: () => () => {},
      onInvalidated: () => () => {},
      onPrefillArko: () => () => {},
      onClosed: (listener) => {
        closedListeners.push(listener)
        return () => {
          closedListeners = closedListeners.filter((l) => l !== listener)
        }
      },
    }
    ;(globalThis as unknown as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fakeBridge
  })

  afterEach(() => {
    delete (globalThis as unknown as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp
  })

  it('handles open-conversation-source only for matching accountKey and destroys conversation-bound sessions on window close (new + reused)', async () => {
    const unbind = bindMiniAppWindowMainHost()
    try {
      const groupSource = {
        kind: 'group_chat',
        sourceRef: 'sealed-grp-1',
        displayName: '共同群聊 A',
      } as ArkmeSourceItem

      // Mismatched account must fail-closed
      publishMiniAppHostEvent({
        type: 'open-conversation-source',
        accountKey: 'prod:999',
        source: groupSource,
        dismiss: true,
      })
      expect(selectSourceMock).not.toHaveBeenCalled()

      // Matching account navigates main window
      publishMiniAppHostEvent({
        type: 'open-conversation-source',
        accountKey: 'prod:11',
        source: groupSource,
        dismiss: true,
      })
      expect(selectSourceMock).toHaveBeenCalledWith(groupSource)

      // 1. Fresh pop-out of conversation-bound session -> window close triggers close + destroy-session
      const convSession1 = {
        sessionId: 'sess-conv-win-1',
        sourceKind: 'cloud',
        extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        name: '共同群聊',
        conversationKind: 'direct',
      } as unknown as DesktopMiniAppSessionSummary
      const res1 = await openPreloadedMiniAppSessionInWindowOrFallback(convSession1, { accountKey: 'prod:11' })
      expect(res1.mode).toBe('window')
      expect(res1.reused).toBe(false)

      for (const listener of closedListeners) {
        listener({ accountKey: 'prod:11', windowKey: 'w1', sessionId: 'sess-conv-win-1' })
      }
      await Promise.resolve()
      await Promise.resolve()
      expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.close', { sessionId: 'sess-conv-win-1' })
      expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-conv-win-1' })

      // 2. F3: Reused (focusExisting === true) pop-out also registers session for destroy-session on close
      callArkmeMock.mockClear()
      focusExistingResult = true
      const convSession2 = {
        sessionId: 'sess-conv-win-2',
        sourceKind: 'cloud',
        extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        name: '共同群聊',
        conversationKind: 'team_channel',
      } as unknown as DesktopMiniAppSessionSummary
      const res2 = await openPreloadedMiniAppSessionInWindowOrFallback(convSession2, { accountKey: 'prod:11' })
      expect(res2.mode).toBe('window')
      expect(res2.reused).toBe(true)

      for (const listener of closedListeners) {
        listener({ accountKey: 'prod:11', windowKey: 'w2', sessionId: 'sess-conv-win-2' })
      }
      await Promise.resolve()
      await Promise.resolve()
      expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-conv-win-2' })
    } finally {
      unbind()
    }
  })

  it('R3-F1: aborts delayed bridge.open() cleanly by cancelling and destroying the newly created conversation window session without affecting reused windows', async () => {
    let resolveOpen!: (ok: boolean) => void
    const bridge = (globalThis as unknown as { arkmeMiniApp: MiniAppWindowBridge }).arkmeMiniApp
    ;(bridge.open as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { resolveOpen = resolve }),
    )
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-delayed-win-1',
          sourceKind: 'cloud',
          extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          name: '全屏小程序',
          conversationKind: 'direct',
        }
      }
      return {}
    })

    const broadcasted: MiniAppHostBroadcastEvent[] = []
    const unsub = subscribeMiniAppHostEvents((ev) => { broadcasted.push(ev) })
    try {
      const controller = new AbortController()
      const openPromise = openMiniAppInWindowOrFallback({
        extensionId: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        accountKey: 'prod:11',
        conversationContext: { kind: 'direct', sourceRef: 'priv-a' },
        signal: controller.signal,
      })

      // Wait until bridge.open() has been invoked
      for (let i = 0; i < 10 && !resolveOpen; i += 1) {
        await Promise.resolve()
      }
      expect(typeof resolveOpen).toBe('function')

      // Simulate conversation switch aborting the open while bridge.open() is in flight
      controller.abort()
      resolveOpen(true)

      await expect(openPromise).rejects.toThrow(/Aborted/)
      await Promise.resolve()
      await Promise.resolve()

      expect(isMiniAppWindowSessionCancelled('prod:11', 'sess-delayed-win-1')).toBe(true)
      expect(broadcasted).toContainEqual({
        type: 'cancel-window-session',
        accountKey: 'prod:11',
        sessionId: 'sess-delayed-win-1',
      })
      expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.close', { sessionId: 'sess-delayed-win-1' })
      expect(callArkmeMock).toHaveBeenCalledWith('miniapps.desktop.destroy-session', { sessionId: 'sess-delayed-win-1' })
    } finally {
      unsub()
    }
  })
})
