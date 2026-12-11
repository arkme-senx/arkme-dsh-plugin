// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备续航与快照 Track-A/Track-B 解耦、Host 身份隔离与展示契约)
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
export type RecordingCaptureEndStatus =
  | 'segment_continue'
  | 'docked'
  | 'low_battery'
  | 'storage_full'
  | 'paused'
  | 'ended'
export interface RecordingWearContext {
  segment_index: number
  segment_count: number
  start_at: number
  end_at: number
  total_duration_ms: number
  total_audio_bytes: number
  start_battery_pct?: number
  end_battery_pct?: number
  remaining_storage_bytes?: number
}
export interface RecordingCaptureTelemetry {
  schema_version: number
  battery_curve_version?: number
  start_battery_pct?: number
  end_battery_pct?: number
  remaining_storage_bytes?: number
  end_status?: RecordingCaptureEndStatus
  wear_context?: RecordingWearContext
}
export interface RecordingSnapshot {
  recording_device?: RecordingDevice
  upload_location?: RecordingUploadLocation
  origin?: ArkmeRecordingOriginSummary
  upload_completed_at?: number
  audio_bytes?: number
  capture_telemetry?: RecordingCaptureTelemetry
  start_at?: number
  end_at?: number
  duration?: number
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
/** Host-projected Track-A wear cycle safe for Browser/Tool/SDK: never leaks raw 16-hex SN, Mongo session_ids, firmware_version, or raw mV. */
export interface DeviceWearSession {
  cycle_id: string
  recorder_suffix?: string
  start_at: number
  end_at: number
  duration_ms: number
  segment_count: number
  audio_bytes: number
  start_battery_pct?: number
  end_battery_pct?: number
  remaining_storage_bytes?: number
  end_status?: RecordingCaptureEndStatus
}
export interface DeviceWearSessionsInput {
  accountKey: string
  days?: number
  limit?: number
}
export interface DeviceWearSessionsResponse {
  days: number
  sessions: DeviceWearSession[]
  truncated?: boolean
}

/** Hardware identity is provided by Audio's accepted capture projection. */
export function recordingDeviceLabel(device: RecordingDevice | undefined, missing: string): string {
  const name = device?.name?.trim() || missing
  const serial = device?.serial_number?.trim()
  return serial ? `${name}\nSN：${serial}` : name
}

/** Binary byte size formatter aligned with iOS RecordingByteSizeFormatter (Track A). */
export function recordingByteSizeLabel(bytes?: number): string | undefined {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return undefined
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

/** Track-A battery range in percent only (never mV; absent fields remain undefined, never 0%). */
export function recordingBatteryRangeLabel(start?: number, end?: number): string | undefined {
  const valid = (v?: number) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
  const s = valid(start) ? Math.round(start!) : undefined
  const e = valid(end) ? Math.round(end!) : undefined
  if (s !== undefined && e !== undefined) return `${s}% → ${e}%`
  if (s !== undefined) return `${s}%`
  if (e !== undefined) return `${e}%`
  return undefined
}

/** Calm Track-A end_status copy key aligned with iOS RecordingCaptureEndStatus. */
export function recordingCaptureEndStatusLabel(status?: string): string | undefined {
  switch (status) {
    case 'segment_continue': return '连续分段保存'
    case 'docked': return '放回充电盒结束'
    case 'low_battery': return '低电量自动结束'
    case 'storage_full': return '存储空间已满结束'
    case 'paused': return '已暂停'
    case 'ended': return '已结束'
    default: return undefined
  }
}
