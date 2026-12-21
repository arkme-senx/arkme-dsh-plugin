// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1
import { formatArkmeDateTime } from './display-time-zone.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from './locale.js'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BatteryHighIcon as BatteryHigh } from '@phosphor-icons/react/dist/csr/BatteryHigh'
import { CalendarBlankIcon as CalendarBlank } from '@phosphor-icons/react/dist/csr/CalendarBlank'
import { CloudIcon as Cloud } from '@phosphor-icons/react/dist/csr/Cloud'
import { CloudArrowUpIcon as CloudArrowUp } from '@phosphor-icons/react/dist/csr/CloudArrowUp'
import { ClockIcon as Clock } from '@phosphor-icons/react/dist/csr/Clock'
import { DesktopIcon as Desktop } from '@phosphor-icons/react/dist/csr/Desktop'
import { EarIcon as Ear } from '@phosphor-icons/react/dist/csr/Ear'
import { GlobeIcon as Globe } from '@phosphor-icons/react/dist/csr/Globe'
import { MapPinIcon as MapPin } from '@phosphor-icons/react/dist/csr/MapPin'
import { MountainsIcon as Mountains } from '@phosphor-icons/react/dist/csr/Mountains'
import { PersonSimpleWalkIcon as PersonSimpleWalk } from '@phosphor-icons/react/dist/csr/PersonSimpleWalk'
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X'
import type { ArkmeBackgroundSoundEligibilityReason, ArkmeMessageSnapshotDetail, ArkmeTimelineItem } from '../types.js'
import type { ArkmeMicrophonePermissionState } from './record-input-capture.js'
import { arkmeTheme } from './arkme-theme.js'
import { ArkmeVoiceContent, arkmeVoiceMediaUrl } from './ArkmeVoiceContent.js'

const styles = {
  backdrop: { position: 'fixed', inset: 0, zIndex: 10_200, display: 'grid', placeItems: 'center', padding: 24, boxSizing: 'border-box', background: 'rgba(18, 20, 24, .36)', backdropFilter: 'blur(2px)', WebkitBackdropFilter: 'blur(2px)' },
  dialog: { position: 'relative', width: 'min(420px, 100%)', maxHeight: '86vh', overflow: 'auto', border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 12, background: arkmeTheme.base, color: arkmeTheme.text, boxShadow: '0 22px 64px rgba(20, 23, 31, .22)' },
  body: { padding: '28px 16px 20px' },
  close: { position: 'absolute', top: 10, right: 10, width: 32, height: 32, display: 'grid', placeItems: 'center', padding: 0, border: 0, borderRadius: 8, background: 'transparent', color: arkmeTheme.text, cursor: 'pointer' },
  preview: { minHeight: 28, margin: 0, paddingRight: 32, overflow: 'hidden', color: arkmeTheme.text, fontSize: 16, lineHeight: '25px', fontWeight: 600, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  stats: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10, marginTop: 18 },
  stat: { minHeight: 74, display: 'grid', alignContent: 'center', justifyItems: 'center', gap: 4, borderRadius: 12, background: arkmeTheme.subtle },
  statLabel: { color: arkmeTheme.secondary, fontSize: 12, lineHeight: '18px' },
  statValue: { color: arkmeTheme.text, fontSize: 17, lineHeight: '22px', fontWeight: 650, fontVariantNumeric: 'tabular-nums' },
  location: { minHeight: 42, display: 'flex', alignItems: 'center', gap: 9, marginTop: 14, padding: '0 12px', borderRadius: 12, background: arkmeTheme.subtle, color: arkmeTheme.secondary },
  locationText: { minWidth: 0, overflow: 'hidden', fontSize: 13, lineHeight: '18px', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  rows: { display: 'grid', gap: 1, marginTop: 19 },
  row: { minHeight: 39, display: 'flex', alignItems: 'center', gap: 10, padding: '0 2px', color: arkmeTheme.secondary },
  icon: { width: 20, flex: 'none', display: 'grid', placeItems: 'center', color: arkmeTheme.secondary, fontSize: 18, lineHeight: 1 },
  rowLabel: { flex: 'none', fontSize: 14, lineHeight: '20px' },
  rowValue: { minWidth: 0, flex: 1, overflow: 'hidden', color: arkmeTheme.text, fontSize: 14, lineHeight: '20px', textAlign: 'right', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  enabled: { color: arkmeTheme.success },
  loading: { margin: '9px 0 -3px 30px', color: arkmeTheme.secondary, fontSize: 12, lineHeight: '18px' },
  error: { marginTop: 18, padding: '12px 14px', borderRadius: 12, background: arkmeTheme.dangerSoft, color: arkmeTheme.danger, fontSize: 14, lineHeight: '21px' },
  backgroundAction: { marginLeft: 8, padding: 0, border: 0, background: 'transparent', color: arkmeTheme.success, cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: '20px' },
  backgroundPlayer: { minWidth: 0, display: 'flex', justifyContent: 'flex-end', color: arkmeTheme.text },
  backgroundStatus: { display: 'inline-flex', alignItems: 'center', gap: 6, color: arkmeTheme.secondary },
  backgroundWaveform: { height: 20, display: 'inline-flex', alignItems: 'center', gap: 3, color: arkmeTheme.secondary, verticalAlign: 'middle' },
  backgroundWaveformBar: { width: 2, minWidth: 2, borderRadius: 2, background: 'currentColor' },
} as const

function epochMillis(value: number): number { return Number.isFinite(value) && value > 0 ? value < 100_000_000_000 ? value * 1000 : value : 0 }
function sentAtLabel(value: number, explicitMillis = false): string {
  const timestamp = explicitMillis ? (Number.isFinite(value) && value > 0 ? value : 0) : epochMillis(value)
  if (timestamp === 0) return tr("未记录")
  return formatArkmeDateTime(timestamp, arkmeIntlLocale(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}
export function arkmeMessageSnapshotDurationLabel(value: number): string {
  const seconds = Math.max(0, Math.floor(value / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}
export function arkmeCanOpenMessageSnapshot(item: ArkmeTimelineItem): boolean {
  return item.isMe && (item.messageActionRef?.trim() ?? '') !== '' && item.forwardRecords === undefined && item.sharedRecording === undefined
}
function detailTimeLabel(value: number | undefined): string { return value === undefined ? tr("未记录") : sentAtLabel(value, true) }
function numberLabel(value: number | undefined, suffix = ''): string { return value === undefined ? tr("未记录") : `${String(Math.round(value * 10) / 10)}${suffix}` }
function batteryLabel(context: ArkmeMessageSnapshotDetail['captureContext']): string {
  if (context?.electric === undefined) return tr("未记录")
  return `${String(context.electric)}%${context.charge === 1 ? tr("（充电中）") : context.charge === 3 ? tr("（暂停充电）") : ''}`
}
function locationDetailLabel(location: ArkmeTimelineItem['locationCapture']): string | undefined {
  if (location === undefined) return undefined
  const coordinates = `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`
  return location.accuracyMeters === undefined ? tr("已记录位置（{v0}）", { v0: coordinates }) : tr("已记录位置（{v0}，±{v1}m）", { v0: coordinates, v1: String(Math.round(location.accuracyMeters)) })
}
function SnapshotGlyph({ children }: { children: ReactNode }) { return <span aria-hidden style={styles.icon}>{children}</span> }

/** Equally samples the full recording and maps it onto the desktop 1–20px waveform. */
export function arkmeMessageSnapshotWaveformHeights(amplitudes: readonly number[]): number[] {
  if (amplitudes.length === 0) return []
  const count = Math.min(30, amplitudes.length)
  const samples = Array.from({ length: count }, (_, index) => {
    const sourceIndex = count === 1 ? 0 : Math.round(index * (amplitudes.length - 1) / (count - 1))
    const value = amplitudes[sourceIndex] ?? 0
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
  })
  const peak = Math.max(...samples)
  return samples.map(value => peak === 0 ? 1 : Math.max(1, Math.min(20, Math.round(value / peak * 20))))
}

function SnapshotBackgroundWaveform({ amplitudes }: { amplitudes: readonly number[] }) {
  return <span style={styles.backgroundWaveform} aria-hidden data-arkme-snapshot-waveform="true">
    {arkmeMessageSnapshotWaveformHeights(amplitudes).map((height, index) => <i key={index} style={{ ...styles.backgroundWaveformBar, height }} data-arkme-snapshot-waveform-bar="true" />)}
  </span>
}

type SnapshotContentProps = {
  item?: ArkmeTimelineItem
  detail?: ArkmeMessageSnapshotDetail
  previewText?: string
  metadataUnavailable?: string | undefined
  createdAtMillis?: number | undefined
  recalledAtMillis?: number | undefined
  historical?: boolean
  loading?: boolean
  loadError?: string
  backgroundSoundEnabled?: boolean
  backgroundSoundSupported?: boolean
  backgroundSoundEligibilityReason?: ArkmeBackgroundSoundEligibilityReason
  backgroundSoundMicrophonePermission?: ArkmeMicrophonePermissionState
  onEnableBackgroundSound?: () => void
  onAuthorizeBackgroundSound?: () => void
  onRetry?: () => void
}

export function ArkmeMessageSnapshotDialogContent({ item, detail, previewText, metadataUnavailable, createdAtMillis, recalledAtMillis,
  historical = false, loading = false, loadError, backgroundSoundEnabled = false, backgroundSoundSupported = true,
  backgroundSoundEligibilityReason = 'eligible', backgroundSoundMicrophonePermission = 'granted',
  onEnableBackgroundSound, onAuthorizeBackgroundSound, onRetry }: SnapshotContentProps) {
  const recordedText = detail?.textContent.trim() || item?.textContent.trim() || item?.title.trim() || ''
  const text = recordedText || tr('暂无内容')
  const error = loadError?.trim()
  if (error !== undefined && error !== '') return <>
    {(item || previewText) && <p style={styles.preview}><ArkmeRichText text={previewText ?? text} presentation="preview" /></p>}
    <div role="alert" style={styles.error}>{tr("快记详情未加载成功：")}{error}{onRetry && <button type="button" onClick={onRetry}>{tr("重试")}</button>}</div>
  </>
  if (!item) return <p role="status" style={styles.preview}>
    {loading ? tr('正在读取快记') : metadataUnavailable ?? tr('原消息详情暂不可用')}
  </p>
  const durationMillis = Math.max(0, detail?.recordDurationMillis ?? item.recordDurationMillis ?? 0) + Math.max(0, detail?.editDurationMillis ?? item.editDurationMillis ?? 0)
  const context = detail?.captureContext ?? item.captureContext
  const locationCapture = detail?.locationCapture ?? item.locationCapture
  const locationText = detail?.locationLabel?.trim() || locationDetailLabel(locationCapture)
  const backgroundSoundAvailable = detail?.backgroundSound === 'available'
  const backgroundSoundUploading = detail?.backgroundSound === 'uploading'
  const backgroundSoundFailed = detail?.backgroundSound === 'failed'
  const backgroundSoundPlayback = detail?.backgroundSoundPlayback
  const backgroundSoundPlaylist = backgroundSoundPlayback?.mediaUrls ?? backgroundSoundPlayback?.mediaRefs
    .filter(value => value.trim() !== '')
    .map(arkmeVoiceMediaUrl) ?? []
  const backgroundSoundCanEnable = !historical && !metadataUnavailable && backgroundSoundSupported && backgroundSoundEligibilityReason === 'eligible'
  const backgroundSoundFailedText = detail?.backgroundSoundFailureCode === 'source_missing'
    ? tr('背景音上传失败（原文件缺失）')
    : detail?.backgroundSoundFailureCode === 'upload_cancelled'
      ? tr('背景音上传已取消')
      : tr('背景音上传失败')
  const backgroundSoundValue = (metadataUnavailable || historical && detail?.backgroundSound === 'unknown') && !backgroundSoundAvailable && !backgroundSoundUploading && !backgroundSoundFailed ? '未记录'
    : backgroundSoundPlaylist.length > 0 && backgroundSoundPlayback !== undefined
      ? <div style={styles.backgroundPlayer}><ArkmeVoiceContent
        sourceKey={`snapshot-background:${item.itemUid}`}
        playlist={backgroundSoundPlaylist}
        durationSeconds={backgroundSoundPlayback.durationSeconds}
        contentLabel="背景音"
        visualization={<SnapshotBackgroundWaveform amplitudes={backgroundSoundPlayback.amplitudes} />}
      /></div>
      : backgroundSoundUploading
        ? <span role="status" style={styles.backgroundStatus} title={tr('背景音上传中...')} data-arkme-snapshot-bg-status="uploading">{tr('背景音上传中...')}</span>
        : backgroundSoundFailed
          ? <span role="status" style={styles.backgroundStatus} title={backgroundSoundFailedText} data-arkme-snapshot-bg-status="failed">{backgroundSoundFailedText}</span>
          : backgroundSoundAvailable ? '背景音暂不可播放'
            : historical ? detail?.backgroundSound === 'disabled' ? '未开启背景音' : detail?.backgroundSound === 'not-recorded' ? '未录制背景音' : '未记录'
              : !backgroundSoundSupported ? '当前运行环境不支持背景音'
                : backgroundSoundEligibilityReason === 'membership-required' ? '免费版暂不支持背景音'
                  : backgroundSoundEligibilityReason === 'membership-unavailable' ? '暂时无法确认会员权益'
                  : !backgroundSoundEnabled ? tr('未开启背景音')
                    : backgroundSoundMicrophonePermission === 'prompt' ? tr('未授权麦克风')
                      : backgroundSoundMicrophonePermission === 'denied' ? tr('麦克风权限已拒绝')
                        : backgroundSoundMicrophonePermission === 'unavailable' ? tr('当前环境不支持麦克风录音')
                          : tr('未录制背景音')
  const backgroundSoundAction = backgroundSoundAvailable && backgroundSoundPlaylist.length === 0
    ? !historical && !metadataUnavailable && onRetry !== undefined
      ? { label: tr('重试'), onClick: onRetry }
      : undefined
    : !backgroundSoundCanEnable || backgroundSoundAvailable || backgroundSoundUploading || backgroundSoundFailed
      ? undefined
      : !backgroundSoundEnabled
        ? { label: tr('去开启›'), onClick: onEnableBackgroundSound }
        : backgroundSoundMicrophonePermission === 'prompt'
          ? { label: tr('去授权›'), onClick: onAuthorizeBackgroundSound ?? onEnableBackgroundSound }
          : backgroundSoundMicrophonePermission === 'denied'
            ? { label: tr('去设置›'), onClick: onEnableBackgroundSound }
            : undefined
  const recordedNumber = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v >= 0
  const recordedTime = (v: number | undefined) => recordedNumber(v) && v > 0
  const rows = [
    { icon: <Ear size={19} weight="light" />, label: '背景音', value: backgroundSoundValue, action: backgroundSoundAction,
      visible: backgroundSoundAvailable || backgroundSoundUploading || backgroundSoundFailed || !metadataUnavailable && backgroundSoundSupported && (detail?.backgroundSound !== undefined && detail.backgroundSound !== 'unknown' || backgroundSoundEnabled || onEnableBackgroundSound !== undefined || onAuthorizeBackgroundSound !== undefined) },
    { icon: <Cloud size={19} weight="light" />, label: '天气', value: detail?.weather, visible: !!detail?.weather?.trim() },
    { icon: <Mountains size={19} weight="light" />, label: '海拔', value: numberLabel(detail?.altitudeMeters, 'm'), visible: detail?.altitudeMeters !== undefined && Number.isFinite(detail.altitudeMeters) },
    { icon: <PersonSimpleWalk size={19} weight="light" />, label: '移动状态', value: detail?.movement, visible: !!detail?.movement?.trim() },
    { icon: <Desktop size={19} weight="light" />, label: '终端', value: context?.clientName, visible: !!context?.clientName?.trim() },
    { icon: <BatteryHigh size={19} weight="light" />, label: '设备电量', value: batteryLabel(context), visible: recordedNumber(context?.electric) },
    { icon: <Globe size={19} weight="light" />, label: '网络', value: context?.networkName, visible: !!context?.networkName?.trim() },
    { icon: <Clock size={19} weight="light" />, label: '创建时间', value: detailTimeLabel(createdAtMillis), visible: recordedTime(createdAtMillis) },
    { icon: <CalendarBlank size={19} weight="light" />, label: '归属日期', value: detail?.belongDate, visible: !!detail?.belongDate?.trim() },
    { icon: <Clock size={19} weight="light" />, label: '开始时间', value: detailTimeLabel(detail?.startAtMillis), visible: recordedTime(detail?.startAtMillis) },
    { icon: <Clock size={19} weight="light" />, label: '完成时间', value: detailTimeLabel(detail?.completeAtMillis), visible: recordedTime(detail?.completeAtMillis) },
    { icon: <Clock size={19} weight="light" />, label: tr('发送时间'), value: detailTimeLabel(item.sendAtMillis), visible: recordedTime(recalledAtMillis) && recordedTime(item.sendAtMillis) },
    { icon: <Clock size={19} weight="light" />, label: tr('撤回时间'), value: detailTimeLabel(recalledAtMillis), visible: recordedTime(recalledAtMillis) },
    { icon: <CloudArrowUp size={19} weight="light" />, label: '同步时间', value: detail?.syncedAtMillis === undefined ? (detail?.syncState === 'syncing' ? '同步中' : detail?.syncState === 'failed' ? '同步失败' : '已同步') : detailTimeLabel(detail.syncedAtMillis), visible: recordedTime(detail?.syncedAtMillis) || ['syncing', 'failed', 'synced'].includes(detail?.syncState ?? '') },
  ].filter(row => row.visible || historical && ['背景音', '终端', '设备电量', '网络', '开始时间', '完成时间'].includes(row.label))
  const hasDuration = detail?.durationState !== 'not-recorded' && [detail?.recordDurationMillis, item.recordDurationMillis, detail?.editDurationMillis, item.editDurationMillis].some(recordedNumber)
  const stats = [
    { label: '字数', value: String(Array.from(recordedText).length) },
    ...(historical || hasDuration ? [{ label: '记录时长', value: detail?.durationState === 'partial' ? tr('未完整记录') : !hasDuration ? tr('未记录') : arkmeMessageSnapshotDurationLabel(durationMillis) }] : []),
    ...(recordedNumber(detail?.viewTimes) ? [{ label: '查阅/回顾', value: `${detail.viewTimes}${tr('次')}` }] : []),
    ...(recordedNumber(detail?.shareTimes) ? [{ label: '分享', value: `${detail.shareTimes}${tr('次')}` }] : []),
  ]
  return <>
    <p style={styles.preview}><ArkmeRichText text={previewText ?? text} presentation="preview" /></p>
    <div style={{ ...styles.stats, gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }} aria-label={tr("快记统计")}>
      {stats.map(stat => <div key={stat.label} style={styles.stat}><span style={styles.statLabel}>{tr(stat.label)}</span><strong style={styles.statValue}>{stat.value}</strong></div>)}
    </div>
    {locationText && <div style={styles.location} title={locationText}><SnapshotGlyph><MapPin size={19} weight="fill" /></SnapshotGlyph><span style={styles.locationText}>{locationText}</span></div>}
    {metadataUnavailable && <p style={styles.loading} role="status">{metadataUnavailable}</p>}
    {loading ? <p style={styles.loading}>{tr("正在补全记忆快照…")}</p> : null}
    {rows.length > 0 && <div style={styles.rows} aria-label={tr("记忆快照")}>
      {rows.map(row => <div key={row.label} style={styles.row}><SnapshotGlyph>{row.icon}</SnapshotGlyph><span style={styles.rowLabel}>{row.label}</span><div title={typeof row.value === 'string' ? row.value : undefined} style={styles.rowValue}>{row.value ?? tr('未记录')}{row.action ? <button data-arkme-feedback="neutral" type="button" style={styles.backgroundAction} onClick={row.action.onClick} disabled={row.action.onClick === undefined}>{row.action.label}</button> : null}</div></div>)}
    </div>}
  </>
}

export function ArkmeMessageSnapshotDialog({ onClose, ...content }: SnapshotContentProps & { onClose: () => void }) {
  useArkmeLocale()
  const closeRef = useRef<HTMLButtonElement>(null)
  const triggerRef = useRef<HTMLElement>()
  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    closeRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown); triggerRef.current?.focus({ preventScroll: true }) }
  }, [onClose])
  return createPortal(
    <div style={styles.backdrop} role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <section role="dialog" aria-modal="true" aria-label={tr("快记详情")} style={styles.dialog}>
        <ArkmeCloseButton data-arkme-feedback="neutral" ref={closeRef} type="button" aria-label={tr("关闭快记详情")} style={styles.close} onClick={onClose} />
        <div style={styles.body}><ArkmeMessageSnapshotDialogContent {...content} /></div>
      </section>
    </div>,
    document.body,
  )
}
