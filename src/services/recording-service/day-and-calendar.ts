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
  retainedTranscriptLocatorKey,
  safeFailureMessage,
  speakerUserIds,
  type ArkmeRecordingPrivateTranscriptItem,
  type RecordingItemRefPayload,
} from './shared.js'
import type { RecordingTranscriptAndSeek } from './transcript-and-seek.js'

export interface RecordingDayHooks {
  generateRecordingProjection(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    routeKey: string,
    signal?: AbortSignal,
    window?: ArkmeRecordingWindow,
    binding?: ModelBinding,
    accountScope?: string,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>>
}

/** Calendar summaries, cached day reads, day parts, full-day overviews, comparisons, and projections. */
export class RecordingDayAndCalendar {
  constructor(
    private readonly shared: RecordingSharedContext,
    private readonly transcript: RecordingTranscriptAndSeek,
    private readonly hooks: RecordingDayHooks,
  ) {}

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
    const session = await this.shared.runtime.requireSession()
    const readCalendar = (start: number, end: number) => this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
      await this.shared.ensureRecordingSession(session, signal)
      const result: ArkmeRecordingCalendarMonth = { fromStamp: from, toStamp: to, days }
      this.shared.cache?.writeCalendar(this.shared.runtime.config.environment, session.userId, recordingCalendarCacheKey(from, to, timeZone), result)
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
    this.shared.cache?.writeCalendar(this.shared.runtime.config.environment, session.userId, recordingCalendarCacheKey(from, to, timeZone), result)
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
    const session = await this.shared.runtime.requireSession()
    const cached = this.shared.cache?.readCalendar(this.shared.runtime.config.environment, session.userId, recordingCalendarCacheKey(from, to, timeZone)) ?? null
    await this.shared.ensureRecordingSession(session, signal)
    return cached
  }

  async readCachedRecordingDay(
    dateStamp: number,
    window?: ArkmeRecordingWindow,
    limit = 120,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingCachedDaySnapshot | null> {
    this.shared.validateRecordingWindow(window)
    if (window && (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000)) return null
    const date = window ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    const session = await this.shared.runtime.requireSession()
    const cached = this.shared.cache?.readDay(this.shared.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), limit) ?? null
    await this.shared.ensureRecordingSession(session, signal)
    return cached
  }

  async accessRecordingSurfaceState(
    state?: ArkmeRecordingSurfaceState,
    signal?: AbortSignal,
    expectedAccountKey?: string,
  ): Promise<ArkmeRecordingSurfaceState | null> {
    const session = await this.shared.runtime.requireSession()
    const env = this.shared.runtime.config.environment
    if (expectedAccountKey !== undefined && expectedAccountKey !== `${env}:${session.userId}`) {
      return null
    }
    if (state !== undefined) {
      this.shared.cache?.writeSurfaceState(env, session.userId, state)
      await this.shared.ensureRecordingSession(session, signal)
      return state
    }
    const cached = this.shared.cache?.readSurfaceState(env, session.userId) ?? null
    await this.shared.ensureRecordingSession(session, signal)
    return cached
  }

  async recordingDayOverview(
    dateStamp: number,
    viewRef: string,
    cursor: string,
    signal?: AbortSignal,
    options?: { window?: ArkmeRecordingWindow; source?: ArkmeRecordingTranscriptSource; retainedSnapshot?: boolean },
  ): Promise<import('../../types.js').ArkmeRecordingDayOverview> {
    if (options?.retainedSnapshot === true || cursor.startsWith('arkme-recording-retained-page-v1.') || (!cursor && options?.window !== undefined)) {
      return await this.recordingRetainedDayOverview(dateStamp, viewRef, cursor, signal, options)
    }
    const { page, profiles, session, itemKey, speakerKey, originSealer, window: resolvedWindow, preReadDayGen } = await this.transcript.readDayOverviewSnapshot(dateStamp, viewRef, cursor, signal)
    const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
    let textCount = 0
    const items = page.items.map(item => {
      const value = this.transcript.workbenchItem(dateStamp, this.transcript.ownerTranscriptItem({ ...item, text: '' }, session.userId, profiles), session.userId, itemKey, speakerKey, resolvedWindow, originSealer)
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
    const overview: import('../../types.js').ArkmeRecordingDayOverview = {
      viewRef, items, metrics: { ...projectRecordingDailyMetrics(page.storage, [], page.asrInput), textCount, speakerTextCounts },
    }
    const date = resolvedWindow ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    this.shared.cache?.writeDayOverview(
      this.shared.runtime.config.environment,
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

  async enrichOverviewSpeakerAnchors(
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
          const page = await this.shared.overviewReadOwner.transcript(
            entry.sessionId, wireSource, { startAt: entry.startAt, endAt: entry.endAt }, session, { limit: 10 }, signal,
          )
          const match = page.items.find(item =>
            item.locator.child_id === entry.childId && item.locator.ordinal === entry.asrItemIndex
            && item.startAt === entry.startAt && item.endAt === entry.endAt)
          if (!match) continue
          const profiles = match.speaker.userId === undefined
            ? new Map<number, { displayName: string; avatarRef?: string }>()
            : await this.shared.recordingSpeakerProfiles([match.speaker.userId], session, signal, false, 'background-read')
          const projected = this.transcript.workbenchItem(date, this.transcript.ownerTranscriptItem(match, session.userId, profiles), session.userId, itemKey, speakerKey, window)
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

  async recordingRetainedDayOverview(
    dateStamp: number,
    viewRef: string,
    cursor: string,
    signal?: AbortSignal,
    options?: { window?: ArkmeRecordingWindow; source?: ArkmeRecordingTranscriptSource },
  ): Promise<import('../../types.js').ArkmeRecordingDayOverview> {
    this.shared.assertWorkbenchEnabled()
    this.shared.validateRecordingWindow(options?.window)
    const session = await this.shared.runtime.requireSession()
    const env = this.shared.runtime.config.environment
    const prefix = 'arkme-recording-retained-page-v1'
    let source = options?.source ?? 'system'
    let window = options?.window
    let expectedSnapshotId: string | undefined
    if (cursor.startsWith(`${prefix}.`)) {
      if (cursor.length > 16384 || !viewRef) throw new ArkmePluginError('recording-cursor-invalid', '全天概览引用无效，请刷新后重试', false, 400)
      const raw = await this.shared.openRecordingRef(prefix, cursor)
      const cursorSource = raw.source as ArkmeRecordingTranscriptSource
      const cursorWindow = (raw.window as ArkmeRecordingWindow | undefined) ?? window
      this.shared.validateRecordingWindow(cursorWindow)
      if (raw.version !== 1 || raw.viewerUserId !== session.userId || raw.environment !== env
        || (raw.dateStamp !== undefined && raw.dateStamp !== dateStamp)
        || !['system', 'doubao'].includes(cursorSource) || raw.versionId !== ''
        || typeof raw.snapshotId !== 'string' || !raw.snapshotId
        || (options?.source !== undefined && options.source !== cursorSource)) {
        throw new ArkmePluginError('recording-cursor-invalid', '全天概览日期或来源不匹配', false, 409)
      }
      source = cursorSource
      window = cursorWindow
      const checkDate = window ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
      const checkRange = this.transcript.retainedTranscriptRange(checkDate, window)
      if (raw.start_at !== checkRange.start_at || raw.end_at !== checkRange.end_at || raw.tz_offset !== checkRange.tz_offset) {
        throw new ArkmePluginError('recording-cursor-invalid', '全天概览日期或来源不匹配', false, 409)
      }
      expectedSnapshotId = raw.snapshotId
    }
    if (source !== 'system' && source !== 'doubao') throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
    const date = window ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    const range = this.transcript.retainedTranscriptRange(date, window)
    const dayKey = recordingDayCacheKey(date, window)
    const overviewCacheGen = this.shared.cache?.getDayGeneration(env, session.userId, dayKey)
    const wireSource = source === 'system' ? 'primary' : 'enhanced'
    const pageBinding = { version: 1, viewerUserId: session.userId, environment: env, ...range, source, versionId: '' }
    const [pageKey, itemKey, speakerKey, originKey] = await Promise.all([
      this.shared.recordingRefKey(prefix), this.shared.recordingRefKey('arkme-recording-item-v1'), this.shared.recordingRefKey('arkme-recording-speaker-v1'), this.shared.recordingOriginRefKey(),
    ])
    if (expectedSnapshotId) {
      const expectedViewRef = createHmac('sha256', pageKey).update(JSON.stringify([pageBinding, expectedSnapshotId])).digest('base64url')
      if (viewRef !== expectedViewRef) throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409)
    }
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originKey)

    const cachedFp = source === 'system' ? this.shared.cache?.readOverviewFingerprint(env, session.userId, dayKey) : null
    const cachedOverviewHasSessionKeys = cachedFp?.overview.items.every(item => typeof item.sessionKey === 'string' && item.sessionKey !== '') === true
    const canCheckUnchanged = Boolean(cachedFp && cachedOverviewHasSessionKeys && (!viewRef || cachedFp.viewRef === viewRef) && cachedFp.rawSnapshotId && cachedFp.overviewHash)
    const knownSnapshotId = canCheckUnchanged ? cachedFp!.rawSnapshotId : undefined
    const knownOverviewHash = canCheckUnchanged ? cachedFp!.overviewHash : undefined
    const firstOverview = await this.shared.transcriptVersions.overview(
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
      await this.shared.ensureRecordingSession(session, signal)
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
        const nextPage = await this.shared.transcriptVersions.overview(range, wireSource, session, {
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
      const readMetadata = async (): Promise<Map<string, import('../recording-read-owner.js').RecordingOwnerTranscriptPage>> => {
        if (playableSessionIds.size === 0) return new Map()
        try {
          return await this.shared.overviewReadOwner.metadataByRecordings([...playableSessionIds], { startAt: range.start_at, endAt: range.end_at }, wireSource, session, signal)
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
          ? this.shared.recordingSpeakerProfiles([...speakerUserIds], session, signal, false, 'background-read')
          : Promise.resolve(new Map<number, { displayName: string; avatarRef?: string }>()),
      ])
      await this.shared.ensureRecordingSession(session, signal)

      const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
      let textCount = 0
      const items: import('../../types.js').ArkmeRecordingOverviewItem[] = overviewItems.map(item => {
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
          const ownerItem = this.transcript.ownerTranscriptItem(fragment, session.userId, profiles)
          const value = hasEditableRef
            ? this.transcript.workbenchItem(date, ownerItem, session.userId, itemKey, speakerKey, window)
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
            sessionKey: value ? value.sessionKey : this.shared.recordingSessionKey(session.userId, item.session_id, itemKey),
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
          sessionKey: this.shared.recordingSessionKey(session.userId, item.session_id, itemKey),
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
      let metrics: (import('../../types.js').ArkmeRecordingDailyMetrics & { speakerTextCounts: Readonly<Record<string, number>> }) | undefined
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
      const overview: import('../../types.js').ArkmeRecordingDayOverview = {
        viewRef: computedViewRef, items, ...(metrics === undefined ? {} : { metrics }),
      }
      // If metadata enrichment failed or was incomplete, cache the overview for instant offline/restart display
      // without storing unchanged fingerprints so the next online SWR check retries metadata and restores itemRefs.
      const metadataIncomplete = metadataFailed || metadataMap.size < playableSessionIds.size
      if (source === 'system') {
        this.shared.cache?.writeDayOverview(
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
    const playbackKey = await this.shared.recordingRefKey('arkme-recording-retained-playback-v1')
    const allItems: RetainedTranscriptItem[] = []
    let fallbackOrigins: RawAudioRecordingOrigin[] | undefined
    const fallbackSessionOrigins: Record<string, string> = Object.create(null) as Record<string, string>
    const fallbackSessionFileNames: Record<string, string> = Object.create(null) as Record<string, string>
    let nextCursor = ''
    let snapshotId = ''
    const seenCursors = new Set<string>()
    do {
      signal?.throwIfAborted()
      const page = await this.shared.transcriptVersions.query(range, wireSource, session, {
        limit: 200,
        ...(nextCursor ? { cursor: nextCursor, snapshotId } : {}),
      }, signal)
      if (!page) {
        // Backend does not even have /transcripts/current/query; fall back to owner snapshot if cursor was supplied.
        if (cursor) {
          const fallback = await this.transcript.readDayOverviewSnapshot(dateStamp, viewRef, cursor, signal)
          const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
          let textCount = 0
          const items = fallback.page.items.map(item => {
            const value = this.transcript.workbenchItem(dateStamp, this.transcript.ownerTranscriptItem({ ...item, text: '' }, session.userId, fallback.profiles), session.userId, fallback.itemKey, fallback.speakerKey, fallback.window, fallback.originSealer)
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
    await this.shared.ensureRecordingSession(session, signal)

    const speakerTextCounts: Record<string, number> = Object.create(null) as Record<string, number>
    let textCount = 0
    const speakerAnchors: Array<{ index: number; sessionId: string; childId: string; asrItemIndex: number; startAt: number; endAt: number }> = []
    const seenSpeakerAnchors = new Set<string>()
    const cachedWorkbenchItems: ArkmeRecordingWorkbenchItem[] = []
    const items: import('../../types.js').ArkmeRecordingOverviewItem[] = allItems.map((item, index) => {
      const partial = isPartialRetainedTranscript(item)
      const playable = item.playable && !partial
      const isBackground = item.is_background === true
      const recordingBelongsToViewer = item.memory_owner_user_id === undefined ? undefined : item.memory_owner_user_id === session.userId
      const activeRanges = partial || !item.playable ? item.active_ranges?.map(r => ({ startAtMillis: r.start_at, endAtMillis: r.end_at })) : undefined
      const activeTiming = activeRanges ? { activeRanges, activeRangesComplete: item.active_ranges_complete === true } : {}
      const fallbackSpeaker = this.transcript.projectRetainedFallbackSpeaker(item, session.userId, itemKey, speakerKey)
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
      const retainedPlaybackRef = playable ? this.shared.sealRecordingRefWithKey('arkme-recording-retained-playback-v1', {
        version: 1, viewerUserId: session.userId, environment: env, sessionId: item.session_id,
        startAt: item.start_at, endAt: item.end_at, textDigest: createHash('sha256').update(item.text).digest('hex'),
        locator: { child_id: item.child_id, source: wireSource, ordinal: item.asr_item_index },
      }, playbackKey) : undefined
      const rawOriginKey = fallbackSessionOrigins[item.session_id]
      const sealedOriginKey = rawOriginKey ? originSealer.seal(rawOriginKey) : undefined
      const originFileName = fallbackSessionFileNames[item.session_id]
      const sessionKeyValue = this.shared.recordingSessionKey(session.userId, item.session_id, itemKey)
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
    const overview: import('../../types.js').ArkmeRecordingDayOverview = {
      viewRef: computedViewRef, items,
      metrics: { ...projectRecordingDailyMetrics({ bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 1 }, []), textCount, speakerTextCounts },
    }
    if (source === 'system') {
      this.shared.cache?.writeDayOverview(
        env, session.userId, dayKey, date, computedViewRef, overview, snapshotId, '',
        overviewCacheGen !== undefined ? { expectedGeneration: overviewCacheGen } : undefined,
      )
    }
    if (source === 'system' && cachedWorkbenchItems.length > 0) {
      const projectedFallbackOrigins = originSealer.projectCatalog(fallbackOrigins)
      this.shared.cache?.writeDayItemsWindow(env, session.userId, dayKey, date, computedViewRef, cachedWorkbenchItems, {
        complete: true,
        retainedSnapshot: true,
        ...(projectedFallbackOrigins ? { origins: projectedFallbackOrigins } : {}),
        ...(overviewCacheGen !== undefined ? { expectedGeneration: overviewCacheGen } : {}),
      })
    }
    return overview
  }

  /** Jump directly to a target timestamp in a day without scanning earlier pages. */

  async recordingComparison(dateStamp: number, signal?: AbortSignal): Promise<ArkmeRecordingComparison> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const date = this.shared.recordingDayStart(dateStamp).getTime()
    const [system, doubao] = await Promise.all([
      this.transcript.readDayPage(date, session, { source: 'system', signal }), this.transcript.readDayPage(date, session, { source: 'doubao', signal }),
    ])
    const [primary, enhanced] = await Promise.all([
      this.transcript.projectWorkbenchPage(date, 'system', system, session, signal), this.transcript.projectWorkbenchPage(date, 'doubao', doubao, session, signal),
    ])
    await this.shared.ensureRecordingSession(session, signal)
    return { dateStamp: date, system: primary, doubao: enhanced,
      candidateCount: doubao.coverage.candidate_count, failedCount: doubao.coverage.failed_count, silentCount: doubao.coverage.silent_count }

  }

  async startRecordingComparison(dateStamp: number, signal?: AbortSignal): Promise<{ queuedCount: number; inFlightCount: number; missingAudioCount: number }> {
    this.shared.assertWorkbenchEnabled()
    const date = this.shared.recordingDayStart(dateStamp).getTime()
    const session = await this.shared.runtime.requireSession()
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/audio/doubao-asr/backfill-day', { start_at: date }, session, signal)
    return { queuedCount: numberValue(data.queued_child_count), inFlightCount: numberValue(data.in_flight_child_count), missingAudioCount: numberValue(data.missing_audio_child_count) }
  }

  async recordingProjection(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    signal?: AbortSignal,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> {
    return await this.recordingProjectionWithSession(dateStamp, kind, await this.shared.runtime.requireSession(), signal)
  }

  async recordingGenerationSource(date: number, session: ArkmeSessionCredentials, signal?: AbortSignal, window?: ArkmeRecordingWindow) {
    const options = { ...(window ? { window } : {}), signal }
    const first = await this.transcript.readCurrentOrHistoricalTranscriptPage(date, 'system', session, options)
    if (!first) return this.transcript.recordingTranscriptWithSession(date, session, signal, window)
    const items = first.generationItems
    let { page } = first
    // Read the continuation from the same snapshot.
    const cursors = new Set<string>()
    while (page.nextCursor) {
      if (cursors.has(page.nextCursor)) throw new ArkmePluginError('recording-cursor-invalid', '录音分页未前进', true, 502)
      cursors.add(page.nextCursor)
      const next = await this.transcript.readCurrentOrHistoricalTranscriptPage(date, 'system', session, { ...options, cursor: page.nextCursor })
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
    this.shared.assertWorkbenchEnabled()
    this.shared.validateRecordingWindow(window)
    const normalizedRouteKey = routeKey.trim()
    if (normalizedRouteKey.length > 256) {
      throw new ArkmePluginError('recording-summary-model-route-invalid', '录音总结模型无效', false, 400)
    }
    const dayStart = window ? new Date(window.dateStamp) : this.shared.recordingDayStart(dateStamp)
    const session = await this.shared.runtime.requireSession()
    if (expectedAccountScope !== undefined && expectedAccountScope !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('recording-analysis-account-changed','账号已切换，请重新操作',false,409)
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
    await this.shared.ensureRecordingSession(session,signal)
    const response = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
      this.shared.cache?.writeDayPart(this.shared.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), date, {
        dateStamp: date, [kind]: resolved,
      })
      return resolved
    } catch (reason) {
      if (signal?.aborted === true) throw reason
      // The owner accepted the write. A failed immediate read must not invite a duplicate retry.
      const fallback = { state: 'processing' as const, items: [], message: '内容仍在生成' }
      const date = window ? dateStamp : dayStart.getTime()
      this.shared.cache?.writeDayPart(this.shared.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), date, {
        dateStamp: date, [kind]: fallback,
      })
      return fallback
    }
  }

  async recordingSummaryModelConfig(signal?: AbortSignal, kind: ArkmeRecordingProjectionKind = 'summary'): Promise<ArkmeRecordingSummaryModelConfig> {
    this.shared.assertWorkbenchEnabled()
    const session = await this.shared.runtime.requireSession()
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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
    this.shared.assertWorkbenchEnabled()
    const normalizedRouteKey = routeKey.trim()
    if (normalizedRouteKey === '' || normalizedRouteKey.length > 256) {
      throw new ArkmePluginError('recording-summary-model-route-invalid', '录音总结模型无效', false, 400)
    }
    const session = await this.shared.runtime.requireSession()
    if (expectedAccountScope !== undefined && expectedAccountScope !== `${this.shared.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('recording-analysis-account-changed','账号已切换，请重新操作',false,409)
    await this.shared.runtime.authenticatedAudioPost(
      '/api/v1/audio-summary/model-config/set', { route_key: normalizedRouteKey, kind: kind === 'timeline' ? 1 : 2 }, session, signal,
      { lane: 'write', bypassCache: true },
    )
    return { effectiveRouteKey: normalizedRouteKey }
  }

  async recordingAnalysis(input: import('../../recording-analysis-contract.js').RecordingAnalysisInput, signal?: AbortSignal): Promise<import('../../recording-analysis-contract.js').RecordingAnalysisResult> {
    this.shared.assertWorkbenchEnabled()
    if (!input || !['summary', 'timeline'].includes(input.kind)) throw new ArkmePluginError('recording-analysis-invalid', '录音分析类型无效', false, 400)
    const session = await this.shared.runtime.requireSession()
    const accountScope = `${this.shared.runtime.config.environment}:${session.userId}`
    const current = async () => {
      signal?.throwIfAborted()
      const active = await this.shared.runtime.requireSession()
      if (`${this.shared.runtime.config.environment}:${active.userId}` !== accountScope) throw new ArkmePluginError('recording-analysis-account-changed', '账号已切换，请重新操作', false, 409)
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
      const section = await this.hooks.generateRecordingProjection(input.dateStamp, input.kind, input.routeKey, signal, input.window, input.binding, accountScope)
      await current(); return { accountScope, section }
    }
    if (input.action !== 'continue' || !/^[0-9a-f]{24}$/.test(input.versionId)) throw new ArkmePluginError('recording-analysis-invalid', '录音分析任务无效', false, 400)
    this.shared.validateRecordingWindow(input.window)
    // This is an existing owner's frozen day, which may belong to a different
    // civil timezone. Never reinterpret it as the Host's local midnight.
    const dateStamp = input.window?.dateStamp ?? input.dateStamp
    if (!Number.isSafeInteger(dateStamp) || !Number.isFinite(new Date(dateStamp).getTime())) throw new ArkmePluginError('recording-date-invalid', '录音任务日期无效', false, 400)
    const window = input.window ?? { dateStamp, endStamp: dateStamp + 86400_000 }
    await current()
    const result = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>('/api/v1/summary/continue', { summary_id: input.versionId, kind: input.kind === 'timeline' ? 1 : 2, date_stamp: dateStamp }, session, signal, { lane: 'write', bypassCache: true })
    await current()
    if (result.accepted !== true || result.summary_id !== input.versionId) throw new ArkmePluginError('recording-analysis-not-accepted', '当前任务尚未接受继续，请刷新状态', true, 409)
    try {
      const section = await this.recordingProjectionWithSession(dateStamp, input.kind, session, signal, window)
      await current()
      this.shared.cache?.writeDayPart(this.shared.runtime.config.environment, session.userId, recordingDayCacheKey(dateStamp, input.window), dateStamp, {
        dateStamp, [input.kind]: section,
      })
      return { accountScope, section }
    } catch (error) {
      await current()
      const fallback = { state: 'processing' as const, items: [], message: '原任务已接受继续，正在更新状态' }
      this.shared.cache?.writeDayPart(this.shared.runtime.config.environment, session.userId, recordingDayCacheKey(dateStamp, input.window), dateStamp, {
        dateStamp, [input.kind]: fallback,
      })
      return { accountScope, section: fallback }
    }
  }

  async recordingProjectionWithSession(
    dateStamp: number,
    kind: ArkmeRecordingProjectionKind,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    window?: Pick<ArkmeRecordingWindow, 'dateStamp' | 'endStamp'>,
  ): Promise<ArkmeRecordingSection<ArkmeRecordingVersion>> {
    const dayStart = window ? new Date(window.dateStamp) : this.shared.recordingDayStart(dateStamp)
    const dayEnd = new Date(dayStart)
    if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const data = await this.shared.runtime.authenticatedAudioPost<Record<string, unknown>>(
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

  async exploreRecordingEvidence(owner: Record<string, unknown>, quote: string, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<Extract<import('../../explore-contract.js').ExploreSource, {kind:'recording'}>> {
    const session = await this.shared.runtime.requireSession()
    const start = Number(owner.start_at)
    const source = owner.transcript_source
    if (!Number.isFinite(start) || start <= 0 || !['system', 'doubao'].includes(String(source)) || typeof owner.container_id !== 'string' || typeof owner.child_id !== 'string' || !Number.isSafeInteger(owner.item_ordinal)) {
      throw new ArkmePluginError('explore-source-unavailable', '这条录音缺少精确定位信息', false, 404)
    }
    const dayStart = new Date(start)
    dayStart.setHours(0, 0, 0, 0)
    this.shared.validateRecordingWindow(window)
    const date = window?.dateStamp ?? this.shared.recordingDayStart(dayStart.getTime()).getTime()
    const rows = await this.transcript.completeRecordingRows(date, source as ArkmeRecordingTranscriptSource, session, signal, window)
    const index = rows.findIndex(row => row.sessionId === owner.container_id && row.childId === owner.child_id && row.asrItemIndex === owner.item_ordinal)
    const row = rows[index]
    if (!row || Math.abs(row.startAtMillis - start) > 2000 || quote.trim() && ![row.text, row.rawTranscriptText ?? ''].some(value => value.includes(quote.trim()))) {
      throw new ArkmePluginError('explore-source-changed', '原转写已更新或不可访问，未跳转到其他相似内容', false, 409)
    }
    const [refKey, speakerKey, originKey] = await Promise.all([
      this.shared.recordingRefKey('arkme-recording-item-v1'),
      this.shared.recordingRefKey('arkme-recording-speaker-v1'),
      this.shared.recordingOriginRefKey(),
    ])
    const context = rows.slice(Math.max(0, index - 2), index + 3).filter(item => item.sessionId === row.sessionId)
    // Doubao timestamps do not name the physical FLAC slices. Only use a system
    // slice from the same child that actually contains this source instant.
    const primary = source === 'system' ? rows : await this.transcript.completeRecordingRows(date, 'system', session, signal, window)
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), originKey)
    const playbackTargets = context.flatMap(item => {
      const target = source === 'system' ? item : primary.find(candidate =>
        candidate.sessionId === item.sessionId && candidate.childId === item.childId
        && candidate.startAtMillis <= item.startAtMillis && candidate.endAtMillis > item.startAtMillis)
      return target ? [{itemId:item.itemId,item:this.transcript.workbenchItem(date,target,session.userId,refKey,speakerKey,window,originSealer)}] : []
    })
    return { kind: 'recording', dateStamp: date, focusItemId: row.itemId,
      items: context.map(item => this.transcript.workbenchItem(date, item, session.userId, refKey, speakerKey, window, originSealer)),
      playbackTargets,
      ...(source === 'system' ? { segment: { sessionId: row.sessionId, childId: row.childId, itemIndex: row.asrItemIndex, transcriptSource: 'system' as const, transcriptVersion: recordingSearchVersion({...row, text:row.rawTranscriptText ?? row.text}) } } : {}),
    }
  }

  /** Host-only evidence reader: never expose Audio owner IDs through a consumer DTO. */

  async entityTranscriptRows(dateStamp: number, source: ArkmeRecordingTranscriptSource, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeRecordingPrivateTranscriptItem[]> {
    const dayStart = this.shared.recordingDayStart(dateStamp), dayEnd = new Date(dayStart)
    dayEnd.setDate(dayEnd.getDate() + 1)
    const page = await this.shared.readOwner.completeSelectedRecordings({ startAt: Math.max(0, dayStart.getTime()), endAt: dayEnd.getTime() }, source === 'system' ? 'primary' : 'enhanced', session, signal)
    await this.shared.ensureRecordingSession(session, signal)
    // The semantic owner preserves raw text, source coordinates and its version.
    // Entity evidence needs neither profile requests nor legacy whole-day reads.
    return page.items.map(item => this.transcript.ownerTranscriptItem(item, session.userId, new Map()))
  }

  async recordingDay(dateStamp: number, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<ArkmeRecordingDay> {
    this.shared.validateRecordingWindow(window)
    if (window && (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000)) throw new ArkmePluginError('recording-date-invalid', '录音日期无效', false, 400)
    return await this.recordingDayWithSession(dateStamp, await this.shared.runtime.requireSession(), signal, window)
  }

  /** A slow projection/coverage read must never hold an already readable page. */

  async recordingDayPart(dateStamp: number, part: import('../../types.js').ArkmeRecordingDayPart, signal?: AbortSignal, window?: ArkmeRecordingWindow): Promise<import('../../types.js').ArkmeRecordingDayPartial> {
    this.shared.validateRecordingWindow(window)
    if (window && (!Number.isSafeInteger(dateStamp) || dateStamp < -26 * 3600_000)) throw new ArkmePluginError('recording-date-invalid', '录音日期无效', false, 400)
    const date = window ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    const session = await this.shared.runtime.requireSession()
    let value: import('../../types.js').ArkmeRecordingDayPartial
    if (part === 'transcript') {
      const transcript = await this.transcript.recordingTranscriptPageWithSession(date, session, { signal, ...(window ? { window } : {}) })
      value = { dateStamp: date, totalDurationMillis: transcript.totalDurationMillis, transcript }
    } else if (part === 'metrics') {
      const start = window?.dateStamp ?? date, end = new Date(start)
      if (window) end.setTime(window.endStamp); else end.setDate(end.getDate() + 1)
      const metrics = await this.shared.readOwner.dayMetrics({ startAt: Math.max(0, start), endAt: end.getTime() }, session, signal)
      value = { dateStamp: date, ...(metrics ? { metrics } : {}) }
    } else if (part === 'coverage') {
      const start = window?.dateStamp ?? date, end = new Date(start)
      if (window) end.setTime(window.endStamp); else end.setDate(end.getDate() + 1)
      const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), await this.shared.recordingOriginRefKey())
      value = { dateStamp: date, coverage: await this.shared.readOwner.physicalCoverage(
        { startAt: Math.max(0, start), endAt: end.getTime() },
        session,
        signal,
        raw => ({ originKey: originSealer.seal(raw.origin_key), originDisplayName: raw.display_name }),
      ) }
    } else if (part === 'summary' || part === 'timeline') {
      value = { dateStamp: date, [part]: await this.recordingProjectionWithSession(date, part, session, signal, window) }
    } else throw new ArkmePluginError('recording-day-part-invalid', '录音读取分区无效', false, 400)
    await this.shared.ensureRecordingSession(session, signal)
    if (part !== 'transcript') {
      const hasError = (part === 'coverage' && value.coverage?.state === 'error')
        || (part === 'summary' && value.summary?.state === 'error')
        || (part === 'timeline' && value.timeline?.state === 'error')
      if (!hasError) {
        this.shared.cache?.writeDayPart(this.shared.runtime.config.environment, session.userId, recordingDayCacheKey(date, window), date, value)
      }
    }
    return value
  }

  async recordingDayWithSession(
    dateStamp: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    window?: ArkmeRecordingWindow,
    fresh = false,
  ): Promise<ArkmeRecordingDay> {
    const date = window ? dateStamp : this.shared.recordingDayStart(dateStamp).getTime()
    const dayStart = window ? window.dateStamp : date
    const dayEnd = new Date(dayStart); if (window) dayEnd.setTime(window.endStamp); else dayEnd.setDate(dayEnd.getDate() + 1)
    const originSealer = createRecordingOriginSealer(this.shared.recordingOriginBinding(session.userId), await this.shared.recordingOriginRefKey())
    const [transcriptResult, summaryResult, timelineResult, coverageResult] = await Promise.allSettled([
      this.transcript.recordingTranscriptPageWithSession(date, session, { signal, ...(window ? {window}: {}) }),
      this.recordingProjectionWithSession(date, 'summary', session, signal, window),
      this.recordingProjectionWithSession(date, 'timeline', session, signal, window),
      this.shared.readOwner.physicalCoverage(
        { startAt: Math.max(0, dayStart), endAt: dayEnd.getTime() },
        session,
        signal,
        raw => ({ originKey: originSealer.seal(raw.origin_key), originDisplayName: raw.display_name }),
      ),
    ])
    await this.shared.ensureRecordingSession(session, signal)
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

  recordingVersionSection(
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
