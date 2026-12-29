// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：老款 V2 直连录音器共享列表与详情工作区)
import type { ReactNode, RefObject } from 'react'
import {
  ArrowsClockwise,
  Clock,
  DownloadSimple,
  HardDrives,
  Pause,
  Play,
  Warning,
  Waveform,
} from './DeviceIcons.js'
import { arkmeTheme } from '../arkme-theme.js'
import { ArkmeLocalDateTimeInput } from '../ArkmeLocalDateTimeInput.js'
import { formatArkmeDateTime, formatArkmeTime } from '../display-time-zone.js'
import { tr } from '../locale.js'
import { RecordingUtcOffsetChoice } from './RecordingUtcOffsetChoice.js'
import { formatStorageBytes as formatBytes } from './device-format.js'
import type { LocalRecorderAudio, LocalRecorderDevice, LocalRecorderRecording } from '../../local-recorder/contract.js'

const formatDuration = (millis: number) =>
  `${Math.floor(millis / 3600000).toString().padStart(2, '0')}:${Math.floor((millis / 60000) % 60).toString().padStart(2, '0')}:${Math.floor((millis / 1000) % 60).toString().padStart(2, '0')}`
const formatDate = (stamp: number | null, full = false) =>
  stamp === null
    ? tr('时间待核对')
    : formatArkmeDateTime(stamp, undefined, {
        year: 'numeric',
        month: full ? 'long' : '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      })
const formatFirmware = (value: number | null | undefined) =>
  value == null ? tr('未知') : `v${(value >>> 16) & 255}.${(value >>> 8) & 255}.${value & 255}`
const formatStopReason = (row: LocalRecorderRecording, syncing: boolean, scanComplete: boolean) => {
  if (!row.complete) return tr(syncing ? '尚在读取' : scanComplete ? '未完整关闭' : '待完整同步')
  const reason = row.info?.stopReason
  if (reason == null) return tr('未知')
  const labels = ['正常结束', '插入 USB', '低电量', '存储已满', '内部错误', '静音自动结束', '模式变更', '手动暂停']
  return labels[reason] ? tr(labels[reason]!) : tr('已结束')
}

function Metric({ title, value, icon }: { title: string; value: string; icon: 'clock' | 'drive' | 'alert' }) {
  const Icon = icon === 'clock' ? Clock : icon === 'drive' ? HardDrives : Warning
  return (
    <div className="arkme-rec-metric">
      <div>
        <Icon size={16} aria-hidden="true" />
        <span>{tr(title)}</span>
      </div>
      <strong>{value}</strong>
    </div>
  )
}

export function LegacyRecorderListPane({
  device,
  recordingId,
  syncing,
  progress,
  activeRecorderBusy,
  batchOwnership,
  batchSelectedIds,
  syncButton,
  onSelectRecording,
  onChangeBatchOwnership,
  onToggleBatchRecording,
  onRunBatchImport,
  onLoadMore,
}: {
  device: LocalRecorderDevice
  recordingId: string
  syncing: boolean
  progress: number | null
  activeRecorderBusy: string
  batchOwnership: 'self' | 'other'
  batchSelectedIds: readonly string[]
  syncButton: ReactNode
  onSelectRecording(id: string): void
  onChangeBatchOwnership(next: 'self' | 'other'): void
  onToggleBatchRecording(id: string, checked: boolean): void
  onRunBatchImport(): void
  onLoadMore(): void
}) {
  const storage = device.storage
  const usage = storage?.totalBytes ? Math.min(1, storage.usedBytes / storage.totalBytes) : 0
  const storageColor = usage >= 0.98 ? arkmeTheme.danger : usage >= 0.9 ? arkmeTheme.warning : '#1683ff'

  return (
    <>
      <div className="arkme-rec-sidebar-top">
        <section className="arkme-rec-storage" aria-label={tr('录音器存储')}>
          <div>
            <strong>{tr('存储')}</strong>
            <small>
              {storage?.status === 'ready'
                ? `${tr('剩余')} ${formatBytes(storage.audioRemainingBytes ?? storage.remainingBytes)}`
                : tr('容量未知')}
            </small>
          </div>
          {storage?.status === 'ready' ? (
            <>
              <div
                className="arkme-rec-capacity-row"
                title={`${tr('可录音区已用')} ${formatBytes(storage.usedBytes)} / ${formatBytes(storage.totalBytes)}`}
              >
                <small>
                  {tr(storage.physicalBytes === undefined ? '可录音总量' : '总量')}{' '}
                  {formatBytes(storage.physicalBytes ?? storage.totalBytes)}
                </small>
                <progress
                  aria-label={tr('录音器存储已用容量')}
                  max={1}
                  value={usage}
                  style={{ accentColor: storageColor, color: storageColor }}
                />
                <small style={{ color: storageColor }}>{Math.round(usage * 100)}%</small>
              </div>
              {!device.connected && <small>{tr('上次连接时的数据')}</small>}
            </>
          ) : (
            <small>{tr(storage?.status === 'unformatted' ? '存储尚未格式化，无法读取容量' : '当前固件未提供可用容量信息')}</small>
          )}
        </section>
        <section className={`arkme-rec-sync ${syncing ? 'is-syncing' : ''}`} aria-label={tr('同步状态')}>
          <div className="arkme-rec-sync-title">
            <ArrowsClockwise size={16} aria-hidden="true" />
            <strong>{tr(syncing ? '正在同步新增录音' : device.job ? '最近一次读取' : '同步录音')}</strong>
          </div>
          {syncing && <progress aria-label={tr('录音同步进度')} max={1} {...(progress === null ? {} : { value: progress })} />}
          {device.job ? <p role="status">{tr(device.job.detail)}</p> : <p>{tr('读取新增录音，已下载内容会保留在本机。')}</p>}
          {syncButton}
        </section>
      </div>
      <div className="arkme-rec-list-heading">
        <span>{`${tr('当前录音器')} · ${device.recordingCount}`}</span>
        {syncing && (
          <span className="arkme-rec-blue">
            {tr('同步中')} {progress === null ? '' : `${Math.floor(progress * 100)}%`}
          </span>
        )}
      </div>
      <div className="arkme-rec-list" role="list" aria-label={tr('本机录音列表')}>
        {!device.recordings.length && (
          <p>{tr(syncing ? '正在建立录音索引，录音会逐步出现在这里。' : '点击“同步新增录音”读取录音列表。')}</p>
        )}
        {device.recordings.some(r => r.complete && r.startAtMillis !== null) && (
          <div className="arkme-rec-batch-bar">
            <label className="arkme-rec-batch-owner">
              <span>{tr('批量归属')}</span>
              <select
                value={batchOwnership}
                onChange={event => onChangeBatchOwnership(event.target.value as 'self' | 'other')}
              >
                <option value="self">{tr('自己')}</option>
                <option value="other">{tr('他人')}</option>
              </select>
            </label>
            <button
              type="button"
              className="arkme-rec-button arkme-case-mini-btn"
              disabled={Boolean(activeRecorderBusy) || batchSelectedIds.length === 0}
              onClick={onRunBatchImport}
            >
              {activeRecorderBusy === 'import-batch'
                ? tr('正在加入队列…')
                : `${tr('批量导入')} (${batchSelectedIds.length})`}
            </button>
          </div>
        )}
        {device.recordings.map(row => {
          const batchEligible = row.complete && row.startAtMillis !== null
          const batchChecked = batchSelectedIds.includes(row.id)
          return (
            <div key={row.id} className="arkme-rec-row-wrap">
              {batchEligible && (
                <input
                  type="checkbox"
                  className="arkme-rec-row-check"
                  aria-label={`${tr('选择录音')} ${formatDate(row.startAtMillis)}`}
                  checked={batchChecked}
                  disabled={Boolean(activeRecorderBusy)}
                  onChange={event => onToggleBatchRecording(row.id, event.target.checked)}
                />
              )}
              <button
                type="button"
                data-recording-id={row.id}
                disabled={Boolean(activeRecorderBusy)}
                aria-pressed={row.id === recordingId}
                className={`arkme-rec-row ${row.id === recordingId ? 'is-selected' : ''}`}
                onClick={() => onSelectRecording(row.id)}
              >
                <span className="arkme-rec-row-date">{formatDate(row.startAtMillis)}</span>
                <span className="arkme-rec-row-duration">{formatDuration(row.durationMillis)}</span>
                <span className={row.complete ? 'arkme-rec-ready' : 'arkme-rec-partial'} title={tr(row.complete ? '可播放' : '已缓存部分')}>
                  {row.complete ? <Play size={15} weight="fill" aria-hidden="true" /> : <DownloadSimple size={15} aria-hidden="true" />}
                </span>
              </button>
            </div>
          )
        })}
        {device.recordings.length < device.recordingCount && (
          <button type="button" className="arkme-rec-link" disabled={Boolean(activeRecorderBusy)} onClick={onLoadMore}>
            {tr('加载更多录音')}
          </button>
        )}
      </div>
    </>
  )
}

export function LegacyRecorderDetailPane({
  device,
  recording,
  syncing,
  activeRecorderBusy,
  prepared,
  playing,
  position,
  audioRef,
  mediaUrl,
  importOpen,
  startAt,
  editZone,
  offsetMinutes,
  ownership,
  startAtMillis,
  onPlay,
  onSeek,
  onTimeUpdate,
  onPlayingChange,
  onAudioError,
  onSaveWav,
  onToggleImportOpen,
  onChangeStartAt,
  onChangeOffsetMinutes,
  onChangeOwnership,
  onConfirmImport,
}: {
  device: LocalRecorderDevice
  recording: LocalRecorderRecording
  syncing: boolean
  activeRecorderBusy: string
  prepared: { recordingId: string; audio: LocalRecorderAudio } | undefined
  playing: boolean
  position: number
  audioRef: RefObject<HTMLAudioElement>
  mediaUrl(ref: string): string
  importOpen: boolean
  startAt: string
  editZone: string
  offsetMinutes: number | undefined
  ownership: 'self' | 'other'
  startAtMillis: number | undefined
  onPlay(): void
  onSeek(seconds: number): void
  onTimeUpdate(seconds: number): void
  onPlayingChange(playing: boolean): void
  onAudioError(): void
  onSaveWav(): void
  onToggleImportOpen(): void
  onChangeStartAt(next: string): void
  onChangeOffsetMinutes(next: number | undefined): void
  onChangeOwnership(next: 'self' | 'other'): void
  onConfirmImport(): void
}) {
  const info = recording.info
  const playMillis =
    prepared?.recordingId === recording.id
      ? prepared.audio.durationMillis
      : (info?.cachedDurationMillis ?? recording.durationMillis)
  const endTime =
    info?.endAtMillis ??
    (recording.startAtMillis != null ? recording.startAtMillis + (info?.cachedDurationMillis ?? recording.durationMillis) : null)

  return (
    <>
      <div className="arkme-rec-recording-title">
        <h2>{formatDate(recording.startAtMillis, true)}</h2>
        <p>
          {tr(recording.complete ? '完整录音文件' : '已缓存部分，可先试听')}
          {!device.connected && <span> · {tr('离线缓存')}</span>}
        </p>
      </div>
      <div className="arkme-rec-metrics">
        <Metric title="时长" value={formatDuration(recording.durationMillis)} icon="clock" />
        <Metric title="文件大小" value={info ? formatBytes(info.audioBytes) : '—'} icon="drive" />
        <Metric title="结束原因" value={formatStopReason(recording, syncing, device.job?.state === 'completed')} icon="alert" />
      </div>
      <section className="arkme-rec-audio-section" aria-label={tr('音频文件')}>
        <h3>{`${tr('音频文件')} · 1 ${tr('个')}`}</h3>
        <div className="arkme-rec-audio-card">
          <div className="arkme-rec-file-heading">
            <span className="arkme-rec-file-icon">
              <Waveform size={27} aria-hidden="true" />
            </span>
            <div>
              <strong>{tr('完整录音文件')}</strong>
              <p>
                {formatDate(recording.startAtMillis)}
                {recording.complete ? ' – ' : ` · ${tr('已缓存至')} `}
                {endTime === null ? tr('时间待核对') : formatArkmeTime(endTime, undefined, { hourCycle: 'h23' })}
              </p>
              <small>
                {tr('时长')} {formatDuration(playMillis)} ·{' '}
                {tr(
                  prepared?.recordingId === recording.id
                    ? recording.info && prepared.audio.durationMillis < recording.info.cachedDurationMillis
                      ? '有新增音频，播放时更新'
                      : '音频已就绪'
                    : recording.complete
                      ? '已缓存，点击播放准备音频'
                      : '已缓存部分，可先试听',
                )}
              </small>
            </div>
            <button
              type="button"
              className="arkme-rec-button arkme-rec-primary"
              disabled={Boolean(activeRecorderBusy)}
              onClick={onPlay}
            >
              {tr(activeRecorderBusy === 'play' ? '正在准备音频…' : playing ? '暂停' : '播放')}
            </button>
          </div>
          {prepared?.recordingId === recording.id && (
            <audio
              ref={audioRef}
              preload="metadata"
              src={mediaUrl(prepared.audio.ref)}
              onTimeUpdate={() => onTimeUpdate(audioRef.current?.currentTime ?? 0)}
              onPlay={() => onPlayingChange(true)}
              onPause={() => onPlayingChange(false)}
              onEnded={() => onPlayingChange(false)}
              onError={onAudioError}
            />
          )}
          <div className="arkme-rec-player">
            <button
              type="button"
              className="arkme-rec-play-toggle"
              aria-label={tr(playing ? '暂停录音' : '播放录音')}
              disabled={Boolean(activeRecorderBusy)}
              onClick={onPlay}
            >
              {playing ? <Pause size={17} weight="fill" aria-hidden="true" /> : <Play size={17} weight="fill" aria-hidden="true" />}
            </button>
            <input
              type="range"
              aria-label={tr('播放进度')}
              min={0}
              max={Math.max(1, playMillis / 1000)}
              step={0.1}
              value={Math.min(position, playMillis / 1000)}
              disabled={!prepared}
              onChange={event => onSeek(Number(event.target.value))}
            />
          </div>
          <div className="arkme-rec-time-row">
            <span>{formatDuration(position * 1000)}</span>
            <span>{formatDuration(playMillis)}</span>
          </div>
          <div className="arkme-rec-file-actions">
            <button type="button" className="arkme-rec-button" disabled={Boolean(activeRecorderBusy)} onClick={onSaveWav}>
              {tr('另存为 WAV')}
            </button>
            <button
              type="button"
              className="arkme-rec-button"
              disabled={Boolean(activeRecorderBusy) || !recording.complete}
              onClick={onToggleImportOpen}
            >
              {tr('导入即我')}
            </button>
          </div>
          {!recording.complete && (
            <p className="arkme-rec-hint">{tr('这条录音尚未结束或未同步完整，可先播放、另存为，完成同步后再导入。')}</p>
          )}
          {importOpen && (
            <div className="arkme-rec-import" role="group" aria-label={tr('确认导入即我')}>
              <div className="arkme-rec-import-field">
                <span>{tr('录音开始时间')}</span>
                <ArkmeLocalDateTimeInput
                  label={tr('录音开始时间')}
                  value={startAt}
                  milliseconds
                  onValueChange={onChangeStartAt}
                />
                <span>{editZone}</span>
                <RecordingUtcOffsetChoice
                  value={startAt}
                  timeZone={editZone}
                  offsetMinutes={offsetMinutes}
                  label={tr('请选择 UTC 偏移')}
                  onChange={onChangeOffsetMinutes}
                />
              </div>
              <label>
                {tr('录音归属')}
                <select value={ownership} onChange={event => onChangeOwnership(event.target.value as 'self' | 'other')}>
                  <option value="self">{tr('自己')}</option>
                  <option value="other">{tr('他人')}</option>
                </select>
              </label>
              <p>{tr('确认时间与归属后，音频将进入当前即我账号的导入队列。')}</p>
              <button
                type="button"
                className="arkme-rec-button arkme-rec-primary"
                disabled={Boolean(activeRecorderBusy) || !Number.isFinite(startAtMillis) || !recording.complete}
                onClick={onConfirmImport}
              >
                {tr(activeRecorderBusy === 'import' ? '正在导入…' : '确认导入')}
              </button>
            </div>
          )}
        </div>
      </section>
      {info && (
        <details className="arkme-rec-info-section">
          <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 550, color: 'var(--rec-secondary)', padding: '4px 8px' }}>
            {tr('更多详情')}
          </summary>
          <dl className="arkme-rec-info" style={{ marginTop: 8 }}>
            <dt>{tr('固件版本')}</dt>
            <dd>{formatFirmware(info.firmwareVersion)}</dd>
            <dt>{tr('录制增益')}</dt>
            <dd>
              {info.gainStartDb == null
                ? tr('未知')
                : `${tr('起始')} ${info.gainStartDb >= 0 ? '+' : ''}${info.gainStartDb.toFixed(1)} dB`}
              {Boolean(info.gainChanges) && ` · ${info.gainChanges} ${tr('次调整')}`}
            </dd>
            <dt>{tr('状态')}</dt>
            <dd>{tr(info.crcVerified ? '已完整缓存' : '待同步完成')}</dd>
          </dl>
        </details>
      )}
    </>
  )
}
