// PARITY_SPEC: docs/feature-parity/desktop-preferences-and-upload-directory.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import {
  readDesktopPresentationPreference,
  saveDesktopPresentationPreference,
  subscribeDesktopPresentationPreferences,
} from './desktop-presentation-preferences.js'
// PARITY_SPEC: docs/feature-parity/shared-overlay-theme.md
import arkmeBaseThemeCss from './arkme-base-theme.css?inline'
import { lazy, Suspense, useEffect, useMemo, useSyncExternalStore, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { ArkmeSettingsPreferences } from './ArkmeSettingsDialog.js'
import { ArkmeLogoutFailureToast } from './ArkmeLogoutFailureToast.js'
import { ArkmeStartupAuthGate, startupAuthGateEnabled } from './ArkmeStartupAuthGate.js'
import { StandaloneChunkErrorBoundary } from './StandaloneChunkErrorBoundary.js'
import { createStandaloneNotificationCoordinator } from './standalone-notification-coordinator.js'
import { installArkmeShellExtensionsBridge } from './arkme-shell-slots.js'
import {
  installDesktopRuntimeRefreshBridge,
  reportDesktopRuntimePageState,
  setDesktopRuntimeUnauthenticatedState,
} from './app-update-store.js'
import { checkAnyPendingLocalMicrophoneRecordings } from './recordings/direct-recording-journal.js'
import { arkmeAuthStore, startArkmeAuthRevalidation } from './auth-store.js'
import { claimDesktopStandaloneBootstrapPromise } from './standalone-bootstrap.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import { DesktopHarnessReadinessCommit } from './desktop-harness-readiness.js'
import { connectArkmeLocale, useArkmeLocale } from './locale.js'
import { arkmeLoginEn, arkmeLoginZh } from './arkme-login-locales.js'

const loadAuthenticatedWorkspace = () => import('./StandaloneAuthenticatedWorkspace.js')
const LazyStandaloneAuthenticatedWorkspace = lazy(loadAuthenticatedWorkspace)
const LazyArkmeScreenshotWindow = lazy(async () => {
  const [{ installArkmeRedesignStyles }, { ArkmeScreenshotWindow }] = await Promise.all([
    import('./redesign/styles.js'),
    import('./ArkmeScreenshotWindow.js'),
  ])
  installArkmeRedesignStyles()
  return { default: ArkmeScreenshotWindow }
})
const LazyArkmeConversationWindow = lazy(async () => {
  const [{ installArkmeRedesignStyles }, { ArkmeConversationWindow }] = await Promise.all([
    import('./redesign/styles.js'),
    import('./ArkmeConversationWindow.js'),
  ])
  installArkmeRedesignStyles()
  return { default: ArkmeConversationWindow }
})
const LazyArkmeLongArticleWindow = lazy(async () => {
  const [{ installArkmeRedesignStyles }, { ArkmeLongArticleWindow }] = await Promise.all([
    import('./redesign/styles.js'),
    import('./ArkmeLongArticleWindow.js'),
  ])
  installArkmeRedesignStyles()
  return { default: ArkmeLongArticleWindow }
})
const LazyArkmeMiniAppWindow = lazy(async () => {
  const [{ installArkmeRedesignStyles }, { ArkmeMiniAppWindow }] = await Promise.all([
    import('./redesign/styles.js'),
    import('./ArkmeMiniAppWindow.js'),
  ])
  installArkmeRedesignStyles()
  return { default: ArkmeMiniAppWindow }
})
const LazyArkmeQuickArkoWindow = lazy(async () => {
  const [{ installArkmeRedesignStyles }, { ArkmeQuickArkoWindow }] = await Promise.all([
    import('./redesign/styles.js'),
    import('./ArkmeFloatingArkoCompanion.js'),
  ])
  installArkmeRedesignStyles()
  return { default: ArkmeQuickArkoWindow }
})

const STANDALONE_THEME_STORAGE_KEY = 'dsh:theme'
const STANDALONE_LOCALE_STORAGE_KEY = 'dsh:locale'

const STANDALONE_BASE_CSS = `
${arkmeBaseThemeCss}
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
@keyframes arkme-boot-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.85; }
}
.arkme-boot-skeleton {
  width: 100%;
  height: 100%;
  display: flex;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
}
.arkme-boot-rail {
  width: 56px;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 46px 0 18px;
  background: var(--dsw-specific-sidebar-fill);
  border-right: 1px solid var(--dsw-alias-border-l1);
  box-sizing: border-box;
}
.arkme-boot-rail-dot {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: var(--dsw-alias-fill-secondary);
  animation: arkme-boot-pulse 1.5s ease-in-out infinite;
}
.arkme-boot-list {
  width: 248px;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 14px;
  background: var(--dsw-alias-bg-layer-1);
  border-right: 1px solid var(--dsw-alias-border-l1);
  box-sizing: border-box;
}
.arkme-boot-card {
  height: 56px;
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2);
  animation: arkme-boot-pulse 1.5s ease-in-out infinite;
}
.arkme-boot-row {
  height: 44px;
  border-radius: 11px;
  background: var(--dsw-alias-fill-secondary);
  animation: arkme-boot-pulse 1.5s ease-in-out infinite;
}
.arkme-boot-stage {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  padding: 32px;
  box-sizing: border-box;
}
.arkme-boot-headline {
  width: min(260px, 50%);
  height: 28px;
  border-radius: 10px;
  background: var(--dsw-alias-fill-secondary);
  animation: arkme-boot-pulse 1.5s ease-in-out infinite;
}
.arkme-boot-composer {
  width: min(680px, 92%);
  height: 116px;
  border-radius: 20px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-specific-input-major);
  animation: arkme-boot-pulse 1.5s ease-in-out infinite;
}
.arkme-boot-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
@media (prefers-reduced-motion: reduce) {
  .arkme-boot-rail-dot,
  .arkme-boot-card,
  .arkme-boot-row,
  .arkme-boot-headline,
  .arkme-boot-composer {
    animation: none;
  }
}
`

export function DesktopArkoHomeSkeleton({ statusText }: { statusText: string }) {
  return <div className="arkme-boot-skeleton" data-arkme-boot-skeleton="true">
    <div className="arkme-boot-rail" aria-hidden="true">
      <span className="arkme-boot-rail-dot" />
      <span className="arkme-boot-rail-dot" />
      <span className="arkme-boot-rail-dot" />
      <span className="arkme-boot-rail-dot" />
    </div>
    <div className="arkme-boot-list" aria-hidden="true">
      <div className="arkme-boot-card" />
      <div className="arkme-boot-row" />
      <div className="arkme-boot-row" />
      <div className="arkme-boot-row" />
      <div className="arkme-boot-row" />
    </div>
    <div className="arkme-boot-stage" aria-hidden="true">
      <div className="arkme-boot-headline" />
      <div className="arkme-boot-composer" />
    </div>
    <span className="arkme-boot-sr-only" role="status">{statusText}</span>
  </div>
}

const loadingFallbackStyle: CSSProperties = {
  width: '100%',
  height: '100%',
  display: 'grid',
  placeItems: 'center',
  background: 'var(--dsw-alias-bg-base, #ffffff)',
  color: 'var(--dsw-alias-label-secondary, #5c6470)',
  fontSize: 14,
}

const webLocaleToggleStyle: CSSProperties = {
  position: 'fixed',
  top: 16,
  right: 20,
  zIndex: 1010,
  pointerEvents: 'auto',
  height: 32,
  padding: '0 12px',
  borderRadius: 999,
  border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.10))',
  background: 'var(--dsw-alias-button-elevated-fill, #ffffff)',
  color: 'var(--dsw-alias-label-secondary, #5c6470)',
  fontFamily: 'inherit',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

type ThemePreference = 'light' | 'dark' | 'system'
type ResolvedTheme = 'light' | 'dark'

interface StandaloneLocalePort {
  subscribe(listener: () => void): () => void
  getLocale(): { active: string; locales: Array<{ id: string; label: string }> }
  getSnapshot(): { active: string; locales: Array<{ id: string; label: string }> }
  setLocale(next: string): void
}

export function createStandalonePreferences(): {
  preferences: ArkmeSettingsPreferences
  localePort: StandaloneLocalePort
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
      const saved = readDesktopPresentationPreference().locale ?? window.localStorage.getItem(STANDALONE_LOCALE_STORAGE_KEY)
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
      const saved = readDesktopPresentationPreference().theme ?? window.localStorage.getItem(STANDALONE_THEME_STORAGE_KEY)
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
    document.documentElement.setAttribute('data-arkme-boot-theme', resolved)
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

  const localePort: StandaloneLocalePort = {
    subscribe: (listener: () => void) => {
      localeListeners.add(listener)
      return () => { localeListeners.delete(listener) }
    },
    getLocale: () => localeSnapshot,
    getSnapshot: () => localeSnapshot,
    setLocale: (next: string) => {
      const selected = next === 'en' ? 'en' : 'zh-CN'
      if (!saveDesktopPresentationPreference({ locale: selected })) return
      activeLocale = selected
      localeSnapshot = { active: activeLocale, locales }
      try { window.localStorage.setItem(STANDALONE_LOCALE_STORAGE_KEY, activeLocale) } catch { /* ignore */ }
      for (const listener of localeListeners) listener()
    },
  }

  const onPreferenceStorage = (event: StorageEvent) => {
    if (event.key === STANDALONE_LOCALE_STORAGE_KEY || event.key === null) {
      activeLocale = readStoredLocale()
      localeSnapshot = { active: activeLocale, locales }
      for (const listener of localeListeners) listener()
    }
    if (event.key === STANDALONE_THEME_STORAGE_KEY || event.key === null) {
      const nextTheme = readStoredTheme()
      const nextResolved = resolveTheme(nextTheme)
      if (nextTheme !== preference || nextResolved !== themeSnapshot.resolved) {
        preference = nextTheme
        notifyTheme()
      }
    }
  }
  window.addEventListener?.('storage', onPreferenceStorage)

  const syncFromDesktopPreferences = (updated: { locale?: 'zh-CN' | 'en'; theme?: ThemePreference }) => {
    if (updated.locale && updated.locale !== activeLocale) {
      activeLocale = updated.locale
      localeSnapshot = { active: activeLocale, locales }
      for (const listener of localeListeners) listener()
    }
    if (updated.theme) {
      const nextResolved = resolveTheme(updated.theme)
      if (updated.theme !== preference || nextResolved !== themeSnapshot.resolved) {
        preference = updated.theme
        notifyTheme()
      }
    }
  }

  const unsubscribeDesktopPreferences = subscribeDesktopPresentationPreferences(syncFromDesktopPreferences)
  // Subscribe-then-read closes the window between preload/initial read and IPC subscription.
  syncFromDesktopPreferences(readDesktopPresentationPreference())

  const themePort = {
    getTheme: () => themeSnapshot,
    setTheme: (next: ThemePreference) => {
      if (next !== 'light' && next !== 'dark' && next !== 'system') return
      if (!saveDesktopPresentationPreference({ theme: next })) return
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
    localePort,
    dispose: () => {
      media?.removeEventListener?.('change', onMediaChange)
      window.removeEventListener?.('storage', onPreferenceStorage)
      unsubscribeDesktopPreferences()
    },
  }
}

function queryFlagEnabled(name: string): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get(name) === '1'
}

function isSaveDataEnabled(): boolean {
  const nav = typeof navigator === 'undefined'
    ? undefined
    : (navigator as Navigator & { connection?: { saveData?: boolean } })
  return nav?.connection?.saveData === true
}

export function StandaloneApp({
  preferences,
  localePort,
}: {
  preferences: ArkmeSettingsPreferences
  localePort: StandaloneLocalePort
}) {
  const locale = useArkmeLocale()
  const gateEnabled = startupAuthGateEnabled()
  const webMode = isArkmeWebRuntimeMode()
  const authState = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const authenticated = authState.auth?.status === 'authenticated'
  const shouldMountWorkspace = !gateEnabled || authenticated
  const notificationCoordinator = useMemo(
    () => createStandaloneNotificationCoordinator({ loadWorkspace: loadAuthenticatedWorkspace }),
    [],
  )
  // Keep desktop notification subscription & resolution outside StandaloneChunkErrorBoundary
  // so crashing/unmounting the workspace never unregisters the host V2 consumer before recovery.
  useEffect(() => (
    shouldMountWorkspace ? notificationCoordinator.start() : undefined
  ), [notificationCoordinator, shouldMountWorkspace])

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
    return connectArkmeLocale(preferences.locale as unknown as Parameters<typeof connectArkmeLocale>[0])
  }, [preferences])

  useEffect(() => {
    if (shouldMountWorkspace) return
    return startArkmeAuthRevalidation()
  }, [shouldMountWorkspace])

  // In Desktop upright mode, eagerly warm the workspace chunk at t=0 in parallel with auth.status
  // so signed-in Desktop users never hit a second loading flash after auth resolves.
  useEffect(() => {
    if (webMode) return
    void loadAuthenticatedWorkspace().catch(() => undefined)
  }, [webMode])

  const authResolvedUnauthenticated = gateEnabled && !authenticated && authState.auth !== undefined
  useEffect(() => {
    if (webMode) return
    if (!authResolvedUnauthenticated) {
      setDesktopRuntimeUnauthenticatedState('loading')
      return
    }
    let cancelled = false
    setDesktopRuntimeUnauthenticatedState('loading')
    reportDesktopRuntimePageState({
      status: 'loading',
      directRecordingBusy: false,
      pendingLocalRecordings: false,
    })
    void checkAnyPendingLocalMicrophoneRecordings().then(outcome => {
      if (cancelled) return
      if (outcome === 'none') {
        setDesktopRuntimeUnauthenticatedState('ready')
        reportDesktopRuntimePageState({
          status: 'ready',
          directRecordingBusy: false,
          pendingLocalRecordings: false,
        })
      } else if (outcome === 'has-pending') {
        setDesktopRuntimeUnauthenticatedState('pending')
        reportDesktopRuntimePageState({
          status: 'ready',
          directRecordingBusy: false,
          pendingLocalRecordings: true,
        })
      } else {
        setDesktopRuntimeUnauthenticatedState('error')
        reportDesktopRuntimePageState({
          status: 'error',
          directRecordingBusy: false,
          pendingLocalRecordings: false,
        })
      }
    })
    return () => { cancelled = true }
  }, [webMode, authResolvedUnauthenticated])
  useEffect(() => {
    if (!webMode || !authResolvedUnauthenticated || isSaveDataEnabled()) return
    const timer = window.setTimeout(() => {
      void loadAuthenticatedWorkspace().catch(() => undefined)
    }, 1500)
    return () => { window.clearTimeout(timer) }
  }, [webMode, authResolvedUnauthenticated])

  const workspaceLoadingLabel = locale === 'en' ? 'Loading Arkme workspace…' : '正在加载即我工作台…'
  const workspaceFallback = webMode
    ? <div style={loadingFallbackStyle} role="status">{workspaceLoadingLabel}</div>
    : <DesktopArkoHomeSkeleton statusText={workspaceLoadingLabel} />
  const desktopCheckingFallback = webMode
    ? undefined
    : <DesktopArkoHomeSkeleton statusText={loginT('gate.checking')} />

  return <div
    data-slot="root"
    data-arkme-standalone-shell="true"
    style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden' }}
  >
    {shouldMountWorkspace
      ? <StandaloneChunkErrorBoundary
        locale={locale}
        enableHomeRecovery
        onRecoverHomeAction={notificationCoordinator.enterCrashRecovery}
      >
        <Suspense fallback={workspaceFallback}>
          <LazyStandaloneAuthenticatedWorkspace
            preferences={preferences}
            loginT={loginT}
            gateEnabled={gateEnabled}
            onWorkspaceReady={notificationCoordinator.markWorkspaceReady}
            onRecoverHome={notificationCoordinator.recoverToHome}
          />
        </Suspense>
      </StandaloneChunkErrorBoundary>
      : <div
        data-arkme-workspace-placeholder="true"
        aria-hidden="true"
        style={{ width: '100%', height: '100%' }}
      />}

    {gateEnabled && <div data-shell-overlay="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 1000 }}>
      <ArkmeStartupAuthGate
        t={loginT}
        {...(desktopCheckingFallback === undefined ? {} : { checkingFallback: desktopCheckingFallback })}
      />
      {webMode && !authenticated && <button
        type="button"
        data-arkme-web-locale-toggle="true"
        style={webLocaleToggleStyle}
        aria-label={locale === 'en' ? 'Switch to Simplified Chinese' : '切换为 English'}
        onClick={() => { localePort.setLocale(locale === 'en' ? 'zh-CN' : 'en') }}
      >
        {locale === 'en' ? '简体中文' : 'English'}
      </button>}
    </div>}
    <ArkmeLogoutFailureToast />
    <DesktopHarnessReadinessCommit />
  </div>
}

function mountStandaloneShell(): void {
  const bootCleanup = (window as { __arkmeBootCleanup?: () => void }).__arkmeBootCleanup
  installArkmeShellExtensionsBridge()
  const baseStyle = document.createElement('style')
  baseStyle.dataset.arkmeStandaloneBase = 'true'
  baseStyle.textContent = STANDALONE_BASE_CSS
  document.head.appendChild(baseStyle)

  const { preferences, localePort } = createStandalonePreferences()
  const host = document.getElementById('arkme-standalone-root') ?? (() => {
    const el = document.createElement('div')
    el.id = 'arkme-standalone-root'
    document.body.appendChild(el)
    return el
  })()

  const root = createRoot(host)
  const fallback = <div style={loadingFallbackStyle} />
  const initialLocale = localePort.getLocale().active === 'en' ? 'en' : 'zh'
  if (queryFlagEnabled('arkmeScreenshot')) {
    root.render(<StandaloneChunkErrorBoundary locale={initialLocale}><Suspense fallback={fallback}><LazyArkmeScreenshotWindow /></Suspense></StandaloneChunkErrorBoundary>)
    bootCleanup?.()
    return
  }
  if (queryFlagEnabled('arkmeConversation')) {
    root.render(<StandaloneChunkErrorBoundary locale={initialLocale}><Suspense fallback={fallback}><LazyArkmeConversationWindow /></Suspense></StandaloneChunkErrorBoundary>)
    bootCleanup?.()
    return
  }
  if (queryFlagEnabled('arkmeLongArticle')) {
    root.render(<StandaloneChunkErrorBoundary locale={initialLocale}><Suspense fallback={fallback}><LazyArkmeLongArticleWindow /></Suspense></StandaloneChunkErrorBoundary>)
    bootCleanup?.()
    return
  }
  if (queryFlagEnabled('arkmeMiniApp')) {
    root.render(<StandaloneChunkErrorBoundary locale={initialLocale}><Suspense fallback={fallback}><LazyArkmeMiniAppWindow /></Suspense></StandaloneChunkErrorBoundary>)
    bootCleanup?.()
    return
  }
  if (queryFlagEnabled('arkmeQuickArko')) {
    root.render(<StandaloneChunkErrorBoundary locale={initialLocale}><Suspense fallback={fallback}><LazyArkmeQuickArkoWindow /></Suspense></StandaloneChunkErrorBoundary>)
    bootCleanup?.()
    return
  }
  installDesktopRuntimeRefreshBridge()
  reportDesktopRuntimePageState({
    status: 'loading',
    directRecordingBusy: false,
    pendingLocalRecordings: false,
  })
  const renderApp = () => {
    root.render(
      <StandaloneChunkErrorBoundary locale={initialLocale} enableHomeRecovery>
        <StandaloneApp preferences={preferences} localePort={localePort} />
      </StandaloneChunkErrorBoundary>,
    )
    bootCleanup?.()
  }
  const bootstrapPending = isArkmeWebRuntimeMode() ? undefined : claimDesktopStandaloneBootstrapPromise()
  if (bootstrapPending === undefined) {
    renderApp()
    return
  }
  // Warm the authenticated workspace chunk in parallel with bootstrap hydration so Frame 1 skips Suspense fallback too.
  void loadAuthenticatedWorkspace().catch(() => undefined)
  // If the HTML early-prefetch already settled (or settles within 120ms), render directly with hydrated
  // auth + conversation list + top avatars on Frame 1; otherwise mount immediately and hydrate reactively.
  let rendered = false
  const renderOnce = () => {
    if (rendered) return
    rendered = true
    window.clearTimeout(fallbackTimer)
    renderApp()
  }
  const fallbackTimer = window.setTimeout(renderOnce, 120)
  void bootstrapPending.finally(renderOnce)
}

if (typeof document !== 'undefined' && !(globalThis as { __ARKME_SKIP_STANDALONE_AUTO_MOUNT__?: boolean }).__ARKME_SKIP_STANDALONE_AUTO_MOUNT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountStandaloneShell, { once: true })
  } else {
    mountStandaloneShell()
  }
}
