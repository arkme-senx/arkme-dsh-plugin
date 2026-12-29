// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：桌面端通用右侧半屏侧边栏小程序容器基建)
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import { recordingBatchOffset } from '../recording-time.js'
import type { ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { ARKME_CONVERSATION_HEADER_HEIGHT } from './arkme-layout.js'
import { arkmeTheme } from './arkme-theme.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  type CommonGroupsMiniAppChangedDetail,
} from './common-groups-miniapp-config.js'
import { resolveAndLocateConversationMessage } from './conversation-miniapp-locate.js'
import { useArkmeEffectiveTimeZone } from './display-time-zone.js'
import { tr } from './locale.js'
import { openPreloadedMiniAppSessionInWindowOrFallback } from './miniapp-window.js'
import { useResizableNoteDetail } from './use-resizable-note-detail.js'

export type DesktopMiniAppSidebarConversationBinding =
  | { kind: 'direct'; sourceRef: string; titleHint?: string }
  | { kind: 'group'; sourceRef: string; titleHint?: string }
  | { kind: 'quick_note'; sourceRef: string; titleHint?: string }
  | { kind: 'team_channel'; conversationRef: string; teamSide: 'team' | 'external'; titleHint?: string }

export interface ArkmeMiniAppSidebarPanelProps {
  accountKey: string
  extensionId: string
  title: string
  conversationContext: DesktopMiniAppSidebarConversationBinding
  conversationSource?: ArkmeSourceItem | undefined
  readingDate?: string | undefined
  launchParams?: Record<string, string> | undefined
  launchParamsRevision?: number | undefined
  launchSource?: string
  returnFocusRef?: RefObject<HTMLElement>
  onClose: () => void
  onOpenConversationSource?: (source: ArkmeSourceItem, dismiss: boolean) => void
  onFallbackNative?: () => void
}

const styles: Record<string, CSSProperties> = {
  drawer: {
    position: 'absolute',
    top: ARKME_CONVERSATION_HEADER_HEIGHT,
    right: 0,
    bottom: 0,
    zIndex: 12,
    width: 'clamp(380px, 44%, 560px)',
    maxWidth: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
    boxShadow: '-12px 0 28px rgba(29,32,40,.08)',
    overflow: 'hidden',
  },
  fallbackHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '12px 14px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    flex: 'none',
  },
  fallbackTitle: {
    margin: 0,
    fontSize: 14,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  statePane: {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: '24px 20px',
    textAlign: 'center',
    color: arkmeTheme.secondary,
    fontSize: 13,
  },
  retryBtn: {
    height: 32,
    padding: '0 14px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
}

/**
 * Reusable desktop right-side half-screen sidebar container for conversation-bound MiniApps
 * (e.g., `display.presentation === "sheet"` such as 「共同群聊」 / 「对话日历」).
 *
 * - Default width: `clamp(380px, 44%, 560px)` with user-resizable drag handle;
 *   automatically degrades to `maxWidth: 100%` overlay drawer on narrow windows (< 420px).
 * - Session lifecycle: opens on mount, immediately destroys the isolated sandbox session on
 *   unmount, conversation switch, account switch, or close (unless handed off via pop-out).
 */
export function ArkmeMiniAppSidebarPanel({
  accountKey,
  extensionId,
  title,
  conversationContext,
  conversationSource,
  readingDate,
  launchParams,
  launchParamsRevision,
  launchSource = 'conversation_sidebar',
  returnFocusRef,
  onClose,
  onOpenConversationSource,
  onFallbackNative,
}: ArkmeMiniAppSidebarPanelProps) {
  const panelRef = useRef<HTMLElement>(null)
  const resize = useResizableNoteDetail(panelRef, 'miniapp-sidebar', tr('调整小程序侧边栏宽度'), undefined, true)
  const timezone = useArkmeEffectiveTimeZone()
  const [session, setSession] = useState<DesktopMiniAppSessionSummary | undefined>()
  const [openedLaunchParamsRevision, setOpenedLaunchParamsRevision] = useState<number>(0)
  const [loading, setLoading] = useState(true)
  const [showSlowLoading, setShowSlowLoading] = useState(false)
  const [error, setError] = useState('')
  const [reloadNonce, setReloadNonce] = useState(0)
  const sessionIdRef = useRef<string>('')
  const poppedOutRef = useRef(false)
  const poppingOutSessionIdRef = useRef<string>('')
  const mountedRef = useRef(true)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const readingDateRef = useRef<string | undefined>(readingDate)
  readingDateRef.current = readingDate
  const launchParamsRef = useRef<Record<string, string> | undefined>(launchParams)
  launchParamsRef.current = launchParams
  const launchParamsRevisionRef = useRef<number>(launchParamsRevision ?? 0)
  launchParamsRevisionRef.current = launchParamsRevision ?? 0
  const conversationSourceRef = useRef<ArkmeSourceItem | undefined>(conversationSource)
  conversationSourceRef.current = conversationSource
  const timezoneRef = useRef(timezone)
  timezoneRef.current = timezone

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<CommonGroupsMiniAppChangedDetail | undefined>).detail
      if (
        detail?.action === 'uninstalled' &&
        detail.extensionId &&
        detail.extensionId.trim().toLowerCase() === extensionId.trim().toLowerCase()
      ) {
        onCloseRef.current()
      }
    }
    window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
  }, [extensionId])

  const bindingKey = conversationContext.kind === 'direct' || conversationContext.kind === 'group' || conversationContext.kind === 'quick_note'
    ? `${conversationContext.kind}:${conversationContext.sourceRef}`
    : `team_channel:${conversationContext.teamSide}:${conversationContext.conversationRef}`

  const destroySessionIfOwned = useCallback((sid: string) => {
    const trimmed = sid.trim()
    if (!trimmed || poppedOutRef.current || poppingOutSessionIdRef.current === trimmed) return
    void callArkme('miniapps.desktop.destroy-session', { sessionId: trimmed }).catch(() => undefined)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    poppedOutRef.current = false
    setLoading(true)
    setShowSlowLoading(false)
    setError('')
    setSession(undefined)
    sessionIdRef.current = ''
    // Suppress jarring "正在加载…" flashes when Local-First cached open finishes within 180ms.
    const slowLoadingTimer = globalThis.setTimeout(() => {
      if (!controller.signal.aborted && mountedRef.current) {
        setShowSlowLoading(true)
      }
    }, 180)

    void (async () => {
      try {
        const tz = timezoneRef.current
        const tzOffsetMillis = recordingBatchOffset(Date.now(), tz)
        const initialRev = launchParamsRevisionRef.current
        const opened = await callArkme<DesktopMiniAppSessionSummary>(
          'miniapps.desktop.open',
          {
            extensionId,
            launchSource,
            conversationContext:
              conversationContext.kind === 'quick_note' || conversationContext.kind === 'direct' || conversationContext.kind === 'group'
                ? { ...conversationContext, timezone: tz, timezoneOffsetMillis: tzOffsetMillis }
                : conversationContext,
            ...(readingDateRef.current && (conversationContext.kind === 'direct' || conversationContext.kind === 'group' || conversationContext.kind === 'quick_note')
              ? { readingDate: readingDateRef.current }
              : {}),
            ...(launchParamsRef.current && Object.keys(launchParamsRef.current).length > 0
              ? { launchParams: launchParamsRef.current }
              : {}),
          },
          controller.signal,
        )
        if (controller.signal.aborted) {
          void callArkme('miniapps.desktop.destroy-session', { sessionId: opened.sessionId }).catch(() => undefined)
          return
        }
        globalThis.clearTimeout(slowLoadingTimer)
        sessionIdRef.current = opened.sessionId
        setOpenedLaunchParamsRevision(initialRev)
        setSession(opened)
        setLoading(false)
        setShowSlowLoading(false)
      } catch (err) {
        if (controller.signal.aborted) return
        globalThis.clearTimeout(slowLoadingTimer)
        setError(err instanceof Error ? err.message : tr('打开小程序侧边栏失败，请重试'))
        setLoading(false)
        setShowSlowLoading(false)
      }
    })()

    return () => {
      globalThis.clearTimeout(slowLoadingTimer)
      controller.abort()
      const sid = sessionIdRef.current
      sessionIdRef.current = ''
      destroySessionIfOwned(sid)
    }
  }, [accountKey, extensionId, bindingKey, launchSource, reloadNonce, destroySessionIfOwned])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const trigger = typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        Boolean(panelRef.current?.querySelector('[data-arkme-miniapp-sublayer="true"]')) ||
        Array.from(document.querySelectorAll('[data-arkme-image-preview-viewport], [aria-modal="true"], [role="menu"]'))
          .some((overlay) => !overlay.contains(panelRef.current))
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
    }
    const panel = panelRef.current
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      const active = document.activeElement
      const target = returnFocusRef === undefined ? trigger : returnFocusRef.current
      if (target?.isConnected && (active === document.body || active === null || panel?.contains(active))) {
        target.focus({ preventScroll: true })
      }
    }
  }, [returnFocusRef])

  const handlePopOutToWindow = useCallback(() => {
    if (!session) return
    const currentSession = session
    if (poppingOutSessionIdRef.current === currentSession.sessionId) return
    poppingOutSessionIdRef.current = currentSession.sessionId
    void openPreloadedMiniAppSessionInWindowOrFallback(currentSession, { accountKey })
      .then((res) => {
        if (poppingOutSessionIdRef.current === currentSession.sessionId) {
          poppingOutSessionIdRef.current = ''
        }
        if (res.mode === 'window') {
          poppedOutRef.current = true
          if (mountedRef.current && sessionIdRef.current === currentSession.sessionId) {
            onCloseRef.current()
          }
          return
        }
        // No desktop window bridge (Web / legacy shell): keep the sidebar player open unless already unmounted/switched.
        poppedOutRef.current = false
        if (!mountedRef.current || sessionIdRef.current !== currentSession.sessionId) {
          void callArkme('miniapps.desktop.destroy-session', { sessionId: currentSession.sessionId }).catch(() => undefined)
        }
      })
      .catch(() => {
        if (poppingOutSessionIdRef.current === currentSession.sessionId) {
          poppingOutSessionIdRef.current = ''
        }
        poppedOutRef.current = false
        if (!mountedRef.current || sessionIdRef.current !== currentSession.sessionId) {
          void callArkme('miniapps.desktop.destroy-session', { sessionId: currentSession.sessionId }).catch(() => undefined)
        }
      })
  }, [session, accountKey])

  const handleOpenConversationSource = useCallback(
    (source: ArkmeSourceItem, dismiss: boolean) => {
      onOpenConversationSource?.(source, dismiss)
      if (dismiss) {
        onCloseRef.current()
      }
    },
    [onOpenConversationSource],
  )

  const supportsLocateMessage =
    conversationSource !== undefined &&
    (conversationContext.kind === 'direct' || conversationContext.kind === 'group' || conversationContext.kind === 'quick_note')

  const handleLocateConversationMessage = useCallback(
    async (
      sessionId: string,
      payload: Record<string, unknown>,
      dismiss: boolean,
      signal?: AbortSignal,
    ): Promise<{ status: string }> => {
      return await resolveAndLocateConversationMessage({
        sessionId,
        payload,
        dismiss,
        timezone: timezoneRef.current,
        getCurrentSource: () => conversationSourceRef.current,
        isStillCurrent: () =>
          mountedRef.current && !signal?.aborted && sessionIdRef.current === sessionId,
        signal,
        onDismiss: () => onCloseRef.current(),
      })
    },
    [],
  )

  return (
    <aside
      ref={panelRef}
      role="complementary"
      aria-label={title}
      data-arkme-miniapp-sidebar="true"
      data-arkme-miniapp-extension-id={extensionId}
      style={{ ...styles.drawer, ...resize.style }}
    >
      {resize.handle}
      {session ? (
        <ArkmeMiniAppPlayerModal
          session={session}
          accountKey={accountKey}
          presentation="sidebar"
          {...(readingDate !== undefined ? { conversationReadingDate: readingDate } : {})}
          {...(launchParams !== undefined && launchParamsRevision !== undefined
            ? { liveLaunchParams: { revision: launchParamsRevision, initialRevision: openedLaunchParamsRevision, params: launchParams } }
            : {})}
          {...(supportsLocateMessage ? { onLocateConversationMessage: handleLocateConversationMessage } : {})}
          onClose={onClose}
          onPopOutToWindow={handlePopOutToWindow}
          onOpenConversationSource={handleOpenConversationSource}
        />
      ) : (
        <>
          <header style={styles.fallbackHeader}>
            <h3 style={styles.fallbackTitle}>{title}</h3>
            <ArkmeCloseButton type="button" aria-label={tr('关闭小程序侧边栏')} onClick={onClose} />
          </header>
          <div style={styles.statePane} role={error ? 'alert' : 'status'}>
            {loading ? (
              showSlowLoading ? <span>{tr('正在加载「{v0}」…', { v0: title })}</span> : null
            ) : (
              <>
                <span>{error || tr('暂时无法加载小程序')}</span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <button type="button" style={styles.retryBtn} onClick={() => setReloadNonce((n) => n + 1)}>
                    {tr('重试')}
                  </button>
                  {onFallbackNative && (
                    <button type="button" style={styles.retryBtn} onClick={onFallbackNative}>
                      {tr('切回原版面板')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
