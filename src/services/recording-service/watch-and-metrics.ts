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
  RECORDING_IMPORT_SESSION_REF_PREFIX,
  RECORDING_IMPORT_VISIBLE_LIMIT,
  RecordingSharedContext,
  listValue,
  numberValue,
  recordingBusinessStatusProjection,
  recordingImportErrorCode,
  recordingImportOwnerStatus,
  recordingWatchItemStatus,
  safeFailureMessage,
  sanitizeRecordingDevicePayload,
  watchFactCaptureDisplayEnd,
  watchFactCaptureEndToken,
  watchFactNeedsProgress,
} from './shared.js'

export interface RecordingWatchHooks {
  recordingImportRef(job: RecordingImportJob): Promise<string>
  openRecordingImportRef(importRef: string): Promise<{ jobId: string; userId: number }>
  openRecordingImportSessionRef(sessionRef: string): Promise<{ version: 1; viewerUserId: number; sessionId: string }>
  recordingOriginRefKey(): Promise<Buffer>
  prepareImportTask(job: RecordingImportJob, signal?: AbortSignal): Promise<void>
  runRecordingImport(job: RecordingImportJob): void
  issuePlaybackMedia(
    input: { viewerUserId: number; locator: RecordingPlaybackLocator },
    signal?: AbortSignal,
  ): Promise<{ playbackRef: string; originKind?: ArkmeRecordingOriginKind }>
}

/** Live watch snapshots, delivery pages, history, presence, totals, device snapshots, and strategies. */
export class RecordingWatchAndMetrics {
  constructor(
    private readonly shared: RecordingSharedContext,
    private readonly hooks: RecordingWatchHooks,
  ) {}

  async recordingImportList(signal?: AbortSignal, page?: { toMillis: number; limit: number; offset: number; includeLongRecordings?: boolean }): Promise<PublicRecordingImportCurrentSnapshot> {
    this.shared.assertWorkbenchEnabled()
    if (page && (!Number.isSafeInteger(page.toMillis) || page.toMillis <= 0
      || !Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > RECORDING_IMPORT_HISTORY_MAX_PAGE_SIZE
      || !Number.isSafeInteger(page.offset) || page.offset < 0)) {
      throw new ArkmePluginError('recording-import-list-invalid', '未完成任务查询参数无效', false)
    }
    const session = await this.shared.runtime.requireSession()
    const jobs = await this.shared.runtime.stateStore.listRecordingImportJobs(session.userId)
    for (const job of [...jobs].sort((a, b) => a.createdAtMillis - b.createdAtMillis)) {
      if (job.createdAtMillis < Date.now() - 30 * 86400_000 || (job.clientTaskId && (recordingImportDeadline(job.clientTaskId) ?? 0) <= Date.now())) continue
      try { await this.hooks.prepareImportTask(job) } catch { continue }
      if (['prepared', 'uploading', 'finalizing'].includes(job.phase)) this.hooks.runRecordingImport(job)
    }
    const newestFirst = (left: RecordingImportJob, right: RecordingImportJob) => right.createdAtMillis - left.createdAtMillis
    const unresolved = jobs.filter(isUnresolvedRecordingImportJob).sort(newestFirst)
    let activeOwnerTasks: Awaited<ReturnType<RecordingImportOwnerGateway['listOwnerTasks']>>['tasks'] | undefined
    let owner: PublicRecordingImportCurrentSnapshot['owner'] = { state: 'available' }
    try {
      const ownerPage = await this.shared.recordingImportOwnerGateway.listOwnerTasks({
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
      this.shared.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.hooks.recordingOriginRefKey(),
    ])
    const projectedLocal = await Promise.all(visibleLocal.map(async job => {
      const projected = toPublicRecordingImportJob(job, await this.hooks.recordingImportRef(job))
      if (!page?.includeLongRecordings || !job.sessionId) return projected
      return {
        ...projected,
        ownerTaskKey: await this.shared.recordingImportTaskKey(job.sessionId, session.userId, ownerRefKey),
      }
    }))
    if (activeOwnerTasks === undefined) return { items: projectedLocal, owner }
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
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
    this.shared.assertWorkbenchEnabled()
    const query = recordingDeliveryQuery(input)
    signal?.throwIfAborted()
    const session = await this.shared.runtime.requireSession()
    const page = await this.shared.recordingImportOwnerGateway.listOwnerTasks({
      ...query, viewerUserId: session.userId, ...(signal === undefined ? {} : { signal }),
    })
    const [key, originRefKey] = await Promise.all([
      this.shared.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.hooks.recordingOriginRefKey(),
    ])
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
    const items = await Promise.all(page.tasks.map(task => this.projectRecordingImportOwnerTask(task, session.userId, key, undefined, originSealer)))
    signal?.throwIfAborted()
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) {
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
    this.shared.assertWorkbenchEnabled()
    this.shared.validateRecordingWindow(input.window)
    if (!Number.isSafeInteger(input.dateStamp) || input.dateStamp < 0) {
      throw new ArkmePluginError('recording-watch-input-invalid', '录音监听日期无效', false, 400)
    }
    const session = await this.shared.runtime.requireSession()
    const env = this.shared.runtime.config.environment
    const dayStart = input.window ? input.window.dateStamp : this.shared.recordingDayStart(input.dateStamp).getTime()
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
      const opened = await this.shared.openRecordingRef(cursorPrefix, input.cursor)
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
          const opened = await this.hooks.openRecordingImportSessionRef(ref)
          if (opened.viewerUserId !== session.userId || seenPending.has(opened.sessionId)) continue
          seenPending.add(opened.sessionId)
          pendingIds.push(opened.sessionId)
        } catch {
          /* Ignore stale/unrecognized refs; head page remains authoritative. */
        }
      }
    }
    const page = await this.shared.overviewReadOwner.watchPage({ startAt, endAt }, session, rawCursor, signal)
    const facts: RecordingWatchFact[] = [...page.items]
    const seenIds = new Set(facts.map(fact => fact.recording_uid))
    const missingPendingIds = pendingIds.filter(id => !seenIds.has(id))
    const unavailablePendingIds: string[] = []
    if (missingPendingIds.length > 0) {
      try {
        const batched = await this.shared.overviewReadOwner.watchBatch(missingPendingIds, session, signal)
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
    if (activeIds.length > 0 && this.shared.recordingImportOwnerGateway.loadOwnerProgressForSession) {
      try {
        progressMap = await this.shared.recordingImportOwnerGateway.loadOwnerProgressForSession({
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
    await this.shared.ensureRecordingSession(session, signal)
    const [ownerRefKey, itemKey, originRefKey, cursorKey] = await Promise.all([
      this.shared.recordingRefKey(RECORDING_IMPORT_SESSION_REF_PREFIX),
      this.shared.recordingRefKey('arkme-recording-item-v1'),
      this.hooks.recordingOriginRefKey(),
      this.shared.recordingRefKey(cursorPrefix),
    ])
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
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
        taskKey: await this.shared.recordingImportTaskKey(fact.recording_uid, session.userId, ownerRefKey),
        sessionRef: await this.shared.recordingImportSessionRef({ sessionId: fact.recording_uid }, session.userId, ownerRefKey),
        sessionKey: this.shared.recordingSessionKey(session.userId, fact.recording_uid, itemKey),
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
      ? this.shared.sealRecordingRefWithKey(cursorPrefix, {
          version: 1,
          viewerUserId: session.userId,
          environment: env,
          startAt,
          endAt,
          cursor: page.nextCursor,
        }, cursorKey)
      : ''
    const unavailableTaskKeys = unavailablePendingIds.length > 0
      ? await Promise.all(unavailablePendingIds.map(id => this.shared.recordingImportTaskKey(id, session.userId, ownerRefKey)))
      : undefined
    return {
      items,
      headCount: page.items.length,
      nextCursor,
      realtimeInvalidation: page.realtimeInvalidation,
      ...(unavailableTaskKeys ? { unavailableTaskKeys } : {}),
    }
  }

  async recordingHistory(input: { cursor: string }, signal?: AbortSignal): Promise<RecordingHistoryPage> {
    this.shared.assertWorkbenchEnabled()
    if (typeof input.cursor !== 'string' || input.cursor.length > 512) {
      throw new ArkmePluginError('recording-history-invalid', '录音记录查询参数无效', false)
    }
    const session = await this.shared.runtime.requireSession()
    const data = await this.shared.runtime.authenticatedAudioPost<unknown>('/api/v1/audio/recording-presence/history', {
      cursor: input.cursor, limit: 20,
    }, session, signal, { bypassCache: true })
    return parseRecordingHistory(data)
  }

  async recordingPresence(signal?: AbortSignal): Promise<RecordingPresenceSnapshot> {
    const session = await this.shared.runtime.requireSession()
    const data = await this.shared.runtime.authenticatedAudioPost<unknown>(
      '/api/v1/audio/recording-presence/list', {}, session, signal, { bypassCache: true },
    )
    return parseRecordingPresence(data)
  }

  async recordingTotalsIndex(account: string, toMillis: number, offset: number, signal?: AbortSignal): Promise<RecordingTotalsIndexPage> {
    this.shared.assertWorkbenchEnabled()
    if (!Number.isSafeInteger(toMillis) || toMillis <= 0 || toMillis > Date.now() + 60_000
      || !Number.isSafeInteger(offset) || offset < 0 || offset > 500_000) throw new ArkmePluginError('recording-range-invalid', '录音统计范围无效', false)
    const session = await this.shared.runtime.requireSession()
    if (account !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换', false)
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/get-session-ls',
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
    this.shared.assertWorkbenchEnabled()
    const day = this.shared.recordingDayStart(dateStamp), end = new Date(day); end.setDate(end.getDate() + 1)
    const session = await this.shared.runtime.requireSession()
    if (account !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换', false)
    const data = await new RecordingReadOwner(this.shared.runtime, 'background-read').startDayMetrics(
      { startAt: day.getTime(), endAt: end.getTime() }, session, signal)
    return projectRecordingTotalsBucket(data)
  }

  async recordingTotalsDay(account: string, dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow) {
    this.shared.assertWorkbenchEnabled()
    if (!Number.isSafeInteger(dateStamp)) throw new ArkmePluginError('recording-date-invalid', '录音日期必须是本地零点', false)
    const { startAt, endAt } = this.shared.recordingDayReadRange(dateStamp, window)
    const session = await this.shared.runtime.requireSession()
    if (account !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换', false)
    const metrics = await new RecordingReadOwner(this.shared.runtime, 'background-read').calendarDayMetrics(
      { startAt, endAt }, session, signal)
    await this.shared.ensureRecordingSession(session, signal)
    if (!metrics) throw new ArkmePluginError('recording-metrics-unavailable', '录音统计暂不可用', true)
    return recordingTotalsFromDaily(metrics)
  }

  async projectRecordingImportHistoryItem(
    task: RecordingImportOwnerTaskSnapshot,
    viewerUserId?: number,
    ownerRefKey?: Buffer,
    originSealer?: RecordingOriginSealer,
  ): Promise<PublicRecordingImportHistoryItem> {
    const owner = task.session
    const ownerProgress = task.progress
    const status = recordingImportOwnerStatus(task)
    const userId = viewerUserId ?? (await this.shared.runtime.requireSession()).userId
    const origin = owner.origin
      ? (originSealer
          ? originSealer.projectSummary(owner.origin)
          : projectRecordingOriginSummary(owner.origin, this.shared.recordingOriginBinding(userId), await this.hooks.recordingOriginRefKey()))
      : undefined
    return {
      taskKey: await this.shared.recordingImportTaskKey(owner.sessionId, viewerUserId, ownerRefKey),
      sessionRef: await this.shared.recordingImportSessionRef(owner, viewerUserId, ownerRefKey),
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

  async projectRecordingImportOwnerTask(
    task: RecordingImportOwnerTaskSnapshot,
    viewerUserId?: number,
    ownerRefKey?: Buffer,
    acceptedLocalJob?: RecordingImportJob,
    originSealer?: RecordingOriginSealer,
  ): Promise<PublicRecordingImportOwnerTask> {
    const owner = task.session
    const ownerProgress = task.progress
    const status = recordingImportOwnerStatus(task)
    const userId = viewerUserId ?? (await this.shared.runtime.requireSession()).userId
    const origin = owner.origin
      ? (originSealer
          ? originSealer.projectSummary(owner.origin)
          : projectRecordingOriginSummary(owner.origin, this.shared.recordingOriginBinding(userId), await this.hooks.recordingOriginRefKey()))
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
      taskKey: await this.shared.recordingImportTaskKey(owner.sessionId, viewerUserId, ownerRefKey),
      sessionRef: await this.shared.recordingImportSessionRef(owner, viewerUserId, ownerRefKey),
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

  async desktopRecordingDevice(): Promise<import('../../recording-snapshot.js').RecordingDevice> {
    // Keep derived desktop device_uid strictly inside Node Host (authored on /new-session);
    // browser IndexedDB / localStorage only needs human-readable display metadata.
    return await localRecordingDevice({ uploadChannel: 'pc_direct' })
  }

  async recordingSnapshot(input: import('../../recording-snapshot.js').RecordingSnapshotInput, save: boolean, signal?: AbortSignal): Promise<import('../../recording-snapshot.js').RecordingSnapshot> {
    signal?.throwIfAborted()
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    if (input.accountKey !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    let sessionId: string | undefined
    let job: RecordingImportJob | undefined
    if (input.sessionRef) sessionId = (await this.hooks.openRecordingImportSessionRef(input.sessionRef)).sessionId
    else if (input.importRef) {
      const ref = await this.hooks.openRecordingImportRef(input.importRef)
      job = await this.shared.runtime.stateStore.getRecordingImportJob(ref.userId, ref.jobId)
      sessionId = job?.sessionId
    }
    if (!sessionId) throw new ArkmePluginError('recording-snapshot-pending', '录音正在上传，请稍后重试', true, 409)
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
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
      raw = await this.shared.runtime.authenticatedAudioPost(shouldWrite ? '/api/v1/audio/recording-snapshot' : '/api/v1/audio/get-recording-snapshot', {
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
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    const rawObj = objectValue(raw)
    const rawOrigin = parseRawRecordingOrigin(rawObj.origin)
    const sanitizedDevice = sanitizeRecordingDevicePayload(rawObj.recording_device, 'outbound')
    const origin = rawOrigin
      ? projectRecordingOriginSummary(rawOrigin, this.shared.recordingOriginBinding(session.userId), await this.hooks.recordingOriginRefKey())
      : undefined
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换，请重新查看录音', false, 409)
    return projectWhitelistedRecordingSnapshot(rawObj, sanitizedDevice, origin)
  }

  async recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal): Promise<import('../../recording-file-storage.js').RecordingFileStoragePage> {
    this.shared.assertWorkbenchEnabled()
    return new RecordingFileStorageService(this.shared.runtime, ref => this.hooks.openRecordingImportSessionRef(ref)).query(input, signal)
  }

  async recordingStrategies(input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    this.shared.assertWorkbenchEnabled()
    if (input.action === 'recordings') {
      const start = input.startAtMillis, end = input.endAtMillis
      if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 || typeof end !== 'number'
        || !Number.isSafeInteger(end) || end <= start || end - start > 27 * 3600_000) {
        throw new ArkmePluginError('recording-strategy-invalid', '请选择一个录音日期', false, 400)
      }
      const session = await this.shared.runtime.requireSession(), prefix = 'arkme-recording-choices-v1'
      let cursor = ''
      if (input.cursor !== undefined) {
        if (typeof input.cursor !== 'string') throw new ArkmePluginError('recording-cursor-invalid', '录音分页引用无效', false, 400)
        const previous = await this.shared.openRecordingRef(prefix, input.cursor)
        if (previous.start !== start || previous.end !== end || typeof previous.cursor !== 'string') throw new ArkmePluginError('recording-cursor-invalid', '录音日期已变化，请刷新重试', false, 409)
        cursor = previous.cursor
      }
      const page = await this.shared.readOwner.recordingChoices({ startAt: start, endAt: end }, session, cursor, signal)
      const items = await Promise.all(page.items.map(async row => ({
        sessionRef: await this.shared.recordingImportSessionRef({ sessionId: row.id }, session.userId),
        startAtMillis: row.startAtMillis, endAtMillis: row.endAtMillis,
      })))
      await this.shared.ensureRecordingSession(session, signal)
      return { items, ...(page.nextCursor ? { nextCursor: this.shared.sealRecordingRefWithKey(prefix,
        { version: 1, viewerUserId: session.userId, start, end, cursor: page.nextCursor }, await this.shared.recordingRefKey(prefix)) } : {}) }
    }
    if (input.action === 'sources' && typeof input.importRef === 'string') {
      if (input.sessionRef !== undefined) throw new ArkmePluginError('recording-strategy-invalid', '请提供一个录音引用', false, 400)
      const { userId, jobId } = await this.hooks.openRecordingImportRef(input.importRef)
      const job = await this.shared.runtime.stateStore.getRecordingImportJob(userId, jobId)
      if (!job?.sessionId) throw new ArkmePluginError('recording-strategy-pending', '录音尚未上传完成', true, 409)
      input = { ...input, sessionRef: await this.shared.recordingImportSessionRef({ sessionId: job.sessionId }, userId) }
    }
    const prefix = 'arkme-recording-strategy-v1'
    return new RecordingStrategyService(this.shared.runtime, {
      openSession: ref => this.hooks.openRecordingImportSessionRef(ref),
      open: ref => this.shared.openRecordingRef(prefix, ref),
      seal: async payload => this.shared.sealRecordingRefWithKey(prefix, payload, await this.shared.recordingRefKey(prefix)),
      playback: async (viewerUserId, locator, signal) => {
        return await this.hooks.issuePlaybackMedia({ viewerUserId, locator }, signal)
      },
    }).request(input, signal)
  }
}
