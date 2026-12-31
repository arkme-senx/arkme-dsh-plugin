// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  authSnapshot: {
    auth: { status: 'authenticated', environment: 'prod', userId: 11 } as
      | { status: 'authenticated'; environment: string; userId: number }
      | { status: 'unauthenticated' }
      | undefined,
  },
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

vi.mock('../../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => mocks.authSnapshot,
    subscribe: () => () => {},
    refresh: vi.fn().mockResolvedValue(undefined),
  },
}))

import { ArkmeMiniAppPlayerHost } from '../../src/client/ArkmeMiniAppPlayerHost.js'
import { ArkmeMiniAppPlayerModal, SUPPORTED_MAIL_HOST_ACTIONS } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { arkmeChatDirectory } from '../../src/client/chat-directory-store.js'
import { arkmeMailMiniApp } from '../../src/client/mail-miniapp-controller.js'
import {
  bindMiniAppWindowMainHost,
  buildMiniAppWindowKey,
  openMiniAppInWindowOrFallback,
  publishMiniAppHostEvent,
  subscribeMiniAppHostEvents,
  type MiniAppHostBroadcastEvent,
} from '../../src/client/miniapp-window.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'

function makeMailSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
  return {
    sessionId: 'sess-mail-1',
    sourceKind: 'cloud',
    extensionId: 'sys-mail',
    name: '即我邮箱',
    description: '官方即我邮箱系统小程序',
    version: '1.1.0',
    entry: 'index.html',
    previewUrl: 'http://127.0.0.1:45678/miniapp-preview/sess-mail-1/index.html',
    trustTier: 'system',
    systemSlug: 'mail',
    storageSchemaVersion: 1,
    grantsConfirmed: true,
    grantedPermissions: [
      { scope: 'system:mail', range: 'all' },
      { scope: 'activity:write', range: 'all' },
    ],
    permissions: [
      { scope: 'system:mail', default_range: 'all', reason: '收发即我邮箱', required: true },
      { scope: 'activity:write', default_range: 'all', reason: '记录统计', required: false },
    ],
    display: {
      theme: 'auto',
      navigation_title: '即我邮箱',
      orientation: 'auto',
      pull_to_refresh: true,
      ui_kit: 'arkme-v1',
      layout: 'responsive',
      allow_selection: true,
    },
    createdAt: Date.now(),
    ...overrides,
  }
}

function attachMockIframeWindow(iframe: HTMLIFrameElement) {
  const posted: Array<{ data: Record<string, unknown>; targetOrigin: string }> = []
  const fakeWindow = {
    postMessage: (data: Record<string, unknown>, targetOrigin: string) => {
      posted.push({ data, targetOrigin })
    },
  } as unknown as Window
  Object.defineProperty(iframe, 'contentWindow', { value: fakeWindow, configurable: true })
  return { fakeWindow, posted }
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('official Mail System MiniApp unified desktop window', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mocks.callArkme.mockReset()
    mocks.authSnapshot.auth = { status: 'authenticated', environment: 'prod', userId: 11 }
    arkmeUi.dismissMiniAppLaunch()
    localStorage.clear()
    delete (window as unknown as { arkmeMiniApp?: unknown }).arkmeMiniApp
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { arkmeMiniApp?: unknown }).arkmeMiniApp
    vi.restoreAllMocks()
  })

  it('delegates arkmeMailMiniApp.open() to unified arkmeUi.openMiniApp singleton request and gates unauthenticated state', () => {
    const openMiniAppSpy = vi.spyOn(arkmeUi, 'openMiniApp')
    const loginSpy = vi.spyOn(arkmeUi, 'openWebLoginDialog')

    arkmeMailMiniApp.open({ route: 'reply', mail_uid: 'mail_123', team_ref: 'team_abc' })
    expect(openMiniAppSpy).toHaveBeenCalledWith({
      systemSlug: 'mail',
      singleInstance: true,
      launchSource: 'mail_miniapp',
      launchParams: { route: 'reply', mail_uid: 'mail_123', team_ref: 'team_abc' },
      accountKey: 'prod:11',
    })

    mocks.authSnapshot.auth = { status: 'unauthenticated' }
    arkmeMailMiniApp.open({ route: 'home' })
    expect(loginSpy).toHaveBeenCalledTimes(1)
    expect(openMiniAppSpy).toHaveBeenCalledTimes(1)
  })

  it('uses a single per-account windowKey for Mail across all routes/team_ref and hot-delivers launch.params on focus reuse', async () => {
    const keyHome = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      systemSlug: 'mail',
      launchParams: { route: 'home' },
      singleInstance: true,
    })
    const keyTeamReply = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      systemSlug: 'mail',
      launchParams: { route: 'reply', mail_uid: 'm1', team_ref: 'team_xyz' },
      singleInstance: true,
    })
    expect(keyHome).toBe('cloud:prod:11:system:mail')
    expect(keyTeamReply).toBe(keyHome)

    let existingWindowOpen = false
    const openWindow = vi.fn().mockImplementation(async () => {
      existingWindowOpen = true
      return true
    })
    const focusExisting = vi.fn().mockImplementation(async () => existingWindowOpen)
    ;(window as unknown as { arkmeMiniApp?: unknown }).arkmeMiniApp = {
      version: 1,
      account: vi.fn().mockResolvedValue(true),
      focusExisting,
      open: openWindow,
      context: vi.fn().mockResolvedValue(null),
      active: vi.fn().mockResolvedValue(true),
      close: vi.fn().mockResolvedValue(true),
      setTitle: vi.fn().mockResolvedValue(true),
      setBounds: vi.fn().mockResolvedValue(true),
      visitStarted: vi.fn().mockResolvedValue(true),
      prefillArko: vi.fn().mockResolvedValue(true),
      onContextChanged: () => () => {},
      onInvalidated: () => () => {},
      onClosed: () => () => {},
      onPrefillArko: () => () => {},
    }

    const session = makeMailSession()
    mocks.callArkme.mockResolvedValue(session)

    const first = await openMiniAppInWindowOrFallback({
      systemSlug: 'mail',
      singleInstance: true,
      launchSource: 'mail_miniapp',
      launchParams: { route: 'home' },
      accountKey: 'prod:11',
    })
    expect(first).toEqual({ mode: 'window', reused: false, session })
    expect(openWindow).toHaveBeenCalledWith(expect.objectContaining({
      accountKey: 'prod:11',
      windowKey: 'cloud:prod:11:system:mail',
      preferredChrome: 'unified-v1',
      title: '即我邮箱',
    }))
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)

    const events: MiniAppHostBroadcastEvent[] = []
    const unsub = subscribeMiniAppHostEvents((ev) => { events.push(ev) })
    try {
      const second = await openMiniAppInWindowOrFallback({
        systemSlug: 'mail',
        singleInstance: true,
        launchSource: 'mail_miniapp',
        launchParams: { route: 'detail', mail_uid: 'mail_999', team_ref: 'team_xyz' },
        accountKey: 'prod:11',
      })
      expect(second).toEqual({ mode: 'window', reused: true })
      expect(mocks.callArkme).toHaveBeenCalledTimes(1)
      expect(focusExisting).toHaveBeenCalledWith('prod:11', 'cloud:prod:11:system:mail')
      expect(events).toContainEqual(expect.objectContaining({
        type: 'launch-params',
        accountKey: 'prod:11',
        windowKey: 'cloud:prod:11:system:mail',
        systemSlug: 'mail',
        launchParams: { route: 'detail', mail_uid: 'mail_999', team_ref: 'team_xyz' },
      }))
    } finally {
      unsub()
    }
  })

  it('renders Mail inside unified MiniApp window header, delivers live launch.params into iframe, and routes cross-window host actions safely', async () => {
    const mailSession = makeMailSession()
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as { id?: string; method?: string; type?: string } | undefined
        if (env?.method === 'mp.host.getSupportedActions') {
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, result: { ok: true, data: { actions: [] }, error: null, meta: {} } },
          })
        }
        return Promise.resolve({
          reply: { v: 1, type: 'response', id: env?.id ?? 'ready', result: { ok: true, data: {}, error: null, meta: {} } },
        })
      }
      if (op === 'miniapps.desktop.resolve-contacts-target') {
        if (params.targetKind === 'contact_world') {
          return Promise.resolve({ kind: 'contact_world', contactRef: 'contact:99', displayName: 'Alice' })
        }
        return Promise.resolve({
          kind: 'source',
          source: { sourceRef: 'direct:peer-99', kind: 'private_chat', title: 'Alice' },
        })
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          presentation="window"
          windowChrome={{ mode: 'unified-mac', heightPx: 36, trafficLightInsetPx: 78, isFullScreen: false }}
          session={mailSession}
          accountKey="prod:11"
          onClose={() => {}}
        />,
      )
    })
    await flush()

    // Uses unified window header, never legacy fixed in-window overlay, and sandbox excludes allow-same-origin
    expect(container.querySelector('[data-arkme-owned="mail-miniapp-workspace"]')).toBeNull()
    const iframe = document.body.querySelector('iframe')!
    expect(iframe).toBeTruthy()
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin')

    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    // Ready handshake flushes queued/live launch.params
    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: { __arkme_miniapp_bridge_req__: true, sessionId: mailSession.sessionId, envelope: { v: 1, type: 'ready', id: 'r1' } },
    }))
    await flush()

    publishMiniAppHostEvent({
      type: 'launch-params',
      accountKey: 'prod:11',
      windowKey: 'cloud:prod:11:system:mail',
      extensionId: '',
      systemSlug: 'mail',
      seq: Date.now() * 1000 + 10,
      updatedAt: Date.now(),
      launchParams: { route: 'compose', to: 'alice@arkme.cn' },
    })
    await flush()

    expect(mocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.update-launch-params', {
      sessionId: mailSession.sessionId,
      launchParams: { route: 'compose', to: 'alice@arkme.cn' },
    })
    expect(posted.some((m) =>
      m.data.__arkme_miniapp_launch_params__ === true &&
      m.data.sessionId === mailSession.sessionId &&
      (m.data.launchParams as Record<string, string>)?.route === 'compose' &&
      (m.data.launchParams as Record<string, string>)?.to === 'alice@arkme.cn',
    )).toBe(true)

    // Bind main host and verify cross-window navigation events from Mail window execute on matching account only
    ;(window as unknown as { arkmeMiniApp?: unknown }).arkmeMiniApp = {
      version: 1,
      account: vi.fn().mockResolvedValue(true),
      focusExisting: vi.fn().mockResolvedValue(false),
      open: vi.fn().mockResolvedValue(true),
      context: vi.fn().mockResolvedValue(null),
      active: vi.fn().mockResolvedValue(true),
      close: vi.fn().mockResolvedValue(true),
      setTitle: vi.fn().mockResolvedValue(true),
      setBounds: vi.fn().mockResolvedValue(true),
      visitStarted: vi.fn().mockResolvedValue(true),
      prefillArko: vi.fn().mockResolvedValue(true),
      onContextChanged: () => () => {},
      onInvalidated: () => () => {},
      onClosed: () => () => {},
      onPrefillArko: () => () => {},
    }
    const selectSourceSpy = vi.spyOn(arkmeUi, 'selectSource').mockImplementation(() => {})
    const showContactWorldSpy = vi.spyOn(arkmeUi, 'showContactWorld').mockImplementation(() => {})
    const showTeamWorldSpy = vi.spyOn(arkmeUi, 'showTeamWorld').mockImplementation(() => {})
    const publishDirectorySpy = vi.spyOn(arkmeChatDirectory, 'publish').mockImplementation(() => {})
    const stopMainHost = bindMiniAppWindowMainHost()
    try {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWindow,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: mailSession.sessionId,
          envelope: { v: 1, type: 'request', id: 'act-chat', method: 'mp.host.dispatchAction', params: { action: 'open_chat', payload: { user_id: 99 } } },
        },
      }))
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWindow,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: mailSession.sessionId,
          envelope: { v: 1, type: 'request', id: 'act-world', method: 'mp.host.dispatchAction', params: { action: 'open_user_world', payload: { user_id: 99 } } },
        },
      }))
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWindow,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: mailSession.sessionId,
          envelope: { v: 1, type: 'request', id: 'act-team', method: 'mp.host.dispatchAction', params: { action: 'open_team_world', payload: { team_jotmo_id: 'senguo', team_name: '森果云' } } },
        },
      }))
      await flush()

      expect(publishDirectorySpy).toHaveBeenCalled()
      expect(selectSourceSpy).toHaveBeenCalledWith(expect.objectContaining({ sourceRef: 'direct:peer-99' }))
      expect(showContactWorldSpy).toHaveBeenCalledWith(expect.objectContaining({ contactRef: 'contact:99', userId: 99, displayName: 'Alice' }))
      expect(showTeamWorldSpy).toHaveBeenCalledWith({ jotmoId: 'senguo', name: '森果云' })

      // Cross-account broadcast events MUST be ignored on the main host
      selectSourceSpy.mockClear()
      showContactWorldSpy.mockClear()
      showTeamWorldSpy.mockClear()
      const openBotSpy = vi.spyOn(arkmeUi, 'openBotConversation').mockImplementation(() => {})
      publishMiniAppHostEvent({
        type: 'open-conversation-source',
        accountKey: 'prod:999',
        source: { sourceRef: 'direct:other-acct', kind: 'private_chat', title: 'Other' } as never,
      })
      publishMiniAppHostEvent({
        type: 'open-bot-conversation',
        accountKey: 'prod:999',
        bot: { botRef: 'bot:999', name: 'OtherBot' } as never,
      })
      publishMiniAppHostEvent({
        type: 'open-contact-world',
        accountKey: 'prod:999',
        contactRef: 'contact:999',
        userId: 999,
        displayName: 'Other',
      })
      publishMiniAppHostEvent({
        type: 'open-team-world',
        accountKey: 'prod:999',
        jotmoId: 'other-team',
        name: 'OtherTeam',
      })
      expect(selectSourceSpy).not.toHaveBeenCalled()
      expect(openBotSpy).not.toHaveBeenCalled()
      expect(showContactWorldSpy).not.toHaveBeenCalled()
      expect(showTeamWorldSpy).not.toHaveBeenCalled()
    } finally {
      stopMainHost()
    }
  })

  it('supports legacy modal fallback hot-relaunch even after epoch-scale broadcast seq, skips recent.touch for mail, and closes session cleanly', async () => {
    const mailSession = makeMailSession({ sessionId: 'sess-mail-modal-1' })
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.open') return Promise.resolve(mailSession)
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as { id?: string } | undefined
        return Promise.resolve({
          reply: { v: 1, type: 'response', id: env?.id ?? 'ready', result: { ok: true, data: {}, error: null, meta: {} } },
        })
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerHost />)
    })
    await flush()

    await act(async () => {
      arkmeMailMiniApp.open({ route: 'home' })
    })
    await flush()

    expect(mocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.open', expect.objectContaining({
      systemSlug: 'mail',
      launchParams: { route: 'home' },
    }), expect.anything())
    expect(mocks.callArkme).not.toHaveBeenCalledWith('miniapps.recent.touch', expect.anything())

    const iframe = document.body.querySelector('iframe')!
    expect(iframe).toBeTruthy()
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: { __arkme_miniapp_bridge_req__: true, sessionId: mailSession.sessionId, envelope: { v: 1, type: 'ready', id: 'm-r1' } },
    }))
    await flush()

    // Apply an epoch-scale broadcast seq first, then trigger small-revision modal hot-relaunch
    await act(async () => {
      publishMiniAppHostEvent({
        type: 'launch-params',
        accountKey: 'prod:11',
        windowKey: 'cloud:prod:11:system:mail',
        extensionId: '',
        systemSlug: 'mail',
        seq: Date.now() * 1000 + 50,
        updatedAt: Date.now(),
        launchParams: { route: 'settings' },
      })
    })
    await flush()

    await act(async () => {
      arkmeMailMiniApp.open({ route: 'detail', mail_uid: 'mail_hot_2' })
    })
    await flush()

    // Must reuse existing modal (no second desktop.open) AND still deliver detail route despite prior epoch seq
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'miniapps.desktop.open')).toHaveLength(1)
    expect(posted.some((m) =>
      m.data.__arkme_miniapp_launch_params__ === true &&
      (m.data.launchParams as Record<string, string>)?.route === 'detail' &&
      (m.data.launchParams as Record<string, string>)?.mail_uid === 'mail_hot_2',
    )).toBe(true)

    await act(async () => {
      root.render(<div />)
    })
    await flush()
    expect(mocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.close', expect.objectContaining({
      sessionId: mailSession.sessionId,
    }))
  })

  it('handles attachment picker cancel, preview_attachment Electron external handoff vs browser block, and open_beans_topup lifecycle', async () => {
    const mailSession = makeMailSession({ sessionId: 'sess-mail-act-1' })
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as { id?: string; method?: string; params?: { action?: string } } | undefined
        if (env?.method === 'mp.data.mail.query' && env?.params?.action === 'attachment/preview-url') {
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, result: { ok: true, data: { url: 'https://cdn.example.com/signed.pdf' }, error: null, meta: {} } },
          })
        }
        return Promise.resolve({
          reply: { v: 1, type: 'response', id: env?.id ?? 'r', result: { ok: true, data: {}, error: null, meta: {} } },
        })
      }
      return Promise.resolve({})
    })

    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          presentation="window"
          session={mailSession}
          accountKey="prod:11"
          onClose={() => {}}
        />,
      )
    })
    await flush()

    const iframe = container.querySelector('iframe')!
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeTruthy()
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {
      fileInput.dispatchEvent(new Event('cancel'))
    })
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    // 1. Attachment picker cancellation resolves cleanly with status: 'cancelled'
    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: {
        __arkme_miniapp_bridge_req__: true,
        sessionId: mailSession.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'pick-cancel-1',
          method: 'mp.host.dispatchAction',
          params: { action: 'pick_and_upload_attachment', payload: { max_count: 3 } },
        },
      },
    }))
    // 2. preview_attachment in Electron window treats setWindowOpenHandler null return as executed (no false popup-blocked failure)
    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: {
        __arkme_miniapp_bridge_req__: true,
        sessionId: mailSession.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'preview-electron-1',
          method: 'mp.host.dispatchAction',
          params: { action: 'preview_attachment', payload: { mail_uid: 'm1', file_uid: 'f1' } },
        },
      },
    }))
    // 3. open_beans_topup settles cleanly on unmount
    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: {
        __arkme_miniapp_bridge_req__: true,
        sessionId: mailSession.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'beans-1',
          method: 'mp.host.dispatchAction',
          params: { action: 'open_beans_topup', payload: {} },
        },
      },
    }))
    await flush()

    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith('https://cdn.example.com/signed.pdf', '_blank')
    const pickReply = posted.find((m) => (m.data.reply as { id?: string })?.id === 'pick-cancel-1')?.data.reply as
      | { result?: { data?: { status?: string; items?: unknown[] } } }
      | undefined
    expect(pickReply?.result?.data).toEqual({ status: 'cancelled', items: [] })

    const previewReply = posted.find((m) => (m.data.reply as { id?: string })?.id === 'preview-electron-1')?.data.reply as
      | { result?: { data?: { status?: string } } }
      | undefined
    expect(previewReply?.result?.data).toEqual({ status: 'executed' })
  })

  it('never exposes Mail host actions to non-mail community MiniApps', async () => {
    const communitySession = makeMailSession({
      sessionId: 'sess-community-1',
      extensionId: 'mp-11111111111111111111111111111111',
      name: '社区小程序',
      trustTier: 'community',
      systemSlug: undefined,
      permissions: [],
      grantedPermissions: [],
    })
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as { id?: string; method?: string } | undefined
        if (env?.method === 'mp.host.getSupportedActions') {
          return Promise.resolve({
            reply: { v: 1, type: 'response', id: env.id, result: { ok: true, data: { actions: [] }, error: null, meta: {} } },
          })
        }
        return Promise.resolve({
          reply: { v: 1, type: 'response', id: env?.id, result: { ok: true, data: { status: 'unsupported' }, error: null, meta: {} } },
        })
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          presentation="window"
          session={communitySession}
          accountKey="prod:11"
          onClose={() => {}}
        />,
      )
    })
    await flush()

    const iframe = container.querySelector('iframe')!
    const { fakeWindow, posted } = attachMockIframeWindow(iframe)

    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: {
        __arkme_miniapp_bridge_req__: true,
        sessionId: communitySession.sessionId,
        envelope: { v: 1, type: 'request', id: 'comm-actions', method: 'mp.host.getSupportedActions' },
      },
    }))
    window.dispatchEvent(new MessageEvent('message', {
      source: fakeWindow,
      data: {
        __arkme_miniapp_bridge_req__: true,
        sessionId: communitySession.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'comm-open-chat',
          method: 'mp.host.dispatchAction',
          params: { action: 'open_chat', payload: { user_id: 99 } },
        },
      },
    }))
    await flush()

    const actionsReply = posted.find((m) => (m.data.reply as { id?: string })?.id === 'comm-actions')?.data.reply as
      | { result?: { data?: { actions?: string[] } } }
      | undefined
    expect(actionsReply?.result?.data?.actions).toEqual([])
    expect(SUPPORTED_MAIL_HOST_ACTIONS.some((a) => actionsReply?.result?.data?.actions?.includes(a))).toBe(false)
    expect(mocks.callArkme).not.toHaveBeenCalledWith('miniapps.desktop.resolve-contacts-target', expect.anything(), expect.anything())
  })
})
