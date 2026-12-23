import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { MagnifyingGlass } from '@phosphor-icons/react/dist/icons/MagnifyingGlass'
import { PencilSimple } from '@phosphor-icons/react/dist/icons/PencilSimple'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { SidebarSimple } from '@phosphor-icons/react/dist/icons/SidebarSimple'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeArkoConversation } from '../types.js'
import { ArkmeOverlayScrollArea } from './ArkmeOverlayScrollArea.js'
import { formatArkoHomeRelativeTime } from './arko-home-visit.js'
import type { ArkoConversationNavMode } from './arko-nav-preferences.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { conversationMenuLayer } from './conversation-menu-layer.js'

const styles: Record<string, CSSProperties> = {
  tabsWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    height: 28,
    padding: 2,
    borderRadius: 9,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    boxSizing: 'border-box',
    flex: 'none',
  },
  tabBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 22,
    padding: '0 9px',
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition: 'background-color 120ms ease, color 120ms ease',
  },
  tabBtnActive: {
    background: arkmeTheme.elevated,
    color: arkmeTheme.text,
    fontWeight: 600,
    boxShadow: '0 1px 3px rgba(23, 25, 28, .08)',
  },
  dropdownWrap: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: '100%',
    minWidth: 0,
  },
  dropdownTrigger: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    maxWidth: '100%',
    minWidth: 0,
    height: 30,
    padding: '0 11px',
    border: '1px solid transparent',
    borderRadius: 9,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
    boxSizing: 'border-box',
    transition: 'background-color 120ms ease, border-color 120ms ease',
  },
  dropdownTriggerOpen: {
    background: arkmeTheme.input,
    borderColor: arkmeTheme.borderSoft,
  },
  dropdownTriggerTitle: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  popover: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'min(360px, calc(100vw - 48px))',
    maxHeight: 'min(520px, calc(100vh - 110px))',
    borderRadius: 14,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 16px 42px rgba(23, 25, 28, .16)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    zIndex: 60,
  },
  popoverTop: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '10px 10px 8px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    flex: 'none',
  },
  searchBox: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    padding: '0 9px',
    borderRadius: 8,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    boxSizing: 'border-box',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    border: 0,
    outline: 'none',
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
  },
  iconBtn: {
    width: 28,
    height: 28,
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    flex: 'none',
  },
  quickSection: {
    padding: '6px 8px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    flex: 'none',
  },
  listScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '6px 8px 10px',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  sectionHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '6px 8px 4px',
    fontSize: 11,
    fontWeight: 500,
    color: arkmeTheme.tertiary,
  },
  rowWrap: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    borderRadius: 9,
  },
  rowActive: {
    background: arkmeTheme.active,
  },
  rowBtn: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    padding: '7px 9px',
    border: 0,
    borderRadius: 9,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  rowTopLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 12.5,
    fontWeight: 500,
    lineHeight: '17px',
  },
  rowMeta: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 11,
    color: arkmeTheme.tertiary,
    lineHeight: '15px',
  },
  spawnBadge: {
    flex: 'none',
    padding: '1px 5px',
    borderRadius: 5,
    fontSize: 10,
    fontWeight: 600,
    background: 'color-mix(in srgb, #5686fe 12%, transparent)',
    color: '#4a75e8',
  },
  rowActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    paddingRight: 4,
    flex: 'none',
  },
  inlineEditRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: '4px 6px',
    borderRadius: 9,
    background: arkmeTheme.input,
  },
  inlineEditInput: {
    flex: 1,
    minWidth: 0,
    height: 26,
    padding: '0 8px',
    borderRadius: 6,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    outline: 'none',
  },
  confirmRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 9px',
    borderRadius: 9,
    background: 'color-mix(in srgb, #e5484d 10%, transparent)',
    fontSize: 12,
    color: arkmeTheme.text,
  },
  confirmBtn: {
    height: 24,
    padding: '0 8px',
    border: 0,
    borderRadius: 6,
    font: 'inherit',
    fontSize: 11.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  directoryShell: {
    width: '100%',
    height: '100%',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    color: arkmeTheme.text,
    background: arkmeTheme.base,
  },
  directoryHeader: {
    minHeight: 64,
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '0 14px',
    boxSizing: 'border-box',
  },
  directoryTitle: {
    fontSize: 15,
    lineHeight: '24px',
    fontWeight: 500,
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: 1,
    minWidth: 0,
  },
}

export function ArkoExecutionModeTabs({
  active,
  onSelectCloud,
  onSelectLocal,
}: {
  active: 'cloud' | 'local'
  localOnline?: boolean
  onSelectCloud(): void
  onSelectLocal(): void
}) {
  useArkmeLocale()
  return <div
    role="tablist"
    aria-label={tr('Arko 执行环境')}
    data-arkme-arko-mode-tabs="true"
    style={styles.tabsWrap}
  >
    <button
      type="button"
      role="tab"
      aria-selected={active === 'cloud'}
      data-arkme-feedback="neutral"
      data-arkme-arko-mode-tab="cloud"
      style={{ ...styles.tabBtn, ...(active === 'cloud' ? styles.tabBtnActive : {}) }}
      onClick={onSelectCloud}
    >
      <Cloud size={13} weight={active === 'cloud' ? 'fill' : 'regular'} aria-hidden />
      <span>{tr('云端')}</span>
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={active === 'local'}
      data-arkme-feedback="neutral"
      data-arkme-arko-mode-tab="local"
      style={{ ...styles.tabBtn, ...(active === 'local' ? styles.tabBtnActive : {}) }}
      onClick={onSelectLocal}
    >
      <Laptop size={13} weight={active === 'local' ? 'fill' : 'regular'} aria-hidden />
      <span>{tr('本机')}</span>
    </button>
  </div>
}

interface CloudConversationListProps {
  displayName: string
  activeHome: boolean
  activeMain: boolean
  activeThreadSessionId?: number | undefined
  cloudItems: readonly ArkmeArkoConversation[]
  loading: boolean
  hasMore: boolean
  error?: string | undefined
  actionError?: string | undefined
  searchQuery: string
  onSelectHome(): void
  onSelectMain(): void
  onCreateCloudThread(): void
  onOpenLocalWorkbench?: (() => void) | undefined
  onSelectCloudThread(conv: ArkmeArkoConversation): void
  onRenameCloudThread(sessionId: number, title: string): Promise<void>
  onDeleteCloudThread(sessionId: number): Promise<void>
  onLoadMore(): void
  onRefresh(): void
  onAfterSelect?(): void
  scrollListSelf?: boolean
}

function ArkoCloudConversationRows({
  displayName,
  activeHome,
  activeMain,
  activeThreadSessionId,
  cloudItems,
  loading,
  hasMore,
  error,
  actionError,
  searchQuery,
  onSelectHome,
  onSelectMain,
  onCreateCloudThread,
  onOpenLocalWorkbench,
  onSelectCloudThread,
  onRenameCloudThread,
  onDeleteCloudThread,
  onLoadMore,
  onRefresh,
  onAfterSelect,
  scrollListSelf = true,
}: CloudConversationListProps) {
  useArkmeLocale()
  const [hoveredId, setHoveredId] = useState<number>()
  const [renamingId, setRenamingId] = useState<number>()
  const [renameDraft, setRenameDraft] = useState('')
  const [deletingId, setDeletingId] = useState<number>()

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const filteredItems = useMemo(() => (
    normalizedQuery === ''
      ? cloudItems
      : cloudItems.filter(item => (item.title || tr('新对话')).toLowerCase().includes(normalizedQuery))
  ), [cloudItems, normalizedQuery])

  return <>
    <div style={styles.quickSection}>
      <div style={{ ...styles.rowWrap, ...(activeHome ? styles.rowActive : {}) }}>
        <button
          type="button"
          data-arkme-switcher-home="true"
          style={styles.rowBtn}
          onClick={() => { onSelectHome(); onAfterSelect?.() }}
        >
          <Sparkle size={14} aria-hidden />
          <span style={styles.rowTitle}>{tr('{v0} 首页', { v0: displayName })}</span>
        </button>
      </div>
      <div style={{ ...styles.rowWrap, ...(activeMain ? styles.rowActive : {}) }}>
        <button
          type="button"
          data-arkme-switcher-main="true"
          style={styles.rowBtn}
          onClick={() => { onSelectMain(); onAfterSelect?.() }}
        >
          <Cloud size={14} weight={activeMain ? 'fill' : 'regular'} aria-hidden />
          <span style={styles.rowTitle}>{tr('主对话（完整历史）')}</span>
        </button>
      </div>
      <div style={styles.rowWrap}>
        <button
          type="button"
          data-arkme-switcher-new-cloud="true"
          style={styles.rowBtn}
          onClick={() => { onCreateCloudThread(); onAfterSelect?.() }}
        >
          <Plus size={14} aria-hidden />
          <span style={styles.rowTitle}>{tr('新建云端分支对话')}</span>
        </button>
      </div>
      {onOpenLocalWorkbench !== undefined && <div style={styles.rowWrap}>
        <button
          type="button"
          data-arkme-switcher-local-workbench="true"
          style={styles.rowBtn}
          onClick={() => { onOpenLocalWorkbench(); onAfterSelect?.() }}
        >
          <Laptop size={14} aria-hidden />
          <span style={styles.rowTitle}>{tr('打开本机工作台')}</span>
        </button>
      </div>}
    </div>

    <div style={scrollListSelf ? styles.listScroll : { ...styles.listScroll, overflowY: 'visible', flex: 'none' }}>
      <div style={styles.sectionHeader}>
        <span>{tr('全部云端对话')}</span>
        <button
          type="button"
          style={{ ...styles.iconBtn, width: 'auto', height: 'auto', fontSize: 11, padding: '2px 4px' }}
          onClick={onRefresh}
        >
          {tr('刷新')}
        </button>
      </div>

      {actionError && <div style={{ padding: '4px 8px', fontSize: 11.5, color: '#e5484d' }}>{actionError}</div>}
      {error && <button
        type="button"
        style={{ ...styles.rowBtn, justifyContent: 'center', color: arkmeTheme.tertiary }}
        onClick={onRefresh}
      >
        {tr('加载失败，点击重试')}
      </button>}

      {filteredItems.length === 0 && !loading && !error && <div style={{ padding: '14px 8px', fontSize: 12, color: arkmeTheme.tertiary, textAlign: 'center' }}>
        {normalizedQuery ? tr('没有匹配的云端对话') : tr('还没有其他云端分支对话')}
      </div>}

      {filteredItems.map(conv => {
        const selected = activeThreadSessionId === conv.sessionId
        const isMainSpawned = conv.origin === 'main_spawned'
        const isRenaming = renamingId === conv.sessionId
        const isDeleting = deletingId === conv.sessionId
        const showRowActions = hoveredId === conv.sessionId || selected

        if (isRenaming) {
          return <div key={conv.sessionId} style={styles.inlineEditRow} data-arkme-thread-rename-form={conv.sessionId}>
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
          return <div key={conv.sessionId} style={styles.confirmRow} data-arkme-thread-delete-confirm={conv.sessionId}>
            <span>{tr('确认删除此对话？')}</span>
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
          key={conv.sessionId}
          style={{ ...styles.rowWrap, ...(selected ? styles.rowActive : {}) }}
          onMouseEnter={() => { setHoveredId(conv.sessionId) }}
          onMouseLeave={() => { setHoveredId(current => current === conv.sessionId ? undefined : current) }}
        >
          <button
            type="button"
            data-arkme-switcher-cloud-session={conv.sessionId}
            style={styles.rowBtn}
            onClick={() => { onSelectCloudThread(conv); onAfterSelect?.() }}
          >
            <Cloud size={14} style={{ flex: 'none', color: arkmeTheme.secondary }} aria-hidden />
            <span style={styles.rowBody}>
              <span style={styles.rowTopLine}>
                <span style={styles.rowTitle}>{conv.title || tr('新对话')}</span>
                {isMainSpawned && <span style={styles.spawnBadge}>{tr('主对话派发')}</span>}
              </span>
              <span style={styles.rowMeta}>
                {statusColor && <span style={{ ...styles.tabDot, background: statusColor }} aria-hidden />}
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
      })}

      {hasMore && <button
        type="button"
        disabled={loading}
        style={{ ...styles.rowBtn, justifyContent: 'center', color: arkmeTheme.secondary, marginTop: 4 }}
        onClick={onLoadMore}
      >
        {loading ? tr('加载中…') : tr('加载更多对话')}
      </button>}
    </div>
  </>
}

export function ArkoSessionDropdown({
  displayName, currentTitle, badgeText, navMode = 'dropdown', onRefresh, onSwitchToSidebar, children, openNativeMenu,
}: {
  displayName: string
  currentTitle: string
  badgeText?: string | undefined
  navMode?: ArkoConversationNavMode
  onRefresh(): void
  onSwitchToSidebar?(): void
  children?(query: string, close: () => void): ReactNode
  openNativeMenu?(anchor: HTMLButtonElement, close: (focus?: boolean) => void): () => void
}) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<CSSProperties>({})

  useEffect(() => {
    if (!open || !openNativeMenu || !triggerRef.current) return
    return openNativeMenu(triggerRef.current, focus => {
      setOpen(false)
      if (focus) triggerRef.current?.focus({ preventScroll: true })
    })
  }, [open, openNativeMenu])

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(360, window.innerWidth - 48)
      const top = rect.bottom + 6
      setPosition({ position: 'fixed', width, top,
        left: Math.max(24, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 24)),
        transform: 'none', maxHeight: Math.max(60, Math.min(520, window.innerHeight - top - 12)), zIndex: 10040 })
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); document.removeEventListener('scroll', place, true) }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || wrapRef.current?.contains(event.target) || popoverRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    const nativeDocuments = (openNativeMenu ? [] : [...document.querySelectorAll<HTMLIFrameElement>('[data-arkme-owned="deepseek-harness-surface"] iframe')])
      .flatMap(frame => { try { return frame.contentDocument ? [frame.contentDocument] : [] } catch { return [] } })
    const closeFromNative = () => { setOpen(false) }
    for (const native of nativeDocuments) {
      native.addEventListener('pointerdown', closeFromNative, true)
      native.addEventListener('keydown', onKeyDown)
    }
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      for (const native of nativeDocuments) {
        native.removeEventListener('pointerdown', closeFromNative, true)
        native.removeEventListener('keydown', onKeyDown)
      }
    }
  }, [open, openNativeMenu])

  return <div ref={wrapRef} style={styles.dropdownWrap}>
    <button
      ref={triggerRef}
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-arko-session-dropdown="true"
      aria-label={navMode === 'sidebar' ? tr('展开左侧对话列表') : tr('切换 Arko 对话')}
      aria-haspopup={navMode === 'sidebar' ? undefined : 'dialog'}
      aria-expanded={navMode === 'sidebar' ? undefined : open}
      style={{ ...styles.dropdownTrigger, ...(open ? styles.dropdownTriggerOpen : {}) }}
      onClick={() => {
        if (navMode === 'sidebar') {
          onSwitchToSidebar?.()
          return
        }
        setOpen(value => {
          const next = !value
          if (next) {
            setSearchQuery('')
            onRefresh()
          }
          return next
        })
      }}
    >
      {navMode === 'sidebar' && <SidebarSimple size={14} style={{ color: arkmeTheme.secondary, flex: 'none' }} aria-hidden />}
      <span style={styles.dropdownTriggerTitle}>{currentTitle}</span>
      {badgeText && <span style={styles.spawnBadge}>{badgeText}</span>}
      <CaretDown size={12} style={{ color: arkmeTheme.secondary, flex: 'none' }} aria-hidden />
    </button>

    {open && !openNativeMenu && navMode === 'dropdown' && createPortal(<div
      ref={popoverRef}
      role="dialog"
      aria-label={tr('{v0} 对话列表', { v0: displayName })}
      data-arkme-arko-session-popover="true"
      style={{ ...styles.popover, ...position }}
    >
      <div style={styles.popoverTop}>
        <div style={styles.searchBox}>
          <MagnifyingGlass size={13} style={{ color: arkmeTheme.tertiary, flex: 'none' }} aria-hidden />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            placeholder={tr('搜索对话…')}
            aria-label={tr('搜索对话')}
            style={styles.searchInput}
            onChange={event => { setSearchQuery(event.target.value) }}
          />
          {searchQuery !== '' && <button
            type="button"
            aria-label={tr('清空搜索')}
            style={{ ...styles.iconBtn, width: 20, height: 20 }}
            onClick={() => { setSearchQuery('') }}
          >
            <X size={11} aria-hidden />
          </button>}
        </div>
        {onSwitchToSidebar && <button
          type="button"
          data-arkme-feedback="neutral"
          data-arkme-arko-switch-to-sidebar="true"
          title={tr('切换到第二栏侧边栏方式')}
          aria-label={tr('切换到第二栏侧边栏方式')}
          style={styles.iconBtn}
          onClick={() => {
            setOpen(false)
            onSwitchToSidebar?.()
          }}
        >
          <SidebarSimple size={15} aria-hidden />
        </button>}
      </div>
      {children?.(searchQuery, () => { setOpen(false) })}
    </div>, conversationMenuLayer(document))}
  </div>
}

export function ArkoTopCenterSessionDropdown({
  displayName,
  currentTitle,
  badgeText,
  activeHome,
  activeMain,
  activeThreadSessionId,
  cloudItems,
  loading,
  hasMore,
  error,
  actionError,
  navMode,
  onSelectHome,
  onSelectMain,
  onCreateCloudThread,
  onOpenLocalWorkbench,
  onSelectCloudThread,
  onRenameCloudThread,
  onDeleteCloudThread,
  onLoadMore,
  onRefresh,
  onSwitchToSidebar,
}: Omit<CloudConversationListProps, 'searchQuery' | 'onAfterSelect'> & {
  currentTitle: string
  badgeText?: string
  navMode: ArkoConversationNavMode
  onSwitchToSidebar(): void
}) {
  return <ArkoSessionDropdown displayName={displayName} currentTitle={currentTitle} badgeText={badgeText} navMode={navMode} onRefresh={onRefresh} onSwitchToSidebar={onSwitchToSidebar}>
    {(searchQuery, close) => <ArkoCloudConversationRows
      displayName={displayName} activeHome={activeHome} activeMain={activeMain}
      activeThreadSessionId={activeThreadSessionId} cloudItems={cloudItems} loading={loading}
      hasMore={hasMore} error={error} actionError={actionError} searchQuery={searchQuery}
      onSelectHome={onSelectHome} onSelectMain={onSelectMain} onCreateCloudThread={onCreateCloudThread}
      onOpenLocalWorkbench={onOpenLocalWorkbench}
      onSelectCloudThread={onSelectCloudThread} onRenameCloudThread={onRenameCloudThread}
      onDeleteCloudThread={onDeleteCloudThread} onLoadMore={onLoadMore} onRefresh={onRefresh} onAfterSelect={close}
    />}
  </ArkoSessionDropdown>
}

export function ArkoConversationDirectory({
  displayName,
  activeHome,
  activeMain,
  activeThreadSessionId,
  cloudItems,
  loading,
  hasMore,
  error,
  actionError,
  onBack,
  onSwitchToDropdown,
  onSelectHome,
  onSelectMain,
  onCreateCloudThread,
  onOpenLocalWorkbench,
  onSelectCloudThread,
  onRenameCloudThread,
  onDeleteCloudThread,
  onLoadMore,
  onRefresh,
  children,
  createDisabled,
  createLabel = tr('新建云端分支对话'),
}: Omit<CloudConversationListProps, 'searchQuery' | 'onAfterSelect'> & {
  children?: ((query: string) => ReactNode) | undefined
  createLabel?: string
  createDisabled?: boolean
  onBack(): void
  onSwitchToDropdown(): void
}) {
  useArkmeLocale()
  const [searchQuery, setSearchQuery] = useState('')

  return <section
    aria-label={tr('{v0} 对话列表', { v0: displayName })}
    data-arkme-owned="arko-conversation-directory"
    style={styles.directoryShell}
  >
    <header data-arkme-window-drag-region="conversation" style={styles.directoryHeader}>
      <button
        type="button"
        data-arkme-feedback="neutral"
        aria-label={tr('返回 Arkme 会话列表')}
        title={tr('返回会话列表')}
        style={{ ...styles.iconBtn, width: 30, height: 30 }}
        onClick={onBack}
      >
        <ArrowLeft size={19} aria-hidden />
      </button>
      <h2 style={styles.directoryTitle}>{tr('{v0} 对话', { v0: displayName })}</h2>
      <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-arko-switch-to-dropdown="true"
        aria-label={tr('切换为顶部下拉方式')}
        title={tr('切换为顶部下拉方式')}
        style={{ ...styles.iconBtn, width: 30, height: 30 }}
        onClick={onSwitchToDropdown}
      >
        <CaretDown size={15} aria-hidden />
      </button>
      <button
        type="button"
        data-arkme-feedback="neutral"
        disabled={createDisabled}
        aria-label={createLabel}
        title={createLabel}
        style={{ ...styles.iconBtn, width: 30, height: 30 }}
        onClick={onCreateCloudThread}
      >
        <Plus size={18} aria-hidden />
      </button>
    </header>
    <div style={{ padding: '0 10px 8px', flex: 'none' }}>
      <div style={styles.searchBox}>
        <MagnifyingGlass size={13} style={{ color: arkmeTheme.tertiary, flex: 'none' }} aria-hidden />
        <input
          type="text"
          value={searchQuery}
          placeholder={tr('搜索对话…')}
          aria-label={tr('搜索对话')}
          style={styles.searchInput}
          onChange={event => { setSearchQuery(event.target.value) }}
        />
        {searchQuery !== '' && <button
          type="button"
          aria-label={tr('清空搜索')}
          style={{ ...styles.iconBtn, width: 20, height: 20 }}
          onClick={() => { setSearchQuery('') }}
        >
          <X size={11} aria-hidden />
        </button>}
      </div>
    </div>
    <ArkmeOverlayScrollArea style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {children ? children(searchQuery) : <ArkoCloudConversationRows
        displayName={displayName}
        activeHome={activeHome}
        activeMain={activeMain}
        activeThreadSessionId={activeThreadSessionId}
        cloudItems={cloudItems}
        loading={loading}
        hasMore={hasMore}
        error={error}
        actionError={actionError}
        searchQuery={searchQuery}
        onSelectHome={onSelectHome}
        onSelectMain={onSelectMain}
        onCreateCloudThread={onCreateCloudThread}
        onOpenLocalWorkbench={onOpenLocalWorkbench}
        onSelectCloudThread={onSelectCloudThread}
        onRenameCloudThread={onRenameCloudThread}
        onDeleteCloudThread={onDeleteCloudThread}
        onLoadMore={onLoadMore}
        onRefresh={onRefresh}
        scrollListSelf={false}
      />}
    </ArkmeOverlayScrollArea>
  </section>
}
