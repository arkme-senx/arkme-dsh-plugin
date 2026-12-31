// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeContactsMiniAppWorkspace } from '../../src/client/ArkmeContactsMiniAppWorkspace.js'
import { ArkmeConversationMiniAppStrip } from '../../src/client/ArkmeConversationMiniAppStrip.js'
import { ArkmeMiniAppPlayerModal, SUPPORTED_MAIL_HOST_ACTIONS } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
  commonGroupsMiniAppDismissedStorageKey,
  commonGroupsMiniAppEnvironment,
  handleMiniAppInstalledOrGranted,
} from '../../src/client/common-groups-miniapp-config.js'
import { publishMiniAppHostEvent, subscribeMiniAppHostEvents } from '../../src/client/miniapp-window.js'
import { calendarMiniAppEnvironment } from '../../src/client/calendar-miniapp-config.js'
import { chatImportMiniAppEnvironment } from '../../src/client/chat-import-miniapp-config.js'
import { resolveStatisticsMiniAppExtensionId, statisticsMiniAppEnvironment } from '../../src/client/statistics-miniapp-config.js'
import { teamAiMiniAppEnvironment } from '../../src/client/team-ai-miniapp-config.js'
import { teamIntakeMiniAppEnvironment } from '../../src/client/team-intake-miniapp-config.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  openBotConversation: vi.fn(),
  selectSource: vi.fn(),
  clearContactsTab: vi.fn(),
  openMiniAppInWindowOrFallback: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

vi.mock('../../src/client/ArkmeCloseButton.js', () => ({
  ArkmeCloseButton: ({ onClick, ...props }: { onClick?: () => void; [key: string]: unknown }) => (
    <button type="button" onClick={onClick} aria-label={String(props['aria-label'] ?? 'close')}>×</button>
  ),
}))

vi.mock('../../src/client/ArkmeNoteDetails.js', () => ({
  ArkmeTimelineDetailDrawer: ({ item, onClose }: { item: { uid?: string; title?: string }; onClose: () => void }) => (
    <div data-mock-record-drawer={item.uid ?? ''}>
      <span>{item.title ?? item.uid ?? 'record'}</span>
      <button type="button" onClick={onClose}>关闭详情</button>
    </div>
  ),
}))

vi.mock('../../src/client/ArkmeCallDetailDrawer.js', () => ({
  ArkmeCallDetailDrawer: ({ callRef, onClose }: { callRef: string; onClose: () => void }) => (
    <div data-mock-call-drawer={callRef}>
      <span>{callRef}</span>
      <button type="button" onClick={onClose}>关闭通话</button>
    </div>
  ),
}))

vi.mock('../../src/client/ArkmeFloatingArkoCompanion.js', () => ({
  ArkmeFloatingArkoCompanion: () => null,
  trackDesktopMiniAppOverlayMount: () => () => undefined,
}))

vi.mock('../../src/client/redesign/contacts/contacts-tab-store.js', () => ({
  arkmeContactsTab: {
    clear: mocks.clearContactsTab,
  },
}))

vi.mock('../../src/client/miniapp-window.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/miniapp-window.js')>()
  return {
    ...actual,
    openMiniAppInWindowOrFallback: mocks.openMiniAppInWindowOrFallback,
  }
})

vi.mock('../../src/client/ui-controller.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/ui-controller.js')>()
  return {
    ...actual,
    arkmeUi: {
      ...actual.arkmeUi,
      openBotConversation: mocks.openBotConversation,
      selectSource: mocks.selectSource,
    },
  }
})

function makeSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
  return {
    sessionId: 'sess-gov-a',
    sourceKind: 'cloud',
    extensionId: 'mp-0123456789abcdef0123456789abcdef',
    name: '治理验证小程序',
    description: 'test',
    version: '1.0.0',
    entry: 'index.html',
    previewUrl: 'http://127.0.0.1:45678/miniapp-preview/sess-gov-a/index.html',
    storageSchemaVersion: 1,
    grantsConfirmed: true,
    permissions: [
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取快记' },
      { scope: 'call:read', required: false, default_range: 'all', reason: '读取通话' },
      { scope: 'notification:send', required: false, default_range: 'all', reason: '发送提醒' },
    ],
    grantedPermissions: [
      { scope: 'record:read', range: 'all' },
      { scope: 'call:read', range: 'all' },
    ],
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

async function flush(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('W3-S2b MiniApp player governance & scoped workspace regressions', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mocks.callArkme.mockReset()
    mocks.openBotConversation.mockReset()
    mocks.selectSource.mockReset()
    mocks.clearContactsTab.mockReset()
    mocks.openMiniAppInWindowOrFallback.mockReset()
    document.body.removeAttribute('data-ds-dark-theme')
    localStorage.clear()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('binds handleRejectConfirmation strictly to the originating callSessionId and prevents cross-session reply leaks', async () => {
    let resolveDecline!: () => void
    const declinePromise = new Promise<void>((resolve) => { resolveDecline = resolve })
    const sessionA = makeSession({ sessionId: 'sess-gov-a' })
    const sessionB = makeSession({ sessionId: 'sess-gov-b', previewUrl: 'http://127.0.0.1:45678/miniapp-preview/sess-gov-b/index.html' })

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge' && (params.envelope as { id?: string })?.id === 'notif-req-1') {
        return Promise.resolve({
          requiresConfirmation: true,
          confirmation: {
            kind: 'notification_permission',
            token: 'tok-notif-a',
            title: '允许通知',
            summary: '需要发送提醒',
            isDestructive: false,
          },
        })
      }
      if (op === 'miniapps.desktop.bridge' && (params.envelope as { id?: string })?.id === 'del-req-1') {
        return Promise.resolve({
          requiresConfirmation: true,
          confirmation: {
            kind: 'dangerous_action',
            token: 'tok-del-a',
            title: '确认删除',
            summary: '不可撤销操作',
            isDestructive: true,
          },
        })
      }
      if (op === 'miniapps.desktop.notification-decline') {
        return declinePromise
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={sessionA} onClose={() => {}} />)
    })
    const iframeA = document.body.querySelector('iframe')!
    const winA = attachMockIframeWindow(iframeA)

    // 1. Standard dangerous action reject explicitly carries sessionId="sess-gov-a".
    dispatchFromIframe(winA.fakeWindow, {
      __arkme_miniapp_bridge_req__: true,
      sessionId: 'sess-gov-a',
      envelope: { v: 1, type: 'request', id: 'del-req-1', method: 'mp.data.arrangement.delete' },
    })
    await flush()
    const cancelBtn = Array.from(document.body.querySelectorAll('[data-miniapp-confirm="true"] button'))
      .find((b) => b.textContent?.includes('取消')) as HTMLButtonElement
    expect(cancelBtn).toBeDefined()
    await act(async () => { cancelBtn.click() })
    expect(winA.posted.some((m) =>
      m.data.sessionId === 'sess-gov-a'
      && (m.data.reply as { id?: string; result?: { error?: { code?: string } } })?.id === 'del-req-1'
      && (m.data.reply as { result?: { error?: { code?: string } } })?.result?.error?.code === 'confirmation_rejected',
    )).toBe(true)

    // 2. Notification decline binds sessionId="sess-gov-a" and does NOT leak reply into sessionB after switch.
    dispatchFromIframe(winA.fakeWindow, {
      __arkme_miniapp_bridge_req__: true,
      sessionId: 'sess-gov-a',
      envelope: { v: 1, type: 'request', id: 'notif-req-1', method: 'mp.notification.requestPermission' },
    })
    await flush()
    const declineBtn = Array.from(document.body.querySelectorAll('[data-miniapp-confirm="true"] button'))
      .find((b) => b.textContent?.includes('暂不开启')) as HTMLButtonElement
    expect(declineBtn).toBeDefined()
    await act(async () => { declineBtn.click() })
    expect(mocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.notification-decline', {
      sessionId: 'sess-gov-a',
      confirmationToken: 'tok-notif-a',
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={sessionB} onClose={() => {}} />)
    })
    const iframeB = document.body.querySelector('iframe')!
    const winB = attachMockIframeWindow(iframeB)
    resolveDecline()
    await flush()
    expect(winB.posted.some((m) => (m.data.reply as { id?: string })?.id === 'notif-req-1')).toBe(false)
  })

  it('triggers handleMiniAppInstalledOrGranted sync event on one-time social and single-card consent confirmation', async () => {
    const events: Array<{ accountKey?: string; extensionId?: string; action?: string }> = []
    const onChanged = (e: Event) => { events.push((e as CustomEvent).detail) }
    window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
    try {
      const accountKey = 'prod:101'
      localStorage.setItem(commonGroupsMiniAppDismissedStorageKey(accountKey), '1')
      const socialSession = makeSession({
        sessionId: 'sess-social-sync',
        extensionId: COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
        grantsConfirmed: false,
        isPublic: true,
        openPlanMode: 'one_time_social',
        singleCardBaseGrants: [{ scope: 'storage:private', range: 'created_by_app' }],
      })
      mocks.callArkme.mockResolvedValue({ ...socialSession, grantsConfirmed: true, grantedPermissions: socialSession.singleCardBaseGrants! })

      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={socialSession} accountKey={accountKey} onClose={() => {}} />)
      })
      const socialBtn = document.body.querySelector('[data-miniapp-one-time-social-confirm="true"]') as HTMLButtonElement
      await act(async () => { socialBtn.click() })
      await flush()
      expect(localStorage.getItem(commonGroupsMiniAppDismissedStorageKey(accountKey))).toBeNull()
      expect(events).toContainEqual({
        accountKey,
        extensionId: COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
        action: 'installed',
      })

      events.length = 0
      const singleSession = makeSession({
        sessionId: 'sess-single-sync',
        extensionId: 'mp-dddddddddddddddddddddddddddddddd',
        grantsConfirmed: false,
        isPublic: true,
        openPlanMode: 'single_card',
        singleCardBaseGrants: [{ scope: 'record:read', range: 'all' }],
      })
      mocks.callArkme.mockResolvedValue({ ...singleSession, grantsConfirmed: true, grantedPermissions: singleSession.singleCardBaseGrants! })
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={singleSession} accountKey={accountKey} onClose={() => {}} />)
      })
      const singleBtn = document.body.querySelector('[data-miniapp-single-card-approve="true"]') as HTMLButtonElement
      await act(async () => { singleBtn.click() })
      await flush()
      expect(events).toContainEqual({
        accountKey,
        extensionId: 'mp-dddddddddddddddddddddddddddddddd',
        action: 'installed',
      })
    } finally {
      window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
    }
  })

  it('unifies evidence drawer across bridge_event, ui_open, and call with Escape, sublayer attr, and race cancellation', async () => {
    const onClose = vi.fn()
    const session = makeSession()
    const deferredByUid = new Map<string, { resolve: (v: unknown) => void; signal?: AbortSignal }>()

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'miniapps.desktop.bridge' && (params.envelope as { id?: string })?.id === 'ev-bridge-1') {
        return Promise.resolve({
          openEvidenceRecordUid: 'rec-1',
          reply: { v: 1, type: 'response', id: 'ev-bridge-1', result: { ok: true, data: {} } },
        })
      }
      if (op === 'miniapps.desktop.bridge' && (params.envelope as { method?: string })?.method === 'mp.data.record.batchGet') {
        return Promise.resolve({
          reply: { result: { ok: true, data: { items: [] } } },
        })
      }
      if (op === 'record.app.detail') {
        const uid = String(params.recordUid)
        return new Promise((resolve) => {
          deferredByUid.set(uid, { resolve, ...(signal ? { signal } : {}) })
        })
      }
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={onClose} />)
    })
    const shell = document.body.querySelector('[data-miniapp-player="desktop"]')!
    const iframe = document.body.querySelector('iframe')!
    const win = attachMockIframeWindow(iframe)

    // 1. Trigger bridge_event record evidence -> rec-1
    dispatchFromIframe(win.fakeWindow, {
      __arkme_miniapp_bridge_req__: true,
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'ev-bridge-1', method: 'mp.data.entity.detail' },
    })
    await flush()
    expect(shell.getAttribute('data-arkme-miniapp-sublayer')).toBe('true')
    expect(document.body.querySelector('[data-arkme-miniapp-evidence-drawer="record"]')?.getAttribute('data-arkme-miniapp-evidence-source')).toBe('bridge_event')

    // 2. Race ui_open record evidence -> rec-2 cancels rec-1
    dispatchFromIframe(win.fakeWindow, {
      __arkme_miniapp_ui_req__: true,
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'ev-ui-2', method: 'mp.ui.openEvidence', params: { kind: 'record', uid: 'rec-2' } },
    })
    await flush()
    expect(deferredByUid.get('rec-1')?.signal?.aborted).toBe(true)
    expect(document.body.querySelector('[data-arkme-miniapp-evidence-drawer="record"]')?.getAttribute('data-arkme-miniapp-evidence-source')).toBe('ui_open')

    // Late rec-1 resolution must NOT overwrite rec-2
    await act(async () => {
      deferredByUid.get('rec-1')?.resolve({ uid: 'rec-1', title: 'Stale Rec 1' })
      deferredByUid.get('rec-2')?.resolve({ uid: 'rec-2', title: 'Fresh Rec 2' })
    })
    await flush()
    expect(document.body.querySelector('[data-mock-record-drawer="rec-2"]')).not.toBeNull()
    expect(document.body.querySelector('[data-mock-record-drawer="rec-1"]')).toBeNull()

    // Escape closes evidence drawer without closing modal
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[data-arkme-miniapp-evidence-drawer]')).toBeNull()
    expect(shell.getAttribute('data-arkme-miniapp-sublayer')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // 3. Call evidence drawer sets sublayer and closes on Escape
    dispatchFromIframe(win.fakeWindow, {
      __arkme_miniapp_ui_req__: true,
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'ev-call-1', method: 'mp.ui.openEvidence', params: { kind: 'call', uid: 'call-9' } },
    })
    await flush()
    expect(shell.getAttribute('data-arkme-miniapp-sublayer')).toBe('true')
    expect(document.body.querySelector('[data-mock-call-drawer="call-9"]')).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[data-arkme-miniapp-evidence-drawer]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // 4. Delegated scope denial for non-all record:read hides retry button
    const scopedSession = makeSession({
      sessionId: 'sess-scoped-ev',
      grantedPermissions: [{ scope: 'record:read', range: 'created_by_app' }],
    })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={scopedSession} onClose={onClose} />)
    })
    const scopedIframe = document.body.querySelector('iframe')!
    const scopedWin = attachMockIframeWindow(scopedIframe)
    dispatchFromIframe(scopedWin.fakeWindow, {
      __arkme_miniapp_ui_req__: true,
      sessionId: 'sess-scoped-ev',
      envelope: { v: 1, type: 'request', id: 'ev-denied-1', method: 'mp.ui.openEvidence', params: { kind: 'record', uid: 'rec-secret' } },
    })
    await flush()
    expect(document.body.textContent).toContain('该记录不在当前小程序的授权范围内')
    expect(document.body.querySelector('[data-arkme-miniapp-evidence-retry="true"]')).toBeNull()
  })

  it('keeps window message and document keydown listeners stable across UI toggles', async () => {
    const winAdd = vi.spyOn(window, 'addEventListener')
    const winRemove = vi.spyOn(window, 'removeEventListener')
    const docAdd = vi.spyOn(document, 'addEventListener')
    const docRemove = vi.spyOn(document, 'removeEventListener')

    mocks.callArkme.mockImplementation((op: string) => {
      if (op === 'miniapps.notifications.rules.list') {
        return Promise.resolve({ rules: [], dailySentToday: 0, dailyQuota: 12 })
      }
      return Promise.resolve({})
    })
    const session = makeSession()
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
    })

    const count = (spy: ReturnType<typeof vi.spyOn>, type: string) =>
      spy.mock.calls.filter((call) => call[0] === type).length

    expect(count(winAdd, 'message')).toBe(1)
    expect(count(winRemove, 'message')).toBe(0)
    expect(count(docAdd, 'keydown')).toBe(1)
    expect(count(docRemove, 'keydown')).toBe(0)

    const devBtn = document.body.querySelector('[data-miniapp-dev-preview-toggle="true"]') as HTMLButtonElement
    const settingsBtn = document.body.querySelector('[data-miniapp-settings-toggle="true"]') as HTMLButtonElement
    await act(async () => { devBtn.click() })
    await act(async () => { settingsBtn.click() })
    await act(async () => { settingsBtn.click() })
    const auditTab = document.body.querySelector('[data-miniapp-drawer-tab="audit"]') as HTMLButtonElement | null
    if (auditTab) await act(async () => { auditTab.click() })
    await act(async () => { devBtn.click() })

    expect(count(winAdd, 'message')).toBe(1)
    expect(count(winRemove, 'message')).toBe(0)
    expect(count(docAdd, 'keydown')).toBe(1)
    expect(count(docRemove, 'keydown')).toBe(0)
  })

  it('shares workspace bridge logic cleanly and never coerces invalid/zero bot_id to "0" in Contacts or Mail', async () => {
    const resolveCalls: Array<Record<string, unknown>> = []
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.open-system') {
        const slug = String(params.systemSlug)
        return Promise.resolve({
          sessionId: `sid-${slug}`,
          sourceKind: 'cloud',
          extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          name: slug,
          version: '2.0.0',
          previewUrl: `http://127.0.0.1:41000/${slug}/index.html`,
          grantsConfirmed: true,
          permissions: [],
          grantedPermissions: [],
          createdAt: Date.now(),
        })
      }
      if (op === 'miniapps.desktop.bridge') {
        return Promise.resolve({ reply: { v: 1, type: 'response', id: 'ready-1', result: { ok: true, data: {} } } })
      }
      if (op === 'miniapps.desktop.resolve-contacts-target') {
        resolveCalls.push(params)
        return Promise.resolve({ kind: 'bot', bot: { botId: 42, name: 'Bot' } })
      }
      return Promise.resolve({})
    })

    // 1. Contacts workspace: bot_id boundaries, spoofed source guard, lifecycle.pause/resume
    await act(async () => {
      root.render(<ArkmeContactsMiniAppWorkspace accountKey="prod:101" active />)
    })
    await flush()
    const contactsIframe = container.querySelector('iframe')!
    const contactsWin = attachMockIframeWindow(contactsIframe)

    // Spoofed iframe source is rejected
    dispatchFromIframe({}, {
      __arkme_miniapp_bridge_req__: true,
      sessionId: 'sid-contacts',
      envelope: { v: 1, type: 'request', id: 'spoof-1', method: 'mp.host.dispatchAction', params: { action: 'open_chat', payload: { chat_kind: 'bot', bot_id: 99 } } },
    })
    await flush()
    expect(resolveCalls).toHaveLength(0)

    // Ready enables pause/resume events
    dispatchFromIframe(contactsWin.fakeWindow, {
      __arkme_miniapp_bridge_req__: true,
      sessionId: 'sid-contacts',
      envelope: { v: 1, type: 'ready', id: 'ready-1' },
    })
    await flush()
    await act(async () => {
      root.render(<ArkmeContactsMiniAppWorkspace accountKey="prod:101" active={false} />)
    })
    await flush()
    expect(contactsWin.posted.some((m) => (m.data.reply as { event?: string })?.event === 'lifecycle.pause')).toBe(true)

    for (const [idx, badBotId] of [undefined, null, '', '   ', 0, '0', '000', -3].entries()) {
      dispatchFromIframe(contactsWin.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: 'sid-contacts',
        envelope: {
          v: 1, type: 'request', id: `bad-bot-${idx}`, method: 'mp.host.dispatchAction',
          params: { action: 'open_chat', payload: { chat_kind: 'bot', bot_id: badBotId } },
        },
      })
    }
    for (const [idx, validBotId] of [42, '00042', '9007199254740993'].entries()) {
      dispatchFromIframe(contactsWin.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: 'sid-contacts',
        envelope: {
          v: 1, type: 'request', id: `good-bot-${idx}`, method: 'mp.host.dispatchAction',
          params: { action: 'open_chat', payload: { chat_kind: 'bot', bot_id: validBotId } },
        },
      })
    }
    await flush()
    expect(resolveCalls.slice(0, 8).every((c) => !('botId' in c))).toBe(true)
    expect(resolveCalls[8]?.botId).toBe('42')
    expect(resolveCalls[9]?.botId).toBe('00042')
    expect(resolveCalls[10]?.botId).toBe('9007199254740993')

    // 2. Mail system MiniApp inside unified ArkmeMiniAppPlayerModal: supported actions, bad bot_id omitted, exact string bot_id preserved
    resolveCalls.length = 0
    const mailSession = makeSession({
      sessionId: 'sid-mail',
      extensionId: 'sys-mail',
      name: '即我邮箱',
      trustTier: 'system',
      systemSlug: 'mail',
      grantsConfirmed: true,
      permissions: [{ scope: 'system:mail', default_range: 'all', reason: '收发即我邮箱', required: true }],
      grantedPermissions: [{ scope: 'system:mail', range: 'all' }],
      display: { layout: 'responsive', theme: 'auto', navigation_title: '即我邮箱' },
    })
    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.bridge') {
        const env = params.envelope as { id?: string; method?: string } | undefined
        if (env?.method === 'mp.host.getSupportedActions') {
          return Promise.resolve({ reply: { v: 1, type: 'response', id: env.id ?? 'actions-1', result: { ok: true, data: { actions: [] }, error: null, meta: {} } } })
        }
        return Promise.resolve({ reply: { v: 1, type: 'response', id: env?.id ?? 'ready-1', result: { ok: true, data: {}, error: null, meta: {} } } })
      }
      if (op === 'miniapps.desktop.resolve-contacts-target') {
        resolveCalls.push(params)
        return Promise.resolve({ kind: 'bot', bot: { botRef: 'bot:42', botId: 42, name: 'Bot' } })
      }
      return Promise.resolve({})
    })
    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          presentation="window"
          session={mailSession}
          accountKey="prod:101"
          onClose={() => {}}
        />,
      )
    })
    await flush()
    const mailIframe = container.querySelector('iframe')!
    const mailWin = attachMockIframeWindow(mailIframe)

    dispatchFromIframe(mailWin.fakeWindow, {
      __arkme_miniapp_bridge_req__: true,
      sessionId: 'sid-mail',
      envelope: { v: 1, type: 'request', id: 'actions-1', method: 'mp.host.getSupportedActions' },
    })
    for (const [idx, badBotId] of ['0', '000', 0].entries()) {
      dispatchFromIframe(mailWin.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: 'sid-mail',
        envelope: {
          v: 1, type: 'request', id: `mail-bad-bot-${idx}`, method: 'mp.host.dispatchAction',
          params: { action: 'open_chat', payload: { chat_kind: 'bot', bot_id: badBotId } },
        },
      })
    }
    for (const [idx, validBotId] of ['00042', '9007199254740993', 42].entries()) {
      dispatchFromIframe(mailWin.fakeWindow, {
        __arkme_miniapp_bridge_req__: true,
        sessionId: 'sid-mail',
        envelope: {
          v: 1, type: 'request', id: `mail-good-bot-${idx}`, method: 'mp.host.dispatchAction',
          params: { action: 'open_chat', payload: { chat_kind: 'bot', bot_id: validBotId } },
        },
      })
    }
    await flush()
    expect(mailWin.posted.some((m) => {
      const reply = m.data.reply as { id?: string; result?: { data?: { actions?: string[] } } }
      return reply?.id === 'actions-1' && reply.result?.data?.actions?.length === SUPPORTED_MAIL_HOST_ACTIONS.length
    })).toBe(true)
    expect(resolveCalls.slice(0, 3).every((c) => !('botId' in c))).toBe(true)
    expect(resolveCalls[3]?.botId).toBe('00042')
    expect(resolveCalls[4]?.botId).toBe('9007199254740993')
    expect(resolveCalls[5]?.botId).toBe('42')

    await act(async () => { root.render(<div />) })
  })

  it('broadcasts grant invalidation across windows with account filtering and keeps fallback player mounted during strip refresh', async () => {
    const extId = 'mp-12121212121212121212121212121212'
    const broadcastEvents: Array<Record<string, unknown>> = []
    const unsub = subscribeMiniAppHostEvents((ev) => {
      if (ev.type === 'conversation-miniapps-changed') broadcastEvents.push(ev)
    })
    try {
      handleMiniAppInstalledOrGranted(extId, 'prod:101')
      expect(broadcastEvents).toContainEqual({
        type: 'conversation-miniapps-changed',
        accountKey: 'prod:101',
        extensionId: extId,
        action: 'installed',
      })
    } finally {
      unsub()
    }

    let resolveCalls = 0
    let resolveMode: 'ok' | 'reject' | 'delay' = 'ok'
    let releaseDelayed!: (v: unknown) => void
    const destroyCalls: string[] = []
    const socialFallbackSession = makeSession({
      sessionId: 'sess-strip-social',
      extensionId: extId,
      grantsConfirmed: false,
      isPublic: true,
      openPlanMode: 'one_time_social',
      singleCardBaseGrants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    const singleFallbackSession = makeSession({
      sessionId: 'sess-strip-single',
      extensionId: extId,
      grantsConfirmed: false,
      isPublic: true,
      openPlanMode: 'single_card',
      singleCardBaseGrants: [{ scope: 'record:read', range: 'all' }],
    })

    mocks.callArkme.mockImplementation((op: string, params: Record<string, unknown>) => {
      if (op === 'miniapps.conversation.resolve') {
        resolveCalls += 1
        if (resolveMode === 'reject') return Promise.reject(new Error('transient refresh error'))
        if (resolveMode === 'delay') {
          return new Promise((resolve) => { releaseDelayed = resolve })
        }
        return Promise.resolve({
          items: [{
            extensionId: extId,
            name: '协同工具',
            iconRef: '',
            presentation: 'fullscreen',
            sheetExpandable: false,
            badgeCount: 0,
          }],
        })
      }
      if (op === 'miniapps.desktop.grant') {
        const sid = String(params.sessionId)
        const base = sid === 'sess-strip-social' ? socialFallbackSession : singleFallbackSession
        return Promise.resolve({ ...base, grantsConfirmed: true, grantedPermissions: base.singleCardBaseGrants! })
      }
      if (op === 'miniapps.desktop.destroy-session') {
        destroyCalls.push(String(params.sessionId))
        return Promise.resolve({})
      }
      return Promise.resolve({})
    })

    // Render strip in a group conversation (no default official common_groups chip) so transient empty items truly test fallback persistence.
    await act(async () => {
      root.render(
        <ArkmeConversationMiniAppStrip
          accountKey="prod:101"
          kind="group"
          sourceRef="group-ref-1"
          active
          onOpenSidebar={() => {}}
        />,
      )
    })
    await flush()
    expect(resolveCalls).toBe(1)

    // Cross-window event for a different account must be ignored.
    await act(async () => {
      publishMiniAppHostEvent({ type: 'conversation-miniapps-changed', accountKey: 'prod:999', extensionId: extId, action: 'installed' })
    })
    await flush()
    expect(resolveCalls).toBe(1)

    // Cross-window event for the same account triggers refresh.
    await act(async () => {
      publishMiniAppHostEvent({ type: 'conversation-miniapps-changed', accountKey: 'prod:101', extensionId: extId, action: 'installed' })
    })
    await flush()
    expect(resolveCalls).toBe(2)

    // 1. One-time social consent inside fallback modal while strip re-fetch fails: modal MUST remain mounted.
    mocks.openMiniAppInWindowOrFallback.mockResolvedValueOnce({ mode: 'modal', session: socialFallbackSession })
    const chip1 = container.querySelector(`[data-arkme-conversation-miniapp-chip="${extId}"]`) as HTMLButtonElement
    expect(chip1).not.toBeNull()
    await act(async () => { chip1.click() })
    await flush()
    expect(document.body.querySelector('[data-miniapp-one-time-social="true"]')).not.toBeNull()

    resolveMode = 'reject'
    const socialBtn = document.body.querySelector('[data-miniapp-one-time-social-confirm="true"]') as HTMLButtonElement
    await act(async () => { socialBtn.click() })
    await flush()
    expect(resolveCalls).toBe(3)
    expect(document.body.querySelector('[data-miniapp-player="desktop"]')).not.toBeNull()
    expect(document.body.querySelector('[data-miniapp-one-time-social="true"]')).toBeNull()
    expect(document.body.querySelector('iframe')).not.toBeNull()
    expect(destroyCalls).toHaveLength(0)

    // Close fallback modal cleanly
    const closeBtn1 = document.body.querySelector('button[aria-label="关闭小程序体验"]') as HTMLButtonElement
    await act(async () => { closeBtn1.click() })
    await flush()
    expect(destroyCalls).toEqual(['sess-strip-social'])

    // 2. Single-card consent inside fallback modal while strip re-fetch is delayed: modal MUST remain mounted.
    resolveMode = 'ok'
    await act(async () => {
      publishMiniAppHostEvent({ type: 'conversation-miniapps-changed', accountKey: 'prod:101', extensionId: extId, action: 'installed' })
    })
    await flush()
    mocks.openMiniAppInWindowOrFallback.mockResolvedValueOnce({ mode: 'modal', session: singleFallbackSession })
    const chip2 = container.querySelector(`[data-arkme-conversation-miniapp-chip="${extId}"]`) as HTMLButtonElement
    expect(chip2).not.toBeNull()
    await act(async () => { chip2.click() })
    await flush()
    expect(document.body.querySelector('[data-miniapp-single-card-consent="true"]')).not.toBeNull()

    resolveMode = 'delay'
    const singleBtn = document.body.querySelector('[data-miniapp-single-card-approve="true"]') as HTMLButtonElement
    await act(async () => { singleBtn.click() })
    await flush()
    expect(document.body.querySelector('[data-miniapp-player="desktop"]')).not.toBeNull()
    expect(document.body.querySelector('[data-miniapp-single-card-consent="true"]')).toBeNull()
    expect(document.body.querySelector('iframe')).not.toBeNull()
    expect(destroyCalls).toEqual(['sess-strip-social'])

    releaseDelayed({ items: [] })
    await flush()
    expect(document.body.querySelector('[data-miniapp-player="desktop"]')).not.toBeNull()
    expect(document.body.querySelector('iframe')).not.toBeNull()
    expect(destroyCalls).toEqual(['sess-strip-social'])
  })

  it('keeps explicit light surface background under dark host and fixed white text on dark toast', async () => {
    document.body.setAttribute('data-ds-dark-theme', 'true')
    mocks.callArkme.mockResolvedValue({})
    const lightSession = makeSession({
      sessionId: 'sess-light-under-dark',
      display: { theme: 'light' },
    })
    await act(async () => {
      root.render(<ArkmeMiniAppPlayerModal session={lightSession} onClose={() => {}} />)
    })
    const iframe = document.body.querySelector('iframe')!
    const wrapper = iframe.parentElement as HTMLDivElement
    expect(wrapper.style.background).toBe('rgb(255, 255, 255)')
    expect(iframe.style.background).toBe('rgb(255, 255, 255)')

    const win = attachMockIframeWindow(iframe)
    await act(async () => {
      dispatchFromIframe(win.fakeWindow, {
        __arkme_miniapp_ui__: true,
        sessionId: 'sess-light-under-dark',
        method: 'mp.ui.toast',
        params: { message: '已保存' },
      })
    })
    const toast = document.body.querySelector('[role="status"]') as HTMLDivElement
    expect(toast.textContent).toBe('已保存')
    expect(toast.style.color).toBe('rgb(255, 255, 255)')
  })

  it('preserves exact default environment routing across refactored builtin miniapp configs', () => {
    expect(calendarMiniAppEnvironment('unknown')).toBe('test')
    expect(calendarMiniAppEnvironment('prod:1')).toBe('prod')
    expect(chatImportMiniAppEnvironment('unknown')).toBe('test')
    expect(teamAiMiniAppEnvironment('unknown')).toBe('test')
    expect(teamIntakeMiniAppEnvironment('unknown')).toBe('test')
    expect(commonGroupsMiniAppEnvironment('unknown')).toBe('prod')
    expect(commonGroupsMiniAppEnvironment('test:1')).toBe('test')
    expect(statisticsMiniAppEnvironment('unknown')).toBe('prod')
    expect(statisticsMiniAppEnvironment('test:1')).toBe('test')

    const overrideId = 'mp-ffffffffffffffffffffffffffffffff'
    localStorage.setItem('arkme.statisticsMiniApp.overrideExtensionId.test', overrideId)
    expect(resolveStatisticsMiniAppExtensionId(undefined)).toBe(overrideId)
  })
})
