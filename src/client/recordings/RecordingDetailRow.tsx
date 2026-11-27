import type { ReactNode } from 'react'

/** Presentation only: callers retain ownership of formatting and missing values. */
export function RecordingDetailRow({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return <div style={{ position: 'relative', minWidth: 0, padding: '12px 0 12px 44px', borderBottom: '0.5px solid #e5e5ea', overflowWrap: 'anywhere' }}>
    <dt style={{ fontSize: 13, lineHeight: 1.4, color: '#8e8e93', fontWeight: 400 }}>
      <span aria-hidden="true" style={{ position: 'absolute', left: 0, top: '50%', transform: 'translateY(-50%)', width: 28, display: 'flex', justifyContent: 'center', color: '#666666' }}>{icon}</span>
      {label}
    </dt>
    <dd style={{ margin: '4px 0 0', fontSize: 16, lineHeight: 1.5, color: '#1c1c1e', fontWeight: 400, whiteSpace: 'pre-wrap' }}>{value}</dd>
  </div>
}
