// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArkmeAssetLinkHost } from './ArkmeAssetLinkHost.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme as theme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { installModalInteractions } from './modal-interactions.js'
import {
  computeMiniAppWindowBoundsFromGeometry,
  isMiniAppWindowSessionCancelled,
  miniAppAccountKey,
  miniAppWindowBridge,
  publishMiniAppHostEvent,
  subscribeMiniAppHostEvents,
  WINDOW_NATIVE_HEADER_HEIGHT_PX,
  type MiniAppWindowCommand,
  type MiniAppWindowTarget,
} from './miniapp-window.js'
import type { ArkmeSourceItem } from '../types.js'
import type { MiniAppPlayerShellGeometry } from './miniapp-player-layout.js'

const ACTIVE_FALLBACK_POLL_MS = 15_000

export function ArkmeMiniAppWindow() {
  useArkmeLocale()
  const bridge = miniAppWindowBridge()
  const [target, setTarget] = useState<MiniAppWindowTarget>()
  const targetRef = useRef<MiniAppWindowTarget | undefined>(undefined)
  targetRef.current = target
  const [error, setError] = useState('')
  const [invalidated, setInvalidated] = useState(false)
  const [isFullScreen, setIsFullScreen] = useState(false)
  const [windowCommand, setWindowCommand] = useState<{ seq: number; command: MiniAppWindowCommand }>()
  const commandSeqRef = useRef(0)

  useEffect(() => {
    const removeModalInteractions = typeof document !== 'undefined' ? installModalInteractions(document) : undefined
    return () => {
      removeModalInteractions?.()
    }
  }, [])

  useEffect(() => {
    if (!bridge) {
      setError(tr('当前客户端版本不支持独立小程序窗口'))
      return
    }
    let alive = true
    let contextGen = 0
    const invalidate = () => {
      if (!alive) return
      contextGen += 1
      setInvalidated(true)
      setTarget(undefined)
      setError(tr('账号或运行环境已切换，请关闭后重新打开小程序'))
    }
    const stopInvalidated = bridge.onInvalidated(invalidate)
    const stopContextChanged = bridge.onContextChanged((nextTarget) => {
      if (!alive || !nextTarget) return
      if (isMiniAppWindowSessionCancelled(nextTarget.accountKey, nextTarget.sessionId)) {
        contextGen += 1
        setTarget(undefined)
        void bridge.close().catch(() => undefined)
        return
      }
      contextGen += 1
      setInvalidated(false)
      setError('')
      if (typeof nextTarget.resolvedChrome?.isFullScreen === 'boolean') {
        setIsFullScreen(nextTarget.resolvedChrome.isFullScreen)
      }
      setTarget(nextTarget)
    })
    const stopHostEvents = subscribeMiniAppHostEvents((ev) => {
      if (!alive || ev.type !== 'cancel-window-session') return
      const activeTarget = targetRef.current
      if (activeTarget && activeTarget.accountKey === ev.accountKey && activeTarget.sessionId === ev.sessionId) {
        contextGen += 1
        setTarget(undefined)
        void bridge.close().catch(() => undefined)
      }
    })
    const stopChromeState = bridge.onChromeState?.((state) => {
      if (!alive || !state) return
      if (typeof state.isFullScreen === 'boolean') {
        setIsFullScreen(state.isFullScreen)
      }
    })
    const stopCommand = bridge.onCommand?.((command) => {
      if (!alive) return
      commandSeqRef.current += 1
      setWindowCommand({ seq: commandSeqRef.current, command })
    })

    const bootGen = contextGen
    void (async () => {
      const context = await bridge.context()
      if (!alive || contextGen !== bootGen) return
      if (!context) throw new Error(tr('小程序窗口上下文已失效，请关闭后重新打开'))
      if (isMiniAppWindowSessionCancelled(context.accountKey, context.sessionId)) {
        void bridge.close().catch(() => undefined)
        return
      }
      await arkmeAuthStore.refresh()
      if (!alive || contextGen !== bootGen) return
      if (isMiniAppWindowSessionCancelled(context.accountKey, context.sessionId)) {
        void bridge.close().catch(() => undefined)
        return
      }
      const valid = await bridge.active()
      if (!alive || contextGen !== bootGen) return
      if (!valid || miniAppAccountKey() !== context.accountKey) {
        throw new Error(tr('账号已切换，请关闭后重新打开小程序'))
      }
      if (typeof context.resolvedChrome?.isFullScreen === 'boolean') {
        setIsFullScreen(context.resolvedChrome.isFullScreen)
      }
      setTarget(context)
    })().catch((caught) => {
      if (alive && contextGen === bootGen) {
        setError(caught instanceof Error ? caught.message : tr('小程序加载失败，请重试'))
      }
    })

    let pollTick = 0
    const runFallbackCheck = (forceAuthRefresh = false) => {
      if (!alive) return
      if (!forceAuthRefresh && typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      pollTick += 1
      const shouldRefreshAuth = forceAuthRefresh || pollTick % 2 === 0
      void (shouldRefreshAuth ? Promise.all([bridge.active(), arkmeAuthStore.refresh()]) : Promise.all([bridge.active()]))
        .then(([valid]) => {
          if (!alive) return
          const activeTarget = targetRef.current
          if (!valid || (activeTarget !== undefined && miniAppAccountKey() !== activeTarget.accountKey)) {
            invalidate()
          }
        })
        .catch(() => undefined)
    }

    const timer = setInterval(() => { runFallbackCheck(false) }, ACTIVE_FALLBACK_POLL_MS)
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        runFallbackCheck(true)
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }

    return () => {
      alive = false
      stopInvalidated()
      stopContextChanged()
      stopHostEvents()
      stopChromeState?.()
      stopCommand?.()
      clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [bridge])

  useEffect(() => {
    if (!target) return
    const stopAuth = arkmeAuthStore.subscribe(() => {
      const snap = arkmeAuthStore.getSnapshot()
      if (snap.checked && miniAppAccountKey() !== target.accountKey) {
        setInvalidated(true)
        setTarget(undefined)
        setError(tr('账号已切换，请关闭后重新打开小程序'))
      }
    })
    return stopAuth
  }, [target])

  useEffect(() => {
    if (invalidated && bridge) {
      void bridge.close().catch(() => undefined)
    }
  }, [invalidated, bridge])

  const handleClose = useCallback(() => {
    void bridge?.close().catch(() => undefined)
  }, [bridge])

  const handleTitleChange = useCallback((nextTitle: string) => {
    const clean = nextTitle.trim()
    if (!clean) return
    if (typeof document !== 'undefined') {
      document.title = clean
    }
    void bridge?.setTitle(clean).catch(() => undefined)
  }, [bridge])

  const handleSizeModeChange = useCallback((
    geometry: Pick<MiniAppPlayerShellGeometry, 'resolvedMode' | 'fallbackViewportWidth' | 'fallbackViewportHeight'>,
    devPreviewOpen: boolean,
  ) => {
    const headerHeightPx = targetRef.current?.resolvedChrome?.heightPx ?? WINDOW_NATIVE_HEADER_HEIGHT_PX
    void bridge?.setBounds(computeMiniAppWindowBoundsFromGeometry(geometry, devPreviewOpen, headerHeightPx)).catch(() => undefined)
  }, [bridge])

  const handleVisitStarted = useCallback((info: { sessionId: string; visitId: string; openedAtMs: number }) => {
    void bridge?.visitStarted(info).catch(() => undefined)
  }, [bridge])

  const handlePrefillArko = useCallback(async (prompt: string): Promise<boolean> => {
    if (!bridge) return false
    try {
      return await bridge.prefillArko(prompt)
    } catch {
      return false
    }
  }, [bridge])

  const handleOpenConversationSource = useCallback((source: ArkmeSourceItem, dismiss: boolean) => {
    const activeTarget = targetRef.current
    if (!activeTarget) return
    publishMiniAppHostEvent({
      type: 'open-conversation-source',
      accountKey: activeTarget.accountKey,
      source,
      dismiss,
    })
    if (dismiss) {
      void bridge?.close().catch(() => undefined)
    }
  }, [bridge])

  if (!target) {
    return (
      <div
        data-miniapp-window-state={error ? 'error' : 'loading'}
        style={{
          position: 'fixed',
          inset: 0,
          display: 'grid',
          placeContent: 'center',
          justifyItems: 'center',
          gap: 14,
          padding: 24,
          background: theme.base,
          color: theme.text,
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            height: 36,
            WebkitAppRegion: 'drag',
          } as CSSProperties}
        />
        <div role={error ? 'alert' : 'status'} style={{ fontSize: 14, textAlign: 'center' }}>
          {error || tr('正在加载小程序…')}
        </div>
        {error && (
          <button
            type="button"
            onClick={handleClose}
            style={{
              height: 34,
              padding: '0 16px',
              borderRadius: 9,
              border: `1px solid ${theme.borderSoft}`,
              background: theme.layer2,
              color: theme.text,
              font: 'inherit',
              fontSize: 13,
              cursor: 'pointer',
              WebkitAppRegion: 'no-drag',
            } as CSSProperties}
          >
            {tr('关闭')}
          </button>
        )}
      </div>
    )
  }

  return <>
    <ArkmeAssetLinkHost />
    <ArkmeMiniAppPlayerModal
      presentation="window"
      windowChrome={target.resolvedChrome}
      windowFullScreen={isFullScreen}
      windowCommand={windowCommand}
      session={target.session}
      accountKey={target.accountKey}
      {...(target.shareUrl === undefined ? {} : { shareUrl: target.shareUrl })}
      {...(target.teamLabel === undefined ? {} : { teamLabel: target.teamLabel })}
      {...(target.teamScene === undefined ? {} : { teamScene: target.teamScene })}
      {...(target.teamAccentColor === undefined ? {} : { teamAccentColor: target.teamAccentColor })}
      onClose={handleClose}
      onTitleChange={handleTitleChange}
      onSizeModeChange={handleSizeModeChange}
      onVisitStarted={handleVisitStarted}
      onPrefillArko={handlePrefillArko}
      onOpenConversationSource={handleOpenConversationSource}
    />
  </>
}
