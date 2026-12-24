// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与当天跨端实时自动发现契约)
import type { RecordingDelivery } from './recording-delivery.js'
import type { RecordingImportDisplayStatus } from './recording-import-shared.js'
import type { ArkmeRecordingOriginSummary } from './recording-origin-shared.js'
import type { ArkmeRecordingWindow } from './types.js'

/**
 * Pure read-only day recording observation snapshot projected by Host from
 * Audio's `/recordings/query`, `/recordings/batch-get`, and `/get-session-deal-status`.
 * Never resumes local uploads or mutates server state.
 */
export interface RecordingWatchItem {
  kind: 'watch'
  taskKey: string
  sessionRef: string
  sessionKey: string
  ownership: 'self' | 'other'
  origin?: ArkmeRecordingOriginSummary
  fileName: string
  fileSize: number
  parsedSize: number
  durationMillis: number
  startAtMillis: number
  endAtMillis: number
  createdAtMillis: number
  updatedAtMillis: number
  ownerVersion: number
  /** Deterministic token for physical hardware capture seal (`end_at:reason`) when present in `progress.capture_coverage`. */
  captureEndToken?: string
  uploadedByViewer: boolean
  status: RecordingImportDisplayStatus
  statusDetail: string
  progress: number | null
  pending: boolean
  readable: boolean
  delivery?: RecordingDelivery
}

export interface RecordingWatchPage {
  items: RecordingWatchItem[]
  /** Number of leading items from `/recordings/query` before any `batch-get` pending enrichments. */
  headCount?: number
  nextCursor: string
  /** True when the upstream Audio `/recordings/query` endpoint emits SSE `recording_day_changed`. */
  realtimeInvalidation: boolean
  /** Task keys explicitly confirmed unavailable or moved outside the watched day by `batch-get`. */
  unavailableTaskKeys?: string[]
}

export interface RecordingWatchInput {
  dateStamp: number
  window?: ArkmeRecordingWindow
  cursor?: string
  pendingSessionRefs?: readonly string[]
}
