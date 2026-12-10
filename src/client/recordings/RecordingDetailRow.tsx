import type { ReactNode } from 'react'
import { arkmeTheme as theme } from '../arkme-theme.js'

/** Presentation only: callers retain ownership of formatting and missing values. */
export function RecordingDetailRow({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return <div style={{ position: 'relative', minWidth: 0, padding: '12px 0 12px 44px', borderBottom: `0.5px solid ${theme.border}`, overflowWrap: 'anywhere' }}>
    <dt style={{ fontSize: 13, lineHeight: 1.4, color: theme.secondary, fontWeight: 400 }}>
      <span aria-hidden="true" style={{ position: 'absolute', left: 0, top: '50%', transform: 'translateY(-50%)', width: 28, display: 'flex', justifyContent: 'center', color: theme.secondary }}>{icon}</span>
      {label}
    </dt>
    <dd style={{ margin: '4px 0 0', fontSize: 16, lineHeight: 1.5, color: theme.text, fontWeight: 400, whiteSpace: 'pre-wrap' }}>{value}</dd>
  </div>
}
