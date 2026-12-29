// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒头右侧 4 态自包含液态上传胶囊)
import { CloudArrowUp, CloudCheck, Warning } from './DeviceIcons.js'
import type { ProjectedBoxUploadDisplay } from '../../local-device/cloud-contract.js'
import { tr } from '../locale.js'

export function BoxUploadPill({ display }: { display: ProjectedBoxUploadDisplay }) {
  if (display.kind === 'hidden') return null

  if (display.kind === 'receipt') {
    return (
      <span className="arkme-case-upload-receipt" role="status">
        <CloudCheck size={14} weight="fill" aria-hidden="true" />
        <span>{tr(display.label)}</span>
      </span>
    )
  }

  if (display.kind === 'activity') {
    const pct = display.percent
    const fillPct = pct !== null ? Math.max(4, Math.min(99, pct)) : null
    const metrics = [display.volumeText, display.speedText].filter(Boolean).join(' · ')
    return (
      <div className="arkme-case-upload-capsule-wrap" role="status" aria-live="polite">
        <div
          className={`arkme-case-upload-capsule ${fillPct === null ? 'is-indeterminate' : ''}`}
          aria-label={metrics ? `${tr(display.label)} ${metrics}` : tr(display.label)}
        >
          {fillPct !== null && (
            <span
              className="arkme-case-upload-liquid"
              style={{ width: `${fillPct}%` }}
              aria-hidden="true"
            />
          )}
          <span className="arkme-case-upload-sheen" aria-hidden="true" />
          <span className="arkme-case-upload-content">
            <CloudArrowUp size={13} weight="bold" aria-hidden="true" />
            <strong>{tr(display.label)}</strong>
            {metrics && <span className="arkme-case-upload-metrics">{metrics}</span>}
          </span>
        </div>
      </div>
    )
  }

  // attention state
  return (
    <div className="arkme-case-upload-attention-wrap" role="status">
      <span className={`arkme-case-pill is-${display.tone}`}>
        {display.tone === 'warn' && <Warning size={12} aria-hidden="true" />}
        <span>{tr(display.label)}</span>
      </span>
      {display.detail && <small className="arkme-case-upload-attention-detail">{tr(display.detail)}</small>}
    </div>
  )
}
