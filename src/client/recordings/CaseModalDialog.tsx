// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：设备中心子弹窗统一容器与 Escape 隔离)
import { useEffect, type ReactNode } from 'react'
import { X } from './DeviceIcons.js'
import { tr } from '../locale.js'

export function CaseModalDialog({
  ariaLabel,
  title,
  icon,
  wide = false,
  busy = false,
  showCloseButton = true,
  onClose,
  footer,
  children,
}: {
  ariaLabel: string
  title: string
  icon?: ReactNode
  wide?: boolean
  busy?: boolean
  showCloseButton?: boolean
  onClose(): void
  footer?: ReactNode
  children: ReactNode
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Capture-phase stop guarantees Escape inside a sub-dialog NEVER closes the parent Device Center panel.
      event.stopImmediatePropagation()
      event.preventDefault()
      if (!busy) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onClose])

  return (
    <div
      className="arkme-case-modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div
        className={`arkme-case-modal${wide ? ' arkme-case-modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onClick={event => event.stopPropagation()}
      >
        <div className="arkme-case-modal-head">
          <div className="arkme-case-modal-title">
            {icon}
            <h3>{title}</h3>
          </div>
          {showCloseButton && (
            <button
              type="button"
              className="arkme-rec-icon-button"
              aria-label={tr('取消')}
              disabled={busy}
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="arkme-case-modal-body">{children}</div>
        {footer && <div className="arkme-case-modal-foot">{footer}</div>}
      </div>
    </div>
  )
}
