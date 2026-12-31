// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { resolveDingTalkImportMiniAppExtensionId } from './chat-import-miniapp-config.js'
import { tr, useArkmeLocale } from './locale.js'
import { miniAppWindowBridge, normalizeMiniAppLaunchParams, openMiniAppInWindowOrFallback } from './miniapp-window.js'
import { resolveCalendarMiniAppExtensionId } from './calendar-miniapp-config.js'
import { arkmeTagSpaceMiniAppPref, resolveTagSpaceMiniAppExtensionId } from './tag-space-miniapp-config.js'
import { arkmeUi } from './ui-controller.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'

interface MiniAppLaunchErrorState {
  message: string
  notFound: boolean
  fallbackWebUrl?: string
  fallbackLabel?: string
}

function isMiniAppNotFoundError(error: unknown): boolean {
  const rec = error as { code?: unknown; body?: { code?: unknown; message?: unknown }; message?: unknown } | undefined
  const code = typeof rec?.body?.code === 'string'
    ? rec.body.code
    : typeof rec?.code === 'string'
      ? rec.code
      : ''
  const msg = typeof rec?.body?.message === 'string'
    ? rec.body.message
    : error instanceof Error
      ? error.message
      : typeof rec?.message === 'string'
        ? rec.message
        : ''
  return /miniapp_not_found|extension_not_found/i.test(code) || /miniapp_not_found|extension_not_found/i.test(msg)
}

function launchErrorMessage(error: unknown, notFound: boolean): string {
  if (notFound) {
    return tr('该小程序尚未在当前环境发布或暂不可用，可改用网页版打开。')
  }
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message
  }
  return tr('打开小程序失败，请稍后重试')
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    zIndex: 130,
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    boxSizing: 'border-box',
    background: 'rgba(17, 24, 39, 0.52)',
    backdropFilter: 'blur(4px)',
    WebkitBackdropFilter: 'blur(4px)',
  },
  card: {
    width: 'min(400px, calc(100vw - 32px))',
    borderRadius: 18,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    padding: '18px 20px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    boxShadow: '0 24px 64px rgba(15, 23, 42, 0.3)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    margin: 0,
    fontSize: 15,
    lineHeight: '22px',
    fontWeight: 650,
  },
  body: {
    margin: 0,
    fontSize: 13,
    lineHeight: '20px',
    color: arkmeTheme.secondary,
    overflowWrap: 'anywhere',
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 4,
  },
  secondaryBtn: {
    height: 34,
    padding: '0 14px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  primaryLink: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 34,
    padding: '0 14px',
    borderRadius: 9,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    font: 'inherit',
    fontSize: 13,
    fontWeight: 600,
    textDecoration: 'none',
    cursor: 'pointer',
  },
}

/**
 * Global MiniApp player host mounted once inside `ArkmePersistentClientRuntime`
 * (covers both full DSH and standalone-core workspaces).
 */
export function ArkmeMiniAppPlayerHost() {
  useArkmeLocale()
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const authState = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const authScope = authState.auth?.status === 'authenticated'
    ? `${authState.auth.environment}:${String(authState.auth.userId)}`
    : undefined
  const launchRequest = ui.miniAppLaunchRequest

  const [session, setSession] = useState<DesktopMiniAppSessionSummary>()
  const [modalLiveLaunchParams, setModalLiveLaunchParams] = useState<{ revision: number; initialRevision?: number; params: Record<string, string> }>()
  const [activeAccountKey, setActiveAccountKey] = useState<string>()
  const [activeShareUrl, setActiveShareUrl] = useState<string>()
  const [activeTeamMeta, setActiveTeamMeta] = useState<{ teamLabel?: string; teamScene?: string; teamAccentColor?: string }>({})
  const [loading, setLoading] = useState(false)
  const [openError, setOpenError] = useState<MiniAppLaunchErrorState>()

  const handledRevisionRef = useRef<number>(0)
  const abortRef = useRef<AbortController | null>(null)
  const lastAuthScopeRef = useRef<string | undefined>(authScope)
  const activeModalSessionRef = useRef<DesktopMiniAppSessionSummary | undefined>(undefined)
  activeModalSessionRef.current = session
  const activeModalAccountKeyRef = useRef<string | undefined>(undefined)
  activeModalAccountKeyRef.current = activeAccountKey

  useEffect(() => {
    if (lastAuthScopeRef.current === authScope) return
    lastAuthScopeRef.current = authScope
    abortRef.current?.abort()
    abortRef.current = null
    setSession(undefined)
    setModalLiveLaunchParams(undefined)
    setActiveAccountKey(undefined)
    setActiveShareUrl(undefined)
    setLoading(false)
    setOpenError(undefined)
    arkmeUi.dismissMiniAppLaunch()
  }, [authScope])

  useEffect(() => {
    const unregisterHost = arkmeUi.registerMiniAppHost()
    return () => {
      unregisterHost()
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  useEffect(() => {
    if (ui.calendarOpen !== true || !authScope) return
    const calendarDate = ui.calendarInitialDate
    arkmeUi.hideCalendar()
    const extensionId = resolveCalendarMiniAppExtensionId(authScope)
    if (!extensionId) {
      setOpenError({
        message: tr('即我日历小程序尚未在当前环境发布，请稍后重试。'),
        notFound: true,
      })
      return
    }
    arkmeUi.openMiniApp({
      extensionId,
      singleInstance: true,
      launchSource: 'desktop_calendar',
      accountKey: authScope,
      ...(calendarDate ? { launchParams: { date: calendarDate } } : {}),
    })
  }, [ui.calendarOpen, ui.calendarInitialDate, authScope])

  useEffect(() => {
    if (ui.tagSpaceOpen !== true || !authScope) return
    const launchParams = ui.tagSpaceLaunchParams
    arkmeUi.hideTagSpace()
    const extensionId = resolveTagSpaceMiniAppExtensionId(authScope)
    const fallbackTag = launchParams?.tag?.trim() ?? ''
    if (
      !extensionId ||
      !arkmeTagSpaceMiniAppPref.isEnabled(authScope) ||
      arkmeTagSpaceMiniAppPref.isUninstalled(authScope)
    ) {
      if (fallbackTag) {
        arkmeUi.showTagSearch(fallbackTag)
      } else {
        arkmeUi.showSearch()
      }
      return
    }
    arkmeUi.openMiniApp({
      extensionId,
      singleInstance: true,
      launchSource: launchParams?.entry_source || 'desktop_tags',
      accountKey: authScope,
      ...(launchParams && Object.keys(launchParams).length > 0 ? { launchParams } : {}),
    })
  }, [ui.tagSpaceOpen, ui.tagSpaceRevision, ui.tagSpaceLaunchParams, authScope])

  useEffect(() => {
    if (!launchRequest || launchRequest.revision === handledRevisionRef.current) return
    handledRevisionRef.current = launchRequest.revision
    if (launchRequest.accountKey && authScope && launchRequest.accountKey !== authScope) {
      arkmeUi.dismissMiniAppLaunch(launchRequest.revision)
      return
    }
    const { revision, extensionId, systemSlug, version, shareRef, launchParams, conversationContext, singleInstance, launchTeamRef, launchTeamHint, launchSource, accountKey, shareUrl, fallbackWebUrl, fallbackLabel, teamLabel, teamScene, teamAccentColor } = launchRequest
    const resolvedLaunchAccountKey = accountKey ?? authScope
    const existingModalSession = activeModalSessionRef.current
    if (
      miniAppWindowBridge() === undefined &&
      existingModalSession !== undefined &&
      existingModalSession.sourceKind === 'cloud' &&
      existingModalSession.trustTier === 'system' &&
      existingModalSession.systemSlug === 'mail' &&
      existingModalSession.conversationKind === undefined &&
      conversationContext === undefined &&
      systemSlug === 'mail' &&
      (resolvedLaunchAccountKey === undefined || resolvedLaunchAccountKey === activeModalAccountKeyRef.current)
    ) {
      const nextParams = normalizeMiniAppLaunchParams(launchParams) ?? { route: 'home' }
      setModalLiveLaunchParams((prev) => ({
        revision: (prev?.revision ?? 0) + 1,
        initialRevision: prev?.initialRevision ?? 0,
        params: nextParams,
      }))
      arkmeUi.dismissMiniAppLaunch(revision)
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    // Unmount any currently open modal so its cleanup invokes miniapps.desktop.close
    // and the loading dialog is immediately visible to the user.
    setSession(undefined)
    setModalLiveLaunchParams(undefined)
    setActiveAccountKey(undefined)
    setActiveShareUrl(undefined)
    setLoading(true)
    setOpenError(undefined)

    void openMiniAppInWindowOrFallback({
      ...(extensionId === undefined ? {} : { extensionId }),
      ...(systemSlug === undefined ? {} : { systemSlug }),
      ...(version === undefined ? {} : { version }),
      ...(shareRef === undefined ? {} : { shareRef }),
      ...(launchSource === undefined ? {} : { launchSource }),
      ...(launchTeamRef === undefined ? {} : { launchTeamRef }),
      ...(launchTeamHint === undefined ? {} : { launchTeamHint }),
      ...(launchParams === undefined ? {} : { launchParams }),
      ...(conversationContext === undefined ? {} : { conversationContext }),
      ...(singleInstance === true ? { singleInstance: true } : {}),
      ...(resolvedLaunchAccountKey === undefined ? {} : { accountKey: resolvedLaunchAccountKey }),
      ...(shareUrl === undefined ? {} : { shareUrl }),
      ...(teamLabel === undefined ? {} : { teamLabel }),
      ...(teamScene === undefined ? {} : { teamScene }),
      ...(teamAccentColor === undefined ? {} : { teamAccentColor }),
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted || abortRef.current !== controller) return
      abortRef.current = null
      setLoading(false)
      // Best-effort recent touch only after opening succeeds so failed/aborted opens don't pollute recents.
      // Never emit recent.touch for strict_isolated MiniApps (e.g. DingTalk archive).
      const openedSession = 'session' in result ? result.session : undefined
      const resolvedExtensionId = openedSession?.extensionId ?? extensionId ?? ''
      const isStrictIsolatedOpen =
        openedSession?.privacyTier === 'strict_isolated' ||
        (resolvedLaunchAccountKey !== undefined &&
          resolvedExtensionId !== '' &&
          resolveDingTalkImportMiniAppExtensionId(resolvedLaunchAccountKey) === resolvedExtensionId)
      const isMailSystemOpen = openedSession?.systemSlug === 'mail' || systemSlug === 'mail'
      if (resolvedLaunchAccountKey && resolvedExtensionId !== '' && !isStrictIsolatedOpen && !isMailSystemOpen) {
        const lastPage = typeof launchParams?.page === 'string' ? launchParams.page.trim() : ''
        const directTeamId = launchTeamHint?.teamId
        const teamJotmoId = launchTeamHint?.teamJotmoId?.trim() ?? ''
        void callArkme('miniapps.recent.touch', {
          expectedAccountKey: resolvedLaunchAccountKey,
          extensionId: resolvedExtensionId,
          ...(launchSource ? { source: launchSource } : { source: 'desktop' }),
          ...(launchTeamRef ? { launchTeamRef } : {}),
          ...(directTeamId && directTeamId > 0 ? { lastTeamId: directTeamId } : {}),
          ...(teamJotmoId ? { teamJotmoId } : {}),
          ...(lastPage ? { lastPage } : {}),
        }).catch(() => undefined)
      }
      if (result.mode === 'modal') {
        setSession(result.session)
        setActiveAccountKey(accountKey ?? authScope)
        setActiveShareUrl(shareUrl)
        setActiveTeamMeta({
          ...(teamLabel ? { teamLabel } : {}),
          ...(teamScene ? { teamScene } : {}),
          ...(teamAccentColor ? { teamAccentColor } : {}),
        })
      } else {
        setSession(undefined)
        setActiveAccountKey(undefined)
        setActiveShareUrl(undefined)
        setActiveTeamMeta({})
      }
      arkmeUi.dismissMiniAppLaunch(revision)
    }).catch((error: unknown) => {
      if (controller.signal.aborted || abortRef.current !== controller) return
      abortRef.current = null
      setLoading(false)
      setSession(undefined)
      const notFound = isMiniAppNotFoundError(error)
      setOpenError({
        message: launchErrorMessage(error, notFound),
        notFound,
        ...(fallbackWebUrl === undefined ? {} : { fallbackWebUrl }),
        ...(fallbackLabel === undefined ? {} : { fallbackLabel }),
      })
      arkmeUi.dismissMiniAppLaunch(revision)
    })
  }, [launchRequest, authScope])

  useEffect(() => {
    if (!openError && !loading) return
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (loading) {
        abortRef.current?.abort()
        abortRef.current = null
        setLoading(false)
      }
      if (openError) {
        setOpenError(undefined)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [loading, openError])

  if (session !== undefined) {
    return (
      <ArkmeMiniAppPlayerModal
        session={session}
        {...(modalLiveLaunchParams === undefined ? {} : { liveLaunchParams: modalLiveLaunchParams })}
        {...(activeAccountKey === undefined ? {} : { accountKey: activeAccountKey })}
        {...(activeShareUrl === undefined ? {} : { shareUrl: activeShareUrl })}
        {...(activeTeamMeta.teamLabel ? { teamLabel: activeTeamMeta.teamLabel } : {})}
        {...(activeTeamMeta.teamScene ? { teamScene: activeTeamMeta.teamScene } : {})}
        {...(activeTeamMeta.teamAccentColor ? { teamAccentColor: activeTeamMeta.teamAccentColor } : {})}
        onClose={() => {
          const closingSession = session
          abortRef.current?.abort()
          abortRef.current = null
          setLoading(false)
          setSession(undefined)
          setModalLiveLaunchParams(undefined)
          setActiveAccountKey(undefined)
          setActiveShareUrl(undefined)
          if (closingSession.conversationKind !== undefined) {
            void callArkme('miniapps.desktop.destroy-session', { sessionId: closingSession.sessionId }).catch(() => undefined)
          }
        }}
        onOpenConversationSource={(source, dismiss) => {
          arkmeUi.selectSource(source)
          if (dismiss) {
            const closingSession = session
            abortRef.current?.abort()
            abortRef.current = null
            setLoading(false)
            setSession(undefined)
            setModalLiveLaunchParams(undefined)
            setActiveAccountKey(undefined)
            setActiveShareUrl(undefined)
            if (closingSession.conversationKind !== undefined) {
              void callArkme('miniapps.desktop.destroy-session', { sessionId: closingSession.sessionId }).catch(() => undefined)
            }
          }
        }}
      />
    )
  }

  if (loading) {
    const nonBlockingWindowLaunch = miniAppWindowBridge() !== undefined
    const dialog = (
      <div style={nonBlockingWindowLaunch ? {
        position: 'fixed',
        zIndex: 130,
        right: 20,
        bottom: 20,
        pointerEvents: 'none',
      } : styles.backdrop}
      >
        <section
          style={{
            ...styles.card,
            ...(nonBlockingWindowLaunch ? { width: 320, pointerEvents: 'auto' } : {}),
          }}
          role={nonBlockingWindowLaunch ? 'status' : 'dialog'}
          {...(nonBlockingWindowLaunch ? {} : { 'aria-modal': 'true' as const })}
          aria-label={tr('正在打开小程序')}
          data-miniapp-launch-loading="true"
        >
          <div style={styles.header}>
            <h3 style={styles.title}>{tr('正在打开小程序…')}</h3>
            <ArkmeCloseButton
              type="button"
              aria-label={tr('取消打开小程序')}
              onClick={() => {
                abortRef.current?.abort()
                abortRef.current = null
                setLoading(false)
              }}
            />
          </div>
          <p style={styles.body}>{tr('正在加载小程序运行环境，请稍候…')}</p>
        </section>
      </div>
    )
    return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
  }

  if (openError !== undefined) {
    const dialog = (
      <div
        style={styles.backdrop}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setOpenError(undefined)
        }}
      >
        <section
          style={styles.card}
          role="alertdialog"
          aria-modal="true"
          aria-label={tr('暂无法打开小程序')}
          data-miniapp-launch-error="true"
          data-miniapp-launch-error-not-found={openError.notFound ? 'true' : 'false'}
        >
          <div style={styles.header}>
            <h3 style={styles.title}>{tr('暂无法打开小程序')}</h3>
            <ArkmeCloseButton
              type="button"
              aria-label={tr('关闭提示')}
              onClick={() => setOpenError(undefined)}
            />
          </div>
          <p style={styles.body}>{openError.message}</p>
          <div style={styles.actions}>
            <button
              type="button"
              style={styles.secondaryBtn}
              onClick={() => setOpenError(undefined)}
            >
              {tr('关闭')}
            </button>
            {openError.fallbackWebUrl && (
              <a
                data-miniapp-launch-fallback-link="true"
                href={openError.fallbackWebUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={styles.primaryLink}
                onClick={() => setOpenError(undefined)}
              >
                {openError.fallbackLabel ?? tr('打开网页版')}
              </a>
            )}
          </div>
        </section>
      </div>
    )
    return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
  }

  return null
}
