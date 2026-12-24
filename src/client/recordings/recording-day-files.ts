import type { ArkmeRecordingWindow } from '../../types.js'
import type { RecordingDelivery } from '../../recording-delivery.js'
import type { PublicRecordingImportCurrentItem, PublicRecordingImportHistoryItem, RecordingImportDisplayStatus } from '../../recording-import-shared.js'
import type { RecordingWatchItem } from '../../recording-watch.js'
import { tr } from '../locale.js'

export type RecordingFile = PublicRecordingImportCurrentItem | PublicRecordingImportHistoryItem | RecordingWatchItem
export type RecordingFileDateBasis = 'recorded' | 'uploaded' | 'all'

export function recordingFileKey(file: RecordingFile): string {
  return 'importRef' in file ? file.importRef : file.taskKey
}

export function recordingFileDayBounds(dateStamp: number, window?: ArkmeRecordingWindow) {
  if (window) return { from: window.dateStamp, to: window.endStamp }
  const start = new Date(dateStamp)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { from: start.getTime(), to: end.getTime() }
}

export function recordingFileMatchesDay(file: RecordingFile, dateStamp: number, basis: RecordingFileDateBasis, window?: ArkmeRecordingWindow): boolean {
  if (basis === 'all') return true
  const { from, to } = recordingFileDayBounds(dateStamp, window)
  // Cloud files use session creation; pending local jobs use job creation. Neither is upload completion.
  if (basis === 'uploaded') return file.createdAtMillis > 0 && file.createdAtMillis >= from && file.createdAtMillis < to
  return file.startAtMillis < to && Math.max(recordingFileDisplayEnd(file) ?? file.endAtMillis, file.startAtMillis + 1) > from
}

export function mergeRecordingFiles(history: readonly RecordingFile[], current: readonly RecordingFile[]): RecordingFile[] {
  const unique = new Map(history.map(file => [recordingFileKey(file), file]))
  for (const file of current) {
    const key = recordingFileKey(file)
    const prev = unique.get(key)
    // Never let a stale active owner row with unconfirmed delivery shadow an aggregated
    // completed-scope history row's authoritative final delivery (durationFinal / expectedBytes),
    // including completed, partial, and failed aggregated sessions.
    if (prev && !('importRef' in file) && !('importRef' in prev)
      && 'delivery' in prev && prev.delivery?.durationFinal === true
      && (prev.status === 'completed' || prev.status === 'partial' || prev.status === 'failed')
      && (!('delivery' in file) || file.delivery?.durationFinal !== true)) {
      unique.set(key, {
        ...file,
        delivery: prev.delivery,
        fileSize: file.fileSize > 0 ? file.fileSize : prev.fileSize,
        durationMillis: prev.durationMillis > 0 ? prev.durationMillis : file.durationMillis,
      })
      continue
    }
    unique.set(key, file)
  }
  return [...unique.values()]
}

/**
 * Incrementally merge live read-only watch items onto loaded history/current files.
 * - Unresolved local upload jobs keep ownership over their session (matched via `ownerTaskKey`).
 * - Existing owner rows retain authoritative `delivery`, `fileSize`, and `importProgress`,
 *   while accepting fresher status/progress/metadata from `watch`.
 */
export function mergeLiveRecordingFiles(
  base: readonly RecordingFile[],
  liveItems: readonly RecordingWatchItem[] | undefined,
): RecordingFile[] {
  if (!liveItems || liveItems.length === 0) return [...base]
  const localOwnedTaskKeys = new Set<string>()
  const byKey = new Map<string, RecordingFile>()
  for (const file of base) {
    byKey.set(recordingFileKey(file), file)
    if ('importRef' in file && file.ownerTaskKey) localOwnedTaskKeys.add(file.ownerTaskKey)
  }
  for (const live of liveItems) {
    if (localOwnedTaskKeys.has(live.taskKey)) continue
    const existing = byKey.get(live.taskKey)
    if (!existing) {
      byKey.set(live.taskKey, live)
      continue
    }
    if ('importRef' in existing) continue
    const existingHasDelivery = 'delivery' in existing && existing.delivery !== undefined
    // If startAtMillis changed cross-device before fresh delivery arrives, translate
    // cached displayEndAt by the same delta so we never render end < start transiently.
    const adjustedDelivery = existingHasDelivery && existing.delivery && live.startAtMillis !== existing.startAtMillis
      ? {
          ...existing.delivery,
          displayEndAt: existing.delivery.displayEndAt !== null
            ? existing.delivery.displayEndAt + (live.startAtMillis - existing.startAtMillis)
            : null,
        }
      : existingHasDelivery ? existing.delivery : undefined
    // If history/current already has authoritative delivery and both are completed, keep the richer row.
    if (existingHasDelivery && existing.status === 'completed' && live.status === 'completed') {
      byKey.set(live.taskKey, {
        ...existing,
        ...(adjustedDelivery ? { delivery: adjustedDelivery } : {}),
        ownership: live.ownership,
        startAtMillis: live.startAtMillis,
        endAtMillis: live.endAtMillis > live.startAtMillis ? live.endAtMillis : existing.endAtMillis,
        ...(live.origin ? { origin: live.origin } : {}),
        ...(live.fileName ? { fileName: live.fileName } : {}),
      })
      continue
    }
    byKey.set(live.taskKey, {
      ...existing,
      ...(adjustedDelivery ? { delivery: adjustedDelivery } : {}),
      sessionRef: live.sessionRef,
      ownership: live.ownership,
      startAtMillis: live.startAtMillis,
      endAtMillis: live.endAtMillis > live.startAtMillis ? live.endAtMillis : existing.endAtMillis,
      ...(live.origin ? { origin: live.origin } : {}),
      ...(live.fileName ? { fileName: live.fileName } : {}),
      status: live.status,
      statusDetail: live.statusDetail,
      progress: live.progress,
    })
  }
  return [...byKey.values()]
}

const labels: Record<RecordingImportDisplayStatus, string> = {
  incomplete: '部分录音未收齐', paused: '已暂停', preparing: '待上传', uploading: '上传中', accepted: '已上传',
  processing: '处理中', waiting: '处理中', 'speaker-waiting': '处理中',
  'speaker-recognizing': '处理中', 'transcript-waiting': '处理中', transcribing: '转写中',
  completed: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消', unavailable: '状态暂不可用',
}
function processingProgressLabel(file: RecordingFile): string | undefined {
  if (file.status !== 'processing' || typeof file.progress !== 'number' || !Number.isFinite(file.progress)) return undefined
  const pct = Math.round(file.progress * 100)
  if (pct < 1 || pct > 95) return undefined
  return tr('处理中 · {v0}%', { v0: String(pct) })
}
/** Receipt counts are internal delivery facts, not transfer progress. Keep
 * actionable failures/pauses while presenting an ongoing delivery simply. */
export function recordingTaskStatusLabel(file: RecordingFile): string {
  const progressLabel = processingProgressLabel(file)
  if (progressLabel !== undefined) return progressLabel
  if ('delivery' in file && file.delivery) {
    if (file.delivery.coverage === 'receiving' && file.status === 'accepted') return '上传中'
    if (file.delivery.coverage === 'interrupted' && file.status === 'incomplete') return '部分录音未收齐'
  }
  return file.statusDetail
}
export const recordingFileStatusLabel = (file: RecordingFile) => {
  const progressLabel = processingProgressLabel(file)
  if (progressLabel !== undefined) return progressLabel
  if (file.status === 'paused' && file.statusDetail.includes('额度不足')) return '额度不足已暂停'
  if (file.status === 'uploading' && file.statusDetail === '同步中') return '同步中'
  return ('delivery' in file && file.delivery ? recordingTaskStatusLabel(file) : labels[file.status]) ?? '状态暂不可用'
}

export const recordingFileDisplayEnd = (file: RecordingFile): number | null => {
  if ('delivery' in file && file.delivery) return file.delivery.displayEndAt
  if ('kind' in file && file.kind === 'watch' && file.pending) return null
  return file.endAtMillis
}
export const recordingFileExpectedBytes = (file: RecordingFile): number | null =>
  'delivery' in file && file.delivery ? file.delivery.expectedBytes : file.fileSize > 0 ? file.fileSize : null

export function isGenericCaptureFileName(fileName: string): boolean {
  const trimmed = fileName.trim()
  if (trimmed === '') return true
  const lower = trimmed.toLowerCase()
  return trimmed === '长录音'
    || trimmed.startsWith('长录音 ')
    || trimmed.startsWith('录音 ')
    || trimmed.startsWith('即我录音-')
    || lower.startsWith('all_day_recording_')
    || lower === 'long recording'
    || lower === 'voice memo'
}

const CAPTURE_ORIGIN_KINDS = new Set(['pendant', 'legacy_hardware', 'mobile_mic', 'desktop_mic'])

export function recordingFileUsesTimeRangeTitle(file: RecordingFile): boolean {
  if (!('origin' in file) || !file.origin) return false
  if (!CAPTURE_ORIGIN_KINDS.has(file.origin.originKind)) return false
  return isGenericCaptureFileName(file.fileName)
}

export function recordingFileEffectiveDurationMillis(
  fallbackMillis: number | null,
  delivery?: RecordingDelivery,
  unconfirmedWatch?: boolean,
): number | null {
  if (delivery) return delivery.durationFinal ? delivery.audioDurationMs : null
  if (unconfirmedWatch) return null
  return fallbackMillis
}

export function recordingFileIsSubdued(file: RecordingFile): boolean {
  const unconfirmedWatch = 'kind' in file && file.kind === 'watch' && !file.delivery
  const ms = recordingFileEffectiveDurationMillis(file.durationMillis, 'delivery' in file ? file.delivery : undefined, unconfirmedWatch)
  return ms !== null && ms < 1000
}

export function recordingFileDurationLabel(fallbackMillis: number | null, delivery?: RecordingDelivery, unconfirmedWatch?: boolean): string {
  const value = recordingFileEffectiveDurationMillis(fallbackMillis, delivery, unconfirmedWatch)
  if (value === null) return '—'
  if (value <= 0) return tr('{v0}秒', { v0: 0 })
  if (value < 1000) return tr('<1秒')
  const seconds = Math.floor(value / 1000)
  if (seconds < 60) return tr('{v0}秒', { v0: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return seconds % 60 === 0
      ? tr('{v0}分钟', { v0: minutes })
      : tr('{v0}分{v1}秒', { v0: minutes, v1: seconds % 60 })
  }
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return remMinutes === 0
    ? tr('{v0}小时', { v0: hours })
    : tr('{v0}小时{v1}分', { v0: hours, v1: remMinutes })
}

export function formatRecordingFileTimeRange(
  startLabel: string,
  endLabel: string,
  startSecondsLabel?: string,
  endSecondsLabel?: string,
): string {
  if (endLabel === '—') return startLabel
  if (endLabel !== startLabel) return `${startLabel}–${endLabel}`
  if (startSecondsLabel && endSecondsLabel && startSecondsLabel !== '—' && endSecondsLabel !== '—') {
    return startSecondsLabel === endSecondsLabel ? startSecondsLabel : `${startSecondsLabel}–${endSecondsLabel}`
  }
  return startLabel
}
