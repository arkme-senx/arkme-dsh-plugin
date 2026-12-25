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


import {
  RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE,
  RECORDING_IMPORT_MAX_RETRY_ATTEMPTS,
  RECORDING_IMPORT_SESSION_REF_PREFIX,
  RECORDING_IMPORT_UPLOAD_CONCURRENCY,
  RECORDING_IMPORT_VISIBLE_LIMIT,
  RecordingSharedContext,
  listValue,
  numberValue,
  recordingImportErrorCode,
  safeFailureMessage,
} from './shared.js'

export interface RecordingImportHooks {
  projectRecordingImportHistoryItem(
    task: RecordingImportOwnerTaskSnapshot,
    viewerUserId?: number,
    ownerRefKey?: Buffer,
    originSealer?: RecordingOriginSealer,
  ): Promise<PublicRecordingImportHistoryItem>
}

/** Single owner for import admission, durable queue, retries, task outbox sync, and session mutations. */
export class RecordingImportOrchestrator {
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

  constructor(
    private readonly shared: RecordingSharedContext,
    private readonly hooks: RecordingImportHooks,
    recordingImportGateway: RecordingImportGateway,
  ) {
    const runtime = shared.runtime
    this.recordingImports = new RecordingImportCoordinator(
      {
        getRecordingImportJob: (userId, jobId) => runtime.stateStore.getRecordingImportJob(userId, jobId),
        replaceRecordingImportJob: async (userId, job, revision, signal) => {
          const replaced = await runtime.stateStore.replaceRecordingImportJob(userId, job, revision, signal)
          if (replaced && this.taskOutboxes.has(userId)) void this.syncImportTasks(userId, this.taskSyncAbort.signal).catch(() => undefined)
          return replaced
        },
      },
      recordingImportGateway,
      shared.recordingImportSource,
      async () => (await runtime.requireSession()).userId,
    )
  }

  clearAccountState(): void {
    this.stopTaskSync()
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
    for (const timer of this.importRetryTimers.values()) clearTimeout(timer)
    this.importRetryTimers.clear()
    this.importRetryAttempts.clear()
    for (const run of this.importRuns.values()) run.controller.abort()
  }

  async recordingImportUserId(): Promise<number> {
    this.shared.assertWorkbenchEnabled()
    return (await this.shared.runtime.requireSession()).userId
  }

  async recordingImportPreflight(fileNames: string[], signal?: AbortSignal): Promise<{ duplicateFileNames: string[] }> {
    this.shared.assertWorkbenchEnabled()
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
    const session = await this.shared.runtime.requireSession()
    const unresolvedLocalFileNameKeys = new Set(
      (await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId))
        .filter(isUnresolvedRecordingImportJob)
        .map(job => recordingImportFileNameKey(job.fileName)),
    )
    const audioOwnerFileNameKeys = new Set<string>()
    for (const value of await this.shared.recordingImportOwnerGateway.findExistingFileNames({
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
    this.shared.assertWorkbenchEnabled()
    signal?.throwIfAborted()
    const session = await this.requireRecordingImportSession(expectedUserId)
    const jobs = (await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId))
      .filter(isUnresolvedRecordingImportJob)
    const existingFileNames = candidates.length === 0 ? [] : await this.shared.recordingImportOwnerGateway.findExistingFileNames({
      viewerUserId: session.userId, fileNames: candidates.map(file => file.fileName),
      ...(signal === undefined ? {} : { signal }),
    })
    const existingKeys = new Set(existingFileNames.map(recordingImportFileNameKey))
    const duplicates = candidates.filter(file => existingKeys.has(recordingImportFileNameKey(file.fileName)))
    const owner = duplicates.length === 0 ? [] : await this.shared.recordingImportOwnerGateway.findDirectoryImportSessions({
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
    this.shared.assertWorkbenchEnabled()
    const session = await this.requireRecordingImportSession(expectedUserId)
    const job = (await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId)).find(row => row.clientTaskId === taskId)
    return job ? toPublicRecordingImportJob(job, await this.recordingImportRef(job)) : null
  }

  async registerRecordingImportStrategies(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> {
    this.shared.assertWorkbenchEnabled()
    await this.requireRecordingImportSession(expectedUserId)
    if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > 10_000
      || tasks.some(task => !task || !validRecordingImportTaskId(task.taskId) || typeof task.strategy !== 'string' || task.strategy === '')
      || new Set(tasks.map(task => task.taskId)).size !== tasks.length) {
      throw new ArkmePluginError('recording-import-task-invalid', '录音导入任务或策略无效', false, 400)
    }
    const registrations = tasks.map(task => ({ taskId: task.taskId as string, strategy: recordingStrategy(task.strategy) }))
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(expectedUserId)
    for (const task of registrations) {
      const receipt = jobs.find(job => job.clientTaskId === task.taskId)
      if (receipt && recordingStrategy(receipt.strategy) !== task.strategy) {
        throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的处理策略已固定，请保留原策略重试', false, 409)
      }
    }
    if (!this.shared.runtime.stateStore.recordingImportStrategies) throw new ArkmePluginError('recording-import-strategy-unavailable', '录音导入策略暂不可保存，请重试', true, 503)
    await this.requireRecordingImportSession(expectedUserId)
    signal?.throwIfAborted()
    await this.shared.runtime.stateStore.recordingImportStrategies(`${this.shared.runtime.config.environment}:${expectedUserId}`, registrations, signal)
    await this.requireRecordingImportSession(expectedUserId)
  }

  async registerRecordingImportSourceTags(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> {
    this.shared.assertWorkbenchEnabled()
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
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(expectedUserId)
    for (const task of registrations) {
      const receipt = jobs.find(job => job.clientTaskId === task.taskId)
      if (receipt && (receipt.sourceTag ?? '') !== task.sourceTag) {
        throw new ArkmePluginError('recording-import-task-conflict', '此导入任务的来源备注已固定，请保留原备注重试', false, 409)
      }
    }
    if (!this.shared.runtime.stateStore.recordingImportSourceTags) {
      throw new ArkmePluginError('recording-source-tag-unavailable', '录音来源备注暂不可保存，请重试', true, 503)
    }
    await this.requireRecordingImportSession(expectedUserId)
    signal?.throwIfAborted()
    try {
      await this.shared.runtime.stateStore.recordingImportSourceTags(`${this.shared.runtime.config.environment}:${expectedUserId}`, registrations, signal)
    } catch (error) {
      if (error instanceof RecordingImportContractError) {
        throw new ArkmePluginError(error.code, error.message, error.retryable, error.code.endsWith('-conflict') ? 409 : 400)
      }
      throw error
    }
    await this.requireRecordingImportSession(expectedUserId)
  }

  stopTaskSync(): void {
    clearInterval(this.taskSyncTimer)
    this.taskSyncTimer = undefined
    this.taskSyncAbort.abort()
    this.taskSyncAbort = new AbortController()
    this.taskOutboxes.clear()
    this.taskSupport.clear()
  }

  taskOutbox(userId: number): ImportTaskOutbox | undefined {
    if (this.importDisposed) return undefined
    const store = this.shared.runtime.stateStore
    if (!store.importTasks) return undefined
    let outbox = this.taskOutboxes.get(userId)
    if (!outbox) {
      outbox = new ImportTaskOutbox({ importTasks: store.importTasks.bind(store) }, `${this.shared.runtime.config.environment}:${userId}`,
        async (path, body, signal) => {
          const session = await this.requireRecordingImportSession(userId)
          return this.shared.runtime.authenticatedAudioPost(path, body as Record<string, unknown>, session, signal, { lane: 'write', bypassCache: true })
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
    const job = (await this.shared.runtime.stateStore.listRecordingImportJobs(expectedUserId)).find(job => job.clientTaskId === taskId)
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
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(expectedUserId)
    const job = jobs.find(job => job.clientTaskId === taskId)
    if (job && !['accepted', 'cancelled'].includes(job.phase)) {
      await this.cancelRecordingImport(await this.recordingImportRef(job), job.revision)
    } else if (job?.phase === 'accepted') {
      throw new Error('录音已交给云端处理，请从录音列表删除')
    }
    ownerSignal.throwIfAborted()
    if (validRecordingImportTaskId(taskId)) {
      await this.shared.runtime.stateStore.recordingImportSourceTags?.(
        `${this.shared.runtime.config.environment}:${expectedUserId}`,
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
      capability = await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/import-batches/capabilities', {}, session, ownerSignal, { bypassCache: true })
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

  async syncImportTasks(userId: number, signal: AbortSignal, heartbeat = false): Promise<void> {
    if (signal.aborted || this.importDisposed || this.taskSupport.get(userId) === false) return
    const outbox = this.taskOutbox(userId)
    if (!outbox) return
    if (this.taskSupport.get(userId) !== true) {
      const session = await this.requireRecordingImportSession(userId)
      const capability = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/import-batches/capabilities', {}, session, signal, { bypassCache: true })
      const supported = capability.import_tasks_supported === true && capability.import_tasks_contract_version === 1
      this.taskSupport.set(userId, supported)
      if (!supported) return
    }
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(userId)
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
    this.shared.assertWorkbenchEnabled()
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
    const currentJobs = await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId)
    const receipt = metadata.clientTaskId ? currentJobs.find(job => job.clientTaskId === metadata.clientTaskId) : undefined
    const registeredStrategy: RecordingStrategy | undefined = metadata.clientTaskId && this.shared.runtime.stateStore.recordingImportStrategies
      ? (await this.shared.runtime.stateStore.recordingImportStrategies(`${this.shared.runtime.config.environment}:${expectedUserId}`, [{ taskId: metadata.clientTaskId }], signal))[metadata.clientTaskId]
      : undefined
    const registeredSourceTag: string | undefined = metadata.clientTaskId && this.shared.runtime.stateStore.recordingImportSourceTags
      ? (await this.shared.runtime.stateStore.recordingImportSourceTags(`${this.shared.runtime.config.environment}:${expectedUserId}`, [{ taskId: metadata.clientTaskId }], signal))[metadata.clientTaskId]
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
      await this.shared.recordingImportSource.discard(sourceHandle).catch(() => undefined)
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
    const probe = await this.shared.recordingImportSource.inspect(sourceHandle, metadata)
    const signingKey = await this.shared.runtime.stateStore.uniqueCode()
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
    const admission = await this.shared.runtime.stateStore.admitRecordingImportJob(
      session.userId,
      job,
      signal,
    )
    if (admission.kind === 'existing') {
      await this.shared.recordingImportSource.discard(sourceHandle).catch(() => undefined)
      return toPublicRecordingImportJob(admission.job, sealRecordingImportRef({ jobId: admission.job.jobId, userId: admission.job.userId }, signingKey))
    }
    if (admission.kind === 'duplicate-file-name') {
      await this.shared.recordingImportSource.discard(sourceHandle).catch(() => undefined)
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
    this.shared.assertWorkbenchEnabled()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    const job = await this.shared.runtime.stateStore.getRecordingImportJob(userId, jobId)
    if (job === undefined) throw new ArkmePluginError('recording-import-not-found', '录音导入任务不存在', false, 404)
    return toPublicRecordingImportJob(job, importRef)
  }

  async waitRecordingImport(importRef: string, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    this.shared.assertWorkbenchEnabled()
    signal?.throwIfAborted()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    const job = await this.shared.runtime.stateStore.getRecordingImportJob(userId, jobId)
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

  async recordingImportHistory(input: {
    includeLongRecordings?: boolean
    toMillis: number
    limit: number
    offset: number
  }, signal?: AbortSignal): Promise<PublicRecordingImportHistoryPage> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const toMillis = Math.trunc(input.toMillis)
    const limit = Math.trunc(input.limit)
    const offset = Math.trunc(input.offset)
    if (!Number.isSafeInteger(toMillis) || toMillis <= 0 || !Number.isSafeInteger(limit)
      || limit < 1 || limit > RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE
      || !Number.isSafeInteger(offset) || offset < 0) {
      throw new ArkmePluginError('recording-import-history-invalid', '已完成任务查询参数无效', false)
    }
    const page = await this.shared.recordingImportOwnerGateway.listOwnerTasks({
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
      this.shared.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.shared.recordingOriginRefKey(),
    ])
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
    const items = await Promise.all(page.tasks.map(async task => await this.hooks.projectRecordingImportHistoryItem(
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
    this.shared.assertWorkbenchEnabled()
    const start = Math.trunc(startAtMillis)
    if (!isRecordingInstantOnOrAfterUnixEpoch(start)) {
      throw new ArkmePluginError('recording-import-start-invalid', '录音开始时间无效', false)
    }
    const session = await this.shared.runtime.requireSession()
    const target = await this.shared.openRecordingImportSessionRef(sessionRef)
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    const resolvedTimeZone = recordingTimeZone(timeZone)
    const owner = await this.shared.recordingImportOwnerGateway.loadOwnerSession({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      ...(signal === undefined ? {} : { signal }),
    })
    await this.shared.recordingImportOwnerGateway.updateOwnerSessionStart({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      startAtMillis: start,
      timeZone: resolvedTimeZone,
      ...(signal === undefined ? {} : { signal }),
    })
    const duration = Math.max(0, owner.endAtMillis - owner.startAtMillis)
    this.shared.invalidateSessionCache(
      session.userId,
      [
        { startAtMillis: owner.startAtMillis, endAtMillis: owner.endAtMillis },
        { startAtMillis: start, endAtMillis: start + duration },
      ],
      resolvedTimeZone,
    )
  }

  async updateRecordingImportSessionOwnership(
    sessionRef: string,
    ownership: 'self' | 'other',
    signal?: AbortSignal,
  ): Promise<void> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const target = await this.shared.openRecordingImportSessionRef(sessionRef)
    const belongUserId = ownership === 'self' ? session.userId : 0
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    const owner = this.shared.cache
      ? await this.shared.recordingImportOwnerGateway.loadOwnerSession({
          viewerUserId: session.userId,
          sessionId: target.sessionId,
          ...(signal === undefined ? {} : { signal }),
        }).catch(() => undefined)
      : undefined
    await this.shared.recordingImportOwnerGateway.updateOwnerSessionOwnership({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      belongUserId,
      ...(signal === undefined ? {} : { signal }),
    })
    this.shared.invalidateSessionCache(
      session.userId,
      owner ? [{ startAtMillis: owner.startAtMillis, endAtMillis: owner.endAtMillis }] : [],
    )
  }

  async retryRecordingTranscription(sessionRef: string, signal?: AbortSignal): Promise<void> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const target = await this.shared.openRecordingImportSessionRef(sessionRef)
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    const owner = this.shared.cache
      ? await this.shared.recordingImportOwnerGateway.loadOwnerSession({
          viewerUserId: session.userId,
          sessionId: target.sessionId,
          ...(signal === undefined ? {} : { signal }),
        }).catch(() => undefined)
      : undefined
    await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/retry-transcription', { session_id: target.sessionId }, session, signal, { lane: 'write', bypassCache: true })
    this.shared.invalidateSessionCache(
      session.userId,
      owner ? [{ startAtMillis: owner.startAtMillis, endAtMillis: owner.endAtMillis }] : [],
    )
  }

  async deleteRecordingImportSession(sessionRef: string, signal?: AbortSignal, authorize?: () => Promise<void>): Promise<void> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const target = await this.shared.openRecordingImportSessionRef(sessionRef)
    await this.assertRecordingImportOwnerMutationSafe(session.userId, target.sessionId)
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId)
    if (authorize) await authorize()
    const owner = this.shared.cache
      ? await this.shared.recordingImportOwnerGateway.loadOwnerSession({
          viewerUserId: session.userId,
          sessionId: target.sessionId,
          ...(signal === undefined ? {} : { signal }),
        }).catch(() => undefined)
      : undefined
    await this.shared.recordingImportOwnerGateway.deleteOwnerSession({
      viewerUserId: session.userId,
      sessionId: target.sessionId,
      ...(signal === undefined ? {} : { signal }),
    })
    this.shared.invalidateSessionCache(
      session.userId,
      owner ? [{ startAtMillis: owner.startAtMillis, endAtMillis: owner.endAtMillis }] : [],
    )
    await Promise.all(jobs.filter(job => job.sessionId === target.sessionId)
      .map(async job => {
        const timer = this.importRetryTimers.get(job.jobId)
        if (timer !== undefined) {
          clearTimeout(timer)
          this.importRetryTimers.delete(job.jobId)
        }
        this.importRetryAttempts.delete(job.jobId)
        await this.shared.runtime.stateStore.removeRecordingImportJob(session.userId, job.jobId)
      }))
  }

  async retryRecordingImport(importRef: string, expectedRevision: number, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    this.shared.assertWorkbenchEnabled()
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
    this.shared.assertWorkbenchEnabled()
    const { userId, jobId } = await this.openRecordingImportRef(importRef)
    this.beginRecordingImportCommand(jobId)
    try {
      const active = this.importRuns.get(jobId)
      if (active !== undefined) {
        const observed = await this.shared.runtime.stateStore.getRecordingImportJob(userId, jobId)
        if (observed === undefined || expectedRevision < active.startedRevision || expectedRevision > observed.revision) {
          throw new ArkmePluginError('recording-import-revision-conflict', '任务状态已变化，请刷新后重试', true, 409)
        }
      }
      active?.controller.abort()
      await active?.promise
      const current = active === undefined
        ? undefined
        : await this.shared.runtime.stateStore.getRecordingImportJob(userId, jobId)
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

  async prepareImportTask(job: RecordingImportJob, signal?: AbortSignal): Promise<void> {
    if (this.importDisposed || signal?.aborted) return
    if (['accepted', 'cancelled'].includes(job.phase)) return
    if ((job.batch && (recordingImportDeadline(job.batch.batchId) ?? 0) <= Date.now()) || job.createdAtMillis < Date.now() - 30 * 86400_000) return
    if (!job.clientTaskId) {
      job.clientTaskId = recordingImportBatchID(job.createdAtMillis)
      await this.shared.runtime.stateStore.putRecordingImportJob(job.userId, job)
      if (this.importDisposed || signal?.aborted) return
    }
    if (!this.shared.runtime.stateStore.importTasks) return
    const known = (await this.shared.runtime.stateStore.importTasks(`${this.shared.runtime.config.environment}:${job.userId}`))[job.clientTaskId]
    if (this.importDisposed || signal?.aborted) return
    try {
      const result = known?.registered ? { registered: true } : await this.registerRecordingImportTasks([known ?? { task_id: job.clientTaskId, file_name: job.fileName, file_size: job.fileSize,
        start_at: job.startAtMillis, duration_ms: job.durationMillis, belong_user_id: job.belongUserId,
        ...(job.batch ? { batch_id: job.batch.batchId } : {}), item_index: job.batch?.itemIndex ?? 0, item_count: job.batch?.itemCount ?? 1 }], job.userId, signal)
      if (this.importDisposed || signal?.aborted) return
      if (result.registered && job.sessionId) {
        const session = await this.requireRecordingImportSession(job.userId)
        if (this.importDisposed || signal?.aborted) return
        await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/import-tasks/bind', { task_id: job.clientTaskId, session_id: job.sessionId }, session, signal)
      }
    } catch (error) { throw error }
  }

  async resumeRecordingImports(signal?: AbortSignal): Promise<void> {
    if (this.importDisposed || signal?.aborted || this.shared.runtime.config.recordingWorkbenchEnabled === false) return
    const session = await this.shared.runtime.requireSession()
    if (this.importDisposed || signal?.aborted) return
    // Capture the account-scoped sync signal AFTER requireSession() so first-time
    // accountScope initialization (which calls stopTaskSync()) does not abort cold-start recovery,
    // while subsequent account switches or dispose() still fence the rest of this run.
    const syncSignal = this.taskSyncAbort.signal
    const effectiveSignal = signal ? AbortSignal.any([signal, syncSignal]) : syncSignal
    if (this.shared.runtime.stateStore.importTasks) {
      const tasks = await this.shared.runtime.stateStore.importTasks(`${this.shared.runtime.config.environment}:${session.userId}`)
      if (this.importDisposed || effectiveSignal.aborted) return
      if (Object.keys(tasks).length) {
        this.taskOutbox(session.userId)
        void this.syncImportTasks(session.userId, syncSignal, true).catch(() => undefined)
      }
    }
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId)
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

  runRecordingImport(job: RecordingImportJob): void {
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

  scheduleRecordingImportRetry(job: RecordingImportJob): void {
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
        const current = await this.shared.runtime.stateStore.getRecordingImportJob(job.userId, job.jobId)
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

  beginRecordingImportCommand(jobId: string): void {
    if (this.importCommands.has(jobId)) {
      throw new ArkmePluginError(
        'recording-import-command-in-progress', '该录音任务正在执行重试或取消，请稍后重试', true, 409,
      )
    }
    this.importCommands.add(jobId)
  }

  async requireRecordingImportSession(expectedUserId: number): Promise<ArkmeSessionCredentials> {
    const session = await this.shared.runtime.requireSession()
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

  trackRecordingImportRun(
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

  async recordingImportRef(job: RecordingImportJob): Promise<string> {
    return sealRecordingImportRef(
      { jobId: job.jobId, userId: job.userId },
      await this.shared.runtime.stateStore.uniqueCode(),
    )
  }

  async openRecordingImportRef(importRef: string): Promise<{ jobId: string; userId: number }> {
    const session = await this.shared.runtime.requireSession()
    try {
      return openRecordingImportRef(importRef, session.userId, await this.shared.runtime.stateStore.uniqueCode())
    } catch (error) {
      if (error !== null && typeof error === 'object' && 'code' in error) {
        const source = error as { code: string; message: string; retryable?: boolean }
        throw new ArkmePluginError(source.code, source.message, source.retryable === true)
      }
      throw error
    }
  }

  async assertRecordingImportOwnerMutationSafe(
    userId: number,
    sessionId: string,
  ): Promise<void> {
    const active = (await this.shared.runtime.stateStore.listRecordingImportJobs(userId))
      .find(job => job.sessionId === sessionId && !['accepted', 'cancelled'].includes(job.phase))
    if (active === undefined) return
    throw new ArkmePluginError(
      'recording-import-owner-mutation-active',
      '录音仍在本机上传任务中，请先重试或取消当前任务',
      false,
      409,
    )
  }
}
