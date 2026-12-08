// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { CSSProperties, ReactNode } from 'react'
import { ArkmeFileIcon } from './ArkmeFileIcon.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'

export interface RichViewerShellProps {
  fileName: string
  mimeType: string
  sizeLabel: string
  standalone?: boolean | undefined
  onClose?: (() => void) | undefined
  onOpenNative?: (() => void) | undefined
  openNativeDisabled?: boolean | undefined
  openNativeBusy?: boolean | undefined
  onSave?: (() => void) | undefined
  saveDisabled?: boolean | undefined
  saveBusy?: boolean | undefined
  onOpenFolder?: (() => void) | undefined
  openFolderDisabled?: boolean | undefined
  statusMessage?: string | undefined
  errorMessage?: string | undefined
  onNotify?: ((message: string, kind: 'success' | 'error') => void) | undefined
  onBack?: (() => void) | undefined
  backLabel?: string | undefined
}

export const richToolbarButtonStyle: CSSProperties = {
  height: 28,
  padding: '0 10px',
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22))',
  background: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.08))',
  color: arkmeTheme.text,
  fontSize: 12,
  lineHeight: '26px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flex: 'none',
}

export const richToolbarActiveButtonStyle: CSSProperties = {
  ...richToolbarButtonStyle,
  border: '1px solid var(--dsw-alias-state-business-primary, #3964fe)',
  background: 'rgba(57, 100, 254, 0.14)',
  color: 'var(--dsw-alias-state-business-primary, #3964fe)',
  fontWeight: 600,
}

export function RichViewerHeader({
  props,
  subtitle,
  extraControls,
}: {
  props: RichViewerShellProps
  subtitle: string
  extraControls?: ReactNode
}) {
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      padding: '10px 14px',
      borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.18))',
      background: arkmeTheme.menu,
      flexShrink: 0,
      flexWrap: 'wrap',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 200px' }}>
        {props.onBack !== undefined && (
          <button
            type="button"
            onClick={props.onBack}
            style={{ ...richToolbarButtonStyle, padding: '0 8px' }}
          >
            ← {props.backLabel ?? tr('返回')}
          </button>
        )}
        <ArkmeFileIcon fileName={props.fileName} mimeType={props.mimeType} size={24} />
        <div style={{ minWidth: 0, flex: '1 1 auto' }}>
          <div style={{
            fontSize: 13,
            fontWeight: 600,
            color: arkmeTheme.text,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }} title={props.fileName}>
            {props.fileName}
          </div>
          <div style={{ fontSize: 11, color: arkmeTheme.tertiary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {subtitle}
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {extraControls}
        {props.onOpenNative !== undefined && !props.openNativeDisabled && (
          <button
            type="button"
            aria-label={tr('本机打开')}
            onClick={props.onOpenNative}
            disabled={props.openNativeBusy}
            style={{ ...richToolbarButtonStyle, opacity: props.openNativeBusy ? 0.6 : 1 }}
          >
            {props.openNativeBusy ? tr('正在打开…') : tr('本机打开')}
          </button>
        )}
        {props.onSave !== undefined && (
          <button
            type="button"
            aria-label={tr('另存为文件')}
            onClick={props.onSave}
            disabled={props.saveDisabled || props.saveBusy}
            style={{ ...richToolbarButtonStyle, opacity: props.saveDisabled || props.saveBusy ? 0.5 : 1 }}
          >
            {props.saveBusy ? tr('保存中…') : tr('另存为')}
          </button>
        )}
        {props.onOpenFolder !== undefined && !props.openFolderDisabled && (
          <button type="button" aria-label={tr('打开文件夹')} onClick={props.onOpenFolder} style={richToolbarButtonStyle}>
            {tr('打开文件夹')}
          </button>
        )}
        {!props.standalone && props.onClose !== undefined && (
          <button
            type="button"
            aria-label={tr('关闭文件预览')}
            onClick={props.onClose}
            style={{
              width: 28,
              height: 28,
              padding: 0,
              display: 'grid',
              placeItems: 'center',
              border: 0,
              borderRadius: 6,
              background: 'transparent',
              color: arkmeTheme.tertiary,
              cursor: 'pointer',
            }}
          >
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        )}
      </div>
    </div>
  )
}

export function RichViewerStatusBanners({
  statusMessage,
  errorMessage,
}: {
  statusMessage?: string | undefined
  errorMessage?: string | undefined
}) {
  if (!statusMessage && !errorMessage) return null
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
      padding: '6px 14px',
      borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16))',
      fontSize: 12,
      flexShrink: 0,
    }}>
      {statusMessage && <div role="status" style={{ color: arkmeTheme.tertiary }}>{statusMessage}</div>}
      {errorMessage && <div role="alert" style={{ color: 'var(--dsw-alias-state-error-primary, #dc2626)' }}>{errorMessage}</div>}
    </div>
  )
}

export async function copyPlainTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
