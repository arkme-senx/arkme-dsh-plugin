import { PaperPlaneRight } from '@phosphor-icons/react/dist/icons/PaperPlaneRight'
import { StopCircle } from '@phosphor-icons/react/dist/icons/StopCircle'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MutableRefObject } from 'react'
import type { ArkmeArkoMessagePage } from '../arko-history-contract.js'
import {
  extractStickerPackLaunchRefs,
  extractStickerWorkshopJobRefs,
  stripStickerWorkshopJobMarkers,
} from '../sticker-pack-contract.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoHistoryItem,
  ArkmeArkoHistoryPage,
  ArkmeArkoRunStatus,
} from '../types.js'
import { callArkme } from './api.js'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import {
  ArkoTopCenterSessionDropdown,
} from './ArkmeArkoHeaderControls.js'
import { ArkoConversationHeader } from './ArkoConversationHeader.js'
import { useArkoNavMode } from './arko-nav-preferences.js'
import {
  ArkoDelegatedHandoffCardView,
  ArkoSplitPaneHeader,
  ArkoWorkroomReportCardView,
  ArkoWorkroomStrip,
} from './ArkmeArkoWorkroomUI.js'
import { arkmeArkoProfileStore, arkoPresentationName } from './arko-profile-store.js'
import {
  arkoWorkroomsStore,
  resolveDesktopWorkroomReportTargetAsync,
  useArkoThreadPresence,
  useUnifiedArkoWorkrooms,
} from './arko-workrooms-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { ArkoThinkingModePill } from './ArkoComposerModePills.js'
import { useArkoThinkingMode } from './arko-execution-preferences.js'
import { arkmeTheme } from './arkme-theme.js'
import { isRemoteArkoDestination, type ArkoHomeDestination } from './arko-home-visit.js'
import { getDesktopDshEngineState, startDesktopDshEngine, useDesktopDshEngine } from './desktop-engine-store.js'
import {
  handoffPromptToLocalHarness,
  isLocalHarnessReady,
  openAccountHarnessSessionFromArko,
  openLocalHarnessSessionFromArko,
} from './harness-home-handoff.js'
import { tr, useArkmeLocale } from './locale.js'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import { subscribeThoughtInvalidation } from './thought-invalidations.js'
import {
  DesktopScreenshotConfirmCard,
  parseDesktopScreenshotActionFromRaw,
  type DesktopPendingScreenshotAction,
} from './arko/DesktopScreenshotConfirmCard.js'
import { isArkoThreadRunActive, pollArkoRunStatus } from './arko/arko-polling.js'
import {
  evaluateArkoViewportScroll,
  hasArkoOriginLocator,
  readArkoScrollMetrics,
  shouldStartArkoEntryAtBottom,
  snapArkoViewportToBottom,
  type ArkoScrollSnapRecord,
} from './arko/arko-viewport-scroll.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { createStickerPackLinkRenderer } from './ArkmeStickerPackLaunchCard.js'
import { ArkmeMessageStickerCards } from './ArkmeStickerWorkshopJobCard.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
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
import type { AppearanceTheme, MessageCardLayout } from '../appearance-theme.js'
import { arkmeUi } from './ui-controller.js'
import { useHarnessActivity } from './use-harness-activity.js'

const pendingInitialThreadPrompts = new Map<number, string>()

export function stageInitialArkoThreadPrompt(sessionId: number, text: string): void {
  const trimmed = text.trim()
  if (sessionId > 0 && trimmed !== '') {
    pendingInitialThreadPrompts.set(sessionId, trimmed)
  }
}

export function consumeInitialArkoThreadPrompt(sessionId: number): string | undefined {
  const value = pendingInitialThreadPrompts.get(sessionId)
  if (value !== undefined) pendingInitialThreadPrompts.delete(sessionId)
  return value
}

const isRunActive = isArkoThreadRunActive

interface ThreadMessageItem {
  id: string
  messageId?: number
  sessionId: number
  role: 'user' | 'assistant'
  text: string
  reasoning?: string
  status: 'done' | 'sending' | 'error'
  createdAtMillis: number
  runUid?: string
  runStatus?: string
  assistantMsgId?: number
  workroomReport?: ArkmeArkoHistoryItem['workroomReport']
  delegatedFromMain?: ArkmeArkoHistoryItem['delegatedFromMain']
}

function toThreadMessage(item: ArkmeArkoHistoryItem): ThreadMessageItem {
  const active = item.role === 'assistant' && (isRunActive(item.runStatus) || (item.runStatus === undefined && item.status === 2))
  return {
    id: `thread:${item.sessionId}:${item.messageId}`,
    messageId: item.messageId,
    sessionId: item.sessionId,
    role: item.role,
    text: item.text,
    ...(item.reasoning ? { reasoning: item.reasoning } : {}),
    status: active ? 'sending' : item.runStatus === 'failed' || item.status === 3 || item.status === 5 ? 'error' : 'done',
    createdAtMillis: item.createdAtMillis,
    ...(item.runUid ? { runUid: item.runUid } : {}),
    ...(item.runStatus ? { runStatus: item.runStatus } : {}),
    ...(item.role === 'assistant' ? { assistantMsgId: item.messageId } : {}),
    ...(item.workroomReport ? { workroomReport: item.workroomReport } : {}),
    ...(item.delegatedFromMain ? { delegatedFromMain: item.delegatedFromMain } : {}),
  }
}

function mergeThreadMessages(existing: ThreadMessageItem[], incoming: ArkmeArkoHistoryItem[]): ThreadMessageItem[] {
  const byId = new Map<string, ThreadMessageItem>()
  for (const item of existing) byId.set(item.id, item)
  for (const raw of incoming) {
    const mapped = toThreadMessage(raw)
    byId.set(mapped.id, mapped)
  }
  return [...byId.values()].sort((left, right) =>
    left.createdAtMillis - right.createdAtMillis
    || (left.messageId ?? Number.MAX_SAFE_INTEGER) - (right.messageId ?? Number.MAX_SAFE_INTEGER),
  )
}

const styles: Record<string, CSSProperties> = {
  root: {
    position: 'relative',
    width: '100%',
    height: '100%',
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    overflow: 'hidden',
  },
  column: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    background: arkmeTheme.base,
  },
  header: {
    flex: 'none',
    height: 48,
    padding: '0 14px',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    boxSizing: 'border-box',
  },
  navBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 10px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 9,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    flex: 'none',
  },
  titleGroup: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 7,
  },
  title: {
    margin: 0,
    fontSize: 13.5,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  spawnBadge: {
    flex: 'none',
    padding: '2px 7px',
    borderRadius: 999,
    background: 'color-mix(in srgb, #3b82f6 12%, transparent)',
    color: '#2563eb',
    fontSize: 11,
    fontWeight: 600,
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '18px 20px 20px',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  row: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 10,
    width: '100%',
  },
  rowMe: {
    justifyContent: 'flex-end',
  },
  bubble: {
    maxWidth: '82%',
    borderRadius: 14,
    padding: '10px 14px',
    fontSize: 13.5,
    lineHeight: '21px',
    wordBreak: 'break-word',
  },
  bubbleMe: {
    background: arkmeTheme.accent,
    color: '#fff',
  },
  bubbleArko: {
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  bubbleError: {
    borderColor: 'color-mix(in srgb, #e5484d 45%, transparent)',
    background: 'color-mix(in srgb, #e5484d 8%, transparent)',
  },
  composerWrap: {
    flex: 'none',
    padding: '10px 16px 14px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
  },
  composerBox: {
    display: 'flex',
    alignItems: 'flex-end',
    gap: 8,
    padding: '8px 10px 8px 14px',
    borderRadius: 14,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.input,
  },
  textarea: {
    flex: 1,
    minWidth: 0,
    minHeight: 24,
    maxHeight: 140,
    resize: 'none',
    border: 0,
    outline: 'none',
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13.5,
    lineHeight: '21px',
    padding: '3px 0',
  },
  sendBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    border: 0,
    background: arkmeTheme.accent,
    color: '#fff',
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    flex: 'none',
  },
  statusBanner: {
    padding: '8px 12px',
    borderRadius: 10,
    background: 'color-mix(in srgb, #e5484d 10%, transparent)',
    color: '#dc2626',
    fontSize: 12,
  },
}

export interface ArkmeArkoThreadPaneProps {
  sessionId: number
  title?: string
  /** True when rendered inside the 460px right-side split drawer on widescreen. */
  embeddedSplit?: boolean
  onCloseSplit?(): void
  onExpandFull?(): void
  onOpenRelatedThread?(sessionId: number, title: string): void
}

export function ArkmeArkoThreadPane({
  sessionId,
  title: propTitle,
  embeddedSplit = false,
  onCloseSplit,
  onExpandFull,
  onOpenRelatedThread,
}: ArkmeArkoThreadPaneProps) {
  useArkmeLocale()
  const authSnapshot = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const profileSnapshot = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  const userId = authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined
  const accountKey = authSnapshot.auth?.status === 'authenticated' && userId !== undefined
    ? `${authSnapshot.auth.environment}:${String(userId)}` : undefined
  const displayName = arkoPresentationName(userId !== undefined && profileSnapshot.userId === userId ? profileSnapshot.profile : undefined)

  const harnessActivity = useHarnessActivity(accountKey)
  const unified = useUnifiedArkoWorkrooms(accountKey, harnessActivity)
  const desktopEngine = useDesktopDshEngine()
  const prevEngineStatusRef = useRef(desktopEngine.status)
  useEffect(() => {
    const prev = prevEngineStatusRef.current
    prevEngineStatusRef.current = desktopEngine.status
    if (accountKey && desktopEngine.status === 'ready' && prev !== 'ready') {
      void arkoWorkroomsStore.refresh(accountKey, { silent: true })
    }
  }, [accountKey, desktopEngine.status])
  useArkoThreadPresence(sessionId, accountKey !== undefined)

  const appearanceSnap = useArkmeAppearanceTheme(accountKey)
  const [shareThemeTarget, setShareThemeTarget] = useState<{ theme: AppearanceTheme; cardLayout?: MessageCardLayout }>()
  const [stickerPackDetailTarget, setStickerPackDetailTarget] = useState<{ packId: string; packVersion?: string }>()
  useEffect(() => { setStickerPackDetailTarget(undefined) }, [accountKey, sessionId])
  const openStickerPackDetail = useCallback((packId: string, packVersion?: string) => {
    setStickerPackDetailTarget({ packId, ...(packVersion ? { packVersion } : {}) })
  }, [])
  const stickerPackLinkRenderer = useMemo(
    () => createStickerPackLinkRenderer(openStickerPackDetail),
    [openStickerPackDetail],
  )
  const [destination, setDestination] = useState<ArkoHomeDestination>('cloud')
  const thinking = useArkoThinkingMode(accountKey, userId)
  const [messages, setMessages] = useState<ThreadMessageItem[]>([])
  const [loadedSessionId, setLoadedSessionId] = useState<number>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [activeRun, setActiveRun] = useState<{ sessionId: number; assistantMsgId: number; runUid: string }>()
  const [arkoNavMode, setArkoNavMode] = useArkoNavMode()
  const bodyRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const hasPendingThreadOriginAnchor = ui.arkoOriginAnchor?.origin.surface === 'arko_thread'
    && ui.arkoOriginAnchor.origin.sessionId === sessionId
    && hasArkoOriginLocator(ui.arkoOriginAnchor.origin)
  const hasPendingThreadOriginAnchorRef = useRef(hasPendingThreadOriginAnchor)
  useLayoutEffect(() => {
    hasPendingThreadOriginAnchorRef.current = hasPendingThreadOriginAnchor
  }, [hasPendingThreadOriginAnchor])
  const initialStartAtBottom = shouldStartArkoEntryAtBottom({ hasPendingOriginAnchor: hasPendingThreadOriginAnchor })
  const pendingSnapToBottomRef = useRef(initialStartAtBottom)
  const followTailRef = useRef(initialStartAtBottom)
  const lastProgrammaticSnapRef = useRef<ArkoScrollSnapRecord | undefined>(undefined)
  const sendingRef = useRef(false)
  const accountKeyRef = useRef(accountKey)
  useLayoutEffect(() => {
    accountKeyRef.current = accountKey
  }, [accountKey])
  const prevAccountKeyRef = useRef(accountKey)
  const [highlightedMsgId, setHighlightedMsgId] = useState<number>()
  const [screenshotActions, setScreenshotActions] = useState<Record<string, DesktopPendingScreenshotAction>>({})
  useEffect(() => { setScreenshotActions({}) }, [accountKey, sessionId])
  const originHighlightTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (prevAccountKeyRef.current === accountKey) return
    prevAccountKeyRef.current = accountKey
    if (originHighlightTimerRef.current !== undefined) {
      window.clearTimeout(originHighlightTimerRef.current)
      originHighlightTimerRef.current = undefined
    }
    sendingRef.current = false
    setMessages([])
    setLoadedSessionId(undefined)
    setDraft('')
    setError('')
    setActiveRun(undefined)
    setDestination('cloud')
    setSending(false)
    setHighlightedMsgId(undefined)
    setShareThemeTarget(undefined)
    setLoading(accountKey !== undefined)
  }, [accountKey])

  useEffect(() => () => {
    if (originHighlightTimerRef.current !== undefined) {
      window.clearTimeout(originHighlightTimerRef.current)
      originHighlightTimerRef.current = undefined
    }
  }, [])

  const snapBodyToBottom = useCallback((node: HTMLDivElement) => {
    lastProgrammaticSnapRef.current = snapArkoViewportToBottom(node)
  }, [])

  const scrollToBottom = useCallback((force = false) => {
    if (force) {
      followTailRef.current = true
      pendingSnapToBottomRef.current = true
    }
    if (bodyRef.current === null || typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(() => {
      const node = bodyRef.current
      if (!node || !followTailRef.current) return
      snapBodyToBottom(node)
    })
  }, [snapBodyToBottom])

  useEffect(() => {
    const anchor = ui.arkoOriginAnchor
    if (!anchor || loading || loadedSessionId !== sessionId) return
    if (error !== '') return
    const { revision, origin } = anchor
    if (origin.surface !== 'arko_thread' || origin.sessionId !== sessionId) return
    arkmeUi.consumeArkoOriginAnchor(revision)
    const targetMsgId = origin.messageId
    const targetRunUid = origin.runUid
    const matched = messages.find(m =>
      (targetMsgId !== undefined && m.messageId === targetMsgId)
      || (targetRunUid !== undefined && targetRunUid !== '' && m.runUid === targetRunUid),
    )
    if (matched?.messageId !== undefined) {
      const matchedId = matched.messageId
      pendingSnapToBottomRef.current = false
      followTailRef.current = false
      lastProgrammaticSnapRef.current = undefined
      setHighlightedMsgId(matchedId)
      requestAnimationFrame(() => {
        const el = bodyRef.current?.querySelector(`[data-arkme-thread-message-id="${String(matchedId)}"]`)
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      })
      if (originHighlightTimerRef.current !== undefined) {
        window.clearTimeout(originHighlightTimerRef.current)
      }
      originHighlightTimerRef.current = window.setTimeout(() => {
        originHighlightTimerRef.current = undefined
        setHighlightedMsgId(current => (current === matchedId ? undefined : current))
      }, 2200)
    } else {
      hasPendingThreadOriginAnchorRef.current = false
      followTailRef.current = true
      lastProgrammaticSnapRef.current = undefined
      if (bodyRef.current !== null && messages.length > 0) {
        pendingSnapToBottomRef.current = false
        snapBodyToBottom(bodyRef.current)
        scrollToBottom()
      } else {
        pendingSnapToBottomRef.current = true
      }
    }
  }, [error, loadedSessionId, loading, messages, scrollToBottom, sessionId, snapBodyToBottom, ui.arkoOriginAnchor?.revision])

  const cloudMeta = unified.snapshot.cloudItems.find(item => item.sessionId === sessionId)
  const effectiveTitle = cloudMeta?.title || propTitle || tr('分支对话')
  const isMainSpawned = cloudMeta?.origin === 'main_spawned'
  const effectiveLocalReady = desktopEngine.upright
    ? desktopEngine.status === 'ready'
    : (typeof document !== 'undefined' && isLocalHarnessReady(userId, accountKey))

  const sizeObserverRef = useRef<ResizeObserver | null>(null)
  const ensureSizeObserver = useCallback(() => {
    if (typeof ResizeObserver === 'undefined') return null
    if (sizeObserverRef.current === null) {
      sizeObserverRef.current = new ResizeObserver(() => {
        const node = bodyRef.current
        if (node && followTailRef.current) {
          snapBodyToBottom(node)
        }
      })
    }
    return sizeObserverRef.current
  }, [snapBodyToBottom])
  useEffect(() => () => {
    sizeObserverRef.current?.disconnect()
    sizeObserverRef.current = null
  }, [])
  const attachObservedNode = useCallback((
    ref: MutableRefObject<HTMLDivElement | null>,
    node: HTMLDivElement | null,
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
          if (contentRef.current !== null) observer.observe(contentRef.current)
          return
        }
      }
      if (node !== null) observer.observe(node)
    }
  }, [ensureSizeObserver])
  const setBodyNode = useCallback((node: HTMLDivElement | null) => {
    attachObservedNode(bodyRef, node)
  }, [attachObservedNode])
  const setContentNode = useCallback((node: HTMLDivElement | null) => {
    attachObservedNode(contentRef, node)
  }, [attachObservedNode])

  useLayoutEffect(() => {
    const startAtBottom = shouldStartArkoEntryAtBottom({ hasPendingOriginAnchor: hasPendingThreadOriginAnchorRef.current })
    pendingSnapToBottomRef.current = startAtBottom
    followTailRef.current = startAtBottom
    lastProgrammaticSnapRef.current = undefined
  }, [accountKey, sessionId])

  useLayoutEffect(() => {
    const node = bodyRef.current
    if (!node || !pendingSnapToBottomRef.current || messages.length === 0) return
    pendingSnapToBottomRef.current = false
    followTailRef.current = true
    snapBodyToBottom(node)
    if (typeof requestAnimationFrame !== 'function') return
    let frame2 = 0
    const frame1 = requestAnimationFrame(() => {
      if (bodyRef.current && followTailRef.current) {
        snapBodyToBottom(bodyRef.current)
      }
      frame2 = requestAnimationFrame(() => {
        if (bodyRef.current && followTailRef.current) {
          snapBodyToBottom(bodyRef.current)
        }
      })
    })
    return () => {
      cancelAnimationFrame(frame1)
      if (frame2) cancelAnimationFrame(frame2)
    }
  }, [accountKey, messages, sessionId, snapBodyToBottom])

  const loadThreadMessages = useCallback(async (signal?: AbortSignal) => {
    const requestAccountKey = accountKey
    setError('')
    try {
      const page = await callArkme<ArkmeArkoMessagePage>('arko.messages', {
        sessionId,
        lane: 'session',
        limit: 50,
      }, signal)
      if (signal?.aborted || accountKeyRef.current !== requestAccountKey) return
      setMessages(current => mergeThreadMessages(current, page.items))
      const running = [...page.items].reverse().find(item =>
        item.role === 'assistant' && item.runUid && isRunActive(item.runStatus),
      )
      if (running?.runUid) {
        setActiveRun({ sessionId: running.sessionId, assistantMsgId: running.messageId, runUid: running.runUid })
        setSending(true)
      }
      scrollToBottom()
    } catch {
      if (signal?.aborted || accountKeyRef.current !== requestAccountKey) return
      try {
        const legacy = await callArkme<ArkmeArkoHistoryPage>('arko.history', { sessionId, limit: 50, offset: 0 }, signal)
        if (signal?.aborted || accountKeyRef.current !== requestAccountKey) return
        setMessages(current => mergeThreadMessages(current, legacy.items))
        scrollToBottom()
      } catch (caught) {
        if (!signal?.aborted && accountKeyRef.current === requestAccountKey) {
          setError(caught instanceof Error ? caught.message : tr('加载分支对话失败'))
        }
      }
    } finally {
      if (!signal?.aborted && accountKeyRef.current === requestAccountKey) {
        setLoadedSessionId(sessionId)
        setLoading(false)
      }
    }
  }, [accountKey, scrollToBottom, sessionId])

  useEffect(() => {
    if (!accountKey) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeThoughtInvalidation(change => {
      if (change.accountScope !== accountKey) return
      const isGeneralReconcile = !change.sourceKey && !change.thoughtReplyRootUid && !change.stream && !change.workroom
      if (!change.workroom && !isGeneralReconcile) return
      if (change.workroom?.sessionId !== undefined && change.workroom.sessionId > 0 && change.workroom.sessionId !== sessionId) {
        void arkoWorkroomsStore.refresh(accountKey, { silent: true })
        return
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        void loadThreadMessages(controller.signal)
        void arkoWorkroomsStore.refresh(accountKey, { silent: true })
      }, 180)
    })
    return () => {
      controller.abort()
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [accountKey, loadThreadMessages, sessionId])

  useEffect(() => {
    setMessages([])
    setLoadedSessionId(undefined)
    setActiveRun(undefined)
    setSending(false)
    if (!accountKey) {
      setLoading(false)
      return
    }
    setLoading(true)
    const controller = new AbortController()
    void loadThreadMessages(controller.signal)
    return () => { controller.abort() }
  }, [accountKey, loadThreadMessages])

  const sendText = useCallback(async (textOverride?: string) => {
    const text = (textOverride ?? draft).trim()
    if (text === '' || sendingRef.current || activeRun !== undefined || userId === undefined) return

    // Support spawning a brand-new independent cloud branch right from the picker.
    const requestAccountKey = accountKey
    if (textOverride === undefined && destination === 'cloud-thread') {
      if (!requestAccountKey) return
      sendingRef.current = true
      setSending(true)
      setError('')
      try {
        const nextThreadId = await arkoWorkroomsStore.createThread(requestAccountKey)
        if (accountKeyRef.current !== requestAccountKey) return
        stageInitialArkoThreadPrompt(nextThreadId, text)
        setDraft('')
        setDestination('cloud')
        arkmeUi.showArkoThread(nextThreadId)
      } catch (caught) {
        if (accountKeyRef.current === requestAccountKey) {
          setError(caught instanceof Error ? caught.message : tr('新建分支对话失败'))
        }
      } finally {
        if (accountKeyRef.current === requestAccountKey) {
          sendingRef.current = false
          setSending(false)
        }
      }
      return
    }

    // Support pivoting directly to any connected computer right from the thread composer.
    if (textOverride === undefined && isRemoteArkoDestination(destination)) {
      if (!requestAccountKey) return
      sendingRef.current = true
      setSending(true)
      setError('')
      try {
        const created = await arkoWorkroomsStore.createAndPromptRemoteSession({
          runtimeRef: destination.runtimeRef,
          desktopName: destination.desktopName,
          ...(destination.workspaceRef ? { workspaceRef: destination.workspaceRef } : {}),
          text,
        })
        if (accountKeyRef.current !== requestAccountKey) return
        setDraft('')
        setDestination('cloud')
        openAccountHarnessSessionFromArko(
          { runtimeRef: created.runtimeRef, sessionRef: created.sessionRef, local: false },
          userId,
          requestAccountKey,
          () => { arkmeUi.showHarness() },
        )
      } catch (caught) {
        if (accountKeyRef.current === requestAccountKey) {
          setError(caught instanceof Error ? caught.message : tr('向远程电脑派发失败'))
        }
      } finally {
        if (accountKeyRef.current === requestAccountKey) {
          sendingRef.current = false
          setSending(false)
        }
      }
      return
    }
    if (textOverride === undefined && destination === 'local') {
      if (!requestAccountKey) return
      const engine = getDesktopDshEngineState()
      if (engine.upright && engine.status !== 'ready') {
        if (engine.status === 'idle') void startDesktopDshEngine()
        arkmeUi.showHarness()
        return
      }
      sendingRef.current = true
      setSending(true)
      setError('')
      try {
        await handoffPromptToLocalHarness({
          accountId: userId,
          accountScope: requestAccountKey,
          text,
          onActivateHarness: () => { arkmeUi.showHarness() },
        })
        if (accountKeyRef.current !== requestAccountKey) return
        setDraft('')
        setDestination('cloud')
      } catch (caught) {
        if (accountKeyRef.current === requestAccountKey) {
          setError(caught instanceof Error ? caught.message : tr('切入本机 DSH 失败'))
        }
      } finally {
        if (accountKeyRef.current === requestAccountKey) {
          sendingRef.current = false
          setSending(false)
        }
      }
      return
    }

    sendingRef.current = true
    setSending(true)
    setError('')
    if (textOverride === undefined) setDraft('')
    const now = Date.now()
    const localUserId = `local-u:${now}`
    const localAssistantId = `local-a:${now}`
    setMessages(current => [
      ...current,
      { id: localUserId, sessionId, role: 'user', text, status: 'done', createdAtMillis: now },
      { id: localAssistantId, sessionId, role: 'assistant', text: '', status: 'sending', runStatus: 'queued', createdAtMillis: now + 1 },
    ])
    scrollToBottom(true)
    try {
      const result = await callArkme<ArkmeArkoAskResult>('arko.ask', {
        text,
        sessionId,
        clientTurnUid: crypto.randomUUID(),
        waitSeconds: 1,
        expectedUserId: userId,
        thinkingMode: thinking.mode,
      })
      if (accountKeyRef.current !== requestAccountKey) return
      const runStatus = result.run?.status ?? result.status
      const active = isRunActive(runStatus)
      setMessages(current => current.map(item => {
        if (item.id === localUserId) {
          return { ...item, id: `thread:${result.sessionId}:${result.userMsgId}`, messageId: result.userMsgId }
        }
        if (item.id === localAssistantId) {
          return {
            ...item,
            id: `thread:${result.sessionId}:${result.assistantMsgId}`,
            messageId: result.assistantMsgId,
            assistantMsgId: result.assistantMsgId,
            text: result.text || (result.errorMessage ?? ''),
            ...(result.reasoning ? { reasoning: result.reasoning } : {}),
            status: active ? 'sending' : result.errorMessage ? 'error' : 'done',
            ...(result.runUid ? { runUid: result.runUid } : {}),
            runStatus,
          }
        }
        return item
      }))
      const inlineScreenshot = parseDesktopScreenshotActionFromRaw(
        result.run?.clientAction as Record<string, unknown> | undefined,
        {
          sessionId: result.sessionId,
          assistantMsgId: result.assistantMsgId,
          runUid: result.runUid || result.run?.runUid || '',
        },
      )
      if (inlineScreenshot) {
        const key = `${String(result.sessionId)}:${String(result.assistantMsgId)}`
        setScreenshotActions(prev => prev[key]?.actionUid === inlineScreenshot.actionUid ? prev : { ...prev, [key]: inlineScreenshot })
      }
      if (active && result.runUid) {
        setActiveRun({ sessionId: result.sessionId, assistantMsgId: result.assistantMsgId, runUid: result.runUid })
      } else {
        setSending(false)
      }
      if (accountKey) void arkoWorkroomsStore.refresh(accountKey, { silent: true })
      scrollToBottom()
    } catch (caught) {
      if (accountKeyRef.current !== requestAccountKey) return
      setError(caught instanceof Error ? caught.message : tr('发送失败'))
      setMessages(current => current.map(item =>
        item.id === localAssistantId ? { ...item, status: 'error', text: tr('发送失败') } : item,
      ))
      setSending(false)
    } finally {
      if (accountKeyRef.current === requestAccountKey) sendingRef.current = false
    }
  }, [accountKey, activeRun, destination, draft, scrollToBottom, sessionId, thinking.mode, userId])

  useEffect(() => {
    const initial = consumeInitialArkoThreadPrompt(sessionId)
    if (initial !== undefined && userId !== undefined) {
      void sendText(initial)
    }
  }, [sendText, sessionId, userId])

  useEffect(() => {
    if (!activeRun || !accountKey) return
    const requestAccountKey = accountKey
    const controller = new AbortController()
    void pollArkoRunStatus({
      sessionId: activeRun.sessionId,
      runUid: activeRun.runUid,
      signal: controller.signal,
      intervalMillis: 1_400,
      isCurrent: () => accountKeyRef.current === requestAccountKey,
      onStatus: async status => {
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
        } else if (status.status === 'waiting_tool' && status.clientAction?.kind === 'client.appearance.theme_preview.v1') {
          void handleArkoAppearanceClientAction({
            sessionId: activeRun.sessionId,
            assistantMsgId: assistantId,
            runUid: activeRun.runUid,
            clientAction: status.clientAction,
          })
        } else if (status.status === 'waiting_tool' && status.clientAction?.kind === ARKO_CALL_START_CLIENT_ACTION_KIND) {
          void handleArkoCallStartClientAction({
            sessionId: activeRun.sessionId,
            assistantMsgId: assistantId,
            runUid: activeRun.runUid,
            clientAction: status.clientAction,
          })
        }
        if (!isRunActive(status.status)) {
          setScreenshotActions(prev => {
            const entries = Object.entries(prev).filter(([, act]) => act.runUid !== activeRun.runUid)
            return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
          })
          // Reconcile terminal history and refresh workrooms BEFORE clearing activeRun so
          // the effect cleanup does not abort our own final reconciliation request.
          await loadThreadMessages(controller.signal)
          if (controller.signal.aborted || accountKeyRef.current !== requestAccountKey) return 'stop'
          void arkoWorkroomsStore.refresh(requestAccountKey, { silent: true })
          setActiveRun(prev => (
            prev?.runUid === activeRun.runUid && prev.sessionId === activeRun.sessionId
              ? undefined
              : prev
          ))
          setSending(false)
          return 'stop'
        }
        return 'continue'
      },
      onError: () => 'continue',
    })
    return () => { controller.abort() }
  }, [accountKey, activeRun, loadThreadMessages])

  const cancelRun = useCallback(async () => {
    if (!activeRun) return
    const requestAccountKey = accountKey
    try {
      await callArkme<ArkmeArkoCancelResult>('arko.cancel', {
        sessionId: activeRun.sessionId,
        assistantMsgId: activeRun.assistantMsgId,
        runUid: activeRun.runUid,
      })
      if (accountKeyRef.current !== requestAccountKey) return
      setScreenshotActions(prev => {
        const entries = Object.entries(prev).filter(([, act]) => act.runUid !== activeRun.runUid)
        return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
      })
    } catch (caught) {
      if (accountKeyRef.current === requestAccountKey) {
        setError(caught instanceof Error ? caught.message : tr('停止失败'))
      }
    }
  }, [accountKey, activeRun])

  const switchToLocalDsh = useCallback(() => {
    const engine = getDesktopDshEngineState()
    if (engine.upright && engine.status !== 'ready') {
      if (engine.status === 'idle') void startDesktopDshEngine()
      arkmeUi.showHarness()
      return
    }
    openLocalHarnessSessionFromArko(
      undefined,
      () => { arkmeUi.showHarness() },
      typeof document === 'undefined' ? undefined : document,
      userId,
      accountKey,
    )
  }, [accountKey, userId])

  const openSidebarDirectory = useCallback(() => {
    setArkoNavMode('sidebar')
    arkmeUi.openArkoDirectory()
  }, [setArkoNavMode])

  const createCloudThread = useCallback(async () => {
    if (!accountKey) return
    const requestAccountKey = accountKey
    try {
      const nextId = await arkoWorkroomsStore.createThread(requestAccountKey)
      if (accountKeyRef.current !== requestAccountKey) return
      arkmeUi.showArkoThread(nextId)
    } catch (caught) {
      if (accountKeyRef.current === requestAccountKey) {
        setError(caught instanceof Error ? caught.message : tr('新建分支失败'))
      }
    }
  }, [accountKey])

  return <div
    data-arkme-owned={embeddedSplit ? 'arko-split-workroom' : 'arko-thread-surface'}
    data-arkme-thread-session-id={sessionId}
    style={styles.root}
  >
    <div style={styles.column}>
      {embeddedSplit ? <ArkoSplitPaneHeader
        title={effectiveTitle}
        onExpandFull={() => { onExpandFull?.() }}
        onClose={() => { onCloseSplit?.() }}
      /> : <ArkoConversationHeader displayName={displayName} active="cloud" localOnline={effectiveLocalReady}
        showExecutionTabs={false}
        onSelectCloud={() => undefined} onSelectLocal={switchToLocalDsh} actions={<>
          <ArkoWorkroomStrip
            items={unified.stripItems}
            onSelectItem={item => {
              if (item.source === 'cloud' && item.sessionId !== undefined) {
                arkmeUi.showArkoThread(item.sessionId, item.title)
              } else if (item.source === 'desktop' && item.sessionRef) {
                openAccountHarnessSessionFromArko(
                  {
                    ...(item.runtimeRef === undefined ? {} : { runtimeRef: item.runtimeRef }),
                    sessionRef: item.sessionRef,
                    ...(item.local === undefined ? {} : { local: item.local }),
                  },
                  userId,
                  accountKey,
                  () => { arkmeUi.showHarness() },
                )
              }
            }}
            onCancelCloudItem={item => {
              if (item.sessionId !== undefined && item.assistantMessageId !== undefined && item.runUid !== undefined) {
                void arkoWorkroomsStore.cancelCloudRun(item.sessionId, item.assistantMessageId, item.runUid)
              }
            }}
            onMarkAllRead={ids => { void arkoWorkroomsStore.markRead(ids) }}
          />
        </>}>
          <ArkoTopCenterSessionDropdown
            displayName={displayName}
            currentTitle={effectiveTitle}
            {...(isMainSpawned ? { badgeText: tr('主对话派发') } : {})}
            activeHome={false}
            activeMain={false}
            activeThreadSessionId={sessionId}
            cloudItems={unified.snapshot.cloudItems}
            loading={unified.snapshot.cloudLoading}
            hasMore={unified.snapshot.cloudHasMore}
            error={unified.snapshot.cloudError}
            actionError={unified.snapshot.actionError}
            navMode={arkoNavMode}
            onSelectHome={() => { arkmeUi.showArkoHome({ resetVisit: true }) }}
            onSelectMain={() => { arkmeUi.showArko() }}
            onCreateCloudThread={() => { void createCloudThread() }}
            onOpenLocalWorkbench={desktopEngine.runtimeMode !== 'web' ? switchToLocalDsh : undefined}
            onSelectCloudThread={conv => { arkmeUi.showArkoThread(conv.sessionId, conv.title) }}
            onRenameCloudThread={async (id, nextTitle) => {
              const saved = await arkoWorkroomsStore.renameThread(id, nextTitle)
              if (saved) arkmeUi.updateArkoThreadTitle(id, saved)
            }}
            onDeleteCloudThread={async id => {
              const ok = await arkoWorkroomsStore.deleteThread(id)
              if (ok && id === sessionId) arkmeUi.showArko()
            }}
            onLoadMore={() => { if (accountKey) void arkoWorkroomsStore.loadMore(accountKey) }}
            onRefresh={() => { if (accountKey) void arkoWorkroomsStore.refresh(accountKey) }}
            onSwitchToSidebar={openSidebarDirectory}
          />
      </ArkoConversationHeader>}

      <div
        ref={setBodyNode}
        data-arko-thread-viewport
        style={styles.body}
        onWheel={() => { lastProgrammaticSnapRef.current = undefined }}
        onTouchStart={() => { lastProgrammaticSnapRef.current = undefined }}
        onScroll={event => {
          const node = event.currentTarget
          const decision = evaluateArkoViewportScroll({
            metrics: readArkoScrollMetrics(node),
            inHistoryWindow: false,
            wasFollowingTail: followTailRef.current,
            pendingBottomSnap: pendingSnapToBottomRef.current,
            lastProgrammaticSnap: lastProgrammaticSnapRef.current,
          })
          followTailRef.current = decision.followTail
          if (decision.clearProgrammaticSnap) lastProgrammaticSnapRef.current = undefined
          if (decision.resnapToBottom) {
            snapBodyToBottom(node)
          }
        }}
      >
        <div ref={setContentNode} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error !== '' && <div role="alert" style={styles.statusBanner}>{error}</div>}
        {loading && messages.length === 0 && <div style={{ fontSize: 12.5, color: arkmeTheme.tertiary, textAlign: 'center', padding: '24px 0' }}>
          {tr('正在加载分支对话…')}
        </div>}
        {!loading && messages.length === 0 && error === '' && <div style={{ fontSize: 12.5, color: arkmeTheme.tertiary, textAlign: 'center', padding: '28px 0' }}>
          {tr('这是一个独立云端分支，输入消息即可开始，不会打断主对话脉络。')}
        </div>}
        {messages.map(item => {
          if (item.workroomReport !== undefined) {
            return <div key={item.id} style={styles.row}>
              <ArkmeArkoAvatar size={28} />
              <ArkoWorkroomReportCardView
                card={item.workroomReport}
                accountScope={accountKey}
                fullMessageText={item.text}
                renderMarkdown={md => <ArkmeMarkdownBody text={md} highlightMentions={false} textStyle={{ fontSize: 13.5, lineHeight: 1.62 }} />}
                onOpenTarget={(targetId, targetTitle) => {
                  if (onOpenRelatedThread) onOpenRelatedThread(targetId, targetTitle)
                  else arkmeUi.showArkoThread(targetId, targetTitle)
                }}
                onOpenDesktopTarget={(runtimeRef, sessionRef, targetTitle, desktopName) => {
                  if (!accountKey) return
                  const clickAccountKey = accountKey
                  void resolveDesktopWorkroomReportTargetAsync(clickAccountKey, {
                    runtimeRef,
                    sessionRef,
                    title: targetTitle,
                    ...(desktopName === undefined ? {} : { desktopName }),
                  }).then(target => {
                    if (accountKeyRef.current !== clickAccountKey) return
                    openAccountHarnessSessionFromArko(
                      { runtimeRef: target.runtimeRef, sessionRef: target.sessionRef, local: target.local },
                      userId,
                      clickAccountKey,
                      () => { arkmeUi.showHarness() },
                    )
                  }).catch(caught => {
                    if (accountKeyRef.current !== clickAccountKey) return
                    setError(caught instanceof Error ? caught.message : tr('无法打开电脑端任务，请稍后重试'))
                  })
                }}
              />
            </div>
          }
          if (item.delegatedFromMain !== undefined) {
            return <div key={item.id} style={styles.row}>
              <ArkoDelegatedHandoffCardView
                meta={item.delegatedFromMain}
                onOpenOrigin={origin => { arkmeUi.showArkoOrigin(origin) }}
              />
            </div>
          }
          const isUser = item.role === 'user'
          const previewKey = !isUser && item.messageId !== undefined ? `${String(sessionId)}:${String(item.messageId)}` : undefined
          const themePreview = previewKey ? appearanceSnap.previews[previewKey] : undefined
          const stickerLaunchRefs = !isUser ? extractStickerPackLaunchRefs(item.text) : []
          const stickerWorkshopJobRefs = !isUser ? extractStickerWorkshopJobRefs(item.text) : []
          const displayBubbleText = !isUser && stickerWorkshopJobRefs.length > 0
            ? stripStickerWorkshopJobMarkers(item.text)
            : item.text
          const showBubble = isUser || displayBubbleText.trim() !== '' || stickerWorkshopJobRefs.length === 0
          const isHighlighted = highlightedMsgId !== undefined && item.messageId === highlightedMsgId
          return <div
            key={item.id}
            data-arkme-thread-message-id={item.messageId}
            style={{
              ...styles.row,
              ...(isUser ? styles.rowMe : {}),
              ...(isHighlighted ? {
                borderRadius: 12,
                padding: '6px 8px',
                background: 'color-mix(in srgb, #2563eb 10%, transparent)',
                boxShadow: 'inset 0 0 0 1.5px color-mix(in srgb, #2563eb 40%, transparent)',
                transition: 'background 0.3s ease',
              } : {}),
            }}
          >
            {!isUser && <ArkmeArkoAvatar size={28} />}
            <div style={{ display: 'flex', flexDirection: 'column', maxWidth: '82%', alignItems: isUser ? 'flex-end' : 'flex-start' }}>
              {showBubble && <div
                data-arkme-bubble-role={isUser ? 'user' : 'assistant'}
                style={{
                  ...styles.bubble,
                  maxWidth: '100%',
                  ...(isUser ? styles.bubbleMe : styles.bubbleArko),
                  ...(item.status === 'error' ? styles.bubbleError : {}),
                }}
              >
                {isUser
                  ? <span style={{ whiteSpace: 'pre-wrap' }}>{item.text}</span>
                  : item.status === 'sending' && displayBubbleText.trim() === ''
                    ? <span style={{ color: arkmeTheme.tertiary }}>{tr('{v0} 正在处理中…', { v0: displayName })}</span>
                    : <ArkmeMarkdownBody text={item.text} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 13.5, lineHeight: 1.62 }} />}
              </div>}
              <ArkmeMessageStickerCards
                launchRefs={stickerLaunchRefs}
                workshopJobRefs={stickerWorkshopJobRefs}
                keyPrefix={item.id}
                onOpenDetail={openStickerPackDetail}
              />
              {themePreview && <ArkmeArkoThemePreviewCard
                preview={themePreview}
                onRetune={prompt => { setDraft(prompt) }}
                onOpenSettingsEditor={theme => {
                  arkmeAppearanceThemeStore.stageCustomizeTheme(theme)
                  arkmeUi.openDshSettings('arkme-appearance')
                }}
                onShare={(theme, cardLayout) => {
                  setShareThemeTarget({ theme, ...(cardLayout ? { cardLayout } : {}) })
                }}
              />}
              {(() => {
                const shotKey = item.messageId !== undefined ? `${String(sessionId)}:${String(item.messageId)}` : undefined
                const pendingShot = shotKey ? screenshotActions[shotKey] : undefined
                if (!pendingShot || !shotKey) return null
                return <div style={{ maxWidth: 420 }}>
                  <DesktopScreenshotConfirmCard
                    action={pendingShot}
                    currentPageId={`desktop:arko:thread:${String(sessionId)}`}
                    currentPageTitle={effectiveTitle}
                    expectedUserId={userId}
                    onResolved={() => {
                      setScreenshotActions(prev => {
                        if (!(shotKey in prev)) return prev
                        const next = { ...prev }
                        delete next[shotKey]
                        return next
                      })
                    }}
                  />
                </div>
              })()}
            </div>
          </div>
        })}
        </div>
      </div>

      <footer style={styles.composerWrap}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <ArkoThinkingModePill
            mode={thinking.mode}
            disabled={sending && activeRun === undefined}
            onChange={next => { void thinking.selectMode(next) }}
          />
          {thinking.error && <span role="alert" style={{ fontSize: 11.5, color: '#e5484d' }}>{thinking.error}</span>}
        </div>
        <div style={styles.composerBox}>
          <textarea
            aria-label={tr('在分支对话中回复')}
            placeholder={tr('在此分支继续沟通…')}
            value={draft}
            disabled={sending && activeRun === undefined}
            rows={1}
            style={styles.textarea}
            onChange={event => { setDraft(event.target.value) }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void sendText()
              }
            }}
          />
          {activeRun !== undefined ? <button
            type="button"
            aria-label={tr('停止当前分支任务')}
            style={{ ...styles.sendBtn, background: '#e5484d' }}
            onClick={() => { void cancelRun() }}
          >
            <StopCircle size={16} weight="fill" aria-hidden />
          </button> : <button
            type="button"
            aria-label={tr('发送')}
            disabled={draft.trim() === '' || sending}
            style={{ ...styles.sendBtn, opacity: draft.trim() === '' || sending ? 0.45 : 1 }}
            onClick={() => { void sendText() }}
          >
            <PaperPlaneRight size={15} weight="fill" aria-hidden />
          </button>}
        </div>
      </footer>
    </div>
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
  </div>
}
