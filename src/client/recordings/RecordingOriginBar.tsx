import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'
import { OriginKindIcon } from './RecordingOriginBadge.js'
import { formatOriginTooltip, localizedOriginDisplayName, type RecordingOriginVisual } from './recording-origin-presentation.js'

const MAX_INLINE_ORIGINS = 5

export const RecordingOriginBar = memo(function RecordingOriginBar({
  visuals,
  selectedOriginKeys,
  loading = false,
  onToggleOrigin,
  onSoloOrigin,
  onResetAll,
  onHoverSlot,
  onHideIndicators,
}: {
  visuals: readonly RecordingOriginVisual[]
  selectedOriginKeys: readonly string[] | null
  loading?: boolean
  onToggleOrigin(originKey: string): void
  onSoloOrigin(originKey: string): void
  onResetAll(): void
  onHoverSlot(slot: string | null): void
  onHideIndicators?(): void
}) {
  const [overflowPopover, setOverflowPopover] = useState<{ left: number; top: number }>()
  const overflowRef = useRef<HTMLDivElement>(null)
  const overflowBtnRef = useRef<HTMLButtonElement>(null)
  const onHoverSlotRef = useRef(onHoverSlot)
  onHoverSlotRef.current = onHoverSlot
  const overflowOpen = overflowPopover !== undefined
  const hasOverflow = visuals.length > MAX_INLINE_ORIGINS

  const visibleSet = useMemo(
    () => (selectedOriginKeys === null ? null : new Set(selectedOriginKeys)),
    [selectedOriginKeys],
  )
  const hiddenCount = useMemo(
    () => (visibleSet === null ? 0 : visuals.filter(v => !visibleSet.has(v.origin.originKey)).length),
    [visibleSet, visuals],
  )
  const inlineVisuals = useMemo(() => visuals.slice(0, MAX_INLINE_ORIGINS), [visuals])
  const overflowVisuals = useMemo(() => visuals.slice(MAX_INLINE_ORIGINS), [visuals])

  useEffect(() => () => { onHoverSlotRef.current(null) }, [])
  useEffect(() => {
    if (!hasOverflow && overflowOpen) {
      onHoverSlotRef.current(null)
      setOverflowPopover(undefined)
    }
  }, [hasOverflow, overflowOpen])

  useEffect(() => {
    if (!overflowOpen) return
    const close = () => {
      onHoverSlotRef.current(null)
      setOverflowPopover(undefined)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !overflowRef.current?.contains(event.target)
        && !overflowBtnRef.current?.contains(event.target)) {
        close()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
        overflowBtnRef.current?.focus()
      }
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && overflowRef.current?.contains(event.target)) return
      close()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [overflowOpen])

  useLayoutEffect(() => {
    if (!overflowOpen || visuals.length < 2 || !overflowRef.current || !overflowBtnRef.current) return
    const menuRect = overflowRef.current.getBoundingClientRect()
    if (menuRect.height <= 0 && menuRect.width <= 0) return
    const btnRect = overflowBtnRef.current.getBoundingClientRect()
    const vw = typeof window === 'undefined' ? 800 : window.innerWidth
    const vh = typeof window === 'undefined' ? 600 : window.innerHeight
    const left = Math.max(8, Math.min(btnRect.left, vw - menuRect.width - 8))
    const fitsBelow = btnRect.bottom + menuRect.height + 12 <= vh
    const fitsAbove = btnRect.top - menuRect.height - 12 >= 0
    const rawTop = !fitsBelow && fitsAbove ? btnRect.top - menuRect.height - 4 : btnRect.bottom + 4
    const top = Math.max(8, Math.min(rawTop, Math.max(8, vh - menuRect.height - 8)))
    setOverflowPopover(cur => (cur && cur.left === left && cur.top === top ? cur : { left, top }))
  }, [overflowOpen, visuals.length, overflowVisuals.length])

  if (visuals.length < 2) return null

  const isVisible = (originKey: string) => visibleSet === null || visibleSet.has(originKey)

  const toggleOverflow = () => {
    if (overflowPopover) {
      onHoverSlot(null)
      setOverflowPopover(undefined)
      return
    }
    const rect = overflowBtnRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 232
    const estimatedHeight = Math.min(260, overflowVisuals.length * 32 + 16)
    const vw = typeof window === 'undefined' ? 800 : window.innerWidth
    const vh = typeof window === 'undefined' ? 600 : window.innerHeight
    const left = Math.max(8, Math.min(rect.left, vw - width - 8))
    const fitsBelow = rect.bottom + estimatedHeight + 12 <= vh
    const fitsAbove = rect.top - estimatedHeight - 12 >= 0
    const rawTop = !fitsBelow && fitsAbove ? rect.top - estimatedHeight - 4 : rect.bottom + 4
    const top = Math.max(8, Math.min(rawTop, Math.max(8, vh - estimatedHeight - 8)))
    setOverflowPopover({ left, top })
  }

  const chipStyle = (visual: RecordingOriginVisual, visible: boolean): CSSProperties => ({
    font: 'inherit',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 22,
    padding: '0 7px',
    borderRadius: 999,
    border: visible ? `1px solid ${visual.border}` : `1px dashed ${arkmeTheme.border}`,
    background: visible ? visual.surface : 'transparent',
    color: visible ? visual.accent : arkmeTheme.tertiary,
    opacity: visible ? 1 : 0.56,
    fontSize: 11,
    fontWeight: visible ? 500 : 400,
    lineHeight: '20px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    textDecoration: visible ? 'none' : 'line-through',
  })

  return <div
    data-recording-origin-bar
    role="region"
    aria-label={tr('录音设备来源图例与筛选')}
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      minHeight: 30,
      padding: '3px 12px',
      borderTop: `1px solid ${arkmeTheme.border}`,
      borderLeft: `1px solid ${arkmeTheme.border}`,
      borderRight: `1px solid ${arkmeTheme.border}`,
      borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
      borderRadius: '10px 10px 0 0',
      background: arkmeTheme.base,
      boxSizing: 'border-box',
      position: 'relative',
    }}
  >
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1, overflowX: 'auto' }}>
      <span style={{ fontSize: 11, color: arkmeTheme.tertiary, whiteSpace: 'nowrap', flex: 'none' }}>{tr('来源')}</span>
      {inlineVisuals.map(visual => {
        const visible = isVisible(visual.origin.originKey)
        const soloActive = selectedOriginKeys !== null && selectedOriginKeys.length === 1 && selectedOriginKeys[0] === visual.origin.originKey
        return <span
          key={visual.origin.originKey}
          className="arkme-origin-chip-wrap"
          style={{ display: 'inline-flex', alignItems: 'center', position: 'relative', flex: 'none' }}
          onMouseEnter={() => { onHoverSlot(visual.slot) }}
          onMouseLeave={() => { onHoverSlot(null) }}
        >
          <button
            type="button"
            data-recording-origin-pill={visual.slot}
            aria-pressed={visible}
            title={`${formatOriginTooltip(visual.origin)}\n${tr('点击显示或隐藏此来源')}`}
            style={chipStyle(visual, visible)}
            onClick={() => { onToggleOrigin(visual.origin.originKey) }}
          >
            <OriginKindIcon kind={visual.origin.originKind} size={11} />
            <span>{visual.pillLabel}</span>
          </button>
          <button
            type="button"
            className="arkme-origin-solo-btn"
            aria-label={tr(soloActive ? '取消仅看 {v0}' : '仅看 {v0}', { v0: localizedOriginDisplayName(visual.origin) })}
            title={tr(soloActive ? '恢复显示全部来源' : '仅看此来源')}
            onClick={event => {
              event.stopPropagation()
              onSoloOrigin(visual.origin.originKey)
            }}
            style={{
              font: 'inherit',
              height: 18,
              borderRadius: 999,
              background: arkmeTheme.base,
              color: arkmeTheme.secondary,
              fontSize: 10,
              lineHeight: '16px',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              boxSizing: 'border-box',
            }}
          >{tr(soloActive ? '全部' : '仅看')}</button>
        </span>
      })}
      {overflowVisuals.length > 0 && <div style={{ position: 'relative', flex: 'none' }}>
        <button
          ref={overflowBtnRef}
          type="button"
          aria-expanded={overflowOpen}
          aria-haspopup="menu"
          aria-label={tr('还有 {v0} 个录音来源', { v0: String(overflowVisuals.length) })}
          onClick={toggleOverflow}
          style={{
            font: 'inherit',
            height: 22,
            padding: '0 7px',
            borderRadius: 999,
            border: `1px solid ${arkmeTheme.border}`,
            background: arkmeTheme.hover,
            color: arkmeTheme.secondary,
            fontSize: 11,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >+{overflowVisuals.length}</button>
        {overflowPopover && typeof document !== 'undefined' && createPortal(
          <div
            ref={overflowRef}
            role="menu"
            aria-label={tr('更多录音来源')}
            style={{
              position: 'fixed',
              left: overflowPopover.left,
              top: overflowPopover.top,
              zIndex: 45,
              width: 232,
              maxHeight: 260,
              overflowY: 'auto',
              boxSizing: 'border-box',
              padding: 6,
              borderRadius: 10,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.menu,
              color: arkmeTheme.text,
              boxShadow: arkmeTheme.shadow,
              display: 'grid',
              gap: 4,
            }}
          >
            {overflowVisuals.map(visual => {
              const visible = isVisible(visual.origin.originKey)
              const soloActive = selectedOriginKeys !== null && selectedOriginKeys.length === 1 && selectedOriginKeys[0] === visual.origin.originKey
              return <div
                key={visual.origin.originKey}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '2px 4px' }}
                onMouseEnter={() => { onHoverSlot(visual.slot) }}
                onMouseLeave={() => { onHoverSlot(null) }}
              >
                <button
                  type="button"
                  aria-pressed={visible}
                  title={formatOriginTooltip(visual.origin)}
                  style={{ ...chipStyle(visual, visible), flex: 1, justifyContent: 'flex-start', overflow: 'hidden' }}
                  onClick={() => { onToggleOrigin(visual.origin.originKey) }}
                >
                  <OriginKindIcon kind={visual.origin.originKind} size={11} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{visual.pillLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSoloOrigin(visual.origin.originKey)
                    onHoverSlot(null)
                    setOverflowPopover(undefined)
                  }}
                  style={{
                    font: 'inherit',
                    height: 20, padding: '0 6px', borderRadius: 4, border: `1px solid ${arkmeTheme.border}`,
                    background: 'transparent', color: arkmeTheme.secondary, fontSize: 10.5, cursor: 'pointer', flex: 'none',
                  }}
                >{tr(soloActive ? '全部' : '仅看')}</button>
              </div>
            })}
          </div>,
          document.body,
        )}
      </div>}
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
      {loading && <span role="status" style={{ fontSize: 11, color: arkmeTheme.tertiary, whiteSpace: 'nowrap' }}>{tr('筛选中…')}</span>}
      {hiddenCount > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: arkmeTheme.secondary, whiteSpace: 'nowrap' }}>
        <span>{tr('已隐藏 {v0} 个来源', { v0: String(hiddenCount) })}</span>
        <button
          type="button"
          data-recording-origin-reset
          onClick={onResetAll}
          style={{
            border: 0,
            padding: 0,
            background: 'transparent',
            color: arkmeTheme.accent,
            font: 'inherit',
            fontSize: 11,
            cursor: 'pointer',
            textDecoration: 'underline',
          }}
        >{tr('显示全部')}</button>
      </span>}
      {onHideIndicators && <button
        type="button"
        data-recording-origin-hide-all
        title={tr('隐藏页面中的录音来源标识')}
        onClick={onHideIndicators}
        style={{
          border: 0,
          padding: 0,
          background: 'transparent',
          color: arkmeTheme.tertiary,
          font: 'inherit',
          fontSize: 11,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >{tr('隐藏来源')}</button>}
    </div>
  </div>
})
