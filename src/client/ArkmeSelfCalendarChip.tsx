// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md (跨端对齐必读：发给自己/默认分类/普通个人主题输入框左上角 N个日期 入口共用公开「对话日历」小程序)
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { CalendarBlank } from '@phosphor-icons/react/dist/icons/CalendarBlank'
import type { ArkmeCalendarBucketPage, ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeCalendarInvalidations } from './calendar-invalidation-store.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  commonGroupsMiniAppEnvironment,
  type CommonGroupsMiniAppChangedDetail,
} from './common-groups-miniapp-config.js'
import {
  arkmeConversationCalendarMiniAppPref,
  CONVERSATION_CALENDAR_MINIAPP_DISPLAY_NAME,
} from './conversation-calendar-miniapp-config.js'
import { useArkmeEffectiveTimeZone } from './display-time-zone.js'
import { tr } from './locale.js'
import { subscribeMiniAppHostEvents } from './miniapp-window.js'
import { arkmeUi } from './ui-controller.js'

export interface ArkmeSelfCalendarChipProps {
  accountKey: string
  active: boolean
  source: ArkmeSourceItem
  deferPrefetch?: boolean
  activeExtensionId?: string | undefined
  onOpenSidebar: (item: { extensionId: string; name: string; iconRef?: string }) => void
}

const MAX_SELF_CALENDAR_CACHE_ENTRIES = 128
const SELF_CALENDAR_STORAGE_KEY = 'arkme:self-calendar-day-count:v1'
const selfCalendarCountCache = new Map<string, number>()
let selfCalendarStorageHydrated = false

function hydrateSelfCalendarCountCache(): void {
  if (selfCalendarStorageHydrated) return
  selfCalendarStorageHydrated = true
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    const raw = window.localStorage.getItem(SELF_CALENDAR_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) {
        selfCalendarCountCache.set(k, v)
      }
    }
  } catch {
    // Ignore storage read errors in restricted WebViews/tests.
  }
}

function persistSelfCalendarCountCache(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (selfCalendarCountCache.size === 0) {
      window.localStorage.removeItem(SELF_CALENDAR_STORAGE_KEY)
      return
    }
    const obj: Record<string, number> = {}
    for (const [k, v] of selfCalendarCountCache.entries()) {
      obj[k] = v
    }
    window.localStorage.setItem(SELF_CALENDAR_STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // Ignore storage quota/access errors.
  }
}

function getSelfCalendarCountCache(key: string): number | undefined {
  hydrateSelfCalendarCountCache()
  return selfCalendarCountCache.get(key)
}

function setSelfCalendarCountCache(key: string, count: number): void {
  hydrateSelfCalendarCountCache()
  if (selfCalendarCountCache.has(key)) selfCalendarCountCache.delete(key)
  selfCalendarCountCache.set(key, count)
  while (selfCalendarCountCache.size > MAX_SELF_CALENDAR_CACHE_ENTRIES) {
    const oldest = selfCalendarCountCache.keys().next().value
    if (!oldest) break
    selfCalendarCountCache.delete(oldest)
  }
  persistSelfCalendarCountCache()
}

export function resetSelfCalendarChipCache(): void {
  selfCalendarCountCache.clear()
  selfCalendarStorageHydrated = false
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(SELF_CALENDAR_STORAGE_KEY)
    }
  } catch {
    // Ignore storage access errors.
  }
}

/** Test-only helper: clears in-memory cache while preserving localStorage to verify cold-start hydration. */
export function resetSelfCalendarChipMemoryForTest(): void {
  selfCalendarCountCache.clear()
  selfCalendarStorageHydrated = false
}

const styles: Record<string, CSSProperties> = {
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
}

/**
 * Renders the `[📅 N个日期]` (or `日期` while loading) shortcut chip above the self-workspace
 * composer (`send_to_self` / `default_category` / ordinary `topic`), matching mobile QuickNote's
 * bottom date entry and launching the shared public 「对话日历」 MiniApp in the right sidebar.
 */
export function ArkmeSelfCalendarChip({
  accountKey,
  active,
  source,
  deferPrefetch = false,
  activeExtensionId,
  onOpenSidebar,
}: ArkmeSelfCalendarChipProps) {
  const timezone = useArkmeEffectiveTimeZone()
  const env = commonGroupsMiniAppEnvironment(accountKey)
  const sourceIdentity =
    source.kind === 'send_to_self'
      ? 'kind:send_to_self'
      : source.kind === 'default_category'
        ? 'kind:default_category'
        : (source.topicHierarchyKey ?? source.sourceKey ?? source.sourceRef)
  const cacheKey = `${accountKey}:${sourceIdentity}:${timezone}`
  const [dayCount, setDayCount] = useState<number | undefined>(() => getSelfCalendarCountCache(cacheKey))
  const [prefRevision, setPrefRevision] = useState(0)
  const [dataRevision, setDataRevision] = useState(0)
  const lastRecordRevisionRef = useRef(arkmeUi.getRecordRevision())
  const lastCacheKeyRef = useRef(cacheKey)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const normalizedAccountKey = accountKey.trim()
    const bumpPref = () => setPrefRevision((r) => r + 1)
    const onDomChanged = (event: Event) => {
      const detail = (event as CustomEvent<CommonGroupsMiniAppChangedDetail | undefined>).detail
      if (detail?.accountKey && detail.accountKey.trim() !== normalizedAccountKey) return
      bumpPref()
    }
    const unsubPref = arkmeConversationCalendarMiniAppPref.subscribe(bumpPref)
    const unsubHost = subscribeMiniAppHostEvents((event) => {
      if (event.type !== 'conversation-miniapps-changed') return
      if (event.accountKey.trim() !== normalizedAccountKey) return
      bumpPref()
    })
    const hasWindowEvents = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasWindowEvents) {
      window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onDomChanged)
    }
    return () => {
      unsubPref()
      unsubHost()
      if (hasWindowEvents) {
        window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onDomChanged)
      }
    }
  }, [accountKey])

  useEffect(() => {
    const invalidateAccountCache = () => {
      hydrateSelfCalendarCountCache()
      for (const key of Array.from(selfCalendarCountCache.keys())) {
        if (key.startsWith(`${accountKey}:`)) {
          selfCalendarCountCache.delete(key)
        }
      }
      persistSelfCalendarCountCache()
      setDataRevision((r) => r + 1)
    }
    const unsubInvalidation = arkmeCalendarInvalidations.subscribe(() => {
      invalidateAccountCache()
    })
    const unsubUi = arkmeUi.subscribe(() => {
      const nextRev = arkmeUi.getRecordRevision()
      if (nextRev !== lastRecordRevisionRef.current) {
        lastRecordRevisionRef.current = nextRev
        invalidateAccountCache()
      }
    })
    return () => {
      unsubInvalidation()
      unsubUi()
    }
  }, [accountKey])

  void prefRevision
  const extensionId = arkmeConversationCalendarMiniAppPref.resolveExtensionId(env).trim()
  const uninstalled = arkmeConversationCalendarMiniAppPref.isUninstalled(accountKey)
  const visible = extensionId !== '' && !uninstalled

  useEffect(() => {
    const cacheKeyChanged = lastCacheKeyRef.current !== cacheKey
    lastCacheKeyRef.current = cacheKey
    if (cacheKeyChanged) {
      setDayCount(getSelfCalendarCountCache(cacheKey))
    }
    if (!active || !visible || !accountKey || !source.sourceRef || deferPrefetch) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const onOnline = () => setDataRevision((r) => r + 1)
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', onOnline, { once: true })
        return () => { window.removeEventListener('online', onOnline) }
      }
      return
    }
    const controller = new AbortController()
    const runFetch = () => {
      void (async () => {
        try {
          const page = await callArkme<ArkmeCalendarBucketPage>(
            'calendar.self-statistics',
            { sourceRef: source.sourceRef, timezone, background: true },
            controller.signal,
          )
          if (controller.signal.aborted || !mountedRef.current) return
          const resolvedCount =
            typeof page?.totalDayCount === 'number' && Number.isSafeInteger(page.totalDayCount) && page.totalDayCount >= 0
              ? page.totalDayCount
              : Array.isArray(page?.days)
                ? page.days.filter((d) => d.count > 0).length
                : undefined
          if (resolvedCount !== undefined) {
            setSelfCalendarCountCache(cacheKey, resolvedCount)
            setDayCount(resolvedCount)
          }
        } catch {
          // Non-fatal: retain cached count or fallback "日期" label.
        }
      })()
    }
    // Debounce silent revalidations triggered by record mutations while keeping initial mount & source switches instant.
    const shouldDebounce = !cacheKeyChanged && dataRevision > 0
    const timer = shouldDebounce ? globalThis.setTimeout(runFetch, 350) : undefined
    if (!shouldDebounce) runFetch()
    return () => {
      if (timer !== undefined) globalThis.clearTimeout(timer)
      controller.abort()
    }
  }, [active, visible, accountKey, source.sourceRef, timezone, cacheKey, dataRevision, deferPrefetch])

  if (!visible) return null

  const isActive =
    typeof activeExtensionId === 'string' &&
    activeExtensionId.trim().toLowerCase() === extensionId.toLowerCase()
  const label = dayCount !== undefined ? tr('{v0}个日期', { v0: String(dayCount) }) : tr('日期')
  const ariaLabel =
    source.kind === 'default_category'
      ? tr('按日期查看默认分类')
      : source.kind === 'topic'
        ? tr('按日期查看当前主题')
        : tr('按日期查看发给自己')

  return (
    <button
      type="button"
      data-arkme-self-calendar-entry="true"
      data-arkme-conversation-calendar-entry="true"
      {...(dayCount !== undefined ? { 'data-arkme-self-calendar-day-count': String(dayCount) } : {})}
      aria-label={ariaLabel}
      aria-pressed={isActive}
      title={label}
      style={{ ...styles.chip, ...(isActive ? styles.chipActive : {}) }}
      onClick={(event) => {
        event.stopPropagation()
        onOpenSidebar({
          extensionId,
          name: CONVERSATION_CALENDAR_MINIAPP_DISPLAY_NAME,
        })
      }}
    >
      <CalendarBlank size={14} weight="regular" aria-hidden />
      <span>{label}</span>
    </button>
  )
}
