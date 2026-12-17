import type { ArkmeTimelineItem } from './types.js'
import type { ArkmeUnifiedTimelineEvent } from './unified-chat-timeline.js'

export const CHAT_MESSAGE_SYNC_SESSION_ROUTE = '/api/v1/chat/sync/session'
export const CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE = '/api/v1/chat/sync/account-diff'
export const CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE = '/api/v1/chat/sync/session-diff'

/** Public facts. Counts describe one frozen cohort, never read acknowledgements. */
export interface ArkmeMessageSyncProgress {
  accountKey: string
  cycle: number
  revision: number
  phase: 'idle' | 'discovering' | 'syncing' | 'paused' | 'unsupported'
  completed: number
  total: number
  pending: number
  terminal: number
  retryAtMillis?: number
  reason?: 'network' | 'storage' | 'authentication' | 'upstream' | 'capacity'
  /** Why the current Host pump runs; normal realtime cache maintenance need not interrupt the UI. */
  trigger?: 'realtime' | 'catchup'
}

export type ChatSyncState = 'available' | 'removed' | 'restricted' | 'pending' | 'missing'
export interface ChatSyncWork {
  id: string; revision: number; version: number; state: ChatSyncState; sequence: number; unread: boolean
  eventId?: string
  itemKey?: string
  event?: ArkmeUnifiedTimelineEvent
}
export interface ChatSyncSession {
  uid: string; kind: number; membership: number; accessible: boolean; complete: boolean
  position: Record<string, unknown>; cacheRequired: boolean; work: ChatSyncWork[]
  scope?: string; sourceKey?: string
}
export interface ChatSyncPage {
  checkpoint: string; hasMore: boolean; retry: boolean; manifest: boolean; sessions: ChatSyncSession[]
  /** Raw authorized bodies exist only between transport and Host projection. */
  bodies: Map<string, Record<string, unknown>[]>
}
export interface ChatSyncProjection {
  sourceKey: string
  reset?: 'accessible' | 'restricted' | 'recheck'
  changes: Array<{ itemKey: string; revision: number; version: number; item?: ArkmeTimelineItem }>
}
export interface ChatSyncUnreadPreview {
  uid: string; sourceKey: string; sequence: number; item: ArkmeTimelineItem
}
export type ChatAccountDiffOpType =
  | 'direct_message'
  | 'personal_deletion'
  | 'read_cursor'
  | 'session_preference'
  | 'membership_change'
  | 'mention'
export type ChatPersonalDeletionAction = 'delete' | 'restore' | 'purge'
export interface ChatAccountDiffChange {
  pts: number
  opType: ChatAccountDiffOpType
  action?: ChatPersonalDeletionAction
  chatSessionUid: string
  relationUid: string
  sequence: number
  revision: number
  eventId: string
  createdAtMs: number
}
export interface ChatAccountDiffPage {
  headAccountPts: number
  nextAccountPts: number
  firstAccountPts: number
  hasMore: boolean
  resetRequired: boolean
  bodiesRequired: boolean
  changes: ChatAccountDiffChange[]
}
export interface ChatSessionDiffChange {
  cursor: number
  relationUid: string
  sequence: number
  revision: number
  eventId: string
}
export interface ChatSessionDiffPage {
  chatSessionUid: string
  sessionKind: number
  accessible: boolean
  membershipRevision: number
  headSessionPts: number
  nextSessionPts: number
  firstSessionPts: number
  hasMore: boolean
  resetRequired: boolean
  bodiesRequired: boolean
  changes: ChatSessionDiffChange[]
}
export interface ChatSyncAccountDualTrackState {
  accountPts: number
  accountPtsReady: boolean
  pendingAccountPtsAnchor: number
  postAnchorDiffPending: boolean
  authRevision: number
}
export interface ChatSyncSessionDualTrackCursor {
  sessionPts: number
  ready: boolean
  membershipRevision: number | null
  membershipRecheckPending: boolean
  accessible: boolean | null
  authRevision: number
}
export interface ChatSyncDirectoryAccess {
  restricted: string[]
  pendingRecheck: string[]
}
export interface ChatSyncPlan {
  progress: ArkmeMessageSyncProgress; checkpoint: string; epoch: number; active: boolean
  dualTrack?: ChatSyncAccountDualTrackState
  projections?: ChatSyncProjection[]
  unreadPreviews?: ChatSyncUnreadPreview[]
  committedGroupBodies?: Record<string, string[]>
  affectedSourceKeys?: string[]
}
export interface ChatSyncBatch { uid: string; kind: number; membership: number; work: ChatSyncWork[] }
export type ChatSyncDisplayEdge = [occurredAtMillis: number, orderTie: string, eventId: string]
export interface ChatSyncLocalPage { events: ArkmeUnifiedTimelineEvent[]; before?: number; revision: number }
export type ChatSyncCommand =
  | { action: 'begin'; account: string }
  | { action: 'status'; account: string }
  | { action: 'restricted-sources'; account: string; sourceKeys: readonly string[] }
  | { action: 'directory-access'; account: string; sourceKeys: readonly string[] }
  | { action: 'resolve-uids'; account: string; sourceKeys: readonly string[] }
  | { action: 'ack'; account: string; sourceKey: string; through: number }
  | { action: 'manifest' | 'commit'; account: string; epoch: number; expectedCheckpoint: string; page: Omit<ChatSyncPage, 'bodies'>; ticket: number; now: number; scoped?: boolean }
  | { action: 'freeze' | 'finish'; account: string; epoch: number }
  | { action: 'pending'; account: string; epoch: number; now: number; limit: number; uid?: string }
  | { action: 'ranges'; account: string; epoch: number; uid?: string }
  | { action: 'stage-account-anchor'; account: string; epoch: number; anchorHead: number; rebuildBaseline: boolean }
  | {
    action: 'commit-account-diff'
    account: string
    epoch: number
    expectedAccountPts: number
    expectedAccountPtsReady: boolean
    page: ChatAccountDiffPage
    resolved: Record<string, { scope: string; sourceKey: string }>
    workIds: Record<string, { eventId: string; itemKey: string }>
    ticket: number
    now: number
  }
  | { action: 'session-cursor'; account: string; uid: string }
  | { action: 'pending-rechecks'; account: string; limit: number }
  | {
    action: 'resolve-recheck'
    account: string
    epoch: number
    uid: string
    scope: string
    sourceKey: string
    accessible: boolean
    expectedAuthRevision: number
    ticket: number
  }
  | {
    action: 'commit-session-diff'
    account: string
    epoch: number
    expectedCursor: ChatSyncSessionDualTrackCursor
    page: ChatSessionDiffPage
    scope: string
    sourceKey: string
    workIds: Record<string, { eventId: string; itemKey: string }>
    ticket: number
    now: number
  }
  | {
    action: 'commit-session-anchor'
    account: string
    epoch: number
    uid: string
    scope: string
    sourceKey: string
    sessionKind: number
    headSessionPts: number
    membershipRevision: number
    expectedSessionPts: number
    expectedMembershipRevision: number | null
    expectedAuthRevision: number
    clearRecheck?: boolean
    ticket: number
  }
  | { action: 'read'; scope: string; anchorId?: string; limit: number; before?: number; excludeWindowRevision?: number; displayBefore?: true | ChatSyncDisplayEdge }

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid message sync object')
  return value as Record<string, unknown>
}
const integer = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error('Invalid message sync number')
  return Number(value)
}
const text = (value: unknown, max = 256): string => {
  if (typeof value !== 'string' || !value || value.length > max) throw new Error('Invalid message sync identity')
  return value
}
const bool = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw new Error('Invalid message sync flag')
  return value
}
const optionalText = (value: unknown, max = 256): string => {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid message sync identity')
  return value
}
const optionalInteger = (value: unknown): number => {
  if (value === undefined || value === null) return 0
  return integer(value)
}
const optionalBool = (value: unknown): boolean => {
  if (value === undefined || value === null) return false
  return bool(value)
}

const ACCOUNT_DIFF_OP_TYPES = new Set<ChatAccountDiffOpType>([
  'direct_message', 'personal_deletion', 'read_cursor', 'session_preference', 'membership_change', 'mention',
])
const PERSONAL_DELETION_ACTIONS = new Set<ChatPersonalDeletionAction>(['delete', 'restore', 'purge'])

export function parseChatAccountDiffPage(raw: unknown): ChatAccountDiffPage {
  const data = object(raw)
  const headAccountPts = integer(data.head_account_pts)
  const nextAccountPts = integer(data.next_account_pts)
  const firstAccountPts = optionalInteger(data.first_account_pts)
  const hasMore = bool(data.has_more)
  const resetRequired = bool(data.reset_required)
  const bodiesRequired = optionalBool(data.bodies_required)
  const rows = data.changes
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Invalid message sync account-diff page')
  const changes: ChatAccountDiffChange[] = []
  for (const rawRow of rows) {
    const row = object(rawRow)
    const pts = integer(row.pts)
    if (pts <= 0) throw new Error('Invalid message sync account-diff pts')
    const opRaw = text(row.op_type, 64)
    const chatSessionUid = text(row.chat_session_uid, 256)
    const eventId = text(row.event_id, 512)
    // Forward-compatible: ignore unknown future op_type values without breaking account-diff drain.
    if (!ACCOUNT_DIFF_OP_TYPES.has(opRaw as ChatAccountDiffOpType)) continue
    const relationUid = optionalText(row.rel_uid, 256)
    let action: ChatPersonalDeletionAction | undefined
    if (row.action !== undefined && row.action !== null) {
      if (typeof row.action !== 'string') throw new Error('Invalid message sync account-diff action')
      if (row.action !== '') {
        if (!PERSONAL_DELETION_ACTIONS.has(row.action as ChatPersonalDeletionAction)) continue
        action = row.action as ChatPersonalDeletionAction
      }
    }
    changes.push({
      pts,
      opType: opRaw as ChatAccountDiffOpType,
      ...(action ? { action } : {}),
      chatSessionUid,
      relationUid,
      sequence: optionalInteger(row.seq),
      revision: optionalInteger(row.revision),
      eventId,
      createdAtMs: optionalInteger(row.created_at_ms),
    })
  }
  return { headAccountPts, nextAccountPts, firstAccountPts, hasMore, resetRequired, bodiesRequired, changes }
}

export function parseChatSessionDiffPage(raw: unknown): ChatSessionDiffPage {
  const data = object(raw)
  const chatSessionUid = text(data.chat_session_uid, 256)
  const accessible = bool(data.accessible)
  const membershipRevision = integer(data.membership_revision)
  const headSessionPts = integer(data.head_session_pts)
  const nextSessionPts = integer(data.next_session_pts)
  const firstSessionPts = optionalInteger(data.first_session_pts)
  const hasMore = bool(data.has_more)
  const resetRequired = bool(data.reset_required)
  const bodiesRequired = optionalBool(data.bodies_required)
  const sessionKind = optionalInteger(data.session_kind)
  if (accessible && sessionKind !== 0 && ![1, 2, 3].includes(sessionKind)) throw new Error('Invalid message sync session kind')
  const rows = data.changes
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Invalid message sync session-diff page')
  const changes: ChatSessionDiffChange[] = []
  for (const rawRow of rows) {
    const row = object(rawRow)
    changes.push({
      cursor: integer(row.cursor),
      relationUid: text(row.rel_uid, 256),
      sequence: integer(row.seq),
      revision: integer(row.revision),
      eventId: optionalText(row.event_id, 512),
    })
  }
  return {
    chatSessionUid,
    sessionKind,
    accessible,
    membershipRevision,
    headSessionPts,
    nextSessionPts,
    firstSessionPts,
    hasMore,
    resetRequired,
    bodiesRequired,
    changes,
  }
}

export function parseChatSyncPage(raw: unknown, manifest: boolean): ChatSyncPage {
  const data = object(raw)
  if ((data.manifest_only === true) !== manifest || !Array.isArray(data.sessions) || data.sessions.length > 50) throw new Error('Invalid message sync page')
  const checkpoint = manifest ? text(data.checkpoint, 2 * 1024 * 1024) : optionalText(data.checkpoint, 2 * 1024 * 1024)
  const page: ChatSyncPage = { checkpoint, hasMore: bool(data.has_more), retry: bool(data.retry), manifest, sessions: [], bodies: new Map() }
  const seen = new Set<string>(); let count = 0
  for (const rawSession of data.sessions) {
    const value = object(rawSession), position = object(value.position)
    const uid = text(value.chat_session_uid), accessible = bool(value.accessible)
    if (seen.has(uid)) throw new Error('Duplicate message sync session')
    seen.add(uid)
    const kind = integer(value.session_kind), membership = integer(value.membership_version)
    if (accessible && ![1, 2, 3].includes(kind)) throw new Error('Invalid message sync session kind')
    integer(position.cursor); bool(position.initialized)
    const cacheRequired = value.cache_required === true
    if (value.cache_required !== undefined) bool(value.cache_required)
    if (cacheRequired && (!manifest || !accessible || value.complete !== false || position.initialized !== false || !page.hasMore)) throw new Error('Invalid message sync cache recovery')
    const rows = manifest ? value.manifest ?? [] : value.items
    if (!Array.isArray(rows) || (!accessible || cacheRequired) && rows.length) throw new Error('Invalid message sync identities')
    count += rows.length
    if (count > (manifest ? 1000 : 100)) throw new Error('Message sync page exceeds capacity')
    const ids = new Set<string>()
    const work = rows.map(rawWork => {
      const item = object(rawWork), id = text(item.rel_uid), state = item.state as ChatSyncState
      if (ids.has(id) || !['available', 'removed', 'restricted', 'pending', 'missing'].includes(state)) throw new Error('Invalid message sync work')
      ids.add(id)
      if (!manifest && state === 'available' && (!item.relation || !item.record || object(item.relation).rel_uid !== id)) throw new Error('Missing message sync body')
      return { id, state, revision: integer(item.revision), version: integer(item.record_version),
        sequence: integer(item.seq ?? (item.relation ? object(item.relation).seq : 0) ?? 0), unread: bool(item.unread ?? true) }
    })
    page.sessions.push({ uid, kind, membership, accessible, complete: bool(value.complete), position, cacheRequired, work })
    if (!manifest) page.bodies.set(uid, rows.map(object))
  }
  return page
}
