import type { TeamWorkspaceEntry, TeamWorkspaceFolder } from '../team-group-contract.js'
import type { ArkmeSourceItem, ArkmeSourceReadResult } from '../types.js'

export type TeamWorkspaceChangeKind = 'membership' | 'timeline' | 'read' | 'source'

export interface TeamGroupReadUpdate {
  readSequence: number
  unreadCount: number
  latestSequence?: number | undefined
  mention?: ArkmeSourceReadResult['mention'] | undefined
  optimistic?: boolean | undefined
}

const TEAM_WORKSPACE_ACCESS_REVOKED_PATTERN = /team-(not_accessible|account-changed)|login-|team_group_(forbidden|membership_stale)/

export function isTeamWorkspaceUnsupportedCode(code: unknown): boolean {
  return code === 'team-workspace-unsupported'
}

export function isTeamWorkspaceAccessRevokedCode(code: unknown): boolean {
  return typeof code === 'string' && TEAM_WORKSPACE_ACCESS_REVOKED_PATTERN.test(code)
}

export function teamGroupCanonicalKey(source: Pick<ArkmeSourceItem, 'canonicalChatSourceKey' | 'sourceKey' | 'sourceRef'>): string {
  const canonical = source.canonicalChatSourceKey?.trim()
  if (canonical) return canonical
  const key = source.sourceKey?.trim()
  if (key) return key
  return source.sourceRef
}

/**
 * Strip plaintext previews on a transient folder authority failure while preserving
 * folder structure and owned-team folding keys so sidebar lists neither leak unverified
 * message bodies nor explode collapsed team groups back into the main list.
 */
export function redactWorkspaceFoldersOnTransientFailure(
  folders: readonly TeamWorkspaceFolder[],
): TeamWorkspaceFolder[] {
  if (folders.length === 0) return []
  let changed = false
  const next = folders.map(folder => {
    if (folder.preview === undefined) return folder
    changed = true
    const { preview: _preview, ...rest } = folder
    return rest
  })
  return changed ? next : [...folders]
}

export function workspaceFoldersContainGroup(
  folders: readonly TeamWorkspaceFolder[],
  canonicalSourceKey: string | undefined,
): boolean {
  const key = canonicalSourceKey?.trim()
  if (!key) return false
  return folders.some(folder => folder.groups.some(group => group.sourceKey === key))
}

function normalizedUnread(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
}

function normalizedSeq(value: number | undefined): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function applyTeamGroupReadToFolders(
  folders: readonly TeamWorkspaceFolder[],
  canonicalSourceKey: string | undefined,
  update: TeamGroupReadUpdate,
): TeamWorkspaceFolder[] {
  const key = canonicalSourceKey?.trim()
  if (!key || folders.length === 0) return folders as TeamWorkspaceFolder[]
  const readSeq = normalizedSeq(update.readSequence)
  const latestSeq = update.latestSequence === undefined ? undefined : normalizedSeq(update.latestSequence)
  const incomingUnread = normalizedUnread(update.unreadCount)
  let anyFolderChanged = false

  const nextFolders = folders.map(folder => {
    let folderChanged = false
    const nextGroups = folder.groups.map(group => {
      if (group.sourceKey !== key) return group
      if (update.optimistic === true) {
        if (readSeq < group.lastSeq) return group
        if (group.unread === 0 && (group.effectiveUnread === undefined || group.effectiveUnread === 0)) return group
        folderChanged = true
        return {
          ...group,
          unread: 0,
          ...(group.effectiveUnread !== undefined ? { effectiveUnread: 0 } : {}),
        }
      }
      if (latestSeq !== undefined && group.lastSeq > latestSeq) return group
      const nextLastSeq = Math.max(group.lastSeq, latestSeq ?? 0, readSeq)
      const hasMention = incomingUnread > 0 && update.mention?.hasUnreadMention === true
      const nextEffective = incomingUnread === 0
        ? 0
        : group.privacyLocked === true
          ? 0
          : group.muted === true && !hasMention
            ? 0
            : incomingUnread
      if (
        group.unread === incomingUnread
        && group.lastSeq === nextLastSeq
        && (group.effectiveUnread === undefined ? nextEffective === incomingUnread : group.effectiveUnread === nextEffective)
      ) {
        return group
      }
      folderChanged = true
      return {
        ...group,
        unread: incomingUnread,
        lastSeq: nextLastSeq,
        ...(group.effectiveUnread !== undefined || nextEffective !== incomingUnread ? { effectiveUnread: nextEffective } : {}),
      }
    })
    if (!folderChanged) return folder
    anyFolderChanged = true
    const unread = nextGroups.reduce((sum, group) => sum + Math.max(0, group.unread), 0)
    const effectiveUnread = nextGroups.reduce(
      (sum, group) => sum + Math.max(0, group.effectiveUnread ?? (group.privacyLocked || group.muted ? 0 : group.unread)),
      0,
    )
    const hasMutedUnread = nextGroups.some(group => group.muted === true && group.unread > 0) || unread > effectiveUnread
    return {
      ...folder,
      unread,
      ...(folder.effectiveUnread !== undefined || effectiveUnread !== unread ? { effectiveUnread } : {}),
      ...(folder.hasMutedUnread !== undefined || hasMutedUnread ? { hasMutedUnread } : {}),
      groups: nextGroups,
    }
  })

  return anyFolderChanged ? nextFolders : (folders as TeamWorkspaceFolder[])
}

export function applyTeamGroupReadToWorkspaceEntry(
  entry: TeamWorkspaceEntry,
  canonicalSourceKey: string | undefined,
  update: TeamGroupReadUpdate,
): TeamWorkspaceEntry {
  if (entry.kind !== 'group') return entry
  const key = canonicalSourceKey?.trim()
  if (!key || teamGroupCanonicalKey(entry.source) !== key) return entry
  const source = entry.source
  const readSeq = normalizedSeq(update.readSequence)
  const currentRead = normalizedSeq(source.readSequence)
  const currentLatest = normalizedSeq(source.latestSequence)
  const incomingLatest = update.latestSequence === undefined ? undefined : normalizedSeq(update.latestSequence)

  if (update.optimistic === true) {
    if (readSeq < currentLatest) return entry
    if (source.unreadCount === 0 && (source.badgeUnreadCount ?? 0) === 0 && source.hasUnreadMention !== true) return entry
    const nextSource: ArkmeSourceItem = {
      ...source,
      unreadCount: 0,
      badgeUnreadCount: 0,
      hasUnreadMention: false,
    }
    delete nextSource.unreadMentionKind
    return { ...entry, source: nextSource }
  }

  const nextRead = Math.max(currentRead, readSeq)
  if (incomingLatest !== undefined && currentLatest > incomingLatest) {
    if (nextRead === currentRead) return entry
    return { ...entry, source: { ...source, readSequence: nextRead } }
  }

  const nextUnread = normalizedUnread(update.unreadCount)
  const nextLatest = Math.max(currentLatest, incomingLatest ?? 0, nextRead)
  const nextBadgeUnread = source.isMuted === true ? 0 : nextUnread
  const rawMention = update.mention?.hasUnreadMention ?? source.hasUnreadMention
  const nextHasUnreadMention = nextUnread <= 0 ? false : rawMention
  const nextUnreadMentionKind = nextHasUnreadMention
    ? (update.mention ? update.mention.unreadMentionKind : source.unreadMentionKind)
    : undefined

  if (
    source.readSequence === nextRead
    && source.latestSequence === nextLatest
    && source.unreadCount === nextUnread
    && source.badgeUnreadCount === nextBadgeUnread
    && source.hasUnreadMention === nextHasUnreadMention
    && source.unreadMentionKind === nextUnreadMentionKind
  ) {
    return entry
  }

  const nextSource: ArkmeSourceItem = {
    ...source,
    readSequence: nextRead,
    latestSequence: nextLatest,
    unreadCount: nextUnread,
    badgeUnreadCount: nextBadgeUnread,
    ...(nextHasUnreadMention === undefined ? {} : { hasUnreadMention: nextHasUnreadMention }),
  }
  if (nextUnreadMentionKind === undefined) delete nextSource.unreadMentionKind
  else nextSource.unreadMentionKind = nextUnreadMentionKind
  return { ...entry, source: nextSource }
}

export interface AdvanceConversationReadDecisionInput {
  readSequence: number
  accessKind?: ArkmeSourceItem['accessKind'] | undefined
  confirmedReadSequence?: number | undefined
  lastSubmittedSequence?: number | undefined
  unreadCount: number
  hasUnreadMention?: boolean | undefined
  hasOptimisticRead: boolean
  knownLatestSequence?: number | undefined
}

/**
 * Decide whether visible-message read tracking should submit `source.mark-read`.
 * For `team_delegation` sources (whose `unreadCount` is a frozen open-time snapshot
 * outside `arkmeChatDirectory`), allow advancing whenever the visible sequence moves
 * past the confirmed cursor or open-time frontier so staying in a team group while
 * new messages arrive never deadlocks read acknowledgements.
 */
export function shouldAdvanceConversationRead(input: AdvanceConversationReadDecisionInput): boolean {
  if (!Number.isSafeInteger(input.readSequence) || input.readSequence <= 0) return false
  const confirmed = normalizedSeq(input.confirmedReadSequence)
  if (input.readSequence <= confirmed) return false
  if (input.lastSubmittedSequence !== undefined && input.lastSubmittedSequence >= input.readSequence) return false
  if (input.unreadCount > 0 || input.hasUnreadMention === true || input.hasOptimisticRead) return true
  if (input.accessKind === 'team_delegation') {
    if (confirmed > 0) return true
    if (input.knownLatestSequence !== undefined && input.readSequence > normalizedSeq(input.knownLatestSequence)) return true
  }
  return false
}

export function shouldWorkspaceReloadForGroupEvent(input: {
  canonicalGroupKey?: string | undefined
  changeKind?: TeamWorkspaceChangeKind | undefined
  hasPage: boolean
  currentTeamGroupCanonicalKeys: ReadonlySet<string>
}): { reloadWorkspace: boolean; reloadInvites: boolean } {
  if (!input.canonicalGroupKey || input.changeKind === 'membership' || !input.hasPage) {
    return { reloadWorkspace: true, reloadInvites: input.changeKind !== 'read' }
  }
  if (input.currentTeamGroupCanonicalKeys.has(input.canonicalGroupKey)) {
    return { reloadWorkspace: true, reloadInvites: false }
  }
  return { reloadWorkspace: false, reloadInvites: false }
}

export function shouldWorkspaceReloadForMessageEvent(input: {
  receiptOnly?: boolean | undefined
  conversationKeys?: readonly string[] | undefined
  currentTeamConversationKeys: ReadonlySet<string>
  knownOtherConversationKeys: ReadonlySet<string>
}): { reloadWorkspace: boolean; reloadInvites: boolean } {
  const reloadInvites = input.receiptOnly !== true
  if (!input.conversationKeys || input.conversationKeys.length === 0) {
    return { reloadWorkspace: true, reloadInvites }
  }
  if (input.conversationKeys.some(key => input.currentTeamConversationKeys.has(key))) {
    return { reloadWorkspace: true, reloadInvites }
  }
  if (input.conversationKeys.every(key => input.knownOtherConversationKeys.has(key))) {
    return { reloadWorkspace: false, reloadInvites: false }
  }
  return { reloadWorkspace: true, reloadInvites }
}
