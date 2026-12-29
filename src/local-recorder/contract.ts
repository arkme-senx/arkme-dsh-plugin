export interface LocalRecorderStorage {
  status: 'ready' | 'unformatted' | 'unavailable'
  totalBytes: number
  usedBytes: number
  remainingBytes: number
  remainingSeconds: number
  generation: number
  physicalBytes?: number
  audioRemainingBytes?: number
}
export interface LocalRecorderRecording {
  id: string
  sessionId: number
  startAtMillis: number | null
  durationMillis: number
  complete: boolean
  cached: boolean
  /** Optional for indexes created by older clients. Values describe verified cached pages. */
  info?: {
    audioBytes: number; cachedDurationMillis: number; endAtMillis: number | null
    batteryStartMV: number | null; batteryEndMV: number | null; firmwareVersion: number | null
    gainStartDb: number | null; gainChanges: number; vadEnabled: boolean | null; vadThreshold: number | null
    stopReason: number | null; blockCount: number; crcVerified: boolean
  }
}
export interface LocalRecorderTransfer {
  phase: 'checking' | 'reading' | 'indexing' | 'completed' | 'stopped' | 'failed'
  startedAtMillis: number; elapsedMillis: number; readMillis: number; readBytes: number
  scannedBlocks: number; totalBlocks: number | null
}
export interface LocalRecorderAudioGain {
  activeStep: number
  defaultStep: number
  minStep: number
  maxStep: number
}

export interface LocalRecorderDevice {
  id: string
  name: string
  serialNumber: string | null
  connected: boolean
  /** Distinguishes current encrypted V4/LC3 pendants from legacy V2 plaintext sync devices. */
  usbMode?: 'legacy_v2_sync' | 'current_pendant_readonly' | 'busy'
  /** Sanitized public semver (e.g. "2.3.1") when reported by DEVICE_IDENTITY. */
  firmwareVersion?: string | null
  /** Read-only audio gain metadata reported by 0x0B GET_AUDIO_GAIN (when supported). */
  audioGain?: LocalRecorderAudioGain | null
  storage: LocalRecorderStorage | null
  recordings: LocalRecorderRecording[]
  recordingCount: number
  updatedAtMillis: number
  job: { state: 'syncing' | 'completed' | 'stopped' | 'failed'; blocks: number; detail: string; transfer?: LocalRecorderTransfer } | null
}
export interface LocalRecorderSnapshot {
  supported: boolean
  reason?: string
  devices: LocalRecorderDevice[]
  cases?: import('../local-case/contract.js').LocalCaseDevice[]
  casePortsPresent?: boolean
  recorderPortsPresent?: boolean
  recoveryPortsPresent?: boolean
}
export interface LocalRecorderAudio {
  ref: string
  fileName: string
  durationMillis: number
  size: number
}
export interface LocalRecorderRecordingPage { items: LocalRecorderRecording[]; total: number; revision: number }
export interface LocalRecorderBatchImportItem {
  recordingId: string
  startAtMillis: number
  ownership: 'self' | 'other'
  timeZone?: string | undefined
}

export interface LocalRecorderBatchImportResult {
  accepted: Array<{ recordingId: string; startAtMillis: number; job: unknown }>
  failed: Array<{ recordingId: string; message: string }>
}

export type LocalRecorderOperation =
  | 'recorders.local.snapshot' | 'recorders.local.discover' | 'recorders.local.sync'
  | 'recorders.local.stop' | 'recorders.local.prepare' | 'recorders.local.import' | 'recorders.local.import-batch' | 'recorders.local.recordings'
  | 'recorders.local.case.refresh' | 'recorders.local.case.upgrade' | 'recorders.local.case.diagnostics'
  | 'recorders.local.case.wifi.list' | 'recorders.local.case.wifi.scan'
  | 'recorders.local.case.wifi.set' | 'recorders.local.case.wifi.delete'
  | 'recorders.local.case.sd.auto-clean' | 'recorders.local.case.sd.clean' | 'recorders.local.case.sd.clean-status'
