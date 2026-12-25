// PARITY_SPEC: docs/feature-parity/recording-import-time.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：录音持久缓存、单次概览与横轴秒跳)
// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备状态快照与无感工程诊断 Phase 1 契约)
import { RecordingCacheStore, recordingCalendarCacheKey, recordingDayCacheKey } from '../../recording-cache-store.js'
import { recordingTimeZone } from '../../recording-import-time.js'
import { ImportTaskOutbox, type ImportTask } from '../../recording-import-task-outbox.js'
import { recordingImportBatchID, recordingImportDeadline } from '../../recording-workflow-contract.js'
import { recordingDeliveryQuery, type RecordingDeliveryQuery, type RecordingDeliveryPage } from '../../recording-delivery.js'
import { recordingReceiptLabel } from '../../recording-delivery.js'
import { parseRecordingLearning } from '../../recording-learning-contract.js'
import { bindingWire, executionMetadata, type ModelBinding } from '../../model-execution.js'
import {rebaseExcerptSelection,matchExcerptOriginal} from '../excerpt-original.js'
import {quoteSourceContent} from '../../message-quote.js'
import type {SelectedTextNoteQuote} from '../../selected-text-note.js'
import type { RecordingVoiceSourceQuery } from '../recording-voice-trigger-service.js'
import { parseRecordingEvidence, validateRecordingEvidenceQuery, type RecordingEvidenceQuery, type RecordingEvidenceResult } from '../../recording-evidence-contract.js'
import { RecordingStrategyService } from '../recording-strategy-service.js'
import { RecordingFileStorageService } from '../recording-file-storage-service.js'
import { recordingStrategy, type RecordingStrategy } from '../../recording-strategy-contract.js'
import { recordingUploadedByViewer } from '../../recording-coverage.js'
import { addRecordingStorageMetrics, projectRecordingDailyMetrics, recordingTextCount, type RecordingStorageMetrics } from '../../recording-daily-metrics.js'
import { addRecordingAsrInputMetrics, type RecordingAsrInputMetrics } from '../../recording-asr-input-metrics.js'
import { localRecordingDevice } from '../../recording-device.js'
import { projectWhitelistedRecordingSnapshot } from '../../recording-snapshot.js'
import {
  createRecordingOriginSealer,
  normalizeRecordingSourceTag,
  openRecordingOriginKeys,
  parseRawRecordingOrigin,
  projectRecordingOriginSummary,
  type ArkmeRecordingOriginKind,
  type RawAudioRecordingOrigin,
  type RecordingOriginBinding,
  type RecordingOriginSealer,
} from '../../recording-origin.js'
import { recordingPlaybackLocator, type RecordingPlaybackLocator } from '../../recording-playback-ref.js'
import { RecordingTranscriptVersions, isPartialRetainedTranscript, type RetainedTranscriptItem, type RetainedTranscriptOverviewItem, type RetainedTranscriptRange } from '../recording-transcript-versions.js'
import { RecordingReadOwner, type RecordingReadView, type RecordingDayReadCursor, type RecordingOwnerFragment, type RecordingOwnerDayPage, type RecordingOwnerFact, type RecordingWatchFact } from '../recording-read-owner.js'
import type { RecordingWatchInput, RecordingWatchItem, RecordingWatchPage } from '../../recording-watch.js'
import { RECORDING_DELETION_DAYS_LIMIT, RECORDING_DELETION_LIMIT, type RecordingDeletionFile, type RecordingDeletionRequest, type RecordingDeletionSelection } from '../../recording-deletion-contract.js'
import { createMessageCopyLink } from '../message-copy-link-create.js'
import type { ArkmeRecordingCachedDaySnapshot, ArkmeRecordingDaySearchCandidate, ArkmeRecordingSurfaceState, ArkmeRecordingTranscriptContext, ArkmeRecordingTranscriptLocation, ArkmeRecordingTranscriptSeekPage, ArkmeRecordingWindow } from '../../types.js'
import { recordingCreateRequestUID, sameRecordingImportBatch, recordingBatchOffset } from '../../recording-import-identity.js'
import { validRecordingImportBatch, type RecordingImportBatch } from '../../recording-workflow-contract.js'
import { parseRecordingHistory, type RecordingHistoryPage } from '../../recording-history.js'
import { parseRecordingTotalMetrics } from '../../recording-total-metrics.js'
import type { RecordingTotalsIndexPage } from '../../recording-total-metrics.js'
import { projectRecordingTotalsBucket, recordingTotalsFromDaily } from '../../recording-total-projection.js'
import { parseRecordingPresence, type RecordingPresenceSnapshot } from '../../recording-presence.js'
import type { TranscriptViewSnapshot, TranscriptViewTarget } from '../../transcript-view-contract.js'
import { recordingSearchVersion, recordingSearchIdentityHash } from '../../recording-search-version.js'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import {
  RecordingImportContractError,
  recordingImportCanonicalMimeType,
  validRecordingImportTaskId,
  sameRecordingImportIdentity,
  isUnresolvedRecordingImportJob,
  toPublicRecordingImportJob,
  type PublicRecordingImportJob,
  type PublicRecordingImportCurrentSnapshot,
  type PublicRecordingImportHistoryItem,
  type PublicRecordingImportHistoryPage,
  type PublicRecordingImportOwnerTask,
  type RecordingImportDisplayStatus,
  type RecordingImportJob,
  type RecordingImportOwnerProgress,
  type RecordingImportOwnerSession,
  type RecordingImportOwnerTaskSnapshot,
  type RecordingImportOwnerGateway,
  type RecordingImportSource,
  type RecordingDirectoryCandidate,
  type RecordingDirectorySnapshot,
} from '../../recording-import-contract.js'
import { RecordingImportQueue } from '../../recording-import-queue.js'
import { RecordingImportCoordinator, type RecordingImportGateway } from '../../recording-import-coordinator.js'
import { openRecordingImportRef, sealRecordingImportRef } from '../../recording-import-ref.js'
import { recordingImportFileNameKey } from '../../recording-import-shared.js'
import {
  isRecordingInstantOnOrAfterUnixEpoch,
  isRecordingLocalDateOnOrAfterMinimum,
  offsetRecordingDate,
  recordingZonedDate,
  recordingZonedWindow,
} from '../../recording-time.js'
import {
  buildRecordingGenerationTranscript,
  type RecordingGenerationTranscriptItem,
  projectRecordingSummaryModelConfig,
  projectRecordingVersions,
} from '../../recording-presentation.js'
import { parseRecordingSpeakerEvidence, parseRecordingSpeakerConsistency } from '../../recording-speaker-evidence.js'
import type {
  ArkmeRecordingCalendarMonth,
  ArkmeRecordingComparison,
  ArkmeRecordingTranscriptSource,
  ArkmeRecordingTranscriptPage,
  ArkmeRecordingTranscriptPageOptions,
  ArkmeRecordingDay,
  ArkmeRecordingPlayback,
  ArkmeRecordingProjectionKind,
  ArkmeRecordingSection,
  ArkmeRecordingSummaryModelConfig,
  ArkmeRecordingSummaryModelRouteUpdate,
  ArkmeRecordingSpeakerMutationResult,
  ArkmeRecordingTranscriptSection,
  ArkmeRecordingTranscriptItem,
  ArkmeRecordingWorkbenchItem,
  ArkmeRecordingSpeakerCandidate,
  ArkmeRecordingSpeakerMembers,
  ArkmeRecordingSpeakerPresence,
  ArkmeRecordingSpeakerRecommendation,
  ArkmeRecordingSpeakerCorrectionContext,
  ArkmeRecordingCorrectionRange,
  ArkmeRecordingSpeakerCorrectionInput,
  ArkmeRecordingSpeakerCorrectionUndoInput,
  ArkmeRecordingSpeakerCorrectionResult,
  ArkmeRecordingSpeakerCorrectionResultQuery,
  ArkmeRecordingVersion,
} from '../../types.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from '../service.js'
import type { ArkmePublicProfile } from '../profile-service.js'
import { RECORDING_FORWARD_MAX_SEGMENTS, type RecordingForwardGateway, type RecordingForwardInput } from '../../recording-forward-contract.js'


import type {
  ArkmeRecordingMediaIssuer,
  ArkmeRecordingProfileReader,
  ArkmeRecordingUserCandidateReader,
  RecordingServiceDependencies,
} from '../recording-service.js'

export interface RecordingCorrectionItemRefPayload {
  speakerIdentity: string
  sourceSpeakerNumber: number
  assignmentSpeakerNumber: number
  formalSpeakerId: string
  childAsrItemStartAt: number
  childAsrItemEndAt: number

  speakerRevision?: string
  version: 1
  window?: ArkmeRecordingWindow
  viewerUserId: number
  dateStamp: number
  sessionId: string
  childId: string
  asrItemIndex: number
  transcriptSource: 'system' | 'doubao'
  startAtMillis: number
  endAtMillis: number
}
export interface RecordingItemRefPayload extends RecordingCorrectionItemRefPayload {
  textStartOffset?:number
  textEndOffset?:number
  speakerReference: string
  revision: string
  speakerProvisional?: boolean
}
export interface ArkmeRecordingPrivateTranscriptItem extends ArkmeRecordingTranscriptItem {
  speakerRevision?: string
  rawTranscriptText?: string
  sourceSpeakerNumber: number
  assignmentSpeakerNumber: number
  formalSpeakerId: string
  childAsrItemStartAt: number
  childAsrItemEndAt: number

  searchVersion?: string
  recordingBelongsToViewer?: boolean
  sessionStartAtMillis?: number
  origin?: RawAudioRecordingOrigin
  fileName?: string
  readView: RecordingReadView
  playbackLocator: RecordingPlaybackLocator
  speakerReference: string
  speakerIdentity: string
  speakerDisplayIdentity: string
  generationText: string
  event: string
  textStartOffset: number
  textEndOffset: number
  textTotalLength: number
}

export interface RecordingSpeakerRefPayload {
  version: 1
  viewerUserId: number
  target:
    | { kind: 'speaker'; speakerId: string }
    | { kind: 'arkme-user'; userId: number }
}

export function retainedTranscriptLocatorKey(item: { sessionId: string; childId: string; asrItemIndex: number; startAtMillis: number; endAtMillis: number }): string {
  return JSON.stringify([item.sessionId, item.childId, item.asrItemIndex, item.startAtMillis, item.endAtMillis])
}

export function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function positiveUserId(value: unknown): number | undefined {
  const numeric = numberValue(value)
  const userId = Math.trunc(numeric)
  return Number.isSafeInteger(userId) && userId > 0 ? userId : undefined
}

export function speakerUserIds(speakerData: readonly unknown[]): number[] {
  return [...new Set(speakerData.flatMap(raw => {
    const speaker = objectValue(raw)
    const userId = positiveUserId(speaker.ref_usr_id ?? speaker.ref_user_id ?? speaker.user_id)
    return userId === undefined ? [] : [userId]
  }))]
}

export function safeFailureMessage(error: unknown): string {
  if (error instanceof ArkmePluginError) return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return '未知错误'
}

export function recordingImportErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

export const RECORDING_IMPORT_VISIBLE_LIMIT = 20
export const RECORDING_IMPORT_UPLOAD_CONCURRENCY = 2
export const RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE = 50
export const RECORDING_IMPORT_SESSION_REF_PREFIX = 'arkme-recording-import-session-v1'
export type ArkmeRecordingPrivateTranscriptSection = ArkmeRecordingTranscriptSection<ArkmeRecordingPrivateTranscriptItem>

export interface RecordingImportSessionRefPayload {
  version: 1
  viewerUserId: number
  sessionId: string
}

export function recordingBusinessStatusProjection(
  ownerProgress: RecordingImportOwnerProgress | undefined,
): { state: NonNullable<RecordingImportOwnerProgress['businessStatus']>['state']; status: RecordingImportDisplayStatus; statusDetail: string; progress: number | null } | undefined {
  const business = ownerProgress?.businessStatus
  if (business === undefined) return undefined
  switch (business.state) {
    case 'syncing':
      return { state: business.state, status: 'uploading', statusDetail: '同步中', progress: null }
    case 'incomplete':
      return { state: business.state, status: 'incomplete', statusDetail: '部分录音未收齐', progress: null }
    case 'quota_paused':
      return { state: business.state, status: 'paused', statusDetail: '额度不足已暂停', progress: null }
    case 'partial':
      return { state: business.state, status: 'partial', statusDetail: '部分完成', progress: null }
    case 'failed':
      return { state: business.state, status: 'failed', statusDetail: '处理失败', progress: null }
    case 'completed':
      return { state: business.state, status: 'completed', statusDetail: '已完成', progress: null }
    case 'processing':
      return {
        state: business.state,
        status: 'processing',
        statusDetail: '处理中',
        progress: business.progressPercent !== undefined ? business.progressPercent / 100 : null,
      }
  }
}

export function watchFactCaptureDisplayEnd(fact: RecordingWatchFact): number {
  const cc = fact.progress?.captureCoverage
  if (cc && cc.startAtMillis > 0 && cc.endAtMillis !== undefined && cc.endAtMillis >= cc.startAtMillis) {
    return fact.start_at + (cc.endAtMillis - cc.startAtMillis)
  }
  return 0
}

export function watchFactCaptureEndToken(fact: RecordingWatchFact): string | undefined {
  const cc = fact.progress?.captureCoverage
  if (!cc || cc.endAtMillis === undefined) return undefined
  return `${String(cc.endAtMillis)}:${cc.endReason ?? ''}`
}

export function watchFactNeedsProgress(fact: RecordingWatchFact): boolean {
  if (fact.capture_state === 'receiving') return true
  if (fact.transcriptState === 'processing') return true
  const status = fact.progress?.status
  if (status === 'uploading' || status === 'processing' || status === 'pending') return true
  // Physically interrupted capture whose sources may be complete (`capture_state='complete'`
  // or legacy without `capture_state`) is ambiguous in technical progress and requires
  // authoritative `business_status` reconciliation.
  return status === 'interrupted' && fact.capture_state !== 'interrupted'
}

export function recordingWatchItemStatus(
  fact: RecordingWatchFact,
  ownerProgress: RecordingImportOwnerProgress | undefined,
): {
  status: RecordingImportDisplayStatus
  statusDetail: string
  progress: number | null
  pending: boolean
  readable: boolean
} {
  const readable = fact.transcriptState === 'ready' || fact.transcriptState === 'partial'
  const business = recordingBusinessStatusProjection(ownerProgress)
  if (business !== undefined) {
    const pending = business.state === 'syncing'
      || business.state === 'processing'
      || (business.state === 'incomplete' && fact.transcriptState === 'processing')
    return {
      status: business.status,
      statusDetail: business.statusDetail,
      progress: business.progress,
      pending,
      readable,
    }
  }
  if ((ownerProgress?.pausedCount ?? 0) > 0 || fact.progress?.quotaStatus === 'recording_transcription_quota_exhausted') {
    const completed = ownerProgress?.completedCount ?? (readable ? 1 : 0)
    // Quota-paused sessions still have HasDoneChild=false and belong in `active` scope even
    // when some sibling children already succeeded; keep `status: 'paused'` and surface the
    // partial completion count in `statusDetail` so Files delivery lookup hits `active` scope.
    return {
      status: 'paused',
      statusDetail: completed > 0
        ? `${completed} 个文件已完成，${ownerProgress?.pausedCount ?? 1} 个文件因额度不足暂停`
        : '额度不足已暂停',
      progress: null,
      pending: false,
      readable,
    }
  }
  if (ownerProgress?.serviceUnavailable) {
    return { status: 'waiting', statusDetail: '服务暂时不可用，稍后自动重试', progress: null, pending: true, readable }
  }
  const isIncompleteCapture = fact.capture_state === 'interrupted'
    || (fact.progress?.status === 'interrupted'
      && fact.capture_state !== 'complete'
      && fact.progress?.terminalReason !== 'device_capture_interrupted')
  if (isIncompleteCapture) {
    return {
      status: 'incomplete',
      statusDetail: '部分录音未收齐',
      progress: null,
      pending: fact.transcriptState === 'processing',
      readable,
    }
  }
  if (fact.capture_state === 'receiving' || fact.progress?.status === 'uploading') {
    return { status: 'uploading', statusDetail: '同步中', progress: null, pending: true, readable }
  }
  // Legacy fallback (no `business_status`): `recording_progress.go` counts only succeeded children
  // in `Done`, so an all-failed or mixed succeeded+failed session can emit technical `processing`,
  // while a silent succeeded child + failed child can emit `transcript_state='failed'`.
  // Prefer complete terminal `child_status_ls` (`partial`/`failed`) when available, falling back
  // to `transcript_state='failed'` / `quotaStatus` only when child statuses do not adjudicate.
  if (fact.transcriptState !== 'processing' && ownerProgress?.displayStatus === 'partial') {
    return { status: 'partial', statusDetail: '部分完成', progress: null, pending: false, readable }
  }
  if (fact.transcriptState !== 'processing' && ownerProgress?.displayStatus === 'failed') {
    return { status: 'failed', statusDetail: '处理失败', progress: null, pending: false, readable }
  }
  if (fact.transcriptState === 'failed'
    || (fact.transcriptState !== 'processing' && fact.progress?.quotaStatus === 'recording_processing_failed' && !readable)) {
    return { status: 'failed', statusDetail: '处理失败', progress: null, pending: false, readable }
  }
  if (fact.transcriptState === 'processing' || fact.progress?.status === 'processing' || fact.progress?.status === 'pending') {
    switch (ownerProgress?.displayStatus) {
      case 'speaker-waiting': return { status: 'speaker-waiting', statusDetail: '等待识别说话人', progress: null, pending: true, readable }
      case 'speaker-recognizing': return { status: 'speaker-recognizing', statusDetail: '说话人识别中', progress: null, pending: true, readable }
      case 'transcript-waiting': return { status: 'transcript-waiting', statusDetail: '等待转写', progress: null, pending: true, readable }
      case 'transcribing': return { status: 'transcribing', statusDetail: '转写中', progress: null, pending: true, readable }
      case 'unavailable': return { status: 'processing', statusDetail: '处理中', progress: null, pending: true, readable }
      default: return { status: 'processing', statusDetail: '处理中', progress: null, pending: true, readable }
    }
  }
  const done = fact.progress?.status === 'done' || readable || fact.transcriptState === 'unavailable'
  return {
    status: 'completed',
    statusDetail: '已完成',
    progress: null,
    pending: !done,
    readable,
  }
}

export function recordingImportOwnerStatus(
  task: RecordingImportOwnerTaskSnapshot,
): { status: RecordingImportDisplayStatus; statusDetail: string; progress: number | null } {
  const owner = task.session
  const ownerProgress = task.progress
  const business = recordingBusinessStatusProjection(ownerProgress)
  if (business !== undefined) {
    return { status: business.status, statusDetail: business.statusDetail, progress: business.progress }
  }
  if ((ownerProgress?.pausedCount ?? 0) > 0) {
    const completed = ownerProgress?.completedCount ?? 0
    return { status: completed > 0 ? 'partial' : 'paused', statusDetail: completed > 0
      ? `${completed} 个文件已完成，${ownerProgress!.pausedCount} 个文件因额度不足暂停`
      : '已保存到云端 · 转写已暂停，本月录音转写额度不足', progress: null }
  }
  if (ownerProgress?.serviceUnavailable) return { status: 'waiting', statusDetail: '服务暂时不可用，稍后自动重试', progress: null }
  if (owner.delivery?.coverage === 'interrupted') return { status: 'incomplete', statusDetail: recordingReceiptLabel(owner.delivery), progress: null }
  if (owner.delivery?.coverage === 'receiving') {
    const processing = ownerProgress?.displayStatus
    const detail = processing === 'transcribing' ? '已有内容正在转写'
      : processing === 'speaker-recognizing' ? '已有内容正在识别说话人' : ''
    return { status: 'accepted', statusDetail: `${recordingReceiptLabel(owner.delivery)}${detail ? ` · ${detail}` : ''}`, progress: null }
  }
  if (!owner.hasFinishedUpload && owner.delivery?.coverage !== 'complete') return { status: 'waiting', statusDetail: '接收状态待确认', progress: null }
  if (task.processingCompleted) {
    // A terminal owner may include failed parts; optional model detail failure
    // must not erase the outcome already confirmed by the list projection.
    if (ownerProgress?.displayStatus === 'partial') return { status: 'partial', statusDetail: '部分完成', progress: null }
    if (owner.hasFailedChildren || ownerProgress?.displayStatus === 'failed') return { status: 'failed', statusDetail: '处理失败', progress: null }
    if (ownerProgress?.displayStatus === 'completed') return { status: 'completed', statusDetail: '导入完成', progress: null }
    return { status: 'completed', statusDetail: '已完成', progress: null }
  }
  if (['completed', 'partial', 'failed'].includes(ownerProgress?.displayStatus ?? '')) {
    return { status: 'processing', statusDetail: '处理中', progress: null }
  }
  switch (ownerProgress?.displayStatus) {
    case 'speaker-waiting': return { status: 'speaker-waiting', statusDetail: '等待识别说话人', progress: null }
    case 'speaker-recognizing': return { status: 'speaker-recognizing', statusDetail: '说话人识别中', progress: null }
    case 'transcript-waiting': return { status: 'transcript-waiting', statusDetail: '等待转写', progress: null }
    case 'transcribing': return { status: 'transcribing', statusDetail: '转写中', progress: null }
    case 'unavailable': return { status: 'unavailable', statusDetail: '状态不可用', progress: null }
    default: return { status: 'waiting', statusDetail: '等待中', progress: null }
  }
}

const INBOUND_RECORDING_DEVICE_CHANNELS = new Set(['pc_direct', 'mobile_direct', 'pc_import', 'mobile_import'])
const OUTBOUND_RECORDING_DEVICE_CHANNELS = new Set(['case_wifi', 'mobile_ble', 'pc_direct', 'mobile_direct', 'pc_import', 'mobile_import', 'unknown'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cleanRecordingDeviceString(value: unknown, maxBytes: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return undefined
  if (Buffer.byteLength(trimmed, 'utf8') > maxBytes) return undefined
  return trimmed
}

export function sanitizeRecordingDevicePayload(
  value: unknown,
  direction: 'inbound' | 'outbound',
): import('../../recording-snapshot.js').RecordingDevice | undefined {
  if (!isPlainRecord(value)) return undefined
  const allowedChannels = direction === 'inbound' ? INBOUND_RECORDING_DEVICE_CHANNELS : OUTBOUND_RECORDING_DEVICE_CHANNELS
  const out: Record<string, string> = {}
  const platform = cleanRecordingDeviceString(value.platform, 32)
  if (platform) out.platform = platform
  const model = cleanRecordingDeviceString(value.model, 256)
  if (model) out.model = model
  const name = cleanRecordingDeviceString(value.name, 256)
  if (name) out.name = name
  const uploadChannel = cleanRecordingDeviceString(value.upload_channel, 32)
  if (uploadChannel && allowedChannels.has(uploadChannel)) out.upload_channel = uploadChannel
  if (direction === 'outbound') {
    const sourceTag = cleanRecordingDeviceString(value.source_tag, 160)
    if (sourceTag) out.source_tag = sourceTag
    const serialNumber = cleanRecordingDeviceString(value.serial_number, 64)
    if (serialNumber) out.serial_number = serialNumber
  }
  return Object.keys(out).length > 0 ? out as unknown as import('../../recording-snapshot.js').RecordingDevice : undefined
}

export const RECORDING_IMPORT_MAX_RETRY_ATTEMPTS = 512


const MAX_INVALIDATED_SESSION_DAYS = 7

/** Single owner for shared ports, sealed-ref codecs, validation helpers, and cache invalidation utilities. */
export class RecordingSharedContext {
  readonly readOwner: RecordingReadOwner
  readonly transcriptVersions: RecordingTranscriptVersions
  readonly overviewReadOwner: RecordingReadOwner
  readonly profile: ArkmeRecordingProfileReader | undefined
  readonly media: ArkmeRecordingMediaIssuer | undefined
  readonly userCandidates: ArkmeRecordingUserCandidateReader | undefined
  readonly recordingImportSource: RecordingImportSource
  readonly recordingImportOwnerGateway: RecordingImportOwnerGateway
  readonly forwardGateway: RecordingForwardGateway
  readonly cache?: RecordingCacheStore
  speakerCacheRevision = 0
  aroundAtUnsupported = { env: '', until: 0 }
  private readonly observedCacheTimeZones = new Set<string>()

  constructor(
    readonly runtime: ServiceRuntime,
    dependencies: RecordingServiceDependencies,
  ) {
    if (runtime?.config?.fileStateDirectory) {
      this.cache = new RecordingCacheStore(runtime.config.fileStateDirectory)
    }
    this.readOwner = new RecordingReadOwner(runtime)
    this.transcriptVersions = new RecordingTranscriptVersions(runtime)
    this.overviewReadOwner = new RecordingReadOwner(runtime, 'background-read')
    this.profile = dependencies.profile
    this.media = dependencies.media
    this.userCandidates = dependencies.userCandidates
    this.forwardGateway = dependencies.forwardGateway
    this.recordingImportSource = dependencies.recordingImportSource
    this.recordingImportOwnerGateway = dependencies.recordingImportOwnerGateway
  }

  recordCacheTimeZone(timeZone: string | undefined): void {
    if (!timeZone || timeZone.length > 80) return
    if (this.observedCacheTimeZones.size >= 32 && !this.observedCacheTimeZones.has(timeZone)) return
    this.observedCacheTimeZones.add(timeZone)
  }

  clearObservedCacheTimeZones(): void {
    this.observedCacheTimeZones.clear()
  }

  /**
   * Invalidates only the day snapshots overlapping the given session timestamp ranges
   * across host-local, UTC, explicit, persisted surface-state, and observed display time zones
   * (plus calendar months via `invalidateDay`), falling back to `invalidateAccount` when
   * timestamps are missing or span more than 7 days.
   */
  invalidateSessionCache(
    userId: number,
    ranges: ReadonlyArray<{ startAtMillis: number; endAtMillis: number }>,
    extraTimeZone?: string,
  ): void {
    if (!this.cache) return
    const env = this.runtime.config.environment
    if (ranges.length === 0) {
      this.cache.invalidateAccount(env, userId)
      return
    }
    const timeZones = new Set<string | undefined>([undefined, 'UTC'])
    if (extraTimeZone) timeZones.add(recordingTimeZone(extraTimeZone))
    const surfaceTimeZone = this.cache.readSurfaceState(env, userId)?.timeZone
    if (surfaceTimeZone) timeZones.add(surfaceTimeZone)
    for (const tz of this.observedCacheTimeZones) timeZones.add(tz)

    const dayStamps = new Set<number>()
    for (const range of ranges) {
      const start = Math.trunc(range.startAtMillis)
      const end = Math.max(start, Math.trunc(range.endAtMillis))
      if (!isRecordingInstantOnOrAfterUnixEpoch(start) || !Number.isSafeInteger(end)) {
        this.cache.invalidateAccount(env, userId)
        return
      }
      if (end - start > MAX_INVALIDATED_SESSION_DAYS * 24 * 60 * 60 * 1000) {
        this.cache.invalidateAccount(env, userId)
        return
      }
      for (const tz of timeZones) {
        try {
          if (tz === undefined) {
            const startDate = new Date(start)
            const endDate = new Date(end)
            const cursor = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate())
            const last = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate())
            while (cursor.getTime() <= last.getTime()) {
              dayStamps.add(cursor.getTime())
              cursor.setDate(cursor.getDate() + 1)
            }
          } else {
            const firstDate = recordingZonedDate(start, tz)
            const lastDate = recordingZonedDate(end, tz)
            let date = firstDate
            let steps = 0
            while (date <= lastDate) {
              if (++steps > MAX_INVALIDATED_SESSION_DAYS + 3) {
                this.cache.invalidateAccount(env, userId)
                return
              }
              dayStamps.add(recordingZonedWindow(date, tz).dateStamp)
              date = offsetRecordingDate(date, 1)
            }
          }
        } catch {
          this.cache.invalidateAccount(env, userId)
          return
        }
      }
    }
    if (dayStamps.size === 0) {
      this.cache.invalidateAccount(env, userId)
      return
    }
    for (const stamp of dayStamps) {
      this.cache.invalidateDay(env, userId, stamp)
    }
  }

  assertWorkbenchEnabled(): void {
    if (this.runtime.config.recordingWorkbenchEnabled === false) {
      throw new ArkmePluginError('recording-workbench-disabled', '录音工作台当前已关闭', false, 503)
    }
  }

  async recordingImportTaskKey(sessionId: string, viewerUserId?: number, refKey?: Buffer): Promise<string> {
    const userId = viewerUserId ?? (await this.runtime.requireSession()).userId
    return createHmac('sha256', refKey ?? await this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX))
      .update(`${String(userId)}\0${sessionId}`)
      .digest('base64url')
  }

  async recordingImportSessionRef(
    owner: Pick<RecordingImportOwnerSession, 'sessionId'>,
    viewerUserId?: number,
    refKey?: Buffer,
  ): Promise<string> {
    const userId = viewerUserId ?? (await this.runtime.requireSession()).userId
    const payload: RecordingImportSessionRefPayload = {
      version: 1,
      viewerUserId: userId,
      sessionId: owner.sessionId,
    }
    return this.sealRecordingRefWithKey(
      RECORDING_IMPORT_SESSION_REF_PREFIX,
      payload,
      refKey ?? await this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
    )
  }

  async openRecordingImportSessionRef(sessionRef: string): Promise<RecordingImportSessionRefPayload> {
    const raw = await this.openRecordingRef(RECORDING_IMPORT_SESSION_REF_PREFIX, sessionRef)
    const payload: RecordingImportSessionRefPayload = {
      version: 1,
      viewerUserId: numberValue(raw.viewerUserId),
      sessionId: stringValue(raw.sessionId).trim(),
    }
    if (payload.sessionId === '') {
      throw new ArkmePluginError('recording-import-session-ref-invalid', '录音导入任务引用无效', false)
    }
    return payload
  }

  recordingSessionKey(viewerUserId: number, sessionId: string, refKey: Buffer): string {
    return createHmac('sha256', refKey).update(`recording-session:${String(viewerUserId)}:${sessionId}`).digest('base64url')
  }

  sealRecordingRefWithKey(prefix: string, payload: object, key: Buffer): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
    return `${prefix}.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`
  }

  async ensureRecordingSession(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换，请重新选择录音', false, 403)
    }
  }

  itemView(item: RecordingItemRefPayload): RecordingReadView {
    return { recording_uid: item.sessionId, revision: item.revision, source: item.transcriptSource === 'system' ? 'primary' : 'enhanced' }
  }

  itemLocator(item: RecordingCorrectionItemRefPayload): RecordingPlaybackLocator {
    return { child_id: item.childId, ordinal: item.asrItemIndex, source: item.transcriptSource === 'system' ? 'primary' : 'enhanced' }
  }

  sameRecordingSpeakerMutationTarget(candidate: ArkmeRecordingPrivateTranscriptItem, selected: RecordingItemRefPayload): boolean {
    return candidate.speakerIdentity === selected.speakerIdentity && candidate.transcriptSource === selected.transcriptSource
  }

  async openRecordingCorrectionItemRef(itemRef: string): Promise<RecordingCorrectionItemRefPayload> {
    if (typeof itemRef !== 'string' || itemRef.length > 16384) throw new ArkmePluginError('recording-item-ref-invalid', '录音片段引用无效', false, 400)
    if (!itemRef.startsWith('arkme-recording-evidence-item-v1.')) return this.openRecordingItemRef(itemRef)
    const raw = await this.openRecordingRef('arkme-recording-evidence-item-v1', itemRef)
    this.validateRecordingWindow(raw.window as ArkmeRecordingWindow | undefined)
    if (!['system', 'doubao'].includes(String(raw.transcriptSource)) || !isRecordingLocalDateOnOrAfterMinimum(Number(raw.dateStamp))
      || ![raw.sessionId, raw.childId].every(value => typeof value === 'string' && /^(?!0{24}$)[a-f0-9]{24}$/.test(value))
      || ![raw.asrItemIndex, raw.childAsrItemStartAt, raw.childAsrItemEndAt, raw.startAtMillis, raw.endAtMillis].every(value => Number.isSafeInteger(value) && Number(value) >= 0)
      || Number(raw.childAsrItemEndAt) <= Number(raw.childAsrItemStartAt) || Number(raw.endAtMillis) <= Number(raw.startAtMillis)
      || !stringValue(raw.speakerRevision) || typeof raw.formalSpeakerId !== 'string' || typeof raw.speakerIdentity !== 'string') {
      throw new ArkmePluginError('recording-item-ref-invalid', '录音片段引用已失效，请刷新后重试', false, 409)
    }
    return raw as unknown as RecordingCorrectionItemRefPayload
  }

  async openRecordingItemRef(itemRef: string): Promise<RecordingItemRefPayload> {
    const raw = await this.openRecordingRef('arkme-recording-item-v1', itemRef)
    const window = raw.window as ArkmeRecordingWindow | undefined
    this.validateRecordingWindow(window)
    const payload: RecordingItemRefPayload = {
      ...(Number.isSafeInteger(raw.textStartOffset)&&Number.isSafeInteger(raw.textEndOffset)?{textStartOffset:Number(raw.textStartOffset),textEndOffset:Number(raw.textEndOffset)}:{}),
      version: 1,
      viewerUserId: numberValue(raw.viewerUserId),
      dateStamp: numberValue(raw.dateStamp),
      ...(window ? { window } : {}),
      sessionId: stringValue(raw.sessionId).trim(),
      childId: stringValue(raw.childId).trim(),
      asrItemIndex: Math.trunc(numberValue(raw.asrItemIndex)),
      transcriptSource: raw.transcriptSource === 'doubao' ? 'doubao' : 'system',
      startAtMillis: numberValue(raw.startAtMillis), endAtMillis: numberValue(raw.endAtMillis),
      speakerReference: stringValue(raw.speakerReference), revision: stringValue(raw.revision),
      sourceSpeakerNumber: numberValue(raw.sourceSpeakerNumber),
      assignmentSpeakerNumber: numberValue(raw.assignmentSpeakerNumber),
      speakerIdentity: stringValue(raw.speakerIdentity).trim(),
      formalSpeakerId: stringValue(raw.formalSpeakerId).trim(),
      childAsrItemStartAt: numberValue(raw.childAsrItemStartAt),
      childAsrItemEndAt: numberValue(raw.childAsrItemEndAt),
      ...(raw.speakerProvisional === true ? { speakerProvisional: true } : {}),
      speakerRevision: stringValue(raw.speakerRevision),
    }
    if (!/^(?!0{24}$)[a-f0-9]{24}$/.test(payload.sessionId) || !/^[a-f0-9]{64}$/.test(payload.revision)
      || !isRecordingLocalDateOnOrAfterMinimum(payload.dateStamp) || !Number.isSafeInteger(raw.asrItemIndex)
      || !Number.isSafeInteger(raw.startAtMillis) || !Number.isSafeInteger(raw.endAtMillis) || payload.endAtMillis <= payload.startAtMillis
      || raw.transcriptSource !== 'system' && raw.transcriptSource !== 'doubao'
      || typeof raw.speakerReference !== 'string' || payload.speakerReference !== '' && !/^speaker:[a-f0-9]{16}$/.test(payload.speakerReference)) {
      throw new ArkmePluginError('recording-item-ref-invalid', '录音片段引用已失效，请刷新后重试', false, 409)
    }
    recordingPlaybackLocator(this.itemLocator(payload))
    return payload
  }

  async openRecordingSpeakerRef(speakerRef: string): Promise<RecordingSpeakerRefPayload> {
    const raw = await this.openRecordingRef('arkme-recording-speaker-v1', speakerRef)
    const target = objectValue(raw.target)
    if (target.kind === 'speaker') {
      const speakerId = stringValue(target.speakerId).trim()
      if (speakerId !== '') return {
        version: 1, viewerUserId: numberValue(raw.viewerUserId), target: { kind: 'speaker', speakerId },
      }
    }
    if (target.kind === 'arkme-user') {
      const userId = positiveUserId(target.userId)
      if (userId !== undefined) return {
        version: 1, viewerUserId: numberValue(raw.viewerUserId), target: { kind: 'arkme-user', userId },
      }
    }
    throw new ArkmePluginError('recording-speaker-ref-invalid', '说话人引用无效', false)
  }

  async openRecordingRef(prefix: string, ref: string): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    const [actualPrefix, ivText, encryptedText, tagText, ...extra] = ref.trim().split('.')
    if (actualPrefix !== prefix || ivText === undefined || encryptedText === undefined || tagText === undefined || extra.length > 0) {
      throw new ArkmePluginError('recording-ref-invalid', '录音引用无效', false)
    }
    let raw: Record<string, unknown>
    try {
      const decipher = createDecipheriv('aes-256-gcm', await this.recordingRefKey(prefix), Buffer.from(ivText, 'base64url'))
      decipher.setAuthTag(Buffer.from(tagText, 'base64url'))
      const encoded = Buffer.concat([
        decipher.update(Buffer.from(encryptedText, 'base64url')),
        decipher.final(),
      ]).toString('utf8')
      raw = objectValue(JSON.parse(encoded))
    } catch (error) {
      throw new ArkmePluginError('recording-ref-invalid', '录音引用无效', false, 400, { cause: error })
    }
    if (raw.version !== 1 || numberValue(raw.viewerUserId) !== session.userId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '录音引用与当前账号不匹配', false, 403)
    }
    return raw
  }

  recordingOriginBinding(viewerUserId: number): RecordingOriginBinding {
    return { viewerUserId, environment: this.runtime.config.environment }
  }

  async recordingOriginRefKey(): Promise<Buffer> {
    return this.recordingRefKey('arkme-recording-origin-v1')
  }

  async recordingRefKey(prefix: string): Promise<Buffer> {
    return createHash('sha256')
      .update(await this.runtime.stateStore.uniqueCode())
      .update(`\0${prefix}`)
      .digest()
  }

  recordingDayStart(dateStamp: number): Date {
    const date = Math.trunc(dateStamp)
    const dayStart = new Date(date)
    if (!isRecordingLocalDateOnOrAfterMinimum(date) || dayStart.getTime() !== date
      || dayStart.getHours() !== 0 || dayStart.getMinutes() !== 0
      || dayStart.getSeconds() !== 0 || dayStart.getMilliseconds() !== 0) {
      throw new ArkmePluginError('recording-date-invalid', '录音日期必须是本地零点', false)
    }
    return dayStart
  }

  validateRecordingWindow(window?: ArkmeRecordingWindow): void {
    if (!window) return
    try {
      if (!Number.isSafeInteger(window.dateStamp) || !Number.isSafeInteger(window.endStamp) || window.dateStamp < -26 * 3600_000 || window.endStamp <= 0 || window.endStamp <= window.dateStamp || window.endStamp - window.dateStamp > 26 * 3600_000) throw new Error()
      if (!window.timeZone || window.timeZone.length > 80 || window.date < '1970-01-01') throw new Error()
      const expected = recordingZonedWindow(window.date, window.timeZone)
      if (expected.dateStamp !== window.dateStamp || expected.endStamp !== window.endStamp) throw new Error()
      this.recordCacheTimeZone(window.timeZone)
    } catch { throw new ArkmePluginError('recording-window-invalid', '录音日期范围无效', false, 400) }
  }

  recordingDayReadRange(dateStamp: number, window?: ArkmeRecordingWindow) {
    this.validateRecordingWindow(window)
    if (window) {
      if (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000) throw new ArkmePluginError('recording-date-invalid', '录音日期无效', false, 400)
      return { startAt: window.dateStamp, endAt: window.endStamp }
    }
    const start = this.recordingDayStart(dateStamp)
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    return { startAt: start.getTime(), endAt: end.getTime() }
  }

  async recordingSpeakerProfiles(
    userIds: readonly number[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    propagateFailure = false,
    lane: 'interactive-read' | 'background-read' = 'background-read',
  ): Promise<Map<number, { displayName: string; avatarRef?: string }>> {
    if (this.profile === undefined) return new Map()
    if (userIds.length === 0) return new Map()
    try {
      const publicProfiles = await this.profile.publicProfileSummariesByUserIds(userIds, session, signal, undefined, lane)
      const entries = await Promise.all([...publicProfiles].map(async ([userId, profile]) => {
        const displayName = profile.displayName.trim() || profile.nickname.trim()
        const avatarRef = profile.avatarUrl === undefined
          ? undefined
          : await this.profile!.sealProfileImageRef(session.userId, userId)
        return [userId, {
          displayName,
          ...(avatarRef === undefined ? {} : { avatarRef }),
        }] as const
      }))
      return new Map(entries)
    } catch (error) {
      if (propagateFailure) throw error
      // Optional identity enrichment must never hide a readable transcript.
      return new Map()
    }
  }

  recordingSpeakerOptionKey(key: Buffer, viewerUserId: number, kind: 'speaker' | 'arkme-user', id: string | number): string {
    return createHmac('sha256', key)
      .update(JSON.stringify([this.runtime.config.environment, viewerUserId, kind, id])).digest('base64url')

  }
}
