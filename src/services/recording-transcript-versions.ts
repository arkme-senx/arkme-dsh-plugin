import type { ArkmeSessionCredentials } from '../keychain-store.js'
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
  playable: boolean
  is_background?: boolean
  memory_owner_user_id?: number
  active_ranges?: Array<{ start_at: number; end_at: number }>
  active_ranges_complete?: boolean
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
  speaker_reference?: string
  speaker_partition_id?: string
  speaker_user_id?: number
  recording_belongs_to_viewer?: boolean
  playable: boolean
  is_background?: boolean
  active_ranges?: Array<{ start_at: number; end_at: number }>
  active_ranges_complete?: boolean
  text_count: number
  text_preview: string
}

export interface RetainedTranscriptOverviewPage {
  snapshot_id: string
  overview_hash?: string
  unchanged?: boolean
  total_items: number
  text_count: number
  items: RetainedTranscriptOverviewItem[]
}

export interface RetainedTranscriptRange {
  start_at: number
  end_at: number
  tz_offset: number
}

export interface RetainedTranscriptPage {
  snapshot_id: string
  items: RetainedTranscriptItem[]
  next_cursor: string
  prev_cursor?: string
  focus_id?: string
  total_items?: number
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

function unavailable(error: unknown): boolean {
  return error instanceof ArkmePluginError && error.code === 'arkme-http-error'
    && (error.upstreamStatus === 404 || error.upstreamStatus === 405)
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
    options: { knownSnapshotId?: string; knownOverviewHash?: string; lane?: 'interactive-read' | 'background-read' } = {},
    signal?: AbortSignal,
  ): Promise<RetainedTranscriptOverviewPage | undefined> {
    const page = await this.runtime.authenticatedAudioPost<RetainedTranscriptOverviewPage>(
      '/api/v1/audio/transcripts/current/overview', {
        ...range, transcript_source: source,
        ...(options.knownSnapshotId ? { known_snapshot_id: options.knownSnapshotId } : {}),
        ...(options.knownOverviewHash ? { known_overview_hash: options.knownOverviewHash } : {}),
      }, session, signal, {
        bypassCache: true, preserveAudioHttpError: true, cancelWhenUnobserved: true,
        ...(options.lane ? { lane: options.lane } : {}),
      },
    ).catch(error => {
      if (unavailable(error)) return undefined
      throw error
    })
    if (page === undefined) return undefined
    if (!page || !reference(page.snapshot_id) || !Array.isArray(page.items)
      || (page.overview_hash !== undefined && page.overview_hash !== '' && !reference(page.overview_hash))
      || !Number.isSafeInteger(page.total_items) || page.total_items < 0) invalidResponse()
    if (page.unchanged === true) return page
    if (!Number.isSafeInteger(page.text_count) || page.text_count < 0) invalidResponse()
    for (const item of page.items) {
      if (!item || !reference(item.id) || !/^(?!0{24}$)[a-f0-9]{24}$/.test(item.session_id)
        || !/^(?!0{24}$)[a-f0-9]{24}$/.test(item.child_id)
        || !Number.isSafeInteger(item.asr_item_index) || item.asr_item_index < 0 || item.asr_item_index > 2_147_483_647
        || item.transcript_source !== source || !Number.isSafeInteger(item.start_at)
        || !Number.isSafeInteger(item.end_at) || item.end_at <= item.start_at
        || !item.speaker || !Number.isSafeInteger(item.speaker.number) || typeof item.speaker.name !== 'string'
        || typeof item.playable !== 'boolean'
        || (item.is_background !== undefined && typeof item.is_background !== 'boolean')
        || (item.recording_belongs_to_viewer !== undefined && typeof item.recording_belongs_to_viewer !== 'boolean')
        || !Number.isSafeInteger(item.text_count) || item.text_count < 0
        || typeof item.text_preview !== 'string') invalidResponse()
      validateActiveRanges(item)
    }
    return page
  }

  async query(
    range: RetainedTranscriptRange, source: 'primary' | 'enhanced', session: ArkmeSessionCredentials,
    selection: { versionId?: string; cursor?: string; snapshotId?: string; aroundAt?: number; beforeCount?: number; limit?: number },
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
      }, session, signal, { bypassCache: true, preserveAudioHttpError: true, cancelWhenUnobserved: true },
    ).catch(error => {
      if (!selection.cursor && !selection.versionId && unavailable(error)) return undefined
      throw error
    })
    if (page === undefined) return undefined
    if (!page || !reference(page.snapshot_id) || !Array.isArray(page.items) || page.items.length > limit
      || !(page.next_cursor === '' || reference(page.next_cursor))
      || (page.prev_cursor !== undefined && !(page.prev_cursor === '' || reference(page.prev_cursor)))
      || (page.focus_id !== undefined && page.focus_id !== '' && !reference(page.focus_id))
      || (selection.cursor && (selection.cursor === page.next_cursor || selection.cursor === page.prev_cursor))) invalidResponse()
    if ((selection.snapshotId ?? selection.versionId) && (selection.snapshotId ?? selection.versionId) !== page.snapshot_id) {
      throw new ArkmePluginError('recording-view-changed', '转写内容已更新，请刷新后重试', true, 409)
    }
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
      validateActiveRanges(item)
    }
    if (new Set(page.items.map(item => item.id)).size !== page.items.length) invalidResponse()
    return page
  }
}
