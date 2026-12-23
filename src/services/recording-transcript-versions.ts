import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { parseRawRecordingOrigin, type RawAudioRecordingOrigin } from '../recording-origin.js'
import { MAX_RECORDING_ORIGIN_KEY_LEN } from '../recording-origin-shared.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'

export interface RetainedTranscriptItem {
  id: string
  session_id: string
  child_id: string
  asr_item_index: number
  transcript_source: 'primary' | 'enhanced'
  start_at: number
  end_at: number
  text: string
  speaker: { number: number; name: string }
  speaker_identity?: RetainedTranscriptOverviewSpeakerIdentity
  playable: boolean
  is_background?: boolean
  memory_owner_user_id?: number
  active_ranges?: Array<{ start_at: number; end_at: number }>
  active_ranges_complete?: boolean
}

export interface RetainedTranscriptOverviewSpeakerIdentity {
  reference?: string
  user_id?: number
  label: string
  kind: 'unknown' | 'named' | 'anonymous' | 'user'
  provisional?: boolean
}

export interface RetainedTranscriptOverviewSpeakerEdit {
  s: number
  e: number
  revision: string
  formal_speaker_uid?: string
  source_number: number
  assignment_number: number
  partition_id?: string
}

export interface RetainedTranscriptOverviewItem {
  id: string
  session_id: string
  child_id: string
  asr_item_index: number
  transcript_source: 'primary' | 'enhanced'
  start_at: number
  end_at: number
  speaker: { number: number; name: string }
  speaker_identity?: RetainedTranscriptOverviewSpeakerIdentity
  speaker_edit?: RetainedTranscriptOverviewSpeakerEdit
  playable: boolean
  is_background?: boolean
  memory_owner_user_id?: number
  active_ranges?: Array<{ start_at: number; end_at: number }>
  active_ranges_complete?: boolean
  text_count: number
  text_total_length: number
  text_preview: string
}

export interface RetainedTranscriptOverviewPage {
  snapshot_id: string
  identity_hash?: string
  next_cursor: string
  items: RetainedTranscriptOverviewItem[]
  overview_hash?: string
  unchanged?: boolean
  total_items?: number
  origins?: RawAudioRecordingOrigin[]
  session_origins?: Record<string, string>
  session_file_names?: Record<string, string>
}

export interface RetainedTranscriptRange {
  start_at: number
  end_at: number
  tz_offset: number
}

export interface RetainedTranscriptPage {
  snapshot_id: string
  identity_hash?: string
  items: RetainedTranscriptItem[]
  next_cursor: string
  prev_cursor?: string
  focus_id?: string
  total_items?: number
  origins?: RawAudioRecordingOrigin[]
  session_origins?: Record<string, string>
  session_file_names?: Record<string, string>
}

interface RetainedVersionPage {
  versions: Array<{ id: string; created_at: number }>
  next_cursor: string
}

function reference(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
}

function invalidResponse(): never {
  throw new ArkmePluginError('recording-transcript-history-invalid', '转写版本响应无效，请刷新后重试', true, 502)
}

export function isPartialRetainedTranscript(item: Pick<RetainedTranscriptItem, 'start_at' | 'end_at' | 'active_ranges' | 'active_ranges_complete'>): boolean {
  const ranges = item.active_ranges
  return item.active_ranges_complete !== true || ranges?.length !== 1
    || ranges[0]?.start_at !== item.start_at || ranges[0]?.end_at !== item.end_at
}

function validateActiveRanges(item: Pick<RetainedTranscriptItem, 'start_at' | 'end_at' | 'active_ranges' | 'active_ranges_complete'>): void {
  if (item.active_ranges_complete !== undefined && typeof item.active_ranges_complete !== 'boolean') invalidResponse()
  if (item.active_ranges === undefined) {
    if (item.active_ranges_complete === true) invalidResponse()
    return
  }
  if (!Array.isArray(item.active_ranges) || !item.active_ranges.length || item.active_ranges.length > 128) invalidResponse()
  let previousEnd = item.start_at
  for (const range of item.active_ranges) {
    if (!range || !Number.isSafeInteger(range.start_at) || !Number.isSafeInteger(range.end_at)
      || range.start_at < previousEnd || range.end_at <= range.start_at || range.end_at > item.end_at) invalidResponse()
    previousEnd = range.end_at
  }
}

function sanitizeOriginRecord(value: unknown, maxUtf8Bytes: number): Record<string, string> | undefined {
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string> = Object.create(null) as Record<string, string>
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v !== 'string') continue
    const trimmed = v.trim()
    if (trimmed !== '' && Buffer.byteLength(trimmed, 'utf8') <= maxUtf8Bytes) out[k] = trimmed
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function sanitizeOriginFields<T extends {
  origins?: RawAudioRecordingOrigin[] | undefined
  session_origins?: Record<string, string> | undefined
  session_file_names?: Record<string, string> | undefined
}>(page: T): T {
  const origins = Array.isArray(page.origins)
    ? page.origins.map(parseRawRecordingOrigin).filter((origin): origin is RawAudioRecordingOrigin => origin !== undefined)
    : undefined
  const sessionOrigins = sanitizeOriginRecord(page.session_origins, MAX_RECORDING_ORIGIN_KEY_LEN)
  const sessionFileNames = sanitizeOriginRecord(page.session_file_names, 512)
  return {
    ...page,
    ...(origins && origins.length > 0 ? { origins } : { origins: undefined }),
    ...(sessionOrigins ? { session_origins: sessionOrigins } : { session_origins: undefined }),
    ...(sessionFileNames ? { session_file_names: sessionFileNames } : { session_file_names: undefined }),
  }
}

function unavailable(error: unknown): boolean {
  return error instanceof ArkmePluginError && error.code === 'arkme-http-error'
    && (error.upstreamStatus === 404 || error.upstreamStatus === 405 || error.upstreamStatus === 501)
}

function viewChanged(error: unknown): boolean {
  return error instanceof ArkmePluginError && error.upstreamStatus === 409
}

function unknownFieldRejected(error: unknown): boolean {
  return error instanceof ArkmePluginError
    && (error.code === 'arkme-code-1001' || error.httpStatus === 400 || error.upstreamStatus === 400)
}

export class RecordingTranscriptVersions {
  constructor(private readonly runtime: ServiceRuntime) {}

  async list(range: RetainedTranscriptRange, source: 'primary' | 'enhanced', session: ArkmeSessionCredentials, cursor: string, signal?: AbortSignal) {
    const page = await this.runtime.authenticatedAudioPost<RetainedVersionPage>(
      '/api/v1/audio/transcript-versions/list', {
        ...range, transcript_source: source, limit: 50, ...(cursor ? { cursor } : {}),
      }, session, signal, { bypassCache: true, preserveAudioHttpError: true, cancelWhenUnobserved: true },
    ).catch(error => {
      if (!cursor && unavailable(error)) return undefined
      throw error
    })
    if (page === undefined) return undefined
    if (!page || !Array.isArray(page.versions) || page.versions.length > 50
      || !page.versions.every(version => version && reference(version.id) && Number.isSafeInteger(version.created_at) && version.created_at >= 0 && version.created_at <= 8.64e15)
      || new Set(page.versions.map(version => version.id)).size !== page.versions.length
      || !(page.next_cursor === '' || reference(page.next_cursor)) || (cursor && cursor === page.next_cursor)) invalidResponse()
    return page
  }

  async overview(
    range: RetainedTranscriptRange,
    source: 'primary' | 'enhanced',
    session: ArkmeSessionCredentials,
    selection: {
      cursor?: string
      snapshotId?: string
      limit?: number
      knownSnapshotId?: string
      knownOverviewHash?: string
      lane?: 'interactive-read' | 'background-read'
    } = {},
    signal?: AbortSignal,
  ): Promise<RetainedTranscriptOverviewPage | undefined> {
    const limit = selection.limit ?? 2000
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2000) invalidResponse()
    const sentKnownFingerprints = !selection.cursor && Boolean(selection.knownSnapshotId || selection.knownOverviewHash)
    const postOverview = (includeKnown: boolean) => this.runtime.authenticatedAudioPost<RetainedTranscriptOverviewPage>(
      '/api/v1/audio/transcripts/current/overview', {
        ...range, transcript_source: source, limit,
        ...(selection.cursor ? { cursor: selection.cursor } : {}),
        ...(includeKnown && selection.knownSnapshotId ? { known_snapshot_id: selection.knownSnapshotId } : {}),
        ...(includeKnown && selection.knownOverviewHash ? { known_overview_hash: selection.knownOverviewHash } : {}),
      }, session, signal, {
        bypassCache: true, preserveAudioHttpError: true, cancelWhenUnobserved: true,
        ...(selection.lane ? { lane: selection.lane } : {}),
      },
    )
    const page = await postOverview(sentKnownFingerprints).catch(error => {
      if (sentKnownFingerprints && unknownFieldRejected(error)) {
        return postOverview(false).catch(retryError => {
          if (!selection.cursor && unavailable(retryError)) return undefined
          if (viewChanged(retryError)) throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请刷新后重试', true, 409)
          throw retryError
        })
      }
      if (!selection.cursor && unavailable(error)) return undefined
      if (viewChanged(error)) throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请刷新后重试', true, 409)
      throw error
    })
    if (page === undefined) return undefined
    if (!page || !reference(page.snapshot_id) || !Array.isArray(page.items) || page.items.length > limit
      || !(page.next_cursor === '' || reference(page.next_cursor))
      || (selection.cursor && selection.cursor === page.next_cursor)
      || (page.overview_hash !== undefined && page.overview_hash !== '' && !reference(page.overview_hash))
      || (page.total_items !== undefined && (!Number.isSafeInteger(page.total_items) || page.total_items < 0))) invalidResponse()
    if (selection.snapshotId && selection.snapshotId !== page.snapshot_id) {
      throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请刷新后重试', true, 409)
    }
    if (page.unchanged === true) {
      if (selection.cursor || page.next_cursor !== '' || page.items.length !== 0) invalidResponse()
      return page
    }
    const objectId = /^(?!0{24}$)[a-f0-9]{24}$/
    const revisionHex = /^[a-f0-9]{64}$/
    const speakerRef = /^speaker:[a-f0-9]{16}$/
    for (const item of page.items) {
      if (!item || !reference(item.id) || !objectId.test(item.session_id) || !objectId.test(item.child_id)
        || !Number.isSafeInteger(item.asr_item_index) || item.asr_item_index < 0 || item.asr_item_index > 2_147_483_647
        || item.transcript_source !== source || !Number.isSafeInteger(item.start_at)
        || !Number.isSafeInteger(item.end_at) || item.end_at <= item.start_at
        || !item.speaker || !Number.isSafeInteger(item.speaker.number) || typeof item.speaker.name !== 'string'
        || typeof item.playable !== 'boolean'
        || (item.is_background !== undefined && typeof item.is_background !== 'boolean')
        || (item.memory_owner_user_id !== undefined && (!Number.isSafeInteger(item.memory_owner_user_id) || item.memory_owner_user_id < 0))
        || !Number.isSafeInteger(item.text_count) || item.text_count < 0
        || !Number.isSafeInteger(item.text_total_length) || item.text_total_length < 1
        || typeof item.text_preview !== 'string' || Array.from(item.text_preview).length > 80) invalidResponse()
      if (item.speaker_identity !== undefined) {
        const ident = item.speaker_identity
        if (!ident || typeof ident !== 'object' || typeof ident.label !== 'string'
          || !['unknown', 'named', 'anonymous', 'user'].includes(ident.kind)
          || (ident.reference !== undefined && ident.reference !== '' && !speakerRef.test(ident.reference))
          || (ident.user_id !== undefined && ident.user_id !== 0 && (!Number.isSafeInteger(ident.user_id) || ident.user_id < 1))
          || (ident.provisional !== undefined && typeof ident.provisional !== 'boolean')) invalidResponse()
      }
      if (item.speaker_edit !== undefined) {
        const edit = item.speaker_edit
        if (!edit || typeof edit !== 'object' || !Number.isSafeInteger(edit.s) || edit.s < 0
          || !Number.isSafeInteger(edit.e) || edit.e < edit.s || typeof edit.revision !== 'string' || !revisionHex.test(edit.revision)
          || !Number.isSafeInteger(edit.source_number) || !Number.isSafeInteger(edit.assignment_number)
          || (edit.formal_speaker_uid !== undefined && !objectId.test(edit.formal_speaker_uid))
          || (edit.partition_id !== undefined && typeof edit.partition_id !== 'string')) invalidResponse()
      }
      validateActiveRanges(item)
    }
    if (new Set(page.items.map(item => item.id)).size !== page.items.length) invalidResponse()
    return sanitizeOriginFields(page)
  }

  async query(
    range: RetainedTranscriptRange, source: 'primary' | 'enhanced', session: ArkmeSessionCredentials,
    selection: { versionId?: string; cursor?: string; snapshotId?: string; aroundAt?: number; beforeCount?: number; limit?: number; originKeys?: readonly string[] },
    signal?: AbortSignal,
  ): Promise<RetainedTranscriptPage | undefined> {
    const limit = selection.limit ?? 100
    const page = await this.runtime.authenticatedAudioPost<RetainedTranscriptPage>(
      selection.versionId ? '/api/v1/audio/transcript-versions/query' : '/api/v1/audio/transcripts/current/query', {
        ...range, transcript_source: source, limit,
        ...(selection.versionId ? { version_id: selection.versionId } : {}),
        ...(selection.cursor ? { cursor: selection.cursor } : {}),
        ...(selection.aroundAt !== undefined ? { around_at: selection.aroundAt } : {}),
        ...(selection.beforeCount !== undefined ? { before_count: selection.beforeCount } : {}),
        ...(selection.originKeys && selection.originKeys.length > 0 ? { origin_keys: selection.originKeys } : {}),
      }, session, signal, { bypassCache: true, preserveAudioHttpError: true, cancelWhenUnobserved: true },
    ).catch(error => {
      if (!selection.cursor && !selection.versionId && unavailable(error)) return undefined
      if (viewChanged(error)) throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请刷新后重试', true, 409)
      throw error
    })
    if (page === undefined) return undefined
    if (!page || !reference(page.snapshot_id) || !Array.isArray(page.items) || page.items.length > limit
      || !(page.next_cursor === '' || reference(page.next_cursor))
      || (page.prev_cursor !== undefined && !(page.prev_cursor === '' || reference(page.prev_cursor)))
      || (page.focus_id !== undefined && page.focus_id !== '' && !reference(page.focus_id))
      || (page.identity_hash !== undefined && page.identity_hash !== '' && !reference(page.identity_hash))
      || (selection.cursor && (selection.cursor === page.next_cursor || selection.cursor === page.prev_cursor))) invalidResponse()
    if ((selection.snapshotId ?? selection.versionId) && (selection.snapshotId ?? selection.versionId) !== page.snapshot_id) {
      throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请刷新后重试', true, 409)
    }
    const speakerRef = /^speaker:[a-f0-9]{16}$/
    for (const item of page.items) {
      if (!item || !reference(item.id) || !/^(?!0{24}$)[a-f0-9]{24}$/.test(item.session_id)
        || !/^(?!0{24}$)[a-f0-9]{24}$/.test(item.child_id)
        || !Number.isSafeInteger(item.asr_item_index) || item.asr_item_index < 0 || item.asr_item_index > 2_147_483_647
        || item.transcript_source !== source || !Number.isSafeInteger(item.start_at)
        || !Number.isSafeInteger(item.end_at) || item.end_at <= item.start_at || typeof item.text !== 'string' || !item.text.trim()
        || !item.speaker || !Number.isSafeInteger(item.speaker.number) || typeof item.speaker.name !== 'string'
        || typeof item.playable !== 'boolean'
        || (item.is_background !== undefined && typeof item.is_background !== 'boolean')
        || (item.memory_owner_user_id !== undefined && (!Number.isSafeInteger(item.memory_owner_user_id) || item.memory_owner_user_id < 0))) invalidResponse()
      if (item.speaker_identity !== undefined) {
        const ident = item.speaker_identity
        if (!ident || typeof ident !== 'object' || typeof ident.label !== 'string'
          || !['unknown', 'named', 'anonymous', 'user'].includes(ident.kind)
          || (ident.reference !== undefined && ident.reference !== '' && !speakerRef.test(ident.reference))
          || (ident.user_id !== undefined && ident.user_id !== 0 && (!Number.isSafeInteger(ident.user_id) || ident.user_id < 1))
          || (ident.provisional !== undefined && typeof ident.provisional !== 'boolean')) invalidResponse()
      }
      validateActiveRanges(item)
    }
    if (new Set(page.items.map(item => item.id)).size !== page.items.length) invalidResponse()
    return sanitizeOriginFields(page)
  }
}
