import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArkoWorkroomStrip } from './ArkmeArkoWorkroomUI.js'
import { arkoWorkroomsStore, useUnifiedArkoWorkrooms, type ArkmeArkoDesktopWorkroom } from './arko-workrooms-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { useHarnessActivity } from './use-harness-activity.js'

export interface ArkmeHarnessHeaderBarProps {
  accountScope: string | undefined
  onReturnHome(): void
  onOpenFullArko(): void
  onOpenCloudThread?(sessionId: number, title?: string): void
  onOpenDshSession(sessionId: string): void
  onOpenDesktopWorkroom?(workroom: ArkmeArkoDesktopWorkroom): void
  onNewDshSession(): void
}

const styles: Record<string, CSSProperties> = {
  bar: {
    flex: 'none',
    height: 44,
    padding: '0 14px',
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    background: arkmeTheme.base,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    color: arkmeTheme.text,
    position: 'relative',
    zIndex: 4,
  },
  backButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 28,
    padding: '0 10px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    flex: 'none',
  },
  titleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    minWidth: 0,
    flex: 1,
  },
  placeBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 22,
    padding: '0 8px',
    borderRadius: 999,
    background: 'color-mix(in srgb, #5686fe 12%, transparent)',
    color: '#4a75e8',
    fontSize: 11,
    fontWeight: 600,
    flex: 'none',
  },
  title: {
    margin: 0,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 13,
    fontWeight: 600,
    color: arkmeTheme.text,
  },
  switcherWrap: {
    position: 'relative',
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  },
  switcherButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 28,
    padding: '0 10px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 8,
    background: arkmeTheme.input,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  menu: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    right: 0,
    width: 248,
    padding: 6,
    borderRadius: 12,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 12px 32px rgba(23, 25, 28, .14)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    zIndex: 30,
  },
  menuSection: {
    padding: '6px 8px 3px',
    fontSize: 11,
    color: arkmeTheme.tertiary,
    fontWeight: 500,
  },
  menuItem: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 8px',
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
  menuItemLabel: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    flex: 'none',
  },
}

export function ArkmeHarnessHeaderBar({
  accountScope,
  onReturnHome,
  onOpenFullArko,
  onOpenCloudThread,
  onOpenDshSession,
  onOpenDesktopWorkroom,
  onNewDshSession,
}: ArkmeHarnessHeaderBarProps) {
  useArkmeLocale()
  const activity = useHarnessActivity(accountScope)
  const unified = useUnifiedArkoWorkrooms(accountScope, activity)
  const [menuOpen, setMenuOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || wrapRef.current?.contains(event.target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const currentTitle = activity?.current?.title || activity?.recent?.title || tr('新会话')

  return <header
    data-arkme-owned="arko-harness-header"
    data-arkme-window-drag-region="conversation"
    style={styles.bar}
  >
    <button
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-return-arko-home="true"
      aria-label={tr('返回 Arko 首页')}
      title={tr('返回 Arko 首页 (Esc)')}
      style={styles.backButton}
      onClick={onReturnHome}
    >
      <ArrowLeft size={14} weight="bold" aria-hidden />
      <span>{tr('Arko 首页')}</span>
    </button>

    <div data-arkme-window-drag-region="conversation" data-arkme-window-drag-copy="" style={styles.titleGroup}>
      <span style={styles.placeBadge}>
        <Laptop size={12} weight="bold" aria-hidden />
        <span>{unified.snapshot.localDesktopName ? `${unified.snapshot.localDesktopName} · ${tr('本机')}` : tr('本机 Arko')}</span>
      </span>
      <h2 style={styles.title}>{currentTitle}</h2>
    </div>

    <ArkoWorkroomStrip
      items={unified.stripItems}
      onSelectItem={item => {
        if (item.source === 'cloud' && item.sessionId !== undefined) {
          onOpenCloudThread?.(item.sessionId, item.title)
        } else if (item.source === 'desktop') {
          if (onOpenDesktopWorkroom && item.sessionRef) {
            onOpenDesktopWorkroom({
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
          } else if (item.sessionRef) {
            onOpenDshSession(item.sessionRef)
          }
        }
      }}
      onCancelCloudItem={item => {
        if (item.sessionId !== undefined && item.assistantMessageId !== undefined && item.runUid !== undefined) {
          void arkoWorkroomsStore.cancelCloudRun(item.sessionId, item.assistantMessageId, item.runUid)
        }
      }}
      onMarkAllRead={ids => { void arkoWorkroomsStore.markRead(ids) }}
    />

    <div ref={wrapRef} style={styles.switcherWrap}>
      <button
        type="button"
        data-arkme-feedback="neutral"
        aria-label={tr('新建本机对话')}
        title={tr('新建本机对话')}
        style={styles.switcherButton}
        onClick={() => { setMenuOpen(false); onNewDshSession() }}
      >
        <Plus size={13} weight="bold" aria-hidden />
        <span>{tr('新会话')}</span>
      </button>
      <button
        type="button"
        data-arkme-feedback="neutral"
        aria-label={tr('切换 Arko 对话')}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        style={styles.switcherButton}
        onClick={() => { setMenuOpen(value => !value) }}
      >
        <span>{tr('切换对话')}</span>
        <CaretDown size={11} aria-hidden />
      </button>

      {menuOpen && <div role="menu" aria-label={tr('Arko 对话切换')} style={{ ...styles.menu, width: 272, maxHeight: 400, overflowY: 'auto' }}>
        <button type="button" role="menuitem" style={styles.menuItem} onClick={() => { setMenuOpen(false); onReturnHome() }}>
          <Sparkle size={14} aria-hidden />
          <span style={styles.menuItemLabel}>{tr('Arko 首页')}</span>
        </button>
        <button type="button" role="menuitem" style={styles.menuItem} onClick={() => { setMenuOpen(false); onOpenFullArko() }}>
          <Cloud size={14} aria-hidden />
          <span style={styles.menuItemLabel}>{tr('主对话（完整历史）')}</span>
        </button>
        <button type="button" role="menuitem" style={styles.menuItem} onClick={() => { setMenuOpen(false); onNewDshSession() }}>
          <Plus size={14} aria-hidden />
          <span style={styles.menuItemLabel}>{tr('新建本机 DSH 对话')}</span>
        </button>
        {unified.switcherEntries.length > 0 && <>
          <div style={styles.menuSection}>{tr('云端分支与电脑对话')}</div>
          {unified.switcherEntries.slice(0, 10).map(entry => {
            if (entry.kind === 'cloud') {
              const conv = entry.item
              const dot = conv.status === 'waiting_user' ? '#f57c00'
                : conv.status === 'running' ? '#5686fe'
                : conv.unreadInMain && conv.status === 'failed' ? '#e5484d'
                : conv.unreadInMain ? '#20c66a' : undefined
              return <button
                key={entry.id}
                type="button"
                role="menuitem"
                style={styles.menuItem}
                onClick={() => { setMenuOpen(false); onOpenCloudThread?.(conv.sessionId, conv.title) }}
              >
                <Cloud size={14} aria-hidden />
                <span style={styles.menuItemLabel}>{conv.title || tr('新对话')}</span>
                {conv.origin === 'main_spawned' && <span style={{ fontSize: 10, color: '#2563eb', background: 'color-mix(in srgb, #3b82f6 12%, transparent)', padding: '1px 5px', borderRadius: 999, flex: 'none' }}>{tr('主对话派发')}</span>}
                {dot && <span style={{ ...styles.statusDot, background: dot }} />}
              </button>
            }
            const desk = entry.item
            const dot = desk.status === 'waiting_user' ? '#f57c00'
              : desk.status === 'running' ? '#5686fe'
              : desk.unread ? '#20c66a' : undefined
            return <button
              key={entry.id}
              type="button"
              role="menuitem"
              style={styles.menuItem}
              onClick={() => {
                setMenuOpen(false)
                if (onOpenDesktopWorkroom) onOpenDesktopWorkroom(desk)
                else onOpenDshSession(desk.sessionRef)
              }}
            >
              <Laptop size={14} aria-hidden />
              <span style={styles.menuItemLabel}>{desk.title}</span>
              <span style={{ ...styles.statusDot, background: dot ?? (desk.online ? '#20c66a' : '#9aa0a6') }} title={desk.desktopName} />
            </button>
          })}
        </>}
      </div>}
    </div>
  </header>
}
