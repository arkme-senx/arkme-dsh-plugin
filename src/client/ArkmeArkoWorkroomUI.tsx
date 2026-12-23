// PARITY_SPEC: docs/feature-parity/arko-desktop-delegation.md, docs/feature-parity/desktop-home-modal-and-execution-modes.md
import { ArrowSquareOut } from '@phosphor-icons/react/dist/icons/ArrowSquareOut'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { GitBranch } from '@phosphor-icons/react/dist/icons/GitBranch'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { PencilSimple } from '@phosphor-icons/react/dist/icons/PencilSimple'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { PushPin } from '@phosphor-icons/react/dist/icons/PushPin'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { StopCircle } from '@phosphor-icons/react/dist/icons/StopCircle'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { DshAccountSessionHistory } from '../dsh-remote/account-session-types.js'
import type { DshRemoteTimelineNode } from '../dsh-remote/types.js'
import { callArkme } from './api.js'
import type {
  ArkmeArkoConversation,
  ArkmeArkoDelegationOrigin,
  ArkmeArkoDelegatedHandoffMeta,
  ArkmeArkoWorkroomReportCard,
} from '../types.js'
import { formatArkoHomeRelativeTime } from './arko-home-visit.js'
import type {
  ArkmeArkoDesktopWorkroom,
  ArkoUnifiedSwitcherEntry,
  ArkoWorkroomStripItem,
} from './arko-workrooms-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

const styles: Record<string, CSSProperties> = {
  drawerPanel: {
    width: 252,
    flex: 'none',
    height: '100%',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    background: arkmeTheme.sidebar,
    borderRight: `1px solid ${arkmeTheme.borderSoft}`,
    color: arkmeTheme.text,
    boxSizing: 'border-box',
  },
  drawerFloating: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    zIndex: 35,
    boxShadow: '12px 0 32px rgba(23, 25, 28, .14)',
  },
  drawerHeader: {
    flex: 'none',
    height: 44,
    padding: '0 10px 0 12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  drawerTitle: {
    fontSize: 13,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  iconBtn: {
    width: 26,
    height: 26,
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    padding: 0,
    flex: 'none',
  },
  drawerQuickActions: {
    flex: 'none',
    padding: '8px 8px 6px',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  quickItem: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 9px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  quickItemActive: {
    background: arkmeTheme.active,
    fontWeight: 600,
  },
  drawerScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '8px 8px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  sectionLabel: {
    padding: '6px 8px 4px',
    fontSize: 11,
    fontWeight: 500,
    color: arkmeTheme.tertiary,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  entryWrap: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    borderRadius: 9,
  },
  entryButton: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 8px',
    border: 0,
    borderRadius: 9,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
    minWidth: 0,
  },
  entryBody: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  entryTopLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  entryTitle: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    lineHeight: '17px',
  },
  entryMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 11,
    color: arkmeTheme.tertiary,
    lineHeight: '14px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  spawnPill: {
    flex: 'none',
    padding: '1px 5px',
    borderRadius: 999,
    background: 'color-mix(in srgb, #3b82f6 12%, transparent)',
    color: '#2563eb',
    fontSize: 10,
    fontWeight: 600,
    lineHeight: '14px',
  },
  placeIconWrap: {
    position: 'relative',
    width: 20,
    height: 20,
    display: 'grid',
    placeItems: 'center',
    color: arkmeTheme.secondary,
    flex: 'none',
  },
  presenceDot: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 6,
    height: 6,
    borderRadius: 999,
    boxShadow: `0 0 0 1.5px ${arkmeTheme.sidebar}`,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    flex: 'none',
  },
  rowActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    flex: 'none',
    paddingRight: 4,
  },
  inlineEditRow: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: '5px 6px',
    borderRadius: 9,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.border}`,
    boxSizing: 'border-box',
  },
  inlineEditInput: {
    flex: 1,
    minWidth: 0,
    border: 0,
    outline: 'none',
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
  },
  confirmRow: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    padding: '6px 8px',
    borderRadius: 9,
    background: 'color-mix(in srgb, #e5484d 10%, transparent)',
    color: arkmeTheme.text,
    fontSize: 11.5,
    boxSizing: 'border-box',
  },
  confirmBtn: {
    border: 0,
    borderRadius: 6,
    padding: '3px 7px',
    font: 'inherit',
    fontSize: 11,
    fontWeight: 600,
    cursor: 'pointer',
  },
  stripWrap: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    maxWidth: '100%',
    minWidth: 0,
  },
  stripCapsule: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 7,
    maxWidth: '100%',
    height: 30,
    padding: '0 12px',
    border: `1px solid ${arkmeTheme.border}`,
    borderRadius: 999,
    background: arkmeTheme.elevated,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    boxShadow: '0 2px 8px rgba(23, 25, 28, .05)',
  },
  stripLabel: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  stripDrawer: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    right: 0,
    width: 320,
    maxHeight: 420,
    overflowY: 'auto',
    padding: 8,
    borderRadius: 12,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 14px 36px rgba(23, 25, 28, .16)',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    zIndex: 45,
  },
  stripDrawerHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '4px 6px 6px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  stripRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    borderRadius: 8,
    padding: '4px 4px',
  },
  stripRowMain: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '4px 6px',
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  },
  stripActionBtn: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    height: 24,
    padding: '0 7px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 6,
    background: arkmeTheme.input,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 11,
    cursor: 'pointer',
  },
  reportCard: {
    width: '100%',
    maxWidth: 460,
    borderRadius: 14,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    padding: '12px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    boxSizing: 'border-box',
    boxShadow: '0 2px 10px rgba(23, 25, 28, .04)',
  },
  reportCardExpanded: {
    maxWidth: 680,
  },
  reportFullBody: {
    margin: 0,
    maxHeight: 340,
    overflowY: 'auto',
    padding: '8px 10px',
    borderRadius: 10,
    background: arkmeTheme.base,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    fontSize: 13.5,
    lineHeight: '21px',
    color: arkmeTheme.text,
    wordBreak: 'break-word',
  },
  reportHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  reportBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: '16px',
  },
  reportTitle: {
    margin: 0,
    fontSize: 14,
    fontWeight: 650,
    lineHeight: '20px',
    color: arkmeTheme.text,
  },
  reportSummary: {
    margin: 0,
    fontSize: 12.5,
    lineHeight: '19px',
    color: arkmeTheme.secondary,
    display: '-webkit-box',
    WebkitLineClamp: 3,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    whiteSpace: 'pre-wrap',
  },
  reportFooter: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 4,
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
  },
  reportOpenBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    border: 0,
    background: 'transparent',
    color: '#3b82f6',
    font: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    padding: 0,
  },
  delegatedCard: {
    width: '100%',
    maxWidth: 520,
    borderRadius: 14,
    border: '1px solid color-mix(in srgb, #3b82f6 24%, transparent)',
    background: 'color-mix(in srgb, #3b82f6 7%, transparent)',
    padding: '11px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    boxSizing: 'border-box',
  },
  delegatedTag: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 11.5,
    fontWeight: 600,
    color: '#2563eb',
  },
  delegatedBrief: {
    fontSize: 13.5,
    fontWeight: 600,
    lineHeight: '20px',
    color: arkmeTheme.text,
  },
  delegatedInstruction: {
    fontSize: 12.5,
    lineHeight: '19px',
    color: arkmeTheme.secondary,
    whiteSpace: 'pre-wrap',
  },
}

function stripGroupColor(group: ArkoWorkroomStripItem['group'], status: ArkoWorkroomStripItem['status']): string {
  if (group === 'waiting_user') return '#f57c00'
  if (group === 'running') return '#5686fe'
  if (group === 'desktop_offline') return '#9aa0a6'
  if (status === 'failed') return '#e5484d'
  return '#20c66a'
}

export function ArkoWorkroomStrip({
  items,
  onSelectItem,
  onCancelCloudItem,
  onMarkAllRead,
}: {
  items: readonly ArkoWorkroomStripItem[]
  onSelectItem(item: ArkoWorkroomStripItem): void
  onCancelCloudItem?(item: ArkoWorkroomStripItem): void
  onMarkAllRead?(cloudSessionIds: number[]): void
}) {
  useArkmeLocale()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!drawerOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || wrapRef.current?.contains(event.target)) return
      setDrawerOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setDrawerOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [drawerOpen])

  if (items.length === 0) return null

  const waiting = items.filter(item => item.group === 'waiting_user')
  const running = items.filter(item => item.group === 'running')
  const offline = items.filter(item => item.group === 'desktop_offline')
  const unread = items.filter(item => item.group === 'unread')
  const top = items[0]!
  const leadingColor = stripGroupColor(top.group, top.status)

  const single = items.length === 1 ? top : undefined
  const summaryParts: string[] = []
  if (waiting.length > 0) summaryParts.push(tr('{v0} 个等你确认', { v0: String(waiting.length) }))
  if (running.length > 0) summaryParts.push(tr('{v0} 个进行中', { v0: String(running.length) }))
  if (offline.length > 0) summaryParts.push(tr('{v0} 个电脑离线', { v0: String(offline.length) }))
  if (unread.length > 0) summaryParts.push(tr('{v0} 个未读结果', { v0: String(unread.length) }))

  const capsuleText = single !== undefined
    ? `${single.title} · ${single.subtitle}`
    : summaryParts.join(' · ')

  const unreadCloudIds = unread
    .filter(item => item.source === 'cloud' && item.sessionId !== undefined)
    .map(item => item.sessionId!)

  const renderGroup = (label: string, groupItems: readonly ArkoWorkroomStripItem[]) => {
    if (groupItems.length === 0) return null
    return <div key={label}>
      <div style={styles.sectionLabel}><span>{label}</span></div>
      {groupItems.map(item => {
        const canCancel = item.source === 'cloud'
          && (item.status === 'running' || item.status === 'waiting_user')
          && item.sessionId !== undefined && item.assistantMessageId !== undefined && item.runUid !== undefined
          && onCancelCloudItem !== undefined
        return <div key={item.id} style={styles.stripRow} data-arkme-workroom-strip-item={item.id}>
          <button
            type="button"
            data-arkme-feedback="neutral"
            style={styles.stripRowMain}
            onClick={() => {
              setDrawerOpen(false)
              onSelectItem(item)
            }}
          >
            <span style={{ ...styles.statusDot, background: stripGroupColor(item.group, item.status) }} aria-hidden />
            {item.source === 'desktop' ? <Laptop size={13} aria-hidden /> : <Cloud size={13} aria-hidden />}
            <span style={styles.entryBody}>
              <span style={styles.entryTitle}>{item.title}</span>
              <span style={styles.entryMeta}>{item.subtitle}</span>
            </span>
          </button>
          {canCancel && <button
            type="button"
            data-arkme-workroom-cancel={item.sessionId}
            style={styles.stripActionBtn}
            onClick={event => {
              event.stopPropagation()
              onCancelCloudItem!(item)
            }}
          >
            <StopCircle size={12} aria-hidden />
            <span>{tr('停止')}</span>
          </button>}
        </div>
      })}
    </div>
  }

  return <div ref={wrapRef} style={styles.stripWrap} data-arkme-arko-live-strip="true">
    <button
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-workroom-strip-trigger="true"
      style={styles.stripCapsule}
      onClick={() => {
        if (single !== undefined) onSelectItem(single)
        else setDrawerOpen(value => !value)
      }}
    >
      <span style={{ ...styles.statusDot, background: leadingColor }} aria-hidden />
      {top.source === 'desktop' ? <Laptop size={13} aria-hidden /> : <Cloud size={13} aria-hidden />}
      <span style={styles.stripLabel}>{capsuleText}</span>
    </button>

    {drawerOpen && items.length > 1 && <div
      role="dialog"
      aria-label={tr('Arko 任务状态')}
      data-arkme-workroom-drawer="true"
      style={styles.stripDrawer}
    >
      <div style={styles.stripDrawerHeader}>
        <span style={styles.drawerTitle}>{tr('后台任务（{v0}）', { v0: String(items.length) })}</span>
        {unreadCloudIds.length > 0 && onMarkAllRead !== undefined && <button
          type="button"
          data-arkme-workroom-mark-all-read="true"
          style={styles.stripActionBtn}
          onClick={() => { onMarkAllRead(unreadCloudIds) }}
        >
          <span>{tr('全部已读')}</span>
        </button>}
      </div>
      {renderGroup(tr('等你确认'), waiting)}
      {renderGroup(tr('进行中'), running)}
      {renderGroup(tr('电脑离线'), offline)}
      {renderGroup(tr('最近完成'), unread)}
    </div>}
  </div>
}

export function ArkoUnifiedSwitcherDrawer({
  displayName,
  floating,
  pinned,
  activeHome,
  activeMain,
  activeThreadSessionId,
  activeDesktopSessionRef,
  entries,
  loading,
  hasMore,
  error,
  actionError,
  onTogglePin,
  onClose,
  onSelectHome,
  onSelectMain,
  onCreateCloudThread,
  onCreateLocalDsh,
  onSelectCloudThread,
  onSelectDesktopSession,
  onRenameCloudThread,
  onDeleteCloudThread,
  onLoadMore,
  onRefresh,
}: {
  displayName: string
  floating: boolean
  pinned: boolean
  activeHome: boolean
  activeMain: boolean
  activeThreadSessionId: number | undefined
  activeDesktopSessionRef?: string
  entries: readonly ArkoUnifiedSwitcherEntry[]
  loading: boolean
  hasMore: boolean
  error: string | undefined
  actionError: string | undefined
  onTogglePin?(): void
  onClose(): void
  onSelectHome(): void
  onSelectMain(): void
  onCreateCloudThread(): void
  onCreateLocalDsh(): void
  onSelectCloudThread(conv: ArkmeArkoConversation): void
  onSelectDesktopSession(desk: ArkmeArkoDesktopWorkroom): void
  onRenameCloudThread(sessionId: number, title: string): Promise<void>
  onDeleteCloudThread(sessionId: number): Promise<void>
  onLoadMore(): void
  onRefresh(): void
}) {
  useArkmeLocale()
  const [renamingId, setRenamingId] = useState<number | undefined>()
  const [renameDraft, setRenameDraft] = useState('')
  const [deletingId, setDeletingId] = useState<number | undefined>()
  const [hoveredId, setHoveredId] = useState<string | undefined>()

  return <aside
    data-arkme-owned="arko-unified-switcher"
    aria-label={tr('{v0} 对话列表', { v0: displayName })}
    style={{ ...styles.drawerPanel, ...(floating ? styles.drawerFloating : {}) }}
  >
    <div style={styles.drawerHeader}>
      <span style={styles.drawerTitle}>{tr('{v0} 对话', { v0: displayName })}</span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
        {onTogglePin && <button
          type="button"
          data-arkme-switcher-pin="true"
          title={pinned ? tr('取消固定侧栏') : tr('固定对话侧栏')}
          aria-label={pinned ? tr('取消固定侧栏') : tr('固定对话侧栏')}
          aria-pressed={pinned}
          style={{ ...styles.iconBtn, ...(pinned ? { color: '#3b82f6', background: arkmeTheme.active } : {}) }}
          onClick={onTogglePin}
        >
          <PushPin size={14} weight={pinned ? 'fill' : 'regular'} aria-hidden />
        </button>}
        <button
          type="button"
          data-arkme-switcher-close="true"
          title={tr('收起对话列表')}
          aria-label={tr('收起对话列表')}
          style={styles.iconBtn}
          onClick={onClose}
        >
          <X size={14} aria-hidden />
        </button>
      </div>
    </div>

    <div style={styles.drawerQuickActions}>
      <button
        type="button"
        data-arkme-switcher-home="true"
        style={{ ...styles.quickItem, ...(activeHome ? styles.quickItemActive : {}) }}
        onClick={() => { onSelectHome(); if (floating) onClose() }}
      >
        <Sparkle size={14} aria-hidden />
        <span style={styles.entryTitle}>{tr('{v0} 首页', { v0: displayName })}</span>
      </button>
      <button
        type="button"
        data-arkme-switcher-main="true"
        style={{ ...styles.quickItem, ...(activeMain ? styles.quickItemActive : {}) }}
        onClick={() => { onSelectMain(); if (floating) onClose() }}
      >
        <Cloud size={14} weight={activeMain ? 'fill' : 'regular'} aria-hidden />
        <span style={styles.entryTitle}>{tr('主对话（完整历史）')}</span>
      </button>
      <button
        type="button"
        data-arkme-switcher-new-cloud="true"
        style={styles.quickItem}
        onClick={() => { onCreateCloudThread(); if (floating) onClose() }}
      >
        <Plus size={14} aria-hidden />
        <span style={styles.entryTitle}>{tr('新开云端分支对话')}</span>
      </button>
      <button
        type="button"
        data-arkme-switcher-new-local="true"
        style={styles.quickItem}
        onClick={() => { onCreateLocalDsh(); if (floating) onClose() }}
      >
        <Laptop size={14} aria-hidden />
        <span style={styles.entryTitle}>{tr('新建本机 DSH 对话')}</span>
      </button>
    </div>

    <div style={styles.drawerScroll}>
      <div style={styles.sectionLabel}>
        <span>{tr('分支与电脑对话')}</span>
        <button type="button" style={{ ...styles.iconBtn, width: 'auto', height: 'auto', fontSize: 11 }} onClick={onRefresh}>
          {tr('刷新')}
        </button>
      </div>

      {actionError && <div style={{ padding: '4px 8px', fontSize: 11.5, color: '#e5484d' }}>{actionError}</div>}
      {error && <button type="button" style={{ ...styles.quickItem, color: arkmeTheme.tertiary, justifyContent: 'center' }} onClick={onRefresh}>
        {tr('刷新失败，点击重试')}
      </button>}

      {entries.length === 0 && !loading && !error && <div style={{ padding: '14px 8px', fontSize: 12, color: arkmeTheme.tertiary, textAlign: 'center' }}>
        {tr('还没有其他分支或电脑对话')}
      </div>}

      {entries.map(entry => {
        if (entry.kind === 'cloud') {
          const conv = entry.item
          const selected = activeThreadSessionId === conv.sessionId
          const isMainSpawned = conv.origin === 'main_spawned'
          const isRenaming = renamingId === conv.sessionId
          const isDeleting = deletingId === conv.sessionId
          const showRowActions = hoveredId === entry.id || selected

          if (isRenaming) {
            return <div key={entry.id} style={styles.inlineEditRow} data-arkme-thread-rename-form={conv.sessionId}>
              <input
                type="text"
                autoFocus
                aria-label={tr('输入新名称')}
                value={renameDraft}
                maxLength={80}
                style={styles.inlineEditInput}
                onChange={event => { setRenameDraft(event.target.value) }}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    const next = renameDraft.trim()
                    setRenamingId(undefined)
                    if (next) void onRenameCloudThread(conv.sessionId, next)
                  } else if (event.key === 'Escape') {
                    event.stopPropagation()
                    setRenamingId(undefined)
                  }
                }}
              />
              <button
                type="button"
                aria-label={tr('保存名称')}
                style={styles.iconBtn}
                onClick={() => {
                  const next = renameDraft.trim()
                  setRenamingId(undefined)
                  if (next) void onRenameCloudThread(conv.sessionId, next)
                }}
              >
                <Check size={13} aria-hidden />
              </button>
              <button type="button" aria-label={tr('取消重命名')} style={styles.iconBtn} onClick={() => { setRenamingId(undefined) }}>
                <X size={13} aria-hidden />
              </button>
            </div>
          }

          if (isDeleting) {
            return <div key={entry.id} style={styles.confirmRow} data-arkme-thread-delete-confirm={conv.sessionId}>
              <span>{tr('确认删除此分支？')}</span>
              <div style={{ display: 'inline-flex', gap: 4 }}>
                <button
                  type="button"
                  style={{ ...styles.confirmBtn, background: '#e5484d', color: '#fff' }}
                  onClick={() => {
                    setDeletingId(undefined)
                    void onDeleteCloudThread(conv.sessionId)
                  }}
                >
                  {tr('删除')}
                </button>
                <button
                  type="button"
                  style={{ ...styles.confirmBtn, background: arkmeTheme.elevated, color: arkmeTheme.text }}
                  onClick={() => { setDeletingId(undefined) }}
                >
                  {tr('取消')}
                </button>
              </div>
            </div>
          }

          const statusColor = conv.status === 'waiting_user' ? '#f57c00'
            : conv.status === 'running' ? '#5686fe'
            : conv.unreadInMain && conv.status === 'failed' ? '#e5484d'
            : conv.unreadInMain && conv.status === 'completed' ? '#20c66a'
            : undefined
          const metaText = conv.status === 'waiting_user' ? tr('等你确认')
            : conv.status === 'running' ? tr('进行中')
            : conv.unreadInMain && conv.status === 'failed' ? tr('未完成')
            : formatArkoHomeRelativeTime(conv.updatedAtMillis)

          return <div
            key={entry.id}
            style={{ ...styles.entryWrap, ...(selected ? styles.quickItemActive : {}) }}
            onMouseEnter={() => { setHoveredId(entry.id) }}
            onMouseLeave={() => { setHoveredId(current => current === entry.id ? undefined : current) }}
          >
            <button
              type="button"
              data-arkme-switcher-cloud-session={conv.sessionId}
              style={styles.entryButton}
              onClick={() => { onSelectCloudThread(conv); if (floating) onClose() }}
            >
              <span style={styles.placeIconWrap} aria-hidden>
                <Cloud size={15} />
              </span>
              <span style={styles.entryBody}>
                <span style={styles.entryTopLine}>
                  <span style={styles.entryTitle}>{conv.title || tr('新对话')}</span>
                  {isMainSpawned && <span style={styles.spawnPill}>{tr('主对话派发')}</span>}
                </span>
                <span style={styles.entryMeta}>
                  {statusColor && <span style={{ ...styles.statusDot, background: statusColor }} aria-hidden />}
                  <span>{metaText}</span>
                </span>
              </span>
            </button>
            {showRowActions && <div style={styles.rowActions}>
              <button
                type="button"
                aria-label={tr('重命名对话')}
                title={tr('重命名')}
                data-arkme-thread-rename={conv.sessionId}
                style={styles.iconBtn}
                onClick={event => {
                  event.stopPropagation()
                  setDeletingId(undefined)
                  setRenamingId(conv.sessionId)
                  setRenameDraft(conv.title)
                }}
              >
                <PencilSimple size={12} aria-hidden />
              </button>
              <button
                type="button"
                aria-label={tr('删除对话')}
                title={tr('删除')}
                data-arkme-thread-delete={conv.sessionId}
                style={styles.iconBtn}
                onClick={event => {
                  event.stopPropagation()
                  setRenamingId(undefined)
                  setDeletingId(conv.sessionId)
                }}
              >
                <Trash size={12} aria-hidden />
              </button>
            </div>}
          </div>
        }

        const desk = entry.item
        const selected = activeDesktopSessionRef !== undefined && activeDesktopSessionRef === desk.sessionRef
        const statusColor = desk.status === 'waiting_user' ? '#f57c00'
          : desk.status === 'running' ? '#5686fe'
          : desk.unread ? '#20c66a'
          : undefined
        const deskMeta = `${desk.desktopName}${desk.online ? '' : ` · ${tr('离线')}`}${desk.updatedAtMillis > 0 ? ` · ${formatArkoHomeRelativeTime(desk.updatedAtMillis)}` : ''}`

        return <div key={entry.id} style={{ ...styles.entryWrap, ...(selected ? styles.quickItemActive : {}) }}>
          <button
            type="button"
            data-arkme-switcher-desktop-session={desk.sessionRef}
            style={styles.entryButton}
            onClick={() => { onSelectDesktopSession(desk); if (floating) onClose() }}
          >
            <span style={styles.placeIconWrap} aria-hidden>
              <Laptop size={15} />
              <span style={{ ...styles.presenceDot, background: desk.online ? '#20c66a' : '#9aa0a6' }} />
            </span>
            <span style={styles.entryBody}>
              <span style={styles.entryTopLine}>
                <span style={styles.entryTitle}>{desk.title}</span>
              </span>
              <span style={styles.entryMeta}>
                {statusColor && <span style={{ ...styles.statusDot, background: statusColor }} aria-hidden />}
                <span>{deskMeta}</span>
              </span>
            </span>
          </button>
        </div>
      })}

      {hasMore && <button
        type="button"
        disabled={loading}
        style={{ ...styles.quickItem, justifyContent: 'center', color: arkmeTheme.secondary, marginTop: 4 }}
        onClick={onLoadMore}
      >
        {loading ? tr('加载中…') : tr('加载更多分支')}
      </button>}
    </div>
  </aside>
}

function stripWorkroomReportHeaderPrefix(raw: string | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  return trimmed.replace(/^【(?:电脑端\s*·\s*)?[^】\r\n]{1,80}】\s*/, '').trim()
}

function extractAssistantTextFromNodeData(node: DshRemoteTimelineNode): string {
  const data = (node.data ?? {}) as Record<string, unknown>
  const message = (typeof data.message === 'object' && data.message !== null ? data.message : {}) as Record<string, unknown>
  const rawBlocks = Array.isArray(data.blocks)
    ? data.blocks
    : Array.isArray(message.content)
      ? message.content
      : undefined
  if (rawBlocks !== undefined) {
    const parts: string[] = []
    for (const raw of rawBlocks) {
      if (!raw || typeof raw !== 'object') continue
      const block = raw as Record<string, unknown>
      const kind = String(block.kind ?? block.type ?? '').toLowerCase()
      // Explicitly exclude reasoning blocks so only final user-facing assistant Markdown is extracted.
      if (kind === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        parts.push(block.text.trim())
      }
    }
    if (parts.length > 0) return parts.join('\n\n').trim()
  }
  const legacyText = typeof data.text === 'string'
    ? data.text
    : typeof data.content === 'string'
      ? data.content
      : ''
  if (legacyText.trim() !== '') return legacyText.trim()
  return [node.presentation?.details, node.presentation?.summary]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .join('\n')
    .trim()
}

function normalizeEpochMillis(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return value >= 1_000_000_000 && value < 100_000_000_000 ? value * 1000 : value
}

export function extractAssistantMarkdownForReportFromDshNodes(
  nodes: readonly DshRemoteTimelineNode[] | undefined,
  completedAtMillis?: number,
): string {
  if (!Array.isArray(nodes) || nodes.length === 0) return ''
  const sorted = [...nodes].sort(
    (a, b) => a.anchor_seq - b.anchor_seq || a.ordinal - b.ordinal || a.time - b.time,
  )
  // Group consecutive assistant nodes into user-delimited turns so multi-turn sessions
  // bind to the turn corresponding to `completedAtMillis` rather than drifting onto later follow-up turns.
  const turns: Array<{ endAtMillis: number; markdown: string }> = []
  let currentParts: string[] = []
  let currentEndAt = 0
  const flushTurn = () => {
    if (currentParts.length > 0) {
      turns.push({ endAtMillis: currentEndAt, markdown: currentParts.join('\n\n').trim() })
      currentParts = []
      currentEndAt = 0
    }
  }
  for (const node of sorted) {
    const kind = String(node.kind ?? '').toLowerCase()
    if (kind === 'user' || kind === 'steering') {
      flushTurn()
      continue
    }
    if (kind !== 'assistant') continue
    const text = extractAssistantTextFromNodeData(node)
    if (text !== '') {
      currentParts.push(text)
      const rawTime = typeof node.time === 'number' ? normalizeEpochMillis(node.time) : 0
      if (rawTime > currentEndAt) currentEndAt = rawTime
    }
  }
  flushTurn()
  if (turns.length === 0) return ''
  const normalizedCompletedAt = typeof completedAtMillis === 'number'
    ? normalizeEpochMillis(completedAtMillis)
    : 0
  if (normalizedCompletedAt > 0 && turns.length > 1) {
    const ceiling = normalizedCompletedAt + 20_000
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const candidate = turns[i]!
      if (candidate.endAtMillis === 0 || candidate.endAtMillis <= ceiling) {
        return candidate.markdown
      }
    }
    return ''
  }
  return turns[turns.length - 1]!.markdown
}

let cachedDesktopSessionAccountScope = ''
const DESKTOP_SESSION_HISTORY_CACHE_TTL_MS = 60_000
const desktopSessionHistoryCache = new Map<string, { expiresAt: number; nodes: readonly DshRemoteTimelineNode[] }>()
const desktopSessionInFlightReads = new Map<string, Promise<readonly DshRemoteTimelineNode[]>>()

function readDesktopSessionNodesCoalesced(
  accountScope: string,
  runtimeRef: string,
  sessionRef: string,
  completedAtMillis = 0,
  isTerminalTurn = false,
): Promise<readonly DshRemoteTimelineNode[]> {
  if (cachedDesktopSessionAccountScope !== accountScope) {
    cachedDesktopSessionAccountScope = accountScope
    desktopSessionHistoryCache.clear()
    desktopSessionInFlightReads.clear()
  }
  const turnScope = completedAtMillis > 0 ? String(normalizeEpochMillis(completedAtMillis)) : 'live'
  const sessionKey = `${accountScope}:${runtimeRef}:${sessionRef}:${turnScope}`
  const now = Date.now()
  if (isTerminalTurn && completedAtMillis > 0) {
    const hit = desktopSessionHistoryCache.get(sessionKey)
    if (hit !== undefined && hit.expiresAt > now) {
      return Promise.resolve(hit.nodes)
    }
    if (hit !== undefined) {
      desktopSessionHistoryCache.delete(sessionKey)
    }
  }
  const existing = desktopSessionInFlightReads.get(sessionKey)
  if (existing !== undefined) return existing
  const promise = callArkme<DshAccountSessionHistory>('remote.session.read', {
    runtimeRef,
    sessionRef,
  }).then(history => {
    const nodes = Array.isArray(history?.nodes) ? history.nodes : []
    if (
      cachedDesktopSessionAccountScope === accountScope
      && isTerminalTurn
      && completedAtMillis > 0
      && history?.complete === true
      && nodes.length > 0
    ) {
      if (desktopSessionHistoryCache.size > 80) {
        const oldest = desktopSessionHistoryCache.keys().next().value
        if (oldest !== undefined) desktopSessionHistoryCache.delete(oldest)
      }
      desktopSessionHistoryCache.set(sessionKey, {
        expiresAt: Date.now() + DESKTOP_SESSION_HISTORY_CACHE_TTL_MS,
        nodes,
      })
    }
    return nodes
  }).finally(() => {
    desktopSessionInFlightReads.delete(sessionKey)
  })
  desktopSessionInFlightReads.set(sessionKey, promise)
  return promise
}

export function ArkoWorkroomReportCardView({
  card,
  accountScope = '',
  fullMessageText,
  inlineFullResult = true,
  renderMarkdown,
  onOpenTarget,
  onOpenDesktopTarget,
}: {
  card: ArkmeArkoWorkroomReportCard
  accountScope?: string | undefined
  fullMessageText?: string | undefined
  inlineFullResult?: boolean | undefined
  renderMarkdown?: ((markdown: string) => ReactNode) | undefined
  onOpenTarget?(sessionId: number, title: string): void
  onOpenDesktopTarget?(runtimeRef: string, sessionRef: string, title: string, desktopName?: string): void
}) {
  useArkmeLocale()
  const isSchedule = card.sourceKind === 'schedule'
  const isDesktop = card.executorKind === 'desktop_dsh' || Boolean(card.runtimeRef && card.sessionRef)
  const isDeleted = card.targetDeleted
  const canOpenDesktop = !isDeleted && isDesktop && Boolean(card.runtimeRef && card.sessionRef) && onOpenDesktopTarget !== undefined
  const canOpenCloud = !isDeleted && !isDesktop && card.targetSessionId !== undefined && onOpenTarget !== undefined
  const canOpen = canOpenDesktop || canOpenCloud

  const persistedFullBody = useMemo(
    () => stripWorkroomReportHeaderPrefix(fullMessageText),
    [fullMessageText],
  )
  // Authoritative per-message body comes from `messages.content`; only fall back to
  // `remote.session.read` when `messages.content` is empty or looks like a single-line
  // `<=260`-rune ellipsis-truncated summary preview (`compactDesktopWorkroomSummary` / legacy).
  const trimmedSummary = card.summary.trim()
  const looksLikeTruncatedSummaryOnly = persistedFullBody === ''
    || (
      !persistedFullBody.includes('\n')
      && persistedFullBody.length <= 265
      && (
        persistedFullBody.endsWith('...')
        || persistedFullBody.endsWith('…')
        || (
          persistedFullBody === trimmedSummary
          && (trimmedSummary.endsWith('...') || trimmedSummary.endsWith('…'))
        )
      )
    )
  const persistedHasFullMarkdown = !looksLikeTruncatedSummaryOnly

  const identityKey = isDesktop && card.runtimeRef && card.sessionRef
    ? `${accountScope}:${card.runtimeRef.trim()}:${card.sessionRef.trim()}:${String(card.completedAtMillis || 0)}`
    : ''
  const [hydratedDesktopMarkdown, setHydratedDesktopMarkdown] = useState<string>('')
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    setCollapsed(false)
    if (!inlineFullResult || isDeleted || !isDesktop || persistedHasFullMarkdown || !card.runtimeRef || !card.sessionRef) {
      setHydratedDesktopMarkdown('')
      return
    }
    let cancelled = false
    setHydratedDesktopMarkdown('')
    const isTerminalTurn = card.status !== 'running' && card.status !== 'waiting_user'
    void readDesktopSessionNodesCoalesced(
      accountScope,
      card.runtimeRef.trim(),
      card.sessionRef.trim(),
      card.completedAtMillis,
      isTerminalTurn,
    )
      .then(nodes => {
        if (cancelled) return
        const extracted = extractAssistantMarkdownForReportFromDshNodes(nodes, card.completedAtMillis)
        if (extracted !== '') setHydratedDesktopMarkdown(extracted)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [accountScope, card.completedAtMillis, card.runtimeRef, card.sessionRef, identityKey, inlineFullResult, isDeleted, isDesktop, persistedHasFullMarkdown])

  const effectiveFullMarkdown = useMemo(() => {
    if (persistedHasFullMarkdown) return persistedFullBody
    return (hydratedDesktopMarkdown || persistedFullBody).trim()
  }, [hydratedDesktopMarkdown, persistedFullBody, persistedHasFullMarkdown])

  const hasRichFullBody = inlineFullResult
    && effectiveFullMarkdown !== ''
    && (
      effectiveFullMarkdown.length > card.summary.trim().length + 8
      || effectiveFullMarkdown.includes('\n')
    )
  const isCollapsibleLongBody = hasRichFullBody
    && (effectiveFullMarkdown.split('\n').length > 10 || effectiveFullMarkdown.length > 420)

  let badgeLabel = tr('已完成')
  let badgeBg = 'color-mix(in srgb, #20c66a 12%, transparent)'
  let badgeColor = '#16a34a'
  if (isDeleted) {
    badgeLabel = tr('该任务已删除')
    badgeBg = arkmeTheme.input
    badgeColor = arkmeTheme.tertiary
  } else if (isSchedule) {
    badgeLabel = tr('定时汇报')
    badgeBg = 'color-mix(in srgb, #8b5cf6 12%, transparent)'
    badgeColor = '#7c3aed'
  } else if (card.status === 'failed' || card.status === 'canceled') {
    badgeLabel = tr('未完成')
    badgeBg = 'color-mix(in srgb, #e5484d 12%, transparent)'
    badgeColor = '#dc2626'
  } else if (card.status === 'waiting_user') {
    badgeLabel = tr('等你确认')
    badgeBg = 'color-mix(in srgb, #f57c00 14%, transparent)'
    badgeColor = '#ea580c'
  } else if (card.status === 'running') {
    badgeLabel = tr('进行中')
    badgeBg = 'color-mix(in srgb, #5686fe 14%, transparent)'
    badgeColor = '#2563eb'
  }

  const title = card.title || (isSchedule ? tr('定时任务汇报') : isDesktop ? tr('电脑端任务汇报') : tr('子任务汇报'))
  const timeText = card.completedAtMillis > 0 ? formatArkoHomeRelativeTime(card.completedAtMillis) : ''
  const desktopTag = card.desktopName ? `${tr('电脑端')} · ${card.desktopName}` : tr('电脑端')

  return <article
    style={{ ...styles.reportCard, ...(hasRichFullBody && !collapsed ? styles.reportCardExpanded : {}) }}
    data-arkme-workroom-report-card={isDesktop ? (card.workroomId ?? card.sessionRef ?? 'desktop') : (card.targetSessionId ?? 'none')}
    data-arkme-workroom-report-inline-full={hasRichFullBody && !collapsed ? 'true' : 'false'}
  >
    <div style={styles.reportHeader}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ ...styles.reportBadge, background: badgeBg, color: badgeColor }}>
          {isDesktop ? <Laptop size={12} aria-hidden /> : <GitBranch size={12} aria-hidden />}
          <span>{badgeLabel}</span>
        </span>
        {isDesktop && <span style={{ ...styles.reportBadge, background: 'color-mix(in srgb, #5686fe 12%, transparent)', color: '#2563eb' }}>
          <span>{desktopTag}</span>
        </span>}
      </div>
      {timeText !== '' && <span style={{ fontSize: 11, color: arkmeTheme.tertiary }}>{timeText}</span>}
    </div>
    <h4 style={styles.reportTitle}>{title}</h4>
    {hasRichFullBody && !collapsed ? (
      <div data-arkme-workroom-report-full-body="true" style={styles.reportFullBody}>
        {renderMarkdown
          ? renderMarkdown(effectiveFullMarkdown)
          : <div style={{ whiteSpace: 'pre-wrap' }}>{effectiveFullMarkdown}</div>}
      </div>
    ) : (
      (card.summary !== '' || effectiveFullMarkdown !== '') && (
        <p style={styles.reportSummary}>{card.summary || effectiveFullMarkdown}</p>
      )
    )}
    <div style={styles.reportFooter}>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 11, color: arkmeTheme.tertiary }}>
          {isSchedule ? tr('定时任务结果') : isDesktop ? tr('本机执行结果') : tr('后台子会话结果')}
        </span>
        {isCollapsibleLongBody && <button
          type="button"
          data-arkme-workroom-report-toggle-full="true"
          style={{ ...styles.reportOpenBtn, fontSize: 11.5, fontWeight: 500 }}
          onClick={() => { setCollapsed(value => !value) }}
        >
          <span>{collapsed ? tr('展开完整结果 ▾') : tr('收起 ▴')}</span>
        </button>}
      </div>
      {canOpen ? <button
        type="button"
        data-arkme-workroom-report-open={isDesktop ? (card.workroomId ?? card.sessionRef) : card.targetSessionId}
        style={styles.reportOpenBtn}
        onClick={() => {
          if (canOpenDesktop) {
            onOpenDesktopTarget!(card.runtimeRef!, card.sessionRef!, title, card.desktopName)
          } else {
            onOpenTarget!(card.targetSessionId!, title)
          }
        }}
      >
        <span>{isDesktop ? tr('在工作台打开 ↗') : tr('查看任务')}</span>
        {!isDesktop && <CaretRight size={12} weight="bold" aria-hidden />}
      </button> : <span style={{ fontSize: 11.5, color: arkmeTheme.tertiary }}>
        {isDeleted ? tr('已不可查看') : tr('仅摘要')}
      </span>}
    </div>
  </article>
}

export function ArkoDelegatedHandoffCardView({
  meta,
  onOpenOrigin,
}: {
  meta: ArkmeArkoDelegatedHandoffMeta
  onOpenOrigin?(origin: ArkmeArkoDelegationOrigin): void
}) {
  useArkmeLocale()
  const origin: ArkmeArkoDelegationOrigin = meta.origin ?? { surface: 'arko_main', label: tr('Arko 主对话') }
  const hasAnchor = (origin.messageId !== undefined && origin.messageId > 0) || (origin.runUid !== undefined && origin.runUid !== '')
  const headerContent = <>
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
      <GitBranch size={13} weight="bold" aria-hidden />
      <span style={{ color: arkmeTheme.secondary, fontWeight: 500 }}>{tr('来自')}</span>
      <span style={{
        color: '#2563eb',
        fontWeight: 600,
        textDecoration: onOpenOrigin ? 'underline' : 'none',
        textUnderlineOffset: '2px',
      }}>
        {origin.label}
        {onOpenOrigin ? ' ↗' : ''}
      </span>
    </span>
    {onOpenOrigin && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 11, fontWeight: 500, color: '#2563eb', flex: 'none' }}>
      <span>{hasAnchor ? tr('查看原消息') : tr('返回来源')}</span>
      <CaretRight size={11} weight="bold" aria-hidden />
    </span>}
  </>
  return <article style={styles.delegatedCard} data-arkme-delegated-handoff-card="true">
    {onOpenOrigin ? <button
      type="button"
      data-arkme-delegated-origin-link="true"
      onClick={() => { onOpenOrigin(origin) }}
      style={{
        ...styles.delegatedTag,
        width: '100%',
        justifyContent: 'space-between',
        border: 0,
        padding: 0,
        background: 'transparent',
        font: 'inherit',
        fontSize: 11.5,
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      {headerContent}
    </button> : <div style={styles.delegatedTag}>
      {headerContent}
    </div>}
    {meta.handoffBrief !== '' && <div style={styles.delegatedBrief}>{meta.handoffBrief}</div>}
    {meta.instruction !== '' && <div style={styles.delegatedInstruction}>{meta.instruction}</div>}
  </article>
}

export function ArkoSplitPaneHeader({
  title,
  onExpandFull,
  onClose,
}: {
  title: string
  onExpandFull(): void
  onClose(): void
}) {
  useArkmeLocale()
  return <div style={{
    flex: 'none',
    height: 44,
    padding: '0 12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
  }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
      <GitBranch size={14} style={{ color: '#3b82f6', flex: 'none' }} aria-hidden />
      <span style={styles.drawerTitle}>{title || tr('子会话任务')}</span>
    </div>
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' }}>
      <button
        type="button"
        data-arkme-split-expand="true"
        title={tr('全屏打开此分支')}
        aria-label={tr('全屏打开此分支')}
        style={styles.stripActionBtn}
        onClick={onExpandFull}
      >
        <ArrowSquareOut size={12} aria-hidden />
        <span>{tr('全屏')}</span>
      </button>
      <button
        type="button"
        data-arkme-split-close="true"
        title={tr('关闭右侧分屏')}
        aria-label={tr('关闭右侧分屏')}
        style={styles.iconBtn}
        onClick={onClose}
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  </div>
}
