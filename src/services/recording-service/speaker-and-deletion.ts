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
  RecordingSharedContext,
  listValue,
  numberValue,
  positiveUserId,
  speakerUserIds,
  type ArkmeRecordingPrivateTranscriptItem,
  type RecordingCorrectionItemRefPayload,
  type RecordingItemRefPayload,
  type RecordingSpeakerRefPayload,
} from './shared.js'
import type { RecordingTranscriptAndSeek } from './transcript-and-seek.js'
import type { RecordingDayAndCalendar } from './day-and-calendar.js'

export interface RecordingSpeakerAndDeletionHooks {
  deleteRecordingImportSession(sessionRef: string, signal?: AbortSignal, authorize?: () => Promise<void>): Promise<void>
  assertRecordingImportOwnerMutationSafe(userId: number, sessionId: string): Promise<void>
  recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal): Promise<import('../../recording-file-storage.js').RecordingFileStoragePage>
}

/** Speaker directory/options/cache, corrections, assignments, forwarding, playback, and confirmed deletions. */
export class RecordingSpeakerAndDeletion {
  constructor(
    private readonly shared: RecordingSharedContext,
    private readonly transcript: RecordingTranscriptAndSeek,
    private readonly day: RecordingDayAndCalendar,
    private readonly hooks: RecordingSpeakerAndDeletionHooks,
  ) {}

  async recordingForwardCapabilities(signal?: AbortSignal): Promise<{ recordTargetsSupported: boolean }> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    return { recordTargetsSupported: await this.shared.forwardGateway.supportsRecordTargets(session, signal) }
  }

  async forwardRecording(input: RecordingForwardInput, signal?: AbortSignal) {
    this.shared.assertWorkbenchEnabled()
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if ((input.commentText?.trim().length ?? 0) > this.shared.runtime.config.maxTextLength
      || (input.commentText?.trim() && (!uuid.test(input.commentRecordUid ?? '') || input.commentRecordUid === input.recordUid))) {
      throw new ArkmePluginError('recording-forward-input-invalid', '录音附言过长或参数无效', false, 400)
    }
    if (!uuid.test(input.requestId) || !uuid.test(input.recordUid) || !Number.isSafeInteger(input.sendAtMillis) || input.sendAtMillis <= 0 || input.targetSourceRef.trim() === '') {
      throw new ArkmePluginError('recording-forward-input-invalid', '录音转发参数无效', false, 400)
    }
    const { selection, session } = await this.recordingCommandSelection(input.itemRefs)
    return await this.shared.forwardGateway.forward(selection, input, session, signal)
  }

  async copyRecordingLink(itemRefs: readonly string[], signal?: AbortSignal) {
    this.shared.assertWorkbenchEnabled()
    const { selection, session } = await this.recordingCommandSelection(itemRefs)
    const result = await createMessageCopyLink(this.shared.runtime, [{
      kind: 'audio_session', include_audio: true, session_id: selection.sessionId,
      selection: { kind: 'long_recording_segments', segments: selection.segments.map(item => ({
        child_id: item.childId, asr_item_index: item.asrItemIndex, transcript_source: item.transcriptSource,
      })) },
    }], session, signal)
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-share-account-changed', '账号已切换，请重新选择录音', false, 409)
    return result
  }

  async soundExcerptSelection(itemRefs: string[]): Promise<import('../../world-sound-contract.js').WorldSoundOwnerSelection> {
    if(!Array.isArray(itemRefs)||itemRefs.some(ref=>typeof ref!=='string'||ref.length>16384))throw new ArkmePluginError('world-sound-invalid','录音选段无效',false,400)
    const {selection}=await this.recordingCommandSelection(itemRefs)
    return {source:'recording',session_id:selection.sessionId,segments:selection.segments.map(s=>({child_id:s.childId,asr_item_index:s.asrItemIndex,transcript_source:s.transcriptSource}))}
  }

  async recordingCommandSelection(itemRefs: readonly string[]) {
    if (itemRefs.length === 0 || itemRefs.length > RECORDING_FORWARD_MAX_SEGMENTS) throw new ArkmePluginError('recording-forward-selection-invalid', '请选择 1 至 150 个录音片段', false, 400)
    const session = await this.shared.runtime.requireSession()
    const selected = await Promise.all(itemRefs.map(async ref => await this.shared.openRecordingItemRef(ref)))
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
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-forward-account-changed', '账号已切换，请重新选择录音', false, 409)
    selected.sort((left, right) => left.startAtMillis - right.startAtMillis || left.childId.localeCompare(right.childId) || left.asrItemIndex - right.asrItemIndex)
    return { session, selection: { sessionId: first.sessionId, segments: selected.map(item => ({ childId: item.childId, asrItemIndex: item.asrItemIndex, transcriptSource: item.transcriptSource })) } }
  }

  async recordingDeletionPermission(expectedScope?: string, change?: { enabled?: boolean; timeZone: string }, signal?: AbortSignal) {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const scope = `${this.shared.runtime.config.environment}:${session.userId}`
    if (expectedScope !== undefined && expectedScope !== scope) throw new ArkmePluginError('account-changed', '账号已切换，请重新打开设置', false, 409)
    const store = this.shared.runtime.stateStore
    if (!store.recordingDeletionPermission) throw new ArkmePluginError('recording-delete-unavailable', '录音删除设置暂不可用', false, 503)
    if (change !== undefined) {
      if (typeof change.timeZone !== 'string' || change.timeZone.length > 80) throw new ArkmePluginError('recording-date-invalid', '录音时区无效', false, 400)
      try { change = { ...change, timeZone: new Intl.DateTimeFormat('en', { timeZone: change.timeZone }).resolvedOptions().timeZone } }
      catch { throw new ArkmePluginError('recording-date-invalid', '录音时区无效', false, 400) }
    }
    await this.shared.ensureRecordingSession(session, signal)
    const permission = await store.recordingDeletionPermission(scope, change, signal)
    await this.shared.ensureRecordingSession(session, signal)
    return { scope, permission }
  }

  async recordingDeletionSelection(input: RecordingDeletionRequest, timeZone: string, signal?: AbortSignal): Promise<RecordingDeletionSelection> {
    this.shared.assertWorkbenchEnabled()
    const { dates, aboveBytes } = input
    const invalid = () => new ArkmePluginError('recording-delete-selection-invalid', '请选择有效的录音日期和存储阈值', false, 400)
    if (!Array.isArray(dates) || dates.length < 1 || dates.length > RECORDING_DELETION_DAYS_LIMIT
      || dates.some(date => typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
      || new Set(dates).size !== dates.length
      || aboveBytes !== undefined && (typeof aboveBytes !== 'number' || !Number.isSafeInteger(aboveBytes) || aboveBytes < 0)) throw invalid()
    const session = await this.shared.runtime.requireSession()
    const owner = new RecordingReadOwner(this.shared.runtime, 'background-read')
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
      const refs = await Promise.all(batch.map(async fact => await this.shared.recordingImportSessionRef({ sessionId: fact.recording_uid }, session.userId)))
      const storage = await this.hooks.recordingFileStorage({ sessionRefs: refs }, signal)
      for (let position = 0; position < batch.length; position += 4) {
        const group = batch.slice(position, position + 4)
        const details = await Promise.all(group.map(async (fact, index) => {
          await this.hooks.assertRecordingImportOwnerMutationSafe(session.userId, fact.recording_uid)
          await this.shared.ensureRecordingSession(session, signal)
          const raw = objectValue(await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/get-session-by-id', { session_id: fact.recording_uid }, session, signal, { lane: 'background-read', bypassCache: true }))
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
    await this.shared.ensureRecordingSession(session, signal)
    return { days, files, timeZone }
  }

  /** The desktop confirmation owns the frozen account, selection and approval. */

  async deleteRecordingFromConfirmedSelection(sessionId: string, scope: string, authorize: () => Promise<void>): Promise<void> {
    const session = await this.shared.runtime.requireSession()
    if (scope !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('account-changed', '账号已切换，批量删除已停止', false, 409)
    const ref = await this.shared.recordingImportSessionRef({ sessionId }, session.userId)
    await this.hooks.deleteRecordingImportSession(ref, undefined, authorize)
  }

  async issuePlaybackMedia(
    input: { viewerUserId: number; locator: RecordingPlaybackLocator },
    signal?: AbortSignal,
  ): Promise<{ playbackRef: string; originKind?: ArkmeRecordingOriginKind }> {
    if (this.shared.media === undefined) throw new ArkmePluginError('recording-playback-unavailable', '录音播放当前不可用', true, 503)
    if (this.shared.media.issueRecordingPlaybackMedia !== undefined) {
      return await this.shared.media.issueRecordingPlaybackMedia(input, signal)
    }
    return { playbackRef: await this.shared.media.issueRecordingPlaybackMediaRef(input, signal) }
  }

  async recordingPlayback(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingPlayback> {
    this.shared.assertWorkbenchEnabled()
    if (this.shared.media === undefined) throw new ArkmePluginError('recording-playback-unavailable', '录音播放当前不可用', true, 503)
    const session = await this.shared.runtime.requireSession()
    if (itemRef.startsWith('arkme-recording-retained-playback-v1.')) {
      const clip = await this.shared.openRecordingRef('arkme-recording-retained-playback-v1', itemRef)
      if (clip.viewerUserId !== session.userId || clip.environment !== this.shared.runtime.config.environment) {
        throw new ArkmePluginError('recording-playback-unavailable', '录音播放当前不可用', false, 403)
      }
      const locator = recordingPlaybackLocator(clip.locator)!
      if (locator.source === 'comparison') throw new ArkmePluginError('recording-playback-unavailable', '原音已不可用', false, 410)
      const startAt = Number(clip.startAt), endAt = Number(clip.endAt)
      // A retained clip may have been resegmented since the page was read.
      const key = JSON.stringify([locator.child_id, locator.ordinal, locator.source === 'primary' ? 'system' : 'doubao', 0, startAt, endAt, null])
      const { text } = await this.transcript.excerptOriginal(String(clip.sessionId), key, signal)
      if (createHash('sha256').update(text).digest('hex') !== clip.textDigest) {
        throw new ArkmePluginError('recording-playback-unavailable', '原音已不可用', false, 410)
      }
      const issued = await this.issuePlaybackMedia({ viewerUserId: session.userId, locator }, signal)
      await this.shared.ensureRecordingSession(session, signal)
      return {
        playbackRef: issued.playbackRef,
        mimeType: 'application/octet-stream',
        startOffsetMillis: 0,
        endOffsetMillis: endAt - startAt,
        ...(issued.originKind === undefined ? {} : { originKind: issued.originKind }),
      }
    }
    const payload = await this.shared.openRecordingCorrectionItemRef(itemRef)
    await this.shared.ensureRecordingSession(session, signal)
    const issued = await this.issuePlaybackMedia({
      viewerUserId: payload.viewerUserId, locator: this.shared.itemLocator(payload),
    }, signal)
    await this.shared.ensureRecordingSession(session, signal)
    return {
      playbackRef: issued.playbackRef,
      mimeType: 'application/octet-stream',
      startOffsetMillis: 0,
      endOffsetMillis: Math.max(0, payload.endAtMillis - payload.startAtMillis),
      ...(issued.originKind === undefined ? {} : { originKind: issued.originKind }),
    }
  }

  async speakerCacheScope(): Promise<string> {
    const key = await this.shared.recordingRefKey('arkme-recording-speaker-v1')
    return `${this.shared.runtime.config.environment}:${createHash('sha256').update(key).digest('hex')}`
  }

  async assertSpeakerReadCurrent(session: ArkmeSessionCredentials, revision: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const current = await this.shared.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken || revision !== this.shared.speakerCacheRevision) {
      throw new ArkmePluginError('recording-speaker-context-changed', '说话人目录已变化，请重新读取', true, 409)
    }
    signal?.throwIfAborted()
  }

  async cachedRecordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[] | null> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    const scope = await this.speakerCacheScope()
    let candidates: ArkmeRecordingSpeakerCandidate[] | undefined
    try { candidates = await this.shared.runtime.stateStore.readRecordingSpeakerCache?.(scope, session.userId) }
    catch { /* A derived cache failure must fall through to the owner read. */ }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return candidates ?? null
  }

  async invalidateSpeakerCache(userId: number): Promise<void> {
    this.shared.speakerCacheRevision++
    this.shared.cache?.invalidateAccount(this.shared.runtime.config.environment, userId)
    try { await this.shared.runtime.stateStore.clearRecordingSpeakerCache?.(await this.speakerCacheScope(), userId) }
    catch { /* Cache maintenance cannot change a business command outcome. */ }
  }

  async recordingSpeakerOptions(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[]> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-speaker-ls', {}, session, signal,
    )
    const rows = listValue(data.spk_ls)

    const userIds = speakerUserIds(rows)
    let complete = true
    const [profiles, candidateUsers] = await Promise.all([
      this.shared.recordingSpeakerProfiles(userIds, session, signal),
      this.shared.userCandidates?.listRecordingSpeakerUsers(session, signal).catch(() => { complete = false; return [] }) ?? [],
    ])
    const speakerRefKey = await this.shared.recordingRefKey('arkme-recording-speaker-v1')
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
      optionKey: this.shared.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'speaker', item.reference),

      personKey: item.userId === undefined
        ? this.shared.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'speaker', item.reference)
        : this.shared.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'arkme-user', item.userId),
      speakerRef: this.shared.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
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
        optionKey: this.shared.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'arkme-user', candidate.userId),
        speakerRef: this.shared.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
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
    try { if (complete) await this.shared.runtime.stateStore.writeRecordingSpeakerCache?.(scope, session.userId, candidates) }
    catch { /* The fresh owner result remains usable when local storage is unavailable. */ }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return candidates
  }

  async recordingSpeakerPresence(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerPresence> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/speaker-presence/list', {}, session, signal,
    )
    const rawState = stringValue(data.state)
    if (rawState !== 'building' && rawState !== 'fresh' && rawState !== 'stale' && rawState !== 'failed') {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    if (!Array.isArray(data.items) || (rawState === 'fresh' && stringValue(data.version) === '')) {
      throw new ArkmePluginError('recording-speaker-presence-invalid', '说话人出现统计响应无效', true, 502)
    }
    const speakerRefKey = await this.shared.recordingRefKey('arkme-recording-speaker-v1')
    const directory = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/get-speaker-ls', {}, session, signal)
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
      return [{ optionKey: this.shared.recordingSpeakerOptionKey(speakerRefKey, session.userId, 'speaker', reference), dayCount, lastSeenAt }]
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
    return this.shared.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
      version: 1, viewerUserId, target: { kind: 'speaker', speakerId },
    }, await this.shared.recordingRefKey('arkme-recording-speaker-v1'))
  }
  /** Host verified contact candidate; assignment revalidates it against the current contact owner. */

  async directoryUserSpeakerRef(userId: number, viewerUserId: number): Promise<string> {
    return this.shared.sealRecordingRefWithKey('arkme-recording-speaker-v1', {
      version: 1, viewerUserId, target: { kind: 'arkme-user', userId },
    }, await this.shared.recordingRefKey('arkme-recording-speaker-v1'))
  }

  /** Enrich only verified directory speakers; do not load contact suggestions or presence stats. */

  async directorySpeakerAvatars(speakerIds: readonly string[], viewerUserId: number, signal?: AbortSignal): Promise<Map<string, string>> {
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    if (session.userId !== viewerUserId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    if (speakerIds.length === 0) return new Map()
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
    const profiles = await this.shared.recordingSpeakerProfiles([...new Set(bindings.values())], session, signal, true)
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
    const reference = await this.shared.openRecordingSpeakerRef(speakerRef)
    if (reference.viewerUserId !== viewerUserId || reference.target.kind !== 'speaker' || reference.target.speakerId.trim() === '') {
      throw new ArkmePluginError('recording-speaker-ref-account-mismatch', '说话人引用与当前账号不匹配', false, 403)
    }
    return reference.target.speakerId.trim()
  }

  /** All-history source identities, authorized by the same account-bound speaker reference as the UI. */

  async recordingSpeakerMembers(speakerRef: string, signal?: AbortSignal, expectedVersion?: string): Promise<ArkmeRecordingSpeakerMembers> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    const reference = await this.shared.openRecordingSpeakerRef(speakerRef)
    if (reference.viewerUserId !== session.userId || reference.target.kind !== 'speaker') {
      throw new ArkmePluginError('recording-speaker-ref-account-mismatch', '说话人引用与当前账号不匹配', false, 403)
    }
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
    const key = await this.shared.recordingRefKey('arkme-recording-speaker-v1')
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
      return { identityKey: this.shared.recordingSpeakerOptionKey(key, session.userId, 'speaker', `presence:${identity}`), token, dayCount, lastSeenAt }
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
    this.shared.assertWorkbenchEnabled()
    const item = await this.shared.openRecordingItemRef(itemRef)
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    if (session.userId !== item.viewerUserId) {
      throw new ArkmePluginError('recording-ref-account-mismatch', '录音引用与当前账号不匹配', false, 403)
    }
    // A detached interval has no independent verified embedding yet. Its former
    // acoustic track cannot supply a recommendation for this new identity.
    const groupItemCount = (await this.currentRecordingSpeakerItems(item, session, signal)).filter(candidate => this.shared.sameRecordingSpeakerMutationTarget(candidate, item)).length
    if (item.speakerIdentity.startsWith('partition:')) return { groupItemCount }
    const similar = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/recordings/transcript/speaker/suggestion',
      { ...this.shared.itemView(item), speaker_reference: item.speakerReference, clip_locator: this.shared.itemLocator(item) }, session, signal,
    )
    const reference = stringValue(similar.speaker_reference).trim()
    const key = await this.shared.recordingRefKey('arkme-recording-speaker-v1')
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (reference === '') return { groupItemCount }
    return { groupItemCount, optionKey: this.shared.recordingSpeakerOptionKey(
      key, session.userId, 'speaker', reference,
    ) }
  }

  /** Group summaries are computed over the server's complete daily membership, never this UI page. */

  async recordingSpeakerConsistency(input: import('../../types.js').ArkmeRecordingSpeakerConsistencyInput, signal?: AbortSignal): Promise<import('../../types.js').ArkmeRecordingSpeakerConsistency> {
    this.shared.assertWorkbenchEnabled()
    if ([input.anchorRefs, input.itemRefs].some(list => !Array.isArray(list) || list.some(ref => typeof ref !== 'string' || !ref) || new Set(list).size !== list.length)
      || input.anchorRefs.length < 1 || input.anchorRefs.length > 100 || input.itemRefs.length > 50 || (input.itemRefs.length > 0 && input.anchorRefs.length !== 1)) {
      throw new ArkmePluginError('recording-consistency-invalid', '一致性查询范围无效', false)
    }
    const session = await this.shared.runtime.requireSession(), revision = this.shared.speakerCacheRevision
    const refs = await Promise.all([...input.anchorRefs, ...input.itemRefs].map(ref => this.shared.openRecordingItemRef(ref)))
    const anchor = refs[0]!
    if (refs.some(item => item.viewerUserId !== session.userId || item.dateStamp !== anchor.dateStamp || item.transcriptSource !== anchor.transcriptSource)) {
      throw new ArkmePluginError('recording-consistency-scope', '请在同一账号、日期和转写版本内核对一致性', false, 409)
    }
    let raw: unknown
    try {
      raw = await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/speaker-evidence/consistency', {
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

  async recordingSpeakerEvidence(input: import('../../types.js').ArkmeRecordingSpeakerEvidenceInput, signal?: AbortSignal): Promise<import('../../types.js').ArkmeRecordingSpeakerEvidence> {
    this.shared.assertWorkbenchEnabled()
    const lists = [input.itemRefs, input.referenceA, input.referenceB]
    if (lists.some(list => !Array.isArray(list) || list.some(ref => typeof ref !== 'string' || !ref) || new Set(list).size !== list.length)
      || input.itemRefs.length < 1 || input.itemRefs.length > 50 || input.referenceA.length < 1 || input.referenceA.length > 3
      || input.referenceB.length > 3 || input.referenceA.some(ref => input.referenceB.includes(ref))) {
      throw new ArkmePluginError('recording-evidence-invalid', '请选择不同的甲乙参照，每组最多 3 段，每次最多对比 50 段', false)
    }
    const session = await this.shared.runtime.requireSession()
    const revision = this.shared.speakerCacheRevision
    const all = await Promise.all(lists.flat().map(ref => this.shared.openRecordingItemRef(ref)))
    const anchor = all[0]!
    if (all.some(item => item.viewerUserId !== session.userId || (input.crossDateSelection !== true && item.dateStamp !== anchor.dateStamp) || item.transcriptSource !== anchor.transcriptSource)) {
      throw new ArkmePluginError('recording-evidence-scope', '请在同一账号、日期和转写版本内对比声音', false, 409)
    }
    const rows = all.slice(0, input.itemRefs.length)
    const a = all.slice(input.itemRefs.length, input.itemRefs.length + input.referenceA.length)
    const b = all.slice(input.itemRefs.length + input.referenceA.length)
    let raw: unknown
    try {
      raw = await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/speaker-evidence/compare', {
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
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const window = { startAt: query.startAt, endAt: query.endAt }
    let cursor: string | undefined
    const seen = new Set<string>()
    for (;;) {
      const page = await this.shared.readOwner.transcript(query.recordingId, 'primary', window, session, { limit: 200, revision: query.revision, ...(cursor ? { cursor } : {}) }, signal)
      const exact = page.items.find(item => item.locator.child_id === query.childId && item.locator.source === 'primary' && item.locator.ordinal === query.ordinal)
      if (exact) {
        const localDate = new Date(exact.startAt); localDate.setHours(0, 0, 0, 0)
        const date = this.shared.recordingDayStart(localDate.getTime()).getTime()
        const projected = await this.transcript.projectWorkbenchPage(date, 'system', { ...page, items: [exact], views: [{ recording_uid: query.recordingId, source: 'primary', revision: query.revision }], totalDurationMillis: exact.endAt - exact.startAt }, session, signal)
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
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const window = { startAt: Math.max(query.dateStamp, query.atMillis - 600_000), endAt: Math.min(end.getTime(), query.atMillis + 600_001) }
    const page = await this.shared.readOwner.completeDay(window, query.transcriptSource === 'system' ? 'primary' : 'enhanced', session, signal)
    const transcript = await this.transcript.projectWorkbenchPage(query.dateStamp, query.transcriptSource, page, session, signal)
    if (transcript.state === 'error') throw new ArkmePluginError('recording-correction-read-failed', '附近片段读取失败', true, 502)
    return { items: transcript.items.filter(item => Math.abs(item.startAtMillis - query.atMillis) <= 600_000).toSorted((a,b) => Math.abs(a.startAtMillis - query.atMillis) - Math.abs(b.startAtMillis - query.atMillis)).slice(0,100).toSorted((a,b) => a.startAtMillis - b.startAtMillis) }
  }

  async recordingGroupRows(members: Array<{ locator: {session_id: string;child_id: string;item_index: number;transcript_source: string;start_at: number;end_at: number;revision: string}; occurred_at: number }>, signal?: AbortSignal, options?: { allowChanged?: boolean }) {
    this.shared.assertWorkbenchEnabled()
    if(members.length>100)throw new ArkmePluginError('speaker-group-budget','成员分页超出范围',false,400)
    const session=await this.shared.runtime.requireSession(), out=new Map<string,ArkmeRecordingWorkbenchItem>()
    const groups=new Map<string,typeof members>()
    for(const m of members){const key=`${m.locator.session_id}:${m.locator.transcript_source}`;groups.set(key,[...groups.get(key)??[],m])}
    for(const rows of groups.values()) {
      const first=rows[0]!,source=first.locator.transcript_source==='system'?'primary':'enhanced'
      const window=options?.allowChanged?{startAt:0,endAt:Number.MAX_SAFE_INTEGER}:{startAt:Math.min(...rows.map(r=>r.occurred_at)),endAt:Math.max(...rows.map(r=>r.occurred_at+r.locator.end_at-r.locator.start_at))+1}
      let cursor='',revision='';const found=new Set<number>(),seen=new Set<string>()
      for(;;){
        const page=await this.shared.readOwner.transcript(first.locator.session_id,source,window,session,{limit:200,cursor,revision},signal);revision=page.revision
        for(let i=0;i<rows.length;i++){
          if(found.has(i))continue
          const loc=rows[i]!.locator,exact=page.items.find(x=>x.locator.child_id===loc.child_id&&x.locator.ordinal===loc.item_index&&x.speakerEdit?.start===loc.start_at&&x.speakerEdit.end===loc.end_at&&(options?.allowChanged||x.speakerEdit.revision===loc.revision))
          if(!exact)continue
          const date=new Date(exact.startAt);date.setHours(0,0,0,0)
          await this.shared.ensureRecordingSession(session,signal)
          const result=await this.transcript.projectWorkbenchPage(date.getTime(),source==='primary'?'system':'doubao',{...page,items:[exact],views:[{recording_uid:first.locator.session_id,source,revision}],totalDurationMillis:exact.endAt-exact.startAt},session,signal)
          if(result.items.length!==1)throw new ArkmePluginError('speaker-group-changed','分组片段已变化，请重新读取',true,409)
          out.set(JSON.stringify(rows[i]!.locator),result.items[0]!);found.add(i)
        }
        if(found.size===rows.length)break
        if(!page.nextCursor||seen.has(page.nextCursor))throw new ArkmePluginError('speaker-group-changed','分组片段已变化，请重新读取',true,409)
        cursor=page.nextCursor;seen.add(cursor)
      }
    }
    await this.shared.ensureRecordingSession(session,signal)
    return members.map(member=>{const item=out.get(JSON.stringify(member.locator));if(!item)throw new ArkmePluginError('speaker-group-changed','分组片段已变化，请重新读取',true,409);return item})
  }

  async recordingCorrectionSample(locator: { sessionId: string; childId: string; start: number; end: number; num: number }, signal?: AbortSignal) {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    let cursor = '', revision = ''
    const seen = new Set<string>()
    for (;;) {
      const page = await this.shared.readOwner.transcript(locator.sessionId, 'primary', { startAt: 0, endAt: Number.MAX_SAFE_INTEGER }, session, { limit: 200, cursor, revision }, signal)
      revision = page.revision
      // Representative sample timestamps are child-relative, not wall-clock time.
      const exact = page.items.find(item => item.locator.child_id === locator.childId && item.speakerEdit?.start === locator.start && item.speakerEdit.end === locator.end && item.speakerEdit.sourceNumber === locator.num)
      if (exact) {
        const date = new Date(exact.startAt); date.setHours(0, 0, 0, 0)
        const transcript = await this.transcript.projectWorkbenchPage(date.getTime(), 'system', { ...page, items: [exact], views: [{ recording_uid: locator.sessionId, source: 'primary', revision }], totalDurationMillis: exact.endAt - exact.startAt }, session, signal)
        if (transcript.items.length === 1) return transcript.items[0]!
      }
      if (!page.nextCursor || seen.has(page.nextCursor)) break
      seen.add(page.nextCursor); cursor = page.nextCursor
    }
    throw new ArkmePluginError('speaker-sample-changed', '片段已变化，请重新查找', true, 409)
  }

  /** Proposed v1 owner API. An absent route is explicitly unavailable, never a local-only correction. */

  async recordingSpeakerCorrectionContext(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionContext> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession(), revision = this.shared.speakerCacheRevision
    const item = await this.shared.openRecordingCorrectionItemRef(itemRef)
    if (item.viewerUserId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    await this.assertSpeakerReadCurrent(session, revision, signal)
    let raw: Record<string, unknown>
    try {
      raw = objectValue(await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/context',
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
    const key = await this.shared.recordingRefKey('arkme-recording-speaker-v1')
    // Correction facts use database IDs; the refactored directory owns canonical identities.
    const directory = raw.excluded_speakers.length === 0 ? {} : await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/get-speaker-ls', {}, session, signal)
    const references = new Map(listValue(directory.spk_ls).map(value => {
      const person = objectValue(value)
      return [stringValue(person.speaker_id ?? person.id ?? person.spk_id), stringValue(person.reference)]
    }))
    const excludedSpeakers = raw.excluded_speakers.map(value => {
      const person = objectValue(value), reference = references.get(stringValue(person.speaker_id))
      if (!stringValue(person.speaker_id).trim() || !stringValue(person.label).trim()) throw new ArkmePluginError('recording-correction-contract-invalid', '纠错人物信息无效', true, 502)
      return { optionKey: reference ? this.shared.recordingSpeakerOptionKey(key, session.userId, 'speaker', reference) : '', label: stringValue(person.label) }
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
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession(), revision = this.shared.speakerCacheRevision
    try { validateRecordingEvidenceQuery(query) }
    catch (cause) { throw new ArkmePluginError('recording-evidence-invalid', '证据查询范围无效', false, 400, { cause }) }
    const lists = [query.groupRefs ?? [], query.itemRefs ?? [], query.referenceA ?? [], query.referenceB ?? []]
    const refs = [...new Set(lists.flat())]
    if (query.action !== 'capabilities' && refs.length === 0) throw new ArkmePluginError('recording-evidence-invalid', '请选择证据片段', false, 400)
    const opened = await Promise.all(refs.map(async ref => [ref, await this.shared.openRecordingCorrectionItemRef(ref)] as const))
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
    try { raw = objectValue(await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(`/api/v1/audio/speaker-evidence/${query.action}`, body, session, signal, { bypassCache: true, lane: query.action === 'build' ? 'write' : 'interactive-read' })) }
    catch (error) { await this.assertSpeakerReadCurrent(session, revision, signal); if (error instanceof ArkmePluginError && [404, 501].includes(error.upstreamStatus ?? error.httpStatus ?? 0)) return { supported: false }; throw error }
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (!['members', 'candidates'].includes(query.action) || raw.supported === false) {
      try { return parseRecordingEvidence(raw, query) }
      catch (cause) { throw new ArkmePluginError('recording-evidence-contract-invalid', '声纹证据格式不完整，暂不能用于判断', true, 502, { cause }) }
    }
    if (!primary || typeof raw.version !== 'string' || !raw.version || (query.version !== undefined && query.version !== '' && raw.version !== query.version) || !Array.isArray(raw.items) || raw.items.length > (query.limit ?? 50) || (!Number.isSafeInteger(raw.total_count) || Number(raw.total_count) < raw.items.length) || typeof raw.has_more !== 'boolean' || typeof raw.next_cursor !== 'string' || raw.next_cursor.length > 4096 || raw.has_more !== (raw.next_cursor.length > 0) || (raw.has_more && (raw.items.length === 0 || raw.next_cursor === query.cursor))) throw new ArkmePluginError('recording-evidence-contract-invalid', '成员响应无效', true, 502)
    const refKey = await this.shared.recordingRefKey('arkme-recording-evidence-item-v1')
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
      return { itemRef: this.shared.sealRecordingRefWithKey('arkme-recording-evidence-item-v1', payload, refKey), groupKey: createHmac('sha256', refKey).update(`speaker:${session.userId}:${row.group}`).digest('base64url'), startAtMillis, endAtMillis, text: row.text, deviation: row.deviation as number | null }
    })
    return { version: raw.version, totalCount: Number(raw.total_count), items, nextCursor: raw.next_cursor, hasMore: raw.has_more }
  }

  correctionSelections(selections: RecordingEvidenceQuery['selections'], items: ReadonlyMap<string, RecordingCorrectionItemRefPayload>) {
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

  correctionLocator(item: RecordingCorrectionItemRefPayload) {
    if (!item.speakerRevision) throw new ArkmePluginError('recording-correction-unavailable', '请刷新录音后再纠错', true, 409)
    return { session_id: item.sessionId, child_id: item.childId, item_index: item.asrItemIndex,
      transcript_source: item.transcriptSource, start_at: item.childAsrItemStartAt, end_at: item.childAsrItemEndAt, revision: item.speakerRevision }
  }

  async sealCorrectionLearning(item: RecordingCorrectionItemRefPayload, correctionId: string, originalLocator?: unknown) {
    const prefix = 'arkme-recording-learning-v1'
    const locator = originalLocator === undefined ? this.correctionLocator(item) : objectValue(originalLocator)
    if (!stringValue(locator.session_id) || !stringValue(locator.child_id) || !Number.isSafeInteger(locator.item_index) || !Number.isSafeInteger(locator.start_at) || !Number.isSafeInteger(locator.end_at) || Number(locator.end_at) <= Number(locator.start_at)) throw new ArkmePluginError('recording-learning-invalid', '学习来源引用无效', true, 502)
    return this.shared.sealRecordingRefWithKey(prefix, { version: 1, viewerUserId: item.viewerUserId,
      environment: this.shared.runtime.config.environment, item: locator, correctionId }, await this.shared.recordingRefKey(prefix))
  }

  async recordingSpeakerLearning(learningRef: string, retryRef?: string, signal?: AbortSignal) {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession(), revision = this.shared.speakerCacheRevision
    const prefix = 'arkme-recording-learning-v1', ref = await this.shared.openRecordingRef(prefix, learningRef)
    if (ref.environment !== this.shared.runtime.config.environment || !stringValue(ref.correctionId) || !ref.item) throw new ArkmePluginError('recording-learning-invalid', '学习状态引用无效', false, 403)
    const body: Record<string, unknown> = { item: ref.item, correction_id: ref.correctionId }
    if (retryRef !== undefined) {
      const retry = await this.shared.openRecordingRef('arkme-recording-learning-retry-v1', retryRef)
      if (retry.environment !== ref.environment || retry.correctionId !== ref.correctionId || retry.anchorHash !== createHash('sha256').update(JSON.stringify(ref.item)).digest('hex')) throw new ArkmePluginError('recording-learning-invalid', '重试不属于当前纠错', false, 403)
      body.job_id = retry.jobId; body.expected_attempt = retry.attempt
    }
    const raw = objectValue(await this.shared.runtime.authenticatedAudioPost(`/api/v1/audio/speaker-corrections/learning${retryRef === undefined ? '' : '/retry'}`, body, session, signal,
      { bypassCache: true, lane: retryRef === undefined ? 'interactive-read' : 'write' }))
    const result = await parseRecordingLearning(raw, String(ref.correctionId), async (jobId, attempt) => {
      const retryPrefix = 'arkme-recording-learning-retry-v1'
      return this.shared.sealRecordingRefWithKey(retryPrefix, { version: 1, viewerUserId: session.userId, environment: ref.environment,
        correctionId: ref.correctionId, anchorHash: createHash('sha256').update(JSON.stringify(ref.item)).digest('hex'), jobId, attempt }, await this.shared.recordingRefKey(retryPrefix))
    })
    await this.assertSpeakerReadCurrent(session, revision, signal)
    return result
  }

  async sealCorrectionUndo(item: RecordingCorrectionItemRefPayload, correctionId: string) {
    return this.shared.sealRecordingRefWithKey('arkme-recording-correction-v1',
      { version: 1, viewerUserId: item.viewerUserId, dateStamp: item.dateStamp, childId: item.childId, sessionId: item.sessionId, transcriptSource: item.transcriptSource, itemIndex: item.asrItemIndex, correctionId },
      await this.shared.recordingRefKey('arkme-recording-correction-v1'))
  }

  async previewRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<import('../../types.js').ArkmeRecordingSpeakerCorrectionPreview> {
    const { body, session, revision } = await this.prepareRecordingSpeakerCorrection(input, signal)
    // Resolve alone validates metadata; HEAD also checks the owned physical audio.
    // Keep receipt recovery independent of media that may disappear after commit.
    if (input.selections?.length) {
      if (!this.shared.media?.verifyRecordingPlayback) throw new ArkmePluginError('recording-material-unavailable', '暂时无法验证原音，请更新客户端后重试', true, 503)
      for (const selection of input.selections) {
        const item = await this.shared.openRecordingCorrectionItemRef(selection.itemRef)
        await this.shared.media.verifyRecordingPlayback({ viewerUserId: session.userId, locator: this.shared.itemLocator(item) }, signal)
      }
    }
    const raw = objectValue(await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/preview', body, session, signal, { lane: 'interactive-read', bypassCache: true }))
    await this.assertSpeakerReadCurrent(session, revision, signal)
    if (raw.schema_version !== 1 || raw.affected_count !== input.itemRefs.length || !stringValue(raw.intent_token) || !Number.isSafeInteger(raw.expires_at) || !stringValue(raw.selection_version) || !stringValue(raw.evidence_version)) throw new ArkmePluginError('recording-preview-invalid', '预检响应无效', false, 502)
    return { affectedCount: Number(raw.affected_count), intentToken: String(raw.intent_token), expiresAt: Number(raw.expires_at), selectionVersion: String(raw.selection_version), evidenceVersion: String(raw.evidence_version) }
  }

  async applyRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    let prepared: Awaited<ReturnType<RecordingSpeakerAndDeletion['prepareRecordingSpeakerCorrection']>>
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

  async prepareRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal) {
    this.shared.assertWorkbenchEnabled()
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ArkmePluginError('recording-correction-invalid', '纠错请求无效', false, 400)
    const session = await this.shared.runtime.requireSession(), revision = this.shared.speakerCacheRevision
    const primary = await this.shared.openRecordingCorrectionItemRef(input.itemRef)
    this.assertCorrectionWrite(input.expectedVersion, input.idempotencyKey)
    if (!Array.isArray(input.itemRefs) || input.itemRefs.length < 1 || input.itemRefs.length > 100
      || input.itemRefs.some(ref => typeof ref !== 'string' || !ref || ref.length > 16384)
      || (input.intentToken !== undefined && (typeof input.intentToken !== 'string' || !input.intentToken || input.intentToken.length > 16384))
      || (input.preserveAssignment !== undefined && typeof input.preserveAssignment !== 'boolean')
      || (input.crossDateSelection !== undefined && typeof input.crossDateSelection !== 'boolean')
      || typeof input.detach !== 'boolean' || (input.rejectCurrent !== undefined && typeof input.rejectCurrent !== 'boolean') || (input.soundSource !== undefined && !['unknown', 'in_person', 'playback'].includes(input.soundSource))) {
      throw new ArkmePluginError('recording-correction-invalid', '请选择有效的纠错范围', false)
    }
    const items = await Promise.all(input.itemRefs.map(ref => this.shared.openRecordingCorrectionItemRef(ref)))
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
      const person = await this.shared.openRecordingSpeakerRef(input.rejectedSpeakerRef)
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
        const person = await this.shared.openRecordingSpeakerRef(input.target.speakerRef)
        if (person.viewerUserId !== session.userId || person.target.kind !== 'speaker') throw new ArkmePluginError('recording-correction-person-invalid', '目标人物无效', false, 403)
        target = { kind: 'existing', speaker_id: person.target.speakerId }
      } else throw new ArkmePluginError('recording-correction-invalid', '目标人物无效', false, 400)
    }
    let rejectedCandidateItem: ReturnType<RecordingSpeakerAndDeletion['correctionLocator']> | undefined
    if (input.rejectedCandidateItemRef) {
      if (rejectedSpeakerId) throw new ArkmePluginError('recording-correction-invalid', '只能指定一个排除身份', false, 400)
      const candidate = await this.shared.openRecordingCorrectionItemRef(input.rejectedCandidateItemRef)
      if (candidate.viewerUserId !== session.userId || candidate.transcriptSource !== primary.transcriptSource) throw new ArkmePluginError('recording-correction-person-invalid', '排除身份无效', false, 403)
      rejectedCandidateItem = this.correctionLocator(candidate)
    }
    await this.shared.ensureRecordingSession(session, signal)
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
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const primary = await this.shared.openRecordingCorrectionItemRef(input.itemRef)
    const undo = await this.shared.openRecordingRef('arkme-recording-correction-v1', input.undoRef)
    if (primary.viewerUserId !== session.userId || undo.viewerUserId !== session.userId || undo.dateStamp !== primary.dateStamp
      || undo.sessionId !== primary.sessionId || undo.transcriptSource !== primary.transcriptSource
      || undo.childId !== primary.childId || undo.itemIndex !== primary.asrItemIndex || !stringValue(undo.correctionId)) {
      throw new ArkmePluginError('recording-correction-undo-invalid', '撤销记录不属于当前片段', false, 403)
    }
    this.assertCorrectionWrite(input.expectedVersion, input.idempotencyKey)
    return await this.writeRecordingCorrection('undo', primary, session, { item: this.correctionLocator(primary),
      correction_id: undo.correctionId, expected_version: input.expectedVersion, idempotency_key: input.idempotencyKey }, undefined, signal)
  }

  assertCorrectionWrite(version: string, key: string) {
    if (typeof version !== 'string' || !version.trim()) throw new ArkmePluginError('recording-correction-conflict', '请先读取纠错信息', false, 409)
    if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(key)) throw new ArkmePluginError('recording-correction-invalid', '纠错请求编号无效', false)
  }

  async writeRecordingCorrection(action: 'apply' | 'undo', item: RecordingCorrectionItemRefPayload, session: ArkmeSessionCredentials,
    body: Record<string, unknown>, expectedCount: number | undefined, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    await this.invalidateSpeakerCache(session.userId)
    try {
      const raw = objectValue(await this.shared.runtime.authenticatedAudioPost(`/api/v1/audio/speaker-corrections/${action}`, body,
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
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const item = await this.shared.openRecordingCorrectionItemRef(query.itemRef)
    if (item.viewerUserId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    if (!['apply', 'undo'].includes(query.action) || !/^[a-zA-Z0-9-]{16,80}$/.test(query.idempotencyKey)) throw new ArkmePluginError('recording-correction-invalid', '纠错请求编号无效', false, 400)
    const raw = objectValue(await this.shared.runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/result',
      { item: this.correctionLocator(item), action: query.action, idempotency_key: query.idempotencyKey }, session, signal, { bypassCache: true, lane: 'interactive-read' }))
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    if (raw.schema_version !== 1 || !('receipt' in raw)) throw new ArkmePluginError('recording-correction-contract-invalid', '暂时无法读取保存结果', true, 502)
    // A missing receipt is only a read observation, not permission to retry a write.
    if (raw.receipt === null) return null
    const receipt = objectValue(raw.receipt)
    if (receipt.schema_version !== 1 || receipt.state !== (query.action === 'apply' ? 'applied' : 'undone') || !stringValue(receipt.version)
      || !Number.isInteger(receipt.affected_count) || Number(receipt.affected_count) < 1 || Number(receipt.affected_count) > 100
      || (query.action === 'apply' && !stringValue(receipt.correction_id))) throw new ArkmePluginError('recording-correction-contract-invalid', '保存回执无效', true, 502)
    return await this.readRecordingCorrectionResult(query.action, item, session, receipt, signal)
  }

  async readRecordingCorrectionResult(action: 'apply' | 'undo', item: RecordingCorrectionItemRefPayload, session: ArkmeSessionCredentials,
    raw: Record<string, unknown>, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    const learning = raw.learning_state_at_commit
    if (learning !== undefined && (typeof learning !== 'string' || !(action === 'undo' ? ['reconciled'] : ['not_requested', 'ineligible', 'awaiting_evidence', 'reference_ready']).includes(learning))) throw new ArkmePluginError('recording-correction-contract-invalid', '保存回执无效', true, 502)
    const result: ArkmeRecordingSpeakerCorrectionResult = { ...(learning === undefined ? {} : { learningStateAtCommit: learning as NonNullable<ArkmeRecordingSpeakerCorrectionResult['learningStateAtCommit']> }), affectedCount: Number(raw.affected_count), version: String(raw.version),
      ...(action === 'apply' && raw.can_undo === true ? { undoRef: await this.sealCorrectionUndo(item, String(raw.correction_id)) } : {}),
      ...(action === 'apply' && stringValue(raw.correction_id) ? { learningRef: await this.sealCorrectionLearning(item, String(raw.correction_id)) } : {}) }
    try {
      // Enhanced utterance IDs cannot be looked up in the system transcript.
      // Keep the day contract unchanged and read back the selected source.
      const page = await this.transcript.recordingTranscriptPageWithSession(item.dateStamp, session, { source: item.transcriptSource, ...(item.window ? { window: item.window } : {}), signal })
      result.transcript = page
      // The UI refreshes its already loaded prefix. Do not require the edited
      // item to be on page one and never materialize a whole day for readback.
      if (item.transcriptSource === 'system') result.day = { ...(await this.day.recordingDayWithSession(item.dateStamp, session, signal, item.window, true)), transcript: page }

    } catch { result.warning = action === 'undo' ? '纠错已撤销，但转写暂未刷新，请重新打开录音查看。' : '纠错已保存，但转写暂未刷新，请重新打开录音查看。' }
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换', false, 403)
    return result
  }

  async assignRecordingSpeaker(input: {
    itemRef: string
    speakerRef?: string
    newSpeakerName?: string; explicitNewPerson?: boolean
    scope: 'item' | 'speaker'
  }, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerMutationResult> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    await this.invalidateSpeakerCache(session.userId)
    try { return await this.assignRecordingSpeakerToOwner(input, signal) }
    finally { await this.invalidateSpeakerCache(session.userId) }
  }

  async assignRecordingSpeakerToOwner(input: {
    itemRef: string
    speakerRef?: string
    newSpeakerName?: string; explicitNewPerson?: boolean
    scope: 'item' | 'speaker'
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
    const speakerRef = input.speakerRef?.trim() ?? ''
    const newSpeakerName = input.newSpeakerName?.trim() ?? ''
    if ((speakerRef === '') === (newSpeakerName === '')) {
      throw new ArkmePluginError('recording-speaker-target-invalid', '请选择现有说话人或填写新名称', false)
    }
    if (input.scope === 'speaker' && item.speakerReference === '') {
      throw new ArkmePluginError('recording-speaker-batch-empty', '未知说话人只能逐句修改', false, 409)
    }
    let views = [this.shared.itemView(item)]
    const dayStartMillis = item.window ? item.window.dateStamp : this.shared.recordingDayStart(item.dateStamp).getTime()
    const dayEndDate = new Date(dayStartMillis)
    if (item.window) dayEndDate.setTime(item.window.endStamp)
    else dayEndDate.setDate(dayEndDate.getDate() + 1)
    if (input.scope === 'speaker') {
      const page = await this.shared.readOwner.dayPage({ startAt: Math.max(0, dayStartMillis), endAt: dayEndDate.getTime() }, views[0]!.source, session, undefined, signal)
      if (!page.views.some(view => view.recording_uid === item.sessionId && view.revision === item.revision)) throw new ArkmePluginError('recording-speaker-conflict', '录音信息已变化，请刷新后重试', true, 409)
      // The selected item's original revision is the anchor. Other recordings
      // use their current owner views; no loaded-row list determines the scope.
      views = page.views
    }
    const checkStart = Math.max(0, Math.min(item.startAtMillis, dayEndDate.getTime()))
    const checkEnd = Math.max(checkStart + 1, item.endAtMillis)
    const checkPage = await this.shared.readOwner.transcript(item.sessionId, views[0]!.source, { startAt: checkStart, endAt: checkEnd }, session, { limit: 100, revision: item.revision }, signal)
    if (checkPage.items.some(fragment => fragment.locator.child_id === item.childId && fragment.locator.ordinal === item.asrItemIndex && fragment.speaker.provisional === true)) {
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    }
    let speakerId = ''
    if (speakerRef !== '') {
      const target = (await this.shared.openRecordingSpeakerRef(speakerRef)).target
      if (target.kind === 'speaker') {
        const current = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
          const created = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
      const creationKey = createHmac('sha256', await this.shared.recordingRefKey('speaker-creation-v1'))
        .update(JSON.stringify([this.shared.runtime.config.environment, session.userId, item.sessionId, item.childId, item.transcriptSource, item.asrItemIndex, item.childAsrItemStartAt, item.childAsrItemEndAt, item.revision, input.scope, newSpeakerName])).digest('hex')
      const created = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
        '/api/v1/audio/speakers/create-idempotent', { nick_name: newSpeakerName, creation_key: creationKey }, session, signal,
        { lane: 'write', bypassCache: true },
      )
      if (created.creation_key !== creationKey) throw new ArkmePluginError('recording-speaker-create-invalid', '创建结果待核对，请重试同一操作', false, 502)
      const speaker = objectValue(created.speaker ?? created.spk)
      speakerId = stringValue(created.speaker_id ?? created.spk_id ?? speaker.speaker_id ?? speaker.id).trim()
      if (speakerId === '') throw new ArkmePluginError('recording-speaker-create-invalid', '创建说话人响应无效', true, 502)
    }
    if ((await this.shared.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('recording-ref-account-mismatch', '账号已切换，请重新选择录音', false, 403)
    const result = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
      input.scope === 'speaker' ? '/api/v1/audio/recordings/speakers/bind' : '/api/v1/audio/recordings/transcript/speaker/assign',
      {
        ...(input.scope === 'speaker' ? { recordings: views } : { ...views[0], clip_locator: this.shared.itemLocator(item) }),
        speaker_reference: item.speakerReference, target_speaker_uid: speakerId,
      }, session, signal, { lane: 'write', bypassCache: true },
    )
    if (!Number.isSafeInteger(result.changed_clusters) || numberValue(result.changed_clusters) < 0
      || !Number.isSafeInteger(result.changed_items) || numberValue(result.changed_items) < 0) {
      throw new ArkmePluginError('recording-speaker-response-invalid', '说话人修改已提交，请刷新确认', false, 502)
    }
    return { scope: input.scope, changedClusters: numberValue(result.changed_clusters), changedItems: numberValue(result.changed_items), day: await this.day.recordingDayWithSession(item.dateStamp, session, signal, item.window) }
  }

  async recordingSpeakerIdForUser(
    userId: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string> {
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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

  async currentRecordingSpeakerUser(
    userId: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ label: string }> {
    if (this.shared.userCandidates === undefined) {
      throw new ArkmePluginError('recording-speaker-user-unavailable', 'Arkme 用户候选当前不可用，请刷新后重试', true, 503)
    }
    const candidate = (await this.shared.userCandidates.listRecordingSpeakerUsers(session, signal))
      .find(value => value.userId === userId)
    const label = candidate?.label.trim() ?? ''
    if (label === '') {
      throw new ArkmePluginError('recording-speaker-user-unavailable', '该 Arkme 用户已不可用，请刷新后重试', true, 409)
    }
    return { label }
  }

  async recordingSpeakerNameExists(
    name: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const normalized = name.trim().toLocaleLowerCase('zh-CN')
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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

  async currentRecordingSpeakerItems(item: RecordingItemRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, _fresh = true): Promise<ArkmeRecordingPrivateTranscriptItem[]> {
    const rows = await this.transcript.completeRecordingRows(item.dateStamp, item.transcriptSource, session, signal, item.window)
    const selected = rows.find(row => row.sessionId === item.sessionId && row.childId === item.childId && row.asrItemIndex === item.asrItemIndex)
    if (!selected || selected.readView.revision !== item.revision || selected.speakerIdentity !== item.speakerIdentity || selected.formalSpeakerId !== item.formalSpeakerId)
      throw new ArkmePluginError('recording-speaker-conflict', '说话人信息已变化，请刷新后重试', true, 409)
    if (selected.speakerProvisional === true)
      throw new ArkmePluginError('recording-speaker-not-ready', '说话人正在识别中，请稍后再修改', false, 409)
    return rows
  }
}
