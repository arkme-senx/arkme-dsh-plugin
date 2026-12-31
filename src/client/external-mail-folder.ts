// PARITY_SPEC: docs/feature-parity/im-unified-email.md
import type { ArkmeSourceItem } from '../types.js'
import { arkmeBadgeUnreadCount } from '../chat-attention.js'

export type ArkmeDirectoryChatFilter = 'all' | 'unread' | 'team' | 'personal'

export interface ExternalMailFolderSummary {
  readonly rows: readonly ArkmeSourceItem[]
  readonly count: number
  readonly totalUnread: number
  readonly unmutedUnread: number
  readonly allMuted: boolean
  readonly effectiveMuted: boolean
  readonly showsMutedRedDot: boolean
  readonly displayUnread: number
  readonly latestAtMillis: number
  readonly previewText: string
}

export function isPendingEmailSource(source: ArkmeSourceItem): boolean {
  if (source.kind !== 'private_chat') return false
  if (source.externalMailFolded === true) return true
  if (typeof source.directPairKey === 'string' && source.directPairKey.startsWith('pending_email:')) {
    return true
  }
  if (typeof source.sourceKey === 'string' && source.sourceKey.startsWith('maile_')) {
    return true
  }
  return false
}

export function isExternalMailSourceMuted(source: ArkmeSourceItem): boolean {
  return source.isMuted === true || source.notificationAllowed === false
}

/**
 * Unpinned external unbound email threads (`pending_email:*` / `maile_*` / `externalMailFolded`)
 * fold into the single collapsible "外部来信" drawer entry. Explicitly pinned rows remain in
 * the pinned section once and are never duplicated inside the folded drawer.
 */
export function shouldFoldSourceIntoExternalMailFolder(source: ArkmeSourceItem, pinned: boolean): boolean {
  if (pinned) return false
  return isPendingEmailSource(source)
}

export function filterExternalMailSourcesForChatFilter(
  sources: readonly ArkmeSourceItem[],
  filter: ArkmeDirectoryChatFilter,
): ArkmeSourceItem[] {
  if (filter === 'team') return []
  if (filter === 'unread') {
    return sources.filter(row => arkmeBadgeUnreadCount(row) > 0)
  }
  return [...sources]
}

export function summarizeExternalMailSources(sources: readonly ArkmeSourceItem[]): ExternalMailFolderSummary | null {
  if (sources.length === 0) return null
  const ordered = [...sources].sort((a, b) => (b.activeAtMillis ?? 0) - (a.activeAtMillis ?? 0))
  let totalUnread = 0
  let unmutedUnread = 0
  let allMuted = true
  let latestAtMillis = 0
  let firstPreview = ''
  for (const row of ordered) {
    const badgeUnread = Math.max(0, arkmeBadgeUnreadCount(row))
    const rawUnread = Math.max(0, row.unreadCount ?? 0, badgeUnread)
    const rowMuted = isExternalMailSourceMuted(row)
    if (!rowMuted) {
      allMuted = false
    }
    totalUnread += rawUnread
    unmutedUnread += badgeUnread
    const activeAt = row.activeAtMillis ?? 0
    if (activeAt > latestAtMillis) {
      latestAtMillis = activeAt
    }
    if (!firstPreview && typeof row.latestPreview === 'string' && row.latestPreview.trim() !== '') {
      firstPreview = row.latestPreview.trim()
    }
  }
  const showsMutedRedDot = unmutedUnread === 0 && totalUnread > 0
  const effectiveMuted = allMuted || showsMutedRedDot
  const displayUnread = unmutedUnread > 0 ? unmutedUnread : totalUnread
  return {
    rows: ordered,
    count: ordered.length,
    totalUnread,
    unmutedUnread,
    allMuted,
    effectiveMuted,
    showsMutedRedDot,
    displayUnread,
    latestAtMillis,
    previewText: firstPreview || `共 ${ordered.length} 个外部邮箱会话`,
  }
}

export function shouldShowExternalMailFolderForFilter(
  filter: ArkmeDirectoryChatFilter,
  summary: ExternalMailFolderSummary | null,
): boolean {
  if (!summary || summary.count === 0) return false
  if (filter === 'team') return false
  if (filter === 'unread') return summary.unmutedUnread > 0
  return true
}

/**
 * Computes a deterministic target token when a newly selected source or unread-jump revision
 * lands on a folded external email row. Callers compare this token against a ref of the last
 * auto-expanded token so manual user collapse is never overridden by re-running the effect.
 */
export function resolveExternalMailAutoExpandToken(input: {
  readonly foldedKeys: ReadonlySet<string>
  readonly selectedSourceIdentity?: string | undefined
  readonly unreadJumpKey?: string | undefined
  readonly unreadJumpRevision?: number | undefined
}): string {
  if (input.unreadJumpKey !== undefined && input.foldedKeys.has(input.unreadJumpKey)) {
    return `jump:${input.unreadJumpRevision ?? 0}:${input.unreadJumpKey}`
  }
  if (input.selectedSourceIdentity !== undefined && input.foldedKeys.has(input.selectedSourceIdentity)) {
    return `select:${input.selectedSourceIdentity}`
  }
  return ''
}
