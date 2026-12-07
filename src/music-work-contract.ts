// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)

export type MusicWorkPublicSort = 'latest' | 'recommend' | 'hot'

export interface MusicWorkAuthorView {
  author_type?: 'person' | 'team' | string
  user_id?: number
  team_id?: number
  jotmo_id?: string
  nick_name?: string
  head_img?: string
}

export interface MusicWorkSummaryView {
  work_id: string
  title: string
  description?: string
  cover_url?: string
  cover_style?: string
  duration_ms: number
  instrumental?: boolean
  style_tags?: string[]
  model_name?: string
  model_platform?: string
  public_prompt?: string
  show_public_prompt?: boolean
  lyric_preview?: string
  lyrics_sync_status?: string
  visibility: 'public' | 'private' | string
  status: 'active' | 'pending_review' | 'rejected' | 'delisted' | string
  publisher_type?: 'person' | 'team' | string
  publisher_team_id?: number
  publisher_team_name?: string
  share_ref?: string
  share_url?: string
  audio_url?: string
  file_asset_uid?: string
  author: MusicWorkAuthorView
  listener_count: number
  play_count: number
  comment_count: number
  derivatives_count: number
  created_at: number
  updated_at: number
  published_at?: number
}

export interface MusicWorkDetailView extends MusicWorkSummaryView {
  lyrics_raw?: string
  audit_status?: string
  audit_reason?: string
  can_customize?: boolean
  can_publish_public?: boolean
  can_unpublish?: boolean
  can_manage_team?: boolean
  is_owner?: boolean
}

export interface MusicWorkListPage {
  items: MusicWorkSummaryView[]
  next_cursor?: string
  has_more: boolean
}

export interface MusicWorkPublishInput {
  work_id: string
  title?: string
  description?: string
  cover_url?: string
  cover_style?: string
  style_tags?: string[]
  publisher_type?: 'person' | 'team' | ''
  team_id?: number
}

export interface MusicWorkPublishResult {
  published: boolean
  audit_status: string
  audit_reason?: string
  work?: MusicWorkDetailView
}

const RAW_NUMERIC_USER_LABEL_RE = /^(?:用户|user)?[\s_#-]*\d{5,}$/i

export function isLegacyRawNumericMusicAuthorLabel(label: string): boolean {
  return RAW_NUMERIC_USER_LABEL_RE.test(label.trim())
}

export function isMusicWorkTeamPublished(work: Pick<MusicWorkSummaryView, 'publisher_type' | 'publisher_team_id' | 'author'>): boolean {
  if (work.publisher_type === 'team' && (work.publisher_team_id ?? 0) > 0) return true
  return work.author?.author_type === 'team' && (work.author?.team_id ?? 0) > 0
}

export function resolveMusicWorkDisplayAuthor(work: Pick<MusicWorkSummaryView, 'publisher_type' | 'publisher_team_id' | 'publisher_team_name' | 'author'>): {
  isTeam: boolean
  name: string
  avatarRef: string
  userId: number
  teamId: number
} {
  const isTeam = isMusicWorkTeamPublished(work)
  const teamName = (work.publisher_team_name ?? '').trim()
  const rawNick = (work.author?.nick_name ?? '').trim()
  let name: string
  const isRawUserId = typeof work.author?.user_id === 'number'
    && work.author.user_id > 0
    && rawNick === String(work.author.user_id)
  if (isTeam) {
    name = teamName || rawNick || '即我团队'
  } else if (!rawNick || isRawUserId || isLegacyRawNumericMusicAuthorLabel(rawNick)) {
    name = '即我创作者'
  } else {
    name = rawNick
  }
  return {
    isTeam,
    name,
    avatarRef: (work.author?.head_img ?? '').trim(),
    userId: isTeam ? 0 : (typeof work.author?.user_id === 'number' && work.author.user_id > 0 ? work.author.user_id : 0),
    teamId: isTeam ? (work.publisher_team_id || work.author?.team_id || 0) : 0,
  }
}

export function formatMusicDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return ''
  const totalSec = Math.max(0, Math.floor(durationMs / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}
