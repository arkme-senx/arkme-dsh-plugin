// PARITY_SPEC: docs/feature-parity/arko-desktop-floating-companion.md
// PARITY_SPEC: docs/feature-parity/arko-custom-avatar.md
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect
import { ARKO_IMAGE_DRAFT_LIMIT, ARKO_IMAGE_DRAFT_MAX_BYTES, ARKO_IMAGE_MIME_TYPES } from '../arko-image-contract.js'
import { ARKO_INPUT_FILE_MAX_BYTES, isAllowedArkoInputFileMime } from '../arko-turn-contract.js'
import { createArkmeSdk } from '../sdk/index.js'
import type { ArkmeArkoAskResult, ArkmeArkoProfile } from '../types.js'
import { callArkme } from './api.js'
import { ArkoThinkingModePill } from './ArkoComposerModePills.js'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import { useArkoThinkingMode } from './arko-execution-preferences.js'
import {
  arkmeArkoProfileStore,
  arkoPresentationName,
  startArkoProfileForegroundSync,
  type ArkoProfileForegroundSyncHandle,
} from './arko-profile-store.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { arkmeTheme } from './arkme-theme.js'
import { extractDesktopTaskFormLinks } from './arko-task-link.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeClipboardFiles } from './clipboard-files.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { installModalInteractions } from './modal-interactions.js'
import { ArkmeAssetLinkHost } from './ArkmeAssetLinkHost.js'
import { ArkmeMarkdownBody, arkmeMarkdownStyles } from './ArkmeMarkdownBody.js'
import { arkmeUi } from './ui-controller.js'


import { useManagedTimeouts } from './arko/arko-polling.js'
import {
  FLOATING_ARKO_ASK_WAIT_SECONDS,
  FLOATING_ARKO_LONG_WAIT_THRESHOLD_MS,
  formatFloatingElapsedTime,
  reconcileFloatingArkoRun,
  type FloatingReconcileResult,
} from './arko/floating-run-reconciler.js'
import {
  DesktopScreenshotConfirmCard,
  parseDesktopScreenshotAction,
  parseDesktopScreenshotActionFromRaw,
  type DesktopPendingScreenshotAction,
} from './arko/DesktopScreenshotConfirmCard.js'
import {
  ARKO_COMPOSER_MAX_HEIGHT_PX,
  ARKO_COMPOSER_MIN_HEIGHT_PX,
  ARKO_DRAWER_DRAG_THRESHOLD_PX,
  ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX,
  ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX,
  buildDesktopCompanionScreenContext,
  clampFloatingDrawerRect,
  clearStaleRetryPayloads,
  computeComposerTextareaLayout,
  countDesktopRequiredProgress,
  formatAttachmentBytes,
  formatDesktopTaskFieldValue,
  formatFloatingArkoError,
  isComposerMatchingSnapshot,
  isInteractiveDragExclusionTarget,
  isSupportedArkoImageMime,
  loadStoredDrawerSize,
  normalizePastedFileName,
  QUICK_WINDOW_ROOT_STYLE,
  resolveAttachmentMimeType,
  resolveFloatingDrawerGeometry,
  saveStoredDrawerSize,
  shouldRestoreComposerAfterFailedSend,
  shouldRevokeAttachmentPreviewUrl,
  type FloatingAttachmentItem,
  type FloatingChatTurn,
  type FloatingTurnAttachmentBadge,
} from './arko/floating-companion-helpers.js'
import { useDesktopTaskSession } from './arko/useDesktopTaskSession.js'

export {
  buildDesktopScreenshotClientResult,
  DesktopScreenshotConfirmCard,
  extractChatTargetsFromSourcePage,
  generateScreenshotUuid,
  parseDesktopScreenshotAction,
  parseDesktopScreenshotActionFromRaw,
  waitForFileSendDelivery,
  type DesktopPendingScreenshotAction,
  type DesktopScreenshotCardProps,
  type DesktopScreenshotPolicy,
  type FileSendTaskSnapshot,
} from './arko/DesktopScreenshotConfirmCard.js'

export {
  ARKO_COMPOSER_MAX_HEIGHT_PX,
  ARKO_COMPOSER_MIN_HEIGHT_PX,
  ARKO_DRAWER_DRAG_THRESHOLD_PX,
  ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX,
  ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX,
  buildDesktopCompanionScreenContext,
  clampFloatingDrawerRect,
  clearStaleRetryPayloads,
  computeComposerTextareaLayout,
  formatFloatingArkoError,
  isComposerMatchingSnapshot,
  isInteractiveDragExclusionTarget,
  QUICK_WINDOW_ROOT_STYLE,
  resolveFloatingDrawerGeometry,
  shouldRestoreComposerAfterFailedSend,
  shouldRevokeAttachmentPreviewUrl,
  type DesktopArkoFloatBridge,
  type FloatingDrawerRect,
  type FloatingTurnErrorDisplay,
} from './arko/floating-companion-helpers.js'
export {
  fetchFloatingAssistantMessageWithRetry,
  FLOATING_ARKO_ASK_WAIT_SECONDS,
  FLOATING_ARKO_LONG_WAIT_THRESHOLD_MS,
  formatFloatingElapsedTime,
  reconcileFloatingArkoRun,
  type FloatingReconcileResult,
  type FloatingReconcileState,
} from './arko/floating-run-reconciler.js'

// Re-export the shared overlay mount counter from the lightweight helper module so
// ArkmeMiniAppPlayerModal does not pull in the full floating companion bundle on boot.
export {
  trackDesktopMiniAppOverlayMount,
  useDesktopMiniAppOverlayOpen,
} from './floating-arko-companion-helpers.js'



export interface ArkmeFloatingArkoCompanionProps {
  surface: 'main' | 'miniapp' | 'quick-window'
  /** Optional suppression flag (e.g. already on Arko main chat or MiniApp modal covering main window). */
  suppressed?: boolean
  /** Current module mode / context metadata. */
  contextMeta?: {
    mode?: string
    title?: string
    targetId?: string
    targetName?: string
    summary?: string
    stateSnapshot?: Record<string, string>
  }
  /** Optional async pre-send context resolver (e.g. bounded on-demand MiniApp DOM probe + signal ring). */
  resolveContextBeforeSend?: ((context: { signal: AbortSignal }) => Promise<{
    screenContext?: Record<string, unknown> | undefined
    dropTargetContext?: boolean | undefined
    suppressed?: boolean | undefined
  }>) | undefined
  /** Host-triggered task/form mount request (e.g. miniapp mp.ui.openTaskForm). */
  pendingTaskMount?: { shareCode: string; nonce: number; fallbackUrl?: string } | undefined
  /** Reports live mount eligibility (auth + server eligible + unsuppressed) back to host shells. */
  onEligibilityChange?: ((eligible: boolean) => void) | undefined
  /** Callback reporting async outcome of a host-initiated `pendingTaskMount` so the host can reply/fallback accurately. */
  onTaskMountResult?: ((nonce: number, ok: boolean, fallbackUrl?: string, errorMessage?: string) => void) | undefined
}

export function ArkmeFloatingArkoCompanion({
  surface,
  suppressed = false,
  contextMeta,
  resolveContextBeforeSend,
  pendingTaskMount,
  onEligibilityChange,
  onTaskMountResult,
}: ArkmeFloatingArkoCompanionProps) {
  useArkmeLocale()
  const authSnap = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const webMode = isArkmeWebRuntimeMode()
  const authRecord = authSnap.auth?.status === 'authenticated' ? authSnap.auth : undefined
  const isAuthenticated = authRecord !== undefined
  const userId = authRecord?.userId
  const environment = authRecord?.environment
  const accountKey = authRecord ? `${authRecord.environment}:${authRecord.userId}` : ''
  const thinking = useArkoThinkingMode(accountKey || undefined, userId)
  const arkoProfileSnap = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  const arkoName = arkoPresentationName(
    arkoProfileSnap.userId === userId
      && (environment === undefined || arkoProfileSnap.environment === undefined || arkoProfileSnap.environment === environment)
      ? arkoProfileSnap.profile
      : undefined,
  )
  const arkoProfileSyncRef = useRef<ArkoProfileForegroundSyncHandle | undefined>(undefined)

  useIsomorphicLayoutEffect(() => {
    // Only the standalone Quick Arko window owns avatar scope activation;
    // main window scope is owned by ArkmePersistentShell and detached MiniApp windows by ArkmeMiniAppWindow.
    if (surface !== 'quick-window') return
    arkmeAvatarImages.activateScope(accountKey || undefined)
  }, [accountKey, surface])

  useEffect(() => {
    arkmeArkoProfileStore.activateUser(userId, environment)
    if (!userId || !accountKey) {
      arkoProfileSyncRef.current = undefined
      return
    }
    const handle = startArkoProfileForegroundSync({ userId, environment })
    arkoProfileSyncRef.current = handle
    return () => {
      if (arkoProfileSyncRef.current === handle) arkoProfileSyncRef.current = undefined
      handle.stop()
    }
  }, [accountKey, environment, userId])

  const [eligible, setEligible] = useState(true)
  const [panelOpen, setPanelOpen] = useState(surface === 'quick-window')

  useEffect(() => {
    if (panelOpen) arkoProfileSyncRef.current?.refresh()
  }, [panelOpen])
  const [userHidden, setUserHidden] = useState(false)
  const [captureHiding, setCaptureHiding] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [turns, setTurns] = useState<FloatingChatTurn[]>([])
  const [orbRight, setOrbRight] = useState(true)
  const [orbRatio, setOrbRatio] = useState(0.74)
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null)
  const [shortcutLabel, setShortcutLabel] = useState<string>('')
  const [drawerSize, setDrawerSize] = useState<{ width: number; height: number } | null>(() => loadStoredDrawerSize(surface))
  const [drawerPos, setDrawerPos] = useState<{ left: number; top: number } | null>(null)
  const [drawerDragging, setDrawerDragging] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [viewportTick, setViewportTick] = useState(0)
  const [miniAppContainerSize, setMiniAppContainerSize] = useState<{ width: number; height: number } | null>(null)
  const [attachments, setAttachments] = useState<FloatingAttachmentItem[]>([])
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null)
  const [dragHovering, setDragHovering] = useState(false)

  const accountKeyRef = useRef(accountKey)
  const sendingRef = useRef(false)
  const turnSeqRef = useRef(0)
  const managedTimeouts = useManagedTimeouts()
  const stageScopeAbortRef = useRef<AbortController | null>(null)
  if (stageScopeAbortRef.current === null) stageScopeAbortRef.current = new AbortController()
  const lastEligibilityCheckRef = useRef(0)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const drawerRef = useRef<HTMLElement | null>(null)
  const attachmentsRef = useRef<FloatingAttachmentItem[]>(attachments)
  attachmentsRef.current = attachments
  const draftRef = useRef(draft)
  draftRef.current = draft
  const turnsRef = useRef<FloatingChatTurn[]>(turns)
  turnsRef.current = turns
  const activeRunAbortRef = useRef<AbortController | null>(null)
  const activeRunWakeRef = useRef<(() => void) | null>(null)
  const [elapsedNowMillis, setElapsedNowMillis] = useState(() => Date.now())
  const isStandaloneMiniAppWindow = surface === 'miniapp'
    && typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('arkmeMiniApp') === '1'
  const canOpenLocalModelSettings = surface !== 'quick-window' && !isStandaloneMiniAppWindow
  const openMainArkoChat = useCallback(() => {
    if ((surface === 'quick-window' || isStandaloneMiniAppWindow) && typeof window !== 'undefined' && window.arkmeArkoFloat?.openMainArko) {
      void Promise.resolve(window.arkmeArkoFloat.openMainArko())
        .then(opened => {
          if (opened === false && surface !== 'quick-window') {
            setPanelOpen(false)
            arkmeUi.showArkoHome()
          }
        })
        .catch(() => {
          if (surface !== 'quick-window') {
            setPanelOpen(false)
            arkmeUi.showArkoHome()
          }
        })
    } else {
      setPanelOpen(false)
      arkmeUi.showArkoHome()
    }
  }, [isStandaloneMiniAppWindow, surface])
  const setDraftSynced = useCallback((next: string) => {
    draftRef.current = next
    setDraft(next)
  }, [])
  const onTaskMounted = useCallback(() => {
    setPanelOpen(true)
    setUserHidden(false)
  }, [])
  const onTaskFocusInput = useCallback(() => {
    managedTimeouts.schedule(() => inputRef.current?.focus(), 40)
  }, [managedTimeouts])
  const {
    taskPhase,
    setTaskPhase,
    taskState,
    setTaskState,
    taskTurns,
    taskSending,
    taskError,
    setTaskError,
    taskExpanded,
    setTaskExpanded,
    taskTogglingPrivacy,
    taskPreparingConfirm,
    taskSubmitting,
    taskSaveToMemory,
    setTaskSaveToMemory,
    taskSubmitResult,
    pendingLinkPreview,
    setPendingLinkPreview,
    taskNotice,
    previewSeqRef,
    desktopTaskAbortRef,
    resetTaskState,
    loadDesktopPreviewMeta,
    openDesktopLinkPreview,
    mountDesktopTaskByCode,
    handleExitDesktopTask,
    handleSendDesktopTaskTurn,
    handleToggleDesktopPrivacy,
    handlePrepareDesktopConfirm,
    handleSubmitDesktopConfirm,
  } = useDesktopTaskSession({
    accountKeyRef,
    draft,
    setDraft: setDraftSynced,
    isAuthenticated,
    userId,
    suppressed,
    eligible,
    pendingTaskMount,
    onTaskMountResult,
    onMounted: onTaskMounted,
    onFocusInput: onTaskFocusInput,
  })
  const latestDrawerSizeRef = useRef<{ width: number; height: number } | null>(drawerSize)
  latestDrawerSizeRef.current = drawerSize
  const interactionModeRef = useRef<'idle' | 'pending-drag' | 'dragging' | 'resizing'>('idle')
  const dragRafRef = useRef<number | null>(null)
  const pendingDragPosRef = useRef<{ left: number; top: number } | null>(null)
  const windowDragCleanupRef = useRef<(() => void) | null>(null)
  const drawerDragStateRef = useRef<{
    id: number
    startX: number
    startY: number
    startLeft: number
    startTop: number
    width: number
    height: number
  } | null>(null)
  const pointerRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const resizeStateRef = useRef<{
    id: number
    edges: { horizontal: 'left' | 'right' | null; top: boolean }
    startX: number
    startY: number
    startLeft: number
    startTop: number
    startW: number
    startH: number
    hadCustomPos: boolean
  } | null>(null)

  const clearAttachments = useCallback((preservedUrls?: ReadonlySet<string>) => {
    const current = attachmentsRef.current
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      current.forEach(item => {
        if (
          item.previewUrl
          && !preservedUrls?.has(item.previewUrl)
          && shouldRevokeAttachmentPreviewUrl(item.previewUrl, turnsRef.current)
        ) {
          URL.revokeObjectURL(item.previewUrl)
        }
      })
    }
    attachmentsRef.current = []
    setAttachments([])
    setAttachmentNotice(null)
  }, [])

  // Revoke any retained object URLs, cancel pending drag rAF, and abort active run polling on unmount
  useEffect(() => {
    return () => {
      windowDragCleanupRef.current?.()
      windowDragCleanupRef.current = null
      if (dragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafRef.current)
        dragRafRef.current = null
      }
      pendingDragPosRef.current = null
      drawerDragStateRef.current = null
      resizeStateRef.current = null
      interactionModeRef.current = 'idle'
      activeRunAbortRef.current?.abort()
      activeRunWakeRef.current = null
      stageScopeAbortRef.current?.abort()
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        attachmentsRef.current.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl) })
        turnsRef.current.forEach(t => t.attachments?.forEach(a => { if (a.previewUrl) URL.revokeObjectURL(a.previewUrl) }))
      }
    }
  }, [])

  const isCompanionMounted = isAuthenticated && !suppressed && eligible

  // Reset active drag/resize gestures & transient lightbox flag when panel closes or companion temporarily unmounts
  useEffect(() => {
    if (!panelOpen || !isCompanionMounted) {
      windowDragCleanupRef.current?.()
      windowDragCleanupRef.current = null
      if (dragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafRef.current)
        dragRafRef.current = null
      }
      pendingDragPosRef.current = null
      drawerDragStateRef.current = null
      resizeStateRef.current = null
      interactionModeRef.current = 'idle'
      setDrawerDragging(false)
      setResizing(false)
      setLightboxOpen(false)
    }
  }, [panelOpen, isCompanionMounted])

  // Synchronously measure miniapp container on open/restore/resize so Frame 1 never inherits outer viewport dimensions
  useIsomorphicLayoutEffect(() => {
    if (surface !== 'miniapp' || !panelOpen || !isCompanionMounted) return
    const parentEl = drawerRef.current?.offsetParent as HTMLElement | null
    if (!parentEl) return
    const syncParentSize = () => {
      const w = parentEl.clientWidth
      const h = parentEl.clientHeight
      if (w > 0 && h > 0) {
        setMiniAppContainerSize(prev => (prev && prev.width === w && prev.height === h ? prev : { width: w, height: h }))
      }
    }
    syncParentSize()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(syncParentSize)
    ro.observe(parentEl)
    return () => ro.disconnect()
  }, [surface, panelOpen, isCompanionMounted])

  // Keep custom drawer size & position within viewport bounds when window resizes
  useEffect(() => {
    if (surface === 'quick-window' || typeof window === 'undefined') return
    const onResize = () => setViewportTick(t => t + 1)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
    }
  }, [surface])

  // Auto-size composer textarea cleanly across draft updates, visibility restores, width resizes, and attachment changes
  const syncComposerTextareaHeight = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    const hasValue = el.value.length > 0
    if (!hasValue) {
      const layout = computeComposerTextareaLayout(ARKO_COMPOSER_MIN_HEIGHT_PX, false)
      el.style.height = `${layout.height}px`
      el.style.overflowY = layout.overflowY
      return
    }
    el.style.height = '0px'
    const borderVertical = Math.max(0, el.offsetHeight - el.clientHeight)
    const layout = computeComposerTextareaLayout(el.scrollHeight + borderVertical, true)
    el.style.height = `${layout.height}px`
    el.style.overflowY = layout.overflowY
  }, [])

  useIsomorphicLayoutEffect(() => {
    if (!panelOpen || !isCompanionMounted) return
    syncComposerTextareaHeight()
  }, [draft, panelOpen, taskPhase, attachments.length, isCompanionMounted, syncComposerTextareaHeight])

  useEffect(() => {
    if (!panelOpen || !isCompanionMounted) return
    const el = inputRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      syncComposerTextareaHeight()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [panelOpen, isCompanionMounted, syncComposerTextareaHeight])

  // Immediately clear turns, staged attachments & task mount on account change or logout
  useEffect(() => {
    if (accountKeyRef.current !== accountKey) {
      accountKeyRef.current = accountKey
      activeRunAbortRef.current?.abort()
      activeRunAbortRef.current = null
      activeRunWakeRef.current = null
      stageScopeAbortRef.current?.abort()
      stageScopeAbortRef.current = new AbortController()
      sendingRef.current = false
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        turnsRef.current.forEach(t => t.attachments?.forEach(a => { if (a.previewUrl) URL.revokeObjectURL(a.previewUrl) }))
      }
      turnsRef.current = []
      setTurns([])
      clearAttachments()
      setSending(false)
      resetTaskState()
      setDrawerPos(null)
      setLightboxOpen(false)
      if (surface !== 'quick-window') setPanelOpen(false)
    }
  }, [accountKey, clearAttachments, resetTaskState, surface])

  useEffect(() => {
    onEligibilityChange?.(isAuthenticated && eligible && !suppressed)
  }, [eligible, isAuthenticated, onEligibilityChange, suppressed])

  // Check server eligibility / kill switch on mount, account change, and window focus (60s throttle)
  useEffect(() => {
    if (!isAuthenticated) return
    let alive = true
    const runCheck = (force = false) => {
      const now = Date.now()
      if (!force && now - lastEligibilityCheckRef.current < 60_000) return
      lastEligibilityCheckRef.current = now
      void (async () => {
        try {
          const res = await callArkme<{ eligible?: boolean; killSwitch?: boolean }>('arko.companion.eligibility', {
            domain: webMode ? 'web' : 'desktop',
          })
          if (!alive || !res || typeof res !== 'object') return
          setEligible(res.killSwitch !== true && res.eligible !== false)
        } catch {
          // keep current eligibility on transient network blip
        }
      })()
    }
    runCheck(true)
    const onFocus = () => runCheck(false)
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus)
    }
    return () => {
      alive = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus)
      }
    }
  }, [isAuthenticated, accountKey, webMode])

  // Load desktop global shortcut hint & listen for focus-main-arko or quick-window trigger
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.arkmeArkoFloat : undefined
    if (!bridge) return
    void (async () => {
      try {
        const snap = await bridge.getShortcut?.()
        if (snap?.accelerator) setShortcutLabel(snap.accelerator)
      } catch {
        // ignore
      }
    })()

    const cleanups: Array<() => void> = []
    if (surface === 'quick-window' && bridge.onShortcutTrigger) {
      cleanups.push(bridge.onShortcutTrigger(() => {
        setPanelOpen(true)
        managedTimeouts.schedule(() => inputRef.current?.focus(), 40)
      }))
    }
    if (surface === 'main' && bridge.onFocusMainArko) {
      cleanups.push(bridge.onFocusMainArko(() => {
        arkmeUi.showArkoHome()
      }))
    }
    return () => { cleanups.forEach(fn => fn()) }
  }, [surface])

  useEffect(() => {
    if (surface !== 'quick-window' || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void window.arkmeArkoFloat?.hideQuickWindow?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    managedTimeouts.schedule(() => inputRef.current?.focus(), 60)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [surface])

  useEffect(() => {
    if (panelOpen) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [turns, taskTurns, taskState?.pending_confirmation, taskSubmitResult, panelOpen])

  const screenContext = useMemo(
    () => buildDesktopCompanionScreenContext({
      surface,
      webMode,
      mode: contextMeta?.mode,
      title: contextMeta?.title,
      targetId: contextMeta?.targetId,
      targetName: contextMeta?.targetName,
      summary: contextMeta?.summary,
      stateSnapshot: contextMeta?.stateSnapshot,
    }),
    [contextMeta?.mode, contextMeta?.stateSnapshot, contextMeta?.summary, contextMeta?.targetId, contextMeta?.targetName, contextMeta?.title, surface, webMode],
  )

  const quickPrompts = useMemo(() => {
    if (surface === 'miniapp') {
      const name = contextMeta?.targetName || contextMeta?.title || tr('这个小程序')
      return [
        tr(`结合「${name}」当前状态给我一些建议`),
        tr('帮我截取当前小程序画面保存或发给好友'),
        tr('把这里的关键信息帮我记成一条快记'),
      ]
    }
    return [
      tr('结合我最近的记忆，帮我梳理一下今天最重要的事'),
      tr('帮我截取当前页面画面并分享'),
      tr('帮我记一条想法或日程安排'),
    ]
  }, [contextMeta?.targetName, contextMeta?.title, surface])

  const addAttachmentFiles = useCallback((incoming: readonly File[]) => {
    if (!isAuthenticated || !userId || incoming.length === 0) return
    const activeAccount = accountKeyRef.current
    let nextNotice: string | null = null

    const normalized = incoming.map(rawFile => {
      const mime = resolveAttachmentMimeType(rawFile)
      const isImg = isSupportedArkoImageMime(mime)
      const fileName = isImg ? normalizePastedFileName(rawFile, mime) : (rawFile.name || `file-${Date.now()}`)
      return { rawFile, mime, isImg, fileName }
    })

    const hasImage = normalized.some(n => n.isImg)
    const hasNonImage = normalized.some(n => !n.isImg)
    if (hasImage && hasNonImage) {
      nextNotice = tr('单条消息支持「最多 9 张图片」或「1 个文件」，已优先添加图片，文件请另发一条。')
    }
    const targetKind: 'image' | 'file' = hasImage ? 'image' : 'file'
    const selected = targetKind === 'image'
      ? normalized.filter(n => n.isImg)
      : normalized.filter(n => !n.isImg).slice(0, 1)

    if (targetKind === 'file' && normalized.length > 1) {
      nextNotice = tr('单条消息最多附加 1 个文件，已选择第一个文件。')
    }

    const toStage: Array<{ item: FloatingAttachmentItem; file: File; mime: string }> = []
    for (const entry of selected) {
      if (entry.isImg) {
        if (entry.rawFile.size <= 0 || entry.rawFile.size > ARKO_IMAGE_DRAFT_MAX_BYTES) {
          nextNotice = tr(`图片「${entry.fileName}」为空或超过 20 MB，已跳过。`)
          continue
        }
      } else {
        if (!isAllowedArkoInputFileMime(entry.mime)) {
          nextNotice = tr(`暂不支持「${entry.fileName}」类型（支持 PDF/Word/Excel/PPT/TXT/MD/CSV/JSON/ZIP/音视频）。`)
          continue
        }
        if (entry.rawFile.size <= 0 || entry.rawFile.size > ARKO_INPUT_FILE_MAX_BYTES) {
          nextNotice = tr(`文件「${entry.fileName}」为空或超过 100 MB 限制。`)
          continue
        }
      }
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const previewUrl = entry.isImg && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(entry.rawFile)
        : undefined
      toStage.push({
        file: entry.rawFile,
        mime: entry.mime,
        item: {
          id,
          kind: entry.isImg ? 'image' : 'file',
          fileName: entry.fileName,
          mimeType: entry.mime,
          size: entry.rawFile.size,
          previewUrl,
          state: 'preparing',
        },
      })
    }

    if (toStage.length === 0) {
      setAttachmentNotice(nextNotice)
      return
    }

    // Compute next attachments list synchronously from ref (NEVER inside setState updater, which React 18 can defer)
    const prev = attachmentsRef.current
    const urlsToRevoke: string[] = []
    let acceptedEntries: typeof toStage = []
    let nextList: FloatingAttachmentItem[]

    if (targetKind === 'file') {
      if (prev.length > 0) {
        nextNotice = tr('已切换为文件附件模式（单条消息支持最多 9 张图片或 1 个文件）。')
        prev.forEach(p => { if (p.previewUrl) urlsToRevoke.push(p.previewUrl) })
      }
      acceptedEntries = toStage.slice(0, 1)
      toStage.slice(1).forEach(e => { if (e.item.previewUrl) urlsToRevoke.push(e.item.previewUrl) })
      nextList = acceptedEntries.map(e => e.item)
    } else {
      let base = prev
      if (prev.some(p => p.kind === 'file')) {
        nextNotice = tr('已切换为图片附件模式（单条消息支持最多 9 张图片或 1 个文件）。')
        base = prev.filter(p => p.kind === 'image')
      }
      const remainingSlots = Math.max(0, ARKO_IMAGE_DRAFT_LIMIT - base.length)
      if (remainingSlots <= 0) {
        nextNotice = tr(`最多同时添加 ${ARKO_IMAGE_DRAFT_LIMIT} 张图片。`)
        toStage.forEach(e => { if (e.item.previewUrl) urlsToRevoke.push(e.item.previewUrl) })
        nextList = base
      } else {
        acceptedEntries = toStage.slice(0, remainingSlots)
        if (toStage.length > remainingSlots) {
          nextNotice = tr(`最多同时添加 ${ARKO_IMAGE_DRAFT_LIMIT} 张图片，超出部分已忽略。`)
          toStage.slice(remainingSlots).forEach(e => { if (e.item.previewUrl) urlsToRevoke.push(e.item.previewUrl) })
        }
        nextList = [...base, ...acceptedEntries.map(e => e.item)]
      }
    }

    if (urlsToRevoke.length > 0 && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      urlsToRevoke.forEach(u => {
        if (shouldRevokeAttachmentPreviewUrl(u, turnsRef.current)) {
          URL.revokeObjectURL(u)
        }
      })
    }
    attachmentsRef.current = nextList
    setAttachments(nextList)
    setAttachmentNotice(nextNotice)

    const stageSignal = stageScopeAbortRef.current!.signal
    const sdk = createArkmeSdk()
    for (const entry of acceptedEntries) {
      void (async () => {
        try {
          const blobForStage = entry.file.type === entry.mime
            ? entry.file
            : new Blob([entry.file], { type: entry.mime })
          const staged = await sdk.stageFile(blobForStage, {
            fileName: entry.item.fileName,
            expectedUserId: userId,
            signal: stageSignal,
          })
          if (stageSignal.aborted || accountKeyRef.current !== activeAccount) return
          const updatedReady = attachmentsRef.current.map(it => it.id === entry.item.id
            ? { ...it, fileRef: staged.fileRef, state: 'ready' as const, error: undefined }
            : it)
          attachmentsRef.current = updatedReady
          setAttachments(updatedReady)
        } catch (err) {
          if (stageSignal.aborted || accountKeyRef.current !== activeAccount) return
          const updatedFailed = attachmentsRef.current.map(it => it.id === entry.item.id
            ? { ...it, state: 'failed' as const, error: err instanceof Error ? err.message : tr('上传暂存失败') }
            : it)
          attachmentsRef.current = updatedFailed
          setAttachments(updatedFailed)
        }
      })()
    }
  }, [isAuthenticated, userId])

  const removeAttachment = useCallback((id: string) => {
    const prev = attachmentsRef.current
    const target = prev.find(p => p.id === id)
    if (
      target?.previewUrl
      && typeof URL !== 'undefined'
      && typeof URL.revokeObjectURL === 'function'
      && shouldRevokeAttachmentPreviewUrl(target.previewUrl, turnsRef.current)
    ) {
      URL.revokeObjectURL(target.previewUrl)
    }
    const next = prev.filter(p => p.id !== id)
    attachmentsRef.current = next
    setAttachments(next)
  }, [])

  const handleComposerPaste = useCallback((event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (taskPhase === 'loading' || taskPhase === 'exiting') return
    if (taskPhase === 'unmounted') {
      const pastedFiles = arkmeClipboardFiles(event.clipboardData)
      if (pastedFiles.length > 0) {
        event.preventDefault()
        addAttachmentFiles(pastedFiles)
        return
      }
    }
    const pasted = event.clipboardData?.getData('text') || ''
    const inputEl = event.currentTarget
    const start = inputEl.selectionStart ?? draft.length
    const end = inputEl.selectionEnd ?? draft.length
    const combined = `${draft.slice(0, start)}${pasted}${draft.slice(end)}`
    const extracted = extractDesktopTaskFormLinks(combined)
    if (extracted.links.length > 0) {
      const curCode = (taskState?.definition.share_code || '').trim()
      if (taskPhase !== 'mounted' || extracted.links.some(l => l.code !== curCode)) {
        openDesktopLinkPreview(extracted, combined)
      }
    }
  }, [addAttachmentFiles, draft, openDesktopLinkPreview, taskPhase, taskState?.definition.share_code])

  const handleDrawerDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault()
      setDragHovering(true)
    }
  }, [])

  const handleDrawerDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragHovering(false)
    }
  }, [])

  const handleDrawerDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    setDragHovering(false)
    const dropped = Array.from(event.dataTransfer?.files ?? [])
    if (dropped.length > 0) {
      event.preventDefault()
      addAttachmentFiles(dropped)
    }
  }, [addAttachmentFiles])

  // While a floating Arko run is active, update elapsed timer once per second and wake
  // the single-flight reconciler immediately when the window regains focus or visibility.
  useEffect(() => {
    if (!sending) return
    setElapsedNowMillis(Date.now())
    const timer = setInterval(() => {
      setElapsedNowMillis(Date.now())
    }, 1_000)
    const wakeIfVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        activeRunWakeRef.current?.()
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', wakeIfVisible)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', wakeIfVisible)
    }
    return () => {
      clearInterval(timer)
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', wakeIfVisible)
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', wakeIfVisible)
      }
    }
  }, [sending])

  const applyReconcileOutcome = useCallback((
    assistantTurnId: string,
    reconciled: FloatingReconcileResult,
    options: { hasImages: boolean; finalizeAborted: () => void },
  ) => {
    if (reconciled.outcome === 'aborted') {
      options.finalizeAborted()
      return
    }
    if (reconciled.outcome === 'screenshot') {
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: reconciled.text || item.content || tr('已为你准备好当前窗口截图确认卡：'),
        status: 'waiting_action',
        reconcileState: undefined,
        statusNotice: undefined,
        errorTitle: undefined,
        errorMessage: undefined,
        suggestModelSettings: undefined,
        suggestOpenMainChat: undefined,
        retryPayload: undefined,
        pendingScreenshot: reconciled.pendingScreenshot,
      } : item))
      return
    }
    if (reconciled.outcome === 'failed') {
      const failedDisplay = formatFloatingArkoError(
        { code: reconciled.errorCode || '', message: reconciled.errorMessage },
        { hasImages: options.hasImages },
      )
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: reconciled.text,
        status: 'failed',
        assistantMsgId: reconciled.assistantMsgId ?? item.assistantMsgId,
        reconcileState: undefined,
        statusNotice: undefined,
        errorTitle: tr(failedDisplay.title),
        errorMessage: tr(failedDisplay.message),
        suggestModelSettings: failedDisplay.suggestModelSettings,
        suggestOpenMainChat: true,
        retryPayload: undefined,
        pendingScreenshot: undefined,
      } : item))
      return
    }
    if (reconciled.outcome === 'message_sync_failed') {
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: reconciled.text || item.content,
        status: 'completed',
        assistantMsgId: reconciled.assistantMsgId ?? item.assistantMsgId,
        reconcileState: 'stopped',
        statusNotice: tr(reconciled.statusNotice),
        errorTitle: undefined,
        errorMessage: undefined,
        suggestModelSettings: undefined,
        suggestOpenMainChat: true,
        retryPayload: undefined,
      } : item))
      return
    }
    if (reconciled.outcome === 'partial') {
      const partialSuggestModel = Boolean(
        reconciled.errorCode
        && formatFloatingArkoError({ code: reconciled.errorCode, message: '' }).suggestModelSettings,
      )
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: reconciled.text || item.content,
        status: 'completed',
        assistantMsgId: reconciled.assistantMsgId ?? item.assistantMsgId,
        reconcileState: undefined,
        statusNotice: tr(reconciled.statusNotice),
        errorTitle: undefined,
        errorMessage: undefined,
        suggestModelSettings: partialSuggestModel || undefined,
        suggestOpenMainChat: true,
        retryPayload: undefined,
      } : item))
      return
    }
    if (reconciled.outcome === 'unsupported_waiting_tool') {
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: reconciled.text || item.content,
        status: 'completed',
        assistantMsgId: reconciled.assistantMsgId ?? item.assistantMsgId,
        reconcileState: 'stopped',
        statusNotice: tr(reconciled.statusNotice),
        errorTitle: undefined,
        errorMessage: undefined,
        suggestOpenMainChat: true,
        retryPayload: undefined,
      } : item))
      return
    }
    if (reconciled.outcome === 'ceiling_reached') {
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: reconciled.text || item.content,
        status: 'completed',
        assistantMsgId: reconciled.assistantMsgId ?? item.assistantMsgId,
        reconcileState: 'stopped',
        statusNotice: tr(reconciled.statusNotice),
        errorTitle: undefined,
        errorMessage: undefined,
        suggestOpenMainChat: true,
        retryPayload: undefined,
      } : item))
      return
    }
    setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
      ...item,
      content: reconciled.text || item.content,
      status: 'completed',
      assistantMsgId: reconciled.assistantMsgId ?? item.assistantMsgId,
      reconcileState: undefined,
      statusNotice: undefined,
      errorTitle: undefined,
      errorMessage: undefined,
      suggestModelSettings: undefined,
      suggestOpenMainChat: undefined,
      retryPayload: undefined,
    } : item))
  }, [])

  const handleRefreshTurn = useCallback(async (turn: FloatingChatTurn) => {
    if (sendingRef.current) {
      activeRunWakeRef.current?.()
      return
    }
    if (!isAuthenticated || !turn.runUid || !turn.runSessionId) return
    const turnOwner = accountKeyRef.current
    const controller = new AbortController()
    activeRunAbortRef.current = controller
    sendingRef.current = true
    setSending(true)
    const refreshStartedAt = turn.startedAtMillis ?? Date.now()
    setTurns(prev => prev.map(item => item.id === turn.id ? {
      ...item,
      status: 'streaming',
      startedAtMillis: refreshStartedAt,
      reconcileState: 'tracking',
      statusNotice: undefined,
      errorTitle: undefined,
      errorMessage: undefined,
    } : item))

    const finalizeStopped = () => {
      if (accountKeyRef.current !== turnOwner) return
      setTurns(prev => prev.map(item => item.id === turn.id ? {
        ...item,
        status: 'completed',
        reconcileState: 'stopped',
        statusNotice: tr('已停止等待，任务可能仍在后台执行，可点击「立即刷新」或「前往完整对话 ↗」查看结果。'),
        suggestOpenMainChat: true,
      } : item))
    }

    try {
      const reconciled = await reconcileFloatingArkoRun({
        sessionId: turn.runSessionId,
        runUid: turn.runUid,
        assistantMsgId: turn.assistantMsgId,
        initialText: turn.content,
        timedOut: true,
        signal: controller.signal,
        isCurrent: () => accountKeyRef.current === turnOwner,
        registerWake: wake => { activeRunWakeRef.current = wake },
        onProgress: ({ reconcileState, assistantMsgId }) => {
          if (accountKeyRef.current !== turnOwner || controller.signal.aborted) return
          setTurns(prev => prev.map(item => item.id === turn.id && (item.reconcileState !== reconcileState || (assistantMsgId !== undefined && item.assistantMsgId !== assistantMsgId))
            ? { ...item, reconcileState, ...(assistantMsgId !== undefined ? { assistantMsgId } : {}) }
            : item))
        },
      })
      if (accountKeyRef.current !== turnOwner) return
      applyReconcileOutcome(turn.id, reconciled, {
        hasImages: false,
        finalizeAborted: finalizeStopped,
      })
    } finally {
      if (activeRunAbortRef.current === controller) {
        activeRunAbortRef.current = null
      }
      activeRunWakeRef.current = null
      if (accountKeyRef.current === turnOwner) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }, [applyReconcileOutcome, isAuthenticated])

  const handleSend = useCallback(async (overrideText?: string, opts?: { skipLinkDetection?: boolean; retryAttachments?: FloatingAttachmentItem[] }) => {
    if (taskPhase === 'loading' || taskPhase === 'exiting') return
    if (taskPhase === 'mounted') {
      await handleSendDesktopTaskTurn(overrideText)
      return
    }
    const content = (overrideText ?? draft).trim()
    const useOverride = overrideText !== undefined
    const isRetryInvocation = opts?.retryAttachments !== undefined
    const currentAttachments = isRetryInvocation ? opts!.retryAttachments! : attachmentsRef.current
    const readyImages = (useOverride && !isRetryInvocation) ? [] : currentAttachments.filter(a => a.kind === 'image' && a.state === 'ready' && a.fileRef)
    const readyFile = (useOverride && !isRetryInvocation) ? undefined : currentAttachments.find(a => a.kind === 'file' && a.state === 'ready' && a.fileRef)
    const hasPreparing = !useOverride && currentAttachments.some(a => a.state === 'preparing')
    const hasFailed = !useOverride && currentAttachments.some(a => a.state === 'failed')
    if (hasPreparing) {
      setAttachmentNotice(tr('附件正在准备中，请稍候 1 秒再发送…'))
      return
    }
    if (hasFailed) {
      setAttachmentNotice(tr('存在上传失败的附件，请先移除或重新添加后再发送。'))
      return
    }
    if ((!content && readyImages.length === 0 && !readyFile) || sendingRef.current || !isAuthenticated) return
    if (!opts?.skipLinkDetection && content && readyImages.length === 0 && !readyFile) {
      const extracted = extractDesktopTaskFormLinks(content)
      if (extracted.links.length > 0) {
        openDesktopLinkPreview(extracted, content)
        return
      }
    }
    const turnOwner = accountKeyRef.current
    const seq = ++turnSeqRef.current
    const userTurnId = `u-${Date.now()}-${seq}`
    const assistantTurnId = `a-${Date.now()}-${seq}`

    const sentAttachmentsSnapshot: FloatingAttachmentItem[] = [
      ...readyImages,
      ...(readyFile ? [readyFile] : []),
    ]
    const turnBadges: FloatingTurnAttachmentBadge[] = [
      ...readyImages.map(img => ({ kind: 'image' as const, fileName: img.fileName, size: img.size, previewUrl: img.previewUrl })),
      ...(readyFile ? [{ kind: 'file' as const, fileName: readyFile.fileName, size: readyFile.size }] : []),
    ]
    const preservedUrls = new Set(turnBadges.map(b => b.previewUrl).filter((u): u is string => Boolean(u)))
    const imageFileRefs = readyImages.map(img => img.fileRef!)
    const inputFileRef = readyFile?.fileRef

    const sameAsComposer = isComposerMatchingSnapshot(
      draftRef.current,
      attachmentsRef.current,
      content,
      sentAttachmentsSnapshot,
    )
    const clearedComposer = !useOverride || (isRetryInvocation && sameAsComposer)
    if (clearedComposer) {
      draftRef.current = ''
      setDraft('')
      clearAttachments(preservedUrls)
    }
    const controller = new AbortController()
    activeRunAbortRef.current = controller
    sendingRef.current = true
    setSending(true)
    const sendStartedAt = Date.now()
    setTurns(prev => [
      ...clearStaleRetryPayloads(prev),
      {
        id: userTurnId,
        role: 'user',
        content,
        status: 'completed',
        ...(turnBadges.length > 0 ? { attachments: turnBadges } : {}),
      },
      { id: assistantTurnId, role: 'assistant', content: '', status: 'streaming', startedAtMillis: sendStartedAt },
    ])

    const finalizeAborted = () => {
      if (accountKeyRef.current !== turnOwner) return
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        status: 'completed',
        reconcileState: item.runUid ? 'stopped' : undefined,
        statusNotice: item.runUid
          ? tr('已停止等待，任务可能仍在后台执行，可点击「立即刷新」或「前往完整对话 ↗」查看结果。')
          : undefined,
        content: item.content || (item.runUid ? '' : tr('已停止本次等待，可前往「完整对话 ↗」查看。')),
        suggestOpenMainChat: true,
      } : item))
    }

    try {
      let outboundScreenContext: Record<string, unknown> | undefined = screenContext
      if (resolveContextBeforeSend) {
        try {
          const resolvedCtx = await resolveContextBeforeSend({ signal: controller.signal })
          if (accountKeyRef.current !== turnOwner) return
          if (controller.signal.aborted) { finalizeAborted(); return }
          if (resolvedCtx?.suppressed || resolvedCtx?.dropTargetContext) {
            outboundScreenContext = undefined
          } else if (resolvedCtx?.screenContext) {
            outboundScreenContext = resolvedCtx.screenContext
          }
        } catch {
          // Probe failure/timeout must never block user message submission.
          outboundScreenContext = screenContext
        }
      }
      const askStartedAt = Date.now()
      const result = await callArkme<ArkmeArkoAskResult>('arko.ask', {
        text: content,
        waitSeconds: FLOATING_ARKO_ASK_WAIT_SECONDS,
        ...(userId ? { expectedUserId: userId } : {}),
        ...(imageFileRefs.length > 0 ? { imageFileRefs } : {}),
        ...(inputFileRef ? { inputFileRef } : {}),
        thinkingMode: thinking.mode,
        ...(outboundScreenContext ? { companionScreenContext: outboundScreenContext } : {}),
      }, controller.signal)
      if (accountKeyRef.current !== turnOwner) return
      if (controller.signal.aborted) { finalizeAborted(); return }
      if (result.profile !== undefined && userId !== undefined) {
        arkmeArkoProfileStore.setProfile(userId, result.profile, { environment, observedAt: askStartedAt })
      }

      const pendingScreenshot = parseDesktopScreenshotAction(result)
      const finalText = result.text || ''
      const finalError = result.errorMessage
      const finalErrorCode = String(result.run?.errorCode || '').trim()
      const rawRunStatus = (result.run?.status ?? result.status ?? '').trim().toLowerCase()

      if (result.runUid || result.sessionId || result.assistantMsgId) {
        setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
          ...item,
          ...(result.sessionId ? { runSessionId: result.sessionId } : {}),
          ...(result.runUid ? { runUid: result.runUid } : {}),
          ...(result.assistantMsgId ? { assistantMsgId: result.assistantMsgId } : {}),
        } : item))
      }

      const needsRunStatusReconcile =
        !pendingScreenshot
        && Boolean(result.runUid)
        && (
          rawRunStatus === 'waiting_tool'
          || rawRunStatus === 'running'
          || rawRunStatus === 'queued'
          || rawRunStatus === 'accepted'
          || rawRunStatus === 'stream_timeout'
          || result.timedOut === true
          || ((rawRunStatus === 'completed' || rawRunStatus === 'waiting_user' || rawRunStatus === '') && finalText.trim() === '')
        )

      if (needsRunStatusReconcile && result.runUid) {
        setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
          ...item,
          status: 'streaming',
          reconcileState: 'tracking',
          ...(finalText ? { content: finalText } : {}),
        } : item))
        const reconciled = await reconcileFloatingArkoRun({
          sessionId: result.sessionId,
          runUid: result.runUid,
          assistantMsgId: result.assistantMsgId,
          initialText: finalText,
          initialError: finalError,
          initialErrorCode: finalErrorCode,
          timedOut: result.timedOut,
          signal: controller.signal,
          isCurrent: () => accountKeyRef.current === turnOwner,
          registerWake: wake => { activeRunWakeRef.current = wake },
          onProgress: ({ reconcileState, assistantMsgId }) => {
            if (accountKeyRef.current !== turnOwner || controller.signal.aborted) return
            setTurns(prev => prev.map(item => item.id === assistantTurnId && (item.reconcileState !== reconcileState || (assistantMsgId !== undefined && item.assistantMsgId !== assistantMsgId))
              ? { ...item, reconcileState, ...(assistantMsgId !== undefined ? { assistantMsgId } : {}) }
              : item))
          },
        })
        if (accountKeyRef.current !== turnOwner) return
        applyReconcileOutcome(assistantTurnId, reconciled, {
          hasImages: imageFileRefs.length > 0,
          finalizeAborted,
        })
      } else if (pendingScreenshot) {
        applyReconcileOutcome(assistantTurnId, {
          outcome: 'screenshot',
          pendingScreenshot,
          text: finalText || undefined,
        }, {
          hasImages: imageFileRefs.length > 0,
          finalizeAborted,
        })
      } else if (rawRunStatus === 'failed' || rawRunStatus === 'expired' || result.status === 'failed') {
        const isExpired = rawRunStatus === 'expired'
        const errMsg = finalError
          || finalText
          || (isExpired
            ? '这次处理等待过久已超时，请前往完整对话重新发起。'
            : 'Arko 执行失败，请前往完整对话查看或重试')
        applyReconcileOutcome(assistantTurnId, {
          outcome: 'failed',
          text: finalText && finalText.trim() !== errMsg.trim() ? finalText : '',
          errorCode: finalErrorCode || (isExpired ? 'execution_expired' : undefined),
          errorMessage: errMsg,
          assistantMsgId: result.assistantMsgId,
        }, {
          hasImages: imageFileRefs.length > 0,
          finalizeAborted,
        })
      } else if (rawRunStatus === 'cancelled') {
        applyReconcileOutcome(assistantTurnId, {
          outcome: 'completed',
          text: finalText || tr('已取消这次处理。'),
          assistantMsgId: result.assistantMsgId,
        }, {
          hasImages: imageFileRefs.length > 0,
          finalizeAborted,
        })
      } else if (rawRunStatus === 'partial') {
        applyReconcileOutcome(assistantTurnId, {
          outcome: 'partial',
          text: finalText,
          errorCode: finalErrorCode || undefined,
          statusNotice: '本次处理已阶段性结束，可前往「完整对话 ↗」查看完整记录或继续。',
          assistantMsgId: result.assistantMsgId,
        }, {
          hasImages: imageFileRefs.length > 0,
          finalizeAborted,
        })
      } else {
        setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
          ...item,
          content: finalText || item.content,
          status: 'completed',
          reconcileState: undefined,
          statusNotice: finalError ? tr(finalError) : undefined,
          errorTitle: undefined,
          errorMessage: undefined,
          suggestModelSettings: undefined,
          suggestOpenMainChat: finalError ? true : undefined,
          retryPayload: undefined,
        } : item))
      }
    } catch (error) {
      if (accountKeyRef.current !== turnOwner) return
      if (controller.signal.aborted) {
        finalizeAborted()
        return
      }
      const formatted = formatFloatingArkoError(error, { hasImages: imageFileRefs.length > 0 })
      let restored = false
      if (
        !formatted.suggestOpenMainChat
        && shouldRestoreComposerAfterFailedSend({
          clearedComposer,
          currentDraft: draftRef.current,
          currentAttachmentsCount: attachmentsRef.current.length,
          sentText: content,
          sentAttachmentsCount: sentAttachmentsSnapshot.length,
        })
      ) {
        if (content !== '') {
          draftRef.current = content
          setDraft(content)
        }
        if (sentAttachmentsSnapshot.length > 0) {
          attachmentsRef.current = sentAttachmentsSnapshot
          setAttachments(sentAttachmentsSnapshot)
        }
        restored = true
      }
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        status: 'failed',
        errorTitle: tr(formatted.title),
        errorMessage: tr(formatted.message),
        suggestModelSettings: formatted.suggestModelSettings,
        suggestOpenMainChat: formatted.suggestOpenMainChat,
        draftRestored: restored,
        retryPayload: formatted.canRetry ? { text: content, attachments: sentAttachmentsSnapshot } : undefined,
      } : item))
    } finally {
      if (activeRunAbortRef.current === controller) {
        activeRunAbortRef.current = null
      }
      activeRunWakeRef.current = null
      if (accountKeyRef.current === turnOwner) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }, [applyReconcileOutcome, clearAttachments, draft, environment, handleSendDesktopTaskTurn, isAuthenticated, openDesktopLinkPreview, resolveContextBeforeSend, screenContext, taskPhase, thinking.mode, userId])

  if (!isAuthenticated) {
    if (surface === 'quick-window') {
      return (
        <div
          data-arko-companion="true"
          data-arko-surface="quick-window"
          style={{
            ...QUICK_WINDOW_ROOT_STYLE,
            background: arkmeTheme.base,
            color: arkmeTheme.text,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            boxSizing: 'border-box',
            textAlign: 'center',
            gap: 12,
            userSelect: 'none',
            WebkitUserSelect: 'none',
            ...({ WebkitAppRegion: 'drag' } as CSSProperties),
          }}
        >
          <ArkmeArkoAvatar size={44} forceDefault />
          <div style={{ fontSize: 16, fontWeight: 600 }}>{tr('Arko 随身快捷窗')}</div>
          <div style={{ fontSize: 13, color: arkmeTheme.secondary, maxWidth: 320, lineHeight: 1.6 }}>
            {tr('请先在即我主窗口登录你的账号，即可随时随地呼出专属于你的 Arko，并同步个人记忆与对话。')}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 4, ...({ WebkitAppRegion: 'no-drag' } as CSSProperties) }}>
            <button
              type="button"
              onClick={() => {
                if (typeof window === 'undefined') return
                if (window.arkmeArkoFloat?.hideQuickWindow) {
                  void window.arkmeArkoFloat.hideQuickWindow()
                } else {
                  window.location.href = '/'
                }
              }}
              style={{
                padding: '8px 16px',
                borderRadius: 10,
                border: 'none',
                background: arkmeTheme.accent,
                color: '#ffffff',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
                ...({ WebkitAppRegion: 'no-drag' } as CSSProperties),
              }}
            >
              {(typeof window !== 'undefined' && window.arkmeArkoFloat?.hideQuickWindow) ? tr('返回主窗口登录') : tr('前往即我登录')}
            </button>
          </div>
        </div>
      )
    }
    return null
  }
  if (suppressed || !eligible) {
    return null
  }

  const handleOrbPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    pointerRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
  }

  const handleOrbPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const st = pointerRef.current
    if (!st || st.id !== e.pointerId) return
    if (!st.moved && Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8) st.moved = true
    if (st.moved) setDragPos({ x: e.clientX, y: e.clientY })
  }

  const handleOrbPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const st = pointerRef.current
    pointerRef.current = null
    if (!st || st.id !== e.pointerId) return
    if (st.moved) {
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      const nextRight = e.clientX >= vw / 2
      if (nextRight !== orbRight) {
        setDrawerPos(null)
      }
      setOrbRight(nextRight)
      setOrbRatio(Math.min(0.88, Math.max(0.14, e.clientY / vh)))
      setDragPos(null)
      return
    }
    setDragPos(null)
    setPanelOpen(true)
    managedTimeouts.schedule(() => inputRef.current?.focus(), 40)
  }

  const isQuickWindow = surface === 'quick-window'
  const isMiniApp = surface === 'miniapp'
  const posMode: CSSProperties['position'] = isMiniApp ? 'absolute' : 'fixed'

  void viewportTick
  const viewportWidth = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280
  const viewportHeight = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800

  const getAvailableBounds = (): { availW: number; availH: number } => {
    if (isMiniApp) {
      const parentEl = drawerRef.current?.offsetParent as HTMLElement | null
      if (parentEl && parentEl.clientWidth > 0 && parentEl.clientHeight > 0) {
        return { availW: parentEl.clientWidth, availH: parentEl.clientHeight }
      }
      if (miniAppContainerSize) {
        return { availW: miniAppContainerSize.width, availH: miniAppContainerSize.height }
      }
    }
    const liveW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : viewportWidth
    const liveH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : viewportHeight
    return { availW: liveW, availH: liveH }
  }

  const floatingSurface: 'main' | 'miniapp' = isMiniApp ? 'miniapp' : 'main'
  const availBounds = getAvailableBounds()
  const hasMeasuredMiniAppBounds = !isMiniApp || miniAppContainerSize !== null || Boolean(
    drawerRef.current?.offsetParent && (drawerRef.current.offsetParent as HTMLElement).clientWidth > 0,
  )
  const effectiveGeometry = !isQuickWindow
    ? resolveFloatingDrawerGeometry({
        surface: floatingSurface,
        orbRight,
        availW: availBounds.availW,
        availH: availBounds.availH,
        drawerSize,
        drawerPos,
      })
    : null

  const handleResizePointerDown = (
    edges: { horizontal: 'left' | 'right' | null; top: boolean },
  ) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || interactionModeRef.current !== 'idle' || !effectiveGeometry) return
    e.preventDefault()
    e.stopPropagation()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore synthetic pointer events in tests
    }
    interactionModeRef.current = 'resizing'
    resizeStateRef.current = {
      id: e.pointerId,
      edges,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: effectiveGeometry.left,
      startTop: effectiveGeometry.top,
      startW: effectiveGeometry.width,
      startH: effectiveGeometry.height,
      hadCustomPos: drawerPos !== null,
    }
    setResizing(true)
  }

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current
    if (!st || st.id !== e.pointerId || interactionModeRef.current !== 'resizing') return
    const dx = e.clientX - st.startX
    const dy = e.clientY - st.startY
    const { availW, availH } = getAvailableBounds()
    const topSafeInset = isMiniApp ? ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX : ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX
    const rightEdge = st.startLeft + st.startW
    const bottomEdge = st.startTop + st.startH

    let nextW = st.startW
    let nextH = st.startH
    if (st.edges.horizontal === 'left') {
      const maxLeftW = Math.max(240, rightEdge - 12)
      nextW = Math.min(maxLeftW, st.startW - dx)
    } else if (st.edges.horizontal === 'right') {
      const maxRightW = Math.max(240, availW - 12 - st.startLeft)
      nextW = Math.min(maxRightW, st.startW + dx)
    }
    if (st.edges.top) {
      const maxTopH = Math.max(180, bottomEdge - topSafeInset)
      nextH = Math.min(maxTopH, st.startH - dy)
    }

    const clampedSize = clampFloatingDrawerRect({
      left: st.startLeft,
      top: st.startTop,
      width: nextW,
      height: nextH,
      surface: floatingSurface,
      availW,
      availH,
    })

    const nextLeft = st.edges.horizontal === 'left' ? rightEdge - clampedSize.width : st.startLeft
    const nextTop = st.edges.top ? bottomEdge - clampedSize.height : st.startTop
    const clampedRect = clampFloatingDrawerRect({
      left: nextLeft,
      top: nextTop,
      width: clampedSize.width,
      height: clampedSize.height,
      surface: floatingSurface,
      availW,
      availH,
    })

    latestDrawerSizeRef.current = { width: clampedRect.width, height: clampedRect.height }
    setDrawerSize({ width: clampedRect.width, height: clampedRect.height })
    if (st.hadCustomPos) {
      setDrawerPos({ left: clampedRect.left, top: clampedRect.top })
    }
  }

  const handleResizePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current
    if (!st || st.id !== e.pointerId) return
    resizeStateRef.current = null
    interactionModeRef.current = 'idle'
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // ignore
    }
    setResizing(false)
    if (latestDrawerSizeRef.current) saveStoredDrawerSize(surface, latestDrawerSizeRef.current)
  }

  const flushPendingDragPosition = () => {
    if (dragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    const next = pendingDragPosRef.current
    pendingDragPosRef.current = null
    if (next) {
      setDrawerPos(next)
    }
  }

  const handleDrawerDragMovePoint = (
    pointerId: number,
    clientX: number,
    clientY: number,
    captureHost?: HTMLElement | null,
    buttons?: number,
    pointerType?: string,
  ) => {
    const st = drawerDragStateRef.current
    if (!st || st.id !== pointerId) return
    // If the primary mouse button was released outside our document (e.g. inside a sandboxed iframe), finalize immediately.
    if ((pointerType === undefined || pointerType === '' || pointerType === 'mouse') && typeof buttons === 'number' && (buttons & 1) === 0) {
      finalizeDrawerDrag(pointerId, captureHost)
      return
    }
    const dx = clientX - st.startX
    const dy = clientY - st.startY
    if (interactionModeRef.current === 'pending-drag') {
      if (Math.hypot(dx, dy) < ARKO_DRAWER_DRAG_THRESHOLD_PX) return
      interactionModeRef.current = 'dragging'
      setDrawerDragging(true)
    }
    if (interactionModeRef.current !== 'dragging') return
    const { availW, availH } = getAvailableBounds()
    const clamped = clampFloatingDrawerRect({
      left: st.startLeft + dx,
      top: st.startTop + dy,
      width: st.width,
      height: st.height,
      surface: floatingSurface,
      availW,
      availH,
    })
    const nextPos = { left: clamped.left, top: clamped.top }
    pendingDragPosRef.current = nextPos
    if (typeof requestAnimationFrame === 'function') {
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null
          const queued = pendingDragPosRef.current
          pendingDragPosRef.current = null
          if (queued) setDrawerPos(queued)
        })
      }
    } else {
      pendingDragPosRef.current = null
      setDrawerPos(nextPos)
    }
  }

  const finalizeDrawerDrag = (pointerId: number, captureHost?: HTMLElement | null) => {
    const st = drawerDragStateRef.current
    if (!st || st.id !== pointerId) return
    windowDragCleanupRef.current?.()
    windowDragCleanupRef.current = null
    flushPendingDragPosition()
    drawerDragStateRef.current = null
    interactionModeRef.current = 'idle'
    if (captureHost) {
      try {
        if (captureHost.hasPointerCapture?.(pointerId)) {
          captureHost.releasePointerCapture(pointerId)
        }
      } catch {
        // ignore
      }
    }
    setDrawerDragging(false)
  }

  const handleDrawerDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (isQuickWindow || e.button !== 0 || interactionModeRef.current !== 'idle' || !effectiveGeometry) return
    if (isInteractiveDragExclusionTarget(e.target)) return
    const hostEl = e.currentTarget
    const pointerId = e.pointerId
    // Capture immediately on pointerdown (after interactive exclusions) so fast flicks into sandboxed iframes never strand pending-drag.
    try {
      hostEl.setPointerCapture(pointerId)
    } catch {
      // ignore synthetic pointer events in tests
    }
    interactionModeRef.current = 'pending-drag'
    drawerDragStateRef.current = {
      id: pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: effectiveGeometry.left,
      startTop: effectiveGeometry.top,
      width: effectiveGeometry.width,
      height: effectiveGeometry.height,
    }
    if (typeof window !== 'undefined') {
      windowDragCleanupRef.current?.()
      const onWinMove = (ev: PointerEvent) => handleDrawerDragMovePoint(ev.pointerId, ev.clientX, ev.clientY, hostEl, ev.buttons, ev.pointerType)
      const onWinEnd = (ev: PointerEvent) => finalizeDrawerDrag(ev.pointerId, hostEl)
      const onWinBlur = () => finalizeDrawerDrag(pointerId, hostEl)
      window.addEventListener('pointermove', onWinMove)
      window.addEventListener('pointerup', onWinEnd)
      window.addEventListener('pointercancel', onWinEnd)
      window.addEventListener('blur', onWinBlur)
      windowDragCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWinMove)
        window.removeEventListener('pointerup', onWinEnd)
        window.removeEventListener('pointercancel', onWinEnd)
        window.removeEventListener('blur', onWinBlur)
      }
    }
  }

  const handleDrawerDragPointerLostCapture = (e: ReactPointerEvent<HTMLElement>) => {
    finalizeDrawerDrag(e.pointerId, e.currentTarget)
  }

  const resetDrawerLayout = () => {
    latestDrawerSizeRef.current = null
    setDrawerSize(null)
    setDrawerPos(null)
    saveStoredDrawerSize(surface, null)
  }

  const resetDrawerSize = resetDrawerLayout

  const orbStyle: CSSProperties = dragPos && !isMiniApp
    ? {
        position: 'fixed',
        left: Math.max(12, Math.min(viewportWidth - 58, dragPos.x - 22)),
        top: Math.max(12, Math.min(viewportHeight - 58, dragPos.y - 22)),
        zIndex: 180,
      }
    : {
        position: posMode,
        ...(orbRight ? { right: 16 } : { left: 16 }),
        ...(isMiniApp ? { bottom: 20 } : { top: `${Math.round(orbRatio * 100)}vh`, transform: 'translateY(-50%)' }),
        zIndex: isMiniApp ? 45 : 180,
      }

  const drawerStyle: CSSProperties = isQuickWindow
    ? {
        width: '100%',
        height: '100%',
        minHeight: 0,
        boxSizing: 'border-box',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        background: arkmeTheme.layer1,
        color: arkmeTheme.text,
      }
    : {
        position: posMode,
        ...(drawerPos !== null || hasMeasuredMiniAppBounds
          ? {
              left: effectiveGeometry ? effectiveGeometry.left : undefined,
              top: effectiveGeometry ? effectiveGeometry.top : undefined,
            }
          : {
              ...(orbRight ? { right: 16 } : { left: 16 }),
              bottom: 16,
            }),
        width: effectiveGeometry && (drawerPos !== null || hasMeasuredMiniAppBounds)
          ? effectiveGeometry.width
          : (isMiniApp ? 'min(370px, calc(100% - 24px))' : 410),
        maxWidth: 'calc(100% - 24px)',
        height: effectiveGeometry && (drawerPos !== null || hasMeasuredMiniAppBounds)
          ? effectiveGeometry.height
          : (isMiniApp ? 'min(520px, calc(100% - 64px))' : 580),
        maxHeight: isMiniApp
          ? `calc(100% - ${ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX + 16}px)`
          : `calc(100vh - ${ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX + 16}px)`,
        zIndex: isMiniApp ? 55 : 190,
        borderRadius: 18,
        border: dragHovering ? `2px dashed ${arkmeTheme.accent}` : `1px solid ${arkmeTheme.borderSoft}`,
        background: arkmeTheme.layer1,
        color: arkmeTheme.text,
        boxShadow: '0 20px 56px rgba(15, 23, 42, 0.28)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        userSelect: resizing || drawerDragging ? 'none' : undefined,
      }

  const hasPendingScreenshot = turns.some(t => Boolean(t.pendingScreenshot && !t.screenshotResolved))
  const hasReadyAttachments = attachments.some(a => a.state === 'ready' && a.fileRef)
  const hasPreparingAttachments = attachments.some(a => a.state === 'preparing')
  const hasFailedAttachments = attachments.some(a => a.state === 'failed')
  const canSubmit = !sending && !hasPreparingAttachments && !hasFailedAttachments && (Boolean(draft.trim()) || hasReadyAttachments)

  const rootStyle: CSSProperties | undefined = isQuickWindow || captureHiding
    ? {
        ...(isQuickWindow ? QUICK_WINDOW_ROOT_STYLE : {}),
        ...(captureHiding ? { visibility: 'hidden', opacity: 0, pointerEvents: 'none' } : {}),
      }
    : undefined

  return (
    <div
      data-arko-companion="true"
      data-arko-surface={surface}
      style={rootStyle}
    >
      {(panelOpen || hasPendingScreenshot) && <style>{arkmeMarkdownStyles}</style>}
      {!isQuickWindow && userHidden && !panelOpen && (
        <button
          type="button"
          onClick={() => setUserHidden(false)}
          style={{
            position: posMode,
            right: 0,
            bottom: isMiniApp ? 24 : undefined,
            top: isMiniApp ? undefined : `${Math.round(orbRatio * 100)}vh`,
            transform: isMiniApp ? undefined : 'translateY(-50%)',
            zIndex: isMiniApp ? 45 : 180,
            padding: '7px 5px',
            borderRadius: '10px 0 0 10px',
            border: `1px solid ${arkmeTheme.borderSoft}`,
            borderRight: 'none',
            background: arkmeTheme.layer2,
            color: arkmeTheme.text,
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            writingMode: 'vertical-rl',
          }}
        >
          Arko
        </button>
      )}

      {!isQuickWindow && !userHidden && !panelOpen && (
        <button
          type="button"
          aria-label={tr('打开 Arko 随身浮窗')}
          title={shortcutLabel ? tr(`唤起 Arko（全局热键 ${shortcutLabel}）`) : tr('打开 Arko 随身浮窗')}
          onPointerDown={handleOrbPointerDown}
          onPointerMove={handleOrbPointerMove}
          onPointerUp={handleOrbPointerUp}
          onPointerCancel={() => {
            pointerRef.current = null
            setDragPos(null)
          }}
          style={{
            ...orbStyle,
            width: 44,
            height: 44,
            borderRadius: '50%',
            border: '1px solid rgba(255,255,255,0.8)',
            background: '#F6F8F7',
            color: '#15181F',
            boxShadow: sending
              ? '0 0 0 4px rgba(4,181,96,0.28), 0 8px 20px rgba(15,23,42,0.28)'
              : '0 8px 20px rgba(15,23,42,0.24)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: dragPos ? 'grabbing' : 'pointer',
            userSelect: 'none',
            padding: 0,
            overflow: 'visible',
          }}
        >
          <ArkmeArkoAvatar size={42} />
          <span style={{
            position: 'absolute',
            right: 1,
            bottom: 1,
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: sending ? '#f59e0b' : '#10b981',
            border: '2px solid #ffffff',
          }} />
        </button>
      )}

      {(panelOpen || hasPendingScreenshot) && (
        <section
          ref={drawerRef}
          role={isQuickWindow ? 'region' : 'dialog'}
          aria-label={tr('Arko 随身助手')}
          data-arko-floating-panel="true"
          {...(!isQuickWindow ? { 'data-arkme-drag-safe-floating': 'true' } : {})}
          onDragOver={handleDrawerDragOver}
          onDragLeave={handleDrawerDragLeave}
          onDrop={handleDrawerDrop}
          style={{
            ...drawerStyle,
            ...(!panelOpen ? { display: 'none' } : {}),
          }}
        >
          {!isQuickWindow && (
            <>
              <div
                data-arko-resize-handle="top"
                title={tr('上下拖动调整高度（双击还原默认尺寸）')}
                onPointerDown={handleResizePointerDown({ horizontal: null, top: true })}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onLostPointerCapture={handleResizePointerUp}
                onDoubleClick={resetDrawerSize}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 14,
                  right: 14,
                  height: 6,
                  cursor: 'ns-resize',
                  zIndex: 10,
                }}
              />
              <div
                data-arko-resize-handle={orbRight ? 'left' : 'right'}
                title={tr('左右拖动调整宽度（双击还原默认尺寸）')}
                onPointerDown={handleResizePointerDown({ horizontal: orbRight ? 'left' : 'right', top: false })}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onLostPointerCapture={handleResizePointerUp}
                onDoubleClick={resetDrawerSize}
                style={{
                  position: 'absolute',
                  top: 14,
                  bottom: 14,
                  ...(orbRight ? { left: 0 } : { right: 0 }),
                  width: 6,
                  cursor: 'ew-resize',
                  zIndex: 10,
                }}
              />
              <div
                data-arko-resize-handle={orbRight ? 'top-left' : 'top-right'}
                title={tr('斜向拖动自由调整宽高（双击还原默认尺寸）')}
                onPointerDown={handleResizePointerDown({ horizontal: orbRight ? 'left' : 'right', top: true })}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onLostPointerCapture={handleResizePointerUp}
                onDoubleClick={resetDrawerSize}
                style={{
                  position: 'absolute',
                  top: 0,
                  ...(orbRight ? { left: 0 } : { right: 0 }),
                  width: 16,
                  height: 16,
                  cursor: orbRight ? 'nwse-resize' : 'nesw-resize',
                  zIndex: 11,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: arkmeTheme.caption,
                  fontSize: 10,
                  opacity: 0.65,
                }}
              >
                {orbRight ? '↖' : '↗'}
              </div>
            </>
          )}
          <header
            data-arko-floating-header="true"
            {...(isQuickWindow ? {
              'data-arkme-window-drag-region': 'quick-window',
              'data-arko-quick-drag-active': lightboxOpen ? 'false' : 'true',
            } : {
              'data-arko-drag-handle': 'true',
              title: tr('按住拖动移动浮窗（双击还原默认位置与尺寸）'),
              onPointerDown: handleDrawerDragPointerDown,
              onLostPointerCapture: handleDrawerDragPointerLostCapture,
              onDoubleClick: e => {
                if (!isInteractiveDragExclusionTarget(e.target)) resetDrawerLayout()
              },
            })}
            style={{
              flexShrink: 0,
              minHeight: isQuickWindow ? 44 : 40,
              boxSizing: 'border-box',
              padding: isQuickWindow ? '10px 14px' : '10px 12px',
              borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              userSelect: 'none',
              WebkitUserSelect: 'none',
              ...(!isQuickWindow ? { cursor: drawerDragging ? 'grabbing' : 'grab', touchAction: 'none' } : {}),
              ...(isQuickWindow ? { WebkitAppRegion: lightboxOpen ? 'no-drag' : 'drag' } as CSSProperties : {}),
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <ArkmeArkoAvatar size={26} />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: arkmeTheme.text }}>
                  <span>{isQuickWindow ? (arkoName === 'Arko' ? tr('Arko 随身快捷窗') : tr('{v0} 随身快捷窗', { v0: arkoName })) : arkoName}</span>
                  {taskPhase === 'mounted' && taskState && (
                    <span style={{
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: taskState.definition.owner_type === 'team' || taskState.definition.context_mounted ? '#d1fae5' : '#e0e7ff',
                      color: taskState.definition.owner_type === 'team' || taskState.definition.context_mounted ? '#065f46' : '#3730a3',
                      fontSize: 10,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                    }}>
                      {taskState.definition.owner_type === 'team' || taskState.definition.context_mounted ? tr('已载规范') : tr('表单模式')}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: arkmeTheme.caption, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190 }}>
                  {taskPhase === 'mounted' && taskState
                    ? (taskSending ? tr('按规范思考中…') : taskState.definition.title)
                    : sending
                      ? tr('正在回复…')
                      : isMiniApp
                        ? tr(`当前小程序：${contextMeta?.targetName || contextMeta?.title || ''}`)
                        : shortcutLabel
                          ? `${tr('主对话同步')} · ${shortcutLabel}`
                          : tr('与 Arko 主对话实时同步')}
                </div>
              </div>
            </div>

            <div
              data-arko-no-drag="true"
              style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}
            >
              {!isQuickWindow && (drawerSize || drawerPos) && (
                <button
                  type="button"
                  title={tr('还原默认窗口位置与大小')}
                  onClick={resetDrawerLayout}
                  style={{ padding: '4px 6px', borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.secondary, fontSize: 11, cursor: 'pointer' }}
                >
                  ↺
                </button>
              )}
              <button
                type="button"
                onClick={openMainArkoChat}
                style={{ padding: '4px 8px', borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer', ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}
              >
                {tr('完整对话 ↗')}
              </button>
              {!isQuickWindow && (
                <button
                  type="button"
                  title={tr('暂时隐藏浮球')}
                  onClick={() => { setUserHidden(true); setPanelOpen(false) }}
                  style={{ padding: '4px 6px', borderRadius: 8, border: 'none', background: 'transparent', color: arkmeTheme.caption, fontSize: 12, cursor: 'pointer' }}
                >
                  —
                </button>
              )}
              <button
                type="button"
                aria-label={tr('关闭')}
                onClick={() => {
                  if (isQuickWindow) void window.arkmeArkoFloat?.hideQuickWindow?.()
                  else setPanelOpen(false)
                }}
                style={{ width: 24, height: 24, borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 14, cursor: 'pointer', ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}
              >
                ×
              </button>
            </div>
          </header>

          <div
            data-arko-messages-scroll="true"
            style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            {taskNotice && (
              <div style={{ padding: '6px 10px', borderRadius: 8, background: arkmeTheme.layer2, color: arkmeTheme.secondary, fontSize: 11, textAlign: 'center' }}>
                {taskNotice}
              </div>
            )}

            {taskPhase === 'loading' ? (
              <div style={{ marginTop: 20, textAlign: 'center', fontSize: 12, color: arkmeTheme.secondary }}>
                {tr('正在加载任务规范与上下文…')}
              </div>
            ) : taskPhase === 'error' ? (
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(239,68,68,0.1)', color: arkmeTheme.danger, fontSize: 12 }}>
                <div>{taskError || tr('加载失败')}</div>
                <button
                  type="button"
                  onClick={() => { setTaskPhase('unmounted'); setTaskError(null) }}
                  style={{ marginTop: 8, padding: '4px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer' }}
                >
                  {tr('返回普通 Arko 对话')}
                </button>
              </div>
            ) : taskPhase === 'mounted' && taskState ? (
              <>
                <div style={{ alignSelf: 'flex-start', maxWidth: '94%' }}>
                  <div style={{ padding: '8px 11px', borderRadius: '12px 12px 12px 4px', background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.28)', color: arkmeTheme.text, fontSize: 12, lineHeight: 1.5 }}>
                    {tr(`已加载「${taskState.definition.title}」${taskState.definition.goal_brief ? `（${taskState.definition.goal_brief}）` : ''}。直接说明内容即可，我会按规范引导补齐并在提交前整理确认卡。`)}
                  </div>
                </div>
                {taskTurns.map(turn => (
                  <div key={turn.id} style={{ alignSelf: turn.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: turn.role === 'user' ? '84%' : '94%' }}>
                    <div style={{
                      padding: '8px 11px',
                      borderRadius: turn.role === 'user' ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                      background: turn.role === 'user' ? arkmeTheme.accent : arkmeTheme.layer2,
                      color: turn.role === 'user' ? '#ffffff' : arkmeTheme.text,
                      fontSize: 13,
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}>
                      {turn.content || (turn.status === 'streaming' ? tr('按规范思考中…') : turn.errorMessage || '')}
                    </div>
                    {turn.errorMessage && turn.content && (
                      <div style={{ marginTop: 4, fontSize: 11, color: arkmeTheme.danger }}>{turn.errorMessage}</div>
                    )}
                  </div>
                ))}
                {taskError && (
                  <div style={{ padding: '6px 10px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', color: arkmeTheme.danger, fontSize: 11 }}>
                    {taskError}
                  </div>
                )}
                {taskState.pending_confirmation && !taskSubmitResult && (
                  <div style={{ padding: 10, borderRadius: 12, border: '1px solid rgba(16,185,129,0.35)', background: arkmeTheme.base }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#059669' }}>{tr('请核对即将提交的内容')}</div>
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {(taskState.pending_confirmation.items || []).map(item => (
                        <div key={item.objective_id} style={{ padding: '5px 8px', borderRadius: 8, background: arkmeTheme.layer2 }}>
                          <div style={{ fontSize: 11, fontWeight: 600, color: arkmeTheme.secondary }}>{item.label}</div>
                          <div style={{ fontSize: 12, color: arkmeTheme.text, whiteSpace: 'pre-wrap' }}>
                            {item.display_value || formatDesktopTaskFieldValue(item.value) || tr('（未填写）')}
                          </div>
                        </div>
                      ))}
                    </div>
                    {!taskState.definition.disable_memory_save && taskState.privacy_bar.respondent_mode !== 'host_isolated' && (
                      <label style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: arkmeTheme.secondary, cursor: 'pointer' }}>
                        <input type="checkbox" checked={taskSaveToMemory} onChange={e => setTaskSaveToMemory(e.target.checked)} />
                        <span>{tr('将常用非敏感信息沉淀至我的即我记忆')}</span>
                      </label>
                    )}
                    <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        disabled={taskSubmitting}
                        onClick={() => void handleSubmitDesktopConfirm()}
                        style={{ flex: 1, padding: '6px 10px', borderRadius: 8, border: 'none', background: '#059669', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        {taskSubmitting ? tr('提交中…') : tr('确认并提交')}
                      </button>
                      <button
                        type="button"
                        disabled={taskSubmitting}
                        onClick={() => setTaskState(prev => prev ? { ...prev, pending_confirmation: undefined } : prev)}
                        style={{ padding: '6px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
                      >
                        {tr('继续修改')}
                      </button>
                    </div>
                  </div>
                )}
                {taskSubmitResult && (
                  <div style={{ padding: 10, borderRadius: 12, border: '1px solid rgba(16,185,129,0.35)', background: 'rgba(16,185,129,0.08)' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#059669' }}>
                      {taskSubmitResult.instance.status === 'PENDING_REVIEW' ? tr('已提交 · 等待审核') : tr('✓ 提交成功')}
                    </div>
                    <div style={{ marginTop: 4, fontSize: 12, color: arkmeTheme.text }}>
                      {taskSubmitResult.summary_card?.headline || tr(`已完成「${taskState.definition.title}」提交。`)}
                    </div>
                    <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => void handleExitDesktopTask()}
                        style={{ flex: 1, padding: '6px 10px', borderRadius: 8, border: 'none', background: arkmeTheme.accent, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        {tr('完成并返回正常 Arko')}
                      </button>
                      {taskState.definition.share_code && (
                        <button
                          type="button"
                          onClick={() => void mountDesktopTaskByCode(taskState.definition.share_code!, true)}
                          style={{ padding: '6px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
                        >
                          {tr('再填一份')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : turns.length === 0 ? (
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: arkmeTheme.text, marginBottom: 4 }}>
                  {isMiniApp
                    ? tr('在小程序内随时问 Arko')
                    : tr('随时随地调用你的 Arko')}
                </div>
                <div style={{ fontSize: 12, color: arkmeTheme.secondary, lineHeight: 1.5, marginBottom: 10 }}>
                  {tr('直连你的 Arko 主对话与个人记忆，自动感知当前窗口上下文，可直接说“帮我截图发给好友/复制”。')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {quickPrompts.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void handleSend(prompt)}
                      style={{
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: 10,
                        border: `1px solid ${arkmeTheme.borderSoft}`,
                        background: arkmeTheme.layer2,
                        color: arkmeTheme.text,
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      ✦ {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map(turn => (
                <div key={turn.id} style={{ alignSelf: turn.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: turn.role === 'user' ? '86%' : '96%', minWidth: 0 }}>
                  {turn.attachments && turn.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 4, justifyContent: turn.role === 'user' ? 'flex-end' : 'flex-start' }}>
                      {turn.attachments.map((att, idx) => att.kind === 'image' && att.previewUrl ? (
                        <img
                          key={`${turn.id}-att-${idx}`}
                          src={att.previewUrl}
                          alt={att.fileName}
                          style={{ maxWidth: 150, maxHeight: 110, borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, objectFit: 'cover', display: 'block' }}
                        />
                      ) : (
                        <div
                          key={`${turn.id}-att-${idx}`}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 8,
                            background: arkmeTheme.layer2,
                            border: `1px solid ${arkmeTheme.borderSoft}`,
                            fontSize: 11,
                            color: arkmeTheme.text,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            maxWidth: 220,
                          }}
                        >
                          <span>📎</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{att.fileName}</span>
                          <span style={{ color: arkmeTheme.caption, flexShrink: 0 }}>{formatAttachmentBytes(att.size)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {(turn.content || turn.status === 'streaming') && (
                    <div style={{
                      padding: '8px 11px',
                      borderRadius: turn.role === 'user' ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                      background: turn.role === 'user' ? arkmeTheme.accent : arkmeTheme.layer2,
                      color: turn.role === 'user' ? '#ffffff' : arkmeTheme.text,
                      fontSize: 13,
                      lineHeight: 1.55,
                      wordBreak: 'break-word',
                    }}>
                      {turn.role === 'assistant'
                        ? (
                          <>
                            {turn.content && (
                              <ArkmeMarkdownBody text={turn.content} highlightMentions={false} textStyle={{ fontSize: 13, lineHeight: 1.62 }} />
                            )}
                            {turn.status === 'streaming' && (() => {
                              const elapsedMs = turn.startedAtMillis ? Math.max(0, elapsedNowMillis - turn.startedAtMillis) : 0
                              const showProgressive = Boolean(turn.reconcileState) || elapsedMs >= FLOATING_ARKO_LONG_WAIT_THRESHOLD_MS
                              if (!showProgressive) {
                                return turn.content ? null : <span>{tr('Arko 正在思考…')}</span>
                              }
                              const elapsedLabel = formatFloatingElapsedTime(elapsedMs)
                              const phaseText = turn.reconcileState === 'syncing_message'
                                ? tr('处理完成，正在同步回复内容…')
                                : turn.reconcileState === 'reconnecting'
                                  ? tr(`网络波动，正在重新同步进度（已等待 ${elapsedLabel}）…`)
                                  : tr(`Arko 正在处理中（已等待 ${elapsedLabel}）…`)
                              return (
                                <div
                                  data-arko-float-reconciling="true"
                                  style={{
                                    marginTop: turn.content ? 8 : 0,
                                    paddingTop: turn.content ? 8 : 0,
                                    borderTop: turn.content ? `1px solid ${arkmeTheme.borderSoft}` : undefined,
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 6,
                                  }}
                                >
                                  <div style={{ fontSize: 12.5, fontWeight: 500, color: arkmeTheme.text }}>
                                    {phaseText}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: arkmeTheme.secondary, lineHeight: 1.45 }}>
                                    {tr('任务较复杂时会自动在后台持续同步结果，切窗回来也会立即刷新。')}
                                  </div>
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                                    {turn.runUid && (
                                      <button
                                        type="button"
                                        onClick={() => { activeRunWakeRef.current?.() }}
                                        style={{
                                          padding: '3px 8px',
                                          borderRadius: 7,
                                          border: `1px solid ${arkmeTheme.borderSoft}`,
                                          background: arkmeTheme.base,
                                          color: arkmeTheme.text,
                                          fontSize: 11.5,
                                          fontWeight: 500,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        {tr('立即刷新')}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={openMainArkoChat}
                                      style={{
                                        padding: '3px 8px',
                                        borderRadius: 7,
                                        border: `1px solid ${arkmeTheme.borderSoft}`,
                                        background: arkmeTheme.base,
                                        color: arkmeTheme.text,
                                        fontSize: 11.5,
                                        fontWeight: 500,
                                        cursor: 'pointer',
                                      }}
                                    >
                                      {tr('前往完整对话 ↗')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => { activeRunAbortRef.current?.abort() }}
                                      style={{
                                        padding: '3px 8px',
                                        borderRadius: 7,
                                        border: `1px solid ${arkmeTheme.borderSoft}`,
                                        background: 'transparent',
                                        color: arkmeTheme.secondary,
                                        fontSize: 11.5,
                                        cursor: 'pointer',
                                      }}
                                    >
                                      {tr('停止等待')}
                                    </button>
                                  </div>
                                </div>
                              )
                            })()}
                          </>
                        )
                        : <span style={{ whiteSpace: 'pre-wrap' }}>{turn.content}</span>}
                    </div>
                  )}
                  {turn.role === 'assistant' && turn.status === 'failed' && turn.errorMessage && (
                    <div
                      role="alert"
                      data-arko-float-error-bubble="true"
                      style={{
                        marginTop: turn.content ? 6 : 0,
                        padding: '9px 11px',
                        borderRadius: '12px 12px 12px 4px',
                        background: 'rgba(239,68,68,0.08)',
                        border: '1px solid rgba(239,68,68,0.28)',
                        color: arkmeTheme.text,
                        fontSize: 12.5,
                        lineHeight: 1.55,
                        wordBreak: 'break-word',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 600, color: arkmeTheme.danger, fontSize: 12 }}>
                        <span aria-hidden="true">⚠️</span>
                        <span>{turn.errorTitle || tr('发送未成功')}</span>
                      </div>
                      <div style={{ color: arkmeTheme.text }}>{turn.errorMessage}</div>
                      {turn.draftRestored && (
                        <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                          {tr('已为你保留输入的文字和附件，可直接调整后重试。')}
                        </div>
                      )}
                      {((turn.suggestModelSettings && canOpenLocalModelSettings) || turn.retryPayload || turn.suggestOpenMainChat) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                          {turn.suggestModelSettings && canOpenLocalModelSettings && (
                            <button
                              type="button"
                              onClick={() => { arkmeUi.openDshSettings('arkme-models') }}
                              style={{
                                padding: '4px 9px',
                                borderRadius: 7,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: 'pointer',
                              }}
                            >
                              {tr('去切换模型')}
                            </button>
                          )}
                          {turn.retryPayload && (
                            <button
                              type="button"
                              disabled={sending}
                              onClick={() => {
                                if (!turn.retryPayload) return
                                void handleSend(turn.retryPayload.text, {
                                  skipLinkDetection: true,
                                  retryAttachments: turn.retryPayload.attachments,
                                })
                              }}
                              style={{
                                padding: '4px 9px',
                                borderRadius: 7,
                                border: 'none',
                                background: arkmeTheme.accent,
                                color: '#ffffff',
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: sending ? 'not-allowed' : 'pointer',
                                opacity: sending ? 0.6 : 1,
                              }}
                            >
                              {tr('重试')}
                            </button>
                          )}
                          {turn.suggestOpenMainChat && !turn.retryPayload && (
                            <button
                              type="button"
                              onClick={openMainArkoChat}
                              style={{
                                padding: '4px 9px',
                                borderRadius: 7,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: 'pointer',
                              }}
                            >
                              {tr('前往完整对话 ↗')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {turn.status !== 'failed' && (turn.statusNotice || turn.errorMessage) && (
                    <div
                      data-arko-float-status-notice="true"
                      style={{
                        marginTop: turn.content ? 6 : 0,
                        padding: '8px 10px',
                        borderRadius: '10px 10px 10px 4px',
                        background: arkmeTheme.layer2,
                        border: `1px solid ${arkmeTheme.borderSoft}`,
                        fontSize: 11.5,
                        lineHeight: 1.5,
                        color: arkmeTheme.secondary,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div>{turn.statusNotice || turn.errorMessage}</div>
                      {(turn.suggestOpenMainChat || (turn.runUid && turn.runSessionId)) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {turn.runUid && turn.runSessionId && (turn.reconcileState === 'stopped' || !turn.content) && (
                            <button
                              type="button"
                              disabled={sending}
                              onClick={() => { void handleRefreshTurn(turn) }}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 7,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: sending ? 'not-allowed' : 'pointer',
                                opacity: sending ? 0.6 : 1,
                              }}
                            >
                              {tr('立即刷新')}
                            </button>
                          )}
                          {turn.suggestModelSettings && canOpenLocalModelSettings && (
                            <button
                              type="button"
                              onClick={() => { arkmeUi.openDshSettings('arkme-models') }}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 7,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: 'pointer',
                              }}
                            >
                              {tr('去切换模型')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={openMainArkoChat}
                            style={{
                              padding: '3px 8px',
                              borderRadius: 7,
                              border: `1px solid ${arkmeTheme.borderSoft}`,
                              background: arkmeTheme.base,
                              color: arkmeTheme.text,
                              fontSize: 11.5,
                              fontWeight: 500,
                              cursor: 'pointer',
                            }}
                          >
                            {tr('前往完整对话 ↗')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {turn.pendingScreenshot && !turn.screenshotResolved && (
                    <DesktopScreenshotConfirmCard
                      action={turn.pendingScreenshot}
                      currentPageId={String(screenContext.page_id || '')}
                      currentPageTitle={String(screenContext.title || '')}
                      expectedUserId={userId}
                      onCaptureVisibilityChange={setCaptureHiding}
                      onLightboxOpenChange={setLightboxOpen}
                      onResolved={summary => {
                        setLightboxOpen(false)
                        setTurns(prev => prev.map(t => t.id === turn.id ? { ...t, status: 'completed', screenshotResolved: summary } : t))
                      }}
                    />
                  )}
                  {turn.screenshotResolved && (
                    <div style={{ marginTop: 4, fontSize: 11, color: arkmeTheme.secondary }}>✓ {turn.screenshotResolved}</div>
                  )}
                </div>
              ))
            )}
            <div ref={endRef} />
          </div>

          {pendingLinkPreview && (
            <div style={{ margin: '0 10px 6px', padding: '9px 10px', borderRadius: 12, border: '1px solid rgba(79,70,229,0.3)', background: arkmeTheme.layer2 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 999, background: pendingLinkPreview.meta?.owner_type === 'team' || pendingLinkPreview.meta?.context_mounted ? '#059669' : '#4f46e5', color: '#fff' }}>
                  {pendingLinkPreview.meta?.owner_type === 'team' || pendingLinkPreview.meta?.context_mounted ? tr('团队需求规范') : tr('Arko 对话表单')}
                </span>
                <button type="button" onClick={() => { previewSeqRef.current += 1; setPendingLinkPreview(null) }} style={{ border: 'none', background: 'transparent', color: arkmeTheme.caption, cursor: 'pointer' }}>×</button>
              </div>
              {pendingLinkPreview.links.length > 1 && (
                <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {pendingLinkPreview.links.map(l => (
                    <button
                      key={l.code}
                      type="button"
                      onClick={() => {
                        const seq = ++previewSeqRef.current
                        setPendingLinkPreview(prev => prev ? { ...prev, selectedCode: l.code, loadingMeta: true, metaError: undefined } : prev)
                        void loadDesktopPreviewMeta(l.code, seq)
                      }}
                      style={{ padding: '2px 6px', borderRadius: 6, border: l.code === pendingLinkPreview.selectedCode ? '1px solid #4f46e5' : `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 10, fontFamily: 'monospace', cursor: 'pointer' }}
                    >
                      /f/{l.code}
                    </button>
                  ))}
                </div>
              )}
              <div style={{ marginTop: 5, fontSize: 12, color: arkmeTheme.text }}>
                {pendingLinkPreview.loadingMeta
                  ? tr('正在核验表单规范信息…')
                  : pendingLinkPreview.metaError
                    ? <span style={{ color: arkmeTheme.danger }}>{pendingLinkPreview.metaError}</span>
                    : (
                      <>
                        <div style={{ fontWeight: 600 }}>{pendingLinkPreview.meta?.title}</div>
                        {pendingLinkPreview.meta?.goal_brief && <div style={{ fontSize: 11, color: arkmeTheme.secondary, marginTop: 2 }}>{pendingLinkPreview.meta.goal_brief}</div>}
                      </>
                    )}
              </div>
              <div style={{ marginTop: 7, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={pendingLinkPreview.loadingMeta || Boolean(pendingLinkPreview.metaError) || taskPhase === 'loading' || taskPhase === 'exiting'}
                  onClick={() => {
                    const code = pendingLinkPreview.selectedCode
                    setPendingLinkPreview(null)
                    void mountDesktopTaskByCode(code)
                  }}
                  style={{ padding: '5px 10px', borderRadius: 8, border: 'none', background: '#4f46e5', color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                >
                  {taskPhase === 'mounted' ? tr('暂存当前并加载') : tr('加载并开始填写')}
                </button>
                {taskPhase === 'unmounted' && pendingLinkPreview.hasExtraText && (
                  <button
                    type="button"
                    onClick={() => {
                      const raw = pendingLinkPreview.rawDraft
                      setPendingLinkPreview(null)
                      void handleSend(raw, { skipLinkDetection: true })
                    }}
                    style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer' }}
                  >
                    {tr('仅按普通消息发送')}
                  </button>
                )}
              </div>
            </div>
          )}

          {(taskPhase === 'mounted' || taskPhase === 'exiting') && taskState && (() => {
            const prog = countDesktopRequiredProgress(taskState.progress)
            const isIso = taskState.privacy_bar.respondent_mode === 'host_isolated'
            const isTerm = ['COMPLETED', 'PENDING_REVIEW', 'REJECTED', 'ABORTED', 'EXPIRED'].includes(taskState.instance.status)
            const isExiting = taskPhase === 'exiting'
            return (
              <div style={{ flexShrink: 0, borderTop: '1px solid rgba(16,185,129,0.25)', background: 'rgba(16,185,129,0.08)', padding: '7px 10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <button
                    type="button"
                    disabled={isExiting}
                    onClick={() => setTaskExpanded(v => !v)}
                    style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, color: arkmeTheme.text }}
                  >
                    <span style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{taskState.definition.title}</span>
                    {prog.total > 0 && <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 999, background: prog.ready ? '#d1fae5' : arkmeTheme.layer2, color: prog.ready ? '#065f46' : arkmeTheme.secondary }}>{prog.filled}/{prog.total}</span>}
                    <span style={{ fontSize: 10, color: arkmeTheme.caption }}>{taskExpanded ? '▾' : '▸'}</span>
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {!isTerm && taskState.privacy_bar.can_toggle_isolation && (
                      <button type="button" disabled={taskTogglingPrivacy || isExiting} onClick={() => void handleToggleDesktopPrivacy()} style={{ padding: '2px 6px', borderRadius: 6, border: `1px solid ${arkmeTheme.borderSoft}`, background: isIso ? '#fef3c7' : arkmeTheme.base, color: isIso ? '#92400e' : arkmeTheme.secondary, fontSize: 10, cursor: 'pointer' }}>
                        {isIso ? tr('已隔离') : tr('隐私隔离')}
                      </button>
                    )}
                    {!isTerm && prog.ready && !taskState.pending_confirmation && (
                      <button type="button" disabled={taskPreparingConfirm || isExiting} onClick={() => void handlePrepareDesktopConfirm()} style={{ padding: '2px 7px', borderRadius: 6, border: 'none', background: '#059669', color: '#fff', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                        {taskPreparingConfirm ? tr('整理中…') : tr('核对提交')}
                      </button>
                    )}
                    <button type="button" disabled={isExiting} onClick={() => void handleExitDesktopTask()} style={{ padding: '2px 7px', borderRadius: 6, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 10, fontWeight: 600, cursor: isExiting ? 'wait' : 'pointer' }}>
                      {isExiting ? tr('暂存中…') : isTerm ? tr('返回聊天') : tr('退出并保存')}
                    </button>
                  </div>
                </div>
                {taskExpanded && (
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: `1px dashed ${arkmeTheme.borderSoft}`, display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 110, overflowY: 'auto' }}>
                    {taskState.progress.map(item => {
                      const done = item.status === 'DRAFT' || item.status === 'PASSED' || item.status === 'AUTO_PASSED'
                      return (
                        <div key={item.objective_id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: done ? '#059669' : arkmeTheme.secondary }}>
                          <span>{done ? '✓' : '○'} {item.label}{item.required ? ' *' : ''}</span>
                          <span>{done ? tr('已采集') : tr('待补充')}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })()}

          {(() => {
            const isDesktopTaskTerminal = Boolean(
              taskPhase === 'mounted' && (
                taskSubmitResult ||
                (taskState && ['COMPLETED', 'PENDING_REVIEW', 'REJECTED', 'ABORTED', 'EXPIRED'].includes(taskState.instance.status))
              ),
            )
            const composerDisabled = taskPhase === 'loading' || taskPhase === 'exiting' || isDesktopTaskTerminal
            return (
          <form
            data-arko-composer-form="true"
            onSubmit={e => { e.preventDefault(); if (!composerDisabled) void handleSend() }}
            style={{
              flexShrink: 0,
              padding: '8px 12px 10px',
              borderTop: `1px solid ${arkmeTheme.borderSoft}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              background: arkmeTheme.layer1,
            }}
          >
            <input
              ref={imageInputRef}
              type="file"
              accept={ARKO_IMAGE_MIME_TYPES.join(',')}
              multiple
              style={{ display: 'none' }}
              onChange={e => {
                const picked = Array.from(e.target.files ?? [])
                e.target.value = ''
                if (picked.length > 0) addAttachmentFiles(picked)
              }}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept={`.pdf,.txt,.md,.markdown,.csv,.json,.xls,.xlsx,.docx,.pptx,.zip,.mp3,.wav,.m4a,.ogg,.mp4,${ARKO_IMAGE_MIME_TYPES.join(',')}`}
              style={{ display: 'none' }}
              onChange={e => {
                const picked = Array.from(e.target.files ?? [])
                e.target.value = ''
                if (picked.length > 0) addAttachmentFiles(picked)
              }}
            />

            {taskPhase === 'unmounted' && attachments.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 88, overflowY: 'auto' }}>
                {attachments.map(att => (
                  <div
                    key={att.id}
                    style={{
                      position: 'relative',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: att.kind === 'image' ? 3 : '4px 8px',
                      borderRadius: 8,
                      border: `1px solid ${att.state === 'failed' ? arkmeTheme.danger : arkmeTheme.borderSoft}`,
                      background: arkmeTheme.base,
                      fontSize: 11,
                      color: arkmeTheme.text,
                      maxWidth: 210,
                    }}
                  >
                    {att.kind === 'image' && att.previewUrl ? (
                      <img
                        src={att.previewUrl}
                        alt={att.fileName}
                        style={{ width: 42, height: 42, borderRadius: 6, objectFit: 'cover', display: 'block', opacity: att.state === 'preparing' ? 0.55 : 1 }}
                      />
                    ) : (
                      <>
                        <span>📎</span>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 110 }}>{att.fileName}</span>
                        <span style={{ color: arkmeTheme.caption, flexShrink: 0 }}>{formatAttachmentBytes(att.size)}</span>
                      </>
                    )}
                    {att.state === 'preparing' && (
                      <span style={{ fontSize: 10, color: arkmeTheme.caption }}>{tr('上传中…')}</span>
                    )}
                    {att.state === 'failed' && (
                      <span title={att.error} style={{ fontSize: 10, color: arkmeTheme.danger }}>{tr('失败')}</span>
                    )}
                    <button
                      type="button"
                      aria-label={tr('移除附件')}
                      onClick={() => removeAttachment(att.id)}
                      style={{
                        border: 'none',
                        background: arkmeTheme.layer2,
                        color: arkmeTheme.text,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        fontSize: 11,
                        lineHeight: '18px',
                        padding: 0,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {attachmentNotice && (
              <div style={{ fontSize: 11, color: arkmeTheme.secondary, lineHeight: 1.4 }}>
                {attachmentNotice}
              </div>
            )}

            {taskPhase === 'unmounted' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <ArkoThinkingModePill
                  compact
                  mode={thinking.mode}
                  disabled={sending || composerDisabled}
                  onChange={next => { void thinking.selectMode(next) }}
                />
                {thinking.error && (
                  <span role="alert" style={{ fontSize: 11, color: arkmeTheme.danger, lineHeight: 1.35 }}>
                    {thinking.error}
                  </span>
                )}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
              {taskPhase === 'unmounted' && (
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  title={tr('添加图片（也支持直接粘贴截图 Cmd/Ctrl+V）')}
                  aria-label={tr('添加图片')}
                  disabled={sending || composerDisabled}
                  onClick={() => imageInputRef.current?.click()}
                  style={{
                    width: 30,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${arkmeTheme.borderSoft}`,
                    background: arkmeTheme.base,
                    color: arkmeTheme.text,
                    fontSize: 14,
                    cursor: sending || composerDisabled ? 'not-allowed' : 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  🖼️
                </button>
                <button
                  type="button"
                  title={tr('添加文件（PDF/文档/表格/代码/压缩包等）')}
                  aria-label={tr('添加文件')}
                  disabled={sending || composerDisabled}
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    width: 30,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${arkmeTheme.borderSoft}`,
                    background: arkmeTheme.base,
                    color: arkmeTheme.text,
                    fontSize: 14,
                    cursor: sending || composerDisabled ? 'not-allowed' : 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  📎
                </button>
              </div>
              )}
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                disabled={composerDisabled}
                onChange={e => {
                  draftRef.current = e.target.value
                  setDraft(e.target.value)
                }}
                onPaste={handleComposerPaste}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (!composerDisabled) void handleSend()
                  }
                }}
                placeholder={
                  taskPhase === 'loading'
                    ? tr('正在加载表单规范…')
                    : taskPhase === 'exiting'
                      ? tr('正在暂存草稿并恢复普通对话…')
                      : isDesktopTaskTerminal
                        ? tr('该表单已结束，点击上方「返回聊天」或「再填一份」')
                        : taskPhase === 'mounted' && taskState
                          ? tr(`正在填写「${taskState.definition.title}」，直接说明内容…`)
                          : isQuickWindow
                            ? tr('问 Arko，支持粘贴链接或截图')
                            : tr('问 Arko，支持粘贴链接、截图或文件')
                }
                style={{
                  flex: 1,
                  height: ARKO_COMPOSER_MIN_HEIGHT_PX,
                  minHeight: ARKO_COMPOSER_MIN_HEIGHT_PX,
                  maxHeight: ARKO_COMPOSER_MAX_HEIGHT_PX,
                  overflowY: 'hidden',
                  resize: 'none',
                  padding: '7px 10px',
                  borderRadius: 10,
                  border: `1px solid ${arkmeTheme.borderSoft}`,
                  background: arkmeTheme.base,
                  color: arkmeTheme.text,
                  fontSize: 13,
                  lineHeight: 1.45,
                  fontFamily: 'inherit',
                  outline: 'none',
                  boxSizing: 'border-box',
                  opacity: composerDisabled ? 0.65 : 1,
                }}
              />
              {sending || taskSending ? (
                <button
                  type="button"
                  onClick={() => (taskSending ? desktopTaskAbortRef.current : activeRunAbortRef.current)?.abort()}
                  style={{
                    height: 34,
                    padding: '0 13px',
                    borderRadius: 10,
                    border: 'none',
                    background: arkmeTheme.danger,
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {tr('停止')}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={composerDisabled || (taskPhase === 'mounted' ? !draft.trim() : !canSubmit)}
                  style={{
                    height: 34,
                    padding: '0 13px',
                    borderRadius: 10,
                    border: 'none',
                    background: arkmeTheme.accent,
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: composerDisabled || (taskPhase === 'mounted' ? !draft.trim() : !canSubmit) ? 'not-allowed' : 'pointer',
                    opacity: composerDisabled || (taskPhase === 'mounted' ? !draft.trim() : !canSubmit) ? 0.5 : 1,
                    flexShrink: 0,
                  }}
                >
                  {tr('发送')}
                </button>
              )}
            </div>
          </form>
            )
          })()}
        </section>
      )}
    </div>
  )
}

export function ArkmeQuickArkoWindow() {
  useEffect(() => {
    const removeModalInteractions = typeof document !== 'undefined' ? installModalInteractions(document) : undefined
    void arkmeAuthStore.refresh().catch(() => undefined)
    return () => {
      removeModalInteractions?.()
    }
  }, [])
  return <>
    <ArkmeAssetLinkHost />
    <ArkmeFloatingArkoCompanion surface="quick-window" />
  </>
}

