// PARITY_SPEC: docs/feature-parity/desktop-home-modal-and-execution-modes.md
import { Brain } from '@phosphor-icons/react/dist/icons/Brain'
import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { Desktop } from '@phosphor-icons/react/dist/icons/Desktop'
import { Globe } from '@phosphor-icons/react/dist/icons/Globe'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Lightning } from '@phosphor-icons/react/dist/icons/Lightning'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeArkoExecutionMode, ArkmeArkoThinkingMode } from '../types.js'
import { arkmeTheme } from './arkme-theme.js'
import { conversationMenuLayer } from './conversation-menu-layer.js'
import { useDesktopDshEngine } from './desktop-engine-store.js'
import { tr, useArkmeLocale } from './locale.js'

const styles: Record<string, CSSProperties> = {
  wrap: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    flex: 'none',
  },
  pill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 26,
    padding: '0 9px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.elevated,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    lineHeight: '16px',
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
    transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease',
  },
  pillAccentBlue: {
    borderColor: 'color-mix(in srgb, #5686fe 36%, transparent)',
    background: 'color-mix(in srgb, #5686fe 10%, transparent)',
    color: '#3b6ce6',
  },
  pillAccentAmber: {
    borderColor: 'color-mix(in srgb, #d97706 38%, transparent)',
    background: 'color-mix(in srgb, #f59e0b 12%, transparent)',
    color: '#b45309',
  },
  pillAccentBrand: {
    borderColor: `color-mix(in srgb, ${arkmeTheme.accent} 40%, transparent)`,
    background: `color-mix(in srgb, ${arkmeTheme.accent} 12%, transparent)`,
    color: arkmeTheme.accent,
  },
  menu: {
    position: 'fixed',
    width: 288,
    padding: 6,
    borderRadius: 12,
    background: arkmeTheme.elevated,
    border: `1px solid ${arkmeTheme.border}`,
    boxShadow: '0 14px 36px rgba(23, 25, 28, .16)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    zIndex: 10080,
    boxSizing: 'border-box',
  },
  menuHeader: {
    padding: '5px 8px 3px',
    fontSize: 11,
    fontWeight: 600,
    color: arkmeTheme.tertiary,
  },
  option: {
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
  optionActive: {
    background: arkmeTheme.active,
  },
  optionDisabled: {
    opacity: 0.55,
    cursor: 'not-allowed',
  },
  optionCopy: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  optionTitleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 12.5,
    fontWeight: 600,
    lineHeight: '17px',
  },
  optionSubtitle: {
    fontSize: 11,
    lineHeight: '15px',
    color: arkmeTheme.tertiary,
  },
  badge: {
    fontSize: 10,
    lineHeight: '14px',
    fontWeight: 600,
    padding: '1px 5px',
    borderRadius: 5,
    background: arkmeTheme.input,
    color: arkmeTheme.secondary,
  },
}

function useAnchoredMenu(open: boolean, setOpen: (value: boolean) => void) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({})

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const menuWidth = 288
      const estimatedHeight = menuRef.current?.offsetHeight || 240
      const openAbove = rect.top > estimatedHeight + 16 || window.innerHeight - rect.bottom < estimatedHeight + 16
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12))
      setMenuStyle(
        openAbove
          ? { left, bottom: Math.max(12, window.innerHeight - rect.top + 6) }
          : { left, top: Math.min(window.innerHeight - 60, rect.bottom + 6) },
      )
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, setOpen])

  return { triggerRef, menuRef, menuStyle }
}

export function ArkoExecutionModePill({
  mode,
  cloudWorkspaceSupported,
  localDesktopName,
  disabled = false,
  compact = false,
  onChange,
  onRequestLocalEngineSetup,
}: {
  mode: ArkmeArkoExecutionMode
  cloudWorkspaceSupported?: boolean | undefined
  localDesktopName?: string | undefined
  disabled?: boolean | undefined
  compact?: boolean | undefined
  onChange(next: ArkmeArkoExecutionMode): void
  onRequestLocalEngineSetup?(): void
}) {
  useArkmeLocale()
  const engine = useDesktopDshEngine()
  const [open, setOpen] = useState(false)
  const { triggerRef, menuRef, menuStyle } = useAnchoredMenu(open, setOpen)

  const isWebMode = engine.runtimeMode === 'web'
  const localNeedsSetup = !isWebMode && engine.upright && (
    engine.status === 'not-installed'
    || engine.status === 'downloading'
    || engine.status === 'installing'
    || engine.status === 'failed'
  )
  const cloudPcAllowed = cloudWorkspaceSupported !== false
  const resolvedLocalTitle = localDesktopName?.trim()
    ? `${tr('本机')}（${localDesktopName.trim()}）`
    : tr('本机')

  const shortModeLabel = mode === 'cloud'
    ? tr('云端')
    : mode === 'local'
      ? tr('本机')
      : mode === 'cloud_workspace'
        ? tr('云电脑')
        : tr('自动')
  const triggerText = compact ? shortModeLabel : `${tr('执行')}·${shortModeLabel}`

  const ModeIcon = mode === 'cloud'
    ? Cloud
    : mode === 'local'
      ? Laptop
      : mode === 'cloud_workspace'
        ? Desktop
        : Globe

  const menuNode = open && typeof document !== 'undefined' ? createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr('选择执行模式')}
      data-arkme-arko-execution-menu="true"
      style={{ ...styles.menu, ...menuStyle }}
      onPointerDown={event => { event.stopPropagation() }}
      onClick={event => { event.stopPropagation() }}
    >
      <div style={styles.menuHeader}>{tr('执行模式')}</div>
      {([
        {
          id: 'auto' as const,
          icon: Globe,
          title: tr('自动'),
          badge: tr('推荐'),
          subtitle: tr('默认云端快答，需要本地文件或代码沙箱时自动调度本机或云电脑'),
          disabled: false,
        },
        {
          id: 'cloud' as const,
          icon: Cloud,
          title: tr('云端'),
          subtitle: tr('仅使用云端对话、知识与个人记忆，不调用本机与云电脑'),
          disabled: false,
        },
        {
          id: 'local' as const,
          icon: Laptop,
          title: resolvedLocalTitle,
          badge: isWebMode
            ? tr('需桌面端')
            : engine.upright && engine.status === 'not-installed'
              ? tr('首次需开启')
              : engine.upright && engine.status === 'ready'
                ? tr('就绪')
                : undefined,
          subtitle: isWebMode
            ? tr('当前为浏览器环境，安装即我桌面端后可使用本机能力')
            : engine.upright && engine.status === 'not-installed'
              ? tr('操作这台电脑里的文件与本地工具（发送时按需引导开启本机引擎）')
              : tr('直接操作这台电脑里的文件、代码仓库与本地工具'),
          disabled: isWebMode,
        },
        {
          id: 'cloud_workspace' as const,
          icon: Desktop,
          title: tr('云电脑'),
          badge: !cloudPcAllowed ? tr('未开放') : undefined,
          subtitle: !cloudPcAllowed
            ? tr('当前账号暂未开放云电脑沙箱权限')
            : tr('在云端隔离沙箱运行 Python/Bash/Node、处理表格与生成文档'),
          disabled: !cloudPcAllowed,
        },
      ]).map(item => {
        const ItemIcon = item.icon
        const selected = mode === item.id
        return <button
          key={item.id}
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          aria-disabled={item.disabled || undefined}
          disabled={item.disabled}
          data-arkme-arko-execution-option={item.id}
          style={{
            ...styles.option,
            ...(selected ? styles.optionActive : {}),
            ...(item.disabled ? styles.optionDisabled : {}),
          }}
          onMouseDown={event => { event.preventDefault() }}
          onClick={event => {
            event.stopPropagation()
            if (item.disabled) return
            setOpen(false)
            onChange(item.id)
            if (item.id === 'local' && localNeedsSetup && onRequestLocalEngineSetup) {
              onRequestLocalEngineSetup()
            }
          }}
        >
          <ItemIcon size={15} weight={selected ? 'fill' : 'regular'} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
          <span style={styles.optionCopy}>
            <span style={styles.optionTitleRow}>
              <span>{item.title}</span>
              {item.badge && <span style={styles.badge}>{item.badge}</span>}
            </span>
            <span style={styles.optionSubtitle}>{item.subtitle}</span>
          </span>
          {selected && <Check size={14} weight="bold" style={{ marginTop: 3, flex: 'none', color: arkmeTheme.accent }} aria-hidden />}
        </button>
      })}
    </div>,
    conversationMenuLayer(document),
  ) : null

  return <div style={styles.wrap}>
    <button
      ref={triggerRef}
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-arko-execution-pill={mode}
      aria-label={tr('执行模式：{v0}', { v0: shortModeLabel })}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      style={{
        ...styles.pill,
        ...(mode !== 'auto' ? styles.pillAccentBlue : {}),
        ...(disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
      }}
      onMouseDown={event => { event.preventDefault() }}
      onClick={event => {
        event.stopPropagation()
        if (!disabled) setOpen(v => !v)
      }}
    >
      <ModeIcon size={13} weight={mode === 'auto' ? 'regular' : 'fill'} aria-hidden />
      <span>{triggerText}</span>
      <CaretDown size={10} aria-hidden />
    </button>
    {menuNode}
  </div>
}

export function ArkoThinkingModePill({
  mode,
  disabled = false,
  compact = false,
  onChange,
}: {
  mode: ArkmeArkoThinkingMode
  disabled?: boolean | undefined
  compact?: boolean | undefined
  onChange(next: ArkmeArkoThinkingMode): void
}) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const { triggerRef, menuRef, menuStyle } = useAnchoredMenu(open, setOpen)

  const modeLabel = mode === 'fast'
    ? tr('快速')
    : mode === 'deep'
      ? tr('深度思考')
      : tr('自动')
  const triggerText = mode === 'deep'
    ? tr('深度思考')
    : compact
      ? modeLabel
      : `${tr('思考')}·${modeLabel}`

  const ModeIcon = mode === 'fast'
    ? Lightning
    : mode === 'deep'
      ? Brain
      : Sparkle

  const accentStyle = mode === 'fast'
    ? styles.pillAccentAmber
    : mode === 'deep'
      ? styles.pillAccentBrand
      : undefined

  const menuNode = open && typeof document !== 'undefined' ? createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr('选择思考模式')}
      data-arkme-arko-thinking-menu="true"
      style={{ ...styles.menu, ...menuStyle }}
      onPointerDown={event => { event.stopPropagation() }}
      onClick={event => { event.stopPropagation() }}
    >
      <div style={styles.menuHeader}>{tr('思考模式')}</div>
      {([
        {
          id: 'auto' as const,
          icon: Sparkle,
          title: tr('自动'),
          subtitle: tr('Arko 自主判断快速直答或深度思考'),
        },
        {
          id: 'fast' as const,
          icon: Lightning,
          title: tr('快速'),
          subtitle: tr('关闭思考，优先最快回复'),
        },
        {
          id: 'deep' as const,
          icon: Brain,
          title: tr('深度思考'),
          subtitle: tr('开启深度思考，复杂分析更充分'),
        },
      ]).map(item => {
        const ItemIcon = item.icon
        const selected = mode === item.id
        return <button
          key={item.id}
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          data-arkme-arko-thinking-option={item.id}
          style={{ ...styles.option, ...(selected ? styles.optionActive : {}) }}
          onMouseDown={event => { event.preventDefault() }}
          onClick={event => {
            event.stopPropagation()
            setOpen(false)
            onChange(item.id)
          }}
        >
          <ItemIcon size={15} weight={selected ? 'fill' : 'regular'} style={{ marginTop: 2, flex: 'none' }} aria-hidden />
          <span style={styles.optionCopy}>
            <span style={styles.optionTitleRow}>
              <span>{item.title}</span>
            </span>
            <span style={styles.optionSubtitle}>{item.subtitle}</span>
          </span>
          {selected && <Check size={14} weight="bold" style={{ marginTop: 3, flex: 'none', color: arkmeTheme.accent }} aria-hidden />}
        </button>
      })}
    </div>,
    conversationMenuLayer(document),
  ) : null

  return <div style={styles.wrap}>
    <button
      ref={triggerRef}
      type="button"
      data-arkme-feedback="neutral"
      data-arkme-arko-thinking-pill={mode}
      aria-label={tr('思考模式：{v0}', { v0: modeLabel })}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      style={{
        ...styles.pill,
        ...(accentStyle ?? {}),
        ...(disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
      }}
      onMouseDown={event => { event.preventDefault() }}
      onClick={event => {
        event.stopPropagation()
        if (!disabled) setOpen(v => !v)
      }}
    >
      <ModeIcon size={13} weight={mode === 'auto' ? 'regular' : 'fill'} aria-hidden />
      <span>{triggerText}</span>
      <CaretDown size={10} aria-hidden />
    </button>
    {menuNode}
  </div>
}
