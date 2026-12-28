// PARITY_SPEC: docs/feature-parity/desktop-image-preview-window.md
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { ArkmeAttachmentPreviewMeta } from './attachment-preview-navigation.js'
import type { ArkmeFileActionNoticeHandler } from './ArkmeFileViewer.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from './locale.js'
import { zoomScaleToSlider, sliderToZoomScale } from './image-preview-transform.js'

const controlButtonBase: CSSProperties = {
  width: 28,
  height: 28,
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  border: 0,
  padding: 0,
  borderRadius: '50%',
  background: 'rgba(255,255,255,.10)',
  color: 'rgba(255,255,255,.92)',
  cursor: 'pointer',
}

function controlButtonStyle(disabled = false): CSSProperties {
  return {
    ...controlButtonBase,
    background: disabled ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.10)',
    color: disabled ? 'rgba(255,255,255,.32)' : 'rgba(255,255,255,.92)',
    cursor: disabled ? 'default' : 'pointer',
  }
}

export async function copyPreviewPlainText(text: string, targetDocument: Document): Promise<boolean> {
  const view = targetDocument.defaultView
  try {
    if (view?.navigator?.clipboard?.writeText) {
      await view.navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback to document execCommand inside the preview document.
  }
  try {
    const area = targetDocument.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    targetDocument.body.appendChild(area)
    area.select()
    const ok = targetDocument.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function LocateMessageIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
    <circle cx="8" cy="8" r="4.5" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
}

function RotateLeftIcon() {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden>
    <path d="M5.2 6.8A5.7 5.7 0 1 1 4.6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <path d="M5.2 3.6v3.6h3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function RotateRightIcon() {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden>
    <path d="M14.8 6.8A5.7 5.7 0 1 0 15.4 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <path d="M14.8 3.6v3.6h-3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function ZoomOutIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
    <path d="M3.5 8h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
}

function ZoomInIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
    <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
}

export function ArkmeMediaPreviewHeader({
  meta,
  mediaKind,
  standalone,
  active,
  locating,
  counter,
  onLocate,
}: {
  meta?: ArkmeAttachmentPreviewMeta | undefined
  mediaKind: 'image' | 'video'
  standalone: boolean
  active: boolean
  locating: boolean
  counter?: { current: number; total: number } | undefined
  onLocate?: (() => void) | undefined
}) {
  useArkmeLocale()
  const sender = meta?.senderName?.trim() ?? ''
  const source = meta?.sourceLabel?.trim() ?? ''
  const formattedTime = meta?.sendAtMillis && meta.sendAtMillis > 0
    ? formatArkmeDateTime(meta.sendAtMillis, arkmeIntlLocale())
    : ''
  const hasIdentity = sender !== '' || source !== '' || formattedTime !== ''
  const hasCounter = counter !== undefined && counter.total > 1
  const hasLocate = onLocate !== undefined
  if (!hasIdentity && !hasCounter && !hasLocate) return null

  // Match iOS NativePhotoGalleryController metadata hierarchy:
  // primary = source || sender || fallback; secondary = source ? "sender · date" : date.
  const primaryText = source !== ''
    ? source
    : sender !== ''
      ? sender
      : tr(mediaKind === 'video' ? '视频' : '图片')
  const secondaryText = source !== ''
    ? [sender, formattedTime].filter(Boolean).join(' · ')
    : formattedTime

  return (
    <div
      data-arkme-preview-header="true"
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        minHeight: 38,
        padding: standalone ? '4px 12px' : '4px 42px 4px 12px',
        boxSizing: 'border-box',
        flexShrink: 0,
        background: standalone ? 'rgba(20, 21, 24, 0.96)' : 'rgba(20, 22, 24, 0.45)',
        borderBottom: standalone ? '1px solid rgba(255,255,255,.08)' : undefined,
        borderRadius: standalone ? 0 : 10,
        color: '#fff',
        zIndex: 2,
      }}
    >
      <div style={{ minWidth: 0, flex: '1 1 auto', display: 'flex', flexDirection: 'column', gap: 1 }}>
        <div
          data-arkme-preview-sender="true"
          title={secondaryText ? `${primaryText} · ${secondaryText}` : primaryText}
          style={{
            fontSize: 12,
            fontWeight: 600,
            lineHeight: '16px',
            color: 'rgba(255,255,255,.94)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {primaryText}
        </div>
        {secondaryText !== '' && (
          <div
            data-arkme-preview-timestamp="true"
            title={secondaryText}
            style={{
              fontSize: 11,
              lineHeight: '14px',
              color: 'rgba(255,255,255,.62)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {secondaryText}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        {hasCounter && (
          <span
            data-arkme-preview-counter="true"
            style={{
              fontSize: 11,
              fontVariantNumeric: 'tabular-nums',
              color: 'rgba(255,255,255,.68)',
              whiteSpace: 'nowrap',
            }}
          >
            {counter.current} / {counter.total}
          </span>
        )}
        {hasLocate && (
          <button
            type="button"
            data-arkme-preview-locate="true"
            aria-label={tr('定位到原消息')}
            title={tr('定位到原消息')}
            disabled={!active || locating}
            onClick={onLocate}
            style={{
              height: 26,
              padding: '0 9px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: '1px solid rgba(255,255,255,.16)',
              borderRadius: 999,
              background: !active || locating ? 'rgba(255,255,255,.05)' : 'rgba(255,255,255,.12)',
              color: !active || locating ? 'rgba(255,255,255,.42)' : 'rgba(255,255,255,.94)',
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 1,
              whiteSpace: 'nowrap',
              cursor: !active ? 'default' : locating ? 'progress' : 'pointer',
            }}
          >
            <LocateMessageIcon />
            <span>{locating ? tr('定位中…') : tr('定位原消息')}</span>
          </button>
        )}
      </div>
    </div>
  )
}

export function ArkmeMediaPreviewCaption({
  caption,
  expanded,
  onToggleExpanded,
  standalone,
  targetDocument,
  onNotice,
}: {
  caption: string
  expanded: boolean
  onToggleExpanded: () => void
  standalone: boolean
  targetDocument: Document
  onNotice?: ArkmeFileActionNoticeHandler | undefined
}) {
  useArkmeLocale()
  const textRef = useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = useState(false)
  const trimmed = caption.trim()

  useLayoutEffect(() => {
    const node = textRef.current
    if (!node || trimmed === '') {
      setOverflows(false)
      return
    }
    const measure = () => {
      if (!expanded) {
        const lineCount = trimmed.split('\n').length
        const measuredOverflow = node.scrollHeight > node.clientHeight + 2
        setOverflows(measuredOverflow || (node.clientHeight === 0 && (lineCount > 3 || trimmed.length > 90)))
      }
    }
    let rafId: number | undefined
    const scheduleMeasure = () => {
      const view = targetDocument.defaultView ?? globalThis.window
      if (typeof view?.requestAnimationFrame === 'function') {
        if (rafId !== undefined) view.cancelAnimationFrame(rafId)
        rafId = view.requestAnimationFrame(() => {
          rafId = undefined
          measure()
        })
      } else {
        measure()
      }
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(scheduleMeasure)
    observer?.observe(node)
    return () => {
      observer?.disconnect()
      const view = targetDocument.defaultView ?? globalThis.window
      if (rafId !== undefined) view?.cancelAnimationFrame?.(rafId)
    }
  }, [trimmed, expanded, targetDocument])

  useEffect(() => {
    if (expanded && textRef.current) textRef.current.scrollTop = 0
  }, [trimmed, expanded])

  if (trimmed === '') return null

  const copyCaption = async () => {
    const ok = await copyPreviewPlainText(trimmed, targetDocument)
    onNotice?.({ message: tr(ok ? '已复制附言' : '复制附言失败'), kind: ok ? 'success' : 'error' })
  }

  return (
    <div
      data-arkme-preview-caption="true"
      data-arkme-preview-caption-expanded={expanded ? 'true' : 'false'}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
      style={{
        flexShrink: 0,
        padding: '7px 12px',
        boxSizing: 'border-box',
        background: standalone ? 'rgba(255,255,255,.06)' : 'rgba(20, 22, 24, 0.78)',
        borderTop: '1px solid rgba(255,255,255,.08)',
        borderRadius: standalone ? 0 : 12,
        margin: standalone ? 0 : '0 12px 6px',
        color: 'rgba(255,255,255,.92)',
        zIndex: 2,
        display: 'flex',
        flexDirection: overflows || expanded ? 'column' : 'row',
        alignItems: overflows || expanded ? 'stretch' : 'center',
        gap: overflows || expanded ? 4 : 10,
      }}
    >
      <div
        ref={textRef}
        data-arkme-preview-caption-text="true"
        style={{
          flex: '1 1 auto',
          minWidth: 0,
          fontSize: 13,
          lineHeight: '19px',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          userSelect: 'text',
          ...(expanded
            ? { maxHeight: '36vh', overflowY: 'auto' as const, overscrollBehavior: 'contain' as const }
            : {
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical' as const,
                overflow: 'hidden',
              }),
        }}
      >
        {trimmed}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexShrink: 0 }}>
        {(overflows || expanded) && (
          <button
            type="button"
            data-arkme-preview-caption-toggle="true"
            aria-expanded={expanded}
            onClick={onToggleExpanded}
            style={{
              border: 0,
              padding: '2px 7px',
              borderRadius: 6,
              background: 'rgba(255,255,255,.12)',
              color: 'rgba(255,255,255,.90)',
              fontSize: 11,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {expanded ? tr('收起') : tr('展开')}
          </button>
        )}
        <button
          type="button"
          data-arkme-preview-caption-copy="true"
          aria-label={tr('复制附言')}
          title={tr('复制附言')}
          onClick={() => { void copyCaption() }}
          style={{
            border: 0,
            padding: '2px 7px',
            borderRadius: 6,
            background: 'rgba(255,255,255,.10)',
            color: 'rgba(255,255,255,.82)',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          {tr('复制附言')}
        </button>
      </div>
    </div>
  )
}

export function ArkmeMediaPreviewZoomAndRotateControls({
  scale,
  minScale,
  maxScale,
  rotation,
  disabled,
  zoomOnly = false,
  rotateOnly = false,
  onScaleChange,
  onZoomStep,
  onResetZoom,
  onRotate,
}: {
  scale: number
  minScale: number
  maxScale: number
  rotation: number
  disabled?: boolean | undefined
  zoomOnly?: boolean
  rotateOnly?: boolean
  onScaleChange: (nextScale: number) => void
  onZoomStep: (direction: 'in' | 'out') => void
  onResetZoom: () => void
  onRotate: (delta: 90 | -90) => void
}) {
  useArkmeLocale()
  const sliderValue = zoomScaleToSlider(scale, minScale, maxScale)
  const percent = Math.max(1, Math.round(scale * 100))
  const atMin = scale <= minScale + 0.001
  const atMax = scale >= maxScale - 0.001

  const zoomGroup = (
    <div
      data-arkme-preview-zoom-controls="true"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
    >
      <button
        type="button"
        aria-label={tr('缩小图片')}
        title={tr('缩小图片 (-)')}
        disabled={disabled || atMin}
        onClick={() => onZoomStep('out')}
        style={{ ...controlButtonStyle(Boolean(disabled || atMin)), width: 24, height: 24 }}
      >
        <ZoomOutIcon />
      </button>
      <input
        type="range"
        data-arkme-image-zoom-slider="true"
        aria-label={tr('缩放图片')}
        aria-valuetext={`${percent}%`}
        min={0}
        max={1000}
        step={1}
        disabled={disabled}
        value={sliderValue}
        onChange={event => {
          const raw = Number(event.currentTarget.value)
          if (Number.isFinite(raw)) onScaleChange(sliderToZoomScale(raw, minScale, maxScale))
        }}
        style={{
          width: 108,
          height: 4,
          accentColor: '#ffffff',
          cursor: disabled ? 'default' : 'pointer',
          margin: 0,
        }}
      />
      <button
        type="button"
        aria-label={tr('放大图片')}
        title={tr('放大图片 (+)')}
        disabled={disabled || atMax}
        onClick={() => onZoomStep('in')}
        style={{ ...controlButtonStyle(Boolean(disabled || atMax)), width: 24, height: 24 }}
      >
        <ZoomInIcon />
      </button>
      <button
        type="button"
        data-arkme-image-zoom-percent="true"
        aria-label={tr('重置缩放')}
        title={tr('重置为适应窗口 (0)')}
        disabled={disabled}
        onClick={onResetZoom}
        style={{
          minWidth: 42,
          height: 24,
          padding: '0 6px',
          border: 0,
          borderRadius: 999,
          background: 'rgba(255,255,255,.10)',
          color: 'rgba(255,255,255,.92)',
          fontSize: 11,
          fontVariantNumeric: 'tabular-nums',
          cursor: disabled ? 'default' : 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        {percent}%
      </button>
    </div>
  )

  const rotateGroup = (
    <div
      data-arkme-preview-rotate-controls="true"
      data-arkme-image-rotation={String(rotation)}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
    >
      <button
        type="button"
        data-arkme-image-rotate-ccw="true"
        aria-label={tr('向左旋转')}
        title={tr('向左旋转 90°（仅预览）')}
        disabled={disabled}
        onClick={() => onRotate(-90)}
        style={controlButtonStyle(Boolean(disabled))}
      >
        <RotateLeftIcon />
      </button>
      <button
        type="button"
        data-arkme-image-rotate-cw="true"
        aria-label={tr('向右旋转')}
        title={tr('向右旋转 90°（仅预览 · R）')}
        disabled={disabled}
        onClick={() => onRotate(90)}
        style={controlButtonStyle(Boolean(disabled))}
      >
        <RotateRightIcon />
      </button>
    </div>
  )

  if (zoomOnly) return zoomGroup
  if (rotateOnly) return rotateGroup
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
      {zoomGroup}
      <span aria-hidden style={{ width: 1, height: 16, background: 'rgba(255,255,255,.16)', flex: 'none' }} />
      {rotateGroup}
    </div>
  )
}
