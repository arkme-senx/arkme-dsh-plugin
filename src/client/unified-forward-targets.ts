// PARITY_SPEC: docs/feature-parity/unified-forward-target-directory.md (跨端对齐必读：统一转发目标目录、个人 Bot 规则与防漂移红线)
import type { ArkmeBotSummary, ArkmeSourceItem } from '../types.js'
import type { TeamChannel, TeamConversation } from '../team-app-contract.js'
import type { TeamWorkspaceFolder } from '../team-group-contract.js'
import { compactVisiblePreviewText, formatTeamConversationPreview } from '../message-preview.js'
import { arkmeSourceAllowsUserWrite } from '../topic-policy.js'
import { arkmeSourceIdentityKey } from './source-identity.js'
import { mergeTeamDirectoryRows, type TeamConversationGroup } from './team-conversation-directory.js'
import { teamEntryHidden, teamEntryPinned, type TeamDirectoryPreferences } from './team-directory-preferences.js'

export interface ForwardTargetCapabilities {
  allowSelfAndTopics?: boolean
  allowTeamConversations?: boolean
  allowBots?: boolean
  allowGroupChats?: boolean
}

export type ForwardTarget =
  | { kind: 'source'; source: ArkmeSourceItem; workspace?: TeamChannel; bot?: ArkmeBotSummary }
  | { kind: 'bot'; bot: ArkmeBotSummary; source?: ArkmeSourceItem }
  | { kind: 'team'; conversation: TeamConversation }
export type ResolvedForwardTarget = Extract<ForwardTarget, { kind: 'source' | 'team' }>
export type ForwardTargetRow = { kind: 'target'; target: ForwardTarget; pinned: boolean; activeAtMillis: number }
  | { kind: 'folder'; group: TeamConversationGroup; pinned: boolean; activeAtMillis: number }

export function arkmeBotAllowsForward(
  bot: Pick<ArkmeBotSummary, 'conversationProjection' | 'chatSourceKey' | 'conversationAccessDenied'>,
): boolean {
  return bot.conversationProjection === 'chat'
    && typeof bot.chatSourceKey === 'string'
    && bot.chatSourceKey.trim() !== ''
    && bot.conversationAccessDenied !== true
}

export function botForwardActivityAtMillis(bot: Pick<ArkmeBotSummary, 'createdAtMillis' | 'latestMessageAtMillis' | 'conversationListActivityAtMillis'>): number {
  return Math.max(
    bot.createdAtMillis ?? 0,
    bot.latestMessageAtMillis ?? 0,
    bot.conversationListActivityAtMillis ?? 0,
  )
}

export function forwardTargetKey(target: ForwardTarget): string {
  if (target.kind === 'team') return `team:${target.conversation.key}`
  if (target.kind === 'bot') {
    const chatKey = target.bot.chatSourceKey?.trim()
    return chatKey ? `private_chat:${chatKey}` : `bot:${target.bot.directoryKey?.trim() || target.bot.botRef}`
  }
  return target.source.kind === 'send_to_self' || target.source.kind === 'default_category' ? 'self'
    : `${target.source.kind}:${arkmeSourceIdentityKey(target.source)}`
}
export function forwardTargetName(target: ForwardTarget): string {
  if (target.kind === 'bot') return (target.bot.name ?? '').trim() || 'Bot'
  if (target.kind === 'source' && target.bot !== undefined) return (target.bot.name ?? '').trim() || (target.source.displayName ?? '') || 'Bot'
  if (target.kind === 'source') {
    const displayName = target.source.displayName ?? ''
    return target.workspace ? `${target.workspace.name} · ${displayName}` : displayName
  }
  return target.conversation.side === 'team'
    ? `${target.conversation.channel.name} · ${target.conversation.visitor?.nickname || '外部用户'}`
    : target.conversation.channel.name
}
export function forwardTargetSubtitle(target: ForwardTarget): string {
  if (target.kind === 'bot') {
    const preview = target.source?.privacyLocked === true ? '' : compactVisiblePreviewText(target.bot.latestMessagePreview ?? '')
    return preview || (target.bot.status === 'offline' ? 'Bot · 离线' : 'Bot')
  }
  return target.kind === 'team'
    ? formatTeamConversationPreview(target.conversation).text || (target.conversation.side === 'team' ? '团队接待' : '我联系的团队')
    : compactVisiblePreviewText(target.source.latestPreview ?? '') || (target.source.kind === 'group_chat' ? '群聊' : target.source.kind === 'private_chat' ? '私聊' : target.source.kind === 'topic' ? '主题' : '默认分类')
}
export function forwardTeamChildren(group: TeamConversationGroup, preferences: TeamDirectoryPreferences): ForwardTargetRow[] {
  return group.conversations.filter(conversation => !teamEntryHidden(preferences, { kind: 'conversation', conversation }))
    .map(conversation => ({ kind: 'target' as const, target: { kind: 'team' as const, conversation },
      pinned: teamEntryPinned(preferences, { kind: 'conversation', conversation }), activeAtMillis: conversation.updatedAt }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.activeAtMillis - a.activeAtMillis)
}

/** Use the same merge as the second column; target authority remains with its owner. */
export function projectUnifiedForwardTargets(
  ordinary: readonly { source: ArkmeSourceItem; pinned: boolean; activeAtMillis: number }[],
  teams: readonly TeamConversation[],
  preferences: TeamDirectoryPreferences,
  complete: boolean,
  workspaceFolders: readonly TeamWorkspaceFolder[] = [],
  bots: readonly { bot: ArkmeBotSummary; source?: ArkmeSourceItem; pinned: boolean; activeAtMillis: number }[] = [],
  capabilities: ForwardTargetCapabilities = {},
): ForwardTargetRow[] {
  const allowGroupChats = capabilities.allowGroupChats !== false
  const allowBots = capabilities.allowBots !== false
  const allowTeamConversations = capabilities.allowTeamConversations !== false
  const botByChatKey = new Map<string, { kind: 'bot'; bot: ArkmeBotSummary; source?: ArkmeSourceItem; pinned: boolean; activeAtMillis: number }>()
  if (allowBots) {
    for (const row of bots) {
      if (!arkmeBotAllowsForward(row.bot)) continue
      const chatKey = row.bot.chatSourceKey!.trim()
      if (!botByChatKey.has(chatKey)) {
        botByChatKey.set(chatKey, { ...row, kind: 'bot' })
      }
    }
  }
  const sourceRows = ordinary
    .filter(row => arkmeSourceAllowsUserWrite(row.source)
      && (allowGroupChats || row.source.kind !== 'group_chat')
      && !(row.source.kind === 'private_chat' && row.source.sourceKey !== undefined && botByChatKey.has(row.source.sourceKey.trim())))
    .map(row => ({ ...row, kind: 'source' as const }))
  const combined: Array<
    | { kind: 'source'; source: ArkmeSourceItem; pinned: boolean; activeAtMillis: number }
    | { kind: 'bot'; bot: ArkmeBotSummary; source?: ArkmeSourceItem; pinned: boolean; activeAtMillis: number }
  > = [...sourceRows, ...botByChatKey.values()]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.activeAtMillis - a.activeAtMillis)
  const merged = allowTeamConversations
    ? mergeTeamDirectoryRows(combined, [...teams], complete, preferences, workspaceFolders)
    : combined
  return merged.map(row => row.kind === 'team-folder'
    ? { kind: 'folder', group: row.group, pinned: row.pinned, activeAtMillis: row.activeAtMillis }
    : {
        kind: 'target',
        target: row.kind === 'team'
          ? { kind: 'team', conversation: row.conversation }
          : row.kind === 'bot'
            ? { kind: 'bot', bot: row.bot, ...(row.source === undefined ? {} : { source: row.source }) }
            : { kind: 'source', source: row.source },
        pinned: row.pinned,
        activeAtMillis: row.activeAtMillis,
      })
}

export function searchForwardRows(
  rows: readonly ForwardTargetRow[],
  keyword: string,
  preferences: TeamDirectoryPreferences,
  children: (group: TeamConversationGroup) => ForwardTargetRow[] = group => forwardTeamChildren(group, preferences),
  searchableHiddenRows: readonly ForwardTargetRow[] = [],
): ForwardTargetRow[] {
  const query = keyword.trim().toLocaleLowerCase()
  if (!query) return [...rows]
  const matches = (target: ForwardTarget) => {
    const botKeywords = target.kind === 'bot' ? ' bot 机器人' : ''
    return `${forwardTargetName(target)} ${forwardTargetSubtitle(target)}${botKeywords}`.toLocaleLowerCase().includes(query)
  }
  const matched = rows.flatMap(row => {
    if (row.kind === 'target') return matches(row.target) ? [row] : []
    const found = children(row.group).filter(child => child.kind === 'target' && matches(child.target))
    return found.length ? found : row.group.channel.name.toLocaleLowerCase().includes(query) ? [row] : []
  })
  if (searchableHiddenRows.length === 0) return matched
  const seen = new Set(matched.flatMap(row => row.kind === 'target' ? [forwardTargetKey(row.target)] : []))
  for (const row of searchableHiddenRows) {
    if (row.kind !== 'target') continue
    const key = forwardTargetKey(row.target)
    if (seen.has(key) || !matches(row.target)) continue
    seen.add(key)
    matched.push(row)
  }
  return matched
}
