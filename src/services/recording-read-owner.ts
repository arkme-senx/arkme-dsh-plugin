import { parseRecordingAsrInputMetrics, addRecordingAsrInputMetrics, type RecordingAsrInputMetrics } from '../recording-asr-input-metrics.js'
import type { ArkmeRecordingCoverage } from '../types.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { addRecordingStorageMetrics, parseRecordingStorageMetrics, projectRecordingDailyMetrics, recordingTextCount, type RecordingStorageMetrics } from '../recording-daily-metrics.js'
import { MAX_RECORDING_ORIGIN_FILES, parseRawRecordingOrigin, type ArkmeRecordingOriginKind, type RawAudioRecordingOrigin } from '../recording-origin.js'
import { recordingPlaybackLocator, type RecordingPlaybackLocator } from '../recording-playback-ref.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from './service.js'

export type RecordingReadSource = 'primary' | 'enhanced'
export interface RecordingReadWindow { startAt: number; endAt: number }
export interface RecordingReadView { recording_uid: string; revision: string; source: RecordingReadSource }
export interface RecordingOwnerCoverage {
  ready_count: number; processing_count: number; failed_count: number; silent_count: number; candidate_count: number
}
export interface RecordingOwnerFact {
  uploaderUserId?: number
  memoryOwnerUserId?: number
  recording_uid: string; start_at: number; end_at: number; duration_ms: number; owner_version: number
  capture_state: '' | 'receiving' | 'complete' | 'interrupted'
  origin?: RawAudioRecordingOrigin
  fileName?: string
}
export interface RecordingWatchFactProgress {
  status: string
  childTotalCount: number
  childUploadedCount: number
  childDoneCount: number
  quotaStatus?: string
  terminalReason?: string
  captureCoverage?: {
    startAtMillis: number
    endAtMillis?: number
    endReason?: string
  }
}
export interface RecordingWatchFact extends RecordingOwnerFact {
  transcriptState?: string
  sealed?: boolean
  progress?: RecordingWatchFactProgress
}
export interface RecordingWatchOwnerPage {
  items: RecordingWatchFact[]
  nextCursor: string
  realtimeInvalidation: boolean
}
export interface RecordingOwnerSpeaker { reference: string; userId?: number; label: string; kind: string; provisional?: boolean }
export interface RecordingSpeakerEdit {
  start: number; end: number; revision: string; formalSpeakerId: string; sourceNumber: number; assignmentNumber: number; partitionId: string
}
export interface RecordingOwnerFragment {
 privateViewVersion?: string
  speakerEdit?: RecordingSpeakerEdit
  soundSource?: 'unknown' | 'in_person' | 'playback'
  containsPlayback?: boolean
  searchVersion?: string
  recordingBelongsToViewer?: boolean
  origin?: RawAudioRecordingOrigin
  fileName?: string
  recordingId: string
  revision: string
  locator: RecordingPlaybackLocator
  index: number
  sessionStartAt?: number
  startAt: number
  endAt: number
  text: string
  event: string
  isBackground: boolean
  textStart: number
  textEnd: number
  textTotal: number
  speaker: RecordingOwnerSpeaker
}
export interface RecordingOwnerTranscriptPage {
  asrInput: RecordingAsrInputMetrics
  storage: RecordingStorageMetrics
  recordingId: string; revision: string; startAt: number
  items: RecordingOwnerFragment[]; nextCursor: string; coverage: RecordingOwnerCoverage
}
interface RecordingCursorFact extends Omit<RecordingOwnerFact, 'origin'> {
  originKey?: string
}
interface RecordingDayPosition {
  fact: RecordingCursorFact
  revision: string
  cursor: string
  skip: number
  limit: number
  done: boolean
  last?: Omit<RecordingOwnerFragment, 'text'>
}
/** Host-only continuation. Seal with the existing account-bound reference owner
 * before exposing it. It contains coordinates/revisions, never transcript text. */
export interface RecordingDayReadCursor extends RecordingReadWindow {
  source: RecordingReadSource
  originKeys?: string[]
  origins?: RawAudioRecordingOrigin[]
  originLookup?: RawAudioRecordingOrigin[]
  positions: RecordingDayPosition[]
}
export interface RecordingOwnerDayPage {
  asrInput: RecordingAsrInputMetrics
  storage: RecordingStorageMetrics
  items: RecordingOwnerFragment[]
  views: RecordingReadView[]
  totalDurationMillis: number
  coverage: RecordingOwnerCoverage
  captureCoverage?: { receiving: number; interrupted: number }
  origins?: RawAudioRecordingOrigin[]
  next?: RecordingDayReadCursor
}
export interface RecordingOwnerDayOverview extends Omit<RecordingOwnerDayPage, 'items' | 'next'> {
  items: Array<Omit<RecordingOwnerFragment, 'text'> & { textCount: number; textPreview: string }>
}

const objectID = /^(?!0{24}$)[a-f0-9]{24}$/
const revisionID = /^[a-f0-9]{64}$/
const speakerID = /^speaker:[a-f0-9]{16}$/
function invalid(): never { throw new ArkmePluginError('recording-owner-response-invalid', '录音读取响应无效，请重试', true, 502) }
function stale(): never { throw new ArkmePluginError('recording-view-changed', '录音内容已更新，请刷新后重试', true, 409) }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) return invalid()
  return value
}
function text(value: unknown): string { if (typeof value !== 'string') return invalid(); return value }
function id(value: unknown): string { const result = text(value); if (!objectID.test(result)) return invalid(); return result }
function revision(value: unknown): string { const result = text(value); if (!revisionID.test(result)) return invalid(); return result }
function nextCursor(row: Record<string, unknown>): string {
  if (typeof row.has_more !== 'boolean') return invalid()
  const value = row.next_page_cursor === undefined ? '' : text(row.next_page_cursor)
  if (value.length > 4_096 || row.has_more !== (value !== '')) return invalid()
  return value
}
function coverage(value: unknown): RecordingOwnerCoverage {
  const row = record(value)
  return { ready_count: integer(row.ready_count), processing_count: integer(row.processing_count), failed_count: integer(row.failed_count), silent_count: integer(row.silent_count), candidate_count: integer(row.candidate_count) }
}
function emptyCoverage(): RecordingOwnerCoverage { return { ready_count: 0, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 } }
function captureState(value: unknown): RecordingOwnerFact['capture_state'] {
  if (value === undefined) return ''
  if (value === '' || value === 'receiving' || value === 'complete' || value === 'interrupted') return value
  return invalid()
}
function parseRecordingOwnerFact(value: unknown): RecordingOwnerFact {
  const item = record(value)
  if (item.status !== 'available') return invalid()
  const rawOrigin = parseRawRecordingOrigin(item.origin)
  const fileName = typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : undefined
  return {
    ...(item.uploader_user_id === undefined ? {} : { uploaderUserId: integer(item.uploader_user_id, 1) }),
    ...(item.memory_owner_user_id === undefined ? {} : { memoryOwnerUserId: integer(item.memory_owner_user_id) }),
    recording_uid: id(item.recording_uid),
    start_at: integer(item.start_at),
    end_at: integer(item.end_at ?? 0),
    duration_ms: integer(item.duration_ms ?? 0),
    owner_version: integer(item.owner_version, 1),
    capture_state: captureState(item.capture_state),
    ...(rawOrigin === undefined ? {} : { origin: rawOrigin }),
    ...(fileName === undefined ? {} : { fileName }),
  }
}
function parseRecordingWatchFact(value: unknown): RecordingWatchFact | 'unavailable' {
  const item = record(value)
  if (item.status === 'unavailable') return 'unavailable'
  const base = parseRecordingOwnerFact(item)
  const transcriptState = typeof item.transcript_state === 'string' && item.transcript_state.trim() !== ''
    ? item.transcript_state.trim()
    : undefined
  const sealed = typeof item.sealed === 'boolean' ? item.sealed : undefined
  let progress: RecordingWatchFactProgress | undefined
  if (item.progress !== undefined && item.progress !== null && typeof item.progress === 'object' && !Array.isArray(item.progress)) {
    const raw = item.progress as Record<string, unknown>
    if (typeof raw.status === 'string' && raw.status.trim() !== '') {
      let captureCoverage: RecordingWatchFactProgress['captureCoverage']
      if (raw.capture_coverage !== undefined && raw.capture_coverage !== null && typeof raw.capture_coverage === 'object' && !Array.isArray(raw.capture_coverage)) {
        const cc = raw.capture_coverage as Record<string, unknown>
        if (typeof cc.start_at === 'number' && Number.isSafeInteger(cc.start_at) && cc.start_at >= 0) {
          let endAtMillis: number | undefined
          let endReason: string | undefined
          if (cc.capture_end !== undefined && cc.capture_end !== null && typeof cc.capture_end === 'object' && !Array.isArray(cc.capture_end)) {
            const ce = cc.capture_end as Record<string, unknown>
            if (typeof ce.end_at === 'number' && Number.isSafeInteger(ce.end_at) && ce.end_at >= cc.start_at) {
              endAtMillis = ce.end_at
            }
            if (typeof ce.reason === 'string' && ce.reason.trim() !== '') {
              endReason = ce.reason.trim()
            }
          }
          captureCoverage = {
            startAtMillis: cc.start_at,
            ...(endAtMillis === undefined ? {} : { endAtMillis }),
            ...(endReason === undefined ? {} : { endReason }),
          }
        }
      }
      progress = {
        status: raw.status.trim(),
        childTotalCount: typeof raw.child_total_count === 'number' && Number.isSafeInteger(raw.child_total_count) && raw.child_total_count >= 0 ? raw.child_total_count : 0,
        childUploadedCount: typeof raw.child_uploaded_count === 'number' && Number.isSafeInteger(raw.child_uploaded_count) && raw.child_uploaded_count >= 0 ? raw.child_uploaded_count : 0,
        childDoneCount: typeof raw.child_done_count === 'number' && Number.isSafeInteger(raw.child_done_count) && raw.child_done_count >= 0 ? raw.child_done_count : 0,
        ...(typeof raw.quota_status === 'string' && raw.quota_status.trim() !== '' ? { quotaStatus: raw.quota_status.trim() } : {}),
        ...(typeof raw.terminal_reason === 'string' && raw.terminal_reason.trim() !== '' ? { terminalReason: raw.terminal_reason.trim() } : {}),
        ...(captureCoverage === undefined ? {} : { captureCoverage }),
      }
    }
  }
  return {
    ...base,
    ...(transcriptState === undefined ? {} : { transcriptState }),
    ...(sealed === undefined ? {} : { sealed }),
    ...(progress === undefined ? {} : { progress }),
  }
}
function speaker(value: unknown): RecordingOwnerSpeaker {
  const row = record(value)
  const reference = row.reference === undefined ? '' : text(row.reference)
  const kind = text(row.kind)
  if (reference !== '' && !speakerID.test(reference) || !['unknown', 'named', 'anonymous', 'user'].includes(kind)) return invalid()
  if (row.provisional !== undefined && typeof row.provisional !== 'boolean') return invalid()
  return {
    reference, kind, label: text(row.label),
    ...(row.user_id === undefined || row.user_id === 0 ? {} : { userId: integer(row.user_id, 1) }),
    ...(row.provisional === true ? { provisional: true } : {}),
  }
}
function speakerEdit(value: unknown): RecordingSpeakerEdit | undefined {
  if (value === undefined) return undefined
  const row = record(value), start = integer(row.s), end = integer(row.e, start)
  return { start, end, revision: revision(row.revision), formalSpeakerId: row.formal_speaker_uid === undefined ? '' : id(row.formal_speaker_uid), sourceNumber: integer(row.source_number, -2_147_483_648), assignmentNumber: integer(row.assignment_number, -2_147_483_648), partitionId: row.partition_id === undefined ? '' : text(row.partition_id) }
}
function sameLocation(a: RecordingOwnerFragment['locator'], b: RecordingOwnerFragment['locator']): boolean {
  return a.child_id === b.child_id && a.source === b.source && a.ordinal === b.ordinal
}
function follows(previous: Omit<RecordingOwnerFragment, 'text'>, next: RecordingOwnerFragment): void {
  if (previous.recordingId !== next.recordingId || previous.revision !== next.revision) return stale()
  if (previous.textEnd < previous.textTotal) {
    if (previous.index !== next.index || previous.textEnd !== next.textStart || previous.textTotal !== next.textTotal
      || previous.startAt !== next.startAt || previous.endAt !== next.endAt || !sameLocation(previous.locator, next.locator)
      || JSON.stringify(previous.speakerEdit) !== JSON.stringify(next.speakerEdit) || previous.soundSource !== next.soundSource || previous.containsPlayback !== next.containsPlayback
      || previous.event !== next.event || previous.isBackground !== next.isBackground
      || previous.speaker.reference !== next.speaker.reference || previous.speaker.kind !== next.speaker.kind
      || previous.speaker.userId !== next.speaker.userId || previous.speaker.label !== next.speaker.label) return invalid()
  } else if (next.index !== previous.index + 1 || next.textStart !== 0 || next.startAt < previous.startAt || sameLocation(previous.locator, next.locator)) return invalid()
}
function compare(a: RecordingOwnerFragment, b: RecordingOwnerFragment): number {
  return a.startAt - b.startAt || a.recordingId.localeCompare(b.recordingId)
    || a.locator.child_id.localeCompare(b.locator.child_id) || a.locator.ordinal - b.locator.ordinal || a.textStart - b.textStart
}
function validateWindow(window: RecordingReadWindow): void {
  integer(window.startAt); integer(window.endAt, window.startAt + 1)
}
const ORIGIN_KIND_ORDER: Readonly<Record<ArkmeRecordingOriginKind, number>> = {
  pendant: 0,
  legacy_hardware: 1,
  mobile_mic: 2,
  desktop_mic: 3,
  manual_import: 4,
  legacy_unknown: 5,
}

function buildRawOriginCatalog(facts: readonly RecordingOwnerFact[]): RawAudioRecordingOrigin[] | undefined {
  const byKey = new Map<string, { origin: RawAudioRecordingOrigin; files: Set<string>; count: number; firstSeen: number }>()
  for (const fact of facts) {
    if (!fact.origin) continue
    let entry = byKey.get(fact.origin.origin_key)
    if (!entry) {
      const originCopy: RawAudioRecordingOrigin = { ...fact.origin }
      // Match backend catalog aggregation: manual_import never attributes uploading host hardware.
      if (originCopy.origin_kind === 'manual_import') {
        delete originCopy.device_name
        delete originCopy.device_model
      }
      entry = { origin: originCopy, files: new Set(fact.origin.file_names ?? []), count: 0, firstSeen: fact.start_at }
      byKey.set(fact.origin.origin_key, entry)
    } else {
      if (fact.start_at > 0 && (entry.firstSeen === 0 || fact.start_at < entry.firstSeen)) {
        entry.firstSeen = fact.start_at
      }
      if (entry.origin.origin_kind === 'manual_import'
        && fact.origin.upload_channel
        && entry.origin.upload_channel !== fact.origin.upload_channel) {
        // Match backend recordingorigin/catalog.go:67-73: mixing channels under one source_tag
        // normalizes upload_channel to "unknown" and clears platform.
        entry.origin.upload_channel = 'unknown'
        delete entry.origin.platform
      } else if (entry.origin.origin_kind === 'pendant'
        && fact.origin.upload_channel
        && entry.origin.upload_channel !== fact.origin.upload_channel) {
        // Match backend recordingorigin/catalog.go:79-85: when the same pendant uploads sessions
        // via different carriers (e.g. case_wifi and mobile_ble) on the same day, normalize the
        // day-level bucket channel so device identity never pins one clip's transport channel.
        entry.origin.upload_channel = 'unknown'
      }
    }
    entry.count++
    if (fact.origin.origin_kind === 'manual_import' && fact.fileName) entry.files.add(fact.fileName)
  }
  if (byKey.size === 0) return undefined
  return [...byKey.values()]
    .sort((a, b) =>
      (ORIGIN_KIND_ORDER[a.origin.origin_kind] ?? 99) - (ORIGIN_KIND_ORDER[b.origin.origin_kind] ?? 99)
      || a.firstSeen - b.firstSeen
      || a.origin.origin_key.localeCompare(b.origin.origin_key),
    )
    .map(({ origin, files, count }): RawAudioRecordingOrigin => ({
      ...origin,
      session_count: count,
      ...(files.size > 0 ? { file_names: [...files].sort().slice(0, MAX_RECORDING_ORIGIN_FILES) } : {}),
    }))
}

function locationRangeTooDense(): never {
  throw new ArkmePluginError('recording-location-range-too-dense', '该时段转写过多，请在当天转写中继续查找', true, 422)
}

/** Authenticated, cancellable consumption of Audio's semantic read contract.
 * No OSS path, speaker-number inference, or full-day fallback belongs here. */
function toCursorFact(fact: RecordingOwnerFact): RecordingCursorFact {
  const { origin, ...rest } = fact
  return {
    ...rest,
    ...(origin === undefined ? {} : { originKey: origin.origin_key }),
  }
}

function originMapFromCatalog(origins: readonly RawAudioRecordingOrigin[] | undefined): Map<string, RawAudioRecordingOrigin> {
  const map = new Map<string, RawAudioRecordingOrigin>()
  if (!origins) return map
  for (const origin of origins) map.set(origin.origin_key, origin)
  return map
}

function overviewFactIdentity(fact: Pick<RecordingOwnerFact, 'recording_uid' | 'start_at' | 'end_at' | 'duration_ms' | 'owner_version' | 'capture_state' | 'uploaderUserId' | 'memoryOwnerUserId'>) {
  return [
    fact.recording_uid,
    fact.start_at,
    fact.end_at,
    fact.duration_ms,
    fact.owner_version,
    fact.capture_state,
    fact.uploaderUserId ?? null,
    fact.memoryOwnerUserId ?? null,
  ]
}

export class RecordingReadOwner {
  private metadataBatch = false
  constructor(private readonly runtime: Pick<ServiceRuntime, 'authenticatedAudioPost' | 'requireSession'>, private readonly lane: 'interactive-read' | 'background-read' = 'interactive-read') {}

  private async read(path: string, body: Record<string, unknown>, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) return stale()
    let result: unknown
    try { result = await this.runtime.authenticatedAudioPost(path, body, session, signal, { bypassCache: true, lane: this.lane }) }
    catch (error) {
      if (error instanceof ArkmeUpstreamResponseError && typeof error.responseData === 'object' && error.responseData !== null
        && 'error_code' in error.responseData && error.responseData.error_code === 'recording_view_changed') return stale()
      throw error
    }
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) return stale()
    return result
  }

  async recordings(window: RecordingReadWindow, session: ArkmeSessionCredentials, signal?: AbortSignal, maxRecordings = Infinity, originKeys?: readonly string[]): Promise<RecordingOwnerFact[]> {
    validateWindow(window)
    const facts: RecordingOwnerFact[] = []
    const seen = new Set<string>(), cursors = new Set<string>()
    let cursor = '', metadataBatch = true
    let remainingPages = Number.isFinite(maxRecordings) ? Math.max(2, Math.ceil(maxRecordings / 50)) : Infinity
    do {
      if (remainingPages-- <= 0) return locationRangeTooDense()
      const row = record(await this.read('/api/v1/audio/recordings/query', {
        start_at: window.startAt, end_at: window.endAt, order: 'asc', limit: 50,
        ...(cursor === '' ? {} : { page_cursor: cursor }),
        ...(originKeys?.length ? { origin_keys: originKeys } : {}),
      }, session, signal))
      metadataBatch &&= row.transcript_metadata_batch === true
      if (!Array.isArray(row.items) || row.items.length > 50) return invalid()
      for (const value of row.items) {
        const fact = parseRecordingOwnerFact(value)
        if (seen.has(fact.recording_uid)) return invalid()
        seen.add(fact.recording_uid); facts.push(fact)
      }
      cursor = nextCursor(row)
      if (facts.length > maxRecordings || cursor && facts.length === maxRecordings) return locationRangeTooDense()
      // Bounded owner scans may filter every candidate in a page. A changing
      // cursor still makes progress; only a repeated cursor is invalid.
      if (cursor !== '' && cursors.has(cursor)) return invalid()
      cursors.add(cursor)
    } while (cursor !== '')
    this.metadataBatch = metadataBatch
    return facts
  }

  /** Metadata only; comparison pickers must not load every transcript or upload history. */
  async recordingChoices(window: RecordingReadWindow, session: ArkmeSessionCredentials, cursor: string, signal?: AbortSignal): Promise<{ items: Array<{ id: string; startAtMillis: number; endAtMillis: number }>; nextCursor: string }> {
    validateWindow(window)
    const row = record(await this.read('/api/v1/audio/recordings/query', {
      start_at: window.startAt, end_at: window.endAt, order: 'asc', limit: 50,
      ...(cursor ? { page_cursor: cursor } : {}),
    }, session, signal))
    if (!Array.isArray(row.items) || row.items.length > 50) return invalid()
    const items = row.items.flatMap(value => {
      const item = record(value)
      if (item.status !== 'available') return invalid()
      // A memory-owned transcript is readable, but only the uploader owns its source.
      if (integer(item.uploader_user_id, 1) !== session.userId) return []
      return [{ id: id(item.recording_uid), startAtMillis: integer(item.start_at), endAtMillis: integer(item.end_at ?? 0) }]
    })
    const next = nextCursor(row)
    if (next && next === cursor) return invalid()
    return { items, nextCursor: next }
  }

  /** Pure read-only descending page for today's live recording discovery. */
  async watchPage(
    window: RecordingReadWindow,
    session: ArkmeSessionCredentials,
    cursor = '',
    signal?: AbortSignal,
  ): Promise<RecordingWatchOwnerPage> {
    validateWindow(window)
    const limit = cursor ? 20 : 5
    const row = record(await this.read('/api/v1/audio/recordings/query', {
      start_at: window.startAt,
      end_at: window.endAt,
      order: 'desc',
      limit,
      ...(cursor ? { page_cursor: cursor } : {}),
    }, session, signal))
    if (!Array.isArray(row.items) || row.items.length > limit) return invalid()
    const seen = new Set<string>()
    const items: RecordingWatchFact[] = []
    for (const value of row.items) {
      const fact = parseRecordingWatchFact(value)
      if (fact === 'unavailable') return invalid()
      if (seen.has(fact.recording_uid)) return invalid()
      seen.add(fact.recording_uid)
      items.push(fact)
    }
    const next = nextCursor(row)
    if (next && next === cursor) return invalid()
    return {
      items,
      nextCursor: next,
      realtimeInvalidation: row.realtime_invalidation === true,
    }
  }

  /** Targeted read-only refresh for known pending recordings pushed past the head page. */
  async watchBatch(
    recordingIds: readonly string[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Map<string, RecordingWatchFact | 'unavailable'>> {
    const validIds = [...new Set(recordingIds.filter(value => objectID.test(value)))].slice(0, 20)
    if (validIds.length === 0) return new Map()
    const row = record(await this.read('/api/v1/audio/recordings/batch-get', {
      recording_uids: validIds,
    }, session, signal))
    if (!Array.isArray(row.items) || row.items.length > validIds.length) return invalid()
    const result = new Map<string, RecordingWatchFact | 'unavailable'>()
    const allowed = new Set(validIds)
    for (const value of row.items) {
      const item = record(value)
      const uid = id(item.recording_uid)
      if (!allowed.has(uid) || result.has(uid)) return invalid()
      result.set(uid, parseRecordingWatchFact(item))
    }
    return result
  }

  /** Assign an entire recording to its start day. The owner supplies complete
   * storage/input aggregates independently of the returned transcript page, so
   * totals never download historical transcript bodies or deduce asset paths. */
  async startDayMetrics(window: RecordingReadWindow, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    const facts = (await this.recordings(window, session, signal)).filter(fact => fact.start_at >= window.startAt && fact.start_at < window.endAt)
    const storage: RecordingStorageMetrics = { bytes: 0, archive_bytes: 0, clip_bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0 }
    const asrInput: RecordingAsrInputMetrics = { duration_ms: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0, estimated_count: 0, missing_history_count: 0 }
    let sessionCount = 0
    for (const fact of facts) {
      // Missing ownership is not proof that a memory-owned recording costs
      // this account storage. Fail explicitly instead of reporting false zero.
      if (fact.uploaderUserId === undefined) return invalid()
      if (fact.uploaderUserId !== session.userId) continue
      const page = await this.transcript(fact.recording_uid, 'primary', { startAt: 0, endAt: Number.MAX_SAFE_INTEGER }, session, { limit: 1 }, signal)
      addRecordingStorageMetrics(storage, page.storage)
      addRecordingAsrInputMetrics(asrInput, page.asrInput)
      sessionCount++
    }
    return { storage, asrInput, sessionCount }
  }

  /** Physical coverage is independent of transcript paging: silence and gaps remain visible. */
  async physicalCoverage(
    window: RecordingReadWindow,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    projectOrigin?: (raw: RawAudioRecordingOrigin) => { originKey: string; originDisplayName: string },
  ): Promise<ArkmeRecordingCoverage> {
    validateWindow(window)
    const intervals: ArkmeRecordingCoverage['intervals'] = []
    const cursors = new Set<string>()
    let cursor = '', version = ''
    do {
      const page = record(await this.read('/api/v1/audio/coverage/query', {
        start_at: window.startAt, end_at: window.endAt, direction: 'asc', limit: 200,
        ...(cursor === '' ? {} : { cursor }),
      }, session, signal))
      const current = text(page.source_version)
      if (version !== '' && version !== current) return stale()
      version = current
      if (!Array.isArray(page.items) || page.items.length > 200 || typeof page.has_more !== 'boolean') return invalid()
      for (const raw of page.items) {
        const item = record(raw)
        if (integer(item.memory_owner_user_id) !== session.userId) continue
        const start = integer(item.clipped_start_at), end = integer(item.clipped_end_at, start + 1)
        if (start < window.startAt || end > window.endAt || typeof item.processing !== 'boolean') return invalid()
        const rawOrigin = parseRawRecordingOrigin(item.origin)
        const projectedOrigin = rawOrigin && projectOrigin ? projectOrigin(rawOrigin) : undefined
        intervals.push({
          startAtMillis: start,
          endAtMillis: end,
          sourceLabel: text(item.source_label) || '已同步录音',
          status: item.processing ? 'processing' : 'saved',
          ...(projectedOrigin ?? {}),
        })
      }
      cursor = page.next_cursor === undefined ? '' : text(page.next_cursor)
      if (page.has_more !== (cursor !== '') || cursor !== '' && cursors.has(cursor)) return invalid()
      cursors.add(cursor)
    } while (cursor !== '')
    return { state: 'ready', intervals }
  }

  async transcript(recordingId: string, source: RecordingReadSource, window: RecordingReadWindow, session: ArkmeSessionCredentials, options: { cursor?: string; limit?: number; revision?: string } = {}, signal?: AbortSignal): Promise<RecordingOwnerTranscriptPage> {
    validateWindow(window); id(recordingId)
    const limit = options.limit ?? 100
    if (!['primary', 'enhanced'].includes(source) || integer(limit, 1) > 200) return invalid()
    const row = record(await this.read('/api/v1/audio/recordings/transcript/query', {
      recording_uid: recordingId, source, text_mode: 'full', start_at: window.startAt, end_at: window.endAt, limit,
      ...(options.cursor === undefined || options.cursor === '' ? {} : { page_cursor: options.cursor }),
    }, session, signal))
    return this.parseTranscript(row, recordingId, source, window, options)
  }

  private parseTranscript(row: Record<string, unknown>, recordingId: string, source: RecordingReadSource, window: RecordingReadWindow, options: { cursor?: string; limit?: number; revision?: string }): RecordingOwnerTranscriptPage {
    const limit = options.limit ?? 100
    if (row.status === 'unavailable') return stale()
    if (row.status !== 'available' || id(row.recording_uid) !== recordingId) return invalid()
    const version = revision(row.revision)
    if (options.revision !== undefined && options.revision !== '' && version !== options.revision) return stale()
    const startAt = integer(row.start_at)
    if (!Array.isArray(row.speakers) || !Array.isArray(row.utterances) || row.utterances.length > limit || row.speakers.length > limit) return invalid()
    const speakers = row.speakers.map(speaker)
    const items: RecordingOwnerFragment[] = row.utterances.map(value => {
      const item = record(value)
      let locator: RecordingPlaybackLocator | undefined
      try { locator = recordingPlaybackLocator(item.clip_locator) } catch { return invalid() }
      if (locator === undefined || locator.source !== source) return invalid()
      const identity = speakers[integer(item.speaker_index)]
      if (identity === undefined) return invalid()
      const start = integer(startAt + integer(item.start_offset_ms)), end = integer(startAt + integer(item.end_offset_ms), start + 1)
      const body = text(item.text), begin = integer(item.text_start_offset), finish = integer(item.text_end_offset, begin + 1), total = integer(item.text_total_length, finish)
      if (item.text_truncated !== undefined && typeof item.text_truncated !== 'boolean') return invalid()
      if (Array.from(body).length !== finish - begin || finish - begin > 4_000 || (item.text_truncated === true) !== (begin > 0 || finish < total)
        || start >= window.endAt || end <= window.startAt) return invalid()
      if (item.is_background !== undefined && typeof item.is_background !== 'boolean') return invalid()
      if (item.sound_source !== undefined && !['unknown', 'in_person', 'playback'].includes(String(item.sound_source))) return invalid()
      if (item.contains_playback !== undefined && typeof item.contains_playback !== 'boolean') return invalid()
      const edit = speakerEdit(item.speaker_edit)
      return { ...(item.private_view_version === undefined ? {} : {privateViewVersion: revision(item.private_view_version)}), ...(edit === undefined ? {} : { speakerEdit: edit }), ...(item.sound_source === undefined ? {} : { soundSource: item.sound_source as 'unknown' | 'in_person' | 'playback' }), ...(item.contains_playback === undefined ? {} : { containsPlayback: item.contains_playback as boolean }), ...(item.search_version === undefined ? {} : { searchVersion: revision(item.search_version) }), recordingId, revision: version, locator, index: integer(item.utterance_index), sessionStartAt: startAt, startAt: start, endAt: end, text: body, event: item.event === undefined ? '' : text(item.event), isBackground: item.is_background === true, textStart: begin, textEnd: finish, textTotal: total, speaker: identity }
    })
    if (items.reduce((sum, item) => sum + item.textEnd - item.textStart, 0) > 20_000) return invalid()
    for (let index = 1; index < items.length; index++) follows(items[index - 1]!, items[index]!)
    const cursor = nextCursor(row)
    if (cursor !== '' && (items.length === 0 || cursor === options.cursor) || cursor === '' && items.length > 0 && items.at(-1)!.textEnd !== items.at(-1)!.textTotal) return invalid()
    return { recordingId, revision: version, startAt, items, nextCursor: cursor, coverage: coverage(row.coverage), asrInput: parseRecordingAsrInputMetrics(row.asr_input), storage: parseRecordingStorageMetrics(row.storage) }
  }

  private async batchMetadata(positions: RecordingDayReadCursor['positions'], window: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    const pages = new Map<string, RecordingOwnerTranscriptPage>()
    for (let offset = 0; offset < positions.length; offset += 20) {
      const batch = positions.slice(offset, offset + 20)
      let raw: unknown
      try {
        raw = await this.read('/api/v1/audio/recordings/transcript/metadata', {
          recording_uids: batch.map(position => position.fact.recording_uid), source, start_at: window.startAt, end_at: window.endAt,
        }, session, signal)
      } catch (error) {
        // A capability reply and its follow-up may hit different rollout nodes.
        // Only a missing route permits the established per-recording read path.
        if (error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? 0)) {
          this.metadataBatch = false
          return undefined
        }
        throw error
      }
      const value = record(raw)
      if (!Array.isArray(value.items) || value.items.length !== batch.length) return invalid()
      for (let i = 0; i < batch.length; i++) {
        const position = batch[i]!, raw = record(value.items[i])
        const page = this.parseTranscript(raw, position.fact.recording_uid, source, window, { limit: 1, revision: position.revision })
        if (page.items.length || page.nextCursor) return invalid()
        pages.set(position.fact.recording_uid, page)
      }
    }
    return pages
  }

  async metadataByRecordings(
    recordingIds: readonly string[],
    window: RecordingReadWindow,
    source: RecordingReadSource,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Map<string, RecordingOwnerTranscriptPage>> {
    validateWindow(window)
    if (!['primary', 'enhanced'].includes(source)) return invalid()
    const uniqueIds = [...new Set(recordingIds.map(value => id(value)))]
    const pages = new Map<string, RecordingOwnerTranscriptPage>()
    if (uniqueIds.length === 0) return pages
    let batchUnsupported = false
    for (let offset = 0; offset < uniqueIds.length; offset += 20) {
      const batch = uniqueIds.slice(offset, offset + 20)
      let raw: unknown
      try {
        raw = await this.read('/api/v1/audio/recordings/transcript/metadata', {
          recording_uids: batch, source, start_at: window.startAt, end_at: window.endAt,
        }, session, signal)
      } catch (error) {
        if (error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? 0)) {
          batchUnsupported = true
          break
        }
        throw error
      }
      const value = record(raw)
      if (!Array.isArray(value.items) || value.items.length !== batch.length) return invalid()
      for (let i = 0; i < batch.length; i++) {
        const uid = batch[i]!, item = record(value.items[i])
        if (item.status === 'unavailable') continue
        const page = this.parseTranscript(item, uid, source, window, { limit: 1 })
        if (page.items.length || page.nextCursor) return invalid()
        pages.set(uid, page)
      }
    }
    if (!batchUnsupported) return pages
    pages.clear()
    const controller = new AbortController()
    const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    let next = 0
    const lanes = Array.from({ length: Math.min(2, uniqueIds.length) }, async () => {
      for (;;) {
        readSignal.throwIfAborted()
        const uid = uniqueIds[next++]
        if (uid === undefined) return
        try {
          const page = await this.transcript(uid, source, window, session, { limit: 1 }, readSignal)
          pages.set(uid, page)
        } catch (error) {
          if (error instanceof ArkmePluginError && error.code === 'recording-view-changed') {
            if ((await this.runtime.requireSession()).userId !== session.userId) throw error
            continue
          }
          throw error
        }
      }
    })
    try { await Promise.all(lanes) }
    catch (error) { controller.abort(); await Promise.allSettled(lanes); throw error }
    return pages
  }

  async dayMetrics(window: RecordingReadWindow, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    return await this.readDayMetrics(window, session, signal, false)
  }

  /** Old servers expose metrics on a small text page. Never follow its cursor. */
  async calendarDayMetrics(window: RecordingReadWindow, session: ArkmeSessionCredentials, signal?: AbortSignal, facts?: readonly RecordingOwnerFact[]) {
    return await this.readDayMetrics(window, session, signal, true, facts)
  }

  private async readDayMetrics(window: RecordingReadWindow, session: ArkmeSessionCredentials, signal: AbortSignal | undefined, allowLegacy: boolean, readFacts?: readonly RecordingOwnerFact[]) {
    const facts = readFacts ?? await this.recordings(window, session, signal)
    // Older owners keep supplying metrics on the first text page. Do not add
    // another body scan solely to make the loading indicator disappear.
    if (!this.metadataBatch && !allowLegacy) return undefined
    const positions = facts.map(fact => ({ fact, revision: '', cursor: '', skip: 0, limit: 1, done: false }))
    let pages = this.metadataBatch ? await this.batchMetadata(positions, window, 'primary', session, signal) : undefined
    if (!pages) {
      if (!allowLegacy) return undefined
      pages = new Map<string, RecordingOwnerTranscriptPage>()
      const controller = new AbortController()
      const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      let next = 0
      const lanes = Array.from({ length: Math.min(2, facts.length) }, async () => {
        for (;;) {
          readSignal.throwIfAborted()
          const fact = facts[next++]
          if (!fact) return
          const page = await this.transcript(fact.recording_uid, 'primary', window, session, { limit: 1 }, readSignal)
          pages!.set(fact.recording_uid, page)
        }
      })
      try { await Promise.all(lanes) }
      catch (error) { controller.abort(); await Promise.allSettled(lanes); throw error }
    }
    const storage: RecordingStorageMetrics = { bytes: 0, archive_bytes: 0, clip_bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0 }
    const input: RecordingAsrInputMetrics = { duration_ms: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0, estimated_count: 0 }
    for (const page of pages.values()) { addRecordingStorageMetrics(storage, page.storage); addRecordingAsrInputMetrics(input, page.asrInput) }
    return projectRecordingDailyMetrics(storage, [], input)
  }

  async dayPage(window: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials, continuation?: RecordingDayReadCursor, signal?: AbortSignal, maxRecordings = Infinity, originKeys?: readonly string[], includeOriginCatalog = true): Promise<RecordingOwnerDayPage> {
    validateWindow(window)
    const normalizedFilter = originKeys?.length ? [...new Set(originKeys)].sort() : undefined
    if (continuation !== undefined) {
      const continuationFilter = continuation.originKeys?.length ? [...new Set(continuation.originKeys)].sort() : undefined
      if (continuation.startAt !== window.startAt || continuation.endAt !== window.endAt || continuation.source !== source
        || JSON.stringify(continuationFilter ?? []) !== JSON.stringify(normalizedFilter ?? [])) return stale()
    }
    let state: RecordingDayReadCursor
    let originByKey: Map<string, RawAudioRecordingOrigin>
    if (continuation === undefined) {
      const pushedOriginKeys = !includeOriginCatalog && normalizedFilter?.length ? normalizedFilter : undefined
      const allFacts = await this.recordings(window, session, signal, maxRecordings, pushedOriginKeys)
      const origins = includeOriginCatalog ? buildRawOriginCatalog(allFacts) : undefined
      const filterSet = normalizedFilter ? new Set(normalizedFilter) : undefined
      const selectedFacts = filterSet
        ? allFacts.filter(fact => fact.origin !== undefined && filterSet.has(fact.origin.origin_key))
        : allFacts
      const originLookup = origins ?? buildRawOriginCatalog(selectedFacts)
      originByKey = originMapFromCatalog(originLookup)
      state = {
        ...window,
        source,
        ...(normalizedFilter ? { originKeys: normalizedFilter } : {}),
        ...(origins ? { origins } : {}),
        ...(!origins && originLookup && originLookup.length > 0 ? { originLookup } : {}),
        positions: selectedFacts.map(fact => ({ fact: toCursorFact(fact), revision: '', cursor: '', skip: 0, limit: 1, done: false })),
      }
    } else {
      state = structuredClone(continuation)
      originByKey = originMapFromCatalog(state.origins ?? state.originLookup)
    }
    if (this.metadataBatch) {
      const metadata = await this.batchMetadata(state.positions, window, source, session, signal)
      if (metadata) return await this.dayPageWithMetadata(state, window, source, session, metadata, originByKey, signal)
    }
    const pages = new Map<string, RecordingOwnerTranscriptPage>()
    const total = emptyCoverage()
    const asrInput = { duration_ms:0,confirmed_count:0,pending_count:0,unknown_count:0,estimated_count:0 }
    const storage = { bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0 }
    // Two independent read lanes keep first-page work bounded on the current
    // small deployment. Only one lookahead per recording is fetched initially.
    let next = 0
    const readController = new AbortController()
    const readSignal = signal === undefined ? readController.signal : AbortSignal.any([signal, readController.signal])
    const lanes = Array.from({ length: Math.min(2, state.positions.length) }, async () => {
      for (;;) {
        const position = state.positions[next++]
        if (position === undefined) return
        const page = await this.transcript(position.fact.recording_uid, source, window, session, {
          cursor: position.done ? '' : position.cursor, limit: position.done ? 1 : position.limit, revision: position.revision,
        }, readSignal)
        position.revision = page.revision
        addRecordingStorageMetrics(storage, page.storage)
        addRecordingAsrInputMetrics(asrInput, page.asrInput)
        for (const key of Object.keys(total) as Array<keyof RecordingOwnerCoverage>) total[key] += page.coverage[key]
        if (!position.done) {
          if (integer(position.skip) > page.items.length) return invalid()
          pages.set(position.fact.recording_uid, page)
        }
      }
    })
    try { await Promise.all(lanes) }
    catch (reason) {
      readController.abort()
      await Promise.allSettled(lanes)
      throw reason
    }
    const items: RecordingOwnerFragment[] = []
    let characters = 0
    while (items.length < 100 && characters < 20_000) {
      let selected: RecordingDayPosition | undefined, fragment: RecordingOwnerFragment | undefined
      for (const position of state.positions) {
        if (position.done) continue
        let page = pages.get(position.fact.recording_uid)!
        if (position.skip === page.items.length) {
          if (page.nextCursor === '') { position.done = true; continue }
          position.cursor = page.nextCursor; position.skip = 0; position.limit = 100
          page = await this.transcript(position.fact.recording_uid, source, window, session, { cursor: position.cursor, limit: position.limit, revision: position.revision }, signal)
          pages.set(position.fact.recording_uid, page)
        }
        const candidate = page.items[position.skip]
        if (candidate === undefined) return invalid()
        if (position.last !== undefined) follows(position.last, candidate)
        if (fragment === undefined || compare(candidate, fragment) < 0) { selected = position; fragment = candidate }
      }
      if (selected === undefined || fragment === undefined) break
      const length = fragment.textEnd - fragment.textStart
      if (characters + length > 20_000) break
      const resolvedOrigin = selected.fact.originKey ? originByKey.get(selected.fact.originKey) : undefined
      items.push({
        ...fragment,
        recordingBelongsToViewer: selected.fact.memoryOwnerUserId === session.userId,
        ...(resolvedOrigin === undefined ? {} : { origin: resolvedOrigin }),
        ...(selected.fact.fileName === undefined ? {} : { fileName: selected.fact.fileName }),
      }); characters += length
      const { text: _text, ...last } = fragment
      selected.last = last; selected.skip++
    }
    for (const position of state.positions) {
      const page = pages.get(position.fact.recording_uid)
      if (page !== undefined && position.skip === page.items.length && page.nextCursor === '') position.done = true
    }
    const captures = state.positions.filter(position => position.fact.capture_state !== '')
    return {
      items, coverage: total, storage, asrInput,
      ...(captures.length === 0 ? {} : { captureCoverage: {
        receiving: captures.filter(position => position.fact.capture_state === 'receiving').length,
        interrupted: captures.filter(position => position.fact.capture_state === 'interrupted').length,
      } }),
      ...(state.origins?.length ? { origins: state.origins } : {}),
      views: state.positions.map(position => ({ recording_uid: position.fact.recording_uid, revision: position.revision, source })),
      totalDurationMillis: state.positions.reduce((sum, position) => sum + Math.max(0, Math.min(window.endAt, position.fact.end_at) - Math.max(window.startAt, position.fact.start_at)), 0),
      ...(state.positions.every(position => position.done) ? {} : { next: state }),
    }
  }

  private async dayPageWithMetadata(state: RecordingDayReadCursor, window: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials, metadata: Map<string, RecordingOwnerTranscriptPage>, originByKey: ReadonlyMap<string, RawAudioRecordingOrigin>, signal?: AbortSignal): Promise<RecordingOwnerDayPage> {
    const storage: RecordingStorageMetrics = { bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0 }
    const asrInput: RecordingAsrInputMetrics = { duration_ms: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0, estimated_count: 0 }
    const total = emptyCoverage(), pages = new Map<string, RecordingOwnerTranscriptPage>()
    const ordered = [...state.positions].sort((a, b) => a.fact.start_at - b.fact.start_at)
    const overlapping = new Set<RecordingDayPosition>()
    let furthest: RecordingDayPosition | undefined, furthestEnd = -Infinity
    for (const position of ordered) {
      const end = position.fact.end_at > position.fact.start_at ? position.fact.end_at : window.endAt
      if (furthest && position.fact.start_at < furthestEnd) { overlapping.add(furthest); overlapping.add(position) }
      if (end > furthestEnd) { furthest = position; furthestEnd = end }
    }
    for (const position of state.positions) {
      const page = metadata.get(position.fact.recording_uid)!
      // Overlapping sources need only one head each to establish merge order.
      // A sequential recording can contribute the full visible page directly.
      if (!position.revision) position.limit = overlapping.has(position) ? 1 : 100
      position.revision = page.revision
      addRecordingStorageMetrics(storage, page.storage); addRecordingAsrInputMetrics(asrInput, page.asrInput)
      for (const key of Object.keys(total) as Array<keyof RecordingOwnerCoverage>) total[key] += page.coverage[key]
      if (page.coverage.ready_count === 0) position.done = true
    }
    const items: RecordingOwnerFragment[] = []
    let characters = 0
    while (items.length < 100 && characters < 20_000) {
      let selected: RecordingDayReadCursor['positions'][number] | undefined, fragment: RecordingOwnerFragment | undefined
      for (const position of ordered) {
        if (position.done || fragment && position.fact.start_at > fragment.startAt) continue
        let page = pages.get(position.fact.recording_uid)
        if (!page) {
          page = await this.transcript(position.fact.recording_uid, source, window, session, { cursor: position.cursor, limit: position.limit, revision: position.revision }, signal)
          pages.set(position.fact.recording_uid, page)
        }
        if (position.skip > page.items.length) return invalid()
        if (position.skip === page.items.length) {
          if (!page.nextCursor) { position.done = true; continue }
          position.cursor = page.nextCursor; position.skip = 0; position.limit = 100
          page = await this.transcript(position.fact.recording_uid, source, window, session, { cursor: position.cursor, limit: position.limit, revision: position.revision }, signal)
          pages.set(position.fact.recording_uid, page)
        }
        const candidate = page.items[position.skip]
        if (!candidate) return invalid()
        if (position.last) follows(position.last, candidate)
        if (!fragment || compare(candidate, fragment) < 0) { selected = position; fragment = candidate }
      }
      if (!selected || !fragment) break
      const length = fragment.textEnd - fragment.textStart
      if (characters + length > 20_000) break
      const resolvedOrigin = selected.fact.originKey ? originByKey.get(selected.fact.originKey) : undefined
      items.push({
        ...fragment,
        recordingBelongsToViewer: selected.fact.memoryOwnerUserId === session.userId,
        ...(resolvedOrigin === undefined ? {} : { origin: resolvedOrigin }),
        ...(selected.fact.fileName === undefined ? {} : { fileName: selected.fact.fileName }),
      }); characters += length
      const { text: _text, ...last } = fragment
      selected.last = last; selected.skip++
    }
    for (const position of state.positions) {
      const page = pages.get(position.fact.recording_uid)
      if (page && position.skip === page.items.length) {
        if (!page.nextCursor) position.done = true
        else { position.cursor = page.nextCursor; position.skip = 0; position.limit = 100 }
      }
    }
    const captures = state.positions.filter(position => position.fact.capture_state !== '')
    return { items, coverage: total, storage, asrInput,
      views: state.positions.map(position => ({ recording_uid: position.fact.recording_uid, revision: position.revision, source })),
      totalDurationMillis: state.positions.reduce((sum, position) => sum + Math.max(0, Math.min(window.endAt, position.fact.end_at) - Math.max(window.startAt, position.fact.start_at)), 0),
      ...(captures.length ? { captureCoverage: { receiving: captures.filter(position => position.fact.capture_state === 'receiving').length, interrupted: captures.filter(position => position.fact.capture_state === 'interrupted').length } } : {}),
      ...(state.origins?.length ? { origins: state.origins } : {}),
      ...(state.positions.every(position => position.done) ? {} : { next: state }),
    }
  }

  /** Scan each recording once rather than revalidating every recording for each
   * merged UI page. Return compact navigation facts and revalidate the complete
   * snapshot before publishing; no whole-day transcript body is retained. */
  async dayOverview(window: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials,
    snapshot: RecordingDayReadCursor, signal?: AbortSignal, onFragment?: (item: RecordingOwnerFragment) => void): Promise<RecordingOwnerDayOverview> {
    validateWindow(window)
    if (snapshot.startAt !== window.startAt || snapshot.endAt !== window.endAt || snapshot.source !== source) return stale()
    const items = new Map<string, RecordingOwnerDayOverview['items'][number]>()
    const storage: RecordingStorageMetrics = { bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0 }
    const asrInput: RecordingAsrInputMetrics = { duration_ms: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0, estimated_count: 0 }
    const total = emptyCoverage()
    const controller = new AbortController()
    const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const parallel = async (read: (position: RecordingDayPosition) => Promise<void>) => {
      let next = 0
      const lanes = Array.from({ length: Math.min(2, snapshot.positions.length) }, async () => {
        for (;;) { const position = snapshot.positions[next++]; if (!position) return; readSignal.throwIfAborted(); await read(position) }
      })
      try { await Promise.all(lanes) }
      catch (error) { controller.abort(); await Promise.allSettled(lanes); throw error }
    }
    const originByKey = originMapFromCatalog(snapshot.origins)
    await parallel(async position => {
      let cursor = '', first = true, previous: Omit<RecordingOwnerFragment, 'text'> | undefined
      const cursors = new Set<string>()
      const resolvedOrigin = position.fact.originKey ? originByKey.get(position.fact.originKey) : undefined
      do {
        const page = await this.transcript(position.fact.recording_uid, source, window, session, { cursor, limit: 100, revision: position.revision }, readSignal)
        if (first) {
          addRecordingStorageMetrics(storage, page.storage); addRecordingAsrInputMetrics(asrInput, page.asrInput)
          for (const key of Object.keys(total) as Array<keyof RecordingOwnerCoverage>) total[key] += page.coverage[key]
          first = false
        }
        for (const item of page.items) {
          if (previous) follows(previous, item)
          else if (item.textStart !== 0) return invalid()
          onFragment?.(item)
          const { text: body, ...metadata } = item
          const key = `${item.recordingId}:${item.index}`, existing = items.get(key)
          items.set(key, { ...metadata, textStart: existing?.textStart ?? metadata.textStart,
            recordingBelongsToViewer: position.fact.memoryOwnerUserId === session.userId,
            ...(resolvedOrigin === undefined ? {} : { origin: resolvedOrigin }),
            ...(position.fact.fileName === undefined ? {} : { fileName: position.fact.fileName }),
            textCount: (existing?.textCount ?? 0) + recordingTextCount(body),
            textPreview: Array.from((existing?.textPreview ?? '') + body).slice(0, 80).join('') })
          previous = metadata
        }
        cursor = page.nextCursor
        if (cursor && cursors.has(cursor)) return invalid()
        cursors.add(cursor)
      } while (cursor)
      if (previous && previous.textEnd !== previous.textTotal) return invalid()
    })
    // Detect additions, removals, ownership and range changes, then validate every
    // recording revision again to reject a mix produced by concurrent ASR/edits.
    // Deliberately exclude non-transcript origin metadata so renaming/display updates never churn day overviews.
    const facts = await this.recordings(window, session, readSignal)
    const identities = (values: ReadonlyArray<Pick<RecordingOwnerFact, 'recording_uid' | 'start_at' | 'end_at' | 'duration_ms' | 'owner_version' | 'capture_state' | 'uploaderUserId' | 'memoryOwnerUserId'>>) =>
      JSON.stringify(values.toSorted((a, b) => a.recording_uid.localeCompare(b.recording_uid)).map(overviewFactIdentity))
    if (identities(facts) !== identities(snapshot.positions.map(position => position.fact))) return stale()
    const metadata = this.metadataBatch ? await this.batchMetadata(snapshot.positions, window, source, session, readSignal) : undefined
    if (!metadata) await parallel(async position => {
      await this.transcript(position.fact.recording_uid, source, window, session, { limit: 1, revision: position.revision }, readSignal)
    })
    readSignal.throwIfAborted()
    const captures = snapshot.positions.filter(position => position.fact.capture_state !== '')
    return { items: [...items.values()].sort((a,b) => a.startAt - b.startAt || a.recordingId.localeCompare(b.recordingId) || a.index - b.index),
      storage, asrInput, coverage: total,
      views: snapshot.positions.map(position => ({ recording_uid: position.fact.recording_uid, revision: position.revision, source })),
      totalDurationMillis: snapshot.positions.reduce((sum,position) => sum + Math.max(0,Math.min(window.endAt,position.fact.end_at)-Math.max(window.startAt,position.fact.start_at)),0),
      ...(captures.length ? { captureCoverage: { receiving: captures.filter(position => position.fact.capture_state === 'receiving').length,
        interrupted: captures.filter(position => position.fact.capture_state === 'interrupted').length } } : {}) }
  }

  /** Explicit full-content consumer. No caller can mistake an initial page for
   * a full transcript when generating, searching or exporting a day. */
  async completeDay(window: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials, signal?: AbortSignal, maxPages = Infinity): Promise<RecordingOwnerDayPage> {
    return this.completeWindow(window, source, session, signal, undefined, maxPages)
  }

  /** Entity evidence selects recordings by day but addresses exact source rows,
   * including the selected recording's continuation after midnight. */
  async completeSelectedRecordings(selection: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<RecordingOwnerDayPage> {
    const facts = await this.recordings(selection, session, signal)
    const window = { startAt: 0, endAt: Number.MAX_SAFE_INTEGER }
    const origins = buildRawOriginCatalog(facts)
    const cursor: RecordingDayReadCursor = {
      ...window,
      source,
      positions: facts.map(fact => ({ fact: toCursorFact(fact), revision: '', cursor: '', skip: 0, limit: 1, done: false })),
      ...(origins && origins.length > 0 ? { origins } : {}),
    }
    return this.completeWindow(window, source, session, signal, cursor)
  }

  private async completeWindow(window: RecordingReadWindow, source: RecordingReadSource, session: ArkmeSessionCredentials, signal?: AbortSignal, cursor?: RecordingDayReadCursor, maxPages = Infinity): Promise<RecordingOwnerDayPage> {
    const items: RecordingOwnerFragment[] = []
    const maxRecordings = Number.isFinite(maxPages) ? 32 : Infinity
    let page: RecordingOwnerDayPage
    do {
      if (maxPages-- <= 0) return locationRangeTooDense()
      page = await this.dayPage(window, source, session, cursor, signal, maxRecordings)
      for (const fragment of page.items) {
        const last = items.at(-1)
        if (last !== undefined && last.recordingId === fragment.recordingId && last.index === fragment.index) {
          follows(last, fragment)
          last.text += fragment.text; last.textEnd = fragment.textEnd
        } else {
          if (fragment.textStart !== 0) return invalid()
          items.push({ ...fragment })
        }
      }
      cursor = page.next
    } while (cursor !== undefined)
    if (items.some(item => item.textStart !== 0 || item.textEnd !== item.textTotal)) return invalid()
    return { ...page, items }
  }
}
