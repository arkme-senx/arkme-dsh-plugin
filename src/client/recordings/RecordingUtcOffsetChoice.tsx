import { recordingWallClockCandidates } from '../../recording-import-time.js'
import { recordingBatchOffset } from '../../recording-time.js'
import { tr } from '../locale.js'

export function RecordingUtcOffsetChoice({ value, timeZone, offsetMinutes, label, disabled, onChange }: {
  value: string; timeZone: string; offsetMinutes?: number | undefined; label: string; disabled?: boolean
  onChange(value: number | undefined): void
}) {
  const candidates = recordingWallClockCandidates(value, timeZone)
  if (candidates.length < 2) return null
  return <select aria-label={label} disabled={disabled} value={offsetMinutes ?? ''} onChange={event => onChange(event.target.value === '' ? undefined : Number(event.target.value))}>
    <option value="">{tr('请选择 UTC 偏移')}</option>
    {candidates.map(at => {
      const offset = recordingBatchOffset(at, timeZone) / 60_000
      return <option key={at} value={offset}>UTC{offset < 0 ? '−' : '+'}{String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:{String(Math.abs(offset) % 60).padStart(2, '0')}</option>
    })}
  </select>
}
