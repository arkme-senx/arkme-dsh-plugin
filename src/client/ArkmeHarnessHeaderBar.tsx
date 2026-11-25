import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { useHarnessActivity } from './use-harness-activity.js'

export interface ArkmeHarnessHeaderBarProps {
  accountScope: string | undefined
  onReturnHome(): void
  onOpenFullArko(): void
  onOpenDshSession(sessionId: string): void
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
  onOpenDshSession,
  onNewDshSession,
}: ArkmeHarnessHeaderBarProps) {
  useArkmeLocale()
  const activity = useHarnessActivity(accountScope)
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
  const quickSessions: Array<{ id: string; title: string; kind: 'pending' | 'running' | 'unread' | 'recent' }> = [
    ...(activity?.pending ?? []).map(item => ({ ...item, kind: 'pending' as const })),
    ...(activity?.running ?? []).map(item => ({ ...item, kind: 'running' as const })),
    ...(activity?.unread ?? []).map(item => ({ ...item, kind: 'unread' as const })),
  ]
  const seen = new Set(quickSessions.map(item => item.id))
  if (activity?.recent && !seen.has(activity.recent.id)) {
    quickSessions.push({ ...activity.recent, kind: 'recent' as const })
  }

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
        <span>{tr('本机 Arko')}</span>
      </span>
      <h2 style={styles.title}>{currentTitle}</h2>
    </div>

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

      {menuOpen && <div role="menu" aria-label={tr('Arko 对话切换')} style={styles.menu}>
        <button type="button" role="menuitem" style={styles.menuItem} onClick={() => { setMenuOpen(false); onReturnHome() }}>
          <Sparkle size={14} aria-hidden />
          <span style={styles.menuItemLabel}>{tr('Arko 首页')}</span>
        </button>
        <button type="button" role="menuitem" style={styles.menuItem} onClick={() => { setMenuOpen(false); onOpenFullArko() }}>
          <Sparkle size={14} weight="fill" aria-hidden />
          <span style={styles.menuItemLabel}>{tr('主对话（完整历史）')}</span>
        </button>
        <button type="button" role="menuitem" style={styles.menuItem} onClick={() => { setMenuOpen(false); onNewDshSession() }}>
          <Plus size={14} aria-hidden />
          <span style={styles.menuItemLabel}>{tr('新建本机 DSH 对话')}</span>
        </button>
        {quickSessions.length > 0 && <>
          <div style={styles.menuSection}>{tr('本机活跃对话')}</div>
          {quickSessions.slice(0, 6).map(item => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              style={styles.menuItem}
              onClick={() => { setMenuOpen(false); onOpenDshSession(item.id) }}
            >
              <Laptop size={14} aria-hidden />
              <span style={styles.menuItemLabel}>{item.title}</span>
              {item.kind === 'pending' && <span style={{ ...styles.statusDot, background: '#f57c00' }} title={tr('等你确认')} />}
              {item.kind === 'running' && <span style={{ ...styles.statusDot, background: '#5686fe' }} title={tr('进行中')} />}
              {item.kind === 'unread' && <span style={{ ...styles.statusDot, background: '#20c66a' }} title={tr('有新结果')} />}
            </button>
          ))}
        </>}
      </div>}
    </div>
  </header>
}
