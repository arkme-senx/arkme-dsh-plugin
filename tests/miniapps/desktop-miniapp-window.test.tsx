// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../../src/client/api.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/client/api.js')>('../../src/client/api.js')
  return {
    ...actual,
    callArkme: apiMocks.callArkme,
  }
})

import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from '../../src/client/composer-draft-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import { ArkmeMiniAppPlayerHost } from '../../src/client/ArkmeMiniAppPlayerHost.js'
import { ArkmeMiniAppWindow } from '../../src/client/ArkmeMiniAppWindow.js'
import { writePersistedMiniAppSizeMode } from '../../src/client/miniapp-player-layout.js'
import {
  bindMiniAppWindowMainHost,
  buildMiniAppWindowKey,
  computeInitialMiniAppWindowBounds,
  MiniAppWindowOpenError,
  openMiniAppInWindowOrFallback,
  openPreloadedMiniAppSessionInWindowOrFallback,
  type MiniAppWindowBridge,
  type MiniAppWindowClosedPayload,
  type MiniAppWindowPrefillArkoPayload,
  type MiniAppWindowTarget,
} from '../../src/client/miniapp-window.js'

function makeSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
  const sessionId = overrides.sessionId ?? 'sess-win-1'
  const extensionId = overrides.extensionId ?? 'mp-0123456789abcdef0123456789abcdef'
  return {
    sessionId,
    extensionId,
    name: '团队看板',
    version: '1.2.0',
    sourceKind: 'cloud',
    previewUrl: `http://127.0.0.1:45123/miniapp-preview/${sessionId}/index.html`,
    permissions: [],
    grantedPermissions: [],
    grantsConfirmed: true,
    display: { layout: 'responsive' },
    ...overrides,
  } as DesktopMiniAppSessionSummary
}

function createFakeBridge() {
  const contextChangedListeners = new Set<(target: MiniAppWindowTarget) => void>()
  const invalidatedListeners = new Set<() => void>()
  const prefillListeners = new Set<(payload: MiniAppWindowPrefillArkoPayload) => void>()
  const closedListeners = new Set<(payload: MiniAppWindowClosedPayload) => void>()
  let currentContext: MiniAppWindowTarget | null = null
  let isActive = true

  const bridge: MiniAppWindowBridge = {
    version: 1,
    account: vi.fn(async () => true),
    focusExisting: vi.fn(async () => false),
    open: vi.fn(async (target) => {
      currentContext = target
      return true
    }),
    context: vi.fn(async () => currentContext),
    active: vi.fn(async () => isActive),
    visitStarted: vi.fn(async () => true),
    setTitle: vi.fn(async () => true),
    setBounds: vi.fn(async () => true),
    prefillArko: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
    onContextChanged: (listener) => {
      contextChangedListeners.add(listener)
      return () => { contextChangedListeners.delete(listener) }
    },
    onInvalidated: (listener) => {
      invalidatedListeners.add(listener)
      return () => { invalidatedListeners.delete(listener) }
    },
    onPrefillArko: (listener) => {
      prefillListeners.add(listener)
      return () => { prefillListeners.delete(listener) }
    },
    onClosed: (listener) => {
      closedListeners.add(listener)
      return () => { closedListeners.delete(listener) }
    },
  }

  return {
    bridge,
    setContext: (next: MiniAppWindowTarget | null) => { currentContext = next },
    setActive: (next: boolean) => { isActive = next },
    emitContextChanged: (next: MiniAppWindowTarget) => {
      currentContext = next
      for (const listener of contextChangedListeners) listener(next)
    },
    emitInvalidated: () => {
      isActive = false
      for (const listener of invalidatedListeners) listener()
    },
    emitPrefillArko: (payload: MiniAppWindowPrefillArkoPayload) => {
      for (const listener of prefillListeners) listener(payload)
    },
    emitClosed: (payload: MiniAppWindowClosedPayload) => {
      for (const listener of closedListeners) listener(payload)
    },
  }
}

function mockAuthenticatedUser(userId = 11, environment: 'prod' | 'test' = 'prod') {
  arkmeAuthStore.restoreWindowSession(
    {
      status: 'authenticated',
      environment,
      userId,
      nickname: 'Tison',
    } as Parameters<typeof arkmeAuthStore.restoreWindowSession>[0],
    null as unknown as Parameters<typeof arkmeAuthStore.restoreWindowSession>[1],
  )
}

afterEach(() => {
  delete (globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp
  document.body.innerHTML = ''
  window.localStorage.clear()
  apiMocks.callArkme.mockReset()
  vi.restoreAllMocks()
})

describe('Desktop MiniApp independent window contract', () => {
  it('builds deterministic window keys matching runtime sanitizeLaunchParams and computes initial bounds for compact, landscape, wide, and maximized modes', () => {
    // Exact 1-to-1 alignment with desktop-runtime sanitizeLaunchParams:
    // string-only, trimmed keys/values, invalid keys/non-strings/empty/>256 dropped, max 16 entries.
    expect(buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: 'mp-a',
      launchParams: {
        ' b ': ' 2 ',
        a: '1',
        ignoredNum: 99,
        'bad key!': 'x',
        emptyVal: '   ',
        tooLong: 'z'.repeat(257),
      },
    })).toBe(buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: 'mp-a',
      launchParams: { a: '1', b: '2' },
    }))
    // Long launchParams sharing a long prefix (still <= 256 chars per value) must never collide via naive truncation
    const longPrefix = 'x'.repeat(180)
    expect(buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: 'mp-a',
      launchParams: { notification_route: `${longPrefix}/route-a` },
    })).not.toBe(buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: 'mp-a',
      launchParams: { notification_route: `${longPrefix}/route-b` },
    }))
    expect(buildMiniAppWindowKey('prod:11', {
      sourceKind: 'local',
      extensionId: 'mp-dev',
    })).toBe('local:prod:11:mp-dev')

    const wideBounds = computeInitialMiniAppWindowBounds(makeSession({ display: { layout: 'responsive' } }), 'prod:11')
    expect(wideBounds.maximized).toBe(false)
    expect(wideBounds.width).toBeGreaterThanOrEqual(1380)
    expect(wideBounds.height).toBeGreaterThanOrEqual(900)

    const compactBounds = computeInitialMiniAppWindowBounds(makeSession({ display: { layout: 'compact' } }), 'prod:11')
    expect(compactBounds.maximized).toBe(false)
    expect(compactBounds.width).toBeLessThan(500)

    const landscapeBounds = computeInitialMiniAppWindowBounds(
      makeSession({ display: { layout: 'compact', orientation: 'landscape' } }),
      'prod:11',
    )
    expect(landscapeBounds.width).toBeGreaterThan(800)
    expect(landscapeBounds.height).toBeLessThan(700)

    const responsiveSession = makeSession({ display: { layout: 'responsive' } })
    writePersistedMiniAppSizeMode(responsiveSession, 'maximized', 'prod:11')
    expect(computeInitialMiniAppWindowBounds(responsiveSession, 'prod:11')).toEqual({ maximized: true })
  })

  it('reuses existing native window via focusExisting without calling miniapps.desktop.open again', async () => {
    mockAuthenticatedUser(11, 'prod')
    const fake = createFakeBridge()
    ;(fake.bridge.focusExisting as ReturnType<typeof vi.fn>).mockResolvedValue(true)
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge

    const res = await openMiniAppInWindowOrFallback({
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
      launchParams: { team_jotmo_id: '42' },
    })
    expect(res).toEqual({ mode: 'window', reused: true })
    expect(apiMocks.callArkme).not.toHaveBeenCalled()
    expect(fake.bridge.open).not.toHaveBeenCalled()
  })

  it('opens a new native window when bridge exists and cleans up session if bridge.open fails', async () => {
    mockAuthenticatedUser(11, 'prod')
    const fake = createFakeBridge()
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'miniapps.desktop.open') return makeSession({ sessionId: 'sess-new' })
      return { closed: true }
    })

    const okRes = await openMiniAppInWindowOrFallback({
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
      shareUrl: 'https://jotmo.cc/share/abc',
    })
    expect(okRes.mode).toBe('window')
    expect(fake.bridge.open).toHaveBeenCalledWith(expect.objectContaining({
      accountKey: 'prod:11',
      sessionId: 'sess-new',
      shareUrl: 'https://jotmo.cc/share/abc',
    }))

    ;(fake.bridge.open as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('设备已锁定，请解锁后再打开小程序'))
    await expect(openMiniAppInWindowOrFallback({
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
    })).rejects.toBeInstanceOf(MiniAppWindowOpenError)
    expect(apiMocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.close', { sessionId: 'sess-new' })

    // bridge.open resolving false must ALSO close session and throw MiniAppWindowOpenError
    ;(fake.bridge.open as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
    await expect(openMiniAppInWindowOrFallback({
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
    })).rejects.toBeInstanceOf(MiniAppWindowOpenError)
    expect(apiMocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.close', { sessionId: 'sess-new' })
  })

  it('serializes concurrent opens for the same windowKey and rejects stale accountKey when logged out', async () => {
    mockAuthenticatedUser(11, 'prod')
    const fake = createFakeBridge()
    let isOpened = false
    ;(fake.bridge.focusExisting as ReturnType<typeof vi.fn>).mockImplementation(async () => isOpened)
    ;(fake.bridge.open as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      isOpened = true
      return true
    })
    let resolveFirstOpen!: (s: DesktopMiniAppSessionSummary) => void
    let openCalls = 0
    apiMocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'miniapps.desktop.open') {
        openCalls += 1
        return await new Promise<DesktopMiniAppSessionSummary>((resolve) => { resolveFirstOpen = resolve })
      }
      return { closed: true }
    })
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge

    const p1 = openMiniAppInWindowOrFallback({ extensionId: 'mp-0123456789abcdef0123456789abcdef' })
    const p2 = openMiniAppInWindowOrFallback({ extensionId: 'mp-0123456789abcdef0123456789abcdef' })
    await new Promise(resolve => setTimeout(resolve, 10))
    resolveFirstOpen(makeSession({ sessionId: 'sess-once' }))
    const [r1, r2] = await Promise.all([p1, p2])
    expect(openCalls).toBe(1)
    expect(r1.mode).toBe('window')
    expect(r2).toEqual({ mode: 'window', reused: true })

    // Logged-out main host must reject even if caller passes a stale explicit accountKey
    arkmeAuthStore.restoreWindowSession(
      { status: 'logged-out', environment: 'prod' } as Parameters<typeof arkmeAuthStore.restoreWindowSession>[0],
      null as unknown as Parameters<typeof arkmeAuthStore.restoreWindowSession>[1],
    )
    await expect(openMiniAppInWindowOrFallback({
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
      accountKey: 'prod:11',
    })).rejects.toBeInstanceOf(MiniAppWindowOpenError)
  })

  it('falls back gracefully to modal mode when running on an older Electron shell without arkmeMiniApp', async () => {
    mockAuthenticatedUser(11, 'prod')
    const session = makeSession({ sessionId: 'sess-legacy' })
    apiMocks.callArkme.mockResolvedValue(session)

    const res = await openMiniAppInWindowOrFallback({ extensionId: session.extensionId })
    expect(res).toEqual({ mode: 'modal', reused: false, session })

    const preloaded = await openPreloadedMiniAppSessionInWindowOrFallback(session)
    expect(preloaded).toEqual({ mode: 'modal', session })
  })

  it('routes main-host onPrefillArko and onClosed events safely with account scoping', async () => {
    mockAuthenticatedUser(11, 'prod')
    const fake = createFakeBridge()
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockResolvedValue({ closed: true })
    const showArkoSpy = vi.spyOn(arkmeUi, 'showArkoWithPrefill').mockImplementation(() => undefined)
    const stop = bindMiniAppWindowMainHost()

    // Mismatched account must be ignored
    fake.emitPrefillArko({ accountKey: 'prod:99', prompt: 'wrong account' })
    expect(showArkoSpy).not.toHaveBeenCalled()

    // Matching account prefills draft and focuses Arko
    fake.emitPrefillArko({ accountKey: 'prod:11', prompt: '请升级宽屏' })
    expect(showArkoSpy).toHaveBeenCalledWith('请升级宽屏')
    const draftKey = arkmeArkoComposerDraftKey(11)
    expect(draftKey).toBeDefined()
    expect(arkmeComposerDraftStore.get(draftKey!)?.text).toBe('请升级宽屏')

    // Closed event from a stale account must NOT fire close against the current account's runtime
    fake.emitClosed({
      accountKey: 'prod:99',
      windowKey: 'cloud:prod:99:mp-1:',
      sessionId: 'sess-stale-acct',
      visitId: 'visit-stale',
      openedAtMs: Date.now() - 500,
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(apiMocks.callArkme).not.toHaveBeenCalledWith(
      'miniapps.desktop.close',
      expect.objectContaining({ sessionId: 'sess-stale-acct' }),
    )

    // Closed event for current account triggers idempotent session close compensation
    fake.emitClosed({
      accountKey: 'prod:11',
      windowKey: 'cloud:prod:11:mp-1:',
      sessionId: 'sess-closed',
      visitId: 'visit-9',
      openedAtMs: Date.now() - 500,
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(apiMocks.callArkme).toHaveBeenCalledWith(
      'miniapps.desktop.close',
      expect.objectContaining({ sessionId: 'sess-closed', visitId: 'visit-9' }),
    )
    stop()
  })

  it('reuses existing preloaded banner session via focusExisting(expectedSessionId) and honors AbortSignal before bridge.open', async () => {
    mockAuthenticatedUser(11, 'prod')
    const fake = createFakeBridge()
    const session = makeSession({ sessionId: 'sess-banner-1', sourceKind: 'local' })
    ;(fake.bridge.focusExisting as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true)
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge

    const reused = await openPreloadedMiniAppSessionInWindowOrFallback(session)
    expect(reused).toEqual({ mode: 'window', reused: true, session })
    expect(fake.bridge.focusExisting).toHaveBeenCalledWith('prod:11', 'local:prod:11:mp-0123456789abcdef0123456789abcdef', 'sess-banner-1')
    expect(fake.bridge.open).not.toHaveBeenCalled()

    // AbortSignal triggered while miniapps.desktop.open is resolving must not call bridge.open
    const controller = new AbortController()
    ;(fake.bridge.focusExisting as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
    apiMocks.callArkme.mockImplementationOnce(async () => {
      controller.abort()
      return makeSession({ sessionId: 'sess-aborted' })
    })
    await expect(openMiniAppInWindowOrFallback({
      extensionId: session.extensionId,
      signal: controller.signal,
    })).rejects.toThrow()
    expect(fake.bridge.open).not.toHaveBeenCalled()
  })

  it('prevents stale boot context from overwriting a newer context-changed session delivered during async auth refresh', async () => {
    mockAuthenticatedUser(11, 'prod')
    let resolveRefresh!: () => void
    vi.spyOn(arkmeAuthStore, 'refresh').mockImplementation(() => new Promise((resolve) => {
      resolveRefresh = () => resolve(arkmeAuthStore.getSnapshot())
    }))
    const sessionA = makeSession({ sessionId: 'sess-boot-old', name: '旧预览' })
    const sessionB = makeSession({ sessionId: 'sess-hot-new', name: '新热切预览' })
    const fake = createFakeBridge()
    fake.setContext({
      accountKey: 'prod:11',
      windowKey: `local:prod:11:${sessionA.extensionId}`,
      sessionId: sessionA.sessionId,
      extensionId: sessionA.extensionId,
      title: sessionA.name,
      session: sessionA,
    })
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockResolvedValue({ opened: true })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(<ArkmeMiniAppWindow />)
      await new Promise(resolve => setTimeout(resolve, 10))
    })

    // Deliver newer context B before boot's auth refresh completes
    await act(async () => {
      fake.emitContextChanged({
        accountKey: 'prod:11',
        windowKey: `local:prod:11:${sessionB.extensionId}`,
        sessionId: sessionB.sessionId,
        extensionId: sessionB.extensionId,
        title: sessionB.name,
        session: sessionB,
      })
      resolveRefresh()
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const iframe = container.querySelector('iframe')
    expect(iframe?.getAttribute('src')).toContain('sess-hot-new')
    expect(container.textContent).toContain('新热切预览')
    expect(container.textContent).not.toContain('旧预览')

    await act(async () => { root.unmount() })
  })

  it('launches ArkmeMiniAppPlayerHost into a new window without leaving any modal overlay in the main window', async () => {
    mockAuthenticatedUser(11, 'prod')
    const fake = createFakeBridge()
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockResolvedValue(makeSession({ sessionId: 'sess-host-1' }))

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerHost />)
    })

    await act(async () => {
      arkmeUi.openMiniApp({
        extensionId: 'mp-0123456789abcdef0123456789abcdef',
        launchSource: 'team_detail',
        launchParams: { team_jotmo_id: '7' },
        accountKey: 'prod:11',
      })
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    expect(fake.bridge.open).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-miniapp-player="desktop"]')).toBeNull()
    expect(document.querySelector('[aria-modal="true"]')).toBeNull()

    await act(async () => { root.unmount() })
  })

  it('renders ArkmeMiniAppWindow in standalone window presentation, keeps iframe lossless across resize modes, and forwards window IPCs', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const session = makeSession({ sessionId: 'sess-standalone-1', display: { layout: 'compact' } })
    const fake = createFakeBridge()
    fake.setContext({
      accountKey: 'prod:11',
      windowKey: `cloud:prod:11:${session.extensionId}:`,
      sessionId: session.sessionId,
      extensionId: session.extensionId,
      title: session.name,
      session,
    })
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'miniapps.desktop.visit-open') return { opened: true }
      if (op === 'miniapps.desktop.close') return { closed: true }
      return null
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(<ArkmeMiniAppWindow />)
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const shell = container.querySelector('[data-miniapp-player="desktop"]')
    expect(shell).not.toBeNull()
    expect(shell?.getAttribute('data-miniapp-presentation')).toBe('window')
    expect(shell?.getAttribute('role')).toBe('application')
    expect(shell?.getAttribute('aria-modal')).toBeNull()
    expect(fake.bridge.visitStarted).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-standalone-1',
    }))
    expect(fake.bridge.setTitle).toHaveBeenCalledWith('团队看板')

    const iframeBefore = container.querySelector('iframe')
    expect(iframeBefore).not.toBeNull()

    // Escape should NOT close the standalone OS window when no drawer/confirm is open
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(fake.bridge.close).not.toHaveBeenCalled()

    // Clicking "尝试宽屏" resizes the OS window via setBounds while keeping the exact same iframe DOM node
    const tryWideBtn = container.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="wide"]')
    expect(tryWideBtn).not.toBeNull()
    await act(async () => {
      tryWideBtn!.click()
    })
    expect(container.querySelector('iframe')).toBe(iframeBefore)
    expect(fake.bridge.setBounds).toHaveBeenCalledWith(expect.objectContaining({
      maximized: false,
      width: expect.any(Number),
      height: expect.any(Number),
    }))

    // Clicking "让 Arko 升级宽屏" routes to bridge.prefillArko and closes child window
    const upgradeBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('升级宽屏'))
    expect(upgradeBtn).toBeDefined()
    await act(async () => {
      upgradeBtn!.click()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.bridge.prefillArko).toHaveBeenCalledWith(expect.stringContaining('responsive_layout_v1'))
    expect(fake.bridge.close).toHaveBeenCalled()

    await act(async () => { root.unmount() })
  })
})
