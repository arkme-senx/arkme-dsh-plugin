import { CircleNotch } from '@phosphor-icons/react/CircleNotch'
import type { CSSProperties, ReactNode, Ref } from 'react'
import { ArkmeReadReceiptIcon } from './ArkmeReadReceiptIcon.js'
import { readReceiptStyles as styles } from './ArkmeReadReceiptPanel.js'
import { arkmeTheme } from './arkme-theme.js'
import { useDelayedSendingSpinner } from './sending-spinner-delay.js'

export const readReceiptLineStyle: CSSProperties = {
  maxWidth: '100%', minWidth: 0, display: 'flex', alignItems: 'flex-end',
}

/** Shared accessory geometry and interaction; receipt truth belongs to the caller. */
export function ArkmeReadReceiptControl({ state, status, count, tone, label, sendingKey, sendingStartedAtMillis, onClick, onEscape, hostRef, buttonRef, children, placement = 'before' }: {
  state: 'unread' | 'all-read' | 'partial-read' | 'count' | 'error' | 'placeholder' | 'sending'
  status?: string; count?: number; label: string; sendingKey?: string; sendingStartedAtMillis?: number
  onClick?: () => void; onEscape?: () => void
  /** Team counts and external-contact status are independent; color identifies the latter. */
  tone?: 'neutral' | 'info'
  placement?: 'before' | 'after'
  hostRef?: Ref<HTMLSpanElement>; buttonRef?: Ref<HTMLButtonElement>; children?: ReactNode
}) {
  const showSendingSpinner = useDelayedSendingSpinner(state === 'sending', sendingKey, sendingStartedAtMillis)
  const boundedCount = count === undefined ? undefined : Math.min(999, Math.max(0, count))
  const toneStyle: CSSProperties = tone ? { color: tone === 'info' ? arkmeTheme.info : arkmeTheme.caption, opacity: tone === 'info' ? 0.5 : 0.8 } : {}
  const statusStyle: CSSProperties = { ...styles.status, ...(placement === 'after' ? { padding: '0 0 0 6px', justifyContent: 'flex-start' } : {}) }
  if (state === 'sending') {
    const sendingSlotStyle: CSSProperties = { ...statusStyle, alignSelf: 'center', alignItems: 'center', flex: 'none', height: 14 }
    if (!showSendingSpinner) {
      return <span aria-hidden style={sendingSlotStyle} />
    }
    return <span role="img" aria-label={label} style={sendingSlotStyle}>
      <CircleNotch size={14} aria-hidden className="arkme-message-send-spinner" data-arkme-message-send-loading />
    </span>
  }
  const indicator = state === 'all-read' || state === 'partial-read' || state === 'count'
    ? <span style={styles.indicator} data-arkme-read-receipt-indicator={state} data-arkme-read-receipt-tone={tone}>
        <ArkmeReadReceiptIcon checked={state === 'all-read'} style={{ ...styles.indicatorIcon, ...toneStyle }} />
        {boundedCount !== undefined && <span style={{ ...styles.indicatorCount, ...toneStyle, fontSize: boundedCount > 99 ? 4.5 : 7 }}>{boundedCount}</span>}
      </span>
    : <span style={state === 'unread' ? styles.unreadDot : state === 'error' ? styles.failureDot : styles.placeholder} data-arkme-read-receipt-indicator={state} />
  return <span ref={hostRef} style={styles.root} data-arkme-read-receipt={status}>
    {onClick ? <button ref={buttonRef} type="button" style={{ ...statusStyle, ...styles.interactive }} aria-label={label}
      onClick={onClick} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && onEscape) { event.stopPropagation(); onEscape() } }}
    >{indicator}</button> : <span style={statusStyle} aria-label={label}>{indicator}</span>}
    {children}
  </span>
}
