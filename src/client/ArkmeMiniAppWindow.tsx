// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ArkmeAssetLinkHost } from './ArkmeAssetLinkHost.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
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
  type MiniAppWindowBridge,
  type MiniAppWindowCommand,
  type MiniAppWindowTarget,
} from './miniapp-window.js'
import type { ArkmeSourceItem } from '../types.js'
import {
  normalizePersistedMiniAppWideBounds,
  readPersistedMiniAppSizeMode,
  readPersistedMiniAppWideBounds,
  resolveInitialDevPreviewOpen,
  resolveMiniAppPlayerGeometry,
  writePersistedMiniAppWideBounds,
  type MiniAppPersistedWindowBounds,
  type MiniAppPlayerShellGeometry,
  type MiniAppResolvedShellMode,
} from './miniapp-player-layout.js'

const ACTIVE_FALLBACK_POLL_MS = 15_000
const USER_RESIZE_DEBOUNCE_MS = 220
const PROGRAMMATIC_RESIZE_SUPPRESS_MS = 500
const GET_BOUNDS_TIMEOUT_MS = 150
const BOUNDS_DIFF_EPSILON_PX = 2

function readRendererFallbackNormalBounds(): MiniAppPersistedWindowBounds | undefined {
  if (typeof window === 'undefined') return undefined
  const width = Number.isFinite(window.outerWidth) && window.outerWidth > 0 ? Math.round(window.outerWidth) : 0
  const height = Number.isFinite(window.outerHeight) && window.outerHeight > 0 ? Math.round(window.outerHeight) : 0
  if (width <= 0 || height <= 0) return undefined
  const availW = typeof window.screen?.availWidth === 'number' ? window.screen.availWidth : 0
  const availH = typeof window.screen?.availHeight === 'number' ? window.screen.availHeight : 0
  if (availW > 0 && availH > 0 && width >= availW - 2 && height >= availH - 2) {
    return undefined
  }
  return normalizePersistedMiniAppWideBounds({ width, height })
}

async function readLiveNormalWindowBounds(
  bridge: MiniAppWindowBridge | undefined,
): Promise<MiniAppPersistedWindowBounds | undefined> {
  if (typeof bridge?.getBounds === 'function') {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const live = await Promise.race([
        bridge.getBounds(),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), GET_BOUNDS_TIMEOUT_MS)
        }),
      ])
      if (live) {
        if (live.maximized || live.fullScreen) return undefined
        return normalizePersistedMiniAppWideBounds(live)
      }
    } catch {
      // Fall back to renderer outerWidth/outerHeight if native getBounds is unavailable or fails.
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  return readRendererFallbackNormalBounds()
}

function sameBoundsWithinEpsilon(
  a: MiniAppPersistedWindowBounds | undefined,
  b: MiniAppPersistedWindowBounds | undefined,
): boolean {
  if (!a || !b) return false
  return Math.abs(a.width - b.width) <= BOUNDS_DIFF_EPSILON_PX
    && Math.abs(a.height - b.height) <= BOUNDS_DIFF_EPSILON_PX
}

export function ArkmeMiniAppWindow() {
  useArkmeLocale()
  const bridge = miniAppWindowBridge()
  const [target, setTarget] = useState<MiniAppWindowTarget>()
  const targetRef = useRef<MiniAppWindowTarget | undefined>(undefined)
  targetRef.current = target
  const [error, setError] = useState('')
  const [invalidated, setInvalidated] = useState(false)
  const [isFullScreen, setIsFullScreen] = useState(false)
  const isFullScreenRef = useRef(false)
  isFullScreenRef.current = isFullScreen
  const [windowCommand, setWindowCommand] = useState<{ seq: number; command: MiniAppWindowCommand }>()
  const commandSeqRef = useRef(0)
  const resolvedModeRef = useRef<MiniAppResolvedShellMode>('compact')
  const customWideBoundsRef = useRef<MiniAppPersistedWindowBounds | undefined>(undefined)
  const lastProgrammaticBoundsRef = useRef<MiniAppPersistedWindowBounds | undefined>(undefined)
  const suppressResizeUntilRef = useRef<number>(0)
  const boundsTransitionSeqRef = useRef<number>(0)
  const resizeDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const syncBoundsTrackingForTarget = useCallback((
    nextTarget: MiniAppWindowTarget,
    suppressMs: number,
    observedLiveBounds?: MiniAppPersistedWindowBounds,
  ) => {
    if (resizeDebounceTimerRef.current !== undefined) {
      clearTimeout(resizeDebounceTimerRef.current)
      resizeDebounceTimerRef.current = undefined
    }
    boundsTransitionSeqRef.current += 1
    const sizeMode = readPersistedMiniAppSizeMode(nextTarget.session, nextTarget.accountKey)
    const devPreviewOpen = resolveInitialDevPreviewOpen(nextTarget.session.sourceKind)
    const initialGeometry = resolveMiniAppPlayerGeometry({
      display: nextTarget.session.display,
      sizeMode,
      devPreviewOpen,
      viewportPreset: '390',
    })
    resolvedModeRef.current = initialGeometry.resolvedMode
    const persistedWide = readPersistedMiniAppWideBounds(nextTarget.session, nextTarget.accountKey)
    customWideBoundsRef.current = persistedWide
    const headerHeightPx = nextTarget.resolvedChrome?.heightPx ?? WINDOW_NATIVE_HEADER_HEIGHT_PX
    const initialReq = nextTarget.initialBounds
      ?? computeMiniAppWindowBoundsFromGeometry(initialGeometry, devPreviewOpen, headerHeightPx, persistedWide)
    // Prefer the actual OS-clamped normal bounds on boot when available so small-display workArea clamping
    // is never mistaken for a manual user resize.
    lastProgrammaticBoundsRef.current = observedLiveBounds
      ?? (initialReq.maximized !== true ? normalizePersistedMiniAppWideBounds(initialReq) : undefined)
    suppressResizeUntilRef.current = suppressMs > 0 ? Date.now() + suppressMs : 0
  }, [])

  const recordCustomWideBoundsIfChanged = useCallback((
    live: MiniAppPersistedWindowBounds | undefined,
    activeTarget: MiniAppWindowTarget | undefined,
  ) => {
    if (!live || !activeTarget) return
    if (sameBoundsWithinEpsilon(live, lastProgrammaticBoundsRef.current)) return
    // Once a user resize is accepted, clear the one-shot programmatic baseline so a later resize
    // back to the original default dimensions is still recognized and persisted.
    lastProgrammaticBoundsRef.current = live
    customWideBoundsRef.current = live
    writePersistedMiniAppWideBounds(activeTarget.session, live, activeTarget.accountKey)
  }, [])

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
      syncBoundsTrackingForTarget(nextTarget, PROGRAMMATIC_RESIZE_SUPPRESS_MS)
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
      const [, valid, observedBootBounds] = await Promise.all([
        arkmeAuthStore.refresh(),
        bridge.active(),
        typeof bridge.getBounds === 'function'
          ? readLiveNormalWindowBounds(bridge)
          : Promise.resolve(undefined),
      ])
      if (!alive || contextGen !== bootGen) return
      if (isMiniAppWindowSessionCancelled(context.accountKey, context.sessionId)) {
        void bridge.close().catch(() => undefined)
        return
      }
      if (!valid || miniAppAccountKey() !== context.accountKey) {
        throw new Error(tr('账号已切换，请关闭后重新打开小程序'))
      }
      if (typeof context.resolvedChrome?.isFullScreen === 'boolean') {
        setIsFullScreen(context.resolvedChrome.isFullScreen)
      }
      syncBoundsTrackingForTarget(context, 0, observedBootBounds)
      setTarget(context)
    })().catch((caught) => {
      if (alive && contextGen === bootGen) {
        setError(caught instanceof Error ? caught.message : tr('小程序加载失败，请重试'))
      }
    })

    return () => {
      alive = false
      stopInvalidated()
      stopContextChanged()
      stopHostEvents()
      stopChromeState?.()
      stopCommand?.()
    }
  }, [bridge, syncBoundsTrackingForTarget])

  useEffect(() => {
    if (!bridge || !target) return
    let alive = true
    const invalidate = () => {
      if (!alive) return
      setInvalidated(true)
      setTarget(undefined)
      setError(tr('账号或运行环境已切换，请关闭后重新打开小程序'))
    }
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
      clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [bridge, target])

  useEffect(() => {
    if (!target || typeof window === 'undefined') return
    let alive = true
    const onResize = () => {
      if (!alive) return
      if (resolvedModeRef.current !== 'wide' || isFullScreenRef.current) return
      if (Date.now() < suppressResizeUntilRef.current) return
      if (resizeDebounceTimerRef.current !== undefined) {
        clearTimeout(resizeDebounceTimerRef.current)
      }
      const capturedSeq = boundsTransitionSeqRef.current
      resizeDebounceTimerRef.current = setTimeout(() => {
        resizeDebounceTimerRef.current = undefined
        if (!alive || boundsTransitionSeqRef.current !== capturedSeq) return
        if (resolvedModeRef.current !== 'wide' || isFullScreenRef.current) return
        if (Date.now() < suppressResizeUntilRef.current) return
        void readLiveNormalWindowBounds(bridge).then((live) => {
          if (!alive || boundsTransitionSeqRef.current !== capturedSeq) return
          if (resolvedModeRef.current !== 'wide' || isFullScreenRef.current) return
          if (Date.now() < suppressResizeUntilRef.current) return
          recordCustomWideBoundsIfChanged(live, targetRef.current)
        })
      }, USER_RESIZE_DEBOUNCE_MS)
    }
    const onBeforeUnload = () => {
      if (!alive) return
      if (resolvedModeRef.current !== 'wide' || isFullScreenRef.current) return
      if (Date.now() < suppressResizeUntilRef.current) return
      if (resizeDebounceTimerRef.current !== undefined) {
        clearTimeout(resizeDebounceTimerRef.current)
        resizeDebounceTimerRef.current = undefined
      }
      recordCustomWideBoundsIfChanged(readRendererFallbackNormalBounds(), targetRef.current)
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      alive = false
      window.removeEventListener('resize', onResize)
      window.removeEventListener('beforeunload', onBeforeUnload)
      if (resizeDebounceTimerRef.current !== undefined) {
        clearTimeout(resizeDebounceTimerRef.current)
        resizeDebounceTimerRef.current = undefined
      }
    }
  }, [bridge, target, recordCustomWideBoundsIfChanged])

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
    if (!bridge) return
    const activeTarget = targetRef.current
    const shouldFlushWide = resolvedModeRef.current === 'wide'
      && !isFullScreenRef.current
      && Date.now() >= suppressResizeUntilRef.current
      && activeTarget !== undefined
    if (resizeDebounceTimerRef.current !== undefined) {
      clearTimeout(resizeDebounceTimerRef.current)
      resizeDebounceTimerRef.current = undefined
    }
    if (shouldFlushWide && typeof bridge.getBounds === 'function') {
      void readLiveNormalWindowBounds(bridge)
        .then((live) => {
          recordCustomWideBoundsIfChanged(live, activeTarget)
        })
        .catch(() => undefined)
        .finally(() => {
          void bridge.close().catch(() => undefined)
        })
      return
    }
    if (shouldFlushWide) {
      recordCustomWideBoundsIfChanged(readRendererFallbackNormalBounds(), activeTarget)
    }
    void bridge.close().catch(() => undefined)
  }, [bridge, recordCustomWideBoundsIfChanged])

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
    if (!bridge) return
    if (resizeDebounceTimerRef.current !== undefined) {
      clearTimeout(resizeDebounceTimerRef.current)
      resizeDebounceTimerRef.current = undefined
    }
    const seq = ++boundsTransitionSeqRef.current
    const prevMode = resolvedModeRef.current
    const nextMode = geometry.resolvedMode
    resolvedModeRef.current = nextMode
    const activeTarget = targetRef.current
    const headerHeightPx = activeTarget?.resolvedChrome?.heightPx ?? WINDOW_NATIVE_HEADER_HEIGHT_PX
    const shouldSnapshotWideBeforeLeave = prevMode === 'wide'
      && nextMode !== 'wide'
      && !isFullScreenRef.current
      && Date.now() >= suppressResizeUntilRef.current

    const applyNextBounds = () => {
      if (boundsTransitionSeqRef.current !== seq) return
      const nextBounds = computeMiniAppWindowBoundsFromGeometry(
        geometry,
        devPreviewOpen,
        headerHeightPx,
        customWideBoundsRef.current,
      )
      suppressResizeUntilRef.current = Date.now() + PROGRAMMATIC_RESIZE_SUPPRESS_MS
      lastProgrammaticBoundsRef.current = nextBounds.maximized !== true
        ? normalizePersistedMiniAppWideBounds(nextBounds)
        : undefined
      void bridge.setBounds(nextBounds).catch(() => undefined)
    }

    if (shouldSnapshotWideBeforeLeave) {
      // Snapshot the user's final desktop window dimensions right before switching to phone/maximized mode
      // so quick resize-then-toggle interactions are never lost to resize debounce.
      if (typeof bridge.getBounds === 'function') {
        void readLiveNormalWindowBounds(bridge).then((live) => {
          if (boundsTransitionSeqRef.current !== seq) return
          recordCustomWideBoundsIfChanged(live, activeTarget)
          applyNextBounds()
        })
        return
      }
      recordCustomWideBoundsIfChanged(readRendererFallbackNormalBounds(), activeTarget)
    }
    applyNextBounds()
  }, [bridge, recordCustomWideBoundsIfChanged])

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

  const activeTargetAccountKey = target?.accountKey
  useLayoutEffect(() => {
    const liveKey = miniAppAccountKey()
    arkmeAvatarImages.activateScope(
      activeTargetAccountKey && liveKey === activeTargetAccountKey
        ? activeTargetAccountKey
        : undefined,
    )
    return () => {
      arkmeAvatarImages.activateScope(undefined)
    }
  }, [activeTargetAccountKey])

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
