// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import type {
  MusicWorkAuthorView,
  MusicWorkDetailView,
  MusicWorkListPage,
  MusicWorkPublicSort,
  MusicWorkPublishInput,
  MusicWorkPublishResult,
  MusicWorkSummaryView,
} from '../music-work-contract.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeAuthor(raw: unknown): MusicWorkAuthorView {
  const obj = asRecord(raw)
  const authorType = asString(obj.author_type)
  const userId = Math.trunc(asNumber(obj.user_id, 0))
  const teamId = Math.trunc(asNumber(obj.team_id, 0))
  const jotmoId = asString(obj.jotmo_id)
  const nickName = asString(obj.nick_name)
  const headImg = asString(obj.head_img)
  return {
    ...(authorType ? { author_type: authorType } : {}),
    ...(userId > 0 ? { user_id: userId } : {}),
    ...(teamId > 0 ? { team_id: teamId } : {}),
    ...(jotmoId ? { jotmo_id: jotmoId } : {}),
    ...(nickName ? { nick_name: nickName } : {}),
    ...(headImg ? { head_img: headImg } : {}),
  }
}

function normalizeSummary(raw: unknown): MusicWorkSummaryView | undefined {
  const obj = asRecord(raw)
  const workId = asString(obj.work_id)
  if (!workId) return undefined
  const title = asString(obj.title) || '未命名音乐'
  const styleTags = Array.isArray(obj.style_tags)
    ? obj.style_tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '').map(tag => tag.trim())
    : undefined
  return {
    work_id: workId,
    title,
    ...(asString(obj.description) ? { description: asString(obj.description) } : {}),
    ...(asString(obj.cover_url) ? { cover_url: asString(obj.cover_url) } : {}),
    ...(asString(obj.cover_style) ? { cover_style: asString(obj.cover_style) } : {}),
    duration_ms: Math.max(0, Math.trunc(asNumber(obj.duration_ms, 0))),
    ...(typeof obj.instrumental === 'boolean' ? { instrumental: obj.instrumental } : {}),
    ...(styleTags && styleTags.length > 0 ? { style_tags: styleTags } : {}),
    ...(asString(obj.model_name) ? { model_name: asString(obj.model_name) } : {}),
    ...(asString(obj.model_platform) ? { model_platform: asString(obj.model_platform) } : {}),
    ...(asString(obj.public_prompt) ? { public_prompt: asString(obj.public_prompt) } : {}),
    ...(typeof obj.show_public_prompt === 'boolean' ? { show_public_prompt: obj.show_public_prompt } : {}),
    ...(asString(obj.lyric_preview) ? { lyric_preview: asString(obj.lyric_preview) } : {}),
    ...(asString(obj.lyrics_sync_status) ? { lyrics_sync_status: asString(obj.lyrics_sync_status) } : {}),
    visibility: asString(obj.visibility) || 'private',
    status: asString(obj.status) || 'active',
    ...(asString(obj.publisher_type) ? { publisher_type: asString(obj.publisher_type) } : {}),
    ...(asNumber(obj.publisher_team_id, 0) > 0 ? { publisher_team_id: Math.trunc(asNumber(obj.publisher_team_id, 0)) } : {}),
    ...(asString(obj.publisher_team_name) ? { publisher_team_name: asString(obj.publisher_team_name) } : {}),
    ...(asString(obj.share_ref) ? { share_ref: asString(obj.share_ref) } : {}),
    ...(asString(obj.share_url) ? { share_url: asString(obj.share_url) } : {}),
    ...(asString(obj.audio_url) ? { audio_url: asString(obj.audio_url) } : {}),
    ...(asString(obj.file_asset_uid) ? { file_asset_uid: asString(obj.file_asset_uid) } : {}),
    author: normalizeAuthor(obj.author),
    listener_count: Math.max(0, Math.trunc(asNumber(obj.listener_count, 0))),
    play_count: Math.max(0, Math.trunc(asNumber(obj.play_count, 0))),
    comment_count: Math.max(0, Math.trunc(asNumber(obj.comment_count, 0))),
    derivatives_count: Math.max(0, Math.trunc(asNumber(obj.derivatives_count, 0))),
    created_at: Math.max(0, Math.trunc(asNumber(obj.created_at, 0))),
    updated_at: Math.max(0, Math.trunc(asNumber(obj.updated_at, 0))),
    ...(asNumber(obj.published_at, 0) > 0 ? { published_at: Math.trunc(asNumber(obj.published_at, 0)) } : {}),
  }
}

function normalizeDetail(raw: unknown): MusicWorkDetailView | undefined {
  const base = normalizeSummary(raw)
  if (!base) return undefined
  const obj = asRecord(raw)
  return {
    ...base,
    ...(asString(obj.lyrics_raw) ? { lyrics_raw: asString(obj.lyrics_raw) } : {}),
    ...(asString(obj.audit_status) ? { audit_status: asString(obj.audit_status) } : {}),
    ...(asString(obj.audit_reason) ? { audit_reason: asString(obj.audit_reason) } : {}),
    ...(typeof obj.can_customize === 'boolean' ? { can_customize: obj.can_customize } : {}),
    ...(typeof obj.can_publish_public === 'boolean' ? { can_publish_public: obj.can_publish_public } : {}),
    ...(typeof obj.can_unpublish === 'boolean' ? { can_unpublish: obj.can_unpublish } : {}),
    ...(typeof obj.can_manage_team === 'boolean' ? { can_manage_team: obj.can_manage_team } : {}),
    ...(typeof obj.is_owner === 'boolean' ? { is_owner: obj.is_owner } : {}),
  }
}

function normalizeListPage(data: Record<string, unknown>): MusicWorkListPage {
  const rawItems = Array.isArray(data.items) ? data.items : []
  const items: MusicWorkSummaryView[] = []
  for (const row of rawItems) {
    const parsed = normalizeSummary(row)
    if (parsed) items.push(parsed)
  }
  const nextCursor = asString(data.next_cursor)
  return {
    items,
    ...(nextCursor ? { next_cursor: nextCursor } : {}),
    has_more: data.has_more === true && nextCursor !== '',
  }
}

export class MusicWorkService {
  constructor(private readonly runtime: ServiceRuntime) {}

  private async requireMatchingSession(expectedAccountScope?: string): Promise<ArkmeSessionCredentials | undefined> {
    if (expectedAccountScope === undefined) return undefined
    const session = await this.runtime.requireSession()
    const expected = expectedAccountScope.trim()
    const currentScope = `${this.runtime.config.environment}:${String(session.userId)}`
    if (expected === '' || currentScope !== expected) {
      throw new ArkmePluginError('music-work-account-changed', '账号已变化，请重新确认', false, 409)
    }
    return session
  }

  async listPublic(
    options: { sort?: MusicWorkPublicSort; query?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<MusicWorkListPage> {
    const sort: MusicWorkPublicSort =
      options.sort === 'recommend' || options.sort === 'hot' ? options.sort : 'latest'
    const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)))
    const query = (options.query ?? '').trim()
    const cursor = (options.cursor ?? '').trim()
    const data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/public/v1/music-works/list',
      {
        sort,
        limit,
        ...(query ? { query } : {}),
        ...(cursor ? { cursor } : {}),
      },
      undefined,
      signal,
    )
    return normalizeListPage(asRecord(data))
  }

  async listMine(
    options: { visibility?: '' | 'all' | 'public' | 'private'; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<MusicWorkListPage> {
    const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)))
    const cursor = (options.cursor ?? '').trim()
    const visibility = options.visibility ?? 'all'
    const data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/v1/music-works/author/list',
      {
        author_type: 'person',
        visibility,
        limit,
        ...(cursor ? { cursor } : {}),
      },
      undefined,
      signal,
    )
    return normalizeListPage(asRecord(data))
  }

  async detail(workId: string, signal?: AbortSignal): Promise<MusicWorkDetailView> {
    const trimmed = workId.trim()
    if (!trimmed) throw new ArkmePluginError('music-work-invalid', '缺少音乐作品标识', false, 400)
    const data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/v1/music-works/detail',
      { work_id: trimmed },
      undefined,
      signal,
    )
    const detail = normalizeDetail(asRecord(data).work ?? data)
    if (!detail) throw new ArkmePluginError('music-work-not-found', '未找到该音乐作品', false, 404)
    return detail
  }

  async publish(
    input: MusicWorkPublishInput,
    signal?: AbortSignal,
    expectedAccountScope?: string,
  ): Promise<MusicWorkPublishResult> {
    const workId = input.work_id.trim()
    if (!workId) throw new ArkmePluginError('music-work-invalid', '缺少音乐作品标识', false, 400)
    const session = await this.requireMatchingSession(expectedAccountScope)
    const body: Record<string, unknown> = {
      work_id: workId,
      ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description.trim() } : {}),
      ...(input.cover_url?.trim() ? { cover_url: input.cover_url.trim() } : {}),
      ...(input.cover_style?.trim() ? { cover_style: input.cover_style.trim() } : {}),
      ...(input.style_tags && input.style_tags.length > 0 ? { style_tags: input.style_tags } : {}),
      ...(input.publisher_type ? { publisher_type: input.publisher_type } : {}),
      ...(typeof input.team_id === 'number' && input.team_id > 0 ? { team_id: Math.trunc(input.team_id) } : {}),
    }
    const data = asRecord(await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/v1/music-works/publish',
      body,
      session,
      signal,
    ))
    const work = normalizeDetail(data.work)
    return {
      published: data.published === true,
      audit_status: asString(data.audit_status) || (data.published === true ? 'approved' : 'pending'),
      ...(asString(data.audit_reason) ? { audit_reason: asString(data.audit_reason) } : {}),
      ...(work ? { work } : {}),
    }
  }

  async unpublish(
    workId: string,
    signal?: AbortSignal,
    expectedAccountScope?: string,
  ): Promise<MusicWorkDetailView | undefined> {
    const trimmed = workId.trim()
    if (!trimmed) throw new ArkmePluginError('music-work-invalid', '缺少音乐作品标识', false, 400)
    const session = await this.requireMatchingSession(expectedAccountScope)
    const data = asRecord(await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
      '/api/v1/music-works/unpublish',
      { work_id: trimmed },
      session,
      signal,
    ))
    return normalizeDetail(data.work ?? data)
  }
}
