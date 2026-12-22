import type { TeamChannel, TeamConversation } from '../team-app-contract.js'
import type { TeamWorkspaceEntry } from '../team-group-contract.js'
import { teamEntryPinned, type TeamDirectoryPreferences, type TeamEntryTarget } from './team-directory-preferences.js'

/** Both the second column and forwarding use these identity and ordering rules. */
export function teamWorkspaceTarget(row: TeamWorkspaceEntry, channel?: TeamChannel): TeamEntryTarget {
  return row.kind === 'customer' ? { kind: 'conversation', conversation: row.conversation }
    : { kind: 'group', source: row.source, entryKey: row.entryKey, entryRef: row.entryRef, channel, ...(row.isOwner ? { isOwner: true } : {}) }
}

function customerFreshness(c: TeamConversation): number {
  return Math.max(c.updatedAt || 0, c.worldAlertAt || 0)
}

function mergeCustomerRows(
  base: Extract<TeamWorkspaceEntry, { kind: 'customer' }>,
  incoming: Extract<TeamWorkspaceEntry, { kind: 'customer' }>,
): Extract<TeamWorkspaceEntry, { kind: 'customer' }> {
  const baseAt = Math.max(base.activityAt || 0, customerFreshness(base.conversation))
  const incomingAt = Math.max(incoming.activityAt || 0, customerFreshness(incoming.conversation))
  const incomingWins = incomingAt > baseAt
    || (incomingAt === baseAt && (
      incoming.conversation.lastSeq > base.conversation.lastSeq
      || (incoming.conversation.worldAlertAt ?? 0) > (base.conversation.worldAlertAt ?? 0)
      || (Boolean(incoming.conversation.worldAlertPreview) && !base.conversation.worldAlertPreview)
    ))
  const winner = incomingWins ? incoming : base
  const fallback = incomingWins ? base : incoming
  const mergedConversation: TeamConversation = {
    ...winner.conversation,
    ...(winner.conversation.hasGroupSources || fallback.conversation.hasGroupSources ? { hasGroupSources: true } : {}),
  }
  const sourceCard = winner.sourceCard ?? fallback.sourceCard
  return {
    ...winner,
    activityAt: Math.max(baseAt, incomingAt),
    conversation: mergedConversation,
    ...(sourceCard ? { sourceCard } : {}),
  }
}

export function mergeTeamWorkspaceRows(input: {
  channel?: TeamChannel | undefined
  rows: readonly TeamWorkspaceEntry[]
  conversations: readonly TeamConversation[]
  opened: readonly TeamConversation[]
  pinRows?: readonly TeamWorkspaceEntry[] | undefined
  hasPage: boolean
  preferences: TeamDirectoryPreferences
  canPresent(target: TeamEntryTarget): boolean
}): TeamWorkspaceEntry[] {
  const customers = (items: readonly TeamConversation[], pinned = false): TeamWorkspaceEntry[] => items
    .filter(c => c.side === 'team' && c.channel.jotmoId === input.channel?.jotmoId
      && (!pinned || teamEntryPinned(input.preferences, { kind: 'conversation', conversation: c })))
    .map(conversation => ({ kind: 'customer', key: conversation.key, activityAt: Math.max(conversation.updatedAt, conversation.worldAlertAt ?? 0), conversation }))
  const entries = [
    ...customers(input.opened),
    ...customers(input.conversations, true),
    ...(input.pinRows ?? []),
    ...(input.hasPage ? [...input.rows, ...customers(input.conversations)] : customers(input.conversations)),
  ]
  const merged = new Map<string, TeamWorkspaceEntry>()
  for (const row of entries) {
    const id = row.kind === 'customer' ? `customer:${row.conversation.key}` : `group:${row.source.sourceKey}`
    const existing = merged.get(id)
    if (existing && existing.kind === 'customer' && row.kind === 'customer') {
      merged.set(id, mergeCustomerRows(existing, row))
    } else {
      merged.set(id, row)
    }
  }
  return [...merged.values()]
    .filter(row => input.canPresent(teamWorkspaceTarget(row, input.channel)))
    .sort((a, b) => Number(teamEntryPinned(input.preferences, teamWorkspaceTarget(b, input.channel)))
      - Number(teamEntryPinned(input.preferences, teamWorkspaceTarget(a, input.channel)))
      || b.activityAt - a.activityAt || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
}
