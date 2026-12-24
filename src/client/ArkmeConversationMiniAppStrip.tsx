// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：桌面端私聊与团队双向通道输入框上方小程序快捷条)
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { UsersThree } from '@phosphor-icons/react/dist/csr/UsersThree'
import { SquaresFour } from '@phosphor-icons/react/dist/icons/SquaresFour'
import { callArkme } from './api.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { arkmeTheme } from './arkme-theme.js'
import {
  COMMON_GROUPS_MINIAPP_CHANGED_EVENT,
  COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
  isCommonGroupsShortcutDismissed,
  isOfficialCommonGroupsMiniAppId,
  resolveCommonGroupsMiniAppExtensionId,
} from './common-groups-miniapp-config.js'
import { tr } from './locale.js'
import {
  cancelStaleMiniAppWindowSession,
  openMiniAppInWindowOrFallback,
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
  kind: 'direct' | 'team_channel'
  sourceRef?: string
  conversationRef?: string
  teamSide?: 'team' | 'external'
  activeExtensionId?: string
  onOpenSidebar: (item: { extensionId: string; name: string; iconRef?: string }) => void
  onOpenConversationSource?: (source: ArkmeSourceItem, dismiss: boolean) => void
}

const stripCache = new Map<string, ResolvedDesktopConversationMiniApp[]>()

const styles: Record<string, CSSProperties> = {
  strip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flexShrink: 0,
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 26,
    padding: '0 9px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.borderSoft}`,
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
}

/**
 * Renders conversation-mounted MiniApp shortcut chips above the desktop composer
 * strictly for Private Chat (`direct`) and Bidirectional Team Channel (`team_channel`).
 *
 * - `presentation === 'sheet'` MiniApps (including official 「共同群聊」) open in the
 *   in-conversation right-side half-screen sidebar (`ArkmeMiniAppSidebarPanel`).
 * - Fullscreen MiniApps continue to open via the standalone window channel.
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
  const targetRef = kind === 'direct' ? (sourceRef ?? '').trim() : (conversationRef ?? '').trim()
  const cacheKey = `${accountKey}:${kind}:${teamSide ?? ''}:${targetRef}`
  const [resolvedItems, setResolvedItems] = useState<ResolvedDesktopConversationMiniApp[]>(() => stripCache.get(cacheKey) ?? [])
  const [fallbackModalSession, setFallbackModalSession] = useState<DesktopMiniAppSessionSummary>()
  const [revision, setRevision] = useState(0)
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
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onChanged = () => {
      for (const key of Array.from(stripCache.keys())) {
        if (key.startsWith(`${accountKey}:`)) {
          stripCache.delete(key)
        }
      }
      setRevision((r) => r + 1)
    }
    window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, onChanged)
  }, [accountKey])

  useEffect(() => {
    setResolvedItems(stripCache.get(cacheKey) ?? [])
    if (!active || !accountKey || !targetRef) return
    const controller = new AbortController()
    void (async () => {
      try {
        const res = await callArkme<{ conversationKind?: string; items?: ResolvedDesktopConversationMiniApp[] }>(
          'miniapps.conversation.resolve',
          kind === 'direct'
            ? { kind: 'direct', sourceRef: targetRef }
            : { kind: 'team_channel', conversationRef: targetRef, ...(teamSide ? { teamSide } : {}) },
          controller.signal,
        )
        if (controller.signal.aborted || !mountedRef.current) return
        const next = Array.isArray(res?.items) ? res.items : []
        stripCache.set(cacheKey, next)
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
    const commonGroupsExtId = resolveCommonGroupsMiniAppExtensionId(accountKey)
    const dismissedCommonGroups = isCommonGroupsShortcutDismissed(accountKey)

    // 1. Place resolved server items first, skipping dismissed official common-groups shortcut if uninstalled locally.
    for (const item of resolvedItems) {
      if (!item.extensionId || seen.has(item.extensionId)) continue
      if (dismissedCommonGroups && isOfficialCommonGroupsMiniAppId(item.extensionId, accountKey)) continue
      seen.add(item.extensionId)
      out.push(item)
    }

    // 2. Ensure the official 「共同群聊」 shortcut is present in direct & team_channel unless dismissed/uninstalled.
    if (commonGroupsExtId && !dismissedCommonGroups && !seen.has(commonGroupsExtId)) {
      seen.add(commonGroupsExtId)
      out.unshift({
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
    return out
  }, [resolvedItems, accountKey, revision])

  if (!active || !targetRef || chips.length === 0) return null

  return (
    <div style={styles.strip} data-arkme-conversation-miniapps="true" data-conversation-kind={kind}>
      {chips.map((item) => {
        const isOfficialCommonGroups = isOfficialCommonGroupsMiniAppId(item.extensionId, accountKey)
        const isSelected = activeExtensionId === item.extensionId
        return (
          <button
            key={item.extensionId}
            type="button"
            data-arkme-conversation-miniapp-chip={item.extensionId}
            data-arkme-common-groups-entry={isOfficialCommonGroups ? 'true' : undefined}
            aria-pressed={isSelected}
            title={isOfficialCommonGroups ? tr('查看当前对话双方的共同群聊') : item.name}
            style={{ ...styles.chip, ...(isSelected ? styles.chipActive : {}) }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              if (item.presentation === 'sheet' || isOfficialCommonGroups) {
                onOpenSidebar({
                  extensionId: item.extensionId,
                  name: item.name || COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
                  ...(item.iconRef ? { iconRef: item.iconRef } : {}),
                })
                return
              }
              const conversationContext: DesktopMiniAppOpenConversationContext = kind === 'direct'
                ? { kind: 'direct', sourceRef: targetRef }
                : { kind: 'team_channel', conversationRef: targetRef, ...(teamSide ? { teamSide } : {}) }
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
            }}
          >
            {isOfficialCommonGroups
              ? <UsersThree size={15} weight="regular" aria-hidden />
              : <SquaresFour size={14} weight="regular" aria-hidden />}
            <span>{item.name}</span>
            {item.badgeCount > 0 && <span style={styles.badge}>{item.badgeCount > 99 ? '99+' : item.badgeCount}</span>}
          </button>
        )
      })}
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
    </div>
  )
}
