// PARITY_SPEC: docs/feature-parity/unified-tag-space-miniapp.md
import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { ArkmeSourceItem } from '../types.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { COMMON_GROUPS_MINIAPP_CHANGED_EVENT } from './common-groups-miniapp-config.js'
import { tr } from './locale.js'
import {
  TAG_SPACE_MINIAPP_DISPLAY_NAME,
  arkmeTagSpaceMiniAppPref,
  resolveTagSpaceMiniAppExtensionId,
} from './tag-space-miniapp-config.js'

export interface ArkmeSelfTagSpaceChipProps {
  accountKey: string
  active: boolean
  source: ArkmeSourceItem
  activeExtensionId?: string
  onOpenSidebar: (item: {
    extensionId: string
    name: string
    iconRef?: string
    launchParams?: Record<string, string>
    forceOpen?: boolean
  }) => void
}

const styles: Record<string, CSSProperties> = {
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 26,
    padding: '0 9px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    lineHeight: '24px',
    cursor: 'pointer',
    flexShrink: 0,
    whiteSpace: 'nowrap',
  },
  chipActive: {
    border: `1px solid ${arkmeTheme.accent}`,
    background: arkmeTheme.active,
    color: arkmeTheme.text,
  },
  hash: {
    color: arkmeTheme.accent,
    fontWeight: 700,
    fontSize: 13,
    lineHeight: 1,
  },
}

/**
 * Composer shortcut chip `[# 标签]` mounted directly beside `[N个日期]` in the
 * QuickNote ("发给自己") workspace. Clicking opens the official Tag Space Sheet
 * MiniApp inside `ArkmeMiniAppSidebarPanel`.
 */
export function ArkmeSelfTagSpaceChip({
  accountKey,
  active,
  source,
  activeExtensionId,
  onOpenSidebar,
}: ArkmeSelfTagSpaceChipProps) {
  const [prefRevision, setPrefRevision] = useState(0)
  useEffect(() => {
    const bump = () => setPrefRevision((n) => n + 1)
    const unsubscribePref = arkmeTagSpaceMiniAppPref.subscribe(bump)
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return unsubscribePref
    }
    window.addEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, bump)
    return () => {
      unsubscribePref()
      window.removeEventListener(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, bump)
    }
  }, [])
  void prefRevision

  const env = arkmeAuthStore.getSnapshot().auth?.environment
    ?? arkmeAuthStore.getSnapshot().config?.environment
    ?? accountKey
  const extensionId = resolveTagSpaceMiniAppExtensionId(env)

  const handleClick = useCallback(() => {
    if (!extensionId) return
    onOpenSidebar({
      extensionId,
      name: tr(TAG_SPACE_MINIAPP_DISPLAY_NAME),
      launchParams: { entry_source: 'personal_dock_tags' },
    })
  }, [extensionId, onOpenSidebar])

  if (!active || !extensionId || source.privacyLocked === true) return null
  if (!arkmeTagSpaceMiniAppPref.isEnabled(accountKey)) return null
  if (arkmeTagSpaceMiniAppPref.isUninstalled(accountKey)) return null

  const isSelected = Boolean(
    activeExtensionId && activeExtensionId.trim().toLowerCase() === extensionId.trim().toLowerCase(),
  )

  return (
    <button
      type="button"
      data-arkme-self-tag-space-chip="true"
      aria-label={tr('打开标签空间')}
      aria-pressed={isSelected}
      title={tr('查看与管理全站 # 标签')}
      onClick={handleClick}
      style={isSelected ? { ...styles.chip, ...styles.chipActive } : styles.chip}
    >
      <span aria-hidden="true" style={styles.hash}>#</span>
      <span>{tr('标签')}</span>
    </button>
  )
}
