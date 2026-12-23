// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备状态快照与无感工程诊断 Phase 1 契约)
import type { ArkmeRecordingOriginSummary, ArkmeRecordingUploadChannel } from './recording-origin-shared.js'

/** Immutable facts captured once; absent historical facts remain unknown. */
export interface RecordingDevice {
  platform: string
  model?: string
  name?: string
  device_uid?: string
  upload_channel?: ArkmeRecordingUploadChannel
  source_tag?: string
  serial_number?: string
}
export interface RecordingUploadLocation {
  status: 'available' | 'denied' | 'disabled' | 'unsupported' | 'timeout' | 'failed' | 'interrupted'
  coordinate_system: 'wgs84'
  latitude?: number
  longitude?: number
  captured_at?: number
  accuracy_meters?: number
  address?: string
}
export type RecordingCaptureEndStatus = 'docked' | 'paused' | 'low_battery' | 'storage_full'

export interface RecordingContinuousSummary {
  start_at: number
  end_at: number
  total_duration_ms: number
  start_battery_pct?: number
  end_battery_pct?: number
  is_final: boolean
}

export interface RecordingCaptureTelemetry {
  is_window_slice?: boolean
  start_battery_pct?: number
  end_battery_pct?: number
  end_battery_low_voltage?: boolean
  remaining_storage_bytes?: number
  end_status?: RecordingCaptureEndStatus
  continuous_recording?: RecordingContinuousSummary
}

export interface RecordingSnapshot {
  recording_device?: RecordingDevice
  upload_location?: RecordingUploadLocation
  origin?: ArkmeRecordingOriginSummary
  upload_completed_at?: number
  start_at?: number
  end_at?: number
  duration?: number
  audio_bytes?: number
  capture_telemetry?: RecordingCaptureTelemetry
  recording_kind?: number
  ingest_origin?: number
  source?: number | string
  status?: number | string
}
export interface RecordingSnapshotInput {
  sessionRef?: string
  importRef?: string
  accountKey: string
  recording_device?: RecordingDevice
  upload_location?: RecordingUploadLocation
}

const VALID_LOCATION_STATUSES = new Set<RecordingUploadLocation['status']>([
  'available', 'denied', 'disabled', 'unsupported', 'timeout', 'failed', 'interrupted',
])
const VALID_CAPTURE_END_STATUSES = new Set<RecordingCaptureEndStatus>([
  'docked', 'paused', 'low_battery', 'storage_full',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const MAX_VALID_DATE_MS = 8_640_000_000_000_000

function finiteNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    return undefined
  }
  return Math.trunc(value)
}

function validBatteryPct(value: unknown): number | undefined {
  const n = finiteNonNegativeInt(value)
  return n !== undefined && n <= 100 ? n : undefined
}

const UTF8_ENCODER = new TextEncoder()
const MAX_UPLOAD_LOCATION_ADDRESS_UTF8_BYTES = 1024

export function sanitizeRecordingUploadLocation(value: unknown): RecordingUploadLocation | undefined {
  if (!isPlainRecord(value)) return undefined
  const status = typeof value.status === 'string' ? value.status.trim() as RecordingUploadLocation['status'] : undefined
  if (!status || !VALID_LOCATION_STATUSES.has(status)) return undefined
  const coordinateSystem = typeof value.coordinate_system === 'string' ? value.coordinate_system.trim() : undefined
  if (coordinateSystem !== 'wgs84') return undefined
  const capturedAt = finiteNonNegativeInt(value.captured_at)
  const out: RecordingUploadLocation = { status, coordinate_system: 'wgs84' }
  if (capturedAt !== undefined) out.captured_at = capturedAt
  if (status !== 'available') {
    return out
  }
  const latitude = typeof value.latitude === 'number' && Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90
    ? value.latitude
    : undefined
  const longitude = typeof value.longitude === 'number' && Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180
    ? value.longitude
    : undefined
  if (latitude === undefined || longitude === undefined) {
    return undefined
  }
  out.latitude = latitude
  out.longitude = longitude
  if (typeof value.accuracy_meters === 'number' && Number.isFinite(value.accuracy_meters) && value.accuracy_meters >= 0) {
    out.accuracy_meters = value.accuracy_meters
  }
  if (typeof value.address === 'string') {
    const trimmed = value.address.trim()
    if (trimmed !== '' && UTF8_ENCODER.encode(trimmed).byteLength <= MAX_UPLOAD_LOCATION_ADDRESS_UTF8_BYTES) {
      out.address = trimmed
    }
  }
  return out
}

export function sanitizeRecordingCaptureTelemetry(value: unknown): RecordingCaptureTelemetry | undefined {
  if (!isPlainRecord(value)) return undefined
  if (value.is_window_slice === true) {
    return { is_window_slice: true }
  }
  const startPct = validBatteryPct(value.start_battery_pct)
  const endPct = validBatteryPct(value.end_battery_pct)
  const lowVoltage = value.end_battery_low_voltage === true ? true : undefined
  const remainingBytes = finiteNonNegativeInt(value.remaining_storage_bytes)
  const endStatusRaw = typeof value.end_status === 'string' ? value.end_status.trim() as RecordingCaptureEndStatus : undefined
  const endStatus = endStatusRaw && VALID_CAPTURE_END_STATUSES.has(endStatusRaw) ? endStatusRaw : undefined

  let continuous: RecordingContinuousSummary | undefined
  if (isPlainRecord(value.continuous_recording)) {
    const c = value.continuous_recording
    const startAt = finiteNonNegativeInt(c.start_at)
    const endAt = finiteNonNegativeInt(c.end_at)
    const totalMs = finiteNonNegativeInt(c.total_duration_ms)
    if (
      startAt !== undefined
      && startAt > 0
      && endAt !== undefined
      && endAt >= startAt
      && endAt <= MAX_VALID_DATE_MS
      && totalMs !== undefined
      && totalMs > 0
    ) {
      const cStartPct = validBatteryPct(c.start_battery_pct)
      const cEndPct = validBatteryPct(c.end_battery_pct)
      continuous = {
        start_at: startAt,
        end_at: endAt,
        total_duration_ms: totalMs,
        ...(cStartPct === undefined ? {} : { start_battery_pct: cStartPct }),
        ...(cEndPct === undefined ? {} : { end_battery_pct: cEndPct }),
        is_final: c.is_final === true,
      }
    }
  }

  if (
    startPct === undefined
    && endPct === undefined
    && remainingBytes === undefined
    && endStatus === undefined
    && continuous === undefined
  ) {
    return undefined
  }
  return {
    ...(startPct === undefined ? {} : { start_battery_pct: startPct }),
    ...(endPct === undefined ? {} : { end_battery_pct: endPct }),
    ...(lowVoltage === undefined ? {} : { end_battery_low_voltage: lowVoltage }),
    ...(remainingBytes === undefined ? {} : { remaining_storage_bytes: remainingBytes }),
    ...(endStatus === undefined ? {} : { end_status: endStatus }),
    ...(continuous === undefined ? {} : { continuous_recording: continuous }),
  }
}

/** Strict top-level whitelist projection for /get-recording-snapshot so unknown/raw fields never cross to Browser. */
export function projectWhitelistedRecordingSnapshot(
  rawObj: Record<string, unknown>,
  sanitizedDevice: RecordingDevice | undefined,
  origin: ArkmeRecordingOriginSummary | undefined,
): RecordingSnapshot {
  const out: RecordingSnapshot = {}
  const uploadLocation = sanitizeRecordingUploadLocation(rawObj.upload_location)
  if (uploadLocation) out.upload_location = uploadLocation
  if (sanitizedDevice) out.recording_device = sanitizedDevice
  if (origin) out.origin = origin
  const uploadCompletedAt = finiteNonNegativeInt(rawObj.upload_completed_at)
  if (uploadCompletedAt !== undefined) out.upload_completed_at = uploadCompletedAt
  const startAt = finiteNonNegativeInt(rawObj.start_at)
  if (startAt !== undefined) out.start_at = startAt
  const endAt = finiteNonNegativeInt(rawObj.end_at)
  if (endAt !== undefined) out.end_at = endAt
  const duration = finiteNonNegativeInt(rawObj.duration)
  if (duration !== undefined) out.duration = duration
  const audioBytes = finiteNonNegativeInt(rawObj.audio_bytes)
  if (audioBytes !== undefined) out.audio_bytes = audioBytes
  const rawOriginChannel = isPlainRecord(rawObj.origin) && typeof rawObj.origin.upload_channel === 'string'
    ? rawObj.origin.upload_channel.trim().toLowerCase()
    : undefined
  const rawDeviceChannel = isPlainRecord(rawObj.recording_device) && typeof rawObj.recording_device.upload_channel === 'string'
    ? rawObj.recording_device.upload_channel.trim().toLowerCase()
    : undefined
  const isMobileBleChannel = origin?.uploadChannel === 'mobile_ble'
    || rawOriginChannel === 'mobile_ble'
    || rawDeviceChannel === 'mobile_ble'
  const captureTelemetry = isMobileBleChannel
    ? { is_window_slice: true }
    : sanitizeRecordingCaptureTelemetry(rawObj.capture_telemetry)
  if (captureTelemetry) out.capture_telemetry = captureTelemetry
  const recordingKind = finiteNonNegativeInt(rawObj.recording_kind)
  if (recordingKind !== undefined) out.recording_kind = recordingKind
  const ingestOrigin = finiteNonNegativeInt(rawObj.ingest_origin)
  if (ingestOrigin !== undefined) out.ingest_origin = ingestOrigin
  if (typeof rawObj.source === 'number' && Number.isFinite(rawObj.source)) {
    out.source = rawObj.source
  } else if (typeof rawObj.source === 'string' && rawObj.source.trim() !== '' && rawObj.source.length <= 64) {
    out.source = rawObj.source.trim()
  }
  if (typeof rawObj.status === 'number' && Number.isFinite(rawObj.status)) {
    out.status = rawObj.status
  } else if (typeof rawObj.status === 'string' && rawObj.status.trim() !== '' && rawObj.status.length <= 64) {
    out.status = rawObj.status.trim()
  }
  return out
}

/** Binary (1024-based) byte formatter aligned with iOS RecordingByteSizeFormatter. Explicit 0 -> "0 B". */
export function formatRecordingByteSize(bytes: number): string {
  const clamped = Number.isFinite(bytes) && bytes > 0 ? Math.trunc(bytes) : 0
  if (clamped < 1024) return `${clamped} B`
  const kb = clamped / 1024
  if (kb < 1024) return kb >= 100 ? `${kb.toFixed(0)} KB` : `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return mb >= 100 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

export function captureEndStatusLabelKey(status: RecordingCaptureEndStatus): string {
  switch (status) {
    case 'docked': return '放回充电盒结束'
    case 'paused': return '已暂停结束'
    case 'low_battery': return '低电量自动结束'
    case 'storage_full': return '存储已满自动结束'
  }
}

export function formatParentheticalSuffix(content: string): string {
  return /[\u3040-\u30ff\u4e00-\u9fff]/.test(content) ? `（${content}）` : ` (${content})`
}

export function formatCaptureBatteryText(
  telemetry: {
    start_battery_pct?: number | undefined
    end_battery_pct?: number | undefined
    end_battery_low_voltage?: boolean | undefined
  },
  translate: (text: string, vars?: Record<string, string | number>) => string = (t, vars) =>
    vars ? t.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')) : t,
): string | undefined {
  const s = telemetry.start_battery_pct
  const e = telemetry.end_battery_pct
  const lowSuffix = telemetry.end_battery_low_voltage ? formatParentheticalSuffix(translate('低电量')) : ''
  if (s !== undefined && e !== undefined) return `${s}% → ${e}%${lowSuffix}`
  if (s !== undefined) return translate('开始 {pct}%', { pct: s })
  if (e !== undefined) return `${translate('结束 {pct}%', { pct: e })}${lowSuffix}`
  return undefined
}

/** Hardware identity is provided by Audio's accepted capture projection. */
export function recordingDeviceLabel(device: RecordingDevice | undefined, missing: string): string {
 const name = device?.name?.trim() || missing
 const serial = device?.serial_number?.trim()
 return serial ? `${name}\nSN：${serial}` : name
}
