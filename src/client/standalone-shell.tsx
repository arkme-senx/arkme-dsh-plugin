import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import './composer-draft-auth-binding.js'
import './private-chat-actions-auth-binding.js'
import { ArkmeLogoutFailureToast } from './ArkmeLogoutFailureToast.js'
import { ArkmeWorkBuddyFeedback } from './ArkmeWorkBuddyFeedback.js'
import {
  ArkmePersistentDetails,
  ArkmePersistentSidebar,
  ArkmePersistentWorkspace,
} from './ArkmePersistentShell.js'
import { ArkmeSettingsHost, type ArkmeSettingsPreferences } from './ArkmeSettingsDialog.js'
import { ArkmeSocialBindingDialog } from './ArkmeSocialBindingDialog.js'
import { ArkmeStartupAuthGate, startupAuthGateEnabled } from './ArkmeStartupAuthGate.js'
import { ArkmeWebLoginOverlay } from './ArkmeWebLoginOverlay.js'
import { AppMigrationDialog } from './AppMigrationDialog.js'
import { appMigrationStore, localMigrationDesktop } from './app-migration-store.js'
import { arkmeAppUpdateStore } from './app-update-store.js'
import { installArkmeShellExtensionsBridge, renderArkmeShellSlot } from './arkme-shell-slots.js'
import { bindAttachmentPreviewAccount } from './attachment-preview-auth-binding.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { connectDesktopBranding, type DesktopBrandingBridge } from './desktop-branding.js'
import { DesktopHarnessReadinessCommit } from './desktop-harness-readiness.js'
import {
  arkmeDesktopNotifications,
  type ArkmeDesktopNotificationActivation,
  type ArkmeDesktopNotificationActivationOutcome,
} from './desktop-notification-runtime.js'
import { openEmbeddedDshSession } from './DeepSeekHarnessSurface.js'
import { observeExtensionShareDeepLinks } from './extension-share-deeplink.js'
import { connectArkmeLocale, useArkmeLocale } from './locale.js'
import { installModalInteractions } from './modal-interactions.js'
import { arkmeNotificationActivation, type ArkmeNotificationActivationSnapshot } from './notification-activation-store.js'
import { installArkmeRedesignStyles } from './redesign/styles.js'
import { bindScreenshotAskDsh } from './screenshot-ask-dsh.js'
import { arkmeUi } from './ui-controller.js'
import { WORKBUDDY_AUTHORIZATION_OPEN, workBuddyAccountScope } from './workbuddy-authorization.js'
import { WorkspaceCrashDiagnostics, WorkspaceNavigationTrace } from './workspace-crash-diagnostics.js'
import { callArkme } from './api.js'
import { bindConversationWindows } from './conversation-window-sync.js'
import { conversationWindowRequested } from './conversation-window.js'
import { ArkmeConversationWindow } from './ArkmeConversationWindow.js'
import { bindLongArticleWindowAccount, longArticleWindowRequested } from './long-article-window.js'
import { ArkmeLongArticleWindow } from './ArkmeLongArticleWindow.js'
import { ArkmeScreenshotWindow } from './ArkmeScreenshotWindow.js'
import { screenshotWindowRequested } from './native-screenshot.js'
import { arkmeLoginEn, arkmeLoginZh } from './arkme-login-locales.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../types.js'

const STANDALONE_THEME_STORAGE_KEY = 'dsh:theme'
const STANDALONE_LOCALE_STORAGE_KEY = 'dsh:locale'

const STANDALONE_BASE_CSS = `
:root {
  color-scheme: light;
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #f8f9fa;
  --dsw-alias-bg-layer-2: #f3f4f6;
  --dsw-alias-bg-layer-3: #ffffff;
  --dsw-specific-sidebar-fill: #f6f7f9;
  --dsw-specific-input-major: #f5f6f8;
  --dsw-alias-bg-module-platform: #f5f6f8;
  --dsw-alias-fill-secondary: #f2f3f5;
  --dsw-alias-button-elevated-fill: #ffffff;
  --dsw-alias-button-primary-fill: #17191c;
  --dsw-alias-label-primary-inverted: #ffffff;
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.10);
  --dsw-alias-label-primary: #17191c;
  --dsw-alias-label-secondary: #5c6470;
  --dsw-alias-label-tertiary: #8d95a0;
  --dsw-alias-label-caption: #a3a8ae;
  --dsw-static-neutral-bluish-00: #ffffff;
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.05);
  --dsw-alias-state-business-primary: #4f79ff;
  --dsw-alias-state-business-tertiary: #eef2ff;
  --dsw-alias-state-success-primary: #52c41a;
  --dsw-alias-state-error-primary: #c2413b;
  --dsw-alias-interactive-bg-hover-danger: rgba(194, 65, 59, 0.10);
  --dsw-alias-state-warn-label: #a16207;
  --dsw-alias-state-warn-tertiary: #fff8e6;
  --dsw-specific-bubble: #f3f4f6;
  --dsw-specific-bubble-highlight: #e5e9f2;
  --dsw-shadow-lv2: 0 4px 16px rgba(0, 0, 0, 0.12);
}
body[data-ds-dark-theme="dark"] {
  color-scheme: dark;
  --dsw-alias-bg-base: #15171b;
  --dsw-alias-bg-layer-1: #1b1e24;
  --dsw-alias-bg-layer-2: #232730;
  --dsw-alias-bg-layer-3: #262b35;
  --dsw-specific-sidebar-fill: #191c22;
  --dsw-specific-input-major: #20242c;
  --dsw-alias-bg-module-platform: #1e222a;
  --dsw-alias-fill-secondary: #252a34;
  --dsw-alias-button-elevated-fill: #242933;
  --dsw-alias-button-primary-fill: #f3f5f8;
  --dsw-alias-label-primary-inverted: #15171b;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.07);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.12);
  --dsw-alias-label-primary: #eceff4;
  --dsw-alias-label-secondary: #a8b0bc;
  --dsw-alias-label-tertiary: #7c8594;
  --dsw-alias-label-caption: #67707e;
  --dsw-static-neutral-bluish-00: #ffffff;
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-state-business-primary: #6c92ff;
  --dsw-alias-state-business-tertiary: rgba(108, 146, 255, 0.16);
  --dsw-alias-state-success-primary: #52c41a;
  --dsw-alias-state-error-primary: #ef6461;
  --dsw-alias-interactive-bg-hover-danger: rgba(239, 100, 97, 0.16);
  --dsw-alias-state-warn-label: #f5b942;
  --dsw-alias-state-warn-tertiary: rgba(245, 185, 66, 0.14);
  --dsw-specific-bubble: #232730;
  --dsw-specific-bubble-highlight: #2b313d;
  --dsw-shadow-lv2: 0 8px 28px rgba(0, 0, 0, 0.36);
}
html, body, #arkme-standalone-root {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
`

type ThemePreference = 'light' | 'dark' | 'system'
type ResolvedTheme = 'light' | 'dark'

function createStandalonePreferences(): {
  preferences: ArkmeSettingsPreferences
  dispose(): void
} {
  const localeListeners = new Set<() => void>()
  const themeListeners = new Set<(snapshot: { preference: ThemePreference; resolved: ResolvedTheme }) => void>()
  const locales = [
    { id: 'zh-CN', label: '简体中文' },
    { id: 'en', label: 'English' },
  ]

  const readStoredLocale = (): string => {
    try {
      const saved = window.localStorage.getItem(STANDALONE_LOCALE_STORAGE_KEY)
      if (saved === 'en' || saved === 'zh-CN') return saved
    } catch { /* ignore */ }
    return navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh-CN'
  }

  let activeLocale = readStoredLocale()
  let localeSnapshot = { active: activeLocale, locales }

  const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : undefined

  const readStoredTheme = (): ThemePreference => {
    try {
      const saved = window.localStorage.getItem(STANDALONE_THEME_STORAGE_KEY)
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
    } catch { /* ignore */ }
    return 'system'
  }

  let preference: ThemePreference = readStoredTheme()
  const resolveTheme = (pref: ThemePreference): ResolvedTheme =>
    pref === 'system' ? (media?.matches ? 'dark' : 'light') : pref

  const applyThemeToDom = (resolved: ResolvedTheme): void => {
    if (typeof document === 'undefined') return
    if (resolved === 'dark') document.body.setAttribute('data-ds-dark-theme', 'dark')
    else document.body.removeAttribute('data-ds-dark-theme')
    document.documentElement.style.colorScheme = resolved
  }

  let themeSnapshot: { preference: ThemePreference; resolved: ResolvedTheme } = {
    preference,
    resolved: resolveTheme(preference),
  }
  applyThemeToDom(themeSnapshot.resolved)

  const notifyTheme = () => {
    const resolved = resolveTheme(preference)
    themeSnapshot = { preference, resolved }
    applyThemeToDom(resolved)
    for (const listener of themeListeners) listener(themeSnapshot)
  }

  const onMediaChange = () => { if (preference === 'system') notifyTheme() }
  media?.addEventListener?.('change', onMediaChange)

  const localePort = {
    subscribe: (listener: () => void) => {
      localeListeners.add(listener)
      return () => { localeListeners.delete(listener) }
    },
    getLocale: () => localeSnapshot,
    getSnapshot: () => localeSnapshot,
    setLocale: (next: string) => {
      activeLocale = next === 'en' ? 'en' : 'zh-CN'
      localeSnapshot = { active: activeLocale, locales }
      try { window.localStorage.setItem(STANDALONE_LOCALE_STORAGE_KEY, activeLocale) } catch { /* ignore */ }
      for (const listener of localeListeners) listener()
    },
  }

  const themePort = {
    getTheme: () => themeSnapshot,
    setTheme: (next: ThemePreference) => {
      preference = next
      try { window.localStorage.setItem(STANDALONE_THEME_STORAGE_KEY, next) } catch { /* ignore */ }
      notifyTheme()
    },
  }

  const preferences = {
    locale: localePort,
    theme: themePort,
    on: (event: string, listener: (snapshot: { preference: ThemePreference; resolved: ResolvedTheme }) => void) => {
      if (event !== 'theme/change') return () => undefined
      themeListeners.add(listener)
      return () => { themeListeners.delete(listener) }
    },
  } as unknown as ArkmeSettingsPreferences

  return {
    preferences,
    dispose: () => { media?.removeEventListener?.('change', onMediaChange) },
  }
}

const EMPTY_SESSIONS_STATE = Object.freeze({
  phase: 'ready',
  ids: [] as readonly string[],
  byId: {} as Record<string, never>,
  current: undefined,
})

function useEmptySessions<T>(select: (state: typeof EMPTY_SESSIONS_STATE) => T): T {
  return select(EMPTY_SESSIONS_STATE)
}

async function resolveNotificationSource(
  activation: ArkmeDesktopNotificationActivation,
  signal: AbortSignal,
): Promise<{ source?: ArkmeSourceItem; lookup: 'cache' | 'page' | 'miss' }> {
  const matches = (source: ArkmeSourceItem) => source.sourceRef === activation.sourceRef
    || (activation.sourceKey !== undefined && source.sourceKey === activation.sourceKey)
  const cached = arkmeChatDirectory.getSnapshot().sources.find(matches)
  if (cached !== undefined) return { source: cached, lookup: 'cache' }
  let cursor: string | undefined
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const page = await callArkme<ArkmeSourceList>('sources.list', {
      directory: 'root',
      limit: 50,
      refresh: true,
      ...(cursor === undefined ? {} : { cursor }),
    }, signal)
    const source = page.items.find(matches)
    if (source !== undefined) return { source, lookup: 'page' }
    if (!page.hasMore || page.nextCursor === undefined) return { lookup: 'miss' }
    cursor = page.nextCursor
  }
  return { lookup: 'miss' }
}

function StandaloneApp({ preferences }: { preferences: ArkmeSettingsPreferences }) {
  const [trace] = useState(() => new WorkspaceNavigationTrace())
  const locale = useArkmeLocale()
  const loginT = useMemo(() => {
    const dict: Record<string, string> = locale === 'en' ? arkmeLoginEn : arkmeLoginZh
    return ((key: string, values?: Record<string, string | number>) => {
      const template = dict[key] ?? arkmeLoginZh[key as keyof typeof arkmeLoginZh] ?? key
      if (!values) return template
      return template.replace(/\{(\w+)\}/g, (match, name: string) =>
        Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match)
    }) as unknown as TranslateNS<'arkme.login'>
  }, [locale])

  useEffect(() => {
    const recordNavigation = () => { trace.record(arkmeUi.getSnapshot()) }
    recordNavigation()
    return arkmeUi.subscribe(recordNavigation)
  }, [trace])

  useEffect(() => {
    const stopLocale = connectArkmeLocale(preferences.locale as unknown as Parameters<typeof connectArkmeLocale>[0])
    const stopBranding = connectDesktopBranding(
      (window as Window & { arkmeDesktop?: { branding?: DesktopBrandingBridge } }).arkmeDesktop?.branding,
    )
    const stopModal = installModalInteractions()
    const stopDeepLinks = observeExtensionShareDeepLinks(
      window.location,
      window.history,
      window,
      intent => { arkmeUi.openExtensionShare(intent.shareRef, intent.action) },
    )
    const stopUpdate = arkmeAppUpdateStore.start()
    const stopMigration = localMigrationDesktop() ? appMigrationStore.start() : () => undefined
    const stopScreenshotAsk = bindScreenshotAskDsh()
    const stopConversationWindows = bindConversationWindows()
    const stopLongArticle = bindLongArticleWindowAccount()
    const stopAttachmentPreview = bindAttachmentPreviewAccount()

    let disposed = false
    let resolving: { activation: ArkmeDesktopNotificationActivation; controller: AbortController } | undefined
    const complete = (activation: ArkmeDesktopNotificationActivation, outcome: ArkmeDesktopNotificationActivationOutcome) => {
      if (activation.activationId !== undefined) {
        void arkmeDesktopNotifications.completeActivationV2(activation.activationId, outcome)
      }
    }
    const completeDisplaced = (displaced: ArkmeNotificationActivationSnapshot | undefined) => {
      if (displaced?.source === undefined) return
      complete({
        ...(displaced.activationId === undefined ? {} : { activationId: displaced.activationId }),
        sourceRef: displaced.source.sourceRef,
        ...(displaced.source.sourceKey === undefined ? {} : { sourceKey: displaced.source.sourceKey }),
      }, 'superseded')
    }
    const stopActivation = arkmeDesktopNotifications.onActivated(activation => {
      if (activation.kind === 'workbuddy-grant') {
        const current = activation.accountScope === workBuddyAccountScope()
        if (current) document.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_OPEN, {
          detail: { accountScope: activation.accountScope, grantId: activation.grantId },
        }))
        void arkmeDesktopNotifications.completeActivationV2(activation.activationId, current ? 'resolved' : 'not-found')
        return
      }
      if (resolving !== undefined) {
        resolving.controller.abort()
        complete(resolving.activation, 'superseded')
        resolving = undefined
      }
      const request = new AbortController()
      resolving = { activation, controller: request }
      void resolveNotificationSource(activation, request.signal).then(result => {
        if (disposed || resolving?.controller !== request) return
        if (result.source === undefined) {
          resolving = undefined
          complete(activation, 'not-found')
          return
        }
        arkmeChatDirectory.upsert(result.source)
        arkmeUi.activateNotificationSource(result.source)
        completeDisplaced(arkmeNotificationActivation.publish(activation.activationId, result.source))
        resolving = undefined
      }).catch(() => {
        if (disposed || resolving?.controller !== request) return
        resolving = undefined
        complete(activation, request.signal.aborted ? 'superseded' : 'failed')
      })
    })

    return () => {
      disposed = true
      resolving?.controller.abort()
      stopActivation()
      stopAttachmentPreview()
      stopLongArticle()
      stopConversationWindows()
      stopScreenshotAsk()
      stopMigration()
      stopUpdate()
      stopDeepLinks()
      stopModal()
      stopBranding()
      stopLocale()
    }
  }, [preferences])

  const closeDetails = () => undefined
  const renderSlot = (name: string, _owner?: object, options?: unknown): ReactNode =>
    renderArkmeShellSlot(name, options)

  const sidebarProps = {
    collapsed: false,
    useSessions: useEmptySessions,
    renderSlot,
    closeDetails,
    collapseSidebar: () => undefined,
    searchDshMessages: async () => ({ items: [], hasMore: false }),
    openDshSession: openEmbeddedDshSession,
  } as unknown as Parameters<typeof ArkmePersistentSidebar>[0]

  const workspaceProps = {
    useSessions: useEmptySessions,
    closeDetails,
    t: loginT,
  } as unknown as Parameters<typeof ArkmePersistentWorkspace>[0]

  const detailsProps = {
    closeDetails,
    width: 0,
    viewportWidth: typeof window === 'undefined' ? 1280 : window.innerWidth,
    canShow: false,
    useSessions: useEmptySessions,
  } as unknown as Parameters<typeof ArkmePersistentDetails>[0]

  return <div
    data-slot="root"
    data-arkme-standalone-shell="true"
    style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden' }}
  >
    <div
      data-rightbar-collapsed="true"
      data-details-collapsed="true"
      style={{
        width: '100%',
        height: '100%',
        display: 'grid',
        gridTemplateColumns: 'var(--arkme-persistent-sidebar-width, 368px) minmax(0, 1fr) 0px',
        overflow: 'hidden',
      }}
    >
      <div data-slot="sidebar" style={{ minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <ArkmePersistentSidebar {...sidebarProps} />
      </div>
      <div data-slot="main" style={{ minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <WorkspaceCrashDiagnostics trace={trace}>
          <ArkmePersistentWorkspace {...workspaceProps} />
        </WorkspaceCrashDiagnostics>
      </div>
      <div data-slot="rightbar" style={{ width: 0, height: 0, overflow: 'hidden' }}>
        <ArkmePersistentDetails {...detailsProps} />
      </div>
    </div>

    {startupAuthGateEnabled()
      ? <div data-shell-overlay="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 1000 }}>
        <ArkmeStartupAuthGate t={loginT} />
      </div>
      : <ArkmeWebLoginOverlay t={loginT} />}
    <DesktopHarnessReadinessCommit />
    <ArkmeSettingsHost preferences={preferences} />
    <ArkmeSocialBindingDialog />
    <AppMigrationDialog />
    <ArkmeLogoutFailureToast />
    <ArkmeWorkBuddyFeedback />
  </div>
}

function mountStandaloneShell(): void {
  installArkmeShellExtensionsBridge()
  const baseStyle = document.createElement('style')
  baseStyle.dataset.arkmeStandaloneBase = 'true'
  baseStyle.textContent = STANDALONE_BASE_CSS
  document.head.appendChild(baseStyle)
  installArkmeRedesignStyles()

  const { preferences } = createStandalonePreferences()
  const host = document.getElementById('arkme-standalone-root') ?? (() => {
    const el = document.createElement('div')
    el.id = 'arkme-standalone-root'
    document.body.appendChild(el)
    return el
  })()

  const root = createRoot(host)
  if (screenshotWindowRequested()) {
    root.render(<ArkmeScreenshotWindow />)
    return
  }
  if (conversationWindowRequested()) {
    root.render(<ArkmeConversationWindow />)
    return
  }
  if (longArticleWindowRequested()) {
    root.render(<ArkmeLongArticleWindow />)
    return
  }
  root.render(<StandaloneApp preferences={preferences} />)
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountStandaloneShell, { once: true })
  } else {
    mountStandaloneShell()
  }
}
