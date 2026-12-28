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
import {
  readPersistedMiniAppWideBounds,
  writePersistedMiniAppSizeMode,
  writePersistedMiniAppWideBounds,
} from '../../src/client/miniapp-player-layout.js'
import {
  bindMiniAppWindowMainHost,
  buildMiniAppWindowKey,
  computeInitialMiniAppWindowBounds,
  MiniAppWindowOpenError,
  openMiniAppInWindowOrFallback,
  openPreloadedMiniAppSessionInWindowOrFallback,
  type MiniAppWindowBridge,
  type MiniAppWindowChromeState,
  type MiniAppWindowClosedPayload,
  type MiniAppWindowCommand,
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
  const chromeStateListeners = new Set<(state: MiniAppWindowChromeState) => void>()
  const commandListeners = new Set<(command: MiniAppWindowCommand) => void>()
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
    onChromeState: (listener) => {
      chromeStateListeners.add(listener)
      return () => { chromeStateListeners.delete(listener) }
    },
    onCommand: (listener) => {
      commandListeners.add(listener)
      return () => { commandListeners.delete(listener) }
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
    emitChromeState: (state: MiniAppWindowChromeState) => {
      for (const listener of chromeStateListeners) listener(state)
    },
    emitCommand: (command: MiniAppWindowCommand) => {
      for (const listener of commandListeners) listener(command)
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
    expect(wideBounds.width).toBe(1096)
    expect(wideBounds.height).toBe(796)

    // Saved custom desktop wide bounds are restored on subsequent opens
    const customExtSession = makeSession({
      extensionId: 'mp-custom-wide-open',
      display: { layout: 'responsive' },
    })
    writePersistedMiniAppWideBounds(customExtSession, { width: 880, height: 640 }, 'prod:11')
    expect(computeInitialMiniAppWindowBounds(customExtSession, 'prod:11')).toEqual({
      width: 880,
      height: 640,
      maximized: false,
    })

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
      preferredChrome: 'unified-v1',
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

  it('renders 36px unified macOS chrome with zero-loss overflow menu, fullscreen inset sync, settings separation, and iframe command forwarding', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const session = makeSession({
      sessionId: 'sess-unified-1',
      name: '团队作战看板超长标题用于测试截断与完整展示',
      version: '2.3.4',
      sourceKind: 'cloud',
      display: { layout: 'responsive', pull_to_refresh: true },
    })
    const fake = createFakeBridge()
    fake.setContext({
      accountKey: 'prod:11',
      windowKey: `cloud:prod:11:${session.extensionId}:`,
      sessionId: session.sessionId,
      extensionId: session.extensionId,
      title: session.name,
      shareUrl: 'https://jotmo.cc/share/unified',
      session,
      resolvedChrome: {
        mode: 'unified-mac',
        heightPx: 36,
        trafficLightInsetPx: 76,
        isFullScreen: false,
      },
    })
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockResolvedValue({ opened: true })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(<ArkmeMiniAppWindow />)
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const header = container.querySelector<HTMLElement>('[data-miniapp-window-header="true"]')
    expect(header).not.toBeNull()
    expect(header?.getAttribute('data-miniapp-chrome-mode')).toBe('unified-mac')
    expect(header?.getAttribute('data-drag-active')).toBe('true')
    expect(header?.style.height).toBe('36px')
    expect(header?.style.paddingLeft).toBe('76px')

    // Entering macOS native fullscreen collapses left traffic-light inset to 10px
    await act(async () => {
      fake.emitChromeState({ isFullScreen: true })
    })
    expect(header?.style.paddingLeft).toBe('10px')
    await act(async () => {
      fake.emitChromeState({ isFullScreen: false })
    })
    expect(header?.style.paddingLeft).toBe('76px')

    // Open overflow menu: drag disables while open, and all info + actions are present
    const menuTrigger = container.querySelector<HTMLButtonElement>('[data-miniapp-more-menu-trigger="true"]')
    expect(menuTrigger).not.toBeNull()
    await act(async () => {
      menuTrigger!.click()
    })
    expect(header?.getAttribute('data-drag-active')).toBe('false')
    const menu = container.querySelector<HTMLElement>('[data-miniapp-more-menu="true"]')
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain('团队作战看板超长标题用于测试截断与完整展示')
    expect(menu?.textContent).toContain('宽屏小程序')
    expect(menu?.textContent).toContain('v2.3.4')
    expect(menu?.textContent).toContain('独立源云端体验')
    expect(menu?.querySelector('[data-miniapp-menu-size-btn="maximized"]')).not.toBeNull()
    expect(menu?.querySelector('[data-miniapp-menu-pull-refresh="true"]')).not.toBeNull()
    expect(menu?.querySelector('[data-miniapp-dev-preview-toggle="true"]')).not.toBeNull()

    // Escape closes overflow menu without closing the OS window
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[data-miniapp-more-menu="true"]')).toBeNull()
    expect(header?.getAttribute('data-drag-active')).toBe('true')
    expect(fake.bridge.close).not.toHaveBeenCalled()

    // Window blur (e.g. clicking inside the cross-origin sandboxed iframe) also dismisses the overflow menu
    await act(async () => { menuTrigger!.click() })
    expect(container.querySelector('[data-miniapp-more-menu="true"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(container.querySelector('[data-miniapp-more-menu="true"]')).toBeNull()
    expect(header?.getAttribute('data-drag-active')).toBe('true')

    // Copy share link via overflow menu
    await act(async () => { menuTrigger!.click() })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-miniapp-menu-copy-link="true"]')!.click()
    })
    expect(writeText).toHaveBeenCalledWith('https://jotmo.cc/share/unified')

    // Main-process command 'toggle-settings' opens settings panel and renders explicit "返回小程序" control
    await act(async () => {
      fake.emitCommand('toggle-settings')
    })
    expect(container.querySelector('[data-miniapp-settings-panel="true"]')).not.toBeNull()
    expect(header?.getAttribute('data-drag-active')).toBe('false')
    expect(header?.textContent).toContain('返回小程序')
    expect(container.querySelector('[data-miniapp-settings-done="true"]')).not.toBeNull()

    // Clicking "返回小程序" exits settings cleanly
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')!.click()
    })
    expect(container.querySelector('[data-miniapp-settings-panel="true"]')).toBeNull()

    // Lossless resize via main-process command 'toggle-size-mode' keeps exact iframe DOM node
    const iframeBefore = container.querySelector('iframe')
    await act(async () => {
      fake.emitCommand('toggle-size-mode')
    })
    expect(container.querySelector('iframe')).toBe(iframeBefore)
    expect(fake.bridge.setBounds).toHaveBeenCalledWith(expect.objectContaining({
      maximized: false,
      width: expect.any(Number),
    }))

    // Main-process command 'reload' reloads iframe cleanly (increments r= query param)
    const srcBeforeReload = iframeBefore?.getAttribute('src')
    await act(async () => {
      fake.emitCommand('reload')
    })
    const iframeAfterReload = container.querySelector('iframe')
    expect(iframeAfterReload?.getAttribute('src')).not.toBe(srcBeforeReload)

    await act(async () => { root.unmount() })
  })

  it('gracefully degrades to 34px non-wrapping compact native bar on old Electron shells and supports Windows titleBarOverlay inset', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const session = makeSession({
      sessionId: 'sess-compat-1',
      sourceKind: 'local',
      display: { layout: 'compact' },
    })
    const fake = createFakeBridge()
    // Old Electron shell returns target WITHOUT resolvedChrome
    fake.setContext({
      accountKey: 'prod:11',
      windowKey: `local:prod:11:${session.extensionId}`,
      sessionId: session.sessionId,
      extensionId: session.extensionId,
      title: session.name,
      session,
    })
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
    apiMocks.callArkme.mockResolvedValue({ opened: true })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(<ArkmeMiniAppWindow />)
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const header = container.querySelector<HTMLElement>('[data-miniapp-window-header="true"]')
    expect(header?.getAttribute('data-miniapp-chrome-mode')).toBe('native')
    expect(header?.getAttribute('data-drag-active')).toBe('false')
    expect(header?.style.height).toBe('34px')
    expect(header?.style.flexWrap).toBe('nowrap')
    expect(container.querySelector('[data-miniapp-dev-badge="true"]')?.textContent).toBe('DEV')

    // Switch context to Windows unified chrome -> right padding uses env(titlebar-area-width)
    await act(async () => {
      fake.emitContextChanged({
        accountKey: 'prod:11',
        windowKey: `local:prod:11:${session.extensionId}`,
        sessionId: 'sess-compat-win',
        extensionId: session.extensionId,
        title: session.name,
        session: { ...session, sessionId: 'sess-compat-win' },
        resolvedChrome: {
          mode: 'unified-win',
          heightPx: 36,
          windowControlsOverlay: true,
        },
      })
    })
    expect(header?.getAttribute('data-miniapp-chrome-mode')).toBe('unified-win')
    expect(header?.getAttribute('data-drag-active')).toBe('true')
    expect(header?.style.height).toBe('36px')

    await act(async () => { root.unmount() })
  })

  it('handles renderer keyboard shortcuts with settings/consent guards and collapses narrow responsive headers to a single flip button', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const originalInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 420 })
    try {
      const unconfirmedSession = makeSession({
        sessionId: 'sess-consent-1',
        grantsConfirmed: false,
        permissions: [{ scope: 'storage:private', required: true, reason: '保存数据' }],
        display: { layout: 'responsive' },
      })
      const fake = createFakeBridge()
      fake.setContext({
        accountKey: 'prod:11',
        windowKey: `cloud:prod:11:${unconfirmedSession.extensionId}:`,
        sessionId: unconfirmedSession.sessionId,
        extensionId: unconfirmedSession.extensionId,
        title: unconfirmedSession.name,
        shareUrl: 'https://jotmo.cc/share/consent-still-ok',
        session: unconfirmedSession,
        resolvedChrome: { mode: 'unified-mac', heightPx: 36, trafficLightInsetPx: 76, isFullScreen: false },
      })
      ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
      apiMocks.callArkme.mockResolvedValue({ opened: true })

      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)
      await act(async () => {
        root.render(<ArkmeMiniAppWindow />)
        await new Promise(resolve => setTimeout(resolve, 20))
      })

      // During consent: commands & shortcuts are rejected, yet shareUrl remains accessible in overflow menu
      await act(async () => { fake.emitCommand('toggle-settings') })
      expect(container.querySelector('[data-miniapp-settings-panel="true"]')).toBeNull()
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-miniapp-more-menu-trigger="true"]')!.click()
      })
      expect(container.querySelector('[data-miniapp-menu-copy-link="true"]')).not.toBeNull()
      expect(container.querySelector('[data-miniapp-menu-reload="true"]')).toBeNull()

      // Switch to confirmed responsive session at narrow width (420px < 520px):
      // single flip button replaces 2-segment toggle and top reload button is tucked into overflow menu
      const confirmedSession = makeSession({
        sessionId: 'sess-narrow-resp',
        grantsConfirmed: true,
        permissions: [],
        display: { layout: 'responsive' },
      })
      await act(async () => {
        fake.emitContextChanged({
          accountKey: 'prod:11',
          windowKey: `cloud:prod:11:${confirmedSession.extensionId}:`,
          sessionId: confirmedSession.sessionId,
          extensionId: confirmedSession.extensionId,
          title: confirmedSession.name,
          session: confirmedSession,
          resolvedChrome: { mode: 'unified-mac', heightPx: 36, trafficLightInsetPx: 76, isFullScreen: false },
        })
      })
      const header = container.querySelector<HTMLElement>('[data-miniapp-window-header="true"]')
      expect(header?.getAttribute('data-miniapp-header-density')).toBe('narrow')
      expect(header?.querySelectorAll('[data-miniapp-size-btn]').length).toBe(1)
      expect(header?.querySelector('[data-miniapp-refresh-btn="true"]')).toBeNull()

      // Document keyboard shortcut Ctrl/Cmd+, opens settings; Cmd/Ctrl+R is ignored while settingsOpen is true
      const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '')
      const modInit = isMac ? { metaKey: true } : { ctrlKey: true }
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ...modInit }))
      })
      expect(container.querySelector('[data-miniapp-settings-panel="true"]')).not.toBeNull()
      const srcDuringSettings = container.querySelector('iframe')?.getAttribute('src')
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ...modInit }))
      })
      expect(container.querySelector('iframe')?.getAttribute('src')).toBe(srcDuringSettings)

      // Immediate second press from the same source closes settings without artificial throttle, then Cmd/Ctrl+R reloads iframe
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ...modInit }))
      })
      expect(container.querySelector('[data-miniapp-settings-panel="true"]')).toBeNull()
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ...modInit }))
      })
      expect(container.querySelector('iframe')?.getAttribute('src')).not.toBe(srcDuringSettings)

      await act(async () => { root.unmount() })
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
    }
  })

  it('remembers user-resized desktop size across Desktop -> Phone -> Desktop switches without phone-mode echo pollution', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const originalInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 })
    try {
      const session = makeSession({
        sessionId: 'sess-resize-memory-1',
        extensionId: 'mp-resize-memory-0000000000000001',
        display: { layout: 'responsive' },
      })
      const fake = createFakeBridge()
      let liveBounds = { width: 1096, height: 796, maximized: false, fullScreen: false }
      fake.bridge.getBounds = vi.fn(async () => ({ ...liveBounds }))
      ;(fake.bridge.setBounds as ReturnType<typeof vi.fn>).mockImplementation(async (req: { width?: number; height?: number; maximized?: boolean }) => {
        if (req.maximized === true) {
          liveBounds = { ...liveBounds, maximized: true }
        } else {
          liveBounds = {
            ...liveBounds,
            maximized: false,
            ...(req.width !== undefined ? { width: req.width } : {}),
            ...(req.height !== undefined ? { height: req.height } : {}),
          }
        }
        return true
      })
      fake.setContext({
        accountKey: 'prod:11',
        windowKey: `cloud:prod:11:${session.extensionId}:`,
        sessionId: session.sessionId,
        extensionId: session.extensionId,
        title: session.name,
        session,
        initialBounds: { width: 1096, height: 796, maximized: false },
        resolvedChrome: { mode: 'unified-mac', heightPx: 36, trafficLightInsetPx: 76, isFullScreen: false },
      })
      ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
      apiMocks.callArkme.mockResolvedValue({ opened: true })

      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)
      await act(async () => {
        root.render(<ArkmeMiniAppWindow />)
        await new Promise(resolve => setTimeout(resolve, 20))
      })

      // 1. User manually resizes the desktop window to 880x640, then immediately clicks Phone ("手机")
      liveBounds = { width: 880, height: 640, maximized: false, fullScreen: false }
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="compact"]')!.click()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(readPersistedMiniAppWideBounds(session, 'prod:11')).toEqual({ width: 880, height: 640 })
      expect(fake.bridge.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({
        width: 436,
        maximized: false,
      }))

      // 2. Programmatic/phone resize events must NEVER pollute the saved desktop size!
      liveBounds = { width: 436, height: 700, maximized: false, fullScreen: false }
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        await new Promise(resolve => setTimeout(resolve, 260))
      })
      expect(readPersistedMiniAppWideBounds(session, 'prod:11')).toEqual({ width: 880, height: 640 })

      // 3. Switching back to Desktop ("桌面") restores exact user-resized 880x640 (not 1096x796)!
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="wide"]')!.click()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(fake.bridge.setBounds).toHaveBeenLastCalledWith({
        width: 880,
        height: 640,
        maximized: false,
      })

      // 4. Maximized state while in wide mode must NOT overwrite custom desktop bounds
      liveBounds = { width: 1728, height: 1080, maximized: true, fullScreen: false }
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 520))
        window.dispatchEvent(new Event('resize'))
        await new Promise(resolve => setTimeout(resolve, 260))
      })
      expect(readPersistedMiniAppWideBounds(session, 'prod:11')).toEqual({ width: 880, height: 640 })

      await act(async () => { root.unmount() })
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
    }
  })

  it('falls back to window outerWidth/outerHeight on legacy Electron shells without bridge.getBounds()', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const origInnerW = window.innerWidth
    const origOuterW = window.outerWidth
    const origOuterH = window.outerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 940 })
    Object.defineProperty(window, 'outerWidth', { configurable: true, value: 940 })
    Object.defineProperty(window, 'outerHeight', { configurable: true, value: 680 })
    try {
      const session = makeSession({
        sessionId: 'sess-legacy-resize-1',
        extensionId: 'mp-resize-memory-0000000000000002',
        display: { layout: 'responsive' },
      })
      const fake = createFakeBridge()
      delete fake.bridge.getBounds
      fake.setContext({
        accountKey: 'prod:11',
        windowKey: `cloud:prod:11:${session.extensionId}:`,
        sessionId: session.sessionId,
        extensionId: session.extensionId,
        title: session.name,
        session,
        initialBounds: { width: 1096, height: 796, maximized: false },
        resolvedChrome: { mode: 'native', heightPx: 34 },
      })
      ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake.bridge
      apiMocks.callArkme.mockResolvedValue({ opened: true })

      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)
      await act(async () => {
        root.render(<ArkmeMiniAppWindow />)
        await new Promise(resolve => setTimeout(resolve, 20))
      })

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="compact"]')!.click()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(readPersistedMiniAppWideBounds(session, 'prod:11')).toEqual({ width: 940, height: 680 })

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="wide"]')!.click()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(fake.bridge.setBounds).toHaveBeenLastCalledWith({
        width: 940,
        height: 680,
        maximized: false,
      })

      await act(async () => { root.unmount() })
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerW })
      Object.defineProperty(window, 'outerWidth', { configurable: true, value: origOuterW })
      Object.defineProperty(window, 'outerHeight', { configurable: true, value: origOuterH })
    }
  })

  it('handles debounced wide resize, resizing back to initial default, small-screen clamped boot, getBounds rejection fallback, and beforeunload flush', async () => {
    mockAuthenticatedUser(11, 'prod')
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue(arkmeAuthStore.getSnapshot())
    const origInnerW = window.innerWidth
    const origOuterW = window.outerWidth
    const origOuterH = window.outerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 980 })
    Object.defineProperty(window, 'outerWidth', { configurable: true, value: 980 })
    Object.defineProperty(window, 'outerHeight', { configurable: true, value: 710 })
    try {
      // 1. Small-screen clamped initial boot (requested 1096x796, OS clamped to 1096x720):
      //    toggling to Phone without dragging must NOT persist clamped default as custom bounds.
      const clampedSession = makeSession({
        sessionId: 'sess-clamped-boot',
        extensionId: 'mp-resize-memory-0000000000000003',
        display: { layout: 'responsive' },
      })
      const fakeClamped = createFakeBridge()
      fakeClamped.bridge.getBounds = vi.fn(async () => ({ width: 1096, height: 720, maximized: false, fullScreen: false }))
      fakeClamped.setContext({
        accountKey: 'prod:11',
        windowKey: `cloud:prod:11:${clampedSession.extensionId}:`,
        sessionId: clampedSession.sessionId,
        extensionId: clampedSession.extensionId,
        title: clampedSession.name,
        session: clampedSession,
        initialBounds: { width: 1096, height: 796, maximized: false },
        resolvedChrome: { mode: 'unified-mac', heightPx: 36, trafficLightInsetPx: 76, isFullScreen: false },
      })
      ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fakeClamped.bridge
      apiMocks.callArkme.mockResolvedValue({ opened: true })

      const c1 = document.createElement('div')
      document.body.appendChild(c1)
      const r1 = createRoot(c1)
      await act(async () => {
        r1.render(<ArkmeMiniAppWindow />)
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      await act(async () => {
        c1.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="compact"]')!.click()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(readPersistedMiniAppWideBounds(clampedSession, 'prod:11')).toBeUndefined()
      await act(async () => { r1.unmount() })

      // 2. Debounced wide resize -> resize back to original default 1096x796 -> toggle Phone/Desktop restores 1096x796 (not stale 1200x800)
      //    + getBounds rejection falls back to renderer outerWidth/outerHeight + beforeunload flushes final bounds.
      const session2 = makeSession({
        sessionId: 'sess-debounce-and-revert',
        extensionId: 'mp-resize-memory-0000000000000004',
        display: { layout: 'responsive' },
      })
      const fake2 = createFakeBridge()
      let live2 = { width: 1096, height: 796, maximized: false, fullScreen: false }
      let rejectGetBounds = false
      fake2.bridge.getBounds = vi.fn(async () => {
        if (rejectGetBounds) throw new Error('ipc-disconnected')
        return { ...live2 }
      })
      fake2.setContext({
        accountKey: 'prod:11',
        windowKey: `cloud:prod:11:${session2.extensionId}:`,
        sessionId: session2.sessionId,
        extensionId: session2.extensionId,
        title: session2.name,
        session: session2,
        initialBounds: { width: 1096, height: 796, maximized: false },
        resolvedChrome: { mode: 'unified-mac', heightPx: 36, trafficLightInsetPx: 76, isFullScreen: false },
      })
      ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = fake2.bridge

      const c2 = document.createElement('div')
      document.body.appendChild(c2)
      const r2 = createRoot(c2)
      await act(async () => {
        r2.render(<ArkmeMiniAppWindow />)
        await new Promise(resolve => setTimeout(resolve, 20))
      })

      // Resize via debounced window resize to 1200x800
      live2 = { width: 1200, height: 800, maximized: false, fullScreen: false }
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        await new Promise(resolve => setTimeout(resolve, 260))
      })
      expect(readPersistedMiniAppWideBounds(session2, 'prod:11')).toEqual({ width: 1200, height: 800 })

      // User drags BACK to original default 1096x796: must overwrite 1200x800 (F1 regression!)
      live2 = { width: 1096, height: 796, maximized: false, fullScreen: false }
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        await new Promise(resolve => setTimeout(resolve, 260))
      })
      expect(readPersistedMiniAppWideBounds(session2, 'prod:11')).toEqual({ width: 1096, height: 796 })

      // If getBounds rejects on resize, fallback outerWidth/outerHeight (980x710) is recorded
      rejectGetBounds = true
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        await new Promise(resolve => setTimeout(resolve, 260))
      })
      expect(readPersistedMiniAppWideBounds(session2, 'prod:11')).toEqual({ width: 980, height: 710 })

      // Immediate resize + beforeunload flushes final outer size without waiting for 220ms debounce
      Object.defineProperty(window, 'outerWidth', { configurable: true, value: 910 })
      Object.defineProperty(window, 'outerHeight', { configurable: true, value: 650 })
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        window.dispatchEvent(new Event('beforeunload'))
      })
      expect(readPersistedMiniAppWideBounds(session2, 'prod:11')).toEqual({ width: 910, height: 650 })

      await act(async () => { r2.unmount() })
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerW })
      Object.defineProperty(window, 'outerWidth', { configurable: true, value: origOuterW })
      Object.defineProperty(window, 'outerHeight', { configurable: true, value: origOuterH })
    }
  })
})
