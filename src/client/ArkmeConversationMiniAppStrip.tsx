// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：桌面端私聊、群聊与团队双向通道输入框上方统一小程序快捷条)
// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md (跨端对齐必读：对话日历与对话统计唯一快捷入口、保底芯片与卸载同步)
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { CalendarBlank } from '@phosphor-icons/react/dist/icons/CalendarBlank'
import { ChartBar } from '@phosphor-icons/react/dist/icons/ChartBar'
import { SquaresFour } from '@phosphor-icons/react/dist/icons/SquaresFour'
import { UsersThree } from '@phosphor-icons/react/dist/csr/UsersThree'
import { callArkme } from './api.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { arkmeTheme } from './arkme-theme.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
  commonGroupsMiniAppEnvironment,
  isCommonGroupsShortcutDismissed,
  isOfficialCommonGroupsMiniAppId,
  resolveCommonGroupsMiniAppExtensionId,
  type CommonGroupsMiniAppChangedDetail,
} from './common-groups-miniapp-config.js'
import {
  arkmeConversationCalendarMiniAppPref,
  CONVERSATION_CALENDAR_MINIAPP_DISPLAY_NAME,
  isOfficialConversationCalendarMiniAppId,
} from './conversation-calendar-miniapp-config.js'
import {
  arkmeConversationStatisticsMiniAppPref,
  CONVERSATION_STATISTICS_MINIAPP_DISPLAY_NAME,
  isOfficialConversationStatisticsMiniAppId,
} from './conversation-statistics-miniapp-config.js'
import { tr } from './locale.js'
import {
  cancelStaleMiniAppWindowSession,
  openMiniAppInWindowOrFallback,
  subscribeMiniAppHostEvents,
  type DesktopMiniAppOpenConversationContext,
} from './miniapp-window.js'
import { arkmeUi } from './ui-controller.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import type { ArkmeSourceItem } from '../types.js'

export interface ResolvedDesktopConversationMiniApp {
  extensionId: string
  name: string
  iconRef: string
  presentation: string
  sheetExpandable: boolean
  isInstalled: boolean
  mountedBySelf: boolean
  badgeCount: number
  hasConversationState: boolean
}

export interface ArkmeConversationMiniAppStripProps {
  accountKey: string
  active: boolean
  kind: 'direct' | 'group' | 'team_channel'
  sourceRef?: string
  conversationRef?: string
  teamSide?: 'team' | 'external'
  activeExtensionId?: string
  onOpenSidebar: (item: { extensionId: string; name: string; iconRef?: string }) => void
  onOpenConversationSource?: (source: ArkmeSourceItem, dismiss: boolean) => void
}

const stripCache = new Map<string, ResolvedDesktopConversationMiniApp[]>()
const MAX_STRIP_CACHE_ENTRIES = 200
const CHIP_GAP_PX = 6

function setStripCacheEntry(key: string, items: ResolvedDesktopConversationMiniApp[]): void {
  if (stripCache.has(key)) stripCache.delete(key)
  stripCache.set(key, items)
  while (stripCache.size > MAX_STRIP_CACHE_ENTRIES) {
    const oldest = stripCache.keys().next().value
    if (oldest === undefined) break
    stripCache.delete(oldest)
  }
}

const styles: Record<string, CSSProperties> = {
  strip: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: CHIP_GAP_PX,
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
  },
  measureRow: {
    position: 'absolute',
    top: 0,
    left: 0,
    display: 'inline-flex',
    alignItems: 'center',
    gap: CHIP_GAP_PX,
    visibility: 'hidden',
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 26,
    padding: '0 9px',
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer1,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    lineHeight: '16px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flexShrink: 0,
    transition: 'background 120ms ease, color 120ms ease, border-color 120ms ease',
  },
  chipActive: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 16,
    height: 16,
    padding: '0 4px',
    borderRadius: 999,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontSize: 10,
    fontWeight: 600,
  },
  overflowMenu: {
    position: 'fixed',
    zIndex: 120,
    minWidth: 168,
    maxWidth: 260,
    overflowY: 'auto',
    padding: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.base,
    boxShadow: '0 10px 28px rgba(15, 23, 42, 0.16)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  overflowMenuItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    height: 32,
    padding: '0 10px',
    border: 'none',
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    fontWeight: 500,
    textAlign: 'left',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  overflowMenuItemActive: {
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
  },
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function chipSemanticKind(
  extensionId: string,
  accountKey: string,
  env: 'prod' | 'test',
): 'calendar' | 'statistics' | 'common_groups' | 'other' {
  if (isOfficialConversationCalendarMiniAppId(extensionId, env)) return 'calendar'
  if (isOfficialConversationStatisticsMiniAppId(extensionId, env)) return 'statistics'
  if (isOfficialCommonGroupsMiniAppId(extensionId, accountKey)) return 'common_groups'
  return 'other'
}

function renderChipIcon(kind: 'calendar' | 'statistics' | 'common_groups' | 'other') {
  if (kind === 'calendar') return <CalendarBlank size={14} weight="regular" aria-hidden />
  if (kind === 'statistics') return <ChartBar size={14} weight="regular" aria-hidden />
  if (kind === 'common_groups') return <UsersThree size={15} weight="regular" aria-hidden />
  return <SquaresFour size={14} weight="regular" aria-hidden />
}

/**
 * Renders conversation-mounted MiniApp shortcut chips above the desktop composer
 * for Private Chat (`direct`), Regular Group Chat (`group`), and Bidirectional Team Channel (`team_channel`).
 *
 * - Official conversation tools use deterministic ordering & semantic icons:
 *   `对话日历` → `对话统计` → `共同群聊` (direct/team_channel only, strictly excluded from `group`) → server apps.
 * - `presentation === 'sheet'` MiniApps open in the unified right-side half-screen sidebar (`ArkmeMiniAppSidebarPanel`).
 * - Fullscreen MiniApps open via the standalone window channel (with modal fallback).
 * - Narrow viewports automatically fold overflowing chips into a compact `+N` portal menu without clipping input stats.
 */
export function ArkmeConversationMiniAppStrip({
  accountKey,
  active,
  kind,
  sourceRef,
  conversationRef,
  teamSide,
  activeExtensionId,
  onOpenSidebar,
  onOpenConversationSource,
}: ArkmeConversationMiniAppStripProps) {
  const targetRef = kind === 'team_channel' ? (conversationRef ?? '').trim() : (sourceRef ?? '').trim()
  const cacheKey = `${accountKey}:${kind}:${teamSide ?? ''}:${targetRef}`
  const env = commonGroupsMiniAppEnvironment(accountKey)
  const [resolvedItems, setResolvedItems] = useState<ResolvedDesktopConversationMiniApp[]>(() => stripCache.get(cacheKey) ?? [])
  const [fallbackModalSession, setFallbackModalSession] = useState<DesktopMiniAppSessionSummary>()
  const [revision, setRevision] = useState(0)
  const [visibleCount, setVisibleCount] = useState<number | null>(null)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [overflowPos, setOverflowPos] = useState<{ left: number; bottom?: number; top?: number; maxHeight: number } | undefined>()
  const containerRef = useRef<HTMLDivElement>(null)
  const measureRowRef = useRef<HTMLDivElement>(null)
  const measureMoreRef = useRef<HTMLSpanElement>(null)
  const overflowBtnRef = useRef<HTMLButtonElement>(null)
  const overflowMenuRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const fallbackModalSessionIdRef = useRef('')
  const latestCacheKeyRef = useRef(cacheKey)
  latestCacheKeyRef.current = cacheKey
  const fullscreenOpenGenRef = useRef(0)
  const fullscreenOpenAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      fullscreenOpenGenRef.current += 1
      fullscreenOpenAbortRef.current?.abort()
      fullscreenOpenAbortRef.current = null
      const sid = fallbackModalSessionIdRef.current
      fallbackModalSessionIdRef.current = ''
      if (sid) {
        void callArkme('miniapps.desktop.destroy-session', { sessionId: sid }).catch(() => undefined)
      }
    }
  }, [])

  useEffect(() => {
    setOverflowOpen(false)
    fullscreenOpenGenRef.current += 1
    fullscreenOpenAbortRef.current?.abort()
    fullscreenOpenAbortRef.current = null
    const sid = fallbackModalSessionIdRef.current
    if (sid) {
      fallbackModalSessionIdRef.current = ''
      setFallbackModalSession(undefined)
      void callArkme('miniapps.desktop.destroy-session', { sessionId: sid }).catch(() => undefined)
    }
  }, [cacheKey])

  useEffect(() => {
    const normalizedAccountKey = accountKey.trim()
    const bump = () => {
      for (const key of Array.from(stripCache.keys())) {
        if (key.startsWith(`${accountKey}:`)) {
          stripCache.delete(key)
        }
      }
      setRevision((r) => r + 1)
    }
    const onDomChanged = (event: Event) => {
      const detail = (event as CustomEvent<CommonGroupsMiniAppChangedDetail | undefined>).detail
      if (detail?.accountKey && detail.accountKey.trim() !== normalizedAccountKey) return
      bump()
    }
    const unsubCal = arkmeConversationCalendarMiniAppPref.subscribe(bump)
    const unsubStats = arkmeConversationStatisticsMiniAppPref.subscribe(bump)
    const unsubHost = subscribeMiniAppHostEvents((event) => {
      if (event.type !== 'conversation-miniapps-changed') return
      if (event.accountKey.trim() !== normalizedAccountKey) return
      bump()
    })
    const hasWindowEvents = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasWindowEvents) {
      window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onDomChanged)
    }
    return () => {
      unsubCal()
      unsubStats()
      unsubHost()
      if (hasWindowEvents) {
        window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onDomChanged)
      }
    }
  }, [accountKey])

  useEffect(() => {
    setResolvedItems(stripCache.get(cacheKey) ?? [])
    if (!active || !accountKey || !targetRef) return
    const controller = new AbortController()
    void (async () => {
      try {
        const res = await callArkme<{ conversationKind?: string; items?: ResolvedDesktopConversationMiniApp[] }>(
          'miniapps.conversation.resolve',
          kind === 'team_channel'
            ? { kind: 'team_channel', conversationRef: targetRef, ...(teamSide ? { teamSide } : {}) }
            : { kind, sourceRef: targetRef },
          controller.signal,
        )
        if (controller.signal.aborted || !mountedRef.current) return
        const next = Array.isArray(res?.items) ? res.items : []
        setStripCacheEntry(cacheKey, next)
        setResolvedItems(next)
      } catch {
        // Non-fatal: retain cached items or official shortcut fallback.
      }
    })()
    return () => controller.abort()
  }, [active, accountKey, kind, targetRef, teamSide, cacheKey, revision])

  const chips = useMemo(() => {
    const out: ResolvedDesktopConversationMiniApp[] = []
    const seen = new Set<string>()
    const allowCommonGroups = kind === 'direct' || kind === 'team_channel'
    const allowOfficialChatTools = kind === 'direct' || kind === 'group'

    const commonGroupsExtId = allowCommonGroups ? resolveCommonGroupsMiniAppExtensionId(accountKey) : undefined
    const dismissedCommonGroups = isCommonGroupsShortcutDismissed(accountKey)

    const calExtId = allowOfficialChatTools ? arkmeConversationCalendarMiniAppPref.resolveExtensionId(env).trim() : ''
    const calUninstalled = arkmeConversationCalendarMiniAppPref.isUninstalled(accountKey)

    const statsExtId = allowOfficialChatTools ? arkmeConversationStatisticsMiniAppPref.resolveExtensionId(env).trim() : ''
    const statsUninstalled = arkmeConversationStatisticsMiniAppPref.isUninstalled(accountKey)

    // 1. Collect server-resolved items with strict kind/uninstall guards.
    for (const item of resolvedItems) {
      if (!item.extensionId) continue
      const normId = item.extensionId.trim().toLowerCase()
      if (!normId || seen.has(normId)) continue
      if (isOfficialCommonGroupsMiniAppId(item.extensionId, accountKey)) {
        if (!allowCommonGroups || dismissedCommonGroups) continue
      }
      if (isOfficialConversationCalendarMiniAppId(item.extensionId, env)) {
        if (!allowOfficialChatTools || calUninstalled) continue
      }
      if (isOfficialConversationStatisticsMiniAppId(item.extensionId, env)) {
        if (!allowOfficialChatTools || statsUninstalled) continue
      }
      seen.add(normId)
      out.push(item)
    }

    // 2. Ensure official fallback shortcuts are reachable before explicit marketplace mount (unless uninstalled).
    if (allowOfficialChatTools && calExtId && !calUninstalled && !seen.has(calExtId.toLowerCase())) {
      seen.add(calExtId.toLowerCase())
      out.push({
        extensionId: calExtId,
        name: CONVERSATION_CALENDAR_MINIAPP_DISPLAY_NAME,
        iconRef: '',
        presentation: 'sheet',
        sheetExpandable: true,
        isInstalled: false,
        mountedBySelf: false,
        badgeCount: 0,
        hasConversationState: false,
      })
    }
    if (allowOfficialChatTools && statsExtId && !statsUninstalled && !seen.has(statsExtId.toLowerCase())) {
      seen.add(statsExtId.toLowerCase())
      out.push({
        extensionId: statsExtId,
        name: CONVERSATION_STATISTICS_MINIAPP_DISPLAY_NAME,
        iconRef: '',
        presentation: 'sheet',
        sheetExpandable: true,
        isInstalled: false,
        mountedBySelf: false,
        badgeCount: 0,
        hasConversationState: false,
      })
    }
    if (allowCommonGroups && commonGroupsExtId && !dismissedCommonGroups && !seen.has(commonGroupsExtId.toLowerCase())) {
      seen.add(commonGroupsExtId.toLowerCase())
      out.push({
        extensionId: commonGroupsExtId,
        name: COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
        iconRef: '',
        presentation: 'sheet',
        sheetExpandable: true,
        isInstalled: false,
        mountedBySelf: false,
        badgeCount: 0,
        hasConversationState: false,
      })
    }

    // 3. Deterministic cross-conversation priority ordering:
    //    对话日历 -> 对话统计 -> 共同群聊 (direct/team_channel) -> server order.
    const indexed = out.map((item, index) => {
      const semantic = chipSemanticKind(item.extensionId, accountKey, env)
      const rank = semantic === 'calendar' ? 0 : semantic === 'statistics' ? 1 : semantic === 'common_groups' ? 2 : 10 + index
      return { item, rank }
    })
    indexed.sort((a, b) => a.rank - b.rank)
    return indexed.map((entry) => entry.item)
  }, [resolvedItems, accountKey, env, kind, revision])

  const recomputeOverflow = useCallback(() => {
    const container = containerRef.current
    const measureRow = measureRowRef.current
    if (!container || !measureRow) {
      setVisibleCount(null)
      return
    }
    const availableWidth = container.clientWidth
    if (!availableWidth || availableWidth <= 0) {
      // Unlaid-out environment (jsdom / hidden container): render all chips without false folding.
      setVisibleCount(null)
      return
    }
    const measureEls = Array.from(measureRow.querySelectorAll<HTMLElement>('[data-measure-chip="true"]'))
    if (measureEls.length !== chips.length || measureEls.length === 0) {
      setVisibleCount(null)
      return
    }
    const widths = measureEls.map((el) => Math.ceil(el.offsetWidth))
    if (widths.every((w) => w === 0)) {
      setVisibleCount(null)
      return
    }
    const totalAll = widths.reduce((sum, w, idx) => sum + w + (idx > 0 ? CHIP_GAP_PX : 0), 0)
    if (totalAll <= availableWidth) {
      setVisibleCount(null)
      return
    }
    const moreWidth = Math.ceil(measureMoreRef.current?.offsetWidth || 44)
    let used = 0
    let fit = 0
    for (let i = 0; i < widths.length; i += 1) {
      const w = widths[i]!
      const nextUsed = used + (i > 0 ? CHIP_GAP_PX : 0) + w
      const neededWithMore = nextUsed + CHIP_GAP_PX + moreWidth
      if (neededWithMore <= availableWidth) {
        used = nextUsed
        fit = i + 1
      } else {
        break
      }
    }
    setVisibleCount(fit)
  }, [chips])

  useIsomorphicLayoutEffect(() => {
    recomputeOverflow()
    const container = containerRef.current
    if (!container || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => {
      recomputeOverflow()
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [recomputeOverflow, active])

  const effectiveVisibleCount = visibleCount === null ? chips.length : Math.min(visibleCount, chips.length)
  const visibleChips = chips.slice(0, effectiveVisibleCount)
  const overflowChips = chips.slice(effectiveVisibleCount)

  useEffect(() => {
    if (overflowChips.length === 0 && overflowOpen) {
      setOverflowOpen(false)
    }
  }, [overflowChips.length, overflowOpen])

  useEffect(() => {
    if (!overflowOpen) return
    const updatePos = () => {
      const btn = overflowBtnRef.current
      if (!btn || typeof window === 'undefined') return
      const rect = btn.getBoundingClientRect()
      const left = Math.max(8, Math.min(rect.left, Math.max(8, window.innerWidth - 268)))
      const availableAbove = Math.max(80, Math.floor(rect.top - 14))
      const availableBelow = Math.max(80, Math.floor(window.innerHeight - rect.bottom - 14))
      if (availableAbove >= 160 || availableAbove >= availableBelow) {
        setOverflowPos({
          left,
          bottom: Math.max(8, window.innerHeight - rect.top + 6),
          maxHeight: Math.min(320, availableAbove),
        })
      } else {
        setOverflowPos({
          left,
          top: Math.max(8, rect.bottom + 6),
          maxHeight: Math.min(320, availableBelow),
        })
      }
    }
    updatePos()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && (overflowBtnRef.current?.contains(target) || overflowMenuRef.current?.contains(target))) {
        return
      }
      setOverflowOpen(false)
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null
      if (target && (overflowBtnRef.current?.contains(target) || overflowMenuRef.current?.contains(target))) {
        return
      }
      setOverflowOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOverflowOpen(false)
      overflowBtnRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', updatePos)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', updatePos)
    }
  }, [overflowOpen])

  const handleChipClick = useCallback((item: ResolvedDesktopConversationMiniApp) => {
    setOverflowOpen(false)
    const semantic = chipSemanticKind(item.extensionId, accountKey, env)
    const openInSidebar = item.presentation === 'sheet' || semantic !== 'other'
    if (openInSidebar) {
      const fallbackName =
        semantic === 'calendar'
          ? CONVERSATION_CALENDAR_MINIAPP_DISPLAY_NAME
          : semantic === 'statistics'
            ? CONVERSATION_STATISTICS_MINIAPP_DISPLAY_NAME
            : COMMON_GROUPS_MINIAPP_DISPLAY_NAME
      onOpenSidebar({
        extensionId: item.extensionId,
        name: item.name || fallbackName,
        ...(item.iconRef ? { iconRef: item.iconRef } : {}),
      })
      return
    }
    const conversationContext: DesktopMiniAppOpenConversationContext = kind === 'team_channel'
      ? { kind: 'team_channel', conversationRef: targetRef, ...(teamSide ? { teamSide } : {}) }
      : { kind, sourceRef: targetRef }
    fullscreenOpenAbortRef.current?.abort()
    const openController = new AbortController()
    fullscreenOpenAbortRef.current = openController
    const openGen = ++fullscreenOpenGenRef.current
    const openCacheKey = cacheKey
    void openMiniAppInWindowOrFallback({
      extensionId: item.extensionId,
      launchSource: 'conversation_strip',
      accountKey,
      conversationContext,
      signal: openController.signal,
    }).then((result) => {
      if (fullscreenOpenAbortRef.current === openController) {
        fullscreenOpenAbortRef.current = null
      }
      const stale =
        openController.signal.aborted ||
        !mountedRef.current ||
        fullscreenOpenGenRef.current !== openGen ||
        latestCacheKeyRef.current !== openCacheKey
      if (stale) {
        if (result.mode === 'modal') {
          void callArkme('miniapps.desktop.destroy-session', { sessionId: result.session.sessionId }).catch(() => undefined)
        } else if (result.mode === 'window' && !result.reused && result.session) {
          cancelStaleMiniAppWindowSession(accountKey, result.session.sessionId)
        }
        return
      }
      if (result.mode !== 'modal') return
      const prevSid = fallbackModalSessionIdRef.current
      if (prevSid && prevSid !== result.session.sessionId) {
        void callArkme('miniapps.desktop.destroy-session', { sessionId: prevSid }).catch(() => undefined)
      }
      fallbackModalSessionIdRef.current = result.session.sessionId
      setFallbackModalSession(result.session)
    }).catch(() => {
      if (fullscreenOpenAbortRef.current === openController) {
        fullscreenOpenAbortRef.current = null
      }
    })
  }, [accountKey, env, kind, targetRef, teamSide, cacheKey, onOpenSidebar])

  const showStrip = active && Boolean(targetRef) && chips.length > 0
  if (!showStrip && !fallbackModalSession) return null

  const hasActiveOverflow = overflowChips.some((item) => activeExtensionId === item.extensionId)

  return (
    <>
      {showStrip && (
        <div ref={containerRef} style={styles.strip} data-arkme-conversation-miniapps="true" data-conversation-kind={kind}>
      {/* Hidden non-interactive measurement mirror prevents ResizeObserver fold/unfold oscillation. */}
      <div ref={measureRowRef} aria-hidden="true" style={styles.measureRow}>
        {chips.map((item) => {
          const semantic = chipSemanticKind(item.extensionId, accountKey, env)
          return (
            <span key={item.extensionId} data-measure-chip="true" style={styles.chip}>
              {renderChipIcon(semantic)}
              <span>{item.name}</span>
              {item.badgeCount > 0 && <span style={styles.badge}>{item.badgeCount > 99 ? '99+' : item.badgeCount}</span>}
            </span>
          )
        })}
        <span ref={measureMoreRef} style={styles.chip}>+{chips.length}</span>
      </div>

      {visibleChips.map((item) => {
        const semantic = chipSemanticKind(item.extensionId, accountKey, env)
        const isSelected = activeExtensionId === item.extensionId
        const title =
          semantic === 'common_groups'
            ? tr('查看当前对话双方的共同群聊')
            : semantic === 'calendar'
              ? tr('按日期查看当前对话记录')
              : semantic === 'statistics'
                ? tr('查看当前对话统计分析')
                : item.name
        return (
          <button
            key={item.extensionId}
            type="button"
            data-arkme-conversation-miniapp-chip={item.extensionId}
            data-arkme-common-groups-entry={semantic === 'common_groups' ? 'true' : undefined}
            data-arkme-conversation-calendar-entry={semantic === 'calendar' ? 'true' : undefined}
            data-arkme-conversation-statistics-entry={semantic === 'statistics' ? 'true' : undefined}
            aria-pressed={isSelected}
            title={title}
            style={{ ...styles.chip, ...(isSelected ? styles.chipActive : {}) }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              handleChipClick(item)
            }}
          >
            {renderChipIcon(semantic)}
            <span>{item.name}</span>
            {item.badgeCount > 0 && <span style={styles.badge}>{item.badgeCount > 99 ? '99+' : item.badgeCount}</span>}
          </button>
        )
      })}

      {overflowChips.length > 0 && (
        <button
          ref={overflowBtnRef}
          type="button"
          data-arkme-conversation-miniapps-overflow="true"
          aria-haspopup="menu"
          aria-expanded={overflowOpen}
          aria-label={tr('更多对话小程序（{v0}项）', { v0: String(overflowChips.length) })}
          title={tr('更多对话小程序')}
          style={{ ...styles.chip, ...(overflowOpen || hasActiveOverflow ? styles.chipActive : {}) }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation()
            setOverflowOpen((open) => !open)
          }}
        >
          <span>+{overflowChips.length}</span>
        </button>
      )}

      {overflowOpen && overflowChips.length > 0 && overflowPos && typeof document !== 'undefined' && createPortal(
        <div
          ref={overflowMenuRef}
          role="menu"
          aria-label={tr('更多对话小程序')}
          data-arkme-conversation-miniapps-overflow-menu="true"
          style={{
            ...styles.overflowMenu,
            left: overflowPos.left,
            ...(overflowPos.bottom !== undefined ? { bottom: overflowPos.bottom } : {}),
            ...(overflowPos.top !== undefined ? { top: overflowPos.top } : {}),
            maxHeight: overflowPos.maxHeight,
          }}
        >
          {overflowChips.map((item) => {
            const semantic = chipSemanticKind(item.extensionId, accountKey, env)
            const isSelected = activeExtensionId === item.extensionId
            return (
              <button
                key={item.extensionId}
                type="button"
                role="menuitem"
                data-arkme-conversation-miniapp-overflow-item={item.extensionId}
                style={{ ...styles.overflowMenuItem, ...(isSelected ? styles.overflowMenuItemActive : {}) }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation()
                  handleChipClick(item)
                }}
              >
                {renderChipIcon(semantic)}
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.name}</span>
                {item.badgeCount > 0 && <span style={styles.badge}>{item.badgeCount > 99 ? '99+' : item.badgeCount}</span>}
              </button>
            )
          })}
        </div>,
        document.body,
      )}
        </div>
      )}

      {fallbackModalSession && (
        <ArkmeMiniAppPlayerModal
          session={fallbackModalSession}
          accountKey={accountKey}
          onClose={() => {
            const sid = fallbackModalSessionIdRef.current
            fallbackModalSessionIdRef.current = ''
            setFallbackModalSession(undefined)
            if (sid) {
              void callArkme('miniapps.desktop.destroy-session', { sessionId: sid }).catch(() => undefined)
            }
          }}
          onOpenConversationSource={(source, dismiss) => {
            if (onOpenConversationSource) {
              onOpenConversationSource(source, dismiss)
            } else {
              arkmeUi.selectSource(source)
            }
            if (dismiss) {
              const sid = fallbackModalSessionIdRef.current
              fallbackModalSessionIdRef.current = ''
              setFallbackModalSession(undefined)
              if (sid) {
                void callArkme('miniapps.desktop.destroy-session', { sessionId: sid }).catch(() => undefined)
              }
            }
          }}
        />
      )}
    </>
  )
}
