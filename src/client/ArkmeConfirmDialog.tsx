import { tr, useArkmeLocale } from './locale.js'
import {
  useEffect, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { arkmeTheme } from './arkme-theme.js'

const styles = {
  backdrop: {
    position: 'fixed', inset: 0, zIndex: 10_300, display: 'grid', placeItems: 'center', padding: 16,
    boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(19, 22, 26, 0.34))',
    backdropFilter: 'var(--dsw-mask-blur, blur(2px))', WebkitBackdropFilter: 'var(--dsw-mask-blur, blur(2px))',
  },
  dialog: {
    width: 'min(420px, 100%)', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', boxSizing: 'border-box',
    border: `1px solid ${arkmeTheme.border}`, borderRadius: 14, padding: 22,
    background: arkmeTheme.base, color: arkmeTheme.text, boxShadow: arkmeTheme.shadow,
  },
  title: { margin: 0, fontSize: 18, lineHeight: '25px', fontWeight: 650 },
  description: { margin: '10px 0 0', color: arkmeTheme.secondary, fontSize: 13, lineHeight: '21px' },
  preview: {
    margin: '16px 0 0', padding: '10px 12px', borderRadius: 10, background: arkmeTheme.layer1,
    color: arkmeTheme.secondary, fontSize: 12, lineHeight: '18px', overflow: 'hidden',
    whiteSpace: 'nowrap', textOverflow: 'ellipsis',
  },
  error: {
    marginTop: 12, padding: '9px 11px', borderRadius: 8, background: arkmeTheme.dangerSoft,
    color: arkmeTheme.danger, fontSize: 12, lineHeight: '18px',
  },
  footer: { display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22 },
  button: {
    minWidth: 82, height: 36, padding: '0 16px', border: `1px solid ${arkmeTheme.border}`,
    borderRadius: 9, background: arkmeTheme.elevated, color: arkmeTheme.text,
    cursor: 'pointer', font: 'inherit', fontSize: 13,
  },
  primary: { borderColor: 'transparent', background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction },
  danger: { borderColor: 'transparent', background: arkmeTheme.danger, color: arkmeTheme.onPrimaryAction },
  disabled: { cursor: 'not-allowed', opacity: .45 },
} satisfies Record<string, CSSProperties>

export function ArkmeConfirmDialogPreview({ children, title }: { children: ReactNode; title?: string }) {
  return <p style={styles.preview} title={title}>{children}</p>
}

type ArkmeDialogProps = {
  titleId: string
  title: string
  dialogStyle?: CSSProperties
  children?: ReactNode
  error?: string
  busy: boolean
  closeWhileBusy?: boolean
  sensitive?: boolean
  cancelLabel?: string
  onClose: () => void
} & ({
  layout: 'picker'
} | {
  layout?: 'confirm'
  description: ReactNode
  confirmLabel: string
  busyLabel: string
  confirmTone?: 'primary' | 'danger'
  confirmDisabled?: boolean
  footerLeading?: ReactNode
  onConfirm: () => void
})

export function ArkmeConfirmDialog(props: ArkmeDialogProps) {
  useArkmeLocale()
  const closeDisabled = props.busy && !props.closeWhileBusy
  const dialogRef = useRef<HTMLElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement>()

  useEffect(() => {
    if (typeof document === 'undefined') return
    previousFocusRef.current = typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined
    const initialFocus = cancelRef.current ?? dialogRef.current
    initialFocus?.focus({ preventScroll: true })
    const dialog = dialogRef.current
    return () => {
      const previousFocus = previousFocusRef.current
      const active = document.activeElement
      // A completed action may deliberately focus its destination before cleanup.
      if (previousFocus?.isConnected === true && (active === document.body || active === null || dialog?.contains(active))) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || closeDisabled) return
      event.preventDefault()
      props.onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [closeDisabled, props.onClose])

  useEffect(() => {
    // Disabling both footer buttons can move browser focus to the document body.
    // Retain keyboard ownership while an in-flight write cannot be dismissed.
    if (closeDisabled) dialogRef.current?.focus({ preventScroll: true })
  }, [closeDisabled])

  const trapFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    // The focused modal owns Escape, including while saving. Do not let the
    // same event dismiss a containing settings panel through its document listener.
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (!closeDisabled) props.onClose()
      return
    }
    if (event.key !== 'Tab' || typeof document === 'undefined') return
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [href], [tabindex]:not([tabindex="-1"])',
    )
    if (focusable === undefined || focusable.length === 0) {
      event.preventDefault()
      dialogRef.current?.focus({ preventScroll: true })
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  const dialog = <div
    style={styles.backdrop}
    role="presentation"
    data-arkme-confirm-dialog-backdrop="true"
    {...(props.sensitive ? { 'data-sensitive': 'true', 'data-sentry-block': 'true' } : {})}
    onMouseDown={event => {
      if (event.target === event.currentTarget && !closeDisabled) props.onClose()
    }}
  >
    <section
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={props.titleId}
      tabIndex={-1}
      aria-busy={props.busy || undefined}
      data-arkme-confirm-dialog="true"
      style={{ ...styles.dialog, ...(props.layout === 'picker' ? { width: 'min(440px, 100%)', padding: 0, borderRadius: 12 } : {}), ...props.dialogStyle }}
      onKeyDown={trapFocus}
    >
      {props.layout === 'picker' && <h2 id={props.titleId} style={{ position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{props.title}</h2>}
      {props.layout !== 'picker' && <><h2 id={props.titleId} style={styles.title}>{props.title}</h2>
      <p style={styles.description}>{props.description}</p></>}
      {props.children}
      {props.error === undefined || props.error === '' ? null : <div role="alert" style={styles.error}>{props.error}</div>}
      {props.layout !== 'picker' && <footer style={props.footerLeading === undefined ? styles.footer : { ...styles.footer, justifyContent: 'space-between', alignItems: 'center' }}>
        {props.footerLeading === undefined ? null : <div>{props.footerLeading}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button data-arkme-feedback="neutral" ref={cancelRef} type="button" style={{ ...styles.button, ...(closeDisabled ? styles.disabled : {}) }} disabled={closeDisabled} onClick={props.onClose}>{props.cancelLabel ?? tr("取消")}</button>
          <button data-arkme-feedback="primary"
            type="button"
            style={{ ...styles.button, ...styles[props.confirmTone ?? 'primary'], ...(props.busy || props.confirmDisabled ? styles.disabled : {}) }}
            disabled={props.busy || props.confirmDisabled}
            onClick={props.onConfirm}
          >{props.busy ? props.busyLabel : props.confirmLabel}</button>
        </div>
      </footer>}
    </section>
  </div>
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}
