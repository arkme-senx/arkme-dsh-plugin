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
  numberValue,
  positiveUserId,
  retainedTranscriptLocatorKey,
  speakerUserIds,
  type ArkmeRecordingPrivateTranscriptItem,
  type ArkmeRecordingPrivateTranscriptSection,
  type RecordingCorrectionItemRefPayload,
  type RecordingItemRefPayload,
} from './shared.js'

export interface RecordingTranscriptHooks {
  openRecordingItemRef(itemRef: string): Promise<RecordingItemRefPayload>
}

/** Multi-track transcript pagination, locate/context windows, search, seek, versions, and excerpts. */
export class RecordingTranscriptAndSeek {
  constructor(
    private readonly shared: RecordingSharedContext,
    private readonly hooks: RecordingTranscriptHooks,
  ) {}

  async recordingTranscript(
    dateStamp: number,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingTranscriptSection> {
    const section = await this.recordingTranscriptWithSession(dateStamp, await this.shared.runtime.requireSession(), signal)
    return { ...section, items: section.items.map(item => this.recordingToolTranscriptItem(item)) }
  }

  async recordingTranscriptWithSession(
    dateStamp: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    window?: ArkmeRecordingWindow,
  ): Promise<ArkmeRecordingPrivateTranscriptSection> {
    this.shared.validateRecordingWindow(window)
    const dayStart = window ? new Date(window.dateStamp) : this.shared.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart); if(window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    return await this.ownerTranscriptSection(await this.shared.readOwner.completeDay({ startAt: Math.max(0, dayStart.getTime()), endAt: dayEnd.getTime() }, 'primary', session, signal), 'system', session, signal)
  }

  async ownerTranscriptSection(page: RecordingOwnerDayPage, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingPrivateTranscriptSection> {
    const profiles = await this.shared.recordingSpeakerProfiles([...new Set(page.items.flatMap(item => item.speaker.userId === undefined ? [] : [item.speaker.userId]))], session, signal, false, 'interactive-read')
    await this.shared.ensureRecordingSession(session, signal)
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

  ownerTranscriptItem(item: RecordingOwnerFragment, viewerUserId: number, profiles: Map<number, { displayName: string; avatarRef?: string }>): ArkmeRecordingPrivateTranscriptItem {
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
    return await this.recordingTranscriptPageWithSession(dateStamp, await this.shared.runtime.requireSession(), options)
  }

  async locateTranscript(
    dateStamp: number, startAtMillis: number, identityHash: string, version: string, signal?: AbortSignal, window?: ArkmeRecordingWindow,
  ): Promise<ArkmeRecordingTranscriptLocation | null> {
    this.shared.assertWorkbenchEnabled()
    const { startAt, endAt } = this.shared.recordingDayReadRange(dateStamp, window)
    if (!Number.isSafeInteger(startAtMillis) || startAtMillis < startAt || startAtMillis >= endAt
      || !/^[a-f0-9]{64}$/.test(identityHash) || version.length > 128) {
      throw new ArkmePluginError('recording-location-input-invalid', '原句定位参数无效', false, 400)
    }

    const session = await this.shared.runtime.requireSession()
    const page = await this.shared.readOwner.completeDay({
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
    this.shared.assertWorkbenchEnabled()
    const day = this.shared.recordingDayReadRange(dateStamp, window)
    if ((!window && dateStamp !== day.startAt) || !Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt)
      || startAt < Math.max(0, day.startAt) || endAt > day.endAt || endAt <= startAt || endAt - startAt > 3_600_000) {
      throw new ArkmePluginError('recording-context-input-invalid', '转写上下文范围无效', false, 400)
    }
    const session = await this.shared.runtime.requireSession()
    const page = await this.shared.readOwner.completeDay({ startAt, endAt }, 'primary', session, signal, 2)
    // Audio can also return an utterance that overlaps the start boundary.
    // Partition the day by utterance start so adjacent windows own it once.
    const context = { ...page, items: page.items.filter(item => item.startAt >= startAt && item.startAt < endAt) }
    return await this.projectTranscriptContext(dateStamp, context, session, signal, window)
  }

  async projectTranscriptContext(dateStamp: number, page: RecordingOwnerDayPage, session: ArkmeSessionCredentials, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingTranscriptContext> {
    const section = await this.ownerTranscriptSection(page, 'system', session, signal)
    const [key, speakerKey, originKey] = await Promise.all([
      this.shared.recordingRefKey('arkme-recording-item-v1'),
      this.shared.recordingRefKey('arkme-recording-speaker-v1'),
      this.shared.recordingOriginRefKey(),
    ])
    await this.shared.ensureRecordingSession(session, signal)
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originKey)
    const items = section.items.map(row => this.workbenchItem(dateStamp, row, session.userId, key, speakerKey, window, originSealer))
    const revisedText = await this.applyPrivateContextText(section.items, session, signal)
    return {
      items: items.map(item => revisedText.has(item.itemId) ? { ...item, text: revisedText.get(item.itemId)! } : item),
      revisions: Object.fromEntries(items.map((row, index) => [row.sessionKey, section.items[index]!.readView.revision])),
    }
  }

  async applyPrivateContextText(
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
      const snapshots = await this.shared.runtime.authenticatedAudioPost<{ items: TranscriptViewSnapshot[] }>(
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
    if (edits.length > 0) await this.shared.ensureRecordingSession(session, signal)
    return text
  }

  async searchDayTranscript(dateStamp: number, query: string, signal?: AbortSignal): Promise<ArkmeRecordingDaySearchCandidate[]> {
    this.shared.assertWorkbenchEnabled()
    const dayStart = this.shared.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart)
    dayEnd.setDate(dayEnd.getDate() + 1)
    const keyword = query.trim()
    if (!keyword || Array.from(keyword).length > 64) throw new ArkmePluginError('recording-day-search-input-invalid', '当天转写关键词无效', false, 400)
    const session = await this.shared.runtime.requireSession()
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/transcripts/search', {
      start_at: dateStamp, keyword, transcript_source: 'system', limit: 50,
    }, session, signal, { bypassCache: true, lane: 'interactive-read' })
    await this.shared.ensureRecordingSession(session, signal)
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
    this.shared.assertWorkbenchEnabled()
    this.shared.validateRecordingWindow(input.window)
    const source = input.source ?? 'system'
    if (source !== 'system' && source !== 'doubao') throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
    const limit = Math.max(1, Math.min(120, Math.trunc(input.limit ?? 80)))
    const beforeCount = Math.max(0, Math.min(60, Math.trunc(input.beforeCount ?? 20)))
    const direction = input.direction ?? 'around'
    const window = input.window
    const { startAt: dayStart, endAt: dayEnd } = this.shared.recordingDayReadRange(input.dateStamp, window)
    const date = window ? input.dateStamp : this.shared.recordingDayStart(input.dateStamp).getTime()
    const session = await this.shared.runtime.requireSession()
    const env = this.shared.runtime.config.environment
    const dayKey = recordingDayCacheKey(date, window)
    const wireSource = source === 'system' ? 'primary' : 'enhanced'
    const localPrefix = 'arkme-recording-local-seek-v1'
    const timePrefix = 'arkme-recording-time-seek-v1'
    const retainedPrefix = 'arkme-recording-retained-page-v1'
    const [localKey, timeKey] = await Promise.all([this.shared.recordingRefKey(localPrefix), this.shared.recordingRefKey(timePrefix)])

    const sealLocal = (viewRef: string, offset: number, reverse: boolean, range?: [number, number]) => this.shared.sealRecordingRefWithKey(localPrefix, {
      version: 1, viewerUserId: session.userId, environment: env, dayKey, viewRef, offset, reverse, ...(range ? { range } : {}),
    }, localKey)
    const sealTime = (fromMs: number, toMs: number, dir: 'before' | 'after') => this.shared.sealRecordingRefWithKey(timePrefix, {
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
      const raw = await this.shared.openRecordingRef(localPrefix, input.cursor)
      const rawRange = Array.isArray(raw.range) && raw.range.length === 2
        && Number.isSafeInteger(raw.range[0]) && Number.isSafeInteger(raw.range[1]) && Number(raw.range[1]) >= Number(raw.range[0])
        ? [Number(raw.range[0]), Number(raw.range[1])] as [number, number]
        : undefined
      if (raw.environment !== env || raw.dayKey !== dayKey || typeof raw.viewRef !== 'string'
        || !Number.isSafeInteger(raw.offset) || typeof raw.reverse !== 'boolean'
        || (raw.range !== undefined && rawRange === undefined)) {
        throw new ArkmePluginError('recording-cursor-invalid', '转写定位分页引用无效', false, 409)
      }
      const hit = this.shared.cache?.pageDayItems(env, session.userId, dayKey, raw.viewRef, Number(raw.offset), limit, Boolean(raw.reverse), rawRange)
      await this.shared.ensureRecordingSession(session, signal)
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
      const hit = this.shared.cache?.seekDayItems(env, session.userId, dayKey, clampedTarget, beforeCount, limit)
      if (hit && hit.items.length > 0) {
        await this.shared.ensureRecordingSession(session, signal)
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
    const seekCacheGen = this.shared.cache?.getDayGeneration(env, session.userId, dayKey)
    const seekPartSeq = source === 'system'
      ? this.shared.cache?.beginDayPartRead(env, session.userId, dayKey)
      : undefined
    const skipAroundAt = !input.cursor && input.targetAtMillis !== undefined
      && this.shared.aroundAtUnsupported.env === env && Date.now() < this.shared.aroundAtUnsupported.until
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
        const result = await this.shared.transcriptVersions.query(range, wireSource, session, {
          limit,
          ...(decodedCursor ? { cursor: String(decodedCursor.cursor), snapshotId: String(decodedCursor.snapshotId) }
            : clampedTarget !== undefined ? { aroundAt: clampedTarget, beforeCount } : {}),
        }, signal)
        if (result !== undefined) {
          const canonical = await this.retainedTranscriptEnrichment(result.items, range, wireSource, session, signal)
          const [pageKey, itemKey, speakerKey, playbackKey, originRefKey] = await Promise.all([
            this.shared.recordingRefKey(retainedPrefix), this.shared.recordingRefKey('arkme-recording-item-v1'),
            this.shared.recordingRefKey('arkme-recording-speaker-v1'), this.shared.recordingRefKey('arkme-recording-retained-playback-v1'),
            this.shared.recordingOriginRefKey(),
          ])
          await this.shared.ensureRecordingSession(session, signal)
          const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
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
              const retainedPlaybackRef = playable ? this.shared.sealRecordingRefWithKey('arkme-recording-retained-playback-v1', {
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
                itemRef: '', transcriptSource: source, sessionKey: this.shared.recordingSessionKey(binding.viewerUserId, item.session_id, itemKey),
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
          const prevCursor = result.prev_cursor ? this.shared.sealRecordingRefWithKey(retainedPrefix, {
            ...pageBinding, snapshotId: result.snapshot_id, cursor: result.prev_cursor,
          }, pageKey) : ''
          const nextCursor = result.next_cursor ? this.shared.sealRecordingRefWithKey(retainedPrefix, {
            ...pageBinding, snapshotId: result.snapshot_id, cursor: result.next_cursor,
          }, pageKey) : ''
          if (source === 'system' && items.length > 0) {
            const rangeStart = prevCursor === '' ? dayStart : items[0]!.startAtMillis
            const rangeEnd = nextCursor === '' ? dayEnd : Math.max(items[0]!.startAtMillis, items.at(-1)!.startAtMillis)
            const projectedOrigins = originSealer.projectCatalog(result.origins)
            this.shared.cache?.writeDayItemsWindow(env, session.userId, dayKey, date, viewRef, items, {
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
        if (clampedTarget !== undefined) this.shared.aroundAtUnsupported = { env, until: Date.now() + 5 * 60_000 }
      }
    }

    // 4. Universal time-window fallback (works against any backend version without scanning from morning)
    let sliceStart: number, sliceEnd: number
    let targetForFocus: number | undefined
    let cursorDir: 'before' | 'after' | undefined
    let cursorFromMs = dayStart
    let cursorToMs = dayEnd
    if (input.cursor?.startsWith(`${timePrefix}.`)) {
      const raw = await this.shared.openRecordingRef(timePrefix, input.cursor)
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
        const page = await this.shared.readOwner.completeDay({ startAt: Math.max(0, queryStart), endAt: queryEnd }, wireSource, session, signal, 3)
        const section = await this.ownerTranscriptSection(page, source, session, signal)
        const [itemKey, speakerKey, originRefKey] = await Promise.all([
          this.shared.recordingRefKey('arkme-recording-item-v1'), this.shared.recordingRefKey('arkme-recording-speaker-v1'),
          this.shared.recordingOriginRefKey(),
        ])
        await this.shared.ensureRecordingSession(session, signal)
        const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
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

  async readDayPage(dateStamp: number, session: ArkmeSessionCredentials, options: ArkmeRecordingTranscriptPageOptions) {
    this.shared.validateRecordingWindow(options.window)
    let window = options.window
    const source = options.source ?? 'system'
    if (source !== 'system' && source !== 'doubao') throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
    const originRefKey = await this.shared.recordingOriginRefKey()
    const rawOriginKeys = openRecordingOriginKeys(options.originKeys, this.shared.recordingOriginBinding(session.userId), originRefKey)
    const originFilter = rawOriginKeys ? rawOriginKeys.join('\0') : ''
    let continuation: RecordingDayReadCursor | undefined
    if (options.cursor !== undefined && options.cursor !== '') {
      if (options.cursor.length > 8 * 1024 * 1024) throw new ArkmePluginError('recording-cursor-invalid', '录音分页引用无效', false, 400)
      // This authenticated ciphertext is only generated by this Host. Audio
      // revisions, account, date and source are checked again on every page.
      const raw = await this.shared.openRecordingRef('arkme-recording-page-v1', options.cursor)
      const cursorOriginFilter = typeof raw.originFilter === 'string' ? raw.originFilter : ''
      if (raw.dateStamp !== dateStamp || raw.source !== source || cursorOriginFilter !== originFilter || raw.continuation === null
        || typeof raw.continuation !== 'object' || !Array.isArray((raw.continuation as RecordingDayReadCursor).positions)) {
        throw new ArkmePluginError('recording-cursor-invalid', '录音分页引用不匹配，请刷新后重试', false, 409)
      }
      const boundWindow = raw.window as ArkmeRecordingWindow | undefined
      this.shared.validateRecordingWindow(boundWindow)
      if (window && (!boundWindow || window.dateStamp !== boundWindow.dateStamp || window.endStamp !== boundWindow.endStamp || window.timeZone !== boundWindow.timeZone || window.date !== boundWindow.date)) throw new ArkmePluginError('recording-cursor-invalid', '录音日期范围已变化', false, 409)
      window = boundWindow
      continuation = raw.continuation as RecordingDayReadCursor
    }
    const dayStart = window ? new Date(window.dateStamp) : this.shared.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart); if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const page = await this.shared.readOwner.dayPage({ startAt: Math.max(0, dayStart.getTime()), endAt: dayEnd.getTime() }, source === 'system' ? 'primary' : 'enhanced', session, continuation, options.signal, Infinity, rawOriginKeys)
    return { ...page, window, originFilter }
  }

  async recordingTranscriptPageWithSession(dateStamp: number, session: ArkmeSessionCredentials, options: ArkmeRecordingTranscriptPageOptions): Promise<ArkmeRecordingTranscriptPage> {
    const date = options.window || options.cursor ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    const source = options.source ?? 'system'
    const initialDayKey = recordingDayCacheKey(date, options.window)
    const pageCacheGen = options.cursor
      ? this.shared.cache?.getDayGeneration(this.shared.runtime.config.environment, session.userId, initialDayKey)
      : undefined
    const pagePartSeq = !options.cursor && source === 'system' && !options.versionRef && !options.originKeys?.length
      ? this.shared.cache?.beginDayPartRead(this.shared.runtime.config.environment, session.userId, initialDayKey)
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
        this.shared.cache?.writeDayPart(this.shared.runtime.config.environment, session.userId, dayKey, date, {
          dateStamp: date, totalDurationMillis: resultPage.totalDurationMillis, transcript: resultPage,
        }, pagePartSeq !== undefined && dayKey === initialDayKey ? { requestSeq: pagePartSeq } : undefined)
      } else if (resultPage.state !== 'error') {
        this.shared.cache?.writeDayItemsWindow(this.shared.runtime.config.environment, session.userId, dayKey, date, resultPage.viewRef, resultPage.items, {
          extendPrefix: { fromCursor: options.cursor, nextCursor: resultPage.nextCursor },
          ...(resultPage.retainedSnapshot ? { retainedSnapshot: true } : {}),
          ...(resultPage.origins && resultPage.origins.length > 0 ? { origins: resultPage.origins } : {}),
          ...(pageCacheGen !== undefined ? { expectedGeneration: pageCacheGen } : {}),
        })
      }
    }
    return resultPage
  }

  retainedTranscriptRange(date: number, window?: ArkmeRecordingWindow): RetainedTranscriptRange {
    const { startAt, endAt } = this.shared.recordingDayReadRange(date, window)
    return {
      start_at: Math.max(0, startAt), end_at: endAt,
      tz_offset: window ? recordingBatchOffset(startAt, window.timeZone) : -new Date(startAt).getTimezoneOffset() * 60_000,
    }
  }

  async recordingTranscriptVersions(date: number, options: Pick<ArkmeRecordingTranscriptPageOptions, 'cursor' | 'window' | 'source' | 'signal'> = {}): Promise<import('../../types.js').ArkmeRecordingTranscriptVersionPage> {
    this.shared.assertWorkbenchEnabled()
    const range = this.retainedTranscriptRange(date, options.window)
    const session = await this.shared.runtime.requireSession()
    const prefix = 'arkme-recording-retained-versions-v1'
    const source = options.source ?? 'system'
    const binding = { version: 1, viewerUserId: session.userId, environment: this.shared.runtime.config.environment, ...range, source }
    const cursor = options.cursor ? await this.openRetainedRef(prefix, options.cursor, binding) : undefined
    const result = await this.shared.transcriptVersions.list(range, source === 'system' ? 'primary' : 'enhanced', session, String(cursor?.cursor ?? ''), options.signal)
    const key = await this.shared.recordingRefKey(prefix)
    await this.shared.ensureRecordingSession(session, options.signal)
    if (!result) return { supported: false, versions: [], nextCursor: '' }
    return {
      supported: true,
      versions: result.versions.map(version => ({
        versionRef: this.shared.sealRecordingRefWithKey(prefix, { ...binding, versionId: version.id }, key),
        createdAtMillis: version.created_at,
      })),
      nextCursor: result.next_cursor ? this.shared.sealRecordingRefWithKey(prefix, { ...binding, cursor: result.next_cursor }, key) : '',
    }
  }

  async openRetainedRef(prefix: string, ref: string, binding: object) {
    if (ref.length > 16384) throw new ArkmePluginError('recording-cursor-invalid', '转写版本引用无效', false, 400)
    const raw = await this.shared.openRecordingRef(prefix, ref)
    if (Object.entries(binding).some(([key, value]) => raw[key] !== value)) {
      throw new ArkmePluginError('recording-cursor-invalid', '转写版本与当前账号或日期不匹配', false, 409)
    }
    return raw
  }

  async readCurrentOrHistoricalTranscriptPage(date: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, options: ArkmeRecordingTranscriptPageOptions): Promise<{ page: ArkmeRecordingTranscriptPage; generationItems: RecordingGenerationTranscriptItem[] } | undefined> {
    const range = this.retainedTranscriptRange(date, options.window)
    const binding = { version: 1, viewerUserId: session.userId, environment: this.shared.runtime.config.environment, ...range }
    const prefix = 'arkme-recording-retained-page-v1'
    const originBinding = this.shared.recordingOriginBinding(session.userId)
    const originKeyBuf = await this.shared.recordingOriginRefKey()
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
    const result = await this.shared.transcriptVersions.query(range, wireSource, session, {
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
      this.shared.recordingRefKey(prefix), this.shared.recordingRefKey('arkme-recording-item-v1'),
      this.shared.recordingRefKey('arkme-recording-speaker-v1'), this.shared.recordingRefKey('arkme-recording-retained-playback-v1'),
    ])
    await this.shared.ensureRecordingSession(session, options.signal)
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
      const retainedPlaybackRef = playable ? this.shared.sealRecordingRefWithKey('arkme-recording-retained-playback-v1', {
        version: 1, viewerUserId: session.userId, environment: this.shared.runtime.config.environment, sessionId: item.session_id,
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
        itemRef: '', transcriptSource: source, sessionKey: this.shared.recordingSessionKey(binding.viewerUserId, item.session_id, itemKey),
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
      nextCursor: result.next_cursor ? this.shared.sealRecordingRefWithKey(prefix, {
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

  projectRetainedFallbackSpeaker(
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

  async retainedTranscriptEnrichment(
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
      let page = await this.shared.readOwner.dayPage({ startAt, endAt }, source, session, undefined, signal, 200, rawOriginKeys, false)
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
        page = await this.shared.readOwner.dayPage({ startAt, endAt }, source, session, page.next, signal, 200, rawOriginKeys, false)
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

  async projectWorkbenchPage(dateStamp: number, source: ArkmeRecordingTranscriptSource, page: RecordingOwnerDayPage & { window?: ArkmeRecordingWindow | undefined; originFilter?: string }, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingTranscriptPage> {
    const section = await this.ownerTranscriptSection(page, source, session, signal)
    const [key, pageKey, speakerRefKey, originRefKey] = await Promise.all([
      this.shared.recordingRefKey('arkme-recording-item-v1'),
      this.shared.recordingRefKey('arkme-recording-page-v1'),
      this.shared.recordingRefKey('arkme-recording-speaker-v1'),
      this.shared.recordingOriginRefKey(),
    ])
    await this.shared.ensureRecordingSession(session, signal)
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originRefKey)
    const origins = originSealer.projectCatalog(page.origins)
    const viewPayload = page.originFilter
      ? { viewer: session.userId, dateStamp, source, window: page.window, views: page.views, originFilter: page.originFilter }
      : { viewer: session.userId, dateStamp, source, window: page.window, views: page.views }
    const viewRef = createHmac('sha256', pageKey).update(JSON.stringify(viewPayload)).digest('base64url')
    const nextCursor = page.next === undefined ? '' : this.shared.sealRecordingRefWithKey('arkme-recording-page-v1', {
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

  workbenchItem(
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
      itemRef: this.shared.sealRecordingRefWithKey('arkme-recording-item-v1', payload, refKey),
      ...(item.transcriptSource !== 'system' || !item.searchVersion && (item.textStartOffset !== 0 || item.textEndOffset !== item.textTotalLength) ? {} : {
        searchIdentityHash: recordingSearchIdentityHash({sessionId:item.sessionId,childId:item.childId,itemIndex:item.asrItemIndex,transcriptSource:item.transcriptSource}),
        searchVersion: item.searchVersion ?? recordingSearchVersion(item),
      }),
      transcriptSource: item.transcriptSource,
      sessionKey: this.shared.recordingSessionKey(viewerUserId, item.sessionId, refKey),
      ...(item.sessionStartAtMillis === undefined ? {} : { sessionStartAtMillis: item.sessionStartAtMillis }),
      ...(originKey ? { originKey } : {}),
      ...(originFileName ? { originFileName } : {}),
      startAtMillis: item.startAtMillis,
      endAtMillis: item.endAtMillis,
      speakerNumber: item.speakerNumber,
      speakerKey: createHmac('sha256', refKey).update(`speaker:${item.speakerDisplayIdentity}`).digest('base64url'),
      ...(item.formalSpeakerId === '' ? {} : { assignedSpeakerOptionKey: this.shared.recordingSpeakerOptionKey(speakerRefKey, viewerUserId, 'speaker', item.speakerReference) }),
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

  recordingToolTranscriptItem(item: ArkmeRecordingPrivateTranscriptItem): ArkmeRecordingTranscriptItem {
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

  async completeRecordingRows(date: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingPrivateTranscriptItem[]> {
    const start = window ? new Date(window.dateStamp) : this.shared.recordingDayStart(date)
    const end = new Date(start); if (window) end.setTime(window.endStamp); else end.setDate(end.getDate() + 1)
    const page = await this.shared.readOwner.completeDay({ startAt: Math.max(0, start.getTime()), endAt: end.getTime() }, source === 'system' ? 'primary' : 'enhanced', session, signal)
    return (await this.ownerTranscriptSection(page, source, session, signal)).items
  }

  async readDayOverviewSnapshot(dateStamp: number, viewRef: string, cursor: string, signal?: AbortSignal, onFragment?: (item: RecordingOwnerFragment) => void) {
    this.shared.assertWorkbenchEnabled()
    if (!cursor || cursor.length > 8 * 1024 * 1024 || !viewRef) throw new ArkmePluginError('recording-cursor-invalid', '全天概览引用无效，请刷新后重试', false, 400)
    const session = await this.shared.runtime.requireSession()
    const raw = await this.shared.openRecordingRef('arkme-recording-page-v1', cursor)
    const source = raw.source as ArkmeRecordingTranscriptSource, window = raw.window as ArkmeRecordingWindow | undefined
    this.shared.validateRecordingWindow(window)
    if (raw.dateStamp !== dateStamp || !['system', 'doubao'].includes(source) || !raw.continuation || typeof raw.continuation !== 'object'
      || !Array.isArray((raw.continuation as RecordingDayReadCursor).positions)) throw new ArkmePluginError('recording-cursor-invalid', '全天概览日期或来源不匹配', false, 409)
    const continuation = raw.continuation as RecordingDayReadCursor
    const key = await this.shared.recordingRefKey('arkme-recording-page-v1')
    const views = continuation.positions.map(position => ({ recording_uid: position.fact.recording_uid, revision: position.revision, source: continuation.source }))
    const expected = createHmac('sha256', key).update(JSON.stringify({ viewer: session.userId, dateStamp, source, window, views })).digest('base64url')
    if (viewRef !== expected) throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
    const dayStart = window ? window.dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    const dayEnd = new Date(dayStart); if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const preReadDayGen = this.shared.cache?.getDayGeneration(
      this.shared.runtime.config.environment,
      session.userId,
      recordingDayCacheKey(window ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime(), window),
    )
    const page = await this.shared.overviewReadOwner.dayOverview({ startAt: Math.max(0, dayStart), endAt: dayEnd.getTime() },
      source === 'system' ? 'primary' : 'enhanced', session, continuation, signal, onFragment)
    const profiles = await this.shared.recordingSpeakerProfiles([...new Set(page.items.flatMap(item => item.speaker.userId === undefined ? [] : [item.speaker.userId]))], session, signal, false, 'interactive-read')
    const [itemKey, speakerKey, originKey] = await Promise.all([
      this.shared.recordingRefKey('arkme-recording-item-v1'),
      this.shared.recordingRefKey('arkme-recording-speaker-v1'),
      this.shared.recordingOriginRefKey(),
    ])
    await this.shared.ensureRecordingSession(session, signal)
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originKey)
    return { page, profiles, session, itemKey, speakerKey, originSealer, window, preReadDayGen }
  }

  async privateTranscriptSource(sessionRef:string){const item=await this.shared.openRecordingImportSessionRef(sessionRef);return {kind:'recording' as const,source_uid:item.sessionId}}

  async validatePrivateTranscriptImport(itemRef:string,scope:string,id:string){
    const item=await this.hooks.openRecordingItemRef(itemRef)
    const expected=createHash('sha256').update(`${item.viewerUserId}:${item.sessionId}:${item.childId}:${item.transcriptSource==='system'?'primary':'enhanced'}:${item.asrItemIndex}`).digest('base64url')
    if(scope!==`recording:${item.dateStamp}`||id!==expected)throw new ArkmePluginError('transcript-import-source-invalid','本机更正与所选录音片段不一致，原数据已保留',false,400)
  }

  async privateTranscriptTarget(itemRef:string):Promise<import('../../transcript-view-contract.js').TranscriptViewTarget> {
    const item=await this.hooks.openRecordingItemRef(itemRef)
    return {kind:'recording',source_uid:item.sessionId,segment_uid:`${item.childId}:${item.transcriptSource==='system'?'primary':'enhanced'}:${item.asrItemIndex}`}
  }

  async excerptSource(itemRef:string):Promise<Extract<import('../../record-excerpt.js').RecordExcerptSource,{kind:'recording_segment'}>>{
    const item=await this.hooks.openRecordingItemRef(itemRef)
    return {kind:'recording_segment',recording_uid:item.sessionId,segment_uid:JSON.stringify([item.childId,item.asrItemIndex,item.transcriptSource,item.dateStamp,item.startAtMillis,item.endAtMillis,item.window??null])}
  }

  async prepareExcerptSelection(itemRef:string,quote:SelectedTextNoteQuote,signal?:AbortSignal) {
    const item=await this.hooks.openRecordingItemRef(itemRef),source=await this.excerptSource(itemRef)
    if(!quote.sourceSelection)return {source}
    const original=await this.excerptOriginal(item.sessionId,source.segment_uid!,signal)
    const fullDigest=createHash('sha256').update(quoteSourceContent({textContent:original.text,textFormat:'plain'})).digest('hex')
    if(quote.sourceSelection.source_digest===fullDigest)matchExcerptOriginal(original,quote)
    const selection=quote.sourceSelection.source_digest===fullDigest?quote.sourceSelection
      :rebaseExcerptSelection(original.text,item.textStartOffset??-1,item.textEndOffset??-1,quote)
    return {source,sourceSelection:selection}
  }

  async excerptOriginal(recordingUid:string,segmentUid:string,signal?:AbortSignal):Promise<import('../../record-excerpt.js').RecordExcerptOriginal> {
    let key:unknown;try{key=JSON.parse(segmentUid)}catch{throw new ArkmePluginError('excerpt-source-unavailable','录音缺少精确来源位置',false,404)}
    if(!Array.isArray(key)||key.length!==7||typeof key[0]!=='string'||!Number.isSafeInteger(key[1])||!['system','doubao'].includes(key[2])||![key[3],key[4],key[5]].every(Number.isSafeInteger)||key[5]<=key[4])throw new ArkmePluginError('excerpt-source-unavailable','录音缺少精确来源位置',false,404)
    const window=key[6]===null?undefined:key[6] as ArkmeRecordingWindow;this.shared.validateRecordingWindow(window)
    const session=await this.shared.runtime.requireSession(),scoped=signal?AbortSignal.any([signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)
    let cursor='',revision='',text='',offset=0,previousIndex=-1,previousEnd=-1
    // Read only the selected clip's interval; retain its text, never an entire day.
    do {
      const page=await this.shared.readOwner.transcript(recordingUid,key[2]==='system'?'primary':'enhanced',{startAt:key[4],endAt:key[5]},session,{cursor,revision,limit:100},scoped)
      revision=page.revision
      for(const item of page.items){
        if(item.index<previousIndex||item.index===previousIndex&&item.textStart!==previousEnd)throw new ArkmePluginError('excerpt-source-unavailable','录音分页位置无效',false,502)
        previousIndex=item.index;previousEnd=item.textEnd
        if(item.locator.child_id!==key[0]||item.locator.ordinal!==key[1]||item.startAt!==key[4]||item.endAt!==key[5])continue
        if(item.textStart!==offset)throw new ArkmePluginError('excerpt-source-unavailable','原转写已变化，请重新打开',false,409)
        text+=item.text;offset=item.textEnd
        if(Buffer.byteLength(text,'utf8')>512*1024)throw new ArkmePluginError('excerpt-source-too-large','原文过长，请在来源录音查看',false,413)
        if(offset===item.textTotal){await this.shared.ensureRecordingSession(session,scoped);return {title:'录音原文',text,at:item.startAt}}
      }
      cursor=page.nextCursor
    }while(cursor!=='')
    throw new ArkmePluginError('excerpt-source-unavailable','原转写已删除或无权查看',false,404)
  }
}
