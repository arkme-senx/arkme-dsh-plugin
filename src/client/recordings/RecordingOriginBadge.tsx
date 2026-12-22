import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeRecordingOriginKind, ArkmeRecordingOriginSummary } from '../../recording-origin-shared.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'
import {
  distinctOriginSourceTag,
  formatOriginTooltip,
  localizedOriginDisplayName,
  originProvenanceLabel,
  originUploadChannelLabel,
  type RecordingOriginVisual,
} from './recording-origin-presentation.js'

/**
 * Linear-stroke micro-icons orthogonal to solid speaker-identity dots.
 * Always stroke-only (`fill="none"`) at 11-12px so users never confuse a
 * recording device source with a human speaker.
 */
export const OriginKindIcon = memo(function OriginKindIcon({ kind, size = 11 }: { kind: ArkmeRecordingOriginKind; size?: number }) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    style: { flex: 'none', display: 'block' } as CSSProperties,
  }
  switch (kind) {
    case 'pendant':
      return <svg {...props}>
        <path d="M6 2.2C6 1.5 6.9 1.2 8 1.2s2 .3 2 1v1.3H6V2.2Z" />
        <rect x="4.5" y="3.6" width="7" height="10.8" rx="3.5" />
        <circle cx="8" cy="7.5" r="1.1" />
      </svg>
    case 'legacy_hardware':
      return <svg {...props}>
        <rect x="3.5" y="2.2" width="9" height="11.6" rx="2.2" />
        <circle cx="8" cy="6.2" r="1.4" />
        <path d="M6 10.6h4" />
      </svg>
    case 'desktop_mic':
      return <svg {...props}>
        <rect x="2" y="2.5" width="12" height="8.2" rx="1.6" />
        <path d="M5.5 13.5h5M8 10.7v2.8" />
      </svg>
    case 'mobile_mic':
      return <svg {...props}>
        <rect x="4.2" y="1.8" width="7.6" height="12.4" rx="1.8" />
        <path d="M7.2 11.8h1.6" />
      </svg>
    case 'manual_import':
      return <svg {...props}>
        <path d="M8 10.5V2.8M5.2 5.4 8 2.6l2.8 2.8" />
        <path d="M2.6 10.2v2.2a1.2 1.2 0 0 0 1.2 1.2h8.4a1.2 1.2 0 0 0 1.2-1.2v-2.2" />
      </svg>
    case 'legacy_unknown':
      return <svg {...props}>
        <circle cx="8" cy="8" r="5.6" />
        <path d="M8 5v3.2l2 1.4" />
      </svg>
  }
})

/**
 * Quiet right-aligned provenance pill shown in the date header when the day has
 * only a single recording origin (0 extra vertical height, 0 per-bubble noise).
 */
export const SingleOriginHeaderPill = memo(function SingleOriginHeaderPill({
  origin,
  onOpenFiles,
}: {
  origin: ArkmeRecordingOriginSummary
  onOpenFiles?(): void
}) {
  const tooltip = formatOriginTooltip(origin)
  const extraTag = distinctOriginSourceTag(origin)
  const displayName = localizedOriginDisplayName(origin)
  const label = extraTag ? `${displayName} · ${extraTag}` : displayName
  const commonStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    maxWidth: 260,
    height: 22,
    padding: '0 8px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.border}`,
    background: `color-mix(in srgb, ${arkmeTheme.text} 4%, ${arkmeTheme.base})`,
    color: arkmeTheme.secondary,
    fontSize: 11,
    fontWeight: 400,
    lineHeight: '20px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    flex: '0 1 auto',
  }
  if (!onOpenFiles) {
    return <span data-recording-single-origin title={tooltip} style={commonStyle}>
      <OriginKindIcon kind={origin.originKind} size={11} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
    </span>
  }
  return <button
    type="button"
    data-arkme-feedback="neutral"
    data-recording-single-origin
    title={tooltip}
    aria-label={tr('当天录音来源：{v0}，点击查看音频文件', { v0: label })}
    onClick={onOpenFiles}
    style={{ font: 'inherit', ...commonStyle, cursor: 'pointer' }}
  >
    <OriginKindIcon kind={origin.originKind} size={11} />
    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
  </button>
})

export interface TranscriptOriginPopoverTarget {
  itemId?: string
  visual: RecordingOriginVisual
  fileName?: string
  anchor: HTMLButtonElement
  left: number
  top: number
}

export function computeOriginPopoverPosition(
  anchor: HTMLButtonElement,
  measured?: { width: number; height: number },
): { left: number; top: number } {
  const rect = anchor.getBoundingClientRect()
  const width = measured && measured.width > 0 ? measured.width : 236
  const height = measured && measured.height > 0 ? measured.height : 220
  const vw = typeof window === 'undefined' ? 800 : window.innerWidth
  const vh = typeof window === 'undefined' ? 600 : window.innerHeight
  const left = Math.max(8, Math.min(rect.left, vw - width - 8))
  const fitsBelow = rect.bottom + height + 14 <= vh
  const fitsAbove = rect.top - height - 14 >= 0
  const rawTop = !fitsBelow && fitsAbove ? rect.top - height - 6 : rect.bottom + 6
  const top = Math.max(8, Math.min(rawTop, Math.max(8, vh - height - 8)))
  return { left, top }
}

/**
 * Pure, stateless per-bubble origin tag rendered left of `<time>` strictly in multi-origin days.
 * Keeps 0 hooks/effects/portals per row so long 2,000-row days incur zero popover overhead;
 * clicks delegate to a single lifted `TranscriptOriginPopover` mounted at the surface root.
 */
export const TranscriptOriginBadge = memo(function TranscriptOriginBadge({
  itemId,
  visual,
  fileName,
  expanded = false,
  readOnly = false,
  onOpenPopover,
}: {
  itemId?: string
  visual: RecordingOriginVisual
  fileName?: string
  expanded?: boolean
  readOnly?: boolean
  onOpenPopover?(visual: RecordingOriginVisual, anchor: HTMLButtonElement, fileName?: string, itemId?: string): void
}) {
  const badgeStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    height: 17,
    padding: '0 5px',
    marginRight: 6,
    borderRadius: 4,
    border: `1px solid ${visual.border}`,
    background: visual.surface,
    color: visual.accent,
    fontSize: 10.5,
    fontWeight: 500,
    lineHeight: '15px',
    verticalAlign: 'middle',
    cursor: readOnly ? 'default' : 'pointer',
    whiteSpace: 'nowrap',
  }

  const tooltip = formatOriginTooltip(visual.origin, fileName)
  const localizedName = localizedOriginDisplayName(visual.origin)

  if (readOnly || !onOpenPopover) {
    return <span
      className="arkme-recording-origin-badge"
      data-recording-origin-badge={visual.slot}
      title={tooltip}
      aria-label={tr('录音来源：{v0}', { v0: localizedName })}
      style={badgeStyle}
    >
      <OriginKindIcon kind={visual.origin.originKind} size={10} />
      <span>{visual.badgeLabel}</span>
    </span>
  }

  return <button
    type="button"
    className="arkme-recording-origin-badge"
    data-recording-origin-badge={visual.slot}
    title={tooltip}
    aria-label={tr('录音来源：{v0}', { v0: localizedName })}
    aria-haspopup="menu"
    aria-expanded={expanded}
    onClick={event => {
      event.stopPropagation()
      onOpenPopover(visual, event.currentTarget, fileName, itemId)
    }}
    onDoubleClick={event => {
      event.stopPropagation()
    }}
    style={badgeStyle}
  >
    <OriginKindIcon kind={visual.origin.originKind} size={10} />
    <span>{visual.badgeLabel}</span>
  </button>
})

/**
 * Single surface-level popover shared by all `TranscriptOriginBadge` buttons.
 */
export function TranscriptOriginPopover({
  target,
  isSolo,
  onClose,
  onSolo,
  onToggleVisibility,
  onResetAll,
  onOpenFiles,
}: {
  target: TranscriptOriginPopoverTarget | undefined
  isSolo: boolean
  onClose(): void
  onSolo(originKey: string): void
  onToggleVisibility(originKey: string): void
  onResetAll(): void
  onOpenFiles?(): void
}) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [measuredPos, setMeasuredPos] = useState<{ left: number; top: number }>()

  useLayoutEffect(() => {
    if (!target || !popoverRef.current) {
      setMeasuredPos(undefined)
      return
    }
    if (!target.anchor.isConnected) {
      setMeasuredPos(undefined)
      onCloseRef.current()
      return
    }
    const popRect = popoverRef.current.getBoundingClientRect()
    if (popRect.height <= 0 && popRect.width <= 0) {
      setMeasuredPos(undefined)
      return
    }
    setMeasuredPos(computeOriginPopoverPosition(target.anchor, { width: popRect.width, height: popRect.height }))
  }, [target, isSolo])

  useEffect(() => {
    if (!target) return
    if (!target.anchor.isConnected) {
      onCloseRef.current()
      return
    }
    const close = () => onCloseRef.current()
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !popoverRef.current?.contains(event.target)
        && !target.anchor.contains(event.target)) {
        close()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
        target.anchor.focus()
      }
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return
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
  }, [target])

  if (!target || typeof document === 'undefined') return null
  const { visual, fileName } = target
  const extraTag = distinctOriginSourceTag(visual.origin)

  const menuButtonStyle: CSSProperties = {
    width: '100%',
    textAlign: 'left',
    padding: '6px 8px',
    border: 0,
    borderRadius: 6,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="menu"
      aria-label={tr('录音来源操作')}
      style={{
        position: 'fixed',
        zIndex: 45,
        left: measuredPos?.left ?? target.left,
        top: measuredPos?.top ?? target.top,
        width: 236,
        boxSizing: 'border-box',
        padding: 8,
        borderRadius: 10,
        border: `1px solid ${arkmeTheme.border}`,
        background: arkmeTheme.menu,
        color: arkmeTheme.text,
        boxShadow: arkmeTheme.shadow,
        display: 'grid',
        gap: 4,
      }}
      onClick={event => { event.stopPropagation() }}
    >
      <div style={{ padding: '2px 6px 6px', borderBottom: `1px solid ${arkmeTheme.borderSoft}`, display: 'grid', gap: 2 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600, color: arkmeTheme.text }}>
          <span style={{ color: visual.accent, display: 'inline-flex' }}><OriginKindIcon kind={visual.origin.originKind} size={12} /></span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{localizedOriginDisplayName(visual.origin)}</span>
        </div>
        <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>
          {originUploadChannelLabel(visual.origin.uploadChannel)} · {originProvenanceLabel(visual.origin.provenance)}
        </div>
        {extraTag && <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>{tr('备注：{v0}', { v0: extraTag })}</div>}
        {fileName && <div title={fileName} style={{ fontSize: 11, color: arkmeTheme.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tr('文件：{v0}', { v0: fileName })}</div>}
      </div>
      <button type="button" role="menuitem" className="arkme-origin-popover-btn" style={menuButtonStyle} onClick={() => {
        onClose()
        if (isSolo) onResetAll()
        else onSolo(visual.origin.originKey)
      }}>{tr(isSolo ? '显示全部来源' : '仅看此来源')}</button>
      {!isSolo && <button type="button" role="menuitem" className="arkme-origin-popover-btn" style={menuButtonStyle} onClick={() => {
        onClose()
        onToggleVisibility(visual.origin.originKey)
      }}>{tr('隐藏此来源')}</button>}
      {onOpenFiles && <button type="button" role="menuitem" className="arkme-origin-popover-btn" style={menuButtonStyle} onClick={() => {
        onClose()
        onOpenFiles()
      }}>{tr('查看音频文件')}</button>}
    </div>,
    document.body,
  )
}

/**
 * Compact non-interactive origin pill for the `音频文件` tab rows.
 */
export const FileOriginChip = memo(function FileOriginChip({ visual, fallbackOrigin }: {
  visual?: RecordingOriginVisual | undefined
  fallbackOrigin?: ArkmeRecordingOriginSummary | undefined
}) {
  const origin = visual?.origin ?? fallbackOrigin
  if (!origin) return null
  const label = visual?.pillLabel ?? localizedOriginDisplayName(origin)
  // Prefer the file's own origin for tooltip so a pendant that synced clips via both
  // charging_case and mobile_ble on the same day shows each row's exact sync channel.
  const tooltipOrigin = fallbackOrigin
    ? {
        ...origin,
        uploadChannel: fallbackOrigin.uploadChannel ?? origin.uploadChannel,
        provenance: fallbackOrigin.provenance ?? origin.provenance,
      }
    : origin
  return <span
    data-recording-file-origin={visual?.slot ?? origin.originKind}
    title={formatOriginTooltip(tooltipOrigin)}
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      maxWidth: 160,
      height: 20,
      padding: '0 6px',
      borderRadius: 999,
      border: `1px solid ${visual?.border ?? arkmeTheme.border}`,
      background: visual?.surface ?? `color-mix(in srgb, ${arkmeTheme.text} 4%, ${arkmeTheme.base})`,
      color: visual?.accent ?? arkmeTheme.secondary,
      fontSize: 11,
      lineHeight: '18px',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      flex: '0 1 auto',
    }}
  >
    <OriginKindIcon kind={origin.originKind} size={11} />
    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
  </span>
})

/**
 * Lightweight inline separator marking an origin transition boundary inside
 * multi-source transcript lists (shared by day stream and seeked windows).
 */
export const RecordingOriginTransitionDivider = memo(function RecordingOriginTransitionDivider({ label }: {
  label: string
}) {
  return <li
    aria-hidden="true"
    data-recording-origin-divider
    style={{
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      margin: '8px 10px 4px',
      color: arkmeTheme.tertiary,
      fontSize: 11,
      lineHeight: '16px',
      minWidth: 0,
    }}
  >
    <span style={{ flex: 1, minWidth: 16, height: 1, background: arkmeTheme.borderSoft }} />
    <span style={{ minWidth: 0, maxWidth: '70%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {tr('切换至 {v0}', { v0: label })}
    </span>
    <span style={{ flex: 1, minWidth: 16, height: 1, background: arkmeTheme.borderSoft }} />
  </li>
})
