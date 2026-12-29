// PARITY_SPEC: docs/feature-parity/recording-import-time.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：录音持久缓存、单次概览与横轴秒跳)
// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备状态快照与无感工程诊断 Phase 1 契约)
import type { SelectedTextNoteQuote } from '../selected-text-note.js'
import type { RecordingVoiceSourceQuery } from './recording-voice-trigger-service.js'
import type { RecordingEvidenceQuery, RecordingEvidenceResult } from '../recording-evidence-contract.js'
import type { RecordingStrategy } from '../recording-strategy-contract.js'
import type { RecordingDeliveryQuery, RecordingDeliveryPage } from '../recording-delivery.js'
import type { ArkmeRecordingOriginKind } from '../recording-origin.js'
import type { RecordingPlaybackLocator } from '../recording-playback-ref.js'
import type { RecordingWatchInput, RecordingWatchPage } from '../recording-watch.js'
import type { RecordingDeletionRequest, RecordingDeletionSelection } from '../recording-deletion-contract.js'
import type { ModelBinding } from '../model-execution.js'
import type { RecordingImportBatch } from '../recording-workflow-contract.js'
import type {
  ArkmeRecordingCachedDaySnapshot,
  ArkmeRecordingCalendarMonth,
  ArkmeRecordingComparison,
  ArkmeRecordingDay,
  ArkmeRecordingDaySearchCandidate,
  ArkmeRecordingPlayback,
  ArkmeRecordingProjectionKind,
  ArkmeRecordingSection,
  ArkmeRecordingSpeakerCandidate,
  ArkmeRecordingSpeakerCorrectionInput,
  ArkmeRecordingSpeakerCorrectionResult,
  ArkmeRecordingSpeakerCorrectionResultQuery,
  ArkmeRecordingSpeakerCorrectionUndoInput,
  ArkmeRecordingSpeakerMembers,
  ArkmeRecordingSpeakerMutationResult,
  ArkmeRecordingSpeakerPresence,
  ArkmeRecordingSpeakerRecommendation,
  ArkmeRecordingSummaryModelConfig,
  ArkmeRecordingSummaryModelRouteUpdate,
  ArkmeRecordingSurfaceState,
  ArkmeRecordingTranscriptContext,
  ArkmeRecordingTranscriptLocation,
  ArkmeRecordingTranscriptPage,
  ArkmeRecordingTranscriptPageOptions,
  ArkmeRecordingTranscriptSection,
  ArkmeRecordingTranscriptSeekPage,
  ArkmeRecordingTranscriptSource,
  ArkmeRecordingVersion,
  ArkmeRecordingWindow,
  ArkmeRecordingWorkbenchItem,
  ArkmeRecordingSpeakerCorrectionContext,
  ArkmeRecordingTranscriptItem,
} from '../types.js'
import type { RecordingHistoryPage } from '../recording-history.js'
import type { RecordingTotalsIndexPage } from '../recording-total-metrics.js'
import type { RecordingPresenceSnapshot } from '../recording-presence.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  PublicRecordingImportCurrentSnapshot,
  PublicRecordingImportHistoryPage,
  PublicRecordingImportJob,
  RecordingDirectoryCandidate,
  RecordingDirectorySnapshot,
  RecordingImportOwnerGateway,
  RecordingImportSource,
} from '../recording-import-contract.js'
import type { RecordingImportGateway } from '../recording-import-coordinator.js'
import type { RecordingForwardGateway, RecordingForwardInput } from '../recording-forward-contract.js'
import type { ArkmePublicProfile } from './profile-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue } from './service.js'
import { RecordingSharedContext, numberValue, type ArkmeRecordingPrivateTranscriptItem } from './recording-service/shared.js'
import { parseRecordingHistory } from '../recording-history.js'
import { parseRecordingPresence } from '../recording-presence.js'
import { RecordingWatchAndMetrics } from './recording-service/watch-and-metrics.js'
import { RecordingImportOrchestrator } from './recording-service/import-orchestrator.js'
import { RecordingTranscriptAndSeek } from './recording-service/transcript-and-seek.js'
import { RecordingDayAndCalendar } from './recording-service/day-and-calendar.js'
import { RecordingSpeakerAndDeletion } from './recording-service/speaker-and-deletion.js'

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

export class RecordingService {
  private readonly shared: RecordingSharedContext
  private readonly watch: RecordingWatchAndMetrics
  private readonly imports: RecordingImportOrchestrator
  private readonly transcript: RecordingTranscriptAndSeek
  private readonly day: RecordingDayAndCalendar
  private readonly speakers: RecordingSpeakerAndDeletion
  private readonly unsubscribeSpeakerAccount: () => void

  private get runtime() { return this.shared.runtime }
  private set runtime(value: ServiceRuntime) { Object.defineProperty(this, 'runtime', { value, writable: true, configurable: true, enumerable: true }) }
  private get readOwner() { return this.shared.readOwner }
  private set readOwner(value: unknown) { Object.defineProperty(this, 'readOwner', { value, writable: true, configurable: true, enumerable: true }) }
  private get overviewReadOwner() { return this.shared.overviewReadOwner }
  private get transcriptVersions() { return this.shared.transcriptVersions }
  private get cache() { return this.shared.cache }
  private get importRetryAttempts() { return this.imports.importRetryAttempts }
  private scheduleRecordingImportRetry(job: Parameters<RecordingImportOrchestrator['scheduleRecordingImportRetry']>[0]) { this.imports.scheduleRecordingImportRetry(job) }
  private async openRecordingImportSessionRef(sessionRef: string) { return await this.shared.openRecordingImportSessionRef(sessionRef) }
  private async openRecordingImportRef(importRef: string) { return await this.imports.openRecordingImportRef(importRef) }
  private async openRecordingItemRef(itemRef: string) { return await this.shared.openRecordingItemRef(itemRef) }
  private async recordingOriginRefKey() { return await this.shared.recordingOriginRefKey() }

  constructor(
    runtime: ServiceRuntime,
    dependencies: RecordingServiceDependencies,
  ) {
    this.shared = new RecordingSharedContext(runtime, dependencies)
    this.watch = new RecordingWatchAndMetrics(this.shared, {
      recordingImportRef: job => this.imports.recordingImportRef(job),
      openRecordingImportRef: importRef => this.openRecordingImportRef(importRef),
      openRecordingImportSessionRef: sessionRef => this.openRecordingImportSessionRef(sessionRef),
      recordingOriginRefKey: () => this.recordingOriginRefKey(),
      prepareImportTask: (job, signal) => this.imports.prepareImportTask(job, signal),
      runRecordingImport: job => this.imports.runRecordingImport(job),
      issuePlaybackMedia: (input, signal) => this.speakers.issuePlaybackMedia(input, signal),
    })
    this.imports = new RecordingImportOrchestrator(
      this.shared,
      {
        projectRecordingImportHistoryItem: (task, viewerUserId, ownerRefKey, originSealer) =>
          this.watch.projectRecordingImportHistoryItem(task, viewerUserId, ownerRefKey, originSealer),
      },
      dependencies.recordingImportGateway,
    )
    this.transcript = new RecordingTranscriptAndSeek(this.shared, {
      openRecordingItemRef: itemRef => this.openRecordingItemRef(itemRef),
    })
    this.day = new RecordingDayAndCalendar(this.shared, this.transcript, {
      generateRecordingProjection: (dateStamp, kind, routeKey, signal, window, binding, accountScope) =>
        this.generateRecordingProjection(dateStamp, kind, routeKey, signal, window, binding, accountScope),
    })
    this.speakers = new RecordingSpeakerAndDeletion(this.shared, this.transcript, this.day, {
      deleteRecordingImportSession: (sessionRef, signal, authorize) =>
        this.imports.deleteRecordingImportSession(sessionRef, signal, authorize),
      assertRecordingImportOwnerMutationSafe: (userId, sessionId) =>
        this.imports.assertRecordingImportOwnerMutationSafe(userId, sessionId),
      recordingFileStorage: (input, signal) =>
        this.watch.recordingFileStorage(input, signal),
    })
    this.unsubscribeSpeakerAccount = dependencies.managedAccountReset === true
      ? () => {}
      : runtime.subscribeAccountScope(() => {
          this.clearAccountState()
        })
  }

  clearAccountState(): void {
    this.imports.clearAccountState()
    this.shared.speakerCacheRevision++
  }

  hasActiveRecordingImports(): boolean {
    return this.imports.hasActiveRecordingImports()
  }

  dispose(): void {
    this.imports.dispose()
    this.shared.speakerCacheRevision++
    this.unsubscribeSpeakerAccount()
    this.shared.cache?.dispose()
  }

  async unassignRecordingSpeaker(input: {
    itemRef: string
    scope: 'item' | 'speaker'
    expectedCount: number
  }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> {
    this.shared.assertWorkbenchEnabled()
    const item = await this.shared.openRecordingItemRef(input.itemRef)
    const session = await this.shared.runtime.requireSession()
    if (session.userId !== item.viewerUserId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '录音引用与当前账号不匹配', false, 403)
    }
    if (item.speakerProvisional === true) {
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    }
    if (item.formalSpeakerId === '') {
      throw new ArkmePluginError('recording-speaker-unassigned', '当前片段没有可取消的人物标记', false, 409)
    }
    const current = await this.speakers.currentRecordingSpeakerItems(item, session, signal, true)
    const targets = current.filter(candidate => candidate.transcriptSource === item.transcriptSource
      && (input.scope === 'speaker' ? this.shared.sameRecordingSpeakerMutationTarget(candidate, item)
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
    await this.speakers.invalidateSpeakerCache(session.userId)
    try {
      for (const [childId, indices] of groups) {
        for (let offset = 0; offset < indices.length; offset += 500) {
          if ((await this.shared.runtime.requireSession()).userId !== session.userId) {
            throw new ArkmePluginError('recording-ref-account-mismatch', '账号已变化，请重新打开录音', false, 409)
          }
          const response = objectValue(await this.shared.runtime.authenticatedAudioPost(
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
      const day = await this.day.recordingDayWithSession(item.dateStamp, session, signal, item.window, true)
      const refreshed = await this.transcript.completeRecordingRows(item.dateStamp, item.transcriptSource, session, signal, item.window)
      const targetIds = new Set(targets.map(target => target.itemId))
      const confirmed = refreshed.filter(target => targetIds.has(target.itemId) && target.formalSpeakerId === '').length
      return { scope: input.scope, changedClusters: 0, changedItems: affectedCount, day,
        ...(conflicts > 0 || confirmed !== targets.length ? { warning: '部分片段的标记未取消或已变化，已刷新转写；请关闭弹窗后查看，其他新标记不会被覆盖。' } : {}),
      }
    } finally { await this.speakers.invalidateSpeakerCache(session.userId) }
  }

  async recordingForwardCapabilities(signal?: AbortSignal): Promise<{ recordTargetsSupported: boolean }> { return await this.speakers.recordingForwardCapabilities(signal) }
  async forwardRecording(input: RecordingForwardInput, signal?: AbortSignal) { return await this.speakers.forwardRecording(input, signal) }
  async copyRecordingLink(itemRefs: readonly string[], signal?: AbortSignal) { return await this.speakers.copyRecordingLink(itemRefs, signal) }
  async soundExcerptSelection(itemRefs: string[]): Promise<import('../world-sound-contract.js').WorldSoundOwnerSelection> { return await this.speakers.soundExcerptSelection(itemRefs) }
  async recordingDeletionPermission(expectedScope?: string, change?: { enabled?: boolean; timeZone: string }, signal?: AbortSignal) { return await this.speakers.recordingDeletionPermission(expectedScope, change, signal) }
  async recordingDeletionSelection(input: RecordingDeletionRequest, timeZone: string, signal?: AbortSignal): Promise<RecordingDeletionSelection> { return await this.speakers.recordingDeletionSelection(input, timeZone, signal) }
  async deleteRecordingFromConfirmedSelection(sessionId: string, scope: string, authorize: () => Promise<void>): Promise<void> { return await this.speakers.deleteRecordingFromConfirmedSelection(sessionId, scope, authorize) }
  async recordingPlayback(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingPlayback> { return await this.speakers.recordingPlayback(itemRef, signal) }
  async cachedRecordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[] | null> { return await this.speakers.cachedRecordingSpeakerOptions(signal) }
  async recordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[]> { return await this.speakers.recordingSpeakerOptions(signal) }
  async recordingSpeakerPresence(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerPresence> { return await this.speakers.recordingSpeakerPresence(signal) }
  async directorySpeakerRef(speakerId: string, viewerUserId: number): Promise<string> { return await this.speakers.directorySpeakerRef(speakerId, viewerUserId) }
  async directoryUserSpeakerRef(userId: number, viewerUserId: number): Promise<string> { return await this.speakers.directoryUserSpeakerRef(userId, viewerUserId) }
  async directorySpeakerAvatars(speakerIds: readonly string[], viewerUserId: number, signal?: AbortSignal): Promise<Map<string, string>> { return await this.speakers.directorySpeakerAvatars(speakerIds, viewerUserId, signal) }
  async resolveSpeakerIdForViewer(speakerRef: string, viewerUserId: number): Promise<string> { return await this.speakers.resolveSpeakerIdForViewer(speakerRef, viewerUserId) }
  async recordingSpeakerMembers(speakerRef: string, signal?: AbortSignal, expectedVersion?: string): Promise<ArkmeRecordingSpeakerMembers> { return await this.speakers.recordingSpeakerMembers(speakerRef, signal, expectedVersion) }
  async recordingSpeakerRecommendation(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerRecommendation> { return await this.speakers.recordingSpeakerRecommendation(itemRef, signal) }
  async recordingSpeakerConsistency(input: import('../types.js').ArkmeRecordingSpeakerConsistencyInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingSpeakerConsistency> { return await this.speakers.recordingSpeakerConsistency(input, signal) }
  async recordingSpeakerEvidence(input: import('../types.js').ArkmeRecordingSpeakerEvidenceInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingSpeakerEvidence> { return await this.speakers.recordingSpeakerEvidence(input, signal) }
  async recordingVoiceSourceItems(query: RecordingVoiceSourceQuery, signal?: AbortSignal): Promise<{ items: ArkmeRecordingWorkbenchItem[] }> {
    if (this.speakers) return await this.speakers.recordingVoiceSourceItems(query, signal)
    const compat = this as unknown as Record<string, any>
    const shared = {
      ...compat,
      recordingDayStart: compat.recordingDayStart ?? ((stamp: number) => RecordingSharedContext.prototype.recordingDayStart.call(compat, stamp)),
    }
    return await RecordingSpeakerAndDeletion.prototype.recordingVoiceSourceItems.call({ shared, transcript: compat }, query, signal)
  }
  async recordingSpeakerCorrectionItems(query: { dateStamp: number; atMillis: number; transcriptSource: 'system' | 'doubao' }, signal?: AbortSignal): Promise<{ items: ArkmeRecordingWorkbenchItem[] }> { return await this.speakers.recordingSpeakerCorrectionItems(query, signal) }
  async recordingGroupRows(members: Array<{ locator: {session_id: string;child_id: string;item_index: number;transcript_source: string;start_at: number;end_at: number;revision: string}; occurred_at: number }>, signal?: AbortSignal, options?: { allowChanged?: boolean }) {
    if (this.speakers) return await this.speakers.recordingGroupRows(members, signal, options)
    const compat = this as unknown as Record<string, any>
    return await RecordingSpeakerAndDeletion.prototype.recordingGroupRows.call({ shared: compat, transcript: compat }, members, signal, options)
  }
  async recordingCorrectionSample(locator: { sessionId: string; childId: string; start: number; end: number; num: number }, signal?: AbortSignal) { return await this.speakers.recordingCorrectionSample(locator, signal) }
  async recordingSpeakerCorrectionContext(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionContext> { return await this.speakers.recordingSpeakerCorrectionContext(itemRef, signal) }
  async recordingSpeakerEvidenceQuery(query: RecordingEvidenceQuery, signal?: AbortSignal): Promise<RecordingEvidenceResult> { return await this.speakers.recordingSpeakerEvidenceQuery(query, signal) }
  async recordingSpeakerLearning(learningRef: string, retryRef?: string, signal?: AbortSignal) { return await this.speakers.recordingSpeakerLearning(learningRef, retryRef, signal) }
  async previewRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<import('../types.js').ArkmeRecordingSpeakerCorrectionPreview> { return await this.speakers.previewRecordingSpeakerCorrection(input, signal) }
  async applyRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> { return await this.speakers.applyRecordingSpeakerCorrection(input, signal) }
  async undoRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionUndoInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> { return await this.speakers.undoRecordingSpeakerCorrection(input, signal) }
  async recordingSpeakerCorrectionResult(query: ArkmeRecordingSpeakerCorrectionResultQuery, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult | null> { return await this.speakers.recordingSpeakerCorrectionResult(query, signal) }
  async assignRecordingSpeaker(input: {
    itemRef: string
    speakerRef?: string
    newSpeakerName?: string; explicitNewPerson?: boolean
    scope: 'item' | 'speaker'
  }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> {
    return await this.speakers.assignRecordingSpeaker(input, signal)
  }
  async recordingImportUserId(): Promise<number> { return await this.imports.recordingImportUserId() }
  async recordingImportPreflight(fileNames: string[], signal?: AbortSignal): Promise<{ duplicateFileNames: string[] }> { return await this.imports.recordingImportPreflight(fileNames, signal) }
  async recordingDirectorySnapshot(
    candidates: readonly RecordingDirectoryCandidate[], expectedUserId: number, signal?: AbortSignal,
  ): Promise<RecordingDirectorySnapshot> {
    return await this.imports.recordingDirectorySnapshot(candidates, expectedUserId, signal)
  }
  async recordingImportReceipt(taskId: string, expectedUserId: number): Promise<PublicRecordingImportJob | null> { return await this.imports.recordingImportReceipt(taskId, expectedUserId) }
  async registerRecordingImportStrategies(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> { return await this.imports.registerRecordingImportStrategies(tasks, expectedUserId, signal) }
  async registerRecordingImportSourceTags(tasks: unknown, expectedUserId: number, signal?: AbortSignal): Promise<void> { return await this.imports.registerRecordingImportSourceTags(tasks, expectedUserId, signal) }
  async failRecordingImportTask(taskId: string, expectedUserId: number): Promise<void> { return await this.imports.failRecordingImportTask(taskId, expectedUserId) }
  async cancelRecordingImportTask(taskId: string, expectedUserId: number): Promise<void> { return await this.imports.cancelRecordingImportTask(taskId, expectedUserId) }
  async registerRecordingImportTasks(raw: unknown, expectedUserId: number, signal?: AbortSignal): Promise<{ supported: boolean; registered: boolean }> { return await this.imports.registerRecordingImportTasks(raw, expectedUserId, signal) }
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
    return await this.imports.acceptRecordingImport(sourceHandle, metadata, expectedUserId, signal)
  }
  async recordingImportStatus(importRef: string): Promise<PublicRecordingImportJob> { return await this.imports.recordingImportStatus(importRef) }
  async waitRecordingImport(importRef: string, signal?: AbortSignal): Promise<PublicRecordingImportJob> { return await this.imports.waitRecordingImport(importRef, signal) }
  async recordingImportHistory(input: {
    includeLongRecordings?: boolean
    toMillis: number
    limit: number
    offset: number
  }, signal?: AbortSignal): Promise<PublicRecordingImportHistoryPage> {
    return await this.imports.recordingImportHistory(input, signal)
  }
  async updateRecordingImportSessionStart(
    sessionRef: string,
    startAtMillis: number,
    signal?: AbortSignal,
    timeZone = 'UTC',
  ): Promise<void> {
    return await this.imports.updateRecordingImportSessionStart(sessionRef, startAtMillis, signal, timeZone)
  }
  async updateRecordingImportSessionOwnership(
    sessionRef: string,
    ownership: 'self' | 'other',
    signal?: AbortSignal,
  ): Promise<void> {
    return await this.imports.updateRecordingImportSessionOwnership(sessionRef, ownership, signal)
  }
  async retryRecordingTranscription(sessionRef: string, signal?: AbortSignal): Promise<void> { return await this.imports.retryRecordingTranscription(sessionRef, signal) }
  async deleteRecordingImportSession(sessionRef: string, signal?: AbortSignal, authorize?: () => Promise<void>): Promise<void> { return await this.imports.deleteRecordingImportSession(sessionRef, signal, authorize) }
  async retryRecordingImport(importRef: string, expectedRevision: number, signal?: AbortSignal): Promise<PublicRecordingImportJob> { return await this.imports.retryRecordingImport(importRef, expectedRevision, signal) }
  async cancelRecordingImport(importRef: string, expectedRevision: number): Promise<PublicRecordingImportJob> { return await this.imports.cancelRecordingImport(importRef, expectedRevision) }
  async resumeRecordingImports(signal?: AbortSignal): Promise<void> { return await this.imports.resumeRecordingImports(signal) }
  async recordingImportList(signal?: AbortSignal, page?: { toMillis: number; limit: number; offset: number; includeLongRecordings?: boolean }): Promise<PublicRecordingImportCurrentSnapshot> { return await this.watch.recordingImportList(signal, page) }
  async recordingDeliveryPage(input: RecordingDeliveryQuery, signal?: AbortSignal): Promise<RecordingDeliveryPage> { return await this.watch.recordingDeliveryPage(input, signal) }
  async recordingWatch(input: RecordingWatchInput, signal?: AbortSignal): Promise<RecordingWatchPage> { return await this.watch.recordingWatch(input, signal) }
  async recordingHistory(input: { cursor: string }, signal?: AbortSignal): Promise<RecordingHistoryPage> {
    if (this.watch) return await this.watch.recordingHistory(input, signal)
    const self = this as unknown as { assertWorkbenchEnabled(): void; runtime: ServiceRuntime }
    self.assertWorkbenchEnabled()
    if (typeof input.cursor !== 'string' || input.cursor.length > 512) {
      throw new ArkmePluginError('recording-history-invalid', '录音记录查询参数无效', false)
    }
    const session = await self.runtime.requireSession()
    const data = await self.runtime.authenticatedAudioPost<unknown>('/api/v1/audio/recording-presence/history', {
      cursor: input.cursor, limit: 20,
    }, session, signal, { bypassCache: true })
    return parseRecordingHistory(data)
  }
  async recordingPresence(signal?: AbortSignal): Promise<RecordingPresenceSnapshot> {
    if (this.watch) return await this.watch.recordingPresence(signal)
    const self = this as unknown as { runtime: ServiceRuntime }
    const session = await self.runtime.requireSession()
    const data = await self.runtime.authenticatedAudioPost<unknown>(
      '/api/v1/audio/recording-presence/list', {}, session, signal, { bypassCache: true },
    )
    return parseRecordingPresence(data)
  }
  async recordingTotalsIndex(account: string, toMillis: number, offset: number, signal?: AbortSignal): Promise<RecordingTotalsIndexPage> { return await this.watch.recordingTotalsIndex(account, toMillis, offset, signal) }
  async recordingTotalsBucket(account: string, dateStamp: number, signal?: AbortSignal) { return await this.watch.recordingTotalsBucket(account, dateStamp, signal) }
  async recordingTotalsDay(account: string, dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow) { return await this.watch.recordingTotalsDay(account, dateStamp, signal, window) }
  async desktopRecordingDevice(): Promise<import('../recording-snapshot.js').RecordingDevice> { return await this.watch.desktopRecordingDevice() }
  async recordingSnapshot(input: import('../recording-snapshot.js').RecordingSnapshotInput, save: boolean, signal?: AbortSignal): Promise<import('../recording-snapshot.js').RecordingSnapshot> { return await this.watch.recordingSnapshot(input, save, signal) }
  async recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal): Promise<import('../recording-file-storage.js').RecordingFileStoragePage> { return await this.watch.recordingFileStorage(input, signal) }
  async recordingStrategies(input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> { return await this.watch.recordingStrategies(input, signal) }
  async recordingCalendar(
    fromStamp: number,
    toStamp: number,
    signal?: AbortSignal,
    timeZone?: string,
  ): Promise<ArkmeRecordingCalendarMonth> {
    return await this.day.recordingCalendar(fromStamp, toStamp, signal, timeZone)
  }
  async readCachedRecordingCalendar(
    fromStamp: number,
    toStamp: number,
    signal?: AbortSignal,
    timeZone?: string,
  ): Promise<ArkmeRecordingCalendarMonth | null> {
    return await this.day.readCachedRecordingCalendar(fromStamp, toStamp, signal, timeZone)
  }
  async readCachedRecordingDay(
    dateStamp: number,
    window?: ArkmeRecordingWindow,
    limit = 120,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingCachedDaySnapshot | null> {
    return await this.day.readCachedRecordingDay(dateStamp, window, limit, signal)
  }
  async accessRecordingSurfaceState(
    state?: ArkmeRecordingSurfaceState,
    signal?: AbortSignal,
    expectedAccountKey?: string,
  ): Promise<ArkmeRecordingSurfaceState | null> {
    return await this.day.accessRecordingSurfaceState(state, signal, expectedAccountKey)
  }
  async recordingDayOverview(
    dateStamp: number,
    viewRef: string,
    cursor: string,
    signal?: AbortSignal,
    options?: { window?: ArkmeRecordingWindow; source?: ArkmeRecordingTranscriptSource; retainedSnapshot?: boolean },
  ): Promise<import('../types.js').ArkmeRecordingDayOverview> {
    return await this.day.recordingDayOverview(dateStamp, viewRef, cursor, signal, options)
  }
  async recordingComparison(dateStamp: number, signal?: AbortSignal): Promise<ArkmeRecordingComparison> { return await this.day.recordingComparison(dateStamp, signal) }
  async startRecordingComparison(dateStamp: number, signal?: AbortSignal): Promise<{ queuedCount: number; inFlightCount: number; missingAudioCount: number }> { return await this.day.startRecordingComparison(dateStamp, signal) }
  async recordingProjection(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> {
    return await this.day.recordingProjection(dateStamp, kind, signal)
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
    return await this.day.generateRecordingProjection(dateStamp, kind, routeKey, signal, window, binding, expectedAccountScope)
  }
  async recordingSummaryModelConfig(signal?: AbortSignal, kind: ArkmeRecordingProjectionKind = 'summary'): Promise<ArkmeRecordingSummaryModelConfig> { return await this.day.recordingSummaryModelConfig(signal, kind) }
  async setRecordingSummaryModelRoute(
    routeKey: string,
    signal?: AbortSignal,
    kind: ArkmeRecordingProjectionKind = 'summary',
    expectedAccountScope?: string,
  ): Promise<ArkmeRecordingSummaryModelRouteUpdate> {
    return await this.day.setRecordingSummaryModelRoute(routeKey, signal, kind, expectedAccountScope)
  }
  async recordingAnalysis(input: import('../recording-analysis-contract.js').RecordingAnalysisInput, signal?: AbortSignal): Promise<import('../recording-analysis-contract.js').RecordingAnalysisResult> { return await this.day.recordingAnalysis(input, signal) }
  async exploreRecordingEvidence(owner: Record<string, unknown>, quote: string, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<Extract<import('../explore-contract.js').ExploreSource, {kind:'recording'}>> { return await this.day.exploreRecordingEvidence(owner, quote, signal, window) }
  async entityTranscriptRows(dateStamp: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingPrivateTranscriptItem[]> { return await this.day.entityTranscriptRows(dateStamp, source, session, signal) }
  async recordingDay(dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingDay> { return await this.day.recordingDay(dateStamp, signal, window) }
  async recordingDayPart(dateStamp: number, part: import('../types.js').ArkmeRecordingDayPart, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<import('../types.js').ArkmeRecordingDayPartial> {
    if (this.day) return await this.day.recordingDayPart(dateStamp, part, signal, window)
    const compat = this as unknown as Record<string, any>
    const shim = {
      shared: compat,
      transcript: compat,
      recordingProjectionWithSession: (...args: any[]) => compat.recordingProjectionWithSession(...args),
    }
    return await RecordingDayAndCalendar.prototype.recordingDayPart.call(shim, dateStamp, part, signal, window)
  }
  async recordingTranscript(
    dateStamp: number,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingTranscriptSection> {
    return await this.transcript.recordingTranscript(dateStamp, signal)
  }
  async recordingTranscriptPage(dateStamp: number, options: ArkmeRecordingTranscriptPageOptions = {}): Promise<ArkmeRecordingTranscriptPage> { return await this.transcript.recordingTranscriptPage(dateStamp, options) }
  async locateTranscript(
    dateStamp: number, startAtMillis: number, identityHash: string, version: string, signal?: AbortSignal, window?: ArkmeRecordingWindow,
  ): Promise<ArkmeRecordingTranscriptLocation | null> {
    return await this.transcript.locateTranscript(dateStamp, startAtMillis, identityHash, version, signal, window)
  }
  async transcriptContext(dateStamp: number, startAt: number, endAt: number, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingTranscriptContext> { return await this.transcript.transcriptContext(dateStamp, startAt, endAt, signal, window) }
  async searchDayTranscript(dateStamp: number, query: string, signal?: AbortSignal): Promise<ArkmeRecordingDaySearchCandidate[]> { return await this.transcript.searchDayTranscript(dateStamp, query, signal) }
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
    return await this.transcript.recordingTranscriptSeek(input, signal)
  }
  async recordingDayReview(dateStamp: number, viewRef: string, cursor: string, signal?: AbortSignal): Promise<{ viewRef: string; items: ArkmeRecordingWorkbenchItem[] }> { return await this.transcript.recordingDayReview(dateStamp, viewRef, cursor, signal) }
  async recordingTranscriptVersions(date: number, options: Pick<ArkmeRecordingTranscriptPageOptions, 'cursor' | 'window' | 'source' | 'signal'> = {}): Promise<import('../types.js').ArkmeRecordingTranscriptVersionPage> { return await this.transcript.recordingTranscriptVersions(date, options) }
  async privateTranscriptSource(sessionRef:string) { return await this.transcript.privateTranscriptSource(sessionRef) }
  async validatePrivateTranscriptImport(itemRef:string,scope:string,id:string) { return await this.transcript.validatePrivateTranscriptImport(itemRef, scope, id) }
  async privateTranscriptTarget(itemRef:string):Promise<import('../transcript-view-contract.js').TranscriptViewTarget> { return await this.transcript.privateTranscriptTarget(itemRef) }
  async excerptSource(itemRef:string):Promise<Extract<import('../record-excerpt.js').RecordExcerptSource,{kind:'recording_segment'}>> { return await this.transcript.excerptSource(itemRef) }
  async prepareExcerptSelection(itemRef:string,quote:SelectedTextNoteQuote,signal?:AbortSignal) { return await this.transcript.prepareExcerptSelection(itemRef, quote, signal) }
  async excerptOriginal(recordingUid:string,segmentUid:string,signal?:AbortSignal):Promise<import('../record-excerpt.js').RecordExcerptOriginal> { return await this.transcript.excerptOriginal(recordingUid, segmentUid, signal) }
}
