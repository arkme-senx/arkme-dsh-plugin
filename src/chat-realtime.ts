// PARITY_SPEC: docs/feature-parity/desktop-proxy-im-latency.md (跨端对齐必读：高延迟/全局代理下的传输连接复用、SSE续传与未读即时消除约定)
import type { ArkmeSessionCredentials } from './keychain-store.js'
import type { ArkmeChatRealtimeState } from './types.js'
import { ARKME_RUNTIME_INSTANCE_ID } from './runtime-instance.js'

export const ARKME_CHAT_SSE_PATH = '/api/v1/sse/chat/noty'
export const ARKME_RUNTIME_INSTANCE_ID_HEADER = 'X-Jotmo-Runtime-Instance-Id'
export const ARKME_SSE_IDENTITY_VERSION_HEADER = 'X-Jotmo-SSE-Identity-Version'
export const ARKME_SSE_IDENTITY_VERSION = '2'
export const ARKME_SSE_RESUME_VERSION_HEADER = 'X-Jotmo-SSE-Resume-Version'
export const ARKME_SSE_RESUMED_HEADER = 'X-Jotmo-SSE-Resumed'
export const ARKME_SSE_CURSOR_HEADER = 'X-Jotmo-SSE-Cursor'
export const ARKME_SSE_LAST_EVENT_ID_HEADER = 'Last-Event-ID'
export const ARKME_TEAM_HINT_VERSION_HEADER = 'X-Jotmo-Team-Hint-Version'
export const ARKME_RECALL_POLICY_VERSION_HEADER = 'X-Jotmo-Recall-Policy-Version'
export const ARKME_CHAT_RECEIVE_BIZ_TYPE = 17
export const ARKME_CHAT_READ_CURSOR_ADVANCED_BIZ_TYPE = 18
export const ARKME_CHAT_POLICY_UPDATED_BIZ_TYPE = 19
export const ARKME_CHAT_TIMELINE_CHANGED_BIZ_TYPE = 20
export const ARKME_CHAT_MESSAGE_PREPARING_BIZ_TYPE = 21
export const ARKME_CHAT_THOUGHT_CHANGED_BIZ_TYPE = 23
export const ARKME_PROJECTION_INVALIDATED_BIZ_TYPE = 25
export const ARKME_CONVERSATION_LIST_PREFERENCE_UPDATED_BIZ_TYPE = 26
export const ARKME_MEMBER_JOINED_BIZ_TYPE = 24
export const ARKME_MEMBER_EVENT_CREATED_BIZ_TYPE = 27

export interface ArkmeMemberInvalidationHint {
  joinAtMillis?: number
  eventUid: string
  chatSessionUid: string
  eventAtMillis: number
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_INACTIVITY_TIMEOUT_MS = 75_000
// Allow jotmo-im's 10m graceful `event: rotate` with rotateCursor to finish before client safety abort.
const DEFAULT_LEASE_DURATION_MS = 10 * 60_000 + 15_000
const DEFAULT_IDLE_POLL_MS = 2_000
const DEFAULT_RETRY_BASE_MS = 1_000
const DEFAULT_MAX_RETRY_MS = 15_000
const DEFAULT_STABLE_CONNECTION_MS = 30_000
const MAX_SEEN_EVENTS = 256

type FetchLike = typeof fetch

export interface ArkmeChatReceiveHint {
  eventUid: string
  chatSessionUid: string
  relationUid: string
  latestSequence: number
  senderUserId: number
  eventAtMillis: number
}

export interface ArkmeProjectionInvalidatedHint {
  eventUid: string
  projection: string
  eventAtMillis: number
}

export interface ArkmeConversationListPreferenceUpdatedHint {
  eventUid: string
  userId: number
  items: Array<{ entityKind: 1 | 2; entityUid: string; revision: number }>
  acceptedAtMillis: number
  sourceClientId: number
}

export interface ArkmeChatPolicyUpdatedHint {
  eventUid: string
  chatSessionUid: string
  userId: number
  pinState: 1 | 2
  policyUpdateAtMillis: number
  eventAtMillis: number
}

export interface ArkmeChatReadCursorAdvancedHint {
  eventUid: string
  chatSessionUid: string
  readerUserId: number
  readSequence: number
  readAtMillis: number
  eventAtMillis: number
}

export interface ArkmeChatTimelineChangedHint {
  eventUid: string
  chatSessionUid: string
  relationUid: string
  latestSequence: number
  actorUserId: number
  changeKind: 'deleted' | 'recovered' | 'reedited' | 'extended'
  changeVersion: number
  relationTerminal: boolean
  eventAtMillis: number
}

export interface ArkmeChatMessagePreparingHint {
  eventUid: string
  chatSessionUid: string
  actorUserId: number
  prepareAtMillis: number
  expireAtMillis: number
  preparingState: 1 | 2
  stateVersion: number
  eventAtMillis: number
  sourceClientId: number
}

export interface ArkmeChatThoughtChangedHint {
  eventUid: string
  chatSessionUid: string
  relationUid: string
  scene: number
  status: number
  generation: number
  eventAtMillis: number
}

export interface ArkmeChatRealtimeNotice {
  state: ArkmeChatRealtimeState
  teamPublication?: ArkmeTeamPublicationHint
  teamReceiptOnly?: boolean
  teamChange?: ArkmeTeamChangeHint
  teamEventAtMillis?: number
  cause: 'team-message-published' | 'team-invalidation' | 'reconcile' | 'disconnected' | 'chat-hint' | 'projection-invalidation' | 'conversation-list-preference-invalidation' | 'chat-policy-invalidation' | 'local'
  hint?: ArkmeChatReceiveHint
  policyUpdated?: ArkmeChatPolicyUpdatedHint
  readCursorAdvanced?: ArkmeChatReadCursorAdvancedHint
  thoughtChanged?: ArkmeChatThoughtChangedHint
  timelineChanged?: ArkmeChatTimelineChangedHint
  messagePreparing?: ArkmeChatMessagePreparingHint
  /** Host-only receiving connection evidence; never project these fields to Browser. */
  connectionUserId?: number
  connectionSignal?: AbortSignal
  connectionStartedAtMillis?: number
  /** True when jotmo-im confirmed gapless resume via X-Jotmo-SSE-Resumed: 1. */
  resumed?: boolean
  projectionInvalidation?: ArkmeProjectionInvalidatedHint
  conversationListPreferenceUpdated?: ArkmeConversationListPreferenceUpdatedHint
  memberJoined?: ArkmeMemberInvalidationHint
  memberEvent?: ArkmeMemberInvalidationHint
}

export interface ArkmeChatRealtimeRuntimeOptions {
  imBaseUrl: string
  /** Reuse authentication, cancellation and retry ownership for Intelligent receive-only streams. */
  receiveStream?: { path: string; onLine(line: string, userId: number, signal: AbortSignal): void }
  readSession(): Promise<ArkmeSessionCredentials | undefined>
  refreshSession?(session: ArkmeSessionCredentials): Promise<ArkmeSessionCredentials | undefined>
  fetchImpl?: FetchLike
  connectTimeoutMs?: number
  inactivityTimeoutMs?: number
  leaseDurationMs?: number
  idlePollMs?: number
  retryBaseMs?: number
  maxRetryMs?: number
  stableConnectionMs?: number
  random?: () => number
  now?: () => number
  diagnostic?(
    event: 'sse_disconnected' | 'reconnect_attempt' | 'sse_identity_capability',
    details: { connectionGeneration: number, identityVersion?: string },
  ): void
}

class ArkmeChatRealtimeAuthError extends Error {}

class ArkmeChatRealtimeRetryAfterError extends Error {
  constructor(readonly retryAfterMillis: number) {
    super('chat SSE capacity retry requested')
    this.name = 'ArkmeChatRealtimeRetryAfterError'
  }
}

function capacityRetryAfterMillis(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined
  const seconds = Number(value.trim())
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(60_000, Math.round(seconds * 1_000))
    : undefined
}

function positiveInteger(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function decodeDataLine(line: string): Record<string, unknown> | undefined {
  const normalized = line.trimStart()
  if (!normalized.startsWith('data:')) return undefined
  const payload = normalized.slice('data:'.length).trim()
  if (payload === '') return undefined
  let value: unknown
  try { value = JSON.parse(payload) }
  catch { return undefined }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

export const ARKME_TEAM_NOTIFICATION_BIZ_TYPE = 28
export interface ArkmeTeamChangeHint { kind:string; groupUid?:string;messageUid?:string; conversationUid?:string; messageRevision?:number; sequence?:number; conversationRevision?:number }
export interface ArkmeTeamPublicationHint { eventUid:string;conversationUid:string;messageUid:string;seq:number;publishedAt:number;expiresAt:number }
const TEAM_NOTIFICATION_ALLOWED_KEYS = new Set([
  't', 'event_uid', 'kind', 'team_id', 'conversation_uid', 'message_uid', 'revision',
  'event_at', 'seq', 'published_at', 'expires_at', 'message_revision', 'reconcile',
  'chat_session_uid', 'principal_id', 'source_client_id', 'schema_version', 'version',
])
const TEAM_NOTIFICATION_FORBIDDEN_KEYS = new Set([
  'text_content', 'record', 'record_body', 'record_uid', 'payload', 'receiver_user_ids',
  'content', 'body', 'summary', 'title', 'preview', 'message_preview',
  'display_name', 'nickname', 'sender_name',
])

export function decodeArkmeTeamNotificationDataLine(line: string): { eventUid: string; eventAtMillis: number; receiptOnly: boolean; publication?:ArkmeTeamPublicationHint; change?:ArkmeTeamChangeHint } | undefined {
  const v = decodeDataLine(line)
  if (!v || positiveInteger(v.t) !== ARKME_TEAM_NOTIFICATION_BIZ_TYPE) return undefined
  if (Object.keys(v).some(key => TEAM_NOTIFICATION_FORBIDDEN_KEYS.has(key) || !TEAM_NOTIFICATION_ALLOWED_KEYS.has(key))) return undefined
  if (v.source_client_id !== undefined && nonNegativeInteger(v.source_client_id) === undefined) return undefined
  if (v.schema_version !== undefined && positiveInteger(v.schema_version) === undefined) return undefined
  if (v.version !== undefined && positiveInteger(v.version) === undefined) return undefined
  if (!['team.group.timeline.changed','team.group.changed','team.group.source.changed','team.reaction.changed','team.annotation.changed','team.message.changed','team.receipt.changed','team.access.changed','team.channel.changed','team.profile.changed','team.notification-policy.changed','team.recall-policy.changed','chat.recall-policy.changed','team.entry-preference.changed','team.message.published'].includes(String(v.kind))) return undefined
  const eventUid=nonEmptyString(v.event_uid),eventAtMillis=positiveInteger(v.event_at)
  if(!eventUid||!eventAtMillis||!positiveInteger(v.revision))return undefined
  if(v.kind==='team.group.timeline.changed' || v.kind==='chat.recall-policy.changed') {
    const groupUid=nonEmptyString(v.chat_session_uid)
    if(!groupUid||groupUid.length>512||v.principal_id!==undefined||v.team_id!==undefined||v.conversation_uid!==undefined||v.message_uid!==undefined||v.seq!==undefined||v.reconcile!==undefined&&v.reconcile!==true||v.published_at!==undefined||v.expires_at!==undefined||v.message_revision!==undefined)return undefined
    return v.reconcile===true?{eventUid,eventAtMillis,receiptOnly:false}:{eventUid,eventAtMillis,receiptOnly:false,change:{kind:v.kind,groupUid}}
  }
  if(v.kind==='team.group.changed'||v.kind==='team.group.source.changed') {
    const groupUid=nonEmptyString(v.chat_session_uid),id=typeof v.principal_id==='string'?v.principal_id:''
    if(!groupUid||groupUid.length>256||!/^[1-9][0-9]{0,18}$/.test(id)||BigInt(id)>9223372036854775807n||v.team_id!==undefined||v.conversation_uid!==undefined||v.message_uid!==undefined||v.seq!==undefined||v.reconcile!==undefined&&v.reconcile!==true||v.published_at!==undefined||v.expires_at!==undefined||v.message_revision!==undefined)return undefined
    return v.reconcile===true?{eventUid,eventAtMillis,receiptOnly:false}:{eventUid,eventAtMillis,receiptOnly:false,change:{kind:v.kind,groupUid}}
  }
  if(v.chat_session_uid!==undefined||v.principal_id!==undefined)return undefined
  if (v.kind === 'team.recall-policy.changed' && (!nonEmptyString(v.conversation_uid) || String(v.conversation_uid).length > 256
    || v.message_uid !== undefined || v.seq !== undefined || v.published_at !== undefined || v.expires_at !== undefined)) return undefined
  if(v.message_revision!==undefined && (!Number.isSafeInteger(v.message_revision) || Number(v.message_revision)<0 || Number(v.message_revision)>0 && (v.kind!=='team.message.changed'||!nonEmptyString(v.message_uid)||!positiveInteger(v.seq))))return undefined
  if(v.reconcile!==undefined && typeof v.reconcile!=='boolean' || v.reconcile===true && ['team.message.published','team.receipt.changed'].includes(String(v.kind)))return undefined
  if(v.kind==='team.entry-preference.changed' && (!positiveInteger(v.team_id) || v.conversation_uid !== undefined || v.message_uid !== undefined)) return undefined
  if(v.reconcile===true)return {eventUid,eventAtMillis,receiptOnly:false}
  if(v.kind==='team.message.published'){
    const conversationUid=nonEmptyString(v.conversation_uid),messageUid=nonEmptyString(v.message_uid),seq=positiveInteger(v.seq),expiresAt=positiveInteger(v.expires_at)
    if(!conversationUid||!messageUid||!seq||v.published_at!==eventAtMillis||!expiresAt||expiresAt-eventAtMillis!==3600000)return undefined
    return {eventUid,eventAtMillis,receiptOnly:false,publication:{eventUid,conversationUid,messageUid,seq,publishedAt:eventAtMillis,expiresAt}}
  }
  const messageUid=nonEmptyString(v.message_uid),conversationUid=nonEmptyString(v.conversation_uid)
  return {eventUid,eventAtMillis,receiptOnly:v.kind==='team.receipt.changed',change:{kind:String(v.kind),...(v.kind==='team.message.changed'?{conversationRevision:positiveInteger(v.revision)!}:{}),...(messageUid&&messageUid.length<=256?{messageUid}:{}),...(conversationUid&&conversationUid.length<=256?{conversationUid}:{}),...(v.kind==='team.message.changed'&&positiveInteger(v.message_revision)?{messageRevision:positiveInteger(v.message_revision)!}:{}),...(v.kind==='team.message.changed'&&positiveInteger(v.seq)?{sequence:positiveInteger(v.seq)!}:{})}}
}

export function decodeArkmeMemberJoinedDataLine(line: string): ArkmeMemberInvalidationHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_MEMBER_JOINED_BIZ_TYPE) return undefined
  if (Object.keys(source).some(key => !['t', 'event_uid', 'chat_session_uid', 'actor_user_id', 'member_user_id', 'join_at', 'event_at', 'source_client_id', 'join_source'].includes(key))) return undefined
  if (source.join_source !== undefined && (typeof source.join_source !== 'string' || !/^[a-z0-9_]{1,64}$/iu.test(source.join_source.trim()))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const eventAtMillis = positiveInteger(source.event_at)
  const joinSource = typeof source.join_source === 'string' ? source.join_source.trim().toLowerCase() : ''
  const isPublicDirectory = joinSource === 'public_directory' || joinSource === 'public_directory_qualified'
  const actorUserId = isPublicDirectory ? nonNegativeInteger(source.actor_user_id) : positiveInteger(source.actor_user_id)
  const sourceClientValid = isPublicDirectory
    ? (source.source_client_id === undefined || nonNegativeInteger(source.source_client_id) !== undefined)
    : nonNegativeInteger(source.source_client_id) !== undefined
  if (eventUid === undefined || chatSessionUid === undefined || eventAtMillis === undefined
    || actorUserId === undefined || positiveInteger(source.member_user_id) === undefined
    || positiveInteger(source.join_at) === undefined || !sourceClientValid) return undefined
  return { eventUid, chatSessionUid, eventAtMillis, joinAtMillis: positiveInteger(source.join_at)! }
}

export function decodeArkmeMemberEventDataLine(line: string): ArkmeMemberInvalidationHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_MEMBER_EVENT_CREATED_BIZ_TYPE) return undefined
  if (Object.keys(source).some(key => !['t','event_uid','chat_session_uid','event_at'].includes(key))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const eventAtMillis = positiveInteger(source.event_at)
  if (eventUid === undefined || chatSessionUid === undefined || eventAtMillis === undefined) return undefined
  return { eventUid,chatSessionUid,eventAtMillis }
}

/** Decode one server data line. Heartbeats, malformed frames, and non-Chat hints are ignored. */
export function decodeArkmeChatThoughtChangedDataLine(line: string): ArkmeChatThoughtChangedHint | undefined {
  const row = decodeDataLine(line)
  if (!row || positiveInteger(row.t) !== ARKME_CHAT_THOUGHT_CHANGED_BIZ_TYPE) return undefined
  const eventUid = nonEmptyString(row.event_uid), chatSessionUid = nonEmptyString(row.chat_session_uid), relationUid = nonEmptyString(row.rel_uid)
  const scene = positiveInteger(row.scene), status = positiveInteger(row.status), generation = positiveInteger(row.generation), eventAtMillis = positiveInteger(row.event_at)
  if (!eventUid || !chatSessionUid || !relationUid || !scene || scene > 5 || !status || status > 4 || !generation || !eventAtMillis) return undefined
  return { eventUid, chatSessionUid, relationUid, scene, status, generation, eventAtMillis }
}

export function decodeArkmeChatReceiveDataLine(line: string): ArkmeChatReceiveHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined) return undefined
  if (positiveInteger(source.t) !== ARKME_CHAT_RECEIVE_BIZ_TYPE) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const relationUid = nonEmptyString(source.rel_uid)
  const latestSequence = positiveInteger(source.latest_seq)
  const senderUserId = positiveInteger(source.sender_user_id)
  const eventAtMillis = positiveInteger(source.event_at)
  if (eventUid === undefined || chatSessionUid === undefined || relationUid === undefined
    || latestSequence === undefined || senderUserId === undefined || eventAtMillis === undefined) return undefined
  return { eventUid, chatSessionUid, relationUid, latestSequence, senderUserId, eventAtMillis }
}

const READ_CURSOR_ADVANCED_FORBIDDEN_FIELDS = [
  'receiver_user_ids', 'record_uid', 'record_body', 'rel_uid', 'latest_seq', 'sender_user_id',
  'read_count', 'unread_count', 'total_member_count', 'payload',
] as const

/** Decode one metadata-only read-cursor invalidation. Counts remain owned by the Chat read-receipt API. */
export function decodeArkmeChatReadCursorAdvancedDataLine(line: string): ArkmeChatReadCursorAdvancedHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_CHAT_READ_CURSOR_ADVANCED_BIZ_TYPE) return undefined
  if (READ_CURSOR_ADVANCED_FORBIDDEN_FIELDS.some(field => Object.hasOwn(source, field))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const readerUserId = positiveInteger(source.reader_user_id)
  const readSequence = positiveInteger(source.read_seq)
  const readAtMillis = positiveInteger(source.read_at)
  const eventAtMillis = positiveInteger(source.event_at)
  const sourceClientId = source.source_client_id === undefined ? 0 : nonNegativeInteger(source.source_client_id)
  if (eventUid === undefined || chatSessionUid === undefined || readerUserId === undefined
    || readSequence === undefined || readAtMillis === undefined || eventAtMillis === undefined
    || sourceClientId === undefined) return undefined
  return { eventUid, chatSessionUid, readerUserId, readSequence, readAtMillis, eventAtMillis }
}

const POLICY_UPDATED_FORBIDDEN_FIELDS = [
  'rel_uid', 'latest_seq', 'sender_user_id', 'read_seq', 'read_at', 'unread_count',
  'record', 'record_uid', 'record_body', 'text_content', 'payload', 'receiver_user_ids',
] as const

/** Policy events invalidate a directory projection; Chat list remains the source of truth. */
export function decodeArkmeChatPolicyUpdatedDataLine(line: string): ArkmeChatPolicyUpdatedHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_CHAT_POLICY_UPDATED_BIZ_TYPE
    || POLICY_UPDATED_FORBIDDEN_FIELDS.some(field => Object.hasOwn(source, field))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const userId = positiveInteger(source.user_id)
  const pinState = positiveInteger(source.pin_state)
  const policyUpdateAtMillis = positiveInteger(source.policy_update_at)
  const eventAtMillis = positiveInteger(source.event_at)
  const sourceClientId = source.source_client_id === undefined ? 0 : nonNegativeInteger(source.source_client_id)
  if (eventUid === undefined || chatSessionUid === undefined || userId === undefined
    || (pinState !== 1 && pinState !== 2) || policyUpdateAtMillis === undefined
    || eventAtMillis === undefined || sourceClientId === undefined) return undefined
  return { eventUid, chatSessionUid, userId, pinState, policyUpdateAtMillis, eventAtMillis }
}

const TIMELINE_CHANGED_ALLOWED_FIELDS = new Set([
  't', 'event_uid', 'chat_session_uid', 'rel_uid', 'latest_seq', 'actor_user_id',
  'change_kind', 'change_version', 'relation_terminal', 'event_at', 'source_client_id',
])

const MESSAGE_PREPARING_FORBIDDEN_FIELDS = [
  'rm_subject_id', 'subject_id', 'root_rm_subject_id', 'shared_topic_id', 'sharedTopicId',
  'receiver_user_ids', 'record', 'record_body', 'record_uid', 'text_content', 'payload', 'draft',
  'rel_uid', 'latest_seq', 'sender_user_id', 'change_kind', 'change_version', 'read_seq', 'read_at', 'unread_count',
] as const

/** Preparing is metadata only; allow ordinary protocol extensions, never embedded message/recipient facts. */
export function decodeArkmeChatMessagePreparingDataLine(line: string): ArkmeChatMessagePreparingHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_CHAT_MESSAGE_PREPARING_BIZ_TYPE) return undefined
  if (MESSAGE_PREPARING_FORBIDDEN_FIELDS.some(field => Object.hasOwn(source, field))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const actorUserId = positiveInteger(source.actor_user_id)
  const prepareAtMillis = positiveInteger(source.prepare_at)
  const expireAtMillis = positiveInteger(source.expire_at)
  const preparingState = positiveInteger(source.preparing_state)
  const stateVersion = positiveInteger(source.state_version)
  const eventAtMillis = positiveInteger(source.event_at)
  const sourceClientId = source.source_client_id === undefined ? 0 : nonNegativeInteger(source.source_client_id)
  if (eventUid === undefined || chatSessionUid === undefined || actorUserId === undefined
    || prepareAtMillis === undefined || expireAtMillis === undefined || expireAtMillis < prepareAtMillis
    || (preparingState !== 1 && preparingState !== 2) || stateVersion === undefined
    || eventAtMillis === undefined || sourceClientId === undefined) return undefined
  return { eventUid, chatSessionUid, actorUserId, prepareAtMillis, expireAtMillis,
    preparingState, stateVersion, eventAtMillis, sourceClientId }
}

/** Decode one metadata-only timeline invalidation. Record content remains owned by Chat reads. */
export function decodeArkmeChatTimelineChangedDataLine(line: string): ArkmeChatTimelineChangedHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_CHAT_TIMELINE_CHANGED_BIZ_TYPE) return undefined
  if (Object.keys(source).some(field => !TIMELINE_CHANGED_ALLOWED_FIELDS.has(field))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const chatSessionUid = nonEmptyString(source.chat_session_uid)
  const relationUid = nonEmptyString(source.rel_uid)
  const latestSequence = positiveInteger(source.latest_seq)
  const actorUserId = positiveInteger(source.actor_user_id)
  const changeVersion = positiveInteger(source.change_version)
  const relationTerminal = source.relation_terminal === undefined ? false
    : typeof source.relation_terminal === 'boolean' ? source.relation_terminal
      : undefined
  const eventAtMillis = positiveInteger(source.event_at)
  const sourceClientId = source.source_client_id === undefined ? 0 : nonNegativeInteger(source.source_client_id)
  const changeKindValue = positiveInteger(source.change_kind)
  const changeKind = changeKindValue === 1 ? 'deleted'
    : changeKindValue === 2 ? 'recovered'
      : changeKindValue === 3 ? 'reedited'
        : changeKindValue === 4 ? 'extended'
          : undefined
  if (eventUid === undefined || chatSessionUid === undefined || relationUid === undefined
    || latestSequence === undefined || actorUserId === undefined || changeKind === undefined
    || changeVersion === undefined || relationTerminal === undefined
    || eventAtMillis === undefined || sourceClientId === undefined) return undefined
  if (relationTerminal && changeKind !== 'deleted') return undefined
  return {
    eventUid, chatSessionUid, relationUid, latestSequence, actorUserId,
    changeKind, changeVersion, relationTerminal, eventAtMillis,
  }
}

const PROJECTION_NAME_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/
const PROJECTION_INVALIDATION_FORBIDDEN_FIELDS = [
  'receiver_user_ids', 'source_client_id', 'record_uid', 'record_body', 'topic_uid',
  'payload', 'revision', 'change_kind',
] as const

/** Decode one metadata-only projection invalidation from the shared user realtime stream. */
export function decodeArkmeProjectionInvalidatedDataLine(line: string): ArkmeProjectionInvalidatedHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined || positiveInteger(source.t) !== ARKME_PROJECTION_INVALIDATED_BIZ_TYPE) return undefined
  if (PROJECTION_INVALIDATION_FORBIDDEN_FIELDS.some(field => Object.hasOwn(source, field))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const projection = nonEmptyString(source.projection)
  const eventAtMillis = positiveInteger(source.event_at)
  if (eventUid === undefined || projection === undefined || eventAtMillis === undefined
    || !PROJECTION_NAME_PATTERN.test(projection)) return undefined
  return { eventUid, projection, eventAtMillis }
}

const CONVERSATION_LIST_PREFERENCE_ALLOWED_ITEM_FIELDS = new Set(['entity_kind', 'entity_uid', 'revision'])
const CONVERSATION_LIST_PREFERENCE_FORBIDDEN_FIELDS = [
  'visibility_state', 'dismissed_through_seq', 'dismissed_through_activity_at',
  'chat_session_uid', 'pin_state', 'unread_count', 'payload', 'receiver_user_ids',
] as const

/** Decode a metadata-only invalidation. The Browser must query the Chat owner for current state. */
export function decodeArkmeConversationListPreferenceUpdatedDataLine(
  line: string,
): ArkmeConversationListPreferenceUpdatedHint | undefined {
  const source = decodeDataLine(line)
  if (source === undefined
    || positiveInteger(source.t) !== ARKME_CONVERSATION_LIST_PREFERENCE_UPDATED_BIZ_TYPE
    || CONVERSATION_LIST_PREFERENCE_FORBIDDEN_FIELDS.some(field => Object.hasOwn(source, field))) return undefined
  const eventUid = nonEmptyString(source.event_uid)
  const userId = positiveInteger(source.user_id)
  const acceptedAtMillis = positiveInteger(source.accepted_at)
  const sourceClientId = source.source_client_id === undefined ? 0 : nonNegativeInteger(source.source_client_id)
  const rawItems = Array.isArray(source.items) ? source.items : []
  if (eventUid === undefined || userId === undefined || acceptedAtMillis === undefined
    || sourceClientId === undefined || rawItems.length === 0 || rawItems.length > 200) return undefined
  const seen = new Set<string>()
  const items: ArkmeConversationListPreferenceUpdatedHint['items'] = []
  for (const value of rawItems) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const item = value as Record<string, unknown>
    if (Object.keys(item).some(field => !CONVERSATION_LIST_PREFERENCE_ALLOWED_ITEM_FIELDS.has(field))) return undefined
    const entityKind = positiveInteger(item.entity_kind)
    const entityUid = typeof item.entity_uid === 'string'
      && item.entity_uid !== ''
      && item.entity_uid.trim() === item.entity_uid
      ? item.entity_uid
      : undefined
    const revision = positiveInteger(item.revision)
    if ((entityKind !== 1 && entityKind !== 2) || entityUid === undefined || revision === undefined
      || Buffer.byteLength(entityUid, 'utf8') > 128) return undefined
    const identity = `${String(entityKind)}:${String(Buffer.byteLength(entityUid, 'utf8'))}:${entityUid}`
    if (seen.has(identity)) return undefined
    seen.add(identity)
    items.push({ entityKind, entityUid, revision })
  }
  return { eventUid, userId, items, acceptedAtMillis, sourceClientId }
}

function waitFor(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(done, milliseconds)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  controller: AbortController,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error('chat SSE inactivity timeout'))
          reject(new Error('chat SSE inactivity timeout'))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export class ArkmeChatRealtimeRuntime {
  private readonly fetchImpl: FetchLike
  private readonly connectTimeoutMs: number
  private readonly inactivityTimeoutMs: number
  private readonly leaseDurationMs: number
  private readonly idlePollMs: number
  private readonly retryBaseMs: number
  private readonly maxRetryMs: number
  private readonly stableConnectionMs: number
  private readonly random: () => number
  private readonly now: () => number
  private rootController: AbortController | undefined
  private connectionController: AbortController | undefined
  private waitController: AbortController | undefined
  private loop: Promise<void> | undefined
  private restartRequested = false
  private revision = 0
  private connected = false
  private lastAcceptedAccessToken: string | undefined
  private lastConnectionLifetimeMs = 0
  private connectionGeneration = 0
  private forceReconnectRequested = false
  private lastEventAtMillis: number | undefined
  private lastIdentityVersion = ''
  private lastSessionUserId: number | undefined
  private lastCursorUserId: number | undefined
  private lastCursor: string | undefined
  private readonly seenEventUids = new Set<string>()
  private readonly listeners = new Set<(notice: ArkmeChatRealtimeNotice) => void>()

  constructor(private readonly options: ArkmeChatRealtimeRuntimeOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    this.inactivityTimeoutMs = options.inactivityTimeoutMs ?? DEFAULT_INACTIVITY_TIMEOUT_MS
    this.leaseDurationMs = options.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS
    this.idlePollMs = options.idlePollMs ?? DEFAULT_IDLE_POLL_MS
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS
    this.maxRetryMs = Math.max(this.retryBaseMs, options.maxRetryMs ?? DEFAULT_MAX_RETRY_MS)
    this.stableConnectionMs = Math.max(0, options.stableConnectionMs ?? DEFAULT_STABLE_CONNECTION_MS)
    this.random = options.random ?? Math.random
    this.now = options.now ?? Date.now
  }

  start(): () => void {
    if (this.loop !== undefined) {
      if (this.rootController === undefined || this.rootController.signal.aborted) {
        // Previous loop is winding down after stop(); queue an automatic restart once it settles.
        this.restartRequested = true
      }
      return () => { this.stop() }
    }
    this.restartRequested = false
    const root = new AbortController()
    this.rootController = root
    const loop = this.run(root.signal).catch(() => undefined)
    this.loop = loop
    void loop.finally(() => {
      if (this.loop === loop) this.loop = undefined
      if (this.rootController === root) this.rootController = undefined
      this.connected = false
      if (this.restartRequested) {
        this.restartRequested = false
        this.start()
      }
    })
    return () => { this.stop() }
  }

  private resetSessionState(): void {
    this.lastSessionUserId = undefined
    this.lastCursorUserId = undefined
    this.lastCursor = undefined
    this.lastAcceptedAccessToken = undefined
    this.lastEventAtMillis = undefined
    this.seenEventUids.clear()
  }

  stop(): void {
    this.restartRequested = false
    this.resetSessionState()
    this.rootController?.abort()
    this.connectionController?.abort()
    this.waitController?.abort()
  }

  reconnect(): void {
    if (this.loop === undefined) return
    this.forceReconnectRequested = true
    this.connectionController?.abort()
    this.waitController?.abort()
  }

  state(): ArkmeChatRealtimeState {
    return {
      revision: this.revision,
      connected: this.connected,
      connectionGeneration: this.connectionGeneration,
      ...(this.lastEventAtMillis === undefined ? {} : { lastEventAtMillis: this.lastEventAtMillis }),
    }
  }

  subscribe(listener: (notice: ArkmeChatRealtimeNotice) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  invalidate(): void {
    this.advanceRevision('local')
  }

  private async run(signal: AbortSignal): Promise<void> {
    let retryMs = this.retryBaseMs
    let blockedAccessToken: string | undefined
    let refreshedButUnacceptedToken: string | undefined
    while (!signal.aborted) {
      const session = await this.options.readSession()
      if (session === undefined) {
        this.connected = false
        blockedAccessToken = undefined
        refreshedButUnacceptedToken = undefined
        this.resetSessionState()
        await this.wait(this.idlePollMs, signal)
        continue
      }
      if (this.lastSessionUserId !== undefined && this.lastSessionUserId !== session.userId) {
        blockedAccessToken = undefined
        refreshedButUnacceptedToken = undefined
        this.resetSessionState()
      }
      this.lastSessionUserId = session.userId
      if (this.lastCursorUserId !== undefined && this.lastCursorUserId !== session.userId) {
        this.lastCursorUserId = undefined
        this.lastCursor = undefined
      }
      if (blockedAccessToken === session.accessToken) {
        this.connected = false
        await this.wait(this.idlePollMs, signal)
        continue
      }
      blockedAccessToken = undefined
      let stableConnection = false
      let retryAfterMillis = 0
      this.options.diagnostic?.('reconnect_attempt', {
        connectionGeneration: this.connectionGeneration + 1,
      })
      try {
        await this.consume(session, signal)
        stableConnection = this.lastConnectionLifetimeMs >= this.stableConnectionMs
        if (this.lastAcceptedAccessToken === session.accessToken) refreshedButUnacceptedToken = undefined
        if (stableConnection) retryMs = this.retryBaseMs
      } catch (error) {
        if (signal.aborted) break
        stableConnection = this.lastConnectionLifetimeMs >= this.stableConnectionMs
        if (stableConnection) retryMs = this.retryBaseMs
        if (this.lastAcceptedAccessToken === session.accessToken) refreshedButUnacceptedToken = undefined
        if (error instanceof ArkmeChatRealtimeRetryAfterError) {
          retryAfterMillis = error.retryAfterMillis
        }
        if (error instanceof ArkmeChatRealtimeAuthError) {
          if (refreshedButUnacceptedToken === session.accessToken) {
            blockedAccessToken = session.accessToken
            refreshedButUnacceptedToken = undefined
            await this.wait(this.idlePollMs, signal)
            continue
          }
          let refreshed: ArkmeSessionCredentials | undefined
          let transientRefreshFailure = false
          try { refreshed = await this.options.refreshSession?.(session) }
          catch { transientRefreshFailure = true }
          if (!transientRefreshFailure) {
            if (refreshed !== undefined && refreshed.accessToken !== session.accessToken) {
              refreshedButUnacceptedToken = refreshed.accessToken
              this.forceReconnectRequested = false
              retryMs = this.retryBaseMs
              continue
            }
            blockedAccessToken = session.accessToken
            await this.wait(this.idlePollMs, signal)
            continue
          }
        }
      } finally {
        const wasConnected = this.connected
        this.connected = false
        if (wasConnected && !signal.aborted) {
          this.options.diagnostic?.('sse_disconnected', {
            connectionGeneration: this.connectionGeneration,
          })
          this.advanceRevision('disconnected', { connectionUserId: session.userId })
        }
      }
      if (this.forceReconnectRequested) {
        this.forceReconnectRequested = false
        retryMs = this.retryBaseMs
        continue
      }
      await this.wait(Math.max(this.jitteredDelay(retryMs), retryAfterMillis), signal)
      if (this.forceReconnectRequested) {
        this.forceReconnectRequested = false
        retryMs = this.retryBaseMs
        continue
      }
      if (!stableConnection) {
        retryMs = Math.min(this.maxRetryMs, Math.max(this.retryBaseMs, retryMs * 2))
      }
    }
  }

  private async consume(session: ArkmeSessionCredentials, rootSignal: AbortSignal): Promise<void> {
    this.lastConnectionLifetimeMs = 0
    const controller = new AbortController()
    this.connectionController = controller
    const abortFromRoot = () => controller.abort(rootSignal.reason)
    rootSignal.addEventListener('abort', abortFromRoot, { once: true })
    const connectTimer = setTimeout(() => controller.abort(new Error('chat SSE connect timeout')), this.connectTimeoutMs)
    let leaseTimer: ReturnType<typeof setTimeout> | undefined
    let acceptedAtMillis: number | undefined
    try {
      const resumeCursor = !this.options.receiveStream && this.lastCursorUserId === session.userId
        ? this.lastCursor
        : undefined
      const response = await this.fetchImpl(new URL(this.options.receiveStream?.path ?? ARKME_CHAT_SSE_PATH, this.options.imBaseUrl), {
        method: this.options.receiveStream ? 'GET' : 'POST',
        headers: {
          Accept: 'text/event-stream',
          'Accept-Language': 'zh-CN',
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': 'application/json',
          [ARKME_RUNTIME_INSTANCE_ID_HEADER]: ARKME_RUNTIME_INSTANCE_ID,
          [ARKME_TEAM_HINT_VERSION_HEADER]: '3',
          ...(this.options.receiveStream ? {} : { [ARKME_RECALL_POLICY_VERSION_HEADER]: '1' }),
          ...(resumeCursor === undefined ? {} : { [ARKME_SSE_LAST_EVENT_ID_HEADER]: resumeCursor }),
          Usersource: '3',
        },
        ...(this.options.receiveStream ? {} : { body: '{}' }),
        signal: controller.signal,
      })
      clearTimeout(connectTimer)
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmeChatRealtimeAuthError()
      }
      if (!response.ok) {
        const retryAfterMillis = response.status === 429
          ? capacityRetryAfterMillis(response.headers.get('retry-after'))
          : undefined
        await response.body?.cancel().catch(() => undefined)
        if (retryAfterMillis !== undefined) throw new ArkmeChatRealtimeRetryAfterError(retryAfterMillis)
        throw new Error(`chat SSE returned HTTP ${String(response.status)}`)
      }
      if (response.body === null) throw new Error(`chat SSE returned HTTP ${String(response.status)}`)
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
      if (!contentType.includes('text/event-stream')) {
        await response.body.cancel().catch(() => undefined)
        throw new Error('chat SSE returned a non-event-stream response')
      }
      this.reportIdentityCapability(response)
      acceptedAtMillis = this.now()
      const responseDateMillis = Date.parse(response.headers.get('date') ?? '')
      const scopedTeamHints = ['2','3'].includes(response.headers.get(ARKME_TEAM_HINT_VERSION_HEADER)??'')
      const recallPolicyHeader = Number((response.headers.get(ARKME_RECALL_POLICY_VERSION_HEADER) ?? '').trim())
      const recallPolicyHints = Number.isSafeInteger(recallPolicyHeader) && recallPolicyHeader >= 1
      const connectionStartedAtMillis = Number.isFinite(responseDateMillis) && responseDateMillis > 0
        ? responseDateMillis : undefined
      const resumed = !this.options.receiveStream
        && resumeCursor !== undefined
        && (response.headers.get(ARKME_SSE_RESUMED_HEADER) ?? '').trim() === '1'
      const headerCursor = !this.options.receiveStream
        ? (response.headers.get(ARKME_SSE_CURSOR_HEADER) ?? '').trim()
        : ''
      if (!this.options.receiveStream) {
        if (headerCursor !== '') {
          this.lastCursorUserId = session.userId
          this.lastCursor = headerCursor
        } else if (!resumed) {
          this.lastCursorUserId = undefined
          this.lastCursor = undefined
        }
      }
      this.connected = true
      this.lastAcceptedAccessToken = session.accessToken
      this.connectionGeneration += 1
      this.advanceRevision('reconcile', {
        connectionUserId: session.userId,
        connectionSignal: controller.signal,
        ...(resumed ? { resumed: true } : {}),
        ...(connectionStartedAtMillis === undefined ? {} : { connectionStartedAtMillis }),
      })
      leaseTimer = setTimeout(() => controller.abort(new Error('chat SSE lease rotation')), this.leaseDurationMs)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let pendingFrameId: string | undefined
      const handleLine = (line: string): void => {
        if (!this.options.receiveStream) {
          if (line === '') {
            if (pendingFrameId !== undefined) {
              this.lastCursorUserId = session.userId
              this.lastCursor = pendingFrameId
              pendingFrameId = undefined
            }
            return
          }
          if (line.startsWith('id:')) {
            const candidate = line.slice(3).trim()
            if (candidate !== '') pendingFrameId = candidate
            return
          }
        }
        this.acceptLine(line, session.userId, controller.signal, connectionStartedAtMillis, scopedTeamHints, recallPolicyHints)
      }
      while (!controller.signal.aborted) {
        const next = await readWithTimeout(reader, this.inactivityTimeoutMs, controller)
        if (next.done) break
        buffer += decoder.decode(next.value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) handleLine(line)
      }
      buffer += decoder.decode()
      if (buffer !== '') handleLine(buffer)
      await reader.cancel().catch(() => undefined)
    } finally {
      controller.abort()
      if (acceptedAtMillis !== undefined) {
        this.lastConnectionLifetimeMs = Math.max(0, this.now() - acceptedAtMillis)
      }
      clearTimeout(connectTimer)
      if (leaseTimer !== undefined) clearTimeout(leaseTimer)
      rootSignal.removeEventListener('abort', abortFromRoot)
      if (this.connectionController === controller) this.connectionController = undefined
    }
  }

  private reportIdentityCapability(response: Response): void {
    const identityVersion = response.headers.get(ARKME_SSE_IDENTITY_VERSION_HEADER)?.trim() || 'legacy'
    if (identityVersion === this.lastIdentityVersion) return
    this.lastIdentityVersion = identityVersion
    this.options.diagnostic?.('sse_identity_capability', {
      connectionGeneration: this.connectionGeneration + 1,
      identityVersion,
    })
  }

  private jitteredDelay(milliseconds: number): number {
    const random = Math.min(1, Math.max(0, this.random()))
    return Math.max(0, Math.round(milliseconds * (0.8 + random * 0.4)))
  }

  private async wait(milliseconds: number, rootSignal: AbortSignal): Promise<void> {
    if (rootSignal.aborted) return
    const controller = new AbortController()
    const abortFromRoot = () => { controller.abort(rootSignal.reason) }
    rootSignal.addEventListener('abort', abortFromRoot, { once: true })
    this.waitController = controller
    try {
      await waitFor(milliseconds, controller.signal)
    } finally {
      rootSignal.removeEventListener('abort', abortFromRoot)
      if (this.waitController === controller) this.waitController = undefined
    }
  }

  private acceptLine(
    line: string,
    connectionUserId: number,
    connectionSignal: AbortSignal,
    connectionStartedAtMillis?: number,
    scopedTeamHints = false,
    recallPolicyHints = false,
  ): void {
    if (connectionSignal.aborted) return
    const decodedTeam = decodeArkmeTeamNotificationDataLine(line)
    // Legacy IM coalesces general hints across sources. Only an acknowledged
    // v2 connection can claim that its locator covers the complete change.
    const isRecallPolicy = decodedTeam?.change?.kind === 'chat.recall-policy.changed' || decodedTeam?.change?.kind === 'team.recall-policy.changed'
    const teamNotification = isRecallPolicy ? recallPolicyHints ? decodedTeam : undefined
      : decodedTeam && !scopedTeamHints && decodedTeam.change ? { ...decodedTeam, change: undefined } : decodedTeam
    if (this.options.receiveStream) { this.options.receiveStream.onLine(line, connectionUserId, connectionSignal); return }
    const thoughtChanged = decodeArkmeChatThoughtChangedDataLine(line)
    const policyUpdated = decodeArkmeChatPolicyUpdatedDataLine(line)
    if (policyUpdated !== undefined && policyUpdated.userId !== connectionUserId) return
    const memberJoined = decodeArkmeMemberJoinedDataLine(line)
    const memberEvent = decodeArkmeMemberEventDataLine(line)
    const conversationListPreferenceUpdated = decodeArkmeConversationListPreferenceUpdatedDataLine(line)
    const projectionInvalidation = conversationListPreferenceUpdated === undefined
      ? decodeArkmeProjectionInvalidatedDataLine(line)
      : undefined
    const readCursorAdvanced = conversationListPreferenceUpdated === undefined && projectionInvalidation === undefined
      ? decodeArkmeChatReadCursorAdvancedDataLine(line)
      : undefined
    const timelineChanged = conversationListPreferenceUpdated === undefined
      && projectionInvalidation === undefined && readCursorAdvanced === undefined
      ? decodeArkmeChatTimelineChangedDataLine(line)
      : undefined
    const messagePreparing = decodeArkmeChatMessagePreparingDataLine(line)
    const hint = conversationListPreferenceUpdated === undefined
      && projectionInvalidation === undefined && readCursorAdvanced === undefined && timelineChanged === undefined
      ? decodeArkmeChatReceiveDataLine(line)
      : undefined
    const eventUid = thoughtChanged?.eventUid ?? teamNotification?.eventUid ?? policyUpdated?.eventUid ?? memberJoined?.eventUid ?? memberEvent?.eventUid ?? conversationListPreferenceUpdated?.eventUid
      ?? projectionInvalidation?.eventUid ?? readCursorAdvanced?.eventUid
      ?? timelineChanged?.eventUid ?? messagePreparing?.eventUid ?? hint?.eventUid
    if (eventUid === undefined || this.seenEventUids.has(eventUid)) return
    this.seenEventUids.add(eventUid)
    if (this.seenEventUids.size > MAX_SEEN_EVENTS) {
      const oldest = this.seenEventUids.values().next().value as string | undefined
      if (oldest !== undefined) this.seenEventUids.delete(oldest)
    }
    this.lastEventAtMillis = thoughtChanged?.eventAtMillis ?? teamNotification?.eventAtMillis ?? policyUpdated?.eventAtMillis ?? memberJoined?.eventAtMillis ?? memberEvent?.eventAtMillis ?? conversationListPreferenceUpdated?.acceptedAtMillis
      ?? projectionInvalidation?.eventAtMillis
      ?? readCursorAdvanced?.eventAtMillis
      ?? timelineChanged?.eventAtMillis
      ?? messagePreparing?.eventAtMillis
      ?? hint?.eventAtMillis
    if (thoughtChanged) {
      this.advanceRevision('chat-hint', { thoughtChanged, connectionUserId, connectionSignal })
    } else if (teamNotification) {
      this.advanceRevision(teamNotification.publication ? 'team-message-published' : 'team-invalidation', { connectionUserId, connectionSignal, ...(connectionStartedAtMillis===undefined?{}:{connectionStartedAtMillis}), ...(teamNotification.publication?{teamPublication:teamNotification.publication}:{}), teamReceiptOnly: teamNotification.receiptOnly, teamEventAtMillis: teamNotification.eventAtMillis, ...(teamNotification.change?{teamChange:teamNotification.change}:{}) })
    } else if (policyUpdated !== undefined) {
      this.advanceRevision('chat-policy-invalidation', { policyUpdated, connectionUserId, connectionSignal })
    } else if (memberJoined !== undefined) {
      this.advanceRevision('chat-hint', { memberJoined, connectionUserId, connectionSignal })
    } else if (memberEvent !== undefined) {
      this.advanceRevision('chat-hint', { memberEvent, connectionUserId, connectionSignal })
    } else if (conversationListPreferenceUpdated !== undefined) {
      this.advanceRevision(
        'conversation-list-preference-invalidation',
        { conversationListPreferenceUpdated },
      )
    } else if (projectionInvalidation !== undefined) {
      this.advanceRevision('projection-invalidation', { projectionInvalidation, connectionUserId, connectionSignal })
    } else if (timelineChanged !== undefined) {
      this.advanceRevision('chat-hint', {
        timelineChanged, connectionUserId, connectionSignal,
        ...(connectionStartedAtMillis === undefined ? {} : { connectionStartedAtMillis }),
      })
    } else if (readCursorAdvanced !== undefined) {
      this.advanceRevision('chat-hint', { readCursorAdvanced })
    } else if (messagePreparing !== undefined) {
      this.advanceRevision('chat-hint', {
        messagePreparing, connectionUserId, connectionSignal,
        ...(connectionStartedAtMillis === undefined ? {} : { connectionStartedAtMillis }),
      })
    } else if (hint !== undefined) {
      this.advanceRevision('chat-hint', {
        hint, connectionUserId, connectionSignal,
        ...(connectionStartedAtMillis === undefined ? {} : { connectionStartedAtMillis }),
      })
    }
  }

  private advanceRevision(
    cause: ArkmeChatRealtimeNotice['cause'],
    evidence: {
      hint?: ArkmeChatReceiveHint
      policyUpdated?: ArkmeChatPolicyUpdatedHint
      readCursorAdvanced?: ArkmeChatReadCursorAdvancedHint
      projectionInvalidation?: ArkmeProjectionInvalidatedHint
      thoughtChanged?: ArkmeChatThoughtChangedHint
      timelineChanged?: ArkmeChatTimelineChangedHint
      messagePreparing?: ArkmeChatMessagePreparingHint
      teamPublication?: ArkmeTeamPublicationHint
      teamReceiptOnly?: boolean
      teamChange?: ArkmeTeamChangeHint
      teamEventAtMillis?: number
      connectionUserId?: number
      connectionSignal?: AbortSignal
      connectionStartedAtMillis?: number
      resumed?: boolean
      conversationListPreferenceUpdated?: ArkmeConversationListPreferenceUpdatedHint
      memberJoined?: ArkmeMemberInvalidationHint
      memberEvent?: ArkmeMemberInvalidationHint
    } = {},
  ): void {
    const {
      hint,
      readCursorAdvanced,
      policyUpdated,
      projectionInvalidation,
      timelineChanged,
      thoughtChanged,
      messagePreparing,
      teamReceiptOnly,
      teamChange,
      teamPublication,
      teamEventAtMillis,
      connectionUserId,
      connectionSignal,
      connectionStartedAtMillis,
      resumed,
      conversationListPreferenceUpdated,
      memberEvent,
      memberJoined,
    } = evidence
    this.revision += 1
    const state = this.state()
    const notice: ArkmeChatRealtimeNotice = {
      state,
      cause,
      ...(teamPublication === undefined ? {} : {teamPublication}),
      ...(teamReceiptOnly === undefined ? {} : {teamReceiptOnly}),
      ...(teamChange === undefined ? {} : {teamChange}),
      ...(teamEventAtMillis === undefined ? {} : { teamEventAtMillis }),
      ...(memberJoined === undefined ? {} : { memberJoined }),
      ...(memberEvent === undefined ? {} : { memberEvent }),
      ...(timelineChanged === undefined ? {} : { timelineChanged }),
      ...(thoughtChanged === undefined ? {} : { thoughtChanged }),
      ...(messagePreparing === undefined ? {} : { messagePreparing }),
      ...(connectionUserId === undefined ? {} : { connectionUserId }),
      ...(connectionSignal === undefined ? {} : { connectionSignal }),
      ...(connectionStartedAtMillis === undefined ? {} : { connectionStartedAtMillis }),
      ...(resumed === undefined ? {} : { resumed }),
      ...(policyUpdated === undefined ? {} : { policyUpdated }),
      ...(hint === undefined ? {} : { hint }),
      ...(readCursorAdvanced === undefined ? {} : { readCursorAdvanced }),
      ...(projectionInvalidation === undefined ? {} : { projectionInvalidation }),
      ...(conversationListPreferenceUpdated === undefined ? {} : { conversationListPreferenceUpdated }),
    }
    for (const listener of [...this.listeners]) listener(notice)
  }
}
