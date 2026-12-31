// PARITY_SPEC: docs/feature-parity/desktop-home-modal-and-execution-modes.md
import { formatArkmeDateTime } from './display-time-zone.js'
import { parseArkoTimelineCache } from '../arko-timeline-cache.js'
import { WindowedTimelineRows } from './WindowedTimelineRows.js'
import { subscribeThoughtInvalidation } from './thought-invalidations.js'
import { arkoTimelineMemory } from './arko-timeline-memory.js'
import type { ArkmeArkoTimelineCache } from '../arko-timeline-contract.js'
import { arkoLifecycleSync } from './arko-lifecycle-sync.js'
import type { ArkmeArkoLifecycleItem, ArkmeArkoLifecycleSnapshot } from '../arko-lifecycle-contract.js'
import { ArkmeDictationButton } from './ArkmeDictationButton.js'
import { attachmentPreparationHint } from './attachment-preparation.js'
import { ArkmeTimelineDetailDrawer } from './ArkmeNoteDetails.js'
import type { ArkmeArkoContextWindow, ArkmeArkoMessagePage } from '../arko-history-contract.js'
import { ArkmeSelectableMessageText, ArkmeMessageTextSelectionToolbar } from './ArkmeMessageTextSelection.js'
import { useMessageUnderlines } from './ArkmeMessageUnderlines.js'
import { arkoMessageMarkTarget, arkoMessageMarkTransport } from './arko-message-marks.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from './locale.js'
import { ArkmeMessageSelectionControl, messageSelectionStyles } from './message-selection-presentation.js'
import { RegionMarquee } from './selection/RegionMarquee.js'
import { ArkmeDetailShell } from './ArkmeDetailShell.js'
import { ArkmeWideConversation } from './ArkmeWideConversation.js'
import {
  Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type MutableRefObject,
} from 'react'
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import {
  DesktopScreenshotConfirmCard,
  parseDesktopScreenshotActionFromRaw,
  type DesktopPendingScreenshotAction,
} from './arko/DesktopScreenshotConfirmCard.js'
import { abortableSleep } from './arko/arko-polling.js'
import {
  evaluateArkoViewportScroll,
  hasArkoOriginLocator,
  readArkoScrollMetrics,
  shouldAllowArkoEarlierSentinel,
  shouldStartArkoEntryAtBottom,
  snapArkoViewportToBottom,
  type ArkoScrollSnapRecord,
} from './arko/arko-viewport-scroll.js'
import {
  arkoHistoryHasTerminalRun,
  arkoRunActivityLabel,
  arkoSurfaceColors as colors,
  arkoSurfaceStyles as baseStyles,
  errorMessage,
  formatArkoSurfaceError,
  historyMessage,
  isActiveRunStatus,
  isActivityPlaceholderText,
  isExpiredArkoCursorError,
  isImageTurnDraft,
  isRetryableArkoSurfaceError,
  isSilentArkoSurfaceError,
  latestActiveRun,
  latestContinuation,
  mergeCachedMessages,
  mergeHistory,
  resultText,
  selectedModelName,
  shouldShowArkoThinking,
  type ActiveArkoRun,
  type ArkoMessage,
  type ArkoMessageStatus,
  type ArkoSurfaceErrorSource,
  arkoQuestionMaxLength,
} from './arko/arko-surface-helpers.js'

const styles: Record<string, CSSProperties> = {
  ...baseStyles,
  composer: { ...arkmeConversationComposerLayout.composer, boxSizing: 'border-box' },
  composerInner: {
    ...arkmeConversationComposerLayout.composerInner,
    cursor: 'text', background: 'var(--arkme-primary-composer-idle, #f6f6f6)', boxShadow: 'none', transition: 'background-color 140ms ease',
  },
  textarea: {
    ...arkmeConversationComposerLayout.textarea,
    background: 'transparent', color: colors.text, boxShadow: 'none', appearance: 'none', WebkitAppearance: 'none',
  },
  tools: arkmeConversationComposerLayout.tools,
}
export {
  arkoHistoryHasTerminalRun,
  arkoRunActivityLabel,
  latestActiveRun,
  mergeCachedMessages,
  mergeHistory,
  shouldShowArkoThinking,
}
import { ArkmeConversationBottomControl } from './ArkmeConversationBottomControl.js'
import { useScrollBottomVisibility } from './use-scroll-bottom-visibility.js'
import { arkmeConversationAnchorOffset, arkmeConversationViewport } from './conversation-viewport.js'
import { arkmeConversationRestoredScrollTop, type ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'
import { ArkmeConversationDate } from './ArkmeConversationDate.js'
import { ArkmeMessageTimestamp } from './ArkmeMessageTimestamp.js'
import { ArkmeComposerSendButton, arkmeComposerSendButtonStyle } from './ArkmeComposerSendButton.js'
import { arkmeConversationMessageLayout, dayKey } from './conversation-message-presentation.js'
import { ArkmeArkoHistoryTools } from './ArkmeArkoHistoryTools.js'
import { ArkoMessageDeletionDialog } from './ArkoMessageDeletion.js'
import { arkoHistoryDate, readLatestArkoMessages } from './arko-history-browser.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoExecutionMode,
  ArkmeArkoHistoryItem,
  ArkmeArkoModelCatalog,
  ArkmeArkoProfile,
  ArkmeArkoRunStatus,
  ArkmeArkoSession,
  ArkmeContentBlock,
  ArkmeTimelineItem,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
} from '../types.js'
import { callArkme, ArkmeClientError } from './api.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { arkoModelCache } from './arko-model-cache.js'
import { ArkoModelMenu } from './ArkoModelMenu.js'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import {
  readArkoPendingTurn,
  removeArkoPendingTurn,
  writeArkoPendingTurn,
  type ArkmeArkoPendingTurn,
} from './arko-pending-turn-store.js'
import { arkoPresentationName, arkmeArkoProfileStore } from './arko-profile-store.js'
import {
  combineMediaPreviewPrefix,
  formatArkoWorkroomReportPreview,
  formatContentBlocksMediaMarker,
  normalizePreviewDisplayText,
} from '../message-preview.js'
import { arkmeArkoConversationPreviewStore } from './arko-conversation-preview-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAttachmentsPending, arkmeArkoComposerDraftKey, arkmeComposerDraftStore, serializeArkmeComposerDraft, type ArkmeComposerDraftSnapshot } from './composer-draft-store.js'
import { useConversationDraftPresence } from './conversation-draft-presence.js'
import {
  arkmeConversationComposerBorder, arkmeConversationComposerFocusStyle, arkmeConversationComposerLayout,
} from './conversation-composer-presentation.js'
import { ArkmeComposerInfoRow } from './ArkmeComposerInfoRow.js'
import { focusArkmeComposerFromClick, restoreArkmeComposerFocus } from './composer-focus.js'
import { ArkmeDocumentComposerInput, type ArkmeDocumentComposerHandle } from './ArkmeDocumentComposerInput.js'
import { ArkmeEmojiPicker } from './ArkmeEmojiPicker.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { createStickerPackLinkRenderer } from './ArkmeStickerPackLaunchCard.js'
import { ArkmeMessageStickerCards } from './ArkmeStickerWorkshopJobCard.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import {
  extractStickerPackLaunchRefs,
  extractStickerWorkshopJobRefs,
  stripStickerWorkshopJobMarkers,
} from '../sticker-pack-contract.js'
import { ArkmeComposerToolButton } from './ArkmeComposerToolButton.js'
import { ArkmeComposerPlusIcon } from './ArkmeComposerToolIcon.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ARKO_INPUT_FILE_ACCEPT, ArkoImageDraftStrip, ArkoMessageImages, useArkoImageDraft } from './ArkoImageAttachments.js'
import { arkoImageInputError, ARKO_IMAGE_MIME_TYPES } from '../arko-image-contract.js'
import { formatFloatingArkoError } from './arko/floating-companion-helpers.js'
import { localFileBlock } from './file-send-tasks.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { arkmeEmojiPlainText, type ArkmeEmoji } from './arkme-emoji.js'
import {
  useArkmeMessageActions,
  type ArkmeMessageActionViewItem,
} from './ArkmeMessageActions.js'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { ArkoTopCenterSessionDropdown } from './ArkmeArkoHeaderControls.js'
import { ArkoExecutionModePill, ArkoThinkingModePill } from './ArkoComposerModePills.js'
import { ArkoConversationHeader } from './ArkoConversationHeader.js'
import { useArkoNavMode } from './arko-nav-preferences.js'
import {
  ArkoHomeDeck,
  ArkoHomeHero,
} from './ArkmeArkoHomeChrome.js'
import {
  ArkmeArkoThemePreviewCard,
  ArkmeThemeShareDialog,
  handleArkoAppearanceClientAction,
} from './ArkmeThemePreviewCard.js'
import {
  ARKO_CALL_START_CLIENT_ACTION_KIND,
  handleArkoCallStartClientAction,
} from './arko-call-start-action.js'
import { arkmeAppearanceThemeStore, useArkmeAppearanceTheme } from './appearance-theme-store.js'
import { useProfileRevision } from './profile-change-store.js'
import type { AppearanceTheme, MessageCardLayout } from '../appearance-theme.js'
import { ArkmeDshEnginePanel } from './ArkmeDshEnginePanel.js'
import {
  getDesktopDshEngineState,
  isDesktopDshEngineInstalled,
  startDesktopDshEngine,
  subscribeDesktopDshEngineState,
  useDesktopDshEngine,
} from './desktop-engine-store.js'
import {
  ArkoDelegatedHandoffCardView,
  ArkoWorkroomReportCardView,
  ArkoWorkroomStrip,
} from './ArkmeArkoWorkroomUI.js'
import { ArkmeArkoThreadPane, stageInitialArkoThreadPrompt } from './ArkmeArkoThreadPane.js'
import {
  isRemoteArkoDestination,
  type ArkoHomeDestination,
  type ArkoHomeSuggestion,
} from './arko-home-visit.js'
import {
  resolveEffectiveArkoExecutionMode,
  useArkoExecutionMode,
  useArkoThinkingMode,
} from './arko-execution-preferences.js'
import {
  evaluateHomeArkoRoundPhase,
  extendHomeArkoSheetWindow,
  homeArkoSheetWindowContainsMessage,
  startRecoveringCurrentTurnWindow,
  type HomeArkoSheetState,
} from './arko-home-sheet-window.js'
import {
  arkoWorkroomsStore,
  useUnifiedArkoWorkrooms,
  type ArkmeArkoDesktopWorkroom,
  resolveDesktopWorkroomReportTargetAsync,
} from './arko-workrooms-store.js'
import {
  handoffPromptToLocalHarness,
  isLocalHarnessReady,
  openAccountHarnessSessionFromArko,
  openLocalHarnessSessionFromArko,
} from './harness-home-handoff.js'
import { useHarnessActivity } from './use-harness-activity.js'
import { arkmeUi } from './ui-controller.js'

function ArkoThinkingPanel({ reasoning, activity }: { reasoning?: string; activity?: string }) {
  useArkmeLocale()
  const [expanded, setExpanded] = useState(true)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const active = activity === '正在思考' || activity === '正在处理'
  useEffect(() => {
    if (!active) return
    const startedAt = Date.now()
    const timer = setInterval(() => {
      setElapsedSeconds(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)))
    }, 1_000)
    return () => { clearInterval(timer) }
  }, [active])
  const detail = reasoning?.trim() || (activity === '正在处理' ? '正在处理...' : '正在思考...')
  return <div style={styles.thinking}>
    <button data-arkme-feedback="neutral"
      type="button"
      style={styles.thinkingHeader}
      aria-expanded={expanded}
      onClick={() => { setExpanded(value => !value) }}
    >
      <span style={styles.thinkingTitle}>{tr("思考过程")}</span>
      {active && elapsedSeconds > 0 && <span style={styles.thinkingDuration}>{String(elapsedSeconds)}s</span>}
      <span aria-hidden>{expanded ? '⌃' : '⌄'}</span>
    </button>
    {expanded && <p style={styles.thinkingDetail}>{detail}</p>}
  </div>
}

export interface ArkmeArkoSurfaceProps {
  homeMode?: boolean
  visitRevision?: number
}

type PersistentArkoErrorSource = 'session' | 'pending-read' | 'model-catalog'

function isPersistentArkoErrorSource(source: ArkoSurfaceErrorSource | undefined): source is PersistentArkoErrorSource {
  return source === 'session' || source === 'pending-read' || source === 'model-catalog'
}

export function ArkmeArkoSurface({ homeMode = false, visitRevision = 0 }: ArkmeArkoSurfaceProps = {}) {
  useArkmeLocale()
  const shellRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const recordsRef = useRef<HTMLUListElement>(null)
  const pendingHistoryViewport = useRef<ArkmeConversationViewportSnapshot>()
  const returningToLatest = useRef(false)
  const pendingSnapToBottomRef = useRef(true)
  const lastProgrammaticSnapRef = useRef<ArkoScrollSnapRecord | undefined>(undefined)
  const followTailRef = useRef(true)
  const historyViewRef = useRef(false)
  const historySentinelRef = useRef<HTMLDivElement>(null)
  const historySentinelIntersectingRef = useRef(false)
  const historyLoadInFlightRef = useRef(false)
  const composerInputBoundaryRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<ArkmeDocumentComposerHandle>(null)
  const [dictationBusy, setDictationBusy] = useState(false)
  const [composerInputFocused, setComposerInputFocused] = useState(false)
  const [destination, setDestination] = useState<ArkoHomeDestination>('cloud')
  const [localHandoffBusy, setLocalHandoffBusy] = useState(false)
  const [localHandoffStatus, setLocalHandoffStatus] = useState('')
  const [homeSheetState, setHomeSheetState] = useState<HomeArkoSheetState>({ phase: 'closed' })
  const [homeLocalSetupPromptOpen, setHomeLocalSetupPromptOpen] = useState(false)
  const [homePromptedNotInstalledEngine, setHomePromptedNotInstalledEngine] = useState(false)
  const [homePostRunSyncUntil, setHomePostRunSyncUntil] = useState(0)
  const [preparingTurn, setPreparingTurn] = useState(false)
  const [homeLocalFallbackSession, setHomeLocalFallbackSession] = useState<{
    runtimeRef?: string
    sessionRef?: string
    desktopName: string
    promptText: string
  }>()
  const [arkoNavMode, setArkoNavMode] = useArkoNavMode()
  const uiView = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const pendingComposerFocusRef = useRef(false)
  const shortcutFocusOriginRef = useRef<HTMLElement | null>(null)
  const sendInFlightRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const authSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const profileSnapshot = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  const profileUserId = authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined
  const profileEnvironment = authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.environment : undefined
  const composerDraftKey = arkmeArkoComposerDraftKey(profileUserId)
  useConversationDraftPresence(composerDraftKey)
  useSyncExternalStore(
    arkmeComposerDraftStore.subscribe,
    arkmeComposerDraftStore.getRevision,
    arkmeComposerDraftStore.getRevision,
  )
  const draftSnapshot = arkmeComposerDraftStore.get(composerDraftKey)
  const draft = draftSnapshot.text
  const accountKey = authSnapshot.auth?.status === 'authenticated' && profileUserId !== undefined
    ? `${authSnapshot.auth.environment}:${String(profileUserId)}` : undefined
  const accountKeyRef = useRef(accountKey)
  useLayoutEffect(() => {
    accountKeyRef.current = accountKey
  }, [accountKey])
  const harnessActivity = useHarnessActivity(accountKey)
  const unifiedWorkrooms = useUnifiedArkoWorkrooms(accountKey, harnessActivity)
  const desktopEngine = useDesktopDshEngine()
  const prevEngineStatusRef = useRef(desktopEngine.status)
  useEffect(() => {
    const prev = prevEngineStatusRef.current
    prevEngineStatusRef.current = desktopEngine.status
    if (accountKey && desktopEngine.status === 'ready' && prev !== 'ready') {
      void arkoWorkroomsStore.refresh(accountKey, { silent: true })
    }
  }, [accountKey, desktopEngine.status])
  const [localReady, setLocalReady] = useState(() => typeof document !== 'undefined' && isLocalHarnessReady(profileUserId, accountKey))
  const lastVisitRevisionRef = useRef(visitRevision)
  useEffect(() => {
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalSetupPromptOpen(false)
    setHomePromptedNotInstalledEngine(false)
    setHomeLocalFallbackSession(undefined)
    setHomePostRunSyncUntil(0)
  }, [accountKey])
  useEffect(() => {
    if (!homeMode) {
      setHomeSheetState({ phase: 'closed' })
      setHomeLocalSetupPromptOpen(false)
      setHomeLocalFallbackSession(undefined)
      setDestination('cloud')
    }
  }, [homeMode])
  useEffect(() => {
    if (typeof document === 'undefined' || profileUserId === undefined || accountKey === undefined) {
      setLocalReady(false)
      return
    }
    const check = () => { setLocalReady(isLocalHarnessReady(profileUserId, accountKey)) }
    check()
    if (typeof MutationObserver === 'undefined' || !document.documentElement) return
    const observer = new MutationObserver(check)
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-arkme-boot-feedback', 'data-arkme-account-id', 'data-arkme-account-scope'] })
    return () => { observer.disconnect() }
  }, [profileUserId, accountKey])
  const initialTimeline = useRef(arkoTimelineMemory.get(accountKey))
  const profile = profileSnapshot.userId === profileUserId ? profileSnapshot.profile : undefined
  const [userProfile, setUserProfile] = useState<ArkmeUserProfile | null>(null)
  const sessionIdRef = useRef<number | undefined>(initialTimeline.current?.session?.sessionId)
  const [session, setSession] = useState<ArkmeArkoSession | undefined>(initialTimeline.current?.session)
  useLayoutEffect(() => {
    sessionIdRef.current = session?.sessionId
  }, [session?.sessionId])
  useSyncExternalStore(arkoModelCache.subscribe, arkoModelCache.getRevision, arkoModelCache.getRevision)
  const catalog = arkoModelCache.get(accountKey)
  const hasModelCatalog = catalog !== undefined
  const isWebMode = desktopEngine.runtimeMode === 'web'
  const [executionMode, setExecutionMode] = useArkoExecutionMode(accountKey, {
    isWebMode,
    cloudWorkspaceSupported: catalog?.cloudWorkspaceSupported,
  })
  const thinking = useArkoThinkingMode(accountKey, profileUserId)
  const refreshModelCatalog = useCallback((refresh = false) => {
    if (accountKey === undefined) return Promise.resolve()
    return arkoModelCache.load(accountKey, async () => {
      const value = await callArkme<ArkmeArkoModelCatalog>('arko.models')
      const auth = arkmeAuthStore.getSnapshot().auth
      if (auth?.status !== 'authenticated' || `${auth.environment}:${auth.userId}` !== accountKey) {
        throw new Error('账号已切换，请重新选择模型')
      }
      return value
    }, refresh)
  }, [accountKey])
  useEffect(() => {
    let active = true
    const report = (caught: unknown) => {
      if (active && arkoModelCache.get(accountKey) === undefined) setModelError(errorMessage(caught))
    }
    const refreshOnFocus = () => { void refreshModelCatalog(true).catch(report) }
    setModelError('')
    void refreshModelCatalog().catch(report)
    window.addEventListener('focus', refreshOnFocus)
    return () => { active = false; window.removeEventListener('focus', refreshOnFocus) }
  }, [accountKey, hasModelCatalog, refreshModelCatalog])
  const sessionReadyForModels = session !== undefined
  useEffect(() => {
    if (!sessionReadyForModels || accountKey === undefined || arkoModelCache.get(accountKey) !== undefined) return
    let active = true
    void refreshModelCatalog(true).then(() => {
      if (active) setModelError('')
    }).catch(caught => {
      if (active && arkoModelCache.get(accountKey) === undefined) setModelError(errorMessage(caught))
    })
    return () => { active = false }
  }, [accountKey, refreshModelCatalog, sessionReadyForModels])
  const [messages, setMessages] = useState<ArkoMessage[]>(initialTimeline.current?.messages ?? [])
  const [historyWindow, setHistoryWindow] = useState<ArkmeArkoContextWindow>()
  const [windowLoading, setWindowLoading] = useState(false)
  const [windowError, setWindowError] = useState<{ direction: 'asc' | 'desc'; message: string }>()
  const windowController = useRef<AbortController>()
  const historyController = useRef<AbortController>()
  const cancelWindowRead = useCallback(() => {
    windowController.current?.abort()
    setWindowLoading(false)
    setWindowError(undefined)
  }, [])
  useEffect(() => () => { windowController.current?.abort(); historyController.current?.abort() }, [accountKey])
  useLayoutEffect(() => {
    historyViewRef.current = historyWindow !== undefined
  }, [historyWindow])
  const lifecycleGeneration = useSyncExternalStore(arkoLifecycleSync.subscribe, arkoLifecycleSync.snapshot, arkoLifecycleSync.snapshot)
  const [lifecycle, setLifecycle] = useState<Map<string, ArkmeArkoLifecycleItem>>(new Map())
  const allMessages = useMemo(() => historyWindow === undefined ? messages : mergeHistory([], historyWindow.items), [messages, historyWindow])
  const { lifecycleRefs, lifecycleRefKey } = useMemo(() => {
    const seen = new Set<string>()
    const refs: string[] = []
    for (const item of messages) {
      if (item.messageRef && !seen.has(item.messageRef)) {
        seen.add(item.messageRef)
        refs.push(item.messageRef)
      }
    }
    if (allMessages !== messages) {
      for (const item of allMessages) {
        if (item.messageRef && !seen.has(item.messageRef)) {
          seen.add(item.messageRef)
          refs.push(item.messageRef)
        }
      }
    }
    return { lifecycleRefs: refs, lifecycleRefKey: refs.join('\0') }
  }, [messages, allMessages])
  useEffect(() => { setLifecycle(new Map()) }, [accountKey])
  useEffect(() => {
    if (!accountKey || !lifecycleRefs.length) return
    const controller = new AbortController()
    void (async () => {
      for (let start = 0; start < lifecycleRefs.length; start += 100) {
        const result = await callArkme<ArkmeArkoLifecycleSnapshot>('arko.lifecycle.query', { messageRefs: lifecycleRefs.slice(start, start + 100) }, controller.signal)
        if (controller.signal.aborted) return
        setLifecycle(current => {
          const next = new Map(current)
          for (const item of result.items) if (item.version >= (next.get(item.messageKey)?.version ?? 0)) next.set(item.messageKey, item)
          return next
        })
      }
    })().catch(() => undefined)
    return () => controller.abort()
  }, [accountKey, lifecycleGeneration, lifecycleRefKey])
  const visibleMessages = useMemo(() => allMessages.filter(item => {
    const state = lifecycle.get(`${item.sessionId}:${item.messageId}`)
    return !state || state.state === 'active' || (item.lifecycleVersion ?? 0) > state.version
  }), [allMessages, lifecycle])
  const baselineCandidateMessages = useMemo(() => messages.filter(item => {
    const state = lifecycle.get(`${item.sessionId}:${item.messageId}`)
    return !state || state.state === 'active' || (item.lifecycleVersion ?? 0) > state.version
  }), [messages, lifecycle])
  const hasPendingMainOriginAnchor = uiView.arkoOriginAnchor?.origin.surface === 'arko_main'
    && hasArkoOriginLocator(uiView.arkoOriginAnchor.origin)
  const hasPendingMainOriginAnchorRef = useRef(hasPendingMainOriginAnchor)
  useLayoutEffect(() => {
    hasPendingMainOriginAnchorRef.current = hasPendingMainOriginAnchor
  }, [hasPendingMainOriginAnchor])
  const [locationTarget, setLocationTarget] = useState<number>()
  const locationTargetRef = useRef<number | undefined>(locationTarget)
  useLayoutEffect(() => {
    locationTargetRef.current = locationTarget
  }, [locationTarget])
  useEffect(() => {
    setHistoryWindow(undefined)
    setWindowError(undefined)
    setWindowLoading(false)
    locationTargetRef.current = undefined
    setLocationTarget(undefined)
  }, [accountKey])
  const [historyCursor, setHistoryCursor] = useState<string | undefined>(initialTimeline.current?.historyCursor)
  const [historyBeforeMillis, setHistoryBeforeMillis] = useState<number | undefined>(initialTimeline.current?.historyBeforeMillis)
  const [historyError, setHistoryError] = useState('')
  const [historyErrorKind, setHistoryErrorKind] = useState<'latest' | 'earlier'>('latest')
  const [loading, setLoading] = useState(!initialTimeline.current)
  const [historyLoading, setHistoryLoading] = useState(false)
  const timelineSnapshot = useRef<ArkmeArkoTimelineCache>()
  const committedTimeline: ArkmeArkoTimelineCache = { schemaVersion: 1, savedAtMillis: Date.now(), messages, interactions: [],
    ...(session ? { session } : {}), ...(historyCursor ? { historyCursor } : {}),
    ...(historyBeforeMillis ? { historyBeforeMillis } : {}) }
  const restoredTimelineScope = useRef<string>()
  const homeModeRef = useRef(homeMode)
  useLayoutEffect(() => {
    homeModeRef.current = homeMode
  }, [homeMode])
  // Persist committed timeline content without viewport scroll coordinates so
  // entry always starts at the latest message and legacy poisoned caches self-heal.
  const captureCacheSnapshot = useCallback((): ArkmeArkoTimelineCache | undefined => {
    const value = timelineSnapshot.current
    if (!value) return undefined
    return { ...value, savedAtMillis: Date.now() }
  }, [])
  useLayoutEffect(() => {
    if (restoredTimelineScope.current === accountKey) return
    restoredTimelineScope.current = accountKey
    const cached = arkoTimelineMemory.get(accountKey)
    setMessages(cached?.messages ?? []); setSession(cached?.session)
    setHistoryCursor(cached?.historyCursor)
    setHistoryBeforeMillis(cached?.historyBeforeMillis)
    locationTargetRef.current = undefined
    const startAtBottom = shouldStartArkoEntryAtBottom({
      hasPendingOriginAnchor: hasPendingMainOriginAnchorRef.current,
    })
    pendingSnapToBottomRef.current = startAtBottom
    followTailRef.current = startAtBottom
    lastProgrammaticSnapRef.current = undefined
    pendingHistoryViewport.current = undefined
    setLoading(!cached)
  }, [accountKey])
  useLayoutEffect(() => {
    if (!accountKey) return
    return () => {
      const snapshot = captureCacheSnapshot()
      if (!snapshot) return
      arkoTimelineMemory.set(accountKey, snapshot)
      void callArkme('arko.timeline.cache', { accountScope: accountKey, value: snapshot }).catch(() => undefined)
    }
  }, [accountKey, captureCacheSnapshot])
  useLayoutEffect(() => { timelineSnapshot.current = committedTimeline })
  useEffect(() => {
    if (!accountKey) return
    // Coalesce committed page changes. Streaming and keystrokes never write snapshots.
    if (messages.some(item => item.status === 'sending')) return
    const timer = setTimeout(() => {
      const snapshot = captureCacheSnapshot()
      if (!snapshot) return
      arkoTimelineMemory.set(accountKey, snapshot)
      void callArkme('arko.timeline.cache', { accountScope: accountKey, value: snapshot }).catch(() => undefined)
    }, 700)
    return () => clearTimeout(timer)
  }, [accountKey, captureCacheSnapshot, messages, historyCursor, historyBeforeMillis, session])
  const bottomVisibility = useScrollBottomVisibility(bodyRef, recordsRef, !loading, visibleMessages)
  const measureBottom = useRef(bottomVisibility.measure)
  useLayoutEffect(() => {
    measureBottom.current = bottomVisibility.measure
  }, [bottomVisibility.measure])
  const snapBodyToBottom = useCallback((body: HTMLDivElement) => {
    lastProgrammaticSnapRef.current = snapArkoViewportToBottom(body)
    measureBottom.current()
  }, [])
  // Images and Markdown may grow after the initial commit, and both the home modal
  // viewport and the message list node can mount/swap after loading becomes false.
  // Share one ResizeObserver via stable callback refs so node swaps always rebind
  // while message appends never tear down or recreate the observer.
  const loadingRef = useRef(loading)
  useLayoutEffect(() => {
    loadingRef.current = loading
  }, [loading])
  const sizeObserverRef = useRef<ResizeObserver | null>(null)
  const ensureSizeObserver = useCallback(() => {
    if (typeof ResizeObserver === 'undefined') return null
    if (sizeObserverRef.current === null) {
      sizeObserverRef.current = new ResizeObserver(() => {
        if (loadingRef.current) return
        const body = bodyRef.current
        if (body && followTailRef.current && !historyViewRef.current) {
          snapBodyToBottom(body)
          return
        }
        measureBottom.current()
      })
    }
    return sizeObserverRef.current
  }, [snapBodyToBottom])
  useEffect(() => () => {
    sizeObserverRef.current?.disconnect()
    sizeObserverRef.current = null
  }, [])
  const attachObservedNode = useCallback(<T extends HTMLElement>(
    ref: MutableRefObject<T | null>,
    node: T | null,
  ) => {
    const prev = ref.current
    if (prev === node) return
    const observer = ensureSizeObserver()
    ref.current = node
    if (observer !== null) {
      if (prev !== null) {
        if (typeof observer.unobserve === 'function') {
          observer.unobserve(prev)
        } else {
          observer.disconnect()
          if (bodyRef.current !== null) observer.observe(bodyRef.current)
          if (recordsRef.current !== null) observer.observe(recordsRef.current)
          return
        }
      }
      if (node !== null) observer.observe(node)
    }
  }, [ensureSizeObserver])
  const setBodyNode = useCallback((node: HTMLDivElement | null) => {
    attachObservedNode(bodyRef, node)
  }, [attachObservedNode])
  const setRecordsNode = useCallback((node: HTMLUListElement | null) => {
    attachObservedNode(recordsRef, node)
  }, [attachObservedNode])
  const [sending, setSending] = useState(false)
  const [clearing, setClearing] = useState(false)
  const selectingModel = arkoModelCache.isSelecting(accountKey)
  const [cancelling, setCancelling] = useState(false)
  const [modelAnchor, setModelAnchor] = useState<HTMLButtonElement | null>(null)
  const modelButtonRef = useRef<HTMLButtonElement>(null)
  const modelDialogOpen = modelAnchor !== null
  const [modelError, setModelError] = useState('')
  const closeModelMenu = useCallback(() => setModelAnchor(null), [])
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [errorState, setErrorState] = useState<{
    message: string
    suggestModelSwitch: boolean
    source?: ArkoSurfaceErrorSource
    retryable?: boolean
  }>({
    message: '',
    suggestModelSwitch: false,
  })
  const [persistentErrors, setPersistentErrors] = useState<
    Partial<Record<PersistentArkoErrorSource, { message: string; retryable: boolean }>>
  >({})
  const activePersistentSource: PersistentArkoErrorSource | undefined = persistentErrors.session !== undefined
    ? 'session'
    : persistentErrors['pending-read'] !== undefined
      ? 'pending-read'
      : persistentErrors['model-catalog'] !== undefined
        ? 'model-catalog'
        : undefined
  const activePersistentError = activePersistentSource === undefined ? undefined : persistentErrors[activePersistentSource]
  const error = errorState.message
  const setError = useCallback((
    message: string,
    options?: { suggestModelSwitch?: boolean; source?: ArkoSurfaceErrorSource; retryable?: boolean },
  ) => {
    setErrorState({
      message,
      suggestModelSwitch: message !== '' && options?.suggestModelSwitch === true,
      ...(message !== '' && options?.source !== undefined ? { source: options.source } : {}),
      ...(message !== '' && options?.retryable === true ? { retryable: true } : {}),
    })
  }, [])
  const clearErrorSource = useCallback((source: ArkoSurfaceErrorSource) => {
    if (isPersistentArkoErrorSource(source)) {
      setPersistentErrors(current => {
        if (current[source] === undefined) return current
        const next = { ...current }
        delete next[source]
        return next
      })
    }
    setErrorState(current => current.source === source ? { message: '', suggestModelSwitch: false } : current)
  }, [])
  const reportSurfaceError = useCallback((source: ArkoSurfaceErrorSource, caught: unknown) => {
    if (isSilentArkoSurfaceError(caught)) return
    const formatted = formatArkoSurfaceError(source, caught)
    if (formatted === '') return
    const retryable = isRetryableArkoSurfaceError(caught)
    if (isPersistentArkoErrorSource(source)) {
      setPersistentErrors(current => ({
        ...current,
        [source]: { message: formatted, retryable },
      }))
      return
    }
    setError(formatted, {
      source,
      retryable,
    })
  }, [setError])
  const [retryingFeedbackError, setRetryingFeedbackError] = useState(false)
  const [retryingSession, setRetryingSession] = useState(false)
  const retryingSessionRef = useRef(false)
  const retrySeqRef = useRef(0)
  const contextEpochRef = useRef(0)
  const sessionEpochRef = useRef(0)
  const pendingTurnEpochRef = useRef(0)
  const latestRestorableHistoryItemsRef = useRef<ArkmeArkoHistoryItem[]>([])
  const sessionRetryControllerRef = useRef<AbortController>()
  useEffect(() => {
    setRetryingFeedbackError(false)
    retryingSessionRef.current = false
    setRetryingSession(false)
    setPersistentErrors({})
    latestRestorableHistoryItemsRef.current = []
    contextEpochRef.current += 1
    sessionEpochRef.current += 1
    pendingTurnEpochRef.current += 1
    return () => {
      retrySeqRef.current += 1
      retryingSessionRef.current = false
      contextEpochRef.current += 1
      sessionEpochRef.current += 1
      pendingTurnEpochRef.current += 1
      sessionRetryControllerRef.current?.abort()
    }
  }, [accountKey])
  useEffect(() => {
    if (catalog !== undefined) clearErrorSource('model-catalog')
  }, [catalog, clearErrorSource])
  const refreshModelMenu = useCallback(async () => {
    setModelError('')
    try {
      await refreshModelCatalog(true)
      clearErrorSource('model-catalog')
    } catch (caught) {
      setModelError(errorMessage(caught))
    }
  }, [clearErrorSource, refreshModelCatalog])
  const toggleModelMenu = (anchor: HTMLButtonElement) => {
    if (!modelDialogOpen) void refreshModelMenu()
    setModelAnchor(current => current === anchor ? null : anchor)
  }
  const [dismissedImageValidationKey, setDismissedImageValidationKey] = useState('')
  const imageDraft = useArkoImageDraft(profileUserId, composerDraftKey, setError)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const hasDraftContent = draft.trim() !== '' || draftSnapshot.attachments.length > 0
  useEffect(() => {
    setAddMenuOpen(false)
    setStickerPackDetailTarget(undefined)
  }, [accountKey])
  const appearanceSnap = useArkmeAppearanceTheme(accountKey)
  const [shareThemeTarget, setShareThemeTarget] = useState<{ theme: AppearanceTheme; cardLayout?: MessageCardLayout }>()
  const [stickerPackDetailTarget, setStickerPackDetailTarget] = useState<{ packId: string; packVersion?: string }>()
  const openStickerPackDetail = useCallback((packId: string, packVersion?: string) => {
    setStickerPackDetailTarget({ packId, ...(packVersion ? { packVersion } : {}) })
  }, [])
  const stickerPackLinkRenderer = useMemo(
    () => createStickerPackLinkRenderer(openStickerPackDetail),
    [openStickerPackDetail],
  )
  const [notice, setNotice] = useState('')
  const [activeRun, setActiveRun] = useState<ActiveArkoRun>()
  const activeRunRef = useRef<ActiveArkoRun | undefined>(activeRun)
  useLayoutEffect(() => {
    activeRunRef.current = activeRun
  }, [activeRun])
  const restoreActiveRunForSession = useCallback((sessionId: number, items = latestRestorableHistoryItemsRef.current) => {
    if (activeRunRef.current !== undefined || items.length === 0) return
    const restoredRun = latestActiveRun(items, sessionId)
    if (restoredRun) {
      setActiveRun(restoredRun)
      setSending(true)
    }
  }, [])
  const [pendingTurn, setPendingTurn] = useState<ArkmeArkoPendingTurn>()
  const [discardingPending, setDiscardingPending] = useState(false)
  // The pending message owns the visible send. Keep the editor document mounted
  // and unchanged so failure recovery preserves its undo/redo history.
  const imageDraftSending = sending && pendingTurn?.userId === profileUserId
    && pendingTurn !== undefined && isImageTurnDraft(draftSnapshot, pendingTurn)
  const detailTriggerRef = useRef<HTMLElement | null>(null)
  const detailBodyRef = useRef<HTMLDivElement>(null)
  const detailScope = `${authSnapshot.auth?.environment ?? ''}:${String(profileUserId)}:${String(session?.sessionId)}`
  const [linkedRecord, setLinkedRecord] = useState<{ uid: string; value?: ArkmeTimelineItem; error?: string }>()
  const [linkedOriginal, setLinkedOriginal] = useState(false)
  const linkedController = useRef<AbortController>()
  useEffect(() => { setLinkedRecord(undefined); return () => linkedController.current?.abort() }, [accountKey])
  const openLinkedRecord = async (uid: string) => {
    cancelWindowRead()
    linkedController.current?.abort(); const controller = new AbortController(); linkedController.current = controller
    setLinkedRecord({ uid }); setLinkedOriginal(false); setDetailSelection(undefined)
    try {
      const value = await callArkme<ArkmeTimelineItem>('record.app.detail', { recordUid: uid }, controller.signal)
      if (!controller.signal.aborted) setLinkedRecord({ uid, value })
    } catch (caught) { if (!controller.signal.aborted) setLinkedRecord({ uid, error: errorMessage(caught) }) }
  }
  const closeLinkedRecord = () => { linkedController.current?.abort(); setLinkedRecord(undefined) }
  const [detailSelection, setDetailSelection] = useState<{ scope: string; id: string }>()
  const detailMessage = detailSelection?.scope === detailScope
    ? visibleMessages.find(message => message.id === detailSelection.id && message.role !== 'divider')
    : undefined
  const detailActivity = detailMessage?.status === 'sending'
    ? arkoRunActivityLabel(detailMessage.runStatus) ?? '等待回复'
    : detailMessage?.status === 'error'
      ? pendingTurn?.localAssistantMessageId === detailMessage.id ? '发送结果待确认' : '消息处理失败'
      : undefined
  useEffect(() => { setDetailSelection(undefined) }, [detailScope])
  const openMessageDetail = (id: string, trigger: HTMLElement) => {
    cancelWindowRead()
    pendingSnapToBottomRef.current = false
    lastProgrammaticSnapRef.current = undefined
    followTailRef.current = false
    detailTriggerRef.current = trigger
    if (detailBodyRef.current !== null) detailBodyRef.current.scrollTop = 0
    trigger.focus({ preventScroll: true })
    setDetailSelection({ scope: detailScope, id })
  }
  const messageActionItems = useMemo<ArkmeMessageActionViewItem[]>(() => visibleMessages.flatMap(message => (
    message.role === 'divider' || ((!message.messageActionRef || !message.messageActionConversationRef) && !(message.role === 'user' && message.status === 'done' && (message.messageId ?? 0) > 0 && (message.sessionId ?? 0) > 0))
      ? []
      : [{
        id: message.id,
        actionRef: message.messageActionRef ?? '',
        conversationRef: message.messageActionConversationRef ?? `arko:${message.sessionId}`,
        ...(message.role === 'user' && message.status === 'done' && (message.messageId ?? 0) > 0 && (message.sessionId ?? 0) > 0 ? { worldOrigin: { kind: 'arko' as const, sourceRef: `arko:${message.sessionId}`, itemUid: message.id, sessionId: message.sessionId!, messageId: message.messageId! } } : {}),
        copyText: arkmeEmojiPlainText(message.text),
        copyLinkAvailable: message.copyLinkAvailable === true,
        forwardAvailable: message.forwardAvailable === true,
      }]
  )), [visibleMessages])
  const messageSelectionItems = useMemo(() => visibleMessages.filter(message => message.role !== 'divider').map(message => ({ id: message.id, copyText: arkmeEmojiPlainText(message.text) })), [visibleMessages])
  const messageSelectionScope = profileUserId === undefined ? 'anonymous' : `user:${String(profileUserId)}:session:${String(session?.sessionId ?? 0)}`
  const deletionScope = `${accountKey}:${messageSelectionScope}`
  const [deletionRequest, setDeletionRequest] = useState<{ scope: string; ids: readonly string[]; refs: string[] }>()
  const [screenshotActions, setScreenshotActions] = useState<Record<string, DesktopPendingScreenshotAction>>({})
  useEffect(() => { setScreenshotActions({}) }, [accountKey])
  const deletionCandidates = useMemo(() => new Set(visibleMessages.filter(message => message.role !== 'divider'
    // User history can retain its initial queued status after the assistant completes.
    && message.status !== 'sending' && (message.role !== 'assistant' || !isActiveRunStatus(message.runStatus))
    && message.id !== pendingTurn?.localUserMessageId && message.id !== pendingTurn?.localAssistantMessageId
    && !!message.messageRef && !lifecycle.get(`${message.sessionId}:${message.messageId}`)?.deleteBlockedReason
    && (message.messageId ?? 0) > 0 && (message.sessionId ?? 0) > 0).map(message => message.id)), [visibleMessages, pendingTurn, lifecycle])
  useEffect(() => { setDeletionRequest(undefined) }, [deletionScope])
  const markSourceRef = accountKey === undefined ? undefined : `arko:${accountKey}`
  const messageMarks = useMessageUnderlines(`${accountKey}:arko`, markSourceRef, profileUserId, arkoMessageMarkTransport)
  const messageActions = useArkmeMessageActions({
    scopeKey: messageSelectionScope,
    selectionItems: messageSelectionItems,
    items: messageActionItems,
    deleteSelection: {
      disabledReason: items => items.length > 100 ? tr('每次最多删除 100 条消息')
        : items.some(item => !deletionCandidates.has(item.id)) ? tr('所选消息仍在生成或发送结果待确认，请完成后再删除') : undefined,
      onRequest: items => setDeletionRequest({ scope: deletionScope, ids: items.map(item => item.id), refs: items.map(item => visibleMessages.find(message => message.id === item.id)!.messageRef!) }),
    },
  })

  useEffect(() => {
    if (messageActions.selecting) setDetailSelection(undefined)
  }, [messageActions.selecting])

  const scrollToBottom = useCallback(() => {
    if (typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(() => {
      if (!historyViewRef.current && followTailRef.current && bodyRef.current !== null) {
        snapBodyToBottom(bodyRef.current)
        return
      }
      measureBottom.current()
    })
  }, [snapBodyToBottom])

  const selfProfileRevision = useProfileRevision()
  useEffect(() => {
    if (!accountKey || selfProfileRevision === 0) return
    const controller = new AbortController()
    void callArkme<ArkmeUserProfileSnapshot>('user.profile', undefined, controller.signal, { priority: 'background' })
      .then(value => { if (!controller.signal.aborted && value.profile !== null) setUserProfile(value.profile) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [accountKey, selfProfileRevision])

  useEffect(() => {
    arkmeArkoProfileStore.activateUser(profileUserId, profileEnvironment)
    arkmeArkoConversationPreviewStore.activateUser(profileUserId)
  }, [profileEnvironment, profileUserId])

  useEffect(() => {
    if (profileUserId === undefined) return
    arkmeArkoConversationPreviewStore.setLatestFromSurface(profileUserId, messages
      .filter(message => message.role !== 'divider' && (!lifecycle.has(`${message.sessionId}:${message.messageId}`) || lifecycle.get(`${message.sessionId}:${message.messageId}`)?.state === 'active'))
      .map(message => {
        const reportPreview = formatArkoWorkroomReportPreview(message.workroomReport)
        const bodyText = normalizePreviewDisplayText(message.text, { isMarkdown: true, maxLength: 300 })
        const mediaMarker = formatContentBlocksMediaMarker(message.contentBlocks)
        return {
          key: message.id,
          text: reportPreview ?? combineMediaPreviewPrefix(mediaMarker, bodyText),
          ...(message.messageId === undefined ? {} : { messageId: message.messageId }),
          ...(message.createdAtMillis === undefined ? {} : { createdAtMillis: message.createdAtMillis }),
        }
      }))
  }, [messages, profileUserId, lifecycle])

  useEffect(() => {
    const pendingEpoch = ++pendingTurnEpochRef.current
    if (profileUserId === undefined) {
      setPendingTurn(undefined)
      return
    }
    let active=true
    void readArkoPendingTurn(profileUserId).then(restored=>{
    if (!active || pendingTurnEpochRef.current !== pendingEpoch) return
    setPendingTurn(restored)
    clearErrorSource('pending-read')
    if (restored === undefined) return
    setMessages(current => {
      if (current.some(item => item.id === restored.localAssistantMessageId)) return current
      const restoredBlocks = [
        ...(restored.images ?? []).map(localFileBlock),
        ...(restored.inputFile ? [localFileBlock(restored.inputFile)] : []),
      ]
      return [...current, {
        id: restored.localUserMessageId,
        sessionId: restored.sessionId,
        role: 'user',
        text: restored.text,
        ...(restoredBlocks.length > 0 ? { contentBlocks: restoredBlocks } : {}),
        status: 'done',
        createdAtMillis: restored.createdAtMillis,
      }, {
        id: restored.localAssistantMessageId,
        sessionId: restored.sessionId,
        role: 'assistant',
        text: '',
        status: 'error',
        createdAtMillis: restored.createdAtMillis + 1,
      }]
    })
    scrollToBottom()
    }).catch(caught=>{ if (active && pendingTurnEpochRef.current === pendingEpoch) reportSurfaceError('pending-read', caught) })
    return ()=>{active=false}
  }, [clearErrorSource, profileUserId, reportSurfaceError, scrollToBottom])

  useEffect(() => {
    if (!accountKey) return
    const controller = new AbortController()
    const contextEpoch = contextEpochRef.current
    const sessionEpoch = ++sessionEpochRef.current
    sessionRetryControllerRef.current?.abort()
    latestRestorableHistoryItemsRef.current = []
    setError(''); setHistoryError(''); setDismissedImageValidationKey('')
    void (async () => {
      let cached = arkoTimelineMemory.get(accountKey)
      if (!cached) {
        cached = parseArkoTimelineCache(await callArkme<unknown>('arko.timeline.cache', { accountScope: accountKey }, controller.signal).catch(() => undefined))
        if (controller.signal.aborted) return
        if (cached) {
          const cachedMessages = cached.messages
          arkoTimelineMemory.set(accountKey, cached)
          setMessages(current => mergeCachedMessages(current, cachedMessages))
          if (sessionEpochRef.current === sessionEpoch) {
            sessionIdRef.current = cached.session?.sessionId
            setSession(cached.session)
          }
          setHistoryCursor(cached.historyCursor)
          setHistoryBeforeMillis(cached.historyBeforeMillis)
          setLoading(false)
        }
      }
      const latestAt = Math.max(0, ...(cached?.messages ?? []).map(item => item.orderAtMillis ?? item.createdAtMillis ?? 0))
      const sessionRead = callArkme<ArkmeArkoSession>('arko.session', undefined, controller.signal)
      let fellBackToLatest = false
      const historyRead = latestAt > 0
        ? callArkme<ArkmeArkoMessagePage>('arko.messages', { startAtMillis: latestAt, direction: 'asc', limit: 50 }, controller.signal)
        : readLatestArkoMessages(controller.signal)
      const applyHistory = historyRead.catch(caught => {
        if (latestAt > 0 && isExpiredArkoCursorError(caught)) {
          fellBackToLatest = true
          return readLatestArkoMessages(controller.signal)
        }
        throw caught
      }).then(async first => {
        let page = first, cursor: string | undefined
        const visited = new Set<string>()
        const collectedItems: ArkmeArkoHistoryItem[] = []
        do {
          if (controller.signal.aborted) return
          if (!followTailRef.current && !pendingSnapToBottomRef.current && bodyRef.current) {
            pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
          }
          collectedItems.push(...page.items)
          setMessages(current => mergeHistory(current, page.items)); setLoading(false)
          if (!cached?.messages.length || fellBackToLatest) { setHistoryCursor(first.nextCursor); setHistoryBeforeMillis(undefined) }
          if (page.items.length > 0 && followTailRef.current) scrollToBottom()
          cursor = latestAt > 0 && !fellBackToLatest && page.hasMore ? page.nextCursor : undefined
          if (cursor) { if (visited.has(cursor) || visited.size >= 100) throw new Error('Arko history cursor did not advance'); visited.add(cursor)
            page = await callArkme<ArkmeArkoMessagePage>('arko.messages', { cursor, startAtMillis: latestAt, direction: 'asc', limit: 50 }, controller.signal) }
        } while (cursor)
        setHistoryError('')
        if (contextEpochRef.current === contextEpoch) {
          latestRestorableHistoryItemsRef.current = collectedItems
        }
        const restoredSession = await sessionRead.catch(() => undefined)
        if (controller.signal.aborted || contextEpochRef.current !== contextEpoch) return
        const resolvedSessionId = (sessionEpochRef.current === sessionEpoch ? restoredSession?.sessionId : undefined)
          ?? sessionIdRef.current
        if (resolvedSessionId !== undefined) {
          restoreActiveRunForSession(resolvedSessionId, collectedItems)
        }
        if (!cached && followTailRef.current) scrollToBottom()
      }).catch(caught => {
        if (!controller.signal.aborted) {
          setHistoryErrorKind('latest')
          setHistoryError(tr('加载 Arko 对话记录失败：{v0}', { v0: errorMessage(caught) }))
        }
      })
      const applySession = sessionRead.then(value => {
        if (!controller.signal.aborted && sessionEpochRef.current === sessionEpoch) {
          sessionIdRef.current = value.sessionId
          setSession(value)
          clearErrorSource('session')
          restoreActiveRunForSession(value.sessionId)
        }
      }).catch(caught => {
        if (!controller.signal.aborted && sessionEpochRef.current === sessionEpoch) {
          reportSurfaceError('session', caught)
        }
      })
      const profileStartedAt = Date.now()
      const profileRead = callArkme<ArkmeArkoProfile>('arko.profile', undefined, controller.signal).then(value => { if (!controller.signal.aborted && profileUserId !== undefined) arkmeArkoProfileStore.setProfile(profileUserId, value, { environment: profileEnvironment, observedAt: profileStartedAt }) })
      const userRead = callArkme<ArkmeUserProfileSnapshot>('user.profile', undefined, controller.signal).then(async value => value.profile ? value : callArkme<ArkmeUserProfileSnapshot>('user.profile.refresh', undefined, controller.signal)).then(value => { if (!controller.signal.aborted) setUserProfile(value.profile) })
      await Promise.allSettled([applyHistory, applySession, profileRead, userRead])
    })().finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [accountKey, clearErrorSource, profileUserId, reportSurfaceError, restoreActiveRunForSession, scrollToBottom])

  const refreshLatestMessagesIncremental = useCallback(async (signal: AbortSignal, options?: { fullTail?: boolean }) => {
    if (!accountKey) return
    const loaded = timelineSnapshot.current?.messages ?? []
    const latestAt = Math.max(
      0,
      ...loaded
        .filter(item => item.role !== 'divider' && (item.messageId ?? 0) > 0)
        .map(item => item.orderAtMillis ?? item.createdAtMillis ?? 0),
    )
    if (latestAt <= 0 || options?.fullTail === true) {
      const page = await readLatestArkoMessages(signal)
      if (signal.aborted || accountKeyRef.current !== accountKey) return
      setMessages(current => {
        const merged = mergeHistory(current, page.items)
        if (merged.length > current.length) scrollToBottom()
        return merged
      })
      return
    }
    const collected: ArkmeArkoHistoryItem[] = []
    const visitedCursors = new Set<string>()
    let cursor: string | undefined
    const startAtMillis = Math.max(0, latestAt - 2_000)
    for (let pageCount = 0; pageCount < 5; pageCount += 1) {
      const page = await callArkme<ArkmeArkoMessagePage>('arko.messages', {
        startAtMillis,
        direction: 'asc',
        limit: 50,
        ...(cursor === undefined ? {} : { cursor }),
      }, signal)
      if (signal.aborted || accountKeyRef.current !== accountKey) return
      collected.push(...page.items)
      if (!page.hasMore || !page.nextCursor || visitedCursors.has(page.nextCursor)) break
      visitedCursors.add(page.nextCursor)
      cursor = page.nextCursor
    }
    if (signal.aborted || accountKeyRef.current !== accountKey || collected.length === 0) return
    setMessages(current => {
      const merged = mergeHistory(current, collected)
      if (merged.length > current.length) scrollToBottom()
      return merged
    })
  }, [accountKey, scrollToBottom])

  useEffect(() => {
    if (!accountKey) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let dirty = false
    let needFullTail = false
    const scheduleSync = (delayMs: number) => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        void runSync()
      }, delayMs)
    }
    const runSync = async () => {
      if (inFlight || controller.signal.aborted) return
      inFlight = true
      dirty = false
      const fullTail = needFullTail
      needFullTail = false
      try {
        await Promise.allSettled([
          refreshLatestMessagesIncremental(controller.signal, { fullTail }),
          arkoWorkroomsStore.refresh(accountKey, { silent: true }),
        ])
      } finally {
        inFlight = false
        if (dirty && !controller.signal.aborted) {
          scheduleSync(250)
        }
      }
    }
    const unsubscribe = subscribeThoughtInvalidation(change => {
      if (change.accountScope !== accountKey) return
      const isGeneralReconcile = !change.sourceKey && !change.thoughtReplyRootUid && !change.stream && !change.workroom
      if (!change.workroom && !isGeneralReconcile) return
      dirty = true
      if (isGeneralReconcile) needFullTail = true
      scheduleSync(180)
    })
    return () => {
      controller.abort()
      unsubscribe()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [accountKey, refreshLatestMessagesIncremental])

  const lifecycleHistoryRef = useRef({ accountKey, generation: lifecycleGeneration, allMessages, historyWindow })
  useLayoutEffect(() => {
    lifecycleHistoryRef.current = { ...lifecycleHistoryRef.current, allMessages, historyWindow }
  }, [allMessages, historyWindow])
  useEffect(() => {
    const previous = lifecycleHistoryRef.current
    lifecycleHistoryRef.current = { ...previous, accountKey, generation: lifecycleGeneration }
    if (!accountKey || previous.accountKey !== accountKey || previous.generation === lifecycleGeneration) return
    const controller = new AbortController()
    const ordered = previous.allMessages.map(item => item.orderAtMillis ?? item.createdAtMillis).filter((at): at is number => at !== undefined && at > 0)
    void (async () => {
      let cursor: string | undefined
      const visitedCursors = new Set<string>()
      const interval = ordered.reduce((range, at) => ({ start: Math.min(range.start, at), end: Math.max(range.end, at) }), { start: Infinity, end: 0 })
      // A single revision may restore messages absent from the original pages.
      // Read only the loaded interval, with the same bounded pages and abort owner.
      do {
        const page: ArkmeArkoMessagePage = await callArkme('arko.messages', { limit: 100, direction: ordered.length ? 'asc' : 'desc',
          ...(ordered.length ? { startAtMillis: interval.start, endAtMillis: interval.end + 1 } : {}),
          ...(cursor ? { cursor } : {}) }, controller.signal)
        if (controller.signal.aborted) return
        if (previous.historyWindow) setHistoryWindow(current => current ? { ...current, items: [...new Map([...current.items, ...page.items].map(item => [item.messageId, item])).values()].sort((a,b) => (a.orderAtMillis ?? a.createdAtMillis) - (b.orderAtMillis ?? b.createdAtMillis) || a.messageId - b.messageId) } : current)
        else setMessages(current => mergeHistory(current, page.items))
        cursor = page.hasMore ? page.nextCursor : undefined
        if (cursor) {
          if (visitedCursors.has(cursor)) throw new Error('Arko history cursor did not advance')
          visitedCursors.add(cursor)
        }
        // The no-history case needs only the latest bounded page.
        if (!ordered.length) break
      } while (cursor && !controller.signal.aborted)
    })().catch(() => undefined)
    return () => controller.abort()
  }, [accountKey, lifecycleGeneration])

  useEffect(() => {
    if (activeRun === undefined) return
    const controller = new AbortController()
    const seenPollingNoticeKeys = new Set<string>()
    const publishPollingNotice = (key: string, message: string) => {
      if (seenPollingNoticeKeys.has(key)) return
      seenPollingNoticeKeys.add(key)
      setNotice(message)
    }
    let consecutiveFailures = 0
    const finishRun = async (knownHistory?: ArkmeArkoMessagePage): Promise<void> => {
      const profileStartedAt = Date.now()
      const [historyResult, profileResult] = await Promise.allSettled([
        knownHistory === undefined
          ? readLatestArkoMessages(controller.signal)
          : Promise.resolve(knownHistory),
        callArkme<ArkmeArkoProfile>('arko.profile', undefined, controller.signal),
      ])
      if (controller.signal.aborted) return
      if (historyResult.status === 'fulfilled') {
        setMessages(current => mergeHistory(current, historyResult.value.items))
        setHistoryCursor(historyResult.value.nextCursor)
        setHistoryError('')
        scrollToBottom()
      } else {
        setHistoryErrorKind('latest')
        setHistoryError(tr("刷新 Arko 对话记录失败：{v0}", { v0: errorMessage(historyResult.reason) }))
      }
      if (profileResult.status === 'fulfilled' && profileUserId !== undefined) {
        arkmeArkoProfileStore.setProfile(profileUserId, profileResult.value, { environment: profileEnvironment, observedAt: profileStartedAt })
      }
      setScreenshotActions(prev => {
        const entries = Object.entries(prev).filter(([, act]) => act.runUid !== activeRun.runUid)
        return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
      })
      setActiveRun(current => current?.runUid === activeRun.runUid ? undefined : current)
      setSending(false)
      if (accountKey) {
        void arkoWorkroomsStore.refresh(accountKey, { silent: true })
      }
      if (homeMode) {
        setHomePostRunSyncUntil(Date.now() + 25_000)
      }
    }
    const poll = async (): Promise<void> => {
      if (!await abortableSleep(1_200, controller.signal)) return
      while (!controller.signal.aborted) {
        try {
          const status = await callArkme<ArkmeArkoRunStatus>('arko.run.status', {
            sessionId: activeRun.sessionId,
            runUid: activeRun.runUid,
          }, controller.signal)
          if (controller.signal.aborted) return
          consecutiveFailures = 0
          const assistantId = status.surfaceAssistantMsgId || activeRun.assistantMsgId
          const screenshotAction = parseDesktopScreenshotActionFromRaw(
            status.clientAction as Record<string, unknown> | undefined,
            {
              sessionId: activeRun.sessionId,
              assistantMsgId: assistantId,
              runUid: activeRun.runUid,
            },
          )
          if (screenshotAction) {
            const key = `${String(activeRun.sessionId)}:${String(assistantId)}`
            setScreenshotActions(prev => prev[key]?.actionUid === screenshotAction.actionUid ? prev : { ...prev, [key]: screenshotAction })
            setNotice('')
          } else if (status.status === 'waiting_tool') {
            const actionUid = String((status.clientAction as { action_uid?: unknown } | undefined)?.action_uid ?? '')
            if (status.clientAction && status.clientAction.kind === 'client.appearance.theme_preview.v1') {
              publishPollingNotice(`${activeRun.runUid}:${assistantId}:theme_preview:${actionUid}`, tr('Arko 正在生成桌面外观主题预览…'))
              void handleArkoAppearanceClientAction({
                sessionId: activeRun.sessionId,
                assistantMsgId: assistantId,
                runUid: activeRun.runUid,
                clientAction: status.clientAction,
              }).then(ok => {
                if (!controller.signal.aborted && ok) setNotice('')
              })
            } else if (status.clientAction && status.clientAction.kind === ARKO_CALL_START_CLIENT_ACTION_KIND) {
              publishPollingNotice(`${activeRun.runUid}:${assistantId}:call_start:${actionUid}`, tr('Arko 正在为你发起通话…'))
              void handleArkoCallStartClientAction({
                sessionId: activeRun.sessionId,
                assistantMsgId: assistantId,
                runUid: activeRun.runUid,
                clientAction: status.clientAction,
              }).then(ok => {
                if (controller.signal.aborted) return
                if (ok) setNotice('')
                else publishPollingNotice(`${activeRun.runUid}:${assistantId}:call_start_failed:${actionUid}`, tr('发起通话未完成，请查看 Arko 回复或稍后重试'))
              })
            } else {
              const actionKind = String((status.clientAction as { kind?: unknown } | undefined)?.kind ?? '')
              publishPollingNotice(`${activeRun.runUid}:${assistantId}:unsupported:${actionKind}:${actionUid}`, '当前任务需要 DSH 尚未支持的客户端操作，可以停止任务后换一种方式重试')
            }
          }
          setMessages(current => current.map(item => item.assistantMsgId === activeRun.assistantMsgId ? {
            ...item,
            runStatus: status.status,
            status: isActiveRunStatus(status.status) ? 'sending' : status.status === 'failed' ? 'error' : 'done',
          } : item))
          if (!isActiveRunStatus(status.status)) {
            await finishRun()
            return
          }
        } catch {
          if (controller.signal.aborted) return
          consecutiveFailures += 1
          try {
            const history = await readLatestArkoMessages(controller.signal)
            if (controller.signal.aborted) return
            if (arkoHistoryHasTerminalRun(
              history.items,
              activeRun.sessionId,
              activeRun.assistantMsgId,
              activeRun.runUid,
            )) {
              await finishRun(history)
              return
            }
          } catch {
            if (controller.signal.aborted) return
          }
        }
        const retryDelay = consecutiveFailures === 0
          ? 1_200
          : Math.min(10_000, 1_200 * (2 ** Math.min(consecutiveFailures - 1, 3)))
        if (!await abortableSleep(retryDelay, controller.signal)) return
      }
    }
    void poll()
    return () => { controller.abort() }
  }, [activeRun, profileUserId, scrollToBottom])

  const canLoadEarlierMessages = historyCursor !== undefined || historyBeforeMillis !== undefined

  const loadEarlier = useCallback(async (forceBoundaryFallback = false) => {
    if ((!canLoadEarlierMessages && !forceBoundaryFallback) || historyLoadInFlightRef.current) return
    historyLoadInFlightRef.current = true
    setHistoryLoading(true)
    const controller = new AbortController(); historyController.current = controller
    try {
      const oldestMessageMillis = (): number | undefined => {
        const oldest = Math.min(...messages
          .filter(item => item.role !== 'divider')
          .map(item => item.orderAtMillis ?? item.createdAtMillis ?? Infinity))
        return Number.isFinite(oldest) && oldest > 0 ? oldest : undefined
      }
      let messageBoundary = historyBeforeMillis
      const useCursor = !forceBoundaryFallback && historyCursor !== undefined
      const queryEarlierByBoundary = (preferExistingBoundary: boolean) => {
        const oldest = oldestMessageMillis()
        // History time range is half-open [start_at, end_at), so oldest + 1 preserves
        // any unloaded same-millisecond siblings and mergeHistory deduplicates loaded items.
        const inclusiveBoundary = oldest !== undefined ? Math.min(oldest + 1, 253_402_300_799_000) : undefined
        const boundary = preferExistingBoundary && historyBeforeMillis !== undefined
          ? historyBeforeMillis
          : (inclusiveBoundary ?? historyBeforeMillis)
        messageBoundary = boundary
        return callArkme<ArkmeArkoMessagePage>('arko.messages', {
          limit: 50,
          ...(boundary !== undefined ? { endAtMillis: boundary } : {}),
        }, controller.signal)
      }
      const messageRead = useCursor || messageBoundary !== undefined || forceBoundaryFallback
        ? (useCursor
          ? callArkme<ArkmeArkoMessagePage>('arko.messages', {
            limit: 50,
            cursor: historyCursor!,
            ...(messageBoundary !== undefined ? { endAtMillis: messageBoundary } : {}),
          }, controller.signal).catch(caught => {
            if (!isExpiredArkoCursorError(caught)) throw caught
            return queryEarlierByBoundary(false)
          })
          : queryEarlierByBoundary(!forceBoundaryFallback))
        : Promise.resolve(undefined)
      const page = await messageRead
      if (controller.signal.aborted) return
      if (!historyViewRef.current && bodyRef.current) pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
      if (page) {
        setMessages(current => mergeHistory(current, page.items))
        setHistoryCursor(page.hasMore ? page.nextCursor : undefined)
        setHistoryBeforeMillis(page.hasMore ? messageBoundary : undefined)
      }
      setHistoryError('')
    } catch (caught) {
      if (controller.signal.aborted) return
      setHistoryErrorKind('earlier')
      setHistoryError(tr("加载更早的 Arko 对话记录失败：{v0}", { v0: errorMessage(caught) }))
    } finally {
      historyLoadInFlightRef.current = false
      setHistoryLoading(false)
    }
  }, [canLoadEarlierMessages, historyCursor, historyBeforeMillis, messages])

  const earlierSentinelActive = !homeMode
    && historyWindow === undefined
    && !loading
    && !historyLoading
    && historyError === ''
    && canLoadEarlierMessages
  const earlierLoadTriggerRef = useRef({
    active: earlierSentinelActive,
    load: () => { void loadEarlier() },
  })
  useLayoutEffect(() => {
    earlierLoadTriggerRef.current = {
      active: earlierSentinelActive,
      load: () => { void loadEarlier() },
    }
  }, [earlierSentinelActive, loadEarlier])
  const maybeTriggerEarlierLoad = useCallback((root: HTMLElement) => {
    const trigger = earlierLoadTriggerRef.current
    if (!trigger.active || historyLoadInFlightRef.current || !historySentinelIntersectingRef.current) return
    if (!shouldAllowArkoEarlierSentinel({
      metrics: readArkoScrollMetrics(root),
      followTail: followTailRef.current,
      pendingBottomSnap: pendingSnapToBottomRef.current,
    })) {
      return
    }
    trigger.load()
  }, [])

  useEffect(() => {
    const root = bodyRef.current
    const sentinel = historySentinelRef.current
    historySentinelIntersectingRef.current = false
    if (!earlierSentinelActive || root === null || sentinel === null) return
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1]
      const intersecting = entry?.isIntersecting === true
      historySentinelIntersectingRef.current = intersecting
      if (intersecting) maybeTriggerEarlierLoad(root)
    }, { root, rootMargin: '120px 0px 0px' })
    observer.observe(sentinel)
    return () => {
      historySentinelIntersectingRef.current = false
      observer.disconnect()
    }
  }, [earlierSentinelActive, maybeTriggerEarlierLoad])

  const pageWindow = async (direction: 'asc' | 'desc') => {
    const current = historyWindow
    const cursor = direction === 'desc' ? current?.beforeCursor : current?.afterCursor
    if (!current || !cursor || windowLoading) return
    windowController.current?.abort()
    const controller = new AbortController(); windowController.current = controller
    setWindowLoading(true); setWindowError(undefined)
    try {
      const page = await callArkme<ArkmeArkoMessagePage>('arko.messages', { cursor, direction, limit: 50 }, controller.signal)
      if (controller.signal.aborted) return
      const items = page.items.length ? page.items : current.items
      const next: ArkmeArkoContextWindow = { ...current, items, hasBefore: direction === 'desc' ? page.hasMore : page.items.length > 0 || current.hasBefore, hasAfter: direction === 'asc' ? page.hasMore : page.items.length > 0 || current.hasAfter }
      if (direction === 'desc') {
        if (page.nextCursor) next.beforeCursor = page.nextCursor; else delete next.beforeCursor
        if (page.afterCursor) next.afterCursor = page.afterCursor
      } else {
        if (page.nextCursor) next.afterCursor = page.nextCursor; else delete next.afterCursor
        if (page.beforeCursor) next.beforeCursor = page.beforeCursor
      }
      setHistoryWindow(next)
      setLocationTarget(undefined)
      if (bodyRef.current) bodyRef.current.scrollTop = 0
    } catch (caught) { if (!controller.signal.aborted) setWindowError({ direction, message: errorMessage(caught) }) }
    finally { if (!controller.signal.aborted) setWindowLoading(false) }
  }

  const returnToLatest = async () => {
    if (historyViewRef.current) {
      cancelWindowRead()
      const controller = new AbortController(); windowController.current = controller
      const page = await readLatestArkoMessages(controller.signal)
      controller.signal.throwIfAborted()
      if (page) {
        followTailRef.current = true
        pendingSnapToBottomRef.current = true
        setMessages(current => mergeHistory(current, page.items))
        setHistoryCursor(page.nextCursor)
        setHistoryBeforeMillis(undefined)
      }

      setHistoryError('')
      // The historical DOM is still mounted here. Own the next layout before
      // its scroll events can turn off latest-follow or paint the old position.
      returningToLatest.current = true
      pendingSnapToBottomRef.current = true
      setHistoryWindow(undefined)
      setLocationTarget(undefined)
      historyViewRef.current = false
    } else if (bodyRef.current) {
      pendingSnapToBottomRef.current = false
      followTailRef.current = true
      snapBodyToBottom(bodyRef.current)
    }
    pendingHistoryViewport.current = undefined
    followTailRef.current = true
  }

  const retryHistory = useCallback(async () => {
    if (historyLoading) return
    const contextEpoch = contextEpochRef.current
    setHistoryLoading(true)
    setHistoryError('')
    const controller = new AbortController(); historyController.current = controller
    try {
      const page = await readLatestArkoMessages(controller.signal)
      if (controller.signal.aborted || contextEpochRef.current !== contextEpoch) return
      if (page) {
        if (!followTailRef.current && !pendingSnapToBottomRef.current && bodyRef.current) {
          pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
        }
        setMessages(current => mergeHistory(current, page.items))
        setHistoryCursor(page.nextCursor)
        setHistoryBeforeMillis(undefined)
        latestRestorableHistoryItemsRef.current = page.items
      }

      if (followTailRef.current) scrollToBottom()
      const resolvedSessionId = sessionIdRef.current ?? session?.sessionId
      if (resolvedSessionId !== undefined && page) {
        restoreActiveRunForSession(resolvedSessionId, page.items)
      }
    } catch (caught) {
      if (!controller.signal.aborted && contextEpochRef.current === contextEpoch) {
        setHistoryErrorKind('latest')
        setHistoryError(tr("加载 Arko 对话记录失败：{v0}", { v0: errorMessage(caught) }))
      }
    } finally {
      setHistoryLoading(false)
    }
  }, [historyLoading, restoreActiveRunForSession, scrollToBottom, session])

  const submitTurn = useCallback(async (turn: ArkmeArkoPendingTurn, options?: { fromSend?: boolean }) => {
    if (sending || activeRun !== undefined || discardingPending || (!options?.fromSend && (preparingTurn || sendInFlightRef.current))) return
    let handedOffToPolling = false
    setSending(true)
    setError('')
    setNotice('')
    const stillCurrent = () => {
      const auth = arkmeAuthStore.getSnapshot().auth
      return auth?.status === 'authenticated' && auth.userId === turn.userId
        && `${auth.environment}:${auth.userId}` === accountKey
    }
    setMessages(current => current.map(item => item.id === turn.localAssistantMessageId
      ? { ...item, text: '', status: 'sending', runStatus: 'accepted' }
      : item))
    try {
      const askStartedAt = Date.now()
      const result = await callArkme<ArkmeArkoAskResult>('arko.ask', {
        text: turn.text,
        sessionId: turn.sessionId,
        clientTurnUid: turn.clientTurnUid,
        waitSeconds: 1,
        expectedUserId: turn.userId,
        ...(turn.images === undefined ? {} : { imageFileRefs: turn.images.map(file => file.fileRef) }),
        ...(turn.inputFile === undefined ? {} : { inputFileRef: turn.inputFile.fileRef }),
        ...(turn.modelRouteKey === undefined ? {} : { modelRouteKey: turn.modelRouteKey }),
        ...(turn.replyToRunUid === undefined ? {} : { replyToRunUid: turn.replyToRunUid }),
        ...(turn.replyToAssistantMsgId === undefined ? {} : { replyToAssistantMsgId: turn.replyToAssistantMsgId }),
        ...(turn.thinkingMode === undefined ? {} : { thinkingMode: turn.thinkingMode }),
        ...(turn.executionMode === undefined ? {} : { executionMode: turn.executionMode }),
        ...(turn.selfRuntimeRef === undefined ? {} : { selfRuntimeRef: turn.selfRuntimeRef }),
        ...(turn.localEngineState === undefined ? {} : { localEngineState: turn.localEngineState }),
        ...(turn.executionModesSupported === undefined ? {} : { executionModesSupported: turn.executionModesSupported }),
      })
      if (!stillCurrent()) return
      if (turn.images?.length || turn.inputFile !== undefined) {
        const key = arkmeArkoComposerDraftKey(turn.userId)
        const current = arkmeComposerDraftStore.get(key)
        if (isImageTurnDraft(current, turn)) {
          arkmeComposerDraftStore.clear(key)
        }
      }
      pendingTurnEpochRef.current += 1
      setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
      if (result.sessionId > 0) {
        sessionEpochRef.current += 1
        sessionRetryControllerRef.current?.abort()
        sessionIdRef.current = result.sessionId
        setSession(current => current === undefined
          ? { sessionId: result.sessionId, name: arkoPresentationName(result.profile), created: false }
          : { ...current, sessionId: result.sessionId })
        clearErrorSource('session')
      }
      if (result.profile !== undefined && profileUserId !== undefined) {
        arkmeArkoProfileStore.setProfile(profileUserId, result.profile, { environment: profileEnvironment, observedAt: askStartedAt })
      }
      const runStatus = result.run?.status ?? result.status
      const runActive = isActiveRunStatus(runStatus)
      const hasVisibleReasoning = result.reasoning.trim() !== ''
        && (runActive || !isActivityPlaceholderText(result.reasoning))
      setMessages(current => mergeHistory(current.map(item => item.id === turn.localUserMessageId ? {
        ...item,
        id: `history:${String(result.userMsgId)}`,
        messageId: result.userMsgId,
        sessionId: result.sessionId,
      } : item.id === turn.localAssistantMessageId ? {
        id: `history:${String(result.assistantMsgId)}`,
        messageId: result.assistantMsgId,
        sessionId: result.sessionId,
        role: 'assistant',
        text: resultText(result),
        status: runActive ? 'sending' : result.errorMessage === undefined ? 'done' : 'error',
        assistantMsgId: result.assistantMsgId,
        ...(item.createdAtMillis === undefined ? {} : { createdAtMillis: item.createdAtMillis }),
        ...(hasVisibleReasoning ? { reasoning: result.reasoning } : {}),
        ...(result.runUid === undefined ? {} : { runUid: result.runUid }),
        runStatus,
      } : item), []))
      setDetailSelection(current => {
        if (current?.scope !== detailScope) return current
        if (current.id === turn.localUserMessageId) return { ...current, id: `history:${String(result.userMsgId)}` }
        if (current.id === turn.localAssistantMessageId) return { ...current, id: `history:${String(result.assistantMsgId)}` }
        return current
      })
      if (runActive && result.runUid !== undefined) {
        handedOffToPolling = true
        const inlineShot = parseDesktopScreenshotActionFromRaw(
          result.run?.clientAction as Record<string, unknown> | undefined,
          {
            sessionId: result.sessionId,
            assistantMsgId: result.assistantMsgId,
            runUid: result.runUid,
          },
        )
        if (inlineShot) {
          const key = `${String(result.sessionId)}:${String(result.assistantMsgId)}`
          setScreenshotActions(prev => ({ ...prev, [key]: inlineShot }))
        }
        setActiveRun({
          sessionId: result.sessionId,
          assistantMsgId: result.assistantMsgId,
          runUid: result.runUid,
        })
      } else if (!runActive) {
        // Synchronous replies never enter finishRun. Acquire the same authoritative
        // history references without blocking the composer or moving the viewport.
        void callArkme<ArkmeArkoMessagePage>('arko.messages', { limit: 50 }).then(page => {
          if (!stillCurrent()) return
          const completed = new Map(page.items.filter(item => item.sessionId === result.sessionId
            && [result.userMsgId, result.assistantMsgId].includes(item.messageId))
            .map(item => [`history:${item.messageId}`, historyMessage(item)]))
          setMessages(current => current.map(item => completed.get(item.id) ?? item))
        }).catch(caught => {
          if (stillCurrent()) setHistoryError(tr("加载 Arko 对话记录失败：{v0}", { v0: errorMessage(caught) }))
        })
        if (accountKey) {
          void arkoWorkroomsStore.refresh(accountKey, { silent: true })
        }
        if (homeMode) {
          setHomePostRunSyncUntil(Date.now() + 25_000)
        }
      }
    } catch (caught) {
      if (!stillCurrent()) return
      const message = errorMessage(caught)
      const retryable = !(caught instanceof ArkmeClientError) || caught.body.retryable
      if (retryable) {
        pendingTurnEpochRef.current += 1
        setPendingTurn(turn)
        await writeArkoPendingTurn(turn)
        setError(`Arko 发送结果暂未确认：${message}。请重试确认，系统会复用同一次请求，不会重复执行。`)
        setMessages(current => current.map(item => item.id === turn.localAssistantMessageId ? {
          ...item, role: 'assistant', text: '', status: 'error',
        } : item))
      } else {
        pendingTurnEpochRef.current += 1
        await removeArkoPendingTurn(turn.userId,turn.clientTurnUid)
        setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
        const formatted = formatFloatingArkoError(caught, { hasImages: Boolean(turn.images?.length) })
        const isContinuationError = Boolean(turn.replyToRunUid)
          || (caught instanceof ArkmeClientError && caught.body.code === 'arko-image-continuation-unavailable')
        setError(formatted.message, { suggestModelSwitch: !isContinuationError && formatted.suggestModelSettings })
        if (!isContinuationError && accountKey !== undefined && caught instanceof ArkmeClientError
          && (caught.body.code === 'arko-images-unavailable' || caught.body.code === 'arkme-code-1206')) {
          void refreshModelCatalog(true).catch(() => undefined)
        }
        setMessages(current => (turn.images?.length || turn.inputFile !== undefined)
          ? current.filter(item => item.id !== turn.localUserMessageId && item.id !== turn.localAssistantMessageId)
          : current.map(item => item.id === turn.localAssistantMessageId ? {
          ...item, role: 'assistant', text: formatted.message, status: 'error',
        } : item))
      }
    } finally {
      if (stillCurrent() && !handedOffToPolling) setSending(false)
    }
  }, [accountKey, activeRun, clearErrorSource, detailScope, discardingPending, homeMode, preparingTurn, profileUserId, refreshModelCatalog, sending, setError])

  const discardPendingTurn = useCallback(async (turn: ArkmeArkoPendingTurn) => {
    if (sending || preparingTurn || sendInFlightRef.current || activeRun !== undefined || discardingPending) return
    setDiscardingPending(true)
    const stillCurrent = () => {
      const auth = arkmeAuthStore.getSnapshot().auth
      return auth?.status === 'authenticated' && auth.userId === turn.userId
        && `${auth.environment}:${auth.userId}` === accountKey
    }
    try {
      pendingTurnEpochRef.current += 1
      await removeArkoPendingTurn(turn.userId, turn.clientTurnUid)
      if (!stillCurrent()) return
      pendingTurnEpochRef.current += 1
      setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
      setMessages(current => current.filter(item => item.id !== turn.localUserMessageId && item.id !== turn.localAssistantMessageId))
      setDetailSelection(current => current?.scope === detailScope
        && (current.id === turn.localUserMessageId || current.id === turn.localAssistantMessageId)
        ? undefined
        : current)
      setError('')
      setNotice('')
      if (!turn.images?.length && turn.inputFile === undefined && composerDraftKey !== undefined && turn.text.trim() !== '') {
        const currentDraft = arkmeComposerDraftStore.get(composerDraftKey)
        if (serializeArkmeComposerDraft(currentDraft).text.trim() === '' && currentDraft.attachments.length === 0) {
          arkmeComposerDraftStore.setRichText(composerDraftKey, turn.text, [])
        }
      }
    } catch (caught) {
      if (stillCurrent()) reportSurfaceError('pending-discard', caught)
    } finally {
      setDiscardingPending(false)
    }
  }, [accountKey, activeRun, composerDraftKey, detailScope, discardingPending, preparingTurn, reportSurfaceError, sending])

  const interactionLocked = sending || preparingTurn || pendingTurn !== undefined || activeRun !== undefined || localHandoffBusy
  const isRemoteDestination = isRemoteArkoDestination(destination)
  const isLegacyLocalFallback = executionMode === 'local' && catalog?.executionModesSupported !== true
  const isDesktopDestination = isRemoteDestination || isLegacyLocalFallback
  const selectedModelOption = useMemo(
    () => catalog?.selectionSource === 'unavailable'
      ? undefined
      : catalog?.options.find(option => option.routeKey === catalog.effectiveRouteKey),
    [catalog],
  )
  const hasVisionModelOption = useMemo(
    () => catalog?.options.some(option => option.imageInput !== undefined) === true,
    [catalog],
  )
  const draftImageFiles = useMemo(
    () => draftSnapshot.attachments.flatMap(attachment =>
      attachment.localFile && attachment.localFile.fileKind === 1 && ARKO_IMAGE_MIME_TYPES.some(mime => mime === attachment.localFile!.mimeType)
        ? [attachment.localFile]
        : []),
    [draftSnapshot.attachments],
  )
  const continuation = useMemo(() => latestContinuation(messages, session?.sessionId), [messages, session?.sessionId])
  const imageDraftValidationError = useMemo(() => {
    // Continuations validate against the original run's image capability on Host, never the new-task model catalog.
    if (isDesktopDestination || continuation !== undefined || catalog === undefined || draftImageFiles.length === 0) return ''
    return arkoImageInputError(selectedModelOption?.imageInput, draftImageFiles) ?? ''
  }, [catalog, continuation, draftImageFiles, isDesktopDestination, selectedModelOption?.imageInput])
  const imageValidationKey = imageDraftValidationError === ''
    ? ''
    : `${selectedModelOption?.routeKey ?? ''}|${draftImageFiles.map(file => file.fileRef).join(',')}|${imageDraftValidationError}`
  const visibleImageValidationError = imageDraftValidationError !== '' && dismissedImageValidationKey !== imageValidationKey
    ? imageDraftValidationError
    : ''
  const activeErrorSource: ArkoSurfaceErrorSource | undefined = error !== ''
    ? errorState.source
    : activePersistentSource
  const activeErrorMessage = error !== ''
    ? error
    : activePersistentError !== undefined
      ? activePersistentError.message
      : visibleImageValidationError
  const activeErrorSuggestsModelSwitch = error !== ''
    ? errorState.suggestModelSwitch
    : activePersistentError !== undefined
      ? false
      : visibleImageValidationError !== '' && selectedModelOption?.imageInput === undefined
  const activeErrorCanRetry = error !== ''
    ? errorState.retryable === true && isPersistentArkoErrorSource(errorState.source)
    : activePersistentError !== undefined && activePersistentError.retryable === true
  const desktopAttachmentBlocked = isDesktopDestination && draftSnapshot.attachments.length > 0
  const sendDisabled = isDesktopDestination
    ? dictationBusy || localHandoffBusy || imageDraft.preparing !== '' || desktopAttachmentBlocked || profileUserId === undefined || accountKey === undefined
    : dictationBusy || loading || interactionLocked || clearing || selectingModel || retryingSession || (continuation === undefined && catalog?.selectionSource === 'unavailable')
      || imageDraft.preparing !== ''
      || session === undefined || profileUserId === undefined
  const inputDisabled = isDesktopDestination
    ? localHandoffBusy || profileUserId === undefined || accountKey === undefined
    : loading || interactionLocked || session === undefined || profileUserId === undefined
  const openModelMenu = useCallback(() => {
    const anchor = modelButtonRef.current
    if (!anchor || interactionLocked || clearing || selectingModel) return
    if (!modelDialogOpen) void refreshModelMenu()
    setModelAnchor(anchor)
  }, [clearing, interactionLocked, modelDialogOpen, refreshModelMenu, selectingModel])
  const dismissFeedbackError = useCallback(() => {
    if (error !== '') {
      setError('')
    } else if (activePersistentSource !== undefined) {
      clearErrorSource(activePersistentSource)
    }
    if (imageValidationKey !== '') setDismissedImageValidationKey(imageValidationKey)
  }, [activePersistentSource, clearErrorSource, error, imageValidationKey, setError])
  const retryFeedbackError = useCallback(async () => {
    if (retryingFeedbackError || !accountKey) return
    const source = activeErrorSource
    if (!isPersistentArkoErrorSource(source)) return
    if (source === 'session' && (sendInFlightRef.current || interactionLocked || clearing)) return
    const targetAccountKey = accountKey
    const seq = ++retrySeqRef.current
    let sessionController: AbortController | undefined
    let targetSessionEpoch: number | undefined
    let targetPendingEpoch: number | undefined
    setRetryingFeedbackError(true)
    if (source === 'session') {
      retryingSessionRef.current = true
      setRetryingSession(true)
    }
    try {
      if (source === 'session') {
        targetSessionEpoch = ++sessionEpochRef.current
        sessionRetryControllerRef.current?.abort()
        sessionController = new AbortController()
        sessionRetryControllerRef.current = sessionController
        const value = await callArkme<ArkmeArkoSession>('arko.session', undefined, sessionController.signal)
        if (sessionController.signal.aborted
          || !mountedRef.current
          || accountKeyRef.current !== targetAccountKey
          || sessionEpochRef.current !== targetSessionEpoch) return
        sessionIdRef.current = value.sessionId
        setSession(value)
        clearErrorSource('session')
        restoreActiveRunForSession(value.sessionId)
      } else if (source === 'pending-read') {
        if (profileUserId === undefined) return
        targetPendingEpoch = ++pendingTurnEpochRef.current
        const restored = await readArkoPendingTurn(profileUserId)
        if (!mountedRef.current
          || accountKeyRef.current !== targetAccountKey
          || pendingTurnEpochRef.current !== targetPendingEpoch) return
        setPendingTurn(restored)
        clearErrorSource('pending-read')
        if (restored !== undefined) {
          setMessages(current => {
            if (current.some(item => item.id === restored.localAssistantMessageId)) return current
            const restoredBlocks = [
              ...(restored.images ?? []).map(localFileBlock),
              ...(restored.inputFile ? [localFileBlock(restored.inputFile)] : []),
            ]
            return [...current, {
              id: restored.localUserMessageId,
              sessionId: restored.sessionId,
              role: 'user',
              text: restored.text,
              ...(restoredBlocks.length > 0 ? { contentBlocks: restoredBlocks } : {}),
              status: 'done',
              createdAtMillis: restored.createdAtMillis,
            }, {
              id: restored.localAssistantMessageId,
              sessionId: restored.sessionId,
              role: 'assistant',
              text: '',
              status: 'error',
              createdAtMillis: restored.createdAtMillis + 1,
            }]
          })
          scrollToBottom()
        }
      } else {
        setModelError('')
        await refreshModelCatalog(true)
        if (!mountedRef.current || accountKeyRef.current !== targetAccountKey) return
        setModelError('')
        clearErrorSource('model-catalog')
      }
    } catch (caught) {
      if (sessionController?.signal.aborted
        || !mountedRef.current
        || accountKeyRef.current !== targetAccountKey
        || (targetSessionEpoch !== undefined && sessionEpochRef.current !== targetSessionEpoch)
        || (targetPendingEpoch !== undefined && pendingTurnEpochRef.current !== targetPendingEpoch)) return
      if (source === 'model-catalog' && arkoModelCache.get(targetAccountKey) === undefined) {
        setModelError(errorMessage(caught))
      }
      reportSurfaceError(source, caught)
    } finally {
      if (retrySeqRef.current === seq) {
        if (source === 'session') retryingSessionRef.current = false
        if (mountedRef.current) {
          setRetryingFeedbackError(false)
          if (source === 'session') setRetryingSession(false)
        }
      }
    }
  }, [accountKey, activeErrorSource, clearErrorSource, clearing, interactionLocked, profileUserId, refreshModelCatalog, reportSurfaceError, restoreActiveRunForSession, retryingFeedbackError, scrollToBottom])

  const insertEmoji = useCallback((emoji: ArkmeEmoji): boolean => {
    if (inputDisabled || composerDraftKey === undefined) return false
    const result = textareaRef.current?.insertEmoji(emoji)
    if (result === 'length-limit') setError('内容长度已达上限，请删减后再添加表情')
    return result === 'inserted'
  }, [composerDraftKey, inputDisabled])

  const send = useCallback(async (
    presetText?: string,
    focusOrigin: HTMLElement | null = null,
    destinationOverride?: ArkoHomeDestination,
    executionModeOverride?: ArkmeArkoExecutionMode,
  ) => {
    const effectiveDestination = destinationOverride ?? destination
    const effectiveExecutionMode: ArkmeArkoExecutionMode = resolveEffectiveArkoExecutionMode(
      executionModeOverride ?? (destinationOverride === 'local' ? 'local' : executionMode),
      { isWebMode, cloudWorkspaceSupported: catalog?.cloudWorkspaceSupported },
    )
    const currentDraft = arkmeComposerDraftStore.get(composerDraftKey)
    const text = (presetText ?? serializeArkmeComposerDraft(currentDraft).text).trim()
    const attachments = presetText === undefined ? currentDraft.attachments : []

    if (effectiveDestination === 'cloud-thread') {
      if (text === '' || sendInFlightRef.current || localHandoffBusy || accountKey === undefined || composerDraftKey === undefined) return
      sendInFlightRef.current = true
      setLocalHandoffBusy(true)
      setLocalHandoffStatus(tr('正在创建云端分支对话…'))
      setError('')
      try {
        const nextThreadId = await arkoWorkroomsStore.createThread(accountKey)
        stageInitialArkoThreadPrompt(nextThreadId, text)
        if (presetText === undefined) arkmeComposerDraftStore.clear(composerDraftKey)
        setDestination('cloud')
        arkmeUi.showArkoThread(nextThreadId)
      } catch (caught) {
        reportSurfaceError('thread-create', caught)
      } finally {
        sendInFlightRef.current = false
        setLocalHandoffBusy(false)
        setLocalHandoffStatus('')
      }
      return
    }

    if (isRemoteArkoDestination(effectiveDestination)) {
      if (attachments.length > 0) {
        setError(tr('电脑直连模式暂不支持发送图片或文件，请切换回云端模式或移除附件'))
        return
      }
      if (text === '' || sendInFlightRef.current || localHandoffBusy
        || profileUserId === undefined || accountKey === undefined || composerDraftKey === undefined) return
      sendInFlightRef.current = true
      setLocalHandoffBusy(true)
      setLocalHandoffStatus(tr('正在向「{v0}」派发任务…', { v0: effectiveDestination.desktopName }))
      setError('')
      try {
        const created = await arkoWorkroomsStore.createAndPromptRemoteSession({
          runtimeRef: effectiveDestination.runtimeRef,
          desktopName: effectiveDestination.desktopName,
          ...(effectiveDestination.workspaceRef ? { workspaceRef: effectiveDestination.workspaceRef } : {}),
          text,
        })
        if (presetText === undefined) arkmeComposerDraftStore.clear(composerDraftKey)
        setDestination('cloud')
        openAccountHarnessSessionFromArko(
          {
            runtimeRef: created.runtimeRef,
            sessionRef: created.sessionRef,
            local: false,
          },
          profileUserId,
          accountKey,
          () => { arkmeUi.showHarness() },
        )
      } catch (caught) {
        reportSurfaceError('remote-handoff', caught)
      } finally {
        sendInFlightRef.current = false
        setLocalHandoffBusy(false)
        setLocalHandoffStatus('')
      }
      return
    }

    if (effectiveExecutionMode === 'local') {
      const engine = getDesktopDshEngineState()
      if (!isWebMode && engine.upright && engine.status !== 'ready') {
        if (engine.status === 'idle') {
          void startDesktopDshEngine()
        } else if (
          engine.status === 'not-installed'
          || engine.status === 'downloading'
          || engine.status === 'installing'
          || engine.status === 'failed'
        ) {
          setHomeLocalSetupPromptOpen(true)
          if (homeMode) {
            setHomeSheetState(current => ({
              phase: 'open',
              window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
            }))
          }
          return
        }
      }
      if (catalog?.executionModesSupported !== true) {
        if (attachments.length > 0) {
          setError(tr('电脑直连模式暂不支持发送图片或文件，请切换回云端模式或移除附件'))
          return
        }
        if (text === '' || sendInFlightRef.current || localHandoffBusy
          || profileUserId === undefined || accountKey === undefined || composerDraftKey === undefined) return
        sendInFlightRef.current = true
        setLocalHandoffBusy(true)
        setLocalHandoffStatus(tr('正在向本机电脑派发任务…'))
        setError('')
        if (homeMode) {
          setHomeLocalSetupPromptOpen(false)
          setHomeSheetState(current => ({
            phase: 'open',
            window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
          }))
        }
        try {
          await handoffPromptToLocalHarness({
            accountId: profileUserId,
            accountScope: accountKey,
            text,
            onActivateHarness: () => {
              if (!homeMode) arkmeUi.showHarness()
            },
            onProgress: status => { setLocalHandoffStatus(status) },
          })
          if (presetText === undefined) arkmeComposerDraftStore.clear(composerDraftKey)
          if (homeMode) {
            setHomeLocalFallbackSession({
              desktopName: unifiedWorkrooms.snapshot.localDesktopName || tr('本机电脑'),
              promptText: text,
            })
          } else {
            setDestination('cloud')
          }
        } catch (caught) {
          reportSurfaceError('local-handoff', caught)
        } finally {
          sendInFlightRef.current = false
          setLocalHandoffBusy(false)
          setLocalHandoffStatus('')
        }
        return
      }
    }

    const stagedFiles = attachments.flatMap(attachment => attachment.localFile ? [attachment.localFile] : [])
    const images = stagedFiles.filter(file => file.fileKind === 1 && ARKO_IMAGE_MIME_TYPES.some(mime => mime === file.mimeType))
    const nonImageFiles = stagedFiles.filter(file => !(file.fileKind === 1 && ARKO_IMAGE_MIME_TYPES.some(mime => mime === file.mimeType)))
    const inputFile = nonImageFiles[0]
    if (arkmeAttachmentsPending(attachments) || (text === '' && attachments.length === 0) || sendInFlightRef.current || retryingSessionRef.current || sendDisabled
      || session === undefined || profileUserId === undefined || composerDraftKey === undefined) return
    if (text.length > arkoQuestionMaxLength) {
      setError('内容长度超过上限，请删减后再发送')
      return
    }
    if (attachments.length !== stagedFiles.length) { setError('附件草稿无效，请重新添加附件'); return }
    if (nonImageFiles.length > 1 || (images.length > 0 && nonImageFiles.length > 0)) {
      setError('单条消息仅支持最多 9 张图片或 1 个文件，请调整后重试')
      return
    }
    const sendAccountKey = accountKey
    const targetSessionId = session.sessionId
    const targetContinuation = latestContinuation(messages, targetSessionId)
    sendInFlightRef.current = true
    let persistedTurnForRollback: ArkmeArkoPendingTurn | undefined
    let optimisticIdsForRollback: { user: string; assistant: string } | undefined
    let draftClearedForRollback = false
    let draftSnapshotForRollback: ArkmeComposerDraftSnapshot | undefined
    let submittedToBackend = false
    const rollbackLocalSend = () => {
      const sameAccount = accountKeyRef.current === sendAccountKey
      if (persistedTurnForRollback !== undefined) {
        const rollbackTurn = persistedTurnForRollback
        persistedTurnForRollback = undefined
        if (sameAccount) pendingTurnEpochRef.current += 1
        void removeArkoPendingTurn(rollbackTurn.userId, rollbackTurn.clientTurnUid).catch(() => undefined)
        if (sameAccount) {
          setPendingTurn(current => current?.clientTurnUid === rollbackTurn.clientTurnUid ? undefined : current)
        }
      }
      if (optimisticIdsForRollback !== undefined) {
        const ids = optimisticIdsForRollback
        optimisticIdsForRollback = undefined
        if (sameAccount) {
          setMessages(current => current.filter(item => item.id !== ids.user && item.id !== ids.assistant))
        }
      }
      if (draftClearedForRollback && draftSnapshotForRollback !== undefined) {
        const restoreSnapshot = draftSnapshotForRollback
        draftClearedForRollback = false
        draftSnapshotForRollback = undefined
        const snap = arkmeComposerDraftStore.get(composerDraftKey)
        if (snap.text === '' && snap.attachments.length === 0) {
          arkmeComposerDraftStore.restore(composerDraftKey, restoreSnapshot)
        }
      }
    }
    try {
      setPreparingTurn(true)
      // Only new tasks validate against the account model catalog. Continuations are checked by Host against the original run.
      if (images.length > 0 && targetContinuation === undefined && sendAccountKey !== undefined) {
        const cachedInvalid = catalog === undefined
          ? undefined
          : arkoImageInputError(selectedModelOption?.imageInput, images)
        let effectiveCatalog = catalog
        if (cachedInvalid !== undefined || effectiveCatalog === undefined) {
          try {
            await refreshModelCatalog(cachedInvalid !== undefined)
          } catch (caught) {
            if (mountedRef.current && accountKeyRef.current === sendAccountKey) reportSurfaceError('model-catalog', caught)
            return
          }
          if (!mountedRef.current || accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) return
          const latestDraft = arkmeComposerDraftStore.get(composerDraftKey)
          const latestImages = latestDraft.attachments.flatMap(attachment => attachment.localFile ? [attachment.localFile] : [])
          if (latestDraft.attachments.length !== latestImages.length
            || latestImages.length !== images.length
            || latestImages.some((file, index) => file.fileRef !== images[index]!.fileRef)) {
            return
          }
          effectiveCatalog = arkoModelCache.get(sendAccountKey)
          if (effectiveCatalog === undefined) return
        }
        if (effectiveCatalog.selectionSource === 'unavailable') {
          setError('原模型已下线，请重新选择', { suggestModelSwitch: true })
          setDismissedImageValidationKey('')
          return
        }
        const effectiveOption = effectiveCatalog.options.find(option => option.routeKey === effectiveCatalog.effectiveRouteKey)
        const invalidImageInput = arkoImageInputError(effectiveOption?.imageInput, images)
        if (invalidImageInput !== undefined) {
          setError(
            effectiveCatalog === catalog && invalidImageInput === imageDraftValidationError ? '' : invalidImageInput,
            { suggestModelSwitch: effectiveOption?.imageInput === undefined },
          )
          setDismissedImageValidationKey('')
          return
        }
        if (cachedInvalid !== undefined) {
          setError('')
          setDismissedImageValidationKey('')
        }
      }
      cancelWindowRead()
      pendingHistoryViewport.current = undefined
      setHistoryWindow(undefined); setLocationTarget(undefined); historyViewRef.current = false; followTailRef.current = true
      const createdAtMillis = Date.now()
      const clientTurnUid = crypto.randomUUID()
      const localUserMessageId = crypto.randomUUID()
      const localAssistantMessageId = crypto.randomUUID()
      const initialEngine = getDesktopDshEngineState()
      const initialLocalEngineState = isWebMode
        ? undefined
        : initialEngine.upright
          ? (initialEngine.status === 'not-installed' ? 'not_installed' as const : initialEngine.status)
          : (localReady ? 'ready' as const : 'idle' as const)
      const initialSelfRuntimeRef = arkoWorkroomsStore.getSnapshot().localRuntimeRef?.trim()
        || unifiedWorkrooms.snapshot.localRuntimeRef?.trim()
        || undefined
      let turn: ArkmeArkoPendingTurn = {
        userId: profileUserId,
        sessionId: targetSessionId,
        clientTurnUid,
        text,
        ...(images.length ? { images } : {}),
        ...(inputFile !== undefined ? { inputFile } : {}),
        createdAtMillis,
        localUserMessageId,
        localAssistantMessageId,
        ...(targetContinuation === undefined ? {} : {
          replyToRunUid: targetContinuation.runUid,
          replyToAssistantMsgId: targetContinuation.assistantMsgId,
        }),
        thinkingMode: thinking.mode,
        executionMode: effectiveExecutionMode,
        ...(initialSelfRuntimeRef === undefined ? {} : { selfRuntimeRef: initialSelfRuntimeRef }),
        ...(initialLocalEngineState === undefined ? {} : { localEngineState: initialLocalEngineState }),
        executionModesSupported: catalog?.executionModesSupported === true,
      }
      // Persist pendingTurn BEFORE clearing draft or rendering optimistic UI so a reload/crash during
      // lazy engine wakeup never loses the user's typed prompt or leaves an unrecoverable phantom bubble.
      pendingTurnEpochRef.current += 1
      await writeArkoPendingTurn(turn)
      persistedTurnForRollback = turn
      if (accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) {
        rollbackLocalSend()
        return
      }
      pendingTurnEpochRef.current += 1
      setPendingTurn(turn)

      if (homeMode) {
        setHomeLocalSetupPromptOpen(false)
        setHomeLocalFallbackSession(undefined)
        setHomePromptedNotInstalledEngine(
          !isWebMode
          && initialEngine.upright
          && !isDesktopDshEngineInstalled(initialEngine)
          && (effectiveExecutionMode === 'auto' || effectiveExecutionMode === 'local'),
        )
        setHomeSheetState(current => ({
          phase: 'open',
          window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {
            clientTurnUid,
            localUserMessageId,
            localAssistantMessageId,
          }),
        }))
      }
      pendingComposerFocusRef.current = true
      shortcutFocusOriginRef.current = focusOrigin
      if (presetText === undefined && images.length === 0 && inputFile === undefined) {
        draftSnapshotForRollback = arkmeComposerDraftStore.get(composerDraftKey)
        arkmeComposerDraftStore.clear(composerDraftKey)
        draftClearedForRollback = true
      }
      optimisticIdsForRollback = { user: localUserMessageId, assistant: localAssistantMessageId }
      returningToLatest.current = true
      pendingSnapToBottomRef.current = true
      followTailRef.current = true
      const optimisticBlocks = [
        ...images.map(localFileBlock),
        ...(inputFile !== undefined ? [localFileBlock(inputFile)] : []),
      ]
      setMessages(current => [...current, {
        id: localUserMessageId,
        sessionId: targetSessionId,
        role: 'user',
        text,
        ...(optimisticBlocks.length > 0 ? { contentBlocks: optimisticBlocks } : {}),
        status: 'done',
        createdAtMillis,
      }, {
        id: localAssistantMessageId,
        sessionId: targetSessionId,
        role: 'assistant',
        text: '',
        status: 'sending',
        runStatus: 'accepted',
        createdAtMillis: createdAtMillis + 1,
      }])
      scrollToBottom()

      // Ensure an already-installed local engine is woken (0 download!) and localRuntimeRef is hydrated
      // before firing arko.ask in 'auto' or 'local' mode, strictly preserving zero silent download when not-installed.
      if (
        !isWebMode
        && sendAccountKey !== undefined
        && catalog?.executionModesSupported === true
        && (effectiveExecutionMode === 'auto' || effectiveExecutionMode === 'local')
        && isDesktopDshEngineInstalled(initialEngine)
      ) {
        if (initialEngine.upright && initialEngine.status === 'idle') {
          void startDesktopDshEngine().catch(() => undefined)
        }
        if (initialEngine.upright && (initialEngine.status === 'idle' || initialEngine.status === 'starting')) {
          const waitBudgetMs = effectiveExecutionMode === 'local' ? 6_000 : 3_500
          await new Promise<void>(resolve => {
            if (getDesktopDshEngineState().status === 'ready') {
              resolve()
              return
            }
            let settled = false
            let timer: ReturnType<typeof setTimeout> | undefined
            let unsub: (() => void) | undefined
            const done = () => {
              if (settled) return
              settled = true
              if (timer !== undefined) clearTimeout(timer)
              if (unsub !== undefined) {
                const cleanup = unsub
                unsub = undefined
                try { cleanup() } catch { /* ignore */ }
              }
              resolve()
            }
            timer = setTimeout(done, waitBudgetMs)
            try {
              unsub = subscribeDesktopDshEngineState(next => {
                if (next.status === 'ready' || next.status === 'failed' || next.status === 'not-installed') {
                  done()
                }
              })
            } catch {
              done()
            }
            if (getDesktopDshEngineState().status === 'ready') done()
          })
          if (getDesktopDshEngineState().status === 'ready') {
            let raceTimer: ReturnType<typeof setTimeout> | undefined
            try {
              await Promise.race([
                arkoWorkroomsStore.refresh(sendAccountKey, { silent: true }).catch(() => undefined),
                new Promise<void>(resolve => { raceTimer = setTimeout(resolve, 1_500) }),
              ])
            } finally {
              if (raceTimer !== undefined) clearTimeout(raceTimer)
            }
          }
        } else if (arkoWorkroomsStore.getSnapshot().localRuntimeRef === undefined) {
          // Force an actual refresh rather than ensureDesktopIdentity (which skips when desktopLoaded was set while idle).
          let raceTimer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              arkoWorkroomsStore.refresh(sendAccountKey, { silent: true }).catch(() => undefined),
              new Promise<void>(resolve => { raceTimer = setTimeout(resolve, 1_200) }),
            ])
          } finally {
            if (raceTimer !== undefined) clearTimeout(raceTimer)
          }
        }
      }

      if (accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) {
        rollbackLocalSend()
        return
      }
      const engineNow = getDesktopDshEngineState()
      const localEngineStateValue = isWebMode
        ? undefined
        : engineNow.upright
          ? (engineNow.status === 'not-installed' ? 'not_installed' as const : engineNow.status)
          : (localReady ? 'ready' as const : 'idle' as const)
      const selfRuntimeRefValue = arkoWorkroomsStore.getSnapshot().localRuntimeRef?.trim()
        || unifiedWorkrooms.snapshot.localRuntimeRef?.trim()
        || undefined
      if (selfRuntimeRefValue !== turn.selfRuntimeRef || localEngineStateValue !== turn.localEngineState) {
        const nextTurn: ArkmeArkoPendingTurn = { ...turn }
        if (selfRuntimeRefValue === undefined) {
          delete nextTurn.selfRuntimeRef
        } else {
          nextTurn.selfRuntimeRef = selfRuntimeRefValue
        }
        if (localEngineStateValue === undefined) {
          delete nextTurn.localEngineState
        } else {
          nextTurn.localEngineState = localEngineStateValue
        }
        turn = nextTurn
        persistedTurnForRollback = turn
        await writeArkoPendingTurn(turn).catch(() => undefined)
        if (accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) {
          rollbackLocalSend()
          return
        }
        setPendingTurn(turn)
      }
      submittedToBackend = true
      setPreparingTurn(false)
      await submitTurn(turn, { fromSend: true })
    } catch (caught) {
      if (!submittedToBackend) {
        rollbackLocalSend()
      }
      if (accountKeyRef.current === sendAccountKey) {
        reportSurfaceError('send', caught)
      }
    } finally {
      setPreparingTurn(false)
      sendInFlightRef.current = false
    }
  }, [
    accountKey,
    baselineCandidateMessages,
    cancelWindowRead,
    catalog,
    composerDraftKey,
    destination,
    executionMode,
    homeMode,
    imageDraftValidationError,
    isWebMode,
    localHandoffBusy,
    localReady,
    messages,
    profileUserId,
    refreshModelCatalog,
    reportSurfaceError,
    scrollToBottom,
    selectedModelOption?.imageInput,
    sendDisabled,
    session,
    setError,
    submitTurn,
    thinking.mode,
    unifiedWorkrooms.snapshot.localDesktopName,
    unifiedWorkrooms.snapshot.localRuntimeRef,
  ])

  const selectModel = useCallback(async (routeKey: string) => {
    if (selectingModel || accountKey === undefined) return false
    setModelError('')
    try {
      const next = await arkoModelCache.select(accountKey, () => callArkme<ArkmeArkoModelCatalog>('arko.model.activate', { routeKey }))
      setErrorState(current => current.suggestModelSwitch ? { message: '', suggestModelSwitch: false } : current)
      setDismissedImageValidationKey('')
      setNotice(tr("已切换到 {v0}", { v0: selectedModelName(next) }))
      return true
    } catch (caught) {
      setModelError(errorMessage(caught))
      return false
    }
  }, [selectingModel, accountKey])

  const cancelActiveRun = useCallback(async () => {
    if (activeRun === undefined || cancelling) return
    setCancelling(true)
    setError('')
    try {
      await callArkme<ArkmeArkoCancelResult>('arko.cancel', {
        sessionId: activeRun.sessionId,
        assistantMsgId: activeRun.assistantMsgId,
        runUid: activeRun.runUid,
      })
      setScreenshotActions(prev => {
        const entries = Object.entries(prev).filter(([, act]) => act.runUid !== activeRun.runUid)
        return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
      })
      setNotice('已请求停止当前任务，正在确认最终状态')
    } catch (caught) {
      reportSurfaceError('cancel', caught)
    } finally {
      setCancelling(false)
    }
  }, [activeRun, cancelling, reportSurfaceError])

  const clearContext = useCallback(async () => {
    if (sending || preparingTurn || clearing || pendingTurn !== undefined) return
    setClearConfirmOpen(false)
    setClearing(true)
    setError('')
    setNotice('')
    const clearEpoch = ++sessionEpochRef.current
    sessionRetryControllerRef.current?.abort()
    try {
      const nextSession = await callArkme<ArkmeArkoSession>('arko.new-session')
      if (!mountedRef.current || sessionEpochRef.current !== clearEpoch) return
      sessionEpochRef.current += 1
      contextEpochRef.current += 1
      sessionRetryControllerRef.current?.abort()
      latestRestorableHistoryItemsRef.current = []
      sessionIdRef.current = nextSession.sessionId
      setSession(nextSession)
      clearErrorSource('session')
      pendingSnapToBottomRef.current = true
      followTailRef.current = true
      setMessages(current => [...current, {
        id: crypto.randomUUID(), role: 'divider', text: '新的对话', status: 'done', createdAtMillis: Date.now(),
      }])
      scrollToBottom()
      setNotice('上下文已清除，历史记录仍然保留')
    } catch (caught) {
      if (mountedRef.current && sessionEpochRef.current === clearEpoch) {
        reportSurfaceError('clear-context', caught)
      }
    } finally {
      if (mountedRef.current) setClearing(false)
    }
  }, [clearErrorSource, clearing, pendingTurn, preparingTurn, reportSurfaceError, scrollToBottom, sending])

  const displayName = arkoPresentationName(profile)
  const effectiveLocalReady = !isWebMode && (desktopEngine.upright ? desktopEngine.status === 'ready' : localReady)
  const localDesktopName = unifiedWorkrooms.snapshot.localDesktopName
  const onlineRemoteCount = unifiedWorkrooms.snapshot.desktopTargets.filter(target => !target.local && target.online).length
  const composerPlaceholder = isRemoteDestination
    ? tr('告诉「{v0}」要处理什么文件、命令或任务…', { v0: destination.desktopName })
    : executionMode === 'local'
    ? tr('告诉本机「{v0}」要处理什么文件、代码或本地任务…', { v0: localDesktopName || displayName })
    : executionMode === 'cloud_workspace'
    ? tr('告诉 {v0} 要在云电脑运行什么代码、表格或文档任务…', { v0: displayName })
    : tr("问问 {v0}...", { v0: displayName })
  const selectedModel = catalog === undefined && modelError === '' ? tr('正在加载模型…') : selectedModelName(catalog)
  useEffect(() => {
    if (!pendingComposerFocusRef.current || loading || interactionLocked
      || session === undefined || profileUserId === undefined) return
    pendingComposerFocusRef.current = false
    const frame = requestAnimationFrame(() => {
      const activeElement = document.activeElement
      restoreArkmeComposerFocus(
        textareaRef.current,
        activeElement,
        document.body,
        activeElement !== null && (composerRef.current?.contains(activeElement) === true || activeElement === shortcutFocusOriginRef.current),
      )
      shortcutFocusOriginRef.current = null
    })
    return () => { cancelAnimationFrame(frame) }
  }, [interactionLocked, loading, profileUserId, session])
  const hint = thinking.error
    ? thinking.error
    : localHandoffBusy
      ? (localHandoffStatus || tr('正在向本机电脑派发任务…'))
      : preparingTurn
        ? tr('正在连接本机环境…')
      : loading && !isLegacyLocalFallback
        ? '正在恢复会话'
        : clearing ? '正在清除上下文'
          : selectingModel ? '正在切换模型'
        : pendingTurn !== undefined && !sending
          ? '请先确认上一次发送结果'
          : sending
            ? pendingTurn?.images?.length ? '正在发送图片并等待回复' : '等待回复'
            : continuation === undefined ? '' : '继续当前任务'

  const activeHomeWindow = homeSheetState.window
  const homeModalMessages = useMemo(() => (
    activeHomeWindow
      ? visibleMessages.filter(item => homeArkoSheetWindowContainsMessage(activeHomeWindow, item))
      : []
  ), [activeHomeWindow, visibleMessages])

  const activeScreenshotConfirmation = useMemo(
    () => Object.keys(screenshotActions).length > 0,
    [screenshotActions],
  )
  const activeDelegatedRunning = useMemo(
    () => unifiedWorkrooms.stripItems.some(item => item.group === 'running'),
    [unifiedWorkrooms.stripItems],
  )
  const activeDelegatedWaitingUser = useMemo(
    () => unifiedWorkrooms.stripItems.some(item => item.group === 'waiting_user'),
    [unifiedWorkrooms.stripItems],
  )

  const homeRoundPhase = useMemo(() => evaluateHomeArkoRoundPhase({
    windowMessages: homeModalMessages,
    sending: sending || localHandoffBusy,
    activeRun: activeRun !== undefined,
    hasPendingTurn: pendingTurn !== undefined,
    awaitingClientConfirmation: activeScreenshotConfirmation,
    activeDelegatedWorkroomRunning: activeHomeWindow !== undefined && activeDelegatedRunning,
    activeDelegatedWorkroomWaitingUser: activeHomeWindow !== undefined && activeDelegatedWaitingUser,
  }), [
    activeDelegatedRunning,
    activeDelegatedWaitingUser,
    activeHomeWindow,
    activeRun,
    activeScreenshotConfirmation,
    homeModalMessages,
    localHandoffBusy,
    pendingTurn,
    sending,
  ])

  useEffect(() => {
    if (!homeMode || !accountKey || homeSheetState.phase === 'closed') return
    const withinPostRunWindow = homePostRunSyncUntil > Date.now()
    if (!activeDelegatedRunning && !withinPostRunWindow) return
    const controller = new AbortController()
    let tickBusy = false
    const tick = () => {
      if (controller.signal.aborted || tickBusy) return
      tickBusy = true
      void Promise.allSettled([
        arkoWorkroomsStore.refresh(accountKey, { silent: true }),
        refreshLatestMessagesIncremental(controller.signal, { fullTail: true }),
      ]).finally(() => {
        tickBusy = false
        if (!activeDelegatedRunning && Date.now() >= homePostRunSyncUntil) {
          setHomePostRunSyncUntil(0)
        }
      })
    }
    const timer = setInterval(tick, 2_200)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [accountKey, activeDelegatedRunning, homeMode, homePostRunSyncUntil, homeSheetState.phase, refreshLatestMessagesIncremental])

  useEffect(() => {
    if (accountKey === undefined) return
    if (homeMode && visitRevision !== lastVisitRevisionRef.current) {
      lastVisitRevisionRef.current = visitRevision
      setDestination('cloud')
      setHistoryWindow(undefined)
      setLocationTarget(undefined)
      setHomeLocalSetupPromptOpen(false)
      if (sending || activeRun !== undefined || pendingTurn !== undefined || localHandoffBusy) {
        setHomeSheetState(current => current.window
          ? { phase: 'minimized', window: current.window }
          : {
              phase: 'minimized',
              window: startRecoveringCurrentTurnWindow(
                baselineCandidateMessages,
                activeRun?.assistantMsgId,
                activeRun?.runUid,
                pendingTurn ? [pendingTurn.localUserMessageId, pendingTurn.localAssistantMessageId] : [],
              ),
            })
      } else {
        setHomeSheetState({ phase: 'closed' })
        setHomeLocalFallbackSession(undefined)
      }
      return
    }
    lastVisitRevisionRef.current = visitRevision
  }, [accountKey, activeRun, baselineCandidateMessages, homeMode, localHandoffBusy, pendingTurn, sending, visitRevision])

  useEffect(() => {
    if (!homeMode || homeSheetState.phase !== 'closed' || homeLocalSetupPromptOpen) return
    if (sending || activeRun !== undefined || pendingTurn !== undefined) {
      setHomeSheetState({
        phase: 'minimized',
        window: startRecoveringCurrentTurnWindow(
          baselineCandidateMessages,
          activeRun?.assistantMsgId,
          activeRun?.runUid,
          pendingTurn ? [pendingTurn.localUserMessageId, pendingTurn.localAssistantMessageId] : [],
        ),
      })
    }
  }, [activeRun, baselineCandidateMessages, homeLocalSetupPromptOpen, homeMode, homeSheetState.phase, pendingTurn, sending])

  const homeModalOpen = homeMode && (homeSheetState.phase === 'open' || homeLocalSetupPromptOpen)
  const isHomeInlineComposer = homeMode && !homeModalOpen

  const closeHomeModal = useCallback(() => {
    setHomeLocalSetupPromptOpen(false)
    setHomePromptedNotInstalledEngine(false)
    if (
      homeRoundPhase === 'in_flight'
      || homeRoundPhase === 'awaiting_confirmation'
      || homeRoundPhase === 'interrupted'
    ) {
      setHomeSheetState(current => current.window
        ? { phase: 'minimized', window: current.window }
        : { phase: 'closed' })
    } else {
      setHomeSheetState({ phase: 'closed' })
      setHomeLocalFallbackSession(undefined)
    }
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [homeRoundPhase])

  const reopenHomeModalFromStrip = useCallback(() => {
    returningToLatest.current = true
    pendingSnapToBottomRef.current = true
    followTailRef.current = true
    setHomeSheetState(current => ({
      phase: 'open',
      window: current.window ?? startRecoveringCurrentTurnWindow(
        baselineCandidateMessages,
        activeRun?.assistantMsgId,
        activeRun?.runUid,
        pendingTurn ? [pendingTurn.localUserMessageId, pendingTurn.localAssistantMessageId] : [],
      ),
    }))
  }, [activeRun, baselineCandidateMessages, pendingTurn])

  const dismissHomeTaskStrip = useCallback(() => {
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalFallbackSession(undefined)
  }, [])

  useEffect(() => {
    if (!homeModalOpen || typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (
        detailMessage !== undefined
        || linkedRecord !== undefined
        || clearConfirmOpen
        || modelDialogOpen
        || addMenuOpen
        || deletionRequest !== undefined
        || shareThemeTarget !== undefined
        || stickerPackDetailTarget !== undefined
      ) {
        return
      }
      if (document.querySelector('[data-arkme-arko-execution-menu], [data-arkme-arko-thinking-menu], [role="menu"], [data-arkme-image-preview-viewport]')) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      closeHomeModal()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [
    addMenuOpen,
    clearConfirmOpen,
    closeHomeModal,
    deletionRequest,
    detailMessage,
    homeModalOpen,
    linkedRecord,
    modelDialogOpen,
    shareThemeTarget,
    stickerPackDetailTarget,
  ])

  const latestEarlierMessage = useMemo(() => {
    for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
      const candidate = visibleMessages[index]!
      if (candidate.role !== 'divider') return candidate
    }
    return undefined
  }, [visibleMessages])

  const hasEarlierHistory = latestEarlierMessage !== undefined || historyCursor !== undefined
  const surfaceStage: 'home' | 'full' = homeMode ? 'home' : 'full'
  const activeViewportMode: 'none' | 'home-modal' | 'full' = surfaceStage === 'full'
    ? 'full'
    : homeModalOpen
      ? 'home-modal'
      : 'none'
  const prevViewportModeRef = useRef(activeViewportMode)

  const timelineRows = useMemo(() => {
    const rows = visibleMessages.map(message => ({ kind: 'message' as const, message, at: message.orderAtMillis ?? message.createdAtMillis ?? Date.now(), key: message.id }))
    return rows.sort((a,b) => a.at - b.at || a.key.localeCompare(b.key))
  }, [visibleMessages])

  const displayedTimelineRows = useMemo(() => (
    homeMode
      ? timelineRows.filter(row => row.kind === 'message' && homeArkoSheetWindowContainsMessage(activeHomeWindow, row.message))
      : timelineRows
  ), [activeHomeWindow, homeMode, timelineRows])

  // Arm a deterministic bottom snap whenever entering a visible conversation
  // viewport (initial full mount, home -> full via sidebar/button/prefill,
  // home -> modal, or modal -> full), unless an explicit origin-anchor jump owns positioning.
  useLayoutEffect(() => {
    const previous = prevViewportModeRef.current
    prevViewportModeRef.current = activeViewportMode
    if (previous === activeViewportMode) return
    lastProgrammaticSnapRef.current = undefined
    pendingHistoryViewport.current = undefined
    if (activeViewportMode === 'none') {
      pendingSnapToBottomRef.current = false
      return
    }
    const startAtBottom = shouldStartArkoEntryAtBottom({
      hasPendingOriginAnchor: hasPendingMainOriginAnchorRef.current,
      hasActiveLocationTarget: locationTargetRef.current !== undefined,
    })
    pendingSnapToBottomRef.current = startAtBottom
    followTailRef.current = startAtBottom
  }, [activeViewportMode])

  useLayoutEffect(() => {
    if (activeViewportMode === 'none' || locationTarget === undefined) return
    const element = bodyRef.current?.querySelector<HTMLElement>(`[data-arko-selection-key="history:${locationTarget}"]`)
    element?.scrollIntoView?.({ block: 'center' })
  }, [activeViewportMode, locationTarget, historyWindow])

  // Single authoritative layout-time viewport positioner:
  // 1) Initial entry / explicit return-to-latest snaps synchronously before paint
  //    and reinforces through two animation frames for late Markdown/chunk layout.
  // 2) Pending earlier-history / non-tail background updates preserve the reading anchor.
  useLayoutEffect(() => {
    const snapshot = pendingHistoryViewport.current
    const body = bodyRef.current
    if (activeViewportMode === 'none' || !body || historyViewRef.current) {
      pendingHistoryViewport.current = undefined
      return
    }
    if (pendingSnapToBottomRef.current || returningToLatest.current) {
      pendingHistoryViewport.current = undefined
      if (displayedTimelineRows.length === 0) return
      pendingSnapToBottomRef.current = false
      returningToLatest.current = false
      followTailRef.current = true
      snapBodyToBottom(body)
      if (typeof requestAnimationFrame !== 'function') return
      let frame2 = 0
      const frame1 = requestAnimationFrame(() => {
        if (bodyRef.current && followTailRef.current && !historyViewRef.current) {
          snapBodyToBottom(bodyRef.current)
        }
        frame2 = requestAnimationFrame(() => {
          if (bodyRef.current && followTailRef.current && !historyViewRef.current) {
            snapBodyToBottom(bodyRef.current)
          }
        })
      })
      return () => {
        cancelAnimationFrame(frame1)
        if (frame2) cancelAnimationFrame(frame2)
      }
    }
    if (!snapshot) return
    pendingHistoryViewport.current = undefined
    if (snapshot.stickToBottom) {
      followTailRef.current = true
      snapBodyToBottom(body)
      return
    }
    const anchorOffset = arkmeConversationAnchorOffset(body, snapshot.anchorId)
    lastProgrammaticSnapRef.current = undefined
    body.scrollTop = arkmeConversationRestoredScrollTop(snapshot, {
      currentScrollTop: body.scrollTop, scrollHeight: body.scrollHeight,
      ...(anchorOffset === undefined ? {} : { anchorOffset }),
    })
    measureBottom.current()
  }, [activeViewportMode, displayedTimelineRows, historyWindow, loading, snapBodyToBottom])

  useEffect(() => {
    if (!homeModalOpen || inputDisabled) return
    const frame = requestAnimationFrame(() => {
      if (!inputDisabled) textareaRef.current?.focus()
    })
    return () => { cancelAnimationFrame(frame) }
  }, [homeModalOpen, inputDisabled])

  const openFullMainFromHome = useCallback(() => {
    arkmeUi.setArkoHomeExecutionMode('cloud')
    pendingHistoryViewport.current = undefined
    followTailRef.current = true
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalSetupPromptOpen(false)
    if (!homeModeRef.current && !historyViewRef.current && bodyRef.current !== null) {
      pendingSnapToBottomRef.current = false
      returningToLatest.current = false
      snapBodyToBottom(bodyRef.current)
    } else {
      returningToLatest.current = true
      pendingSnapToBottomRef.current = true
    }
    arkmeUi.showArko()
  }, [snapBodyToBottom])

  const openHomeReset = useCallback(() => {
    arkmeUi.setArkoHomeExecutionMode('cloud')
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalSetupPromptOpen(false)
    arkmeUi.showArkoHome({ resetVisit: true })
  }, [])

  const openDshSession = useCallback((sessionId: string) => {
    openLocalHarnessSessionFromArko(sessionId, () => { arkmeUi.showHarness() })
  }, [])

  const openDesktopWorkroom = useCallback((desk: ArkmeArkoDesktopWorkroom) => {
    openAccountHarnessSessionFromArko(
      { runtimeRef: desk.runtimeRef, sessionRef: desk.sessionRef, local: desk.local },
      profileUserId,
      accountKey,
      () => { arkmeUi.showHarness() },
    )
  }, [accountKey, profileUserId])

  const switchToLocalDsh = useCallback(() => {
    const engine = getDesktopDshEngineState()
    if (engine.upright && engine.status !== 'ready') {
      if (engine.status === 'idle') {
        void startDesktopDshEngine()
        arkmeUi.showHarness()
        return
      }
      if (homeMode) {
        setHomeLocalSetupPromptOpen(true)
        setHomeSheetState(current => ({
          phase: 'open',
          window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
        }))
        return
      }
      arkmeUi.showHarness()
      return
    }
    openLocalHarnessSessionFromArko(
      undefined,
      () => { arkmeUi.showHarness() },
      typeof document === 'undefined' ? undefined : document,
      profileUserId,
      accountKey,
    )
  }, [accountKey, baselineCandidateMessages, homeMode, profileUserId])

  const openSidebarDirectory = useCallback(() => {
    setArkoNavMode('sidebar')
    arkmeUi.openArkoDirectory()
  }, [setArkoNavMode])

  const createCloudThreadSession = useCallback(async () => {
    if (!accountKey) return
    try {
      const nextId = await arkoWorkroomsStore.createThread(accountKey)
      arkmeUi.showArkoThread(nextId)
    } catch (caught) {
      reportSurfaceError('thread-create', caught)
    }
  }, [accountKey, reportSurfaceError])

  const openCloudWorkroomTarget = useCallback((sessionId: number, title?: string, preferSplit = false) => {
    const shellWidth = shellRef.current?.clientWidth ?? 0
    if (preferSplit && surfaceStage !== 'home' && shellWidth >= 960) {
      arkmeUi.openArkoSplitWorkroom(sessionId, title)
      return
    }
    arkmeUi.showArkoThread(sessionId, title)
  }, [surfaceStage])

  const activeCloudWorkroomForDeck = useMemo(() => (
    unifiedWorkrooms.snapshot.cloudItems.find(item => item.status === 'waiting_user')
    ?? unifiedWorkrooms.snapshot.cloudItems.find(item => item.status === 'running')
    ?? unifiedWorkrooms.snapshot.cloudItems.find(item => item.unreadInMain)
  ), [unifiedWorkrooms.snapshot.cloudItems])

  const splitWorkroom = surfaceStage !== 'home' ? uiView.arkoSplitWorkroom : undefined

  const originLocateClearTimerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    if (originLocateClearTimerRef.current !== undefined) {
      window.clearTimeout(originLocateClearTimerRef.current)
      originLocateClearTimerRef.current = undefined
    }
  }, [])

  useEffect(() => {
    const anchor = uiView.arkoOriginAnchor
    if (!anchor || loading) return
    if (visibleMessages.length === 0 && historyError === '') return
    const { revision, origin } = anchor
    if (origin.surface !== 'arko_main') return
    const targetMsgId = origin.messageId
    const targetRunUid = origin.runUid
    const matched = visibleMessages.find(m =>
      (targetMsgId !== undefined && m.messageId === targetMsgId)
      || (targetRunUid !== undefined && targetRunUid !== '' && m.runUid === targetRunUid),
    )
    if (matched?.messageId !== undefined) {
      setHistoryWindow(undefined)
      historyViewRef.current = false
      pendingSnapToBottomRef.current = false
      returningToLatest.current = false
      lastProgrammaticSnapRef.current = undefined
      followTailRef.current = false
      locationTargetRef.current = matched.messageId
      setLocationTarget(matched.messageId)
      const matchedId = matched.messageId
      if (originLocateClearTimerRef.current !== undefined) {
        window.clearTimeout(originLocateClearTimerRef.current)
      }
      originLocateClearTimerRef.current = window.setTimeout(() => {
        originLocateClearTimerRef.current = undefined
        setLocationTarget(current => (current === matchedId ? undefined : current))
      }, 2200)
    } else {
      hasPendingMainOriginAnchorRef.current = false
      const wasHistoryView = historyViewRef.current
      setHistoryWindow(undefined)
      historyViewRef.current = false
      followTailRef.current = true
      lastProgrammaticSnapRef.current = undefined
      if (!homeMode && !wasHistoryView && bodyRef.current !== null && visibleMessages.length > 0) {
        pendingSnapToBottomRef.current = false
        returningToLatest.current = false
        snapBodyToBottom(bodyRef.current)
        scrollToBottom()
      } else {
        pendingSnapToBottomRef.current = true
        returningToLatest.current = true
      }
    }
    arkmeUi.consumeArkoOriginAnchor(revision)
    arkmeUi.setArkoHomeExecutionMode('cloud')
    setDestination('cloud')
    if (homeMode) arkmeUi.showArko()
  }, [historyError, homeMode, loading, scrollToBottom, snapBodyToBottom, uiView.arkoOriginAnchor?.revision, visibleMessages])

  useEffect(() => {
    const prefill = uiView.arkoPrefillDraft
    if (!prefill || !composerDraftKey) return
    const text = prefill.text.trim()
    arkmeUi.consumeArkoPrefillDraft(prefill.revision)
    if (!text) return
    arkmeUi.setArkoHomeExecutionMode('cloud')
    setDestination('cloud')
    arkmeComposerDraftStore.setRichText(composerDraftKey, text, [])
    requestAnimationFrame(() => { textareaRef.current?.focus() })
  }, [composerDraftKey, uiView.arkoPrefillDraft?.revision])

  useEffect(() => {
    if (typeof document === 'undefined' || !composerDraftKey) return
    const onPrefill = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string }>).detail
      const text = detail?.text?.trim()
      if (!text) return
      arkmeUi.setArkoHomeExecutionMode('cloud')
      setDestination('cloud')
      arkmeComposerDraftStore.setRichText(composerDraftKey, text, [])
      requestAnimationFrame(() => { textareaRef.current?.focus() })
    }
    document.addEventListener('arkme:arko-prefill', onPrefill)
    return () => { document.removeEventListener('arkme:arko-prefill', onPrefill) }
  }, [composerDraftKey])

  const handleSelectSuggestion = useCallback((suggestion: ArkoHomeSuggestion, immediate: boolean) => {
    const targetMode: ArkmeArkoExecutionMode = suggestion.destination === 'local' && !isWebMode
      ? 'local'
      : (executionMode === 'local' && suggestion.destination === 'cloud' ? 'auto' : executionMode)
    if (suggestion.destination === 'local' && !isWebMode) {
      setExecutionMode('local')
    }
    setDestination('cloud')
    if (immediate) {
      void send(suggestion.label, null, 'cloud', targetMode)
      return
    }
    if (composerDraftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(composerDraftKey, suggestion.label, [])
    }
    requestAnimationFrame(() => { textareaRef.current?.focus() })
  }, [composerDraftKey, executionMode, isWebMode, send, setExecutionMode])

  const composerElement = <div data-arkme-arko-composer-seat style={{ position: 'relative', flex: 'none', boxSizing: 'border-box', paddingRight: isHomeInlineComposer ? 0 : 'calc(var(--dsh-scrollbar-width, 8px) + 2px)' }}>
    {messageActions.selecting && <div style={{ position: 'absolute', inset: 0, zIndex: 35, display: 'grid', background: arkmeTheme.layer2 }}>{messageActions.selectionBar}</div>}
    {!messageActions.selecting && (notice !== '' || activeErrorMessage !== '') && (
      <div
        data-arkme-arko-feedback-bar="true"
        style={{
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          ...(isHomeInlineComposer
            ? { padding: '0 0 8px', width: '100%', maxWidth: '100%' }
            : homeModalOpen
              ? { padding: '0 16px 8px', width: '100%' }
              : {
                  width: 'min(100%, calc(var(--dsh-composer-card-max-width, 952px) + 48px))',
                  marginInline: 'auto',
                  padding: '0 24px 8px',
                }),
        }}
      >
        {notice !== '' && <div role="status" data-arkme-arko-notice="true" style={{ ...styles.notice, ...styles.feedbackRow, width: '100%', margin: 0, boxSizing: 'border-box' }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{notice}</span>
          <button
            data-arkme-feedback="neutral"
            type="button"
            aria-label={tr('关闭提示')}
            style={{ width: 24, height: 24, padding: 0, border: 0, borderRadius: 6, background: 'transparent', color: arkmeTheme.accent, display: 'grid', placeItems: 'center', cursor: 'pointer', flex: 'none' }}
            onClick={() => { setNotice('') }}
          >
            <X size={14} aria-hidden />
          </button>
        </div>}
        {activeErrorMessage !== '' && <div role="alert" data-arkme-arko-error="true" style={{ ...styles.error, ...styles.feedbackRow, width: '100%', margin: 0, boxSizing: 'border-box' }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{activeErrorMessage}</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
            {activeErrorCanRetry && (
              <button
                data-arkme-feedback="neutral"
                data-arkme-arko-error-retry="true"
                type="button"
                style={styles.retryButton}
                disabled={retryingFeedbackError || clearing || selectingModel || (activeErrorSource === 'session' && interactionLocked)}
                onClick={() => { void retryFeedbackError() }}
              >
                {tr('重试')}
              </button>
            )}
            {activeErrorSuggestsModelSwitch && !isDesktopDestination && (
              <button
                data-arkme-feedback="neutral"
                data-arkme-arko-switch-model="true"
                type="button"
                style={styles.retryButton}
                disabled={interactionLocked || clearing || selectingModel}
                onClick={openModelMenu}
              >
                {hasVisionModelOption ? tr('切换支持图片的模型') : tr('切换模型')}
              </button>
            )}
            <button
              data-arkme-feedback="neutral"
              data-arkme-arko-error-dismiss="true"
              type="button"
              aria-label={tr('关闭错误提示')}
              style={{ width: 24, height: 24, padding: 0, border: 0, borderRadius: 6, background: 'transparent', color: colors.danger, display: 'grid', placeItems: 'center', cursor: 'pointer', flex: 'none' }}
              onClick={dismissFeedbackError}
            >
              <X size={14} aria-hidden />
            </button>
          </span>
        </div>}
      </div>
    )}
    <footer
      data-arkme-arko-composer
      data-arkme-home-inline-composer={isHomeInlineComposer ? 'true' : undefined}
      data-arkme-width-composer
      ref={composerRef}
      aria-hidden={messageActions.selecting || undefined}
      {...(messageActions.selecting ? { inert: '' } : {})}
      style={{
        ...styles.composer,
        ...(isHomeInlineComposer ? { padding: 0, width: '100%', maxWidth: '100%' } : homeModalOpen ? { padding: '0 16px 14px' } : {}),
        ...(messageActions.selecting ? { visibility: 'hidden', pointerEvents: 'none' } : {}),
      }}
      onDragOver={event => { if (!isDesktopDestination && event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = inputDisabled ? 'none' : 'copy' } }}
      onDrop={event => { if (!isDesktopDestination && event.dataTransfer.types.includes('Files')) { event.preventDefault(); if (!inputDisabled && !messageActions.selecting) imageDraft.add(Array.from(event.dataTransfer.files)) } }}
      onClick={event => { focusArkmeComposerFromClick(textareaRef.current, event) }}>
      {addMenuOpen && <ArkmeActionMenu label={tr('添加内容')} side="top" getAnchorRect={() => addButtonRef.current?.getBoundingClientRect() ?? null}
        onClose={() => setAddMenuOpen(false)} actions={[
          { id: 'images', label: tr('添加图片'), onSelect: () => { setAddMenuOpen(false); imageInputRef.current?.click() } },
          { id: 'files', label: tr('添加文件'), onSelect: () => { setAddMenuOpen(false); fileInputRef.current?.click() } },
        ]} />}
      <input ref={imageInputRef} aria-label={tr('添加 Arko 图片')} type="file" multiple hidden accept={ARKO_IMAGE_MIME_TYPES.join(',')}
        onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; if (!inputDisabled) imageDraft.add(files) }} />
      <input ref={fileInputRef} aria-label={tr('添加 Arko 文件')} type="file" hidden accept={ARKO_INPUT_FILE_ACCEPT}
        onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; if (!inputDisabled) imageDraft.addFiles(files) }} />
      <div style={arkmeConversationComposerLayout.composerStack}>
      {!homeMode && <ArkmeComposerInfoRow destination={isRemoteDestination
        ? tr('{v0} · {v1}', { v0: displayName, v1: destination.desktopName })
        : executionMode === 'local'
        ? tr('{v0} · {v1}', { v0: displayName, v1: localDesktopName || tr('本机电脑') })
        : executionMode === 'cloud_workspace'
        ? tr('{v0} · {v1}', { v0: displayName, v1: tr('云电脑') })
        : displayName} focused={composerInputFocused} />}
      <div ref={composerInputBoundaryRef} data-arkme-arko-input-card
        className="arkme-conversation-composer-inner" data-arkme-primary-composer="true"
        data-arkme-composer-focused={composerInputFocused ? 'true' : 'false'}
        style={{
          ...styles.composerInner,
          ...(isHomeInlineComposer ? styles.homeComposerCard : {}),
          ...arkmeConversationComposerFocusStyle(composerInputFocused),
          ...arkmeConversationComposerBorder(composerInputFocused ? colors.border : isHomeInlineComposer ? arkmeTheme.borderSoft : 'transparent', false, false),
        }}>
      {!imageDraftSending && draftSnapshot.attachments.length > 0 && <div style={{ padding: '4px 4px 0' }}>
        {desktopAttachmentBlocked && <div role="alert" data-arkme-desktop-attachment-notice="true" style={{ fontSize: 12, color: colors.danger, marginBottom: 4, padding: '4px 6px', borderRadius: 6, background: arkmeTheme.dangerSoft }}>
          {tr('电脑直连模式暂不支持发送图片或文件，请切换回云端模式或移除附件')}
        </div>}
        <ArkoImageDraftStrip key={accountKey}
        attachments={draftSnapshot.attachments} draftKey={composerDraftKey} disabled={inputDisabled} /></div>}
      {imageDraftSending && <div aria-hidden style={{ ...styles.textarea, ...(isHomeInlineComposer ? { minHeight: 22, maxHeight: 132, lineHeight: '22px' } : {}), color: colors.secondary }}>{composerPlaceholder}</div>}
      <ArkmeDocumentComposerInput
        format="text"
        key={accountKey}
        ref={textareaRef}
        style={imageDraftSending
          ? { ...styles.textarea, display: 'none' }
          : {
              ...styles.textarea!,
              ...(isHomeInlineComposer ? { minHeight: 22, maxHeight: 132, lineHeight: '22px', fontSize: 13.5 } : { minHeight: 24, maxHeight: 168, lineHeight: '22px' }),
            }}
        value={draft}
        emojis={draftSnapshot.emojis}
        maxLength={arkoQuestionMaxLength}
        placeholder={composerPlaceholder}
        ariaLabel={tr("发送给 {v0}", { v0: displayName })}
        disabled={inputDisabled || messageActions.selecting}
        onFocus={() => {
          setComposerInputFocused(true)
          if (!isWebMode && (executionMode === 'auto' || executionMode === 'local')) {
            const engine = getDesktopDshEngineState()
            if (isDesktopDshEngineInstalled(engine) && engine.upright && engine.status === 'idle') {
              void startDesktopDshEngine().catch(() => undefined)
            }
          }
        }}
        onBlur={() => { setComposerInputFocused(false) }}
        onRichTextChange={(text, emojis) => { arkmeComposerDraftStore.setRichText(composerDraftKey, text, emojis) }}
        onPaste={event => {
          const files = Array.from(event.clipboardData.files ?? [])
          if (files.length && !isDesktopDestination) { event.preventDefault(); if (!inputDisabled) imageDraft.add(files) }
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (!sendDisabled && hasDraftContent
              && (isDesktopDestination || session !== undefined) && profileUserId !== undefined) void send()
          }
        }}
      />
      <div style={styles.tools}>
        {!isDesktopDestination && <ArkmeComposerToolButton ref={addButtonRef} aria-label={tr('添加内容')} aria-haspopup="menu" aria-expanded={addMenuOpen}
          disabled={inputDisabled || messageActions.selecting} onPointerDown={event => event.stopPropagation()} onClick={() => setAddMenuOpen(value => !value)}>
          <ArkmeComposerPlusIcon />
        </ArkmeComposerToolButton>}
        <ArkmeEmojiPicker
          key={accountKey}
          mode="text"
          stickerPacksEnabled
          disabled={inputDisabled || messageActions.selecting}
          accountKey={accountKey}
          scopeKey={composerDraftKey}
          onLaunchWorkshop={context => { arkmeStickerPackStore.openWorkshop(context) }}
          getCaretGeometry={() => textareaRef.current?.getCaretGeometry()}
          getEditorGeometry={() => textareaRef.current?.getEditorGeometry()}
          getAnchorElement={() => composerRef.current}
          onBeforeToggle={() => { textareaRef.current?.captureSelection() }}
          onSelect={insertEmoji}
        />
        <ArkmeDictationButton scopeKey={composerDraftKey} active={!messageActions.selecting} disabled={inputDisabled} getTarget={() => textareaRef.current?.createDictationTarget?.()} onBusyChange={setDictationBusy} />
        <ArkoExecutionModePill
          mode={executionMode}
          cloudWorkspaceSupported={catalog?.cloudWorkspaceSupported}
          localDesktopName={localDesktopName}
          disabled={messageActions.selecting}
          onChange={next => {
            setExecutionMode(next)
            if (next !== 'local') setHomeLocalSetupPromptOpen(false)
            if (next === 'cloud' || next === 'cloud_workspace') setHomePromptedNotInstalledEngine(false)
          }}
          onRequestLocalEngineSetup={() => {
            setHomeLocalSetupPromptOpen(true)
            if (homeMode) {
              setHomeSheetState(current => ({
                phase: 'open',
                window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
              }))
            }
          }}
        />
        <ArkoThinkingModePill
          mode={thinking.mode}
          disabled={messageActions.selecting}
          onChange={next => { void thinking.selectMode(next) }}
        />
        <div style={styles.hintRow}>
          {hint !== '' && <span style={{ ...styles.hint, ...(thinking.error ? { color: colors.danger } : {}) }} title={hint}>{hint}</span>}
          {pendingTurn !== undefined && !sending && !preparingTurn && activeRun === undefined && <span style={styles.pendingActions}>
            <button data-arkme-feedback="neutral" type="button" style={styles.pendingRetryButton} disabled={discardingPending} onClick={() => { void submitTurn(pendingTurn) }}>{tr("重试确认")}</button>
            <button data-arkme-feedback="neutral" type="button" style={styles.pendingDiscardButton} disabled={discardingPending} onClick={() => { void discardPendingTurn(pendingTurn) }}>{tr("放弃本次发送")}</button>
          </span>}
        </div>
        {!isDesktopDestination && <button data-arkme-feedback="neutral"
          ref={modelButtonRef}
          type="button"
          aria-label={tr("选择模型")}
          aria-haspopup="dialog"
          aria-expanded={modelDialogOpen}
          title={selectedModelOption
            ? `${selectedModel}（${selectedModelOption.imageInput ? tr('支持图片') : tr('仅文本')}）`
            : modelError !== ''
              ? tr('{v0}：{v1}（点击重试）', { v0: selectedModel, v1: modelError })
              : selectedModel}
          style={{ ...styles.modelTrigger, opacity: interactionLocked || clearing || selectingModel ? .55 : 1 }}
          disabled={interactionLocked || clearing || selectingModel}
          onClick={event => { toggleModelMenu(event.currentTarget) }}
        ><span style={styles.modelLabel}>{selectedModel}</span><CaretDownIcon size={12} style={{ flex: 'none' }} aria-hidden /></button>}
        {activeRun === undefined ? <ArkmeComposerSendButton
          ariaLabel={tr("发送")}
          shortcutHint={attachmentPreparationHint(draftSnapshot.attachments) ?? "Enter"}
          disabled={sendDisabled || !hasDraftContent}
          onClick={() => { void send() }}
        /> : <button data-arkme-feedback="neutral"
          type="button"
          data-arkme-arko-send
          title={tr("停止当前任务")}
          aria-label={tr("停止当前 Arko 任务")}
          style={{ ...arkmeComposerSendButtonStyle, ...styles.stop, opacity: cancelling ? .45 : 1 }}
          disabled={cancelling}
          onClick={() => { void cancelActiveRun() }}
        ><span aria-hidden>■</span></button>}
      </div>
    </div></div></footer>
  </div>

  const workroomStripNode = <ArkoWorkroomStrip
    items={unifiedWorkrooms.stripItems}
    onSelectItem={item => {
      if (item.source === 'cloud' && item.sessionId !== undefined) {
        openCloudWorkroomTarget(item.sessionId, item.title, item.group === 'waiting_user')
      } else if (item.source === 'desktop' && item.sessionRef) {
        openDesktopWorkroom({
          key: item.id,
          runtimeRef: item.runtimeRef ?? '',
          sessionRef: item.sessionRef,
          title: item.title,
          desktopName: item.desktopName ?? tr('本机电脑'),
          local: item.local !== false,
          sameDesktop: item.local !== false,
          online: item.online !== false,
          status: item.status,
          unread: item.group === 'unread',
          updatedAtMillis: item.updatedAtMillis,
        })
      }
    }}
    onCancelCloudItem={item => {
      if (item.sessionId !== undefined && item.assistantMessageId !== undefined && item.runUid !== undefined) {
        void arkoWorkroomsStore.cancelCloudRun(item.sessionId, item.assistantMessageId, item.runUid)
      }
    }}
    onMarkAllRead={ids => { void arkoWorkroomsStore.markRead(ids) }}
  />

  const showHomeLocalEnginePanel = homeLocalSetupPromptOpen
    && !isWebMode
    && desktopEngine.upright
    && desktopEngine.status !== 'ready'

  const latestWindowPreview = useMemo(() => {
    for (let i = homeModalMessages.length - 1; i >= 0; i -= 1) {
      const m = homeModalMessages[i]!
      if (m.role === 'divider') continue
      const reportText = formatArkoWorkroomReportPreview(m.workroomReport)
      if (reportText) return reportText
      const text = normalizePreviewDisplayText(m.text, { isMarkdown: true, maxLength: 96 })
      if (text) return text
    }
    return homeLocalFallbackSession?.promptText ?? ''
  }, [homeLocalFallbackSession?.promptText, homeModalMessages])

  const showHomeTaskStrip = homeMode
    && !homeModalOpen
    && homeSheetState.phase === 'minimized'
    && (homeRoundPhase !== 'idle' || homeLocalFallbackSession !== undefined)

  const homeTaskStripMeta = useMemo(() => {
    if (homeRoundPhase === 'awaiting_confirmation') {
      return { color: '#f57c00', title: tr('等你确认操作 · 点击处理'), dismissible: false }
    }
    if (homeRoundPhase === 'in_flight') {
      return { color: '#5686fe', title: tr('{v0} 正在处理中…', { v0: displayName }), dismissible: false }
    }
    if (homeRoundPhase === 'interrupted') {
      return { color: '#e5484d', title: tr('任务未完成 · 点击查看'), dismissible: true }
    }
    return { color: '#20c66a', title: tr('已回复 · 点击查看'), dismissible: true }
  }, [displayName, homeRoundPhase])

  const homeModalModeLabel = executionMode === 'local'
    ? (localDesktopName ? `${tr('本机')} · ${localDesktopName}` : tr('本机执行'))
    : executionMode === 'cloud_workspace'
      ? tr('云电脑沙箱')
      : executionMode === 'cloud'
        ? tr('仅云端')
        : undefined

  const conversationViewportNode = <>
    <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
    {historyWindow !== undefined && !homeMode && <div role="navigation" aria-label={tr('Arko 历史定位')} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 22px', fontSize: 12, color: colors.secondary }}>
      <span>{tr('历史消息')} · {historyWindow.items.length}</span>
      <button type="button" style={styles.retryButton} disabled={windowLoading || !historyWindow.hasBefore} onClick={() => { void pageWindow('desc') }}>{tr('更早')}</button>
      <button type="button" style={styles.retryButton} disabled={windowLoading || !historyWindow.hasAfter} onClick={() => { void pageWindow('asc') }}>{tr('更晚')}</button>
      {windowLoading && <span role="status">{tr('正在读取…')}</span>}
      {windowError && <span role="alert">{windowError.message}<button type="button" style={styles.retryButton} disabled={windowLoading} onClick={() => { void pageWindow(windowError.direction) }}>{tr('重试历史读取')}</button></span>}
      {historyWindow.items.some(item => item.orderAtMillis && arkoHistoryDate(item.orderAtMillis) !== arkoHistoryDate(item.createdAtMillis)) && <span>{tr('日历按历史排序日期定位，消息保留原显示时间')}</span>}
    </div>}
    <div ref={setBodyNode} data-arkme-width-viewport data-arko-message-viewport style={styles.body}
      onWheel={() => { lastProgrammaticSnapRef.current = undefined }}
      onTouchStart={() => { lastProgrammaticSnapRef.current = undefined }}
      onScroll={event => {
        const node = event.currentTarget
        const decision = evaluateArkoViewportScroll({
          metrics: readArkoScrollMetrics(node),
          inHistoryWindow: historyViewRef.current,
          wasFollowingTail: followTailRef.current,
          pendingBottomSnap: pendingSnapToBottomRef.current,
          lastProgrammaticSnap: lastProgrammaticSnapRef.current,
        })
        followTailRef.current = decision.followTail
        if (decision.clearProgrammaticSnap) lastProgrammaticSnapRef.current = undefined
        if (decision.resnapToBottom) {
          snapBodyToBottom(node)
          return
        }
        if (!decision.followTail && historySentinelIntersectingRef.current) {
          maybeTriggerEarlierLoad(node)
        }
        bottomVisibility.measure()
      }}>
      {showHomeLocalEnginePanel && <div style={{ width: 'min(780px, 100%)', margin: '0 auto 14px' }}>
        <ArkmeDshEnginePanel
          variant="inline"
          context="arko-local"
          engine={desktopEngine}
          onStart={desktopEngine.start}
          onInstallAndStart={desktopEngine.installAndStart}
          onCancelInstall={desktopEngine.cancelInstall}
          onRestart={desktopEngine.restart}
          onRepairSafeMode={desktopEngine.repairSafeMode}
          onReturnHome={() => {
            setHomeLocalSetupPromptOpen(false)
            setExecutionMode('auto')
          }}
        />
      </div>}
      {homeMode && homeLocalFallbackSession !== undefined && <div
        data-arkme-home-local-fallback-card="true"
        style={{
          width: 'min(780px, 100%)',
          margin: '0 auto 14px',
          padding: '12px 14px',
          borderRadius: 14,
          border: `1px solid ${arkmeTheme.border}`,
          background: arkmeTheme.elevated,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
            {tr('已派发至本机「{v0}」执行', { v0: homeLocalFallbackSession.desktopName })}
          </div>
          <div style={{ fontSize: 12, color: colors.secondary, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {homeLocalFallbackSession.promptText}
          </div>
        </div>
        <button
          type="button"
          data-arkme-feedback="neutral"
          data-arkme-home-open-local-workbench="true"
          style={styles.homeModalActionBtn}
          onClick={() => { switchToLocalDsh() }}
        >
          <span>{tr('打开本机工作台 ↗')}</span>
        </button>
      </div>}
      {historyWindow === undefined && historyError !== '' && <div style={{ ...styles.error, ...styles.feedbackRow }}>
        <span>{historyError}</span>
        <button data-arkme-feedback="neutral" type="button" style={styles.retryButton} disabled={historyLoading} onClick={() => {
          if (historyErrorKind === 'latest') void retryHistory()
          else void loadEarlier(true)
        }}>
          {historyLoading ? tr("加载中...") : tr("重新加载")}
        </button>
      </div>}
      {!homeMode && historyWindow === undefined && <div ref={historySentinelRef} style={styles.historySentinel} />}
      {!homeMode && historyWindow === undefined && historyLoading && <div style={styles.historyLoading} role="status">{tr("正在加载更早内容…")}</div>}
      {!loading && historyError === '' && !showHomeLocalEnginePanel && homeLocalFallbackSession === undefined && displayedTimelineRows.length === 0 && (
        <div style={styles.empty}>{homeMode ? tr('在下方输入即可继续与 {v0} 对话', { v0: displayName }) : tr("暂无对话记录")}</div>
      )}
      {displayedTimelineRows.length > 0 && <ul ref={setRecordsNode} style={styles.records} data-arkme-message-selection-scope data-arkme-message-selecting={messageActions.selecting}>
        <WindowedTimelineRows scrollport={bodyRef} rowIds={displayedTimelineRows.map(row=>({id:row.key}))} anchorId={locationTarget!==undefined ? `history:${locationTarget}` : undefined}>
        {displayedTimelineRows.map((row, index) => {
          const startsDay = row.message.role!=='divider' && (index===0 || dayKey(displayedTimelineRows[index-1]!.at)!==dayKey(row.at))
          const item = row.message

          const activity = arkoRunActivityLabel(item.runStatus)
          const showThinking = item.role === 'assistant'
            && shouldShowArkoThinking(item.status, item.reasoning)
          const actionItem = messageActionItems.find(candidate => candidate.id === item.id)
          const selectedForAction = messageActions.selectedIds.has(item.id)
          return <Fragment key={item.id}>
          {startsDay && <li style={arkmeConversationMessageLayout.date}><ArkmeConversationDate at={item.createdAtMillis!} /></li>}
          {item.role === 'divider' ? <li data-arkme-width-anchor={item.id} data-arkme-width-role="divider" style={{ ...styles.row, justifyContent: 'center' }}>
            <span style={styles.divider}>{item.text}</span>
          </li> : <li
            data-arkme-width-anchor={item.id}
            data-arkme-width-role={item.role}
            data-arkme-width-preview={item.text.slice(0, 320)}
            data-arkme-width-avatar={item.role === 'user' ? userProfile?.avatarRef : undefined}
            data-arkme-width-sender={item.role === 'user' ? userProfile?.displayName || userProfile?.nickname || '我' : displayName}
            data-arkme-width-sender-kind={item.role === 'user' ? 'human' : 'arko'}
            data-arkme-conversation-row={item.id}
            data-arko-selection-key={item.id}
            data-arko-at={item.createdAtMillis} data-arko-order-at={item.orderAtMillis}
            data-arko-located={locationTarget !== undefined && locationTarget === item.messageId ? 'true' : undefined}
            style={{ ...styles.row, ...(item.role === 'user' ? styles.rowMe : styles.rowArko), ...(messageActions.selecting ? { ...messageSelectionStyles.rowSelectAvatarMode, marginBottom: 23 } : {}), ...(selectedForAction ? messageSelectionStyles.rowSelectedForAction : {}) }}
            onClick={event => {
              if (!messageActions.selecting) return
              if (event.target instanceof Element && event.target.closest('button,a,input,textarea,[role=link]')) return
              messageActions.toggle({ id: item.id, copyText: item.text })
            }}
          >
              {messageActions.selecting && <ArkmeMessageSelectionControl anchor="avatar"
                checked={selectedForAction}
                disabled={!messageActions.canSelectMany}
                onToggle={() => { messageActions.toggle({ id: item.id, copyText: item.text }) }}
              />}
            <div
              data-arkme-message-line={item.role === 'user' ? 'self' : 'other'}
              style={{ ...styles.line, ...(item.role === 'user' ? styles.lineMe : {}), ...(messageActions.selecting ? { minWidth: 0, marginBottom: 0 } : {}) }}>
              <span data-arkme-message-avatar="true" style={styles.avatar} aria-hidden>{item.role === 'user'
                ? <ArkmeUserAvatar
                  {...(userProfile?.avatarRef === undefined ? {} : { avatarRef: userProfile.avatarRef })}
                  size={34}
                />
                : <ArkmeArkoAvatar size={34} />}</span>
              <div style={{ ...styles.messageBody, ...(item.role === 'user' ? styles.messageBodyMe : {}) }}>
                {item.role === 'assistant' && <span style={styles.sender}>{displayName}</span>}
                {showThinking && <ArkoThinkingPanel
                  {...(item.reasoning === undefined ? {} : { reasoning: item.reasoning })}
                  {...(activity === undefined ? {} : { activity })}
                />}
                {(() => {
                  const stickerLaunchRefs = item.role === 'assistant' ? extractStickerPackLaunchRefs(item.text) : []
                  const stickerWorkshopJobRefs = item.role === 'assistant' ? extractStickerWorkshopJobRefs(item.text) : []
                  const displayBubbleText = item.role === 'assistant' && stickerWorkshopJobRefs.length > 0
                    ? stripStickerWorkshopJobMarkers(item.text)
                    : item.text
                  return <>
                    {item.workroomReport !== undefined ? <ArkoWorkroomReportCardView
                      card={item.workroomReport}
                      accountScope={accountKey}
                      fullMessageText={item.text}
                      renderMarkdown={md => <div data-arkme-message-text-flow="true"><ArkmeMarkdownBody text={md} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 13.5, lineHeight: 1.62 }} /></div>}
                      onOpenTarget={(targetSessionId, targetTitle) => { openCloudWorkroomTarget(targetSessionId, targetTitle, true) }}
                      onOpenDesktopTarget={(runtimeRef, sessionRef, targetTitle, desktopName) => {
                        const clickAccountKey = accountKey
                        void resolveDesktopWorkroomReportTargetAsync(clickAccountKey, {
                          runtimeRef,
                          sessionRef,
                          title: targetTitle,
                          ...(desktopName === undefined ? {} : { desktopName }),
                        }).then(target => {
                          if (accountKeyRef.current !== clickAccountKey) return
                          openDesktopWorkroom(target)
                        })
                      }}
                    /> : item.delegatedFromMain !== undefined ? <ArkoDelegatedHandoffCardView
                      meta={item.delegatedFromMain}
                      onOpenOrigin={origin => { arkmeUi.showArkoOrigin(origin) }}
                    /> : (displayBubbleText.trim() !== '' || (item.contentBlocks?.length ?? 0) > 0 || item.status === 'error') && <div
                      className="arkme-timed-bubble"
                      data-arkme-bubble-role={item.role}
                      role="button"
                      tabIndex={messageActions.selecting ? -1 : 0}
                      aria-description={item.role === 'user' ? '查看提问详情' : '查看回复详情'}
                      ref={detailMessage?.id === item.id ? node => {
                        if (node !== null) detailTriggerRef.current = node
                      } : undefined}
                      aria-haspopup="dialog"
                      onClick={event => {
                        if (messageActions.selecting || event.defaultPrevented) return
                        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
                        if (event.target.closest('a,button,input,textarea,select,audio,video,[contenteditable],[role=link],[role=slider]')) return
                        if (window.getSelection()?.toString()) return
                        openMessageDetail(item.id, event.currentTarget)
                      }}
                      onKeyDown={event => {
                        if (messageActions.selecting || event.target !== event.currentTarget || event.repeat
                          || (event.key !== 'Enter' && event.key !== ' ')) return
                        event.preventDefault()
                        openMessageDetail(item.id, event.currentTarget)
                      }}
                      onContextMenu={event => { if (actionItem !== undefined) messageActions.openMenu(actionItem, event) }}
                      style={{
                      ...styles.bubble, cursor: messageActions.selecting ? undefined : 'pointer',
                      ...(item.role === 'user' ? styles.bubbleMe : styles.bubbleArko),
                      ...(item.status === 'error' ? styles.bubbleError : {}),
                    }}>
                      <ArkoMessageImages {...(item.contentBlocks === undefined ? {} : { blocks: item.contentBlocks })} />
                      {displayBubbleText !== '' && <ArkmeSelectableMessageText text={displayBubbleText} target={messageActions.selecting ? undefined : arkoMessageMarkTarget(item, markSourceRef)} style={{ minWidth: 0, maxWidth: '100%' }}>
                        {item.role === 'assistant' ? <div data-arkme-message-text-flow="true"><ArkmeMarkdownBody text={item.text} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 14, lineHeight: 1.62 }} /></div>
                          : <p data-arkme-plain-text style={styles.text}><ArkmeRichText text={displayBubbleText} linkLabelMode="raw" highlightMentions={false} /></p>}
                      </ArkmeSelectableMessageText>}
                      {item.createdAtMillis !== undefined && <ArkmeMessageTimestamp at={item.createdAtMillis} />}
                    </div>}
                    <ArkmeMessageStickerCards
                      launchRefs={stickerLaunchRefs}
                      workshopJobRefs={stickerWorkshopJobRefs}
                      keyPrefix={item.id}
                      onOpenDetail={openStickerPackDetail}
                    />
                  </>
                })()}
                {item.role === 'assistant' && (() => {
                  const previewKey = item.sessionId !== undefined && item.messageId !== undefined
                    ? `${String(item.sessionId)}:${String(item.messageId)}`
                    : undefined
                  const themePreview = previewKey ? appearanceSnap.previews[previewKey] : undefined
                  const pendingShot = previewKey ? screenshotActions[previewKey] : undefined
                  if (!themePreview && !pendingShot) return null
                  return <>
                    {themePreview && <ArkmeArkoThemePreviewCard
                      preview={themePreview}
                      onRetune={prompt => {
                        if (composerDraftKey) arkmeComposerDraftStore.setRichText(composerDraftKey, prompt, [])
                        setDestination('cloud')
                        requestAnimationFrame(() => { textareaRef.current?.focus() })
                      }}
                      onOpenSettingsEditor={theme => {
                        arkmeAppearanceThemeStore.stageCustomizeTheme(theme)
                        arkmeUi.openDshSettings('arkme-appearance')
                      }}
                      onShare={(theme, cardLayout) => {
                        setShareThemeTarget({ theme, ...(cardLayout ? { cardLayout } : {}) })
                      }}
                    />}
                    {pendingShot && previewKey && <div style={{ maxWidth: 440 }}>
                      <DesktopScreenshotConfirmCard
                        action={pendingShot}
                        currentPageId="desktop:arko:main"
                        currentPageTitle={displayName}
                        expectedUserId={profileUserId}
                        onResolved={() => {
                          setScreenshotActions(prev => {
                            if (!(previewKey in prev)) return prev
                            const next = { ...prev }
                            delete next[previewKey]
                            return next
                          })
                        }}
                      />
                    </div>}
                  </>
                })()}
              </div>
            </div>
          </li>}
        </Fragment>})}
      </WindowedTimelineRows></ul>}
      {homeMode && activeHomeWindow !== undefined && activeRun === undefined && !sending && activeDelegatedRunning && (
        <div
          data-arkme-home-delegated-live-status="true"
          role="status"
          style={{
            width: 'min(780px, 100%)',
            margin: '4px auto 12px',
            padding: '9px 13px',
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.elevated,
            fontSize: 12.5,
            color: colors.secondary,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span style={{ width: 8, height: 8, borderRadius: 999, background: '#5686fe', flex: 'none' }} aria-hidden />
          <span>{tr('正在本机「{v0}」上查看并处理，完成后将在此直接展示完整结果…', { v0: localDesktopName || tr('当前电脑') })}</span>
        </div>
      )}
      {homeMode && !isWebMode && desktopEngine.upright && !isDesktopDshEngineInstalled(desktopEngine) && !showHomeLocalEnginePanel
        && homePromptedNotInstalledEngine && (executionMode === 'auto' || executionMode === 'local') && (
        <div
          data-arkme-home-inline-engine-cta="true"
          style={{
            width: 'min(780px, 100%)',
            margin: '4px auto 12px',
            padding: '10px 14px',
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.border}`,
            background: arkmeTheme.elevated,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <span style={{ fontSize: 12.5, color: colors.secondary }}>
            {tr('开启本机引擎后，{v0} 即可在「自动」模式下直接读取与整理这台电脑上的本地文件夹。', { v0: displayName })}
          </span>
          <button
            type="button"
            data-arkme-feedback="primary"
            data-arkme-home-inline-engine-cta-btn="true"
            style={styles.homeModalActionBtn}
            onClick={() => { setHomeLocalSetupPromptOpen(true) }}
          >
            <span>{tr('开启本机引擎')}</span>
          </button>
        </div>
      )}
    </div>

    <ArkmeConversationBottomControl showBackToBottom={bottomVisibility.visible || (!homeMode && historyWindow !== undefined)}
      historical={!homeMode && historyWindow !== undefined} newMessageCount={0} onReturnToLatest={returnToLatest} />
    <RegionMarquee getStartArea={() => composerRef.current && composerInputBoundaryRef.current
      ? { element: composerRef.current, boundary: composerInputBoundaryRef.current } : undefined} viewportRef={bodyRef} scopeKey={messageSelectionScope}
      enabled={!homeMode && detailMessage === undefined && !loading && !clearing && !modelDialogOpen && !clearConfirmOpen && messageActions.canSelectMany}
      getItems={() => [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-arko-selection-key]') ?? [])].map(element => ({ key: element.dataset.arkoSelectionKey!, element }))}
      onCommit={messageActions.selectMany}
      style={{ border: `1px solid ${arkmeTheme.accent}`, background: `color-mix(in srgb, ${arkmeTheme.accent} 16%, transparent)` }}
    />
    </div>
    {!messageActions.selecting && detailMessage !== undefined && <ArkmeDetailShell
      returnFocusRef={detailTriggerRef}
      bodyRef={detailBodyRef}
      title={tr("消息详情")}
      label={tr("消息详情")}
      resizeLabel="调整消息详情宽度"
      onClose={() => { setDetailSelection(undefined) }}
      onPointerDownOutside={event => {
        const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement
        // Portalled selection tools and foreground overlays own their interaction.
        if (target?.closest('[data-arkme-text-selection-toolbar], [role="menu"], [aria-modal="true"], [data-arkme-image-preview-viewport]')) return
        setDetailSelection(undefined)
      }}
      style={{ top: 0 }}
      headerContent={<div style={styles.detailAuthor} data-arkme-detail-author>
        {detailMessage.role === 'user'
          ? <ArkmeUserAvatar {...(userProfile?.avatarRef === undefined ? {} : { avatarRef: userProfile.avatarRef })} size={40} label={tr("作者头像")} />
          : <ArkmeArkoAvatar size={40} />}
        <div style={styles.detailAuthorContent}>
          <div style={styles.detailName}>{detailMessage.role === 'user' ? tr("我") : displayName}</div>
          {detailMessage.createdAtMillis !== undefined && detailMessage.createdAtMillis > 0
            && Number.isFinite(detailMessage.createdAtMillis) && detailMessage.createdAtMillis < 8.64e15 && <div style={{ ...styles.detailMeta, marginTop: 4 }}>
              {formatArkmeDateTime(detailMessage.createdAtMillis, arkmeIntlLocale())}
            </div>}
        </div>
      </div>}
    >
      {detailMessage.sourceType !== undefined && <p style={styles.detailMeta}>{tr('来源')}：{detailMessage.sourceType === 1 ? tr('历史助手') : displayName}</p>}
      {detailMessage.orderAtMillis !== undefined && detailMessage.orderAtMillis !== detailMessage.createdAtMillis && <p style={styles.detailMeta}>{tr('日历定位时间')}：{formatArkmeDateTime(detailMessage.orderAtMillis, arkmeIntlLocale())}</p>}
      <ArkoMessageImages {...(detailMessage.contentBlocks === undefined ? {} : { blocks: detailMessage.contentBlocks })} />
      {(() => {
        const detailStickerLaunchRefs = detailMessage.role === 'assistant' ? extractStickerPackLaunchRefs(detailMessage.text) : []
        const detailWorkshopJobRefs = detailMessage.role === 'assistant' ? extractStickerWorkshopJobRefs(detailMessage.text) : []
        const detailDisplayText = detailMessage.role === 'assistant' && detailWorkshopJobRefs.length > 0
          ? stripStickerWorkshopJobMarkers(detailMessage.text)
          : detailMessage.text
        return <>
          {(detailDisplayText !== '' || detailWorkshopJobRefs.length === 0) && <ArkmeSelectableMessageText text={detailDisplayText} target={arkoMessageMarkTarget(detailMessage, markSourceRef)}>
            {detailMessage.role === 'assistant' ? <ArkmeMarkdownBody text={detailDisplayText === '' ? (detailMessage.status === 'sending' ? '等待回复' : '暂无消息内容') : detailMessage.text} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 14, lineHeight: 1.7 }} />
              : <p style={styles.detailText}><ArkmeRichText text={detailDisplayText} linkLabelMode="raw" highlightMentions={false} /></p>}
          </ArkmeSelectableMessageText>}
          <ArkmeMessageStickerCards
            launchRefs={detailStickerLaunchRefs}
            workshopJobRefs={detailWorkshopJobRefs}
            keyPrefix={`detail:${detailMessage.id}`}
            onOpenDetail={openStickerPackDetail}
          />
        </>
      })()}
      {!!detailMessage.createdRecordUids?.length && <section aria-label={tr('关联快记')}>
        <h4 style={styles.sender}>{tr('关联快记')}</h4>
        {detailMessage.createdRecordUids.map((uid, index) => <button type="button" key={uid} style={styles.retryButton} onClick={() => { void openLinkedRecord(uid) }}>{tr('查看关联快记')} {index + 1}</button>)}
      </section>}
      {detailMessage.role === 'assistant' && detailMessage.reasoning?.trim() && <section aria-label={tr("思考内容")}>
        <h4 style={styles.sender}>{tr("思考内容")}</h4>
        <p style={styles.text}>{detailMessage.reasoning}</p>
      </section>}
      {detailActivity !== undefined && <p role="status" style={styles.detailMeta}>
        {detailActivity}
      </p>}
    </ArkmeDetailShell>}

    {deletionRequest?.scope === deletionScope && <ArkoMessageDeletionDialog messageRefs={deletionRequest.refs} onClose={() => setDeletionRequest(undefined)} onFacts={items => {
      setLifecycle(current => { const next = new Map(current); for (const item of items) if (item.version >= (next.get(item.messageKey)?.version ?? 0)) next.set(item.messageKey, item); return next })
    }} />}
    {clearConfirmOpen && <div style={styles.backdrop} onMouseDown={event => {
      if (event.target === event.currentTarget) setClearConfirmOpen(false)
    }}>
      <section style={{ ...styles.dialog, width: 'min(420px, 100%)' }} role="dialog" aria-modal="true" aria-labelledby="arkme-arko-clear-title">
        <h3 id="arkme-arko-clear-title" style={styles.dialogTitle}>{tr("清除上下文")}</h3>
        <p style={styles.dialogContent}>{tr("将创建新的 {v0} 会话，已有聊天记录不会删除。", { v0: displayName })}</p>
        <div style={styles.dialogActions}>
          <button data-arkme-feedback="neutral" type="button" style={styles.dialogButton} onClick={() => { setClearConfirmOpen(false) }}>{tr("取消")}</button>
          <button data-arkme-feedback="primary" type="button" style={{ ...styles.dialogButton, ...styles.dialogPrimary }} onClick={() => { void clearContext() }}>{tr("确认")}</button>
        </div>
      </section>
    </div>}

    {composerElement}
    {linkedRecord !== undefined && (linkedRecord.value !== undefined
      ? <ArkmeTimelineDetailDrawer item={linkedRecord.value} canExtend={false} showOriginal={linkedOriginal} onToggleOriginal={() => setLinkedOriginal(value => !value)} onClose={closeLinkedRecord} />
      : <ArkmeDetailShell title={tr('快记详情')} label={tr('快记详情')} onClose={closeLinkedRecord}>
        <p role={linkedRecord.error ? 'alert' : 'status'}>{linkedRecord.error || tr('正在读取…')}</p>
        {linkedRecord.error && <button type="button" style={styles.retryButton} onClick={() => { void openLinkedRecord(linkedRecord.uid) }}>{tr('重试')}</button>}
      </ArkmeDetailShell>)}
    {messageActions.overlay}
  </>

  return <div ref={shellRef} data-arkme-arko-stage={surfaceStage} style={{ ...styles.shell, flexDirection: 'row', position: 'relative' }}>
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
    {messageMarks.layer}
    <ArkmeMessageTextSelectionToolbar key={accountKey ?? 'logged-out'} replySourceRef={markSourceRef} selfNote={{ sourceLabel: displayName || 'Arko', ...(accountKey ? { accountKey } : {}) }}
      markStorage="local" onUnderline={messageMarks.mark} getMarks={messageMarks.getMarks} onRemoveMark={messageMarks.remove} />
    <style>{`
      [data-arkme-arko-composer][data-arkme-home-inline-composer="true"] .ProseMirror {
        min-height: 22px;
        max-height: 132px;
        line-height: 22px;
        overflow-y: auto;
      }
      [data-arkme-arko-composer][data-arkme-home-inline-composer="true"] .ProseMirror p {
        margin: 0;
        line-height: 22px;
      }
      [data-arkme-arko-composer]:not([data-arkme-home-inline-composer="true"]) .ProseMirror {
        min-height: 24px;
        max-height: 168px;
        line-height: 22px;
        overflow-y: auto;
      }
      [data-arkme-arko-composer] [data-arkme-composer-editor-box] > span[aria-hidden] {
        top: 0; left: 0; right: 0; line-height: 22px;
      }
      [data-arko-located=true] .arkme-timed-bubble { outline: 2px solid ${arkmeTheme.accent}; outline-offset: 2px; }
    `}</style>
    {surfaceStage === 'home' ? <>
      <ArkoConversationHeader owned="arko-home-header" displayName={displayName} active="cloud" localOnline={effectiveLocalReady}
        showExecutionTabs={false} onSelectCloud={() => undefined} onSelectLocal={() => undefined} />
      <div style={styles.homeCanvas} data-arkme-arko-home-canvas="true">
        <div style={styles.homeColumn}>
          <ArkoHomeHero
            displayName={displayName}
            accountKey={accountKey}
            localReady={effectiveLocalReady}
            {...(localDesktopName ? { localDesktopName } : {})}
            onlineRemoteCount={onlineRemoteCount}
            onOpenDshEngine={switchToLocalDsh}
          />
          <div
            data-arkme-home-composer-region
            style={{
              position: 'relative',
              height: 'auto',
              flex: 'none',
            }}
          >
            {showHomeTaskStrip && <div
              data-arkme-home-arko-task-strip="true"
              data-arkme-home-round-phase={homeRoundPhase}
              style={{ ...styles.homeTaskStripWrap, cursor: 'pointer' }}
              onClick={reopenHomeModalFromStrip}
            >
              <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-task-strip-reopen="true"
                style={styles.homeTaskStripMain}
                onClick={event => {
                  event.stopPropagation()
                  reopenHomeModalFromStrip()
                }}
              >
                <span style={{ ...styles.homeTaskStripDot, background: homeTaskStripMeta.color }} aria-hidden />
                <span style={styles.homeTaskStripTitle}>{homeTaskStripMeta.title}</span>
                {latestWindowPreview !== '' && <span style={styles.homeTaskStripSnippet}>{latestWindowPreview}</span>}
              </button>
              {homeTaskStripMeta.dismissible && <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-task-strip-dismiss="true"
                aria-label={tr('关闭对话动态提示')}
                style={styles.homeTaskStripDismiss}
                onClick={event => {
                  event.stopPropagation()
                  dismissHomeTaskStrip()
                }}
              >
                <X size={13} aria-hidden />
              </button>}
            </div>}
            {homeModalOpen
              ? <div data-arkme-home-composer-placeholder="true" aria-hidden style={styles.homeComposerPlaceholder} />
              : composerElement}
          </div>
          <ArkoHomeDeck
            displayName={displayName}
            latestEarlierMillis={latestEarlierMessage?.createdAtMillis}
            hasEarlier={hasEarlierHistory}
            activity={harnessActivity}
            {...(activeCloudWorkroomForDeck === undefined ? {} : { activeCloudWorkroom: activeCloudWorkroomForDeck })}
            onSelectSuggestion={handleSelectSuggestion}
            onOpenFullHistory={openFullMainFromHome}
            onOpenDshSession={openDshSession}
            onOpenCloudThread={conv => { openCloudWorkroomTarget(conv.sessionId, conv.title, false) }}
            onExploreCapabilities={trigger => { void send('你能帮我干什么', trigger, 'cloud', 'auto') }}
          />
        </div>
      </div>
      {homeModalOpen && <div
        data-arkme-home-arko-modal-backdrop="true"
        style={styles.homeModalBackdrop}
        onMouseDown={event => {
          if (event.target === event.currentTarget) closeHomeModal()
        }}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-label={tr('{v0} 对话', { v0: displayName })}
          data-arkme-home-arko-modal="true"
          style={styles.homeModalDialog}
        >
          <header data-arkme-home-arko-modal-header="true" style={styles.homeModalHeader}>
            <div style={styles.homeModalHeaderLeft}>
              <ArkmeArkoAvatar size={28} />
              <h2 style={styles.headerTitle}>{displayName}</h2>
              {homeModalModeLabel !== undefined && <span style={styles.homeModalModeBadge}>{homeModalModeLabel}</span>}
              {homeRoundPhase === 'in_flight' && <span style={{ fontSize: 12, color: colors.secondary }}>{tr('正在处理…')}</span>}
            </div>
            <div style={styles.homeModalHeaderRight}>
              {unifiedWorkrooms.stripItems.length > 0 && workroomStripNode}
              <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-modal-open-full="true"
                style={styles.homeModalActionBtn}
                onClick={openFullMainFromHome}
              >
                <span>{tr('完整对话 ↗')}</span>
              </button>
              <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-modal-close="true"
                aria-label={tr('关闭对话弹窗')}
                title={tr('关闭（Esc）')}
                style={styles.homeModalCloseBtn}
                onClick={closeHomeModal}
              >
                <X size={15} aria-hidden />
              </button>
            </div>
          </header>
          {conversationViewportNode}
        </section>
      </div>}
    </> : <>
    <ArkoConversationHeader displayName={displayName} active="cloud" localOnline={effectiveLocalReady}
      showExecutionTabs={false}
      onSelectCloud={() => undefined} onSelectLocal={switchToLocalDsh}
      actions={<>
      {workroomStripNode}
      <ArkmeArkoHistoryTools key={accountKey} accountScope={accountKey ?? ''} name={displayName} host={shellRef}
        detailOpen={detailMessage !== undefined || linkedRecord !== undefined}
        disabled={sendDisabled || messageActions.selecting} clearDisabled={messageActions.selecting || loading || interactionLocked || clearing || session === undefined}
        onClear={() => { cancelWindowRead(); setClearConfirmOpen(true) }} onCapabilities={trigger => { void send('你能帮我干什么', trigger) }}
        onOpenPanel={() => { cancelWindowRead(); closeLinkedRecord(); setDetailSelection(undefined); pendingSnapToBottomRef.current = false; lastProgrammaticSnapRef.current = undefined; followTailRef.current = false }}
        getReadingDate={() => {
          const viewport = bodyRef.current, bounds = viewport?.getBoundingClientRect()
          const visible = bounds && Array.from(viewport!.querySelectorAll<HTMLElement>('[data-arko-at]')).find(node => node.getBoundingClientRect().bottom > bounds.top)
          return visible ? arkoHistoryDate(Number(visible.dataset.arkoOrderAt ?? visible.dataset.arkoAt)) || undefined : undefined
        }}
        onLocate={(window, item) => {
          cancelWindowRead()
          setDetailSelection(undefined); pendingSnapToBottomRef.current = false; returningToLatest.current = false; lastProgrammaticSnapRef.current = undefined; followTailRef.current = false
          setHistoryWindow(window); setLocationTarget(item.messageId)
        }} />
      </>}>
        {accountKey !== undefined && <ArkoTopCenterSessionDropdown
          displayName={displayName}
          currentTitle={tr('主对话')}
          activeHome={false}
          activeMain={true}
          activeThreadSessionId={undefined}
          cloudItems={unifiedWorkrooms.snapshot.cloudItems}
          loading={unifiedWorkrooms.snapshot.cloudLoading}
          hasMore={unifiedWorkrooms.snapshot.cloudHasMore}
          error={unifiedWorkrooms.snapshot.cloudError}
          actionError={unifiedWorkrooms.snapshot.actionError}
          navMode={arkoNavMode}
          onSelectHome={openHomeReset}
          onSelectMain={openFullMainFromHome}
          onCreateCloudThread={() => { void createCloudThreadSession() }}
          onOpenLocalWorkbench={!isWebMode ? switchToLocalDsh : undefined}
          onSelectCloudThread={conv => { openCloudWorkroomTarget(conv.sessionId, conv.title, false) }}
          onRenameCloudThread={async (id, nextTitle) => {
            const saved = await arkoWorkroomsStore.renameThread(id, nextTitle)
            if (saved) arkmeUi.updateArkoThreadTitle(id, saved)
          }}
          onDeleteCloudThread={async id => {
            const ok = await arkoWorkroomsStore.deleteThread(id)
            if (ok && uiView.arkoSplitWorkroom?.sessionId === id) arkmeUi.closeArkoSplitWorkroom()
          }}
          onLoadMore={() => { if (accountKey) void arkoWorkroomsStore.loadMore(accountKey) }}
          onRefresh={() => { if (accountKey) void arkoWorkroomsStore.refresh(accountKey) }}
          onSwitchToSidebar={openSidebarDirectory}
        />}
    </ArkoConversationHeader>
    <ArkmeWideConversation enabled scopeKey={messageSelectionScope} viewportRef={bodyRef} turns controlsHidden={messageActions.selecting}>
      {conversationViewportNode}
    </ArkmeWideConversation>
    </>}
    {shareThemeTarget !== undefined && <ArkmeThemeShareDialog
      theme={shareThemeTarget.theme}
      {...(shareThemeTarget.cardLayout ? { cardLayout: shareThemeTarget.cardLayout } : {})}
      onClose={() => { setShareThemeTarget(undefined) }}
    />}
    {stickerPackDetailTarget !== undefined && <ArkmeStickerDetailModal
      packId={stickerPackDetailTarget.packId}
      {...(stickerPackDetailTarget.packVersion === undefined ? {} : { packVersion: stickerPackDetailTarget.packVersion })}
      onClose={() => { setStickerPackDetailTarget(undefined) }}
      onLaunchWorkshop={context => {
        setStickerPackDetailTarget(undefined)
        arkmeStickerPackStore.openWorkshop(context)
      }}
    />}
    {modelAnchor !== null && <ArkoModelMenu
      anchor={modelAnchor} catalog={catalog} busy={selectingModel} error={modelError}
      onSelect={selectModel} onClose={closeModelMenu} onRefresh={refreshModelMenu}
    />}
    </div>
    {splitWorkroom !== undefined && <div
      data-arkme-owned="arko-split-pane"
      style={{
        width: 460,
        maxWidth: '46%',
        minWidth: 320,
        flex: 'none',
        height: '100%',
        minHeight: 0,
        borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <ArkmeArkoThreadPane
        key={`split:${splitWorkroom.sessionId}`}
        sessionId={splitWorkroom.sessionId}
        {...(splitWorkroom.title === undefined ? {} : { title: splitWorkroom.title })}
        embeddedSplit
        onCloseSplit={() => { arkmeUi.closeArkoSplitWorkroom() }}
        onExpandFull={() => { arkmeUi.showArkoThread(splitWorkroom.sessionId, splitWorkroom.title) }}
        onOpenRelatedThread={(nextId, nextTitle) => { arkmeUi.openArkoSplitWorkroom(nextId, nextTitle) }}
      />
    </div>}
  </div>
}
