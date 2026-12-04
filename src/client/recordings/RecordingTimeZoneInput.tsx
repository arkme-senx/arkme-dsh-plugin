import { useEffect, useState } from 'react'
import { recordingTimeZone } from '../../recording-import-time.js'
import { tr } from '../locale.js'

export function RecordingTimeZoneInput({ value, list, label, disabled, onEditing, onCommit }: {
  value: string; list: string; label: string; disabled?: boolean
  onEditing(): void; onCommit(zone: string): void
}) {
  const [draft, setDraft] = useState(value)
  const [invalid, setInvalid] = useState(false)
  useEffect(() => { setDraft(value); setInvalid(false) }, [value])
  return <input aria-label={label} list={list} value={draft} disabled={disabled}
    aria-invalid={invalid} title={invalid ? tr('请选择有效的录音来源时区') : value}
    style={{ width: 180, maxWidth: '100%', font: 'inherit', fontSize: 12, color: 'inherit', background: 'transparent', border: invalid ? '1px solid #d93025' : '1px solid currentColor', borderRadius: 4, padding: '3px 6px' }}
    onChange={event => { setDraft(event.target.value); onEditing() }}
    onBlur={() => { try { const zone = recordingTimeZone(draft); setDraft(zone); setInvalid(false); onCommit(zone) } catch { setInvalid(true) } }} />
}
