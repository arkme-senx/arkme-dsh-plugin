// PARITY_SPEC: docs/feature-parity/recording-import-time-zone.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { recordingBatchOffset } from './recording-time.js'

export interface RecordingImportTimeContext {
  version: 1
  sourceTimeZone: string
  archiveTimeZone: string
  basis?: 'filename' | 'explicit-offset' | 'manual' | 'suggested'
  wallClock?: string
  startAtMillis?: number
  /** Explicit choice for a repeated DST clock time, in minutes east of UTC. */
  offsetMinutes?: number
}

const canonicalZones = new Map<string, string>()
const candidateCache = new Map<string, readonly number[]>()

export function recordingTimeZone(value: string): string {
  if (!value || value.length > 80 || value === 'system') throw new RangeError('请选择明确的录音时区')
  const cached = canonicalZones.get(value)
  if (cached) return cached
  const canonical = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
  if (canonicalZones.size >= 512) canonicalZones.clear()
  canonicalZones.set(value, canonical)
  return canonical
}

export function validRecordingTimeContext(value: unknown): value is RecordingImportTimeContext {
  if (!value || typeof value !== 'object') return false
  const v = value as RecordingImportTimeContext
  try {
    return v.version === 1 && Boolean(recordingTimeZone(v.sourceTimeZone))
      && Boolean(recordingTimeZone(v.archiveTimeZone))
      && (v.basis === undefined || ['filename', 'explicit-offset', 'manual', 'suggested'].includes(v.basis))
      && (v.wallClock === undefined || typeof v.wallClock === 'string')
      && (v.startAtMillis === undefined || Number.isSafeInteger(v.startAtMillis) && v.startAtMillis >= 0 && v.startAtMillis <= 8_640_000_000_000_000)
      && (v.offsetMinutes === undefined || Number.isInteger(v.offsetMinutes) && Math.abs(v.offsetMinutes) <= 24 * 60)
  } catch { return false }
}

/** A civil clock has no instant until its source timezone (and any DST ambiguity) is resolved. */
export function recordingWallClockCandidates(value: string, timeZone: string): number[] {
  const cacheKey = JSON.stringify([timeZone, value])
  const cached = candidateCache.get(cacheKey)
  if (cached) return [...cached]
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value)
  if (!match) return []
  const [, y, mo, d, h, mi, s = '0', ms = '0'] = match
  const parts = [Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s), Number(ms.padEnd(3, '0'))]
  const wall = new Date(0)
  wall.setUTCFullYear(parts[0]!, parts[1]! - 1, parts[2]!)
  wall.setUTCHours(parts[3]!, parts[4]!, parts[5]!, parts[6]!)
  if ([wall.getUTCFullYear(), wall.getUTCMonth() + 1, wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds()]
    .some((v, index) => v !== parts[index])) return []
  const zone = recordingTimeZone(timeZone), stamp = wall.getTime()
  const offsets = new Set([-2, -1, 0, 1, 2].map(day => recordingBatchOffset(stamp + day * 86_400_000, zone)))
  const candidates = [...offsets].map(offset => stamp - offset)
    .filter(at => at + recordingBatchOffset(at, zone) === stamp).sort((a, b) => a - b)
  if (candidateCache.size >= 512) candidateCache.clear()
  candidateCache.set(cacheKey, candidates)
  return [...candidates]
}

export function parseRecordingWallClock(value: string, timeZone: string, offsetMinutes?: number): number {
  try {
    const candidates = recordingWallClockCandidates(value, timeZone)
    if (offsetMinutes !== undefined) return candidates.find(at => recordingBatchOffset(at, timeZone) === offsetMinutes * 60_000) ?? NaN
    return candidates.length === 1 ? candidates[0]! : NaN
  } catch { return NaN }
}

export function recordingWallClockValue(at: number, timeZone: string): string {
  if (!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) return ''
  return new Date(at + recordingBatchOffset(at, recordingTimeZone(timeZone))).toISOString().slice(0, 19)
}

export function recordingFileNameWallClock(fileName: string): string | undefined {
  const match = /(?:^|\D)(20\d{2})(\d{2})(\d{2})[_\-. ]?(\d{2})(\d{2})(\d{2})(?:\D|$)/.exec(fileName)
  return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}` : undefined
}

/** Offset-bearing timestamps are already instants; never apply a second timezone conversion. */
export function recordingFileNameInstant(fileName: string): number | undefined {
  const value = /(20\d{2}-\d{2}-\d{2}T\d{2}[:_-]\d{2}[:_-]\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}[:_-]?\d{2}))(?!\d)/i.exec(fileName)?.[1]
  if (!value) return
  const normalized = value.replace(/T(\d{2})[_-](\d{2})[_-](\d{2})/, 'T$1:$2:$3').replace(/([+-]\d{2})[_-](\d{2})$/, '$1:$2')
  const civil = normalized.replace(/(?:Z|[+-]\d{2}:?\d{2})$/i, '')
  if (recordingWallClockCandidates(civil, 'UTC').length !== 1) return
  const at = Date.parse(normalized)
  return Number.isFinite(at) ? at : undefined
}

export function recordingImportTimeError(value: string, context?: RecordingImportTimeContext): string {
  if (!validRecordingTimeContext(context)) return '请确认旧队列的录音来源时区后再导入'
  if (context.basis === 'suggested') return '未从文件识别到录音时间，请确认或修改后再导入'
  let candidates: number[]
  try { candidates = recordingWallClockCandidates(value, context.sourceTimeZone) } catch { return '录音来源时区无效' }
  if (!candidates.length) return '录音时间无效，或该时间在所选时区不存在'
  if (candidates.length > 1 && context.offsetMinutes === undefined) return '该时间因夏令时出现两次，请选择 UTC 偏移'
  return Number.isFinite(parseRecordingWallClock(value, context.sourceTimeZone, context.offsetMinutes)) ? '' : '所选 UTC 偏移与录音时间不匹配'
}

export function createRecordingTimeContext(wallClock: string, sourceTimeZone: string, archiveTimeZone: string,
  basis: RecordingImportTimeContext['basis'] = 'manual', offsetMinutes?: number): RecordingImportTimeContext {
  const context: RecordingImportTimeContext = { version: 1, sourceTimeZone: recordingTimeZone(sourceTimeZone), archiveTimeZone: recordingTimeZone(archiveTimeZone), basis, wallClock,
    ...(offsetMinutes === undefined ? {} : { offsetMinutes }) }
  const stamp = parseRecordingWallClock(wallClock, context.sourceTimeZone, offsetMinutes)
  if (Number.isFinite(stamp)) context.startAtMillis = stamp
  return context
}

export function recordingContextInstant(value: string, context?: RecordingImportTimeContext): number {
  if (!validRecordingTimeContext(context) || context.basis === 'suggested') return NaN
  if (context.wallClock === value && Number.isSafeInteger(context.startAtMillis)
    && recordingWallClockValue(context.startAtMillis!, context.sourceTimeZone) === recordingWallClockValue(parseRecordingWallClock(value, context.sourceTimeZone, context.offsetMinutes), context.sourceTimeZone)) return context.startAtMillis!
  return parseRecordingWallClock(value, context.sourceTimeZone, context.offsetMinutes)
}
