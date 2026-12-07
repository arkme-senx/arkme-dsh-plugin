import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { ClockCounterClockwise } from '@phosphor-icons/react/dist/icons/ClockCounterClockwise'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { GitBranch } from '@phosphor-icons/react/dist/icons/GitBranch'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { List } from '@phosphor-icons/react/dist/icons/List'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { ArkmeArkoConversation } from '../types.js'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import { ArkmeShellSlotOutlet } from './arkme-shell-slots.js'
import { useDesktopDshEngine } from './desktop-engine-store.js'
import {
  arkoDestinationKey,
  arkoHomeGreeting,
  arkoHomeSuggestions,
  formatArkoHomeRelativeTime,
  isRemoteArkoDestination,
  type ArkoHomeDestination,
  type ArkoHomeSuggestion,
} from './arko-home-visit.js'
import type { ArkoDesktopTarget } from './arko-workrooms-store.js'
import { arkmeTheme } from './arkme-theme.js'
import type { HarnessActivity } from './harness-activity.js'
import { tr, useArkmeLocale } from './locale.js'
import { directRecordingStore } from './recordings/direct-recording-store.js'

const styles: Record<string, CSSProperties> = {
  switcherWrap: {
    position: 'relative',
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
  },
  switcherTrigger: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    padding: '0 10px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 9,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  menu: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    left: 0,
    width: 256,
    padding: 6,
    borderRadius: 12,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 14px 36px rgba(23, 25, 28, .14)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    zIndex: 40,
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
  menuItemActive: {
    background: arkmeTheme.active,
    fontWeight: 600,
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
  stripMenu: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    right: 0,
    width: 280,
    padding: 8,
    borderRadius: 12,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 14px 36px rgba(23, 25, 28, .15)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    zIndex: 40,
  },
  destWrap: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    flex: 'none',
  },
  destButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 28,
    padding: '0 10px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.border,
    borderRadius: 999,
    background: arkmeTheme.elevated,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
  destButtonLocal: {
    borderColor: 'color-mix(in srgb, #5686fe 36%, transparent)',
    background: 'color-mix(in srgb, #5686fe 10%, transparent)',
    color: '#4a75e8',
  },
  destMenu: {
    position: 'absolute',
    bottom: 'calc(100% + 6px)',
    left: 0,
    width: 248,
    padding: 6,
    borderRadius: 12,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 12px 32px rgba(23, 25, 28, .15)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    zIndex: 45,
  },
  destOption: {
    width: '100%',
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    padding: '8px 9px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  destOptionCopy: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  destOptionTitle: {
    fontSize: 12.5,
    fontWeight: 600,
    lineHeight: '17px',
  },
  destOptionDesc: {
    fontSize: 11,
    color: arkmeTheme.tertiary,
    lineHeight: '15px',
  },
  hero: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    gap: 10,
    marginBottom: 22,
  },
  heroHeadingRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 10,
  },
  heroTitle: {
    margin: 0,
    fontSize: 26,
    lineHeight: '34px',
    fontWeight: 650,
    letterSpacing: '-0.02em',
    color: arkmeTheme.text,
  },
  telemetry: {
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    padding: '4px 12px',
    borderRadius: 999,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    color: arkmeTheme.secondary,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: 11.5,
    lineHeight: '16px',
  },
  deck: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
    marginTop: 18,
  },
  suggestionRow: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  suggestionPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 32,
    padding: '0 13px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 999,
    background: arkmeTheme.input,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12.5,
    cursor: 'pointer',
  },
  cardGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: 10,
    width: '100%',
  },
  card: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '11px 14px',
    borderRadius: 14,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
    minWidth: 0,
  },
  cardIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'grid',
    placeItems: 'center',
    color: arkmeTheme.secondary,
    flex: 'none',
  },
  cardBody: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: 600,
    lineHeight: '18px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  cardMeta: {
    fontSize: 11.5,
    color: arkmeTheme.tertiary,
    lineHeight: '16px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
}

function collectHarnessSessions(activity: HarnessActivity | undefined) {
  const list: Array<{ id: string; title: string; kind: 'pending' | 'running' | 'unread' | 'recent' }> = [
    ...(activity?.pending ?? []).map(item => ({ ...item, kind: 'pending' as const })),
    ...(activity?.running ?? []).map(item => ({ ...item, kind: 'running' as const })),
    ...(activity?.unread ?? []).map(item => ({ ...item, kind: 'unread' as const })),
  ]
  const seen = new Set(list.map(item => item.id))
  if (activity?.recent && !seen.has(activity.recent.id)) {
    list.push({ ...activity.recent, kind: 'recent' as const })
  }
  return list
}

export function ArkoTopSwitcherMenu({
  displayName,
  currentStage,
  activity,
  onSelectHome,
  onSelectFullMain,
  onNewLocalDsh,
  onOpenDshSession,
}: {
  displayName: string
  currentStage: 'home' | 'visit' | 'full'
  activity: HarnessActivity | undefined
  onSelectHome(): void
  onSelectFullMain(): void
  onNewLocalDsh(): void
  onOpenDshSession(sessionId: string): void
}) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || wrapRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const localSessions = collectHarnessSessions(activity)

  return <div ref={wrapRef} style={styles.switcherWrap}>
    <button
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-arko-switcher="true"
      aria-label={tr('切换 Arko 对话')}
      aria-haspopup="menu"
      aria-expanded={open}
      style={styles.switcherTrigger}
      onClick={() => { setOpen(value => !value) }}
    >
      <List size={14} aria-hidden />
      <span>{displayName}</span>
      <CaretDown size={11} aria-hidden />
    </button>
    {open && <div role="menu" aria-label={tr('Arko 对话列表')} style={styles.menu}>
      <button
        type="button"
        role="menuitem"
        style={{ ...styles.menuItem, ...(currentStage === 'home' ? styles.menuItemActive : {}) }}
        onClick={() => { setOpen(false); onSelectHome() }}
      >
        <Sparkle size={14} aria-hidden />
        <span style={styles.menuItemLabel}>{tr('{v0} 首页', { v0: displayName })}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        style={{ ...styles.menuItem, ...(currentStage === 'full' || currentStage === 'visit' ? styles.menuItemActive : {}) }}
        onClick={() => { setOpen(false); onSelectFullMain() }}
      >
        <Cloud size={14} aria-hidden />
        <span style={styles.menuItemLabel}>{tr('主对话（完整历史）')}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        style={styles.menuItem}
        onClick={() => { setOpen(false); onNewLocalDsh() }}
      >
        <Plus size={14} aria-hidden />
        <span style={styles.menuItemLabel}>{tr('新建本机 DSH 对话')}</span>
      </button>
      {localSessions.length > 0 && <>
        <div style={styles.menuSection}>{tr('本机电脑对话')}</div>
        {localSessions.slice(0, 6).map(item => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            style={styles.menuItem}
            onClick={() => { setOpen(false); onOpenDshSession(item.id) }}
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
}

export function ArkoLiveTaskStrip({
  activity,
  onOpenDshSession,
}: {
  activity: HarnessActivity | undefined
  onOpenDshSession(sessionId: string): void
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

  const pending = activity?.pending ?? []
  const running = activity?.running ?? []
  const unread = activity?.unread ?? []
  const total = pending.length + running.length + unread.length
  if (total === 0) return null

  const leadingColor = pending.length > 0 ? '#f57c00' : running.length > 0 ? '#5686fe' : '#20c66a'
  const single = total === 1
    ? (pending[0] ? { ...pending[0], statusLabel: tr('等你确认') }
      : running[0] ? { ...running[0], statusLabel: tr('本机进行中') }
      : unread[0] ? { ...unread[0], statusLabel: tr('已完成') }
      : undefined)
    : undefined

  const aggregateParts: string[] = []
  if (pending.length > 0) aggregateParts.push(tr('{v0} 个等你确认', { v0: String(pending.length) }))
  if (running.length > 0) aggregateParts.push(tr('{v0} 个进行中', { v0: String(running.length) }))
  if (unread.length > 0) aggregateParts.push(tr('{v0} 个有新结果', { v0: String(unread.length) }))
  const label = single !== undefined
    ? `${single.title} · ${single.statusLabel}`
    : aggregateParts.join(' · ')

  return <div ref={wrapRef} style={styles.stripWrap} data-arkme-arko-live-strip="true">
    <button
      type="button"
      data-arkme-feedback="neutral"
      style={styles.stripCapsule}
      onClick={() => {
        if (single !== undefined) onOpenDshSession(single.id)
        else setDrawerOpen(value => !value)
      }}
    >
      <span style={{ ...styles.statusDot, background: leadingColor }} aria-hidden />
      <Laptop size={13} aria-hidden />
      <span style={styles.stripLabel}>{label}</span>
    </button>
    {drawerOpen && total > 1 && <div role="menu" aria-label={tr('本机任务状态')} style={styles.stripMenu}>
      {pending.length > 0 && <>
        <div style={styles.menuSection}>{tr('等你确认')}</div>
        {pending.map(item => (
          <button key={`p:${item.id}`} type="button" role="menuitem" style={styles.menuItem} onClick={() => { setDrawerOpen(false); onOpenDshSession(item.id) }}>
            <span style={{ ...styles.statusDot, background: '#f57c00' }} aria-hidden />
            <Laptop size={13} aria-hidden />
            <span style={styles.menuItemLabel}>{item.title}</span>
          </button>
        ))}
      </>}
      {running.length > 0 && <>
        <div style={styles.menuSection}>{tr('进行中')}</div>
        {running.map(item => (
          <button key={`r:${item.id}`} type="button" role="menuitem" style={styles.menuItem} onClick={() => { setDrawerOpen(false); onOpenDshSession(item.id) }}>
            <span style={{ ...styles.statusDot, background: '#5686fe' }} aria-hidden />
            <Laptop size={13} aria-hidden />
            <span style={styles.menuItemLabel}>{item.title}</span>
          </button>
        ))}
      </>}
      {unread.length > 0 && <>
        <div style={styles.menuSection}>{tr('最近完成')}</div>
        {unread.map(item => (
          <button key={`u:${item.id}`} type="button" role="menuitem" style={styles.menuItem} onClick={() => { setDrawerOpen(false); onOpenDshSession(item.id) }}>
            <span style={{ ...styles.statusDot, background: '#20c66a' }} aria-hidden />
            <Laptop size={13} aria-hidden />
            <span style={styles.menuItemLabel}>{item.title}</span>
          </button>
        ))}
      </>}
    </div>}
  </div>
}

export function ArkoDestinationPicker({
  destination,
  localReady,
  localDesktopName,
  primaryCloudLabel,
  primaryCloudDesc,
  disabled,
  remoteDesktopTargets,
  onChange,
  onOpenRemoteDesktop,
  onOpenDshEngine,
  onOpenMenu,
}: {
  destination: ArkoHomeDestination
  localReady: boolean
  localDesktopName?: string
  primaryCloudLabel?: string
  primaryCloudDesc?: string
  disabled?: boolean
  remoteDesktopTargets?: readonly ArkoDesktopTarget[]
  onChange(next: ArkoHomeDestination): void
  onOpenRemoteDesktop?(target: ArkoDesktopTarget): void
  onOpenDshEngine?(): void
  onOpenMenu?(): void
}) {
  useArkmeLocale()
  const engine = useDesktopDshEngine()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || wrapRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const isWebMode = engine.runtimeMode === 'web'
  const isLocal = destination === 'local'
  const isThread = destination === 'cloud-thread'
  const isRemote = isRemoteArkoDestination(destination)
  const resolvedLocalName = localDesktopName?.trim()
    || (remoteDesktopTargets ?? []).find(target => target.local)?.desktopName?.trim()
    || tr('本机电脑')
  const peerDesktops = (remoteDesktopTargets ?? [])
    .filter(target => !target.local && target.online)
    .sort((left, right) => left.desktopName.localeCompare(right.desktopName))
  const effectiveLocalReady = !isWebMode && (engine.upright ? engine.status === 'ready' : localReady)
  const onlineDesktopCount = (effectiveLocalReady ? 1 : 0) + peerDesktops.length
  const localInstallPercent = Math.max(0, Math.min(100, Math.round(engine.installPercent ?? 0)))
  const localStatusText = isWebMode
    ? tr('需桌面端')
    : engine.upright
      ? engine.status === 'ready' ? tr('就绪')
        : engine.status === 'not-installed' ? tr('未安装 · 点击开启')
        : engine.status === 'downloading' ? tr('下载中 {v0}%', { v0: String(localInstallPercent) })
        : engine.status === 'installing' ? tr('安装中')
        : engine.status === 'failed' ? (engine.failureStage === 'install' ? tr('下载失败') : tr('引擎异常'))
        : engine.status === 'starting' ? tr('启动中')
        : tr('按需待机')
      : (localReady ? tr('就绪') : tr('准备中'))
  const localDotColor = isWebMode
    ? '#9aa0a6'
    : engine.upright
      ? engine.status === 'ready' ? '#20c66a'
        : engine.status === 'failed' ? '#f57c00'
        : engine.status === 'downloading' || engine.status === 'installing' || engine.status === 'starting' ? '#5686fe'
        : '#9aa0a6'
      : (localReady ? '#20c66a' : '#9aa0a6')

  const triggerLabel = isLocal
    ? (resolvedLocalName === tr('本机电脑') ? tr('本机电脑') : `${resolvedLocalName} · ${tr('本机')}`)
    : isRemote
    ? destination.desktopName
    : isThread
    ? tr('新开分支')
    : (primaryCloudLabel || tr('主对话'))

  return <div ref={wrapRef} style={styles.destWrap}>
    <button
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-arko-destination={arkoDestinationKey(destination)}
      aria-label={tr('选择对话执行地')}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      style={{ ...styles.destButton, ...(isLocal || isRemote || isThread ? styles.destButtonLocal : {}), ...(disabled ? { opacity: 0.55 } : {}) }}
      onClick={event => {
        event.stopPropagation()
        setOpen(value => {
          const next = !value
          if (next) onOpenMenu?.()
          return next
        })
      }}
    >
      {isLocal || isRemote ? <Laptop size={13} weight="bold" aria-hidden />
        : isThread ? <GitBranch size={13} weight="bold" aria-hidden />
        : <Cloud size={13} aria-hidden />}
      <span style={{ maxWidth: 168, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{triggerLabel}</span>
      {isLocal && <span style={{ ...styles.statusDot, background: localDotColor }} aria-hidden />}
      {isRemote && <span style={{ ...styles.statusDot, background: '#20c66a' }} aria-hidden />}
      {!isLocal && !isRemote && onlineDesktopCount > 0 && <span
        data-arkme-arko-online-devices={onlineDesktopCount}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          fontSize: 11,
          color: '#189c52',
          fontWeight: 500,
          marginLeft: 1,
        }}
      >
        <span style={{ ...styles.statusDot, background: '#20c66a' }} aria-hidden />
        <span>{tr('{v0}台电脑', { v0: String(onlineDesktopCount) })}</span>
      </span>}
      <CaretDown size={10} aria-hidden />
    </button>
    {open && <div role="menu" aria-label={tr('在哪里进行')} style={{ ...styles.destMenu, width: 292 }}>
      <div style={styles.menuSection}>{tr('云端 Arko')}</div>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={destination === 'cloud'}
        style={{ ...styles.destOption, ...(destination === 'cloud' ? styles.menuItemActive : {}) }}
        onClick={event => {
          event.stopPropagation()
          setOpen(false)
          onChange('cloud')
        }}
      >
        <Cloud size={15} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
        <span style={styles.destOptionCopy}>
          <span style={styles.destOptionTitle}>{primaryCloudLabel ? `${primaryCloudLabel}（云端）` : tr('主对话（云端）')}</span>
          <span style={styles.destOptionDesc}>{primaryCloudDesc || tr('唯一连续对话流，跨手机与桌面同步个人记忆')}</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={isThread}
        data-arkme-arko-dest-option="cloud-thread"
        style={{ ...styles.destOption, ...(isThread ? styles.menuItemActive : {}) }}
        onClick={event => {
          event.stopPropagation()
          setOpen(false)
          onChange('cloud-thread')
        }}
      >
        <GitBranch size={15} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
        <span style={styles.destOptionCopy}>
          <span style={styles.destOptionTitle}>{tr('新开云端分支对话')}</span>
          <span style={styles.destOptionDesc}>{tr('独立话题与独立上下文，不打断主对话脉络')}</span>
        </span>
      </button>

      <div style={styles.menuSection}>{tr('电脑端（DSH）')}</div>
      {isWebMode ? <button
        type="button"
        role="menuitem"
        data-arkme-arko-dest-option="web-download-desktop"
        style={styles.destOption}
        onClick={event => {
          event.stopPropagation()
          setOpen(false)
          onOpenDshEngine?.()
        }}
      >
        <Laptop size={15} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
        <span style={styles.destOptionCopy}>
          <span style={styles.destOptionTitle}>{tr('下载即我桌面端（开启本机 DSH）')}</span>
          <span style={styles.destOptionDesc}>{tr('Web 端无本机环境；安装桌面端即可操作本机文件、终端与创造模式')}</span>
        </span>
      </button> : <button
        type="button"
        role="menuitemradio"
        aria-checked={isLocal}
        data-arkme-arko-dest-option="local"
        style={{ ...styles.destOption, ...(isLocal ? styles.menuItemActive : {}) }}
        onClick={event => {
          event.stopPropagation()
          setOpen(false)
          if (
            engine.upright
            && (engine.status === 'not-installed' || engine.status === 'downloading' || engine.status === 'installing')
            && onOpenDshEngine
          ) {
            onOpenDshEngine()
            return
          }
          onChange('local')
        }}
      >
        <Laptop size={15} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
        <span style={styles.destOptionCopy}>
          <span style={{ ...styles.destOptionTitle, display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ ...styles.statusDot, background: localDotColor }} aria-hidden />
            <span>{resolvedLocalName}</span>
            <span style={{
              fontSize: 10,
              fontWeight: 600,
              padding: '1px 5px',
              borderRadius: 5,
              background: 'color-mix(in srgb, #5686fe 14%, transparent)',
              color: '#4a75e8',
            }}>{tr('本机')}</span>
            {!effectiveLocalReady && <span style={{ fontSize: 11, fontWeight: 500, color: arkmeTheme.tertiary }}>{localStatusText}</span>}
          </span>
          <span style={styles.destOptionDesc}>
            {engine.upright && engine.status === 'not-installed'
              ? tr('首次使用需按需下载并启动 DeepSeek Harness 引擎')
              : tr('操作这台电脑里的文件、终端与本地工具')}
          </span>
        </span>
      </button>}

      {peerDesktops.length > 0 && <>
        <div style={styles.menuSection}>{tr('其他已连接电脑')}</div>
        {peerDesktops.slice(0, 6).map(target => {
          const selected = isRemote && destination.runtimeRef === target.runtimeRef
          const workspaceHint = target.workspaces?.[0]?.title
          return <button
            key={target.runtimeRef}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            data-arkme-arko-dest-option={`remote:${target.runtimeRef}`}
            data-arkme-remote-online={target.online ? 'true' : 'false'}
            style={{
              ...styles.destOption,
              ...(selected ? styles.menuItemActive : {}),
              ...(!target.online ? { opacity: 0.7 } : {}),
            }}
            onClick={event => {
              event.stopPropagation()
              setOpen(false)
              if (target.online) {
                onChange({
                  kind: 'remote',
                  runtimeRef: target.runtimeRef,
                  desktopName: target.desktopName,
                  ...(target.workspaceRef ? { workspaceRef: target.workspaceRef } : {}),
                })
              } else {
                onOpenRemoteDesktop?.(target)
              }
            }}
          >
            <Laptop size={15} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
            <span style={styles.destOptionCopy}>
              <span style={{ ...styles.destOptionTitle, display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ ...styles.statusDot, background: target.online ? '#20c66a' : '#9aa0a6' }} aria-hidden />
                <span>{target.desktopName}</span>
                <span style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  color: target.online ? '#189c52' : arkmeTheme.tertiary,
                }}>{target.online ? tr('在线') : tr('离线')}</span>
              </span>
              <span style={styles.destOptionDesc}>
                {target.online
                  ? (workspaceHint ? tr('在线 · 可直接在此电脑发起任务（{v0}）', { v0: workspaceHint }) : tr('在线 · 选中后直接在这台电脑上执行任务'))
                  : tr('当前离线 · 点击查看已同步历史会话')}
              </span>
            </span>
          </button>
        })}
      </>}
    </div>}
  </div>
}

export function ArkoHomeHero({
  displayName,
  accountKey,
  localReady,
  localDesktopName,
  onlineRemoteCount = 0,
  onOpenDshEngine,
}: {
  displayName: string
  accountKey: string | undefined
  localReady: boolean
  localDesktopName?: string
  onlineRemoteCount?: number
  onOpenDshEngine?(): void
}) {
  useArkmeLocale()
  const engine = useDesktopDshEngine()
  const recording = useSyncExternalStore(
    directRecordingStore.subscribe,
    directRecordingStore.getSnapshot,
    directRecordingStore.getSnapshot,
  )
  const isRecording = accountKey !== undefined && recording.accountKey === accountKey && recording.phase === 'recording'
  const hour = new Date().getHours()
  const greeting = tr(arkoHomeGreeting(hour))
  const isWebMode = engine.runtimeMode === 'web'
  const effectiveReady = !isWebMode && (engine.upright ? engine.status === 'ready' : localReady)
  const hostPrefix = localDesktopName?.trim() ? `${localDesktopName.trim()} · ` : ''
  const installPercent = Math.max(0, Math.min(100, Math.round(engine.installPercent ?? 0)))
  const engineDotColor = isWebMode
    ? '#5686fe'
    : engine.upright
      ? engine.status === 'ready' ? '#20c66a'
        : engine.status === 'failed' ? '#f57c00'
        : engine.status === 'downloading' || engine.status === 'installing' || engine.status === 'starting' ? '#5686fe'
        : '#9aa0a6'
      : (localReady ? '#20c66a' : '#9aa0a6')
  const engineLabel = isWebMode
    ? tr('Web 模式 · 如需本机开发请下载桌面端')
    : engine.upright
      ? engine.status === 'ready' ? `${hostPrefix}${tr('本机 dsh 就绪')}`
        : engine.status === 'not-installed' ? `${hostPrefix}${tr('本机 dsh 未安装 · 点击开启')}`
        : engine.status === 'downloading' ? `${hostPrefix}${tr('本机 dsh 下载中 {v0}%', { v0: String(installPercent) })}`
        : engine.status === 'installing' ? `${hostPrefix}${tr('本机 dsh 安装中…')}`
        : engine.status === 'failed' ? `${hostPrefix}${engine.failureStage === 'install' ? tr('本机 dsh 下载失败 · 点击重试') : tr('本机 dsh 异常 · 点击修复')}`
        : engine.status === 'starting' ? `${hostPrefix}${tr('本机 dsh 后台启动中…')}`
        : `${hostPrefix}${tr('本机 dsh 按需待机')}`
      : (effectiveReady ? `${hostPrefix}${tr('本机 dsh 就绪')}` : `${hostPrefix}${tr('本机 dsh 预热中')}`)
  const engineActionable = isWebMode || (
    engine.upright && (
      engine.status === 'not-installed'
      || engine.status === 'downloading'
      || engine.status === 'installing'
      || engine.status === 'failed'
    )
  )

  return <div style={styles.hero} data-arkme-arko-home-hero="true">
    <div style={styles.heroHeadingRow}>
      <ArkmeArkoAvatar size={36} />
      <h1 style={styles.heroTitle}>{`${greeting}，${displayName} 在线`}</h1>
    </div>
    <div style={styles.telemetry} data-arkme-arko-telemetry="true">
      <span style={{ ...styles.statusDot, background: engineDotColor }} aria-hidden />
      {engineActionable && onOpenDshEngine !== undefined ? <button
        type="button"
        data-arkme-dsh-telemetry-repair="true"
        style={{ border: 0, padding: 0, background: 'transparent', color: engine.status === 'failed' ? '#ea580c' : '#4a75e8', font: 'inherit', fontWeight: 600, cursor: 'pointer' }}
        onClick={onOpenDshEngine}
      >
        {engineLabel}
      </button> : <span>{engineLabel}</span>}
      {onlineRemoteCount > 0 && <>
        <span aria-hidden>·</span>
        <span>{tr('另有 {v0} 台电脑在线', { v0: String(onlineRemoteCount) })}</span>
      </>}
      {isRecording && <>
        <span aria-hidden>·</span>
        <span style={{ ...styles.statusDot, background: '#ff5f57' }} aria-hidden />
        <span>{tr('本机录音采集中')}</span>
      </>}
      <span aria-hidden>·</span>
      <span>{tr('统一记忆与连续脉络已同步')}</span>
    </div>
  </div>
}

export function ArkoHomeDeck({
  displayName,
  latestEarlierMillis,
  hasEarlier,
  activity,
  activeCloudWorkroom,
  onSelectSuggestion,
  onOpenFullHistory,
  onOpenDshSession,
  onOpenCloudThread,
  onExploreCapabilities,
}: {
  displayName: string
  latestEarlierMillis: number | undefined
  hasEarlier: boolean
  activity: HarnessActivity | undefined
  activeCloudWorkroom?: ArkmeArkoConversation
  onSelectSuggestion(suggestion: ArkoHomeSuggestion, immediate: boolean): void
  onOpenFullHistory(): void
  onOpenDshSession(sessionId: string): void
  onOpenCloudThread?(conv: ArkmeArkoConversation): void
  onExploreCapabilities(trigger: HTMLElement): void
}) {
  useArkmeLocale()
  const suggestions = arkoHomeSuggestions(new Date().getHours())
  const resumeSession = activity?.pending[0] ?? activity?.running[0] ?? activity?.unread[0] ?? activity?.recent
  const latestLabel = latestEarlierMillis !== undefined ? formatArkoHomeRelativeTime(latestEarlierMillis) : ''

  return <div style={styles.deck} data-arkme-arko-home-deck="true">
    <div style={styles.suggestionRow}>
      {suggestions.map(item => (
        <button
          key={item.label}
          type="button"
          data-arkme-feedback="neutral"
          data-arkme-arko-suggestion={item.destination}
          style={styles.suggestionPill}
          onClick={event => { onSelectSuggestion(item, event.shiftKey) }}
        >
          {item.destination === 'local' ? <Laptop size={13} aria-hidden /> : <Sparkle size={13} aria-hidden />}
          <span>{tr(item.label)}</span>
        </button>
      ))}
    </div>

    <div style={styles.cardGrid}>
      <button
        type="button"
        disabled={!hasEarlier}
        data-arkme-feedback="neutral"
        data-arkme-arko-home-history="true"
        style={styles.card}
        onClick={onOpenFullHistory}
      >
        <span style={styles.cardIcon} aria-hidden><ClockCounterClockwise size={16} /></span>
        <span style={styles.cardBody}>
          <span style={styles.cardTitle}>{tr('查看完整对话')}</span>
          <span style={styles.cardMeta}>
            {!hasEarlier ? tr('暂无对话记录') : latestLabel !== '' ? tr('上次活跃 · {v0}', { v0: latestLabel }) : tr('无缝衔接你的连续对话流')}
          </span>
        </span>
      </button>

      {resumeSession !== undefined ? <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-arko-home-resume-dsh="true"
        style={styles.card}
        onClick={() => { onOpenDshSession(resumeSession.id) }}
      >
        <span style={styles.cardIcon} aria-hidden><Laptop size={16} /></span>
        <span style={styles.cardBody}>
          <span style={styles.cardTitle}>{tr('继续本机任务：{v0}', { v0: resumeSession.title })}</span>
          <span style={styles.cardMeta}>
            {activity?.pending[0]?.id === resumeSession.id ? tr('正在等待你的确认')
              : activity?.running[0]?.id === resumeSession.id ? tr('本机正在处理中')
              : activity?.unread[0]?.id === resumeSession.id ? tr('有新的执行结果')
              : tr('上次本机电脑对话')}
          </span>
        </span>
      </button> : activeCloudWorkroom !== undefined && onOpenCloudThread !== undefined ? <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-arko-home-resume-cloud="true"
        style={styles.card}
        onClick={() => { onOpenCloudThread(activeCloudWorkroom) }}
      >
        <span style={styles.cardIcon} aria-hidden><GitBranch size={16} /></span>
        <span style={styles.cardBody}>
          <span style={styles.cardTitle}>{tr('继续分支任务：{v0}', { v0: activeCloudWorkroom.title || tr('新对话') })}</span>
          <span style={styles.cardMeta}>
            {activeCloudWorkroom.status === 'waiting_user' ? tr('正在等待你的确认')
              : activeCloudWorkroom.status === 'running' ? tr('云端分支进行中')
              : activeCloudWorkroom.unreadInMain ? tr('有新的分支结果')
              : formatArkoHomeRelativeTime(activeCloudWorkroom.updatedAtMillis)}
          </span>
        </span>
      </button> : <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-arko-home-capabilities="true"
        style={styles.card}
        onClick={event => { onExploreCapabilities(event.currentTarget) }}
      >
        <span style={styles.cardIcon} aria-hidden><Sparkle size={16} /></span>
        <span style={styles.cardBody}>
          <span style={styles.cardTitle}>{tr('了解 {v0} 能为你做什么', { v0: displayName })}</span>
          <span style={styles.cardMeta}>{tr('跨端记忆沉淀、发消息、整理安排与本机任务')}</span>
        </span>
      </button>}
    </div>
    <ArkmeShellSlotOutlet slot="home.widgets" props={{ displayName }} />
  </div>
}
