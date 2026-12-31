// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md (跨端对齐必读：桌面端独立小程序新窗口承载与无损缩放)
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：桌面端宽屏自适应双态容器、原位单会话缩放与实测视口体检)
// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序可选通知授权、按需弹窗与规则设置面板)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：未适配 activity:write 只读态与平台能力支持清单)
// PARITY_SPEC: docs/feature-parity/miniapp-auto-audit.md (跨端对齐必读：桌面端播放器实时体验体检面板、视口/深浅色切换与一键让 Arko 修复)
// PARITY_SPEC: docs/feature-parity/device-security-system-miniapp.md (跨端对齐必读：system:account.devices 官方专属权限说明、实时事件转发与表面刷新)
// PARITY_SPEC: docs/feature-parity/im-unified-email.md (跨端对齐必读：官方即我邮箱系统小程序统一独立窗口宿主动作与实时 launch.params 投递)
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  buildDesktopCompanionScreenContext,
  trackDesktopMiniAppOverlayMount,
} from './floating-arko-companion-helpers.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import {
  COMPANION_DOM_PROBE_HOST_TIMEOUT_MS,
  COMPANION_DOM_PROBE_PROTOCOL_VERSION,
  composeMiniAppCompanionContextParts,
  createCompanionActivitySignalBuffer,
  mergeCompanionRecentSignals,
  sanitizeCompanionStatePayload,
  sanitizeSemanticDOMProbeResult,
  type CompanionDeclarativeState,
  type CompanionSemanticDOMProbeSnapshot,
} from '../miniapp-companion-perception.js'
import { ArkmeMiniAppWindowHeader } from './ArkmeMiniAppWindowHeader.js'
import { arkmeTheme } from './arkme-theme.js'
import { withArkmeReadDeadline } from './read-deadline.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from './composer-draft-store.js'
import type { LocationDateFilter } from './day-location-cache.js'
import { tr } from './locale.js'
import { evaluateDesktopMiniAppLaunchCompliance } from '../miniapps/compliance-policy.js'
import { useMiniAppCompliancePolicy } from './miniapp-compliance-store.js'
import { arkmeUi } from './ui-controller.js'
import {
  buildMiniAppWindowKey,
  readLatestOfficialStatsLaunchParams,
  subscribeMiniAppHostEvents,
  type MiniAppWindowCommand,
  type MiniAppWindowResolvedChrome,
} from './miniapp-window.js'
import { isOfficialStatisticsMiniAppId } from './statistics-miniapp-config.js'
import type { ArkmeSourceItem, ArkmeTimelineItem } from '../types.js'
import type { LiveDomAuditSnapshot } from '../miniapps/audit-probe.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import { isMiniAppPullToRefreshEffective } from '../miniapps/types.js'
import {
  buildResponsiveUpgradePrompt,
  readPersistedMiniAppSizeMode,
  resolveInitialDevPreviewOpen,
  resolveMiniAppPlayerGeometry,
  VIEWPORT_PRESET_WIDTH,
  writePersistedMiniAppSizeMode,
  type MiniAppPlayerShellGeometry,
  type MiniAppPlayerSizeMode,
  type PlayerViewportPreset,
} from './miniapp-player-layout.js'
import {
  ArkmeMiniAppAskArkoOverlay,
  ArkmeMiniAppConfirmOverlay,
  ArkmeMiniAppConsentPane,
} from './miniapp-player/ArkmeMiniAppConsentOverlays.js'
import { ArkmeMiniAppEvidenceDrawer } from './miniapp-player/ArkmeMiniAppEvidenceDrawer.js'
import {
  ArkmeMiniAppAuditAndDiagFooter,
  ArkmeMiniAppSettingsPanel,
} from './miniapp-player/ArkmeMiniAppSettingsAndDiag.js'
import {
  ArkmeMiniAppDevPreviewToolbar,
  ArkmeMiniAppInlineHeader,
  ArkmeMiniAppUnadaptedWideBanner,
} from './miniapp-player/ArkmeMiniAppToolbarAndBanners.js'
import {
  SUPPORTED_MAIL_HOST_ACTIONS,
  useMailSystemHostActions,
} from './miniapp-player/mail-system-host-actions.js'
import { useMiniAppBridgeAndInput } from './miniapp-player/miniapp-player-bridge.js'
import {
  MINIAPP_DARK_PAGE_BG,
  MINIAPP_LIGHT_PAGE_BG,
  TRUSTED_TASK_FORM_URL_RE,
  buildInitialSelectedGrants,
  buildLivePlayerAuditSummary,
  buildMiniAppIframeBootUrl,
  createMiniAppVisitId,
  isStrictIsolatedMiniAppSession,
  miniAppPlayerStyles,
  readHostThemeMode,
  shouldMountMiniAppFloatingArko,
  type EvidenceDrawerState,
  type MiniAppDiagEntry,
  type PendingAskArkoState,
  type PendingConfirmState,
  type PlayerRuntimeAuditEvent,
} from './miniapp-player/miniapp-player-helpers.js'
import { useMiniAppGrantsAndRules } from './miniapp-player/use-miniapp-grants-and-rules.js'

const LazyArkmeFloatingArkoCompanion = lazy(async () => {
  const mod = await import('./ArkmeFloatingArkoCompanion.js')
  return { default: mod.ArkmeFloatingArkoCompanion }
})

const LazyArkmeBeansDialog = lazy(async () => {
  const mod = await import('./ArkmeBeansDialog.js')
  return { default: mod.ArkmeBeansDialog }
})

export { SUPPORTED_MAIL_HOST_ACTIONS }

export type { MiniAppPlayerSizeMode, PlayerViewportPreset } from './miniapp-player-layout.js'
export {
  buildInitialSelectedGrants,
  buildLivePlayerAuditSummary,
  getMiniAppGrantScopeLabel,
  isAllOnlyGrantScope,
  isChatRangeGrantScope,
  isStrictIsolatedMiniAppSession,
  isTeamRangeGrantScope,
  shouldMountMiniAppFloatingArko,
  shouldPreferMiniAppInHostTaskForm,
  type MiniAppDiagEntry,
  type PlayerRuntimeAuditEvent,
  type SelectedGrantEntry,
  type SelectedGrantRange,
} from './miniapp-player/miniapp-player-helpers.js'

export interface ArkmeMiniAppPlayerModalProps {
  session: DesktopMiniAppSessionSummary
  accountKey?: string
  shareUrl?: string
  teamLabel?: string | undefined
  teamScene?: string | undefined
  teamAccentColor?: string | undefined
  onClose: () => void
  presentation?: 'modal' | 'window' | 'sidebar'
  windowChrome?: MiniAppWindowResolvedChrome | undefined
  windowFullScreen?: boolean | undefined
  windowCommand?: { seq: number; command: MiniAppWindowCommand } | undefined
  onTitleChange?: (title: string) => void
  onPopOutToWindow?: () => void
  onOpenConversationSource?: (source: ArkmeSourceItem, dismiss: boolean) => void
  conversationReadingDate?: string | undefined
  liveLaunchParams?: { revision: number; initialRevision?: number; params: Record<string, string> } | undefined
  onLocateConversationMessage?: (
    sessionId: string,
    payload: Record<string, unknown>,
    dismiss: boolean,
    signal?: AbortSignal,
  ) => Promise<{ status: string }>
  onSizeModeChange?: (
    geometry: Pick<MiniAppPlayerShellGeometry, 'resolvedMode' | 'fallbackViewportWidth' | 'fallbackViewportHeight'>,
    devPreviewOpen: boolean,
  ) => void
  onVisitStarted?: (info: { sessionId: string; visitId: string; openedAtMs: number }) => void
  onPrefillArko?: (prompt: string) => Promise<boolean> | boolean
}

export function ArkmeMiniAppPlayerModal({
  session,
  accountKey,
  shareUrl,
  teamLabel,
  teamScene,
  teamAccentColor,
  onClose,
  presentation = 'modal',
  windowChrome,
  windowFullScreen,
  windowCommand,
  onTitleChange,
  onPopOutToWindow,
  onOpenConversationSource,
  conversationReadingDate,
  liveLaunchParams,
  onLocateConversationMessage,
  onSizeModeChange,
  onVisitStarted,
  onPrefillArko,
}: ArkmeMiniAppPlayerModalProps) {
  const isWindow = presentation === 'window'
  const isSidebar = presentation === 'sidebar'
  const authSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const sessionAccountKeyRef = useRef<{ sessionId: string; key: string } | null>(null)
  const resolvedAccountKey = useMemo(() => {
    const explicit = accountKey?.trim()
    if (explicit) {
      sessionAccountKeyRef.current = { sessionId: session.sessionId, key: explicit }
      return explicit
    }
    if (sessionAccountKeyRef.current?.sessionId === session.sessionId) {
      return sessionAccountKeyRef.current.key
    }
    const auth = authSnapshot.auth
    const key = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : 'default'
    sessionAccountKeyRef.current = { sessionId: session.sessionId, key }
    return key
  }, [accountKey, authSnapshot, session.sessionId])

  const [activeSession, setActiveSession] = useState<DesktopMiniAppSessionSummary>(session)
  const [title, setTitle] = useState(session.name)
  const [companionStateSnapshot, setCompanionStateSnapshot] = useState<Record<string, string>>({})
  const companionDeclarativeRef = useRef<CompanionDeclarativeState | null>(null)
  const hasCompanionSnapshotRef = useRef(false)
  const iframeDocGenRef = useRef(0)
  const companionProbeSeqRef = useRef(0)
  const resolvedAccountKeyRef = useRef(resolvedAccountKey)
  resolvedAccountKeyRef.current = resolvedAccountKey
  const activitySignalBufferRef = useRef(createCompanionActivitySignalBuffer())
  const pendingCompanionProbesRef = useRef<Map<number, {
    sessionId: string
    docGen: number
    resolve: (snap: CompanionSemanticDOMProbeSnapshot | null) => void
    timer: number
  }>>(new Map())
  const cancelPendingCompanionProbes = useCallback(() => {
    for (const entry of pendingCompanionProbesRef.current.values()) {
      window.clearTimeout(entry.timer)
      entry.resolve(null)
    }
    pendingCompanionProbesRef.current.clear()
  }, [])
  const clearCompanionSessionState = useCallback(() => {
    const hadDecl = companionDeclarativeRef.current !== null || hasCompanionSnapshotRef.current
    companionDeclarativeRef.current = null
    if (hadDecl) {
      hasCompanionSnapshotRef.current = false
      setCompanionStateSnapshot({})
    }
    activitySignalBufferRef.current.clear()
    if (pendingCompanionProbesRef.current.size > 0) {
      cancelPendingCompanionProbes()
    }
  }, [cancelPendingCompanionProbes])
  const applyCompanionDeclarativeState = useCallback((params: unknown) => {
    if (activeSessionRef.current.privacyTier === 'strict_isolated') {
      clearCompanionSessionState()
      return
    }
    const sanitizedDecl = sanitizeCompanionStatePayload(params)
    if (sanitizedDecl) {
      companionDeclarativeRef.current = sanitizedDecl
      hasCompanionSnapshotRef.current = Object.keys(sanitizedDecl.state).length > 0
      setCompanionStateSnapshot(sanitizedDecl.state)
    }
  }, [clearCompanionSessionState])
  const clearCompanionDeclarativeState = useCallback(() => {
    companionDeclarativeRef.current = null
    if (hasCompanionSnapshotRef.current) {
      hasCompanionSnapshotRef.current = false
      setCompanionStateSnapshot({})
    }
  }, [])
  const recordCompanionActivitySignal = useCallback((input: {
    method: 'mp.activity.begin' | 'mp.activity.emit' | 'mp.activity.end'
    params: Record<string, unknown>
    responseData?: Record<string, unknown>
  }) => {
    if (activeSessionRef.current.privacyTier === 'strict_isolated') return
    activitySignalBufferRef.current.append({
      method: input.method,
      params: input.params,
      ...(input.responseData ? { responseData: input.responseData } : {}),
      ok: true,
      queued: true,
      granted: true,
    })
  }, [])
  const handleCompanionProbeResult = useCallback((data: Record<string, unknown>) => {
    if (data.protocolVersion !== COMPANION_DOM_PROBE_PROTOCOL_VERSION) return
    const reqId = typeof data.requestId === 'number' && Number.isFinite(data.requestId) ? data.requestId : -1
    const docGen = typeof data.docGen === 'number' && Number.isFinite(data.docGen) ? data.docGen : -1
    const pending = pendingCompanionProbesRef.current.get(reqId)
    if (!pending) return
    pendingCompanionProbesRef.current.delete(reqId)
    window.clearTimeout(pending.timer)
    if (
      activeSessionRef.current.privacyTier === 'strict_isolated' ||
      data.blocked === true ||
      pending.sessionId !== activeSessionIdRef.current ||
      pending.docGen !== docGen ||
      docGen !== iframeDocGenRef.current
    ) {
      pending.resolve(null)
      return
    }
    pending.resolve(sanitizeSemanticDOMProbeResult(data.snapshot))
  }, [])
  const [backVisible, setBackVisible] = useState(false)
  const backVisibleRef = useRef(false)
  const [pullRefreshing, setPullRefreshing] = useState(false)
  const [nativeModalBusy, setNativeModalBusy] = useState(false)
  const nativeModalBusyRef = useRef(false)
  const [toast, setToast] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)
  const [diagOpen, setDiagOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<'audit' | 'diag'>('audit')
  const [devPreviewOpen, setDevPreviewOpen] = useState<boolean>(() => resolveInitialDevPreviewOpen(session.sourceKind))
  const devPreviewOpenRef = useRef<boolean>(devPreviewOpen)
  devPreviewOpenRef.current = devPreviewOpen
  const [sizeMode, setSizeMode] = useState<MiniAppPlayerSizeMode>(() =>
    readPersistedMiniAppSizeMode(session, resolvedAccountKey),
  )
  const observedSizeModeScopeRef = useRef<string>(`${session.sessionId}:${resolvedAccountKey}`)
  const [runtimeOrientation, setRuntimeOrientation] = useState<'portrait' | 'landscape' | 'auto' | undefined>(undefined)
  const [measuredViewport, setMeasuredViewport] = useState<{ width: number; height: number } | undefined>(undefined)
  const layoutGenRef = useRef(0)
  const layoutInstanceRef = useRef('')
  const measuredViewportRef = useRef<{ width: number; height: number } | undefined>(undefined)
  const hostSizeModeRef = useRef<'compact' | 'wide' | 'maximized'>('compact')
  const [viewportPreset, setViewportPreset] = useState<PlayerViewportPreset>('390')
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>(
    () => readHostThemeMode(session.display?.theme),
  )
  const previewThemeRef = useRef<'light' | 'dark'>(previewTheme)
  previewThemeRef.current = previewTheme
  const manualPreviewThemeRef = useRef<'light' | 'dark' | null>(null)
  const bootThemeSessionIdRef = useRef<string>(session.sessionId)

  // Single unified evidence drawer state + cancellation coordinator.
  const [evidenceDrawer, setEvidenceDrawer] = useState<EvidenceDrawerState>()
  const [evidenceLocationDate, setEvidenceLocationDate] = useState<LocationDateFilter>()
  const evidenceReqSeqRef = useRef(0)
  const evidenceAbortRef = useRef<AbortController | null>(null)

  const pendingLaunchParamsRef = useRef<{ seq: number; launchParams: Record<string, string> } | null>(null)
  const lastAppliedLaunchSeqRef = useRef<number>(0)
  const [highlightOverflow, setHighlightOverflow] = useState(false)
  const [liveAuditSnapshot, setLiveAuditSnapshot] = useState<LiveDomAuditSnapshot>()
  const [whiteScreenConfirmed, setWhiteScreenConfirmed] = useState(false)
  const [runtimeAuditEvents, setRuntimeAuditEvents] = useState<PlayerRuntimeAuditEvent[]>([])
  const auditReqSeqRef = useRef(0)
  const auditTimerRef = useRef<number | undefined>(undefined)
  const whiteScreenTimerRef = useRef<number | undefined>(undefined)
  const whiteScreenPendingRef = useRef(false)
  const whiteScreenDeadlineRef = useRef(0)
  const auditEventSeqRef = useRef(0)
  const [diagEntries, setDiagEntries] = useState<MiniAppDiagEntry[]>([])
  const [copiedNotice, setCopiedNotice] = useState(false)
  const [windowMenuOpen, setWindowMenuOpen] = useState(false)
  const [shellWidthPx, setShellWidthPx] = useState(0)
  const [iframeReadyState, setIframeReadyState] = useState(false)
  const shellRef = useRef<HTMLElement | null>(null)
  const lastHandledCommandSeqRef = useRef(0)
  const lastWindowCmdRef = useRef<{ source: 'keydown' | 'command'; command: MiniAppWindowCommand; at: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [expandedLegacySessionId, setExpandedLegacySessionId] = useState<string | null>(null)
  const [pendingAskArko, setPendingAskArko] = useState<PendingAskArkoState>()
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmState>()
  const pendingConfirmRef = useRef<PendingConfirmState | undefined>(undefined)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [pendingTaskMount, setPendingTaskMount] = useState<{ shareCode: string; nonce: number; fallbackUrl?: string } | undefined>(undefined)
  const floatingArkoEligibleRef = useRef<boolean>(false)
  const taskMountNonceRef = useRef<number>(0)
  const pendingTaskMountReplyRef = useRef<Map<number, { reply: Record<string, unknown>; envelopeId: string; method: string; callSessionId: string; startedAt: number }>>(new Map())

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const conversationReadingDateRef = useRef<string | undefined>(conversationReadingDate)
  conversationReadingDateRef.current = conversationReadingDate
  const lastPushedReadingDateRef = useRef<string | undefined>(undefined)
  const onLocateConversationMessageRef = useRef(onLocateConversationMessage)
  onLocateConversationMessageRef.current = onLocateConversationMessage
  const toastTimerRef = useRef<number | undefined>(undefined)
  const copiedTimerRef = useRef<number | undefined>(undefined)
  const diagSeqRef = useRef(0)
  const activeSessionRef = useRef<DesktopMiniAppSessionSummary>(session)
  const activeSessionIdRef = useRef<string>(session.sessionId)
  const activeVisitIdRef = useRef<string>('')
  const bridgeGenRef = useRef<number>(0)
  const bridgeAbortRef = useRef<AbortController | null>(null)
  const iframeReadyRef = useRef<boolean>(false)
  const lastKnownCollectionSeqRef = useRef<number>(0)
  const observedCollectionSessionIdRef = useRef<string>(session.sessionId)
  const pendingCollectionNoticeRef = useRef<{
    collections: Set<string>
    latestSeq: number
    fullResyncRequired: boolean
  } | null>(null)
  const executeBridgeRef = useRef<((envelope: Record<string, unknown>, method: string, startedAt: number) => Promise<void>) | null>(null)

  activeSessionIdRef.current = activeSession.sessionId
  activeSessionRef.current = activeSession

  const resetWhiteScreenConfirmation = useCallback(() => {
    whiteScreenPendingRef.current = false
    whiteScreenDeadlineRef.current = 0
    if (whiteScreenTimerRef.current !== undefined) {
      window.clearTimeout(whiteScreenTimerRef.current)
      whiteScreenTimerRef.current = undefined
    }
    setWhiteScreenConfirmed(false)
  }, [])

  const closeEvidenceDrawer = useCallback(() => {
    evidenceReqSeqRef.current += 1
    evidenceAbortRef.current?.abort()
    evidenceAbortRef.current = null
    setEvidenceDrawer(undefined)
  }, [])

  const openEvidenceRecordDetail = useCallback((
    recordUid: string,
    opts?: { source?: 'bridge_event' | 'ui_open'; checkDelegatedScope?: boolean },
  ) => {
    const trimmed = recordUid.trim()
    if (!trimmed) return
    const source = opts?.source ?? 'bridge_event'
    const callSessionId = activeSessionIdRef.current
    const reqSeq = evidenceReqSeqRef.current + 1
    evidenceReqSeqRef.current = reqSeq
    evidenceAbortRef.current?.abort()
    const controller = new AbortController()
    evidenceAbortRef.current = controller
    const isCurrent = () =>
      evidenceReqSeqRef.current === reqSeq &&
      activeSessionIdRef.current === callSessionId &&
      !controller.signal.aborted

    setEvidenceDrawer({
      kind: 'record', source, recordUid: trimmed, loading: true, showOriginal: false, retryable: true,
    })

    void (async () => {
      try {
        if (source === 'ui_open' && opts?.checkDelegatedScope) {
          const checkRes = await callArkme<{
            reply?: { result?: { ok?: boolean; data?: { items?: Array<{ record_uid?: string; uid?: string }> } } }
          }>(
            'miniapps.desktop.bridge',
            {
              sessionId: callSessionId,
              envelope: {
                v: 1, type: 'request', id: `evchk_${reqSeq}`, source: 'web', target: 'host',
                method: 'mp.data.record.batchGet', params: { record_uids: [trimmed] },
              },
            },
            controller.signal,
          )
          const checkItems = checkRes?.reply?.result?.ok === true ? checkRes.reply.result.data?.items : undefined
          if (!(Array.isArray(checkItems) && checkItems.some((it) => (it.record_uid || it.uid) === trimmed))) {
            if (isCurrent()) {
              setEvidenceDrawer({
                kind: 'record', source, recordUid: trimmed, loading: false,
                error: tr('该记录不在当前小程序的授权范围内'), showOriginal: false, retryable: false,
              })
            }
            return
          }
        }
        const item = source === 'bridge_event'
          ? await withArkmeReadDeadline(
              (sig) => callArkme<ArkmeTimelineItem>('record.app.detail', { recordUid: trimmed }, sig),
              controller.signal,
            )
          : await callArkme<ArkmeTimelineItem>('record.app.detail', { recordUid: trimmed }, controller.signal)
        if (isCurrent()) {
          setEvidenceDrawer({
            kind: 'record', source, recordUid: trimmed, loading: false, item, showOriginal: false, retryable: true,
          })
        }
      } catch (reason: unknown) {
        if (isCurrent()) {
          setEvidenceDrawer({
            kind: 'record', source, recordUid: trimmed, loading: false,
            error: reason instanceof Error
              ? reason.message
              : (source === 'bridge_event' ? tr('读取快记详情失败，请重试') : tr('无法打开该记录详情')),
            showOriginal: false, retryable: true,
          })
        }
      }
    })()
  }, [])

  const showToast = (message: string) => {
    setToast(message)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => { setToast('') }, 2400)
  }

  const pushDiag = (entry: Omit<MiniAppDiagEntry, 'id' | 'at'>) => {
    diagSeqRef.current += 1
    const next: MiniAppDiagEntry = { ...entry, id: diagSeqRef.current, at: Date.now() }
    setDiagEntries((prev) => [next, ...prev].slice(0, 40))
    if (!next.ok) setDiagOpen(true)
  }

  const postReplyToIframe = (reply: Record<string, unknown>, targetSessionId = activeSessionIdRef.current) => {
    // Prevent stale replies from a prior session from ever posting into the newly mounted session's iframe.
    if (targetSessionId !== activeSessionIdRef.current) return
    iframeRef.current?.contentWindow?.postMessage(
      { __arkme_miniapp_bridge_res__: true, sessionId: targetSessionId, reply },
      '*',
    )
  }

  const grantsAndRules = useMiniAppGrantsAndRules({
    initialSession: session,
    activeSession,
    activeSessionIdRef,
    resolvedAccountKey,
    settingsOpen,
    setActiveSession,
    postReplyToIframe,
    onRefreshCapabilities: () => {
      void executeBridgeRef.current?.({ v: 1, type: 'ready', source: 'web', target: 'host' }, '__bridge.capabilities.refresh', Date.now())
    },
  })

  useEffect(() => trackDesktopMiniAppOverlayMount(), [])
  useEffect(() => () => {
    evidenceReqSeqRef.current += 1
    evidenceAbortRef.current?.abort()
    evidenceAbortRef.current = null
    cancelPendingCompanionProbes()
  }, [cancelPendingCompanionProbes])

  useEffect(() => {
    if (activeSession.privacyTier === 'strict_isolated') {
      clearCompanionSessionState()
    }
  }, [activeSession.privacyTier, clearCompanionSessionState])

  useEffect(() => {
    if (reloadSeq > 0) {
      iframeDocGenRef.current += 1
      companionDeclarativeRef.current = null
      if (hasCompanionSnapshotRef.current) {
        hasCompanionSnapshotRef.current = false
        setCompanionStateSnapshot({})
      }
      cancelPendingCompanionProbes()
    }
  }, [reloadSeq, cancelPendingCompanionProbes])

  useEffect(() => {
    clearCompanionSessionState()
  }, [resolvedAccountKey, clearCompanionSessionState])

  useEffect(() => {
    const switchedSession = observedCollectionSessionIdRef.current !== session.sessionId
    activeSessionIdRef.current = session.sessionId
    setActiveSession(session)
    setTitle(session.name)
    backVisibleRef.current = false
    setBackVisible(false)
    if (switchedSession) {
      iframeDocGenRef.current += 1
      clearCompanionSessionState()
      setDiagEntries([])
      setLiveAuditSnapshot(undefined)
      resetWhiteScreenConfirmation()
      setRuntimeAuditEvents([])
      setHighlightOverflow(false)
      manualPreviewThemeRef.current = null
      const nextSessionTheme = readHostThemeMode(session.display?.theme)
      previewThemeRef.current = nextSessionTheme
      setPreviewTheme(nextSessionTheme)
      closeEvidenceDrawer()
      setEvidenceLocationDate(undefined)
      setDevPreviewOpen(resolveInitialDevPreviewOpen(session.sourceKind))
      setRuntimeOrientation(undefined)
      setMeasuredViewport(undefined)
      measuredViewportRef.current = undefined
      layoutGenRef.current = 0
      layoutInstanceRef.current = ''
      setPendingConfirm(undefined)
      pendingConfirmRef.current = undefined
      setConfirmBusy(false)
      floatingArkoEligibleRef.current = false
      setPendingTaskMount(undefined)
      pendingTaskMountReplyRef.current.clear()
      setSettingsOpen(false)
      setPendingAskArko(undefined)
      setWindowMenuOpen(false)
      grantsAndRules.resetForSessionSwitch()
      iframeReadyRef.current = false
      setIframeReadyState(false)
      pendingLaunchParamsRef.current = null
      lastAppliedLaunchSeqRef.current = 0
      pendingCollectionNoticeRef.current = null
      lastKnownCollectionSeqRef.current = 0
      observedCollectionSessionIdRef.current = session.sessionId
    }
    grantsAndRules.setSelectedGrants(buildInitialSelectedGrants(session))
  }, [session, closeEvidenceDrawer, resetWhiteScreenConfirmation, grantsAndRules.resetForSessionSwitch, grantsAndRules.setSelectedGrants])

  useEffect(() => {
    const nextSizeModeScope = `${session.sessionId}:${resolvedAccountKey}`
    if (observedSizeModeScopeRef.current === nextSizeModeScope) return
    observedSizeModeScopeRef.current = nextSizeModeScope
    setSizeMode(readPersistedMiniAppSizeMode(session, resolvedAccountKey))
  }, [session, resolvedAccountKey])

  const onVisitStartedRef = useRef(onVisitStarted)
  onVisitStartedRef.current = onVisitStarted
  useEffect(() => {
    const sid = session.sessionId
    const visitId = createMiniAppVisitId(sid)
    activeVisitIdRef.current = visitId
    const mountedAt = Date.now()
    onVisitStartedRef.current?.({ sessionId: sid, visitId, openedAtMs: mountedAt })
    const openPromise = Promise.resolve(callArkme('miniapps.desktop.visit-open', { sessionId: sid, visitId })).catch(() => undefined)
    return () => {
      if (activeVisitIdRef.current === visitId) activeVisitIdRef.current = ''
      const durationMs = Math.max(0, Date.now() - mountedAt)
      void openPromise.finally(() => {
        void Promise.resolve(callArkme('miniapps.desktop.close', { sessionId: sid, visitId, durationMs })).catch(() => undefined)
      })
    }
  }, [session.sessionId])

  useEffect(() => {
    bridgeGenRef.current += 1
    bridgeAbortRef.current?.abort()
    const controller = new AbortController()
    bridgeAbortRef.current = controller
    iframeReadyRef.current = false
    setIframeReadyState(false)
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    setConfirmBusy(false)
    return () => {
      bridgeGenRef.current += 1
      controller.abort()
      if (bridgeAbortRef.current === controller) bridgeAbortRef.current = null
      iframeReadyRef.current = false
    }
  }, [activeSession.sessionId, reloadSeq])

  useEffect(() => {
    backVisibleRef.current = false
    setBackVisible(false)
    setPullRefreshing(false)
    setNativeModalBusy(false)
    nativeModalBusyRef.current = false
  }, [activeSession.sessionId, reloadSeq])

  useEffect(() => {
    if (!pullRefreshing) return
    const timer = window.setTimeout(() => setPullRefreshing(false), 30_000)
    return () => window.clearTimeout(timer)
  }, [pullRefreshing])

  const triggerLiveAudit = useCallback((opts?: { themeMode?: 'light' | 'dark'; highlight?: boolean; backVisible?: boolean }) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    auditReqSeqRef.current += 1
    win.postMessage({
      __arkme_miniapp_audit_cmd__: 'run',
      sessionId: activeSessionIdRef.current,
      requestId: auditReqSeqRef.current,
      appName: title,
      themeMode: opts?.themeMode ?? previewTheme,
      highlightOverflow: opts?.highlight ?? highlightOverflow,
      backButtonVisible: opts?.backVisible ?? backVisibleRef.current,
    }, '*')
  }, [highlightOverflow, previewTheme, title])

  const scheduleLiveAudit = useCallback((delayMs: number, opts?: { themeMode?: 'light' | 'dark'; highlight?: boolean; backVisible?: boolean }) => {
    if (auditTimerRef.current !== undefined) { window.clearTimeout(auditTimerRef.current); auditTimerRef.current = undefined }
    auditTimerRef.current = window.setTimeout(() => { auditTimerRef.current = undefined; triggerLiveAudit(opts) }, delayMs)
  }, [triggerLiveAudit])

  const applyPreviewTheme = useCallback((nextMode: 'light' | 'dark') => {
    manualPreviewThemeRef.current = nextMode
    previewThemeRef.current = nextMode
    setPreviewTheme(nextMode)
    setLiveAuditSnapshot(undefined)
    resetWhiteScreenConfirmation()
    auditReqSeqRef.current += 1
    const win = iframeRef.current?.contentWindow
    if (win) {
      win.postMessage({ __arkme_miniapp_audit_cmd__: 'set_theme', sessionId: activeSessionIdRef.current, themeMode: nextMode }, '*')
      scheduleLiveAudit(140, { themeMode: nextMode })
    }
  }, [resetWhiteScreenConfirmation, scheduleLiveAudit])

  useEffect(() => {
    manualPreviewThemeRef.current = null
    const syncHostTheme = () => {
      if (manualPreviewThemeRef.current !== null) return
      const resolved = readHostThemeMode(activeSession.display?.theme)
      if (resolved === previewThemeRef.current) return
      previewThemeRef.current = resolved
      setPreviewTheme(resolved)
      iframeRef.current?.contentWindow?.postMessage(
        { __arkme_miniapp_audit_cmd__: 'set_theme', sessionId: activeSessionIdRef.current, themeMode: resolved },
        '*',
      )
    }
    syncHostTheme()
    if (typeof document === 'undefined' || !document.body || typeof MutationObserver !== 'function') return
    const observer = new MutationObserver(() => { syncHostTheme() })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    return () => { observer.disconnect() }
  }, [activeSession.sessionId, activeSession.display?.theme])

  useEffect(() => {
    if (!devPreviewOpen && manualPreviewThemeRef.current !== null) {
      manualPreviewThemeRef.current = null
      const resolved = readHostThemeMode(activeSession.display?.theme)
      if (resolved !== previewThemeRef.current) {
        previewThemeRef.current = resolved
        setPreviewTheme(resolved)
        iframeRef.current?.contentWindow?.postMessage(
          { __arkme_miniapp_audit_cmd__: 'set_theme', sessionId: activeSessionIdRef.current, themeMode: resolved },
          '*',
        )
      }
    }
  }, [devPreviewOpen, activeSession.display?.theme])

  const officialStatsWindowKey = useMemo(
    () => (isOfficialStatisticsMiniAppId(activeSession.extensionId)
      ? buildMiniAppWindowKey(resolvedAccountKey, { sourceKind: activeSession.sourceKind, extensionId: activeSession.extensionId })
      : null),
    [activeSession.extensionId, activeSession.sourceKind, resolvedAccountKey],
  )

  const mailSystemWindowKey = useMemo(
    () => (
      activeSession.sourceKind === 'cloud' &&
      activeSession.trustTier === 'system' &&
      activeSession.systemSlug === 'mail' &&
      activeSession.conversationKind === undefined
        ? buildMiniAppWindowKey(resolvedAccountKey, { sourceKind: 'cloud', systemSlug: 'mail' })
        : null
    ),
    [activeSession.conversationKind, activeSession.sourceKind, activeSession.systemSlug, activeSession.trustTier, resolvedAccountKey],
  )

  const singletonLaunchWindowKey = officialStatsWindowKey ?? mailSystemWindowKey

  const deliverLiveLaunchParams = useCallback((nextParams: Record<string, string>, seq: number, trackEpochSeq = true) => {
    if (trackEpochSeq) {
      if (seq > 0 && seq <= lastAppliedLaunchSeqRef.current) return
      if (seq > 0) lastAppliedLaunchSeqRef.current = seq
    }
    const sid = activeSessionIdRef.current
    setActiveSession((prev) => (prev.sessionId === sid ? { ...prev, launchParams: { ...nextParams } } : prev))
    void Promise.resolve(callArkme('miniapps.desktop.update-launch-params', { sessionId: sid, launchParams: nextParams })).catch(() => undefined)
    if (iframeReadyRef.current && iframeRef.current?.contentWindow) {
      pendingLaunchParamsRef.current = null
      iframeRef.current.contentWindow.postMessage({ __arkme_miniapp_launch_params__: true, sessionId: sid, launchParams: nextParams }, '*')
    } else {
      pendingLaunchParamsRef.current = { seq, launchParams: { ...nextParams } }
    }
  }, [])

  const deliverSingletonLaunchParams = useCallback((nextParams: Record<string, string>, seq: number) => {
    if (!singletonLaunchWindowKey) return
    deliverLiveLaunchParams(nextParams, seq, true)
  }, [deliverLiveLaunchParams, singletonLaunchWindowKey])

  const lastDeliveredExternalRevRef = useRef<number>(
    liveLaunchParams?.initialRevision ?? liveLaunchParams?.revision ?? 0,
  )
  useEffect(() => {
    if (!liveLaunchParams) return
    if (liveLaunchParams.revision <= lastDeliveredExternalRevRef.current) return
    lastDeliveredExternalRevRef.current = liveLaunchParams.revision
    deliverLiveLaunchParams(liveLaunchParams.params, liveLaunchParams.revision, false)
  }, [liveLaunchParams, deliverLiveLaunchParams])

  useEffect(() => {
    if (!singletonLaunchWindowKey) return
    const latest = readLatestOfficialStatsLaunchParams(singletonLaunchWindowKey, activeSession.createdAt)
    if (!latest || latest.accountKey !== resolvedAccountKey) return
    if (officialStatsWindowKey && latest.extensionId === activeSession.extensionId) {
      deliverSingletonLaunchParams(latest.launchParams, latest.seq)
      return
    }
    if (mailSystemWindowKey && (latest.systemSlug === 'mail' || latest.windowKey === mailSystemWindowKey)) {
      deliverSingletonLaunchParams(latest.launchParams, latest.seq)
    }
  }, [activeSession.createdAt, activeSession.extensionId, deliverSingletonLaunchParams, mailSystemWindowKey, officialStatsWindowKey, resolvedAccountKey, singletonLaunchWindowKey])

  useEffect(() => {
    if (!singletonLaunchWindowKey) return
    return subscribeMiniAppHostEvents((ev) => {
      if (ev.type !== 'launch-params') return
      if (ev.accountKey !== resolvedAccountKey) return
      if (officialStatsWindowKey) {
        if (ev.extensionId !== activeSession.extensionId) return
        if (ev.windowKey && ev.windowKey !== officialStatsWindowKey) return
        deliverSingletonLaunchParams(ev.launchParams, ev.seq ?? Date.now() * 1000)
        return
      }
      if (mailSystemWindowKey) {
        if (ev.systemSlug !== 'mail' && ev.windowKey !== mailSystemWindowKey) return
        if (ev.windowKey && ev.windowKey !== mailSystemWindowKey) return
        deliverSingletonLaunchParams(ev.launchParams, ev.seq ?? Date.now() * 1000)
      }
    })
  }, [activeSession.extensionId, deliverSingletonLaunchParams, mailSystemWindowKey, officialStatsWindowKey, resolvedAccountKey, singletonLaunchWindowKey])

  const geometry = useMemo(
    () => resolveMiniAppPlayerGeometry({
      display: activeSession.display,
      sizeMode,
      devPreviewOpen,
      viewportPreset,
      ...(runtimeOrientation ? { runtimeOrientation } : {}),
    }),
    [activeSession.display, sizeMode, devPreviewOpen, viewportPreset, runtimeOrientation],
  )

  const invalidateAuditOnLayoutChange = useCallback(() => {
    setMeasuredViewport(undefined)
    measuredViewportRef.current = undefined
    setLiveAuditSnapshot(undefined)
    resetWhiteScreenConfirmation()
    auditReqSeqRef.current += 1
  }, [resetWhiteScreenConfirmation])

  const applySizeMode = useCallback((nextMode: MiniAppPlayerSizeMode, persist = false) => {
    setSizeMode(nextMode)
    if (persist && (nextMode === 'compact' || nextMode === 'wide' || nextMode === 'maximized')) {
      writePersistedMiniAppSizeMode(activeSession, nextMode, resolvedAccountKey)
    }
    invalidateAuditOnLayoutChange()
  }, [activeSession, invalidateAuditOnLayoutChange, resolvedAccountKey])

  useEffect(() => {
    layoutGenRef.current = 0
    layoutInstanceRef.current = ''
    setMeasuredViewport(undefined)
    measuredViewportRef.current = undefined
  }, [reloadSeq])

  const lastWindowLayoutKeyRef = useRef<string | undefined>(undefined)
  useEffect(() => { onTitleChange?.(title) }, [title, onTitleChange])

  useEffect(() => {
    if (!isWindow || !onSizeModeChange) return
    const layoutKey = `${activeSession.sessionId}:${geometry.resolvedMode}:${geometry.fallbackViewportWidth}x${geometry.fallbackViewportHeight}:${devPreviewOpen ? 'dev' : 'clean'}`
    if (lastWindowLayoutKeyRef.current === undefined) { lastWindowLayoutKeyRef.current = layoutKey; return }
    if (lastWindowLayoutKeyRef.current === layoutKey) return
    const switchedSession = !lastWindowLayoutKeyRef.current.startsWith(`${activeSession.sessionId}:`)
    lastWindowLayoutKeyRef.current = layoutKey
    if (switchedSession) return
    onSizeModeChange(geometry, devPreviewOpen)
  }, [isWindow, onSizeModeChange, activeSession.sessionId, geometry, devPreviewOpen])

  useEffect(() => {
    hostSizeModeRef.current = geometry.hostSizeMode
    iframeRef.current?.contentWindow?.postMessage(
      { __arkme_miniapp_host_meta__: true, sessionId: activeSessionIdRef.current, sizeMode: geometry.hostSizeMode },
      '*',
    )
  }, [geometry.hostSizeMode, activeSession.sessionId, reloadSeq])

  useEffect(() => {
    if (!activeSession.grantsConfirmed && activeSession.permissions.length > 0) return
    if (!devPreviewOpen) return
    scheduleLiveAudit(260)
    return () => {
      if (auditTimerRef.current !== undefined) { window.clearTimeout(auditTimerRef.current); auditTimerRef.current = undefined }
      if (whiteScreenTimerRef.current !== undefined) { window.clearTimeout(whiteScreenTimerRef.current); whiteScreenTimerRef.current = undefined }
    }
  }, [viewportPreset, sizeMode, devPreviewOpen, highlightOverflow, activeSession.sessionId, activeSession.grantsConfirmed, activeSession.permissions.length, reloadSeq, scheduleLiveAudit])

  useEffect(() => {
    if (!isWindow || typeof window === 'undefined') return
    const updateWidth = () => {
      const rectWidth = shellRef.current?.getBoundingClientRect?.().width ?? 0
      const measured = rectWidth > 0 ? Math.round(rectWidth) : (typeof window.innerWidth === 'number' && window.innerWidth > 0 ? Math.round(window.innerWidth) : 0)
      setShellWidthPx((prev) => (prev === measured ? prev : measured))
    }
    updateWidth()
    window.addEventListener('resize', updateWidth)
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver === 'function' && shellRef.current) {
      ro = new ResizeObserver(updateWidth)
      ro.observe(shellRef.current)
    }
    return () => { window.removeEventListener('resize', updateWidth); ro?.disconnect() }
  }, [isWindow])

  useEffect(() => { if (pendingConfirm !== undefined) setWindowMenuOpen(false) }, [pendingConfirm])
  useEffect(() => {
    postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'ui.hostModalBusy', payload: { busy: pendingConfirm !== undefined || settingsOpen } })
  }, [pendingConfirm, settingsOpen, activeSession.sessionId, reloadSeq])

  const handleReloadMiniApp = () => {
    if (nativeModalBusy || pendingConfirm) return
    iframeReadyRef.current = false
    setIframeReadyState(false)
    setPendingConfirm(undefined)
    pendingConfirmRef.current = undefined
    setConfirmBusy(false)
    setReloadSeq((n) => n + 1)
  }

  const mailHostActions = useMailSystemHostActions({
    activeSession,
    activeSessionRef,
    activeSessionIdRef,
    resolvedAccountKey,
    resolvedAccountKeyRef,
    isWindow,
    showToast,
    onClose,
  })
  const onMailHostActionRef = useRef(mailHostActions.handleMailHostAction)
  onMailHostActionRef.current = mailHostActions.handleMailHostAction

  const bridge = useMiniAppBridgeAndInput({
    activeSession,
    activeSessionRef,
    activeSessionIdRef,
    activeVisitIdRef,
    bridgeGenRef,
    bridgeAbortRef,
    iframeRef,
    iframeReadyRef,
    iframeReadyState,
    setIframeReadyState,
    reloadSeq,
    setActiveSession,
    setSelectedGrants: grantsAndRules.setSelectedGrants,
    setTitle,
    setCompanionStateSnapshot,
    clearCompanionSessionState,
    applyCompanionDeclarativeState,
    clearCompanionDeclarativeState,
    recordCompanionActivitySignal,
    handleCompanionProbeResult,
    setRuntimeOrientation,
    setPullRefreshing,
    backVisibleRef,
    setBackVisible,
    nativeModalBusy,
    nativeModalBusyRef,
    setNativeModalBusy,
    devPreviewOpen,
    devPreviewOpenRef,
    setDevPreviewOpen,
    settingsOpen,
    setSettingsOpen,
    diagOpen,
    setDiagOpen,
    setDrawerTab,
    windowMenuOpen,
    setWindowMenuOpen,
    pendingConfirm,
    pendingConfirmRef,
    setPendingConfirm,
    confirmBusy,
    setConfirmBusy,
    pendingAskArko,
    setPendingAskArko,
    evidenceDrawer,
    setEvidenceDrawer,
    evidenceLocationDate,
    setEvidenceLocationDate,
    evidenceReqSeqRef,
    evidenceAbortRef,
    pendingTaskMountReplyRef,
    floatingArkoEligibleRef,
    taskMountNonceRef,
    setPendingTaskMount,
    pendingLaunchParamsRef,
    lastKnownCollectionSeqRef,
    observedCollectionSessionIdRef,
    pendingCollectionNoticeRef,
    layoutGenRef,
    layoutInstanceRef,
    measuredViewportRef,
    setMeasuredViewport,
    hostSizeModeRef,
    auditReqSeqRef,
    auditTimerRef,
    whiteScreenTimerRef,
    whiteScreenPendingRef,
    whiteScreenDeadlineRef,
    auditEventSeqRef,
    setLiveAuditSnapshot,
    setWhiteScreenConfirmed,
    setRuntimeAuditEvents,
    toastTimerRef,
    copiedTimerRef,
    lastWindowCmdRef,
    conversationReadingDate,
    conversationReadingDateRef,
    lastPushedReadingDateRef,
    onLocateConversationMessageRef,
    onMailHostActionRef,
    accountKey,
    resolvedAccountKey,
    shareUrl,
    isWindow,
    isSidebar,
    geometry,
    pushDiag,
    postReplyToIframe,
    showToast,
    resetWhiteScreenConfirmation,
    triggerLiveAudit,
    scheduleLiveAudit,
    applySizeMode,
    handleReloadMiniApp,
    closeEvidenceDrawer,
    openEvidenceRecordDetail,
    onOpenConversationSource,
    onPrefillArko,
    onClose,
  })
  executeBridgeRef.current = bridge.executeHostBridge

  useEffect(() => {
    if (!isWindow || !windowCommand) return
    if (windowCommand.seq <= lastHandledCommandSeqRef.current) return
    lastHandledCommandSeqRef.current = windowCommand.seq
    if (!activeSession.grantsConfirmed && activeSession.permissions.length > 0) return
    const now = Date.now()
    const prev = lastWindowCmdRef.current
    if (prev && prev.command === windowCommand.command && prev.source !== 'command' && now - prev.at < 80) return
    lastWindowCmdRef.current = { source: 'command', command: windowCommand.command, at: now }
    if (windowCommand.command === 'reload') {
      if (settingsOpen || nativeModalBusy || pendingConfirmRef.current) return
      handleReloadMiniApp(); setWindowMenuOpen(false)
    } else if (windowCommand.command === 'toggle-settings') {
      if (nativeModalBusy) return
      setWindowMenuOpen(false); setSettingsOpen((open) => !open)
    } else if (windowCommand.command === 'toggle-size-mode') {
      if (settingsOpen || nativeModalBusy || pendingConfirmRef.current) return
      setWindowMenuOpen(false)
      if (!geometry.isDeclaredResponsive && !devPreviewOpen && !geometry.isTryingWideOnCompact) applySizeMode('wide')
      else applySizeMode(geometry.hostSizeMode === 'compact' ? 'wide' : 'compact', true)
    } else if (windowCommand.command === 'toggle-dev-preview') {
      if (nativeModalBusy) return
      setWindowMenuOpen(false)
      const next = !devPreviewOpen
      setDevPreviewOpen(next)
      if (next) scheduleLiveAudit(180)
    }
  }, [activeSession.grantsConfirmed, activeSession.permissions.length, applySizeMode, devPreviewOpen, geometry.hostSizeMode, geometry.isDeclaredResponsive, geometry.isTryingWideOnCompact, isWindow, nativeModalBusy, scheduleLiveAudit, settingsOpen, windowCommand])

  const needsConsent = !activeSession.grantsConfirmed && (activeSession.permissions.length > 0 || activeSession.openPlanMode === 'one_time_social')
  const expandedLegacyConsent = expandedLegacySessionId === activeSession.sessionId
  const useOneTimeSocialUI = needsConsent && !expandedLegacyConsent && activeSession.openPlanMode === 'one_time_social'
  const useSingleCardConsentUI = needsConsent && !expandedLegacyConsent && activeSession.openPlanMode === 'single_card'
  const failCount = diagEntries.filter((e) => !e.ok).length
  const showAuditFooter = devPreviewOpen || runtimeAuditEvents.some((ev) => ev.kind !== 'local_storage_write')
  const effectiveAuditViewport = useMemo(
    () => measuredViewport ?? { width: geometry.fallbackViewportWidth, height: geometry.fallbackViewportHeight },
    [measuredViewport, geometry.fallbackViewportWidth, geometry.fallbackViewportHeight],
  )
  const liveAuditSummary = useMemo(
    () => buildLivePlayerAuditSummary({
      session: activeSession,
      ...(liveAuditSnapshot ? { snapshot: liveAuditSnapshot } : {}),
      whiteScreenConfirmed,
      runtimeEvents: runtimeAuditEvents,
      diagEntries,
      viewportPreset,
      actualViewport: effectiveAuditViewport,
      themeMode: previewTheme,
    }),
    [activeSession, liveAuditSnapshot, whiteScreenConfirmed, runtimeAuditEvents, diagEntries, viewportPreset, effectiveAuditViewport, previewTheme],
  )
  const iframeBootTheme = useMemo<'light' | 'dark'>(() => {
    const switched = bootThemeSessionIdRef.current !== activeSession.sessionId
    bootThemeSessionIdRef.current = activeSession.sessionId
    if (switched) return readHostThemeMode(activeSession.display?.theme)
    return manualPreviewThemeRef.current ?? readHostThemeMode(activeSession.display?.theme)
  }, [activeSession.sessionId, activeSession.previewUrl, activeSession.display?.theme, reloadSeq])
  const iframeSrc = useMemo(
    () => buildMiniAppIframeBootUrl(activeSession.previewUrl, iframeBootTheme, reloadSeq),
    [activeSession.previewUrl, iframeBootTheme, reloadSeq],
  )

  const prefillArkoAndClose = (prompt: string, fallbackToast: string) => {
    if (onPrefillArko) {
      void Promise.resolve(onPrefillArko(prompt)).then((handled) => {
        if (handled) { onClose(); return }
        void navigator.clipboard?.writeText(prompt)
        showToast(fallbackToast)
      }).catch(() => {
        void navigator.clipboard?.writeText(prompt)
        showToast(fallbackToast)
      })
      return
    }
    const auth = arkmeAuthStore.getSnapshot().auth
    const draftKey = arkmeArkoComposerDraftKey(auth?.status === 'authenticated' ? auth.userId : undefined)
    if (draftKey !== undefined) arkmeComposerDraftStore.setRichText(draftKey, prompt, [])
    try { arkmeUi.showArkoWithPrefill(prompt); onClose() } catch {
      void navigator.clipboard?.writeText(prompt)
      showToast(fallbackToast)
    }
  }

  const scopeBadgeLabel = geometry.isDeclaredResponsive ? tr('宽屏小程序') : geometry.resolvedMode === 'landscape-compact' ? tr('横屏小程序') : tr('小程序')
  const pullToRefreshAvailable = isMiniAppPullToRefreshEffective(activeSession.display)

  const handlePullRefreshAction = () => {
    if (nativeModalBusy || pullRefreshing || !iframeReadyRef.current) return
    setPullRefreshing(true)
    postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'ui.pullRefresh', payload: {} })
  }

  const handleCopyShareUrl = () => {
    if (!shareUrl) return
    if (!navigator.clipboard?.writeText) { showToast(tr('复制链接失败，请手动复制')); return }
    void navigator.clipboard.writeText(shareUrl).then(() => {
      setCopiedNotice(true)
      showToast(tr('已复制分享链接'))
      if (copiedTimerRef.current !== undefined) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = window.setTimeout(() => setCopiedNotice(false), 1800)
    }).catch(() => { showToast(tr('复制链接失败，请手动复制')) })
  }

  const handleRetryEvidenceRecord = (recordUid: string) => {
    if (evidenceDrawer?.kind === 'record' && evidenceDrawer.source === 'ui_open') {
      const currentGrants = activeSessionRef.current.grantedPermissions
      const recordGrant = currentGrants.find((g) => g.scope === 'record:read')
      const hasDayReviewRead = currentGrants.some((g) => g.scope === 'day_review:read' && g.range === 'all')
      const hasEventOrEntityAll = currentGrants.some((g) => (g.scope === 'event:read' || g.scope === 'entity:read') && g.range === 'all')
      if (!recordGrant && !hasDayReviewRead && !hasEventOrEntityAll) {
        setEvidenceDrawer({
          kind: 'record', source: 'ui_open', recordUid, loading: false,
          error: tr('当前小程序未获授权查看记录详情'), showOriginal: false, retryable: false,
        })
        return
      }
      openEvidenceRecordDetail(recordUid, {
        source: 'ui_open',
        checkDelegatedScope: !hasDayReviewRead && !hasEventOrEntityAll && recordGrant?.range !== 'all',
      })
      return
    }
    openEvidenceRecordDetail(recordUid, { source: 'bridge_event' })
  }

  const complianceState = useMiniAppCompliancePolicy()
  const complianceBlockedNotice = useMemo(() => {
    if (activeSession.sourceKind !== 'cloud') return null
    const decision = evaluateDesktopMiniAppLaunchCompliance({
      policy: complianceState.policy,
      extensionId: activeSession.extensionId,
      trustTier: activeSession.trustTier,
      declaredMiniAppKind: activeSession.miniAppKind,
      hasRoomCapability: activeSession.hasRoomCapability || activeSession.permissions.some((p) => p.scope.startsWith('room:')),
      isTeamCapableApp: activeSession.permissions.some(
        (p) =>
          p.scope.startsWith('team_agent:') ||
          p.scope.startsWith('team_intake:') ||
          p.scope.startsWith('storage:team') ||
          p.scope.startsWith('hardware:'),
      ),
      visibility: activeSession.visibility,
    })
    return decision.kind === 'blocked' ? decision.notice : null
  }, [activeSession, complianceState.policy])

  const hasSublayerOpen = Boolean(evidenceDrawer || evidenceLocationDate || pendingAskArko || pendingConfirm || settingsOpen || diagOpen)
  const strictIsolated = activeSession.privacyTier === 'strict_isolated'
  const playerSurfaceBg = previewTheme === 'dark' ? MINIAPP_DARK_PAGE_BG : MINIAPP_LIGHT_PAGE_BG

  const shellSection = (
    <section
      ref={shellRef}
      style={isWindow ? {
        ...miniAppPlayerStyles.shell, width: '100vw', height: '100vh', borderRadius: 0, border: 0, boxShadow: 'none',
      } : isSidebar ? {
        ...miniAppPlayerStyles.shell, width: '100%', height: '100%', borderRadius: 0, border: 0, boxShadow: 'none',
      } : {
        ...miniAppPlayerStyles.shell,
        width: geometry.widthCss,
        height: geometry.heightCss,
        borderRadius: geometry.borderRadiusPx,
        transition: 'width 160ms ease, height 160ms ease, border-radius 160ms ease',
      }}
      role={isWindow ? 'application' : isSidebar ? 'region' : 'dialog'}
      {...(isWindow || isSidebar ? {} : { 'aria-modal': 'true' as const })}
      aria-label={tr('小程序桌面体验')}
      data-miniapp-player="desktop"
      data-miniapp-presentation={isWindow ? 'window' : isSidebar ? 'sidebar' : 'modal'}
      data-arkme-miniapp-sublayer={hasSublayerOpen ? 'true' : undefined}
      data-miniapp-viewport-preset={viewportPreset}
      data-miniapp-size-mode={geometry.resolvedMode}
      data-miniapp-layout-declared={geometry.isDeclaredResponsive ? 'responsive' : 'compact'}
      data-miniapp-dev-preview={devPreviewOpen ? 'open' : 'closed'}
      data-miniapp-theme-mode={previewTheme}
    >
      {isWindow ? (
        <ArkmeMiniAppWindowHeader
          chrome={windowChrome}
          isFullScreen={windowFullScreen}
          containerWidthPx={shellWidthPx}
          title={title}
          scopeBadgeLabel={scopeBadgeLabel}
          teamLabel={teamLabel}
          teamScene={teamScene}
          teamAccentColor={teamAccentColor}
          version={activeSession.version}
          sourceKind={activeSession.sourceKind}
          geometry={geometry}
          needsConsent={needsConsent}
          backVisible={backVisible}
          nativeModalBusy={nativeModalBusy}
          hasPendingConfirm={Boolean(pendingConfirm)}
          settingsOpen={settingsOpen}
          devPreviewOpen={devPreviewOpen}
          pullToRefreshAvailable={pullToRefreshAvailable}
          pullRefreshing={pullRefreshing}
          iframeReady={iframeReadyState}
          shareUrl={shareUrl}
          copiedNotice={copiedNotice}
          menuOpen={windowMenuOpen}
          onMenuOpenChange={setWindowMenuOpen}
          onBack={() => postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'nav.back', payload: { source: 'button' } }, activeSessionIdRef.current)}
          onSelectSizeMode={(mode, persist) => applySizeMode(mode, persist)}
          onReload={handleReloadMiniApp}
          onPullRefresh={handlePullRefreshAction}
          onToggleSettings={() => { if (!nativeModalBusy) setSettingsOpen((open) => !open) }}
          onToggleDevPreview={() => { const next = !devPreviewOpen; setDevPreviewOpen(next); if (next) scheduleLiveAudit(180) }}
          onCopyShareUrl={handleCopyShareUrl}
          onClearCache={
            activeSession.sourceKind === 'cloud' && !strictIsolated
              ? () => {
                  void callArkme<{ clearedBytes: number }>('miniapps.desktop.clear-cache', { extensionId: activeSession.extensionId })
                    .then(() => { showToast(tr('已清理临时缓存（本机存档与授权已保留）')) })
                    .catch(() => { showToast(tr('清理临时缓存失败，请稍后重试')) })
                }
              : undefined
          }
        />
      ) : (
        <ArkmeMiniAppInlineHeader
          title={title}
          scopeBadgeLabel={scopeBadgeLabel}
          teamLabel={teamLabel}
          teamScene={teamScene}
          teamAccentColor={teamAccentColor}
          version={activeSession.version}
          sourceKind={activeSession.sourceKind}
          geometry={geometry}
          isSidebar={isSidebar}
          needsConsent={needsConsent}
          backVisible={backVisible}
          nativeModalBusy={nativeModalBusy}
          hasPendingConfirm={Boolean(pendingConfirm)}
          settingsOpen={settingsOpen}
          devPreviewOpen={devPreviewOpen}
          pullToRefreshAvailable={pullToRefreshAvailable}
          pullRefreshing={pullRefreshing}
          iframeReady={iframeReadyState}
          shareUrl={shareUrl}
          copiedNotice={copiedNotice}
          onBack={() => postReplyToIframe({ v: 1, type: 'event', source: 'host', target: 'web', event: 'nav.back', payload: { source: 'button' } }, activeSessionIdRef.current)}
          onSelectSizeMode={(mode, persist) => applySizeMode(mode, persist)}
          onToggleDevPreview={() => { const next = !devPreviewOpen; setDevPreviewOpen(next); if (next) scheduleLiveAudit(180) }}
          onToggleSettings={() => setSettingsOpen((open) => !open)}
          onPullRefresh={handlePullRefreshAction}
          onPopOutToWindow={onPopOutToWindow}
          onReload={handleReloadMiniApp}
          onCopyShareUrl={handleCopyShareUrl}
          onClose={onClose}
        />
      )}

      {complianceBlockedNotice ? (
        <div
          role="alert"
          data-miniapp-compliance-delisted="true"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            padding: '28px 24px',
            textAlign: 'center',
            background: arkmeTheme.base,
            color: arkmeTheme.text,
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 650 }}>{tr('该小程序已下架')}</div>
          <div style={{ fontSize: 13, color: arkmeTheme.secondary, maxWidth: 340, lineHeight: '20px' }}>
            {complianceBlockedNotice}
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              height: 34,
              padding: '0 18px',
              borderRadius: 9,
              border: `1px solid ${arkmeTheme.borderSoft}`,
              background: arkmeTheme.layer1,
              color: arkmeTheme.text,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {tr('我知道了')}
          </button>
        </div>
      ) : needsConsent ? (
        <ArkmeMiniAppConsentPane
          activeSession={activeSession}
          useOneTimeSocialUI={useOneTimeSocialUI}
          useSingleCardConsentUI={useSingleCardConsentUI}
          selectedGrants={grantsAndRules.selectedGrants}
          setSelectedGrants={grantsAndRules.setSelectedGrants}
          grantBusy={grantsAndRules.grantBusy}
          grantError={grantsAndRules.grantError}
          hasIncompleteTeamSelection={grantsAndRules.hasIncompleteTeamSelection}
          teamControlsProps={grantsAndRules.teamControlsProps}
          onExpandLegacy={() => setExpandedLegacySessionId(activeSession.sessionId)}
          onClose={onClose}
          onConfirmOneTimeSocial={() => { void grantsAndRules.handleConfirmOneTimeSocial() }}
          onConfirmSingleCardConsent={() => { void grantsAndRules.handleConfirmSingleCardConsent() }}
          onConfirmGrants={() => { void grantsAndRules.handleConfirmGrants() }}
        />
      ) : (
        <>
          {!settingsOpen && geometry.isTryingWideOnCompact && (
            <ArkmeMiniAppUnadaptedWideBanner
              strictIsolated={strictIsolated}
              onRestoreCompact={() => applySizeMode('auto')}
              onUpgradeResponsive={() => {
                if (strictIsolated) return
                prefillArkoAndClose(
                  buildResponsiveUpgradePrompt({ name: activeSession.name, extensionId: activeSession.extensionId, version: activeSession.version }),
                  tr('已复制宽屏升级指令，请粘贴发给 Arko'),
                )
              }}
            />
          )}
          {!settingsOpen && devPreviewOpen && (
            <ArkmeMiniAppDevPreviewToolbar
              geometry={geometry}
              viewportPreset={viewportPreset}
              effectiveAuditViewport={effectiveAuditViewport}
              previewTheme={previewTheme}
              onSelectViewport={(preset) => { setViewportPreset(preset); setSizeMode('compact'); invalidateAuditOnLayoutChange() }}
              onSelectTheme={applyPreviewTheme}
            />
          )}
          <div
            {...(strictIsolated ? { 'data-sensitive': 'true', 'data-sentry-block': 'true' } : {})}
            style={isWindow && devPreviewOpen && geometry.resolvedMode === 'compact'
              ? { ...miniAppPlayerStyles.viewportWrap, display: 'flex', justifyContent: 'center', background: playerSurfaceBg }
              : { ...miniAppPlayerStyles.viewportWrap, background: playerSurfaceBg }}
          >
            <iframe
              {...(strictIsolated ? { 'data-sensitive': 'true', 'data-sentry-block': 'true' } : {})}
              ref={iframeRef}
              key={`${activeSession.sessionId}-${reloadSeq}`}
              src={iframeSrc}
              title={title}
              onLoad={() => {
                iframeDocGenRef.current += 1
                cancelPendingCompanionProbes()
                layoutGenRef.current = 0
                layoutInstanceRef.current = ''
                const win = iframeRef.current?.contentWindow
                if (win) {
                  win.postMessage({ __arkme_miniapp_host_meta__: true, sessionId: activeSessionIdRef.current, sizeMode: geometry.hostSizeMode }, '*')
                  win.postMessage({ __arkme_miniapp_audit_cmd__: 'set_theme', sessionId: activeSessionIdRef.current, themeMode: previewTheme }, '*')
                }
                if (devPreviewOpen) scheduleLiveAudit(350)
              }}
              style={{
                ...miniAppPlayerStyles.iframe,
                ...(isWindow && devPreviewOpen && geometry.resolvedMode === 'compact'
                  ? { width: `min(100%, ${VIEWPORT_PRESET_WIDTH[viewportPreset]}px)`, boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.08)' }
                  : {}),
                background: playerSurfaceBg,
              }}
              sandbox="allow-scripts allow-forms allow-downloads"
            />
            {mailHostActions.isMailSystemSession && (
              <input
                ref={mailHostActions.fileInputRef}
                type="file"
                style={{ display: 'none' }}
                onChange={(e) => { void mailHostActions.onFilesPicked(e.target.files) }}
              />
            )}
            {toast !== '' && <div style={miniAppPlayerStyles.toast} role="status">{toast}</div>}
            {settingsOpen && (
              <ArkmeMiniAppSettingsPanel
                activeSession={activeSession}
                isWindow={isWindow}
                grantError={grantsAndRules.grantError}
                grantBusy={grantsAndRules.grantBusy}
                selectedGrants={grantsAndRules.selectedGrants}
                hasTeamRangeScope={grantsAndRules.hasTeamRangeScope}
                settingsTeamDirty={grantsAndRules.settingsTeamDirty}
                hasIncompleteTeamSelection={grantsAndRules.hasIncompleteTeamSelection}
                declaresActivityWrite={grantsAndRules.declaresActivityWrite}
                declaresNotification={grantsAndRules.declaresNotification}
                isPublishedMiniApp={grantsAndRules.isPublishedMiniApp}
                rulesLoading={grantsAndRules.rulesLoading}
                rulesError={grantsAndRules.rulesError}
                rulesData={grantsAndRules.rulesData}
                ruleBusyKey={grantsAndRules.ruleBusyKey}
                teamControlsProps={grantsAndRules.teamControlsProps}
                onCloseSettings={() => setSettingsOpen(false)}
                onTogglePermission={(scope, enabled) => { void grantsAndRules.handleTogglePermissionInSettings(scope, enabled) }}
                onSaveTeams={() => { void grantsAndRules.handleConfirmGrants() }}
                onReloadRules={() => { void grantsAndRules.loadNotificationRules() }}
                onToggleRule={(rule, enabled) => { void grantsAndRules.handleRuleAction('toggle', rule, enabled) }}
                onDeleteRule={(rule) => { void grantsAndRules.handleRuleAction('delete', rule) }}
                onCacheCleared={() => { showToast(tr('已清理临时缓存')) }}
              />
            )}
            {pendingConfirm && (
              <ArkmeMiniAppConfirmOverlay
                pendingConfirm={pendingConfirm}
                confirmBusy={confirmBusy}
                onReject={bridge.handleRejectConfirmation}
                onApprove={() => { void bridge.handleApproveConfirmation() }}
              />
            )}
          </div>
          {showAuditFooter && (
            <ArkmeMiniAppAuditAndDiagFooter
              diagOpen={diagOpen}
              drawerTab={drawerTab}
              liveAuditSummary={liveAuditSummary}
              diagEntries={diagEntries}
              failCount={failCount}
              highlightOverflow={highlightOverflow}
              strictIsolated={strictIsolated}
              onToggleAuditTab={() => {
                if (diagOpen && drawerTab === 'audit') setDiagOpen(false)
                else { setDrawerTab('audit'); setDiagOpen(true); triggerLiveAudit() }
              }}
              onToggleDiagTab={() => {
                if (diagOpen && drawerTab === 'diag') setDiagOpen(false)
                else { setDrawerTab('diag'); setDiagOpen(true) }
              }}
              onToggleOpen={() => setDiagOpen((open) => !open)}
              onToggleHighlightOverflow={setHighlightOverflow}
              onRerunAudit={() => triggerLiveAudit()}
              onCopyAuditSummary={() => { void navigator.clipboard?.writeText(liveAuditSummary.repairPrompt); showToast(tr('已复制体检摘要')) }}
              onRepairWithArko={() => {
                if (strictIsolated) return
                prefillArkoAndClose(liveAuditSummary.repairPrompt, tr('已复制体检修复指令，请粘贴发给 Arko'))
              }}
            />
          )}
        </>
      )}

      <ArkmeMiniAppEvidenceDrawer
        evidence={evidenceDrawer}
        evidenceLocationDate={evidenceLocationDate}
        onCloseEvidence={closeEvidenceDrawer}
        onToggleOriginal={() => {
          setEvidenceDrawer((prev) => (prev?.kind === 'record' ? { ...prev, showOriginal: !prev.showOriginal } : prev))
        }}
        onRetryRecord={handleRetryEvidenceRecord}
        onCloseLocation={() => setEvidenceLocationDate(undefined)}
      />

      {mailHostActions.beansTopupOpen && (
        <Suspense fallback={null}>
          <LazyArkmeBeansDialog
            accountScope={resolvedAccountKey}
            initialMode="topup"
            onClose={mailHostActions.closeBeansTopup}
          />
        </Suspense>
      )}

      {pendingAskArko && (
        <ArkmeMiniAppAskArkoOverlay
          pendingAskArko={pendingAskArko}
          onCancel={bridge.cancelPendingAskArko}
          onCopyAndPreserve={() => {
            const req = pendingAskArko
            setPendingAskArko(undefined)
            void (async () => {
              let copied = false
              try {
                if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
                  await navigator.clipboard.writeText(req.prompt)
                  copied = true
                }
              } catch { copied = false }
              showToast(copied ? tr('已保留原草稿，并将提问复制到剪贴板') : tr('已保留原草稿，请手动复制提问'))
              pushDiag({ method: req.method, ok: true, durationMs: Math.max(0, Date.now() - req.startedAt) })
              postReplyToIframe({
                v: 1, type: 'response', id: req.reqId, source: 'host', target: 'web', method: req.method,
                result: { ok: true, data: { opened: false, copied, preservedDraft: true }, error: null, meta: {} },
              }, req.callSessionId)
            })()
          }}
          onPrefill={() => {
            const req = pendingAskArko
            setPendingAskArko(undefined)
            const auth = arkmeAuthStore.getSnapshot().auth
            const draftKey = arkmeArkoComposerDraftKey(auth?.status === 'authenticated' ? auth.userId : undefined)
            if (draftKey !== undefined) {
              arkmeComposerDraftStore.clear(draftKey)
              arkmeComposerDraftStore.setRichText(draftKey, req.prompt, [])
            }
            arkmeUi.showArkoWithPrefill(req.prompt)
            pushDiag({ method: req.method, ok: true, durationMs: Math.max(0, Date.now() - req.startedAt) })
            postReplyToIframe({
              v: 1, type: 'response', id: req.reqId, source: 'host', target: 'web', method: req.method,
              result: { ok: true, data: { opened: true, mode: 'host_prefill' }, error: null, meta: {} },
            }, req.callSessionId)
            onClose()
          }}
        />
      )}

      {!isSidebar && shouldMountMiniAppFloatingArko(activeSession) && (
        <Suspense fallback={null}>
          <LazyArkmeFloatingArkoCompanion
            surface="miniapp"
          suppressed={Boolean(pendingConfirm)}
          pendingTaskMount={pendingTaskMount}
          onEligibilityChange={(nextEligible) => { floatingArkoEligibleRef.current = nextEligible }}
          onTaskMountResult={(nonce, mountOk, fallbackUrl, errorMessage) => {
            const pending = pendingTaskMountReplyRef.current.get(nonce)
            if (!pending) return
            pendingTaskMountReplyRef.current.delete(nonce)
            if (mountOk) {
              pushDiag({ method: pending.method, ok: true, durationMs: Math.max(0, Date.now() - pending.startedAt) })
              postReplyToIframe(pending.reply, pending.callSessionId)
              return
            }
            if (fallbackUrl && TRUSTED_TASK_FORM_URL_RE.test(fallbackUrl) && typeof window !== 'undefined' && typeof window.open === 'function') {
              if (window.open(fallbackUrl, '_blank', 'noopener,noreferrer')) {
                pushDiag({ method: pending.method, ok: true, durationMs: Math.max(0, Date.now() - pending.startedAt) })
                postReplyToIframe(pending.reply, pending.callSessionId)
                return
              }
            }
            const msg = errorMessage || '浮窗挂载失败且外部窗口被拦截，请允许弹窗后重试'
            pushDiag({ method: pending.method, ok: false, code: 'mount_failed', message: msg, durationMs: Math.max(0, Date.now() - pending.startedAt) })
            postReplyToIframe({
              v: 1, type: 'response', id: pending.envelopeId, source: 'host', target: 'web', method: pending.method,
              result: { ok: false, data: null, error: { code: 'mount_failed', message: msg }, meta: {} },
            }, pending.callSessionId)
          }}
          resolveContextBeforeSend={async ({ signal }) => {
            const frozenSession = activeSessionRef.current
            if (isStrictIsolatedMiniAppSession(frozenSession)) {
              clearCompanionSessionState()
              return { suppressed: true }
            }
            const frozenSessionId = activeSessionIdRef.current
            const frozenDocGen = iframeDocGenRef.current
            const frozenAccount = resolvedAccountKeyRef.current
            const frozenTitle = title || frozenSession.name

            let probeSnapshot: CompanionSemanticDOMProbeSnapshot | null = null
            const win = iframeRef.current?.contentWindow
            if (win && iframeReadyRef.current && !signal.aborted) {
              companionProbeSeqRef.current += 1
              const reqId = companionProbeSeqRef.current
              probeSnapshot = await new Promise<CompanionSemanticDOMProbeSnapshot | null>((resolve) => {
                let settled = false
                let timer = 0
                const finish = (snap: CompanionSemanticDOMProbeSnapshot | null) => {
                  if (settled) return
                  settled = true
                  window.clearTimeout(timer)
                  signal.removeEventListener('abort', onAbort)
                  pendingCompanionProbesRef.current.delete(reqId)
                  resolve(snap)
                }
                const onAbort = () => finish(null)
                timer = window.setTimeout(() => finish(null), COMPANION_DOM_PROBE_HOST_TIMEOUT_MS)
                signal.addEventListener('abort', onAbort, { once: true })
                pendingCompanionProbesRef.current.set(reqId, {
                  sessionId: frozenSessionId,
                  docGen: frozenDocGen,
                  resolve: finish,
                  timer,
                })
                try {
                  win.postMessage({
                    __arkme_miniapp_companion_probe__: true,
                    sessionId: frozenSessionId,
                    protocolVersion: COMPANION_DOM_PROBE_PROTOCOL_VERSION,
                    requestId: reqId,
                    docGen: frozenDocGen,
                  }, '*')
                } catch {
                  finish(null)
                }
              })
            }

            if (isStrictIsolatedMiniAppSession(activeSessionRef.current)) {
              clearCompanionSessionState()
              return { suppressed: true }
            }
            if (
              activeSessionIdRef.current !== frozenSessionId ||
              iframeDocGenRef.current !== frozenDocGen ||
              resolvedAccountKeyRef.current !== frozenAccount
            ) {
              return { dropTargetContext: true }
            }

            // Read latest declarative state and activity signals after probe await.
            const composed = composeMiniAppCompanionContextParts({
              declarative: companionDeclarativeRef.current,
              probeSnapshot,
              fallbackTitle: frozenTitle,
              fallbackDescription: frozenSession.description,
            })
            const recentSignals = mergeCompanionRecentSignals(activitySignalBufferRef.current.snapshot())
            const pageId = composed.pageViewSuffix
              ? `desktop:miniapp:${frozenSession.extensionId}:${composed.pageViewSuffix}`
              : `desktop:miniapp:${frozenSession.extensionId}`
            return {
              screenContext: buildDesktopCompanionScreenContext({
                surface: 'miniapp',
                webMode: isArkmeWebRuntimeMode(),
                mode: 'miniapp',
                targetId: frozenSession.extensionId,
                targetName: frozenTitle,
                pageId,
                ...(probeSnapshot?.route ? { route: probeSnapshot.route } : {}),
                title: composed.title,
                renderMode: probeSnapshot?.render_mode ?? 'hybrid',
                summary: composed.summary,
                ...(probeSnapshot?.modal_summary ? { modalSummary: probeSnapshot.modal_summary } : {}),
                ...(probeSnapshot?.visible_actions?.length ? { visibleActions: probeSnapshot.visible_actions } : {}),
                ...(Object.keys(composed.stateSnapshot).length > 0 ? { stateSnapshot: composed.stateSnapshot } : {}),
                ...(recentSignals.length > 0 ? { recentSignals } : {}),
              }),
            }
          }}
          contextMeta={{
            mode: 'miniapp',
            targetId: activeSession.extensionId,
            targetName: title || activeSession.name,
            title: title || activeSession.name,
            summary: activeSession.description
              ? `桌面端即我小程序「${title || activeSession.name}」：${activeSession.description}`
              : `桌面端即我小程序「${title || activeSession.name}」`,
            stateSnapshot: companionStateSnapshot,
          }}
          />
        </Suspense>
      )}
    </section>
  )

  if (isWindow || isSidebar) return shellSection

  const modal = (
    <div
      style={miniAppPlayerStyles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pendingConfirm) onClose()
      }}
    >
      {shellSection}
    </div>
  )

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
