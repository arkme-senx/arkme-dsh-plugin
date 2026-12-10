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
export interface RecordingSnapshot {
  recording_device?: RecordingDevice
  upload_location?: RecordingUploadLocation
  origin?: ArkmeRecordingOriginSummary
  upload_completed_at?: number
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

/** Hardware identity is provided by Audio's accepted capture projection. */
export function recordingDeviceLabel(device: RecordingDevice | undefined, missing: string): string {
 const name = device?.name?.trim() || missing
 const serial = device?.serial_number?.trim()
 return serial ? `${name}\nSN：${serial}` : name
}
