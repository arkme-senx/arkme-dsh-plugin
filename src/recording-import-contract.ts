import { recordingStrategy, type RecordingStrategy } from './recording-strategy-contract.js'
import { recordingImportDeadline, RECORDING_IMPORT_RECOVERY_MILLIS, type RecordingImportBatch } from './recording-workflow-contract.js'
import {
  MAX_RECORDING_IMPORT_BYTES,
  MAX_RECORDING_IMPORT_DURATION_MILLIS,
  type PublicRecordingImportJob,
  type PublicRecordingImportCurrentItem,
  type PublicRecordingImportCurrentSnapshot,
  type PublicRecordingImportOwnerTask,
  type PublicRecordingImportHistoryItem,
  type PublicRecordingImportHistoryPage,
  type PublicRecordingImportProgress,
  type RecordingImportDisplayStatus,
  type RecordingImportPhase,
} from './recording-import-shared.js'

export { MAX_RECORDING_IMPORT_BYTES, MAX_RECORDING_IMPORT_DURATION_MILLIS }
export type {
  PublicRecordingImportJob,
  PublicRecordingImportCurrentItem,
  PublicRecordingImportCurrentSnapshot,
  PublicRecordingImportOwnerTask,
  PublicRecordingImportHistoryItem,
  PublicRecordingImportHistoryPage,
  PublicRecordingImportProgress,
  RecordingImportDisplayStatus,
  RecordingImportPhase,
}

export function validRecordingImportTaskId(value: unknown, now = Date.now()): value is string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) return false
  const created = Number.parseInt(value.slice(0, 8) + value.slice(9, 13), 16)
  return created <= now + 5 * 60_000 && created >= now - RECORDING_IMPORT_RECOVERY_MILLIS
}

export interface RecordingFileImportInput {
  /** Archive timezone; timestamps are already absolute UTC. SDK default is UTC. */
  timeZone?: string
  strategy?: RecordingStrategy
  fileRef: string
  startAtMillis: number
  ownership: 'self' | 'other'
  sourceTag?: string
}

export interface RecordingDirectoryCandidate { fileName: string; startAtMillis: number }
export interface RecordingDirectoryUploadedSession {
  sessionId: string
  fileName: string
  fileSize: number
  startAtMillis: number
  durationMillis: number
  belongUserId: number
  hasFinishedUpload: boolean
}
export type RecordingImportIdentity = Pick<RecordingImportJob, 'userId' | 'fileName' | 'fileSize' | 'sha256' | 'startAtMillis' | 'belongUserId' | 'strategy' | 'sourceTag'>
export interface RecordingDirectorySnapshot {
  local: Array<{ identity: RecordingImportIdentity; task: PublicRecordingImportJob }>
  existingFileNames: string[]
  owner: RecordingDirectoryUploadedSession[]
}

export interface RecordingDirectoryEntry {
  relativePath: string
  fileName: string
  fileSize: number
  sourceSnapshot: string
}
export interface RecordingDirectorySelection {
  files: RecordingDirectoryEntry[]
  skipped: number
}
export interface RecordingDirectorySource extends RecordingImportSource {
  scan(directoryPath: string, recursive: boolean, signal?: AbortSignal): Promise<RecordingDirectorySelection>
  probe(file: RecordingDirectoryEntry, signal?: AbortSignal): Promise<{ durationMillis: number }>
  stage(file: RecordingDirectoryEntry, signal?: AbortSignal): Promise<{ sourceHandle: string; sha256: string; mimeType: string }>
}

export interface RecordingImportOwnerSession {
  hasFailedChildren?: boolean
  delivery?: import('./recording-delivery.js').RecordingDelivery
  origin?: import('./recording-origin.js').RawAudioRecordingOrigin
  sessionId: string
  ownership: 'self' | 'other'
  fileName: string
  fileSize: number
  parsedSize: number
  durationMillis: number
  startAtMillis: number
  endAtMillis: number
  createdAtMillis: number
  updatedAtMillis: number
  hasFinishedUpload: boolean
}

export type RecordingImportBusinessState =
  | 'syncing'
  | 'incomplete'
  | 'processing'
  | 'quota_paused'
  | 'partial'
  | 'failed'
  | 'completed'

export interface RecordingImportBusinessStatus {
  state: RecordingImportBusinessState
  progressPercent?: number
}

export interface RecordingImportOwnerProgress {
  serviceUnavailable?: boolean
  pausedCount?: number
  completedCount?: number
  businessStatus?: RecordingImportBusinessStatus
  displayStatus?: Extract<RecordingImportDisplayStatus,
    'processing' | 'speaker-waiting' | 'speaker-recognizing' | 'transcript-waiting' | 'transcribing' | 'completed' | 'partial' | 'failed' | 'unavailable'>
  importProgress?: PublicRecordingImportProgress
}

export interface RecordingImportOwnerTaskSnapshot {
  session: RecordingImportOwnerSession
  processingCompleted: boolean
  progress?: RecordingImportOwnerProgress
}

export interface RecordingImportOwnerGateway {
  findDirectoryImportSessions(input: {
    viewerUserId: number
    fileNames: readonly string[]
    fromMillis: number
    toMillis: number
    signal?: AbortSignal
  }): Promise<RecordingDirectoryUploadedSession[]>

  findExistingFileNames(input: {
    viewerUserId: number
    fileNames: readonly string[]
    signal?: AbortSignal
  }): Promise<string[]>
  listOwnerTasks(input: {
    includeLongRecordings?: boolean
    viewerUserId: number
    scope: 'active' | 'completed'
    toMillis: number
    limit: number
    offset: number
    signal?: AbortSignal
  }): Promise<{
    tasks: RecordingImportOwnerTaskSnapshot[]
    nextOffset?: number
    total?: number
    hasMore: boolean
  }>
  loadOwnerSession(input: {
    viewerUserId: number
    sessionId: string
    signal?: AbortSignal
  }): Promise<RecordingImportOwnerSession>
  loadOwnerProgressForSession?(input: {
    viewerUserId: number
    sessionIds: readonly string[]
    signal?: AbortSignal
    lane?: 'interactive-read' | 'background-read'
  }): Promise<Map<string, RecordingImportOwnerProgress>>
  updateOwnerSessionStart(input: {
    viewerUserId: number
    sessionId: string
    startAtMillis: number
    timeZone?: string
    signal?: AbortSignal
  }): Promise<void>
  updateOwnerSessionOwnership(input: {
    viewerUserId: number
    sessionId: string
    belongUserId: number
    signal?: AbortSignal
  }): Promise<void>
  deleteOwnerSession(input: {
    viewerUserId: number
    sessionId: string
    signal?: AbortSignal
  }): Promise<void>
}

export type RecordingImportFileKind = 'wav' | 'mp3' | 'm4a'
/** Zero preserves compatibility for restored jobs and callers which predate source classification. */
export type RecordingImportRecordingKind = 0 | 1 | 3

export interface RecordingImportJob {
  timeZone?: string
  clientTaskId?: string
  createRequestUID?: string
  batch?: RecordingImportBatch
  jobId: string
  userId: number
  revision: number
  phase: RecordingImportPhase
  fileName: string
  mimeType: string
  fileSize: number
  durationMillis: number
  sha256: string
  startAtMillis: number
  belongUserId: number
  strategy?: RecordingStrategy
  recordingKind: RecordingImportRecordingKind
  sourceTag?: string
  remoteClient?: boolean
  sourceHandle: string
  uploadedBytes: number
  createdAtMillis: number
  updatedAtMillis: number
  sessionId?: string | undefined
  childId?: string | undefined
  childFinished?: boolean | undefined
  errorCode?: string | undefined
  errorMessage?: string | undefined
  retryable?: boolean | undefined
  failedFromPhase?: Exclude<RecordingImportPhase, 'failed' | 'cancelled' | 'accepted'> | undefined
  uploadCheckpoint?: Record<string, unknown> | undefined
}

export type RecordingImportAdmission =
  | { kind: 'inserted'; job: RecordingImportJob }
  | { kind: 'existing'; job: RecordingImportJob }
  | { kind: 'duplicate-file-name' }

export function isRecordingImportDuplicateRejection(job: RecordingImportJob): boolean {
  return job.phase === 'failed' && job.failedFromPhase === 'prepared'
    && job.errorCode === 'recording-import-duplicate' && job.retryable === false
    && job.sessionId === undefined && job.childId === undefined && job.childFinished !== true
    && job.uploadedBytes === 0 && job.uploadCheckpoint === undefined
}

export function isUnresolvedRecordingImportJob(job: RecordingImportJob): boolean {
  return job.phase !== 'accepted' && job.phase !== 'cancelled' && !isRecordingImportDuplicateRejection(job)
}

export interface RecordingImportSource {
  inspect(
    sourceHandle: string,
    metadata: { fileName: string; mimeType: string; fileSize: number },
  ): Promise<{ kind: RecordingImportFileKind; durationMillis: number }>
  discard(sourceHandle: string): Promise<void>
}

export function sameRecordingImportIdentity(
  left: RecordingImportIdentity,
  right: RecordingImportIdentity,
): boolean {
  return left.userId === right.userId
    && left.fileName === right.fileName
    && left.fileSize === right.fileSize
    && left.sha256 === right.sha256
    && left.startAtMillis === right.startAtMillis
    && left.belongUserId === right.belongUserId
    && recordingStrategy(left.strategy) === recordingStrategy(right.strategy)
    && (left.sourceTag ?? '') === (right.sourceTag ?? '')
}

export class RecordingImportContractError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'RecordingImportContractError'
  }
}

const MIME_BY_KIND: Readonly<Record<RecordingImportFileKind, ReadonlySet<string>>> = {
  wav: new Set(['audio/wav', 'audio/x-wav']),
  mp3: new Set(['audio/mpeg', 'audio/mp3']),
  m4a: new Set(['audio/mp4', 'audio/x-m4a', 'audio/m4a']),
}

const GENERIC_RECORDING_MIME_TYPES = new Set(['', 'application/octet-stream'])

const NEXT_PHASES: Readonly<Record<RecordingImportPhase, ReadonlySet<RecordingImportPhase>>> = {
  prepared: new Set(['uploading', 'failed', 'cancelled']),
  uploading: new Set(['finalizing', 'failed', 'cancelled']),
  finalizing: new Set(['accepted', 'failed', 'cancelled']),
  accepted: new Set(),
  failed: new Set(['prepared', 'uploading', 'finalizing', 'cancelled']),
  cancelled: new Set(),
}

export function recordingImportFileKind(input: {
  fileName: string
  mimeType: string
  fileSize: number
  durationMillis: number
}): RecordingImportFileKind {
  if (!Number.isSafeInteger(input.fileSize) || input.fileSize <= 0) {
    throw new RecordingImportContractError('recording-import-size-invalid', '录音文件大小无效')
  }
  if (input.fileSize > MAX_RECORDING_IMPORT_BYTES) {
    throw new RecordingImportContractError('recording-import-size-exceeded', '录音文件不能超过 1 GiB')
  }
  if (!Number.isFinite(input.durationMillis) || input.durationMillis <= 0) {
    throw new RecordingImportContractError('recording-import-duration-invalid', '录音时长无效')
  }
  if (input.durationMillis > MAX_RECORDING_IMPORT_DURATION_MILLIS) {
    throw new RecordingImportContractError('recording-import-duration-exceeded', '录音时长不能超过 10 小时')
  }

  const extension = input.fileName.trim().toLowerCase().match(/\.([^.]+)$/)?.[1]
  if (extension !== 'wav' && extension !== 'mp3' && extension !== 'm4a') {
    throw new RecordingImportContractError('recording-import-format-unsupported', '仅支持 WAV、MP3 和 M4A 录音')
  }
  const mimeType = input.mimeType.trim().toLowerCase()
  if (!GENERIC_RECORDING_MIME_TYPES.has(mimeType) && !MIME_BY_KIND[extension].has(mimeType)) {
    throw new RecordingImportContractError('recording-import-format-mismatch', '录音格式与文件内容不一致')
  }
  return extension
}

export function recordingImportCanonicalMimeType(kind: RecordingImportFileKind): string {
  switch (kind) {
    case 'wav': return 'audio/wav'
    case 'mp3': return 'audio/mpeg'
    case 'm4a': return 'audio/mp4'
  }
}

export function advanceRecordingImportJob(
  current: RecordingImportJob,
  input: {
    expectedRevision: number
    phase: RecordingImportPhase
    nowMillis: number
  } & Partial<Pick<RecordingImportJob,
    'uploadedBytes' | 'sessionId' | 'childId' | 'childFinished' | 'errorCode' | 'errorMessage' | 'retryable'>>,
): RecordingImportJob {
  if (current.revision !== input.expectedRevision) {
    throw new RecordingImportContractError('recording-import-revision-conflict', '任务状态已变化，请刷新后重试', true)
  }
  if (!NEXT_PHASES[current.phase].has(input.phase)) {
    throw new RecordingImportContractError(
      'recording-import-phase-invalid',
      `不允许从 ${current.phase} 进入 ${input.phase}`,
    )
  }
  const { expectedRevision: _expectedRevision, nowMillis, ...updates } = input
  return {
    ...current,
    ...updates,
    revision: current.revision + 1,
    updatedAtMillis: nowMillis,
  }
}

export function toPublicRecordingImportJob(
  job: RecordingImportJob,
  importRef: string,
): PublicRecordingImportJob {
  const progress = job.fileSize <= 0 ? 0 : Math.min(1, Math.max(0, job.uploadedBytes / job.fileSize))
  const status = job.phase === 'prepared' ? 'waiting'
    : job.phase === 'uploading' ? 'uploading'
      : job.phase === 'finalizing' ? 'processing'
        : job.phase === 'accepted' ? 'accepted'
        : job.phase === 'failed' ? (job.errorCode === 'recording_storage_exhausted' ? 'paused' : 'failed')
          : 'cancelled'
  const statusDetail = job.phase === 'prepared' ? '排队中'
    : job.phase === 'uploading' ? '上传中'
      : job.phase === 'finalizing' ? '处理中'
        : job.phase === 'accepted' ? 'Audio 已接收'
        : job.phase === 'failed' ? (job.errorMessage?.trim() || '导入失败')
          : '已取消'
  return {
    kind: 'local',
    ...(job.batch ? { batch: { ...job.batch } } : {}),
    importRef,
    revision: job.revision,
    phase: job.phase,
    ownership: job.belongUserId === job.userId ? 'self' : 'other',
    fileName: job.fileName,
    fileSize: job.fileSize,
    durationMillis: job.durationMillis,
    startAtMillis: job.startAtMillis,
    endAtMillis: job.startAtMillis + job.durationMillis,
    ...(job.sourceTag === undefined ? {} : { sourceTag: job.sourceTag }),
    progress,
    status,
    statusDetail,
    createdAtMillis: job.createdAtMillis,
    updatedAtMillis: job.updatedAtMillis,
    ...(job.errorCode === undefined ? {} : { errorCode: job.errorCode }),
    ...(job.errorMessage === undefined ? {} : { errorMessage: job.errorMessage }),
    ...(job.retryable === undefined ? {} : { retryable: job.retryable }),
  }
}

/** Applied before a new transfer/recovery attempt; already-uploaded finalization remains safe. */
export function assertRecordingImportBatchActive(batch: RecordingImportBatch | undefined, now = Date.now()): void {
  if (!batch) return
  const deadline = recordingImportDeadline(batch.batchId)
  if (deadline === undefined || deadline - RECORDING_IMPORT_RECOVERY_MILLIS > now + 300_000) {
    throw new RecordingImportContractError('recording-import-batch-invalid', '导入批次无效，请检查设备时间后重新导入')
  }
  if (now >= deadline) throw new RecordingImportContractError('recording-import-expired', '本批次的 30 天续传期限已到；已有录音仍保留，请只重新导入未上传的文件')
}
