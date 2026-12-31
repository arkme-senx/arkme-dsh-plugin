// PARITY_SPEC: docs/feature-parity/group-unread-mention.md (跨端对齐必读：群聊未读提及优先级与旧接口兼容)
// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：统一联系人备注、墓碑防复活与隐私隔离)
import { CONTACT_REMARK_MAX_BATCH_IDS } from '../contact-remark.js'
import {recordOwnerId, type RecordOwnerId} from '../record-owner-id.js'
import { EncryptedReferenceCodec } from '../encrypted-reference.js'
import {
  arkmeActivityPreviewWins,
  arkmeChatActivityPreview,
  arkmeWorldSubscriptionAlertPreview,
  retainNewerArkmeChatActivity,
} from '../chat-activity-preview.js'
import { SharedReadGroup } from '../shared-read-group.js'
import { arkmePeerMemberType } from '../peer-membership.js'
import { patchChatPolicy, type ChatPolicySnapshot } from './chat-policy.js'
import { readTopicRecordPage } from './topic-record-page.js'
import { readTopicMetadata, type TopicMetadata } from './topic-metadata.js'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { logArkmeAvatarDiagnostic } from '../avatar-diagnostics.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeChatAttentionSummary,
  ArkmeConversationNameSearchResult,
  ArkmeGroupAvatarPresentation,
  ArkmeSelfRecordItem,
  ArkmeSelfSummary,
  ArkmeSourceDirectory,
  ArkmeSourceDirectoryPinResult,
  ArkmeSourceItem,
  ArkmeSourceKind,
  ArkmeSourceList,
  ArkmeTimelineItem,
  ArkmeTopicCreateResult,
  ArkmeTopicDissolveResult,
  ArkmeTopicDissolveProgress,
  ArkmeTopicDissolveTask,
  ArkmeTopicHierarchyMoveResult,
  ArkmeTopicRenameResult,
} from '../types.js'
import { ProfileService, PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS, type ArkmePublicProfile } from './profile-service.js'
import { ArkmePrivacyVisibilityService, arkmePrivacyLockedRecord, arkmePrivacyLockedTopic } from './privacy-visibility.js'
import {
  CHAT_SESSION_CONVERSATION_LIST_ENTITY,
  type ConversationListPreferenceEntry,
} from './conversation-list-preference-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'
import { arkmeMentionMetadataMentionsViewer } from '../mention-metadata.js'
import { projectArkmeChatAttention, projectArkmeChatAttentionFromMuted } from '../chat-attention.js'
import { retainNewerArkmeChatPolicy, stripPrivacyLockedChatPreview } from '../chat-policy-projection.js'
import { cloneArkmeCounterpartPresence, mergeArkmeSourcePresence, parseArkmeCounterpartPresence } from '../presence.js'
import {
  ARKME_PROTECTED_MESSAGE_PREVIEW,
  arkmeChatConversationPreview,
  arkmeForwardConversationPreview,
  arkmeTimelineConversationPreview,
  isPrivacyLockedChatBundle,
  normalizeLatestPreviewState,
  resolveArkmeMessagePreview,
  resolveChatBundlePrivacyLocked,
} from '../message-preview.js'
import { ARKME_DSH_INPUT_TOPIC_KIND, arkmeSourceAllowsUserWrite, arkmeTopicDisplayName } from '../topic-policy.js'

export { arkmeChatConversationPreview, arkmeForwardConversationPreview, arkmeTimelineConversationPreview }

/** Preserve chat privacyEpoch only when the fresh bundle explicitly confirms unlocked and no privacy transition occurred. */
export function canPreserveChatPrivacyEpoch(
  nextSource: Pick<ArkmeSourceItem, 'privacyLocked'> | undefined,
  previousCached?: Pick<ArkmeSourceItem, 'privacyLocked'>,
  options: { allowNewUnlocked?: boolean; explicitBundlePrivacyLocked?: boolean | undefined } = {},
): boolean {
  if ('explicitBundlePrivacyLocked' in options && options.explicitBundlePrivacyLocked !== false) return false
  if (nextSource?.privacyLocked !== false) return false
  return previousCached !== undefined
    ? previousCached.privacyLocked === false
    : options.allowNewUnlocked === true
}

export interface ArkmeSourceRefPayload {
  version: 1
  userId: number
  kind: ArkmeSourceKind
  ownerRef: string
  displayName: string
  /** Host-only source authority. Never serialize an opened payload to consumers. */
  groupDelegation?: GroupDelegation
  botGroupTarget?: ArkmeGroupBotBindingTarget
  sidebarSubjectUid?: string
  conversationListActivityAtMillis?: number
  conversationListLatestSequence?: number
}

export interface GroupDelegation {
  accessRef:string;teamId:string;membershipKind:'owner'|'member';membershipRevision:number
  groupMembershipUid:string;groupMembershipRevision:number;visibleFromSeq:number
  workspace?:{ref:string;jotmoId:string}
}

export interface ArkmeGroupBotBindingTarget {
  rmSubjectId?: number
  subjectUid?: string
}

export interface ArkmeGroupAvatarSnapshotProjection {
  memberCount: number
  strategy: string
  computedAtMillis: number
  memberIds: number[]
}

interface ArkmeChatDirectoryMetadata {
  subjectUid?: string
  activityAtMillis: number
  latestSequence: number
}

export interface ArkmePrivateChatViewerLabel {
  displayName: string
  remark: string
}

interface CacheEntry<T> {
  value: T
  expiresAtMillis: number
  privacyEpoch?: number
  selfPrivacyEpoch?: string
  selfDirectoryEpoch?: number
}
interface SelfDirectoryContext {
  hierarchyData: Record<string, unknown> | undefined
  summaryResult: PromiseSettledResult<ArkmeSelfSummary>
  latestRecordsResult: PromiseSettledResult<Record<string, unknown>>
}

export interface ArkmeSourceRecordReader {
  summary(): Promise<ArkmeSelfSummary>
  recordItem(raw: unknown): ArkmeSelfRecordItem | undefined
  isDSHAgentInput?(raw: unknown): boolean
  isPrivacyLocked?(raw: unknown): boolean
}

const SOURCE_LIST_CACHE_TTL_MS = 30_000
const SOURCE_LIST_CACHE_MAX_ENTRIES = 200
const MAX_PRIVACY_EPOCH_RETRIES = 3
const GROUP_AVATAR_CACHE_TTL_MS = 5 * 60_000
const GROUP_AVATAR_NEGATIVE_CACHE_TTL_MS = 60_000
const TOPIC_DISSOLVE_RECORD_CONCURRENCY = 6
const PRIVATE_REMARK_PAGE_LIMIT = 50
const PRIVATE_REMARK_MAX_PAGES = 20

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function integerIdentifierValue(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value.trim())) return 0
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : 0
}

function booleanValue(value: unknown): boolean { return value === true }
function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

function integerLikeValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return 0
}

function sanitizeGroupBotBindingTarget(value: unknown): ArkmeGroupBotBindingTarget | undefined {
  const raw = objectValue(value)
  const rmSubjectId = integerLikeValue(raw.rmSubjectId ?? raw.rm_subject_id)
  const subjectUid = stringValue(raw.subjectUid ?? raw.subject_uid).trim()
  const target: ArkmeGroupBotBindingTarget = {
    ...(rmSubjectId > 0 ? { rmSubjectId } : {}),
    ...(subjectUid === '' ? {} : { subjectUid }),
  }
  return Object.keys(target).length === 0 ? undefined : target
}

export function arkmeGroupBotBindingTargetFromBundle(
  bundle: Record<string, unknown>,
): ArkmeGroupBotBindingTarget | undefined {
  const chatSession = objectValue(bundle.session)
  const rmSubjectId = integerLikeValue(
    bundle.rm_subject_id ?? bundle.rmSubjectId
    ?? bundle.subject_id ?? bundle.subjectId
    ?? bundle.shared_topic_id ?? bundle.sharedTopicId
    ?? chatSession.rm_subject_id ?? chatSession.rmSubjectId
    ?? chatSession.subject_id ?? chatSession.subjectId
    ?? chatSession.shared_topic_id ?? chatSession.sharedTopicId,
  )
  const subjectUid = stringValue(
    bundle.subject_uid ?? bundle.subjectUid
    ?? chatSession.subject_uid ?? chatSession.subjectUid,
  ).trim()
  if (rmSubjectId > 0) return { rmSubjectId }
  if (subjectUid !== '') return { subjectUid }
  return undefined
}

export function arkmeGroupBotBindingBody(
  source: Pick<ArkmeSourceRefPayload, 'ownerRef' | 'botGroupTarget'>,
): Record<string, unknown> {
  const target = source.botGroupTarget
  if (target?.rmSubjectId !== undefined && target.rmSubjectId > 0) return { rm_subject_id: target.rmSubjectId }
  if (target?.subjectUid !== undefined && target.subjectUid.trim() !== '') return { subject_uid: target.subjectUid.trim() }
  return { subject_uid: source.ownerRef }
}

function groupOwnerProjection(kind: ArkmeSourceKind, bundle: Record<string, unknown>, viewer: number): Pick<ArkmeSourceItem, 'viewerIsGroupOwner'> {
  if (kind !== 'group_chat') return {}
  const caps = bundle.capabilities && typeof bundle.capabilities === 'object' ? objectValue(bundle.capabilities) : undefined
  if (caps && typeof caps.has_governance_access === 'boolean') {
    return { viewerIsGroupOwner: caps.has_governance_access }
  }
  if (bundle.access_kind === 'team_delegation' || bundle.current_member === null) return { viewerIsGroupOwner: false }
  const member = objectValue(bundle.current_member)
  if (String(recordOwnerId(member.user_id)) !== String(viewer)) return {}
  return { viewerIsGroupOwner: (member.role === 1 || member.role === 'owner') && (member.status === 1 || member.status === 'active') }
}

function arkmeChatDirectoryMetadataFromBundle(
  bundle: Record<string, unknown>,
  fallbackSubjectUid = '',
): ArkmeChatDirectoryMetadata {
  const chatSession = objectValue(bundle.session)
  const unread = objectValue(bundle.unread_snapshot)
  const subjectUid = stringValue(
    bundle.subject_uid ?? bundle.subjectUid
    ?? bundle.topic_uid ?? bundle.topicUid
    ?? chatSession.subject_uid ?? chatSession.subjectUid
    ?? chatSession.topic_uid ?? chatSession.topicUid
    ?? fallbackSubjectUid,
  ).trim()
  return {
    ...(subjectUid === '' ? {} : { subjectUid }),
    activityAtMillis: arkmeChatSortActiveAt(bundle, chatSession),
    latestSequence: Math.max(0, numberValue(unread.session_last_seq ?? chatSession.last_seq)),
  }
}

function arkmeChatSortActiveAt(
  bundle: Record<string, unknown>,
  chatSession: Record<string, unknown>,
): number {
  const projected = numberValue(bundle.sort_active_at)
  return Math.max(0, projected > 0
    ? projected
    : numberValue(bundle.last_active_at ?? chatSession.last_active_at))
}

function backendBooleanValue(value: unknown): boolean | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1') return true
    if (normalized === 'false' || normalized === '0') return false
  }
  return undefined
}

export function chatUnreadMentionKind(unread: Record<string, unknown>): ArkmeSourceItem['unreadMentionKind'] {
  const kind = unread.unread_attention_kind ?? unread.unreadAttentionKind
  return kind === 'all' || kind === 'direct' ? kind : undefined
}

export function chatUnreadMentionState(unread: Record<string, unknown>): boolean | undefined {
  const explicit = backendBooleanValue(unread.has_unread_attention ?? unread.hasUnreadAttention)
  if (explicit !== undefined) return explicit
  const rawCount = unread.unread_attention_count ?? unread.unreadAttentionCount
  if (rawCount === undefined || rawCount === null) return undefined
  return integerLikeValue(rawCount) > 0
}

function encodeOpaqueJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function decodeOpaqueJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
}

function isSourceKind(value: unknown): value is ArkmeSourceKind {
  return value === 'default_category' || value === 'send_to_self' || value === 'topic'
    || value === 'private_chat' || value === 'group_chat'
}

interface ChatBundlePreviewProjection {
  privacyLocked: boolean
  latestPreview: string
  latestPreviewUnavailable: boolean
  latestPreviewState?: ArkmeSourceItem['latestPreviewState']
  activity: Pick<ArkmeSourceItem, 'latestPreview' | 'latestActivityAtMillis' | 'latestActivityKind'>
  worldAlertAtMillis?: number
  worldAlertUnreadCount?: number
  activeAtMillis: number
}

export function projectChatBundlePreview(
  bundle: Record<string, unknown>,
  kind: ArkmeSourceKind,
  viewerUserId: number,
  latestSequence: number,
  cached: ArkmeSourceItem | undefined,
): ChatBundlePreviewProjection {
  const chatSession = objectValue(bundle.session)
  const baseActiveAt = arkmeChatSortActiveAt(bundle, chatSession)
  if (isPrivacyLockedChatBundle(bundle)) {
    return {
      privacyLocked: true,
      latestPreview: '',
      latestPreviewUnavailable: false,
      activity: {},
      activeAtMillis: baseActiveAt,
    }
  }

  const latestPreviewBlock = objectValue(bundle.latest_preview)
  const latestRecord = objectValue(latestPreviewBlock.record)
  const latestPayload = objectValue(latestRecord.payload)
  const latestRelation = objectValue(latestPreviewBlock.relation)
  const latestPreviewState = normalizeLatestPreviewState(bundle.latest_preview_state ?? bundle.latestPreviewState)
  const activity = arkmeChatActivityPreview(bundle, viewerUserId)
  const worldAlert = kind === 'private_chat' ? arkmeWorldSubscriptionAlertPreview(bundle) : undefined

  const rawStatus = latestRecord.status
  const previewProtected = rawStatus === 4 || rawStatus === 'protected'
  const previewUnavailable = rawStatus === 3 || rawStatus === 'unavailable'
  const previewMissing = rawStatus === 2 || rawStatus === 'missing'
  const hasHydratedRecord = Object.keys(latestRecord).length > 0 && !previewMissing && !previewUnavailable && !previewProtected

  let regularPreview = ''
  if (previewProtected) {
    regularPreview = ARKME_PROTECTED_MESSAGE_PREVIEW
  } else if (previewUnavailable) {
    regularPreview = latestPreviewState !== 'confirmed_empty' && cached?.latestSequence === latestSequence
      ? cached.latestPreview ?? ''
      : ''
  } else if (hasHydratedRecord) {
    regularPreview = resolveArkmeMessagePreview(latestRecord, viewerUserId, {
      unrecognizedFallback: rawStatus === 1 || rawStatus === 'hydrated',
    }).text
  }

  if (latestPreviewState === 'scan_exhausted' && regularPreview === '' && cached?.latestSequence === latestSequence && cached.latestPreview) {
    regularPreview = cached.latestPreview
  }

  const displayOrderAt = numberValue(latestRelation.display_order_at ?? latestRelation.displayOrderAt)
  const attachAt = displayOrderAt > 0
    ? displayOrderAt
    : numberValue(latestRelation.attach_at ?? latestRelation.attachAt)
  const messageAt = attachAt > 0 ? attachAt : numberValue(latestPayload.send_at ?? latestRecord.send_at)

  let bestText = regularPreview
  let bestAt = bestText === '' ? 0 : messageAt
  let effectiveUnavailable = (previewUnavailable || latestPreviewState === 'scan_exhausted') && bestText === ''

  if (arkmeActivityPreviewWins(activity, bestText, bestAt)) {
    bestText = activity.latestPreview!
    bestAt = activity.latestActivityAtMillis ?? bestAt
    effectiveUnavailable = false
  }

  let activeAtMillis = baseActiveAt
  if (worldAlert !== undefined) {
    const compareAt = bestAt > 0 ? bestAt : (bestText === '' ? 0 : baseActiveAt)
    if (bestText === '' || worldAlert.publishedAtMillis >= compareAt) {
      bestText = worldAlert.previewText
      effectiveUnavailable = false
    }
    if (worldAlert.publishedAtMillis > activeAtMillis) {
      activeAtMillis = worldAlert.publishedAtMillis
    }
  }

  if (latestPreviewState === 'confirmed_empty' && bestText === '') {
    effectiveUnavailable = false
  }

  return {
    privacyLocked: false,
    latestPreview: bestText,
    latestPreviewUnavailable: effectiveUnavailable,
    ...(latestPreviewState === undefined ? {} : { latestPreviewState }),
    activity,
    ...(worldAlert !== undefined && worldAlert.publishedAtMillis > 0
      ? { worldAlertAtMillis: worldAlert.publishedAtMillis, worldAlertUnreadCount: worldAlert.unreadCount }
      : {}),
    activeAtMillis,
  }
}

function chunksOf<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof ArkmePluginError) return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return '未知错误'
}

function cloneSourceItem(value: ArkmeSourceItem): ArkmeSourceItem {
  return {
    ...value,
    ...(value.counterpartPresence === undefined ? {} : { counterpartPresence: cloneArkmeCounterpartPresence(value.counterpartPresence) ?? null }),
    ...(value.avatarRefs === undefined ? {} : { avatarRefs: [...value.avatarRefs] }),
    ...(value.groupAvatar === undefined ? {} : {
      groupAvatar: {
        ...value.groupAvatar,
        slots: value.groupAvatar.slots.map(slot => ({
          ...slot,
          ...(slot.fallback === undefined ? {} : { fallback: { ...slot.fallback } }),
        })),
      },
    }),
  }
}

function cloneSourceList(value: ArkmeSourceList): ArkmeSourceList {
  return { ...value, items: value.items.map(cloneSourceItem) }
}

function parseCacheKeyUserId(cacheKey: string): number | undefined {
  const separator = cacheKey.indexOf(':')
  if (separator <= 0) return undefined
  const parsed = Number(cacheKey.slice(0, separator))
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

export interface ArkmeSourceListInternalMeta {
  selfPrivacyEpoch?: string | undefined
  selfDirectoryEpoch?: number | undefined
  staleInvalidated?: boolean | undefined
}

interface SourceListFlightResult {
  page: ArkmeSourceList
  privacyEpoch?: number
  selfPrivacyEpoch?: string
  selfDirectoryEpoch?: number
  wasCurrent: boolean
}

export class SourceService {
  private readonly chatSourceCache = new Map<string, ArkmeSourceItem>()
  private readonly chatPrivacyEpochs = new Map<number, number>()
  private readonly selfDirectoryEpochs = new Map<number, number>()
  private readonly selfPrivacyObservers = new Map<number, Set<() => void>>()
  private readonly sourceListCache = new Map<string, CacheEntry<ArkmeSourceList>>()
  private readonly sourceListInFlight = new SharedReadGroup<SourceListFlightResult>()
  private readonly selfDirectoryContexts = new Map<number, CacheEntry<SelfDirectoryContext>>()
  private readonly selfDirectoryContextReads = new SharedReadGroup<SelfDirectoryContext>()
  private readonly groupAvatarSnapshotCache = new Map<string, CacheEntry<ArkmeGroupAvatarSnapshotProjection | null>>()
  private readonly topicDissolveProgress = new Map<string, {
    userId: number
    sourceRef: string
    parentSourceRef?: string
    progress: ArkmeTopicDissolveProgress
  }>()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly profile: ProfileService,
    private readonly recordReader: ArkmeSourceRecordReader,
    private readonly privacy = new ArkmePrivacyVisibilityService(runtime),
  ) {}

  async topicDissolveStatus(requestId: string): Promise<ArkmeTopicDissolveTask | undefined> {
    const session = await this.runtime.requireSession()
    const entry = this.topicDissolveProgress.get(requestId.trim())
    if (entry === undefined || entry.userId !== session.userId) return undefined
    return { ...entry.progress, sourceRef: entry.sourceRef, ...(entry.parentSourceRef === undefined ? {} : { parentSourceRef: entry.parentSourceRef }) }
  }

  async activeTopicDissolve(): Promise<ArkmeTopicDissolveTask | undefined> {
    const session = await this.runtime.requireSession()
    const tasks = [...this.topicDissolveProgress.values()].filter(entry => entry.userId === session.userId
      && entry.progress.stage !== 'completed' && entry.progress.stage !== 'failed')
    const entry = tasks.at(-1)
    return entry === undefined ? undefined : {
      ...entry.progress,
      sourceRef: entry.sourceRef,
      ...(entry.parentSourceRef === undefined ? {} : { parentSourceRef: entry.parentSourceRef }),
    }
  }

  private updateTopicDissolveProgress(
    requestId: string | undefined,
    userId: number,
    progress: Omit<ArkmeTopicDissolveProgress, 'requestId'>,
  ): void {
    const normalized = requestId?.trim() ?? ''
    if (normalized === '') return
    const existing = this.topicDissolveProgress.get(normalized)
    if (existing === undefined || existing.userId !== userId) return
    this.topicDissolveProgress.set(normalized, { ...existing, progress: { requestId: normalized, ...progress } })
  }

  cachedChatSource(userId: number, chatSessionUid: string): ArkmeSourceItem | undefined {
    return this.chatSourceCache.get(`${String(userId)}:${chatSessionUid}`)
  }

  cachedChatSourceByKey(cacheKey: string): ArkmeSourceItem | undefined {
    return this.chatSourceCache.get(cacheKey)
  }

  applyConfirmedChatPolicy(policy: ChatPolicySnapshot): void {
    const cacheKey = `${String(policy.user_id)}:${policy.chat_session_uid}`
    const cached = this.chatSourceCache.get(cacheKey)
    const privacyLocked = policy.privacy_state !== 1
    const privacyUnchanged = cached !== undefined && cached.privacyLocked === privacyLocked && !privacyLocked
    if (cached !== undefined) {
      const next: ArkmeSourceItem = {
        ...cached,
        isPinned: policy.pin_state === 2,
        isMuted: policy.mute_state === 2 || policy.notify_state === 2,
        privacyLocked,
        chatPolicyUpdatedAtMillis: policy.update_at,
        chatNotificationPolicyUpdatedAtMillis: policy.update_at,
      }
      if (privacyLocked) {
        delete next.latestPreviewUnavailable
      }
      this.storeChatSourceByKey(cacheKey, privacyLocked ? stripPrivacyLockedChatPreview(next) : next)
    }
    if (privacyUnchanged) {
      this.invalidateSourceListCache(policy.user_id, 'root', { preservePrivacyEpoch: true })
    } else {
      this.invalidateSourceListCache(policy.user_id, 'root')
    }
  }

  private projectChatSourceAttention(source: ArkmeSourceItem): ArkmeSourceItem {
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return source
    const attention = projectArkmeChatAttentionFromMuted(source.unreadCount, source.isMuted === true)
    return { ...source, ...attention }
  }

  private storeChatSourceByKey(cacheKey: string, source: ArkmeSourceItem): void {
    const existing = this.chatSourceCache.get(cacheKey)
    const projected = retainNewerArkmeChatPolicy(existing, source)
    const presence = mergeArkmeSourcePresence(existing, projected)
    const merged: ArkmeSourceItem = { ...projected }
    if (presence.counterpartPresence === undefined) {
      delete merged.counterpartPresence
      delete merged.presenceObservedAtMillis
    } else {
      merged.counterpartPresence = presence.counterpartPresence
      if (presence.presenceObservedAtMillis === undefined) delete merged.presenceObservedAtMillis
      else merged.presenceObservedAtMillis = presence.presenceObservedAtMillis
    }
    this.chatSourceCache.set(cacheKey, cloneSourceItem(this.projectChatSourceAttention(merged)))
  }

  /**
   * Server-owned tray summary. `summary` covers every visible conversation;
   * paginated `items` from this endpoint must never be summed as the Dock total.
   */
  async chatUnreadBadgeSummary(signal?: AbortSignal): Promise<ArkmeChatAttentionSummary> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/unread-snapshot',
      { limit: 1 },
      session,
      signal,
      { lane: 'background-read', key: 'chat:unread-badge-summary', bypassCache: true },
    )
    const summary = objectValue(data.summary)
    const badgeCount = integerLikeValue(summary.badge_count)
    const mutedUnreadCount = integerLikeValue(summary.muted_unread_count)
    const sessionCountWithUnread = integerLikeValue(summary.session_count_with_unread)
    const summaryVersion = integerLikeValue(summary.summary_version)
    const updatedAtMillis = integerLikeValue(summary.updated_at)
    const hasAttention = summary.has_attention
    if (![badgeCount, mutedUnreadCount, sessionCountWithUnread, summaryVersion, updatedAtMillis]
      .every(Number.isSafeInteger)
      || badgeCount < 0 || mutedUnreadCount < 0 || sessionCountWithUnread < 0
      || summaryVersion <= 0 || updatedAtMillis <= 0 || typeof hasAttention !== 'boolean') {
      throw new ArkmePluginError('chat-unread-summary-invalid', '聊天未读角标摘要响应不完整', true, 502)
    }
    return {
      badgeCount,
      mutedUnreadCount,
      sessionCountWithUnread,
      hasAttention,
      summaryVersion,
      updatedAtMillis,
    }
  }

  /** Resolve a remote-search owner into the same viewer-bound source used by the conversation UI. */
  async searchTargetSource(
    sourceKind: number,
    sourceUid: string,
    displayNameInput: string,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceItem | undefined> {
    const session = await this.runtime.requireSession()
    const displayName = displayNameInput.replace(/\s+/g, ' ').trim()
    if (sourceKind === 1) {
      return await this.sourceItem({
        version: 1,
        userId: session.userId,
        kind: 'default_category',
        ownerRef: 'uncategorized',
        displayName: '未分类',
      })
    }
    const ownerRef = sourceUid.trim()
    if (ownerRef === '') return undefined
    if (sourceKind === 2) {
      return await this.sourceItem({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef,
        displayName: displayName || '未命名主题',
      })
    }
    if (sourceKind !== 3) return undefined
    return (await this.chatSourcesBySessionUids([ownerRef], signal)).get(ownerRef)
  }

  private teamGroupSearcher?: (
    keyword: string,
    signal?: AbortSignal,
  ) => Promise<Array<{ sourceUid: string; title: string; targetSource: ArkmeSourceItem; isOwnerTeam?: boolean; teamName?: string }>>

  setTeamGroupSearcher(
    searcher: (
      keyword: string,
      signal?: AbortSignal,
    ) => Promise<Array<{ sourceUid: string; title: string; targetSource: ArkmeSourceItem; isOwnerTeam?: boolean; teamName?: string }>>,
  ): void {
    this.teamGroupSearcher = searcher
  }

  /** Search one canonical directory page, including names with no matching messages. */
  async searchConversationNames(options: { query: string; cursor?: string; signal?: AbortSignal }): Promise<ArkmeConversationNameSearchResult> {
    const keyword = options.query.trim().normalize('NFKC').toLocaleLowerCase()
    if (keyword === '') throw new ArkmePluginError('conversation-query-empty', '搜索关键词不能为空', false)
    const session = await this.runtime.requireSession()
    const [page, teamMatches] = await Promise.all([
      this.listSources('root', { limit: 50, firstPaint: true,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.signal === undefined ? {} : { signal: options.signal }) }),
      options.cursor === undefined && this.teamGroupSearcher
        ? this.teamGroupSearcher(keyword, options.signal).catch(() => [])
        : Promise.resolve([]),
    ])
    options.signal?.throwIfAborted()
    if (page.hasMore && (!page.nextCursor || page.nextCursor === options.cursor)) {
      throw new ArkmePluginError('conversation-search-incomplete', '会话名称查找未完成，请重试', true)
    }
    // Legacy private supplements sometimes store the viewer's remark as the
    // name snapshot. Resolve actual nicknames from the existing batched profile read.
    const peerIds = page.items.flatMap(item => item.kind === 'private_chat' && item.peerUserId !== undefined ? [item.peerUserId] : [])
    const profiles = peerIds.length === 0 ? new Map<number, ArkmePublicProfile>()
      : await this.profile.publicProfileSummariesByUserIds(peerIds, session, options.signal)
    const teamOwnedByUid = new Map<string, { sourceUid: string; title: string; targetSource: ArkmeSourceItem; isOwnerTeam?: boolean; teamName?: string }>()
    for (const match of teamMatches) {
      if (match.isOwnerTeam && !teamOwnedByUid.has(match.sourceUid)) {
        teamOwnedByUid.set(match.sourceUid, match)
      }
    }
    const items: ArkmeConversationNameSearchResult['items'] = []
    const seenUids = new Set<string>()
    for (const directorySource of page.items) {
      const nickname = profiles.get(directorySource.peerUserId ?? 0)?.nickname.trim() || directorySource.privateNickname
      const targetSource = nickname ? { ...directorySource, privateNickname: nickname } : directorySource
      if (targetSource.kind !== 'private_chat' && targetSource.kind !== 'group_chat') continue
      if (![targetSource.displayName, targetSource.privateNickname ?? ''].some(name => name.normalize('NFKC').toLocaleLowerCase().includes(keyword))) continue
      const ref = await this.openSourceRef(targetSource.sourceRef, session.userId)
      if (seenUids.has(ref.ownerRef)) continue
      seenUids.add(ref.ownerRef)
      const ownedTeamMatch = targetSource.kind === 'group_chat' ? teamOwnedByUid.get(ref.ownerRef) : undefined
      if (ownedTeamMatch) {
        items.push({
          sourceKind: 3,
          sourceUid: ownedTeamMatch.sourceUid,
          title: ownedTeamMatch.title || targetSource.displayName,
          targetSource: ownedTeamMatch.targetSource,
          ...(ownedTeamMatch.teamName ? { nickname: ownedTeamMatch.teamName } : {}),
        })
        continue
      }
      items.push({ sourceKind: 3, sourceUid: ref.ownerRef, title: targetSource.displayName, targetSource,
        ...(targetSource.privateNickname ? { nickname: targetSource.privateNickname } : {}) })
    }
    for (const match of teamMatches) {
      if (seenUids.has(match.sourceUid)) continue
      seenUids.add(match.sourceUid)
      items.push({
        sourceKind: 3,
        sourceUid: match.sourceUid,
        title: match.title,
        targetSource: match.targetSource,
        ...(match.teamName ? { nickname: match.teamName } : {}),
      })
    }
    options.signal?.throwIfAborted()
    return { items, hasMore: page.hasMore, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) }
  }

  /** Resolve only missing identities, without scanning or hydrating unrelated directory pages. */
  async chatSourcesBySessionUids(uids: readonly string[], signal?: AbortSignal): Promise<Map<string, ArkmeSourceItem>> {
    const session = await this.runtime.requireSession()
    const assertCurrent = async () => {
      signal?.throwIfAborted()
      const current = await this.runtime.requireSession()
      signal?.throwIfAborted()
      if (current.userId !== session.userId) throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    }
    const pending = new Set(uids.filter(uid => uid.trim() !== ''))
    const result = new Map<string, ArkmeSourceItem>()
    const cachedUids = new Set<string>()
    const initialEpoch = this.currentPrivacyEpoch(session.userId)
    for (const uid of pending) {
      const cached = this.cachedChatSource(session.userId, uid)
      if (cached !== undefined) { result.set(uid, cached); cachedUids.add(uid); pending.delete(uid) }
    }
    for (const batch of chunksOf([...pending].sort(), 50)) {
      await assertCurrent()
      const capturedEpoch = this.currentPrivacyEpoch(session.userId)
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/display-snapshots', { chat_session_uids: batch }, session, signal, { lane: 'interactive-read' },
      )
      await assertCurrent()
      const seen = new Set<string>()
      const invalid = () => new ArkmePluginError('chat-display-snapshot-invalid', '会话展示信息不完整，请重试', true, 502)
      if (!Array.isArray(data.items) || data.items.length > batch.length) throw invalid()
      const bundles = data.items.map(raw => {
        const bundle = objectValue(raw), uid = stringValue(objectValue(bundle.session).chat_session_uid).trim()
        if (!batch.includes(uid) || seen.has(uid)) throw invalid()
        seen.add(uid)
        return { uid, bundle }
      })
      const resolved = new Map<string, ArkmeSourceItem>()
      for (const { uid, bundle } of bundles) resolved.set(uid,
        await this.chatSourceFromBundle(bundle, session, this.cachedChatSource(session.userId, uid), []))
      await assertCurrent()
      for (const [uid, source] of resolved) {
        if (this.setChatSource(session.userId, uid, source, capturedEpoch)) {
          result.set(uid, this.cachedChatSource(session.userId, uid)!)
        } else {
          const currentCached = this.cachedChatSource(session.userId, uid)
          if (currentCached !== undefined) result.set(uid, currentCached)
        }
      }
    }
    await assertCurrent()
    if (cachedUids.size > 0 && initialEpoch !== this.currentPrivacyEpoch(session.userId)) {
      for (const uid of cachedUids) {
        const current = this.cachedChatSource(session.userId, uid)
        if (current === undefined) result.delete(uid)
        else result.set(uid, current)
      }
    }
    return result
  }

  currentPrivacyEpoch(userId: number): number {
    return this.chatPrivacyEpochs.get(userId) ?? 0
  }

  private bumpPrivacyEpoch(userId: number): number {
    const next = this.currentPrivacyEpoch(userId) + 1
    this.chatPrivacyEpochs.set(userId, next)
    return next
  }

  setChatSource(userId: number, chatSessionUid: string, source: ArkmeSourceItem, expectedEpoch?: number): boolean {
    if (expectedEpoch !== undefined && expectedEpoch !== this.currentPrivacyEpoch(userId)) {
      return false
    }
    this.storeChatSourceByKey(`${String(userId)}:${chatSessionUid}`, source)
    return true
  }

  setChatSourceByKey(cacheKey: string, source: ArkmeSourceItem, expectedEpoch?: number): boolean {
    if (expectedEpoch !== undefined) {
      const userId = parseCacheKeyUserId(cacheKey)
      if (userId !== undefined && expectedEpoch !== this.currentPrivacyEpoch(userId)) {
        return false
      }
    }
    this.storeChatSourceByKey(cacheKey, source)
    return true
  }

  private invalidateRootListCaches(userId: number): void {
    const scope = this.runtime.requestScope?.(userId)
    if (scope !== undefined) {
      this.runtime.invalidateKey?.(scope, 'directory:root:')
      const chatBaseUrl = this.runtime.config?.chatBaseUrl?.replace(/\/+$/, '')
      if (chatBaseUrl) {
        this.runtime.invalidateOwnerRead?.(scope, `${chatBaseUrl}/api/v1/chats/list`)
        this.runtime.invalidateOwnerRead?.(scope, `${chatBaseUrl}/api/v1/chats/display-snapshots`)
      }
    }
    const rootPrefix = `${String(userId)}:root:`
    for (const key of this.sourceListCache.keys()) {
      if (key.startsWith(rootPrefix)) this.sourceListCache.delete(key)
    }
    this.sourceListInFlight.invalidate(key => key.startsWith(rootPrefix))
  }

  deleteChatSource(userId: number, chatSessionUid: string): void {
    this.bumpPrivacyEpoch(userId)
    this.invalidateRootListCaches(userId)
    this.chatSourceCache.delete(`${String(userId)}:${chatSessionUid}`)
  }

  /**
   * Evict unverified chatSourceCache entries for `userId`.
   * When `authorizedUids` is supplied, retain only those authoritatively confirmed UIDs;
   * otherwise clear every cached direct/group chat entry owned by `userId`.
   */
  pruneChatSourceCache(userId: number, authorizedUids?: ReadonlySet<string>): void {
    this.bumpPrivacyEpoch(userId)
    this.invalidateRootListCaches(userId)
    const prefix = `${String(userId)}:`
    for (const key of this.chatSourceCache.keys()) {
      if (!key.startsWith(prefix)) continue
      const uid = key.slice(prefix.length)
      if (authorizedUids === undefined || !authorizedUids.has(uid)) {
        this.chatSourceCache.delete(key)
      }
    }
  }

  listCachedChatSourceUids(userId: number): string[] {
    const prefix = `${String(userId)}:`
    const uids: string[] = []
    for (const key of this.chatSourceCache.keys()) {
      if (!key.startsWith(prefix)) continue
      const uid = key.slice(prefix.length)
      if (uid !== '') uids.push(uid)
    }
    return uids
  }

  /**
   * Resolve the current viewer's private-chat labels for the supplied people.
   * The result is deliberately keyed only inside the Provider; callers project
   * the resolved label into their own viewer-bound response.
   */
  async privateDisplayNamesByUserIds(
    userIds: readonly number[],
    options: { signal?: AbortSignal } = {},
  ): Promise<Map<number, string>> {
    const labels = await this.privateChatViewerLabelsByUserIds(userIds, options)
    return new Map([...labels].map(([userId, label]) => [userId, label.displayName]))
  }

  /**
   * Resolve the current viewer's private-chat display label and its exact
   * remark source without compressing fallback snapshots into remark facts.
   */
  async privateChatViewerLabelsByUserIds(
    userIds: readonly number[],
    options: { signal?: AbortSignal } = {},
  ): Promise<Map<number, ArkmePrivateChatViewerLabel>> {
    const session = await this.runtime.requireSession()
    const remaining = new Set(userIds.filter(userId => Number.isSafeInteger(userId) && userId > 0 && userId !== session.userId))
    const labels = new Map<number, ArkmePrivateChatViewerLabel>()
    let pageCursor: Record<string, unknown> | undefined

    // The chat directory is paged newest-first. Bound the scan so an unusually
    // large history cannot make a viewer-label projection unbounded.
    for (let page = 0; page < 20 && remaining.size > 0; page += 1) {
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/list',
        { limit: 50, privacy_state: 1, ...(pageCursor === undefined ? {} : { page_cursor: pageCursor }) },
        session,
        options.signal,
        { lane: 'background-read', key: `private-chat-viewer-labels:${pageCursor === undefined ? 'first' : String(page)}` },
      )
      for (const raw of listValue(data.items)) {
        const bundle = objectValue(raw)
        const chatSession = objectValue(bundle.session)
        const sessionKind = numberValue(chatSession.session_kind)
        if (sessionKind !== 1 && sessionKind !== 3) continue
        const targetUserId = numberValue(objectValue(bundle.private_counterpart).user_id)
        if (!remaining.has(targetUserId)) continue
        const supplement = objectValue(bundle.private_supplement)
        const counterpart = objectValue(bundle.private_counterpart)
        const remark = stringValue(supplement.remark).trim()
        const displayName = remark
          || stringValue(supplement.counterpart_name_snapshot).trim()
          || stringValue(counterpart.display_name_snapshot).trim()
          || stringValue(supplement.pending_name).trim()
          || stringValue(counterpart.visible_phone).trim()
        if (displayName !== '') labels.set(targetUserId, { displayName, remark })
        remaining.delete(targetUserId)
      }
      if (data.has_more !== true) break
      const next = objectValue(data.next_page_cursor)
      if (Object.keys(next).length === 0) break
      pageCursor = next
    }
    return labels
  }

  /**
   * Read unified viewer-owned personal remarks from jotmo-chat batch-get.
   * Empty/cleared targets are omitted by the backend (tombstone-authoritative:
   * callers must never fall back to chat_private_supplement.remark).
   */
  async batchGetContactRemarks(
    userIds: readonly RecordOwnerId[],
    options: { signal?: AbortSignal; bypassCache?: boolean } = {},
  ): Promise<Map<RecordOwnerId, { remark: string; revision: number }>> {
    const session = await this.runtime.requireSession()
    const uniqueIds: number[] = []
    const seen = new Set<number>()
    for (const rawId of userIds) {
      const id = recordOwnerId(rawId)
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id === session.userId || seen.has(id)) continue
      seen.add(id)
      uniqueIds.push(id)
    }
    const remarks = new Map<RecordOwnerId, { remark: string; revision: number }>()
    for (let i = 0; i < uniqueIds.length; i += CONTACT_REMARK_MAX_BATCH_IDS) {
      options.signal?.throwIfAborted()
      const chunk = uniqueIds.slice(i, i + CONTACT_REMARK_MAX_BATCH_IDS)
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/contacts/remarks/batch-get',
        { user_ids: chunk },
        session,
        options.signal,
        {
          lane: 'background-read',
          key: `contact-remarks:batch:${chunk.slice().sort((a, b) => a - b).join(',')}`,
          failureCooldownMs: 2_000,
          bypassCache: options.bypassCache === true,
        },
      )
      for (const value of listValue(data.items)) {
        const raw = objectValue(value)
        const targetUserId = recordOwnerId(raw.user_id)
        if (typeof targetUserId !== 'number' || !seen.has(targetUserId)) continue
        const remark = stringValue(raw.remark).trim()
        if (remark === '') continue
        const revisionRaw = Number(raw.revision)
        const revision = Number.isSafeInteger(revisionRaw) && revisionRaw >= 0 ? revisionRaw : 0
        remarks.set(targetUserId, { remark, revision })
      }
    }
    return remarks
  }

  /**
   * Resolve only viewer-owned contact remarks for the supplied people.
   * Uses unified batch-get (tombstone-safe) and deliberately never falls back
   * to private nicknames, snapshots, or chat_private_supplement.remark.
   */
  async privateRemarksByUserIds<T extends RecordOwnerId>(
    userIds: readonly T[],
    options: { signal?: AbortSignal; bypassCache?: boolean } = {},
  ): Promise<Map<T, string>> {
    const entries = await this.batchGetContactRemarks(userIds, options)
    const remarks = new Map<T, string>()
    for (const [id, entry] of entries) {
      if (entry.remark !== '') remarks.set(id as T, entry.remark)
    }
    return remarks
  }

  invalidateContactRemarkCache(userId: number): void {
    const scope = this.runtime.requestScope?.(userId)
    if (scope !== undefined) {
      this.runtime.invalidateKey?.(scope, 'contact-remarks:')
      this.runtime.invalidateKey?.(scope, 'directory:contacts:')
      const chatBaseUrl = this.runtime.config?.chatBaseUrl?.replace(/\/+$/, '')
      if (chatBaseUrl) {
        this.runtime.invalidateOwnerRead?.(scope, `${chatBaseUrl}/api/v1/chats/contacts/remarks/batch-get`)
        this.runtime.invalidateOwnerRead?.(scope, `${chatBaseUrl}/api/v1/chats/contacts/list`)
      }
    }
    this.invalidateSourceListCache(userId, 'root', { preservePrivacyEpoch: true })
  }

  applyContactRemarkUpdate(userId: number, targetUserId: number, remark: string): void {
    const prefix = `${String(userId)}:`
    const trimmed = remark.trim()
    for (const [key, cached] of this.chatSourceCache) {
      if (!key.startsWith(prefix) || cached.kind !== 'private_chat' || cached.peerUserId !== targetUserId) continue
      const nextDisplayName = trimmed || cached.privateNickname || cached.displayName || '未命名会话'
      const next: ArkmeSourceItem = { ...cached, displayName: nextDisplayName }
      if (trimmed === '') delete next.remark
      else next.remark = trimmed
      this.chatSourceCache.set(key, next)
    }
  }

  invalidateGroupAvatar(userId: number, chatSessionUid: string): void {
    this.groupAvatarSnapshotCache.delete(`${String(userId)}:${chatSessionUid}`)
  }

  dispose(): void {
    for (const userId of this.chatPrivacyEpochs.keys()) this.bumpPrivacyEpoch(userId)
    for (const userId of this.selfDirectoryEpochs.keys()) this.bumpSelfDirectoryEpoch(userId)
    this.selfPrivacyObservers.clear()
    this.chatSourceCache.clear()
    this.sourceListCache.clear()
    this.sourceListInFlight.clear()
    this.selfDirectoryContexts.clear()
    this.selfDirectoryContextReads.clear()
    this.groupAvatarSnapshotCache.clear()
    this.topicDissolveProgress.clear()
  }

  currentSelfDirectoryEpoch(userId: number): number {
    return this.selfDirectoryEpochs.get(userId) ?? 0
  }

  private bumpSelfDirectoryEpoch(userId: number): number {
    const next = this.currentSelfDirectoryEpoch(userId) + 1
    this.selfDirectoryEpochs.set(userId, next)
    return next
  }

  private notifySelfPrivacyObservers(userId: number): void {
    const observers = this.selfPrivacyObservers.get(userId)
    if (!observers || observers.size === 0) return
    for (const notify of [...observers]) {
      try { notify() } catch { /* Best-effort local abort notification. */ }
    }
  }

  async createTopic(
    titleInput: string,
    parentSourceRef?: string,
    options: { contextSourceRef?: string; signal?: AbortSignal; expectedAccountScope?: string } = {},
  ): Promise<ArkmeTopicCreateResult> {
    const session = await this.runtime.requireSession()
    const currentAccountScope = `${this.runtime.config.environment}:${String(session.userId)}`
    if (options.expectedAccountScope !== undefined && options.expectedAccountScope !== currentAccountScope) {
      throw new ArkmePluginError('account-changed', '账号已切换，请重新创建主题', false, 409)
    }
    if (options.contextSourceRef !== undefined) await this.openSourceRef(options.contextSourceRef, session.userId)
    const title = titleInput.trim()
    if (title === '' || Array.from(title).length > 100) {
      throw new ArkmePluginError('topic-title-invalid', '主题名称不能为空或超过 100 个字符', false)
    }

    let parentTopicUid: string | undefined
    if (parentSourceRef !== undefined) {
      const parent = await this.openSourceRef(parentSourceRef, session.userId)
      if (parent.kind !== 'topic') {
        throw new ArkmePluginError('topic-parent-invalid', '只能在主题下创建子主题', false)
      }
      parentTopicUid = parent.ownerRef
    }

    const finalSession = await this.runtime.requireSession()
    const finalAccountScope = `${this.runtime.config.environment}:${String(finalSession.userId)}`
    if (finalSession.userId !== session.userId
      || (options.expectedAccountScope !== undefined && options.expectedAccountScope !== finalAccountScope)) {
      throw new ArkmePluginError('account-changed', '账号已切换，请重新创建主题', false, 409)
    }
    options.signal?.throwIfAborted()
    const createdAtMillis = Date.now()
    const created = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/topics/create',
      {
        title,
        show_in_home: true,
        privacy_state: 1,
        extra: { source: 'dsh-arkme' },
      },
      session,
      options.signal,
      { trackWriteOutcome: true },
    ).finally(() => { this.invalidateSourceListCache(session.userId, 'send_to_self') })
    const topicUid = stringValue(created.topic_uid).trim()
    if (topicUid === '' || numberValue(created.status) !== 1) {
      throw new ArkmePluginError('topic-create-contract-invalid', '主题创建响应不完整', true, 502)
    }

    const sourceRef = await this.sealSourceRef(session.userId, 'topic', topicUid, title)
    const topicHierarchyKey = await this.topicHierarchyKey(session.userId, topicUid)
    if (parentTopicUid !== undefined) {
      try {
        const bound = await this.runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/topics/hierarchy/bind',
          { parent_topic_uid: parentTopicUid, child_topic_uid: topicUid },
          session,
        )
        if (numberValue(objectValue(bound.relation).status) !== 1) {
          throw new ArkmePluginError('topic-hierarchy-bind-contract-invalid', '子主题层级响应不完整', true, 502)
        }
      } catch (bindError) {
        try {
          const rolledBack = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/topics/update',
            {
              topic_uid: topicUid,
              title,
              show_in_home: true,
              privacy_state: 1,
              status: 2,
              extra: { source: 'dsh-arkme' },
            },
            session,
          )
          if (stringValue(rolledBack.topic_uid).trim() !== topicUid || !booleanValue(rolledBack.updated)) {
            throw new ArkmePluginError('topic-rollback-contract-invalid', '子主题清理响应不完整', true, 502)
          }
        } catch {
          return {
            source: {
              sourceRef,
              topicHierarchyKey,
              kind: 'topic',
              displayName: title,
              activeAtMillis: createdAtMillis,
              unreadCount: 0,
              recordCount: 0,
            },
            warning: '主题已创建，但父子关系添加及自动清理均未完成，请在根主题列表中检查后重试',
          }
        }
        throw new ArkmePluginError(
          'topic-hierarchy-bind-failed',
          '未能创建子主题，已自动清理，请重试',
          true,
          409,
          { cause: bindError },
        )
      } finally {
        this.invalidateSourceListCache(session.userId, 'send_to_self')
      }
    }

    return {
      source: {
        sourceRef,
        topicHierarchyKey,
        ...(parentSourceRef !== undefined && parentTopicUid !== undefined ? {
          parentSourceRef,
          parentTopicHierarchyKey: await this.topicHierarchyKey(session.userId, parentTopicUid),
        } : {}),
        kind: 'topic',
        displayName: title,
        activeAtMillis: createdAtMillis,
        unreadCount: 0,
        recordCount: 0,
      },
    }
  }

  async renameTopic(sourceRef: string, titleInput: string): Promise<ArkmeTopicRenameResult> {
    const session = await this.runtime.requireSession()
    const topic = await this.openSourceRef(sourceRef, session.userId)
    if (topic.kind !== 'topic') {
      throw new ArkmePluginError('topic-rename-invalid', '只能重命名主题', false)
    }
    const title = titleInput.trim()
    if (title === '' || Array.from(title).length > 100) {
      throw new ArkmePluginError('topic-title-invalid', '主题名称不能为空或超过 100 个字符', false)
    }
    if (title === topic.displayName) return { sourceRef, displayName: title }
    const updated = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/topics/update',
      {
        topic_uid: topic.ownerRef,
        title,
        show_in_home: true,
        privacy_state: 1,
        status: 1,
        extra: { source: 'dsh-arkme' },
      },
      session,
    )
    if (stringValue(updated.topic_uid).trim() !== topic.ownerRef || !booleanValue(updated.updated)) {
      throw new ArkmePluginError('topic-rename-contract-invalid', '主题重命名响应不完整，请重试', true, 502)
    }
    this.invalidateSourceListCache(session.userId, 'send_to_self')
    return {
      sourceRef: await this.sealSourceRef(session.userId, 'topic', topic.ownerRef, title),
      displayName: title,
    }
  }

  /** Resolve the hidden system destination without loading its records or directory. */
  async hiddenTopicSource(sourceRef: string, signal?: AbortSignal): Promise<ArkmeSourceItem | null> {
    const session = await this.runtime.requireSession()
    const topic = await this.openSourceRef(sourceRef, session.userId)
    if (topic.kind !== 'topic') return null
    let metadata: TopicMetadata
    try {
      metadata = await readTopicMetadata(this.runtime, session, topic.ownerRef, signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof ArkmePluginError && (!error.retryable || error.httpStatus === 403 || error.httpStatus === 404)) return null
      throw error
    }
    signal?.throwIfAborted()
    if (metadata.topicKind !== ARKME_DSH_INPUT_TOPIC_KIND || metadata.privacyState === 2) return null
    const source = {
      ...await this.sourceItem(topic),
      topicKind: metadata.topicKind,
      displayName: arkmeTopicDisplayName(topic.displayName, metadata.topicKind),
    }
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('source-account-changed', '账号已切换，请重新打开主题', true, 409)
    }
    return source
  }

  /** Reuse the record owner's topic policy, without replaying title/privacy defaults. */
  async topicHomeVisibility(sourceRef: string, showInHome?: boolean, signal?: AbortSignal): Promise<{ showInHome: boolean }> {
    const session = await this.runtime.requireSession()
    const topic = await this.openSourceRef(sourceRef, session.userId)
    if (topic.kind !== 'topic') throw new ArkmePluginError('topic-policy-invalid', '请选择主题', false)
    if (showInHome === undefined) {
      const metadata = await readTopicMetadata(this.runtime, session, topic.ownerRef, signal)
      return { showInHome: metadata.showInHome }
    }
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/topics/display/policy/set',
      { topic_uid: topic.ownerRef, show_in_home: showInHome },
      session,
      // Detach obsolete reads, but let a submitted preference write complete
      // and invalidate projections even if its settings surface has closed.
      undefined,
    )
    const value = data.show_in_home
    if (typeof value !== 'boolean') throw new ArkmePluginError('topic-policy-contract-invalid', '主题设置响应不完整，请重试', true, 502)
    this.invalidateSourceListCache(session.userId, 'send_to_self')
    return { showInHome: value }
  }

  /**
   * Dissolving a topic promotes its direct children and moves the topic's own
   * records into its parent. Root-topic records return to the default category.
   */
  async dissolveTopic(
    sourceRef: string,
    parentSourceRef: string | undefined,
    childSourceRefs: readonly string[],
    requestId?: string,
    expectedRecordCount?: number,
  ): Promise<ArkmeTopicDissolveResult> {
    const session = await this.runtime.requireSession()
    let totalRecordCount = Math.max(0, Math.trunc(expectedRecordCount ?? 0))
    let completedRecordCount = 0
    const report = (
      stage: ArkmeTopicDissolveProgress['stage'],
      error?: string,
    ) => {
      this.updateTopicDissolveProgress(requestId, session.userId, {
        stage, completedRecordCount, totalRecordCount, ...(error === undefined ? {} : { error }),
      })
    }
    const normalizedRequestId = requestId?.trim() ?? ''
    if (normalizedRequestId !== '') {
      this.topicDissolveProgress.set(normalizedRequestId, {
        userId: session.userId, sourceRef,
        ...(parentSourceRef === undefined ? {} : { parentSourceRef }),
        progress: { requestId: normalizedRequestId, stage: 'reading', completedRecordCount: 0, totalRecordCount },
      })
    }
    report('reading')
    try {
    const topic = await this.openSourceRef(sourceRef, session.userId)
    if (topic.kind !== 'topic') {
      throw new ArkmePluginError('topic-dissolve-invalid', '只能解散主题', false)
    }
    const parent = parentSourceRef === undefined ? undefined : await this.openSourceRef(parentSourceRef, session.userId)
    if (parent !== undefined && parent.kind !== 'topic') {
      throw new ArkmePluginError('topic-dissolve-parent-invalid', '主题父级无效，请刷新后重试', false)
    }
    const childRefs = [...new Set(childSourceRefs.map(value => value.trim()).filter(value => value !== '' && value !== sourceRef))]
    const children = await Promise.all(childRefs.map(async childRef => {
      const child = await this.openSourceRef(childRef, session.userId)
      if (child.kind !== 'topic' || child.ownerRef === topic.ownerRef) {
        throw new ArkmePluginError('topic-dissolve-child-invalid', '子主题信息无效，请刷新后重试', false)
      }
      return { sourceRef: childRef, topic: child }
    }))
    const recordUids = await this.topicRecordUids(topic.ownerRef, session, completed => {
      completedRecordCount = completed
      totalRecordCount = Math.max(totalRecordCount, completed)
      report('reading')
    })
    totalRecordCount = recordUids.length
    completedRecordCount = 0
    report('migrating')
    const movedRecordUids = await this.moveTopicRecordsForDissolve(
      topic.ownerRef, parent?.ownerRef, recordUids, session,
      completed => { completedRecordCount = completed; report('migrating') },
    )
    const movedChildren: Array<{ sourceRef: string; topic: ArkmeSourceRefPayload }> = []
    try {
      report('promoting')
      for (const child of children) {
        const moved = await this.moveTopicHierarchyForDissolve(child.topic.ownerRef, topic.ownerRef, parent?.ownerRef, session)
        if (!moved) throw new ArkmePluginError('topic-dissolve-child-move-contract-invalid', '子主题转移失败，未解散当前主题', true, 502)
        movedChildren.push(child)
      }
      report('dissolving')
      const dissolved = await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/topics/update',
        {
          topic_uid: topic.ownerRef,
          title: topic.displayName,
          show_in_home: true,
          privacy_state: 1,
          status: 2,
          extra: { source: 'dsh-arkme' },
        },
        session,
      )
      if (stringValue(dissolved.topic_uid).trim() !== topic.ownerRef || !booleanValue(dissolved.updated)) {
        throw new ArkmePluginError('topic-dissolve-contract-invalid', '主题解散响应不完整，请重试', true, 502)
      }
    } catch (cause) {
      await this.rollbackDissolvedTopicChildren(movedChildren, topic.ownerRef, parent?.ownerRef, session)
      await this.rollbackDissolvedTopicRecords(topic.ownerRef, parent?.ownerRef, movedRecordUids, session)
      throw cause
    }
    this.invalidateSourceListCache(session.userId, 'send_to_self')
    const result = {
      sourceRef,
      movedChildSourceRefs: movedChildren.map(child => child.sourceRef),
      movedRecordCount: movedRecordUids.length,
      ...(parentSourceRef === undefined ? {} : { recordTargetSourceRef: parentSourceRef }),
    }
    completedRecordCount = movedRecordUids.length
    report('completed')
    return result
    } catch (cause) {
      report('failed', safeFailureMessage(cause))
      throw cause
    }
  }

  private async topicRecordUids(
    topicUid: string,
    session: ArkmeSessionCredentials,
    onProgress?: (loadedRecordCount: number) => void,
  ): Promise<string[]> {
    const recordUids = new Set<string>()
    const seenCursors = new Set<string>()
    let cursorSendAt: number | undefined
    let cursorRecordUid: string | undefined
    for (let pageIndex = 0; pageIndex < 1_000; pageIndex += 1) {
      const page = await readTopicRecordPage(this.runtime, session, topicUid, {
        limit: 100,
        ...(cursorSendAt === undefined || cursorRecordUid === undefined ? {} : { cursor: { sendAtMillis: cursorSendAt, itemUid: cursorRecordUid } }),
      })
      for (const raw of page.records) {
        recordUids.add(stringValue(objectValue(raw).record_uid).trim())
      }
      onProgress?.(recordUids.size)
      if (!page.hasMore) return [...recordUids]
      const nextSendAt = page.nextCursor?.sendAtMillis ?? 0
      const nextRecordUid = page.nextCursor?.itemUid ?? ''
      const cursorKey = `${String(nextSendAt)}:${nextRecordUid}`
      if (nextSendAt <= 0 || nextRecordUid === '' || seenCursors.has(cursorKey)) {
        throw new ArkmePluginError('topic-dissolve-record-page-invalid', '主题快记加载不完整，未解散主题，请刷新后重试', true, 502)
      }
      seenCursors.add(cursorKey)
      cursorSendAt = nextSendAt
      cursorRecordUid = nextRecordUid
    }
    throw new ArkmePluginError('topic-dissolve-record-page-limit', '主题快记过多，未解散主题，请稍后重试', true, 409)
  }

  private async moveTopicRecordsForDissolve(
    sourceTopicUid: string, targetTopicUid: string | undefined, recordUids: readonly string[], session: ArkmeSessionCredentials,
    onProgress?: (completedRecordCount: number) => void,
  ): Promise<string[]> {
    const moved: string[] = []
    try {
      let nextIndex = 0
      let failure: unknown
      const moveOne = async (recordUid: string) => {
        let targetBound = false
        try {
          if (targetTopicUid !== undefined) {
            const bound = await this.runtime.authenticatedPost<Record<string, unknown>>(
              '/api/v1/topics/records/bind',
              { topic_uid: targetTopicUid, record_uid: recordUid, rel_kind: 1, is_primary: true }, session,
            )
            if (stringValue(bound.rel_uid).trim() === '') throw new ArkmePluginError('topic-dissolve-record-bind-contract-invalid', '快记迁移失败，请重试', true, 502)
            targetBound = true
          }
          const unbound = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/topics/records/unbind', { topic_uid: sourceTopicUid, record_uid: recordUid }, session,
          )
          if (stringValue(unbound.rel_uid).trim() === '') throw new ArkmePluginError('topic-dissolve-record-unbind-contract-invalid', '快记迁移失败，请重试', true, 502)
          moved.push(recordUid)
          onProgress?.(moved.length)
        } catch (cause) {
          if (targetBound && targetTopicUid !== undefined) {
            await this.runtime.authenticatedPost<Record<string, unknown>>(
              '/api/v1/topics/records/unbind', { topic_uid: targetTopicUid, record_uid: recordUid }, session,
            ).catch(() => undefined)
          }
          throw cause
        }
      }
      const worker = async () => {
        while (failure === undefined) {
          const index = nextIndex
          nextIndex += 1
          if (index >= recordUids.length) return
          try {
            await moveOne(recordUids[index]!)
          } catch (cause) {
            failure = cause
            return
          }
        }
      }
      await Promise.all(Array.from(
        { length: Math.min(TOPIC_DISSOLVE_RECORD_CONCURRENCY, recordUids.length) },
        () => worker(),
      ))
      if (failure !== undefined) throw failure
      return moved
    } catch (cause) {
      await this.rollbackDissolvedTopicRecords(sourceTopicUid, targetTopicUid, moved, session)
      throw new ArkmePluginError('topic-dissolve-record-move-failed', '快记迁移失败，未解散主题，请重试', true, 409, { cause })
    }
  }

  private async rollbackDissolvedTopicRecords(
    sourceTopicUid: string, targetTopicUid: string | undefined, recordUids: readonly string[], session: ArkmeSessionCredentials,
  ): Promise<void> {
    for (const recordUid of [...recordUids].reverse()) {
      await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/topics/records/bind', { topic_uid: sourceTopicUid, record_uid: recordUid, rel_kind: 1, is_primary: true }, session,
      ).catch(() => undefined)
      if (targetTopicUid !== undefined) {
        await this.runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/topics/records/unbind', { topic_uid: targetTopicUid, record_uid: recordUid }, session,
        ).catch(() => undefined)
      }
    }
  }

  private async moveTopicHierarchyForDissolve(
    topicUid: string, previousParentTopicUid: string, nextParentTopicUid: string | undefined, session: ArkmeSessionCredentials,
  ): Promise<boolean> {
    const moved = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/topics/hierarchy/move',
      {
        topic_uid: topicUid,
        previous_parent_topic_uid: previousParentTopicUid,
        parent_topic_uid: nextParentTopicUid ?? '',
        insert_before_topic_uid: '',
      },
      session,
    )
    return stringValue(moved.topic_uid).trim() === topicUid
      && stringValue(moved.parent_topic_uid).trim() === (nextParentTopicUid ?? '')
      && numberValue(moved.sibling_order) > 0
  }

  private async rollbackDissolvedTopicChildren(
    children: readonly { sourceRef: string; topic: ArkmeSourceRefPayload }[],
    topicUid: string,
    parentTopicUid: string | undefined,
    session: ArkmeSessionCredentials,
  ): Promise<void> {
    for (const child of [...children].reverse()) {
      await this.moveTopicHierarchyForDissolve(child.topic.ownerRef, parentTopicUid ?? '', topicUid, session).catch(() => false)
    }
  }

  /** Move a topic atomically, including its persisted order among siblings. */
  async moveTopicHierarchy(
    sourceRef: string,
    currentParentSourceRef: string | undefined,
    nextParentSourceRef: string | undefined,
    insertBeforeSourceRef: string | undefined,
  ): Promise<ArkmeTopicHierarchyMoveResult> {
    const session = await this.runtime.requireSession()
    const topic = await this.openSourceRef(sourceRef, session.userId)
    if (topic.kind !== 'topic') {
      throw new ArkmePluginError('topic-hierarchy-move-invalid', '只能调整主题层级', false)
    }
    const resolveTopic = async (reference: string | undefined): Promise<string | undefined> => {
      if (reference === undefined) return undefined
      const item = await this.openSourceRef(reference, session.userId)
      if (item.kind !== 'topic') {
        throw new ArkmePluginError('topic-hierarchy-parent-invalid', '只能移动到主题下', false)
      }
      if (item.ownerRef === topic.ownerRef) {
        throw new ArkmePluginError('topic-hierarchy-cycle', '不能移动到自身下', false)
      }
      return item.ownerRef
    }
    const currentParentUid = await resolveTopic(currentParentSourceRef)
    const nextParentUid = await resolveTopic(nextParentSourceRef)
    const insertBeforeUid = await resolveTopic(insertBeforeSourceRef)
    if (insertBeforeUid === topic.ownerRef) {
      throw new ArkmePluginError('topic-hierarchy-insert-before-invalid', '不能插入到自身之前', false)
    }
    const moved = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/topics/hierarchy/move',
      {
        topic_uid: topic.ownerRef,
        previous_parent_topic_uid: currentParentUid ?? '',
        parent_topic_uid: nextParentUid ?? '',
        insert_before_topic_uid: insertBeforeUid ?? '',
      },
      session,
    )
    const movedTopicUid = stringValue(moved.topic_uid).trim()
    const movedParentUid = stringValue(moved.parent_topic_uid).trim()
    const siblingOrder = numberValue(moved.sibling_order)
    if (movedTopicUid !== topic.ownerRef || movedParentUid !== (nextParentUid ?? '') || siblingOrder <= 0) {
      throw new ArkmePluginError('topic-hierarchy-move-contract-invalid', '主题移动响应不完整，请刷新后重试', true, 502)
    }
    this.invalidateSourceListCache(session.userId, 'send_to_self')
    return {
      sourceRef,
      ...(nextParentSourceRef === undefined ? {} : { parentSourceRef: nextParentSourceRef }),
      siblingOrder,
    }
  }

  /** Lightweight personal-topic choices; independent of conversation cards and their summaries. */
  async listTopicCandidates(keyword: string, cursor?: string, signal?: AbortSignal): Promise<Pick<ArkmeSourceList, 'items' | 'hasMore' | 'nextCursor'>> {
    const session = await this.runtime.requireSession()
    const page = cursor === undefined ? undefined : this.decodeTopicDirectoryCursor(cursor)
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/topics/display/list', {
      keyword: keyword.trim(), privacy_state: 1, limit: 100,
      ...(page?.pageCursor === undefined ? {} : { page_cursor: page.pageCursor }),
      ...(page?.pageCursor !== undefined || page?.offset === undefined ? {} : { offset: page.offset }),
    }, session, signal, { lane: 'interactive-read' })
    signal?.throwIfAborted()
    const items: ArkmeSourceItem[] = []
    const seen = new Set<string>()
    for (const raw of listValue(data.items)) {
      const entry = objectValue(raw)
      const core = objectValue(entry.topic_core)
      if (arkmePrivacyLockedTopic(entry) || core.status !== 1) continue
      const topicKind = numberValue(core.kind) || 1
      if (!arkmeSourceAllowsUserWrite({ kind: 'topic', topicKind })) continue
      const topicUid = stringValue(core.topic_uid).trim()
      const title = stringValue(core.title).trim()
      if (!topicUid || !title || seen.has(topicUid)) continue
      seen.add(topicUid)
      const recordCount = objectValue(entry.summary).record_count
      items.push({ kind: 'topic', topicKind, displayName: title, activeAtMillis: numberValue(core.update_at), unreadCount: 0,
        ...(typeof recordCount === 'number' && Number.isSafeInteger(recordCount) && recordCount >= 0 ? { recordCount } : {}),
        sourceRef: await this.sealSourceRef(session.userId, 'topic', topicUid, title),
        topicHierarchyKey: await this.topicHierarchyKey(session.userId, topicUid),
      })
    }
    const pageCursor = objectValue(data.next_page_cursor ?? data.next_cursor)
    const offset = numberValue(data.next_offset)
    const hasCursor = Object.keys(pageCursor).length > 0
    if (data.has_more === true && !hasCursor && offset <= 0) {
      throw new ArkmePluginError('topic-candidates-incomplete', '主题列表加载不完整，请重试', true, 502)
    }
    return { items, hasMore: data.has_more === true,
      ...(data.has_more !== true ? {} : { nextCursor: this.encodeTopicDirectoryCursor(hasCursor ? { pageCursor } : { offset }) }),
    }
  }

  /**
   * Verify referenced topic_uids still exist, are active, unlocked, and user-writable for this account.
   * Uses lightweight per-topic metadata reads with bounded concurrency (<=4) instead of scanning full topic lists.
   */
  async verifyWritableTopicUids(
    topicUids: ReadonlySet<string>,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Map<string, { displayName: string }>> {
    const verified = new Map<string, { displayName: string }>()
    const uids = [...topicUids]
    if (uids.length === 0) return verified
    const concurrency = Math.min(4, uids.length)
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        signal?.throwIfAborted()
        const index = cursor
        if (index >= uids.length) return
        cursor += 1
        const topicUid = uids[index]!
        let data: Record<string, unknown>
        try {
          data = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/topics/display/metadata',
            { topic_uid: topicUid },
            session,
            signal,
            { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
          )
        } catch (error) {
          signal?.throwIfAborted()
          if (error instanceof ArkmePluginError) {
            if (error.code === 'login-required' || error.code === 'login-expired' || error.code === 'account-unavailable'
              || error.httpStatus === 401) {
              throw error
            }
            // Record service uses business code 2001 (NotFound) wrapped by ServiceRuntime as httpStatus=502/retryable=true.
            if (error.code === 'arkme-code-2001' || error.code === 'arkme-code-403' || error.code === 'arkme-code-404'
              || error.code === 'arkme-code-40004'
              || !error.retryable || error.httpStatus === 403 || error.httpStatus === 404) {
              continue
            }
          }
          throw error
        }
        signal?.throwIfAborted()
        const core = objectValue(data.topic_core)
        if (stringValue(core.topic_uid).trim() !== topicUid) continue
        if (core.status !== undefined && core.status !== 1) continue
        if (core.privacy_state !== 1) continue
        const topicKind = typeof core.kind === 'number' && Number.isSafeInteger(core.kind) && core.kind > 0 ? core.kind : 0
        if (topicKind <= 0 || !arkmeSourceAllowsUserWrite({ kind: 'topic', topicKind })) continue
        const title = stringValue(core.title).trim()
        verified.set(topicUid, { displayName: title })
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()))
    return verified
  }

  async listSources(
    directory: ArkmeSourceDirectory,
    options: {
      limit?: number
      cursor?: string
      signal?: AbortSignal
      refresh?: boolean
      firstPaint?: boolean
      background?: boolean
      internalMeta?: ArkmeSourceListInternalMeta
    } = {},
  ): Promise<ArkmeSourceList> {
    options.signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    options.signal?.throwIfAborted()
    // Topic hierarchies require their parent and child to arrive in the same response.
    // The topics endpoint supports up to 100 items, while chat directories stay capped at 50.
    const maxLimit = directory === 'send_to_self' ? 100 : 50
    const limit = Math.min(maxLimit, Math.max(1, Math.trunc(options.limit ?? 30)))
    const cursor = options.cursor?.trim() ?? ''
    if (directory === 'send_to_self' && options.refresh === true && cursor === '') {
      this.selfDirectoryContexts.delete(session.userId)
      this.selfDirectoryContextReads.invalidate(key => key === String(session.userId))
    }
    const pageCachePrefix = `${String(session.userId)}:${directory}:${String(limit)}:${cursor}:`
    const cacheKey = `${pageCachePrefix}${options.firstPaint === true ? 'first' : 'full'}`
    const isRootDirectory = directory === 'root'
    const isSelfDirectory = directory === 'send_to_self'
    const cursorTopicPage = isSelfDirectory && cursor !== '' ? this.decodeTopicDirectoryCursor(cursor) : undefined
    const expectedCursorPrivacyEpoch = cursorTopicPage?.privacyEpoch
    const expectedCursorDirectoryEpoch = cursorTopicPage?.directoryEpoch
    const maxAttempts = isRootDirectory || (isSelfDirectory && cursor === '')
      ? MAX_PRIVACY_EPOCH_RETRIES + 1
      : 1
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      options.signal?.throwIfAborted()
      const isPrivacyRetry = attempt > 0
      if (isSelfDirectory && isPrivacyRetry) {
        this.selfDirectoryContexts.delete(session.userId)
        this.selfDirectoryContextReads.invalidate(key => key === String(session.userId))
      }
      this.pruneSourceListCache()
      const cached = this.sourceListCache.get(cacheKey)
      const currentEpoch = isRootDirectory ? this.currentPrivacyEpoch(session.userId) : undefined
      const currentSelfPrivacyEpoch = isSelfDirectory ? this.privacy.currentEpoch?.(session.userId) : undefined
      const currentSelfDirectoryEpoch = isSelfDirectory ? this.currentSelfDirectoryEpoch(session.userId) : undefined
      if ((expectedCursorPrivacyEpoch !== undefined
        && currentSelfPrivacyEpoch !== undefined
        && expectedCursorPrivacyEpoch !== currentSelfPrivacyEpoch)
        || (expectedCursorDirectoryEpoch !== undefined
          && currentSelfDirectoryEpoch !== undefined
          && expectedCursorDirectoryEpoch !== currentSelfDirectoryEpoch)) {
        if (cached !== undefined) this.sourceListCache.delete(cacheKey)
        throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
      }
      if ((options.refresh !== true || isPrivacyRetry) && cached !== undefined && cached.expiresAtMillis > Date.now()
        && (currentEpoch === undefined || cached.privacyEpoch === currentEpoch)
        && (currentSelfPrivacyEpoch === undefined || cached.selfPrivacyEpoch === currentSelfPrivacyEpoch)
        && (currentSelfDirectoryEpoch === undefined || cached.selfDirectoryEpoch === currentSelfDirectoryEpoch)) {
        if (options.internalMeta !== undefined) {
          options.internalMeta.selfPrivacyEpoch = cached.selfPrivacyEpoch
          options.internalMeta.selfDirectoryEpoch = cached.selfDirectoryEpoch
          options.internalMeta.staleInvalidated = false
        }
        return cloneSourceList(cached.value)
      }
      if (cached !== undefined && (
        (currentEpoch !== undefined && cached.privacyEpoch !== currentEpoch)
        || (currentSelfPrivacyEpoch !== undefined && cached.selfPrivacyEpoch !== currentSelfPrivacyEpoch)
        || (currentSelfDirectoryEpoch !== undefined && cached.selfDirectoryEpoch !== currentSelfDirectoryEpoch)
      )) {
        this.sourceListCache.delete(cacheKey)
      }
      if (options.refresh === true && !isPrivacyRetry) {
        this.sourceListCache.delete(`${pageCachePrefix}first`)
        this.sourceListCache.delete(`${pageCachePrefix}full`)
        if (isRootDirectory) {
          this.sourceListInFlight.invalidate(key => key.startsWith(pageCachePrefix))
        } else {
          this.sourceListInFlight.invalidate(key => key === `${pageCachePrefix}first` || key === `${pageCachePrefix}full`)
        }
      }
      const flightKey = options.refresh === true && !isRootDirectory ? `${cacheKey}:refresh` : cacheKey
      const effectiveOptions = isPrivacyRetry ? { ...options, refresh: true } : options
      try {
        const flight = await this.sourceListInFlight.run(flightKey, async (signal, isCurrent) => {
          const capturedEpoch = isRootDirectory ? this.currentPrivacyEpoch(session.userId) : undefined
          let capturedSelfPrivacyEpoch = isSelfDirectory ? this.privacy.currentEpoch?.(session.userId) : undefined
          const capturedSelfDirectoryEpoch = isSelfDirectory ? this.currentSelfDirectoryEpoch(session.userId) : undefined
          let capturedSelfPrivacyExpiresAtMillis: number | undefined
          const page = await this.listSourcesUncached(session, directory, {
            ...effectiveOptions, signal, ...(cursor === '' ? {} : { cursor }), isCurrent,
            ...(capturedEpoch === undefined ? {} : { expectedEpoch: capturedEpoch }),
            ...(capturedSelfDirectoryEpoch === undefined ? {} : { expectedSelfDirectoryEpoch: capturedSelfDirectoryEpoch }),
            ...(isSelfDirectory ? {
              onSelfPrivacySnapshot: (epoch: string, expiresAtMillis: number) => {
                capturedSelfPrivacyEpoch = epoch
                capturedSelfPrivacyExpiresAtMillis = expiresAtMillis
              },
            } : {}),
          }, limit)
          signal.throwIfAborted()
          if (capturedEpoch !== undefined && capturedEpoch !== this.currentPrivacyEpoch(session.userId)) {
            throw new ArkmePluginError('privacy-epoch-stale', '会话列表正在同步，请稍后重试', true, 409)
          }
          if (isSelfDirectory
            && capturedSelfPrivacyEpoch !== undefined
            && capturedSelfPrivacyEpoch !== this.privacy.currentEpoch?.(session.userId)) {
            throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
          }
          const current = isCurrent()
          if (isSelfDirectory && cursor !== ''
            && (!current
              || (capturedSelfDirectoryEpoch !== undefined
                && capturedSelfDirectoryEpoch !== this.currentSelfDirectoryEpoch(session.userId)))) {
            throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
          }
          if (current
            && (capturedSelfDirectoryEpoch === undefined
              || capturedSelfDirectoryEpoch === this.currentSelfDirectoryEpoch(session.userId))) {
            const defaultExpiresAt = Date.now() + SOURCE_LIST_CACHE_TTL_MS
            const expiresAtMillis = capturedSelfPrivacyExpiresAtMillis === undefined
              ? defaultExpiresAt
              : Math.min(defaultExpiresAt, capturedSelfPrivacyExpiresAtMillis)
            this.sourceListCache.delete(cacheKey)
            this.sourceListCache.set(cacheKey, {
              value: cloneSourceList(page),
              expiresAtMillis,
              ...(capturedEpoch === undefined ? {} : { privacyEpoch: capturedEpoch }),
              ...(capturedSelfPrivacyEpoch === undefined ? {} : { selfPrivacyEpoch: capturedSelfPrivacyEpoch }),
              ...(capturedSelfDirectoryEpoch === undefined ? {} : { selfDirectoryEpoch: capturedSelfDirectoryEpoch }),
            })
            this.pruneSourceListCache()
          }
          return {
            page,
            ...(capturedEpoch === undefined ? {} : { privacyEpoch: capturedEpoch }),
            ...(capturedSelfPrivacyEpoch === undefined ? {} : { selfPrivacyEpoch: capturedSelfPrivacyEpoch }),
            ...(capturedSelfDirectoryEpoch === undefined ? {} : { selfDirectoryEpoch: capturedSelfDirectoryEpoch }),
            wasCurrent: current
              && (capturedSelfDirectoryEpoch === undefined
                || capturedSelfDirectoryEpoch === this.currentSelfDirectoryEpoch(session.userId)),
          }
        }, options.signal)
        if (isRootDirectory && flight.privacyEpoch !== undefined
          && flight.privacyEpoch !== this.currentPrivacyEpoch(session.userId)) {
          throw new ArkmePluginError('privacy-epoch-stale', '会话列表正在同步，请稍后重试', true, 409)
        }
        if (isSelfDirectory && flight.selfPrivacyEpoch !== undefined
          && (flight.selfPrivacyEpoch !== this.privacy.currentEpoch?.(session.userId)
            || (expectedCursorPrivacyEpoch !== undefined && flight.selfPrivacyEpoch !== expectedCursorPrivacyEpoch))) {
          throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
        }
        if (isSelfDirectory && cursor !== ''
          && (!flight.wasCurrent
            || (flight.selfDirectoryEpoch !== undefined
              && flight.selfDirectoryEpoch !== this.currentSelfDirectoryEpoch(session.userId))
            || (expectedCursorDirectoryEpoch !== undefined
              && flight.selfDirectoryEpoch !== expectedCursorDirectoryEpoch))) {
          throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
        }
        if (options.internalMeta !== undefined) {
          options.internalMeta.selfPrivacyEpoch = flight.selfPrivacyEpoch
          options.internalMeta.selfDirectoryEpoch = flight.selfDirectoryEpoch
          options.internalMeta.staleInvalidated = !flight.wasCurrent
            || (flight.selfDirectoryEpoch !== undefined
              && flight.selfDirectoryEpoch !== this.currentSelfDirectoryEpoch(session.userId))
        }
        return cloneSourceList(flight.page)
      } catch (error) {
        if (isRootDirectory && error instanceof ArkmePluginError && error.code === 'privacy-epoch-stale') {
          options.signal?.throwIfAborted()
          if (attempt + 1 < maxAttempts) continue
        }
        if (isSelfDirectory && cursor !== '') {
          const isAbort = options.signal?.aborted === true
            || (error instanceof DOMException && error.name === 'AbortError')
            || (error instanceof Error && error.name === 'AbortError')
          const currentAfterError = this.privacy.currentEpoch?.(session.userId)
          const currentDirAfterError = this.currentSelfDirectoryEpoch(session.userId)
          if (!isAbort && (
            (expectedCursorPrivacyEpoch !== undefined && currentAfterError !== undefined
              && expectedCursorPrivacyEpoch !== currentAfterError)
            || (expectedCursorDirectoryEpoch !== undefined && expectedCursorDirectoryEpoch !== currentDirAfterError)
          )) {
            throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409, { cause: error })
          }
        }
        if (isSelfDirectory && cursor === ''
          && error instanceof ArkmePluginError && error.code === 'privacy-snapshot-changed') {
          options.signal?.throwIfAborted()
          if (attempt + 1 < maxAttempts) continue
        }
        throw error
      }
    }
    throw isSelfDirectory
      ? new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
      : new ArkmePluginError('privacy-epoch-stale', '会话列表正在同步，请稍后重试', true, 409)
  }

  async selfTarget(signal?: AbortSignal): Promise<ArkmeSourceItem> {
    signal?.throwIfAborted()
    const { userId } = await this.runtime.requireSession()
    const target = await this.selfTargetForAccount(userId)
    signal?.throwIfAborted()
    return target
  }

  /**
   * Resolve one personal topic and every visible descendant from the same
   * paginated directory contract used by the topic picker. Keeping this owner
   * here prevents a timeline read from trusting a partial browser-side tree or
   * exposing raw topic ids across the Host boundary.
   */
  async topicSubtreeSources(sourceRef: string, signal?: AbortSignal): Promise<ArkmeSourceItem[]> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const selected = await this.openSourceRef(sourceRef, session.userId)
    if (selected.kind !== 'topic') {
      throw new ArkmePluginError('topic-subtree-source-invalid', '仅主题支持读取下级主题内容', false, 400)
    }
    const selectedKey = await this.topicHierarchyKey(session.userId, selected.ownerRef)
    const byHierarchyKey = new Map<string, ArkmeSourceItem>()
    for (let scanAttempt = 0; scanAttempt <= MAX_PRIVACY_EPOCH_RETRIES; scanAttempt += 1) {
      byHierarchyKey.clear()
      let cursor: string | undefined
      const visitedCursors = new Set<string>()
      let restartScan = false
      for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
        signal?.throwIfAborted()
        let page: ArkmeSourceList
        try {
          page = await this.listSources('send_to_self', {
            limit: 100,
            ...(cursor === undefined ? {} : { cursor }),
            ...(scanAttempt > 0 && cursor === undefined ? { refresh: true } : {}),
            ...(signal === undefined ? {} : { signal }),
          })
        } catch (error) {
          if (error instanceof ArkmePluginError && error.code === 'privacy-snapshot-changed'
            && scanAttempt < MAX_PRIVACY_EPOCH_RETRIES) {
            signal?.throwIfAborted()
            restartScan = true
            break
          }
          throw error
        }
        for (const item of page.items) {
          if (item.kind !== 'topic' || item.topicHierarchyKey === undefined) continue
          byHierarchyKey.set(item.topicHierarchyKey, item)
        }
        if (!page.hasMore || page.nextCursor === undefined) break
        if (visitedCursors.has(page.nextCursor)) {
          throw new ArkmePluginError('topic-subtree-cursor-invalid', '主题层级分页未推进，请重试', true, 502)
        }
        visitedCursors.add(page.nextCursor)
        cursor = page.nextCursor
        if (pageIndex === 99) {
          throw new ArkmePluginError('topic-subtree-pagination-limit', '主题层级加载未完成，请重试', true, 502)
        }
      }
      if (!restartScan) break
    }
    const selectedSource = byHierarchyKey.get(selectedKey) ?? {
      ...await this.sourceItem(selected),
      topicHierarchyKey: selectedKey,
    }
    byHierarchyKey.set(selectedKey, selectedSource)
    const childrenByParent = new Map<string, ArkmeSourceItem[]>()
    for (const item of byHierarchyKey.values()) {
      const parentKey = item.parentTopicHierarchyKey
      if (parentKey === undefined || parentKey === item.topicHierarchyKey) continue
      const children = childrenByParent.get(parentKey) ?? []
      children.push(item)
      childrenByParent.set(parentKey, children)
    }
    const result: ArkmeSourceItem[] = []
    const queue = [selectedSource]
    const visited = new Set<string>()
    while (queue.length > 0) {
      const current = queue.shift()!
      const key = current.topicHierarchyKey ?? current.sourceRef
      if (visited.has(key)) continue
      visited.add(key)
      result.push(current)
      queue.push(...(childrenByParent.get(key) ?? []))
    }
    return result
  }

  private async selfTargetForAccount(userId: number): Promise<ArkmeSourceItem> {
    const sourceRef = await this.sealSourceRef(userId, 'send_to_self', 'all', '发给自己')
    return { sourceRef, kind: 'send_to_self', displayName: '发给自己', activeAtMillis: 0, unreadCount: 0 }
  }

  async setChatDirectoryPin(
    sourceRef: string,
    pinned: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceDirectoryPinResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('chat-directory-policy-invalid', '仅支持更新私聊或群聊的会话列表状态', false)
    }
    if (signal?.aborted === true) throw new DOMException('The operation was aborted', 'AbortError')
    const updated = await patchChatPolicy(this.runtime, session, source.ownerRef, { pin_state: pinned ? 2 : 1 }, signal)
    const effectivePinned = updated.pin_state === 2
    const policyUpdatedAtMillis = Number(updated.update_at)
    this.applyConfirmedChatPolicy(updated)
    return { sourceRef, pinned: effectivePinned, policyUpdatedAtMillis }
  }

  async chatConversationListPreferenceEntry(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ConversationListPreferenceEntry> {
    const session = await this.runtime.requireSession()
    const source = await this.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('chat-directory-policy-invalid', '仅支持读取私聊或群聊的会话列表状态', false)
    }
    if (signal?.aborted === true) throw new DOMException('The operation was aborted', 'AbortError')
    const cached = this.chatSourceCache.get(`${String(session.userId)}:${source.ownerRef}`)
    return {
      ownerUserId: session.userId,
      ref: { entityKind: CHAT_SESSION_CONVERSATION_LIST_ENTITY, entityUid: source.ownerRef },
      evidence: {
        sequence: Math.max(source.conversationListLatestSequence ?? 0, cached?.latestSequence ?? 0),
        activityAtMillis: Math.max(source.conversationListActivityAtMillis ?? 0, cached?.activeAtMillis ?? 0),
      },
    }
  }

  async chatConversationListPreferenceEntryBySessionUid(
    chatSessionUid: string,
    expectedOwnerUserId: number,
  ): Promise<ConversationListPreferenceEntry> {
    const session = await this.runtime.requireSession()
    const entityUid = chatSessionUid.trim()
    if (session.userId !== expectedOwnerUserId) {
      throw new ArkmePluginError('login-context-changed', '登录账号已切换，请重试当前操作', false, 409)
    }
    if (entityUid === '') {
      throw new ArkmePluginError('chat-directory-preference-identity-invalid', '会话列表身份无效', false, 400)
    }
    const cached = this.chatSourceCache.get(`${String(session.userId)}:${entityUid}`)
    return {
      ownerUserId: session.userId,
      ref: { entityKind: CHAT_SESSION_CONVERSATION_LIST_ENTITY, entityUid },
      evidence: {
        sequence: cached?.latestSequence ?? 0,
        activityAtMillis: cached?.activeAtMillis ?? 0,
      },
    }
  }

  async listGroupSources(
    options: { limit?: number; cursor?: string; signal?: AbortSignal; refresh?: boolean; firstPaint?: boolean } = {},
  ): Promise<ArkmeSourceList> {
    options.signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    options.signal?.throwIfAborted()
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
    for (let attempt = 0; attempt <= MAX_PRIVACY_EPOCH_RETRIES; attempt += 1) {
      options.signal?.throwIfAborted()
      const effectiveOptions = attempt > 0 ? { ...options, refresh: true } : options
      try {
        const page = await this.listSourcesUncached(session, 'root', effectiveOptions, limit, 2)
        return { ...page, items: page.items.filter(item => item.kind === 'group_chat') }
      } catch (error) {
        if (error instanceof ArkmePluginError && error.code === 'privacy-epoch-stale') {
          options.signal?.throwIfAborted()
          if (attempt < MAX_PRIVACY_EPOCH_RETRIES) continue
        }
        throw error
      }
    }
    throw new ArkmePluginError('privacy-epoch-stale', '会话列表正在同步，请稍后重试', true, 409)
  }

  async countGroupSources(signal?: AbortSignal): Promise<number> {
    const session = await this.runtime.requireSession()
    let total = 0
    let cursor: Record<string, unknown> | undefined
    const seen = new Set<string>()
    for (let page = 0; page < 100; page += 1) {
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/list', { limit: 100, session_kind: 2, privacy_state: 1, ...(cursor === undefined ? {} : { page_cursor: cursor }) }, session, signal,
        { lane: 'background-read' },
      )
      if (!Array.isArray(data.items)) throw new ArkmePluginError('directory-groups-contract-invalid', '群聊列表响应不完整', false, 502)
      total += data.items.length
      if (data.has_more !== true) return total
      cursor = objectValue(data.next_page_cursor)
      const key = JSON.stringify(cursor)
      if (Object.keys(cursor).length === 0 || seen.has(key)) throw new ArkmePluginError('directory-groups-cursor-invalid', '群聊分页响应不完整', false, 502)
      seen.add(key)
    }
    throw new ArkmePluginError('directory-groups-pagination-limit', '群聊列表超过安全分页上限', false, 502)
  }

  private observeProtectedRecordItems(
    userId: number,
    items: readonly unknown[],
    kind: 'record' | 'topic',
  ): boolean {
    const discoveredProtectedUids: string[] = []
    for (const raw of items) {
      if (kind === 'record') {
        const uid = stringValue(objectValue(raw).record_uid ?? objectValue(objectValue(raw).record_core).record_uid).trim()
        if (uid !== '' && (this.recordReader.isPrivacyLocked?.(raw) === true || arkmePrivacyLockedRecord(raw))) {
          discoveredProtectedUids.push(uid)
        }
      } else {
        const latest = objectValue(objectValue(raw).latest_record_core)
        const latestUid = stringValue(latest.record_uid).trim()
        if (latestUid !== '' && arkmePrivacyLockedRecord(latest)) {
          discoveredProtectedUids.push(latestUid)
        }
      }
    }
    if (discoveredProtectedUids.length === 0) return false
    if (this.privacy.observeProtectedRecords?.(userId, discoveredProtectedUids) === true) {
      this.selfDirectoryContexts.delete(userId)
      this.selfDirectoryContextReads.invalidate(key => key === String(userId))
      this.notifySelfPrivacyObservers(userId)
      return true
    }
    return false
  }

  private async selfDirectoryContext(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<SelfDirectoryContext> {
    const cached = this.selfDirectoryContexts.get(session.userId)
    if (cached && cached.expiresAtMillis > Date.now()) return cached.value
    return this.selfDirectoryContextReads.run(String(session.userId), async (inner, isCurrent) => {
      const [hierarchyData, [summaryResult, latestRecordsResult]] = await Promise.all([
        this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/topics/hierarchy/relations/list', {}, session, inner).catch(() => undefined),
        Promise.allSettled([
          this.recordReader.summary(),
          this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/uncategorized/query', { limit: 10 }, session, inner)
            .then(result => {
              this.observeProtectedRecordItems(session.userId, listValue(result.items), 'record')
              return result
            }),
        ]),
      ])
      const value = { hierarchyData, summaryResult, latestRecordsResult }
      if (isCurrent()) {
        this.selfDirectoryContexts.set(session.userId, { value, expiresAtMillis: Date.now() + SOURCE_LIST_CACHE_TTL_MS })
      }
      return value
    }, signal)
  }

  private async listSourcesUncached(
    session: ArkmeSessionCredentials,
    directory: ArkmeSourceDirectory,
    options: {
      limit?: number
      cursor?: string
      signal?: AbortSignal
      refresh?: boolean
      firstPaint?: boolean
      background?: boolean
      isCurrent?: () => boolean
      expectedEpoch?: number
      expectedSelfDirectoryEpoch?: number
      onSelfPrivacySnapshot?: (epoch: string, expiresAtMillis: number) => void
    },
    limit: number,
    sessionKind?: number,
  ): Promise<ArkmeSourceList> {
    if (directory === 'send_to_self') {
      const topicPage = options.cursor === undefined || options.cursor.trim() === ''
        ? undefined
        : this.decodeTopicDirectoryCursor(options.cursor)
      const directoryEpoch = options.expectedSelfDirectoryEpoch ?? this.currentSelfDirectoryEpoch(session.userId)
      if (topicPage?.directoryEpoch !== undefined && topicPage.directoryEpoch !== directoryEpoch) {
        throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
      }
      const snapshot = this.privacy.lockedRecordUidsSnapshot
        ? await this.privacy.lockedRecordUidsSnapshot(session, options.signal)
        : { lockedRecordUids: await this.privacy.lockedRecordUids(session, options.signal), epoch: undefined, expiresAtMillis: undefined }
      const { lockedRecordUids, epoch: snapshotEpoch, expiresAtMillis: snapshotExpiresAtMillis } = snapshot
      if (snapshotEpoch !== undefined && snapshotExpiresAtMillis !== undefined) {
        options.onSelfPrivacySnapshot?.(snapshotEpoch, snapshotExpiresAtMillis)
      }
      if (topicPage?.privacyEpoch !== undefined && snapshotEpoch !== undefined && topicPage.privacyEpoch !== snapshotEpoch) {
        throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
      }
      let cachedSelfFeedItems: readonly ArkmeTimelineItem[] | undefined
      const readCachedSelfFeedItems = (): readonly ArkmeTimelineItem[] => {
        if (cachedSelfFeedItems === undefined) {
          try {
            cachedSelfFeedItems = this.runtime.stateStore.selfFeed?.read(this.runtime.config.environment, session.userId, undefined, 20) ?? []
          } catch {
            cachedSelfFeedItems = []
          }
        }
        return cachedSelfFeedItems
      }
      let hydratedSelfFeedPreviews: Map<string, string> | undefined
      const readHydratedSelfFeedPreview = (recordUid: string): string => {
        if (recordUid === '' || lockedRecordUids.has(recordUid)) return ''
        if (hydratedSelfFeedPreviews === undefined) {
          hydratedSelfFeedPreviews = new Map()
          for (const cachedItem of readCachedSelfFeedItems()) {
            if (lockedRecordUids.has(cachedItem.itemUid)) continue
            const preview = arkmeTimelineConversationPreview(cachedItem, '')
            if (preview !== '') hydratedSelfFeedPreviews.set(cachedItem.itemUid, preview)
          }
        }
        return hydratedSelfFeedPreviews.get(recordUid) ?? ''
      }
      const readController = new AbortController()
      const forwardAbort = (): void => { readController.abort(options.signal?.reason) }
      if (options.signal?.aborted === true) {
        readController.abort(options.signal.reason)
      } else {
        options.signal?.addEventListener('abort', forwardAbort, { once: true })
      }
      const onPrivacyObserved = (): void => { readController.abort() }
      let observers = this.selfPrivacyObservers.get(session.userId)
      if (observers === undefined) {
        observers = new Set()
        this.selfPrivacyObservers.set(session.userId, observers)
      }
      observers.add(onPrivacyObserved)
      let data: Record<string, unknown>
      let directoryContext: SelfDirectoryContext
      try {
        // Start context first so uncategorized/query runs alongside topics/display/list,
        // while Promise.all still fails fast on topics errors or privacy-change aborts
        // without waiting on slow summary/hierarchy requests.
        const contextPromise = this.selfDirectoryContext(session, readController.signal)
        const topicsPromise = this.runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/topics/display/list',
          {
            limit: Math.min(100, Math.max(1, limit)),
            // The established topic-client contract always supplies a keyword, including for an unfiltered page.
            keyword: '',
            privacy_state: 1,
            ...(topicPage?.pageCursor === undefined ? {} : { page_cursor: topicPage.pageCursor }),
            ...(topicPage?.offset === undefined ? {} : { offset: topicPage.offset }),
          },
          session,
          readController.signal,
        ).then(result => {
          this.observeProtectedRecordItems(session.userId, listValue(result.items), 'topic')
          return result
        })
        ;[data, directoryContext] = await Promise.all([topicsPromise, contextPromise])
      } catch (error) {
        options.signal?.throwIfAborted()
        if (snapshotEpoch !== undefined && snapshotEpoch !== this.privacy.currentEpoch?.(session.userId)) {
          throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409, { cause: error })
        }
        throw error
      } finally {
        options.signal?.removeEventListener('abort', forwardAbort)
        observers.delete(onPrivacyObserved)
        if (observers.size === 0) this.selfPrivacyObservers.delete(session.userId)
      }
      options.signal?.throwIfAborted()
      if (snapshotEpoch !== undefined && snapshotEpoch !== this.privacy.currentEpoch?.(session.userId)) {
        throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
      }
      const { hierarchyData, summaryResult, latestRecordsResult } = directoryContext
      const cached = summaryResult.status === 'rejected' || latestRecordsResult.status === 'rejected'
        ? await this.runtime.stateStore.cachedSnapshot(session.userId).catch(() => undefined)
        : undefined
      // Source-card decoration is best-effort and must not make the directory unavailable.
      const defaultRecordCount = summaryResult.status === 'fulfilled'
        ? summaryResult.value.recordCount
        : cached?.summary?.recordCount
      let defaultLatestAtMillis = 0
      let defaultLatestPreview = ''
      if (latestRecordsResult.status === 'fulfilled') {
        const defaultLatestEntry = listValue(latestRecordsResult.value.items)
          .map(raw => {
            if (this.recordReader.isDSHAgentInput?.(raw) === true
              || this.recordReader.isPrivacyLocked?.(raw) === true
              || arkmePrivacyLockedRecord(raw)
              || lockedRecordUids.has(stringValue(objectValue(raw).record_uid ?? objectValue(objectValue(raw).record_core).record_uid).trim())) {
              return undefined
            }
            const record = this.recordReader.recordItem(raw)
            return record === undefined ? undefined : { raw: objectValue(raw), record }
          })
          .find(entry => entry !== undefined)
        if (defaultLatestEntry !== undefined) {
          defaultLatestAtMillis = defaultLatestEntry.record.sendAtMillis
          const hasRichRecordProjection = (defaultLatestEntry.record.contentBlocks?.length ?? 0) > 0
            || defaultLatestEntry.record.forwardRecords !== undefined
          const rawPreview = arkmeChatConversationPreview(defaultLatestEntry.raw, session.userId)
          const recordPreview = arkmeTimelineConversationPreview(defaultLatestEntry.record, '')
          let preview = hasRichRecordProjection
            ? (recordPreview || rawPreview)
            : (rawPreview || recordPreview)
          if (preview === '' || preview === '[附件]') {
            const hydrated = readHydratedSelfFeedPreview(defaultLatestEntry.record.recordUid)
            if (hydrated !== '') preview = hydrated
          }
          defaultLatestPreview = preview
        }
      } else {
        const cachedSelfFeedItem = readCachedSelfFeedItems()
          .find(item => item.selfTopic === undefined && !lockedRecordUids.has(item.itemUid))
        const defaultLatestRecord = cached?.items.reduce<ArkmeSelfRecordItem | undefined>((latest, item) => (
          item.creationSource === 3 || lockedRecordUids.has(item.recordUid)
            ? latest
            : latest === undefined || item.sendAtMillis > latest.sendAtMillis ? item : latest
        ), undefined)
        if (cachedSelfFeedItem !== undefined
          && (defaultLatestRecord === undefined || cachedSelfFeedItem.sendAtMillis >= defaultLatestRecord.sendAtMillis)) {
          defaultLatestAtMillis = cachedSelfFeedItem.sendAtMillis
          defaultLatestPreview = arkmeTimelineConversationPreview(cachedSelfFeedItem, '')
        } else if (defaultLatestRecord !== undefined) {
          defaultLatestAtMillis = defaultLatestRecord.sendAtMillis
          defaultLatestPreview = arkmeTimelineConversationPreview(defaultLatestRecord, '')
        }
      }
      const defaultCategory: ArkmeSourceItem = {
        sourceRef: await this.sealSourceRef(session.userId, 'default_category', 'uncategorized', '未分类'),
        kind: 'default_category',
        displayName: '未分类',
        activeAtMillis: defaultLatestAtMillis,
        unreadCount: 0,
        ...(defaultLatestPreview === '' ? {} : { latestPreview: defaultLatestPreview }),
        ...(defaultRecordCount === undefined ? {} : { recordCount: defaultRecordCount }),
      }
      const topicDescriptors: Array<{
        topicUid: string
        topicKind: number
        parentTopicUid?: string
        siblingOrder: number
        title: string
        latestPreview: string
        latestMessageAtMillis: number
        activeAtMillis: number
        recordCount: number
      }> = []
      const seenTopicUids = new Set<string>()
      const parentTopicUidByChild = new Map<string, string>()
      const siblingOrderByChild = new Map<string, number>()
      const childTopicUidsByParent = new Map<string, Set<string>>()
      for (const raw of listValue(hierarchyData?.relations)) {
        const relation = objectValue(raw)
        if (numberValue(relation.rel_kind) !== 1 || numberValue(relation.status) !== 1) continue
        const parentTopicUid = stringValue(relation.parent_topic_uid).trim()
        const childTopicUid = stringValue(relation.child_topic_uid).trim()
        if (parentTopicUid === '' || childTopicUid === '' || parentTopicUid === childTopicUid) continue
        parentTopicUidByChild.set(childTopicUid, parentTopicUid)
        siblingOrderByChild.set(childTopicUid, numberValue(relation.sibling_order))
        const children = childTopicUidsByParent.get(parentTopicUid) ?? new Set<string>()
        children.add(childTopicUid)
        childTopicUidsByParent.set(parentTopicUid, children)
      }
      for (const raw of listValue(data.items)) {
        const item = objectValue(raw)
        if (arkmePrivacyLockedTopic(item)) continue
        const core = objectValue(item.topic_core)
        // Archives remain readable through calendar/search, but are not
        // personal topics and must not contribute to this directory's preview/counts.
        if (numberValue(core.kind) === ARKME_DSH_INPUT_TOPIC_KIND) continue
        const status = core.status ?? item.status
        // A dissolved topic remains in some list responses briefly (or in an
        // older cache), but it must never be selectable by the plugin.
        if (status !== undefined && numberValue(status) !== 1) continue
        const summary = objectValue(item.summary)
        const latest = objectValue(item.latest_record_core)
        const latestRecordUid = stringValue(latest.record_uid).trim()
        const latestLocked = arkmePrivacyLockedRecord(latest) || (latestRecordUid !== '' && lockedRecordUids.has(latestRecordUid))
        let topicLatestPreview = latestLocked
          ? ARKME_PROTECTED_MESSAGE_PREVIEW
          : arkmeChatConversationPreview(latest, session.userId)
        if (!latestLocked && latestRecordUid !== '' && (topicLatestPreview === '' || topicLatestPreview === '[附件]')) {
          const hydrated = readHydratedSelfFeedPreview(latestRecordUid)
          if (hydrated !== '') topicLatestPreview = hydrated
        }
        const parent = objectValue(
          core.parent_topic_core ?? core.parent_topic ?? item.parent_topic_core ?? item.parent_topic,
        )
        const topicUid = stringValue(core.topic_uid).trim()
        const title = stringValue(core.title).trim()
        if (topicUid === '' || title === '' || seenTopicUids.has(topicUid)) continue
        seenTopicUids.add(topicUid)
        const parentTopicUid = stringValue(
          parentTopicUidByChild.get(topicUid)
          ?? core.parent_topic_uid ?? core.parent_uid ?? item.parent_topic_uid ?? item.parent_uid
          ?? parent.topic_uid ?? parent.uid,
        ).trim()
        topicDescriptors.push({
          topicUid,
          topicKind: numberValue(core.kind) || 1,
          ...(parentTopicUid === '' || parentTopicUid === topicUid ? {} : { parentTopicUid }),
          siblingOrder: numberValue(siblingOrderByChild.get(topicUid) ?? core.sibling_order ?? item.sibling_order),
          title,
          latestPreview: topicLatestPreview,
          latestMessageAtMillis: numberValue(latest.send_at ?? summary.latest_send_at),
          activeAtMillis: numberValue(latest.send_at ?? summary.latest_send_at ?? core.update_at),
          recordCount: numberValue(summary.record_count),
        })
      }
      const sourceRefByTopicUid = new Map<string, string>()
      const topicHierarchyKeyByUid = new Map<string, string>()
      for (const topic of topicDescriptors) {
        sourceRefByTopicUid.set(
          topic.topicUid,
          await this.sealSourceRef(session.userId, 'topic', topic.topicUid, topic.title),
        )
        topicHierarchyKeyByUid.set(topic.topicUid, await this.topicHierarchyKey(session.userId, topic.topicUid))
      }
      const topics: ArkmeSourceItem[] = await Promise.all(topicDescriptors.map(async topic => {
        const parentSourceRef = topic.parentTopicUid === undefined
          ? undefined
          : sourceRefByTopicUid.get(topic.parentTopicUid)
        const parentTopicHierarchyKey = topic.parentTopicUid === undefined
          ? undefined
          : await this.topicHierarchyKey(session.userId, topic.parentTopicUid)
        const hasPendingChildren = data.has_more === true
          && (childTopicUidsByParent.get(topic.topicUid)?.size ?? 0) > 0
          && [...(childTopicUidsByParent.get(topic.topicUid) ?? [])].some(childUid => !seenTopicUids.has(childUid))
        return {
          sourceRef: sourceRefByTopicUid.get(topic.topicUid)!,
          ...(parentSourceRef === undefined ? {} : { parentSourceRef }),
          topicHierarchyKey: topicHierarchyKeyByUid.get(topic.topicUid)!,
          ...(parentTopicHierarchyKey === undefined ? {} : { parentTopicHierarchyKey }),
          ...(topic.siblingOrder > 0 ? { siblingOrder: topic.siblingOrder } : {}),
          kind: 'topic',
          topicKind: topic.topicKind,
          displayName: arkmeTopicDisplayName(topic.title, topic.topicKind),
          ...(topic.latestPreview === '' ? {} : { latestPreview: topic.latestPreview }),
          activeAtMillis: topic.activeAtMillis,
          unreadCount: 0,
          recordCount: topic.recordCount,
          ...(hasPendingChildren ? { hasPendingChildren: true } : {}),
        }
      }))
      const aggregateCandidates = [
        defaultCategory,
        ...topics.map((source, index) => ({
          ...source,
          activeAtMillis: topicDescriptors[index]?.latestMessageAtMillis ?? 0,
        })),
      ]
      const latestAggregateItem = aggregateCandidates.reduce<ArkmeSourceItem | undefined>(
        (latest, source) => latest === undefined || source.activeAtMillis > latest.activeAtMillis ? source : latest,
        undefined,
      )
      const aggregateLatestPreview = latestAggregateItem === undefined || latestAggregateItem.activeAtMillis <= 0
        ? ''
        : latestAggregateItem.latestPreview?.trim() || ''
      const aggregateSource: ArkmeSourceItem = {
        ...await this.selfTargetForAccount(session.userId),
        ...(aggregateLatestPreview === '' ? {} : { latestPreview: aggregateLatestPreview }),
        activeAtMillis: latestAggregateItem?.activeAtMillis ?? 0,
        unreadCount: 0,
      }
      const nextPageCursor = objectValue(data.next_page_cursor ?? data.next_cursor)
      const nextOffset = numberValue(data.next_offset)
      // The mobile client treats the cursor and offset forms as alternatives.
      // Prefer the cursor whenever both are present; sending both can make the
      // server repeat the first page instead of advancing the directory.
      const preferredPageCursor = Object.keys(nextPageCursor).length > 0 ? nextPageCursor : undefined
      const preferredOffset = preferredPageCursor === undefined && nextOffset > 0 ? nextOffset : undefined
      const hasMore = data.has_more === true && (preferredPageCursor !== undefined || preferredOffset !== undefined)
      const totalValue = data.total ?? data.total_count
      const total = totalValue === undefined ? undefined : Math.max(0, numberValue(totalValue))
      options.signal?.throwIfAborted()
      if (snapshotEpoch !== undefined && snapshotEpoch !== this.privacy.currentEpoch?.(session.userId)) {
        throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
      }
      return {
        directory,
        items: [aggregateSource, defaultCategory, ...topics],
        ...(total === undefined ? {} : { total }),
        hasMore,
        ...(hasMore ? {
          nextCursor: this.encodeTopicDirectoryCursor({
            ...(preferredPageCursor === undefined ? {} : { pageCursor: preferredPageCursor }),
            ...(preferredOffset === undefined ? {} : { offset: preferredOffset }),
            ...(snapshotEpoch === undefined ? {} : { privacyEpoch: snapshotEpoch }),
            directoryEpoch,
          }),
        } : {}),
      }
    }
    if (directory !== 'root') throw new ArkmePluginError('source-directory-invalid', 'Arkme 数据源目录无效', false)
    const capturedEpoch = options.expectedEpoch ?? this.currentPrivacyEpoch(session.userId)
    const pageCursor = options.cursor === undefined || options.cursor.trim() === ''
      ? undefined
      : this.decodeCursor(options.cursor)
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/list',
      {
        limit,
        privacy_state: 1,
        ...(sessionKind === undefined ? {} : { session_kind: sessionKind }),
        ...(pageCursor === undefined ? {} : { page_cursor: pageCursor }),
      },
      session,
      options.signal,
      {
        lane: options.background === true ? 'background-read' : 'interactive-read',
        key: `directory:root:${sessionKind === undefined ? 'all' : String(sessionKind)}:${String(limit)}:${options.cursor?.trim() ?? ''}`,
        failureCooldownMs: 2_000,
        bypassCache: options.refresh === true,
        bypassInFlight: options.refresh === true,
      },
    )
    options.signal?.throwIfAborted()
    if (capturedEpoch !== this.currentPrivacyEpoch(session.userId)) {
      throw new ArkmePluginError('privacy-epoch-stale', '会话列表正在同步，请稍后重试', true, 409)
    }
    const presenceObservedAtMillis = Date.now()
    const items: ArkmeSourceItem[] = []
    const chatSessionUidByIndex = new Map<number, string>()
    const privateUserIdByIndex = new Map<number, number>()
    const groupSessionUidByIndex = new Map<number, string>()
    for (const raw of listValue(data.items)) {
      const bundle = objectValue(raw)
      const chatSession = objectValue(bundle.session)
      const counterpart = objectValue(bundle.private_counterpart)
      const supplement = objectValue(bundle.private_supplement)
      const latestPreview = objectValue(bundle.latest_preview)
      const latestRecord = objectValue(latestPreview.record)
      const latestPayload = objectValue(latestRecord.payload)
      const unread = objectValue(bundle.unread_snapshot)
      const currentPolicy = objectValue(bundle.current_policy)
      const attention = projectArkmeChatAttention(unread.unread_count, currentPolicy)
      const isPinned = numberValue(currentPolicy.pin_state) === 2
      const uid = stringValue(chatSession.chat_session_uid).trim()
      const sessionKind = numberValue(chatSession.session_kind)
      const kind: ArkmeSourceKind | undefined = sessionKind === 2
        ? 'group_chat'
        : sessionKind === 1 || sessionKind === 3 ? 'private_chat' : undefined
      if (uid === '' || kind === undefined) continue
      const cached = this.chatSourceCache.get(`${String(session.userId)}:${uid}`)
      const privateNickname = stringValue(supplement.counterpart_name_snapshot).trim() || stringValue(counterpart.display_name_snapshot).trim()
      const displayName = (kind === 'private_chat'
        ? stringValue(supplement.remark).trim() || privateNickname
          || (sessionKind === 3 ? stringValue(supplement.pending_name).trim() : '')
          || cached?.displayName || stringValue(counterpart.visible_phone).trim()
        : stringValue(chatSession.title)).trim() || '未命名会话'
      const latestSequence = numberValue(unread.session_last_seq ?? chatSession.last_seq)
      const previewProjection = projectChatBundlePreview(bundle, kind, session.userId, latestSequence, cached)
      const unreadCount = attention.unreadCount
      const latestRelation = objectValue(latestPreview.relation)
      const latestSenderUserId = integerLikeValue(latestRelation.sender_user_id ?? latestRelation.senderUserId)
      const latestPreviewMentionsViewer = !previewProjection.privacyLocked
        && latestSenderUserId !== session.userId
        && arkmeMentionMetadataMentionsViewer(latestRecord, latestPayload, session.userId)
      const backendMentionState = chatUnreadMentionState(unread)
      const hasUnreadMention = previewProjection.privacyLocked || kind !== 'group_chat'
        ? undefined
        : unreadCount <= 0
          ? false
          : backendMentionState === undefined && !latestPreviewMentionsViewer
            ? undefined
            : backendMentionState ?? latestPreviewMentionsViewer
      const botGroupTarget = kind === 'group_chat' ? arkmeGroupBotBindingTargetFromBundle(bundle) : undefined
      const chatDirectoryMetadata = arkmeChatDirectoryMetadataFromBundle(bundle, kind === 'group_chat' ? uid : '')
      const counterpartUserId = numberValue(counterpart.user_id)
      const directPresenceEligible = sessionKind === 1
        && listValue(bundle.bot_participants).length === 0
        && Number.isSafeInteger(counterpartUserId)
        && counterpartUserId > 0
        && counterpartUserId !== session.userId
      const parsedCounterpartPresence = directPresenceEligible
        ? parseArkmeCounterpartPresence(bundle.counterpart_presence) ?? null
        : null
      const baseItem: ArkmeSourceItem = {
        sourceRef: await this.sealSourceRef(
          session.userId,
          kind,
          uid,
          displayName,
          {
            ...(botGroupTarget === undefined ? {} : { botGroupTarget }),
            chatDirectoryMetadata,
          },
        ),
        conversationRef: await this.sealSourceRef(session.userId, kind, uid, displayName, {
          ...(botGroupTarget === undefined ? {} : { botGroupTarget }), chatDirectoryMetadata, omitDirectoryActivity: true,
        }),
        sourceKey: await this.chatDirectorySourceKey(session.userId, uid),
        kind,
        directMessageAdmissionApplicable: sessionKind === 1 && numberValue(counterpart.user_id) > 0,
        ...(bundle.external_mail_folded === true || chatSession.external_mail_folded === true ? { externalMailFolded: true } : {}),
        ...(stringValue(bundle.counterpart_email ?? chatSession.counterpart_email ?? supplement.counterpart_email).trim()
          ? { counterpartEmail: stringValue(bundle.counterpart_email ?? chatSession.counterpart_email ?? supplement.counterpart_email).trim() }
          : {}),
        ...(stringValue(chatSession.direct_pair_key ?? bundle.direct_pair_key).trim()
          ? { directPairKey: stringValue(chatSession.direct_pair_key ?? bundle.direct_pair_key).trim() }
          : {}),
        counterpartPresence: parsedCounterpartPresence,
        presenceObservedAtMillis,
        ...groupOwnerProjection(kind, bundle, session.userId),
        displayName,
        ...(kind === 'private_chat' && privateNickname !== '' ? { privateNickname } : {}),
        ...(kind === 'private_chat' && stringValue(supplement.remark).trim() !== '' ? { remark: stringValue(supplement.remark).trim() } : {}),
        ...(kind === 'private_chat' && cached?.avatarRef !== undefined
          ? { avatarRef: cached.avatarRef }
          : {}),
        ...(kind === 'group_chat' && cached?.avatarRefs !== undefined
          ? { avatarRefs: [...cached.avatarRefs] }
          : {}),
        ...(kind === 'group_chat' && cached?.groupAvatar !== undefined
          ? { groupAvatar: cloneSourceItem(cached).groupAvatar }
          : {}),
        ...(previewProjection.privacyLocked ? {} : {
          ...previewProjection.activity,
          ...(previewProjection.latestPreview === '' ? {} : { latestPreview: previewProjection.latestPreview }),
          ...(previewProjection.latestPreviewState === undefined ? {} : { latestPreviewState: previewProjection.latestPreviewState }),
          ...(previewProjection.worldAlertAtMillis === undefined ? {} : {
            worldSubscriptionAlertAtMillis: previewProjection.worldAlertAtMillis,
            worldSubscriptionAlertUnreadCount: previewProjection.worldAlertUnreadCount ?? 0,
          }),
        }),
        ...(cached?.authoritativePreviewRevision !== undefined && cached.authoritativePreviewRevision > 0
          ? { authoritativePreviewRevision: cached.authoritativePreviewRevision }
          : {}),
        latestPreviewUnavailable: previewProjection.latestPreviewUnavailable,
        activeAtMillis: previewProjection.activeAtMillis,
        ...attention,
        ...(hasUnreadMention === undefined ? {} : { hasUnreadMention }),
        ...(hasUnreadMention ? { unreadMentionKind: chatUnreadMentionKind(unread) } : {}),
        readSequence: numberValue(unread.read_seq),
        isPinned,
        privacyLocked: previewProjection.privacyLocked,
        chatPolicyUpdatedAtMillis: numberValue(currentPolicy.update_at),
        chatNotificationPolicyUpdatedAtMillis: numberValue(currentPolicy.update_at),
        ...(latestSequence > 0 ? { latestSequence } : {}),
      }
      const policyProjected = retainNewerArkmeChatPolicy(cached, baseItem)
      const item = policyProjected.privacyLocked === true
        ? stripPrivacyLockedChatPreview(policyProjected)
        : retainNewerArkmeChatActivity(cached, policyProjected)
      const itemIndex = items.push(item) - 1
      chatSessionUidByIndex.set(itemIndex, uid)
      if (kind === 'private_chat') {
        const counterpartUserId = numberValue(counterpart.user_id)
        if (Number.isSafeInteger(counterpartUserId) && counterpartUserId > 0) {
          item.peerUserId = counterpartUserId
          item.peerMemberType = arkmePeerMemberType(counterpart.member_type)
          privateUserIdByIndex.set(itemIndex, counterpartUserId)
        }
      } else {
        groupSessionUidByIndex.set(itemIndex, uid)
      }
    }
    try {
      if (options.firstPaint !== true) await this.hydrateSourceAvatars(
        items, privateUserIdByIndex, groupSessionUidByIndex, session, options.signal,
      )
    } catch (error) {
      // Avatar decoration is best-effort; chat source identity and navigation remain usable.
      console.warn('dsh-arkme: Chat avatar hydration failed:', safeFailureMessage(error))
    }
    // Cache the final hydrated projection as an owned snapshot. Realtime updates
    // must not depend on later mutation of the directory row object.
    options.signal?.throwIfAborted()
    if (capturedEpoch !== this.currentPrivacyEpoch(session.userId)) {
      throw new ArkmePluginError('privacy-epoch-stale', '会话列表正在同步，请稍后重试', true, 409)
    }
    if (options.isCurrent?.() !== false) {
      for (const [index, uid] of chatSessionUidByIndex) {
        const item = items[index]
        if (item !== undefined) this.setChatSource(session.userId, uid, item, capturedEpoch)
      }
    }
    const hasMore = data.has_more === true
    const totalValue = data.total ?? data.total_count
    const total = totalValue === undefined ? undefined : Math.max(0, numberValue(totalValue))
    const nextPageCursor = objectValue(data.next_page_cursor)
    return {
      directory,
      items,
      ...(total === undefined ? {} : { total }),
      hasMore,
      ...(hasMore && Object.keys(nextPageCursor).length > 0
        ? { nextCursor: this.encodeCursor(nextPageCursor) }
        : {}),
    }
  }

  invalidateSourceListCache(
    userId: number,
    directory?: ArkmeSourceDirectory,
    options?: { preservePrivacyEpoch?: boolean },
  ): void {
    if (directory === undefined || directory === 'send_to_self') {
      if (options?.preservePrivacyEpoch !== true) this.bumpSelfDirectoryEpoch(userId)
      this.selfDirectoryContexts.delete(userId)
      this.selfDirectoryContextReads.invalidate(key => key === String(userId))
    }
    if (directory === undefined || directory === 'root') {
      if (options?.preservePrivacyEpoch !== true) this.bumpPrivacyEpoch(userId)
      const scope = this.runtime.requestScope?.(userId)
      if (scope !== undefined) {
        this.runtime.invalidateKey?.(scope, 'directory:root:')
        const chatBaseUrl = this.runtime.config?.chatBaseUrl?.replace(/\/+$/, '')
        if (chatBaseUrl) {
          this.runtime.invalidateOwnerRead?.(scope, `${chatBaseUrl}/api/v1/chats/list`)
          this.runtime.invalidateOwnerRead?.(scope, `${chatBaseUrl}/api/v1/chats/display-snapshots`)
        }
      }
    }
    const prefix = `${String(userId)}:`
    const matches = (key: string): boolean => (
      key.startsWith(prefix)
      && (directory === undefined || key.startsWith(`${prefix}${directory}:`))
    )
    for (const key of this.sourceListCache.keys()) {
      if (matches(key)) this.sourceListCache.delete(key)
    }
    this.sourceListInFlight.invalidate(matches)
  }

  private pruneSourceListCache(): void {
    const now = Date.now()
    for (const [key, cached] of this.sourceListCache) {
      if (cached.expiresAtMillis <= now) this.sourceListCache.delete(key)
    }
    while (this.sourceListCache.size > SOURCE_LIST_CACHE_MAX_ENTRIES) {
      const oldestKey = this.sourceListCache.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      this.sourceListCache.delete(oldestKey)
    }
  }

  async hydrateDirectoryPage(items: ArkmeSourceItem[], signal: AbortSignal): Promise<ArkmeSourceItem[]> {
    const session = await this.runtime.requireSession()
    const hydrated = items.map(cloneSourceItem)
    const privateUsers = new Map<number, number>()
    const groups = new Map<number, string>()
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!
      if (item.kind === 'private_chat' && item.peerUserId !== undefined) privateUsers.set(index, item.peerUserId)
      if (item.kind === 'group_chat') groups.set(index, (await this.openSourceRef(item.sourceRef, session.userId)).ownerRef)
    }
    await this.hydrateSourceAvatars(hydrated, privateUsers, groups, session, signal)
    return hydrated
  }

  async hydrateSourceAvatars(
    items: ArkmeSourceItem[],
    privateUserIdByIndex: ReadonlyMap<number, number>,
    groupSessionUidByIndex: ReadonlyMap<number, string>,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<void> {
    const groupSnapshotsByIndex = new Map<number, ArkmeGroupAvatarSnapshotProjection>()
    const authoritativeGroupIndices = new Set<number>()
    const indexByGroupUid = new Map([...groupSessionUidByIndex].map(([index, uid]) => [uid, index]))
    const missingGroupUids: string[] = []
    const now = Date.now()
    for (const [uid, index] of indexByGroupUid) {
      const cacheKey = `${String(session.userId)}:${uid}`
      const cached = this.groupAvatarSnapshotCache.get(cacheKey)
      if (cached === undefined || cached.expiresAtMillis <= now) {
        if (cached !== undefined) this.groupAvatarSnapshotCache.delete(cacheKey)
        missingGroupUids.push(uid)
        continue
      }
      authoritativeGroupIndices.add(index)
      if (cached.value !== null && cached.value.memberIds.length > 0) {
        groupSnapshotsByIndex.set(index, {
          ...cached.value,
          memberIds: [...cached.value.memberIds],
        })
      }
    }
    for (const groupUids of chunksOf(missingGroupUids, 10)) {
      let data: Record<string, unknown>
      try {
        data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/group-avatar-snapshots',
          { chat_session_uids: groupUids },
          session,
          signal,
          {
            lane: 'background-read',
            key: `group-avatar:${[...groupUids].sort().join('|')}`,
            failureCooldownMs: 5_000,
          },
        )
      } catch (error) {
        console.warn(
          `dsh-arkme: Group avatar snapshot batch failed (${String(groupUids.length)} sessions):`,
          safeFailureMessage(error),
        )
        continue
      }
      for (const uid of groupUids) {
        const index = indexByGroupUid.get(uid)
        if (index !== undefined) authoritativeGroupIndices.add(index)
      }
      const snapshotsByUid = new Map<string, ArkmeGroupAvatarSnapshotProjection>()
      for (const raw of listValue(data.items)) {
        const snapshot = objectValue(raw)
        const uid = stringValue(snapshot.chat_session_uid).trim()
        const index = indexByGroupUid.get(uid)
        if (index === undefined || !groupUids.includes(uid)) continue
        const memberIds = listValue(snapshot.members)
          .map(member => numberValue(objectValue(member).user_id))
          .filter(userId => Number.isSafeInteger(userId) && userId > 0)
          .slice(0, 5)
        const projection = {
          memberCount: Math.max(0, Math.trunc(numberValue(snapshot.member_count))),
          strategy: stringValue(snapshot.strategy).trim(),
          computedAtMillis: numberValue(snapshot.computed_at),
          memberIds,
        }
        snapshotsByUid.set(uid, projection)
        if (memberIds.length > 0) groupSnapshotsByIndex.set(index, projection)
      }
      for (const uid of groupUids) {
        const snapshot = snapshotsByUid.get(uid) ?? null
        this.groupAvatarSnapshotCache.set(`${String(session.userId)}:${uid}`, {
          value: snapshot,
          expiresAtMillis: Date.now() + (snapshot === null
            ? GROUP_AVATAR_NEGATIVE_CACHE_TTL_MS
            : GROUP_AVATAR_CACHE_TTL_MS),
        })
      }
    }

    for (const index of authoritativeGroupIndices) {
      if (groupSnapshotsByIndex.has(index) || items[index] === undefined) continue
      // A successful snapshot read with no usable members is the complete
      // baseline and is therefore allowed to remove a previous presentation.
      delete items[index].groupAvatar
      delete items[index].avatarRefs
    }
    const targetUserIds = new Set<number>(privateUserIdByIndex.values())
    for (const snapshot of groupSnapshotsByIndex.values()) {
      for (const userId of snapshot.memberIds) targetUserIds.add(userId)
    }
    let profiles: ReadonlyMap<number, ArkmePublicProfile>
    try {
      profiles = await this.profile.publicProfileSummariesByUserIds([...targetUserIds], session, signal, PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS, 'background-read')
    } catch (error) {
      // A failed profile read is not an authoritative avatar deletion. Callers
      // may have seeded the rows with their last successful presentation.
      console.warn('dsh-arkme: Public profile avatar hydration failed:', safeFailureMessage(error))
      return
    }
    for (const [index, targetUserId] of privateUserIdByIndex) {
      const item = items[index]
      if (item === undefined) continue
      // Avatar profile caches must not overwrite Chat's current-name projection.
      const avatarUrl = profiles.get(targetUserId)?.avatarUrl
      if (avatarUrl === undefined) {
        // The profile request completed and explicitly produced no usable
        // avatar, so the full directory baseline owns removal.
        delete item.avatarRef
        continue
      }
      try {
        item.avatarRef = await this.profile.sealProfileImageRef(session.userId, targetUserId, avatarUrl)
      } catch (error) {
        // Keep a seeded last-known-good avatar when sealing is temporarily
        // unavailable; this is not a server-owned deletion either.
        logArkmeAvatarDiagnostic('private_avatar_seal_failed', {
          environment: this.runtime.config.environment, viewerUserId: session.userId, targetUserId,
        }, error)
      }
    }
    for (const [index, snapshot] of groupSnapshotsByIndex) {
      if (items[index] === undefined) continue
      try {
        const presentation = await this.groupAvatarPresentation(snapshot, profiles, session.userId)
        items[index].groupAvatar = presentation
        items[index].avatarRefs = presentation.slots.flatMap(slot => slot.avatarRef === undefined ? [] : [slot.avatarRef])
      } catch (error) {
        // Preserve a seeded last-known-good group presentation when the
        // complete replacement could not be materialized.
        console.warn('dsh-arkme: Group avatar presentation failed:', safeFailureMessage(error))
      }
    }
  }

  /** Revalidate the frozen frame through the existing metadata-only scope owner.
   * A successful current identity must never silently upgrade an old admission. */
  async authorizeGroupDelegation(source:ArkmeSourceRefPayload,session:ArkmeSessionCredentials,signal?:AbortSignal):Promise<void> {
    const frame=source.groupDelegation
    if(!frame)return
    const raw=objectValue(await this.runtime.authenticatedChatPost('/api/v1/chats/team-group/access',{
      chat_session_uid:source.ownerRef,
    },session,signal,{chatAccessRef:frame.accessRef,bypassCache:true,cacheMs:0,lane:'interactive-read'}))
    const selection=objectValue(raw.representation)
    // The signed access frame and its immutable admission UID/revision bind the
    // history floor; current authority comes from the registered access owner.
    if(raw.state!=='ready'||raw.access_kind!=='team_delegation'||raw.membership_policy!=='independent'
      ||selection.group_membership_uid!==frame.groupMembershipUid||selection.group_membership_revision!==frame.groupMembershipRevision||String(selection.team_id)!==frame.teamId
      ||selection.membership_kind!==frame.membershipKind||selection.membership_revision!==frame.membershipRevision)throw new ArkmePluginError('team-source-access-changed','团队群资格已变化，请重新打开',false,403)
    signal?.throwIfAborted()
    const current=await this.runtime.requireSession()
    if(current.userId!==session.userId||current.refreshToken!==session.refreshToken)throw new ArkmePluginError('team-account-changed','登录账号已变化，请重新打开',false,409)
  }

  async cachedGroupDirectoryAvatars(
    items: readonly {source: ArkmeSourceItem; snapshot: ArkmeGroupAvatarSnapshotProjection}[],
    viewerUserId: number,
  ): Promise<ArkmeSourceItem[]> {
    const session = await this.runtime.requireSession()
    if (session.userId !== viewerUserId) throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
    const ids = [...new Set(items.flatMap(item => item.snapshot.memberIds))]
    const profiles = await this.profile.cachedPublicProfileSummariesByUserIds(ids, session)
    const result = await Promise.all(items.map(async ({source, snapshot}) => {
      if (snapshot.memberIds.length > 0 && !snapshot.memberIds.some(id => profiles.has(id))) {
        return source
      }
      const groupAvatar = await this.groupAvatarPresentation(snapshot, profiles, viewerUserId)
      return {...source, groupAvatar, avatarRefs: groupAvatar.slots.flatMap(slot => slot.avatarRef === undefined ? [] : [slot.avatarRef])}
    }))
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
    return result
  }

  async groupDirectoryAvatars(
    items: readonly {source: ArkmeSourceItem; snapshot: ArkmeGroupAvatarSnapshotProjection}[],
    viewerUserId: number, signal?: AbortSignal,
  ): Promise<ArkmeSourceItem[]> {
    const session = await this.runtime.requireSession()
    if (session.userId !== viewerUserId) throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
    const ids = [...new Set(items.flatMap(item => item.snapshot.memberIds))]
    const profiles = await this.profile.publicProfileSummariesByUserIds(ids, session, signal, undefined, 'interactive-read')
    const result = await Promise.all(items.map(async ({source, snapshot}) => {
      const groupAvatar = await this.groupAvatarPresentation(snapshot, profiles, viewerUserId)
      return {...source, groupAvatar, avatarRefs: groupAvatar.slots.flatMap(slot => slot.avatarRef === undefined ? [] : [slot.avatarRef])}
    }))
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
    return result
  }

  async groupAvatarPresentation(
    snapshot: ArkmeGroupAvatarSnapshotProjection,
    profiles: ReadonlyMap<number, ArkmePublicProfile>,
    viewerUserId: number,
  ): Promise<ArkmeGroupAvatarPresentation> {
    return {
      memberCount: snapshot.memberCount,
      strategy: snapshot.strategy,
      computedAtMillis: snapshot.computedAtMillis,
      slots: await Promise.all(snapshot.memberIds.slice(0, 5).map(async userId => {
        const profile = profiles.get(userId)
        if (profile?.avatarUrl !== undefined) {
          return { avatarRef: await this.profile.sealProfileImageRef(viewerUserId, userId, profile.avatarUrl) }
        }
        return { fallback: profile?.avatarFallback ?? { kind: 'default' } }
      })),
    }
  }

  async chatDirectorySourceKey(userId: number, chatSessionUid: string): Promise<string> {
    const digest = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(`chat-source-key-v1:${String(userId)}:${chatSessionUid.trim()}`)
      .digest('base64url')
    return `arkme-chat-source-v1.${digest}`
  }

  async chatTimelineItemKey(userId: number, chatSessionUid: string, relationUid: string, signingKey?: string): Promise<string> {
    const digest = createHmac('sha256', signingKey ?? await this.runtime.stateStore.uniqueCode())
      .update(`chat-timeline-item-key-v1:${String(userId)}:${chatSessionUid.trim()}:${relationUid.trim()}`)
      .digest('base64url')
    return `arkme-chat-timeline-item-v1.${digest}`
  }

  async chatPreparingActorKey(viewerUserId: number, chatSessionUid: string, actorUserId: number): Promise<string> {
    const digest = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(`chat-preparing-actor-v1:${String(viewerUserId)}:${chatSessionUid.trim()}:${String(actorUserId)}`)
      .digest('base64url')
    return `arkme-chat-preparing-actor-v1.${digest}`
  }

  async chatPreparingActorPresentation(
    viewerUserId: number, chatSessionUid: string, actorUserId: number,
  ): Promise<{ actorKey: string; avatarRef: string }> {
    const [actorKey, avatarRef] = await Promise.all([
      this.chatPreparingActorKey(viewerUserId, chatSessionUid, actorUserId),
      this.profile.sealProfileImageRef(viewerUserId, actorUserId),
    ])
    return { actorKey, avatarRef }
  }

  async topicHierarchyKey(userId: number, topicUid: string): Promise<string> {
    const digest = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(`topic-hierarchy-key-v1:${String(userId)}:${topicUid.trim()}`)
      .digest('base64url')
    return `arkme-topic-hierarchy-v1.${digest}`
  }

  async sealSourceRef(
    userId: number,
    kind: ArkmeSourceKind,
    ownerRef: string,
    displayName: string,
    options: {
      botGroupTarget?: ArkmeGroupBotBindingTarget
      chatDirectoryMetadata?: ArkmeChatDirectoryMetadata
      omitDirectoryActivity?: boolean
      groupDelegation?: GroupDelegation
    } = {},
  ): Promise<string> {
    const botGroupTarget = kind === 'group_chat' ? sanitizeGroupBotBindingTarget(options.botGroupTarget) : undefined
    const chatDirectoryMetadata = kind === 'private_chat' || kind === 'group_chat'
      ? options.chatDirectoryMetadata
      : undefined
    const delegation = options.groupDelegation
    if (delegation && kind !== 'group_chat') throw new ArkmePluginError('source-ref-invalid', '代理来源必须是群聊', false, 400)
    const groupDelegationRef = delegation ? await new EncryptedReferenceCodec(() => this.runtime.stateStore.uniqueCode(), () => new ArkmePluginError('source-ref-invalid', '团队群来源已失效，请重新打开', false, 403))
      .seal('arkme-group-delegation-v1', { ...delegation, viewer:userId, environment:this.runtime.config.environment, group:ownerRef }) : undefined
    const payload = encodeOpaqueJson({
      version: 1,
      userId,
      kind,
      ownerRef,
      displayName,
      ...(groupDelegationRef ? { groupDelegationRef } : {}),
      ...(botGroupTarget === undefined ? {} : { botGroupTarget }),
      ...(chatDirectoryMetadata === undefined ? {} : {
        ...(chatDirectoryMetadata.subjectUid === undefined ? {} : {
          sidebarSubjectUid: chatDirectoryMetadata.subjectUid,
        }),
        ...(options.omitDirectoryActivity ? {} : {
          conversationListActivityAtMillis: chatDirectoryMetadata.activityAtMillis,
          conversationListLatestSequence: chatDirectoryMetadata.latestSequence,
        }),
      }),
    })
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest('base64url')
    return `arkme-source-v1.${payload}.${signature}`
  }

  async openSourceRef(sourceRef: string, expectedUserId: number): Promise<ArkmeSourceRefPayload> {
    const parts = sourceRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-source-v1') {
      throw new ArkmePluginError('source-ref-invalid', 'Arkme 数据源引用无效', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('source-ref-invalid', 'Arkme 数据源引用无效', false)
    }
    let parsed: Record<string, unknown>
    try {
      parsed = objectValue(decodeOpaqueJson(payload))
    } catch (error) {
      throw new ArkmePluginError('source-ref-invalid', 'Arkme 数据源引用无效', false, 400, { cause: error })
    }
    const kind = parsed.kind
    const result: ArkmeSourceRefPayload = {
      version: 1,
      userId: numberValue(parsed.userId),
      kind: isSourceKind(kind) ? kind : 'default_category',
      ownerRef: stringValue(parsed.ownerRef).trim(),
      displayName: isSourceKind(kind) && kind === 'default_category' ? '未分类' : stringValue(parsed.displayName).trim(),
      ...(kind === 'group_chat' ? (() => {
        const botGroupTarget = sanitizeGroupBotBindingTarget(parsed.botGroupTarget)
        return botGroupTarget === undefined ? {} : { botGroupTarget }
      })() : {}),
      ...((kind === 'private_chat' || kind === 'group_chat') ? (() => {
        const sidebarSubjectUid = stringValue(parsed.sidebarSubjectUid).trim()
        return {
          ...(sidebarSubjectUid === '' ? {} : { sidebarSubjectUid }),
          conversationListActivityAtMillis: Math.max(0, numberValue(parsed.conversationListActivityAtMillis)),
          conversationListLatestSequence: Math.max(0, numberValue(parsed.conversationListLatestSequence)),
        }
      })() : {}),
    }
    if (parsed.version !== 1 || result.userId !== expectedUserId || !isSourceKind(kind)
      || result.ownerRef === '' || result.displayName === '') {
      throw new ArkmePluginError('source-ref-invalid', 'Arkme 数据源引用与当前账号不匹配', false, 403)
    }
    if (parsed.groupDelegationRef !== undefined) {
      const v = await new EncryptedReferenceCodec(() => this.runtime.stateStore.uniqueCode(), () => new ArkmePluginError('source-ref-invalid', '团队群来源已失效，请重新打开', false, 403))
        .open('arkme-group-delegation-v1', stringValue(parsed.groupDelegationRef))
      if (kind !== 'group_chat' || v.viewer !== expectedUserId || v.environment !== this.runtime.config.environment || v.group !== result.ownerRef
        || !stringValue(v.accessRef) || !/^[1-9][0-9]*$/.test(stringValue(v.teamId)) || !['owner','member'].includes(stringValue(v.membershipKind))
        || !Number.isSafeInteger(v.membershipRevision) || Number(v.membershipRevision)<0 || v.membershipKind==='owner'&&v.membershipRevision!==0
        || !stringValue(v.groupMembershipUid) || !Number.isSafeInteger(v.groupMembershipRevision) || Number(v.groupMembershipRevision)<1
        || !Number.isSafeInteger(v.visibleFromSeq) || Number(v.visibleFromSeq)<1) throw new ArkmePluginError('source-ref-invalid', '团队群来源已失效，请重新打开', false, 403)
      result.groupDelegation = {accessRef:stringValue(v.accessRef),teamId:stringValue(v.teamId),membershipKind:v.membershipKind as 'owner'|'member',membershipRevision:Number(v.membershipRevision),groupMembershipUid:stringValue(v.groupMembershipUid),groupMembershipRevision:Number(v.groupMembershipRevision),visibleFromSeq:Number(v.visibleFromSeq)}
      if(v.workspace!==undefined) {
        const workspace=objectValue(v.workspace)
        if(!stringValue(workspace.ref)||!stringValue(workspace.jotmoId))throw new ArkmePluginError('source-ref-invalid','团队工作区引用无效',false,403)
        result.groupDelegation.workspace={ref:stringValue(workspace.ref),jotmoId:stringValue(workspace.jotmoId)}
      }
    }
    return result
  }

  async sourceScopeKey(source: ArkmeSourceRefPayload): Promise<string> {
    const base = await this.chatDirectorySourceKey(source.userId, source.ownerRef)
    if (!source.groupDelegation) return base
    const d=source.groupDelegation
    return `arkme-group-scope-v1.${createHmac('sha256',await this.runtime.stateStore.uniqueCode()).update(JSON.stringify([this.runtime.config.environment,source.userId,source.ownerRef,'team_delegation',d.teamId,d.membershipKind,d.membershipRevision,d.groupMembershipUid,d.groupMembershipRevision])).digest('base64url')}`
  }

  async sourceItem(source: ArkmeSourceRefPayload): Promise<ArkmeSourceItem> {
    const sourceKey = source.kind === 'private_chat' || source.kind === 'group_chat'
      ? await this.sourceScopeKey(source)
      : undefined
    return {
      sourceRef: await this.sealSourceRef(
        source.userId,
        source.kind,
        source.ownerRef,
        source.displayName,
        {
          ...(source.groupDelegation ? {groupDelegation:source.groupDelegation} : {}),
          ...(source.botGroupTarget === undefined ? {} : { botGroupTarget: source.botGroupTarget }),
          chatDirectoryMetadata: {
            ...(source.sidebarSubjectUid === undefined ? {} : { subjectUid: source.sidebarSubjectUid }),
            activityAtMillis: source.conversationListActivityAtMillis ?? 0,
            latestSequence: source.conversationListLatestSequence ?? 0,
          },
        },
      ),
      ...(sourceKey === undefined ? {} : { sourceKey }),
      ...(source.kind === 'topic' ? { topicHierarchyKey: await this.topicHierarchyKey(source.userId, source.ownerRef) } : {}),
      kind: source.kind,
      displayName: source.displayName,
      ...(source.groupDelegation?{accessKind:'team_delegation' as const,canonicalChatSourceKey:await this.chatDirectorySourceKey(source.userId,source.ownerRef)}:{}),
      ...(source.groupDelegation?.workspace?{teamWorkspace:source.groupDelegation.workspace}:{}),
      activeAtMillis: source.conversationListActivityAtMillis ?? 0,
      unreadCount: 0,
      ...((source.conversationListLatestSequence ?? 0) > 0
        ? { latestSequence: source.conversationListLatestSequence }
        : {}),
    }
  }

  async chatSourceFromBundle(
    bundle: Record<string, unknown>,
    session: ArkmeSessionCredentials,
    cached: ArkmeSourceItem | undefined,
    timelineItems: ArkmeTimelineItem[],
    options: { previewSnapshot?: boolean; previewUpdatedAtMillis?: number; presenceAuthoritative?: boolean } = {},
  ): Promise<ArkmeSourceItem> {
    const chatSession = objectValue(bundle.session)
    const counterpart = objectValue(bundle.private_counterpart)
    const supplement = objectValue(bundle.private_supplement)
    const unread = objectValue(bundle.unread_snapshot)
    const currentPolicy = objectValue(bundle.current_policy)
    const attention = projectArkmeChatAttention(unread.unread_count, currentPolicy, cached?.isMuted ?? false)
    const isPinned = numberValue(currentPolicy.pin_state) === 2
    const uid = stringValue(chatSession.chat_session_uid).trim()
    const sessionKind = numberValue(chatSession.session_kind)
    const peerUserId = numberValue(counterpart.user_id)
    const kind: ArkmeSourceKind | undefined = sessionKind === 2
      ? 'group_chat'
      : sessionKind === 1 || sessionKind === 3 ? 'private_chat' : undefined
    if (uid === '' || kind === undefined) throw new Error('invalid chat display snapshot')
    const privateNickname = stringValue(supplement.counterpart_name_snapshot).trim() || stringValue(counterpart.display_name_snapshot).trim()
    const displayName = (kind === 'private_chat'
      ? stringValue(supplement.remark).trim() || privateNickname
        || (sessionKind === 3 ? stringValue(supplement.pending_name).trim() : '')
        || cached?.displayName || stringValue(counterpart.visible_phone).trim()
      : stringValue(chatSession.title)).trim() || cached?.displayName || '未命名会话'
    const latestItem = [...timelineItems].sort((left, right) => (right.sequence ?? 0) - (left.sequence ?? 0))[0]
    // Lifecycle changes keep last_seq stable. Only a full detail snapshot may
    // replace/clear the preview without a new tail item; display-snapshots omit it.
    const snapshotSequence = numberValue(unread.session_last_seq ?? chatSession.last_seq)
    const previewSnapshot = options.previewSnapshot === true && snapshotSequence >= Math.max(cached?.latestSequence ?? 0, latestItem?.sequence ?? 0)
    const explicitPrivacyLocked = previewSnapshot ? isPrivacyLockedChatBundle(bundle) : resolveChatBundlePrivacyLocked(bundle)
    const privacyLocked = explicitPrivacyLocked === true

    let latestPreview: string | undefined
    let latestPreviewUnavailable: boolean | undefined
    let latestPreviewState: ArkmeSourceItem['latestPreviewState'] | undefined
    let activity: Pick<ArkmeSourceItem, 'latestPreview' | 'latestActivityAtMillis' | 'latestActivityKind'> = {}
    let worldAlertAtMillis: number | undefined
    let worldAlertUnreadCount: number | undefined
    let activeAtMillis = arkmeChatSortActiveAt(bundle, chatSession)

    if (!privacyLocked) {
      if (previewSnapshot) {
        const projection = projectChatBundlePreview(bundle, kind, session.userId, snapshotSequence, cached)
        latestPreview = projection.latestPreview
        latestPreviewUnavailable = projection.latestPreviewUnavailable
        latestPreviewState = projection.latestPreviewState
        activity = projection.activity
        worldAlertAtMillis = projection.worldAlertAtMillis
        worldAlertUnreadCount = projection.worldAlertUnreadCount
        activeAtMillis = Math.max(activeAtMillis, projection.activeAtMillis)
      } else {
        latestPreviewState = normalizeLatestPreviewState(bundle.latest_preview_state ?? bundle.latestPreviewState)
        latestPreview = latestItem === undefined
          ? (latestPreviewState === 'confirmed_empty' ? undefined : cached?.latestPreview)
          : arkmeTimelineConversationPreview(latestItem)
        activity = arkmeChatActivityPreview(bundle, session.userId)
        const worldAlert = kind === 'private_chat' ? arkmeWorldSubscriptionAlertPreview(bundle) : undefined
        const latestItemAt = latestItem?.sendAtMillis ?? 0
        if (latestItem !== undefined && latestItemAt > 0) {
          if (arkmeActivityPreviewWins(activity, latestPreview ?? '', latestItemAt)) {
            latestPreview = activity.latestPreview
          } else if (latestItemAt >= (activity.latestActivityAtMillis ?? 0)) {
            activity = { latestActivityAtMillis: latestItemAt, latestActivityKind: 'record' }
            latestPreview = arkmeTimelineConversationPreview(latestItem)
          }
          if (latestPreview !== undefined && latestPreview !== '') {
            latestPreviewState = 'has_preview'
            latestPreviewUnavailable = false
          }
        } else if (arkmeActivityPreviewWins(activity, latestPreview ?? '', cached?.latestActivityAtMillis ?? 0)) {
          latestPreview = activity.latestPreview
        }
        if (worldAlert !== undefined) {
          const compareAt = Math.max(latestItemAt, activity.latestActivityAtMillis ?? 0)
          if (!latestPreview || worldAlert.publishedAtMillis >= compareAt) {
            latestPreview = worldAlert.previewText
          }
          if (worldAlert.publishedAtMillis > 0) {
            worldAlertAtMillis = worldAlert.publishedAtMillis
            worldAlertUnreadCount = worldAlert.unreadCount
            activeAtMillis = Math.max(activeAtMillis, worldAlert.publishedAtMillis)
          }
        }
        if (latestPreviewState === 'confirmed_empty') {
          latestPreviewUnavailable = false
        }
        activeAtMillis = Math.max(activeAtMillis, latestItemAt)
      }
    } else {
      latestPreviewUnavailable = false
    }

    const latestSequence = Math.max(
      numberValue(unread.session_last_seq ?? chatSession.last_seq),
      latestItem?.sequence ?? 0,
      cached?.latestSequence ?? 0,
    )
    const unreadCount = attention.unreadCount
    const latestMentionsViewer = !privacyLocked && latestItem?.isMe === false && latestItem.mentionsViewer === true
    const backendMentionState = chatUnreadMentionState(unread)
    const hasUnreadMention = privacyLocked || kind !== 'group_chat'
      ? undefined
      : unreadCount <= 0
        ? false
        : backendMentionState === undefined && !latestMentionsViewer
          ? cached?.hasUnreadMention
          : backendMentionState ?? latestMentionsViewer
    const botGroupTarget = kind === 'group_chat' ? arkmeGroupBotBindingTargetFromBundle(bundle) : undefined
    const chatDirectoryMetadata = arkmeChatDirectoryMetadataFromBundle(bundle, kind === 'group_chat' ? uid : '')
    const directPresenceEligible = sessionKind === 1
      && listValue(bundle.bot_participants).length === 0
      && Number.isSafeInteger(peerUserId)
      && peerUserId > 0
      && peerUserId !== session.userId
    const bundlePresence = directPresenceEligible ? parseArkmeCounterpartPresence(bundle.counterpart_presence) : undefined
    const presencePatch: Pick<ArkmeSourceItem, 'counterpartPresence' | 'presenceObservedAtMillis'> = options.presenceAuthoritative === true
      ? { counterpartPresence: bundlePresence ?? null, presenceObservedAtMillis: Date.now() }
      : bundlePresence !== undefined
        ? { counterpartPresence: bundlePresence, presenceObservedAtMillis: Date.now() }
        : {}
    const baseItem: ArkmeSourceItem = {
      sourceRef: await this.sealSourceRef(
        session.userId,
        kind,
        uid,
        displayName,
        {
          ...(botGroupTarget === undefined ? {} : { botGroupTarget }),
          chatDirectoryMetadata,
        },
      ),
      conversationRef: await this.sealSourceRef(session.userId, kind, uid, displayName, {
        ...(botGroupTarget === undefined ? {} : { botGroupTarget }), chatDirectoryMetadata, omitDirectoryActivity: true,
      }),
      sourceKey: await this.chatDirectorySourceKey(session.userId, uid),
      kind,
      directMessageAdmissionApplicable: sessionKind === 1 && numberValue(counterpart.user_id) > 0,
      ...(bundle.external_mail_folded === true || chatSession.external_mail_folded === true ? { externalMailFolded: true } : {}),
      ...(stringValue(bundle.counterpart_email ?? chatSession.counterpart_email ?? supplement.counterpart_email).trim()
        ? { counterpartEmail: stringValue(bundle.counterpart_email ?? chatSession.counterpart_email ?? supplement.counterpart_email).trim() }
        : {}),
      ...(stringValue(chatSession.direct_pair_key ?? bundle.direct_pair_key).trim()
        ? { directPairKey: stringValue(chatSession.direct_pair_key ?? bundle.direct_pair_key).trim() }
        : {}),
      ...presencePatch,
      ...groupOwnerProjection(kind, bundle, session.userId),
      displayName,
      ...(kind === 'private_chat' && privateNickname !== '' ? { privateNickname } : {}),
      ...(kind === 'private_chat' && stringValue(supplement.remark).trim() !== '' ? { remark: stringValue(supplement.remark).trim() } : {}),
      ...(kind === 'private_chat' && Number.isSafeInteger(peerUserId) && peerUserId > 0 ? { peerUserId } : {}),
      ...(kind === 'private_chat' && Number.isSafeInteger(peerUserId) && peerUserId > 0
        ? { peerMemberType: arkmePeerMemberType(counterpart.member_type) } : {}),
      ...(cached?.avatarRef === undefined ? {} : { avatarRef: cached.avatarRef }),
      ...(cached?.avatarRefs === undefined ? {} : { avatarRefs: cached.avatarRefs }),
      ...(cached?.groupAvatar === undefined ? {} : { groupAvatar: cached.groupAvatar }),
      ...(cached?.authoritativePreviewRevision !== undefined && cached.authoritativePreviewRevision > 0
        ? { authoritativePreviewRevision: cached.authoritativePreviewRevision }
        : {}),
      ...(privacyLocked ? (cached?.latestPreviewUnavailable ? { latestPreviewUnavailable: false } : {}) : {
        ...activity,
        ...(options.previewUpdatedAtMillis ? { latestPreviewUpdatedAtMillis: options.previewUpdatedAtMillis } : {}),
        ...(latestPreview === undefined || latestPreview === '' ? {} : { latestPreview }),
        ...(latestPreviewUnavailable === undefined ? {} : { latestPreviewUnavailable }),
        ...(latestPreviewState === undefined ? {} : { latestPreviewState }),
        ...(worldAlertAtMillis === undefined ? {} : {
          worldSubscriptionAlertAtMillis: worldAlertAtMillis,
          worldSubscriptionAlertUnreadCount: worldAlertUnreadCount ?? 0,
        }),
      }),
      activeAtMillis,
      ...attention,
      ...(Number.isSafeInteger(unread.read_seq) && Number(unread.read_seq) >= 0 ? { readSequence: Number(unread.read_seq) } : {}),
      ...(hasUnreadMention === undefined ? {} : { hasUnreadMention }),
      ...(hasUnreadMention ? { unreadMentionKind: backendMentionState === undefined
        ? cached?.unreadMentionKind : chatUnreadMentionKind(unread) } : {}),
      isPinned,
      ...(explicitPrivacyLocked === undefined ? {} : { privacyLocked: explicitPrivacyLocked }),
      chatPolicyUpdatedAtMillis: numberValue(currentPolicy.update_at),
      chatNotificationPolicyUpdatedAtMillis: numberValue(currentPolicy.update_at),
      ...(latestSequence > 0 ? { latestSequence } : {}),
    }
    const policyProjected = retainNewerArkmeChatPolicy(cached, baseItem)
    return policyProjected.privacyLocked === true
      ? stripPrivacyLockedChatPreview(policyProjected)
      : retainNewerArkmeChatActivity(cached, policyProjected)
  }

  private encodeCursor(value: Record<string, unknown>): string {
    return `arkme-cursor-v1.${encodeOpaqueJson(value)}`
  }

  private decodeCursor(cursor: string): Record<string, unknown> {
    const [prefix, payload, ...extra] = cursor.trim().split('.')
    if (prefix !== 'arkme-cursor-v1' || payload === undefined || extra.length > 0) {
      throw new ArkmePluginError('source-cursor-invalid', 'Arkme 数据源分页游标无效', false)
    }
    try {
      const decoded = objectValue(decodeOpaqueJson(payload))
      if (Object.keys(decoded).length === 0) throw new Error('empty cursor')
      return decoded
    } catch (error) {
      throw new ArkmePluginError('source-cursor-invalid', 'Arkme 数据源分页游标无效', false, 400, { cause: error })
    }
  }

  private encodeTopicDirectoryCursor(value: {
    pageCursor?: Record<string, unknown>
    offset?: number
    privacyEpoch?: string
    directoryEpoch?: number
  }): string {
    return this.encodeCursor({ directory: 'send_to_self', ...value })
  }

  private decodeTopicDirectoryCursor(cursor: string): {
    pageCursor?: Record<string, unknown>
    offset?: number
    privacyEpoch?: string
    directoryEpoch?: number
  } {
    const value = this.decodeCursor(cursor)
    if (value.directory !== 'send_to_self') {
      throw new ArkmePluginError('source-cursor-invalid', '发给自己的主题分页游标无效', false)
    }
    const pageCursor = objectValue(value.pageCursor)
    const offset = numberValue(value.offset)
    const privacyEpoch = stringValue(value.privacyEpoch).trim()
    const rawDirectoryEpoch = value.directoryEpoch
    const directoryEpoch = typeof rawDirectoryEpoch === 'number'
      && Number.isSafeInteger(rawDirectoryEpoch) && rawDirectoryEpoch >= 0
      ? rawDirectoryEpoch
      : undefined
    if (Object.keys(pageCursor).length === 0 && offset <= 0) {
      throw new ArkmePluginError('source-cursor-invalid', '发给自己的主题分页游标无效', false)
    }
    return {
      ...(Object.keys(pageCursor).length === 0 ? {} : { pageCursor }),
      ...(offset <= 0 ? {} : { offset }),
      ...(privacyEpoch === '' ? {} : { privacyEpoch }),
      ...(directoryEpoch === undefined ? {} : { directoryEpoch }),
    }
  }
}
