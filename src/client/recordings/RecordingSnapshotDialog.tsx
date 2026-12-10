import { MapPinIcon as MapPin } from '@phosphor-icons/react/dist/csr/MapPin'
import { MicrophoneIcon as Microphone } from '@phosphor-icons/react/dist/csr/Microphone'
import { PlayIcon as Play } from '@phosphor-icons/react/dist/csr/Play'
import { StopIcon as Stop } from '@phosphor-icons/react/dist/csr/Stop'
import { CloudArrowUpIcon as CloudArrowUp } from '@phosphor-icons/react/dist/csr/CloudArrowUp'
import { ClockIcon as Clock } from '@phosphor-icons/react/dist/csr/Clock'
import { StackIcon as Stack } from '@phosphor-icons/react/dist/csr/Stack'
import { CheckCircleIcon as CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle'
import { FileTextIcon as FileText } from '@phosphor-icons/react/dist/csr/FileText'
import { BatteryHighIcon as BatteryHigh } from '@phosphor-icons/react/dist/csr/BatteryHigh'
import { CloudIcon as Cloud } from '@phosphor-icons/react/dist/csr/Cloud'
import { TimerIcon as Timer } from '@phosphor-icons/react/dist/csr/Timer'
import { RecordingDetailRow } from './RecordingDetailRow.js'
import { OriginKindIcon } from './RecordingOriginBadge.js'
import mapCss from '../location-quick-view.css?inline'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  normalizeFirmwareVersion,
  recordingBatteryRangeLabel,
  recordingByteSizeLabel,
  recordingCaptureEndStatusLabel,
  recordingDeviceLabel,
  type RecordingSnapshot,
  type RecordingUploadLocation,
} from '../../recording-snapshot.js'
import { distinctOriginSourceTag, localizedOriginDisplayName, originProvenanceLabel, originUploadChannelLabel } from './recording-origin-presentation.js'
import { recordingFileStatusLabel, type RecordingFile } from './recording-day-files.js'
import { recordingDisplayName } from './recording-display-name.js'
import { recordingAudioDurationLabel } from './recording-audio-duration.js'
import { callArkme, localRecordingSnapshot } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { arkmeIntlLocale, tr } from '../locale.js'
import { useArkmeDisplayTimeZone } from '../display-time-zone.js'
import { withArkmeReadDeadline } from '../read-deadline.js'
import { ArkmeLocationSearchMap } from '../ArkmeLocationSearchMap.js'

export function recordingLocationStatus(location?: RecordingUploadLocation): string {
  if (!location) return '未记录'
  return { available: '已采集', denied: '未获得定位权限', disabled: '系统定位未开启', unsupported: '当前环境不支持定位', timeout: '定位超时', failed: '定位失败', interrupted: '定位已中断' }[location.status] ?? '未记录'
}

export function RecordingSnapshotDialog({ file, accountKey, onClose }: { file: RecordingFile; accountKey: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<RecordingSnapshot>()
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0)
  const timeZone = useArkmeDisplayTimeZone()
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => { element?.close() } }, [])
  useEffect(() => {
    const controller = new AbortController(); setError(''); setData(undefined)
    void withArkmeReadDeadline(signal => callArkme<RecordingSnapshot>('recordings.snapshot.get', { accountKey,
      ...('sessionRef' in file ? { sessionRef: file.sessionRef } : { importRef: file.importRef }),
    }, signal), controller.signal).then(setData, reason => {
      if (controller.signal.aborted) return
      if (reason && typeof reason === 'object' && reason.code === 'recording-snapshot-pending') {
        setData('importRef' in file ? localRecordingSnapshot(file.importRef, accountKey) ?? {} : {})
      } else setError(reason instanceof Error ? reason.message : tr('读取录音详情失败'))
    })
    return () => controller.abort()
  }, [file, accountKey, attempt])
  const instant = (value?: number) => value && Number.isFinite(value) ? new Date(value).toLocaleString(arkmeIntlLocale(), { timeZone }) : tr('未记录')
  const location = data?.upload_location
  const validPoint = location?.status === 'available' && Number.isFinite(location.latitude) && Number.isFinite(location.longitude) && Math.abs(location.latitude!) <= 90 && Math.abs(location.longitude!) <= 180
  const latitude = location?.latitude ?? 0, longitude = location?.longitude ?? 0
  const isHardware = data?.ingest_origin === 2
  const recordingKindLabel = data?.recording_kind === 1 ? tr('手动录音') : data?.recording_kind === 2 ? tr('全天候录音') : data?.recording_kind === 3 ? tr('文件导入') : undefined
  const fallbackSource = isHardware ? tr('录音硬件') : recordingKindLabel ?? (data?.recording_device?.platform === 'desktop' ? tr('桌面录音') : data?.recording_device?.platform === 'ios' ? tr('iOS 录音') : data?.source === 2 ? tr('上传音频') : tr('未记录'))
  const startAt = data?.start_at ?? file.startAtMillis
  const delivery = 'delivery' in file ? file.delivery : undefined
  const endCandidate = data?.end_at && data.end_at > startAt + 1 ? data.end_at
    : delivery ? delivery.displayEndAt : file.durationMillis > 0 ? file.endAtMillis : undefined
  const endAt = endCandidate && endCandidate > startAt + 1 ? endCandidate : undefined
  const durationCandidate = data?.duration && data.duration > 0 ? data.duration
    : delivery ? (delivery.durationFinal ? delivery.audioDurationMs : null) : file.durationMillis
  const duration = durationCandidate && Number.isFinite(durationCandidate) && durationCandidate > 0 ? durationCandidate : undefined
  const uploadStatus = data?.status === 'uploaded' ? tr('上传完成') : data?.status === 'uploading' ? tr('正在上传')
    : ['preparing', 'paused', 'uploading', 'failed', 'cancelled', 'incomplete'].includes(file.status) ? tr(recordingFileStatusLabel(file)) : tr('尚未确认上传完成')
  const origin = data?.origin ?? ('origin' in file ? file.origin : undefined)
  const localSourceTag = 'importRef' in file ? file.sourceTag?.trim() || undefined : undefined
  const isImportFallback = !origin && (data?.recording_device?.upload_channel === 'pc_import' || data?.recording_device?.upload_channel === 'mobile_import' || localSourceTag !== undefined)
  const isCaptureDevice = origin
    ? (origin.originKind === 'pendant' || origin.originKind === 'legacy_hardware' || origin.originKind === 'desktop_mic' || origin.originKind === 'mobile_mic')
    : (Boolean(data?.recording_device) && !isImportFallback)
  const originRowIcon = origin
    ? <OriginKindIcon kind={origin.originKind} size={22} />
    : isImportFallback
      ? <OriginKindIcon kind="manual_import" size={22} />
      : isCaptureDevice
        ? <Microphone size={22} weight="regular" />
        : <OriginKindIcon kind="legacy_unknown" size={22} />
  const ownerSerial = origin?.originKind === 'pendant' ? data?.recording_device?.serial_number?.trim() : undefined
  const ownerFw = (origin?.originKind === 'pendant' || origin?.originKind === 'legacy_hardware')
    ? normalizeFirmwareVersion(data?.recording_device?.firmware_version)
    : undefined
  const extraTag = origin ? distinctOriginSourceTag(origin) : undefined
  const localizedOriginName = origin ? localizedOriginDisplayName(origin) : undefined
  const deviceLabel = origin
    ? `${localizedOriginName}${ownerSerial && !localizedOriginName!.includes(ownerSerial) ? ` (${ownerSerial})` : ''}${ownerFw && !localizedOriginName!.includes(ownerFw) ? ` · ${ownerFw}` : ''}${extraTag ? ` · ${extraTag}` : ''}`
    : localSourceTag
      ? localSourceTag
      : data?.recording_device?.upload_channel === 'pc_import'
        ? tr('PC 手动上传')
        : data?.recording_device?.upload_channel === 'mobile_import'
          ? tr('手机手动导入')
          : recordingDeviceLabel(data?.recording_device, tr('未记录'))
  const sourceParts: string[] = []
  if (origin) {
    sourceParts.push(`${originUploadChannelLabel(origin.uploadChannel)} · ${originProvenanceLabel(origin.provenance)}`)
    // Legacy/old-client FileUpload sessions defaulted recording_kind=2 for billing;
    // never append contradictory "全天候录音" alongside a manual_import origin.
    const isContradictoryDefaultAllDay = origin.originKind === 'manual_import' && data?.recording_kind === 2
    if (!isContradictoryDefaultAllDay && recordingKindLabel) {
      sourceParts.push(recordingKindLabel)
    }
  } else {
    sourceParts.push(fallbackSource)
  }
  const sourceDetail = sourceParts.join(' · ')

  const audioSizeText = data?.audio_bytes && data.audio_bytes > 0 ? recordingByteSizeLabel(data.audio_bytes) : undefined
  const telemetry = isHardware ? data?.capture_telemetry : undefined
  const batteryText = telemetry ? recordingBatteryRangeLabel(telemetry.start_battery_pct, telemetry.end_battery_pct) : undefined
  const remainingStorageText = telemetry?.remaining_storage_bytes !== undefined
    ? recordingByteSizeLabel(telemetry.remaining_storage_bytes)
    : undefined
  const endStatusKey = telemetry ? recordingCaptureEndStatusLabel(telemetry.end_status) : undefined
  const wear = telemetry?.wear_context && telemetry.wear_context.segment_count > 1 ? telemetry.wear_context : undefined
  const wearSummary = wear ? [
    tr('第 {index}/{count} 段', { index: String(wear.segment_index), count: String(wear.segment_count) }),
    tr('共 {duration}', { duration: recordingAudioDurationLabel(wear.total_duration_ms) }),
    recordingBatteryRangeLabel(wear.start_battery_pct, wear.end_battery_pct),
  ].filter(Boolean).join(' · ') : undefined

  const rows: Array<{ label: string; value: string; icon: ReactNode }> = [
    { label: tr('上传地点'), value: validPoint ? location?.address || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}` : tr(recordingLocationStatus(location)), icon: <MapPin size={22} weight="regular" /> },
    { label: tr(isCaptureDevice ? '录音设备' : '录音来源'), value: deviceLabel, icon: originRowIcon },
    { label: tr('录音开始时间'), value: instant(startAt), icon: <Play size={22} weight="regular" /> },
    { label: tr('录音结束时间'), value: instant(endAt), icon: <Stop size={22} weight="regular" /> },
    { label: tr('完成上传'), value: instant(data?.upload_completed_at), icon: <CloudArrowUp size={22} weight="regular" /> },
    { label: tr('时长'), value: duration === undefined ? tr('未记录') : recordingAudioDurationLabel(duration), icon: <Clock size={22} weight="regular" /> },
    ...(audioSizeText ? [{ label: tr('音频大小'), value: audioSizeText, icon: <FileText size={22} weight="regular" /> }] : []),
    ...(batteryText ? [{ label: tr('录制电量'), value: batteryText, icon: <BatteryHigh size={22} weight="regular" /> }] : []),
    ...(remainingStorageText ? [{ label: tr('可录音空间（录制结束时）'), value: remainingStorageText, icon: <Cloud size={22} weight="regular" /> }] : []),
    ...(endStatusKey ? [{ label: tr('结束方式'), value: tr(endStatusKey), icon: <CheckCircle size={22} weight="regular" /> }] : []),
    ...(wearSummary ? [{ label: tr('所属连续佩戴'), value: wearSummary, icon: <Timer size={22} weight="regular" /> }] : []),
    { label: tr('来源'), value: sourceDetail, icon: <Stack size={22} weight="regular" /> },
    { label: tr('上传状态'), value: uploadStatus, icon: <CheckCircle size={22} weight="regular" /> },
  ]
  return createPortal(<dialog ref={dialog} aria-label={tr('录音详情')} onCancel={event => { event.preventDefault(); onClose() }} style={{ width: 'min(560px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 48px)', boxSizing: 'border-box', overflow: 'auto', padding: 16, borderRadius: 14, border: `0.5px solid ${theme.border}`, background: theme.base, color: theme.text, boxShadow: theme.shadow }}>
    <style>{mapCss}</style>
    <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}><h2 style={{ margin: 0, fontSize: 18 }}>{tr('录音详情')}</h2><button type="button" autoFocus aria-label={tr('关闭录音详情')} onClick={onClose} style={{ color: theme.text, background: 'transparent', border: 0, cursor: 'pointer', fontSize: 24 }}>×</button></header>
    <p style={{ color: theme.secondary, overflowWrap: 'anywhere' }}>{recordingDisplayName(file)}</p>
    <div className="arkme-location-view" style={{ minHeight: 220, height: 220, position: 'relative', overflow: 'hidden', borderRadius: 12, background: theme.layer1, display: 'grid', placeItems: 'center' }}>
      {validPoint ? <ArkmeLocationSearchMap account={`${accountKey}:recording:${'sessionRef' in file ? file.sessionRef : file.importRef}`} browserAk={arkmeAuthStore.getSnapshot().config?.baiduMapBrowserAk ?? ''} scope={`recording:${'sessionRef' in file ? file.sessionRef : file.importRef}`} allowLocate={false} markerStyle="pin"
        markers={[{ key: 'upload', latitude, longitude, count: 1, source: 'my_sent', label: tr('上传地点'), preview: location?.address ?? '' }]} selectedKey="upload"
        initialViewport={{ bounds: { swLat: Math.max(-90, latitude - 0.005), neLat: Math.min(90, latitude + 0.005), swLon: Math.max(-180, longitude - 0.005), neLon: Math.min(180, longitude + 0.005) }, zoom: 15 }} onViewport={() => {}} onSelect={() => {}} />
        : <span style={{ color: theme.secondary }}>{tr(data ? recordingLocationStatus(location) : error ? '未记录' : '正在读取…')}</span>}
    </div>
    {error && <p role="alert" style={{ color: theme.danger }}>{error} <button type="button" onClick={() => setAttempt(value => value + 1)}>{tr('重试')}</button></p>}
    <dl style={{ margin: '16px 0 0' }}>{rows.map(({ label, value, icon }) => (
      <RecordingDetailRow key={label} icon={icon} label={label} value={value} />
    ))}</dl>
    <p style={{ marginBottom: 0, color: theme.secondary, fontSize: 12 }}>{tr('时区：{timeZone}', { timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone })}</p>
  </dialog>, document.body)
}
