// PARITY_SPEC: docs/feature-parity/recording-import-time.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：录音持久缓存、单次概览与横轴秒跳)
// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备状态快照与无感工程诊断 Phase 1 契约)
import { RecordingCacheStore, recordingCalendarCacheKey, recordingDayCacheKey } from '../recording-cache-store.js'
import { recordingTimeZone } from '../recording-import-time.js'
import { ImportTaskOutbox, type ImportTask } from '../recording-import-task-outbox.js'
import { recordingImportBatchID, recordingImportDeadline } from '../recording-workflow-contract.js'
import { recordingDeliveryQuery, type RecordingDeliveryQuery, type RecordingDeliveryPage } from '../recording-delivery.js'
import { recordingReceiptLabel } from '../recording-delivery.js'
import { parseRecordingLearning } from '../recording-learning-contract.js'
import { bindingWire, executionMetadata, type ModelBinding } from '../model-execution.js'
import {rebaseExcerptSelection,matchExcerptOriginal} from './excerpt-original.js'
import {quoteSourceContent} from '../message-quote.js'
import type {SelectedTextNoteQuote} from '../selected-text-note.js'
import type { RecordingVoiceSourceQuery } from './recording-voice-trigger-service.js'
import { parseRecordingEvidence, validateRecordingEvidenceQuery, type RecordingEvidenceQuery, type RecordingEvidenceResult } from '../recording-evidence-contract.js'
import { RecordingStrategyService } from './recording-strategy-service.js'
import { RecordingFileStorageService } from './recording-file-storage-service.js'
import { recordingStrategy, type RecordingStrategy } from '../recording-strategy-contract.js'
import { recordingUploadedByViewer } from '../recording-coverage.js'
import { addRecordingStorageMetrics, projectRecordingDailyMetrics, recordingTextCount, type RecordingStorageMetrics } from '../recording-daily-metrics.js'
import { addRecordingAsrInputMetrics, type RecordingAsrInputMetrics } from '../recording-asr-input-metrics.js'
import { localRecordingDevice } from '../recording-device.js'
import { projectWhitelistedRecordingSnapshot } from '../recording-snapshot.js'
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
} from '../recording-origin.js'
import { recordingPlaybackLocator, type RecordingPlaybackLocator } from '../recording-playback-ref.js'
import { RecordingTranscriptVersions, isPartialRetainedTranscript, type RetainedTranscriptItem, type RetainedTranscriptOverviewItem, type RetainedTranscriptRange } from './recording-transcript-versions.js'
import { RecordingReadOwner, type RecordingReadView, type RecordingDayReadCursor, type RecordingOwnerFragment, type RecordingOwnerDayPage, type RecordingOwnerFact, type RecordingWatchFact } from './recording-read-owner.js'
import type { RecordingWatchInput, RecordingWatchItem, RecordingWatchPage } from '../recording-watch.js'
import { RECORDING_DELETION_DAYS_LIMIT, RECORDING_DELETION_LIMIT, type RecordingDeletionFile, type RecordingDeletionRequest, type RecordingDeletionSelection } from '../recording-deletion-contract.js'
import { createMessageCopyLink } from './message-copy-link-create.js'
import type { ArkmeRecordingCachedDaySnapshot, ArkmeRecordingDaySearchCandidate, ArkmeRecordingSurfaceState, ArkmeRecordingTranscriptContext, ArkmeRecordingTranscriptLocation, ArkmeRecordingTranscriptSeekPage, ArkmeRecordingWindow } from '../types.js'
import { recordingCreateRequestUID, sameRecordingImportBatch, recordingBatchOffset } from '../recording-import-identity.js'
import { validRecordingImportBatch, type RecordingImportBatch } from '../recording-workflow-contract.js'
import { parseRecordingHistory, type RecordingHistoryPage } from '../recording-history.js'
import { parseRecordingTotalMetrics } from '../recording-total-metrics.js'
import type { RecordingTotalsIndexPage } from '../recording-total-metrics.js'
import { projectRecordingTotalsBucket, recordingTotalsFromDaily } from '../recording-total-projection.js'
import { parseRecordingPresence, type RecordingPresenceSnapshot } from '../recording-presence.js'
import type { TranscriptViewSnapshot, TranscriptViewTarget } from '../transcript-view-contract.js'
import { recordingSearchVersion, recordingSearchIdentityHash } from '../recording-search-version.js'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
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
} from '../recording-import-contract.js'
import { RecordingImportQueue } from '../recording-import-queue.js'
import { RecordingImportCoordinator, type RecordingImportGateway } from '../recording-import-coordinator.js'
import { openRecordingImportRef, sealRecordingImportRef } from '../recording-import-ref.js'
import { recordingImportFileNameKey } from '../recording-import-shared.js'
import {
  isRecordingInstantOnOrAfterUnixEpoch,
  isRecordingLocalDateOnOrAfterMinimum,
  offsetRecordingDate,
  recordingZonedDate,
  recordingZonedWindow,
} from '../recording-time.js'
import {
  buildRecordingGenerationTranscript,
  type RecordingGenerationTranscriptItem,
  projectRecordingSummaryModelConfig,
  projectRecordingVersions,
} from '../recording-presentation.js'
import { parseRecordingSpeakerEvidence, parseRecordingSpeakerConsistency } from '../recording-speaker-evidence.js'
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
} from '../types.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'
import type { ArkmePublicProfile } from './profile-service.js'
import { RECORDING_FORWARD_MAX_SEGMENTS, type RecordingForwardGateway, type RecordingForwardInput } from '../recording-forward-contract.js'

export interface ArkmeRecordingProfileReader {
  publicProfileSummariesByUserIds(
    userIds: readonly number[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    maxAgeMillis?: number,
    lane?: 'interactive-read' | 'background-read',
  ): Promise<Map<number, ArkmePublicProfile>>
  sealProfileImageRef(viewerUserId: number, targetUserId: number): Promise<string>
}

export interface ArkmeRecordingMediaIssuer {
  issueRecordingPlaybackMediaRef(input: { viewerUserId: number; locator: RecordingPlaybackLocator }, signal?: AbortSignal): Promise<string>
  issueRecordingPlaybackMedia?(input: { viewerUserId: number; locator: RecordingPlaybackLocator }, signal?: AbortSignal): Promise<{ playbackRef: string; originKind?: ArkmeRecordingOriginKind }>
  verifyRecordingPlayback?(input: { viewerUserId: number; locator: RecordingPlaybackLocator }, signal?: AbortSignal): Promise<void>
}

export interface ArkmeRecordingUserCandidateReader {
  listRecordingSpeakerUsers(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Array<{ userId: number; label: string; avatarRef?: string }>>
}

export interface RecordingServiceDependencies {
  recordingImportGateway: RecordingImportGateway
  recordingImportOwnerGateway: RecordingImportOwnerGateway
  recordingImportSource: RecordingImportSource
  profile?: ArkmeRecordingProfileReader
  media?: ArkmeRecordingMediaIssuer
  userCandidates?: ArkmeRecordingUserCandidateReader
  forwardGateway: RecordingForwardGateway
  managedAccountReset?: boolean
}

interface RecordingCorrectionItemRefPayload {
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
interface RecordingItemRefPayload extends RecordingCorrectionItemRefPayload {
  textStartOffset?:number
  textEndOffset?:number
  speakerReference: string
  revision: string
  speakerProvisional?: boolean
}
interface ArkmeRecordingPrivateTranscriptItem extends ArkmeRecordingTranscriptItem {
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

interface RecordingSpeakerRefPayload {
  version: 1
  viewerUserId: number
  target:
    | { kind: 'speaker'; speakerId: string }
    | { kind: 'arkme-user'; userId: number }
}

function retainedTranscriptLocatorKey(item: { sessionId: string; childId: string; asrItemIndex: number; startAtMillis: number; endAtMillis: number }): string {
  return JSON.stringify([item.sessionId, item.childId, item.asrItemIndex, item.startAtMillis, item.endAtMillis])
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function positiveUserId(value: unknown): number | undefined {
  const numeric = numberValue(value)
  const userId = Math.trunc(numeric)
  return Number.isSafeInteger(userId) && userId > 0 ? userId : undefined
}

function speakerUserIds(speakerData: readonly unknown[]): number[] {
  return [...new Set(speakerData.flatMap(raw => {
    const speaker = objectValue(raw)
    const userId = positiveUserId(speaker.ref_usr_id ?? speaker.ref_user_id ?? speaker.user_id)
    return userId === undefined ? [] : [userId]
  }))]
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof ArkmePluginError) return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return '未知错误'
}

function recordingImportErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

const RECORDING_IMPORT_VISIBLE_LIMIT = 20
const RECORDING_IMPORT_UPLOAD_CONCURRENCY = 2
const RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE = 50
const RECORDING_IMPORT_SESSION_REF_PREFIX = 'arkme-recording-import-session-v1'
type ArkmeRecordingPrivateTranscriptSection = ArkmeRecordingTranscriptSection<ArkmeRecordingPrivateTranscriptItem>

interface RecordingImportSessionRefPayload {
  version: 1
  viewerUserId: number
  sessionId: string
}

function recordingBusinessStatusProjection(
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

function watchFactCaptureDisplayEnd(fact: RecordingWatchFact): number {
  const cc = fact.progress?.captureCoverage
  if (cc && cc.startAtMillis > 0 && cc.endAtMillis !== undefined && cc.endAtMillis >= cc.startAtMillis) {
    return fact.start_at + (cc.endAtMillis - cc.startAtMillis)
  }
  return 0
}

function watchFactCaptureEndToken(fact: RecordingWatchFact): string | undefined {
  const cc = fact.progress?.captureCoverage
  if (!cc || cc.endAtMillis === undefined) return undefined
  return `${String(cc.endAtMillis)}:${cc.endReason ?? ''}`
}

function watchFactNeedsProgress(fact: RecordingWatchFact): boolean {
  if (fact.capture_state === 'receiving') return true
  if (fact.transcriptState === 'processing') return true
  const status = fact.progress?.status
  if (status === 'uploading' || status === 'processing' || status === 'pending') return true
  // Physically interrupted capture whose sources may be complete (`capture_state='complete'`
  // or legacy without `capture_state`) is ambiguous in technical progress and requires
  // authoritative `business_status` reconciliation.
  return status === 'interrupted' && fact.capture_state !== 'interrupted'
}

function recordingWatchItemStatus(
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

function recordingImportOwnerStatus(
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

function sanitizeRecordingDevicePayload(
  value: unknown,
  direction: 'inbound' | 'outbound',
): import('../recording-snapshot.js').RecordingDevice | undefined {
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
  return Object.keys(out).length > 0 ? out as unknown as import('../recording-snapshot.js').RecordingDevice : undefined
}

const RECORDING_IMPORT_MAX_RETRY_ATTEMPTS = 512

export class RecordingService {
  private readonly readOwner: RecordingReadOwner
  private readonly transcriptVersions: RecordingTranscriptVersions
  private readonly overviewReadOwner: RecordingReadOwner
  private readonly recordingImports: RecordingImportCoordinator
  private readonly importRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly importRetryAttempts = new Map<string, number>()
  private readonly importCommands = new Set<string>()
  private readonly importQueue = new RecordingImportQueue(RECORDING_IMPORT_UPLOAD_CONCURRENCY)
  private importDisposed = false
  private taskSyncTimer: ReturnType<typeof setInterval> | undefined
  private taskSyncAbort = new AbortController()
  private taskSupport = new Map<number, boolean>()
  private taskOutboxes = new Map<number, ImportTaskOutbox>()
  private readonly importRuns = new Map<string, {
    controller: AbortController
    promise: Promise<void>
    startedRevision: number
  }>()
  private readonly profile: ArkmeRecordingProfileReader | undefined
  private readonly media: ArkmeRecordingMediaIssuer | undefined
  private readonly userCandidates: ArkmeRecordingUserCandidateReader | undefined
  private readonly recordingImportSource: RecordingImportSource
  private readonly recordingImportOwnerGateway: RecordingImportOwnerGateway
  private speakerCacheRevision = 0
  private readonly unsubscribeSpeakerAccount: () => void
  private readonly forwardGateway: RecordingForwardGateway
  private readonly cache?: RecordingCacheStore
  private aroundAtUnsupported = { env: '', until: 0 }

  constructor(
    private readonly runtime: ServiceRuntime,
    dependencies: RecordingServiceDependencies,
  ) {
    if (runtime?.config?.fileStateDirectory) {
      this.cache = new RecordingCacheStore(runtime.config.fileStateDirectory)
    }
    this.readOwner = new RecordingReadOwner(runtime)
    this.transcriptVersions = new RecordingTranscriptVersions(runtime)
    this.overviewReadOwner = new RecordingReadOwner(runtime, 'background-read')
    this.unsubscribeSpeakerAccount = dependencies.managedAccountReset === true
      ? () => {}
      : runtime.subscribeAccountScope(() => {
          this.clearAccountState()
        })
    this.profile = dependencies.profile
    this.media = dependencies.media
    this.userCandidates = dependencies.userCandidates
    this.forwardGateway = dependencies.forwardGateway
    this.recordingImportSource = dependencies.recordingImportSource
    this.recordingImportOwnerGateway = dependencies.recordingImportOwnerGateway
    this.recordingImports = new RecordingImportCoordinator(
      {
        getRecordingImportJob: (userId, jobId) => runtime.stateStore.getRecordingImportJob(userId, jobId),
        replaceRecordingImportJob: async (userId, job, revision, signal) => {
          const replaced = await runtime.stateStore.replaceRecordingImportJob(userId, job, revision, signal)
          if (replaced && this.taskOutboxes.has(userId)) void this.syncImportTasks(userId, this.taskSyncAbort.signal).catch(() => undefined)
          return replaced
        },
      },
      dependencies.recordingImportGateway,
      dependencies.recordingImportSource,
      async () => (await runtime.requireSession()).userId,
    )
  }

  clearAccountState(): void {
    this.stopTaskSync()
    this.speakerCacheRevision++
    for (const run of this.importRuns.values()) run.controller.abort()
    for (const timer of this.importRetryTimers.values()) clearTimeout(timer)
    this.importRetryTimers.clear()
    this.importRetryAttempts.clear()
  }

  hasActiveRecordingImports(): boolean {
    return this.importRuns.size > 0
  }

  dispose(): void {
    this.stopTaskSync()
    this.importDisposed = true
    this.speakerCacheRevision++
    this.unsubscribeSpeakerAccount()
    for (const timer of this.importRetryTimers.values()) clearTimeout(timer)
    this.importRetryTimers.clear()
    this.importRetryAttempts.clear()
    for (const run of this.importRuns.values()) run.controller.abort()
    this.cache?.dispose()
  }

  async recordingForwardCapabilities(signal?: AbortSignal): Promise<{ recordTargetsSupported: boolean }> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    return { recordTargetsSupported: await this.forwardGateway.supportsRecordTargets(session, signal) }
  }

  async forwardRecording(input: RecordingForwardInput, signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if ((input.commentText?.trim().length ?? 0) > this.runtime.config.maxTextLength
      || (input.commentText?.trim() && (!uuid.test(input.commentRecordUid ?? '') || input.commentRecordUid === input.recordUid))) {
      throw new ArkmePluginError('recording-forward-input-invalid', '录音附言过长或参数无效', false, 400)
    }
    if (!uuid.test(input.requestId) || !uuid.test(input.recordUid) || !Number.isSafeInteger(input.sendAtMillis) || input.sendAtMillis <= 0 || input.targetSourceRef.trim() === '') {
      throw new ArkmePluginError('recording-forward-input-invalid', '录音转发参数无效', false, 400)
    }
    const { selection, session } = await this.recordingCommandSelection(input.itemRefs)
    return await this.forwardGateway.forward(selection, input, session, signal)
  }

  async copyRecordingLink(itemRefs: readonly string[], signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    const { selection, session } = await this.recordingCommandSelection(itemRefs)
    const result = await createMessageCopyLink(this.runtime, [{
      kind: 'audio_session', include_audio: true, session_id: selection.sessionId,
      selection: { kind: 'long_recording_segments', segments: selection.segments.map(item => ({
        child_id: item.childId, asr_item_index: item.asrItemIndex, transcript_source: item.transcriptSource,
      })) },
    }], session, signal)
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-share-account-changed', '账号已切换，请重新选择录音', false, 409)
    return result
  }

  async soundExcerptSelection(itemRefs: string[]): Promise<import('../world-sound-contract.js').WorldSoundOwnerSelection> {
    if(!Array.isArray(itemRefs)||itemRefs.some(ref=>typeof ref!=='string'||ref.length>16384))throw new ArkmePluginError('world-sound-invalid','录音选段无效',false,400)
    const {selection}=await this.recordingCommandSelection(itemRefs)
    return {source:'recording',session_id:selection.sessionId,segments:selection.segments.map(s=>({child_id:s.childId,asr_item_index:s.asrItemIndex,transcript_source:s.transcriptSource}))}
  }

  private async recordingCommandSelection(itemRefs: readonly string[]) {
    if (itemRefs.length === 0 || itemRefs.length > RECORDING_FORWARD_MAX_SEGMENTS) throw new ArkmePluginError('recording-forward-selection-invalid', '请选择 1 至 150 个录音片段', false, 400)
    const session = await this.runtime.requireSession()
    const selected = await Promise.all(itemRefs.map(async ref => await this.openRecordingItemRef(ref)))
    const first = selected[0]!
    if (selected.some(item => item.viewerUserId !== session.userId || item.sessionId !== first.sessionId || item.dateStamp !== first.dateStamp || item.transcriptSource !== first.transcriptSource)) {
      throw new ArkmePluginError('recording-forward-selection-invalid', '请选择同一次录音、同一转写来源的片段', false, 400)
    }
    const seen = new Set<string>()
    for (const item of selected) {
      const identity = `${item.childId}:${String(item.asrItemIndex)}`
      if (seen.has(identity)) throw new ArkmePluginError('recording-forward-selection-invalid', '请勿重复选择同一录音片段', false, 400)
      seen.add(identity)
    }
    // The destination owner validates the current source after checking idempotent replay.
    // Re-reading Audio here would prevent confirming an already accepted send after source deletion.
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-forward-account-changed', '账号已切换，请重新选择录音', false, 409)
    selected.sort((left, right) => left.startAtMillis - right.startAtMillis || left.childId.localeCompare(right.childId) || left.asrItemIndex - right.asrItemIndex)
    return { session, selection: { sessionId: first.sessionId, segments: selected.map(item => ({ childId: item.childId, asrItemIndex: item.asrItemIndex, transcriptSource: item.transcriptSource })) } }
  }

  async desktopRecordingDevice(): Promise<import('../recording-snapshot.js').RecordingDevice> {
    // Keep derived desktop device_uid strictly inside Node Host (authored on /new-session);
    // browser IndexedDB / localStorage only needs human-readable display metadata.
    return await localRecordingDevice({ uploadChannel: 'pc_direct' })
  }

  async recordingSnapshot(input: import('../recording-snapshot.js').RecordingSnapshotInput, save: boolean, signal?: AbortSignal): Promise<import('../recording-snapshot.js').RecordingSnapshot> {
    signal?.throwIfAborted()
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    if (input.accountKey !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    let sessionId: string | undefined
    let job: RecordingImportJob | undefined
    if (input.sessionRef) sessionId = (await this.openRecordingImportSessionRef(input.sessionRef)).sessionId
    else if (input.importRef) {
      const ref = await this.openRecordingImportRef(input.importRef)
      job = await this.runtime.stateStore.getRecordingImportJob(ref.userId, ref.jobId)
      sessionId = job?.sessionId
    }
    if (!sessionId) throw new ArkmePluginError('recording-snapshot-pending', '录音正在上传，请稍后重试', true, 409)
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    // For Host-managed direct mic (recordingKind=1) and manual file import (recordingKind=3),
    // ensureSession() already authored and froze the authoritative recording_device on /new-session.
    // Unconditionally ignore browser-side recording_device for Host-owned jobs so a later
    // ComputerName change or missing upload_location never conflicts or forwards spoofed fields.
    const hostOwnsDevice = job !== undefined && (job.recordingKind === 1 || job.recordingKind === 3)
    const sanitizedInboundDevice = save && !hostOwnsDevice
      ? sanitizeRecordingDevicePayload(input.recording_device, 'inbound')
      : undefined
    const shouldWrite = save && (sanitizedInboundDevice !== undefined || input.upload_location !== undefined)
    let raw: unknown
    try {
      raw = await this.runtime.authenticatedAudioPost(shouldWrite ? '/api/v1/audio/recording-snapshot' : '/api/v1/audio/get-recording-snapshot', {
        session_id: sessionId,
        ...(sanitizedInboundDevice !== undefined ? { recording_device: sanitizedInboundDevice } : {}),
        ...(shouldWrite && input.upload_location ? { upload_location: input.upload_location } : {}),
      }, session, signal, { bypassCache: true })
    } catch (error) {
      if (shouldWrite && error instanceof ArkmePluginError && error.writeOutcomeUnknown !== true
        && (error.code === 'arkme-code-1001'
          || (error.upstreamStatus !== undefined && error.upstreamStatus >= 400 && error.upstreamStatus < 500
            && error.upstreamStatus !== 401 && error.upstreamStatus !== 403 && error.upstreamStatus !== 408 && error.upstreamStatus !== 429))) {
        throw new ArkmePluginError('recording-snapshot-rejected', '录音快照已被服务端拒绝', false, 409, { cause: error })
      }
      throw error
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    const rawObj = objectValue(raw)
    const rawOrigin = parseRawRecordingOrigin(rawObj.origin)
    const sanitizedDevice = sanitizeRecordingDevicePayload(rawObj.recording_device, 'outbound')
    const origin = rawOrigin
      ? projectRecordingOriginSummary(rawOrigin, this.recordingOriginBinding(session.userId), await this.recordingOriginRefKey())
      : undefined
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    return projectWhitelistedRecordingSnapshot(rawObj, sanitizedDevice, origin)
  }

  async recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal): Promise<import('../recording-file-storage.js').RecordingFileStoragePage> {
    this.assertWorkbenchEnabled()
    return new RecordingFileStorageService(this.runtime, ref => this.openRecordingImportSessionRef(ref)).query(input, signal)
  }

  async recordingDeletionPermission(expectedScope?: string, change?: { enabled?: boolean; timeZone: string }, signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const scope = `${this.runtime.config.environment}:${session.userId}`
    if (expectedScope !== undefined && expectedScope !== scope) throw new ArkmePluginError('account-changed', '账号已切换，请重新打开设置', false, 409)
    const store = this.runtime.stateStore
    if (!store.recordingDeletionPermission) throw new ArkmePluginError('recording-delete-unavailable', '录音删除设置暂不可用', false, 503)
    if (change !== undefined) {
      if (typeof change.timeZone !== 'string' || change.timeZone.length > 80) throw new ArkmePluginError('recording-date-invalid', '录音时区无效', false, 400)
      try { change = { ...change, timeZone: new Intl.DateTimeFormat('en', { timeZone: change.timeZone }).resolvedOptions().timeZone } }
      catch { throw new ArkmePluginError('recording-date-invalid', '录音时区无效', false, 400) }
    }
    await this.ensureRecordingSession(session, signal)
    const permission = await store.recordingDeletionPermission(scope, change, signal)
    await this.ensureRecordingSession(session, signal)
    return { scope, permission }
  }

  async recordingDeletionSelection(input: RecordingDeletionRequest, timeZone: string, signal?: AbortSignal): Promise<RecordingDeletionSelection> {
    this.assertWorkbenchEnabled()
    const { dates, aboveBytes } = input
    const invalid = () => new ArkmePluginError('recording-delete-selection-invalid', '请选择有效的录音日期和存储阈值', false, 400)
    if (!Array.isArray(dates) || dates.length < 1 || dates.length > RECORDING_DELETION_DAYS_LIMIT
      || dates.some(date => typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
      || new Set(dates).size !== dates.length
      || aboveBytes !== undefined && (typeof aboveBytes !== 'number' || !Number.isSafeInteger(aboveBytes) || aboveBytes < 0)) throw invalid()
    const session = await this.runtime.requireSession()
    const owner = new RecordingReadOwner(this.runtime, 'background-read')
    const days: RecordingDeletionSelection['days'] = []
    const chosen = new Map<string, RecordingOwnerFact>()
    for (const date of [...dates].sort() as string[]) {
      let window: { startAt: number; endAt: number }
      try {
        const range = recordingZonedWindow(date, timeZone)
        window = { startAt: range.dateStamp, endAt: range.endStamp }
      } catch { throw invalid() }
      if (window.endAt <= window.startAt || window.startAt < 0 || window.startAt > Date.now()) throw invalid()
      const all = await owner.recordings(window, session, signal, RECORDING_DELETION_LIMIT)
      if (all.some(fact => fact.uploaderUserId === undefined)) {
        throw new ArkmePluginError('recording-delete-owner-unavailable', '无法核实录音文件归属，请稍后重试', true, 502)
      }
      const owned = all.filter(fact => fact.uploaderUserId === session.userId)
      const metrics = await owner.calendarDayMetrics(window, session, signal, owned)
      const bytes = metrics ? recordingTotalsFromDaily(metrics).storage.bytes : null
      const selected = typeof aboveBytes !== 'number' || bytes !== null && bytes > aboveBytes
      days.push({ date, bytes, selected })
      if (!selected) continue
      for (const fact of owned) chosen.set(fact.recording_uid, fact)
      if (chosen.size > RECORDING_DELETION_LIMIT) throw new ArkmePluginError('recording-delete-selection-large', '单批最多 100 份录音，请缩小日期范围', false, 400)
    }
    const files: RecordingDeletionFile[] = []
    const ordered = [...chosen.values()].sort((a, b) => a.start_at - b.start_at || a.recording_uid.localeCompare(b.recording_uid))
    for (let offset = 0; offset < ordered.length; offset += 20) {
      const batch = ordered.slice(offset, offset + 20)
      const refs = await Promise.all(batch.map(async fact => await this.recordingImportSessionRef({ sessionId: fact.recording_uid }, session.userId)))
      const storage = await this.recordingFileStorage({ sessionRefs: refs }, signal)
      for (let position = 0; position < batch.length; position += 4) {
        const group = batch.slice(position, position + 4)
        const details = await Promise.all(group.map(async (fact, index) => {
          await this.assertRecordingImportOwnerMutationSafe(session.userId, fact.recording_uid)
          await this.ensureRecordingSession(session, signal)
          const raw = objectValue(await this.runtime.authenticatedAudioPost('/api/v1/audio/get-session-by-id', { session_id: fact.recording_uid }, session, signal, { lane: 'background-read', bypassCache: true }))
          const endAt = Math.max(fact.end_at, fact.start_at + fact.duration_ms)
          if (raw.id !== fact.recording_uid || raw.user_id !== session.userId || raw.start_at !== fact.start_at
            || raw.has_finish_spk !== true || fact.capture_state === 'receiving' || endAt <= fact.start_at) {
            throw new ArkmePluginError('recording-delete-file-not-ready', '部分录音仍在上传或已变化，请核对文件后再试', true, 409)
          }
          return { sessionId: fact.recording_uid, ownerVersion: fact.owner_version, startAt: fact.start_at, endAt,
            bytes: storage.items[position + index]!.bytes, fileName: stringValue(raw.orig_name).trim().slice(0, 255) }
        }))
        files.push(...details)
      }
    }
    await this.ensureRecordingSession(session, signal)
    return { days, files, timeZone }
  }

  /** The desktop confirmation owns the frozen account, selection and approval. */
  async deleteRecordingFromConfirmedSelection(sessionId: string, scope: string, authorize: () => Promise<void>): Promise<void> {
    const session = await this.runtime.requireSession()
    if (scope !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换，批量删除已停止', false, 409)
    const ref = await this.recordingImportSessionRef({ sessionId }, session.userId)
    await this.deleteRecordingImportSession(ref, undefined, authorize)
  }

  async recordingStrategies(input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    this.assertWorkbenchEnabled()
    if (input.action === 'recordings') {
      const start = input.startAtMillis, end = input.endAtMillis
      if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 || typeof end !== 'number'
        || !Number.isSafeInteger(end) || end <= start || end - start > 27 * 3600_000) {
        throw new ArkmePluginError('recording-strategy-invalid', '请选择一个录音日期', false, 400)
      }
      const session = await this.runtime.requireSession(), prefix = 'arkme-recording-choices-v1'
      let cursor = ''
      if (input.cursor !== undefined) {
        if (typeof input.cursor !== 'string') throw new ArkmePluginError('recording-cursor-invalid', '录音分页引用无效', false, 400)
        const previous = await this.openRecordingRef(prefix, input.cursor)
        if (previous.start !== start || previous.end !== end || typeof previous.cursor !== 'string') throw new ArkmePluginError('recording-cursor-invalid', '录音日期已变化，请刷新重试', false, 409)
        cursor = previous.cursor
      }
      const page = await this.readOwner.recordingChoices({ startAt: start, endAt: end }, session, cursor, signal)
      const items = await Promise.all(page.items.map(async row => ({
        sessionRef: await this.recordingImportSessionRef({ sessionId: row.id }, session.userId),
        startAtMillis: row.startAtMillis, endAtMillis: row.endAtMillis,
      })))
      await this.ensureRecordingSession(session, signal)
      return { items, ...(page.nextCursor ? { nextCursor: this.sealRecordingRefWithKey(prefix,
        { version: 1, viewerUserId: session.userId, start, end, cursor: page.nextCursor }, await this.recordingRefKey(prefix)) } : {}) }
    }
    if (input.action === 'sources' && typeof input.importRef === 'string') {
      if (input.sessionRef !== undefined) throw new ArkmePluginError('recording-strategy-invalid', '请提供一个录音引用', false, 400)
      const { userId, jobId } = await this.openRecordingImportRef(input.importRef)
      const job = await this.runtime.stateStore.getRecordingImportJob(userId, jobId)
      if (!job?.sessionId) throw new ArkmePluginError('recording-strategy-pending', '录音尚未上传完成', true, 409)
      input = { ...input, sessionRef: await this.recordingImportSessionRef({ sessionId: job.sessionId }, userId) }
    }
    const prefix = 'arkme-recording-strategy-v1'
    return new RecordingStrategyService(this.runtime, {
      openSession: ref => this.openRecordingImportSessionRef(ref),
      open: ref => this.openRecordingRef(prefix, ref),
      seal: async payload => this.sealRecordingRefWithKey(prefix, payload, await this.recordingRefKey(prefix)),
      playback: async (viewerUserId, locator, signal) => {
        return await this.issuePlaybackMedia({ viewerUserId, locator }, signal)
      },
    }).request(input, signal)
  }

  private async issuePlaybackMedia(
    input: { viewerUserId: number; locator: RecordingPlaybackLocator },
    signal?: AbortSignal,
  ): Promise<{ playbackRef: string; originKind?: ArkmeRecordingOriginKind }> {
    if (this.media === undefined) throw new ArkmePluginError('recording-playback-unavailable', '录音播放当前不可用', true, 503)
    if (this.media.issueRecordingPlaybackMedia !== undefined) {
      return await this.media.issueRecordingPlaybackMedia(input, signal)
    }
    return { playbackRef: await this.media.issueRecordingPlaybackMediaRef(input, signal) }
  }

  async recordingPlayback(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingPlayback> {
    this.assertWorkbenchEnabled()
    if (this.media === undefined) throw new ArkmePluginError('recording-playback-unavailable', '录音播放当前不可用', true, 503)
    const session = await this.runtime.requireSession()
    if (itemRef.startsWith('arkme-recording-retained-playback-v1.')) {
      const clip = await this.openRecordingRef('arkme-recording-retained-playback-v1', itemRef)
      if (clip.viewerUserId !== session.userId || clip.environment !== this.runtime.config.environment) {
        throw new ArkmePluginError('recording-playback-unavailable', '录音播放当前不可用', false, 403)
      }
      const locator = recordingPlaybackLocator(clip.locator)!
      if (locator.source === 'comparison') throw new ArkmePluginError('recording-playback-unavailable', '原音已不可用', false, 410)
      const startAt = Number(clip.startAt), endAt = Number(clip.endAt)
      // A retained clip may have been resegmented since the page was read.
      const key = JSON.stringify([locator.child_id, locator.ordinal, locator.source === 'primary' ? 'system' : 'doubao', 0, startAt, endAt, null])
      const { text } = await this.excerptOriginal(String(clip.sessionId), key, signal)
      if (createHash('sha256').update(text).digest('hex') !== clip.textDigest) {
        throw new ArkmePluginError('recording-playback-unavailable', '原音已不可用', false, 410)
      }
      const issued = await this.issuePlaybackMedia({ viewerUserId: session.userId, locator }, signal)
      await this.ensureRecordingSession(session, signal)
      return {
        playbackRef: issued.playbackRef,
        mimeType: 'application/octet-stream',
        startOffsetMillis: 0,
        endOffsetMillis: endAt - startAt,
        ...(issued.originKind === undefined ? {} : { originKind: issued.originKind }),
      }
    }
    const payload = await this.openRecordingCorrectionItemRef(itemRef)
    await this.ensureRecordingSession(session, signal)
    const issued = await this.issuePlaybackMedia({
      viewerUserId: payload.viewerUserId, locator: this.itemLocator(payload),
    }, signal)
    await this.ensureRecordingSession(session, signal)
    return {
      playbackRef: issued.playbackRef,
      mimeType: 'application/octet-stream',
      startOffsetMillis: 0,
      endOffsetMillis: Math.max(0, payload.endAtMillis - payload.startAtMillis),
      ...(issued.originKind === undefined ? {} : { originKind: issued.originKind }),
    }
  }

  private async speakerCacheScope(): Promise<string> {
    const key = await this.recordingRefKey('arkme-recording-speaker-v1')
    return `${this.runtime.config.environment}:${createHash('sha256').update(key).digest('hex')}`
  }

  private async assertSpeakerReadCurrent(session: ArkmeSessionCredentials, revision: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken || revision !== this.speakerCacheRevision) {
      throw new ArkmePluginError('recording-speaker-context-changed', '说话人目录已变化，请重新读取', true, 409)
    }
    signal?.throwIfAborted()
  }

  async cachedRecordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[] | null> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    const scope = await this.speakerCacheScope()
    let candidates: ArkmeRecordingSpeakerCandidate[] | undefined
    try { candidates = await this.runtime.stateStore.readRecordingSpeakerCache?.(scope, session.userId) }
    catch { /* A derived cache failure must fall through to the owner read. */ }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return candidates ?? null
  }

  private async invalidateSpeakerCache(userId: number): Promise<void> {
    this.speakerCacheRevision++
    this.cache?.invalidateAccount(this.runtime.config.environment, userId)
    try { await this.runtime.stateStore.clearRecordingSpeakerCache?.(await this.speakerCacheScope(), userId) }
    catch { /* Cache maintenance cannot change a business command outcome. */ }
  }

  async recordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[]> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-speaker-ls', {}, session, signal,
    )
    const rows = listValue(data.spk_ls)

    const userIds = speakerUserIds(rows)
    let complete = true
    const [profiles, candidateUsers] = await Promise.all([
      this.recordingSpeakerProfiles(userIds, session, signal),
      this.userCandidates?.listRecordingSpeakerUsers(session, signal).catch(() => { complete = false; return [] }) ?? [],
    ])
    const speakerRefKey = await this.recordingRefKey('arkme-recording-speaker-v1')
    const identities = new Set<string>()
    const speakerOptions = rows.flatMap(raw => {
      const speaker = objectValue(raw)
      const speakerId = stringValue(speaker.speaker_id ?? speaker.id ?? speaker.spk_id).trim()
      if (speakerId === '') return []
      const reference = stringValue(speaker.reference).trim()
      if (reference === '') throw new ArkmePluginError('recording-speaker-directory-invalid', '说话人目录缺少身份，请重试', true, 502)
      const userId = positiveUserId(speaker.ref_usr_id ?? speaker.ref_user_id ?? speaker.user_id)
      const profile = userId === undefined ? undefined : profiles.get(userId)
      const label = stringValue(speaker.nick_name ?? speaker.nickname ?? speaker.display_name ?? speaker.name).trim()
        || profile?.displayName || '未命名说话人'
      return [{ speakerId, reference, label, avatarRef: profile?.avatarRef, userId }]
    }).sort((left, right) => left.speakerId.localeCompare(right.speakerId)).filter(item => {
      // Multiple registry rows linked to the same user describe one identity.
      // Keep a stable assignment target without exposing internal IDs to UI.
      if (identities.has(item.reference)) return false
      identities.add(item.reference)
      return true
    }).map((item): ArkmeRecordingSpeakerCandidate => ({
      optionKey: this.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'speaker', item.reference),

      personKey: item.userId === undefined
        ? this.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'speaker', item.reference)
        : this.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'arkme-user', item.userId),
      speakerRef: this.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
        version: 1, viewerUserId: session.userId,
        target: { kind: 'speaker', speakerId: item.speakerId },
      }, speakerRefKey),
      label: item.label,
      ...(item.avatarRef === undefined ? {} : { avatarRef: item.avatarRef }),
      kind: 'speaker',

      isCurrentUser: item.userId === session.userId,
    }))
    const representedUserIds = new Set(rows.flatMap(raw => {
      const speaker = objectValue(raw)
      const userId = positiveUserId(speaker.ref_usr_id ?? speaker.ref_user_id ?? speaker.user_id)
      return userId === undefined ? [] : [userId]
    }))
    const userOptions = candidateUsers.filter(candidate => !representedUserIds.has(candidate.userId)).map(
      (candidate): ArkmeRecordingSpeakerCandidate => ({
        optionKey: this.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'arkme-user', candidate.userId),
        speakerRef: this.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
          version: 1,
          viewerUserId: session.userId,
          target: { kind: 'arkme-user', userId: candidate.userId },
        }, speakerRefKey),
        label: candidate.label,
        ...(candidate.avatarRef === undefined ? {} : { avatarRef: candidate.avatarRef }),
        kind: 'arkme-user',
        isCurrentUser: candidate.userId === session.userId,
      }),
    )
    const candidates = [...speakerOptions, ...userOptions]
    const scope = await this.speakerCacheScope()
    await this.assertSpeakerReadCurrent(session, revision, signal)
    try { if (complete) await this.runtime.stateStore.writeRecordingSpeakerCache?.(scope, session.userId, candidates) }
    catch { /* The fresh owner result remains usable when local storage is unavailable. */ }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return candidates
  }

  async recordingSpeakerPresence(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerPresence> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/speaker-presence/list', {}, session, signal,
    )
    const rawState = stringValue(data.state)
    if (rawState !== 'building' && rawState !== 'fresh' && rawState !== 'stale' && rawState !== 'failed') {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    if (!Array.isArray(data.items) || (rawState === 'fresh' && stringValue(data.version) === '')) {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    const speakerRefKey = await this.recordingRefKey('arkme-recording-speaker-v1')
    const directory = await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/get-speaker-ls', {}, session, signal)
    const references = new Map(listValue(directory.spk_ls).map(raw => { const row = objectValue(raw); return [stringValue(row.speaker_id ?? row.id ?? row.spk_id), stringValue(row.reference)] }))
    const items = listValue(data.items).flatMap(raw => {
      const item = objectValue(raw)
      const speakerId = stringValue(item.speaker_id).trim()
      const dayCount = numberValue(item.day_count)
      const lastSeenAt = numberValue(item.last_seen_at)
      if (speakerId === '' || !Number.isSafeInteger(dayCount) || dayCount <= 0 || !Number.isSafeInteger(lastSeenAt) || lastSeenAt <= 0) {
        throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
      }
      const reference = references.get(speakerId)
      if (!reference) throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人目录已变化，请重试', true, 502)
      return [{ optionKey: this.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'speaker', reference), dayCount, lastSeenAt }]
    })
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return {
      state: rawState,
      scope: 'all-history',
      items: rawState === 'fresh' ? items : [],
      ...(stringValue(data.version) === '' ? {} : { version: stringValue(data.version) }),
      ...(numberValue(data.updated_at) > 0 ? { updatedAt: numberValue(data.updated_at) } : {}),
      ...(numberValue(data.retry_after_ms) > 0 ? { retryAfterMs: numberValue(data.retry_after_ms) } : {}),
    }
  }

  /** Called only for an authenticated, Host-verified directory detail_ref. */
  async directorySpeakerRef(speakerId: string, viewerUserId: number): Promise<string> {
    return this.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
      version: 1, viewerUserId, target: { kind: 'speaker', speakerId },
    }, await this.recordingRefKey('arkme-recording-speaker-v1'))
  }
  /** Host verified contact candidate; assignment revalidates it against the current contact owner. */
  async directoryUserSpeakerRef(userId: number, viewerUserId: number): Promise<string> {
    return this.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
      version: 1, viewerUserId, target: { kind: 'arkme-user', userId },
    }, await this.recordingRefKey('arkme-recording-speaker-v1'))
  }

  /** Enrich only verified directory speakers; do not load contact suggestions or presence stats. */
  async directorySpeakerAvatars(speakerIds: readonly string[], viewerUserId: number, signal?: AbortSignal): Promise<Map<string, string>> {
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    if (session.userId !== viewerUserId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    if (speakerIds.length === 0) return new Map()
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-speaker-ls', {}, session, signal,
      { lane: 'background-read', key: 'directory-speaker-avatars', cacheMs: 10_000 },
    )
    if (!Array.isArray(data.spk_ls)) throw new ArkmePluginError('recording-speaker-contract-invalid', '说话人资料响应无效', true, 502)
    const wanted = new Set(speakerIds)
    const bindings = new Map<string, number>()
    for (const value of data.spk_ls) {
      const raw = objectValue(value)
      const id = stringValue(raw.speaker_id ?? raw.id ?? raw.spk_id).trim()
      const userId = positiveUserId(raw.ref_usr_id ?? raw.ref_user_id ?? raw.user_id)
      if (wanted.has(id) && userId !== undefined) bindings.set(id, userId)
    }
    const profiles = await this.recordingSpeakerProfiles([...new Set(bindings.values())], session, signal, true)
    await this.assertSpeakerReadCurrent(session, revision, signal)
    const result = new Map<string, string>()
    for (const [id, userId] of bindings) {
      const avatar = profiles.get(userId)?.avatarRef
      if (avatar) result.set(id, avatar)
    }
    return result
  }

  /** Resolves an opaque speaker reference into its authoritative speaker ID for the active viewer. */
  async resolveSpeakerIdForViewer(speakerRef: string, viewerUserId: number): Promise<string> {
    const reference = await this.openRecordingSpeakerRef(speakerRef)
    if (reference.viewerUserId !== viewerUserId || reference.target.kind !== 'speaker' || reference.target.speakerId.trim() === '') {
      throw new ArkmePluginError('recording-speaker-ref-account-mismatch', '说话人引用与当前账号不匹配', false, 403)
    }
    return reference.target.speakerId.trim()
  }

  /** All-history source identities, authorized by the same account-bound speaker reference as the UI. */
  async recordingSpeakerMembers(speakerRef: string, signal?: AbortSignal, expectedVersion?: string): Promise<ArkmeRecordingSpeakerMembers> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    const reference = await this.openRecordingSpeakerRef(speakerRef)
    if (reference.viewerUserId !== session.userId || reference.target.kind !== 'speaker') {
      throw new ArkmePluginError('recording-speaker-ref-account-mismatch', '说话人引用与当前账号不匹配', false, 403)
    }
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/speaker-presence/detail', {
        speaker_id: reference.target.speakerId,
        ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
      }, session, signal,
    )
    const state = stringValue(data.state)
    if (!['building', 'fresh', 'stale', 'failed'].includes(state)) {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    if (state === 'fresh' && (stringValue(data.version) === '' || !Array.isArray(data.items) || (data.members !== undefined && !Array.isArray(data.members)))) {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    const key = await this.recordingRefKey('arkme-recording-speaker-v1')
    const targetSpeakerId = reference.target.speakerId
    const stat = listValue(data.items).map(objectValue).find(item => item.speaker_id === targetSpeakerId)
    if (state === 'fresh' && stat !== undefined && (!Number.isSafeInteger(stat.day_count) || numberValue(stat.day_count) <= 0 || !Number.isSafeInteger(stat.last_seen_at) || numberValue(stat.last_seen_at) <= 0)) {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    const items = state !== 'fresh' ? [] : listValue(data.members).map(raw => {
      const item = objectValue(raw)
      const identity = stringValue(item.identity_key)
      const token = stringValue(item.token)
      const dayCount = numberValue(item.day_count)
      const lastSeenAt = numberValue(item.last_seen_at)
      if (stat === undefined || dayCount > numberValue(stat.day_count) || lastSeenAt > numberValue(stat.last_seen_at) || identity === '' || token === '' || !Number.isSafeInteger(dayCount) || dayCount <= 0 || !Number.isSafeInteger(lastSeenAt) || lastSeenAt <= 0) {
        throw new ArkmePluginError('recording-speaker-members-invalid', '关联说话人响应无效', true, 502)
      }
      return { identityKey: this.recordingSpeakerOptionKey(key, session.userId, 'speaker', `presence:${identity}`), token, dayCount, lastSeenAt }
    })
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return {
      state: state as ArkmeRecordingSpeakerMembers['state'], scope: 'all-history',
      dayCount: state === 'fresh' ? numberValue(stat?.day_count) : 0,
      lastSeenAt: state === 'fresh' ? numberValue(stat?.last_seen_at) : 0,
      items,
      ...(stringValue(data.version) === '' ? {} : { version: stringValue(data.version) }),
      ...(numberValue(data.retry_after_ms) > 0 ? { retryAfterMs: numberValue(data.retry_after_ms) } : {}),
    }
  }

  async recordingSpeakerRecommendation(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerRecommendation> {
    this.assertWorkbenchEnabled()
    const item = await this.openRecordingItemRef(itemRef)
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    if (session.userId !== item.viewerUserId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '录音引用与当前账号不匹配', false, 403)
    }
    // A detached interval has no independent verified embedding yet. Its former
    // acoustic track cannot supply a recommendation for this new identity.
    const groupItemCount = (await this.currentRecordingSpeakerItems(item, session, signal)).filter(candidate => this.sameRecordingSpeakerMutationTarget(candidate, item)).length
    if (item.speakerIdentity.startsWith('partition:')) return { groupItemCount }
    const similar = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/recordings/transcript/speaker/suggestion',
      { ...this.itemView(item), speaker_reference: item.speakerReference, clip_locator: this.itemLocator(item) }, session, signal,
    )
    const reference = stringValue(similar.speaker_reference).trim()
    const key = await this.recordingRefKey('arkme-recording-speaker-v1')
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (reference === '') return { groupItemCount }
    return { groupItemCount, optionKey: this.recordingSpeakerOptionKey(
      key, session.userId, 'speaker', reference,
    ) }
  }

  /** Group summaries are computed over the server's complete daily membership, never this UI page. */
  async recordingSpeakerConsistency(input: import('../types.js').ArkmeRecordingSpeakerConsistencyInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingSpeakerConsistency> {
    this.assertWorkbenchEnabled()
    if ([input.anchorRefs, input.itemRefs].some(list => !Array.isArray(list) || list.some(ref => typeof ref !== 'string' || !ref) || new Set(list).size !== list.length)
      || input.anchorRefs.length < 1 || input.anchorRefs.length > 100 || input.itemRefs.length > 50 || (input.itemRefs.length > 0 && input.anchorRefs.length !== 1)) {
      throw new ArkmePluginError('recording-consistency-invalid', '一致性查询范围无效', false)
    }
    const session = await this.runtime.requireSession(), revision = this.speakerCacheRevision
    const refs = await Promise.all([...input.anchorRefs, ...input.itemRefs].map(ref => this.openRecordingItemRef(ref)))
    const anchor = refs[0]!
    if (refs.some(item => item.viewerUserId !== session.userId || item.dateStamp !== anchor.dateStamp || item.transcriptSource !== anchor.transcriptSource)) {
      throw new ArkmePluginError('recording-consistency-scope', '请在同一账号、日期和转写版本内核对一致性', false, 409)
    }
    let raw: unknown
    try {
      raw = await this.runtime.authenticatedAudioPost('/api/v1/audio/speaker-evidence/consistency', {
        schema_version: 1, date_stamp: anchor.dateStamp,
        groups: refs.slice(0, input.anchorRefs.length).map((ref, client_index) => ({ client_index, ...this.correctionLocator(ref) })),
        items: refs.slice(input.anchorRefs.length).map((ref, client_index) => ({ client_index, ...this.correctionLocator(ref) })),
      }, session, signal, { bypassCache: true, lane: 'interactive-read' })
    } catch (error) {
      await this.assertSpeakerReadCurrent(session, revision, signal)
      if (error instanceof ArkmePluginError && [404, 501].includes(error.upstreamStatus ?? error.httpStatus)) return { supported: false }
      throw error
    }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    try { return parseRecordingSpeakerConsistency(raw, input) }
    catch { throw new ArkmePluginError('recording-consistency-contract-invalid', '一致性证据格式不完整，暂不能用于判断', true, 502) }
  }

  /** Proposed read-only API. Never fall back to a session aggregate for an interval score. */
  async recordingSpeakerEvidence(input: import('../types.js').ArkmeRecordingSpeakerEvidenceInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingSpeakerEvidence> {
    this.assertWorkbenchEnabled()
    const lists = [input.itemRefs, input.referenceA, input.referenceB]
    if (lists.some(list => !Array.isArray(list) || list.some(ref => typeof ref !== 'string' || !ref) || new Set(list).size !== list.length)
      || input.itemRefs.length < 1 || input.itemRefs.length > 50 || input.referenceA.length < 1 || input.referenceA.length > 3
      || input.referenceB.length > 3 || input.referenceA.some(ref => input.referenceB.includes(ref))) {
      throw new ArkmePluginError('recording-evidence-invalid', '请选择不同的甲乙参照，每组最多 3 段，每次最多对比 50 段', false)
    }
    const session = await this.runtime.requireSession()
    const revision = this.speakerCacheRevision
    const all = await Promise.all(lists.flat().map(ref => this.openRecordingItemRef(ref)))
    const anchor = all[0]!
    if (all.some(item => item.viewerUserId !== session.userId || (input.crossDateSelection !== true && item.dateStamp !== anchor.dateStamp) || item.transcriptSource !== anchor.transcriptSource)) {
      throw new ArkmePluginError('recording-evidence-scope', '请在同一账号、日期和转写版本内对比声音', false, 409)
    }
    const rows = all.slice(0, input.itemRefs.length)
    const a = all.slice(input.itemRefs.length, input.itemRefs.length + input.referenceA.length)
    const b = all.slice(input.itemRefs.length + input.referenceA.length)
    let raw: unknown
    try {
      raw = await this.runtime.authenticatedAudioPost('/api/v1/audio/speaker-evidence/compare', {
        schema_version: 1, date_stamp: anchor.dateStamp, ...(input.crossDateSelection === true ? { cross_date_selection: true } : {}),
        items: rows.map((item, client_index) => ({ client_index, ...this.correctionLocator(item) })),
        reference_a: a.map(item => this.correctionLocator(item)), reference_b: b.map(item => this.correctionLocator(item)),
      }, session, signal, { bypassCache: true, lane: 'interactive-read' })
    } catch (error) {
      await this.assertSpeakerReadCurrent(session, revision, signal)
      if (error instanceof ArkmePluginError && [404, 501].includes(error.upstreamStatus ?? error.httpStatus)) return { supported: false }
      throw error
    }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    try { return parseRecordingSpeakerEvidence(raw, input) }
    catch { throw new ArkmePluginError('recording-evidence-contract-invalid', '声纹证据格式不完整，暂不能用于判断', true, 502) }
  }

  /** Rehydrate only the canonical source supplied by Audio's candidate owner. */
  async recordingVoiceSourceItems(query: RecordingVoiceSourceQuery, signal?: AbortSignal): Promise<{ items: ArkmeRecordingWorkbenchItem[] }> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const window = { startAt: query.startAt, endAt: query.endAt }
    let cursor: string | undefined
    const seen = new Set<string>()
    for (;;) {
      const page = await this.readOwner.transcript(query.recordingId, 'primary', window, session, { limit: 200, revision: query.revision, ...(cursor ? { cursor } : {}) }, signal)
      const exact = page.items.find(item => item.locator.child_id === query.childId && item.locator.source === 'primary' && item.locator.ordinal === query.ordinal)
      if (exact) {
        const localDate = new Date(exact.startAt); localDate.setHours(0, 0, 0, 0)
        const date = this.recordingDayStart(localDate.getTime()).getTime()
        const projected = await this.projectWorkbenchPage(date, 'system', { ...page, items: [exact], views: [{ recording_uid: query.recordingId, source: 'primary', revision: query.revision }], totalDurationMillis: exact.endAt - exact.startAt }, session, signal)
        return { items: projected.items }
      }
      if (!page.nextCursor || seen.has(page.nextCursor)) throw new ArkmePluginError('voice-trigger-source-not-ready', '原音片段已更新，请刷新后重试', true, 409)
      seen.add(page.nextCursor); cursor = page.nextCursor
    }
  }

  /** Explicit time selection creates opaque references; no inferred acoustic membership. */
  async recordingSpeakerCorrectionItems(query: { dateStamp: number; atMillis: number; transcriptSource: 'system' | 'doubao' }, signal?: AbortSignal): Promise<{ items: ArkmeRecordingWorkbenchItem[] }> {
    if (!Number.isSafeInteger(query.dateStamp) || !Number.isSafeInteger(query.atMillis) || !['system', 'doubao'].includes(query.transcriptSource)) {
      throw new ArkmePluginError('recording-correction-invalid', '请提供明确日期、时间和转写来源', false, 400)
    }
    const end = new Date(query.dateStamp); end.setDate(end.getDate() + 1)
    if (query.atMillis < query.dateStamp || query.atMillis >= end.getTime()) throw new ArkmePluginError('recording-correction-invalid', '片段时间不属于所选日期', false, 400)
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const window = { startAt: Math.max(query.dateStamp, query.atMillis - 600_000), endAt: Math.min(end.getTime(), query.atMillis + 600_001) }
    const page = await this.readOwner.completeDay(window, query.transcriptSource === 'system' ? 'primary' : 'enhanced', session, signal)
    const transcript = await this.projectWorkbenchPage(query.dateStamp, query.transcriptSource, page, session, signal)
    if (transcript.state === 'error') throw new ArkmePluginError('recording-correction-read-failed', '附近片段读取失败', true, 502)
    return { items: transcript.items.filter(item => Math.abs(item.startAtMillis - query.atMillis) <= 600_000).toSorted((a,b) => Math.abs(a.startAtMillis - query.atMillis) - Math.abs(b.startAtMillis - query.atMillis)).slice(0,100).toSorted((a,b) => a.startAtMillis - b.startAtMillis) }
  }

  async recordingGroupRows(members: Array<{ locator: {session_id: string;child_id: string;item_index: number;transcript_source: string;start_at: number;end_at: number;revision: string}; occurred_at: number }>, signal?: AbortSignal, options?: { allowChanged?: boolean }) {
    this.assertWorkbenchEnabled()
    if(members.length>100)throw new ArkmePluginError('speaker-group-budget','成员分页超出范围',false,400)
    const session=await this.runtime.requireSession(), out=new Map<string,ArkmeRecordingWorkbenchItem>()
    const groups=new Map<string,typeof members>()
    for(const m of members){const key=`${m.locator.session_id}:${m.locator.transcript_source}`;groups.set(key,[...groups.get(key)??[],m])}
    for(const rows of groups.values()) {
      const first=rows[0]!,source=first.locator.transcript_source==='system'?'primary':'enhanced'
      const window=options?.allowChanged?{startAt:0,endAt:Number.MAX_SAFE_INTEGER}:{startAt:Math.min(...rows.map(r=>r.occurred_at)),endAt:Math.max(...rows.map(r=>r.occurred_at+r.locator.end_at-r.locator.start_at))+1}
      let cursor='',revision='';const found=new Set<number>(),seen=new Set<string>()
      for(;;){
        const page=await this.readOwner.transcript(first.locator.session_id,source,window,session,{limit:200,cursor,revision},signal);revision=page.revision
        for(let i=0;i<rows.length;i++){
          if(found.has(i))continue
          const loc=rows[i]!.locator,exact=page.items.find(x=>x.locator.child_id===loc.child_id&&x.locator.ordinal===loc.item_index&&x.speakerEdit?.start===loc.start_at&&x.speakerEdit.end===loc.end_at&&(options?.allowChanged||x.speakerEdit.revision===loc.revision))
          if(!exact)continue
          const date=new Date(exact.startAt);date.setHours(0,0,0,0)
          await this.ensureRecordingSession(session,signal)
          const result=await this.projectWorkbenchPage(date.getTime(),source==='primary'?'system':'doubao',{...page,items:[exact],views:[{recording_uid:first.locator.session_id,source,revision}],totalDurationMillis:exact.endAt-exact.startAt},session,signal)
          if(result.items.length!==1)throw new ArkmePluginError('speaker-group-changed','分组片段已变化，请重新读取',true,409)
          out.set(JSON.stringify(rows[i]!.locator),result.items[0]!);found.add(i)
        }
        if(found.size===rows.length)break
        if(!page.nextCursor||seen.has(page.nextCursor))throw new ArkmePluginError('speaker-group-changed','分组片段已变化，请重新读取',true,409)
        cursor=page.nextCursor;seen.add(cursor)
      }
    }
    await this.ensureRecordingSession(session,signal)
    return members.map(member=>{const item=out.get(JSON.stringify(member.locator));if(!item)throw new ArkmePluginError('speaker-group-changed','分组片段已变化，请重新读取',true,409);return item})
  }

  async recordingCorrectionSample(locator: { sessionId: string; childId: string; start: number; end: number; num: number }, signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    let cursor = '', revision = ''
    const seen = new Set<string>()
    for (;;) {
      const page = await this.readOwner.transcript(locator.sessionId, 'primary', { startAt: 0, endAt: Number.MAX_SAFE_INTEGER }, session, { limit: 200, cursor, revision }, signal)
      revision = page.revision
      // Representative sample timestamps are child-relative, not wall-clock time.
      const exact = page.items.find(item => item.locator.child_id === locator.childId && item.speakerEdit?.start === locator.start && item.speakerEdit.end === locator.end && item.speakerEdit.sourceNumber === locator.num)
      if (exact) {
        const date = new Date(exact.startAt); date.setHours(0, 0, 0, 0)
        const transcript = await this.projectWorkbenchPage(date.getTime(), 'system', { ...page, items: [exact], views: [{ recording_uid: locator.sessionId, source: 'primary', revision }], totalDurationMillis: exact.endAt - exact.startAt }, session, signal)
        if (transcript.items.length === 1) return transcript.items[0]!
      }
      if (!page.nextCursor || seen.has(page.nextCursor)) break
      seen.add(page.nextCursor); cursor = page.nextCursor
    }
    throw new ArkmePluginError('speaker-sample-changed', '片段已变化，请重新查找', true, 409)
  }

  /** Proposed v1 owner API. An absent route is explicitly unavailable, never a local-only correction. */
  async recordingSpeakerCorrectionContext(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionContext> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession(), revision = this.speakerCacheRevision
    const item = await this.openRecordingCorrectionItemRef(itemRef)
    if (item.viewerUserId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    await this.assertSpeakerReadCurrent(session, revision, signal)
    let raw: Record<string, unknown>
    try {
      raw = objectValue(await this.runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/context',
        { item: this.correctionLocator(item), date_stamp: item.dateStamp }, session, signal, { bypassCache: true, lane: 'interactive-read' }))
    } catch (error) {
      await this.assertSpeakerReadCurrent(session, revision, signal)
      if (error instanceof ArkmePluginError && [404, 501].includes(error.upstreamStatus ?? error.httpStatus)) return { supported: false }
      throw error
    }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (raw.supported === false) return { supported: false }
    if (raw.supported !== true || raw.schema_version !== 1 || !stringValue(raw.version).trim()
      || !Number.isInteger(raw.max_items) || Number(raw.max_items) < 1 || Number(raw.max_items) > 100
      || !['unknown', 'in_person', 'playback'].includes(String(raw.sound_source)) || !Array.isArray(raw.excluded_speakers)) {
      throw new ArkmePluginError('recording-correction-contract-invalid', '纠错信息暂不可用，请稍后重试', true, 502)
    }
    const key = await this.recordingRefKey('arkme-recording-speaker-v1')
    // Correction facts use database IDs; the refactored directory owns canonical identities.
    const directory = raw.excluded_speakers.length === 0 ? {} : await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/get-speaker-ls', {}, session, signal)
    const references = new Map(listValue(directory.spk_ls).map(value => {
      const person = objectValue(value)
      return [stringValue(person.speaker_id ?? person.id ?? person.spk_id), stringValue(person.reference)]
    }))
    const excludedSpeakers = raw.excluded_speakers.map(value => {
      const person = objectValue(value), reference = references.get(stringValue(person.speaker_id))
      if (!stringValue(person.speaker_id).trim() || !stringValue(person.label).trim()) throw new ArkmePluginError('recording-correction-contract-invalid', '纠错人物信息无效', true, 502)
      return { optionKey: reference ? this.recordingSpeakerOptionKey(key, session.userId, 'speaker', reference) : '', label: stringValue(person.label) }
    })
    const last = objectValue(raw.last_correction)
    const parseRanges = (value: unknown): ArkmeRecordingCorrectionRange[] => {
      if (!Array.isArray(value)) throw new ArkmePluginError('recording-correction-contract-invalid', '纠错范围无效，请重新读取', true, 502)
      let end = 0
      return value.map(v => {
        const row = objectValue(v)
        const start = Number(row.start_offset_millis), stop = Number(row.end_offset_millis)
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || start < end || stop <= start
          || !stringValue(row.label).trim() || typeof row.human !== 'boolean'
          || !['unknown', 'in_person', 'playback'].includes(String(row.sound_source))) {
          throw new ArkmePluginError('recording-correction-contract-invalid', '纠错范围无效，请重新读取', true, 502)
        }
        end = stop
        return { startOffsetMillis: start, endOffsetMillis: stop, label: String(row.label), human: row.human,
          soundSource: row.sound_source as ArkmeRecordingCorrectionRange['soundSource'] }
      })
    }
    const ranges = raw.ranges === undefined ? undefined : parseRanges(raw.ranges)
    const undoRanges = last.ranges === undefined ? undefined : listValue(last.ranges).map(v => {
      const row = objectValue(v), occurredAt = Number(row.occurred_at)
      const startOffsetMillis = Number(row.start_offset_millis), endOffsetMillis = Number(row.end_offset_millis)
      if (!Number.isSafeInteger(occurredAt) || occurredAt <= 0 || !Number.isSafeInteger(startOffsetMillis) || startOffsetMillis < 0
        || !Number.isSafeInteger(endOffsetMillis) || endOffsetMillis <= startOffsetMillis) {
        throw new ArkmePluginError('recording-correction-contract-invalid', '撤销范围无效，请重新读取', true, 502)
      }
      return { occurredAt, startOffsetMillis, endOffsetMillis, before: parseRanges(row.before), after: parseRanges(row.after) }
    })
    const undoRef = last.can_undo === true && stringValue(last.id) ? await this.sealCorrectionUndo(item, String(last.id)) : undefined
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return { supported: true, version: String(raw.version), maxItems: Number(raw.max_items),
      soundSource: raw.sound_source as 'unknown' | 'in_person' | 'playback', excludedSpeakers,
      ...(ranges ? { ranges } : {}), ...(undoRanges ? { undoRanges } : {}),
      ...(undoRef ? { undoRef } : {}),
      ...(stringValue(last.id) ? { learningRef: await this.sealCorrectionLearning(item, String(last.id), last.learning_item) } : {}) }
  }

  /** Read and explicit computation share opaque account/day-bound references. */
  async recordingSpeakerEvidenceQuery(query: RecordingEvidenceQuery, signal?: AbortSignal): Promise<RecordingEvidenceResult> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession(), revision = this.speakerCacheRevision
    try { validateRecordingEvidenceQuery(query) }
    catch (cause) { throw new ArkmePluginError('recording-evidence-invalid', '证据查询范围无效', false, 400, { cause }) }
    const lists = [query.groupRefs ?? [], query.itemRefs ?? [], query.referenceA ?? [], query.referenceB ?? []]
    const refs = [...new Set(lists.flat())]
    if (query.action !== 'capabilities' && refs.length === 0) throw new ArkmePluginError('recording-evidence-invalid', '请选择证据片段', false, 400)
    const opened = await Promise.all(refs.map(async ref => [ref, await this.openRecordingCorrectionItemRef(ref)] as const))
    const byRef = new Map(opened), primary = opened[0]?.[1]
    for (const [, item] of opened) {
      if (item.viewerUserId !== session.userId || item.dateStamp !== primary!.dateStamp || item.transcriptSource !== primary!.transcriptSource || JSON.stringify(item.window) !== JSON.stringify(primary!.window)) throw new ArkmePluginError('recording-evidence-scope-invalid', '片段必须属于当前账号的同日同转写来源', false, 403)
      if (!item.speakerRevision) throw new ArkmePluginError('recording-evidence-refresh-required', '请刷新后重新选择片段', false, 409)
    }
    const selections = this.correctionSelections(query.selections, byRef)
    const locate = (ref: string) => ({ ...this.correctionLocator(byRef.get(ref)!), ...(selections.has(ref) ? { selection: selections.get(ref) } : {}) })
    const coordinates = lists.map(list => list.map(ref => {
      const loc = locate(ref), span = loc.selection ?? loc
      return `${loc.session_id}:${loc.child_id}:${loc.transcript_source}:${loc.item_index}:${span.start_at}:${span.end_at}`
    }))
    if (coordinates.some(list => new Set(list).size !== list.length) || coordinates[2]!.some(key => coordinates[3]!.includes(key))) {
      throw new ArkmePluginError('recording-evidence-invalid', '证据片段或甲乙参照重复', false, 400)
    }
    const body = { schema_version: 1, ...(primary ? { date_stamp: primary.dateStamp, day_end: primary.window?.endStamp ?? new Date(new Date(primary.dateStamp).setDate(new Date(primary.dateStamp).getDate() + 1)).getTime() } : {}),
      groups: lists[0]!.map((ref, client_index) => ({ ...locate(ref), client_index })), items: lists[1]!.map((ref, client_index) => ({ ...locate(ref), client_index })), reference_a: lists[2]!.map(locate), reference_b: lists[3]!.map(locate), version: query.version, cursor: query.cursor, sort: query.sort, limit: query.limit }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    let raw: Record<string, unknown>
    try { raw = objectValue(await this.runtime.authenticatedAudioPost<Record<string, unknown>>(`/api/v1/audio/speaker-evidence/${query.action}`, body, session, signal, { bypassCache: true, lane: query.action === 'build' ? 'write' : 'interactive-read' })) }
    catch (error) { await this.assertSpeakerReadCurrent(session, revision, signal); if (error instanceof ArkmePluginError && [404, 501].includes(error.upstreamStatus ?? error.httpStatus ?? 0)) return { supported: false }; throw error }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (!['members', 'candidates'].includes(query.action) || raw.supported === false) {
      try { return parseRecordingEvidence(raw, query) }
      catch (cause) { throw new ArkmePluginError('recording-evidence-contract-invalid', '声纹证据格式不完整，暂不能用于判断', true, 502, { cause }) }
    }
    if (!primary || typeof raw.version !== 'string' || !raw.version || (query.version !== undefined && query.version !== '' && raw.version !== query.version) || !Array.isArray(raw.items) || raw.items.length > (query.limit ?? 50) || (!Number.isSafeInteger(raw.total_count) || Number(raw.total_count) < raw.items.length) || typeof raw.has_more !== 'boolean' || typeof raw.next_cursor !== 'string' || raw.next_cursor.length > 4096 || raw.has_more !== (raw.next_cursor.length > 0) || (raw.has_more && (raw.items.length === 0 || raw.next_cursor === query.cursor))) throw new ArkmePluginError('recording-evidence-contract-invalid', '成员响应无效', true, 502)
    const refKey = await this.recordingRefKey('arkme-recording-evidence-item-v1')
    await this.assertSpeakerReadCurrent(session, revision, signal)
    const seen = new Set<string>()
    const items = raw.items.map(value => {
      const row = objectValue(value), loc = objectValue(row.locator)
      if (loc.transcript_source !== primary.transcriptSource || ![loc.session_id, loc.child_id].every(value => typeof value === 'string' && /^(?!0{24}$)[a-f0-9]{24}$/.test(value)) || ![loc.session_id, loc.child_id, loc.revision, row.group].every(value => typeof value === 'string' && value.length > 0) || ![loc.item_index, loc.start_at, loc.end_at, row.start_at, row.source_number, row.assignment_number].every(Number.isSafeInteger) || Number(loc.end_at) <= Number(loc.start_at) || typeof row.text !== 'string' || !(row.deviation === null || (typeof row.deviation === 'number' && Number.isFinite(row.deviation) && row.deviation >= 0 && row.deviation <= 2))) throw new ArkmePluginError('recording-evidence-contract-invalid', '成员定位无效', true, 502)
      const identity = `${loc.session_id}:${loc.child_id}:${loc.transcript_source}:${loc.item_index}`
      if (seen.has(identity)) throw new ArkmePluginError('recording-evidence-contract-invalid', '成员定位重复', true, 502)
      seen.add(identity)
      const startAtMillis = Number(row.start_at), endAtMillis = startAtMillis + Number(loc.end_at) - Number(loc.start_at)
      if (!Number.isSafeInteger(endAtMillis) || startAtMillis < primary.dateStamp || startAtMillis >= body.day_end! || Number(loc.item_index) < 0 || Number(loc.start_at) < 0) throw new ArkmePluginError('recording-evidence-contract-invalid', '成员日期或定位无效', true, 502)
      const formal = stringValue(row.formal_speaker_id)
      if (formal && !/^[a-f0-9]{24}$/.test(formal)) throw new ArkmePluginError('recording-evidence-contract-invalid', '成员身份无效', true, 502)
      const payload: RecordingCorrectionItemRefPayload = { version: 1, viewerUserId: session.userId, dateStamp: primary.dateStamp, transcriptSource: primary.transcriptSource, ...(primary.window ? { window: primary.window } : {}), sessionId: String(loc.session_id), childId: String(loc.child_id), asrItemIndex: Number(loc.item_index), childAsrItemStartAt: Number(loc.start_at), childAsrItemEndAt: Number(loc.end_at), speakerRevision: String(loc.revision), sourceSpeakerNumber: Number(row.source_number), assignmentSpeakerNumber: Number(row.assignment_number), speakerIdentity: String(row.group), formalSpeakerId: /^0{24}$/.test(formal) ? '' : formal, startAtMillis, endAtMillis }
      return { itemRef: this.sealRecordingRefWithKey('arkme-recording-evidence-item-v1', payload, refKey), groupKey: createHmac('sha256', refKey).update(`speaker:${session.userId}:${row.group}`).digest('base64url'), startAtMillis, endAtMillis, text: row.text, deviation: row.deviation as number | null }
    })
    return { version: raw.version, totalCount: Number(raw.total_count), items, nextCursor: raw.next_cursor, hasMore: raw.has_more }
  }

  private correctionSelections(selections: RecordingEvidenceQuery['selections'], items: ReadonlyMap<string, RecordingCorrectionItemRefPayload>) {
    const selected = new Map<string, { start_at: number; end_at: number }>()
    if (selections === undefined) return selected
    if (!Array.isArray(selections) || selections.length > items.size) throw new ArkmePluginError('recording-correction-invalid', '区间选择无效', false, 400)
    for (const selection of selections) {
      if (!selection || typeof selection !== 'object') throw new ArkmePluginError('recording-correction-invalid', '区间选择无效', false, 400)
      const item = items.get(selection.itemRef)
      if (!item || selected.has(selection.itemRef) || !Number.isSafeInteger(selection.startOffsetMillis) || !Number.isSafeInteger(selection.endOffsetMillis)
        || selection.startOffsetMillis < 0 || selection.endOffsetMillis > item.childAsrItemEndAt - item.childAsrItemStartAt || selection.startOffsetMillis >= selection.endOffsetMillis) {
        throw new ArkmePluginError('recording-correction-invalid', '区间超出原转写片段', false, 400)
      }
      selected.set(selection.itemRef, { start_at: item.childAsrItemStartAt + selection.startOffsetMillis, end_at: item.childAsrItemStartAt + selection.endOffsetMillis })
    }
    return selected
  }

  private correctionLocator(item: RecordingCorrectionItemRefPayload) {
    if (!item.speakerRevision) throw new ArkmePluginError('recording-correction-unavailable', '请刷新录音后再纠错', true, 409)
    return { session_id: item.sessionId, child_id: item.childId, item_index: item.asrItemIndex,
      transcript_source: item.transcriptSource, start_at: item.childAsrItemStartAt, end_at: item.childAsrItemEndAt, revision: item.speakerRevision }
  }

  private async sealCorrectionLearning(item: RecordingCorrectionItemRefPayload, correctionId: string, originalLocator?: unknown) {
    const prefix = 'arkme-recording-learning-v1'
    const locator = originalLocator === undefined ? this.correctionLocator(item) : objectValue(originalLocator)
    if (!stringValue(locator.session_id) || !stringValue(locator.child_id) || !Number.isSafeInteger(locator.item_index) || !Number.isSafeInteger(locator.start_at) || !Number.isSafeInteger(locator.end_at) || Number(locator.end_at) <= Number(locator.start_at)) throw new ArkmePluginError('recording-learning-invalid', '学习来源引用无效', true, 502)
    return this.sealRecordingRefWithKey(prefix, { version: 1, viewerUserId: item.viewerUserId,
      environment: this.runtime.config.environment, item: locator, correctionId }, await this.recordingRefKey(prefix))
  }

  async recordingSpeakerLearning(learningRef: string, retryRef?: string, signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession(), revision = this.speakerCacheRevision
    const prefix = 'arkme-recording-learning-v1', ref = await this.openRecordingRef(prefix, learningRef)
    if (ref.environment !== this.runtime.config.environment || !stringValue(ref.correctionId) || !ref.item) throw new ArkmePluginError('recording-learning-invalid', '学习状态引用无效', false, 403)
    const body: Record<string, unknown> = { item: ref.item, correction_id: ref.correctionId }
    if (retryRef !== undefined) {
      const retry = await this.openRecordingRef('arkme-recording-learning-retry-v1', retryRef)
      if (retry.environment !== ref.environment || retry.correctionId !== ref.correctionId || retry.anchorHash !== createHash('sha256').update(JSON.stringify(ref.item)).digest('hex')) throw new ArkmePluginError('recording-learning-invalid', '重试不属于当前纠错', false, 403)
      body.job_id = retry.jobId; body.expected_attempt = retry.attempt
    }
    const raw = objectValue(await this.runtime.authenticatedAudioPost(`/api/v1/audio/speaker-corrections/learning${retryRef === undefined ? '' : '/retry'}`, body, session, signal,
      { bypassCache: true, lane: retryRef === undefined ? 'interactive-read' : 'write' }))
    const result = await parseRecordingLearning(raw, String(ref.correctionId), async (jobId, attempt) => {
      const retryPrefix = 'arkme-recording-learning-retry-v1'
      return this.sealRecordingRefWithKey(retryPrefix, { version: 1, viewerUserId: session.userId, environment: ref.environment,
        correctionId: ref.correctionId, anchorHash: createHash('sha256').update(JSON.stringify(ref.item)).digest('hex'), jobId, attempt }, await this.recordingRefKey(retryPrefix))
    })
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return result
  }

  private async sealCorrectionUndo(item: RecordingCorrectionItemRefPayload, correctionId: string) {
    return this.sealRecordingRefWithKey('arkme-recording-correction-v1',
      { version: 1, viewerUserId: item.viewerUserId, dateStamp: item.dateStamp, childId: item.childId, sessionId: item.sessionId, transcriptSource: item.transcriptSource, itemIndex: item.asrItemIndex, correctionId },
      await this.recordingRefKey('arkme-recording-correction-v1'))
  }

  async previewRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingSpeakerCorrectionPreview> {
    const { body, session, revision } = await this.prepareRecordingSpeakerCorrection(input, signal)
    // Resolve alone validates metadata; HEAD also checks the owned physical audio.
    // Keep receipt recovery independent of media that may disappear after commit.
    if (input.selections?.length) {
      if (!this.media?.verifyRecordingPlayback) throw new ArkmePluginError('recording-material-unavailable', '暂时无法验证原音，请更新客户端后重试', true, 503)
      for (const selection of input.selections) {
        const item = await this.openRecordingCorrectionItemRef(selection.itemRef)
        await this.media.verifyRecordingPlayback({ viewerUserId: session.userId, locator: this.itemLocator(item) }, signal)
      }
    }
    const raw = objectValue(await this.runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/preview', body, session, signal, { lane: 'interactive-read', bypassCache: true }))
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (raw.schema_version !== 1 || raw.affected_count !== input.itemRefs.length || !stringValue(raw.intent_token) || !Number.isSafeInteger(raw.expires_at) || !stringValue(raw.selection_version) || !stringValue(raw.evidence_version)) throw new ArkmePluginError('recording-preview-invalid', '预检响应无效', false, 502)
    return { affectedCount: Number(raw.affected_count), intentToken: String(raw.intent_token), expiresAt: Number(raw.expires_at), selectionVersion: String(raw.selection_version), evidenceVersion: String(raw.evidence_version) }
  }

  async applyRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    let prepared: Awaited<ReturnType<RecordingService['prepareRecordingSpeakerCorrection']>>
    try { prepared = await this.prepareRecordingSpeakerCorrection(input, signal) }
    catch (error) {
      // No owner apply request has been sent during preparation. Distinguish a
      // definite scope/reference rejection from an uncertain write response.
      if (error instanceof ArkmePluginError && [400, 403, 409, 410].includes(error.upstreamStatus ?? error.httpStatus)) {
        throw new ArkmePluginError('recording-correction-rejected', error.message, false, error.httpStatus, { cause: error })
      }
      throw error
    }
    const { body, primary, session } = prepared
    return await this.writeRecordingCorrection('apply', primary, session, body, input.itemRefs.length, signal)
  }

  private async prepareRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ArkmePluginError('recording-correction-invalid', '纠错请求无效', false, 400)
    const session = await this.runtime.requireSession(), revision = this.speakerCacheRevision
    const primary = await this.openRecordingCorrectionItemRef(input.itemRef)
    this.assertCorrectionWrite(input.expectedVersion, input.idempotencyKey)
    if (!Array.isArray(input.itemRefs) || input.itemRefs.length < 1 || input.itemRefs.length > 100
      || input.itemRefs.some(ref => typeof ref !== 'string' || !ref || ref.length > 16384)
      || (input.intentToken !== undefined && (typeof input.intentToken !== 'string' || !input.intentToken || input.intentToken.length > 16384))
      || (input.preserveAssignment !== undefined && typeof input.preserveAssignment !== 'boolean')
      || (input.crossDateSelection !== undefined && typeof input.crossDateSelection !== 'boolean')
      || typeof input.detach !== 'boolean' || (input.rejectCurrent !== undefined && typeof input.rejectCurrent !== 'boolean') || (input.soundSource !== undefined && !['unknown', 'in_person', 'playback'].includes(input.soundSource))) {
      throw new ArkmePluginError('recording-correction-invalid', '请选择有效的纠错范围', false)
    }
    const items = await Promise.all(input.itemRefs.map(ref => this.openRecordingCorrectionItemRef(ref)))
    const key = (item: RecordingCorrectionItemRefPayload) => `${item.childId}:${item.asrItemIndex}:${item.transcriptSource}`
    if (primary.viewerUserId !== session.userId || items.some(item => item.viewerUserId !== session.userId
      || item.transcriptSource !== primary.transcriptSource
      || (!input.crossDateSelection && (item.dateStamp !== primary.dateStamp || JSON.stringify(item.window) !== JSON.stringify(primary.window))))
      || new Set(items.map(key)).size !== items.length) {
      throw new ArkmePluginError('recording-correction-scope-invalid', '纠错范围已变化，请重新选择', false, 409)
    }
    // The owner validates current facts after replaying an existing receipt.
    // Local semantic prechecks would reject a safe retry after a lost response.
    let rejectedSpeakerId = input.rejectCurrent ? primary.formalSpeakerId : ''
    if (input.rejectedSpeakerRef) {
      if (input.rejectCurrent) throw new ArkmePluginError('recording-correction-invalid', '只能指定一个排除人物', false)
      const person = await this.openRecordingSpeakerRef(input.rejectedSpeakerRef)
      if (person.viewerUserId !== session.userId || person.target.kind !== 'speaker') throw new ArkmePluginError('recording-correction-person-invalid', '纠错人物无效', false, 403)
      rejectedSpeakerId = person.target.speakerId
    }
    if ((input.rejectCurrent && !rejectedSpeakerId) || (!rejectedSpeakerId && input.soundSource === undefined && !input.detach && !input.target && !input.rejectedCandidateItemRef)) {
      throw new ArkmePluginError('recording-correction-empty', '请选择需要纠正的内容', false)
    }
    const selected = this.correctionSelections(input.selections, new Map(input.itemRefs.map((ref, index) => [ref, items[index]!])))
    let target: { kind: string; speaker_id?: string; name?: string } | undefined
    if (input.target !== undefined) {
      if (!input.target || typeof input.target !== 'object' || (input.detach && ['existing', 'new'].includes(input.target.kind))) throw new ArkmePluginError('recording-correction-invalid', '目标人物与取消归属不能同时指定', false, 400)
      if (input.target.kind === 'unknown' || input.target.kind === 'anonymous') target = { kind: input.target.kind }
      else if (input.target.kind === 'new' && typeof input.target.name === 'string' && input.target.name.trim() && [...input.target.name.trim()].length <= 80) target = { kind: 'new', name: input.target.name.trim() }
      else if (input.target.kind === 'existing') {
        const person = await this.openRecordingSpeakerRef(input.target.speakerRef)
        if (person.viewerUserId !== session.userId || person.target.kind !== 'speaker') throw new ArkmePluginError('recording-correction-person-invalid', '目标人物无效', false, 403)
        target = { kind: 'existing', speaker_id: person.target.speakerId }
      } else throw new ArkmePluginError('recording-correction-invalid', '目标人物无效', false, 400)
    }
    let rejectedCandidateItem: ReturnType<RecordingService['correctionLocator']> | undefined
    if (input.rejectedCandidateItemRef) {
      if (rejectedSpeakerId) throw new ArkmePluginError('recording-correction-invalid', '只能指定一个排除身份', false, 400)
      const candidate = await this.openRecordingCorrectionItemRef(input.rejectedCandidateItemRef)
      if (candidate.viewerUserId !== session.userId || candidate.transcriptSource !== primary.transcriptSource) throw new ArkmePluginError('recording-correction-person-invalid', '排除身份无效', false, 403)
      rejectedCandidateItem = this.correctionLocator(candidate)
    }
    await this.ensureRecordingSession(session, signal)
    return { primary, session, revision, body: {
      item: this.correctionLocator(primary), items: items.map((item, index) => ({ ...this.correctionLocator(item), ...(selected.has(input.itemRefs[index]!) ? { selection: selected.get(input.itemRefs[index]!) } : {}) })),
      ...(target ? { target } : {}),
      ...(input.crossDateSelection ? { cross_date_selection: true } : {}),
      ...(rejectedCandidateItem ? { rejected_candidate_item: rejectedCandidateItem } : {}),
      ...(input.preserveAssignment ? { preserve_assignment: true } : {}),
      ...(input.intentToken ? { intent_token: input.intentToken } : {}),
      date_stamp: primary.dateStamp, day_end: primary.window?.endStamp ?? new Date(new Date(primary.dateStamp).setDate(new Date(primary.dateStamp).getDate() + 1)).getTime(), expected_version: input.expectedVersion, idempotency_key: input.idempotencyKey,
      ...(rejectedSpeakerId ? { rejected_speaker_id: rejectedSpeakerId } : {}),
      ...(input.soundSource === undefined ? {} : { sound_source: input.soundSource }), detach: input.detach,
    } }
  }

  async undoRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionUndoInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const primary = await this.openRecordingCorrectionItemRef(input.itemRef)
    const undo = await this.openRecordingRef('arkme-recording-correction-v1', input.undoRef)
    if (primary.viewerUserId !== session.userId || undo.viewerUserId !== session.userId || undo.dateStamp !== primary.dateStamp
      || undo.sessionId !== primary.sessionId || undo.transcriptSource !== primary.transcriptSource
      || undo.childId !== primary.childId || undo.itemIndex !== primary.asrItemIndex || !stringValue(undo.correctionId)) {
      throw new ArkmePluginError('recording-correction-undo-invalid', '撤销记录不属于当前片段', false, 403)
    }
    this.assertCorrectionWrite(input.expectedVersion, input.idempotencyKey)
    return await this.writeRecordingCorrection('undo', primary, session, { item: this.correctionLocator(primary),
      correction_id: undo.correctionId, expected_version: input.expectedVersion, idempotency_key: input.idempotencyKey }, undefined, signal)
  }

  private assertCorrectionWrite(version: string, key: string) {
    if (typeof version !== 'string' || !version.trim()) throw new ArkmePluginError('recording-correction-conflict', '请先读取纠错信息', false, 409)
    if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(key)) throw new ArkmePluginError('recording-correction-invalid', '纠错请求编号无效', false)
  }

  private async writeRecordingCorrection(action: 'apply' | 'undo', item: RecordingCorrectionItemRefPayload, session: ArkmeSessionCredentials,
    body: Record<string, unknown>, expectedCount: number | undefined, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    await this.invalidateSpeakerCache(session.userId)
    try {
      const raw = objectValue(await this.runtime.authenticatedAudioPost(`/api/v1/audio/speaker-corrections/${action}`, body,
        session, signal, { lane: 'write', bypassCache: true }))
      if (raw.schema_version !== 1 || raw.state !== (action === 'apply' ? 'applied' : 'undone') || !stringValue(raw.version)
        || !Number.isInteger(raw.affected_count) || Number(raw.affected_count) < 1 || Number(raw.affected_count) > 100
        || (expectedCount !== undefined && raw.affected_count !== expectedCount)
        || (action === 'apply' && !stringValue(raw.correction_id))) {
        throw new ArkmePluginError('recording-correction-outcome-unknown', '保存结果未能确认，请刷新查看，勿重复提交', false, 502)
      }
      return await this.readRecordingCorrectionResult(action, item, session, raw, signal)
    } catch (error) {
      // These owner responses definitively reject the command before commit.
      // Transport/server failures remain ambiguous and must replay the same key.
      if (error instanceof ArkmePluginError && [409, 410].includes(error.upstreamStatus ?? error.httpStatus)) {
        const status = error.upstreamStatus ?? error.httpStatus
        throw new ArkmePluginError('recording-correction-rejected', status === 410 ? '录音片段已不可用。' : '片段或纠错信息已变化，请重新打开录音后核对。', false, status, { cause: error })
      }
      throw error
    } finally { await this.invalidateSpeakerCache(session.userId) }
  }

  async recordingSpeakerCorrectionResult(query: ArkmeRecordingSpeakerCorrectionResultQuery, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult | null> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const item = await this.openRecordingCorrectionItemRef(query.itemRef)
    if (item.viewerUserId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    if (!['apply', 'undo'].includes(query.action) || !/^[a-zA-Z0-9-]{16,80}$/.test(query.idempotencyKey)) throw new ArkmePluginError('recording-correction-invalid', '纠错请求编号无效', false, 400)
    const raw = objectValue(await this.runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/result',
      { item: this.correctionLocator(item), action: query.action, idempotency_key: query.idempotencyKey }, session, signal, { bypassCache: true, lane: 'interactive-read' }))
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    if (raw.schema_version !== 1 || !('receipt' in raw)) throw new ArkmePluginError('recording-correction-contract-invalid', '暂时无法读取保存结果', true, 502)
    // A missing receipt is only a read observation, not permission to retry a write.
    if (raw.receipt === null) return null
    const receipt = objectValue(raw.receipt)
    if (receipt.schema_version !== 1 || receipt.state !== (query.action === 'apply' ? 'applied' : 'undone') || !stringValue(receipt.version)
      || !Number.isInteger(receipt.affected_count) || Number(receipt.affected_count) < 1 || Number(receipt.affected_count) > 100
      || (query.action === 'apply' && !stringValue(receipt.correction_id))) throw new ArkmePluginError('recording-correction-contract-invalid', '保存回执无效', true, 502)
    return await this.readRecordingCorrectionResult(query.action, item, session, receipt, signal)
  }

  private async readRecordingCorrectionResult(action: 'apply' | 'undo', item: RecordingCorrectionItemRefPayload, session: ArkmeSessionCredentials,
    raw: Record<string, unknown>, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    const learning = raw.learning_state_at_commit
    if (learning !== undefined && (typeof learning !== 'string' || !(action === 'undo' ? ['reconciled'] : ['not_requested', 'ineligible', 'awaiting_evidence', 'reference_ready']).includes(learning))) throw new ArkmePluginError('recording-correction-contract-invalid', '保存回执无效', true, 502)
    const result: ArkmeRecordingSpeakerCorrectionResult = { ...(learning === undefined ? {} : { learningStateAtCommit: learning as NonNullable<ArkmeRecordingSpeakerCorrectionResult['learningStateAtCommit']> }), affectedCount: Number(raw.affected_count), version: String(raw.version),
      ...(action === 'apply' && raw.can_undo === true ? { undoRef: await this.sealCorrectionUndo(item, String(raw.correction_id)) } : {}),
      ...(action === 'apply' && stringValue(raw.correction_id) ? { learningRef: await this.sealCorrectionLearning(item, String(raw.correction_id)) } : {}) }
    try {
      // Enhanced utterance IDs cannot be looked up in the system transcript.
      // Keep the day contract unchanged and read back the selected source.
      const page = await this.recordingTranscriptPageWithSession(item.dateStamp, session, { source: item.transcriptSource, ...(item.window ? { window: item.window } : {}), signal })
      result.transcript = page
      // The UI refreshes its already loaded prefix. Do not require the edited
      // item to be on page one and never materialize a whole day for readback.
      if (item.transcriptSource === 'system') result.day = { ...(await this.recordingDayWithSession(item.dateStamp, session, signal, item.window, true)), transcript: page }

    } catch { result.warning = action === 'undo' ? '纠错已撤销，但转写暂未刷新，请重新打开录音查看。' : '纠错已保存，但转写暂未刷新，请重新打开录音查看。' }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    return result
  }

  private recordingSpeakerOptionKey(key: Buffer, viewerUserId: number, kind: 'speaker' | 'arkme-user', id: string | number): string {
    return createHmac('sha256', key)
      .update(JSON.stringify([this.runtime.config.environment, viewerUserId, kind, id])).digest('base64url')

  }

  async assignRecordingSpeaker(input: {
    itemRef: string
    speakerRef?: string
    newSpeakerName?: string; explicitNewPerson?: boolean
    scope: 'item' | 'speaker'
  }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    await this.invalidateSpeakerCache(session.userId)
    try { return await this.assignRecordingSpeakerToOwner(input, signal) }
    finally { await this.invalidateSpeakerCache(session.userId) }
  }

  private async assignRecordingSpeakerToOwner(input: {
    itemRef: string
    speakerRef?: string
    newSpeakerName?: string; explicitNewPerson?: boolean
    scope: 'item' | 'speaker'
  }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> {
    this.assertWorkbenchEnabled()
    const item = await this.openRecordingItemRef(input.itemRef)
    const session = await this.runtime.requireSession()
    if (session.userId !== item.viewerUserId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '录音引用与当前账号不匹配', false, 403)
    }
    if (item.speakerProvisional === true) {
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    }
    const speakerRef = input.speakerRef?.trim() ?? ''
    const newSpeakerName = input.newSpeakerName?.trim() ?? ''
    if ((speakerRef === '') === (newSpeakerName === '')) {
      throw new ArkmePluginError('recording-speaker-target-invalid', '请选择现有说话人或填写新名称', false)
    }
    if (input.scope === 'speaker' && item.speakerReference === '') {
      throw new ArkmePluginError('recording-speaker-batch-empty', '未知说话人只能逐句修改', false, 409)
    }
    let views = [this.itemView(item)]
    const dayStartMillis = item.window ? item.window.dateStamp : this.recordingDayStart(item.dateStamp).getTime()
    const dayEndDate = new Date(dayStartMillis)
    if (item.window) dayEndDate.setTime(item.window.endStamp)
    else dayEndDate.setDate(dayEndDate.getDate() + 1)
    if (input.scope === 'speaker') {
      const page = await this.readOwner.dayPage({ startAt: Math.max(0, dayStartMillis), endAt: dayEndDate.getTime() }, views[0]!.source, session, undefined, signal)
      if (!page.views.some(view => view.recording_uid === item.sessionId && view.revision === item.revision)) throw new ArkmePluginError('recording-speaker-conflict', '录音信息已变化，请刷新后重试', true, 409)
      // The selected item's original revision is the anchor. Other recordings
      // use their current owner views; no loaded-row list determines the scope.
      views = page.views
    }
    const checkStart = Math.max(0, Math.min(item.startAtMillis, dayEndDate.getTime()))
    const checkEnd = Math.max(checkStart + 1, item.endAtMillis)
    const checkPage = await this.readOwner.transcript(item.sessionId, views[0]!.source, { startAt: checkStart, endAt: checkEnd }, session, { limit: 100, revision: item.revision }, signal)
    if (checkPage.items.some(fragment => fragment.locator.child_id === item.childId && fragment.locator.ordinal === item.asrItemIndex && fragment.speaker.provisional === true)) {
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    }
    let speakerId = ''
    if (speakerRef !== '') {
      const target = (await this.openRecordingSpeakerRef(speakerRef)).target
      if (target.kind === 'speaker') {
        const current = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
          '/api/v1/audio/get-speaker-ls', {}, session, signal, { bypassCache: true },
        )
        if (!listValue(current.spk_ls).some(raw => {
          const speaker = objectValue(raw)
          return stringValue(speaker.speaker_id ?? speaker.id ?? speaker.spk_id).trim() === target.speakerId
        })) throw new ArkmePluginError('recording-speaker-target-missing', '该说话人已不存在，请重新选择', false, 409)
        speakerId = target.speakerId
      } else {
        const candidate = await this.currentRecordingSpeakerUser(target.userId, session, signal)
        speakerId = await this.recordingSpeakerIdForUser(target.userId, session, signal)
        if (speakerId === '') {
          const created = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
            '/api/v1/audio/create-speaker', { nick_name: candidate.label, ref_usr_id: target.userId }, session, signal,
            { lane: 'write', bypassCache: true },
          )
          const speaker = objectValue(created.speaker ?? created.spk)
          speakerId = stringValue(created.speaker_id ?? created.spk_id ?? speaker.speaker_id ?? speaker.id).trim()
          if (speakerId === '') throw new ArkmePluginError('recording-speaker-create-invalid', '创建说话人响应无效', true, 502)
        }
      }
    } else {
      if (newSpeakerName.length > 50) throw new ArkmePluginError('recording-speaker-name-invalid', '说话人名称不能超过 50 个字符', false)
      if (input.explicitNewPerson !== true && await this.recordingSpeakerNameExists(newSpeakerName, session, signal)) {
        throw new ArkmePluginError(
          'recording-speaker-name-conflict',
          '已存在同名说话人，请选择现有说话人',
          false,
          409,
        )
      }
      // Stable across encrypted reference refreshes and Host restarts. The
      // source revision distinguishes a later, independently confirmed edit.
      const creationKey = createHmac('sha256', await this.recordingRefKey('speaker-creation-v1'))
        .update(JSON.stringify([this.runtime.config.environment, session.userId, item.sessionId, item.childId, item.transcriptSource, item.asrItemIndex, item.childAsrItemStartAt, item.childAsrItemEndAt, item.revision, input.scope, newSpeakerName])).digest('hex')
      const created = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
        '/api/v1/audio/speakers/create-idempotent', { nick_name: newSpeakerName, creation_key: creationKey }, session, signal,
        { lane: 'write', bypassCache: true },
      )
      if (created.creation_key !== creationKey) throw new ArkmePluginError('recording-speaker-create-invalid', '创建结果待核对，请重试同一操作', false, 502)
      const speaker = objectValue(created.speaker ?? created.spk)
      speakerId = stringValue(created.speaker_id ?? created.spk_id ?? speaker.speaker_id ?? speaker.id).trim()
      if (speakerId === '') throw new ArkmePluginError('recording-speaker-create-invalid', '创建说话人响应无效', true, 502)
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换，请重新选择录音', false, 403)
    const result = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      input.scope === 'speaker' ? '/api/v1/audio/recordings/speakers/bind' : '/api/v1/audio/recordings/transcript/speaker/assign',
      {
        ...(input.scope === 'speaker' ? { recordings: views } : { ...views[0], clip_locator: this.itemLocator(item) }),
        speaker_reference: item.speakerReference, target_speaker_uid: speakerId,
      }, session, signal, { lane: 'write', bypassCache: true },
    )
    if (!Number.isSafeInteger(result.changed_clusters) || numberValue(result.changed_clusters) < 0
      || !Number.isSafeInteger(result.changed_items) || numberValue(result.changed_items) < 0) {
      throw new ArkmePluginError('recording-speaker-response-invalid', '说话人修改已提交，请刷新确认', false, 502)
    }
    return { scope: input.scope, changedClusters: numberValue(result.changed_clusters), changedItems: numberValue(result.changed_items), day: await this.recordingDayWithSession(item.dateStamp, session, signal, item.window) }
  }

  async unassignRecordingSpeaker(input: {
    itemRef: string
    scope: 'item' | 'speaker'
    expectedCount: number
  }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> {
    this.assertWorkbenchEnabled()
    const item = await this.openRecordingItemRef(input.itemRef)
    const session = await this.runtime.requireSession()
    if (session.userId !== item.viewerUserId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '录音引用与当前账号不匹配', false, 403)
    }
    if (item.speakerProvisional === true) {
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    }
    if (item.formalSpeakerId === '') {
      throw new ArkmePluginError('recording-speaker-unassigned', '当前片段没有可取消的人物标记', false, 409)
    }
    const current = await this.currentRecordingSpeakerItems(item, session, signal, true)
    const targets = current.filter(candidate => candidate.transcriptSource === item.transcriptSource
      && (input.scope === 'speaker' ? this.sameRecordingSpeakerMutationTarget(candidate, item)
        : candidate.childId === item.childId && candidate.asrItemIndex === item.asrItemIndex))
    if (!Number.isSafeInteger(input.expectedCount) || input.expectedCount < 1 || targets.length !== input.expectedCount) {
      throw new ArkmePluginError('recording-speaker-conflict', '片段数量已变化，请关闭弹窗刷新后重试', true, 409)
    }
    if (targets.some(candidate => candidate.speakerProvisional === true)) {
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    }
    // Use explicit item indices even for bulk removal. Session-level removal can
    // touch fragments outside the day/window or reveal an older inherited label.
    const groups = new Map<string, number[]>()
    for (const target of targets) {
      const indices = groups.get(target.childId) ?? []
      indices.push(target.asrItemIndex)
      groups.set(target.childId, indices)
    }
    let affectedCount = 0
    let conflicts = 0
    await this.invalidateSpeakerCache(session.userId)
    try {
      for (const [childId, indices] of groups) {
        for (let offset = 0; offset < indices.length; offset += 500) {
          if ((await this.runtime.requireSession()).userId !== session.userId) {
            throw new ArkmePluginError('recording-ref-account-mismatch', '账号已变化，请重新打开录音', false, 409)
          }
          const response = objectValue(await this.runtime.authenticatedAudioPost(
            '/api/v1/audio/unassign-asr-item-spk',
            { child_id: childId, expected_spk_id: item.formalSpeakerId,
              item_index_ls: indices.slice(offset, offset + 500), transcript_source: item.transcriptSource },
            session, signal, { lane: 'write', bypassCache: true },
          ))
          const counts = ['modified_count', 'already_unassigned_count', 'conflict_count'].map(key => response[key])
          if (!counts.every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
            throw new ArkmePluginError('recording-speaker-unassign-invalid', '取消结果未能确认，请关闭弹窗刷新后查看', true, 502)
          }
          affectedCount += numberValue(response.modified_count)
          conflicts += numberValue(response.conflict_count)
        }
      }
      const day = await this.recordingDayWithSession(item.dateStamp, session, signal, item.window, true)
      const refreshed = await this.completeRecordingRows(item.dateStamp, item.transcriptSource, session, signal, item.window)
      const targetIds = new Set(targets.map(target => target.itemId))
      const confirmed = refreshed.filter(target => targetIds.has(target.itemId) && target.formalSpeakerId === '').length
      return { scope: input.scope, changedClusters: 0, changedItems: affectedCount, day,
        ...(conflicts > 0 || confirmed !== targets.length ? { warning: '部分片段的标记未取消或已变化，已刷新转写；请关闭弹窗后查看，其他新标记不会被覆盖。' } : {}),
      }
    } finally { await this.invalidateSpeakerCache(session.userId) }
  }

  async recordingImportUserId(): Promise<number> {
    this.assertWorkbenchEnabled()
    return (await this.runtime.requireSession()).userId
  }

  async recordingImportPreflight(fileNames: string[], signal?: AbortSignal): Promise<{ duplicateFileNames: string[] }> {
    this.assertWorkbenchEnabled()
    const candidatesByKey = new Map<string, string>()
    for (const value of fileNames) {
      const candidate = value.trim()
      const key = recordingImportFileNameKey(candidate)
      if (key !== '' && !candidatesByKey.has(key)) candidatesByKey.set(key, candidate)
    }
    const candidates = [...candidatesByKey.values()]
    if (candidates.length === 0 || candidates.some(value => value.length > 255)) {
      throw new ArkmePluginError('recording-import-preflight-invalid', '待检查录音文件名无效', false)
    }
    const session = await this.runtime.requireSession()
    const unresolvedLocalFileNameKeys = new Set(
      (await this.runtime.stateStore.listRecordingImportJobs(session.userId))
        .filter(isUnresolvedRecordingImportJob)
        .map(job => recordingImportFileNameKey(job.fileName)),
    )
    const audioOwnerFileNameKeys = new Set<string>()
    for (const value of await this.recordingImportOwnerGateway.findExistingFileNames({
      viewerUserId: session.userId,
      fileNames: candidates,
      ...(signal === undefined ? {} : { signal }),
    })) {
      const key = recordingImportFileNameKey(value)
      if (key !== '') audioOwnerFileNameKeys.add(key)
    }
    return {
      duplicateFileNames: candidates.filter(
        value => unresolvedLocalFileNameKeys.has(recordingImportFileNameKey(value))
          || audioOwnerFileNameKeys.has(recordingImportFileNameKey(value)),
      ),
    }
  }

  async recordingDirectorySnapshot(
    candidates: readonly RecordingDirectoryCandidate[], expectedUserId: number, signal?: AbortSignal,
  ): Promise<RecordingDirectorySnapshot> {
    this.assertWorkbenchEnabled()
    signal?.throwIfAborted()
    const session = await this.requireRecordingImportSession(expectedUserId)
    const jobs = (await this.runtime.stateStore.listRecordingImportJobs(session.userId))
      .filter(isUnresolvedRecordingImportJob)
    const existingFileNames = candidates.length === 0 ? [] : await this.recordingImportOwnerGateway.findExistingFileNames({
      viewerUserId: session.userId, fileNames: candidates.map(file => file.fileName),
      ...(signal === undefined ? {} : { signal }),
    })
    const existingKeys = new Set(existingFileNames.map(recordingImportFileNameKey))
    const duplicates = candidates.filter(file => existingKeys.has(recordingImportFileNameKey(file.fileName)))
    const owner = duplicates.length === 0 ? [] : await this.recordingImportOwnerGateway.findDirectoryImportSessions({
      viewerUserId: session.userId, fileNames: duplicates.map(file => file.fileName),
      fromMillis: Math.min(...duplicates.map(file => file.startAtMillis)),
      toMillis: Math.max(...duplicates.map(file => file.startAtMillis)) + 1,
      ...(signal === undefined ? {} : { signal }),
    })
    const local = await Promise.all(jobs.map(async job => ({
      identity: {
        userId: job.userId, fileName: job.fileName, fileSize: job.fileSize,
        sha256: job.sha256, startAtMillis: job.startAtMillis, belongUserId: job.belongUserId,
        strategy: recordingStrategy(job.strategy),
        ...(job.sourceTag === undefined ? {} : { sourceTag: job.sourceTag }),
      },
      task: toPublicRecordingImportJob(job, await this.recordingImportRef(job)),
    })))
    await this.requireRecordingImportSession(expectedUserId)
    signal?.throwIfAborted()
    return { local, existingFileNames, owner }
  }

  async recordingImportReceipt(taskId: string, expectedUserId: number): Promise<PublicRecordingImportJob | null> {
    this.assertWorkbenchEnabled()
    const session = await this.requireRecordingImportSession(expectedUserId)
    const job = (await this.runtime.stateStore.listRecordingImportJobs(session.userId)).find(row => row.clientTaskId === taskId)
    return job ? toPublicRecordingImportJob(job, await this.recordingImportRef(job)) : null
  }

  async registerRecordingImportStrategies(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> {
    this.assertWorkbenchEnabled()
    await this.requireRecordingImportSession(expectedUserId)
    if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > 10_000
      || tasks.some(task => !task || !validRecordingImportTaskId(task.taskId) || typeof task.strategy !== 'string' || task.strategy === '')
      || new Set(tasks.map(task => task.taskId)).size !== tasks.length) {
      throw new ArkmePluginError('recording-import-task-invalid', '录音导入任务或策略无效', false, 400)
    }
    const registrations = tasks.map(task => ({ taskId: task.taskId as string, strategy: recordingStrategy(task.strategy) }))
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(expectedUserId)
    for (const task of registrations) {
      const receipt = jobs.find(job => job.clientTaskId === task.taskId)
      if (receipt && recordingStrategy(receipt.strategy) !== task.strategy) {
        throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的处理策略已固定，请保留原策略重试', false, 409)
      }
    }
    if (!this.runtime.stateStore.recordingImportStrategies) throw new ArkmePluginError('recording-import-strategy-unavailable', '录音导入策略暂不可保存，请重试', true, 503)
    await this.requireRecordingImportSession(expectedUserId)
    signal?.throwIfAborted()
    await this.runtime.stateStore.recordingImportStrategies(`${this.runtime.config.environment}:${expectedUserId}`, registrations, signal)
    await this.requireRecordingImportSession(expectedUserId)
  }

  async registerRecordingImportSourceTags(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> {
    this.assertWorkbenchEnabled()
    await this.requireRecordingImportSession(expectedUserId)
    if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > 10_000
      || tasks.some(task => !task || !validRecordingImportTaskId(task.taskId) || typeof task.sourceTag !== 'string' || task.sourceTag.trim() === '')
      || new Set(tasks.map(task => task.taskId)).size !== tasks.length) {
      throw new ArkmePluginError('recording-source-tag-invalid', '录音导入任务或来源备注无效', false, 400)
    }
    const registrations = tasks.map(task => ({
      taskId: task.taskId as string,
      sourceTag: normalizeRecordingSourceTag(task.sourceTag)!,
    }))
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(expectedUserId)
    for (const task of registrations) {
      const receipt = jobs.find(job => job.clientTaskId === task.taskId)
      if (receipt && (receipt.sourceTag ?? '') !== task.sourceTag) {
        throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的来源备注已固定，请保留原备注重试', false, 409)
      }
    }
    if (!this.runtime.stateStore.recordingImportSourceTags) {
      throw new ArkmePluginError('recording-source-tag-unavailable', '录音来源备注暂不可保存，请重试', true, 503)
    }
    await this.requireRecordingImportSession(expectedUserId)
    signal?.throwIfAborted()
    try {
      await this.runtime.stateStore.recordingImportSourceTags(`${this.runtime.config.environment}:${expectedUserId}`, registrations, signal)
    } catch (error) {
      if (error instanceof RecordingImportContractError) {
        throw new ArkmePluginError(error.code, error.message, error.retryable, error.code.endsWith('-conflict') ? 409 : 400)
      }
      throw error
    }
    await this.requireRecordingImportSession(expectedUserId)
  }

  private stopTaskSync(): void {
    clearInterval(this.taskSyncTimer)
    this.taskSyncTimer = undefined
    this.taskSyncAbort.abort()
    this.taskSyncAbort = new AbortController()
    this.taskOutboxes.clear()
    this.taskSupport.clear()
  }

  private taskOutbox(userId: number): ImportTaskOutbox | undefined {
    if (this.importDisposed) return undefined
    const store = this.runtime.stateStore
    if (!store.importTasks) return undefined
    let outbox = this.taskOutboxes.get(userId)
    if (!outbox) {
      outbox = new ImportTaskOutbox({ importTasks: store.importTasks.bind(store) }, `${this.runtime.config.environment}:${userId}`,
        async (path, body, signal) => {
          const session = await this.requireRecordingImportSession(userId)
          return this.runtime.authenticatedAudioPost(path, body as Record<string, unknown>, session, signal, { lane: 'write', bypassCache: true })
        })
      this.taskOutboxes.set(userId, outbox)
    }
    if (!this.taskSyncTimer) {
      const signal = this.taskSyncAbort.signal
      this.taskSyncTimer = setInterval(() => { void this.syncImportTasks(userId, signal, true).catch(() => undefined) }, 15_000)
      this.taskSyncTimer.unref?.()
    }
    return outbox
  }

  async failRecordingImportTask(taskId: string, expectedUserId: number): Promise<void> {
    await this.requireRecordingImportSession(expectedUserId)
    const ownerSignal = this.taskSyncAbort.signal
    ownerSignal.throwIfAborted()
    const job = (await this.runtime.stateStore.listRecordingImportJobs(expectedUserId)).find(job => job.clientTaskId === taskId)
    if (job && job.phase !== 'failed') return
    ownerSignal.throwIfAborted()
    const outbox = this.taskOutbox(expectedUserId)
    await outbox?.change(taskId, 'failed')
    if (this.taskSupport.get(expectedUserId) === true) void outbox?.flush(ownerSignal).catch(() => undefined)
  }

  async cancelRecordingImportTask(taskId: string, expectedUserId: number): Promise<void> {
    await this.requireRecordingImportSession(expectedUserId)
    const ownerSignal = this.taskSyncAbort.signal
    ownerSignal.throwIfAborted()
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(expectedUserId)
    const job = jobs.find(job => job.clientTaskId === taskId)
    if (job && !['accepted', 'cancelled'].includes(job.phase)) {
      await this.cancelRecordingImport(await this.recordingImportRef(job), job.revision)
    } else if (job?.phase === 'accepted') {
      throw new Error('录音已交给云端处理，请从录音列表删除')
    }
    ownerSignal.throwIfAborted()
    if (validRecordingImportTaskId(taskId)) {
      await this.runtime.stateStore.recordingImportSourceTags?.(
        `${this.runtime.config.environment}:${expectedUserId}`,
        [{ taskId, sourceTag: null }],
        ownerSignal,
      ).catch(() => undefined)
    }
    const outbox = this.taskOutbox(expectedUserId)
    await outbox?.change(taskId, 'cancelled')
    // Cancellation is durable even offline. Bound-session deletion above must succeed first.
    if (this.taskSupport.get(expectedUserId) === true) void outbox?.flush(ownerSignal).catch(() => undefined)
  }

  async registerRecordingImportTasks(raw: unknown, expectedUserId: number, signal?: AbortSignal): Promise<{ supported: boolean; registered: boolean }> {
    await this.requireRecordingImportSession(expectedUserId)
    const ownerSignal = signal ? AbortSignal.any([signal, this.taskSyncAbort.signal]) : this.taskSyncAbort.signal
    ownerSignal.throwIfAborted()
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) throw new Error('录音任务登记数量无效')
    const tasks: ImportTask[] = raw.map(value => {
      const row = value as ImportTask
      if (!row || !validRecordingImportTaskId(row.task_id) || typeof row.file_name !== 'string' || !row.file_name.trim()
        || /[\\/]/.test(row.file_name) || !Number.isSafeInteger(row.file_size) || row.file_size <= 0
        || !Number.isSafeInteger(row.start_at) || row.start_at < 0 || !Number.isSafeInteger(row.duration_ms) || row.duration_ms <= 0
        || ![0, expectedUserId].includes(row.belong_user_id) || !Number.isSafeInteger(row.item_index)
        || !Number.isSafeInteger(row.item_count) || row.item_count < 1 || row.item_index < 0 || row.item_index >= row.item_count
        || row.batch_id !== undefined && !recordingImportDeadline(row.batch_id)) throw new Error('录音任务登记参数无效')
      return { task_id: row.task_id, file_name: row.file_name, file_size: row.file_size, start_at: row.start_at,
        duration_ms: row.duration_ms, belong_user_id: row.belong_user_id, item_index: row.item_index, item_count: row.item_count,
        ...(row.batch_id ? { batch_id: row.batch_id } : {}), phase: 'queued', revision: 1 }
    })
    const outbox = this.taskOutbox(expectedUserId)
    if (!outbox) throw new Error('本地任务登记存储不可用')
    const session = await this.requireRecordingImportSession(expectedUserId)
    let capability: Record<string, unknown>
    try {
      capability = await this.runtime.authenticatedAudioPost('/api/v1/audio/import-batches/capabilities', {}, session, ownerSignal, { bypassCache: true })
    } catch (error) {
      ownerSignal.throwIfAborted()
      if (error instanceof ArkmePluginError && [404, 501].includes(error.upstreamStatus ?? error.httpStatus)) { this.taskSupport.set(expectedUserId, false); return { supported: false, registered: false } }
      await outbox.register(tasks)
      throw error
    }
    ownerSignal.throwIfAborted()
    const supported = capability.import_tasks_supported === true && capability.import_tasks_contract_version === 1
    this.taskSupport.set(expectedUserId, supported)
    if (!supported) return { supported: false, registered: false }
    await outbox.register(tasks)
    ownerSignal.throwIfAborted()
    await outbox.flush(ownerSignal)
    return { supported: true, registered: true }
  }

  private async syncImportTasks(userId: number, signal: AbortSignal, heartbeat = false): Promise<void> {
    if (signal.aborted || this.importDisposed || this.taskSupport.get(userId) === false) return
    const outbox = this.taskOutbox(userId)
    if (!outbox) return
    if (this.taskSupport.get(userId) !== true) {
      const session = await this.requireRecordingImportSession(userId)
      const capability = await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/import-batches/capabilities', {}, session, signal, { bypassCache: true })
      const supported = capability.import_tasks_supported === true && capability.import_tasks_contract_version === 1
      this.taskSupport.set(userId, supported)
      if (!supported) return
    }
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(userId)
    for (const job of jobs) {
      if (!job.clientTaskId) continue
      const phase = job.phase === 'prepared' ? (job.sessionId ? 'uploading' : 'queued') : job.phase === 'accepted' ? 'finalizing'
        : job.phase
      await outbox.change(job.clientTaskId, phase, job.phase === 'accepted', job.revision)
    }
    await outbox.flush(signal, heartbeat)
    if (heartbeat && !signal.aborted) for (const job of jobs) if (['prepared', 'uploading', 'finalizing'].includes(job.phase)) this.runRecordingImport(job)
  }

  async acceptRecordingImport(
    sourceHandle: string,
    metadata: {
      clientTaskId?: string
      timeZone?: string
      batch?: RecordingImportBatch
      fileName: string
      mimeType: string
      fileSize: number
      sha256: string
      startAtMillis: number
      belongUserId: number
      strategy?: string
      recordingKind?: 0 | 1 | 3
      sourceTag?: string
      remoteClient?: boolean
    },
    expectedUserId: number,
    signal?: AbortSignal,
  ): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    this.assertWorkbenchEnabled()
    let session = await this.requireRecordingImportSession(expectedUserId)
    const explicitSourceTag = normalizeRecordingSourceTag(metadata.sourceTag)
    if (metadata.recordingKind !== 3 && explicitSourceTag !== undefined) {
      throw new ArkmePluginError('recording-source-tag-invalid', '仅手动导入录音支持来源备注', false, 400)
    }
    if (!/^[a-f0-9]{64}$/.test(metadata.sha256)) {
      throw new ArkmePluginError('recording-import-hash-invalid', '录音文件摘要无效', false)
    }
    const startAtMillis = Math.trunc(metadata.startAtMillis)
    if (!isRecordingInstantOnOrAfterUnixEpoch(startAtMillis)) {
      throw new ArkmePluginError('recording-import-start-invalid', '录音开始时间无效', false)
    }
    const belongUserId = Math.trunc(metadata.belongUserId)
    if (belongUserId !== 0 && belongUserId !== session.userId) {
      throw new ArkmePluginError('recording-import-owner-invalid', '录音数据归属无效', false)
    }
    const currentJobs = await this.runtime.stateStore.listRecordingImportJobs(session.userId)
    const receipt = metadata.clientTaskId ? currentJobs.find(job => job.clientTaskId === metadata.clientTaskId) : undefined
    const registeredStrategy: RecordingStrategy | undefined = metadata.clientTaskId && this.runtime.stateStore.recordingImportStrategies
      ? (await this.runtime.stateStore.recordingImportStrategies(`${this.runtime.config.environment}:${expectedUserId}`, [{ taskId: metadata.clientTaskId }], signal))[metadata.clientTaskId]
      : undefined
    const registeredSourceTag: string | undefined = metadata.clientTaskId && this.runtime.stateStore.recordingImportSourceTags
      ? (await this.runtime.stateStore.recordingImportSourceTags(`${this.runtime.config.environment}:${expectedUserId}`, [{ taskId: metadata.clientTaskId }], signal))[metadata.clientTaskId]
      : undefined
    const sourceTag = explicitSourceTag !== undefined ? explicitSourceTag
      : receipt ? receipt.sourceTag
      : registeredSourceTag
    if (metadata.recordingKind !== 3 && sourceTag !== undefined) {
      throw new ArkmePluginError('recording-source-tag-invalid', '仅手动导入录音支持来源备注', false, 400)
    }
    if (registeredSourceTag !== undefined && sourceTag !== registeredSourceTag) {
      throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的来源备注已固定，请保留原备注重试', false, 409)
    }
    const selectedStrategy = metadata.strategy !== undefined ? recordingStrategy(metadata.strategy)
      : receipt ? receipt.strategy
      : registeredStrategy !== undefined ? registeredStrategy
      : undefined
    // Old clients may register the equivalent current recipe after a new
    // parameterless receipt exists. Compare identities without adding a wire
    // parameter to that receipt or weakening rejection of a different recipe.
    if (registeredStrategy !== undefined && recordingStrategy(selectedStrategy) !== registeredStrategy) {
      throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的处理策略已固定，请保留原策略重试', false, 409)
    }
    const identity = {
      ...(selectedStrategy === undefined ? {} : { strategy: selectedStrategy }),
      ...(sourceTag === undefined ? {} : { sourceTag }),
      userId: session.userId,
      fileName: metadata.fileName,
      fileSize: metadata.fileSize,
      sha256: metadata.sha256,
      startAtMillis,
      belongUserId,
    }
    if (metadata.batch !== undefined && !validRecordingImportBatch(metadata.batch)) throw new ArkmePluginError('recording-import-batch-invalid', '录音导入批次无效', false, 400)
    const archiveTimeZone = recordingTimeZone(metadata.timeZone ?? metadata.batch?.timeZone ?? 'UTC')
    if (metadata.batch && recordingTimeZone(metadata.batch.timeZone) !== archiveTimeZone) throw new ArkmePluginError('recording-import-zone-conflict', '录音归档时区与批次不一致', false, 400)
    const recordingKind = metadata.recordingKind ?? 0
    const unresolvedJobs = currentJobs.filter(isUnresolvedRecordingImportJob)
    if (receipt && (!sameRecordingImportIdentity(receipt, identity) || receipt.recordingKind !== recordingKind || !sameRecordingImportBatch(receipt.batch, metadata.batch) || (receipt.timeZone !== undefined && receipt.timeZone !== archiveTimeZone))) {
      throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的文件或参数已改变，请核对后重新选择', false, 409)
    }
    const existing = receipt ?? unresolvedJobs.find(job => sameRecordingImportIdentity(job, identity)
      && job.recordingKind === recordingKind && sameRecordingImportBatch(job.batch, metadata.batch) && job.timeZone === archiveTimeZone)
    if (existing !== undefined) {
      const importRef = await this.recordingImportRef(existing)
      signal?.throwIfAborted()
      await this.recordingImportSource.discard(sourceHandle).catch(() => undefined)
      return toPublicRecordingImportJob(existing, importRef)
    }
    const fileNameKey = recordingImportFileNameKey(metadata.fileName)
    if (unresolvedJobs.some(job => recordingImportFileNameKey(job.fileName) === fileNameKey)) {
      throw new ArkmePluginError(
        'recording-import-duplicate-in-progress',
        '同名录音正在导入，请等待当前任务完成或取消后重试',
        false,
        409,
      )
    }
    signal?.throwIfAborted()
    const probe = await this.recordingImportSource.inspect(sourceHandle, metadata)
    const signingKey = await this.runtime.stateStore.uniqueCode()
    session = await this.requireRecordingImportSession(expectedUserId)
    signal?.throwIfAborted()
    const now = Date.now()
    const job: RecordingImportJob = {
      jobId: randomUUID(),
      timeZone: archiveTimeZone,
      ...(metadata.clientTaskId ? { clientTaskId: metadata.clientTaskId } : {}),
      ...(metadata.batch ? { batch: { ...metadata.batch }, createRequestUID: recordingCreateRequestUID(now) } : {}),
      userId: session.userId,
      revision: 1,
      phase: 'prepared',
      fileName: metadata.fileName,
      mimeType: recordingImportCanonicalMimeType(probe.kind),
      fileSize: metadata.fileSize,
      durationMillis: probe.durationMillis,
      sha256: metadata.sha256,
      startAtMillis,
      belongUserId,
      recordingKind,
      ...(sourceTag === undefined ? {} : { sourceTag }),
      ...(metadata.remoteClient === true ? { remoteClient: true } : {}),
      ...(selectedStrategy === undefined ? {} : { strategy: selectedStrategy }),
      sourceHandle,
      uploadedBytes: 0,
      createdAtMillis: now,
      updatedAtMillis: now,
    }
    const importRef = sealRecordingImportRef({ jobId: job.jobId, userId: job.userId }, signingKey)
    const admission = await this.runtime.stateStore.admitRecordingImportJob(
      session.userId,
      job,
      signal,
    )
    if (admission.kind === 'existing') {
      await this.recordingImportSource.discard(sourceHandle).catch(() => undefined)
      return toPublicRecordingImportJob(admission.job, sealRecordingImportRef({ jobId: admission.job.jobId, userId: admission.job.userId }, signingKey))
    }
    if (admission.kind === 'duplicate-file-name') {
      throw new ArkmePluginError(
        'recording-import-duplicate-in-progress',
        '同名录音正在导入，请等待当前任务完成或取消后重试',
        false,
        409,
      )
    }
    const selected = admission.job
    try { await this.prepareImportTask(selected, signal); this.runRecordingImport(selected) } catch { /* Durable admission is retried by the task heartbeat. */ }
    return toPublicRecordingImportJob(selected, importRef)
  }

  async recordingImportStatus(importRef: string): Promise<PublicRecordingImportJob> {
    this.assertWorkbenchEnabled()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    const job = await this.runtime.stateStore.getRecordingImportJob(userId, jobId)
    if (job === undefined) throw new ArkmePluginError('recording-import-not-found', '录音导入任务不存在', false, 404)
    return toPublicRecordingImportJob(job, importRef)
  }

  async waitRecordingImport(importRef: string, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    this.assertWorkbenchEnabled()
    signal?.throwIfAborted()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    const job = await this.runtime.stateStore.getRecordingImportJob(userId, jobId)
    if (job === undefined) throw new ArkmePluginError('recording-import-not-found', '录音导入任务不存在', false, 404)
    signal?.throwIfAborted()
    if (['prepared', 'uploading', 'finalizing'].includes(job.phase)) this.runRecordingImport(job)
    const run = this.importRuns.get(jobId)?.promise
    if (run !== undefined) {
      // Ending a directory invocation stops waiting, not its already admitted upload.
      await new Promise<void>((resolve, reject) => {
        const abort = () => { reject(signal?.reason) }
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
        void run.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort))
      })
    }
    signal?.throwIfAborted()
    return await this.recordingImportStatus(importRef)
  }

  async recordingImportList(signal?: AbortSignal, page?: { toMillis: number; limit: number; offset: number; includeLongRecordings?: boolean }): Promise<PublicRecordingImportCurrentSnapshot> {
    this.assertWorkbenchEnabled()
    if (page && (!Number.isSafeInteger(page.toMillis) || page.toMillis <= 0
      || !Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE
      || !Number.isSafeInteger(page.offset) || page.offset < 0)) {
      throw new ArkmePluginError('recording-import-list-invalid', '未完成任务查询参数无效', false)
    }
    const session = await this.runtime.requireSession()
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(session.userId)
    for (const job of [...jobs].sort((a, b) => a.createdAtMillis - b.createdAtMillis)) {
      if (job.createdAtMillis < Date.now() - 30 * 86400_000 || (job.clientTaskId && (recordingImportDeadline(job.clientTaskId) ?? 0) <= Date.now())) continue
      try { await this.prepareImportTask(job) } catch { continue }
      if (['prepared', 'uploading', 'finalizing'].includes(job.phase)) this.runRecordingImport(job)
    }
    const newestFirst = (left: RecordingImportJob, right: RecordingImportJob) => right.createdAtMillis - left.createdAtMillis
    const unresolved = jobs.filter(isUnresolvedRecordingImportJob).sort(newestFirst)
    let activeOwnerTasks: Awaited<ReturnType<RecordingImportOwnerGateway['listOwnerTasks']>>['tasks'] | undefined
    let owner: PublicRecordingImportCurrentSnapshot['owner'] = { state: 'available' }
    try {
      const ownerPage = await this.recordingImportOwnerGateway.listOwnerTasks({
        viewerUserId: session.userId,
        ...(page?.includeLongRecordings ? { includeLongRecordings: true } : {}),
        scope: 'active', toMillis: page?.toMillis ?? Date.now(), limit: page?.limit ?? RECORDING_IMPORT_VISIBLE_LIMIT, offset: page?.offset ?? 0,
        ...(signal === undefined ? {} : { signal }),
      })
      activeOwnerTasks = ownerPage.tasks
      if (page) owner = { state: 'available', hasMore: ownerPage.hasMore, nextOffset: ownerPage.nextOffset ?? page.offset + ownerPage.tasks.length }
    } catch (error) {
      if (signal?.aborted === true
        || recordingImportErrorCode(error) === 'recording-import-account-mismatch') throw error
      owner = { state: 'unavailable', message: 'Audio 上传任务读取失败，请稍后重试' }
      /* Unresolved local jobs remain actionable when the owner list is temporarily unavailable. */
    }
    const visibleLocal = unresolved
    const [ownerRefKey, originRefKey] = await Promise.all([
      this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.recordingOriginRefKey(),
    ])
    const projectedLocal = await Promise.all(visibleLocal.map(async job => {
      const projected = toPublicRecordingImportJob(job, await this.recordingImportRef(job))
      if (!page?.includeLongRecordings || !job.sessionId) return projected
      return {
        ...projected,
        ownerTaskKey: await this.recordingImportTaskKey(job.sessionId, session.userId, ownerRefKey),
      }
    }))
    if (activeOwnerTasks === undefined) return { items: projectedLocal, owner }
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
    const unresolvedOwnerSessionIds = new Set(unresolved.flatMap(job => job.sessionId === undefined ? [] : [job.sessionId]))
    const acceptedByOwnerSessionId = new Map<string, RecordingImportJob>()
    for (const job of jobs) {
      if (job.phase !== 'accepted' || job.sessionId === undefined) continue
      const previous = acceptedByOwnerSessionId.get(job.sessionId)
      if (previous === undefined || job.updatedAtMillis > previous.updatedAtMillis) {
        acceptedByOwnerSessionId.set(job.sessionId, job)
      }
    }
    const projectedOwner = await Promise.all(activeOwnerTasks
      .filter(task => !unresolvedOwnerSessionIds.has(task.session.sessionId))
      .map(async task => await this.projectRecordingImportOwnerTask(
        task,
        session.userId,
        ownerRefKey,
        acceptedByOwnerSessionId.get(task.session.sessionId),
        originSealer,
      )))
    return {
      items: [...projectedLocal, ...projectedOwner]
        .sort((left, right) => right.createdAtMillis - left.createdAtMillis),
      owner,
    }
  }

  /** Pure cloud read. Unlike the built-in import list, never resumes local uploads. */
  async recordingDeliveryPage(input: RecordingDeliveryQuery, signal?: AbortSignal): Promise<RecordingDeliveryPage> {
    this.assertWorkbenchEnabled()
    const query = recordingDeliveryQuery(input)
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const page = await this.recordingImportOwnerGateway.listOwnerTasks({
      ...query, viewerUserId: session.userId, ...(signal === undefined ? {} : { signal }),
    })
    const [key, originRefKey] = await Promise.all([
      this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.recordingOriginRefKey(),
    ])
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
    const items = await Promise.all(page.tasks.map(task => this.projectRecordingImportOwnerTask(task, session.userId, key, undefined, originSealer)))
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('recording-delivery-account-changed', '账号已变化，请重新查看录音', false, 409)
    }
    return {
      items,
      offset: query.offset,
      ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
      hasMore: page.hasMore,
      ...(page.total === undefined ? {} : { total: page.total }),
    }
  }

  /** Pure read-only day recording watch. Never resumes local uploads or mutates server state. */
  async recordingWatch(input: RecordingWatchInput, signal?: AbortSignal): Promise<RecordingWatchPage> {
    this.assertWorkbenchEnabled()
    this.validateRecordingWindow(input.window)
    if (!Number.isSafeInteger(input.dateStamp) || input.dateStamp < 0) {
      throw new ArkmePluginError('recording-watch-input-invalid', '录音监听日期无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    const env = this.runtime.config.environment
    const dayStart = input.window ? input.window.dateStamp : this.recordingDayStart(input.dateStamp).getTime()
    const dayEnd = new Date(dayStart)
    if (input.window) dayEnd.setTime(input.window.endStamp)
    else dayEnd.setDate(dayEnd.getDate() + 1)
    const startAt = Math.max(0, dayStart)
    const endAt = dayEnd.getTime()
    const cursorPrefix = 'arkme-recording-watch-cursor-v1'
    let rawCursor = ''
    if (input.cursor) {
      if (input.cursor.length > 8192) {
        throw new ArkmePluginError('recording-watch-cursor-invalid', '录音监听分页无效，请刷新重试', false, 400)
      }
      const opened = await this.openRecordingRef(cursorPrefix, input.cursor)
      if (opened.version !== 1 || opened.viewerUserId !== session.userId || opened.environment !== env
        || opened.startAt !== startAt || opened.endAt !== endAt || typeof opened.cursor !== 'string' || !opened.cursor) {
        throw new ArkmePluginError('recording-watch-cursor-invalid', '录音监听分页与当前日期不匹配', false, 409)
      }
      rawCursor = opened.cursor
    }
    const pendingIds: string[] = []
    if (!rawCursor && input.pendingSessionRefs && input.pendingSessionRefs.length > 0) {
      const seenPending = new Set<string>()
      for (const ref of input.pendingSessionRefs.slice(0, 20)) {
        try {
          const opened = await this.openRecordingImportSessionRef(ref)
          if (opened.viewerUserId !== session.userId || seenPending.has(opened.sessionId)) continue
          seenPending.add(opened.sessionId)
          pendingIds.push(opened.sessionId)
        } catch {
          /* Ignore stale/unrecognized refs; head page remains authoritative. */
        }
      }
    }
    const page = await this.overviewReadOwner.watchPage({ startAt, endAt }, session, rawCursor, signal)
    const facts: RecordingWatchFact[] = [...page.items]
    const seenIds = new Set(facts.map(fact => fact.recording_uid))
    const missingPendingIds = pendingIds.filter(id => !seenIds.has(id))
    const unavailablePendingIds: string[] = []
    if (missingPendingIds.length > 0) {
      try {
        const batched = await this.overviewReadOwner.watchBatch(missingPendingIds, session, signal)
        for (const id of missingPendingIds) {
          const entry = batched.get(id)
          if (entry === undefined) continue
          if (entry === 'unavailable') {
            unavailablePendingIds.push(id)
            continue
          }
          const effectiveEnd = Math.max(entry.end_at, entry.start_at + Math.max(entry.duration_ms, 1), watchFactCaptureDisplayEnd(entry))
          if (entry.start_at < endAt && effectiveEnd > startAt) {
            if (!seenIds.has(entry.recording_uid)) {
              seenIds.add(entry.recording_uid)
              facts.push(entry)
            }
          } else {
            unavailablePendingIds.push(id)
          }
        }
      } catch (error) {
        if (signal?.aborted || (error instanceof ArkmePluginError && [401, 403, 409].includes(error.httpStatus))) throw error
        /* Batch refresh for pushed-off pending rows is best-effort enrichment. */
      }
    }
    const activeIds = facts.filter(watchFactNeedsProgress).map(fact => fact.recording_uid)
    let progressMap = new Map<string, RecordingImportOwnerProgress>()
    if (activeIds.length > 0 && this.recordingImportOwnerGateway.loadOwnerProgressForSession) {
      try {
        progressMap = await this.recordingImportOwnerGateway.loadOwnerProgressForSession({
          viewerUserId: session.userId,
          sessionIds: activeIds,
          ...(signal === undefined ? {} : { signal }),
          lane: 'background-read',
        })
      } catch (error) {
        if (signal?.aborted === true || recordingImportErrorCode(error) === 'recording-import-account-mismatch') throw error
        /* Processing progress enrichment is optional; query facts remain authoritative. */
      }
    }
    await this.ensureRecordingSession(session, signal)
    const [ownerRefKey, itemKey, originRefKey, cursorKey] = await Promise.all([
      this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.recordingRefKey('arkme-recording-item-v1'),
      this.recordingOriginRefKey(),
      this.recordingRefKey(cursorPrefix),
    ])
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
    const items: RecordingWatchItem[] = await Promise.all(facts.map(async fact => {
      const status = recordingWatchItemStatus(fact, progressMap.get(fact.recording_uid))
      const ownership: 'self' | 'other' = fact.memoryOwnerUserId !== undefined
        ? (fact.memoryOwnerUserId === session.userId ? 'self' : 'other')
        : (fact.uploaderUserId === undefined || fact.uploaderUserId === session.userId ? 'self' : 'other')
      const uploadedByViewer = fact.uploaderUserId === undefined || fact.uploaderUserId === session.userId
      const origin = fact.origin ? originSealer.projectSummary(fact.origin) : undefined
      const captureDisplayEnd = watchFactCaptureDisplayEnd(fact)
      const captureEndToken = watchFactCaptureEndToken(fact)
      const endAtMillis = Math.max(fact.end_at, fact.start_at + fact.duration_ms, captureDisplayEnd)
      return {
        kind: 'watch',
        taskKey: await this.recordingImportTaskKey(fact.recording_uid, session.userId, ownerRefKey),
        sessionRef: await this.recordingImportSessionRef({ sessionId: fact.recording_uid }, session.userId, ownerRefKey),
        sessionKey: this.recordingSessionKey(session.userId, fact.recording_uid, itemKey),
        ownership,
        ...(origin === undefined ? {} : { origin }),
        fileName: fact.fileName ?? '',
        fileSize: 0,
        parsedSize: 0,
        durationMillis: fact.duration_ms,
        startAtMillis: fact.start_at,
        endAtMillis,
        createdAtMillis: fact.start_at,
        updatedAtMillis: 0,
        ownerVersion: fact.owner_version,
        ...(captureEndToken === undefined ? {} : { captureEndToken }),
        uploadedByViewer,
        status: status.status,
        statusDetail: status.statusDetail,
        progress: status.progress,
        pending: status.pending,
        readable: status.readable,
      }
    }))
    const nextCursor = page.nextCursor
      ? this.sealRecordingRefWithKey(cursorPrefix, {
          version: 1,
          viewerUserId: session.userId,
          environment: env,
          startAt,
          endAt,
          cursor: page.nextCursor,
        }, cursorKey)
      : ''
    const unavailableTaskKeys = unavailablePendingIds.length > 0
      ? await Promise.all(unavailablePendingIds.map(id => this.recordingImportTaskKey(id, session.userId, ownerRefKey)))
      : undefined
    return {
      items,
      headCount: page.items.length,
      nextCursor,
      realtimeInvalidation: page.realtimeInvalidation,
      ...(unavailableTaskKeys ? { unavailableTaskKeys } : {}),
    }
  }

  async recordingImportHistory(input: {
    includeLongRecordings?: boolean
    toMillis: number
    limit: number
    offset: number
  }, signal?: AbortSignal): Promise<PublicRecordingImportHistoryPage> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const toMillis = Math.trunc(input.toMillis)
    const limit = Math.trunc(input.limit)
    const offset = Math.trunc(input.offset)
    if (!Number.isSafeInteger(toMillis) || toMillis <= 0 || !Number.isSafeInteger(limit)
      || limit < 1 || limit > RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE
      || !Number.isSafeInteger(offset) || offset < 0) {
      throw new ArkmePluginError('recording-import-history-invalid', '已完成任务查询参数无效', false)
    }
    const page = await this.recordingImportOwnerGateway.listOwnerTasks({
      viewerUserId: session.userId,
      ...(input.includeLongRecordings ? { includeLongRecordings: true } : {}),
      scope: 'completed', toMillis, limit, offset,
      ...(signal === undefined ? {} : { signal }),
    })
    if (page.tasks.some(task => !task.session.hasFinishedUpload || !task.processingCompleted)) {
      throw new ArkmePluginError(
        'recording-import-history-owner-invalid',
        '已完成任务数据暂不可用，请稍后重试',
        true,
        502,
      )
    }
    const [ownerRefKey, originRefKey] = await Promise.all([
      this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.recordingOriginRefKey(),
    ])
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
    const items = await Promise.all(page.tasks.map(async task => await this.projectRecordingImportHistoryItem(
      task,
      session.userId,
      ownerRefKey,
      originSealer,
    )))
    return {
      items,
      ...(page.total === undefined ? {} : { total: page.total }),
      offset,
      hasMore: page.hasMore,
      ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
    }
  }

  async updateRecordingImportSessionStart(
    sessionRef: string,
    startAtMillis: number,
    signal?: AbortSignal,
    timeZone = 'UTC',
  ): Promise<void> {
    this.assertWorkbenchEnabled()
    const start = Math.trunc(startAtMillis)
    if (!isRecordingInstantOnOrAfterUnixEpoch(start)) {
      throw new ArkmePluginError('recording-import-start-invalid', '录音开始时间无效', false)
    }
    const session = await this.runtime.requireSession()
    const target = await this.openRecordingImportSessionRef(sessionRef)
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    await this.recordingImportOwnerGateway.loadOwnerSession({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      ...(signal === undefined ? {} : { signal }),
    })
    await this.recordingImportOwnerGateway.updateOwnerSessionStart({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      startAtMillis: start,
      timeZone: recordingTimeZone(timeZone),
      ...(signal === undefined ? {} : { signal }),
    })
    this.cache?.invalidateAccount(this.runtime.config.environment, session.userId)
  }

  async updateRecordingImportSessionOwnership(
    sessionRef: string,
    ownership: 'self' | 'other',
    signal?: AbortSignal,
  ): Promise<void> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const target = await this.openRecordingImportSessionRef(sessionRef)
    const belongUserId = ownership === 'self' ? session.userId : 0
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    await this.recordingImportOwnerGateway.updateOwnerSessionOwnership({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      belongUserId,
      ...(signal === undefined ? {} : { signal }),
    })
    this.cache?.invalidateAccount(this.runtime.config.environment, session.userId)
  }

  async retryRecordingTranscription(sessionRef: string, signal?: AbortSignal): Promise<void> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const target = await this.openRecordingImportSessionRef(sessionRef)
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    await this.runtime.authenticatedAudioPost('/api/v1/audio/retry-transcription', { session_id: target.sessionId }, session, signal, { lane: 'write', bypassCache: true })
    this.cache?.invalidateAccount(this.runtime.config.environment, session.userId)
  }

  async deleteRecordingImportSession(sessionRef: string, signal?: AbortSignal, authorize?: () => Promise<void>): Promise<void> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const target = await this.openRecordingImportSessionRef(sessionRef)
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(session.userId)
    if (authorize) await authorize()
    await this.recordingImportOwnerGateway.deleteOwnerSession({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      ...(signal === undefined ? {} : { signal }),
    })
    this.cache?.invalidateAccount(this.runtime.config.environment, session.userId)
    await Promise.all(jobs.filter(job => job.sessionId === target.sessionId)
      .map(async job => {
        const timer = this.importRetryTimers.get(job.jobId)
        if (timer !== undefined) {
          clearTimeout(timer)
          this.importRetryTimers.delete(job.jobId)
        }
        this.importRetryAttempts.delete(job.jobId)
        await this.runtime.stateStore.removeRecordingImportJob(session.userId, job.jobId)
      }))
  }

  async retryRecordingImport(importRef: string, expectedRevision: number, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    this.assertWorkbenchEnabled()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    this.beginRecordingImportCommand(jobId)
    try {
      const resumed = await this.recordingImports.resumeRetry(userId, jobId, expectedRevision, signal)
      const priorRun = this.importRuns.get(jobId)?.promise
      const controller = new AbortController()
      const run = (priorRun ?? Promise.resolve())
        .then(async () => { await this.importQueue.run(async () => {
          const result = await this.recordingImports.run(userId, jobId, controller.signal)
          if (!controller.signal.aborted) this.scheduleRecordingImportRetry(result)
        }, controller.signal) })
      this.trackRecordingImportRun(jobId, resumed.revision, run, controller)
      return toPublicRecordingImportJob(resumed, importRef)
    } finally {
      this.importCommands.delete(jobId)
    }
  }

  async cancelRecordingImport(importRef: string, expectedRevision: number): Promise<PublicRecordingImportJob> {
    this.assertWorkbenchEnabled()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    this.beginRecordingImportCommand(jobId)
    try {
      const active = this.importRuns.get(jobId)
      if (active !== undefined) {
        const observed = await this.runtime.stateStore.getRecordingImportJob(userId, jobId)
        if (observed === undefined || expectedRevision < active.startedRevision || expectedRevision > observed.revision) {
          throw new ArkmePluginError('recording-import-revision-conflict', '任务状态已变化，请刷新后重试', true, 409)
        }
      }
      active?.controller.abort()
      await active?.promise
      const current = active === undefined
        ? undefined
        : await this.runtime.stateStore.getRecordingImportJob(userId, jobId)
      const cancelled = await this.recordingImports.cancel(userId, jobId, current?.revision ?? expectedRevision)
      const timer = this.importRetryTimers.get(jobId)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.importRetryTimers.delete(jobId)
      }
      this.importRetryAttempts.delete(jobId)
      return toPublicRecordingImportJob(cancelled, importRef)
    } finally {
      this.importCommands.delete(jobId)
    }
  }

  private async prepareImportTask(job: RecordingImportJob, signal?: AbortSignal): Promise<void> {
    if (this.importDisposed || signal?.aborted) return
    if (['accepted', 'cancelled'].includes(job.phase)) return
    if ((job.batch && (recordingImportDeadline(job.batch.batchId) ?? 0) <= Date.now()) || job.createdAtMillis < Date.now() - 30 * 86400_000) return
    if (!job.clientTaskId) {
      job.clientTaskId = recordingImportBatchID(job.createdAtMillis)
      await this.runtime.stateStore.putRecordingImportJob(job.userId, job)
      if (this.importDisposed || signal?.aborted) return
    }
    if (!this.runtime.stateStore.importTasks) return
    const known = (await this.runtime.stateStore.importTasks(`${this.runtime.config.environment}:${job.userId}`))[job.clientTaskId]
    if (this.importDisposed || signal?.aborted) return
    try {
      const result = known?.registered ? { registered: true } : await this.registerRecordingImportTasks([known ?? { task_id: job.clientTaskId, file_name: job.fileName, file_size: job.fileSize,
        start_at: job.startAtMillis, duration_ms: job.durationMillis, belong_user_id: job.belongUserId,
        ...(job.batch ? { batch_id: job.batch.batchId } : {}), item_index: job.batch?.itemIndex ?? 0, item_count: job.batch?.itemCount ?? 1 }], job.userId, signal)
      if (this.importDisposed || signal?.aborted) return
      if (result.registered && job.sessionId) {
        const session = await this.requireRecordingImportSession(job.userId)
        if (this.importDisposed || signal?.aborted) return
        await this.runtime.authenticatedAudioPost('/api/v1/audio/import-tasks/bind', { task_id: job.clientTaskId, session_id: job.sessionId }, session, signal)
      }
    } catch (error) { throw error }
  }

  async resumeRecordingImports(signal?: AbortSignal): Promise<void> {
    if (this.importDisposed || signal?.aborted || this.runtime.config.recordingWorkbenchEnabled === false) return
    const session = await this.runtime.requireSession()
    if (this.importDisposed || signal?.aborted) return
    // Capture the account-scoped sync signal AFTER requireSession() so first-time
    // accountScope initialization (which calls stopTaskSync()) does not abort cold-start recovery,
    // while subsequent account switches or dispose() still fence the rest of this run.
    const syncSignal = this.taskSyncAbort.signal
    const effectiveSignal = signal ? AbortSignal.any([signal, syncSignal]) : syncSignal
    if (this.runtime.stateStore.importTasks) {
      const tasks = await this.runtime.stateStore.importTasks(`${this.runtime.config.environment}:${session.userId}`)
      if (this.importDisposed || effectiveSignal.aborted) return
      if (Object.keys(tasks).length) {
        this.taskOutbox(session.userId)
        void this.syncImportTasks(session.userId, syncSignal, true).catch(() => undefined)
      }
    }
    const jobs = await this.runtime.stateStore.listRecordingImportJobs(session.userId)
    if (this.importDisposed || effectiveSignal.aborted) return
    for (const job of [...jobs].sort((a, b) => a.createdAtMillis - b.createdAtMillis)) {
      if (this.importDisposed || effectiveSignal.aborted) return
      if (job.createdAtMillis < Date.now() - 30 * 86400_000 || (job.clientTaskId && (recordingImportDeadline(job.clientTaskId) ?? 0) <= Date.now())) continue
      try { await this.prepareImportTask(job, effectiveSignal) } catch { continue }
      if (this.importDisposed || effectiveSignal.aborted) return
      if (['prepared', 'uploading', 'finalizing'].includes(job.phase)) this.runRecordingImport(job)
      else this.scheduleRecordingImportRetry(job)
    }
  }

  private runRecordingImport(job: RecordingImportJob): void {
    if (this.importDisposed || this.importCommands.has(job.jobId) || this.importRuns.has(job.jobId)) return
    const controller = new AbortController()
    this.trackRecordingImportRun(
      job.jobId,
      job.revision,
      this.importQueue.run(async () => {
        await this.prepareImportTask(job, controller.signal)
        const result = await this.recordingImports.run(job.userId, job.jobId, controller.signal)
        if (!controller.signal.aborted) this.scheduleRecordingImportRetry(result)
      }, controller.signal),
      controller,
    )
  }

  private scheduleRecordingImportRetry(job: RecordingImportJob): void {
    if (job.phase !== 'failed' || job.retryable !== true || job.errorCode === 'recording_storage_exhausted'
      || job.errorCode?.startsWith('login-') || job.errorCode?.includes('account-')) {
      this.importRetryAttempts.delete(job.jobId)
      return
    }
    if (this.importDisposed) return
    if (this.importRetryTimers.has(job.jobId)) return
    const attempt = this.importRetryAttempts.get(job.jobId) ?? 0
    this.importRetryAttempts.delete(job.jobId)
    this.importRetryAttempts.set(job.jobId, attempt + 1)
    while (this.importRetryAttempts.size > RECORDING_IMPORT_MAX_RETRY_ATTEMPTS) {
      const oldest = this.importRetryAttempts.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.importRetryAttempts.delete(oldest)
    }
    const timer = setTimeout(() => {
      this.importRetryTimers.delete(job.jobId)
      void (async () => {
        await this.requireRecordingImportSession(job.userId)
        const current = await this.runtime.stateStore.getRecordingImportJob(job.userId, job.jobId)
        if (current?.phase !== 'failed' || current.revision !== job.revision) {
          this.importRetryAttempts.delete(job.jobId)
          return
        }
        const resumed = await this.recordingImports.resumeRetry(job.userId, job.jobId, job.revision)
        this.runRecordingImport(resumed)
      })().catch(() => undefined)
    }, Math.min(60_000 * 2 ** Math.min(attempt, 6), 3_600_000))
    timer.unref?.()
    this.importRetryTimers.set(job.jobId, timer)
  }

  private beginRecordingImportCommand(jobId: string): void {
    if (this.importCommands.has(jobId)) {
      throw new ArkmePluginError(
        'recording-import-command-in-progress', '该录音任务正在执行重试或取消，请稍后重试', true, 409,
      )
    }
    this.importCommands.add(jobId)
  }

  private async requireRecordingImportSession(expectedUserId: number): Promise<ArkmeSessionCredentials> {
    const session = await this.runtime.requireSession()
    if (session.userId !== expectedUserId) {
      throw new ArkmePluginError(
        'recording-import-account-mismatch',
        '登录账号已变化，已停止录音导入',
        true,
        403,
      )
    }
    return session
  }

  private assertWorkbenchEnabled(): void {
    if (this.runtime.config.recordingWorkbenchEnabled === false) {
      throw new ArkmePluginError('recording-workbench-disabled', '录音工作台当前已关闭', false, 503)
    }
  }

  private trackRecordingImportRun(
    jobId: string,
    startedRevision: number,
    run: Promise<void>,
    controller: AbortController,
  ): void {
    let tracked: Promise<void>
    tracked = run.catch(() => undefined).finally(() => {
      if (this.importRuns.get(jobId)?.promise === tracked) this.importRuns.delete(jobId)
    })
    this.importRuns.set(jobId, { controller, promise: tracked, startedRevision })
  }

  private async recordingImportRef(job: RecordingImportJob): Promise<string> {
    return sealRecordingImportRef(
      { jobId: job.jobId, userId: job.userId },
      await this.runtime.stateStore.uniqueCode(),
    )
  }

  private async openRecordingImportRef(importRef: string): Promise<{ jobId: string; userId: number }> {
    const session = await this.runtime.requireSession()
    try {
      return openRecordingImportRef(importRef, session.userId, await this.runtime.stateStore.uniqueCode())
    } catch (error) {
      if (error !== null && typeof error === 'object' && 'code' in error) {
        const source = error as { code: string; message: string; retryable?: boolean }
        throw new ArkmePluginError(source.code, source.message, source.retryable === true)
      }
      throw error
    }
  }

  private async projectRecordingImportHistoryItem(
    task: RecordingImportOwnerTaskSnapshot,
    viewerUserId?: number,
    ownerRefKey?: Buffer,
    originSealer?: RecordingOriginSealer,
  ): Promise<PublicRecordingImportHistoryItem> {
    const owner = task.session
    const ownerProgress = task.progress
    const status = recordingImportOwnerStatus(task)
    const userId = viewerUserId ?? (await this.runtime.requireSession()).userId
    const origin = owner.origin
      ? (originSealer
          ? originSealer.projectSummary(owner.origin)
          : projectRecordingOriginSummary(owner.origin, this.recordingOriginBinding(userId), await this.recordingOriginRefKey()))
      : undefined
    return {
      taskKey: await this.recordingImportTaskKey(owner.sessionId, viewerUserId, ownerRefKey),
      sessionRef: await this.recordingImportSessionRef(owner, viewerUserId, ownerRefKey),
      ownership: owner.ownership,
      fileName: owner.fileName,
      fileSize: owner.fileSize,
      parsedSize: owner.parsedSize,
      ...(owner.delivery === undefined ? {} : { delivery: owner.delivery }),
      ...(origin === undefined ? {} : { origin }),
      durationMillis: owner.durationMillis,
      startAtMillis: owner.startAtMillis,
      endAtMillis: owner.endAtMillis,
      progress: status.progress,
      status: status.status,
      statusDetail: status.statusDetail,
      createdAtMillis: owner.createdAtMillis,
      updatedAtMillis: owner.updatedAtMillis,
      ...(ownerProgress?.importProgress === undefined ? {} : { importProgress: ownerProgress.importProgress }),
    }
  }

  private async projectRecordingImportOwnerTask(
    task: RecordingImportOwnerTaskSnapshot,
    viewerUserId?: number,
    ownerRefKey?: Buffer,
    acceptedLocalJob?: RecordingImportJob,
    originSealer?: RecordingOriginSealer,
  ): Promise<PublicRecordingImportOwnerTask> {
    const owner = task.session
    const ownerProgress = task.progress
    const status = recordingImportOwnerStatus(task)
    const userId = viewerUserId ?? (await this.runtime.requireSession()).userId
    const origin = owner.origin
      ? (originSealer
          ? originSealer.projectSummary(owner.origin)
          : projectRecordingOriginSummary(owner.origin, this.recordingOriginBinding(userId), await this.recordingOriginRefKey()))
      : undefined
    const localImportTiming = acceptedLocalJob !== undefined
      && Number.isSafeInteger(acceptedLocalJob.createdAtMillis)
      && Number.isSafeInteger(acceptedLocalJob.updatedAtMillis)
      && acceptedLocalJob.createdAtMillis > 0
      && acceptedLocalJob.updatedAtMillis >= acceptedLocalJob.createdAtMillis
      ? {
          startedAtMillis: acceptedLocalJob.createdAtMillis,
          acceptedAtMillis: acceptedLocalJob.updatedAtMillis,
        }
      : undefined
    return {
      kind: 'owner',
      taskKey: await this.recordingImportTaskKey(owner.sessionId, viewerUserId, ownerRefKey),
      sessionRef: await this.recordingImportSessionRef(owner, viewerUserId, ownerRefKey),
      ownership: owner.ownership,
      fileName: owner.fileName,
      fileSize: owner.fileSize,
      parsedSize: owner.parsedSize,
      ...(owner.delivery === undefined ? {} : { delivery: owner.delivery }),
      ...(origin === undefined ? {} : { origin }),
      durationMillis: owner.durationMillis,
      startAtMillis: owner.startAtMillis,
      endAtMillis: owner.endAtMillis,
      progress: status.progress,
      status: status.status,
      statusDetail: status.statusDetail,
      createdAtMillis: owner.createdAtMillis,
      updatedAtMillis: owner.updatedAtMillis,
      ...(localImportTiming === undefined ? {} : { localImportTiming }),
      ...(ownerProgress?.importProgress === undefined ? {} : { importProgress: ownerProgress.importProgress }),
    }
  }

  private async recordingImportTaskKey(sessionId: string, viewerUserId?: number, refKey?: Buffer): Promise<string> {
    const userId = viewerUserId ?? (await this.runtime.requireSession()).userId
    return createHmac('sha256', refKey ?? await this.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX))
      .update(`${String(userId)}\0${sessionId}`)
      .digest('base64url')
  }

  private async recordingImportSessionRef(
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

  private async openRecordingImportSessionRef(sessionRef: string): Promise<RecordingImportSessionRefPayload> {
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

  private async assertRecordingImportOwnerMutationSafe(
    userId: number,
    sessionId: string,
  ): Promise<void> {
    const active = (await this.runtime.stateStore.listRecordingImportJobs(userId))
      .find(job => job.sessionId === sessionId && !['accepted', 'cancelled'].includes(job.phase))
    if (active === undefined) return
    throw new ArkmePluginError(
      'recording-import-owner-mutation-active',
      '录音仍在本机上传任务中，请先重试或取消当前任务',
      false,
      409,
    )
  }

  async recordingHistory(input: { cursor: string }, signal?: AbortSignal): Promise<RecordingHistoryPage> {
    this.assertWorkbenchEnabled()
    if (typeof input.cursor !== 'string' || input.cursor.length > 512) {
      throw new ArkmePluginError('recording-history-invalid', '录音记录查询参数无效', false)
    }
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedAudioPost<unknown>('/api/v1/audio/recording-presence/history', {
      cursor: input.cursor, limit: 20,
    }, session, signal, { bypassCache: true })
    return parseRecordingHistory(data)
  }

  async recordingPresence(signal?: AbortSignal): Promise<RecordingPresenceSnapshot> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedAudioPost<unknown>(
      '/api/v1/audio/recording-presence/list', {}, session, signal, { bypassCache: true },
    )
    return parseRecordingPresence(data)
  }

  async recordingTotalsIndex(account: string, toMillis: number, offset: number, signal?: AbortSignal): Promise<RecordingTotalsIndexPage> {
    this.assertWorkbenchEnabled()
    if (!Number.isSafeInteger(toMillis) || toMillis <= 0 || toMillis > Date.now() + 60_000
      || !Number.isSafeInteger(offset) || offset < 0 || offset > 500_000) throw new ArkmePluginError('recording-range-invalid', '录音统计范围无效', false)
    const session = await this.runtime.requireSession()
    if (account !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换', false)
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/get-session-ls',
      { to_stamp: toMillis, offset, limit: 50, query_new: false }, session, signal, { lane: 'background-read', bypassCache: true })
    if (!Array.isArray(data.session_ls) || data.session_ls.length > 50) throw new ArkmePluginError('recording-totals-invalid', '录音列表不完整', true)
    const items: RecordingTotalsIndexPage['items'] = []
    for (const raw of data.session_ls) {
      const row = objectValue(raw)
      if (typeof row.id !== 'string' || !row.id || !Number.isSafeInteger(row.start_at) || (row.start_at as number) < 0
        || (row.start_at as number) >= toMillis || !Number.isSafeInteger(row.user_id) || (row.user_id as number) <= 0) {
        throw new ArkmePluginError('recording-totals-invalid', '录音日期或归属不完整', true)
      }
      if (!recordingUploadedByViewer(row, session.userId)) continue
      const date = new Date(row.start_at as number); date.setHours(0, 0, 0, 0)
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      items.push({ key: hash(`${session.userId}:${row.id}`), dateStamp: date.getTime(),
        revision: hash(JSON.stringify([row.id, row.update_at, row.start_at, row.end_at, row.duration, row.size, row.has_done_child, row.has_finish_spk])),
        pending: row.has_done_child !== true })
    }
    return { items, nextOffset: data.session_ls.length === 50 ? offset + 50 : null }
  }

  async recordingTotalsBucket(account: string, dateStamp: number, signal?: AbortSignal) {
    this.assertWorkbenchEnabled()
    const day = this.recordingDayStart(dateStamp), end = new Date(day); end.setDate(end.getDate() + 1)
    const session = await this.runtime.requireSession()
    if (account !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换', false)
    const data = await new RecordingReadOwner(this.runtime, 'background-read').startDayMetrics(
      { startAt: day.getTime(), endAt: end.getTime() }, session, signal)
    return projectRecordingTotalsBucket(data)
  }

  async recordingTotalsDay(account: string, dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow) {
    this.assertWorkbenchEnabled()
    if (!Number.isSafeInteger(dateStamp)) throw new ArkmePluginError('recording-date-invalid', '录音日期必须是本地零点', false)
    const { startAt, endAt } = this.recordingDayReadRange(dateStamp, window)
    const session = await this.runtime.requireSession()
    if (account !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换', false)
    const metrics = await new RecordingReadOwner(this.runtime, 'background-read').calendarDayMetrics(
      { startAt, endAt }, session, signal)
    await this.ensureRecordingSession(session, signal)
    if (!metrics) throw new ArkmePluginError('recording-metrics-unavailable', '录音统计暂不可用', true)
    return recordingTotalsFromDaily(metrics)
  }

  async recordingCalendar(
    fromStamp: number,
    toStamp: number,
    signal?: AbortSignal,
    timeZone?: string,
  ): Promise<ArkmeRecordingCalendarMonth> {
    const from = Math.trunc(fromStamp)
    const to = Math.trunc(toStamp)
    if (!(timeZone ? Number.isSafeInteger(from) && from >= -26 * 3600_000 : isRecordingLocalDateOnOrAfterMinimum(from)) || !Number.isSafeInteger(to) || to <= from
      || to - from > 33 * 24 * 60 * 60 * 1000) {
      throw new ArkmePluginError('recording-range-invalid', '录音日历范围无效', false)
    }
    const session = await this.runtime.requireSession()
    const readCalendar = (start: number, end: number) => this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-calender-summary',
      { from_stamp: start, to_stamp: end },
      session,
      signal,
    )
    if (timeZone) {
      const windows: ArkmeRecordingWindow[] = []
      try {
        if (timeZone.length > 80) throw Error()
        const first = recordingZonedDate(from, timeZone), last = recordingZonedDate(to, timeZone)
        if (recordingZonedWindow(first, timeZone).dateStamp !== from || recordingZonedWindow(last, timeZone).dateStamp !== to
          || first < '1970-01-01') throw Error()
        for (let date = first; date < last; date = offsetRecordingDate(date, 1)) {
          const window = recordingZonedWindow(date, timeZone)
          if (window.dateStamp < window.endStamp) windows.push(window)
          if (windows.length > 33) throw Error()
        }
      } catch {
        throw new ArkmePluginError('recording-range-invalid', '录音日历范围无效', false)
      }
      // Audio returns fixed 24-hour bins. Split only at variable-length days.
      const dayLength = 86_400_000
      const groups: ArkmeRecordingWindow[][] = []
      for (const window of windows) {
        const group = groups.at(-1)
        if (group && group[0]!.endStamp - group[0]!.dateStamp === dayLength
          && window.endStamp - window.dateStamp === dayLength) group.push(window)
        else groups.push([window])
      }
      const days = []
      for (const group of groups) {
        signal?.throwIfAborted()
        const data = await readCalendar(group[0]!.dateStamp, group.at(-1)!.endStamp)
        const durations = listValue(data.duration_ls)
        const unreviewed = listValue(data.un_click_session_ids_per_day)
        for (const [index, window] of group.entries()) {
          const durationMillis = group.length === 1
            ? durations.reduce<number>((sum, value) => sum + Math.max(0, numberValue(value)), 0)
            : Math.max(0, numberValue(durations[index]))
          const ids = group.length === 1 ? unreviewed.flatMap(listValue) : listValue(unreviewed[index])
          const unreviewedCount = new Set(ids).size
          days.push({ dateStamp: window.dateStamp, durationMillis, unreviewedCount, hasRecording: durationMillis > 0 || unreviewedCount > 0 })
        }
      }
      await this.ensureRecordingSession(session, signal)
      const result: ArkmeRecordingCalendarMonth = { fromStamp: from, toStamp: to, days }
      this.cache?.writeCalendar(this.runtime.config.environment, session.userId, recordingCalendarCacheKey(from, to, timeZone), result)
      return result
    }
    const data = await readCalendar(from, to)
    const durations = listValue(data.duration_ls)
    const unreviewed = listValue(data.un_click_session_ids_per_day)
    const count = Math.max(durations.length, unreviewed.length)
    const cursor = new Date(from)
    const days = []
    for (let index = 0; index < count; index += 1) {
      const durationMillis = Math.max(0, numberValue(durations[index]))
      const unreviewedCount = listValue(unreviewed[index]).length
      days.push({
        dateStamp: cursor.getTime(),
        durationMillis,
        hasRecording: durationMillis > 0 || unreviewedCount > 0,
        unreviewedCount,
      })
      cursor.setDate(cursor.getDate() + 1)
    }
    const totals = parseRecordingTotalMetrics(data.recording_totals)
    const result: ArkmeRecordingCalendarMonth = { fromStamp: from, toStamp: to, days, ...(totals ? { totals } : {}) }
    this.cache?.writeCalendar(this.runtime.config.environment, session.userId, recordingCalendarCacheKey(from, to, timeZone), result)
    return result
  }

  async readCachedRecordingCalendar(
    fromStamp: number,
    toStamp: number,
    signal?: AbortSignal,
    timeZone?: string,
  ): Promise<ArkmeRecordingCalendarMonth | null> {
    const from = Math.trunc(fromStamp)
    const to = Math.trunc(toStamp)
    if (!(timeZone ? Number.isSafeInteger(from) && from >= -26 * 3600_000 : isRecordingLocalDateOnOrAfterMinimum(from)) || !Number.isSafeInteger(to) || to <= from
      || to - from > 33 * 24 * 60 * 60 * 1000) {
      return null
    }
    const session = await this.runtime.requireSession()
    const cached = this.cache?.readCalendar(this.runtime.config.environment, session.userId, recordingCalendarCacheKey(from, to, timeZone)) ?? null
    await this.ensureRecordingSession(session, signal)
    return cached
  }

  async readCachedRecordingDay(
    dateStamp: number,
    window?: ArkmeRecordingWindow,
    limit = 120,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingCachedDaySnapshot | null> {
    this.validateRecordingWindow(window)
    if (window && (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000)) return null
    const date = window ? dateStamp : this.recordingDayStart(dateStamp).getTime()
    const session = await this.runtime.requireSession()
    const cached = this.cache?.readDay(this.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), limit) ?? null
    await this.ensureRecordingSession(session, signal)
    return cached
  }

  async accessRecordingSurfaceState(
    state?: ArkmeRecordingSurfaceState,
    signal?: AbortSignal,
    expectedAccountKey?: string,
  ): Promise<ArkmeRecordingSurfaceState | null> {
    const session = await this.runtime.requireSession()
    const env = this.runtime.config.environment
    if (expectedAccountKey !== undefined && expectedAccountKey !== `${env}:${session.userId}`) {
      return null
    }
    if (state !== undefined) {
      this.cache?.writeSurfaceState(env, session.userId, state)
      await this.ensureRecordingSession(session, signal)
      return state
    }
    const cached = this.cache?.readSurfaceState(env, session.userId) ?? null
    await this.ensureRecordingSession(session, signal)
    return cached
  }

  async recordingTranscript(
    dateStamp: number,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingTranscriptSection> {
    const section = await this.recordingTranscriptWithSession(dateStamp, await this.runtime.requireSession(), signal)
    return { ...section, items: section.items.map(item => this.recordingToolTranscriptItem(item)) }
  }

  private async recordingTranscriptWithSession(
    dateStamp: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    window?: ArkmeRecordingWindow,
  ): Promise<ArkmeRecordingPrivateTranscriptSection> {
    this.validateRecordingWindow(window)
    const dayStart = window ? new Date(window.dateStamp) : this.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart); if(window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    return await this.ownerTranscriptSection(await this.readOwner.completeDay({ startAt: Math.max(0, dayStart.getTime()), endAt: dayEnd.getTime() }, 'primary', session, signal), 'system', session, signal)
  }

  private async ownerTranscriptSection(page: RecordingOwnerDayPage, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingPrivateTranscriptSection> {
    const profiles = await this.recordingSpeakerProfiles([...new Set(page.items.flatMap(item => item.speaker.userId === undefined ? [] : [item.speaker.userId]))], session, signal, false, 'interactive-read')
    await this.ensureRecordingSession(session, signal)
    const fragments: RecordingOwnerFragment[] = []
    for (const fragment of page.items) {
      const previous = fragments.at(-1)
      if (previous !== undefined && previous.recordingId === fragment.recordingId && previous.index === fragment.index) {
        if (previous.textEnd !== fragment.textStart) throw new ArkmePluginError('recording-owner-response-invalid', '转写片段不连续', true, 502)
        previous.text += fragment.text; previous.textEnd = fragment.textEnd
      } else fragments.push({ ...fragment })
    }
    const items = fragments.map(item => this.ownerTranscriptItem(item, session.userId, profiles))
    const processingCount = page.coverage.processing_count
    const state = items.length > 0 ? 'ready' : processingCount > 0 ? 'processing' : page.coverage.failed_count > 0 ? 'error' : 'empty'
    let message = ''
    if (state === 'processing') message = '音频文字正在导入&转写中'
    else if (state === 'error') message = source === 'doubao' ? '豆包转写失败，请稍后重试' : '转写失败，请稍后重试'
    else if (state === 'empty') {
      // Text availability is specific to the selected recognizer. Recording
      // duration comes from the owner metadata, independently of transcript
      // contents and the separately loaded physical timeline coverage.
      message = source === 'doubao' ? '暂无豆包转写内容'
        : page.totalDurationMillis > 0 ? '已有录音，暂无转写内容' : '当天无录音'
    }
    return {
      state, items, message,
      dailyMetrics: projectRecordingDailyMetrics(page.storage, items, page.asrInput),
      identityCoverage: 'complete', totalDurationMillis: page.totalDurationMillis, processingCount,
      ...(page.captureCoverage === undefined ? {} : { captureCoverage: page.captureCoverage }),
    }
  }

  private ownerTranscriptItem(item: RecordingOwnerFragment, viewerUserId: number, profiles: Map<number, { displayName: string; avatarRef?: string }>): ArkmeRecordingPrivateTranscriptItem {
    if (item.locator.source === 'comparison') throw new ArkmePluginError('recording-source-invalid', '对比结果不属于正式正文', false, 502)
    const identity = item.speakerEdit?.partitionId ? `partition:${item.speakerEdit.partitionId}` : item.speaker.reference || `unknown:${item.recordingId}:${item.locator.child_id}:${item.locator.source}:${String(item.locator.ordinal)}`
    // Display/grouping identity prefers canonical speaker.reference (which audio already hashes uniquely
    // per correction partition) so playable utterances with speaker_edit.partition_id and cross-midnight
    // clipped utterances without speaker_edit share the same speakerKey and color, while itemRef keeps
    // partition:<id> in speakerIdentity for recommendation/mutation semantics.
    const displayIdentity = item.speaker.reference || identity
    const color = createHash('sha256').update(displayIdentity).digest().readUInt32BE(0)
    const profile = item.speaker.userId === undefined ? undefined : profiles.get(item.speaker.userId)
    return {
      ...(item.privateViewVersion === undefined ? {} : {privateViewVersion:item.privateViewVersion}),
      itemId: createHash('sha256').update(`${String(viewerUserId)}:${item.recordingId}:${item.locator.child_id}:${item.locator.source}:${String(item.locator.ordinal)}`).digest('base64url'),
      sessionId: item.recordingId, childId: item.locator.child_id, asrItemIndex: item.locator.ordinal,
      transcriptSource: item.locator.source === 'primary' ? 'system' : 'doubao',
      ...(item.sessionStartAt === undefined ? {} : { sessionStartAtMillis: item.sessionStartAt }),
      startAtMillis: item.startAt, endAtMillis: item.endAt, text: item.text,
      speakerNumber: color, speakerColorIndex: color, speakerLabel: item.speaker.userId === viewerUserId ? profile?.displayName.trim() || item.speaker.label : item.speaker.label,
      ...(profile?.avatarRef === undefined ? {} : { speakerAvatarRef: profile.avatarRef }),
      ...(item.speaker.provisional === true ? { speakerProvisional: true } : {}),
      isSelf: item.speaker.userId === viewerUserId, isBackground: item.isBackground,
      speakerReference: item.speaker.reference, speakerIdentity: identity, speakerDisplayIdentity: displayIdentity,
      readView: { recording_uid: item.recordingId, revision: item.revision, source: item.locator.source === 'primary' ? 'primary' : 'enhanced' },
      sourceSpeakerNumber: item.speakerEdit?.sourceNumber ?? -1, assignmentSpeakerNumber: item.speakerEdit?.assignmentNumber ?? -1,
      formalSpeakerId: item.speakerEdit?.formalSpeakerId ?? '', childAsrItemStartAt: item.speakerEdit?.start ?? 0, childAsrItemEndAt: item.speakerEdit?.end ?? 0,
      ...(item.speakerEdit === undefined ? {} : { speakerRevision: item.speakerEdit.revision }),
      ...(item.soundSource === undefined ? {} : { soundSource: item.soundSource }), ...(item.containsPlayback === undefined ? {} : { containsPlayback: item.containsPlayback }),
      playbackLocator: item.locator, event: item.event, ...(item.searchVersion === undefined ? {} : { searchVersion: item.searchVersion }), ...(item.recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer: item.recordingBelongsToViewer }),
      ...(item.origin === undefined ? {} : { origin: item.origin }),
      ...(item.fileName === undefined ? {} : { fileName: item.fileName }),
      textStartOffset: item.textStart, textEndOffset: item.textEnd, textTotalLength: item.textTotal,
      generationText: `${item.isBackground ? '(背景音)' : ''}${item.text}`,
    }
  }

  async recordingTranscriptPage(dateStamp: number, options: ArkmeRecordingTranscriptPageOptions = {}): Promise<ArkmeRecordingTranscriptPage> {
    return await this.recordingTranscriptPageWithSession(dateStamp, await this.runtime.requireSession(), options)
  }

  async locateTranscript(
    dateStamp: number, startAtMillis: number, identityHash: string, version: string, signal?: AbortSignal, window?: ArkmeRecordingWindow,
  ): Promise<ArkmeRecordingTranscriptLocation | null> {
    this.assertWorkbenchEnabled()
    const { startAt, endAt } = this.recordingDayReadRange(dateStamp, window)
    if (!Number.isSafeInteger(startAtMillis) || startAtMillis < startAt || startAtMillis >= endAt
      || !/^[a-f0-9]{64}$/.test(identityHash) || version.length > 128) {
      throw new ArkmePluginError('recording-location-input-invalid', '原句定位参数无效', false, 400)
    }

    const session = await this.runtime.requireSession()
    const page = await this.readOwner.completeDay({
      startAt: Math.max(0, startAt, startAtMillis - 15_000),
      endAt: Math.min(endAt, startAtMillis + 15_000),
    }, 'primary', session, signal, 3)
    const index = page.items.findIndex(item => item.startAt === startAtMillis && recordingSearchIdentityHash({
      sessionId: item.recordingId, childId: item.locator.child_id, itemIndex: item.locator.ordinal, transcriptSource: 'system',
    }) === identityHash)
    if (index < 0) return null
    const item = this.ownerTranscriptItem(page.items[index]!, session.userId, new Map())
    if (version && (item.searchVersion ?? recordingSearchVersion(item)) !== version) return null

    const context = { ...page, items: page.items.slice(Math.max(0, index - 5), index + 6) }
    return { focusItemId: item.itemId, ...await this.projectTranscriptContext(dateStamp, context, session, signal, window) }
  }

  async transcriptContext(dateStamp: number, startAt: number, endAt: number, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingTranscriptContext> {
    this.assertWorkbenchEnabled()
    const day = this.recordingDayReadRange(dateStamp, window)
    if ((!window && dateStamp !== day.startAt) || !Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt)
      || startAt < Math.max(0, day.startAt) || endAt > day.endAt || endAt <= startAt || endAt - startAt > 3_600_000) {
      throw new ArkmePluginError('recording-context-input-invalid', '转写上下文范围无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    const page = await this.readOwner.completeDay({ startAt, endAt }, 'primary', session, signal, 2)
    // Audio can also return an utterance that overlaps the start boundary.
    // Partition the day by utterance start so adjacent windows own it once.
    const context = { ...page, items: page.items.filter(item => item.startAt >= startAt && item.startAt < endAt) }
    return await this.projectTranscriptContext(dateStamp, context, session, signal, window)
  }

  private async projectTranscriptContext(dateStamp: number, page: RecordingOwnerDayPage, session: ArkmeSessionCredentials, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingTranscriptContext> {
    const section = await this.ownerTranscriptSection(page, 'system', session, signal)
    const [key, speakerKey, originKey] = await Promise.all([
      this.recordingRefKey('arkme-recording-item-v1'),
      this.recordingRefKey('arkme-recording-speaker-v1'),
      this.recordingOriginRefKey(),
    ])
    await this.ensureRecordingSession(session, signal)
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originKey)
    const items = section.items.map(row => this.workbenchItem(dateStamp, row, session.userId, key, speakerKey, window, originSealer))
    const revisedText = await this.applyPrivateContextText(section.items, session, signal)
    return {
      items: items.map(item => revisedText.has(item.itemId) ? { ...item, text: revisedText.get(item.itemId)! } : item),
      revisions: Object.fromEntries(items.map((row, index) => [row.sessionKey, section.items[index]!.readView.revision])),
    }
  }

  private async applyPrivateContextText(
    items: readonly ArkmeRecordingPrivateTranscriptItem[], session: ArkmeSessionCredentials, signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, string>> {
    const text = new Map<string, string>()
    const edits = items.flatMap(item => item.privateViewVersion && item.textStartOffset === 0 && item.textEndOffset === item.textTotalLength ? [{
      item,
      target: {
        kind: 'recording', source_uid: item.sessionId,
        segment_uid: `${item.childId}:${item.transcriptSource === 'system' ? 'primary' : 'enhanced'}:${item.asrItemIndex}`,
      } satisfies TranscriptViewTarget,
    }] : [])
    for (let offset = 0; offset < edits.length; offset += 40) {
      signal?.throwIfAborted()
      const batch = edits.slice(offset, offset + 40)
      const known = new Map(batch.map(({ item, target }) => [JSON.stringify([target.source_uid, target.segment_uid]), item]))
      const snapshots = await this.runtime.authenticatedAudioPost<{ items: TranscriptViewSnapshot[] }>(
        '/api/v1/audio/transcript-views/read', { targets: batch.map(({ target }) => target) }, session, signal,
        { lane: 'interactive-read', bypassCache: true },
      )
      if (!Array.isArray(snapshots.items) || snapshots.items.length !== batch.length) {
        throw new ArkmePluginError('recording-private-view-invalid', '修订转写读取不完整，请重试', true, 502)
      }
      for (const snapshot of snapshots.items) {
        const key = JSON.stringify([snapshot?.source_uid, snapshot?.segment_uid])
        const item = known.get(key)
        if (!item || snapshot?.complete !== true || snapshot.kind !== 'recording'
          || typeof snapshot.text !== 'string' || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
          throw new ArkmePluginError('recording-private-view-invalid', '修订转写响应无效', true, 502)
        }
        if (snapshot.original_version !== item.privateViewVersion) {
          throw new ArkmePluginError('recording-view-changed', '录音原文已更新，请重新定位', true, 409)
        }
        known.delete(key)
        if (snapshot.revision > 0 && snapshot.text !== item.text) text.set(item.itemId, snapshot.text)
      }
    }
    if (edits.length > 0) await this.ensureRecordingSession(session, signal)
    return text
  }

  async searchDayTranscript(dateStamp: number, query: string, signal?: AbortSignal): Promise<ArkmeRecordingDaySearchCandidate[]> {
    this.assertWorkbenchEnabled()
    const dayStart = this.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart)
    dayEnd.setDate(dayEnd.getDate() + 1)
    const keyword = query.trim()
    if (!keyword || Array.from(keyword).length > 64) throw new ArkmePluginError('recording-day-search-input-invalid', '当天转写关键词无效', false, 400)
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/transcripts/search', {
      start_at: dateStamp, keyword, transcript_source: 'system', limit: 50,
    }, session, signal, { bypassCache: true, lane: 'interactive-read' })
    await this.ensureRecordingSession(session, signal)
    if (!Array.isArray(data.item_ls) || data.item_ls.length > 50) throw new ArkmePluginError('recording-day-search-invalid', '当天转写搜索响应无效', true, 502)
    return data.item_ls.flatMap(raw => {
      const { session_id, child_id, item_index, transcript_source, start_at, snippet } = objectValue(raw)
      if (typeof session_id !== 'string' || !session_id || session_id.length > 128
        || typeof child_id !== 'string' || !child_id || child_id.length > 128
        || typeof item_index !== 'number' || !Number.isSafeInteger(item_index) || item_index < 0 || transcript_source !== 'system'
        || typeof start_at !== 'number' || !Number.isSafeInteger(start_at) || start_at < dateStamp || start_at >= dayEnd.getTime()
        || typeof snippet !== 'string' || snippet.length > 4_000) return []
      return [{
        identityHash: recordingSearchIdentityHash({ sessionId: session_id, childId: child_id, itemIndex: item_index, transcriptSource: 'system' }),
        startAtMillis: start_at,
        snippet,
      }]
    })
  }

  private async readDayOverviewSnapshot(dateStamp: number, viewRef: string, cursor: string, signal?: AbortSignal, onFragment?: (item: RecordingOwnerFragment) => void) {
    this.assertWorkbenchEnabled()
    if (!cursor || cursor.length > 8 * 1024 * 1024 || !viewRef) throw new ArkmePluginError('recording-cursor-invalid', '全天概览引用无效，请刷新后重试', false, 400)
    const session = await this.runtime.requireSession()
    const raw = await this.openRecordingRef('arkme-recording-page-v1', cursor)
    const source = raw.source as ArkmeRecordingTranscriptSource, window = raw.window as ArkmeRecordingWindow | undefined
    this.validateRecordingWindow(window)
    if (raw.dateStamp !== dateStamp || !['system', 'doubao'].includes(source) || !raw.continuation || typeof raw.continuation !== 'object'
      || !Array.isArray((raw.continuation as RecordingDayReadCursor).positions)) throw new ArkmePluginError('recording-cursor-invalid', '全天概览日期或来源不匹配', false, 409)
    const continuation = raw.continuation as RecordingDayReadCursor
    const key = await this.recordingRefKey('arkme-recording-page-v1')
    const views = continuation.positions.map(position => ({ recording_uid: position.fact.recording_uid, revision: position.revision, source: continuation.source }))
    const expected = createHmac('sha256', key).update(JSON.stringify({ viewer: session.userId, dateStamp, source, window, views })).digest('base64url')
    if (viewRef !== expected) throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
    const dayStart = window ? window.dateStamp : this.recordingDayStart(dateStamp).getTime()
    const dayEnd = new Date(dayStart); if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const preReadDayGen = this.cache?.getDayGeneration(
      this.runtime.config.environment,
      session.userId,
      recordingDayCacheKey(window ? dateStamp : this.recordingDayStart(dateStamp).getTime(), window),
    )
    const page = await this.overviewReadOwner.dayOverview({ startAt: Math.max(0, dayStart), endAt: dayEnd.getTime() },
      source === 'system' ? 'primary' : 'enhanced', session, continuation, signal, onFragment)
    const profiles = await this.recordingSpeakerProfiles([...new Set(page.items.flatMap(item => item.speaker.userId === undefined ? [] : [item.speaker.userId]))], session, signal, false, 'interactive-read')
    const [itemKey, speakerKey, originKey] = await Promise.all([
      this.recordingRefKey('arkme-recording-item-v1'),
      this.recordingRefKey('arkme-recording-speaker-v1'),
      this.recordingOriginRefKey(),
    ])
    await this.ensureRecordingSession(session, signal)
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originKey)
    return { page, profiles, session, itemKey, speakerKey, originSealer, window, preReadDayGen }
  }

  async recordingDayOverview(
    dateStamp: number,
    viewRef: string,
    cursor: string,
    signal?: AbortSignal,
    options?: { window?: ArkmeRecordingWindow; source?: ArkmeRecordingTranscriptSource; retainedSnapshot?: boolean },
  ): Promise<import('../types.js').ArkmeRecordingDayOverview> {
    if (options?.retainedSnapshot === true || cursor.startsWith('arkme-recording-retained-page-v1.') || (!cursor && options?.window !== undefined)) {
      return await this.recordingRetainedDayOverview(dateStamp, viewRef, cursor, signal, options)
    }
    const { page, profiles, session, itemKey, speakerKey, originSealer, window: resolvedWindow, preReadDayGen } = await this.readDayOverviewSnapshot(dateStamp, viewRef, cursor, signal)
    const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
    let textCount = 0
    const items = page.items.map(item => {
      const value = this.workbenchItem(dateStamp, this.ownerTranscriptItem({ ...item, text: '' }, session.userId, profiles), session.userId, itemKey, speakerKey, resolvedWindow, originSealer)
      textCount += item.textCount
      if (!value.isBackground && !value.speakerProvisional && value.recordingBelongsToViewer !== false) speakerTextCounts[value.speakerKey] = (speakerTextCounts[value.speakerKey] ?? 0) + item.textCount
      return { itemId: value.itemId, itemRef: value.itemRef,
        sessionKey: value.sessionKey,
        ...(value.sessionStartAtMillis === undefined ? {} : { sessionStartAtMillis: value.sessionStartAtMillis }),
        ...(value.originKey ? { originKey: value.originKey } : {}),
        startAtMillis: value.startAtMillis, endAtMillis: value.endAtMillis,
        speakerKey: value.speakerKey, speakerLabel: value.speakerLabel, speakerColorIndex: value.speakerColorIndex,
        ...(value.speakerAvatarRef ? { speakerAvatarRef: value.speakerAvatarRef } : {}),
        ...(value.speakerProvisional ? { speakerProvisional: true } : {}),
        isBackground: value.isBackground,
        recordingBelongsToViewer: value.recordingBelongsToViewer === true, textPreview: item.textPreview, textCount: item.textCount }
    })
    const overview: import('../types.js').ArkmeRecordingDayOverview = {
      viewRef, items, metrics: { ...projectRecordingDailyMetrics(page.storage, [], page.asrInput), textCount, speakerTextCounts },
    }
    const date = resolvedWindow ? dateStamp : this.recordingDayStart(dateStamp).getTime()
    this.cache?.writeDayOverview(
      this.runtime.config.environment,
      session.userId,
      recordingDayCacheKey(date, resolvedWindow),
      date,
      viewRef,
      overview,
      '',
      '',
      preReadDayGen === undefined ? undefined : { expectedGeneration: preReadDayGen },
    )
    return overview
  }

  private async enrichOverviewSpeakerAnchors(
    date: number,
    source: ArkmeRecordingTranscriptSource,
    window: ArkmeRecordingWindow | undefined,
    anchors: ReadonlyArray<{ index: number; sessionId: string; childId: string; asrItemIndex: number; startAt: number; endAt: number }>,
    session: ArkmeSessionCredentials,
    itemKey: Buffer,
    speakerKey: Buffer,
    signal?: AbortSignal,
  ): Promise<Map<number, { itemRef: string; speakerLabel?: string; speakerAvatarRef?: string }>> {
    const result = new Map<number, { itemRef: string; speakerLabel?: string; speakerAvatarRef?: string }>()
    const limited = anchors.slice(0, 12)
    if (limited.length === 0) return result
    const wireSource = source === 'system' ? 'primary' : 'enhanced'
    let next = 0
    const lanes = Array.from({ length: Math.min(4, limited.length) }, async () => {
      for (;;) {
        const entry = limited[next++]
        if (!entry) return
        signal?.throwIfAborted()
        try {
          const page = await this.overviewReadOwner.transcript(
            entry.sessionId, wireSource, { startAt: entry.startAt, endAt: entry.endAt }, session, { limit: 10 }, signal,
          )
          const match = page.items.find(item =>
            item.locator.child_id === entry.childId && item.locator.ordinal === entry.asrItemIndex
            && item.startAt === entry.startAt && item.endAt === entry.endAt)
          if (!match) continue
          const profiles = match.speaker.userId === undefined
            ? new Map<number, { displayName: string; avatarRef?: string }>()
            : await this.recordingSpeakerProfiles([match.speaker.userId], session, signal, false, 'background-read')
          const projected = this.workbenchItem(date, this.ownerTranscriptItem(match, session.userId, profiles), session.userId, itemKey, speakerKey, window)
          result.set(entry.index, {
            itemRef: projected.itemRef,
            speakerLabel: projected.speakerLabel,
            ...(projected.speakerAvatarRef ? { speakerAvatarRef: projected.speakerAvatarRef } : {}),
          })
        } catch (error) {
          if (signal?.aborted) throw error
          /* Best-effort anchor enrichment must never fail the day overview. */
        }
      }
    })
    await Promise.all(lanes)
    return result
  }

  private async recordingRetainedDayOverview(
    dateStamp: number,
    viewRef: string,
    cursor: string,
    signal?: AbortSignal,
    options?: { window?: ArkmeRecordingWindow; source?: ArkmeRecordingTranscriptSource },
  ): Promise<import('../types.js').ArkmeRecordingDayOverview> {
    this.assertWorkbenchEnabled()
    this.validateRecordingWindow(options?.window)
    const session = await this.runtime.requireSession()
    const env = this.runtime.config.environment
    const prefix = 'arkme-recording-retained-page-v1'
    let source = options?.source ?? 'system'
    let window = options?.window
    let expectedSnapshotId: string | undefined
    if (cursor.startsWith(`${prefix}.`)) {
      if (cursor.length > 16384 || !viewRef) throw new ArkmePluginError('recording-cursor-invalid', '全天概览引用无效，请刷新后重试', false, 400)
      const raw = await this.openRecordingRef(prefix, cursor)
      const cursorSource = raw.source as ArkmeRecordingTranscriptSource
      const cursorWindow = (raw.window as ArkmeRecordingWindow | undefined) ?? window
      this.validateRecordingWindow(cursorWindow)
      if (raw.version !== 1 || raw.viewerUserId !== session.userId || raw.environment !== env
        || (raw.dateStamp !== undefined && raw.dateStamp !== dateStamp)
        || !['system', 'doubao'].includes(cursorSource) || raw.versionId !== ''
        || typeof raw.snapshotId !== 'string' || !raw.snapshotId
        || (options?.source !== undefined && options.source !== cursorSource)) {
        throw new ArkmePluginError('recording-cursor-invalid', '全天概览日期或来源不匹配', false, 409)
      }
      source = cursorSource
      window = cursorWindow
      const checkDate = window ? dateStamp : this.recordingDayStart(dateStamp).getTime()
      const checkRange = this.retainedTranscriptRange(checkDate, window)
      if (raw.start_at !== checkRange.start_at || raw.end_at !== checkRange.end_at || raw.tz_offset !== checkRange.tz_offset) {
        throw new ArkmePluginError('recording-cursor-invalid', '全天概览日期或来源不匹配', false, 409)
      }
      expectedSnapshotId = raw.snapshotId
    }
    if (source !== 'system' && source !== 'doubao') throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
    const date = window ? dateStamp : this.recordingDayStart(dateStamp).getTime()
    const range = this.retainedTranscriptRange(date, window)
    const dayKey = recordingDayCacheKey(date, window)
    const overviewCacheGen = this.cache?.getDayGeneration(env, session.userId, dayKey)
    const wireSource = source === 'system' ? 'primary' : 'enhanced'
    const pageBinding = { version: 1, viewerUserId: session.userId, environment: env, ...range, source, versionId: '' }
    const [pageKey, itemKey, speakerKey, originKey] = await Promise.all([
      this.recordingRefKey(prefix), this.recordingRefKey('arkme-recording-item-v1'), this.recordingRefKey('arkme-recording-speaker-v1'), this.recordingOriginRefKey(),
    ])
    if (expectedSnapshotId) {
      const expectedViewRef = createHmac('sha256', pageKey).update(JSON.stringify([pageBinding, expectedSnapshotId])).digest('base64url')
      if (viewRef !== expectedViewRef) throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
    }
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originKey)

    const cachedFp = source === 'system' ? this.cache?.readOverviewFingerprint(env, session.userId, dayKey) : null
    const cachedOverviewHasSessionKeys = cachedFp?.overview.items.every(item => typeof item.sessionKey === 'string' && item.sessionKey !== '') === true
    const canCheckUnchanged = Boolean(cachedFp && cachedOverviewHasSessionKeys && (!viewRef || cachedFp.viewRef === viewRef) && cachedFp.rawSnapshotId && cachedFp.overviewHash)
    const knownSnapshotId = canCheckUnchanged ? cachedFp!.rawSnapshotId : undefined
    const knownOverviewHash = canCheckUnchanged ? cachedFp!.overviewHash : undefined
    const firstOverview = await this.transcriptVersions.overview(
      range, wireSource, session, {
        ...(expectedSnapshotId ? { snapshotId: expectedSnapshotId } : {}),
        ...(knownSnapshotId ? { knownSnapshotId } : {}),
        ...(knownOverviewHash ? { knownOverviewHash } : {}),
        lane: 'background-read',
      }, signal,
    )

    if (firstOverview !== undefined) {
      const computedViewRef = createHmac('sha256', pageKey).update(JSON.stringify([pageBinding, firstOverview.snapshot_id])).digest('base64url')
      if (viewRef && computedViewRef !== viewRef) {
        throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
      }
      await this.ensureRecordingSession(session, signal)
      if (firstOverview.unchanged === true) {
        if (cachedFp && cachedFp.viewRef === computedViewRef) return cachedFp.overview
        throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
      }

      const overviewItems: RetainedTranscriptOverviewItem[] = [...firstOverview.items]
      const directSessionOrigins: Record<string, string> = Object.assign(Object.create(null), firstOverview.session_origins)
      const seenIds = new Set(overviewItems.map(item => item.id))
      let overviewCursor = firstOverview.next_cursor
      const seenCursors = new Set<string>()
      while (overviewCursor) {
        if (seenCursors.has(overviewCursor) || seenCursors.size >= 50) {
          throw new ArkmePluginError('recording-transcript-history-invalid', '全天概览分页超出上限', true, 502)
        }
        seenCursors.add(overviewCursor)
        const nextPage = await this.transcriptVersions.overview(range, wireSource, session, {
          snapshotId: firstOverview.snapshot_id, cursor: overviewCursor, lane: 'background-read',
        }, signal)
        if (!nextPage) throw new ArkmePluginError('recording-transcript-history-invalid', '转写版本响应无效，请刷新后重试', true, 502)
        if (nextPage.session_origins) Object.assign(directSessionOrigins, nextPage.session_origins)
        for (const item of nextPage.items) {
          if (seenIds.has(item.id)) throw new ArkmePluginError('recording-transcript-history-invalid', '全天概览片段重复，请刷新重试', true, 502)
          seenIds.add(item.id)
          overviewItems.push(item)
        }
        overviewCursor = nextPage.next_cursor
      }

      const allOverviewSessionIds = new Set<string>()
      const playableSessionIds = new Set<string>()
      const speakerUserIds = new Set<number>()
      for (const item of overviewItems) {
        allOverviewSessionIds.add(item.session_id)
        const playable = item.playable && !isPartialRetainedTranscript(item)
        if (item.speaker_identity) {
          if (playable && item.speaker_edit) playableSessionIds.add(item.session_id)
          if (item.speaker_identity.user_id !== undefined && item.speaker_identity.user_id > 0) {
            speakerUserIds.add(item.speaker_identity.user_id)
          }
        }
      }
      let metadataFailed = false
      const readMetadata = async (): Promise<Map<string, import('./recording-read-owner.js').RecordingOwnerTranscriptPage>> => {
        if (playableSessionIds.size === 0) return new Map()
        try {
          return await this.overviewReadOwner.metadataByRecordings([...playableSessionIds], { startAt: range.start_at, endAt: range.end_at }, wireSource, session, signal)
        } catch (error) {
          signal?.throwIfAborted()
          if (error instanceof ArkmePluginError && [401, 403].includes(error.httpStatus)) throw error
          metadataFailed = true
          return new Map()
        }
      }
      const [metadataMap, profiles] = await Promise.all([
        readMetadata(),
        speakerUserIds.size
          ? this.recordingSpeakerProfiles([...speakerUserIds], session, signal, false, 'background-read')
          : Promise.resolve(new Map<number, { displayName: string; avatarRef?: string }>()),
      ])
      await this.ensureRecordingSession(session, signal)

      const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
      let textCount = 0
      const items: import('../types.js').ArkmeRecordingOverviewItem[] = overviewItems.map(item => {
        const rawOriginKey = directSessionOrigins[item.session_id]
        const sealedOriginKey = rawOriginKey ? originSealer.seal(rawOriginKey) : undefined
        const partial = isPartialRetainedTranscript(item)
        const playable = item.playable && !partial
        const recordingBelongsToViewer = item.memory_owner_user_id === undefined ? undefined : item.memory_owner_user_id === session.userId
        const activeRanges = partial || !item.playable ? item.active_ranges?.map(r => ({ startAtMillis: r.start_at, endAtMillis: r.end_at })) : undefined
        const activeTiming = activeRanges ? { activeRanges, activeRangesComplete: item.active_ranges_complete === true } : {}
        const sessionMeta = metadataMap.get(item.session_id)
        const meta = playable && item.speaker_edit ? sessionMeta : undefined
        textCount += item.text_count
        if (item.speaker_identity) {
          const hasEditableRef = playable && meta !== undefined && item.speaker_edit !== undefined
          const fragment: RecordingOwnerFragment = {
            recordingId: item.session_id,
            revision: meta?.revision ?? '',
            locator: { child_id: item.child_id, source: wireSource, ordinal: item.asr_item_index },
            index: item.asr_item_index,
            startAt: item.start_at,
            endAt: item.end_at,
            text: '',
            event: '',
            isBackground: item.is_background === true,
            ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
            textStart: 0,
            textEnd: item.text_total_length,
            textTotal: item.text_total_length,
            speaker: {
              reference: item.speaker_identity.reference ?? '',
              kind: item.speaker_identity.kind,
              label: item.speaker_identity.label,
              ...(item.speaker_identity.user_id !== undefined && item.speaker_identity.user_id > 0 ? { userId: item.speaker_identity.user_id } : {}),
              ...(item.speaker_identity.provisional === true ? { provisional: true } : {}),
            },
            ...(playable && item.speaker_edit ? {
              speakerEdit: {
                start: item.speaker_edit.s,
                end: item.speaker_edit.e,
                revision: item.speaker_edit.revision,
                formalSpeakerId: item.speaker_edit.formal_speaker_uid ?? '',
                sourceNumber: item.speaker_edit.source_number,
                assignmentNumber: item.speaker_edit.assignment_number,
                partitionId: item.speaker_edit.partition_id ?? '',
              },
            } : {}),
          }
          const ownerItem = this.ownerTranscriptItem(fragment, session.userId, profiles)
          const value = hasEditableRef
            ? this.workbenchItem(date, ownerItem, session.userId, itemKey, speakerKey, window)
            : undefined
          const resolvedSpeakerKey = value
            ? value.speakerKey
            : createHmac('sha256', itemKey).update(`speaker:${ownerItem.speakerDisplayIdentity}`).digest('base64url')
          if (!ownerItem.isBackground && !ownerItem.speakerProvisional && recordingBelongsToViewer !== false) {
            speakerTextCounts[resolvedSpeakerKey] = (speakerTextCounts[resolvedSpeakerKey] ?? 0) + item.text_count
          }
          return {
            itemId: playable ? ownerItem.itemId : createHmac('sha256', itemKey).update(JSON.stringify([session.userId, item.id])).digest('base64url'),
            itemRef: value ? value.itemRef : '',
            sessionKey: value ? value.sessionKey : this.recordingSessionKey(session.userId, item.session_id, itemKey),
            ...(sessionMeta !== undefined ? { sessionStartAtMillis: sessionMeta.startAt } : {}),
            ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
            startAtMillis: ownerItem.startAtMillis,
            endAtMillis: ownerItem.endAtMillis,
            speakerKey: resolvedSpeakerKey,
            speakerLabel: ownerItem.speakerLabel,
            speakerColorIndex: ownerItem.speakerColorIndex,
            ...(ownerItem.speakerAvatarRef === undefined ? {} : { speakerAvatarRef: ownerItem.speakerAvatarRef }),
            ...(ownerItem.speakerProvisional ? { speakerProvisional: true } : {}),
            ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
            playable,
            ...activeTiming,
            isBackground: ownerItem.isBackground,
            textCount: item.text_count,
            textPreview: item.text_preview,
          }
        }
        const speakerLabel = item.speaker.name || `说话人 ${item.speaker.number}`
        const isBackground = item.is_background === true
        const fallbackSpeakerKey = createHmac('sha256', speakerKey).update(JSON.stringify([session.userId, item.session_id, item.speaker.number])).digest('base64url')
        if (!isBackground && recordingBelongsToViewer !== false) {
          speakerTextCounts[fallbackSpeakerKey] = (speakerTextCounts[fallbackSpeakerKey] ?? 0) + item.text_count
        }
        return {
          itemId: createHmac('sha256', itemKey).update(JSON.stringify([session.userId, item.id])).digest('base64url'),
          ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
          itemRef: '',
          sessionKey: this.recordingSessionKey(session.userId, item.session_id, itemKey),
          ...(sessionMeta !== undefined ? { sessionStartAtMillis: sessionMeta.startAt } : {}),
          startAtMillis: item.start_at,
          endAtMillis: item.end_at,
          speakerKey: fallbackSpeakerKey,
          speakerLabel,
          speakerColorIndex: Math.abs(item.speaker.number),
          ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
          playable,
          ...activeTiming,
          isBackground,
          textCount: item.text_count,
          textPreview: item.text_preview,
        }
      })

      // Whole-day storage/input (including zero-transcript, silent, processing, and non-editable recordings)
      // is authoritatively owned by recordings.day(part='metrics'). Keep unknown_count >= 1 here so subset
      // metadata from overview sessions never falsely claims archiveState/asrInputState === 'ready'.
      const missingOverviewMetadataCount = Math.max(0, allOverviewSessionIds.size - metadataMap.size)
      const unknownCount = Math.max(1, missingOverviewMetadataCount)
      let metrics: (import('../types.js').ArkmeRecordingDailyMetrics & { speakerTextCounts: Readonly<Record<string, number>> }) | undefined
      if (metadataMap.size > 0) {
        const storage: RecordingStorageMetrics = { bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: unknownCount }
        const asrInput: RecordingAsrInputMetrics = { duration_ms: 0, confirmed_count: 0, pending_count: 0, unknown_count: unknownCount, estimated_count: 0 }
        for (const page of metadataMap.values()) {
          addRecordingStorageMetrics(storage, page.storage)
          addRecordingAsrInputMetrics(asrInput, page.asrInput)
        }
        metrics = { ...projectRecordingDailyMetrics(storage, [], asrInput), textCount, speakerTextCounts }
      } else if (items.length > 0) {
        metrics = { ...projectRecordingDailyMetrics({ bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: unknownCount }, []), textCount, speakerTextCounts }
      }
      const overview: import('../types.js').ArkmeRecordingDayOverview = {
        viewRef: computedViewRef, items, ...(metrics === undefined ? {} : { metrics }),
      }
      // If metadata enrichment failed or was incomplete, cache the overview for instant offline/restart display
      // without storing unchanged fingerprints so the next online SWR check retries metadata and restores itemRefs.
      const metadataIncomplete = metadataFailed || metadataMap.size < playableSessionIds.size
      if (source === 'system') {
        this.cache?.writeDayOverview(
          env, session.userId, dayKey, date, computedViewRef, overview,
          metadataIncomplete ? '' : firstOverview.snapshot_id,
          metadataIncomplete ? '' : (firstOverview.overview_hash ?? ''),
          {
            ...(metadataIncomplete ? { degraded: true } : {}),
            ...(overviewCacheGen !== undefined ? { expectedGeneration: overviewCacheGen } : {}),
          },
        )
      }
      return overview
    }

    // Legacy backend fallback (no /transcripts/current/overview): scan current/query
    // inside Host with limit=200 WITHOUT per-page enrichment, caching full items for instant seek.
    const playbackKey = await this.recordingRefKey('arkme-recording-retained-playback-v1')
    const allItems: RetainedTranscriptItem[] = []
    let fallbackOrigins: RawAudioRecordingOrigin[] | undefined
    const fallbackSessionOrigins: Record<string, string> = Object.create(null) as Record<string, string>
    const fallbackSessionFileNames: Record<string, string> = Object.create(null) as Record<string, string>
    let nextCursor = ''
    let snapshotId = ''
    const seenCursors = new Set<string>()
    do {
      signal?.throwIfAborted()
      const page = await this.transcriptVersions.query(range, wireSource, session, {
        limit: 200,
        ...(nextCursor ? { cursor: nextCursor, snapshotId } : {}),
      }, signal)
      if (!page) {
        // Backend does not even have /transcripts/current/query; fall back to owner snapshot if cursor was supplied.
        if (cursor) {
          const fallback = await this.readDayOverviewSnapshot(dateStamp, viewRef, cursor, signal)
          const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
          let textCount = 0
          const items = fallback.page.items.map(item => {
            const value = this.workbenchItem(dateStamp, this.ownerTranscriptItem({ ...item, text: '' }, session.userId, fallback.profiles), session.userId, fallback.itemKey, fallback.speakerKey, fallback.window, fallback.originSealer)
            textCount += item.textCount
            if (!value.isBackground && value.recordingBelongsToViewer !== false) speakerTextCounts[value.speakerKey] = (speakerTextCounts[value.speakerKey] ?? 0) + item.textCount
            return { itemId: value.itemId, itemRef: value.itemRef,
              sessionKey: value.sessionKey,
              ...(value.sessionStartAtMillis === undefined ? {} : { sessionStartAtMillis: value.sessionStartAtMillis }),
              ...(value.originKey ? { originKey: value.originKey } : {}),
              startAtMillis: value.startAtMillis, endAtMillis: value.endAtMillis,
              speakerKey: value.speakerKey, speakerLabel: value.speakerLabel, speakerColorIndex: value.speakerColorIndex,
              ...(value.speakerAvatarRef ? { speakerAvatarRef: value.speakerAvatarRef } : {}), isBackground: value.isBackground,
              recordingBelongsToViewer: value.recordingBelongsToViewer === true, textPreview: item.textPreview, textCount: item.textCount }
          })
          return { viewRef, items, metrics: { ...projectRecordingDailyMetrics(fallback.page.storage, [], fallback.page.asrInput), textCount, speakerTextCounts } }
        }
        throw new ArkmePluginError('recording-overview-unavailable', '无法读取全天概览，请刷新重试', true, 502)
      }
      if (!snapshotId) snapshotId = page.snapshot_id
      if (page.origins && page.origins.length > 0 && !fallbackOrigins) fallbackOrigins = page.origins
      if (page.session_origins) Object.assign(fallbackSessionOrigins, page.session_origins)
      if (page.session_file_names) Object.assign(fallbackSessionFileNames, page.session_file_names)
      allItems.push(...page.items)
      nextCursor = page.next_cursor
      if (nextCursor && seenCursors.has(nextCursor)) throw new ArkmePluginError('recording-cursor-invalid', '录音分页未前进', true, 502)
      seenCursors.add(nextCursor)
    } while (nextCursor)

    const computedViewRef = createHmac('sha256', pageKey).update(JSON.stringify([pageBinding, snapshotId])).digest('base64url')
    if (viewRef && computedViewRef !== viewRef) {
      throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
    }
    await this.ensureRecordingSession(session, signal)

    const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
    let textCount = 0
    const speakerAnchors: Array<{ index: number; sessionId: string; childId: string; asrItemIndex: number; startAt: number; endAt: number }> = []
    const seenSpeakerAnchors = new Set<string>()
    const cachedWorkbenchItems: ArkmeRecordingWorkbenchItem[] = []
    const items: import('../types.js').ArkmeRecordingOverviewItem[] = allItems.map((item, index) => {
      const partial = isPartialRetainedTranscript(item)
      const playable = item.playable && !partial
      const isBackground = item.is_background === true
      const recordingBelongsToViewer = item.memory_owner_user_id === undefined ? undefined : item.memory_owner_user_id === session.userId
      const activeRanges = partial || !item.playable ? item.active_ranges?.map(r => ({ startAtMillis: r.start_at, endAtMillis: r.end_at })) : undefined
      const activeTiming = activeRanges ? { activeRanges, activeRangesComplete: item.active_ranges_complete === true } : {}
      const fallbackSpeaker = this.projectRetainedFallbackSpeaker(item, session.userId, itemKey, speakerKey)
      const speakerLabel = fallbackSpeaker.speakerLabel
      const speakerKeyValue = fallbackSpeaker.speakerKey
      const itemId = playable
        ? createHash('sha256').update(`${String(session.userId)}:${item.session_id}:${item.child_id}:${wireSource}:${String(item.asr_item_index)}`).digest('base64url')
        : createHmac('sha256', itemKey).update(JSON.stringify([session.userId, item.id])).digest('base64url')
      const count = recordingTextCount(item.text)
      const preview = Array.from(item.text).slice(0, 80).join('')
      textCount += count
      if (!isBackground && !fallbackSpeaker.speakerProvisional && recordingBelongsToViewer !== false) {
        speakerTextCounts[speakerKeyValue] = (speakerTextCounts[speakerKeyValue] ?? 0) + count
      }
      if (playable && !isBackground && !fallbackSpeaker.speakerProvisional && recordingBelongsToViewer !== false && !seenSpeakerAnchors.has(speakerKeyValue)) {
        seenSpeakerAnchors.add(speakerKeyValue)
        speakerAnchors.push({ index, sessionId: item.session_id, childId: item.child_id, asrItemIndex: item.asr_item_index, startAt: item.start_at, endAt: item.end_at })
      }
      const textLength = Array.from(item.text).length
      const retainedPlaybackRef = playable ? this.sealRecordingRefWithKey('arkme-recording-retained-playback-v1', {
        version: 1, viewerUserId: session.userId, environment: env, sessionId: item.session_id,
        startAt: item.start_at, endAt: item.end_at, textDigest: createHash('sha256').update(item.text).digest('hex'),
        locator: { child_id: item.child_id, source: wireSource, ordinal: item.asr_item_index },
      }, playbackKey) : undefined
      const rawOriginKey = fallbackSessionOrigins[item.session_id]
      const sealedOriginKey = rawOriginKey ? originSealer.seal(rawOriginKey) : undefined
      const originFileName = fallbackSessionFileNames[item.session_id]
      const sessionKeyValue = this.recordingSessionKey(session.userId, item.session_id, itemKey)
      cachedWorkbenchItems.push({
        ...(retainedPlaybackRef ? { retainedPlaybackRef } : {}),
        ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
        ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
        ...(originFileName ? { originFileName } : {}),
        itemId, itemRef: '', transcriptSource: source, sessionKey: sessionKeyValue, playable, ...activeTiming,
        startAtMillis: item.start_at, endAtMillis: item.end_at,
        speakerNumber: item.speaker.number, speakerColorIndex: fallbackSpeaker.speakerColorIndex,
        speakerKey: speakerKeyValue, speakerLabel,
        ...(fallbackSpeaker.speakerProvisional ? { speakerProvisional: true } : {}),
        canBindSpeaker: false,
        isSelf: fallbackSpeaker.isSelf, isBackground, text: item.text,
        textStartOffset: 0, textEndOffset: textLength, textTotalLength: textLength,
      })
      return {
        itemId, itemRef: '',
        sessionKey: sessionKeyValue,
        ...(retainedPlaybackRef ? { retainedPlaybackRef } : {}),
        ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
        startAtMillis: item.start_at, endAtMillis: item.end_at,
        speakerKey: speakerKeyValue, speakerLabel, speakerColorIndex: fallbackSpeaker.speakerColorIndex,
        ...(fallbackSpeaker.speakerProvisional ? { speakerProvisional: true } : {}),
        ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
        isBackground, playable, ...activeTiming,
        textCount: count, textPreview: preview,
      }
    })
    const enrichedAnchors = await this.enrichOverviewSpeakerAnchors(date, source, window, speakerAnchors, session, itemKey, speakerKey, signal)
    for (const [idx, enriched] of enrichedAnchors) {
      const target = items[idx]
      if (target) target.itemRef = enriched.itemRef
    }
    const overview: import('../types.js').ArkmeRecordingDayOverview = {
      viewRef: computedViewRef, items,
      metrics: { ...projectRecordingDailyMetrics({ bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 1 }, []), textCount, speakerTextCounts },
    }
    if (source === 'system') {
      this.cache?.writeDayOverview(
        env, session.userId, dayKey, date, computedViewRef, overview, snapshotId, '',
        overviewCacheGen !== undefined ? { expectedGeneration: overviewCacheGen } : undefined,
      )
    }
    if (source === 'system' && cachedWorkbenchItems.length > 0) {
      const projectedFallbackOrigins = originSealer.projectCatalog(fallbackOrigins)
      this.cache?.writeDayItemsWindow(env, session.userId, dayKey, date, computedViewRef, cachedWorkbenchItems, {
        complete: true,
        retainedSnapshot: true,
        ...(projectedFallbackOrigins ? { origins: projectedFallbackOrigins } : {}),
        ...(overviewCacheGen !== undefined ? { expectedGeneration: overviewCacheGen } : {}),
      })
    }
    return overview
  }

  /** Jump directly to a target timestamp in a day without scanning earlier pages. */
  async recordingTranscriptSeek(input: {
    dateStamp: number
    targetAtMillis?: number
    source?: ArkmeRecordingTranscriptSource
    window?: ArkmeRecordingWindow
    cursor?: string
    direction?: 'around' | 'before' | 'after'
    beforeCount?: number
    limit?: number
    bypassCache?: boolean
  }, signal?: AbortSignal): Promise<ArkmeRecordingTranscriptSeekPage> {
    this.assertWorkbenchEnabled()
    this.validateRecordingWindow(input.window)
    const source = input.source ?? 'system'
    if (source !== 'system' && source !== 'doubao') throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
    const limit = Math.max(1, Math.min(120, Math.trunc(input.limit ?? 80)))
    const beforeCount = Math.max(0, Math.min(60, Math.trunc(input.beforeCount ?? 20)))
    const direction = input.direction ?? 'around'
    const window = input.window
    const { startAt: dayStart, endAt: dayEnd } = this.recordingDayReadRange(input.dateStamp, window)
    const date = window ? input.dateStamp : this.recordingDayStart(input.dateStamp).getTime()
    const session = await this.runtime.requireSession()
    const env = this.runtime.config.environment
    const dayKey = recordingDayCacheKey(date, window)
    const wireSource = source === 'system' ? 'primary' : 'enhanced'
    const localPrefix = 'arkme-recording-local-seek-v1'
    const timePrefix = 'arkme-recording-time-seek-v1'
    const retainedPrefix = 'arkme-recording-retained-page-v1'
    const [localKey, timeKey] = await Promise.all([this.recordingRefKey(localPrefix), this.recordingRefKey(timePrefix)])

    const sealLocal = (viewRef: string, offset: number, reverse: boolean, range?: [number, number]) => this.sealRecordingRefWithKey(localPrefix, {
      version: 1, viewerUserId: session.userId, environment: env, dayKey, viewRef, offset, reverse, ...(range ? { range } : {}),
    }, localKey)
    const sealTime = (fromMs: number, toMs: number, dir: 'before' | 'after') => this.sealRecordingRefWithKey(timePrefix, {
      version: 1, viewerUserId: session.userId, environment: env, date, ...(window ? { window } : {}), fromMs, toMs, dir,
    }, timeKey)
    const localContinuationCursors = (hit: NonNullable<ReturnType<RecordingCacheStore['seekDayItems']>>) => {
      const firstStart = hit.items[0]?.startAtMillis ?? hit.range?.[0] ?? dayStart
      const lastStart = hit.items.at(-1)?.startAtMillis ?? hit.range?.[1] ?? dayEnd
      // Drain remaining item-indexed entries inside the contiguous cached range first;
      // only switch to a time-window cursor at the range boundary, anchored by startAtMillis
      // (never endAtMillis) so overlapping utterances ending earlier are never skipped.
      const prevCursor = hit.startOffset > 0
        ? sealLocal(hit.viewRef, hit.startOffset, true, hit.complete ? undefined : hit.range)
        : (!hit.complete && firstStart > dayStart ? sealTime(dayStart, Math.min(dayEnd, firstStart + 1), 'before') : '')
      const nextCursor = hit.endOffset < hit.totalItems
        ? sealLocal(hit.viewRef, hit.endOffset, false, hit.complete ? undefined : hit.range)
        : (!hit.complete && lastStart < dayEnd ? sealTime(Math.max(dayStart, lastStart - 1), dayEnd, 'after') : '')
      return {
        prevCursor,
        nextCursor,
        hasMoreBefore: prevCursor !== '',
        hasMoreAfter: nextCursor !== '',
      }
    }

    // 1. Local SQLite continuation cursor
    if (input.cursor?.startsWith(`${localPrefix}.`)) {
      const raw = await this.openRecordingRef(localPrefix, input.cursor)
      const rawRange = Array.isArray(raw.range) && raw.range.length === 2
        && Number.isSafeInteger(raw.range[0]) && Number.isSafeInteger(raw.range[1]) && Number(raw.range[1]) >= Number(raw.range[0])
        ? [Number(raw.range[0]), Number(raw.range[1])] as [number, number]
        : undefined
      if (raw.environment !== env || raw.dayKey !== dayKey || typeof raw.viewRef !== 'string'
        || !Number.isSafeInteger(raw.offset) || typeof raw.reverse !== 'boolean'
        || (raw.range !== undefined && rawRange === undefined)) {
        throw new ArkmePluginError('recording-cursor-invalid', '转写定位分页引用无效', false, 409)
      }
      const hit = this.cache?.pageDayItems(env, session.userId, dayKey, raw.viewRef, Number(raw.offset), limit, Boolean(raw.reverse), rawRange)
      await this.ensureRecordingSession(session, signal)
      if (!hit) throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请重新定位', true, 409)
      return {
        dateStamp: date, transcriptSource: source, viewRef: hit.viewRef,
        ...(hit.retainedSnapshot ? { retainedSnapshot: true } : {}),
        ...(window ? { window } : {}),
        items: hit.items,
        ...localContinuationCursors(hit),
        totalItems: hit.totalItems, fromCache: true,
      }
    }

    // 2. Local SQLite instant hit for initial seek (skipped when caller explicitly requests an authoritative identity refresh)
    if (!input.bypassCache && !input.cursor && direction === 'around' && input.targetAtMillis !== undefined && source === 'system') {
      const clampedTarget = Math.max(dayStart, Math.min(dayEnd - 1, Math.trunc(input.targetAtMillis)))
      const hit = this.cache?.seekDayItems(env, session.userId, dayKey, clampedTarget, beforeCount, limit)
      if (hit && hit.items.length > 0) {
        await this.ensureRecordingSession(session, signal)
        return {
          dateStamp: date, transcriptSource: source, viewRef: hit.viewRef,
          ...(hit.retainedSnapshot ? { retainedSnapshot: true } : {}),
          ...(window ? { window } : {}),
          items: hit.items,
          ...(hit.focusItemId ? { focusItemId: hit.focusItemId } : {}),
          ...localContinuationCursors(hit),
          totalItems: hit.totalItems, fromCache: true,
        }
      }
    }

    // 3. Direct backend around_at / bidirectional cursor via /transcripts/current/query
    const seekCacheGen = this.cache?.getDayGeneration(env, session.userId, dayKey)
    const seekPartSeq = source === 'system'
      ? this.cache?.beginDayPartRead(env, session.userId, dayKey)
      : undefined
    const skipAroundAt = !input.cursor && input.targetAtMillis !== undefined
      && this.aroundAtUnsupported.env === env && Date.now() < this.aroundAtUnsupported.until
    if (!input.cursor?.startsWith(`${timePrefix}.`) && !skipAroundAt) {
      const range = this.retainedTranscriptRange(date, window)
      const binding = { version: 1, viewerUserId: session.userId, environment: env, ...range }
      const pageBinding = { ...binding, source, versionId: '' }
      const decodedCursor = input.cursor?.startsWith(`${retainedPrefix}.`)
        ? await this.openRetainedRef(retainedPrefix, input.cursor, pageBinding)
        : undefined
      const clampedTarget = input.targetAtMillis !== undefined
        ? Math.max(dayStart, Math.min(dayEnd - 1, Math.trunc(input.targetAtMillis)))
        : undefined
      try {
        const result = await this.transcriptVersions.query(range, wireSource, session, {
          limit,
          ...(decodedCursor ? { cursor: String(decodedCursor.cursor), snapshotId: String(decodedCursor.snapshotId) }
            : clampedTarget !== undefined ? { aroundAt: clampedTarget, beforeCount } : {}),
        }, signal)
        if (result !== undefined) {
          const canonical = await this.retainedTranscriptEnrichment(result.items, range, wireSource, session, signal)
          const [pageKey, itemKey, speakerKey, playbackKey, originRefKey] = await Promise.all([
            this.recordingRefKey(retainedPrefix), this.recordingRefKey('arkme-recording-item-v1'),
            this.recordingRefKey('arkme-recording-speaker-v1'), this.recordingRefKey('arkme-recording-retained-playback-v1'),
            this.recordingOriginRefKey(),
          ])
          await this.ensureRecordingSession(session, signal)
          const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
          const editable = new Map(canonical?.items.map(item => [retainedTranscriptLocatorKey(item), item]))
          const sessionStartById = new Map<string, number>()
          for (const entry of canonical?.items ?? []) {
            if (entry.sessionStartAtMillis !== undefined && !sessionStartById.has(entry.sessionId)) {
              sessionStartById.set(entry.sessionId, entry.sessionStartAtMillis)
            }
          }
          let focusItemId: string | undefined
          const items: ArkmeRecordingWorkbenchItem[] = result.items.map(item => {
            const partial = isPartialRetainedTranscript(item)
            const playable = item.playable && !partial
            const rawOriginKey = result.session_origins?.[item.session_id]
            const sealedOriginKey = rawOriginKey ? originSealer.seal(rawOriginKey) : undefined
            const originFileName = result.session_file_names?.[item.session_id]
            const original = editable.get(retainedTranscriptLocatorKey({
              sessionId: item.session_id, childId: item.child_id, asrItemIndex: item.asr_item_index, startAtMillis: item.start_at, endAtMillis: item.end_at,
            }))
            let projected: ArkmeRecordingWorkbenchItem
            if (playable && original?.text === item.text) {
              projected = {
                ...this.workbenchItem(date, original, session.userId, itemKey, speakerKey, window, originSealer),
                ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
                ...(originFileName ? { originFileName } : {}),
                playable: true,
              }
            } else {
              const fallbackSpeaker = this.projectRetainedFallbackSpeaker(item, binding.viewerUserId, itemKey, speakerKey)
              const isBackground = item.is_background === true
              const recordingBelongsToViewer = item.memory_owner_user_id === undefined ? undefined : item.memory_owner_user_id === session.userId
              const activeRanges = partial || !item.playable ? item.active_ranges?.map(r => ({ startAtMillis: r.start_at, endAtMillis: r.end_at })) : undefined
              const activeTiming = activeRanges ? { activeRanges, activeRangesComplete: item.active_ranges_complete === true } : {}
              const textLength = Array.from(item.text).length
              const retainedPlaybackRef = playable ? this.sealRecordingRefWithKey('arkme-recording-retained-playback-v1', {
                version: 1, viewerUserId: session.userId, environment: env, sessionId: item.session_id,
                startAt: item.start_at, endAt: item.end_at, textDigest: createHash('sha256').update(item.text).digest('hex'),
                locator: { child_id: item.child_id, source: wireSource, ordinal: item.asr_item_index },
              }, playbackKey) : undefined
              projected = {
                ...(retainedPlaybackRef ? { retainedPlaybackRef } : {}),
                ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
                ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
                ...(originFileName ? { originFileName } : {}),
                itemId: playable
                  ? createHash('sha256').update(`${String(binding.viewerUserId)}:${item.session_id}:${item.child_id}:${wireSource}:${String(item.asr_item_index)}`).digest('base64url')
                  : createHmac('sha256', itemKey).update(JSON.stringify([binding.viewerUserId, item.id])).digest('base64url'),
                itemRef: '', transcriptSource: source, sessionKey: this.recordingSessionKey(binding.viewerUserId, item.session_id, itemKey),
                ...(sessionStartById.has(item.session_id) ? { sessionStartAtMillis: sessionStartById.get(item.session_id)! } : {}),
                playable, ...activeTiming,
                startAtMillis: item.start_at, endAtMillis: item.end_at,
                speakerNumber: item.speaker.number, speakerColorIndex: fallbackSpeaker.speakerColorIndex,
                speakerKey: fallbackSpeaker.speakerKey,
                speakerLabel: fallbackSpeaker.speakerLabel,
                ...(fallbackSpeaker.speakerProvisional ? { speakerProvisional: true } : {}),
                canBindSpeaker: false, isSelf: fallbackSpeaker.isSelf, isBackground, text: item.text,
                textStartOffset: 0, textEndOffset: textLength, textTotalLength: textLength,
              }
            }
            if (result.focus_id && item.id === result.focus_id) focusItemId = projected.itemId
            return projected
          })
          if (!focusItemId && clampedTarget !== undefined && items.length > 0) {
            focusItemId = (items.find(it => it.endAtMillis > clampedTarget) ?? items.at(-1))?.itemId
          }
          const viewRef = createHmac('sha256', pageKey).update(JSON.stringify([pageBinding, result.snapshot_id])).digest('base64url')
          const prevCursor = result.prev_cursor ? this.sealRecordingRefWithKey(retainedPrefix, {
            ...pageBinding, snapshotId: result.snapshot_id, cursor: result.prev_cursor,
          }, pageKey) : ''
          const nextCursor = result.next_cursor ? this.sealRecordingRefWithKey(retainedPrefix, {
            ...pageBinding, snapshotId: result.snapshot_id, cursor: result.next_cursor,
          }, pageKey) : ''
          if (source === 'system' && items.length > 0) {
            const rangeStart = prevCursor === '' ? dayStart : items[0]!.startAtMillis
            const rangeEnd = nextCursor === '' ? dayEnd : Math.max(items[0]!.startAtMillis, items.at(-1)!.startAtMillis)
            const projectedOrigins = originSealer.projectCatalog(result.origins)
            this.cache?.writeDayItemsWindow(env, session.userId, dayKey, date, viewRef, items, {
              range: [rangeStart, rangeEnd],
              complete: prevCursor === '' && nextCursor === '',
              retainedSnapshot: true,
              ...(projectedOrigins ? { origins: projectedOrigins } : {}),
              ...(seekCacheGen !== undefined ? { expectedGeneration: seekCacheGen } : {}),
              ...(seekPartSeq !== undefined ? { requestSeq: seekPartSeq } : {}),
            })
          }
          return {
            dateStamp: date, transcriptSource: source, viewRef, retainedSnapshot: true,
            ...(window ? { window } : {}),
            items, ...(focusItemId ? { focusItemId } : {}),
            prevCursor, nextCursor,
            hasMoreBefore: prevCursor !== '', hasMoreAfter: nextCursor !== '',
            ...(result.total_items !== undefined ? { totalItems: result.total_items } : {}),
          }
        }
      } catch (error) {
        if (signal?.aborted) throw error
        // Older backends using strict JSON DisallowUnknownFields reject unknown around_at with
        // business code 1001 (arkme-code-1001, httpStatus 502) or HTTP 400/404/405/501.
        // Fall through cleanly to the time-slice owner window reader and briefly suppress
        // redundant around_at probes until backend rollout completes.
        const fallbackable = !decodedCursor && error instanceof ArkmePluginError && (
          error.code === 'arkme-code-1001'
          || error.httpStatus === 400
          || error.upstreamStatus === 400
          || error.upstreamStatus === 404
          || error.upstreamStatus === 405
          || error.upstreamStatus === 501
        )
        if (!fallbackable) throw error
        if (clampedTarget !== undefined) this.aroundAtUnsupported = { env, until: Date.now() + 5 * 60_000 }
      }
    }

    // 4. Universal time-window fallback (works against any backend version without scanning from morning)
    let sliceStart: number, sliceEnd: number
    let targetForFocus: number | undefined
    let cursorDir: 'before' | 'after' | undefined
    let cursorFromMs = dayStart
    let cursorToMs = dayEnd
    if (input.cursor?.startsWith(`${timePrefix}.`)) {
      const raw = await this.openRecordingRef(timePrefix, input.cursor)
      if (raw.environment !== env || raw.date !== date || !Number.isSafeInteger(raw.fromMs) || !Number.isSafeInteger(raw.toMs)) {
        throw new ArkmePluginError('recording-cursor-invalid', '转写定位分页引用无效', false, 409)
      }
      cursorFromMs = Math.max(dayStart, Number(raw.fromMs))
      cursorToMs = Math.min(dayEnd, Number(raw.toMs))
      cursorDir = raw.dir === 'before' ? 'before' : 'after'
      const span = 15 * 60_000
      if (cursorDir === 'before') {
        sliceEnd = cursorToMs
        sliceStart = Math.max(cursorFromMs, cursorToMs - span)
      } else {
        sliceStart = cursorFromMs
        sliceEnd = Math.min(cursorToMs, cursorFromMs + span)
      }
    } else {
      targetForFocus = Math.max(dayStart, Math.min(dayEnd - 1, Math.trunc(input.targetAtMillis ?? dayStart)))
      sliceStart = Math.max(dayStart, targetForFocus - 5 * 60_000)
      sliceEnd = Math.min(dayEnd, targetForFocus + 10 * 60_000)
    }

    let items: ArkmeRecordingWorkbenchItem[] = []
    let consumedStart = sliceStart
    let consumedEnd = sliceEnd
    let succeeded = false
    let lastError: unknown
    const maxAttempts = 3
    let attempts = 0
    while (attempts < maxAttempts && sliceEnd > sliceStart) {
      attempts++
      const queryStart = sliceStart
      const queryEnd = sliceEnd
      try {
        const page = await this.readOwner.completeDay({ startAt: Math.max(0, queryStart), endAt: queryEnd }, wireSource, session, signal, 3)
        const section = await this.ownerTranscriptSection(page, source, session, signal)
        const [itemKey, speakerKey, originRefKey] = await Promise.all([
          this.recordingRefKey('arkme-recording-item-v1'), this.recordingRefKey('arkme-recording-speaker-v1'),
          this.recordingOriginRefKey(),
        ])
        await this.ensureRecordingSession(session, signal)
        const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
        items = section.items.map(row => this.workbenchItem(date, row, session.userId, itemKey, speakerKey, window, originSealer))
        succeeded = true
        consumedStart = queryStart
        consumedEnd = queryEnd
        if (items.length > 0 || (queryStart <= cursorFromMs && queryEnd >= cursorToMs) || attempts >= maxAttempts) break
        // Expand quietly across silence gaps up to 1 hour ONLY when another query attempt will run.
        const step = Math.min(3_600_000, (queryEnd - queryStart) * 3)
        if (cursorDir === 'before') sliceStart = Math.max(cursorFromMs, queryStart - step)
        else if (cursorDir === 'after') sliceEnd = Math.min(cursorToMs, queryEnd + step)
        else {
          sliceStart = Math.max(dayStart, queryStart - step)
          sliceEnd = Math.min(dayEnd, queryEnd + step)
        }
      } catch (error) {
        lastError = error
        if (error instanceof ArkmePluginError && error.code === 'recording-location-range-too-dense'
          && attempts < maxAttempts && queryEnd - queryStart > 60_000) {
          const nextSpan = Math.max(60_000, Math.floor((queryEnd - queryStart) / 2))
          if (cursorDir === 'before') {
            sliceEnd = queryEnd
            sliceStart = Math.max(cursorFromMs, queryEnd - nextSpan)
          } else if (cursorDir === 'after') {
            sliceStart = queryStart
            sliceEnd = Math.min(cursorToMs, queryStart + nextSpan)
          } else {
            const mid = targetForFocus ?? Math.floor((queryStart + queryEnd) / 2)
            const half = Math.max(30_000, Math.floor(nextSpan / 2))
            sliceStart = Math.max(dayStart, mid - half)
            sliceEnd = Math.min(dayEnd, mid + half)
          }
          continue
        }
        throw error
      }
    }
    if (!succeeded) {
      throw lastError ?? new ArkmePluginError('recording-seek-failed', '转写片段读取失败，请重试', true, 502)
    }
    const focusItemId = targetForFocus !== undefined && items.length > 0
      ? (items.find(it => it.endAtMillis > targetForFocus!) ?? items.at(-1))?.itemId
      : undefined
    const hasMoreBefore = consumedStart > dayStart
    const hasMoreAfter = consumedEnd < dayEnd
    // Do not overwrite the day's retained snapshot viewRef with a partial time-slice viewRef.
    return {
      dateStamp: date, transcriptSource: source, viewRef: '',
      ...(window ? { window } : {}),
      items, ...(focusItemId ? { focusItemId } : {}),
      prevCursor: hasMoreBefore ? sealTime(dayStart, consumedStart, 'before') : '',
      nextCursor: hasMoreAfter ? sealTime(consumedEnd, dayEnd, 'after') : '',
      hasMoreBefore, hasMoreAfter,
    }
  }

  /** Full bodies are fetched only after the user opens sound review. */
  async recordingDayReview(dateStamp: number, viewRef: string, cursor: string, signal?: AbortSignal): Promise<{ viewRef: string; items: ArkmeRecordingWorkbenchItem[] }> {
    const bodies = new Map<string, string[]>()
    const { page, profiles, session, itemKey, speakerKey, originSealer, window } = await this.readDayOverviewSnapshot(dateStamp, viewRef, cursor, signal, item => {
      const key = `${item.recordingId}:${item.index}`, parts = bodies.get(key) ?? []
      parts.push(item.text); bodies.set(key, parts)
    })
    return { viewRef, items: page.items.map(item => this.workbenchItem(dateStamp,
      this.ownerTranscriptItem({ ...item, text: (bodies.get(`${item.recordingId}:${item.index}`) ?? []).join('') }, session.userId, profiles),
      session.userId, itemKey, speakerKey, window, originSealer)) }
  }

  private async readDayPage(dateStamp: number, session: ArkmeSessionCredentials, options: ArkmeRecordingTranscriptPageOptions) {
    this.validateRecordingWindow(options.window)
    let window = options.window
    const source = options.source ?? 'system'
    if (source !== 'system' && source !== 'doubao') throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
    const originRefKey = await this.recordingOriginRefKey()
    const rawOriginKeys = openRecordingOriginKeys(options.originKeys, this.recordingOriginBinding(session.userId), originRefKey)
    const originFilter = rawOriginKeys ? rawOriginKeys.join('\0') : ''
    let continuation: RecordingDayReadCursor | undefined
    if (options.cursor !== undefined && options.cursor !== '') {
      if (options.cursor.length > 8 * 1024 * 1024) throw new ArkmePluginError('recording-cursor-invalid', '录音分页引用无效', false, 400)
      // This authenticated ciphertext is only generated by this Host. Audio
      // revisions, account, date and source are checked again on every page.
      const raw = await this.openRecordingRef('arkme-recording-page-v1', options.cursor)
      const cursorOriginFilter = typeof raw.originFilter === 'string' ? raw.originFilter : ''
      if (raw.dateStamp !== dateStamp || raw.source !== source || cursorOriginFilter !== originFilter || raw.continuation === null
        || typeof raw.continuation !== 'object' || !Array.isArray((raw.continuation as RecordingDayReadCursor).positions)) {
        throw new ArkmePluginError('recording-cursor-invalid', '录音分页引用不匹配，请刷新后重试', false, 409)
      }
      const boundWindow = raw.window as ArkmeRecordingWindow | undefined
      this.validateRecordingWindow(boundWindow)
      if (window && (!boundWindow || window.dateStamp !== boundWindow.dateStamp || window.endStamp !== boundWindow.endStamp || window.timeZone !== boundWindow.timeZone || window.date !== boundWindow.date)) throw new ArkmePluginError('recording-cursor-invalid', '录音日期范围已变化', false, 409)
      window = boundWindow
      continuation = raw.continuation as RecordingDayReadCursor
    }
    const dayStart = window ? new Date(window.dateStamp) : this.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart); if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const page = await this.readOwner.dayPage({ startAt: Math.max(0, dayStart.getTime()), endAt: dayEnd.getTime() }, source === 'system' ? 'primary' : 'enhanced', session, continuation, options.signal, Infinity, rawOriginKeys)
    return { ...page, window, originFilter }
  }

  private async recordingTranscriptPageWithSession(dateStamp: number, session: ArkmeSessionCredentials, options: ArkmeRecordingTranscriptPageOptions): Promise<ArkmeRecordingTranscriptPage> {
    const date = options.window || options.cursor ? dateStamp : this.recordingDayStart(dateStamp).getTime()
    const source = options.source ?? 'system'
    const initialDayKey = recordingDayCacheKey(date, options.window)
    const pageCacheGen = options.cursor
      ? this.cache?.getDayGeneration(this.runtime.config.environment, session.userId, initialDayKey)
      : undefined
    const pagePartSeq = !options.cursor && source === 'system' && !options.versionRef && !options.originKeys?.length
      ? this.cache?.beginDayPartRead(this.runtime.config.environment, session.userId, initialDayKey)
      : undefined
    if (options.versionRef && options.cursor && !options.cursor.startsWith('arkme-recording-retained-page-v1.')) throw new ArkmePluginError('recording-cursor-invalid', '转写版本分页引用无效', false, 400)
    let resultPage: ArkmeRecordingTranscriptPage
    if (!options.cursor || options.cursor.startsWith('arkme-recording-retained-page-v1.')) {
      const retained = await this.readCurrentOrHistoricalTranscriptPage(date, source, session, options)
      if (retained) resultPage = retained.page
      else {
        const page = await this.readDayPage(date, session, options)
        resultPage = await this.projectWorkbenchPage(date, source, page, session, options.signal)
      }
    } else {
      const page = await this.readDayPage(date, session, options)
      resultPage = await this.projectWorkbenchPage(date, source, page, session, options.signal)
    }
    // Never persist origin-filtered transcript pages into the unfiltered day SQLite cache,
    // otherwise filtered viewRef/items would wipe all other origins and falsely mark items_complete=1.
    // Authoritative all-failed snapshots carry a sealed non-empty `viewRef` (distinct from transport
    // failures whose `viewRef` is empty); persisting their page-0 shell evicts stale deleted rows
    // from `recording_day_items` so timeline seek cannot resurrect deleted transcript text.
    if (source === 'system' && !options.versionRef && !options.originKeys?.length && resultPage.viewRef) {
      const dayKey = recordingDayCacheKey(date, resultPage.window ?? options.window)
      if (!options.cursor) {
        this.cache?.writeDayPart(this.runtime.config.environment, session.userId, dayKey, date, {
          dateStamp: date, totalDurationMillis: resultPage.totalDurationMillis, transcript: resultPage,
        }, pagePartSeq !== undefined && dayKey === initialDayKey ? { requestSeq: pagePartSeq } : undefined)
      } else if (resultPage.state !== 'error') {
        this.cache?.writeDayItemsWindow(this.runtime.config.environment, session.userId, dayKey, date, resultPage.viewRef, resultPage.items, {
          extendPrefix: { fromCursor: options.cursor, nextCursor: resultPage.nextCursor },
          ...(resultPage.retainedSnapshot ? { retainedSnapshot: true } : {}),
          ...(resultPage.origins && resultPage.origins.length > 0 ? { origins: resultPage.origins } : {}),
          ...(pageCacheGen !== undefined ? { expectedGeneration: pageCacheGen } : {}),
        })
      }
    }
    return resultPage
  }

  private retainedTranscriptRange(date: number, window?: ArkmeRecordingWindow): RetainedTranscriptRange {
    const { startAt, endAt } = this.recordingDayReadRange(date, window)
    return {
      start_at: Math.max(0, startAt), end_at: endAt,
      tz_offset: window ? recordingBatchOffset(startAt, window.timeZone) : -new Date(startAt).getTimezoneOffset() * 60_000,
    }
  }

  async recordingTranscriptVersions(date: number, options: Pick<ArkmeRecordingTranscriptPageOptions, 'cursor' | 'window' | 'source' | 'signal'> = {}): Promise<import('../types.js').ArkmeRecordingTranscriptVersionPage> {
    this.assertWorkbenchEnabled()
    const range = this.retainedTranscriptRange(date, options.window)
    const session = await this.runtime.requireSession()
    const prefix = 'arkme-recording-retained-versions-v1'
    const source = options.source ?? 'system'
    const binding = { version: 1, viewerUserId: session.userId, environment: this.runtime.config.environment, ...range, source }
    const cursor = options.cursor ? await this.openRetainedRef(prefix, options.cursor, binding) : undefined
    const result = await this.transcriptVersions.list(range, source === 'system' ? 'primary' : 'enhanced', session, String(cursor?.cursor ?? ''), options.signal)
    const key = await this.recordingRefKey(prefix)
    await this.ensureRecordingSession(session, options.signal)
    if (!result) return { supported: false, versions: [], nextCursor: '' }
    return {
      supported: true,
      versions: result.versions.map(version => ({
        versionRef: this.sealRecordingRefWithKey(prefix, { ...binding, versionId: version.id }, key),
        createdAtMillis: version.created_at,
      })),
      nextCursor: result.next_cursor ? this.sealRecordingRefWithKey(prefix, { ...binding, cursor: result.next_cursor }, key) : '',
    }
  }

  private async openRetainedRef(prefix: string, ref: string, binding: object) {
    if (ref.length > 16384) throw new ArkmePluginError('recording-cursor-invalid', '转写版本引用无效', false, 400)
    const raw = await this.openRecordingRef(prefix, ref)
    if (Object.entries(binding).some(([key, value]) => raw[key] !== value)) {
      throw new ArkmePluginError('recording-cursor-invalid', '转写版本与当前账号或日期不匹配', false, 409)
    }
    return raw
  }

  private async readCurrentOrHistoricalTranscriptPage(date: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, options: ArkmeRecordingTranscriptPageOptions): Promise<{ page: ArkmeRecordingTranscriptPage; generationItems: RecordingGenerationTranscriptItem[] } | undefined> {
    const range = this.retainedTranscriptRange(date, options.window)
    const binding = { version: 1, viewerUserId: session.userId, environment: this.runtime.config.environment, ...range }
    const prefix = 'arkme-recording-retained-page-v1'
    const originBinding = this.recordingOriginBinding(session.userId)
    const originKeyBuf = await this.recordingOriginRefKey()
    const rawOriginKeys = openRecordingOriginKeys(options.originKeys, originBinding, originKeyBuf)
    const originFilter = rawOriginKeys ? rawOriginKeys.join('\0') : ''
    const version = options.versionRef
      ? await this.openRetainedRef('arkme-recording-retained-versions-v1', options.versionRef, { ...binding, source }) : undefined
    if (version && typeof version.versionId !== 'string') throw new ArkmePluginError('recording-cursor-invalid', '转写版本引用无效', false, 400)
    const versionId = version?.versionId as string | undefined
    const pageBinding = { ...binding, source, versionId: versionId ?? '', ...(originFilter ? { originFilter } : {}) }
    const cursor = options.cursor ? await this.openRetainedRef(prefix, options.cursor, pageBinding) : undefined
    if (cursor && (typeof cursor.originFilter === 'string' ? cursor.originFilter : '') !== originFilter) {
      throw new ArkmePluginError('recording-cursor-invalid', '转写来源筛选与分页引用不匹配', false, 409)
    }
    const wireSource = source === 'system' ? 'primary' : 'enhanced'
    const result = await this.transcriptVersions.query(range, wireSource, session, {
      ...(versionId ? { versionId } : {}),
      ...(cursor ? { cursor: String(cursor.cursor), snapshotId: String(cursor.snapshotId) } : {}),
      ...(rawOriginKeys ? { originKeys: rawOriginKeys } : {}),
    }, options.signal)
    if (!result) return undefined

    // Current text/order/membership come directly from session/child through
    // current/query. Only an explicit version reads the history collection.
    // Existing owner metadata restores editing/playback for an exact live row.
    // Scope enrichment to rawOriginKeys so unrelated concurrent or processing
    // origins never shadow editability or produce false processing states.
    const canonical = versionId ? undefined : await this.retainedTranscriptEnrichment(result.items, range, wireSource, session, options.signal, rawOriginKeys)
    const [pageKey, itemKey, speakerKey, playbackKey] = await Promise.all([
      this.recordingRefKey(prefix), this.recordingRefKey('arkme-recording-item-v1'),
      this.recordingRefKey('arkme-recording-speaker-v1'), this.recordingRefKey('arkme-recording-retained-playback-v1'),
    ])
    await this.ensureRecordingSession(session, options.signal)
    const originSealer = createRecordingOriginSealer(originBinding, originKeyBuf)
    const projectedOrigins = originSealer.projectCatalog(result.origins)
    const originKindByRawKey = new Map(result.origins?.map(origin => [origin.origin_key, origin.origin_kind]))
    const editable = new Map(canonical?.items.map(item => [retainedTranscriptLocatorKey(item), item]))
    const sessionStartById = new Map<string, number>()
    for (const entry of canonical?.items ?? []) {
      if (entry.sessionStartAtMillis !== undefined && !sessionStartById.has(entry.sessionId)) {
        sessionStartById.set(entry.sessionId, entry.sessionStartAtMillis)
      }
    }
    const generationItems: RecordingGenerationTranscriptItem[] = []
    const items = result.items.map(item => {
      const partial = isPartialRetainedTranscript(item)
      const playable = item.playable && !partial
      const original = editable.get(retainedTranscriptLocatorKey({
        sessionId: item.session_id, childId: item.child_id, asrItemIndex: item.asr_item_index, startAtMillis: item.start_at, endAtMillis: item.end_at,
      }))
      const rawOriginKey = result.session_origins?.[item.session_id] ?? original?.origin?.origin_key
      const sealedOriginKey = rawOriginKey ? originSealer.seal(rawOriginKey) : undefined
      const rawOriginKind = rawOriginKey ? (originKindByRawKey.get(rawOriginKey) ?? original?.origin?.origin_kind) : undefined
      // jotmo-audio only populates session_file_names for KindManualImport; guard local original fallback strictly on origin_kind.
      const originFileName = result.session_file_names?.[item.session_id]
        ?? (rawOriginKind === 'manual_import' ? original?.fileName : undefined)
      if (playable && original?.text === item.text) {
        generationItems.push(original)
        return {
          ...this.workbenchItem(date, original, session.userId, itemKey, speakerKey, options.window),
          ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
          ...(originFileName ? { originFileName } : {}),
          playable: true,
        }
      }
      const fallbackSpeaker = this.projectRetainedFallbackSpeaker(item, binding.viewerUserId, itemKey, speakerKey)
      const speakerLabel = fallbackSpeaker.speakerLabel
      const isBackground = item.is_background === true
      const recordingBelongsToViewer = item.memory_owner_user_id === undefined ? undefined : item.memory_owner_user_id === session.userId
      const activeRanges = partial || !item.playable ? item.active_ranges?.map(range => ({ startAtMillis: range.start_at, endAtMillis: range.end_at })) : undefined
      const activeTiming = activeRanges ? { activeRanges, activeRangesComplete: item.active_ranges_complete === true } : {}
      generationItems.push({
        text: item.text, speakerLabel, startAtMillis: item.start_at, endAtMillis: item.end_at,
        isSelf: fallbackSpeaker.isSelf, speakerIdentityUnknown: true,
        ...(isBackground ? { generationText: `(背景音)${item.text}` } : {}),
        ...activeTiming,
      })
      const textLength = Array.from(item.text).length
      const retainedPlaybackRef = playable ? this.sealRecordingRefWithKey('arkme-recording-retained-playback-v1', {
        version: 1, viewerUserId: session.userId, environment: this.runtime.config.environment, sessionId: item.session_id,
        startAt: item.start_at, endAt: item.end_at, textDigest: createHash('sha256').update(item.text).digest('hex'),
        locator: { child_id: item.child_id, source: wireSource, ordinal: item.asr_item_index },
      }, playbackKey) : undefined
      return {
        ...(retainedPlaybackRef ? { retainedPlaybackRef } : {}),
        ...(recordingBelongsToViewer === undefined ? {} : { recordingBelongsToViewer }),
        ...(sealedOriginKey ? { originKey: sealedOriginKey } : {}),
        ...(originFileName ? { originFileName } : {}),
        itemId: !versionId && playable
          ? createHash('sha256').update(`${String(binding.viewerUserId)}:${item.session_id}:${item.child_id}:${wireSource}:${String(item.asr_item_index)}`).digest('base64url')
          : createHmac('sha256', itemKey).update(JSON.stringify([binding.viewerUserId, item.id])).digest('base64url'),
        itemRef: '', transcriptSource: source, sessionKey: this.recordingSessionKey(binding.viewerUserId, item.session_id, itemKey),
        ...(sessionStartById.has(item.session_id) ? { sessionStartAtMillis: sessionStartById.get(item.session_id)! } : {}),
        playable,
        ...activeTiming,
        startAtMillis: item.start_at, endAtMillis: item.end_at,
        speakerNumber: item.speaker.number, speakerColorIndex: fallbackSpeaker.speakerColorIndex,
        speakerKey: fallbackSpeaker.speakerKey,
        speakerLabel,
        ...(fallbackSpeaker.speakerProvisional ? { speakerProvisional: true } : {}),
        canBindSpeaker: false,
        isSelf: fallbackSpeaker.isSelf, isBackground, text: item.text,
        textStartOffset: 0, textEndOffset: textLength, textTotalLength: textLength,
      }
    })
    // Body availability is independent of the live media metrics. Leave
    // storage/input unavailable until the separate day metrics read reports it.
    const dailyMetrics = canonical?.dailyMetrics
      ? { ...canonical.dailyMetrics, textCount: items.reduce((count, item) => count + recordingTextCount(item.text), 0) }
      : !versionId && items.length
        ? projectRecordingDailyMetrics({ bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 1 }, items)
        : undefined
    const viewRef = createHmac('sha256', pageKey).update(JSON.stringify([pageBinding, result.snapshot_id])).digest('base64url')
    const filteredEmpty = items.length === 0 && !!rawOriginKeys && !!projectedOrigins?.length
    const emptyState = items.length
      ? 'ready'
      : filteredEmpty
        ? (canonical?.state === 'processing' && (canonical.processingCount ?? 0) > 0 ? 'processing' : 'empty')
        : canonical?.state === 'ready' ? 'empty' : canonical?.state ?? 'empty'
    const emptyMessage = filteredEmpty && emptyState === 'empty'
      ? '所选设备来源暂无转写'
      : canonical?.state === 'ready' ? '当天暂无转写' : canonical?.message ?? '该版本暂无转写'
    return { generationItems, page: {
      dateStamp: date, transcriptSource: source, viewRef, retainedSnapshot: true,
      ...(options.versionRef ? { versionRef: options.versionRef } : {}),
      ...(projectedOrigins?.length ? { origins: projectedOrigins } : {}),
      presentationRef: createHmac('sha256', pageKey).update(JSON.stringify([
        items.map(item => [
          item.itemId, item.speakerKey, item.speakerLabel, item.speakerProvisional === true, item.assignedSpeakerOptionKey,
          item.playable, item.privateViewVersion, item.soundSource, item.containsPlayback,
          item.isBackground, item.recordingBelongsToViewer,
          item.originKey,
        ]),
        result.identity_hash ?? '',
        projectedOrigins?.map(origin => [origin.originKey, origin.displayName, origin.sessionCount]) ?? [],
      ])).digest('base64url'),
      ...(options.window ? { window: options.window } : {}),
      nextCursor: result.next_cursor ? this.sealRecordingRefWithKey(prefix, {
        ...pageBinding, dateStamp: date, snapshotId: result.snapshot_id, cursor: result.next_cursor,
        ...(options.window ? { window: options.window } : {}),
      }, pageKey) : '',
      state: emptyState,
      message: items.length ? '' : emptyMessage,
      items, processingCount: canonical?.processingCount ?? 0, totalDurationMillis: canonical?.totalDurationMillis ?? 0,
      ...(canonical?.captureCoverage === undefined ? {} : { captureCoverage: canonical.captureCoverage }),
      ...(dailyMetrics ? { dailyMetrics } : {}),
    } }
  }

  private projectRetainedFallbackSpeaker(
    item: RetainedTranscriptItem,
    viewerUserId: number,
    itemKey: Buffer,
    speakerKey: Buffer,
  ) {
    const speakerIdentity = item.speaker_identity
    const speakerProvisional = speakerIdentity?.provisional === true
    const speakerLabel = speakerIdentity?.label || item.speaker.name || `说话人 ${item.speaker.number}`
    const identityRef = speakerIdentity?.reference ?? ''
    const speakerColorIndex = identityRef !== ''
      ? createHash('sha256').update(identityRef).digest().readUInt32BE(0)
      : Math.abs(item.speaker.number)
    const key = identityRef !== ''
      ? createHmac('sha256', itemKey).update(`speaker:${identityRef}`).digest('base64url')
      : createHmac('sha256', speakerKey).update(JSON.stringify([viewerUserId, item.session_id, item.speaker.number])).digest('base64url')
    const isSelf = typeof speakerIdentity?.user_id === 'number' && speakerIdentity.user_id > 0 && speakerIdentity.user_id === viewerUserId
    return { speakerLabel, speakerProvisional, speakerColorIndex, speakerKey: key, isSelf }
  }

  private async retainedTranscriptEnrichment(
    items: readonly RetainedTranscriptItem[],
    range: RetainedTranscriptRange,
    source: 'primary' | 'enhanced',
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    rawOriginKeys?: readonly string[],
  ) {
    const playable = items.filter(item => item.playable && !isPartialRetainedTranscript(item))
    if (items.length && !playable.length) return undefined
    const startAt = playable.length ? Math.max(range.start_at, Math.min(...playable.map(item => item.start_at))) : range.start_at
    const endAt = playable.length ? Math.min(range.end_at, Math.max(...playable.map(item => item.end_at))) : range.end_at
    if (endAt <= startAt) return undefined
    const wanted = new Set(playable.map(item => retainedTranscriptLocatorKey({
      sessionId: item.session_id, childId: item.child_id, asrItemIndex: item.asr_item_index, startAtMillis: item.start_at, endAtMillis: item.end_at,
    })))
    const maxPages = 8
    try {
      let page = await this.readOwner.dayPage({ startAt, endAt }, source, session, undefined, signal, 200, rawOriginKeys, false)
      const collected = [...page.items]
      const consume = (fragments: typeof page.items) => {
        for (const fragment of fragments) {
          if (fragment.textEnd !== fragment.textTotal) continue
          wanted.delete(retainedTranscriptLocatorKey({
            sessionId: fragment.recordingId, childId: fragment.locator.child_id, asrItemIndex: fragment.locator.ordinal,
            startAtMillis: fragment.startAt, endAtMillis: fragment.endAt,
          }))
        }
      }
      consume(page.items)
      let pagesRead = 1
      while (page.next && wanted.size > 0 && pagesRead < maxPages) {
        page = await this.readOwner.dayPage({ startAt, endAt }, source, session, page.next, signal, 200, rawOriginKeys, false)
        collected.push(...page.items)
        consume(page.items)
        pagesRead++
      }
      return await this.ownerTranscriptSection({ ...page, items: collected }, source === 'primary' ? 'system' : 'doubao', session, signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof ArkmePluginError && [401, 403].includes(error.httpStatus)) throw error
      return undefined
    }
  }

  private async projectWorkbenchPage(dateStamp: number, source: ArkmeRecordingTranscriptSource, page: RecordingOwnerDayPage & { window?: ArkmeRecordingWindow | undefined; originFilter?: string }, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingTranscriptPage> {
    const section = await this.ownerTranscriptSection(page, source, session, signal)
    const [key, pageKey, speakerRefKey, originRefKey] = await Promise.all([
      this.recordingRefKey('arkme-recording-item-v1'),
      this.recordingRefKey('arkme-recording-page-v1'),
      this.recordingRefKey('arkme-recording-speaker-v1'),
      this.recordingOriginRefKey(),
    ])
    await this.ensureRecordingSession(session, signal)
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originRefKey)
    const origins = originSealer.projectCatalog(page.origins)
    const viewPayload = page.originFilter
      ? { viewer: session.userId, dateStamp, source, window: page.window, views: page.views, originFilter: page.originFilter }
      : { viewer: session.userId, dateStamp, source, window: page.window, views: page.views }
    const viewRef = createHmac('sha256', pageKey).update(JSON.stringify(viewPayload)).digest('base64url')
    const nextCursor = page.next === undefined ? '' : this.sealRecordingRefWithKey('arkme-recording-page-v1', {
      version: 1, viewerUserId: session.userId, dateStamp, source,
      ...(page.window ? { window: page.window } : {}),
      ...(page.originFilter ? { originFilter: page.originFilter } : {}),
      continuation: page.next,
    }, pageKey)
    if (nextCursor.length > 8 * 1024 * 1024) throw new ArkmePluginError('recording-cursor-too-large', '当天录音数量超出分页读取范围', false, 413)
    return {
      ...section, dateStamp, transcriptSource: source, viewRef, nextCursor,
      ...(page.window ? { window: page.window } : {}),
      ...(origins?.length ? { origins } : {}),
      ...(section.state === 'empty' && section.items.length === 0 && page.originFilter && origins?.length ? { message: '所选设备来源暂无转写' } : {}),
      items: section.items.map(item => this.workbenchItem(dateStamp, item, session.userId, key, speakerRefKey, page.window, originSealer)),
    }
  }

  async recordingComparison(dateStamp: number, signal?: AbortSignal): Promise<ArkmeRecordingComparison> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const date = this.recordingDayStart(dateStamp).getTime()
    const [system, doubao] = await Promise.all([
      this.readDayPage(date, session, { source: 'system', signal }), this.readDayPage(date, session, { source: 'doubao', signal }),
    ])
    const [primary, enhanced] = await Promise.all([
      this.projectWorkbenchPage(date, 'system', system, session, signal), this.projectWorkbenchPage(date, 'doubao', doubao, session, signal),
    ])
    await this.ensureRecordingSession(session, signal)
    return { dateStamp: date, system: primary, doubao: enhanced,
      candidateCount: doubao.coverage.candidate_count, failedCount: doubao.coverage.failed_count, silentCount: doubao.coverage.silent_count }

  }

  async startRecordingComparison(dateStamp: number, signal?: AbortSignal): Promise<{ queuedCount: number; inFlightCount: number; missingAudioCount: number }> {
    this.assertWorkbenchEnabled()
    const date = this.recordingDayStart(dateStamp).getTime()
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/doubao-asr/backfill-day', { start_at: date }, session, signal)
    return { queuedCount: numberValue(data.queued_child_count), inFlightCount: numberValue(data.in_flight_child_count), missingAudioCount: numberValue(data.missing_audio_child_count) }
  }

  async recordingProjection(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> {
    return await this.recordingProjectionWithSession(dateStamp, kind, await this.runtime.requireSession(), signal)
  }

  private async recordingGenerationSource(date: number, session: ArkmeSessionCredentials, signal?: AbortSignal, window?: ArkmeRecordingWindow) {
    const options = { ...(window ? { window } : {}), signal }
    const first = await this.readCurrentOrHistoricalTranscriptPage(date, 'system', session, options)
    if (!first) return this.recordingTranscriptWithSession(date, session, signal, window)
    const items = first.generationItems
    let { page } = first
    // Read the continuation from the same snapshot.
    const cursors = new Set<string>()
    while (page.nextCursor) {
      if (cursors.has(page.nextCursor)) throw new ArkmePluginError('recording-cursor-invalid', '录音分页未前进', true, 502)
      cursors.add(page.nextCursor)
      const next = await this.readCurrentOrHistoricalTranscriptPage(date, 'system', session, { ...options, cursor: page.nextCursor })
      if (!next || next.page.viewRef !== first.page.viewRef) throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请重新生成', true, 409)
      items.push(...next.generationItems)
      page = next.page
    }
    return { state: first.page.state, items }
  }

  async generateRecordingProjection(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    routeKey = '',
    signal?: AbortSignal,
    window?: ArkmeRecordingWindow,
    binding?: ModelBinding,
    expectedAccountScope?: string,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> {
    this.assertWorkbenchEnabled()
    this.validateRecordingWindow(window)
    const normalizedRouteKey = routeKey.trim()
    if (normalizedRouteKey.length > 256) {
      throw new ArkmePluginError('recording-summary-model-route-invalid', '录音总结模型无效', false, 400)
    }
    const dayStart = window ? new Date(window.dateStamp) : this.recordingDayStart(dateStamp)
    const session = await this.runtime.requireSession()
    if (expectedAccountScope !== undefined && expectedAccountScope !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('recording-analysis-account-changed','账号已切换，请重新操作',false,409)
    const transcript = await this.recordingGenerationSource(dayStart.getTime(), session, signal, window)
    if (transcript.state === 'processing') {
      throw new ArkmePluginError(
        'recording-generation-transcript-processing',
        '录音仍在转写，请完成后再生成',
        true,
        409,
      )
    }
    if (transcript.items.length === 0) {
      throw new ArkmePluginError(
        'recording-generation-transcript-empty',
        '当天没有可用于生成的已完成转写',
        false,
        409,
      )
    }
    const firstItem = transcript.items[0]!
    const endAt = transcript.items.reduce((end, item) => Math.max(end, item.endAtMillis), firstItem.endAtMillis)
    await this.ensureRecordingSession(session,signal)
    const response = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/summary/create',
      {
        date_stamp: dayStart.getTime(),
        ...(window ? { time_zone: window.timeZone, day_end_stamp: window.endStamp } : {}),
        tz_offset: window ? recordingBatchOffset(window.dateStamp, window.timeZone) : -dayStart.getTimezoneOffset() * 60_000,
        from_stamp: firstItem.startAtMillis,
        to_stamp: endAt,
        model_type: 1,
        prompt_ver: 1,
        transcripts: buildRecordingGenerationTranscript(transcript.items, kind, dayStart.getTime(), window?.timeZone),
        kind: kind === 'timeline' ? 1 : 2,
        ...(normalizedRouteKey === '' ? {} : { route_key: normalizedRouteKey }),
        ...(binding ? {model_binding:bindingWire(binding)} : {}),
      },
      session,
      signal,
      { lane: 'write', bypassCache: true },
    )
    if (response.accepted === false) throw new ArkmePluginError('recording-generation-not-accepted', response.reason === 'model_catalog_changed' ? '模型目录已更新，请刷新后重新确认' : '当前已有其他模型任务在生成，本次选择尚未开始分析', true, 409)
    const flag = numberValue(response.flag)
    const summaryId = stringValue(response.summary_id).trim()
    if ((flag !== 1 && flag !== 2) || (flag === 1 && summaryId === '')) {
      throw new ArkmePluginError('recording-generation-response-invalid', '生成请求响应无效', true, 502)
    }
    try {
      const section = await this.recordingProjectionWithSession(dayStart.getTime(), kind, session, signal, window)
      const resolved = section.state === 'empty'
        ? { state: 'processing' as const, items: section.items, message: '内容仍在生成' }
        : section
      const date = window ? dateStamp : dayStart.getTime()
      this.cache?.writeDayPart(this.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), date, {
        dateStamp: date, [kind]: resolved,
      })
      return resolved
    } catch (reason) {
      if (signal?.aborted === true) throw reason
      // The owner accepted the write. A failed immediate read must not invite a duplicate retry.
      const fallback = { state: 'processing' as const, items: [], message: '内容仍在生成' }
      const date = window ? dateStamp : dayStart.getTime()
      this.cache?.writeDayPart(this.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), date, {
        dateStamp: date, [kind]: fallback,
      })
      return fallback
    }
  }

  async recordingSummaryModelConfig(signal?: AbortSignal, kind: ArkmeRecordingProjectionKind = 'summary'): Promise<ArkmeRecordingSummaryModelConfig> {
    this.assertWorkbenchEnabled()
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio-summary/model-config/list', { kind: kind === 'timeline' ? 1 : 2 }, session, signal,
    )
    return projectRecordingSummaryModelConfig(data)
  }

  async setRecordingSummaryModelRoute(
    routeKey: string,
    signal?: AbortSignal,
    kind: ArkmeRecordingProjectionKind = 'summary',
    expectedAccountScope?: string,
  ): Promise<ArkmeRecordingSummaryModelRouteUpdate> {
    this.assertWorkbenchEnabled()
    const normalizedRouteKey = routeKey.trim()
    if (normalizedRouteKey === '' || normalizedRouteKey.length > 256) {
      throw new ArkmePluginError('recording-summary-model-route-invalid', '录音总结模型无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    if (expectedAccountScope !== undefined && expectedAccountScope !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('recording-analysis-account-changed','账号已切换，请重新操作',false,409)
    await this.runtime.authenticatedAudioPost(
      '/api/v1/audio-summary/model-config/set', { route_key: normalizedRouteKey, kind: kind === 'timeline' ? 1 : 2 }, session, signal,
      { lane: 'write', bypassCache: true },
    )
    return { effectiveRouteKey: normalizedRouteKey }
  }

  async recordingAnalysis(input: import('../recording-analysis-contract.js').RecordingAnalysisInput, signal?: AbortSignal): Promise<import('../recording-analysis-contract.js').RecordingAnalysisResult> {
    this.assertWorkbenchEnabled()
    if (!input || !['summary', 'timeline'].includes(input.kind)) throw new ArkmePluginError('recording-analysis-invalid', '录音分析类型无效', false, 400)
    const session = await this.runtime.requireSession()
    const accountScope = `${this.runtime.config.environment}:${session.userId}`
    const current = async () => {
      signal?.throwIfAborted()
      const active = await this.runtime.requireSession()
      if (`${this.runtime.config.environment}:${active.userId}` !== accountScope) throw new ArkmePluginError('recording-analysis-account-changed', '账号已切换，请重新操作', false, 409)
    }
    if (input.action === 'models') {
      const config = await this.recordingSummaryModelConfig(signal, input.kind)
      await current(); return { accountScope, config }
    }
    if (input.accountScope !== accountScope) throw new ArkmePluginError('recording-analysis-account-changed', '账号已切换，请重新操作', false, 409)
    if (input.action === 'select') {
      if (typeof input.routeKey !== 'string') throw new ArkmePluginError('recording-analysis-invalid', '模型路由无效', false, 400)
      const result = await this.setRecordingSummaryModelRoute(input.routeKey, signal, input.kind, accountScope)
      await current(); return { accountScope, ...result }
    }
    if (input.action === 'generate') {
      if (typeof input.routeKey !== 'string' || input.routeKey.trim() === '') throw new ArkmePluginError('recording-analysis-invalid', '请明确选择模型', false, 400)
      if (!executionMetadata({ binding: input.binding && bindingWire(input.binding), available: true }).binding) {
        if (input.binding !== undefined || !input.routeKey.startsWith('user-api/')) throw new ArkmePluginError('recording-analysis-invalid', '请重新读取模型目录并确认模型版本', false, 400)
        const config = await this.recordingSummaryModelConfig(signal, input.kind)
        await current()
        if (!config.options.some(model => model.routeKey === input.routeKey && model.provider === 'user-api' && model.available === true)) throw new ArkmePluginError('recording-analysis-invalid', '请重新读取模型目录并确认模型版本', false, 400)
      }
      const section = await this.generateRecordingProjection(input.dateStamp, input.kind, input.routeKey, signal, input.window, input.binding, accountScope)
      await current(); return { accountScope, section }
    }
    if (input.action !== 'continue' || !/^[0-9a-f]{24}$/.test(input.versionId)) throw new ArkmePluginError('recording-analysis-invalid', '录音分析任务无效', false, 400)
    this.validateRecordingWindow(input.window)
    // This is an existing owner's frozen day, which may belong to a different
    // civil timezone. Never reinterpret it as the Host's local midnight.
    const dateStamp = input.window?.dateStamp ?? input.dateStamp
    if (!Number.isSafeInteger(dateStamp) || !Number.isFinite(new Date(dateStamp).getTime())) throw new ArkmePluginError('recording-date-invalid', '录音任务日期无效', false, 400)
    const window = input.window ?? { dateStamp, endStamp: dateStamp + 86400_000 }
    await current()
    const result = await this.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/summary/continue', { summary_id: input.versionId, kind: input.kind === 'timeline' ? 1 : 2, date_stamp: dateStamp }, session, signal, { lane: 'write', bypassCache: true })
    await current()
    if (result.accepted !== true || result.summary_id !== input.versionId) throw new ArkmePluginError('recording-analysis-not-accepted', '当前任务尚未接受继续，请刷新状态', true, 409)
    try {
      const section = await this.recordingProjectionWithSession(dateStamp, input.kind, session, signal, window)
      await current()
      this.cache?.writeDayPart(this.runtime.config.environment, session.userId, recordingDayCacheKey(dateStamp, input.window), dateStamp, {
        dateStamp, [input.kind]: section,
      })
      return { accountScope, section }
    } catch (error) {
      await current()
      const fallback = { state: 'processing' as const, items: [], message: '原任务已接受继续，正在更新状态' }
      this.cache?.writeDayPart(this.runtime.config.environment, session.userId, recordingDayCacheKey(dateStamp, input.window), dateStamp, {
        dateStamp, [input.kind]: fallback,
      })
      return { accountScope, section: fallback }
    }
  }

  private async recordingProjectionWithSession(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    window?: Pick<ArkmeRecordingWindow, 'dateStamp' | 'endStamp'>,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> {
    const dayStart = window ? new Date(window.dateStamp) : this.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart)
    if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/summary/list-timeline-by-range',
      {
        from_stamp: dayStart.getTime(),
        to_stamp: dayEnd.getTime(),
        date_stamp: dayStart.getTime(),
        kind: kind === 'timeline' ? 1 : 2,
      },
      session,
      signal,
    )
    return this.recordingVersionSection(projectRecordingVersions(data, kind))
  }

  /** Resolve an Explore audio anchor against the owned original ASR version, including historical Doubao sources. */
  async exploreRecordingEvidence(owner: Record<string, unknown>, quote: string, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<Extract<import('../explore-contract.js').ExploreSource, {kind:'recording'}>> {
    const session = await this.runtime.requireSession()
    const start = Number(owner.start_at)
    const source = owner.transcript_source
    if (!Number.isFinite(start) || start <= 0 || !['system', 'doubao'].includes(String(source)) || typeof owner.container_id !== 'string' || typeof owner.child_id !== 'string' || !Number.isSafeInteger(owner.item_ordinal)) {
      throw new ArkmePluginError('explore-source-unavailable', '这条录音缺少精确定位信息', false, 404)
    }
    const dayStart = new Date(start)
    dayStart.setHours(0, 0, 0, 0)
    this.validateRecordingWindow(window)
    const date = window?.dateStamp ?? this.recordingDayStart(dayStart.getTime()).getTime()
    const rows = await this.completeRecordingRows(date, source as ArkmeRecordingTranscriptSource, session, signal, window)
    const index = rows.findIndex(row => row.sessionId === owner.container_id && row.childId === owner.child_id && row.asrItemIndex === owner.item_ordinal)
    const row = rows[index]
    if (!row || Math.abs(row.startAtMillis - start) > 2000 || quote.trim() && ![row.text, row.rawTranscriptText ?? ''].some(value => value.includes(quote.trim()))) {
      throw new ArkmePluginError('explore-source-changed', '原转写已更新或不可访问，未跳转到其他相似内容', false, 409)
    }
    const [refKey, speakerKey, originKey] = await Promise.all([
      this.recordingRefKey('arkme-recording-item-v1'),
      this.recordingRefKey('arkme-recording-speaker-v1'),
      this.recordingOriginRefKey(),
    ])
    const context = rows.slice(Math.max(0, index - 2), index + 3).filter(item => item.sessionId === row.sessionId)
    // Doubao timestamps do not name the physical FLAC slices. Only use a system
    // slice from the same child that actually contains this source instant.
    const primary = source === 'system' ? rows : await this.completeRecordingRows(date, 'system', session, signal, window)
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), originKey)
    const playbackTargets = context.flatMap(item => {
      const target = source === 'system' ? item : primary.find(candidate =>
        candidate.sessionId === item.sessionId && candidate.childId === item.childId
        && candidate.startAtMillis <= item.startAtMillis && candidate.endAtMillis > item.startAtMillis)
      return target ? [{itemId:item.itemId,item:this.workbenchItem(date,target,session.userId,refKey,speakerKey,window,originSealer)}] : []
    })
    return { kind: 'recording', dateStamp: date, focusItemId: row.itemId,
      items: context.map(item => this.workbenchItem(date, item, session.userId, refKey, speakerKey, window, originSealer)),
      playbackTargets,
      ...(source === 'system' ? { segment: { sessionId: row.sessionId, childId: row.childId, itemIndex: row.asrItemIndex, transcriptSource: 'system' as const, transcriptVersion: recordingSearchVersion({...row, text:row.rawTranscriptText ?? row.text}) } } : {}),
    }
  }

  /** Host-only evidence reader: never expose Audio owner IDs through a consumer DTO. */
  async entityTranscriptRows(dateStamp: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingPrivateTranscriptItem[]> {
    const dayStart = this.recordingDayStart(dateStamp), dayEnd = new Date(dayStart)
    dayEnd.setDate(dayEnd.getDate() + 1)
    const page = await this.readOwner.completeSelectedRecordings({ startAt: Math.max(0, dayStart.getTime()), endAt: dayEnd.getTime() }, source === 'system' ? 'primary' : 'enhanced', session, signal)
    await this.ensureRecordingSession(session, signal)
    // The semantic owner preserves raw text, source coordinates and its version.
    // Entity evidence needs neither profile requests nor legacy whole-day reads.
    return page.items.map(item => this.ownerTranscriptItem(item, session.userId, new Map()))
  }

  private validateRecordingWindow(window?: ArkmeRecordingWindow): void {
    if (!window) return
    try {
      if (!Number.isSafeInteger(window.dateStamp) || !Number.isSafeInteger(window.endStamp) || window.dateStamp < -26 * 3600_000 || window.endStamp <= 0 || window.endStamp <= window.dateStamp || window.endStamp - window.dateStamp > 26 * 3600_000) throw new Error()
      if (!window.timeZone || window.timeZone.length > 80 || window.date < '1970-01-01') throw new Error()
      const expected = recordingZonedWindow(window.date, window.timeZone)
      if (expected.dateStamp !== window.dateStamp || expected.endStamp !== window.endStamp) throw new Error()
    } catch { throw new ArkmePluginError('recording-window-invalid', '录音日期范围无效', false, 400) }
  }

  private recordingDayReadRange(dateStamp: number, window?: ArkmeRecordingWindow) {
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

  async recordingDay(dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingDay> {
    this.validateRecordingWindow(window)
    if (window && (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000)) throw new ArkmePluginError('recording-date-invalid', '录音日期无效', false, 400)
    return await this.recordingDayWithSession(dateStamp, await this.runtime.requireSession(), signal, window)
  }

  /** A slow projection/coverage read must never hold an already readable page. */
  async recordingDayPart(dateStamp: number, part: import('../types.js').ArkmeRecordingDayPart, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<import('../types.js').ArkmeRecordingDayPartial> {
    this.validateRecordingWindow(window)
    if (window && (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000)) throw new ArkmePluginError('recording-date-invalid', '录音日期无效', false, 400)
    const date = window ? dateStamp : this.recordingDayStart(dateStamp).getTime()
    const session = await this.runtime.requireSession()
    let value: import('../types.js').ArkmeRecordingDayPartial
    if (part === 'transcript') {
      const transcript = await this.recordingTranscriptPageWithSession(date, session, { signal, ...(window ? { window } : {}) })
      value = { dateStamp: date, totalDurationMillis: transcript.totalDurationMillis, transcript }
    } else if (part === 'metrics') {
      const start = window?.dateStamp ?? date, end = new Date(start)
      if (window) end.setTime(window.endStamp); else end.setDate(end.getDate() + 1)
      const metrics = await this.readOwner.dayMetrics({ startAt: Math.max(0, start), endAt: end.getTime() }, session, signal)
      value = { dateStamp: date, ...(metrics ? { metrics } : {}) }
    } else if (part === 'coverage') {
      const start = window?.dateStamp ?? date, end = new Date(start)
      if (window) end.setTime(window.endStamp); else end.setDate(end.getDate() + 1)
      const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), await this.recordingOriginRefKey())
      value = { dateStamp: date, coverage: await this.readOwner.physicalCoverage(
        { startAt: Math.max(0, start), endAt: end.getTime() },
        session,
        signal,
        raw => ({ originKey: originSealer.seal(raw.origin_key), originDisplayName: raw.display_name }),
      ) }
    } else if (part === 'summary' || part === 'timeline') {
      value = { dateStamp: date, [part]: await this.recordingProjectionWithSession(date, part, session, signal, window) }
    } else throw new ArkmePluginError('recording-day-part-invalid', '录音读取分区无效', false, 400)
    await this.ensureRecordingSession(session, signal)
    if (part !== 'transcript') {
      const hasError = (part === 'coverage' && value.coverage?.state === 'error')
        || (part === 'summary' && value.summary?.state === 'error')
        || (part === 'timeline' && value.timeline?.state === 'error')
      if (!hasError) {
        this.cache?.writeDayPart(this.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), date, value)
      }
    }
    return value
  }

  private async recordingDayWithSession(
    dateStamp: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    window?: ArkmeRecordingWindow,
    fresh = false,
  ): Promise<ArkmeRecordingDay> {
    const date = window ? dateStamp : this.recordingDayStart(dateStamp).getTime()
    const dayStart = window ? window.dateStamp : date
    const dayEnd = new Date(dayStart); if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const originSealer = createRecordingOriginSealer(this.recordingOriginBinding(session.userId), await this.recordingOriginRefKey())
    const [transcriptResult, summaryResult, timelineResult, coverageResult] = await Promise.allSettled([
      this.recordingTranscriptPageWithSession(date, session, { signal, ...(window ? {window}: {}) }),
      this.recordingProjectionWithSession(date, 'summary', session, signal, window),
      this.recordingProjectionWithSession(date, 'timeline', session, signal, window),
      this.readOwner.physicalCoverage(
        { startAt: Math.max(0, dayStart), endAt: dayEnd.getTime() },
        session,
        signal,
        raw => ({ originKey: originSealer.seal(raw.origin_key), originDisplayName: raw.display_name }),
      ),
    ])
    await this.ensureRecordingSession(session, signal)
    let transcript: ArkmeRecordingDay['transcript']
    if (transcriptResult.status === 'fulfilled') transcript = transcriptResult.value
    else transcript = {
      dateStamp: date, transcriptSource: 'system', viewRef: '', nextCursor: '',
      state: 'error', items: [], message: safeFailureMessage(transcriptResult.reason),
      totalDurationMillis: 0, processingCount: 0,

    }
    return {
      dateStamp: date,
      coverage: coverageResult.status === 'fulfilled' ? coverageResult.value : { state: 'error', intervals: [] },
      totalDurationMillis: transcriptResult.status === 'fulfilled'
        ? transcript.totalDurationMillis
        : 0,
      transcript,
      summary: summaryResult.status === 'fulfilled' ? summaryResult.value : {
        state: 'error', items: [], message: safeFailureMessage(summaryResult.reason),
      },
      timeline: timelineResult.status === 'fulfilled' ? timelineResult.value : {
        state: 'error', items: [], message: safeFailureMessage(timelineResult.reason),
      },
    }
  }

  private workbenchItem(
    dateStamp: number,
    item: ArkmeRecordingPrivateTranscriptItem,
    viewerUserId: number,
    refKey: Buffer,
    speakerRefKey: Buffer,
    window?: ArkmeRecordingWindow,
    originSealer?: RecordingOriginSealer,
  ): ArkmeRecordingWorkbenchItem {
    const originKey = item.origin && originSealer
      ? originSealer.seal(item.origin.origin_key)
      : undefined
    const originFileName = item.origin?.origin_kind === 'manual_import' && item.fileName
      ? item.fileName
      : undefined
    const payload: RecordingItemRefPayload = {
      textStartOffset:item.textStartOffset,textEndOffset:item.textEndOffset,
      version: 1,
      viewerUserId,
      dateStamp,
      ...(window ? { window } : {}),
      sessionId: item.sessionId,
      childId: item.childId,
      asrItemIndex: item.asrItemIndex,
      transcriptSource: item.transcriptSource,
      startAtMillis: item.startAtMillis,
      endAtMillis: item.endAtMillis,
      speakerReference: item.speakerReference,
      revision: item.readView.revision,
      sourceSpeakerNumber: item.sourceSpeakerNumber,
      assignmentSpeakerNumber: item.assignmentSpeakerNumber,
      speakerIdentity: item.speakerIdentity,
      formalSpeakerId: item.formalSpeakerId,
      childAsrItemStartAt: item.childAsrItemStartAt,
      childAsrItemEndAt: item.childAsrItemEndAt,
      ...(item.speakerProvisional ? { speakerProvisional: true } : {}),
      ...(item.speakerRevision === undefined ? {} : { speakerRevision: item.speakerRevision }),
    }
    return {
      ...(item.privateViewVersion===undefined?{}:{privateViewVersion:item.privateViewVersion}),
      itemId: item.itemId,
      recordingBelongsToViewer: item.recordingBelongsToViewer === true,
      itemRef: this.sealRecordingRefWithKey('arkme-recording-item-v1', payload, refKey),
      ...(item.transcriptSource !== 'system' || !item.searchVersion && (item.textStartOffset !== 0 || item.textEndOffset !== item.textTotalLength) ? {} : {
        searchIdentityHash: recordingSearchIdentityHash({sessionId:item.sessionId,childId:item.childId,itemIndex:item.asrItemIndex,transcriptSource:item.transcriptSource}),
        searchVersion: item.searchVersion ?? recordingSearchVersion(item),
      }),
      transcriptSource: item.transcriptSource,
      sessionKey: this.recordingSessionKey(viewerUserId, item.sessionId, refKey),
      ...(item.sessionStartAtMillis === undefined ? {} : { sessionStartAtMillis: item.sessionStartAtMillis }),
      ...(originKey ? { originKey } : {}),
      ...(originFileName ? { originFileName } : {}),
      startAtMillis: item.startAtMillis,
      endAtMillis: item.endAtMillis,
      speakerNumber: item.speakerNumber,
      speakerKey: createHmac('sha256', refKey).update(`speaker:${item.speakerDisplayIdentity}`).digest('base64url'),
      ...(item.formalSpeakerId === '' ? {} : { assignedSpeakerOptionKey: this.recordingSpeakerOptionKey(speakerRefKey, viewerUserId, 'speaker', item.speakerReference) }),
      speakerColorIndex: item.speakerColorIndex,
      speakerLabel: item.speakerLabel,
      ...(item.speakerAvatarRef === undefined ? {} : { speakerAvatarRef: item.speakerAvatarRef }),
      ...(item.speakerProvisional ? { speakerProvisional: true } : {}),
      canBindSpeaker: !item.speakerProvisional && item.speakerReference !== '',
      ...(item.soundSource === undefined ? {} : { soundSource: item.soundSource }),
      ...(item.containsPlayback ? { containsPlayback: true } : {}),
      isSelf: item.isSelf,
      isBackground: item.isBackground,
      text: item.text,
      textStartOffset: item.textStartOffset, textEndOffset: item.textEndOffset, textTotalLength: item.textTotalLength,
    }
  }

  private recordingSessionKey(viewerUserId: number, sessionId: string, refKey: Buffer): string {
    return createHmac('sha256', refKey).update(`recording-session:${String(viewerUserId)}:${sessionId}`).digest('base64url')
  }

  private recordingToolTranscriptItem(item: ArkmeRecordingPrivateTranscriptItem): ArkmeRecordingTranscriptItem {
    return {
      itemId: item.itemId,
      sessionId: item.sessionId,
      childId: item.childId,
      asrItemIndex: item.asrItemIndex,
      transcriptSource: item.transcriptSource,
      startAtMillis: item.startAtMillis,
      endAtMillis: item.endAtMillis,
      speakerNumber: item.speakerNumber,
      speakerColorIndex: item.speakerColorIndex,
      speakerLabel: item.speakerLabel,
      ...(item.speakerAvatarRef === undefined ? {} : { speakerAvatarRef: item.speakerAvatarRef }),
      isSelf: item.isSelf,
      isBackground: item.isBackground,
      text: item.text,
      ...(item.soundSource === undefined ? {} : { soundSource: item.soundSource }),
      ...(item.containsPlayback ? { containsPlayback: true } : {}),
    }
  }

  private sealRecordingRefWithKey(prefix: string, payload: object, key: Buffer): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
    return `${prefix}.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`
  }

  private async ensureRecordingSession(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换，请重新选择录音', false, 403)
    }
  }

  private itemView(item: RecordingItemRefPayload): RecordingReadView {
    return { recording_uid: item.sessionId, revision: item.revision, source: item.transcriptSource === 'system' ? 'primary' : 'enhanced' }
  }

  private itemLocator(item: RecordingCorrectionItemRefPayload): RecordingPlaybackLocator {
    return { child_id: item.childId, ordinal: item.asrItemIndex, source: item.transcriptSource === 'system' ? 'primary' : 'enhanced' }
  }

  private async completeRecordingRows(date: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingPrivateTranscriptItem[]> {
    const start = window ? new Date(window.dateStamp) : this.recordingDayStart(date)
    const end = new Date(start); if (window) end.setTime(window.endStamp); else end.setDate(end.getDate() + 1)
    const page = await this.readOwner.completeDay({ startAt: Math.max(0, start.getTime()), endAt: end.getTime() }, source === 'system' ? 'primary' : 'enhanced', session, signal)
    return (await this.ownerTranscriptSection(page, source, session, signal)).items
  }

  private async currentRecordingSpeakerItems(item: RecordingItemRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, _fresh = true): Promise<ArkmeRecordingPrivateTranscriptItem[]> {
    const rows = await this.completeRecordingRows(item.dateStamp, item.transcriptSource, session, signal, item.window)
    const selected = rows.find(row => row.sessionId === item.sessionId && row.childId === item.childId && row.asrItemIndex === item.asrItemIndex)
    if (!selected || selected.readView.revision !== item.revision || selected.speakerIdentity !== item.speakerIdentity || selected.formalSpeakerId !== item.formalSpeakerId)
      throw new ArkmePluginError('recording-speaker-conflict', '说话人信息已变化，请刷新后重试', true, 409)
    if (selected.speakerProvisional === true)
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    return rows
  }

  private sameRecordingSpeakerMutationTarget(candidate: ArkmeRecordingPrivateTranscriptItem, selected: RecordingItemRefPayload): boolean {
    return candidate.speakerIdentity === selected.speakerIdentity && candidate.transcriptSource === selected.transcriptSource
  }

  async privateTranscriptSource(sessionRef:string){const item=await this.openRecordingImportSessionRef(sessionRef);return {kind:'recording' as const,source_uid:item.sessionId}}
  async validatePrivateTranscriptImport(itemRef:string,scope:string,id:string){
    const item=await this.openRecordingItemRef(itemRef)
    const expected=createHash('sha256').update(`${item.viewerUserId}:${item.sessionId}:${item.childId}:${item.transcriptSource==='system'?'primary':'enhanced'}:${item.asrItemIndex}`).digest('base64url')
    if(scope!==`recording:${item.dateStamp}`||id!==expected)throw new ArkmePluginError('transcript-import-source-invalid','本机更正与所选录音片段不一致，原数据已保留',false,400)
  }
  async privateTranscriptTarget(itemRef:string):Promise<import('../transcript-view-contract.js').TranscriptViewTarget> {
    const item=await this.openRecordingItemRef(itemRef)
    return {kind:'recording',source_uid:item.sessionId,segment_uid:`${item.childId}:${item.transcriptSource==='system'?'primary':'enhanced'}:${item.asrItemIndex}`}
  }
  async excerptSource(itemRef:string):Promise<Extract<import('../record-excerpt.js').RecordExcerptSource,{kind:'recording_segment'}>>{
    const item=await this.openRecordingItemRef(itemRef)
    return {kind:'recording_segment',recording_uid:item.sessionId,segment_uid:JSON.stringify([item.childId,item.asrItemIndex,item.transcriptSource,item.dateStamp,item.startAtMillis,item.endAtMillis,item.window??null])}
  }
  async prepareExcerptSelection(itemRef:string,quote:SelectedTextNoteQuote,signal?:AbortSignal) {
    const item=await this.openRecordingItemRef(itemRef),source=await this.excerptSource(itemRef)
    if(!quote.sourceSelection)return {source}
    const original=await this.excerptOriginal(item.sessionId,source.segment_uid!,signal)
    const fullDigest=createHash('sha256').update(quoteSourceContent({textContent:original.text,textFormat:'plain'})).digest('hex')
    if(quote.sourceSelection.source_digest===fullDigest)matchExcerptOriginal(original,quote)
    const selection=quote.sourceSelection.source_digest===fullDigest?quote.sourceSelection
      :rebaseExcerptSelection(original.text,item.textStartOffset??-1,item.textEndOffset??-1,quote)
    return {source,sourceSelection:selection}
  }
  async excerptOriginal(recordingUid:string,segmentUid:string,signal?:AbortSignal):Promise<import('../record-excerpt.js').RecordExcerptOriginal> {
    let key:unknown;try{key=JSON.parse(segmentUid)}catch{throw new ArkmePluginError('excerpt-source-unavailable','录音缺少精确来源位置',false,404)}
    if(!Array.isArray(key)||key.length!==7||typeof key[0]!=='string'||!Number.isSafeInteger(key[1])||!['system','doubao'].includes(key[2])||![key[3],key[4],key[5]].every(Number.isSafeInteger)||key[5]<=key[4])throw new ArkmePluginError('excerpt-source-unavailable','录音缺少精确来源位置',false,404)
    const window=key[6]===null?undefined:key[6] as ArkmeRecordingWindow;this.validateRecordingWindow(window)
    const session=await this.runtime.requireSession(),scoped=signal?AbortSignal.any([signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)
    let cursor='',revision='',text='',offset=0,previousIndex=-1,previousEnd=-1
    // Read only the selected clip's interval; retain its text, never an entire day.
    do {
      const page=await this.readOwner.transcript(recordingUid,key[2]==='system'?'primary':'enhanced',{startAt:key[4],endAt:key[5]},session,{cursor,revision,limit:100},scoped)
      revision=page.revision
      for(const item of page.items){
        if(item.index<previousIndex||item.index===previousIndex&&item.textStart!==previousEnd)throw new ArkmePluginError('excerpt-source-unavailable','录音分页位置无效',false,502)
        previousIndex=item.index;previousEnd=item.textEnd
        if(item.locator.child_id!==key[0]||item.locator.ordinal!==key[1]||item.startAt!==key[4]||item.endAt!==key[5])continue
        if(item.textStart!==offset)throw new ArkmePluginError('excerpt-source-unavailable','原转写已变化，请重新打开',false,409)
        text+=item.text;offset=item.textEnd
        if(Buffer.byteLength(text,'utf8')>512*1024)throw new ArkmePluginError('excerpt-source-too-large','原文过长，请在来源录音查看',false,413)
        if(offset===item.textTotal){await this.ensureRecordingSession(session,scoped);return {title:'录音原文',text,at:item.startAt}}
      }
      cursor=page.nextCursor
    }while(cursor!=='')
    throw new ArkmePluginError('excerpt-source-unavailable','原转写已删除或无权查看',false,404)
  }
  private async openRecordingCorrectionItemRef(itemRef: string): Promise<RecordingCorrectionItemRefPayload> {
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

  private async openRecordingItemRef(itemRef: string): Promise<RecordingItemRefPayload> {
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

  private async openRecordingSpeakerRef(speakerRef: string): Promise<RecordingSpeakerRefPayload> {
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

  private async recordingSpeakerIdForUser(
    userId: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string> {
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-speaker-ls', {}, session, signal,
    )
    for (const raw of listValue(data.spk_ls)) {
      const speaker = objectValue(raw)
      if (positiveUserId(speaker.ref_usr_id ?? speaker.ref_user_id ?? speaker.user_id) !== userId) continue
      const speakerId = stringValue(speaker.speaker_id ?? speaker.id ?? speaker.spk_id).trim()
      if (speakerId !== '') return speakerId
    }
    return ''
  }

  private async currentRecordingSpeakerUser(
    userId: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ label: string }> {
    if (this.userCandidates === undefined) {
      throw new ArkmePluginError('recording-speaker-user-unavailable', 'Arkme 用户候选当前不可用，请刷新后重试', true, 503)
    }
    const candidate = (await this.userCandidates.listRecordingSpeakerUsers(session, signal))
      .find(value => value.userId === userId)
    const label = candidate?.label.trim() ?? ''
    if (label === '') {
      throw new ArkmePluginError('recording-speaker-user-unavailable', '该 Arkme 用户已不可用，请刷新后重试', true, 409)
    }
    return { label }
  }

  private async recordingSpeakerNameExists(
    name: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const normalized = name.trim().toLocaleLowerCase('zh-CN')
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-speaker-ls', {}, session, signal,
    )
    return listValue(data.spk_ls).some(raw => {
      const speaker = objectValue(raw)
      const label = stringValue(
        speaker.nick_name ?? speaker.nickname ?? speaker.display_name ?? speaker.name,
      ).trim().toLocaleLowerCase('zh-CN')
      return label === normalized
    })
  }

  private async openRecordingRef(prefix: string, ref: string): Promise<Record<string, unknown>> {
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

  private recordingOriginBinding(viewerUserId: number): RecordingOriginBinding {
    return { viewerUserId, environment: this.runtime.config.environment }
  }

  private async recordingOriginRefKey(): Promise<Buffer> {
    return this.recordingRefKey('arkme-recording-origin-v1')
  }

  private async recordingRefKey(prefix: string): Promise<Buffer> {
    return createHash('sha256')
      .update(await this.runtime.stateStore.uniqueCode())
      .update(`\0${prefix}`)
      .digest()
  }

  private async recordingSpeakerProfiles(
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


  private recordingDayStart(dateStamp: number): Date {
    const date = Math.trunc(dateStamp)
    const dayStart = new Date(date)
    if (!isRecordingLocalDateOnOrAfterMinimum(date) || dayStart.getTime() !== date
      || dayStart.getHours() !== 0 || dayStart.getMinutes() !== 0
      || dayStart.getSeconds() !== 0 || dayStart.getMilliseconds() !== 0) {
      throw new ArkmePluginError('recording-date-invalid', '录音日期必须是本地零点', false)
    }
    return dayStart
  }

  private recordingVersionSection(
    items: ArkmeRecordingVersion[],
  ): ArkmeRecordingSection<ArkmeRecordingVersion> {
    if (items[0]?.status === 'processing') {
      return { state: 'processing', items, message: '内容仍在生成' }
    }
    if (items[0]?.status === 'failed') {
      return { state: 'failed', items, message: '最近一次生成失败' }
    }
    if (items.some(item => item.selectable)) return { state: 'ready', items, message: '' }
    return { state: 'empty', items, message: '暂无已生成内容' }
  }
}
