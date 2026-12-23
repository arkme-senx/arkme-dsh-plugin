// PARITY_SPEC: docs/feature-parity/team-group-owner.md (跨端对齐必读：桌面端团队工作区三层持久 SWR 缓存与安全清理围栏)
import { stripPrivacyLockedChatPreview } from '../chat-policy-projection.js'
import type { TeamGroupInvite, TeamWorkspaceEntry, TeamWorkspacePage, TeamWorkspaceFolder } from '../team-group-contract.js'
import { clearTeamGroupReadState, getTeamGroupReadRevision, projectTeamWorkspaceEntry, reconcileTeamWorkspaceEntriesAuthoritative, redactWorkspaceEntriesOnTransientFailure, teamGroupCanonicalKey } from './team-group-read-sync.js'

export const TEAM_WORKSPACE_FRESH_MS = 30_000
export const TEAM_WORKSPACE_PERSIST_TTL_MS = 24 * 60 * 60 * 1000
export const TEAM_WORKSPACE_CACHE_PREFIX = 'dsh-arkme:team-workspace:v1:'
export const TEAM_FOLDERS_CACHE_PREFIX = 'dsh-arkme:team-folders:v1:'

const MAX_ACCOUNTS = 8
const MAX_TEAMS_PER_ACCOUNT = 20
const MAX_PERSISTED_ITEMS_PER_TEAM = 30
const MAX_PERSISTED_BYTES = 512_000
const PREWARM_MAX_TEAMS = 3

export interface TeamWorkspaceCacheEntry {
  rows: TeamWorkspaceEntry[]
  page: TeamWorkspacePage
  pinRows: TeamWorkspaceEntry[]
  invites: TeamGroupInvite[]
  teamRef: string
  fetchedAt: number
  revision: number
  dirty: boolean
  fromPersisted: boolean
  source: 'foreground' | 'prewarm'
}

export function hasResolvedGroupAvatar(source: Pick<import('../types.js').ArkmeSourceItem, 'groupAvatar' | 'avatarRefs'> | undefined): boolean {
  if (!source) return false
  return (source.groupAvatar?.slots.length ?? 0) > 0 || (source.avatarRefs?.length ?? 0) > 0
}

/**
 * Preserves previously resolved group mosaic avatars when a refreshed workspace page
 * returns bare group rows (e.g. Host `groupSourcesAvatars` exceeded its foreground wait budget).
 */
export function mergeTeamWorkspaceGroupAvatars(
  previousRows: readonly TeamWorkspaceEntry[],
  incomingRows: readonly TeamWorkspaceEntry[],
): TeamWorkspaceEntry[] {
  if (previousRows.length === 0 || incomingRows.length === 0) return [...incomingRows]
  const cachedByKey = new Map<string, Extract<TeamWorkspaceEntry, { kind: 'group' }>>()
  for (const row of previousRows) {
    if (row.kind !== 'group' || !hasResolvedGroupAvatar(row.source)) continue
    if (row.source.sourceKey) cachedByKey.set(row.source.sourceKey, row)
    cachedByKey.set(row.key, row)
  }
  if (cachedByKey.size === 0) return [...incomingRows]
  return incomingRows.map(row => {
    if (row.kind !== 'group' || hasResolvedGroupAvatar(row.source)) return row
    const cached = (row.source.sourceKey ? cachedByKey.get(row.source.sourceKey) : undefined) ?? cachedByKey.get(row.key)
    if (!cached) return row
    return {
      ...row,
      source: {
        ...row.source,
        ...(cached.source.groupAvatar ? { groupAvatar: cached.source.groupAvatar } : {}),
        ...(cached.source.avatarRefs ? { avatarRefs: cached.source.avatarRefs } : {}),
      },
    }
  })
}

export function isValidTeamWorkspacePage(next: unknown): next is TeamWorkspacePage {
  if (!next || typeof next !== 'object') return false
  const page = next as Partial<TeamWorkspacePage>
  if (!Array.isArray(page.items) || typeof page.complete !== 'boolean' || typeof page.hasMore !== 'boolean') {
    return false
  }
  if (page.hasMore && (typeof page.nextCursor !== 'string' || !page.nextCursor)) return false
  return true
}

interface GroupAuthorityRecord {
  seq: number
  state: 'active' | 'revoked' | 'redacted'
  entry?: TeamWorkspaceEntry | undefined
}

interface TeamAuthorityState {
  teamRevokedSeq: number
  lastForegroundSeq: number
  groups: Map<string, GroupAuthorityRecord>
}

interface AccountBucket {
  generation: number
  entries: Map<string, TeamWorkspaceCacheEntry>
  authorityByTeam: Map<string, TeamAuthorityState>
}

interface PersistedTeamSnapshot {
  rows: TeamWorkspaceEntry[]
  complete: boolean
  unavailableSources: string[]
  teamRef: string
  savedAt: number
}

interface PersistedAccountPayload {
  version: 1
  accountKey: string
  teams: Record<string, PersistedTeamSnapshot>
}

const accounts = new Map<string, AccountBucket>()
const prewarmInFlight = new Set<string>()
const listeners = new Map<string, Set<() => void>>()
let globalGeneration = 1
let globalCacheRevision = 1
let globalAuthoritySeq = 1

function storageOrUndefined(storage?: Storage): Storage | undefined {
  if (storage !== undefined) return storage
  try { return typeof window === 'undefined' ? undefined : window.localStorage }
  catch { return undefined }
}

export function stableTeamWorkspaceKey(jotmoId: string | undefined, teamRef: string): { key: string; stable: boolean } {
  const normalized = typeof jotmoId === 'string' ? jotmoId.trim() : ''
  if (normalized !== '') return { key: `jotmo:${normalized}`, stable: true }
  return { key: `ref:${teamRef}`, stable: false }
}

function listenerScopeKey(accountKey: string, teamKey: string): string {
  return `${accountKey}\u0000${teamKey}`
}

function notify(accountKey: string, teamKey: string): void {
  const set = listeners.get(listenerScopeKey(accountKey, teamKey))
  if (!set) return
  for (const listener of [...set]) listener()
}

function getOrCreateAccount(accountKey: string): AccountBucket {
  let bucket = accounts.get(accountKey)
  if (!bucket) {
    bucket = { generation: globalGeneration, entries: new Map(), authorityByTeam: new Map() }
    accounts.set(accountKey, bucket)
    if (accounts.size > MAX_ACCOUNTS) {
      const oldest = accounts.keys().next().value
      if (oldest !== undefined && oldest !== accountKey) accounts.delete(oldest)
    }
  } else {
    // Refresh LRU order.
    accounts.delete(accountKey)
    accounts.set(accountKey, bucket)
  }
  return bucket
}

function getOrCreateTeamAuthority(accountKey: string, jotmoId: string | undefined, teamRef: string): TeamAuthorityState {
  const bucket = getOrCreateAccount(accountKey)
  const { key } = stableTeamWorkspaceKey(jotmoId, teamRef)
  let auth = bucket.authorityByTeam.get(key)
  if (!auth) {
    auth = { teamRevokedSeq: 0, lastForegroundSeq: 0, groups: new Map() }
    bucket.authorityByTeam.set(key, auth)
    if (bucket.authorityByTeam.size > MAX_TEAMS_PER_ACCOUNT * 2) {
      const oldest = bucket.authorityByTeam.keys().next().value
      if (oldest !== undefined && oldest !== key) bucket.authorityByTeam.delete(oldest)
    }
  }
  return auth
}

export interface TeamWorkspaceAuthorityToken {
  reqSeq: number
  startGen: number
  startReadRevision: number
}

/**
 * Single authority-read token issuer shared by foreground `load()`, background `prewarm`,
 * batch pin `resolve-entries`, and single-group `resolve-entries`.
 */
export function beginTeamWorkspaceAuthorityRead(accountKey: string): TeamWorkspaceAuthorityToken {
  return {
    reqSeq: ++globalAuthoritySeq,
    startGen: teamWorkspaceCacheGeneration(accountKey),
    startReadRevision: getTeamGroupReadRevision(accountKey),
  }
}

function groupAuthorityKey(row: Extract<TeamWorkspaceEntry, { kind: 'group' }>): string {
  const entryKey = typeof row.entryKey === 'string' ? row.entryKey.trim() : ''
  return entryKey || teamGroupCanonicalKey(row.source)
}

function matchesWorkspaceGroup(
  row: TeamWorkspaceEntry,
  matcher: { entryKey?: string | undefined; canonicalKey?: string | undefined },
): boolean {
  if (row.kind !== 'group') return false
  const entryKey = matcher.entryKey?.trim()
  if (entryKey && groupAuthorityKey(row) === entryKey) return true
  const canonicalKey = matcher.canonicalKey?.trim()
  if (canonicalKey && teamGroupCanonicalKey(row.source) === canonicalKey) return true
  return false
}

function collectAvatarBaselineRows(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  currentRows?: readonly TeamWorkspaceEntry[],
  currentPinRows?: readonly TeamWorkspaceEntry[],
): TeamWorkspaceEntry[] {
  const { key } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const cached = accounts.get(accountKey)?.entries.get(key)
  const baseline: TeamWorkspaceEntry[] = []
  if (cached) {
    baseline.push(...cached.rows, ...cached.pinRows)
  }
  if (currentRows && currentRows.length > 0) baseline.push(...currentRows)
  if (currentPinRows && currentPinRows.length > 0) baseline.push(...currentPinRows)
  return baseline
}

function preserveGroupAvatarsForEntries(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  incoming: readonly TeamWorkspaceEntry[],
  currentRows?: readonly TeamWorkspaceEntry[],
  currentPinRows?: readonly TeamWorkspaceEntry[],
): TeamWorkspaceEntry[] {
  if (incoming.length === 0) return []
  const baseline = collectAvatarBaselineRows(accountKey, jotmoId, teamRef, currentRows, currentPinRows)
  if (baseline.length === 0) return [...incoming]
  return mergeTeamWorkspaceGroupAvatars(baseline, incoming)
}

function filterAndRecordGroupEntries(
  auth: TeamAuthorityState,
  reqSeq: number,
  entries: readonly TeamWorkspaceEntry[],
): { entries: TeamWorkspaceEntry[]; acceptedForReadReconcile: TeamWorkspaceEntry[] } {
  const filtered: TeamWorkspaceEntry[] = []
  const acceptedForReadReconcile: TeamWorkspaceEntry[] = []
  for (const row of entries) {
    if (row.kind !== 'group') {
      filtered.push(row)
      continue
    }
    const authKey = groupAuthorityKey(row)
    const prev = auth.groups.get(authKey)
    if (prev && prev.seq > reqSeq) {
      if (prev.state === 'revoked') continue
      if (prev.entry) filtered.push(prev.entry)
      continue
    }
    auth.groups.set(authKey, { seq: reqSeq, state: 'active', entry: row })
    filtered.push(row)
    acceptedForReadReconcile.push(row)
  }
  return { entries: filtered, acceptedForReadReconcile }
}

/**
 * Unified authority commit gate for page loads (`load()` and `prewarmTeamWorkspacePages()`).
 * Filters out any group revoked/redacted/updated by a newer authority request BEFORE updating
 * the read store or L1/L2 cache, guaranteeing late page/prewarm responses can never resurrect revoked groups.
 */
export function commitTeamWorkspacePageAuthority(input: {
  accountKey: string
  jotmoId: string | undefined
  teamRef: string
  token: TeamWorkspaceAuthorityToken
  page: TeamWorkspacePage
  existingRows?: readonly TeamWorkspaceEntry[] | undefined
  mergeWithExisting?: boolean | undefined
  preserveExistingGroupsOnGap?: boolean | undefined
  source: 'foreground' | 'prewarm'
  supersededByNewerInvalidation?: boolean | undefined
  storage?: Storage | undefined
}): {
  accepted: boolean
  teamRevoked: boolean
  rows: TeamWorkspaceEntry[]
  page: TeamWorkspacePage
  cacheWritten: boolean
  cacheRevision?: number | undefined
} {
  const { accountKey, jotmoId, teamRef, token, page, source } = input
  if (!accountKey) return { accepted: false, teamRevoked: false, rows: [], page, cacheWritten: false }
  const auth = getOrCreateTeamAuthority(accountKey, jotmoId, teamRef)
  if (token.reqSeq < auth.teamRevokedSeq) {
    return { accepted: false, teamRevoked: true, rows: [], page, cacheWritten: false }
  }
  if (
    input.supersededByNewerInvalidation
    || (source === 'prewarm' && (token.startGen !== teamWorkspaceCacheGeneration(accountKey) || token.reqSeq < auth.lastForegroundSeq))
  ) {
    return { accepted: false, teamRevoked: false, rows: [...(input.existingRows ?? [])], page, cacheWritten: false }
  }
  if (page.resetRequired) {
    auth.teamRevokedSeq = Math.max(auth.teamRevokedSeq, token.reqSeq)
    auth.groups.clear()
    evictTeamWorkspaceCacheEntry(accountKey, jotmoId, teamRef, input.storage)
    return { accepted: true, teamRevoked: true, rows: [], page: { ...page, items: [] }, cacheWritten: false }
  }

  const avatarMergedItems = preserveGroupAvatarsForEntries(accountKey, jotmoId, teamRef, page.items, input.existingRows)
  const incoming = filterAndRecordGroupEntries(auth, token.reqSeq, avatarMergedItems)
  const baseExisting = input.mergeWithExisting
    ? (input.existingRows ?? [])
    : input.preserveExistingGroupsOnGap
      ? (input.existingRows ?? []).filter(row => row.kind === 'group')
      : []
  const liveExisting: TeamWorkspaceEntry[] = []
  for (const row of baseExisting) {
    if (row.kind !== 'group') {
      liveExisting.push(row)
      continue
    }
    const prev = auth.groups.get(groupAuthorityKey(row))
    if (prev?.state === 'revoked') continue
    if (prev && prev.seq > token.reqSeq && prev.entry) {
      liveExisting.push(prev.entry)
      continue
    }
    liveExisting.push(row)
  }

  const mergedRows = [...new Map([...liveExisting, ...incoming.entries].map(row => [row.key, row])).values()]
  const normalizedPage: TeamWorkspacePage = { ...page, items: mergedRows }

  // Reconcile ONLY authority-passing incoming entries into the read SSOT (never stale/revoked rows).
  if (page.complete && incoming.acceptedForReadReconcile.length > 0) {
    reconcileTeamWorkspaceEntriesAuthoritative(accountKey, jotmoId, incoming.acceptedForReadReconcile, token.startReadRevision)
  }

  if (source === 'foreground') {
    auth.lastForegroundSeq = Math.max(auth.lastForegroundSeq, token.reqSeq)
  }

  let cacheWritten = false
  let cacheRevision: number | undefined
  if (page.complete && !input.supersededByNewerInvalidation) {
    const now = Date.now()
    cacheWritten = writeTeamWorkspaceCache(
      accountKey,
      jotmoId,
      teamRef,
      { rows: mergedRows, page: normalizedPage, fetchedAt: now, source },
      token.startGen,
      input.storage,
    )
    if (cacheWritten) {
      cacheRevision = readTeamWorkspaceCache(accountKey, jotmoId, teamRef, input.storage)?.revision
    }
  }
  return {
    accepted: !input.supersededByNewerInvalidation,
    teamRevoked: false,
    rows: mergedRows,
    page: normalizedPage,
    cacheWritten,
    cacheRevision,
  }
}

/**
 * Unified authority commit gate for batch sparse-pin `resolve-entries`.
 * Enforces shared team/group authority ordering and propagates team-wide revocations cleanly to L1/L2 cache.
 */
export function commitTeamWorkspacePinsAuthority(input: {
  accountKey: string
  jotmoId: string | undefined
  teamRef: string
  token: TeamWorkspaceAuthorityToken
  currentPinRows: readonly TeamWorkspaceEntry[]
  currentRows?: readonly TeamWorkspaceEntry[] | undefined
  requestedGroupEntryKeys?: readonly string[] | undefined
  outcome:
    | { kind: 'resolved'; entries: readonly TeamWorkspaceEntry[] }
    | { kind: 'team_revoked' }
    | { kind: 'transient_incomplete' }
  storage?: Storage | undefined
}): {
  accepted: boolean
  teamRevoked: boolean
  pinRows: TeamWorkspaceEntry[]
  rows?: TeamWorkspaceEntry[] | undefined
  rowsChanged?: boolean | undefined
  cacheRevision?: number | undefined
} {
  const { accountKey, jotmoId, teamRef, token, currentPinRows, outcome } = input
  if (!accountKey) return { accepted: false, teamRevoked: false, pinRows: [...currentPinRows] }
  const auth = getOrCreateTeamAuthority(accountKey, jotmoId, teamRef)
  if (token.reqSeq < auth.teamRevokedSeq) {
    return { accepted: false, teamRevoked: true, pinRows: [] }
  }
  if (outcome.kind === 'team_revoked') {
    auth.teamRevokedSeq = Math.max(auth.teamRevokedSeq, token.reqSeq)
    auth.groups.clear()
    evictTeamWorkspaceCacheEntry(accountKey, jotmoId, teamRef, input.storage)
    return { accepted: true, teamRevoked: true, pinRows: [] }
  }
  if (outcome.kind === 'transient_incomplete') {
    const redacted = currentPinRows.map(row => {
      if (row.kind === 'group') {
        const authKey = groupAuthorityKey(row)
        const prev = auth.groups.get(authKey)
        if (prev && prev.seq > token.reqSeq) {
          return prev.state === 'revoked' ? undefined : (prev.entry ?? row)
        }
        const stripped = redactWorkspaceEntriesOnTransientFailure([row])[0]!
        auth.groups.set(authKey, { seq: token.reqSeq, state: 'redacted', entry: stripped })
        return stripped
      }
      return redactWorkspaceEntriesOnTransientFailure([row])[0]!
    }).filter((row): row is TeamWorkspaceEntry => row !== undefined)
    updateTeamWorkspaceCachePins(accountKey, jotmoId, teamRef, redacted)
    return { accepted: true, teamRevoked: false, pinRows: redacted }
  }
  const avatarPreservedPins = preserveGroupAvatarsForEntries(
    accountKey,
    jotmoId,
    teamRef,
    outcome.entries,
    input.currentRows,
    currentPinRows,
  )
  const { entries: filteredPins, acceptedForReadReconcile } = filterAndRecordGroupEntries(auth, token.reqSeq, avatarPreservedPins)
  const returnedEntryKeys = new Set<string>()
  for (const row of outcome.entries) {
    if (row.kind === 'group') returnedEntryKeys.add(groupAuthorityKey(row))
  }
  // Complete batch resolve-entries omits inaccessible groups (jotmo-team workspace_entry.go:37-45):
  // explicitly record revoked authority by deterministic entryKey (immune to random-IV entryRef rotation)
  // for any requested group target omitted from the complete response so older in-flight page loads
  // or prewarms can never resurrect it, while leaving unrequested groups untouched.
  const revokedEntryKeys = new Set<string>()
  let cacheRevision: number | undefined
  for (const rawEntryKey of input.requestedGroupEntryKeys ?? []) {
    const entryKey = rawEntryKey.trim()
    if (!entryKey || returnedEntryKeys.has(entryKey)) continue
    const prev = auth.groups.get(entryKey)
    if (prev && prev.seq > token.reqSeq) continue
    auth.groups.set(entryKey, { seq: token.reqSeq, state: 'revoked' })
    revokedEntryKeys.add(entryKey)
    const rev = updateSingleTeamWorkspaceCacheGroup(accountKey, jotmoId, teamRef, { entryKey }, undefined, { silent: true, storage: input.storage })
    if (rev !== undefined) cacheRevision = rev
  }
  if (acceptedForReadReconcile.length > 0) {
    reconcileTeamWorkspaceEntriesAuthoritative(accountKey, jotmoId, acceptedForReadReconcile, token.startReadRevision)
  }
  updateTeamWorkspaceCachePins(accountKey, jotmoId, teamRef, filteredPins)
  let nextRows: TeamWorkspaceEntry[] | undefined
  let rowsChanged = false
  if (revokedEntryKeys.size > 0 && input.currentRows) {
    nextRows = input.currentRows.filter(row => !(row.kind === 'group' && revokedEntryKeys.has(groupAuthorityKey(row))))
    rowsChanged = nextRows.length !== input.currentRows.length
  }
  return {
    accepted: true,
    teamRevoked: false,
    pinRows: filteredPins,
    ...(rowsChanged ? { rows: nextRows, rowsChanged: true } : {}),
    ...(cacheRevision !== undefined ? { cacheRevision } : {}),
  }
}

/**
 * Unified authority commit gate for single-group `resolve-entries` revalidation.
 * Serializes against concurrent page loads, batch pin verification, and background prewarm,
 * and updates read SSOT + L1/L2 cache atomically only after passing the authority sequence fence.
 */
export function commitTeamWorkspaceSingleGroupAuthority(input: {
  accountKey: string
  jotmoId: string | undefined
  teamRef: string
  groupEntryKey?: string | undefined
  canonicalGroupKey: string
  token: TeamWorkspaceAuthorityToken
  currentRows: readonly TeamWorkspaceEntry[]
  currentPinRows: readonly TeamWorkspaceEntry[]
  outcome:
    | { kind: 'resolved'; entry?: TeamWorkspaceEntry | undefined }
    | { kind: 'revoked'; teamWide?: boolean | undefined }
    | { kind: 'transient_incomplete' }
  storage?: Storage | undefined
}): {
  accepted: boolean
  teamRevoked: boolean
  rows: TeamWorkspaceEntry[]
  pinRows: TeamWorkspaceEntry[]
  rowsChanged: boolean
  pinsChanged: boolean
  cacheRevision?: number | undefined
} {
  const { accountKey, jotmoId, teamRef, canonicalGroupKey, token, currentRows, currentPinRows, outcome } = input
  const groupKey = canonicalGroupKey.trim()
  const entryKey = input.groupEntryKey?.trim()
  const authKey = entryKey || groupKey
  if (!accountKey || !authKey) {
    return { accepted: false, teamRevoked: false, rows: [...currentRows], pinRows: [...currentPinRows], rowsChanged: false, pinsChanged: false }
  }
  const matcher = { ...(entryKey ? { entryKey } : {}), ...(groupKey ? { canonicalKey: groupKey } : {}) }
  const auth = getOrCreateTeamAuthority(accountKey, jotmoId, teamRef)
  const prev = auth.groups.get(authKey)
  if (token.reqSeq < auth.teamRevokedSeq || (prev && token.reqSeq < prev.seq)) {
    return { accepted: false, teamRevoked: token.reqSeq < auth.teamRevokedSeq, rows: [...currentRows], pinRows: [...currentPinRows], rowsChanged: false, pinsChanged: false }
  }
  if (outcome.kind === 'revoked' && outcome.teamWide) {
    auth.teamRevokedSeq = Math.max(auth.teamRevokedSeq, token.reqSeq)
    auth.groups.clear()
    evictTeamWorkspaceCacheEntry(accountKey, jotmoId, teamRef, input.storage)
    return { accepted: true, teamRevoked: true, rows: [], pinRows: [], rowsChanged: currentRows.length > 0, pinsChanged: currentPinRows.length > 0 }
  }

  let effectiveAction: 'replace' | 'remove' | 'redact'
  let replacementEntry: TeamWorkspaceEntry | undefined
  if (outcome.kind === 'revoked' || (outcome.kind === 'resolved' && outcome.entry === undefined)) {
    effectiveAction = 'remove'
    auth.groups.set(authKey, { seq: token.reqSeq, state: 'revoked' })
  } else if (outcome.kind === 'resolved' && outcome.entry !== undefined) {
    effectiveAction = 'replace'
    replacementEntry = preserveGroupAvatarsForEntries(
      accountKey,
      jotmoId,
      teamRef,
      [outcome.entry],
      currentRows,
      currentPinRows,
    )[0] ?? outcome.entry
    auth.groups.set(authKey, { seq: token.reqSeq, state: 'active', entry: replacementEntry })
    reconcileTeamWorkspaceEntriesAuthoritative(accountKey, jotmoId, [replacementEntry], token.startReadRevision)
  } else {
    effectiveAction = 'redact'
    const existing = currentRows.find(r => matchesWorkspaceGroup(r, matcher))
      ?? currentPinRows.find(r => matchesWorkspaceGroup(r, matcher))
    replacementEntry = existing ? redactWorkspaceEntriesOnTransientFailure([existing])[0] : undefined
    auth.groups.set(authKey, { seq: token.reqSeq, state: 'redacted', ...(replacementEntry ? { entry: replacementEntry } : {}) })
  }

  const transform = (list: readonly TeamWorkspaceEntry[]): { items: TeamWorkspaceEntry[]; changed: boolean } => {
    let changed = false
    const out: TeamWorkspaceEntry[] = []
    for (const row of list) {
      if (matchesWorkspaceGroup(row, matcher)) {
        changed = true
        if (effectiveAction === 'replace' && replacementEntry) out.push(replacementEntry)
        else if (effectiveAction === 'redact') out.push(redactWorkspaceEntriesOnTransientFailure([row])[0]!)
      } else {
        out.push(row)
      }
    }
    return { items: changed ? out : [...list], changed }
  }

  const nextRows = transform(currentRows)
  const nextPins = transform(currentPinRows)
  const cacheRevision = updateSingleTeamWorkspaceCacheGroup(
    accountKey,
    jotmoId,
    teamRef,
    matcher,
    effectiveAction === 'remove' ? undefined : replacementEntry,
    { silent: true, storage: input.storage },
  )
  return {
    accepted: true,
    teamRevoked: false,
    rows: nextRows.items,
    pinRows: nextPins.items,
    rowsChanged: nextRows.changed,
    pinsChanged: nextPins.changed,
    cacheRevision,
  }
}

export function teamWorkspaceCacheGeneration(accountKey: string): number {
  return accounts.get(accountKey)?.generation ?? globalGeneration
}

function sanitizeRowForPersistence(row: TeamWorkspaceEntry): TeamWorkspaceEntry | undefined {
  if (!row || typeof row !== 'object' || typeof row.key !== 'string' || !row.key) return undefined
  if (row.kind === 'group') {
    if (!row.source || typeof row.source.sourceRef !== 'string' || !row.source.sourceRef) return undefined
    const source = row.source.privacyLocked === true
      ? stripPrivacyLockedChatPreview(row.source)
      : row.source
    return { ...row, source }
  }
  if (row.kind === 'customer') {
    if (!row.conversation || typeof row.conversation.key !== 'string' || !row.conversation.key) return undefined
    const conv = row.conversation
    if (conv.preview && conv.preview.status !== 'available') {
      const { preview: _stripped, ...rest } = conv
      return { ...row, conversation: rest }
    }
    return row
  }
  return undefined
}

function readPersistedAccount(accountKey: string, storage?: Storage): Record<string, PersistedTeamSnapshot> {
  const target = storageOrUndefined(storage)
  if (!target || !accountKey) return {}
  try {
    const raw = target.getItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${accountKey}`)
    if (!raw || raw.length > MAX_PERSISTED_BYTES) return {}
    const parsed = JSON.parse(raw) as Partial<PersistedAccountPayload>
    if (parsed.version !== 1 || parsed.accountKey !== accountKey || !parsed.teams || typeof parsed.teams !== 'object') {
      return {}
    }
    const now = Date.now()
    const valid: Record<string, PersistedTeamSnapshot> = {}
    for (const [key, snap] of Object.entries(parsed.teams)) {
      if (!key.startsWith('jotmo:') || !snap || typeof snap !== 'object') continue
      if (typeof snap.savedAt !== 'number' || !Number.isFinite(snap.savedAt) || now - snap.savedAt > TEAM_WORKSPACE_PERSIST_TTL_MS || snap.savedAt > now + 60_000) {
        continue
      }
      if (!Array.isArray(snap.rows) || typeof snap.complete !== 'boolean' || typeof snap.teamRef !== 'string') continue
      const sanitizedRows = snap.rows.slice(0, MAX_PERSISTED_ITEMS_PER_TEAM)
        .map(sanitizeRowForPersistence)
        .filter((item): item is TeamWorkspaceEntry => item !== undefined)
      valid[key] = {
        rows: sanitizedRows,
        complete: snap.complete,
        unavailableSources: Array.isArray(snap.unavailableSources) ? snap.unavailableSources.filter((s): s is string => typeof s === 'string') : [],
        teamRef: snap.teamRef,
        savedAt: snap.savedAt,
      }
    }
    return valid
  } catch {
    return {}
  }
}

function writePersistedAccount(accountKey: string, teams: Record<string, PersistedTeamSnapshot>, storage?: Storage): void {
  const target = storageOrUndefined(storage)
  if (!target || !accountKey) return
  let entries = Object.entries(teams)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, MAX_TEAMS_PER_ACCOUNT)
  if (entries.length === 0) {
    try { target.removeItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${accountKey}`) } catch { /* optional */ }
    return
  }
  try {
    while (entries.length > 0) {
      const payload: PersistedAccountPayload = {
        version: 1,
        accountKey,
        teams: Object.fromEntries(entries),
      }
      const serialized = JSON.stringify(payload)
      if (serialized.length <= MAX_PERSISTED_BYTES) {
        target.setItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${accountKey}`, serialized)
        return
      }
      entries = entries.slice(0, entries.length - 1)
    }
    // Even a single team exceeded MAX_PERSISTED_BYTES: remove stale persisted payload rather than leaving outdated data.
    target.removeItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${accountKey}`)
  } catch { /* Browser storage is an optional acceleration layer. */ }
}

export function subscribeTeamWorkspaceCache(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  listener: () => void,
): () => void {
  const { key } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const scope = listenerScopeKey(accountKey, key)
  let set = listeners.get(scope)
  if (!set) {
    set = new Set()
    listeners.set(scope, set)
  }
  set.add(listener)
  return () => {
    set?.delete(listener)
    if (set?.size === 0) listeners.delete(scope)
  }
}

export function readTeamWorkspaceCache(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  storage?: Storage,
): TeamWorkspaceCacheEntry | undefined {
  if (!accountKey) return undefined
  const { key, stable } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const bucket = accounts.get(accountKey)
  const existing = bucket?.entries.get(key)
  if (existing) {
    // Refresh LRU order.
    bucket!.entries.delete(key)
    bucket!.entries.set(key, existing)
    return existing
  }
  if (!stable) return undefined
  const persisted = readPersistedAccount(accountKey, storage)[key]
  if (!persisted) return undefined
  // Persisted snapshots never reuse stale pagination cursors (`hasMore: false`) and always
  // revalidate silently in the background (`fromPersisted: true, dirty: true`).
  const hydrated: TeamWorkspaceCacheEntry = {
    rows: persisted.rows,
    page: {
      items: persisted.rows,
      hasMore: false,
      complete: persisted.complete,
      resetRequired: false,
      unavailableSources: persisted.unavailableSources,
    },
    pinRows: [],
    invites: [],
    teamRef: persisted.teamRef,
    fetchedAt: persisted.savedAt,
    revision: ++globalCacheRevision,
    dirty: true,
    fromPersisted: true,
    source: 'foreground',
  }
  const targetBucket = getOrCreateAccount(accountKey)
  targetBucket.entries.set(key, hydrated)
  if (targetBucket.entries.size > MAX_TEAMS_PER_ACCOUNT) {
    const oldest = targetBucket.entries.keys().next().value
    if (oldest !== undefined && oldest !== key) targetBucket.entries.delete(oldest)
  }
  return hydrated
}

export function isTeamWorkspaceCacheFresh(
  entry: TeamWorkspaceCacheEntry | undefined,
  teamRef: string,
  now = Date.now(),
): boolean {
  if (!entry) return false
  if (entry.fromPersisted || entry.dirty) return false
  if (!entry.page.complete || entry.page.resetRequired) return false
  if (entry.teamRef !== teamRef) return false
  return now - entry.fetchedAt < TEAM_WORKSPACE_FRESH_MS
}

export function writeTeamWorkspaceCache(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  data: {
    rows: TeamWorkspaceEntry[]
    page: TeamWorkspacePage
    pinRows?: TeamWorkspaceEntry[]
    invites?: TeamGroupInvite[]
    fetchedAt?: number
    source?: 'foreground' | 'prewarm'
  },
  expectedGeneration?: number,
  storage?: Storage,
): boolean {
  if (!accountKey) return false
  const currentGen = teamWorkspaceCacheGeneration(accountKey)
  if (expectedGeneration !== undefined && expectedGeneration !== currentGen) return false
  const { key, stable } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const bucket = getOrCreateAccount(accountKey)
  if (expectedGeneration !== undefined && expectedGeneration !== bucket.generation) return false
  const previous = bucket.entries.get(key)
  const source = data.source ?? 'foreground'
  // Never let a background first-page prewarm overwrite a live foreground cache (including a dirty multi-page window).
  if (source === 'prewarm' && previous && !previous.fromPersisted && previous.source === 'foreground' && (!previous.dirty || previous.rows.length > data.rows.length)) {
    return false
  }
  const now = data.fetchedAt ?? Date.now()
  const preservedRows = !data.page.resetRequired && previous
    ? mergeTeamWorkspaceGroupAvatars(previous.rows, data.rows)
    : data.rows
  const normalizedPage: TeamWorkspacePage = { ...data.page, items: preservedRows }
  const entry: TeamWorkspaceCacheEntry = {
    rows: preservedRows,
    page: normalizedPage,
    pinRows: data.pinRows ?? previous?.pinRows ?? [],
    invites: data.invites ?? previous?.invites ?? [],
    teamRef,
    fetchedAt: now,
    revision: ++globalCacheRevision,
    dirty: false,
    fromPersisted: false,
    source,
  }
  bucket.entries.delete(key)
  bucket.entries.set(key, entry)
  if (bucket.entries.size > MAX_TEAMS_PER_ACCOUNT) {
    const oldest = bucket.entries.keys().next().value
    if (oldest !== undefined && oldest !== key) bucket.entries.delete(oldest)
  }
  // Only persist authoritative, complete snapshots with a stable jotmoId to L2 (confirmed state only, never optimistic).
  if (stable && data.page.complete && !data.page.resetRequired) {
    const persisted = readPersistedAccount(accountKey, storage)
    persisted[key] = {
      rows: preservedRows.slice(0, MAX_PERSISTED_ITEMS_PER_TEAM)
        .map(row => projectTeamWorkspaceEntry(accountKey, row, { teamJotmoId: jotmoId, includeOptimistic: false }))
        .map(sanitizeRowForPersistence)
        .filter((item): item is TeamWorkspaceEntry => item !== undefined),
      complete: true,
      unavailableSources: [],
      teamRef,
      savedAt: now,
    }
    writePersistedAccount(accountKey, persisted, storage)
  }
  notify(accountKey, key)
  return true
}

export function updateTeamWorkspaceCachePins(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  pinRows: TeamWorkspaceEntry[],
): void {
  const { key } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const entry = accounts.get(accountKey)?.entries.get(key)
  if (!entry) return
  entry.pinRows = pinRows
  entry.revision = ++globalCacheRevision
}

export function updateTeamWorkspaceCacheInvites(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  invites: TeamGroupInvite[],
): void {
  const { key } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const entry = accounts.get(accountKey)?.entries.get(key)
  if (!entry) return
  entry.invites = invites
}

export function hasCachedTeamWorkspaceGroup(
  accountKey: string,
  canonicalGroupKey: string | undefined,
): boolean {
  const key = canonicalGroupKey?.trim()
  if (!accountKey || !key) return false
  const bucket = accounts.get(accountKey)
  if (!bucket) return false
  for (const entry of bucket.entries.values()) {
    if (entry.rows.some(row => row.kind === 'group' && teamGroupCanonicalKey(row.source) === key)) return true
    if (entry.pinRows.some(row => row.kind === 'group' && teamGroupCanonicalKey(row.source) === key)) return true
  }
  return false
}

/**
 * In-place authoritative update (or revocation removal when `replacement === undefined`)
 * for a single group entry inside one team's workspace cache.
 * Preserves multi-page rows/pagination cursors and persists only confirmed state (`includeOptimistic: false`).
 */
export function updateSingleTeamWorkspaceCacheGroup(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  target: string | { entryKey?: string | undefined; canonicalKey?: string | undefined } | undefined,
  replacement: TeamWorkspaceEntry | undefined,
  options?: { silent?: boolean | undefined; storage?: Storage | undefined },
): number | undefined {
  const matcher = typeof target === 'string' ? { canonicalKey: target.trim() } : {
    entryKey: target?.entryKey?.trim(),
    canonicalKey: target?.canonicalKey?.trim(),
  }
  if (!accountKey || (!matcher.entryKey && !matcher.canonicalKey)) return undefined
  const { key, stable } = stableTeamWorkspaceKey(jotmoId, teamRef)
  const entry = accounts.get(accountKey)?.entries.get(key)

  let rowsChanged = false
  let pinsChanged = false
  if (entry) {
    const nextRows: TeamWorkspaceEntry[] = []
    for (const row of entry.rows) {
      if (matchesWorkspaceGroup(row, matcher)) {
        rowsChanged = true
        if (replacement !== undefined) nextRows.push(replacement)
      } else {
        nextRows.push(row)
      }
    }

    const nextPins: TeamWorkspaceEntry[] = []
    for (const row of entry.pinRows) {
      if (matchesWorkspaceGroup(row, matcher)) {
        pinsChanged = true
        if (replacement !== undefined) nextPins.push(replacement)
      } else {
        nextPins.push(row)
      }
    }

    if (rowsChanged) {
      entry.rows = nextRows
      entry.page = { ...entry.page, items: nextRows }
    }
    if (pinsChanged) {
      entry.pinRows = nextPins
    }
    if (rowsChanged || pinsChanged) {
      entry.revision = ++globalCacheRevision
    }
  }

  if (stable) {
    if (entry && rowsChanged && entry.page.complete && !entry.page.resetRequired) {
      const persisted = readPersistedAccount(accountKey, options?.storage)
      if (key in persisted) {
        persisted[key] = {
          rows: entry.rows.slice(0, MAX_PERSISTED_ITEMS_PER_TEAM)
            .map(row => projectTeamWorkspaceEntry(accountKey, row, { teamJotmoId: jotmoId, includeOptimistic: false }))
            .map(sanitizeRowForPersistence)
            .filter((item): item is TeamWorkspaceEntry => item !== undefined),
          complete: true,
          unavailableSources: [],
          teamRef: entry.teamRef,
          savedAt: entry.fetchedAt,
        }
        writePersistedAccount(accountKey, persisted, options?.storage)
      }
    } else if (replacement === undefined) {
      // Ensure revoked groups are purged from L2 localStorage even if L1 did not hold them in `rows`.
      const persisted = readPersistedAccount(accountKey, options?.storage)
      const snap = persisted[key]
      if (snap) {
        const pruned = snap.rows.filter(row => !matchesWorkspaceGroup(row, matcher))
        if (pruned.length !== snap.rows.length) {
          persisted[key] = { ...snap, rows: pruned }
          writePersistedAccount(accountKey, persisted, options?.storage)
        }
      }
    }
  }

  if (!entry || (!rowsChanged && !pinsChanged)) return undefined
  if (options?.silent !== true) notify(accountKey, key)
  return entry.revision
}

/**
 * Persist confirmed-only (`includeOptimistic: false`) read projections for a batch of canonical
 * groups into existing L2 localStorage team snapshots in a single storage read/write pass.
 */
export function syncPersistedTeamWorkspaceGroupsRead(
  accountKey: string,
  canonicalGroupKeys: readonly string[],
  storage?: Storage,
): void {
  if (!accountKey || canonicalGroupKeys.length === 0) return
  const keySet = new Set(canonicalGroupKeys.map(k => k.trim()).filter(Boolean))
  if (keySet.size === 0) return
  const persisted = readPersistedAccount(accountKey, storage)
  let changed = false
  for (const [teamKey, snap] of Object.entries(persisted)) {
    const teamJotmoId = teamKey.startsWith('jotmo:') ? teamKey.slice('jotmo:'.length) : undefined
    let snapChanged = false
    const nextRows = snap.rows.map(row => {
      if (row.kind !== 'group' || !keySet.has(teamGroupCanonicalKey(row.source))) return row
      const projected = projectTeamWorkspaceEntry(accountKey, row, { teamJotmoId, includeOptimistic: false })
      if (projected !== row) snapChanged = true
      return projected
    })
    if (!snapChanged) continue
    persisted[teamKey] = {
      ...snap,
      rows: nextRows
        .map(sanitizeRowForPersistence)
        .filter((item): item is TeamWorkspaceEntry => item !== undefined),
    }
    changed = true
  }
  if (changed) writePersistedAccount(accountKey, persisted, storage)
}

export function syncPersistedTeamWorkspaceGroupRead(
  accountKey: string,
  canonicalGroupKey: string | undefined,
  storage?: Storage,
): void {
  const groupKey = canonicalGroupKey?.trim()
  if (!accountKey || !groupKey) return
  syncPersistedTeamWorkspaceGroupsRead(accountKey, [groupKey], storage)
}

export function markTeamWorkspaceCacheDirty(
  accountKey: string,
  canonicalGroupKey?: string,
  options?: { readOnly?: boolean | undefined },
): void {
  if (!accountKey) return
  const bucket = accounts.get(accountKey)
  const key = canonicalGroupKey?.trim()
  if (options?.readOnly === true && key) {
    if (!bucket) return
    // Read-only invalidation marks matching teams dirty for background freshness without bumping
    // structural account generation so concurrent multi-page loads are never fenced out of L1 cache.
    for (const entry of bucket.entries.values()) {
      const hasGroup = entry.rows.some(row => row.kind === 'group' && teamGroupCanonicalKey(row.source) === key)
        || entry.pinRows.some(row => row.kind === 'group' && teamGroupCanonicalKey(row.source) === key)
      if (hasGroup) {
        entry.dirty = true
      }
    }
    return
  }
  globalGeneration += 1
  if (!bucket) return
  // Bump account generation so any pre-SSE in-flight load/prewarm cannot overwrite dirty=false
  // with stale data, and invalidate all cached teams for this account because a group can span
  // or newly join multiple teams under the same user (background revalidation is silent).
  bucket.generation = globalGeneration
  for (const entry of bucket.entries.values()) {
    entry.dirty = true
  }
}

export function evictTeamWorkspaceCacheEntry(
  accountKey: string,
  jotmoId: string | undefined,
  teamRef: string,
  storage?: Storage,
): void {
  if (!accountKey) return
  const { key, stable } = stableTeamWorkspaceKey(jotmoId, teamRef)
  // Bump account generation so any in-flight prewarm/load started before eviction/revocation
  // is fenced out and cannot write revoked group rows back into L1 or L2.
  globalGeneration += 1
  const bucket = getOrCreateAccount(accountKey)
  bucket.generation = globalGeneration
  bucket.entries.delete(key)
  const auth = bucket.authorityByTeam.get(key)
  const revokeSeq = ++globalAuthoritySeq
  if (auth) {
    auth.teamRevokedSeq = Math.max(auth.teamRevokedSeq, revokeSeq)
    auth.lastForegroundSeq = Math.max(auth.lastForegroundSeq, revokeSeq)
    auth.groups.clear()
  } else {
    bucket.authorityByTeam.set(key, { teamRevokedSeq: revokeSeq, lastForegroundSeq: revokeSeq, groups: new Map() })
  }
  prewarmInFlight.delete(listenerScopeKey(accountKey, key))
  if (stable) {
    const target = storageOrUndefined(storage)
    const storageKey = `${TEAM_WORKSPACE_CACHE_PREFIX}${accountKey}`
    const persisted = readPersistedAccount(accountKey, storage)
    if (key in persisted) {
      delete persisted[key]
      writePersistedAccount(accountKey, persisted, storage)
    } else if (Object.keys(persisted).length === 0 && target) {
      // If persisted storage was corrupt or oversized (readPersistedAccount returned {}), purge it cleanly.
      try { if (target.getItem(storageKey) !== null) target.removeItem(storageKey) } catch { /* optional */ }
    }
  }
  notify(accountKey, key)
}

export function clearTeamWorkspaceCache(
  accountKey: string,
  options?: { clearPersisted?: boolean | undefined; storage?: Storage | undefined },
): void {
  if (!accountKey) return
  globalGeneration += 1
  clearTeamGroupReadState(accountKey)
  const bucket = accounts.get(accountKey)
  if (bucket) {
    bucket.generation = globalGeneration
    bucket.entries.clear()
  }
  accounts.delete(accountKey)
  for (const flightKey of [...prewarmInFlight]) {
    if (flightKey.startsWith(`${accountKey}\u0000`)) prewarmInFlight.delete(flightKey)
  }
  if (options?.clearPersisted) {
    const target = storageOrUndefined(options.storage)
    try { target?.removeItem(`${TEAM_WORKSPACE_CACHE_PREFIX}${accountKey}`) } catch { /* optional */ }
    try { target?.removeItem(`${TEAM_FOLDERS_CACHE_PREFIX}${accountKey}`) } catch { /* optional */ }
  }
}

export function resetTeamWorkspaceCache(
  options?: { clearPersisted?: boolean | undefined; storage?: Storage | undefined },
): void {
  globalGeneration += 1
  clearTeamGroupReadState()
  accounts.clear()
  prewarmInFlight.clear()
  if (options?.clearPersisted) {
    const target = storageOrUndefined(options.storage)
    if (!target) return
    try {
      const staleKeys: string[] = []
      for (let i = 0; i < target.length; i += 1) {
        const key = target.key(i)
        if (key?.startsWith(TEAM_WORKSPACE_CACHE_PREFIX) === true || key?.startsWith(TEAM_FOLDERS_CACHE_PREFIX) === true) staleKeys.push(key)
      }
      for (const key of staleKeys) target.removeItem(key)
    } catch { /* optional */ }
  }
}

interface PersistedWorkspaceFoldersPayload {
  version: 1
  accountKey: string
  savedAt: number
  folders: TeamWorkspaceFolder[]
}

function isValidPersistedFolderGroup(raw: unknown): raw is TeamWorkspaceFolder['groups'][number] {
  if (!raw || typeof raw !== 'object') return false
  const g = raw as Record<string, unknown>
  if (typeof g.sourceKey !== 'string' || g.sourceKey === '') return false
  if (typeof g.unread !== 'number' || !Number.isFinite(g.unread) || g.unread < 0) return false
  if (typeof g.lastSeq !== 'number' || !Number.isFinite(g.lastSeq) || g.lastSeq < 0) return false
  if (g.muted !== undefined && typeof g.muted !== 'boolean') return false
  if (g.privacyLocked !== undefined && typeof g.privacyLocked !== 'boolean') return false
  if (g.effectiveUnread !== undefined && (typeof g.effectiveUnread !== 'number' || !Number.isFinite(g.effectiveUnread) || g.effectiveUnread < 0)) return false
  if (g.hasPersonalMembership !== undefined && typeof g.hasPersonalMembership !== 'boolean') return false
  if (g.ownerKind !== undefined && g.ownerKind !== 'user' && g.ownerKind !== 'team') return false
  if (g.membershipRole !== undefined && g.membershipRole !== 'owner' && g.membershipRole !== 'member') return false
  if (g.isOwnerTeam !== undefined && typeof g.isOwnerTeam !== 'boolean') return false
  return true
}

function isValidPersistedFolder(raw: unknown): raw is TeamWorkspaceFolder {
  if (!raw || typeof raw !== 'object') return false
  const f = raw as Record<string, unknown>
  const ch = f.channel as Record<string, unknown> | undefined
  if (!ch || typeof ch !== 'object' || typeof ch.jotmoId !== 'string' || ch.jotmoId === '' || typeof ch.name !== 'string') return false
  if (typeof f.activityAt !== 'number' || !Number.isFinite(f.activityAt)) return false
  if (typeof f.unread !== 'number' || !Number.isFinite(f.unread) || f.unread < 0) return false
  if (typeof f.groupCount !== 'number' || !Number.isFinite(f.groupCount) || f.groupCount < 0) return false
  if (typeof f.hasPublished !== 'boolean') return false
  if (f.preview !== undefined && typeof f.preview !== 'string') return false
  if (f.effectiveUnread !== undefined && (typeof f.effectiveUnread !== 'number' || !Number.isFinite(f.effectiveUnread) || f.effectiveUnread < 0)) return false
  if (f.hasMutedUnread !== undefined && typeof f.hasMutedUnread !== 'boolean') return false
  if (!Array.isArray(f.groups) || !f.groups.every(isValidPersistedFolderGroup)) return false
  return true
}

/**
 * Cold-start L2 persistence for sanitized TeamWorkspaceFolder summaries (omits plaintext
 * previews so privacy-locked text never lands in localStorage, while preserving owned-team
 * `sourceKey`s so frame-0 sidebar folding has zero flicker).
 */
export function readCachedTeamWorkspaceFolders(
  accountKey: string,
  storage?: Storage,
): TeamWorkspaceFolder[] | undefined {
  if (!accountKey) return undefined
  const target = storageOrUndefined(storage)
  if (!target) return undefined
  const cacheKey = `${TEAM_FOLDERS_CACHE_PREFIX}${accountKey}`
  try {
    const raw = target.getItem(cacheKey)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspaceFoldersPayload>
    if (parsed?.version !== 1 || parsed.accountKey !== accountKey || !Array.isArray(parsed.folders)) {
      target.removeItem(cacheKey)
      return undefined
    }
    if (typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > TEAM_WORKSPACE_PERSIST_TTL_MS) {
      target.removeItem(cacheKey)
      return undefined
    }
    if (!parsed.folders.every(isValidPersistedFolder)) {
      target.removeItem(cacheKey)
      return undefined
    }
    return parsed.folders
  } catch {
    try { target.removeItem(cacheKey) } catch { /* optional */ }
    return undefined
  }
}

export function writeCachedTeamWorkspaceFolders(
  accountKey: string,
  folders: readonly TeamWorkspaceFolder[],
  storage?: Storage,
): void {
  if (!accountKey) return
  const target = storageOrUndefined(storage)
  if (!target) return
  try {
    if (folders.length === 0) {
      target.removeItem(`${TEAM_FOLDERS_CACHE_PREFIX}${accountKey}`)
      return
    }
    const sanitized: TeamWorkspaceFolder[] = folders.slice(0, MAX_TEAMS_PER_ACCOUNT).map(folder => ({
      channel: folder.channel,
      activityAt: folder.activityAt,
      unread: folder.unread,
      ...(folder.effectiveUnread !== undefined ? { effectiveUnread: folder.effectiveUnread } : {}),
      ...(folder.hasMutedUnread !== undefined ? { hasMutedUnread: folder.hasMutedUnread } : {}),
      groupCount: folder.groupCount,
      hasPublished: folder.hasPublished,
      groups: folder.groups.map(group => ({
        sourceKey: group.sourceKey,
        unread: group.unread,
        lastSeq: group.lastSeq,
        ...(group.muted !== undefined ? { muted: group.muted } : {}),
        ...(group.privacyLocked !== undefined ? { privacyLocked: group.privacyLocked } : {}),
        ...(group.effectiveUnread !== undefined ? { effectiveUnread: group.effectiveUnread } : {}),
        ...(group.hasPersonalMembership !== undefined ? { hasPersonalMembership: group.hasPersonalMembership } : {}),
        ...(group.ownerKind !== undefined ? { ownerKind: group.ownerKind } : {}),
        ...(group.membershipRole !== undefined ? { membershipRole: group.membershipRole } : {}),
        ...(group.isOwnerTeam !== undefined ? { isOwnerTeam: group.isOwnerTeam } : {}),
      })),
    }))
    const payload: PersistedWorkspaceFoldersPayload = {
      version: 1,
      accountKey,
      savedAt: Date.now(),
      folders: sanitized,
    }
    const serialized = JSON.stringify(payload)
    if (serialized.length <= MAX_PERSISTED_BYTES) {
      target.setItem(`${TEAM_FOLDERS_CACHE_PREFIX}${accountKey}`, serialized)
    }
  } catch { /* optional */ }
}

/** Lazily prewarms up to Top-3 active teams that have group chats so even the first click opens in 0ms. */
export async function prewarmTeamWorkspacePages(
  accountKey: string,
  folders: readonly TeamWorkspaceFolder[],
  signal: AbortSignal,
  fetchPage: (teamRef: string, signal: AbortSignal) => Promise<TeamWorkspacePage>,
): Promise<void> {
  if (!accountKey || signal.aborted || folders.length === 0) return
  const candidates = [...folders]
    .filter(folder => folder.groupCount > 0 && typeof folder.channel?.teamRef === 'string' && folder.channel.teamRef !== '' && typeof folder.channel?.jotmoId === 'string' && folder.channel.jotmoId.trim() !== '')
    .sort((a, b) => b.activityAt - a.activityAt)
    .slice(0, PREWARM_MAX_TEAMS)
  for (const folder of candidates) {
    if (signal.aborted) return
    const jotmoId = folder.channel.jotmoId
    const teamRef = folder.channel.teamRef
    const { key } = stableTeamWorkspaceKey(jotmoId, teamRef)
    const flightKey = listenerScopeKey(accountKey, key)
    // Skip teams currently mounted in foreground (`listeners.has(flightKey)`) or already prewarming.
    if (prewarmInFlight.has(flightKey) || (listeners.get(flightKey)?.size ?? 0) > 0) continue
    const existing = readTeamWorkspaceCache(accountKey, jotmoId, teamRef)
    if (isTeamWorkspaceCacheFresh(existing, teamRef)) continue
    const token = beginTeamWorkspaceAuthorityRead(accountKey)
    prewarmInFlight.add(flightKey)
    try {
      const next = await fetchPage(teamRef, signal)
      if (signal.aborted) return
      if (!isValidTeamWorkspacePage(next)) continue
      if (next.complete && !next.resetRequired) {
        commitTeamWorkspacePageAuthority({
          accountKey,
          jotmoId,
          teamRef,
          token,
          page: next,
          existingRows: existing?.rows,
          source: 'prewarm',
        })
      }
    } catch {
      // Prewarm is strictly best-effort; foreground entry still handles errors & retries.
    } finally {
      prewarmInFlight.delete(flightKey)
    }
  }
}
