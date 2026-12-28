import type { TeamWorkspaceEntry, TeamWorkspaceFolder } from '../team-group-contract.js'
import { withoutTeamConversationMaterial } from '../team-message-projection.js'
import type { ArkmeSourceItem, ArkmeSourceReadResult } from '../types.js'

export type TeamWorkspaceChangeKind = 'membership' | 'timeline' | 'read' | 'source'

export interface TeamGroupReadUpdate {
  readSequence: number
  unreadCount: number
  latestSequence?: number | undefined
  mention?: ArkmeSourceReadResult['mention'] | undefined
  optimistic?: boolean | undefined
  /** Exact audience scope (`team:<jotmoId>`, `source:<scopeKey>`, or `personal`) that produced `unreadCount` / `mention`. */
  scopeKey?: string | undefined
}

const TEAM_WORKSPACE_ACCESS_REVOKED_PATTERN = /team-(not_accessible|account-changed)|login-|team_group_(forbidden|membership_stale)/
const MAX_READ_STORE_ACCOUNTS = 8
const MAX_READ_STORE_GROUPS_PER_ACCOUNT = 512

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
 * Canonical audience-scope identifier for a team group view.
 * `team:<jotmoId>` aligns folders, workspace entries, and opened sidebar conversations on the same scope.
 */
export function teamGroupScopeKey(teamJotmoId?: string, delegatedSourceKey?: string): string | undefined {
  const jotmo = teamJotmoId?.trim()
  if (jotmo) return `team:${jotmo}`
  const scoped = delegatedSourceKey?.trim()
  if (scoped) return `source:${scoped}`
  return undefined
}

export function teamGroupScopeKeyForSource(
  source: Pick<ArkmeSourceItem, 'accessKind' | 'teamWorkspace' | 'sourceKey'>,
  fallbackTeamJotmoId?: string,
): string | undefined {
  if (source.accessKind !== 'team_delegation') {
    return fallbackTeamJotmoId?.trim() ? `team:${fallbackTeamJotmoId.trim()}` : 'personal'
  }
  return teamGroupScopeKey(source.teamWorkspace?.jotmoId ?? fallbackTeamJotmoId, source.sourceKey)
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

/**
 * Strip unverified plaintext previews from workspace entries (e.g. sparse pinned rows)
 * when `resolve-entries` returns incomplete or fails transiently, keeping structural row
 * identity intact to avoid list jitter without exposing recalled/privacy-changed bodies.
 */
export function redactWorkspaceEntriesOnTransientFailure(
  entries: readonly TeamWorkspaceEntry[],
): TeamWorkspaceEntry[] {
  if (entries.length === 0) return []
  let changed = false
  const next = entries.map(entry => {
    if (entry.kind === 'group') {
      const hasPreview = Boolean(entry.source.latestPreview)
      const hasState = entry.source.latestPreviewState !== undefined
      if (!hasPreview && !hasState) return entry
      changed = true
      const nextSource: ArkmeSourceItem = { ...entry.source }
      delete nextSource.latestPreview
      delete nextSource.latestPreviewState
      return { ...entry, source: nextSource }
    }
    const strippedConversation = withoutTeamConversationMaterial(entry.conversation)
    const strippedCard = entry.sourceCard && entry.sourceCard.source.latestPreview
      ? {
          ...entry.sourceCard,
          source: (() => {
            const copy: ArkmeSourceItem = { ...entry.sourceCard.source }
            delete copy.latestPreview
            delete copy.latestPreviewState
            return copy
          })(),
        }
      : entry.sourceCard
    if (strippedConversation === entry.conversation && strippedCard === entry.sourceCard) return entry
    changed = true
    return {
      ...entry,
      conversation: strippedConversation,
      ...(strippedCard ? { sourceCard: strippedCard } : {}),
    }
  })
  return changed ? next : [...entries]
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

function sameMention(
  a: ArkmeSourceReadResult['mention'] | undefined,
  b: ArkmeSourceReadResult['mention'] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.hasUnreadMention === b.hasUnreadMention && a.unreadMentionKind === b.unreadMentionKind
}

// ---------------------------------------------------------------------------
// Single Source of Truth (SSOT): Account-scoped Team Group Read Overlay Store
//
// Invariants:
// 1. Confirmed state (`confirmed`) is strictly monotonic per (account, canonicalKey)
//    for the shared read cursor `readSequence`, and per-audience-scope (`byScope`) for
//    `unreadCount` and `mention`. Cross-scope updates NEVER copy partial unread counts
//    or mentions across different team/personal audiences; only full-frontier coverage
//    (`readSequence >= targetLatestSequence`) zeroes another scope.
// 2. Optimistic reads (`optimistic`) are isolated per canonical group with unique tokens.
//    Rollback removes ONLY that group's token — never reverting another group or resurrecting
//    an authority-revoked row.
// 3. Persistence (L2 localStorage) ALWAYS projects with `{ includeOptimistic: false }` so
//    unconfirmed optimistic zeroes are never written to disk.
// 4. Happens-before revisions (`updatedRevision`) fence pre-ACK in-flight folder/workspace
//    responses from overwriting newer confirmed state while allowing post-ACK authoritative
//    server responses to settle cleanly.
// ---------------------------------------------------------------------------

interface ScopeConfirmedRead {
  readSequence: number
  latestSequence: number
  unreadCount: number
  /** Server-authoritative effective unread count (preserves muted-group mention alerts from folders/query). */
  effectiveUnread?: number | undefined
  mention?: ArkmeSourceReadResult['mention'] | undefined
  /** Revision of the read store when this scope snapshot was recorded. */
  updatedRevision: number
  /** True when the last change for this scope came from a confirmed cross-scope cursor advance without a scope-exact unread count. */
  needsRevalidate: boolean
}

interface ConfirmedGroupRead {
  /** Shared monotonic read cursor for (user, chat_session_uid) across all scopes. */
  readSequence: number
  /** Monotonic highest observed message sequence for this group. */
  latestSequence: number
  /** Revision when the shared cursor last advanced. */
  cursorUpdatedRevision: number
  /** Revision when any confirmed state for this group last changed. */
  updatedRevision: number
  /** Exact per-audience confirmed unread/mention facts. */
  byScope: Map<string, ScopeConfirmedRead>
}

interface OptimisticGroupRead {
  token: number
  readSequence: number
  scopeKey?: string | undefined
  partialUnreadCount?: number | undefined
  /** Authoritative message frontier at the time `partialUnreadCount` was computed (guards against masking newer arrivals). */
  baseLatestSequence?: number | undefined
}

interface AccountTeamGroupReadState {
  revision: number
  confirmed: Map<string, ConfirmedGroupRead>
  optimistic: Map<string, OptimisticGroupRead>
}

const accountReadStates = new Map<string, AccountTeamGroupReadState>()
const readStoreListeners = new Set<() => void>()
let readStoreVersion = 0
let nextOptimisticToken = 1

function getOrCreateAccountReadState(accountKey: string): AccountTeamGroupReadState {
  let state = accountReadStates.get(accountKey)
  if (!state) {
    state = { revision: 0, confirmed: new Map(), optimistic: new Map() }
    accountReadStates.set(accountKey, state)
    if (accountReadStates.size > MAX_READ_STORE_ACCOUNTS) {
      const oldest = accountReadStates.keys().next().value
      if (oldest !== undefined && oldest !== accountKey) accountReadStates.delete(oldest)
    }
  } else {
    accountReadStates.delete(accountKey)
    accountReadStates.set(accountKey, state)
  }
  return state
}

function touchGroupMap<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_READ_STORE_GROUPS_PER_ACCOUNT) {
    const oldest = map.keys().next().value
    if (oldest !== undefined && oldest !== key) map.delete(oldest)
  }
}

function notifyReadStore(): void {
  readStoreVersion += 1
  for (const listener of [...readStoreListeners]) listener()
}

export function subscribeTeamGroupReadState(listener: () => void): () => void {
  readStoreListeners.add(listener)
  return () => { readStoreListeners.delete(listener) }
}

export function getTeamGroupReadVersion(): number {
  return readStoreVersion
}

export function getTeamGroupReadRevision(accountKey: string, canonicalKey?: string): number {
  const state = accountReadStates.get(accountKey)
  if (!state) return 0
  const key = canonicalKey?.trim()
  if (!key) return state.revision
  return state.confirmed.get(key)?.updatedRevision ?? 0
}

export function getTeamGroupConfirmedCursor(accountKey: string, canonicalKey: string | undefined): number {
  const key = canonicalKey?.trim()
  if (!accountKey || !key) return 0
  return accountReadStates.get(accountKey)?.confirmed.get(key)?.readSequence ?? 0
}

export function clearTeamGroupReadState(accountKey?: string): void {
  if (accountKey === undefined) {
    if (accountReadStates.size === 0) return
    accountReadStates.clear()
    notifyReadStore()
    return
  }
  if (!accountReadStates.delete(accountKey)) return
  notifyReadStore()
}

export function recordTeamGroupReadOptimistic(
  accountKey: string,
  canonicalSourceKey: string | undefined,
  input: {
    readSequence: number
    scopeKey?: string | undefined
    partialUnreadCount?: number | undefined
    baseLatestSequence?: number | undefined
  },
): () => void {
  const key = canonicalSourceKey?.trim()
  const readSequence = normalizedSeq(input.readSequence)
  if (!accountKey || !key || readSequence <= 0) return () => {}
  const state = getOrCreateAccountReadState(accountKey)
  const existing = state.optimistic.get(key)
  const partialUnreadCount = input.partialUnreadCount !== undefined ? normalizedUnread(input.partialUnreadCount) : undefined
  const baseLatestSequence = input.baseLatestSequence !== undefined ? normalizedSeq(input.baseLatestSequence) : undefined
  if (
    existing !== undefined
    && existing.readSequence >= readSequence
    && (existing.partialUnreadCount ?? 0) <= (partialUnreadCount ?? 0)
    && (existing.baseLatestSequence ?? 0) >= (baseLatestSequence ?? 0)
  ) {
    return () => {}
  }
  const token = nextOptimisticToken++
  const scopeKey = input.scopeKey?.trim() || undefined
  touchGroupMap(state.optimistic, key, {
    token,
    readSequence,
    ...(scopeKey ? { scopeKey } : {}),
    ...(partialUnreadCount !== undefined ? { partialUnreadCount } : {}),
    ...(baseLatestSequence !== undefined && baseLatestSequence > 0 ? { baseLatestSequence } : {}),
  })
  notifyReadStore()
  return () => {
    const currentState = accountReadStates.get(accountKey)
    if (!currentState) return
    const current = currentState.optimistic.get(key)
    if (current?.token !== token) return
    currentState.optimistic.delete(key)
    notifyReadStore()
  }
}

export function recordTeamGroupReadConfirmed(
  accountKey: string,
  canonicalSourceKey: string | undefined,
  input: {
    readSequence: number
    latestSequence?: number | undefined
    unreadCount?: number | undefined
    mention?: ArkmeSourceReadResult['mention'] | undefined
    scopeKey?: string | undefined
  },
): {
  changed: boolean
  cursorAdvanced: boolean
  needsOtherScopeRevalidate: boolean
  exactScopeUpdated: boolean
} {
  const key = canonicalSourceKey?.trim()
  const readSeq = normalizedSeq(input.readSequence)
  if (!accountKey || !key || readSeq <= 0) {
    return { changed: false, cursorAdvanced: false, needsOtherScopeRevalidate: false, exactScopeUpdated: false }
  }
  const state = getOrCreateAccountReadState(accountKey)
  const prev = state.confirmed.get(key)
  const incomingLatest = normalizedSeq(input.latestSequence)
  const nextReadSeq = Math.max(prev?.readSequence ?? 0, readSeq)
  const nextLatestSeq = Math.max(prev?.latestSequence ?? 0, incomingLatest, nextReadSeq)
  const cursorAdvanced = nextReadSeq > (prev?.readSequence ?? 0)
  const rawScope = input.scopeKey?.trim() || undefined
  const isTeamScope = rawScope !== undefined && rawScope !== 'personal'

  const byScope = prev ? prev.byScope : new Map<string, ScopeConfirmedRead>()
  let changed = cursorAdvanced || nextLatestSeq > (prev?.latestSequence ?? 0)
  let exactScopeUpdated = false
  let needsOtherScopeRevalidate = false

  // Clear satisfied optimistic token once confirmed cursor catches up.
  const optimistic = state.optimistic.get(key)
  if (optimistic !== undefined && nextReadSeq >= optimistic.readSequence) {
    state.optimistic.delete(key)
    changed = true
  }

  const nextRevision = state.revision + 1

  if (isTeamScope && input.unreadCount !== undefined) {
    const prevScope = byScope.get(rawScope)
    const incomingUnread = normalizedUnread(input.unreadCount)
    const effectiveLatest = incomingLatest > 0 ? incomingLatest : Math.max(prevScope?.latestSequence ?? 0, nextReadSeq)
    // Strict monotonic partial order: reject stale lower frontier OR same-frontier lower readSequence.
    const isStaleFrontier = prevScope !== undefined && effectiveLatest < prevScope.latestSequence
    const isStaleSameFrontierCursor = prevScope !== undefined
      && effectiveLatest === prevScope.latestSequence
      && readSeq < prevScope.readSequence

    if (!isStaleFrontier && !isStaleSameFrontierCursor) {
      const coveredAll = effectiveLatest > 0 && nextReadSeq >= effectiveLatest
      // Never synthesize a mismatched (newer shared cursor + older ACK unreadCount) verified pair (R1-004):
      // when this ACK's own `readSeq` trails `nextReadSeq` and does not cover the full frontier,
      // preserve the ACK's truthful `readSeq` paired with `incomingUnread` and mark `needsRevalidate=true`.
      const scopeReadSeq = coveredAll ? nextReadSeq : readSeq
      const resolvedUnread = coveredAll ? 0 : incomingUnread
      const scopeNeedsRevalidate = !coveredAll && scopeReadSeq < nextReadSeq
      const resolvedMention: ArkmeSourceReadResult['mention'] | undefined = resolvedUnread <= 0
        ? { hasUnreadMention: false }
        : (input.mention !== undefined ? input.mention : prevScope?.mention)
      const scopeChanged = prevScope === undefined
        || prevScope.readSequence !== scopeReadSeq
        || prevScope.latestSequence !== effectiveLatest
        || prevScope.unreadCount !== resolvedUnread
        || !sameMention(prevScope.mention, resolvedMention)
        || prevScope.needsRevalidate !== scopeNeedsRevalidate
      if (scopeChanged) {
        const nextEffectiveUnread = resolvedUnread <= 0
          ? 0
          : input.mention !== undefined
            ? undefined
            : (prevScope?.effectiveUnread !== undefined ? Math.min(resolvedUnread, prevScope.effectiveUnread) : undefined)
        byScope.set(rawScope, {
          readSequence: scopeReadSeq,
          latestSequence: effectiveLatest,
          unreadCount: resolvedUnread,
          ...(nextEffectiveUnread !== undefined ? { effectiveUnread: nextEffectiveUnread } : {}),
          ...(resolvedMention ? { mention: resolvedMention } : {}),
          updatedRevision: nextRevision,
          needsRevalidate: scopeNeedsRevalidate,
        })
        changed = true
        exactScopeUpdated = !scopeNeedsRevalidate
        if (scopeNeedsRevalidate) needsOtherScopeRevalidate = true
      }
    } else if (prevScope !== undefined && nextReadSeq > prevScope.readSequence) {
      const coveredAll = prevScope.latestSequence > 0 && nextReadSeq >= prevScope.latestSequence
      if (coveredAll) {
        byScope.set(rawScope, {
          ...prevScope,
          readSequence: nextReadSeq,
          unreadCount: 0,
          effectiveUnread: 0,
          mention: { hasUnreadMention: false },
          needsRevalidate: false,
          updatedRevision: nextRevision,
        })
        changed = true
      } else if (prevScope.unreadCount > 0 && !prevScope.needsRevalidate) {
        byScope.set(rawScope, {
          ...prevScope,
          needsRevalidate: true,
          updatedRevision: nextRevision,
        })
        changed = true
        needsOtherScopeRevalidate = true
      }
    }
  }

  // Propagate ONLY monotonic readSequence (and mathematical zero when full frontier is covered) to other scopes.
  for (const [otherScope, other] of byScope) {
    if (otherScope === rawScope) continue
    if (nextReadSeq > other.readSequence) {
      const otherCoveredAll = other.latestSequence > 0 && nextReadSeq >= other.latestSequence
      if (otherCoveredAll) {
        if (other.unreadCount !== 0 || other.effectiveUnread !== 0 || other.mention?.hasUnreadMention === true || other.readSequence !== nextReadSeq || other.needsRevalidate) {
          byScope.set(otherScope, {
            ...other,
            readSequence: nextReadSeq,
            unreadCount: 0,
            effectiveUnread: 0,
            mention: { hasUnreadMention: false },
            updatedRevision: nextRevision,
            needsRevalidate: false,
          })
          changed = true
        }
      } else {
        // Keep `other.readSequence` paired with `other.unreadCount` (never synthesize a mismatched cursor+count pair);
        // the advanced shared cursor lives in `confirmed.readSequence`, and `needsRevalidate` flags this scope for refresh.
        if (other.unreadCount > 0 && !other.needsRevalidate) {
          byScope.set(otherScope, {
            ...other,
            updatedRevision: nextRevision,
            needsRevalidate: true,
          })
          changed = true
        }
        if (other.unreadCount > 0) needsOtherScopeRevalidate = true
      }
    }
  }

  // If this came from a cross-device cursor-only event or personal read without covering full frontier,
  // other scopes not yet in byScope may also need authoritative revalidation.
  if (!isTeamScope && cursorAdvanced) {
    const confirmedCoversAll = nextLatestSeq > 0 && nextReadSeq >= nextLatestSeq && (input.unreadCount === undefined || input.unreadCount === 0)
    if (!confirmedCoversAll) needsOtherScopeRevalidate = true
  } else if (isTeamScope && cursorAdvanced && input.unreadCount !== undefined && input.unreadCount > 0) {
    needsOtherScopeRevalidate = true
  }

  if (changed) {
    state.revision = nextRevision
    touchGroupMap(state.confirmed, key, {
      readSequence: nextReadSeq,
      latestSequence: nextLatestSeq,
      cursorUpdatedRevision: cursorAdvanced ? nextRevision : (prev?.cursorUpdatedRevision ?? nextRevision),
      updatedRevision: nextRevision,
      byScope,
    })
    notifyReadStore()
  }

  return { changed, cursorAdvanced, needsOtherScopeRevalidate, exactScopeUpdated }
}

export function needsTeamGroupScopeRevalidate(
  accountKey: string,
  canonicalSourceKey: string | undefined,
  scopeKey: string | undefined,
): boolean {
  const key = canonicalSourceKey?.trim()
  const scope = scopeKey?.trim()
  if (!accountKey || !key || !scope) return true
  const confirmed = accountReadStates.get(accountKey)?.confirmed.get(key)
  if (!confirmed) return true
  const scopeEntry = confirmed.byScope.get(scope)
  if (!scopeEntry) {
    // If the shared cursor already covers the highest known frontier, no revalidation is strictly needed
    // unless we have no frontier info at all.
    return !(confirmed.latestSequence > 0 && confirmed.readSequence >= confirmed.latestSequence)
  }
  return scopeEntry.needsRevalidate || scopeEntry.readSequence < confirmed.readSequence
}

/**
 * Reconcile authoritative `folders` response into `confirmed.byScope` using happens-before fencing:
 * only overwrite a scope entry when the request started at or after that scope's last local ACK,
 * OR when the server reports a strictly newer message frontier (`lastSeq > scope.latestSequence`).
 */
export function reconcileTeamGroupFoldersAuthoritative(
  accountKey: string,
  folders: readonly TeamWorkspaceFolder[],
  requestStartRevision: number,
): string[] {
  if (!accountKey || folders.length === 0) return []
  const state = accountReadStates.get(accountKey)
  if (!state && folders.every(f => f.groups.length === 0)) return []
  let changed = false
  const changedKeys = new Set<string>()
  const targetState = getOrCreateAccountReadState(accountKey)

  for (const folder of folders) {
    const scopeKey = teamGroupScopeKey(folder.channel.jotmoId)
    if (!scopeKey) continue
    for (const group of folder.groups) {
      const key = group.sourceKey?.trim()
      if (!key) continue
      const serverLastSeq = normalizedSeq(group.lastSeq)
      const serverUnread = normalizedUnread(group.unread)
      const serverEffectiveUnread = group.effectiveUnread !== undefined
        ? Math.min(serverUnread, normalizedUnread(group.effectiveUnread))
        : undefined
      const existing = targetState.confirmed.get(key)
      const existingScope = existing?.byScope.get(scopeKey)

      // If a newer confirmed read happened AFTER this request started, never let the stale response regress it.
      if (existing !== undefined && existing.readSequence >= serverLastSeq && serverLastSeq > 0 && serverUnread > 0) {
        if (requestStartRevision < existing.cursorUpdatedRevision) continue
      }

      if (existing !== undefined && existingScope !== undefined) {
        const newerFrontier = serverLastSeq > existingScope.latestSequence
        const postAckAuthoritative = requestStartRevision >= existingScope.updatedRevision
        if (!newerFrontier && !postAckAuthoritative) continue
        const postCursorAuthoritative = requestStartRevision >= existing.cursorUpdatedRevision
        const resolvedUnread = existing.readSequence >= serverLastSeq && serverLastSeq > 0 && !postCursorAuthoritative
          ? 0
          : serverUnread
        const resolvedEffective = resolvedUnread <= 0 ? 0 : serverEffectiveUnread
        // Never synthesize `serverLastSeq` into confirmed `readSequence` when folders report `unread === 0`:
        // backend excludes self-sent / hidden / pending-moderation messages from unread_count, so unread=0
        // proves 0 currently-visible unread at `serverLastSeq` without proving server read_seq === serverLastSeq.
        const nextScopeReadSeq = (resolvedUnread <= 0 || postCursorAuthoritative)
          ? Math.max(existingScope.readSequence, existing.readSequence)
          : existingScope.readSequence
        // Keep `needsRevalidate` true when folders predated the newer cursor or when an active mention may have been cleared.
        const nextNeedsRevalidate = resolvedUnread > 0 && (
          !postCursorAuthoritative
          || (existingScope.mention?.hasUnreadMention === true && nextScopeReadSeq > existingScope.readSequence)
        )
        if (
          existingScope.readSequence === nextScopeReadSeq
          && existingScope.latestSequence === Math.max(existingScope.latestSequence, serverLastSeq)
          && existingScope.unreadCount === resolvedUnread
          && existingScope.effectiveUnread === resolvedEffective
          && existingScope.needsRevalidate === nextNeedsRevalidate
        ) {
          continue
        }
        const nextRev = targetState.revision + 1
        targetState.revision = nextRev
        existing.byScope.set(scopeKey, {
          readSequence: nextScopeReadSeq,
          latestSequence: Math.max(existingScope.latestSequence, serverLastSeq),
          unreadCount: resolvedUnread,
          ...(resolvedEffective !== undefined ? { effectiveUnread: resolvedEffective } : {}),
          ...(resolvedUnread <= 0 ? { mention: { hasUnreadMention: false } } : existingScope.mention ? { mention: existingScope.mention } : {}),
          updatedRevision: nextRev,
          needsRevalidate: nextNeedsRevalidate,
        })
        existing.latestSequence = Math.max(existing.latestSequence, serverLastSeq)
        existing.updatedRevision = nextRev
        changed = true
        changedKeys.add(key)
      } else if (existing !== undefined) {
        const postCursorAuthoritative = requestStartRevision >= existing.cursorUpdatedRevision
        if (!postCursorAuthoritative && serverLastSeq <= existing.readSequence && serverUnread > 0) {
          continue
        }
        const nextRev = targetState.revision + 1
        targetState.revision = nextRev
        const resolvedUnread = serverLastSeq > 0 && existing.readSequence >= serverLastSeq && !postCursorAuthoritative ? 0 : serverUnread
        const resolvedEffective = resolvedUnread <= 0 ? 0 : serverEffectiveUnread
        const nextScopeReadSeq = (resolvedUnread <= 0 || postCursorAuthoritative)
          ? existing.readSequence
          : 0
        const nextNeedsRevalidate = resolvedUnread > 0 && !postCursorAuthoritative
        existing.byScope.set(scopeKey, {
          readSequence: nextScopeReadSeq,
          latestSequence: Math.max(serverLastSeq, nextScopeReadSeq),
          unreadCount: resolvedUnread,
          ...(resolvedEffective !== undefined ? { effectiveUnread: resolvedEffective } : {}),
          ...(resolvedUnread <= 0 ? { mention: { hasUnreadMention: false } } : {}),
          updatedRevision: nextRev,
          needsRevalidate: nextNeedsRevalidate,
        })
        existing.latestSequence = Math.max(existing.latestSequence, serverLastSeq)
        existing.updatedRevision = nextRev
        changed = true
        changedKeys.add(key)
      }
    }
  }

  if (changed) notifyReadStore()
  return [...changedKeys]
}

/**
 * Reconcile authoritative `workspace/page` or `resolve-entries` group entries into `confirmed.byScope`.
 */
export function reconcileTeamWorkspaceEntriesAuthoritative(
  accountKey: string,
  teamJotmoId: string | undefined,
  entries: readonly TeamWorkspaceEntry[],
  requestStartRevision: number,
): void {
  if (!accountKey || entries.length === 0) return
  let changed = false
  const state = getOrCreateAccountReadState(accountKey)

  for (const entry of entries) {
    if (entry.kind !== 'group') continue
    const source = entry.source
    const key = teamGroupCanonicalKey(source)
    const scopeKey = teamGroupScopeKeyForSource(source, teamJotmoId)
    if (!key || !scopeKey || scopeKey === 'personal') continue

    const serverRead = normalizedSeq(source.readSequence)
    const serverLatest = normalizedSeq(source.latestSequence)
    const serverUnread = normalizedUnread(source.unreadCount)
    const serverMention: ArkmeSourceReadResult['mention'] | undefined = source.hasUnreadMention !== undefined
      ? { hasUnreadMention: source.hasUnreadMention, unreadMentionKind: source.unreadMentionKind }
      : undefined

    const existing = state.confirmed.get(key)
    const existingScope = existing?.byScope.get(scopeKey)
    const isNewerFrontier = existingScope !== undefined && serverLatest > existingScope.latestSequence
    const isNewerCursor = existingScope !== undefined && serverRead > existingScope.readSequence
    const isPostAck = existingScope !== undefined ? requestStartRevision >= existingScope.updatedRevision : true

    if (existing !== undefined && requestStartRevision < existing.cursorUpdatedRevision && serverRead < existing.readSequence) {
      // Stale in-flight workspace response predating a newer local/cross-device cursor.
      if (!isNewerFrontier) continue
    }
    if (existingScope !== undefined && !isNewerFrontier && !isNewerCursor && !isPostAck) {
      continue
    }

    const sharedRead = Math.max(existing?.readSequence ?? 0, serverRead)
    const sharedLatest = Math.max(existing?.latestSequence ?? 0, serverLatest, sharedRead)
    const coveredAll = serverLatest > 0 && sharedRead >= serverLatest
    // Preserve truthful pairing between the server entry's own `serverRead` and `serverUnread` (R1-004):
    // never attach a newer shared cursor onto an older partial workspace snapshot's unreadCount.
    const scopeReadSeq = coveredAll ? sharedRead : serverRead
    const resolvedUnread = coveredAll ? 0 : serverUnread
    const resolvedMention = resolvedUnread <= 0 ? { hasUnreadMention: false } : serverMention
    const scopeNeedsRevalidate = !coveredAll && scopeReadSeq < sharedRead

    // Drop satisfied optimistic token when server confirms it.
    const opt = state.optimistic.get(key)
    if (opt !== undefined && serverRead >= opt.readSequence) {
      state.optimistic.delete(key)
      changed = true
    }

    const scopeChanged = existingScope === undefined
      || existingScope.readSequence !== scopeReadSeq
      || existingScope.latestSequence !== Math.max(serverLatest, scopeReadSeq)
      || existingScope.unreadCount !== resolvedUnread
      || !sameMention(existingScope.mention, resolvedMention)
      || existingScope.needsRevalidate !== scopeNeedsRevalidate

    if (scopeChanged || sharedRead > (existing?.readSequence ?? 0) || sharedLatest > (existing?.latestSequence ?? 0)) {
      const nextRev = state.revision + 1
      state.revision = nextRev
      const byScope = existing ? existing.byScope : new Map<string, ScopeConfirmedRead>()
      byScope.set(scopeKey, {
        readSequence: scopeReadSeq,
        latestSequence: Math.max(serverLatest, scopeReadSeq),
        unreadCount: resolvedUnread,
        ...(resolvedMention ? { mention: resolvedMention } : {}),
        updatedRevision: nextRev,
        needsRevalidate: scopeNeedsRevalidate,
      })
      touchGroupMap(state.confirmed, key, {
        readSequence: sharedRead,
        latestSequence: sharedLatest,
        cursorUpdatedRevision: sharedRead > (existing?.readSequence ?? 0) ? nextRev : (existing?.cursorUpdatedRevision ?? nextRev),
        updatedRevision: nextRev,
        byScope,
      })
      changed = true
    }
  }

  if (changed) notifyReadStore()
}

function projectGroupUnreadForScope(input: {
  baseReadSeq: number
  baseLatestSeq: number
  baseUnread: number
  baseMention?: ArkmeSourceReadResult['mention'] | undefined
  scopeKey?: string | undefined
  confirmed?: ConfirmedGroupRead | undefined
  optimistic?: OptimisticGroupRead | undefined
  includeOptimistic: boolean
}): {
  readSequence: number
  latestSequence: number
  unreadCount: number
  mention?: ArkmeSourceReadResult['mention'] | undefined
  usedScopeConfirmed: boolean
} {
  const { baseReadSeq, baseLatestSeq, baseUnread, baseMention, scopeKey, confirmed, optimistic, includeOptimistic } = input
  const scopeConfirmed = scopeKey && scopeKey !== 'personal' ? confirmed?.byScope.get(scopeKey) : undefined
  const readSequence = Math.max(baseReadSeq, confirmed?.readSequence ?? 0, scopeConfirmed?.readSequence ?? 0)
  let latestSequence = Math.max(baseLatestSeq, scopeConfirmed?.latestSequence ?? 0, readSequence)
  let unreadCount = baseUnread
  let mention = baseMention
  let usedScopeConfirmed = false

  if (scopeConfirmed !== undefined && scopeConfirmed.latestSequence >= baseLatestSeq) {
    // Strict lexicographic freshness check on (latestSequence, readSequence):
    // - NEVER let a stale scopeConfirmed overwrite a base snapshot with a strictly higher readSequence at the same frontier (R2-004).
    // - DO allow a verified (`!needsRevalidate`) scopeConfirmed at the same (latestSequence, readSequence) to correct
    //   an unverified/synthetic unreadCount or mention (R3-001).
    const scopeNewerFrontier = scopeConfirmed.latestSequence > baseLatestSeq
    const sameFrontier = scopeConfirmed.latestSequence === baseLatestSeq
    const baseStrictlyNewerCursor = sameFrontier && baseReadSeq > scopeConfirmed.readSequence
    const scopeStrictlyNewerCursor = sameFrontier && scopeConfirmed.readSequence > baseReadSeq
    const sameCursorAuthoritativeCorrection = sameFrontier
      && scopeConfirmed.readSequence === baseReadSeq
      && !scopeConfirmed.needsRevalidate
      && (scopeConfirmed.unreadCount !== baseUnread || (scopeConfirmed.mention !== undefined && !sameMention(scopeConfirmed.mention, baseMention)))
    const folderBaseWithoutCursor = sameFrontier && baseReadSeq === 0 && scopeConfirmed.readSequence > 0 && scopeConfirmed.unreadCount < baseUnread
    if (!baseStrictlyNewerCursor && (scopeNewerFrontier || scopeStrictlyNewerCursor || sameCursorAuthoritativeCorrection || folderBaseWithoutCursor)) {
      latestSequence = Math.max(latestSequence, scopeConfirmed.latestSequence)
      unreadCount = scopeConfirmed.unreadCount
      if (scopeConfirmed.mention !== undefined) mention = scopeConfirmed.mention
      usedScopeConfirmed = true
    }
  }

  // Mathematical invariant: if shared confirmed read cursor covers the entire message frontier, unread is 0.
  if (confirmed !== undefined && latestSequence > 0 && confirmed.readSequence >= latestSequence) {
    unreadCount = 0
    mention = { hasUnreadMention: false }
  }

  if (includeOptimistic && optimistic !== undefined) {
    if (latestSequence > 0 && optimistic.readSequence >= latestSequence) {
      unreadCount = 0
      mention = { hasUnreadMention: false }
    } else if (
      scopeKey !== undefined
      && optimistic.scopeKey === scopeKey
      && optimistic.partialUnreadCount !== undefined
      && (optimistic.baseLatestSequence === undefined || latestSequence <= optimistic.baseLatestSequence)
      && optimistic.partialUnreadCount < unreadCount
    ) {
      unreadCount = optimistic.partialUnreadCount
      if (unreadCount <= 0) mention = { hasUnreadMention: false }
    }
  }

  if (unreadCount <= 0) {
    unreadCount = 0
    mention = { hasUnreadMention: false }
  }

  // When projecting for non-optimistic persistence/snapshot (includeOptimistic=false), never synthesize a
  // mismatched (advanced shared readSequence + stale unverified unreadCount) pair while this scope still
  // awaits revalidation (R3-001 / R4-002); keep the verified paired cursor until full-frontier zero or scope-exact confirmation lands.
  const scopeAwaitingRevalidate = scopeKey !== undefined && scopeKey !== 'personal'
    && (scopeConfirmed === undefined || scopeConfirmed.needsRevalidate || (confirmed !== undefined && confirmed.readSequence > scopeConfirmed.readSequence))
    && unreadCount > 0
  const pairedVerifiedReadSeq = usedScopeConfirmed && scopeConfirmed !== undefined ? scopeConfirmed.readSequence : baseReadSeq
  const effectiveReadSequence = !includeOptimistic && scopeAwaitingRevalidate
    ? pairedVerifiedReadSeq
    : readSequence

  return { readSequence: effectiveReadSequence, latestSequence, unreadCount, mention, usedScopeConfirmed }
}

/**
 * Pure projection of `TeamWorkspaceFolder[]` over the account's SSOT read overlay.
 * Pass `{ includeOptimistic: false }` for L2 persistence so unconfirmed optimistic zeroes never hit disk.
 */
export function projectTeamWorkspaceFolders(
  accountKey: string,
  folders: readonly TeamWorkspaceFolder[],
  options?: { includeOptimistic?: boolean | undefined },
): TeamWorkspaceFolder[] {
  if (!accountKey || folders.length === 0) return folders as TeamWorkspaceFolder[]
  const state = accountReadStates.get(accountKey)
  if (!state || (state.confirmed.size === 0 && (options?.includeOptimistic === false || state.optimistic.size === 0))) {
    return folders as TeamWorkspaceFolder[]
  }
  const includeOptimistic = options?.includeOptimistic !== false
  let anyFolderChanged = false

  const nextFolders = folders.map(folder => {
    const scopeKey = teamGroupScopeKey(folder.channel.jotmoId)
    let folderChanged = false
    const nextGroups = folder.groups.map(group => {
      const confirmed = state.confirmed.get(group.sourceKey)
      const optimistic = includeOptimistic ? state.optimistic.get(group.sourceKey) : undefined
      if (!confirmed && !optimistic) return group
      const scopeConfirmed = scopeKey ? confirmed?.byScope.get(scopeKey) : undefined
      const baseUnread = normalizedUnread(group.unread)
      const baseLastSeq = normalizedSeq(group.lastSeq)
      const baseEffective = group.effectiveUnread !== undefined
        ? Math.min(baseUnread, normalizedUnread(group.effectiveUnread))
        : (group.privacyLocked === true || group.muted === true ? 0 : baseUnread)
      const projected = projectGroupUnreadForScope({
        baseReadSeq: 0,
        baseLatestSeq: baseLastSeq,
        baseUnread,
        scopeKey,
        confirmed,
        optimistic,
        includeOptimistic,
      })
      let nextEffective: number
      if (projected.unreadCount === 0 || group.privacyLocked === true) {
        nextEffective = 0
      } else if (projected.usedScopeConfirmed && scopeConfirmed?.effectiveUnread !== undefined && projected.unreadCount === scopeConfirmed.unreadCount) {
        // Preserve server-authoritative effective_unread_count recorded from folders/query.
        nextEffective = Math.min(projected.unreadCount, scopeConfirmed.effectiveUnread)
      } else if (group.muted === true) {
        // For muted groups, NEVER zero out server-authoritative effectiveUnread (e.g. unread @mention alert)
        // when mention metadata is absent; when a fresher ACK explicitly confirms mention state, align with
        // jotmo-chat/internal/chat/team_group_folders.go:627 (full unreadCount while mention remains unread, 0 once cleared).
        if (projected.usedScopeConfirmed && projected.mention !== undefined) {
          nextEffective = projected.mention.hasUnreadMention ? projected.unreadCount : 0
        } else if (projected.unreadCount === baseUnread && projected.latestSequence === baseLastSeq) {
          nextEffective = baseEffective
        } else {
          nextEffective = Math.min(projected.unreadCount, baseEffective)
        }
      } else {
        nextEffective = projected.unreadCount
      }
      if (
        group.unread === projected.unreadCount
        && group.lastSeq === projected.latestSequence
        && (group.effectiveUnread === undefined ? nextEffective === projected.unreadCount : group.effectiveUnread === nextEffective)
      ) {
        return group
      }
      folderChanged = true
      return {
        ...group,
        unread: projected.unreadCount,
        lastSeq: projected.latestSequence,
        ...(group.effectiveUnread !== undefined || nextEffective !== projected.unreadCount ? { effectiveUnread: nextEffective } : {}),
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

/**
 * Pure projection of a delegated `ArkmeSourceItem` (used by both TeamWorkspaceDirectory rows
 * and ArkmeSidebar's active opened conversation window).
 */
export function projectDelegatedSourceRead(
  accountKey: string,
  source: ArkmeSourceItem,
  options?: { teamJotmoId?: string | undefined; includeOptimistic?: boolean | undefined },
): ArkmeSourceItem {
  if (!accountKey || source.kind !== 'group_chat') return source
  const state = accountReadStates.get(accountKey)
  if (!state) return source
  const canonicalKey = teamGroupCanonicalKey(source)
  const confirmed = state.confirmed.get(canonicalKey)
  const includeOptimistic = options?.includeOptimistic !== false
  const optimistic = includeOptimistic ? state.optimistic.get(canonicalKey) : undefined
  if (!confirmed && !optimistic) return source

  const scopeKey = teamGroupScopeKeyForSource(source, options?.teamJotmoId)
  const baseReadSeq = normalizedSeq(source.readSequence)
  const baseLatestSeq = normalizedSeq(source.latestSequence)
  const baseUnread = normalizedUnread(source.unreadCount)
  const baseMention: ArkmeSourceReadResult['mention'] | undefined = source.hasUnreadMention !== undefined
    ? { hasUnreadMention: source.hasUnreadMention, unreadMentionKind: source.unreadMentionKind }
    : undefined

  const projected = projectGroupUnreadForScope({
    baseReadSeq,
    baseLatestSeq,
    baseUnread,
    baseMention,
    scopeKey,
    confirmed,
    optimistic,
    includeOptimistic,
  })

  const nextRead = projected.readSequence > 0 ? projected.readSequence : source.readSequence
  const nextLatest = projected.latestSequence > 0 ? projected.latestSequence : source.latestSequence
  const nextUnread = projected.unreadCount
  const nextBadgeUnread = source.badgeUnreadCount === undefined && nextUnread === baseUnread
    ? undefined
    : (source.isMuted === true ? 0 : nextUnread)
  const nextHasUnreadMention = nextUnread <= 0
    ? (source.hasUnreadMention === undefined ? undefined : false)
    : (projected.mention?.hasUnreadMention ?? source.hasUnreadMention)
  const nextUnreadMentionKind = nextHasUnreadMention
    ? (projected.mention ? projected.mention.unreadMentionKind : source.unreadMentionKind)
    : undefined

  if (
    source.readSequence === nextRead
    && source.latestSequence === nextLatest
    && source.unreadCount === nextUnread
    && source.badgeUnreadCount === nextBadgeUnread
    && source.hasUnreadMention === nextHasUnreadMention
    && source.unreadMentionKind === nextUnreadMentionKind
  ) {
    return source
  }

  const nextSource: ArkmeSourceItem = {
    ...source,
    ...(nextRead === undefined ? {} : { readSequence: nextRead }),
    ...(nextLatest === undefined ? {} : { latestSequence: nextLatest }),
    unreadCount: nextUnread,
    ...(nextBadgeUnread === undefined ? {} : { badgeUnreadCount: nextBadgeUnread }),
    ...(nextHasUnreadMention === undefined ? {} : { hasUnreadMention: nextHasUnreadMention }),
  }
  if (nextUnreadMentionKind === undefined) delete nextSource.unreadMentionKind
  else nextSource.unreadMentionKind = nextUnreadMentionKind
  return nextSource
}

export function projectTeamWorkspaceEntry(
  accountKey: string,
  entry: TeamWorkspaceEntry,
  options?: { teamJotmoId?: string | undefined; includeOptimistic?: boolean | undefined },
): TeamWorkspaceEntry {
  if (entry.kind !== 'group') return entry
  const nextSource = projectDelegatedSourceRead(accountKey, entry.source, options)
  return nextSource === entry.source ? entry : { ...entry, source: nextSource }
}

// ---------------------------------------------------------------------------
// Pure stateless helpers (kept exported for direct unit verification and callers)
// ---------------------------------------------------------------------------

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
  const updateScope = update.scopeKey?.trim() || undefined
  let anyFolderChanged = false

  const nextFolders = folders.map(folder => {
    const folderScope = teamGroupScopeKey(folder.channel.jotmoId)
    const exactScopeMatch = updateScope === undefined || updateScope === folderScope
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
      const coversFullFrontier = nextLastSeq > 0 && readSeq >= nextLastSeq
      // Cross-scope safety: never copy another audience's partial unread count or mention into this team folder.
      if (!exactScopeMatch && !coversFullFrontier) {
        if (nextLastSeq === group.lastSeq) return group
        folderChanged = true
        return { ...group, lastSeq: nextLastSeq }
      }
      const resolvedUnread = coversFullFrontier ? 0 : incomingUnread
      const hasMention = resolvedUnread > 0 && update.mention?.hasUnreadMention === true
      const nextEffective = resolvedUnread === 0
        ? 0
        : group.privacyLocked === true
          ? 0
          : group.muted === true && !hasMention
            ? 0
            : resolvedUnread
      if (
        group.unread === resolvedUnread
        && group.lastSeq === nextLastSeq
        && (group.effectiveUnread === undefined ? nextEffective === resolvedUnread : group.effectiveUnread === nextEffective)
      ) {
        return group
      }
      folderChanged = true
      return {
        ...group,
        unread: resolvedUnread,
        lastSeq: nextLastSeq,
        ...(group.effectiveUnread !== undefined || nextEffective !== resolvedUnread ? { effectiveUnread: nextEffective } : {}),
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
  teamJotmoId?: string,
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
  const effectiveIncomingLatest = incomingLatest ?? Math.max(currentLatest, readSeq)
  // Reject stale lower frontier OR same-frontier lower readSequence.
  if (effectiveIncomingLatest < currentLatest || (effectiveIncomingLatest === currentLatest && readSeq < currentRead)) {
    if (nextRead === currentRead) return entry
    return { ...entry, source: { ...source, readSequence: nextRead } }
  }

  const nextLatest = Math.max(currentLatest, effectiveIncomingLatest, nextRead)
  const coversFullFrontier = nextLatest > 0 && nextRead >= nextLatest
  const updateScope = update.scopeKey?.trim() || undefined
  const entryScope = teamGroupScopeKeyForSource(source, teamJotmoId)
  const exactScopeMatch = updateScope === undefined || updateScope === entryScope

  // Cross-scope safety: partial reads from another audience advance readSequence only, never copying unreadCount/mention.
  if (!exactScopeMatch && !coversFullFrontier) {
    if (source.readSequence === nextRead && source.latestSequence === nextLatest) return entry
    return {
      ...entry,
      source: {
        ...source,
        readSequence: nextRead,
        latestSequence: nextLatest,
      },
    }
  }

  const nextUnread = coversFullFrontier ? 0 : normalizedUnread(update.unreadCount)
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
 * For `team_delegation` sources (which live outside `arkmeChatDirectory`), allow advancing
 * whenever the visible sequence moves past the confirmed cursor or known frontier so staying
 * in a team group while new messages arrive never deadlocks read acknowledgements.
 */
export function shouldAdvanceConversationRead(input: AdvanceConversationReadDecisionInput): boolean {
  if (!Number.isSafeInteger(input.readSequence) || input.readSequence <= 0) return false
  const confirmed = normalizedSeq(input.confirmedReadSequence)
  if (input.readSequence <= confirmed) return false
  if (input.lastSubmittedSequence !== undefined && input.lastSubmittedSequence >= input.readSequence) return false
  if (input.unreadCount > 0 || input.hasUnreadMention === true || input.hasOptimisticRead) return true
  // Even when a stale directory snapshot reports unreadCount === 0 (e.g. a new message arrived
  // while the user was already viewing the chat before directory delta settled), advance whenever
  // the visible row surpasses the confirmed read cursor or previously known latest sequence.
  if (confirmed > 0) return true
  if (input.knownLatestSequence !== undefined && input.readSequence > normalizedSeq(input.knownLatestSequence)) return true
  return false
}

export function shouldWorkspaceReloadForGroupEvent(input: {
  canonicalGroupKey?: string | undefined
  changeKind?: TeamWorkspaceChangeKind | undefined
  hasPage: boolean
  currentTeamGroupCanonicalKeys: ReadonlySet<string>
}): { reloadWorkspace: boolean; reloadInvites: boolean } {
  // Read cursor updates NEVER trigger a full page-1 workspace reload (which would discard loaded pagination
  // and jump scroll position). TeamWorkspaceDirectory handles 'read' events via in-place projection + targeted resolve-entries.
  if (input.changeKind === 'read') {
    return { reloadWorkspace: false, reloadInvites: false }
  }
  if (!input.canonicalGroupKey || input.changeKind === 'membership' || !input.hasPage) {
    return { reloadWorkspace: true, reloadInvites: true }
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
