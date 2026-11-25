import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ArkmePersistentDetails, ArkmePersistentSidebar, ArkmePersistentWorkspace, clampPersistentSidebarWidth,
  readPersistentSidebarWidth, resolvePersistentSidebarWidth, shouldRestoreWebAuthenticatedWorkspace,
  writePersistentSidebarWidth,
} from '../src/client/ArkmePersistentShell.js'
import { ArkmeWebLoginOverlay } from '../src/client/ArkmeWebLoginOverlay.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'

const redesignCss = readFileSync(new URL('../src/client/redesign/arkme-redesign.css', import.meta.url), 'utf8')

describe('Arkme persistent DSH shell', () => {
  beforeEach(() => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 10001 })
  })
  it('restores the Web workspace if authentication completes after the login dialog unmounts', () => {
    const authenticated = { status: 'authenticated' as const, environment: 'prod' as const, userId: 10002 }

    expect(shouldRestoreWebAuthenticatedWorkspace(authenticated, 'login', false)).toBe(true)
    expect(shouldRestoreWebAuthenticatedWorkspace(authenticated, 'harness', false)).toBe(false)
    expect(shouldRestoreWebAuthenticatedWorkspace(authenticated, 'login', true)).toBe(false)
  })

  it('fits a readable directory continuously and restores the saved preference after resizing', () => {
    expect(clampPersistentSidebarWidth(0)).toBe(184)
    expect(clampPersistentSidebarWidth(900)).toBe(468)
    // Crossing the host collapse boundary must not change Arkme's width.
    for (const frameWidth of [1025, 1024, 1023, 1000, 900]) {
      expect(resolvePersistentSidebarWidth(frameWidth)).toBe(364)
      expect(resolvePersistentSidebarWidth(frameWidth, 380)).toBe(380)
    }
    expect(resolvePersistentSidebarWidth(800, 380)).toBe(358)
    expect(resolvePersistentSidebarWidth(784, 380)).toBe(352)
    expect(resolvePersistentSidebarWidth(783, 380)).toBe(351)
    expect(resolvePersistentSidebarWidth(350, 380)).toBe(184)
    expect(resolvePersistentSidebarWidth(800, 184)).toBe(184)
    expect(resolvePersistentSidebarWidth(1280, 380)).toBe(380)
    for (let frameWidth = 240; frameWidth < 1200; frameWidth++) {
      const width = resolvePersistentSidebarWidth(frameWidth, 468)
      expect(frameWidth - width).toBeGreaterThan(0)
      expect(width - 64).toBeGreaterThanOrEqual(120)
      expect(resolvePersistentSidebarWidth(frameWidth + 1, 468) - width).toBeGreaterThanOrEqual(0)
      expect(resolvePersistentSidebarWidth(frameWidth + 1, 468) - width).toBeLessThanOrEqual(1)
    }

    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    expect(readPersistentSidebarWidth(storage)).toBeUndefined()
    // Preserve the actual directory width when upgrading the old 72px rail.
    const legacyKey = 'dsh-arkme:persistent-sidebar-width:v1'
    const directoryKey = 'dsh-arkme:persistent-directory-width:v2'
    values.set(legacyKey, '382')
    expect(readPersistentSidebarWidth(storage)).toBe(370)
    expect(values.get(legacyKey)).toBe('382')
    expect(values.has(directoryKey)).toBe(false)
    values.set(legacyKey, '480')
    expect(readPersistentSidebarWidth(storage)).toBe(468)
    // Upgrade an old avatar-only width without hiding the two-icon toolbar.
    values.set(legacyKey, '148')
    expect(readPersistentSidebarWidth(storage)).toBe(184)
    values.set(legacyKey, 'not-a-number')
    expect(readPersistentSidebarWidth(storage)).toBeUndefined()
    writePersistentSidebarWidth(382, storage)
    expect(readPersistentSidebarWidth(storage)).toBe(382)
    expect(values.get(directoryKey)).toBe('318')
    values.set(legacyKey, '480')
    expect(readPersistentSidebarWidth(storage)).toBe(382)
    writePersistentSidebarWidth(1, storage)
    expect(readPersistentSidebarWidth(storage)).toBe(184)
    expect(values.get(directoryKey)).toBe('120')
    for (const raw of ['', ' ', 'NaN', 'Infinity']) {
      values.set(directoryKey, raw)
      expect(readPersistentSidebarWidth(storage)).toBeUndefined()
    }
    const unavailable = { getItem: () => { throw Error('Denied') }, setItem: () => { throw Error('Denied') } }
    expect(readPersistentSidebarWidth(unavailable)).toBeUndefined()
    expect(() => writePersistentSidebarWidth(382, unavailable)).not.toThrow()
  })

  it('keeps both conversation columns without single-pane navigation or team-only width overrides', () => {
    const source = readFileSync(new URL('../src/client/ArkmePersistentShell.tsx', import.meta.url), 'utf8')
    expect(source).not.toContain('--arkme-persistent-sidebar-width: 184px')
    expect(source).not.toContain('返回对话列表')
    expect(source).not.toContain('data-arkme-conversation-mobile-view')
    expect(redesignCss).not.toContain('data-arkme-conversation-mobile-view')
  })

  it('applies one directory grid contract below the desktop breakpoint while retaining the Contacts mobile layout', () => {
    const desktopOnlyMedia = redesignCss.indexOf('@media (min-width: 1100px)')
    const directoryRule = redesignCss.indexOf('[data-arkme-owned="persistent-sidebar"][data-arkme-directory-visible="true"]')
    expect(directoryRule).toBeGreaterThanOrEqual(0)
    expect(directoryRule).toBeLessThan(desktopOnlyMedia)
    expect(redesignCss.slice(desktopOnlyMedia)).toContain('[data-arkme-contacts-mobile-view="directory"]')
    expect(redesignCss.slice(desktopOnlyMedia)).toContain('[data-arkme-contacts-mobile-view="content"]')
    expect(redesignCss).toContain('[data-arkme-owned="persistent-sidebar"] :is([data-arkme-directory-mode="conversations"], [data-arkme-directory-mode="web-locked"]) { min-width: 120px !important; }')
  })

  it('renders an Arkme-owned sidebar rail for the lifetime of the plugin', () => {
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmePersistentSidebar {...({
      collapsed: true,
      width: 56,
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: 'session-1', ids: [], byId: {} }),
      renderSlot: () => null,
      collapseSidebar: vi.fn(),
      closeDetails: vi.fn(),
      openSession: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-owned="persistent-sidebar"')
    expect(markup).toContain('data-arkme-sidebar-collapsed="true"')
    expect(markup).toContain('data-arkme-owned="product-navigation"')
    expect(markup).toContain('data-arkme-directory-visible="true"')
    expect(markup).toContain('persistent-sidebar-resize-handle-style')
    expect(markup).toContain('--arkme-persistent-sidebar-width: 364px')
    expect(markup).toContain('data-arkme-directory-width="300"')
    expect(markup).not.toContain('data-arkme-directory-compact="true"')
    expect(markup).toContain('data-arkme-owned="persistent-sidebar-resize-handle"')
    expect(markup).toContain('cursor:ew-resize')
    expect(markup).toContain('width: 2px')
    expect(markup).toContain('width: 3px')
    expect(markup).toContain('background: #09b83e')
    expect(markup).toContain(':hover::after')
    expect(markup).toContain(':focus-visible::after')
    expect(markup).toContain('[data-arkme-sidebar-resizing=&quot;true&quot;] [data-arkme-owned=&quot;persistent-sidebar-resize-handle&quot;]::after')
    expect(markup).toContain('aria-valuemin="120"')
    expect(markup).toContain('aria-valuenow="300"')
    expect(markup).toContain('aria-label="Arkme 会话列表"')
    expect(markup).not.toContain('data-arkme-builtin-entry="harness"')
    expect(markup).not.toContain('data-arkme-builtin-entry="arko"')
    expect(markup).not.toContain('与 Arkme 沟通任务')
    expect(markup).not.toContain('aria-label="新任务"')
    expect(markup).not.toContain('DSH Local Build')
    expect(markup).not.toContain('sidebar.footer.action')
  })

  it('renders registered directory entries inside the permanent sidebar directory', () => {
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmePersistentSidebar {...({
      collapsed: false,
      width: 72,
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: undefined, ids: [], byId: {} }),
      renderSlot: () => <span data-arkme-test-directory-entry>测试插件</span>,
      collapseSidebar: vi.fn(),
      closeDetails: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-test-directory-entry="true"')
    expect(markup).toContain('测试插件')
    expect(markup).toContain('data-arkme-owned="persistent-sidebar-resize-handle-style"')
    expect(markup).toContain('--arkme-persistent-sidebar-width: 364px')
    expect(markup).toContain('data-arkme-owned="persistent-sidebar-resize-handle"')
    expect(markup).toContain('aria-valuemin="120"')
    expect(markup).toContain('aria-valuenow="300"')
    expect(markup).toContain('data-arkme-sidebar-resizing="false"')
  })

  it('only renders the conversation directory on conversation routes', () => {
    arkmeUi.showSearch()
    const markup = renderToStaticMarkup(<ArkmePersistentSidebar {...({
      collapsed: false,
      width: 72,
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: undefined, ids: [], byId: {} }),
      renderSlot: () => null,
      collapseSidebar: vi.fn(),
      closeDetails: vi.fn(),
      openSession: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-directory-visible="false"')
    expect(markup).not.toContain('aria-label="Arkme 会话列表"')
  })

  it('keeps a constrained Arkme workspace on the Web login screen', () => {
    arkmeUi.showLogin()
    const markup = renderToStaticMarkup(<ArkmePersistentSidebar {...({
      collapsed: true,
      width: 56,
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: undefined, ids: [], byId: {} }),
      renderSlot: () => null,
      collapseSidebar: vi.fn(),
      closeDetails: vi.fn(),
      openSession: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-login-mode="true"')
    expect(markup).toContain('data-arkme-web-locked="true"')
    expect(markup).toContain('data-arkme-workspace="true"')
    expect(markup).toContain('aria-label="Arkme 受限工作区导航"')
    expect(markup).toContain('Arko · 本机')
    expect(markup).toContain('登录解锁更多功能')
    expect(markup).toContain('加入 DSH 内测群')
    expect(markup).toContain('联系作者')
    expect(markup).toContain('在这台电脑上工作')
    expect(markup).toContain('width:60px')
    expect(markup).toContain('data-arkme-owned="product-navigation"')
    expect(markup).toContain('data-arkme-plugin-version=')
    expect(markup).toContain('对话')
    expect(markup).toContain('data-arkme-directory-width="300"')
    expect(markup).toContain('--arkme-persistent-sidebar-width: 364px')
    expect(markup).not.toContain('data-arkme-directory-compact="true"')
    expect(markup).toContain('data-arkme-owned="persistent-sidebar-resize-handle"')
    expect(markup).toContain('aria-valuemin="120"')
  })

  it('renders Arkme as the permanent conversation owner without its old floating card', () => {
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmePersistentWorkspace {...({
      sessionId: 'session-1',
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: 'session-1', ids: [], byId: {} }),
      closeDetails: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-owned="persistent-workspace"')
    expect(markup).toContain('data-arkme-owned="product-surface"')
    expect(markup).toContain('data-arkme-owned="deepseek-harness-surface"')
    expect(markup).toContain('data-arkme-visible="false"')
    expect(markup).not.toContain('data-arkme-owned="product-navigation"')
    expect(markup).not.toContain('workspace-card')
    expect(markup).not.toContain('position:fixed')
    expect(markup).not.toContain('开始 Arkme 任务')
  })

  it('keeps the Arkme conversation layer mounted and inaccessible below Contacts', () => {
    arkmeUi.showContacts()
    const markup = renderToStaticMarkup(<ArkmePersistentWorkspace {...({
      sessionId: 'session-1',
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: 'session-1', ids: [], byId: {} }),
      closeDetails: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-contacts-workspace="true"')
    expect(markup).toContain('data-arkme-owned="arkme-conversation-layer"')
    expect(markup).toContain('visibility:hidden')
    expect(markup).toContain('pointer-events:none')
    expect(markup).toContain('aria-hidden="true"')
    arkmeUi.showConversations()
  })

  it('lets inline workspace modals share the global overlay layer while inactive pages stay inaccessible', () => {
    const props = {
      useSessions: (select: (state: { ids: string[]; byId: Record<string, never> }) => unknown) => select({ ids: [], byId: {} }),
      closeDetails: vi.fn(),
    } as never
    arkmeUi.showConversations()
    const active = renderToStaticMarkup(<ArkmePersistentWorkspace {...props} />)
    const layerStyle = (markup: string) => markup.match(/data-arkme-owned="arkme-conversation-layer" style="([^"]*)"/)?.[1]
    expect(layerStyle(active)).toContain('visibility:visible')
    expect(layerStyle(active)).not.toContain('z-index:')
    arkmeUi.showContacts()
    const contacts = renderToStaticMarkup(<ArkmePersistentWorkspace {...props} />)
    expect(layerStyle(contacts)).toContain('visibility:hidden')
    expect(layerStyle(contacts)).toContain('pointer-events:none')
    expect(layerStyle(contacts)).toContain('z-index:0')
    const contactStyle = contacts.match(/data-arkme-contacts-workspace="true" style="([^"]*)"/)?.[1]
    expect(contactStyle).toContain('position:absolute')
    expect(contactStyle).not.toContain('z-index:')
    arkmeUi.showConversations()
  })

  it('embeds the core-only native DSH client inside the current conversation region', () => {
    arkmeUi.showHarness()
    const markup = renderToStaticMarkup(<ArkmePersistentWorkspace {...({
      sessionId: 'session-1',
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: 'session-1', ids: [], byId: {} }),
      renderSlot: () => null,
      closeDetails: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-owned="persistent-workspace"')
    expect(markup).toContain('data-arkme-owned="deepseek-harness-surface"')
    expect(markup).toContain('src="/arkme-self/harness-frame?arkme-harness-embed=1"')
    expect(markup).toContain('data-arkme-visible="true"')
    expect(markup).toContain('data-arkme-owned="product-surface"')
    expect(markup).toContain('data-arkme-owned="arkme-conversation-layer"')
    expect(markup).toContain('aria-hidden="true"')
    arkmeUi.showConversations()
  })

  it('keeps a logged-out Web user inside Harness with native settings available', () => {
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
    arkmeUi.showConversations()
    const markup = renderToStaticMarkup(<ArkmePersistentWorkspace {...({
      sessionId: 'session-1',
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: 'session-1', ids: [], byId: {} }),
      closeDetails: vi.fn(),
    } as never)} />)

    expect(markup).toContain('data-arkme-visible="true"')
    expect(markup).toContain('arkme-harness-native-settings=1')
  })

  it('renders the Web login above the entire app while the Harness stays mounted below', () => {
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
    arkmeUi.showHarness()
    arkmeUi.openWebLoginDialog()
    const workspaceMarkup = renderToStaticMarkup(<ArkmePersistentWorkspace {...({
      sessionId: 'session-1',
      useSessions: (selector: (state: { current?: string; ids: string[]; byId: Record<string, never> }) => unknown) => selector({ current: 'session-1', ids: [], byId: {} }),
      closeDetails: vi.fn(),
    } as never)} />)
    const overlayMarkup = renderToStaticMarkup(<ArkmeWebLoginOverlay {...({ t: (key: string) => key } as never)} />)

    expect(overlayMarkup).toContain('data-arkme-web-login-dialog="true"')
    expect(overlayMarkup).toContain('role="dialog"')
    expect(overlayMarkup).toContain('aria-label="Arkme 登录"')
    expect(overlayMarkup).toContain('aria-label="关闭登录"')
    expect(overlayMarkup).toContain('aria-modal="true"')
    expect(overlayMarkup).toContain('position:fixed')
    expect(workspaceMarkup).toContain('data-arkme-visible="true"')
    arkmeUi.closeWebLoginDialog()
  })

  it('claims the details seat with an empty Arkme owner', () => {
    const markup = renderToStaticMarkup(<ArkmePersistentDetails {...({ closeDetails: vi.fn() } as never)} />)
    expect(markup).toContain('data-arkme-owned="persistent-details"')
    expect(markup).not.toContain('conversation.details.tool')
  })
})
