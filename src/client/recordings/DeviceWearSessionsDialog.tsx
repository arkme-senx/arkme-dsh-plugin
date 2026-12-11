import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BatteryHighIcon as BatteryHigh } from '@phosphor-icons/react/dist/csr/BatteryHigh'
import {
  normalizeFirmwareVersion,
  recordingBatteryRangeLabel,
  recordingByteSizeLabel,
  recordingCaptureEndStatusLabel,
  type DeviceWearSession,
  type DeviceWearSessionsResponse,
} from '../../recording-snapshot.js'
import { callArkme } from '../api.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { useArkmeDisplayTimeZone } from '../display-time-zone.js'
import { arkmeIntlLocale, tr } from '../locale.js'
import { withArkmeReadDeadline } from '../read-deadline.js'
import { recordingAudioDurationLabel } from './recording-audio-duration.js'

/**
 * Track-A hardware off-dock wear & battery history dialog (read-only derived
 * clustering from jotmo-audio /api/v1/audio/device-wear-sessions).
 * Excludes raw millivolts and engineering counters by design.
 */
export function DeviceWearSessionsDialog({
  accountKey,
  recorderId,
  onClose,
}: {
  accountKey: string
  recorderId?: string
  onClose(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [sessions, setSessions] = useState<DeviceWearSession[]>()
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const timeZone = useArkmeDisplayTimeZone()

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setSessions(undefined)
    setTruncated(false)
    void withArkmeReadDeadline(
      signal => callArkme<DeviceWearSessionsResponse>('recordings.wear-sessions.list', {
        accountKey,
        ...(recorderId ? { recorderId } : {}),
        days: 14,
        limit: 20,
      }, signal),
      controller.signal,
    ).then(
      res => {
        if (!controller.signal.aborted) {
          setSessions(Array.isArray(res?.sessions) ? res.sessions : [])
          setTruncated(res?.truncated === true)
        }
      },
      reason => {
        if (controller.signal.aborted) return
        setError(reason instanceof Error ? reason.message : tr('读取佩戴与续航记录失败'))
      },
    )
    return () => controller.abort()
  }, [accountKey, recorderId, attempt])

  const formatRange = (startAt: number, endAt: number) => {
    const locale = arkmeIntlLocale()
    const startDate = new Date(startAt)
    const startText = startDate.toLocaleString(locale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    })
    if (!(endAt > startAt)) return startText
    const endDate = new Date(endAt)
    const sameDay = startDate.toLocaleDateString(locale, { timeZone }) === endDate.toLocaleDateString(locale, { timeZone })
    const endText = endDate.toLocaleString(locale, sameDay
      ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }
      : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
    return `${startText} – ${endText}`
  }

  return createPortal(
    <dialog
      ref={dialog}
      aria-label={tr('佩戴与续航记录')}
      onCancel={event => { event.preventDefault(); onClose() }}
      style={{
        width: 'min(560px, calc(100vw - 32px))',
        maxHeight: 'calc(100vh - 48px)',
        boxSizing: 'border-box',
        overflow: 'auto',
        padding: 16,
        borderRadius: 14,
        border: `0.5px solid ${theme.border}`,
        background: theme.base,
        color: theme.text,
        boxShadow: theme.shadow,
      }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <BatteryHigh size={20} weight="regular" style={{ color: theme.secondary }} />
          <h2 style={{ margin: 0, fontSize: 18 }}>{tr('佩戴与续航记录')}</h2>
          <span style={{ fontSize: 12, color: theme.secondary }}>
            {recorderId ? tr('近 14 天') : tr('近 14 天 · 全部录音硬件')}
          </span>
        </div>
        <button
          type="button"
          autoFocus
          aria-label={tr('关闭佩戴与续航记录')}
          onClick={onClose}
          style={{ color: theme.text, background: 'transparent', border: 0, cursor: 'pointer', fontSize: 24 }}
        >
          ×
        </button>
      </header>

      {error && (
        <p role="alert" style={{ color: theme.danger, fontSize: 13 }}>
          {error}{' '}
          <button
            type="button"
            onClick={() => setAttempt(v => v + 1)}
            style={{
              marginLeft: 8,
              padding: '3px 10px',
              borderRadius: 6,
              border: `1px solid ${theme.border}`,
              background: theme.layer1,
              color: theme.text,
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            {tr('重试')}
          </button>
        </p>
      )}

      {!error && sessions === undefined && (
        <p style={{ color: theme.secondary, fontSize: 13, padding: '24px 0', textAlign: 'center' }}>
          {tr('正在读取…')}
        </p>
      )}

      {!error && sessions && sessions.length === 0 && (
        <div style={{ padding: '24px 12px', textAlign: 'center' }}>
          {truncated ? (
            <p style={{ margin: 0, fontSize: 13, color: theme.secondary }}>
              {tr('记录较多，仅展示最近部分')}
            </p>
          ) : (
            <>
              <p style={{ margin: '0 0 6px', fontSize: 14, color: theme.text }}>{tr('暂无佩戴与续航记录')}</p>
              <p style={{ margin: 0, fontSize: 12, color: theme.secondary }}>
                {tr('录音上传完成后，将按每次离盒佩戴自动汇总时长、电量与存储情况。')}
              </p>
            </>
          )}
        </div>
      )}

      {!error && sessions && sessions.length > 0 && (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {sessions.map((item, idx) => {
            const battery = recordingBatteryRangeLabel(item.start_battery_pct, item.end_battery_pct)
            const audioSize = item.audio_bytes > 0 ? recordingByteSizeLabel(item.audio_bytes) : undefined
            const remaining = item.remaining_storage_bytes !== undefined
              ? recordingByteSizeLabel(item.remaining_storage_bytes)
              : undefined
            const endStatusKey = recordingCaptureEndStatusLabel(item.end_status)
            const fw = normalizeFirmwareVersion(item.firmware_version)
            const shortSn = item.recorder_id ? item.recorder_id.slice(-4).toUpperCase() : ''
            const key = item.session_ids?.[0] ?? `${item.recorder_id}-${item.start_at}-${idx}`
            return (
              <li
                key={key}
                style={{
                  padding: '12px 14px',
                  borderRadius: 10,
                  border: `1px solid ${theme.borderSoft}`,
                  background: theme.layer1,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
                  <strong style={{ fontSize: 14, fontWeight: 600, color: theme.text }}>
                    {formatRange(item.start_at, item.end_at)}
                  </strong>
                  <span style={{ fontSize: 13, color: theme.secondary, fontVariantNumeric: 'tabular-nums' }}>
                    {recordingAudioDurationLabel(item.duration_ms)}
                  </span>
                </div>
                {battery && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span style={{ color: theme.secondary }}>{tr('录制电量')}</span>
                    <span style={{ color: theme.text, fontVariantNumeric: 'tabular-nums' }}>{battery}</span>
                  </div>
                )}
                {audioSize && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span style={{ color: theme.secondary }}>{tr('音频大小')}</span>
                    <span style={{ color: theme.text, fontVariantNumeric: 'tabular-nums' }}>{audioSize}</span>
                  </div>
                )}
                {remaining && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span style={{ color: theme.secondary }}>{tr('可录音空间（录制结束时）')}</span>
                    <span style={{ color: theme.text, fontVariantNumeric: 'tabular-nums' }}>{remaining}</span>
                  </div>
                )}
                {endStatusKey && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span style={{ color: theme.secondary }}>{tr('结束方式')}</span>
                    <span style={{ color: theme.text }}>{tr(endStatusKey)}</span>
                  </div>
                )}
                <div style={{ fontSize: 12, color: theme.secondary, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span>{tr('共 {count} 段录音', { count: String(item.segment_count) })}</span>
                  {shortSn && <span>· {tr('吊坠 {sn}', { sn: shortSn })}</span>}
                  {fw && <span>· {fw}</span>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {!error && sessions && sessions.length > 0 && truncated && (
        <p style={{ margin: '12px 0 0', fontSize: 12, color: theme.secondary, textAlign: 'center' }}>
          {tr('记录较多，仅展示最近部分')}
        </p>
      )}
    </dialog>,
    document.body,
  )
}
