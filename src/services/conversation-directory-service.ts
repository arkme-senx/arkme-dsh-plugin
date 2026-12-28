// PARITY_SPEC: docs/feature-parity/desktop-proxy-im-latency.md (跨端对齐必读：高延迟/全局代理下的传输连接复用、SSE续传与未读即时消除约定)
// PARITY_SPEC: docs/feature-parity/desktop-directory-sync-resilience.md (跨端对齐必读：桌面端目录同步恢复与负面反馈剥离边界)
import { setTimeout as delay } from 'node:timers/promises'
import { retainNewerArkmeChatActivity, stripUnverifiedClearedChatPreview } from '../chat-activity-preview.js'
import { projectArkmeConversationAttention } from '../conversation-attention.js'
import type { ArkmeBotSummary, ArkmeChatClientEvent, ArkmeConversationDirectoryVisibilityItem, ArkmeDirectoryDegradedStage, ArkmeDirectorySyncFailureScope, ArkmeSourceItem, ArkmeSourceList, ArkmeSourceReadResult, ArkmeTimelinePage } from '../types.js'
import { projectArkmeChatAttentionFromMuted } from '../chat-attention.js'
import { retainNewerArkmeChatPolicy, stripPrivacyLockedChatPreview } from '../chat-policy-projection.js'
import { ARKME_PROTECTED_MESSAGE_PREVIEW, resolveChatBundlePrivacyLocked } from '../message-preview.js'
import type { ChatSyncDirectoryAccess, ChatSyncUnreadPreview } from '../chat-message-sync.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { arkmeTimelineConversationPreview, chatUnreadMentionState, chatUnreadMentionKind, projectChatBundlePreview, type SourceService } from './source-service.js'
import type { ConversationDirectoryVisibilityService } from './conversation-directory-visibility-service.js'
import { ArkmePluginError, objectValue, type ServiceRuntime } from './service.js'
import type { ArkmeChatPolicyUpdatedHint, ArkmeConversationListPreferenceUpdatedHint } from '../chat-realtime.js'
import { conversationListPreferenceRefKey } from './conversation-list-preference-service.js'
import { mergeArkmeSourcePresence, stripArkmeSourceTransientPresence } from '../presence.js'
import { mergeArkoProfile, sanitizePersistedArkoProfile } from '../contracts/ai-arko-billing.js'

type DirectoryHint = ArkmeChatPolicyUpdatedHint | ArkmeConversationListPreferenceUpdatedHint
type PendingDirectoryChange = { entityKind: 1 | 2; entityUid: string; revision: number; policyUpdatedAtMillis: number }
const MAX_PENDING_CHANGES = 1_000
const CHANGE_BATCH_SIZE = 50
const ABSENT_DETAIL_CONCURRENCY = 4
const MAX_REFRESH_RETRIES = 5
const LOW_FREQ_PROBE_BASE_DELAY_MS = 300_000
const LOW_FREQ_PROBE_MAX_DELAY_MS = 900_000
const VISIBILITY_BATCH_SIZE = 200
const MAX_PAGE_RATE_LIMIT_RETRIES = 2
const MAX_PAGE_RATE_LIMIT_DELAY_MS = 30_000
const PAGE_SIZE = 50
const EAGER_AVATAR_HYDRATION_LIMIT = 50
const AVATAR_WARM_CONCURRENCY = 4
const MAX_ROWS = 20_000
const keyOf = (source: ArkmeSourceItem) => source.sourceKey ?? source.sourceRef
const isDirectChat = (item: ArkmeSourceItem): boolean =>
  item.accessKind !== 'team_delegation'
  && (item.kind === 'private_chat' || item.kind === 'group_chat')

function isDisplayableTimelineRecoveryStatus(status: number | undefined): boolean {
  return status === 1 || status === 4
}

function timelineRecoveryPreviewText(item: ArkmeTimelinePage['items'][number]): string {
  if (item.status === 4) return ARKME_PROTECTED_MESSAGE_PREVIEW
  return arkmeTimelineConversationPreview(item)
}

function isDisplayableTimelineRecoveryItem(
  item: ArkmeTimelinePage['items'][number],
  maxSequence: number,
  minActivityAtMillis: number,
): boolean {
  return isDisplayableTimelineRecoveryStatus(item.status)
    && item.sequence !== undefined
    && Number.isSafeInteger(item.sequence)
    && item.sequence > 0
    && item.sequence <= maxSequence
    && item.sendAtMillis >= minActivityAtMillis
}

function compareTimelineRecoveryOrder(
  left: ArkmeTimelinePage['items'][number],
  right: ArkmeTimelinePage['items'][number],
): number {
  if (left.sendAtMillis !== right.sendAtMillis) return left.sendAtMillis - right.sendAtMillis
  const leftTie = left.timelineOrderTie ?? ''
  const rightTie = right.timelineOrderTie ?? ''
  if (leftTie !== '' && rightTie !== '' && leftTie !== rightTie) return leftTie < rightTie ? -1 : 1
  return (left.sequence ?? 0) - (right.sequence ?? 0)
}

function recoverTimelinePreview(source: ArkmeSourceItem, page: ArkmeTimelinePage): ArkmeSourceItem {
  if (source.privacyLocked === true || source.previewClearedUnverified === true || source.latestPreviewState === 'confirmed_empty') return source
  if (!source.latestSequence || (!source.latestPreviewUnavailable && source.latestPreviewState !== 'scan_exhausted') || keyOf(source) !== keyOf(page.source)) return source
  const minActivityAtMillis = Math.max(source.latestActivityAtMillis ?? 0, source.worldSubscriptionAlertAtMillis ?? 0)
  const exact = page.items.find(item => item.sequence === source.latestSequence)
  if (exact !== undefined && isDisplayableTimelineRecoveryStatus(exact.status) && exact.sendAtMillis >= minActivityAtMillis) {
    return { ...source, latestPreview: timelineRecoveryPreviewText(exact), latestPreviewUnavailable: false, latestPreviewState: 'has_preview' }
  }
  const isAuthoritativeLatestWindow =
    page.unified?.newerHasMore !== true
    && !(page.cache?.origin === 'local' && (page.cache.stale === true || page.unified?.complete === false))
  const hasConfirmedUnavailableTail = exact !== undefined && !isDisplayableTimelineRecoveryStatus(exact.status)
  if (!isAuthoritativeLatestWindow || (source.latestPreviewState !== 'scan_exhausted' && !hasConfirmedUnavailableTail)) {
    return source
  }
  let best: ArkmeTimelinePage['items'][number] | undefined
  for (const item of page.items) {
    if (!isDisplayableTimelineRecoveryItem(item, source.latestSequence, minActivityAtMillis)) continue
    if (best === undefined || compareTimelineRecoveryOrder(item, best) > 0) {
      best = item
    }
  }
  if (best === undefined) return source
  return {
    ...source,
    latestPreview: timelineRecoveryPreviewText(best),
    latestPreviewUnavailable: false,
    latestPreviewState: 'has_preview',
  }
}

function stripUnverifiedPreviewFields(source: ArkmeSourceItem): ArkmeSourceItem {
  return stripUnverifiedClearedChatPreview(source)
}

function isAuthoritativeChatDetailDenial(error: unknown): boolean {
  if (!(error instanceof ArkmePluginError)) return false
  if ([
    'auth-http-401',
    'auth-http-403',
    'login-expired',
    'login-required',
    'account-unavailable',
    'device-verification-required',
  ].includes(error.code)) {
    return false
  }
  return error.code === 'arkme-code-1004'
    || error.code === 'arkme-code-2001'
    || error.code === 'arkme-code-403'
    || error.code === 'arkme-code-404'
    || error.httpStatus === 403
    || error.httpStatus === 404
    || error.upstreamStatus === 403
    || error.upstreamStatus === 404
}

function extractBundleSequence(bundle: Record<string, unknown>): number | undefined {
  const unread = objectValue(bundle.unread_snapshot)
  if (typeof unread.session_last_seq === 'number' && Number.isSafeInteger(unread.session_last_seq) && unread.session_last_seq >= 0) {
    return unread.session_last_seq
  }
  const session = objectValue(bundle.session)
  if (typeof session.last_seq === 'number' && Number.isSafeInteger(session.last_seq) && session.last_seq >= 0) {
    return session.last_seq
  }
  return undefined
}

function snapshotMention(current: ArkmeSourceItem, unread: Record<string, unknown>, count: number) {
  if (current.kind !== 'group_chat') return {}
  const hasUnreadMention = count > 0 && chatUnreadMentionState(unread)
  return hasUnreadMention === undefined ? {} : {
    hasUnreadMention, unreadMentionKind: hasUnreadMention ? chatUnreadMentionKind(unread) : undefined,
  }
}

function projectAuthoritativeDisplaySnapshot(
  current: ArkmeSourceItem,
  bundle: Record<string, unknown>,
): ArkmeSourceItem {
  const stripped = stripUnverifiedPreviewFields(current)
  const session = objectValue(bundle.session)
  const policy = objectValue(bundle.current_policy)
  const unread = objectValue(bundle.unread_snapshot)
  const updatedAt = typeof policy.update_at === 'number' && Number.isSafeInteger(policy.update_at) && policy.update_at > 0
    ? policy.update_at
    : undefined
  const isPinned = policy.pin_state === 1 || policy.pin_state === 2 ? policy.pin_state === 2 : stripped.isPinned
  const hasMute = policy.mute_state === 1 || policy.mute_state === 2
  const hasNotify = policy.notify_state === 1 || policy.notify_state === 2
  const isMuted = hasMute || hasNotify
    ? policy.mute_state === 2 || policy.notify_state === 2
    : stripped.isMuted
  const latestSequence = typeof unread.session_last_seq === 'number' && Number.isSafeInteger(unread.session_last_seq) && unread.session_last_seq > 0
    ? unread.session_last_seq
    : typeof session.last_seq === 'number' && Number.isSafeInteger(session.last_seq) && session.last_seq > 0
      ? session.last_seq
      : stripped.latestSequence
  const readSequence = typeof unread.read_seq === 'number' && Number.isSafeInteger(unread.read_seq) && unread.read_seq >= 0
    ? unread.read_seq
    : stripped.readSequence
  const unreadCount = typeof unread.unread_count === 'number' && Number.isSafeInteger(unread.unread_count) && unread.unread_count >= 0
    ? unread.unread_count
    : stripped.unreadCount
  const activeAtMillis = Math.max(
    stripped.activeAtMillis,
    typeof bundle.sort_active_at === 'number' && Number.isSafeInteger(bundle.sort_active_at) ? bundle.sort_active_at : 0,
    typeof session.last_active_at === 'number' && Number.isSafeInteger(session.last_active_at) ? session.last_active_at : 0,
  )
  const title = typeof session.title === 'string' && session.title.trim() !== '' && stripped.kind === 'group_chat'
    ? session.title.trim()
    : stripped.displayName
  const next: ArkmeSourceItem = {
    ...stripped,
    displayName: title,
    activeAtMillis,
    ...(latestSequence === undefined ? {} : { latestSequence }),
    ...(readSequence === undefined ? {} : { readSequence }),
    ...projectArkmeChatAttentionFromMuted(unreadCount, isMuted === true),
    ...snapshotMention(current, unread, unreadCount),
    ...(isPinned === undefined ? {} : { isPinned }),
    privacyLocked: false,
    ...(updatedAt === undefined ? {} : {
      chatPolicyUpdatedAtMillis: updatedAt,
      ...(hasMute || hasNotify ? { chatNotificationPolicyUpdatedAtMillis: updatedAt } : {}),
    }),
  }
  return retainNewerArkmeChatPolicy(stripped, next)
}

function projectAuthoritativeDetailSnapshot(
  strippedCurrent: ArkmeSourceItem,
  bundle: Record<string, unknown>,
  viewerUserId: number,
): ArkmeSourceItem {
  const { previewClearedUnverified: _cleared, ...base } = projectAuthoritativeDisplaySnapshot(strippedCurrent, bundle)
  const latestSequence = base.latestSequence ?? 0
  const projection = projectChatBundlePreview(bundle, base.kind, viewerUserId, latestSequence, undefined)
  if (projection.privacyLocked) {
    return stripPrivacyLockedChatPreview({ ...base, privacyLocked: true })
  }
  return {
    ...base,
    ...projection.activity,
    ...(projection.latestPreview === '' ? {} : { latestPreview: projection.latestPreview }),
    latestPreviewUnavailable: projection.latestPreviewUnavailable,
    ...(projection.latestPreviewState === undefined ? {} : { latestPreviewState: projection.latestPreviewState }),
    ...(projection.worldAlertAtMillis === undefined ? {} : {
      worldSubscriptionAlertAtMillis: projection.worldAlertAtMillis,
      worldSubscriptionAlertUnreadCount: projection.worldAlertUnreadCount ?? 0,
    }),
    activeAtMillis: projection.activeAtMillis > 0 ? projection.activeAtMillis : base.activeAtMillis,
  }
}

const AUTHORITATIVE_PREVIEW_FIELDS = [
  'latestPreview',
  'latestPreviewState',
  'latestPreviewUnavailable',
  'previewClearedUnverified',
  'latestActivityAtMillis',
  'latestActivityKind',
  'latestPreviewUpdatedAtMillis',
  'worldSubscriptionAlertAtMillis',
  'worldSubscriptionAlertUnreadCount',
] as const

function directoryFailureDetails(error: unknown) {
  if (!(error instanceof ArkmePluginError)) return { code: 'unexpected' }
  return {
    code: /^[a-z][a-z0-9-]{0,63}$/.test(error.code) ? error.code : 'unknown',
    retryable: error.retryable,
    httpStatus: error.httpStatus,
    upstreamStatus: error.upstreamStatus,
    failureKind: error.failureKind,
    retryAfterMillis: error.retryAfterMillis,
  }
}

function isDirectoryRateLimit(error: unknown): error is ArkmePluginError {
  return error instanceof ArkmePluginError && error.retryable
    && (error.failureKind === 'rate_limited' || error.upstreamStatus === 429)
}

/** Merge pages and live changes without interpreting page absence as removal. */
export function mergeDirectorySource(previous: ArkmeSourceItem | undefined, incoming: ArkmeSourceItem, keepLive = false, keepLiveName = false): ArkmeSourceItem {
  if (previous === undefined) {
    if (incoming.privacyLocked === true) return stripPrivacyLockedChatPreview(incoming)
    return incoming.previewClearedUnverified === true ? stripUnverifiedClearedChatPreview(incoming) : incoming
  }
  const newerLifecyclePreview = (incoming.latestPreviewUpdatedAtMillis ?? 0) > Math.max(previous.latestPreviewUpdatedAtMillis ?? 0, previous.latestActivityAtMillis ?? 0)
  const stale = (incoming.latestSequence ?? 0) < (previous.latestSequence ?? 0)
    || keepLive && !newerLifecyclePreview && (incoming.latestSequence ?? 0) <= (previous.latestSequence ?? 0)
  const authoritativePreviewReplacement = !stale
    && !keepLive
    && incoming.privacyLocked !== true
    && incoming.previewClearedUnverified !== true
    && incoming.authoritativePreviewRevision !== undefined
    && incoming.authoritativePreviewRevision > (previous.authoritativePreviewRevision ?? 0)
  const maxAuthoritativePreviewRevision = Math.max(
    previous.authoritativePreviewRevision ?? 0,
    incoming.authoritativePreviewRevision ?? 0,
  )
  let merged: ArkmeSourceItem = { ...previous, ...incoming }
  if (maxAuthoritativePreviewRevision > 0) merged.authoritativePreviewRevision = maxAuthoritativePreviewRevision
  if (stale) {
    merged.sourceRef = previous.sourceRef
    for (const field of [
      'latestSequence',
      'latestPreview',
      'latestPreviewState',
      'latestPreviewUnavailable',
      'previewClearedUnverified',
      'latestActivityAtMillis',
      'latestActivityKind',
      'latestPreviewUpdatedAtMillis',
      'worldSubscriptionAlertAtMillis',
      'worldSubscriptionAlertUnreadCount',
      'activeAtMillis',
      'unreadCount',
      'badgeUnreadCount',
      'hasUnreadMention',
      'unreadMentionKind',
    ] as const) {
      if (previous[field] !== undefined) Object.assign(merged, { [field]: previous[field] })
      else delete merged[field]
    }
  }
  const incomingCarriesVerifiedPreview = incoming.previewClearedUnverified !== true && (
    incoming.privacyLocked === true
    || incoming.latestPreviewState !== undefined
    || authoritativePreviewReplacement
    || incoming.latestPreviewUpdatedAtMillis !== undefined
    || (
      (incoming.latestSequence ?? 0) > (previous.latestSequence ?? 0)
      && (
        (incoming.latestPreview !== undefined && incoming.latestPreview !== '')
        || incoming.latestActivityAtMillis !== undefined
        || incoming.worldSubscriptionAlertAtMillis !== undefined
      )
    )
  )
  const confirmedEmptyCarriedOverByNewMessage = !stale
    && incoming.previewClearedUnverified !== true
    && incoming.latestPreviewState === 'confirmed_empty'
    && (incoming.latestSequence ?? 0) > (previous.latestSequence ?? 0)
    && incoming.latestPreview !== undefined
    && incoming.latestPreview !== ''
    && incoming.latestActivityKind === undefined
    && incoming.worldSubscriptionAlertAtMillis === undefined
  if (!stale && incoming.previewClearedUnverified === true) {
    merged = stripUnverifiedClearedChatPreview(merged)
  } else if (!stale && previous.previewClearedUnverified === true && !incomingCarriesVerifiedPreview) {
    merged = stripUnverifiedClearedChatPreview({ ...merged, activeAtMillis: previous.activeAtMillis })
  } else if (authoritativePreviewReplacement) {
    for (const field of AUTHORITATIVE_PREVIEW_FIELDS) {
      if (incoming[field] !== undefined) Object.assign(merged, { [field]: incoming[field] })
      else delete merged[field]
    }
    delete merged.previewClearedUnverified
    merged.activeAtMillis = incoming.activeAtMillis
  } else if (!stale && incoming.latestPreviewState === 'confirmed_empty' && !confirmedEmptyCarriedOverByNewMessage) {
    delete merged.previewClearedUnverified
    if (incoming.latestPreview === undefined || incoming.latestPreview === '') delete merged.latestPreview
    else merged.latestPreview = incoming.latestPreview
    if (incoming.latestActivityAtMillis === undefined) {
      delete merged.latestActivityAtMillis
      delete merged.latestActivityKind
    } else {
      merged.latestActivityAtMillis = incoming.latestActivityAtMillis
      if (incoming.latestActivityKind === undefined) delete merged.latestActivityKind
      else merged.latestActivityKind = incoming.latestActivityKind
    }
    if (incoming.worldSubscriptionAlertAtMillis === undefined) {
      delete merged.worldSubscriptionAlertAtMillis
      delete merged.worldSubscriptionAlertUnreadCount
    } else {
      merged.worldSubscriptionAlertAtMillis = incoming.worldSubscriptionAlertAtMillis
      if (incoming.worldSubscriptionAlertUnreadCount === undefined) delete merged.worldSubscriptionAlertUnreadCount
      else merged.worldSubscriptionAlertUnreadCount = incoming.worldSubscriptionAlertUnreadCount
    }
    merged.latestPreviewUnavailable = false
    merged.latestPreviewState = 'confirmed_empty'
  } else if (!stale) {
    if (incomingCarriesVerifiedPreview) delete merged.previewClearedUnverified
    if (incoming.worldSubscriptionAlertAtMillis === undefined
      && (incoming.latestPreviewState !== undefined || incoming.latestPreviewUpdatedAtMillis !== undefined)) {
      delete merged.worldSubscriptionAlertAtMillis
      delete merged.worldSubscriptionAlertUnreadCount
    }
    if ((incoming.latestPreviewState === 'has_preview' || newerLifecyclePreview)
      && incoming.latestActivityAtMillis === undefined
      && (incoming.latestPreviewUpdatedAtMillis ?? 0) >= (previous.latestPreviewUpdatedAtMillis ?? 0)) {
      delete merged.latestActivityAtMillis
      delete merged.latestActivityKind
    }
    if (incoming.latestPreview === undefined && incoming.latestPreviewState === undefined && newerLifecyclePreview) {
      delete merged.latestPreviewState
    }
    const incomingHasMessagePreview = incoming.latestPreview !== undefined
      && incoming.latestPreview !== ''
      && incoming.privacyLocked !== true
      && (
        incoming.latestActivityKind === 'record'
        || (incoming.latestSequence ?? 0) > (previous.latestSequence ?? 0)
        || (incoming.latestActivityKind === undefined && incoming.worldSubscriptionAlertAtMillis === undefined)
      )
    if (incoming.latestPreview === undefined) {
      if (incoming.privacyLocked !== true
        && !newerLifecyclePreview
        && (incoming.latestPreviewUnavailable || incoming.latestPreviewState === 'scan_exhausted')
        && incoming.latestSequence === previous.latestSequence && previous.latestPreview) {
        merged.latestPreview = previous.latestPreview
        merged.latestPreviewUnavailable = false
      } else delete merged.latestPreview
    } else if (confirmedEmptyCarriedOverByNewMessage
      || incoming.latestPreviewState === 'has_preview'
      || (incoming.latestPreviewState === undefined && incomingHasMessagePreview
        && (merged.latestPreviewState === 'confirmed_empty' || merged.latestPreviewState === 'scan_exhausted'))) {
      merged.latestPreviewState = 'has_preview'
      merged.latestPreviewUnavailable = false
    }
  }
  // A page started before a live mutation cannot roll a current name back.
  if (keepLiveName) {
    merged.displayName = previous.displayName
    if (previous.privateNickname === undefined) delete merged.privateNickname
    else merged.privateNickname = previous.privateNickname
  }
  // Message sequence and read cursor are separate server facts; restored relations can
  // change unread counts without changing the last message sequence.
  const readSequence = Math.max(previous.readSequence ?? 0, incoming.readSequence ?? 0)
  if (!stale && incoming.hasUnreadMention !== undefined) merged.unreadMentionKind = incoming.unreadMentionKind
  if (readSequence > 0) {
    merged.readSequence = readSequence
    if ((merged.latestSequence ?? 0) <= readSequence) merged.unreadCount = 0
    else if ((incoming.readSequence ?? 0) < (previous.readSequence ?? 0)
      && (incoming.latestSequence ?? 0) <= (previous.latestSequence ?? 0)) {
      merged.unreadCount = previous.unreadCount
      if (previous.hasUnreadMention === undefined) delete merged.hasUnreadMention
      else merged.hasUnreadMention = previous.hasUnreadMention
      merged.unreadMentionKind = previous.unreadMentionKind
    }
  }
  Object.assign(merged, projectArkmeChatAttentionFromMuted(merged.unreadCount, merged.isMuted === true))
  if (merged.unreadCount === 0) merged.hasUnreadMention = false
  if (!merged.hasUnreadMention) delete merged.unreadMentionKind
  // A sparse realtime source carries no authoritative avatar deletion.
  if (!incoming.avatarRef && previous.avatarRef !== undefined) merged.avatarRef = previous.avatarRef
  if (!incoming.avatarRefs?.length && previous.avatarRefs !== undefined) merged.avatarRefs = previous.avatarRefs
  if (!incoming.groupAvatar?.slots.length && previous.groupAvatar !== undefined) merged.groupAvatar = previous.groupAvatar
  const mergedPresence = mergeArkmeSourcePresence(previous, incoming)
  if (mergedPresence.counterpartPresence === undefined) {
    delete merged.counterpartPresence
    delete merged.presenceObservedAtMillis
  } else {
    merged.counterpartPresence = mergedPresence.counterpartPresence
    if (mergedPresence.presenceObservedAtMillis === undefined) delete merged.presenceObservedAtMillis
    else merged.presenceObservedAtMillis = mergedPresence.presenceObservedAtMillis
  }
  const policyProjected = retainNewerArkmeChatPolicy(previous, merged)
  if (authoritativePreviewReplacement) {
    return policyProjected.privacyLocked === true
      ? stripPrivacyLockedChatPreview(policyProjected)
      : policyProjected
  }
  return retainNewerArkmeChatActivity(previous, policyProjected)
}

type PendingReadAck = Omit<ArkmeSourceReadResult, 'sourceRef'> & { delegated?: boolean | undefined }

function projectReadAck(source: ArkmeSourceItem, ack: PendingReadAck): ArkmeSourceItem {
  if ((source.readSequence ?? 0) > ack.effectiveReadSequence) return source
  const nextReadSequence = Math.max(source.readSequence ?? 0, ack.effectiveReadSequence)
  const latestSequence = Math.max(nextReadSequence, ack.latestSequence ?? 0)
  if (ack.delegated === true) {
    // Team-delegated unread/mention counts belong to the team scope's history window, never personal scope.
    // Only zero the personal row when the shared read cursor mathematically covers the entire personal frontier.
    const mergedLatest = Math.max(source.latestSequence ?? 0, ack.latestSequence ?? 0, nextReadSequence)
    const coversFullPersonalFrontier = mergedLatest > 0 && nextReadSequence >= mergedLatest
    return {
      ...source,
      readSequence: nextReadSequence,
      ...(mergedLatest > 0 ? { latestSequence: mergedLatest } : {}),
      ...(coversFullPersonalFrontier
        ? { unreadCount: 0, badgeUnreadCount: 0, hasUnreadMention: false, unreadMentionKind: undefined }
        : {}),
    }
  }
  return { ...source, readSequence: nextReadSequence,
    ...((source.latestSequence ?? 0) <= latestSequence ? {
      ...(ack.latestSequence === undefined ? {} : { latestSequence }), unreadCount: ack.unreadCount,
      badgeUnreadCount: source.isMuted ? 0 : ack.unreadCount, ...(ack.unreadCount === 0 ? { hasUnreadMention: false, unreadMentionKind: undefined } : ack.mention),
    } : {}) }
}

/** One account lifecycle owns cache restoration, a twenty-row scan, and directory deltas. */
export class ConversationDirectoryService {
  onChatPageAvailable?: () => void
  private userId: number | undefined
  private disposed = false
  private generation = 0
  private revision = 0
  private authoritativePreviewRevision = 0
  private cachedAtMillis = 0
  private sourceRemovals = new Map<string, number>()
  private restrictedSources = new Set<string>()
  private pendingRecheckSources = new Set<string>()
  private readonly pendingAccessVersions = new Map<string, number>()
  private cachedDirectoryRestored = false
  private pendingReadAcks = new Map<string, PendingReadAck>()
  private visibilityMutations = new Map<string, number>()
  private sources = new Map<string, ArkmeSourceItem>()
  private mutations = new Map<string, number>()
  private nameMutations = new Map<string, number>()
  private visibility = new Map<string, ArkmeConversationDirectoryVisibilityItem>()
  private bots: ArkmeBotSummary[] = []
  private cachedBotKeys = new Map<string, string>()
  private botPinnedKeys = new Set<string>()
  private deletedBotRefs = new Set<string>()
  private special: Pick<NonNullable<ArkmeSourceList['projection']>, 'sendToSelf' | 'sendToSelfPrivacyEpoch' | 'arkoProfile' | 'arkoPreview'> = {}
  private phase: NonNullable<ArkmeSourceList['projection']>['phase'] = 'cached'
  private error: string | undefined
  private restore: Promise<void> | undefined
  private scan: Promise<void> | undefined
  private firstPage: Promise<void> | undefined
  private rescanRequested = false
  private rawBaselineComplete = false
  private rawBaselineSettled = false
  private rawBaseline: Promise<ArkmeSourceList> | undefined
  private controller = new AbortController()
  private persistence = Promise.resolve()
  private diskPending = new Map<number, ArkmeSourceList>()
  private diskWriting = false
  private cacheFailure: unknown
  private lastPublished = ""
  private avatars = new Map<string, ArkmeSourceItem>()
  private avatarWork: Promise<void> | undefined
  private readonly pendingChanges = new Map<string, PendingDirectoryChange>()
  private readonly pendingVisibilitySourceRefs = new Set<string>()
  private pendingBotVisibility = false
  private readonly degradedStages = new Set<ArkmeDirectoryDegradedStage>()
  private coreFailure = false
  private lastCoreSyncAtMillis = 0
  private changeWork: Promise<void> | undefined
  private recoveryScan = false
  private pageRateLimitExhausted = false
  private lastRefreshErrorRetryable = false
  private syncedUnreadFlight: Promise<unknown> | undefined
  private refreshTimer: ReturnType<typeof setTimeout> | undefined
  private refreshRetries = 0
  private refreshError: string | undefined

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly preferences: ConversationDirectoryVisibilityService,
    private readonly readBots: (signal: AbortSignal) => Promise<{ items: ArkmeBotSummary[] }>,
    private readonly warmAvatar: (ref: string, signal: AbortSignal) => Promise<unknown>,
    private readonly emit: (page: ArkmeSourceList) => void,
    private readonly restoreBots: (items: ArkmeBotSummary[], userId: number) => Promise<ArkmeBotSummary[]> = async items => items,
    private readonly readLocalTimeline?: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>,
    private readonly readRestrictedSources?: (userId: number, sourceKeys: readonly string[]) => Promise<string[]>,
    private readonly readDirectoryAccess?: (userId: number, sourceKeys: readonly string[]) => Promise<ChatSyncDirectoryAccess>,
  ) {}

  dispose(): void { this.disposed = true; this.reset() }

  reset(): void {
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined; this.changeWork = undefined; this.pendingChanges.clear()
    this.pendingVisibilitySourceRefs.clear(); this.pendingBotVisibility = false; this.degradedStages.clear()
    this.coreFailure = false; this.lastCoreSyncAtMillis = 0; this.lastRefreshErrorRetryable = false
    this.recoveryScan = false; this.pageRateLimitExhausted = false; this.refreshRetries = 0; this.refreshError = undefined
    this.controller.abort()
    this.controller = new AbortController()
    this.generation++
    this.authoritativePreviewRevision = 0
    this.userId = undefined
    this.cachedDirectoryRestored = false
    this.restrictedSources.clear(); this.pendingRecheckSources.clear(); this.sourceRemovals.clear(); this.pendingReadAcks.clear(); this.sources.clear(); this.mutations.clear(); this.nameMutations.clear(); this.visibility.clear(); this.visibilityMutations.clear(); this.avatars.clear()
    this.bots = []; this.cachedBotKeys.clear(); this.botPinnedKeys.clear(); this.deletedBotRefs.clear(); this.special = {}; this.restore = undefined; this.scan = undefined; this.firstPage = undefined; this.rawBaseline = undefined; this.avatarWork = undefined
    this.phase = 'cached'; this.error = undefined; this.lastPublished = ''; this.cachedAtMillis = 0; this.rescanRequested = false; this.rawBaselineComplete = false; this.rawBaselineSettled = false
  }

  private async activate(): Promise<void> {
    const { userId } = await this.runtime.requireSession()
    if (this.disposed) throw new DOMException('Directory disposed', 'AbortError')
    if (userId !== this.userId) {
      this.reset(); this.userId = userId
      const generation = this.generation
      this.restore = (async () => {
        const cached = await this.runtime.stateStore.readDirectoryCache?.(userId)
        if (generation !== this.generation || cached === undefined) return
        // References are validated by the current Host before they can reach a consumer.
        if (cached.items[0] !== undefined) await this.source.openSourceRef(cached.items[0].sourceRef, userId)
        if (generation !== this.generation) return
        // The timeline database commits membership changes before the asynchronous directory cache can flush.
        // Check all cached chats in one worker read, including after an interrupted or failed directory write.
        let visible = cached.items
        if (this.readDirectoryAccess || this.readRestrictedSources) {
          const keys = [...new Set([...visible.filter(isDirectChat).map(keyOf), ...(cached.projection?.removedSourceKeys ?? [])])]
          try {
            const access = keys.length
              ? this.readDirectoryAccess
                ? await this.readDirectoryAccess(userId, keys)
                : { restricted: await this.readRestrictedSources!(userId, keys), pendingRecheck: [] }
              : { restricted: [], pendingRecheck: [] }
            if (generation !== this.generation) return
            this.restrictedSources = new Set(access.restricted)
            this.pendingRecheckSources = new Set(access.pendingRecheck)
            visible = visible.filter(item => !this.restrictedSources.has(keyOf(item)))
          } catch {
            // Unverified disk previews are withheld. Fresh authorized directory reads remain available.
            visible = visible.filter(item => !isDirectChat(item))
          }
        }
        const items = await this.recoverLocalPreviews(
          visible.map(rawItem => {
            const item = stripArkmeSourceTransientPresence(rawItem)
            if (this.pendingRecheckSources.has(keyOf(item))) return stripUnverifiedClearedChatPreview(item)
            return item.privacyLocked === true
              ? stripPrivacyLockedChatPreview(item)
              : item.previewClearedUnverified === true
                ? stripUnverifiedClearedChatPreview(item)
                : item
          }),
          this.controller.signal,
        )
        if (generation !== this.generation) return
        const removedKeys = new Set(cached.projection?.removedSourceKeys ?? [])
        for (const item of items) {
          const key = keyOf(item)
          if (!removedKeys.has(key)) {
            this.sources.set(key, item)
            if (typeof item.authoritativePreviewRevision === 'number'
              && Number.isSafeInteger(item.authoritativePreviewRevision)
              && item.authoritativePreviewRevision > 0) {
              this.authoritativePreviewRevision = Math.max(
                this.authoritativePreviewRevision,
                item.authoritativePreviewRevision,
              )
            }
          }
        }
        this.cachedAtMillis = cached.projection?.cachedAtMillis ?? 0
        for (const item of cached.projection?.visibility ?? []) this.visibility.set(`${item.entryKind}:${item.entryRef}`, item)
        const cachedBots = cached.projection?.bots ?? []
        const bots = await this.restoreBots(cachedBots, userId)
        if (generation !== this.generation) return
        this.cachedDirectoryRestored = true
        this.bots = bots
        for (const bot of bots) {
          if (bot.directoryKey !== undefined) this.cachedBotKeys.set(bot.botRef, bot.directoryKey)
          const previous = cachedBots.find(item => item.directoryKey === bot.directoryKey)
          if (previous === undefined || previous.botRef === bot.botRef) continue
          const visibility = this.visibility.get(`bot:${previous.botRef}`)
          this.visibility.delete(`bot:${previous.botRef}`)
          if (visibility !== undefined) this.visibility.set(`bot:${bot.botRef}`, { ...visibility, entryRef: bot.botRef })
        }
        this.botPinnedKeys = new Set(cached.projection?.botPinnedKeys ?? [])
        this.deletedBotRefs = new Set(cached.projection?.removedBotRefs ?? [])
        // Cold start restores only personal entry metadata from disk; unverified disk latestPreview
        // and process-local sendToSelfPrivacyEpoch must never surface until the current Host verifies privacy.
        const restoredSendToSelf = cached.projection?.sendToSelf === undefined
          ? undefined
          : (() => {
            const copy: ArkmeSourceItem = { ...cached.projection.sendToSelf }
            delete copy.latestPreview
            return copy
          })()
        this.special = { ...(restoredSendToSelf === undefined ? {} : { sendToSelf: restoredSendToSelf }),
          ...(cached.projection?.arkoProfile === undefined ? {} : { arkoProfile: sanitizePersistedArkoProfile(cached.projection.arkoProfile) }),
          ...(cached.projection?.arkoPreview === undefined ? {} : { arkoPreview: cached.projection.arkoPreview }) }
        this.revision = Math.max(this.revision, cached.projection?.revision ?? 0)
        for (const key of cached.projection?.removedSourceKeys ?? []) this.sourceRemovals.set(key, this.revision)
      })().catch(() => { /* A corrupt derived cache falls back to the authoritative first page. */ })
    }
    await this.restore
  }

  async read(force = false, signal?: AbortSignal): Promise<ArkmeSourceList> {
    signal?.throwIfAborted()
    const pending = this.readSnapshot(force)
    if (signal === undefined) return await pending
    return await new Promise<ArkmeSourceList>((resolve, reject) => {
      const abort = () => { reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      void pending.then(resolve, reject).finally(() => { signal.removeEventListener('abort', abort) })
    })
  }

  /** Pure local SQLite restore (with access verification) without starting an upstream scan. */
  async readCachedOnly(signal?: AbortSignal): Promise<ArkmeSourceList | undefined> {
    signal?.throwIfAborted()
    const pending = (async () => {
      await this.activate()
      const hasCache = this.cachedDirectoryRestored || this.sourceRemovals.size > 0 || this.sources.size > 0 || this.bots.length > 0
      return hasCache ? structuredClone(this.snapshot()) : undefined
    })()
    if (signal === undefined) return await pending
    return await new Promise<ArkmeSourceList | undefined>((resolve, reject) => {
      const abort = () => { reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      void pending.then(resolve, reject).finally(() => { signal.removeEventListener('abort', abort) })
    })
  }

  private async recoverLocalPreviews(items: ArkmeSourceItem[], signal: AbortSignal): Promise<ArkmeSourceItem[]> {
    const read = this.readLocalTimeline
    if (!read) return items
    const pending = items.filter(item =>
      item.privacyLocked !== true
      && item.previewClearedUnverified !== true
      && item.latestPreviewState !== 'confirmed_empty'
      && (item.latestPreviewUnavailable || item.latestPreviewState === 'scan_exhausted')
      && !item.latestPreview && isDirectChat(item))
      .sort((a, b) => b.activeAtMillis - a.activeAtMillis).slice(0, 8)
    if (!pending.length) return items
    const timeoutMillis = 120
    const budget = AbortSignal.any([signal, AbortSignal.timeout(timeoutMillis)])
    const recovery = Promise.all(pending.map(async item => {
      const page = await read(item.sourceRef, budget).catch(() => undefined)
      return [keyOf(item), page && !budget.aborted ? recoverTimelinePreview(item, page) : item] as const
    })).then(entries => {
      const recovered = new Map(entries)
      return items.map(item => recovered.get(keyOf(item)) ?? item)
    })
    return await Promise.race([recovery, delay(timeoutMillis, items, { signal, ref: false }).catch(() => items)])
  }

  rememberTimelinePreview(userId: number, page: ArkmeTimelinePage): void {
    if (this.disposed || userId !== this.userId) return
    const current = this.sources.get(keyOf(page.source))
    if (!current) return
    const recovered = recoverTimelinePreview(current, page)
    if (recovered !== current) this.apply([recovered])
  }

  private async readSnapshot(force: boolean): Promise<ArkmeSourceList> {
    await this.activate()
    const generation = this.generation
    const hasCache = this.cachedDirectoryRestored || this.sourceRemovals.size > 0 || this.sources.size > 0 || this.bots.length > 0
    const canRecover = this.phase === 'failed' && !this.pageRateLimitExhausted
      && this.refreshTimer === undefined && this.changeWork === undefined
      && this.refreshRetries < MAX_REFRESH_RETRIES
    const hasOnlyTargetedRecovery = !this.coreFailure && !this.recoveryScan
      && (this.pendingVisibilitySourceRefs.size > 0 || this.pendingBotVisibility || this.pendingChanges.size > 0)
    if (this.scan === undefined && (force || this.phase === 'cached' || (canRecover && !hasOnlyTargetedRecovery))) this.startScan()
    else if (canRecover && hasOnlyTargetedRecovery) this.scheduleChanges(0)
    if (force) this.resumeChanges()
    if (hasCache) return structuredClone(this.snapshot())
    await this.firstPage
    if (generation !== this.generation) throw new ArkmePluginError('login-context-changed', '账号已切换', false, 409)
    return structuredClone(this.snapshot())
  }

  /** Notification callers join the same scan, but only accept a complete current connection baseline. */
  async complete(): Promise<ArkmeSourceList> {
    await this.activate()
    // A settled raw baseline (completed or rejected on verification failure) must not be reused
    // by a later connection while Bot discovery is pending.
    if ((this.rawBaselineComplete || this.rawBaselineSettled) && this.scan !== undefined) await this.scan.catch(() => undefined)
    await this.activate()
    if (this.scan === undefined) this.startScan()
    this.resumeChanges()
    return structuredClone(await this.rawBaseline!)
  }

  /** Join the directory owner; never combine its rows with a separately refreshed global count. */
  async attentionSummary(retry = false): Promise<import('../types.js').ArkmeChatAttentionSummary> {
    // Bootstrap is owned by the directory/connection baseline, not by each attention trigger.
    if (retry && this.refreshError === undefined && this.userId !== undefined && this.phase === 'failed' && this.scan === undefined) void this.read(true).catch(() => undefined)
    const generation = this.generation
    const session = await this.runtime.accountScopedSession()
    if (generation !== this.generation || this.userId !== undefined && session?.userId !== this.userId) throw new DOMException('Account changed', 'AbortError')
    const sources = [...this.sources.values()]
    const visibility = [...this.visibility.values()]
    const visible = projectArkmeConversationAttention(sources, this.bots, visibility)
    const rows = [...visible.sources, ...visible.bots]
    const version = this.revision + 1
    return {
      ...(this.phase !== 'complete' || this.refreshError !== undefined || this.hasPendingRecoveryWork() ? { stale: true } : {}),
      badgeCount: visible.badgeCount,
      mutedUnreadCount: rows.reduce((sum, row) => sum + (row.isMuted ? Math.max(0, row.unreadCount ?? 0) : 0), 0),
      sessionCountWithUnread: rows.filter(row => (row.unreadCount ?? 0) > 0).length,
      hasAttention: visible.sources.some(row => row.hasUnreadMention === true),
      summaryVersion: version, updatedAtMillis: Math.max(1, this.cachedAtMillis),
    }
  }

  async settled(): Promise<void> { while (this.scan !== undefined) await this.scan; while (this.avatarWork !== undefined) await this.avatarWork; while (this.diskWriting) await this.persistence }

  private async readScanPage(cursor: string | undefined, signal: AbortSignal): Promise<ArkmeSourceList> {
    const options = { limit: PAGE_SIZE, refresh: true, firstPaint: true, background: cursor !== undefined,
      ...(cursor === undefined ? {} : { cursor }), signal }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.source.listSources('root', options)
      } catch (error) {
        signal.throwIfAborted()
        if (!isDirectoryRateLimit(error) || attempt >= MAX_PAGE_RATE_LIMIT_RETRIES) throw error
        const wait = Math.max(error.retryAfterMillis ?? 0, 1000 * 2 ** attempt)
        if (!(wait <= MAX_PAGE_RATE_LIMIT_DELAY_MS)) throw error
        // The transport has exhausted its short retry budget. Keep the scan's
        // cursor, accepted pages and baseline waiters while we cool this page.
        await delay(wait, undefined, { signal })
      }
    }
  }

  private hasPendingRecoveryWork(): boolean {
    return this.recoveryScan
      || this.pendingChanges.size > 0
      || this.pendingVisibilitySourceRefs.size > 0
      || this.pendingBotVisibility
  }

  private isFatalVisibilityError(error: unknown, signal: AbortSignal): boolean {
    return signal.aborted
      || (error instanceof ArkmePluginError && !error.retryable && [401, 403, 409].includes(error.httpStatus))
  }

  private enqueuePendingVisibilityRefs(refs: readonly string[]): void {
    for (const ref of refs) {
      if (ref === '') continue
      if (this.pendingVisibilitySourceRefs.has(ref)) continue
      if (this.pendingVisibilitySourceRefs.size >= MAX_ROWS) {
        this.recoveryScan = true
        return
      }
      this.pendingVisibilitySourceRefs.add(ref)
    }
  }

  private takeLivePendingVisibilityBatch(): string[] {
    const liveRefs = new Set<string>()
    for (const source of this.sources.values()) liveRefs.add(source.sourceRef)
    const batch: string[] = []
    for (const ref of [...this.pendingVisibilitySourceRefs]) {
      if (!liveRefs.has(ref)) {
        this.pendingVisibilitySourceRefs.delete(ref)
        continue
      }
      batch.push(ref)
      if (batch.length >= VISIBILITY_BATCH_SIZE) break
    }
    return batch
  }

  private currentFailureScope(): ArkmeDirectorySyncFailureScope | undefined {
    const failed = this.refreshError !== undefined || this.phase === 'failed'
    if (!failed) return undefined
    if (this.coreFailure) return 'core'
    const hasCoreData = this.lastCoreSyncAtMillis > 0
      || this.rawBaselineComplete
      || this.cachedDirectoryRestored
      || this.sources.size > 0
      || this.bots.length > 0
    if (this.degradedStages.size > 0
      || this.pendingVisibilitySourceRefs.size > 0
      || this.pendingBotVisibility
      || (this.pendingChanges.size > 0 && hasCoreData)) {
      return 'secondary'
    }
    return 'core'
  }

  private startScan(): void {
    const generation = this.generation
    const userId = this.userId!
    const signal = this.controller.signal
    this.phase = 'loading'; this.error = undefined; this.rawBaselineComplete = false; this.rawBaselineSettled = false
    this.recoveryScan = false
    this.pageRateLimitExhausted = false
    this.coreFailure = false
    this.pendingVisibilitySourceRefs.clear()
    this.pendingBotVisibility = false
    this.degradedStages.clear()
    let ready!: () => void
    let failed!: (error: unknown) => void
    this.firstPage = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject })
    let baselineReady!: (page: ArkmeSourceList) => void
    let baselineFailed!: (error: unknown) => void
    this.rawBaseline = new Promise<ArkmeSourceList>((resolve, reject) => { baselineReady = resolve; baselineFailed = reject })
    void this.rawBaseline.catch(() => undefined)
    const rawSources = new Map<string, { item: ArkmeSourceItem; revision: number }>()
    void this.firstPage.catch(() => undefined)
    let stage = 'source-page'
    const pending = (async () => {
      let cursor: string | undefined
      const visited = new Set<string>()
      let first = true
      let visibilityFailed = false
      let visibilityRetryable = false
      let absentVerificationFailed = false
      let eagerAvatarsQueued = 0

      type BufferedScanPage = {
        pageItems: ArkmeSourceItem[]
        atRevision: number
        itemRevisions: Map<string, number> | undefined
      }
      type VisibilityBatchResult = {
        pages: BufferedScanPage[]
        visibility: ArkmeConversationDirectoryVisibilityItem[]
      }

      const querySourceVisibilityBatch = async (
        pages: BufferedScanPage[],
        candidates: ArkmeSourceItem[],
      ): Promise<VisibilityBatchResult> => {
        const uniqueRefs = [...new Set(candidates.map(item => item.sourceRef))]
        if (uniqueRefs.length === 0) return { pages, visibility: [] }
        const visibility = await this.preferences.query(uniqueRefs, [], signal).catch(error => {
          if (this.isFatalVisibilityError(error, signal)) throw error
          if (!visibilityFailed) console.warn('dsh-arkme: directory_scan_degraded', { stage: 'source-visibility', ...directoryFailureDetails(error) })
          visibilityFailed = true
          if (error instanceof ArkmePluginError && error.retryable) visibilityRetryable = true
          this.degradedStages.add('source-visibility')
          this.enqueuePendingVisibilityRefs(uniqueRefs)
          this.refreshError = '会话列表状态同步失败，等待重试'
          return {
            items: uniqueRefs.map(entryRef => ({
              entryKind: 'source' as const,
              entryRef,
              hidden: this.visibility.get(`source:${entryRef}`)?.hidden ?? false,
            })),
          }
        })
        return { pages, visibility: visibility.items }
      }

      const applyVisibilityBatch = (result: VisibilityBatchResult, onApplied?: () => void): void => {
        signal.throwIfAborted()
        if (generation !== this.generation) return
        this.phase = 'syncing'
        const allItems: ArkmeSourceItem[] = []
        let mergedRevisions: Map<string, number> | undefined
        let earliestAtRevision = result.pages[0]?.atRevision ?? this.revision
        for (const buffered of result.pages) {
          if (buffered.atRevision < earliestAtRevision) earliestAtRevision = buffered.atRevision
          if (buffered.itemRevisions !== undefined || result.pages.length > 1) {
            mergedRevisions ??= new Map<string, number>()
            for (const item of buffered.pageItems) {
              const key = keyOf(item)
              mergedRevisions.set(key, buffered.itemRevisions?.get(key) ?? buffered.atRevision)
            }
          }
          allItems.push(...buffered.pageItems)
        }
        this.apply(allItems, result.visibility, earliestAtRevision, false, mergedRevisions)
        onApplied?.()
        for (const item of allItems) {
          if (eagerAvatarsQueued >= EAGER_AVATAR_HYDRATION_LIMIT) break
          if (this.sources.has(keyOf(item))) {
            this.avatars.set(keyOf(item), item)
            eagerAvatarsQueued += 1
          }
        }
        this.startAvatars(generation)
      }

      let bufferedPages: BufferedScanPage[] = []
      let bufferedCandidates: ArkmeSourceItem[] = []
      let inFlightVisibility: Promise<VisibilityBatchResult> | undefined

      const flushInFlightVisibility = async (): Promise<void> => {
        if (inFlightVisibility === undefined) return
        const currentFlight = inFlightVisibility
        inFlightVisibility = undefined
        const settled = await currentFlight
        applyVisibilityBatch(settled)
      }

      do {
        stage = 'source-page'
        signal.throwIfAborted()
        if (visited.size >= MAX_ROWS / PAGE_SIZE) throw new Error("Directory page budget exceeded; synchronization incomplete")
        const atRevision = this.revision
        const page = await this.readScanPage(cursor, signal)
        if (first) page.items = await this.recoverLocalPreviews(page.items, signal)
        if (generation !== this.generation || (await this.runtime.requireSession()).userId !== userId) throw new DOMException('Account changed', 'AbortError')
        this.onChatPageAvailable?.()
        if (page.hasMore && (page.nextCursor === undefined || visited.has(page.nextCursor))) throw new ArkmePluginError('directory-cursor-invalid', '会话目录分页未完成：游标无效', true, 502)
        for (const item of page.items) rawSources.set(keyOf(item), { item, revision: atRevision })
        let pageItems = page.items
        let itemRevisions: Map<string, number> | undefined
        if (!page.hasMore) {
          stage = 'absent-verification'
          const verifiedRevision = this.revision
          const verified = await this.reconcileAbsentDirectChats(userId, rawSources, signal, generation)
          if (generation !== this.generation) return
          if (verified.failed) {
            absentVerificationFailed = true
            this.degradedStages.add('absent-verification')
            this.refreshError = '会话目录状态校验失败，等待重试'
          }
          if (verified.cleared.length > 0) {
            this.publish(verified.cleared)
          }
          if (verified.retained.length > 0) {
            itemRevisions = new Map<string, number>()
            for (const retained of verified.retained) {
              const key = keyOf(retained)
              const revision = verified.retainedRevisions.get(key) ?? verifiedRevision
              rawSources.set(key, { item: retained, revision })
              itemRevisions.set(key, revision)
            }
            pageItems = [...page.items, ...verified.retained]
          }
          // A membership denial may arrive while this page, or a later page in the scan, is in flight.
          const items: ArkmeSourceItem[] = []
          for (const [key, row] of rawSources) {
            if (!this.restrictedSources.has(key) && (this.sourceRemovals.get(key) ?? 0) <= row.revision) items.push(row.item)
          }
          await this.pruneUnconfirmedChatSourceCache(userId, items, signal, generation)
          if (generation !== this.generation) return
          if (absentVerificationFailed) {
            this.rawBaselineSettled = true
            baselineFailed(new ArkmePluginError('directory-absent-verification-failed', '会话目录状态校验失败，等待重试', true, 503))
          } else {
            this.rawBaselineComplete = true
            this.rawBaselineSettled = true
            baselineReady({ directory: 'root', items, hasMore: false })
          }
          this.source.invalidateSourceListCache?.(userId, 'root')
        }
        const visibleCandidates = pageItems.map(item => {
          const key = keyOf(item)
          const effectiveRevision = itemRevisions?.get(key) ?? atRevision
          return mergeDirectorySource(this.sources.get(key), item, (this.mutations.get(key) ?? 0) > effectiveRevision)
        })
        if (first) {
          // Keep page 1 immediate so first paint never flashes dismissed conversations.
          stage = 'source-visibility'
          const batchResult = await querySourceVisibilityBatch(
            [{ pageItems, atRevision, itemRevisions }],
            visibleCandidates,
          )
          applyVisibilityBatch(batchResult, () => {
            first = false
            ready()
          })
          if (generation !== this.generation) return
        } else {
          bufferedPages.push({ pageItems, atRevision, itemRevisions })
          bufferedCandidates.push(...visibleCandidates)
          if (bufferedCandidates.length >= VISIBILITY_BATCH_SIZE || !page.hasMore) {
            stage = 'source-visibility'
            await flushInFlightVisibility()
            if (generation !== this.generation) return
            const pagesToFlush = bufferedPages
            const candidatesToFlush = bufferedCandidates
            bufferedPages = []
            bufferedCandidates = []
            if (pagesToFlush.length > 0) {
              const flight = querySourceVisibilityBatch(pagesToFlush, candidatesToFlush)
              void flight.catch(() => undefined)
              inFlightVisibility = flight
            }
            if (!page.hasMore) {
              await flushInFlightVisibility()
              if (generation !== this.generation) return
            }
          }
        }
        if (!page.hasMore) break
        cursor = page.nextCursor!; visited.add(cursor)
        // Yield between pages so first-paint delivery and interactive requests can run.
        await new Promise<void>(resolve => { setTimeout(resolve, 0) })
      } while (true)
      stage = 'source-visibility'
      await flushInFlightVisibility()
      if (generation !== this.generation) return
      // Bot discovery is independent of the ordinary first page.
      stage = 'bot-directory'
      const bots = await this.readBots(signal)
      if (generation !== this.generation) return
      stage = 'bot-visibility'
      const botVisibility = await this.rememberBotsForScan(bots.items, userId, generation, signal)
      if (generation !== this.generation) return
      this.lastCoreSyncAtMillis = Date.now()
      this.coreFailure = false
      const degraded = visibilityFailed || botVisibility.failed || absentVerificationFailed || this.pendingVisibilitySourceRefs.size > 0 || this.pendingBotVisibility
      this.phase = degraded ? 'failed' : 'complete'
      if (absentVerificationFailed) this.recoveryScan = true
      if (degraded) {
        this.lastRefreshErrorRetryable = visibilityRetryable || botVisibility.retryable || absentVerificationFailed
      } else {
        this.degradedStages.clear()
        this.source.invalidateSourceListCache?.(userId, 'root', { preservePrivacyEpoch: true })
      }
      if (!this.hasPendingRecoveryWork()) {
        this.refreshError = undefined
        this.refreshRetries = 0
        this.lastRefreshErrorRetryable = false
      }
      this.apply([])
      // Image bytes share the decoration lifecycle, never the notification baseline wait.
      const refs = new Set(this.bots.flatMap(bot => bot.avatarRef ? [bot.avatarRef] : []))
      const previousAvatarWork = this.avatarWork
      const avatarWork = (async () => {
        await previousAvatarWork
        await this.warmAvatarsBounded(refs, signal)
      })().catch(() => undefined).finally(() => {
        if (this.avatarWork !== avatarWork) return
        this.avatarWork = undefined
        if (generation === this.generation && this.avatars.size > 0) this.startAvatars(generation)
      })
      this.avatarWork = avatarWork
    })().catch(error => {
      if (generation === this.generation) {
        if (!signal.aborted) console.warn('dsh-arkme: directory_scan_failed', { stage, ...directoryFailureDetails(error) })
        // Replaying the entire directory after a sustained rate limit would
        // multiply the traffic that just hit the quota.
        this.coreFailure = true
        this.pageRateLimitExhausted = stage === 'source-page' && isDirectoryRateLimit(error)
        const nonRetryableClientError = error instanceof ArkmePluginError && !error.retryable && [400, 401, 403, 409].includes(error.httpStatus)
        this.lastRefreshErrorRetryable = error instanceof ArkmePluginError && error.retryable
        if (!this.pageRateLimitExhausted && !nonRetryableClientError) this.recoveryScan = true
        this.phase = 'failed'; this.error = error instanceof Error ? error.message : '目录同步失败'
        this.refreshError = this.error
        this.publish([])
      }
      failed(error); this.rawBaselineSettled = true; baselineFailed(error)
      throw error
    }).finally(() => {
      if (this.scan !== pending) return
      this.scan = undefined
      if (this.rescanRequested) { this.rescanRequested = false; this.startScan() }
      else if (this.hasPendingRecoveryWork() && this.changeWork === undefined) this.scheduleChanges(1_000)
    })
    this.scan = pending
    void pending.catch(() => undefined)
  }

  private apply(items: ArkmeSourceItem[], visibility: ArkmeConversationDirectoryVisibilityItem[] = [], atRevision = this.revision, authoritativeAvatars = false, revisionsByKey?: ReadonlyMap<string, number>): void {
    const changed: ArkmeSourceItem[] = []
    for (const item of items) {
      const key = keyOf(item)
      const effectiveRevision = revisionsByKey?.get(key) ?? atRevision
      if (this.restrictedSources.has(key) || (this.sourceRemovals.get(key) ?? 0) > effectiveRevision) continue
      this.sourceRemovals.delete(key)
      const previous = this.sources.get(key)
      const ack = this.pendingReadAcks.get(key) ?? this.pendingReadAcks.get(item.sourceRef)
      const incoming = ack === undefined ? item : projectReadAck(item, ack)
      const rawMerged = mergeDirectorySource(previous, incoming, (this.mutations.get(key) ?? 0) > effectiveRevision, (this.nameMutations.get(key) ?? 0) > effectiveRevision)
      const merged = this.pendingRecheckSources.has(key) ? stripUnverifiedPreviewFields(rawMerged) : rawMerged
      if (authoritativeAvatars) {
        merged.avatarRef = item.avatarRef ?? ''
        merged.avatarRefs = item.avatarRefs ?? []
        if (item.groupAvatar === undefined) delete merged.groupAvatar
        else merged.groupAvatar = item.groupAvatar
      }
      this.pendingReadAcks.delete(key); this.pendingReadAcks.delete(item.sourceRef)
      if (JSON.stringify(previous) === JSON.stringify(merged)) continue
      if (previous === undefined && this.sources.size >= MAX_ROWS) throw new Error('Conversation directory capacity exceeded; scan incomplete')
      if (previous !== undefined && previous.sourceRef !== merged.sourceRef) {
        const inherited = this.visibility.get(`source:${previous.sourceRef}`)
        this.visibility.delete(`source:${previous.sourceRef}`)
        this.visibilityMutations.delete(`source:${previous.sourceRef}`)
        if (inherited !== undefined && !this.visibility.has(`source:${merged.sourceRef}`)) {
          this.visibility.set(`source:${merged.sourceRef}`, { ...inherited, entryRef: merged.sourceRef })
        }
      }
      if (previous?.displayName !== merged.displayName || previous?.privateNickname !== merged.privateNickname) this.nameMutations.set(key, this.revision + 1)
      this.sources.set(key, merged); this.mutations.set(key, this.revision + 1); changed.push(merged)
    }
    const currentRefs = new Set(items.flatMap(item => { const source = this.sources.get(keyOf(item)); return source === undefined ? [] : [source.sourceRef] }))
    const acceptedVisibility = visibility.filter(entry => {
      if (items.length > 0 && entry.entryKind === 'source' && !currentRefs.has(entry.entryRef)) {
        const incoming = items.find(item => item.sourceRef === entry.entryRef)
        const current = incoming === undefined ? undefined : this.sources.get(keyOf(incoming))
        const currentKey = current === undefined ? undefined : `source:${current.sourceRef}`
        // Activity rotates signed refs while a page's preference read is in flight.
        // An older agreeing result cannot invalidate the newer confirmed visibility.
        if (currentKey === undefined || (this.visibilityMutations.get(currentKey) ?? 0) <= atRevision
          || this.visibility.get(currentKey)?.hidden !== entry.hidden) this.recoveryScan = true
        return false
      }
      const key = `${entry.entryKind}:${entry.entryRef}`
      if ((this.visibilityMutations.get(key) ?? 0) <= atRevision) return true
      // Arrival order cannot establish server preference order. Keep the newer local
      // projection, but reconcile conflicting results before acknowledging completion.
      if (this.visibility.get(key)?.hidden !== entry.hidden) this.recoveryScan = true
      return false
    })
    for (const entry of acceptedVisibility) {
      const key = `${entry.entryKind}:${entry.entryRef}`
      this.visibility.set(key, entry); this.visibilityMutations.set(key, this.revision + 1)
    }
    this.publish(changed, acceptedVisibility)
    if (this.hasPendingRecoveryWork() && this.scan === undefined && this.changeWork === undefined) this.scheduleChanges(1_000)
  }

  interactionSourceKeys(userId: number, peerUserIds: readonly number[]): string[] | undefined {
    if (this.userId !== userId) return undefined
    const remaining = new Set(peerUserIds)
    const keys: string[] = []
    for (const [key, source] of this.sources) {
      if (source.kind !== 'private_chat' || source.peerUserId === undefined || !remaining.delete(source.peerUserId)) continue
      if (!this.visibility.get(`source:${source.sourceRef}`)?.hidden) keys.push(key)
      if (remaining.size === 0) break
    }
    return remaining.size === 0 || this.phase === 'complete' && !this.hasPendingRecoveryWork() ? keys : undefined
  }

  async privatePeerUserId(userId: number, chatSessionUid: string): Promise<number | undefined> {
    if (this.userId !== userId || !chatSessionUid) return undefined
    const key = await this.source.chatDirectorySourceKey(userId, chatSessionUid)
    if (this.userId !== userId) return undefined
    const item = this.sources.get(key)
    if (item?.kind !== 'private_chat' || item.peerUserId === undefined || item.peerUserId <= 0 || item.peerUserId === userId) return undefined
    return item.peerUserId
  }

  async groupAvatars(userId: number, chatSessionUids: readonly string[]): Promise<ReadonlyMap<string, NonNullable<ArkmeSourceItem['groupAvatar']>>> {
    const avatars = new Map<string, NonNullable<ArkmeSourceItem['groupAvatar']>>()
    if (this.userId !== userId || chatSessionUids.length === 0) return avatars
    const keys = await Promise.all(chatSessionUids.map(async uid => [uid, await this.source.chatDirectorySourceKey(userId, uid)] as const))
    if (this.userId !== userId) return avatars
    for (const [uid, key] of keys) {
      const item = this.sources.get(key)
      if (item?.kind === 'group_chat' && item.groupAvatar !== undefined) avatars.set(uid, item.groupAvatar)
    }
    return avatars
  }

  private snapshot(items = [...this.sources.values()], visibility = [...this.visibility.values()]): ArkmeSourceList {
    const failureScope = this.currentFailureScope()
    const degradedStages = this.degradedStages.size > 0 ? [...this.degradedStages] : undefined
    return { directory: 'root', items, hasMore: this.phase !== 'complete', projection: {
      ...this.special,
      removedSourceKeys: [...this.sourceRemovals.keys()],
      removedBotRefs: [...this.deletedBotRefs],
      botPinnedKeys: [...this.botPinnedKeys],
      revision: this.revision,
      phase: this.refreshError !== undefined ? 'failed' : this.hasPendingRecoveryWork() ? 'syncing' : this.phase,
      cachedAtMillis: this.cachedAtMillis,
      visibility,
      bots: this.bots,
      ...((this.refreshError ?? this.error) === undefined ? {} : { error: this.refreshError ?? this.error! }),
      ...(failureScope === undefined ? {} : { failureScope }),
      ...(degradedStages === undefined ? {} : { degradedStages }),
      ...(this.lastCoreSyncAtMillis > 0 ? { lastCoreSyncAtMillis: this.lastCoreSyncAtMillis } : {}),
    } }
  }

  private publish(items: ArkmeSourceItem[], visibility: ArkmeConversationDirectoryVisibilityItem[] = []): boolean {
    const fingerprint = JSON.stringify({
      items,
      visibility,
      phase: this.phase,
      pending: this.hasPendingRecoveryWork(),
      error: this.refreshError ?? this.error,
      failureScope: this.currentFailureScope(),
      degradedStages: [...this.degradedStages],
      bots: this.bots,
      special: this.special,
      pins: [...this.botPinnedKeys],
      removedBots: [...this.deletedBotRefs],
      removedSources: [...this.sourceRemovals.keys()],
    })
    if (fingerprint === this.lastPublished) return this.cacheFailure === undefined
    this.lastPublished = fingerprint
    this.revision++
    this.cachedAtMillis = Date.now()
    const page = this.snapshot(items, visibility)
    const userId = this.userId!
    this.emit(structuredClone(page))
    // The first visible page never waits for disk I/O. Serialize incremental writes in the owner.
    if (!this.diskPending.has(userId) && this.diskPending.size >= 8) {
      this.cacheFailure = new Error('Directory cache pending account capacity exceeded')
      console.warn('dsh-arkme: directory_cache_queue_full')
      return false
    }
    const queued = this.diskPending.get(userId)
    const rows = new Map((queued?.items ?? []).map(item => [keyOf(item), stripArkmeSourceTransientPresence(item)]))
    for (const item of page.items) rows.set(keyOf(item), stripArkmeSourceTransientPresence(item))
    for (const key of this.sourceRemovals.keys()) rows.delete(key)
    const hidden = new Map((queued?.projection?.visibility ?? []).map(item => [`${item.entryKind}:${item.entryRef}`, item]))
    for (const item of page.projection!.visibility) hidden.set(`${item.entryKind}:${item.entryRef}`, item)
    this.diskPending.set(userId, { ...page, items: [...rows.values()], projection: { ...page.projection!, visibility: [...hidden.values()] } })
    this.flushDisk()
    return true
  }

  private flushDisk(): void {
    if (this.diskWriting || this.diskPending.size === 0) return
    this.diskWriting = true
    this.persistence = (async () => {
      while (this.diskPending.size > 0) {
        await new Promise<void>(resolve => { setTimeout(resolve, 0) })
        const [userId, page] = this.diskPending.entries().next().value!
        this.diskPending.delete(userId)
        try { await this.runtime.stateStore.writeDirectoryCache?.(userId, page); this.cacheFailure = undefined }
        catch (error) { this.cacheFailure = error; console.warn('dsh-arkme: directory_cache_write_failed', error instanceof Error ? error.message : 'cache failed') }
      }
    })().finally(() => { this.diskWriting = false; this.flushDisk() })
  }

  private startAvatars(generation: number): void {
    if (this.avatarWork !== undefined) return
    const signal = this.controller.signal
    const pending = (async () => {
      while (this.avatars.size > 0 && generation === this.generation) {
        const items = [...this.avatars.values()].slice(0, PAGE_SIZE)
        for (const item of items) this.avatars.delete(keyOf(item))
        const hydrated = await this.source.hydrateDirectoryPage(items.map(item => this.sources.get(keyOf(item)) ?? item), signal)
        if (generation !== this.generation) return
        // Decorations cannot roll back message or preference changes made during hydration.
        this.apply(hydrated.filter(item => this.sources.has(keyOf(item))).map(item => {
          const updated = { ...this.sources.get(keyOf(item))!, avatarRef: item.avatarRef ?? '', avatarRefs: item.avatarRefs ?? [] }
          if (item.groupAvatar === undefined) delete updated.groupAvatar
          else updated.groupAvatar = item.groupAvatar
          return updated
        }), [], this.revision, true)
        const refs = new Set(hydrated.flatMap(item => [item.avatarRef, ...(item.avatarRefs ?? [])]).filter((ref): ref is string => ref !== undefined && ref.trim() !== ''))
        const updatedRefs = await this.warmAvatarsBounded(refs, signal)
        if (updatedRefs.length > 0 && generation === this.generation) {
          this.revision++
          const page = this.snapshot([], [])
          this.emit({ ...page, projection: { ...page.projection!, avatarRefs: updatedRefs } })
        }
      }
    })().catch(() => { /* Decorations keep their last good snapshot and retry on the next directory sync. */ })
      .finally(() => { if (this.avatarWork === pending) this.avatarWork = undefined })
    this.avatarWork = pending
  }

  private async warmAvatarsBounded(refs: ReadonlySet<string>, signal: AbortSignal): Promise<string[]> {
    if (refs.size === 0) return []
    const list = [...refs]
    const updatedRefs: string[] = []
    let nextIndex = 0
    const workerCount = Math.min(AVATAR_WARM_CONCURRENCY, list.length)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (nextIndex < list.length) {
        signal.throwIfAborted()
        const ref = list[nextIndex++]!
        const outcome = await this.warmAvatar(ref, signal).catch(() => 'failed' as const)
        if (outcome !== 'cached' && outcome !== 'failed') updatedRefs.push(ref)
      }
    }))
    return updatedRefs
  }

  private mergeRememberedBots(items: ArkmeBotSummary[], visibleItems: ArkmeConversationDirectoryVisibilityItem[], atRevision: number): void {
    const merged = new Map(this.bots.map(bot => [bot.directoryKey ?? bot.botRef, bot]))
    for (const bot of items) {
      if (this.deletedBotRefs.has(bot.botRef)) continue
      const key = bot.directoryKey ?? bot.botRef
      const previous = merged.get(key)
      const next = { ...previous, ...bot }
      if ((previous?.latestMessageAtMillis ?? 0) > (bot.latestMessageAtMillis ?? 0)) {
        next.latestMessageAtMillis = previous!.latestMessageAtMillis!
        if (previous!.latestMessagePreview !== undefined) next.latestMessagePreview = previous!.latestMessagePreview
        else delete next.latestMessagePreview
      } else if (bot.latestMessageAtMillis !== undefined && bot.latestMessagePreview === undefined) {
        delete next.latestMessagePreview
      }
      next.conversationListActivityAtMillis = Math.max(previous?.conversationListActivityAtMillis ?? 0, bot.conversationListActivityAtMillis ?? 0)
      merged.set(key, next)
    }
    for (const bot of this.bots) if (bot.directoryKey !== undefined) this.cachedBotKeys.set(bot.botRef, bot.directoryKey)
    while (this.cachedBotKeys.size > MAX_ROWS) this.cachedBotKeys.delete(this.cachedBotKeys.keys().next().value!)
    this.bots = [...merged.values()]
    const currentRefs = new Set(this.bots.map(bot => bot.botRef))
    for (const [key, entry] of this.visibility) {
      if (entry.entryKind === 'bot' && !currentRefs.has(entry.entryRef)) { this.visibility.delete(key); this.visibilityMutations.delete(key) }
    }
    this.apply([], visibleItems.filter(item => !this.deletedBotRefs.has(item.entryRef)), atRevision)
  }

  private async rememberBotsForScan(
    items: ArkmeBotSummary[],
    expectedUserId: number,
    generation: number,
    signal: AbortSignal,
  ): Promise<{ failed: boolean; retryable: boolean }> {
    if (this.userId !== expectedUserId || generation !== this.generation) return { failed: false, retryable: false }
    const atRevision = this.revision
    const botRefs = items.filter(bot => !this.deletedBotRefs.has(bot.botRef)).map(bot => bot.botRef)
    let failed = false
    let retryable = false
    const visible = botRefs.length === 0
      ? { items: [] }
      : await this.preferences.query([], botRefs, signal).catch(error => {
        if (this.isFatalVisibilityError(error, signal)) throw error
        console.warn('dsh-arkme: directory_scan_degraded', { stage: 'bot-visibility', ...directoryFailureDetails(error) })
        failed = true
        retryable = error instanceof ArkmePluginError && error.retryable
        this.degradedStages.add('bot-visibility')
        this.pendingBotVisibility = true
        this.refreshError = '会话列表状态同步失败，等待重试'
        return {
          items: botRefs.map(entryRef => ({
            entryKind: 'bot' as const,
            entryRef,
            hidden: this.visibility.get(`bot:${entryRef}`)?.hidden ?? false,
          })),
        }
      })
    if (generation !== this.generation) return { failed, retryable }
    this.mergeRememberedBots(items, visible.items, atRevision)
    return { failed, retryable }
  }

  async rememberBots(items: ArkmeBotSummary[], expectedUserId: number): Promise<void> {
    if (this.userId !== undefined && this.userId !== expectedUserId) return
    await this.activate()
    if (this.userId !== expectedUserId) return
    const generation = this.generation
    const atRevision = this.revision
    const visible = await this.preferences.query([], items.map(bot => bot.botRef), this.controller.signal)
    if (generation !== this.generation) return
    this.mergeRememberedBots(items, visible.items, atRevision)
  }

  async forgetSource(sourceRef: string, expectedUserId: number): Promise<void> {
    await this.activate()
    if (this.userId !== expectedUserId) return
    const generation = this.generation
    const source = [...this.sources.values()].find(item => item.sourceRef === sourceRef)
    const key = source === undefined
      ? await this.source.chatDirectorySourceKey(expectedUserId, (await this.source.openSourceRef(sourceRef, expectedUserId)).ownerRef)
      : keyOf(source)
    if (generation !== this.generation) return
    this.removeSource(key, sourceRef)
    this.publish([])
  }

  private async pruneUnconfirmedChatSourceCache(
    userId: number,
    confirmedItems: readonly ArkmeSourceItem[],
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    if (typeof this.source.pruneChatSourceCache !== 'function') return
    const confirmedUids = new Set<string>()
    for (const item of confirmedItems) {
      if (!isDirectChat(item) || item.privacyLocked === true) continue
      signal.throwIfAborted()
      try {
        const opened = await this.source.openSourceRef(item.sourceRef, userId)
        if (generation !== this.generation) return
        const uid = typeof opened?.ownerRef === 'string' ? opened.ownerRef.trim() : ''
        if (uid !== '') confirmedUids.add(uid)
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
    if (generation !== this.generation) return
    this.source.pruneChatSourceCache(userId, confirmedUids)
  }

  private async reconcileAbsentDirectChats(
    userId: number,
    seenSources: ReadonlyMap<string, unknown>,
    signal: AbortSignal,
    generation: number,
  ): Promise<{ retained: ArkmeSourceItem[]; retainedRevisions: Map<string, number>; cleared: ArkmeSourceItem[]; evicted: number; failed: boolean }> {
    const absentEntries: Array<{ key: string; source: ArkmeSourceItem }> = []
    for (const [key, source] of this.sources) {
      if (!isDirectChat(source)) continue
      if (seenSources.has(key) || this.restrictedSources.has(key)) continue
      absentEntries.push({ key, source })
    }
    if (absentEntries.length === 0) return { retained: [], retainedRevisions: new Map(), cleared: [], evicted: 0, failed: false }

    const entryByUid = new Map<string, { key: string; source: ArkmeSourceItem }>()
    let failed = false
    for (const entry of absentEntries) {
      signal.throwIfAborted()
      try {
        const opened = await this.source.openSourceRef(entry.source.sourceRef, userId)
        if (generation !== this.generation) return { retained: [], retainedRevisions: new Map(), cleared: [], evicted: 0, failed: false }
        const uid = typeof opened?.ownerRef === 'string' ? opened.ownerRef.trim() : ''
        if (uid === '') {
          failed = true
          continue
        }
        entryByUid.set(uid, entry)
      } catch (error) {
        if (signal.aborted) throw error
        failed = true
      }
    }

    const uids = [...entryByUid.keys()]
    const retained: ArkmeSourceItem[] = []
    const retainedRevisions = new Map<string, number>()
    const cleared: ArkmeSourceItem[] = []
    const activeCandidates: Array<{
      uid: string
      entry: { key: string; source: ArkmeSourceItem }
      displayBundle: Record<string, unknown>
    }> = []
    let evicted = 0
    for (let offset = 0; offset < uids.length; offset += CHANGE_BATCH_SIZE) {
      signal.throwIfAborted()
      const batch = uids.slice(offset, offset + CHANGE_BATCH_SIZE)
      try {
        const session = await this.runtime.requireSession()
        if (generation !== this.generation || session.userId !== userId) throw new DOMException('Account changed', 'AbortError')
        const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/display-snapshots',
          { chat_session_uids: batch },
          session,
          signal,
          { lane: 'interactive-read', bypassCache: true, bypassInFlight: true },
        )
        signal.throwIfAborted()
        if (generation !== this.generation) return { retained: [], retainedRevisions: new Map(), cleared: [], evicted: 0, failed: false }
        if (!Array.isArray(data.items) || data.items.length > batch.length) {
          throw new ArkmePluginError('chat-display-snapshot-invalid', '会话展示信息不完整，请重试', true, 502)
        }
        const batchSet = new Set(batch)
        const bundleByUid = new Map<string, Record<string, unknown>>()
        for (const raw of data.items) {
          const bundle = objectValue(raw)
          const rawUid = objectValue(bundle.session).chat_session_uid
          const uid = typeof rawUid === 'string' ? rawUid.trim() : ''
          const policyUserId = objectValue(bundle.current_policy).user_id
          if (!batchSet.has(uid) || bundleByUid.has(uid) || (policyUserId !== undefined && policyUserId !== userId)) {
            throw new ArkmePluginError('chat-display-snapshot-invalid', '会话展示信息不完整，请重试', true, 502)
          }
          bundleByUid.set(uid, bundle)
        }
        for (const uid of batch) {
          const entry = entryByUid.get(uid)!
          const currentRow = this.sources.get(entry.key)
          if (currentRow === undefined || this.restrictedSources.has(entry.key)) continue
          const bundle = bundleByUid.get(uid)
          if (bundle === undefined) {
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, currentRow.sourceRef)
            evicted++
            continue
          }
          const chatSession = objectValue(bundle.session)
          const currentMember = objectValue(bundle.current_member)
          const participantSummary = objectValue(bundle.participant_summary)
          const currentPolicy = objectValue(bundle.current_policy)
          const memberStatuses = [
            currentMember.status,
            currentMember.member_status,
            participantSummary.current_member_status,
            bundle.member_status,
          ].filter(status => status !== undefined)
          const memberInactive = memberStatuses.some(status => status !== 1)
          const sessionInactive = chatSession.status !== undefined && chatSession.status !== 1
          const policyInactive = currentPolicy.status !== undefined && currentPolicy.status !== 1
          const privacyLocked = resolveChatBundlePrivacyLocked(bundle)

          if (memberInactive || sessionInactive || policyInactive) {
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, currentRow.sourceRef)
            evicted++
            continue
          }
          if (privacyLocked === true) {
            const snapshotPolicyUpdatedAt = typeof currentPolicy.update_at === 'number' && Number.isSafeInteger(currentPolicy.update_at)
              ? currentPolicy.update_at
              : undefined
            if (snapshotPolicyUpdatedAt !== undefined
              && currentRow.privacyLocked === false
              && (currentRow.chatPolicyUpdatedAtMillis ?? 0) > snapshotPolicyUpdatedAt) {
              this.recoveryScan = true
              failed = true
              continue
            }
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, currentRow.sourceRef)
            evicted++
            continue
          }
          if (privacyLocked !== false) {
            failed = true
            continue
          }
          activeCandidates.push({ uid, entry, displayBundle: bundle })
        }
      } catch (error) {
        if (signal.aborted || (error instanceof ArkmePluginError && !error.retryable && [401, 403, 409].includes(error.httpStatus))) throw error
        console.warn('dsh-arkme: directory_scan_degraded', { stage: 'absent-verification', ...directoryFailureDetails(error) })
        failed = true
        break
      }
    }

    // /api/v1/chats/display-snapshots verifies existence/policy without latest-message preview hydration.
    // Re-hydrate surviving pagination-drifted chats through /api/v1/chats/detail so revoked, deleted,
    // or protected previews never resurrect stale cached plaintext.
    if (activeCandidates.length > 0) {
      let nextIndex = 0
      let fatalError: unknown
      const clearUnverifiedRowPreview = (
        uid: string,
        entry: { key: string; source: ArkmeSourceItem },
        displayBundle: Record<string, unknown>,
      ): void => {
        this.source.deleteChatSource?.(userId, uid)
        const latestRow = this.sources.get(entry.key)
        if (latestRow === undefined || this.restrictedSources.has(entry.key)) return
        const displaySeq = extractBundleSequence(displayBundle) ?? 0
        const hasNewerLiveMessage = (latestRow.latestSequence ?? 0) > Math.max(entry.source.latestSequence ?? 0, displaySeq)
        if (hasNewerLiveMessage) return
        const previewCleared = projectAuthoritativeDisplaySnapshot(stripUnverifiedPreviewFields(latestRow), displayBundle)
        if (JSON.stringify(latestRow) !== JSON.stringify(previewCleared)) {
          this.sources.set(entry.key, previewCleared)
          this.mutations.set(entry.key, this.revision + 1)
          cleared.push(previewCleared)
        }
      }
      const hydrateCandidate = async (candidate: (typeof activeCandidates)[number]): Promise<void> => {
        const { uid, entry, displayBundle } = candidate
        signal.throwIfAborted()
        if (generation !== this.generation || fatalError !== undefined) return
        const currentRow = this.sources.get(entry.key)
        if (currentRow === undefined || this.restrictedSources.has(entry.key)) return
        const startMutationRevision = this.mutations.get(entry.key) ?? 0
        const startNameMutationRevision = this.nameMutations.get(entry.key) ?? 0
        const startRevision = this.revision
        try {
          const session = await this.runtime.requireSession()
          if (generation !== this.generation || session.userId !== userId) throw new DOMException('Account changed', 'AbortError')
          const detail = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
            '/api/v1/chats/detail',
            { chat_session_uid: uid },
            session,
            signal,
            { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
          )
          signal.throwIfAborted()
          if (generation !== this.generation) return
          const latestRow = this.sources.get(entry.key)
          if (latestRow === undefined || this.restrictedSources.has(entry.key)) return
          const detailSession = objectValue(detail.session)
          const detailUid = typeof detailSession.chat_session_uid === 'string' ? detailSession.chat_session_uid.trim() : ''
          const detailPolicy = objectValue(detail.current_policy)
          const detailPolicyUserId = detailPolicy.user_id
          if (detailUid !== uid || (detailPolicyUserId !== undefined && detailPolicyUserId !== userId)) {
            throw new ArkmePluginError('chat-detail-invalid', '会话详情信息不完整，请重试', true, 502)
          }
          const detailMember = objectValue(detail.current_member)
          const detailParticipant = objectValue(detail.participant_summary)
          const detailMemberStatuses = [
            detailMember.status,
            detailMember.member_status,
            detailParticipant.current_member_status,
            detail.member_status,
          ].filter(status => status !== undefined)
          const memberInactive = detailMemberStatuses.some(status => status !== 1)
          const sessionInactive = detailSession.status !== undefined && detailSession.status !== 1
          const policyInactive = detailPolicy.status !== undefined && detailPolicy.status !== 1
          if (memberInactive || sessionInactive || policyInactive) {
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, latestRow.sourceRef)
            evicted++
            return
          }
          const detailPrivacyLocked = resolveChatBundlePrivacyLocked(detail)
          if (detailPrivacyLocked === true) {
            const detailPolicyUpdatedAt = typeof detailPolicy.update_at === 'number' && Number.isSafeInteger(detailPolicy.update_at)
              ? detailPolicy.update_at
              : undefined
            if (detailPolicyUpdatedAt !== undefined
              && latestRow.privacyLocked === false
              && (latestRow.chatPolicyUpdatedAtMillis ?? 0) > detailPolicyUpdatedAt) {
              this.recoveryScan = true
              failed = true
              clearUnverifiedRowPreview(uid, entry, displayBundle)
              return
            }
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, latestRow.sourceRef)
            evicted++
            return
          }
          const displaySeq = extractBundleSequence(displayBundle) ?? 0
          const detailSeq = extractBundleSequence(detail)
          if (detailSeq !== undefined && detailSeq < displaySeq) {
            throw new ArkmePluginError('chat-detail-stale', '会话详情尚未同步，请重试', true, 502)
          }
          const strippedBase = projectAuthoritativeDisplaySnapshot(stripUnverifiedPreviewFields(latestRow), displayBundle)
          const normalizedDetail = detailSeq === undefined && displaySeq > 0
            ? { ...detail, session: { ...detailSession, last_seq: displaySeq } }
            : detail
          const sessionKind = Number(detailSession.session_kind ?? objectValue(displayBundle.session).session_kind)
          const detailProjected = typeof this.source.chatSourceFromBundle === 'function' && [1, 2, 3].includes(sessionKind)
            ? await this.source.chatSourceFromBundle(
              normalizedDetail,
              session,
              strippedBase,
              [],
              { previewSnapshot: true, presenceAuthoritative: true },
            )
            : projectAuthoritativeDetailSnapshot(strippedBase, normalizedDetail, userId)
          if (generation !== this.generation) return
          const liveRow = this.sources.get(entry.key)
          if (liveRow === undefined || this.restrictedSources.has(entry.key)) return
          if (detailProjected.privacyLocked === true) {
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, liveRow.sourceRef)
            evicted++
            return
          }
          const liveMutatedWhileInFlight = (this.mutations.get(entry.key) ?? 0) > startMutationRevision
          const liveNameMutatedWhileInFlight = (this.nameMutations.get(entry.key) ?? 0) > startNameMutationRevision
          const nextDetailProjected = !liveMutatedWhileInFlight
            ? {
                ...detailProjected,
                authoritativePreviewRevision: this.nextAuthoritativePreviewRevision(liveRow.authoritativePreviewRevision),
              }
            : detailProjected
          const adjudicatedRow = mergeDirectorySource(
            liveRow,
            nextDetailProjected,
            liveMutatedWhileInFlight,
            liveNameMutatedWhileInFlight,
          )
          if (adjudicatedRow.privacyLocked === true) {
            this.source.deleteChatSource?.(userId, uid)
            this.removeSource(entry.key, liveRow.sourceRef)
            evicted++
            return
          }
          this.source.setChatSource?.(userId, uid, adjudicatedRow)
          if (liveRow.privacyLocked === true && adjudicatedRow.privacyLocked === false) this.recoveryScan = true
          retained.push(adjudicatedRow)
          retainedRevisions.set(entry.key, Math.max(startRevision, startMutationRevision))
        } catch (error) {
          if (signal.aborted) {
            fatalError = error
            return
          }
          if (isAuthoritativeChatDetailDenial(error)) {
            const latestRow = this.sources.get(entry.key)
            this.source.deleteChatSource?.(userId, uid)
            if (latestRow !== undefined && !this.restrictedSources.has(entry.key)) {
              this.removeSource(entry.key, latestRow.sourceRef)
              evicted++
            }
            return
          }
          if (error instanceof ArkmePluginError && !error.retryable && [401, 403, 409].includes(error.httpStatus)) {
            fatalError = error
            return
          }
          if (error instanceof DOMException && error.name === 'AbortError') {
            fatalError = error
            return
          }
          console.warn('dsh-arkme: directory_scan_degraded', { stage: 'absent-detail-preview', ...directoryFailureDetails(error) })
          failed = true
          clearUnverifiedRowPreview(uid, entry, displayBundle)
        }
      }
      const worker = async (): Promise<void> => {
        while (fatalError === undefined && !signal.aborted && generation === this.generation) {
          const index = nextIndex
          nextIndex += 1
          if (index >= activeCandidates.length) return
          await hydrateCandidate(activeCandidates[index]!)
        }
      }
      await Promise.all(Array.from(
        { length: Math.min(ABSENT_DETAIL_CONCURRENCY, activeCandidates.length) },
        () => worker(),
      ))
      if (fatalError !== undefined) throw fatalError
    }
    return { retained, retainedRevisions, cleared, evicted, failed }
  }

  private nextAuthoritativePreviewRevision(current?: number): number {
    this.authoritativePreviewRevision = Math.max(
      this.authoritativePreviewRevision,
      typeof current === 'number' && Number.isSafeInteger(current) && current > 0 ? current : 0,
    ) + 1
    return this.authoritativePreviewRevision
  }

  private removeSource(key: string, sourceRef?: string): void {
    this.sources.delete(key); this.mutations.delete(key); this.nameMutations.delete(key); this.avatars.delete(key)
    this.pendingReadAcks.delete(key)
    if (sourceRef) {
      this.pendingReadAcks.delete(sourceRef)
      this.visibility.delete(`source:${sourceRef}`); this.visibilityMutations.delete(`source:${sourceRef}`)
    }
    this.sourceRemovals.set(key, this.revision + 1)
    if (this.sourceRemovals.size > MAX_ROWS) this.sourceRemovals.delete(this.sourceRemovals.keys().next().value!)
  }

  async forgetBot(botRef: string, expectedUserId?: number): Promise<void> {
    await this.activate()
    if (expectedUserId !== undefined && this.userId !== expectedUserId) return
    this.deletedBotRefs.add(botRef)
    const deleted = this.bots.find(bot => bot.botRef === botRef || bot.directoryKey !== undefined && bot.directoryKey === this.cachedBotKeys.get(botRef))
    if (deleted !== undefined) this.deletedBotRefs.add(deleted.botRef)
    while (this.deletedBotRefs.size > MAX_ROWS) this.deletedBotRefs.delete(this.deletedBotRefs.values().next().value!)
    if (deleted !== undefined) this.botPinnedKeys.delete(deleted.directoryKey ?? deleted.botRef)
    this.visibility.delete(`bot:${botRef}`); this.visibilityMutations.delete(`bot:${botRef}`)
    this.bots = this.bots.filter(bot => bot !== deleted)
    this.publish([])
  }

  async pinBot(botRef: string, pinned: boolean): Promise<void> {
    await this.activate()
    const generation = this.generation
    let bot = this.bots.find(item => item.botRef === botRef || item.directoryKey !== undefined && item.directoryKey === this.cachedBotKeys.get(botRef))
    if (bot === undefined) {
      const fresh = await this.readBots(this.controller.signal)
      if (generation !== this.generation) throw new ArkmePluginError('login-context-changed', '账号已切换', false, 409)
      bot = fresh.items.find(item => item.botRef === botRef && !this.deletedBotRefs.has(item.botRef))
      if (bot !== undefined) this.bots.push(bot)
    }
    if (bot === undefined) throw new ArkmePluginError('bot-directory-entry-unavailable', '请先加载当前账号的 Bot 目录', false, 404)
    const key = bot.directoryKey ?? bot.botRef
    const previous = this.botPinnedKeys.has(key)
    if (pinned) this.botPinnedKeys.add(key)
    else this.botPinnedKeys.delete(key)
    const admitted = this.publish([])
    while (this.diskWriting) await this.persistence
    if (generation !== this.generation) throw new ArkmePluginError('login-context-changed', '账号已切换', false, 409)
    if (!admitted || this.cacheFailure !== undefined) {
      if (previous) this.botPinnedKeys.add(key); else this.botPinnedKeys.delete(key)
      this.publish([])
      throw new ArkmePluginError('directory-cache-write-failed', '本地置顶状态保存失败，请重试', true, 500)
    }
  }

  currentSendToSelf(expectedUserId?: number): ArkmeSourceItem | undefined {
    if (expectedUserId !== undefined && this.userId !== expectedUserId) return undefined
    return this.special.sendToSelf
  }

  async clearSendToSelfPreview(
    expectedUserId?: number,
    shouldClear?: () => boolean,
  ): Promise<boolean> {
    await this.activate()
    if (expectedUserId !== undefined && this.userId !== expectedUserId) return false
    if (shouldClear !== undefined && !shouldClear()) return false
    const current = this.special.sendToSelf
    if (current === undefined || current.latestPreview === undefined || current.latestPreview === '') return false
    const nextSendToSelf: ArkmeSourceItem = { ...current }
    delete nextSendToSelf.latestPreview
    const nextSpecial = { ...this.special, sendToSelf: nextSendToSelf }
    delete nextSpecial.sendToSelfPrivacyEpoch
    this.special = nextSpecial
    this.publish([])
    return true
  }

  async rememberSpecial(
    patch: typeof this.special,
    expectedUserId?: number,
    shouldApply?: () => boolean,
  ): Promise<boolean> {
    await this.activate()
    if (expectedUserId !== undefined && this.userId !== expectedUserId) return false
    if (shouldApply !== undefined && !shouldApply()) return false
    const nextPatch = { ...patch }
    if (nextPatch.arkoProfile !== undefined) {
      const mergedProfile = mergeArkoProfile(this.special.arkoProfile, nextPatch.arkoProfile)
      if (mergedProfile === undefined) delete nextPatch.arkoProfile
      else nextPatch.arkoProfile = mergedProfile
    }
    if (nextPatch.arkoPreview !== undefined && this.special.arkoPreview !== undefined
      && nextPatch.arkoPreview.createdAtMillis < this.special.arkoPreview.createdAtMillis) {
      delete nextPatch.arkoPreview
    }
    const next = { ...this.special, ...nextPatch }
    if (JSON.stringify(next) === JSON.stringify(this.special)) {
      return Object.keys(nextPatch).length > 0
    }
    this.special = next
    this.publish([])
    return true
  }

  async confirmVisibility(entryKind: 'source' | 'bot', entryRef: string, hidden: boolean, expectedUserId?: number): Promise<void> {
    await this.activate()
    if (expectedUserId !== undefined && this.userId !== expectedUserId) return
    if (entryKind === 'bot') {
      const current = this.bots.find(bot => bot.botRef === entryRef || bot.directoryKey !== undefined && bot.directoryKey === this.cachedBotKeys.get(entryRef))
      if (current !== undefined) {
        const generation = this.generation
        const atRevision = this.revision
        const visible = await this.preferences.query([], [current.botRef], this.controller.signal)
        if (generation === this.generation) this.apply([], visible.items, atRevision)
        return
      }
    }
    this.apply([], [{ entryKind, entryRef, hidden }])
  }

  async confirmPin(sourceRef: string, pinned: boolean, policyUpdatedAtMillis: number, expectedUserId?: number): Promise<void> {
    await this.activate()
    if (expectedUserId !== undefined && this.userId !== expectedUserId) return
    const source = [...this.sources.values()].find(item => item.sourceRef === sourceRef)
    if (source !== undefined) this.apply([{ ...source, isPinned: pinned, chatPolicyUpdatedAtMillis: policyUpdatedAtMillis }])
  }

  /** Raw owner identities stay in Host; Browser receives only confirmed directory deltas. */
  async invalidate(hint: DirectoryHint): Promise<void> {
    if ((await this.runtime.accountScopedSession())?.userId !== hint.userId) return
    await this.activate()
    if (this.disposed || this.userId !== hint.userId) return
    const changes: PendingDirectoryChange[] = 'items' in hint
      ? hint.items.map(item => ({ ...item, policyUpdatedAtMillis: 0 }))
      : [{ entityKind: 1, entityUid: hint.chatSessionUid, revision: 0, policyUpdatedAtMillis: hint.policyUpdateAtMillis }]
    if (!('items' in hint)) {
      this.source.invalidateSourceListCache?.(hint.userId, 'root')
      this.source.deleteChatSource?.(hint.userId, hint.chatSessionUid)
    }
    for (const change of changes) {
      const key = conversationListPreferenceRefKey(change)
      const previous = this.pendingChanges.get(key)
      if (previous === undefined && this.pendingChanges.size >= MAX_PENDING_CHANGES) {
        // Overflow becomes one authoritative reconciliation, never one scan per dropped hint.
        this.recoveryScan = true
        continue
      }
      this.pendingChanges.set(key, { ...change, revision: Math.max(previous?.revision ?? 0, change.revision),
        policyUpdatedAtMillis: Math.max(previous?.policyUpdatedAtMillis ?? 0, change.policyUpdatedAtMillis) })
    }
    this.resumeChanges()
  }

  private resumeChanges(): void {
    this.refreshRetries = 0
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined
    this.scheduleChanges(0)
  }

  private nextRetryDelayMs(): number | undefined {
    if (this.refreshRetries < MAX_REFRESH_RETRIES) {
      return Math.min(30_000, 1_000 * 2 ** this.refreshRetries)
    }
    // After the fast recovery budget is exhausted, keep a bounded low-frequency
    // probe ONLY for retryable transport/timeout failures (5min -> 10min -> 15min)
    // so transient proxy/network outages self-heal without retry storms.
    if (!this.lastRefreshErrorRetryable) return undefined
    const probeStep = Math.max(0, this.refreshRetries - MAX_REFRESH_RETRIES)
    const base = Math.min(LOW_FREQ_PROBE_MAX_DELAY_MS, LOW_FREQ_PROBE_BASE_DELAY_MS * 2 ** Math.min(probeStep, 2))
    const jitter = Math.floor(base * 0.1 * ((this.refreshRetries * 37) % 10) / 10)
    return base + jitter
  }

  private scheduleChanges(delay: number): void {
    if (this.userId === undefined || this.changeWork !== undefined || this.refreshTimer !== undefined
      || !this.hasPendingRecoveryWork()) return
    if (this.refreshRetries >= MAX_REFRESH_RETRIES && !this.lastRefreshErrorRetryable) return
    const timer = setTimeout(() => {
      this.refreshTimer = undefined
      this.flushChanges()
    }, delay)
    if (this.refreshRetries >= MAX_REFRESH_RETRIES) timer.unref?.()
    this.refreshTimer = timer
  }

  private flushChanges(): void {
    const generation = this.generation
    const signal = this.controller.signal
    let stage = 'session'
    const pending = (async () => {
      const session = await this.runtime.requireSession()
      if (generation !== this.generation) return
      if (session.userId !== this.userId) { this.reset(); return }
      if (this.recoveryScan) {
        stage = 'recovery-scan'
        this.recoveryScan = false
        if (this.scan === undefined) this.startScan()
        else this.rescanRequested = true
        while (this.scan !== undefined) await this.scan
        if (this.recoveryScan) {
          throw new ArkmePluginError('directory-recovery-scan-failed', '会话列表状态同步失败，等待重试', this.lastRefreshErrorRetryable, 503)
        }
      }
      const runBackgroundVisibility = <T>(op: () => Promise<T>): Promise<T> => (
        typeof this.runtime.runWithReadPriority === 'function'
          ? this.runtime.runWithReadPriority('background-read', op)
          : op()
      )
      while (this.pendingVisibilitySourceRefs.size > 0) {
        stage = 'source-visibility-recovery'
        signal.throwIfAborted()
        const batchRefs = this.takeLivePendingVisibilityBatch()
        if (batchRefs.length === 0) break
        const atRevision = this.revision
        const result = await runBackgroundVisibility(() => this.preferences.query(batchRefs, [], signal))
        if (generation !== this.generation) return
        this.apply([], result.items, atRevision)
        for (const ref of batchRefs) this.pendingVisibilitySourceRefs.delete(ref)
      }
      if (this.pendingVisibilitySourceRefs.size === 0) {
        this.degradedStages.delete('source-visibility')
      }
      if (this.pendingBotVisibility) {
        stage = 'bot-visibility-recovery'
        signal.throwIfAborted()
        const botRefs = this.bots.filter(bot => !this.deletedBotRefs.has(bot.botRef)).map(bot => bot.botRef)
        const atRevision = this.revision
        if (botRefs.length > 0) {
          const result = await runBackgroundVisibility(() => this.preferences.query([], botRefs, signal))
          if (generation !== this.generation) return
          this.apply([], result.items.filter(item => !this.deletedBotRefs.has(item.entryRef)), atRevision)
        }
        this.pendingBotVisibility = false
        this.degradedStages.delete('bot-visibility')
      }
      let reconciledMissing = false
      while (this.pendingChanges.size > 0) {
        stage = 'source-lookup'
        signal.throwIfAborted()
        const batch = [...this.pendingChanges.entries()].slice(0, CHANGE_BATCH_SIZE)
        const atRevision = this.revision
        const sources: ArkmeSourceItem[] = []
        const sourceByUid = new Map<string, ArkmeSourceItem>()
        for (const [, change] of batch) {
          if (change.entityKind !== 1) continue
          const key = await this.source.chatDirectorySourceKey(session.userId, change.entityUid)
          const row = this.sources.get(key)
          if (row !== undefined) { sources.push(row); sourceByUid.set(change.entityUid, row) }
        }
        const visibilityChanges = batch.filter(([, change]) => change.revision > 0)
        const expected = new Map(visibilityChanges.map(([key, change]) => [key, change.revision]))
        const matched = new Set<string>()
        const visible: ArkmeConversationDirectoryVisibilityItem[] = []
        if (expected.size > 0) {
          stage = 'preference-query'
          const result = await this.preferences.queryAffected(sources.map(row => row.sourceRef),
            this.bots.map(bot => bot.botRef), expected, signal)
          visible.push(...result.items)
          for (const key of result.matched) matched.add(key)
        }
        const policyChanges = batch.filter(([, change]) => change.policyUpdatedAtMillis > 0)
        const policies: Array<{
          row: ArkmeSourceItem
          pinned: boolean
          muted?: boolean
          privacyLocked?: boolean
          updatedAt: number
        }> = []
        if (policyChanges.length > 0) {
          stage = 'pin-snapshot'
          const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>('/api/v1/chats/display-snapshots',
            { chat_session_uids: policyChanges.map(([, change]) => change.entityUid) }, session, signal,
            { lane: 'interactive-read', bypassCache: true, bypassInFlight: true })
          const bundles = new Map((Array.isArray(data.items) ? data.items : []).map(raw => {
            const bundle = objectValue(raw)
            return [objectValue(bundle.session).chat_session_uid, bundle] as const
          }))
          for (const [, change] of policyChanges) {
            const row = sourceByUid.get(change.entityUid)
            if (row === undefined) continue
            const bundle = bundles.get(change.entityUid) ?? {}
            const policy = objectValue(bundle.current_policy)
            const updatedAt = policy.update_at
            if (!Number.isSafeInteger(updatedAt) || (updatedAt as number) < change.policyUpdatedAtMillis
              || ![1, 2].includes(policy.pin_state as number)
              || policy.user_id !== undefined && policy.user_id !== session.userId) {
              throw new Error('会话置顶状态尚未同步')
            }
            const privacyLocked = resolveChatBundlePrivacyLocked(bundle)
            const hasMute = policy.mute_state === 1 || policy.mute_state === 2
            const hasNotify = policy.notify_state === 1 || policy.notify_state === 2
            const muted = hasMute || hasNotify
              ? policy.mute_state === 2 || policy.notify_state === 2
              : undefined
            policies.push({
              row,
              pinned: policy.pin_state === 2,
              ...(muted === undefined ? {} : { muted }),
              ...(privacyLocked === undefined ? {} : { privacyLocked }),
              updatedAt: updatedAt as number,
            })
          }
        }
        stage = 'session'
        const currentSession = await this.runtime.accountScopedSession()
        if (generation !== this.generation) return
        if (currentSession?.userId !== session.userId) { this.reset(); return }
        signal.throwIfAborted()
        // A newer hint or local mutation wins over an in-flight response.
        const unchanged = batch.every(([key, change]) => this.pendingChanges.get(key) === change)
        if (!unchanged) continue
        if (policies.length > 0) {
          let unlocked = false
          let privacyChanged = false
          const updates = policies.flatMap(({ row, pinned, muted, privacyLocked, updatedAt }) => {
            const current = this.sources.get(keyOf(row))
            if (current === undefined) return []
            const next: ArkmeSourceItem = {
              ...current,
              isPinned: pinned,
              chatPolicyUpdatedAtMillis: updatedAt,
              ...(muted === undefined ? {} : {
                ...projectArkmeChatAttentionFromMuted(current.unreadCount, muted),
                chatNotificationPolicyUpdatedAtMillis: updatedAt,
              }),
              ...(privacyLocked === undefined ? {} : { privacyLocked }),
            }
            const projected = retainNewerArkmeChatPolicy(current, next)
            if (current.privacyLocked !== projected.privacyLocked) privacyChanged = true
            if (current.privacyLocked === true && projected.privacyLocked === false) unlocked = true
            return [projected]
          })
          if (privacyChanged) {
            this.source.invalidateSourceListCache?.(session.userId, 'root')
            this.source.pruneChatSourceCache?.(session.userId)
          }
          if (unlocked) this.recoveryScan = true
          if (updates.length > 0) this.apply(updates, [], atRevision)
        }
        if (visible.length > 0) {
          const currentVisibility = visible.filter(entry => entry.entryKind === 'bot'
            ? this.bots.some(bot => bot.botRef === entry.entryRef)
            : sources.some(row => this.sources.get(keyOf(row))?.sourceRef === entry.entryRef))
          if (currentVisibility.length !== visible.length) this.recoveryScan = true
          this.apply([], currentVisibility, atRevision)
        }
        const unknown = visibilityChanges.some(([key]) => !matched.has(key))
          || policyChanges.some(([, change]) => !sourceByUid.has(change.entityUid))
        if (unknown && !reconciledMissing) {
          stage = 'recovery-scan'
          if (this.scan === undefined) this.startScan()
          else this.rescanRequested = true
          while (this.scan !== undefined) await this.scan
          if (generation !== this.generation) return
          if (this.recoveryScan) {
            throw new ArkmePluginError('directory-recovery-scan-failed', '会话列表状态同步失败，等待重试', this.lastRefreshErrorRetryable, 503)
          }
          reconciledMissing = true
          continue
        }
        for (const [key, change] of batch) if (this.pendingChanges.get(key) === change) this.pendingChanges.delete(key)
      }
      if (generation === this.generation && !this.hasPendingRecoveryWork()) {
        if (this.phase === 'failed') {
          this.phase = 'complete'
          this.source.invalidateSourceListCache?.(session.userId, 'root', { preservePrivacyEpoch: true })
        }
        this.error = undefined
        this.refreshError = undefined
        this.refreshRetries = 0
        this.coreFailure = false
        this.lastRefreshErrorRetryable = false
        this.degradedStages.clear()
        this.publish([])
      }
    })().catch(error => {
      if (generation !== this.generation || signal.aborted) return
      this.refreshError = error instanceof Error ? error.message : '会话列表状态同步失败'
      this.lastRefreshErrorRetryable = error instanceof ArkmePluginError && error.retryable
      this.refreshRetries++
      console.warn('dsh-arkme: directory_refresh_failed', {
        stage, ...directoryFailureDetails(error),
        attempt: this.refreshRetries,
        pending: this.pendingChanges.size,
        pendingVisibility: this.pendingVisibilitySourceRefs.size,
        pendingBotVisibility: this.pendingBotVisibility,
        fullScan: this.recoveryScan,
      })
      this.publish([])
    }).finally(() => {
      if (this.changeWork !== pending) return
      this.changeWork = undefined
      const delayMs = this.nextRetryDelayMs()
      if (delayMs !== undefined) this.scheduleChanges(delayMs)
    })
    this.changeWork = pending
  }

  async refreshSyncedUnread(session: ArkmeSessionCredentials, previews: ChatSyncUnreadPreview[], signal: AbortSignal): Promise<void> {
    if (session.userId !== this.userId || this.disposed || signal.aborted || this.syncedUnreadFlight) return
    const generation = this.generation
    const atRevision = this.revision
    const targets = new Map(previews.flatMap(entry => {
      const current = this.sources.get(entry.sourceKey)
      if (!current || this.sourceRemovals.has(entry.sourceKey) || entry.sequence <= (current.readSequence ?? 0)
        || entry.sequence <= (current.latestSequence ?? 0) && (current.unreadCount ?? 0) > 0
          && entry.item.sendAtMillis < current.activeAtMillis) return []
      return [[entry.uid, entry] as const]
    }))
    if (!targets.size) return
    const flight = this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/display-snapshots', { chat_session_uids: [...targets.keys()] }, session, signal,
      { lane: 'background-read', traffic: 'message-sync', bypassCache: true },
    )
    this.syncedUnreadFlight = flight
    const data = await flight.finally(() => {
      if (this.syncedUnreadFlight === flight) this.syncedUnreadFlight = undefined
    })
    if (signal.aborted || this.disposed || generation !== this.generation || session.userId !== this.userId) return
    if (!Array.isArray(data.items) || data.items.length > targets.size) return
    const rows: ArkmeSourceItem[] = []
    for (const raw of data.items) {
      const bundle = objectValue(raw)
      const uid = objectValue(bundle.session).chat_session_uid
      const target = typeof uid === 'string' ? targets.get(uid) : undefined
      if (!target) continue
      const { sourceKey, sequence, item } = target
      const current = this.sources.get(sourceKey)
      if (!current || this.sourceRemovals.has(sourceKey)) continue
      const unread = objectValue(bundle.unread_snapshot)
      const { session_last_seq: latest, read_seq: read, unread_count: count } = unread
      if (typeof latest !== 'number' || !Number.isSafeInteger(latest) || latest < Math.max(sequence, current.latestSequence ?? 0)
        || typeof read !== 'number' || !Number.isSafeInteger(read) || read < (current.readSequence ?? 0) || read > latest
        || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) continue
      const policy = objectValue(bundle.current_policy)
      const policyUpdatedAt = typeof policy.update_at === 'number' && Number.isSafeInteger(policy.update_at) && policy.update_at > 0
        ? policy.update_at : undefined
      const bundlePrivacyLocked = resolveChatBundlePrivacyLocked(bundle)
      const effectivePrivacyLocked = policyUpdatedAt !== undefined
        && policyUpdatedAt >= (current.chatPolicyUpdatedAtMillis ?? 0)
        && bundlePrivacyLocked !== undefined
        ? bundlePrivacyLocked
        : current.privacyLocked
      const currentActivity = Math.max(current.activeAtMillis, current.latestActivityAtMillis ?? 0)
      const preview = effectivePrivacyLocked !== true && latest === sequence && item.sendAtMillis >= currentActivity
        ? { activeAtMillis: item.sendAtMillis, latestActivityAtMillis: item.sendAtMillis, latestActivityKind: 'record' as const,
            latestPreview: arkmeTimelineConversationPreview(item), latestPreviewUnavailable: false, latestPreviewState: 'has_preview' as const }
        : {}
      const nextRow: ArkmeSourceItem = {
        ...current,
        ...preview,
        ...(bundlePrivacyLocked === undefined ? {} : { privacyLocked: bundlePrivacyLocked }),
        ...(policyUpdatedAt !== undefined && bundlePrivacyLocked !== undefined ? { chatPolicyUpdatedAtMillis: policyUpdatedAt } : {}),
        latestSequence: latest,
        readSequence: read,
        ...projectArkmeChatAttentionFromMuted(count, current.isMuted === true),
        ...snapshotMention(current, unread, count),
      }
      rows.push(effectivePrivacyLocked === true ? stripPrivacyLockedChatPreview(nextRow) : nextRow)
    }
    if (rows.some(row => row.privacyLocked === true)) {
      this.source.invalidateSourceListCache?.(session.userId, 'root')
      this.source.pruneChatSourceCache?.(session.userId)
    }
    if (rows.length) this.apply(rows, [], atRevision)
  }

  private async acceptAccess(event: Extract<ArkmeChatClientEvent, { type: 'message-sync-progress' }>): Promise<void> {
    const resets = event.projections?.filter(change => change.reset) ?? []
    if (!resets.length) return
    // Only in-flight events need a fence. The newest received verdict for a key survives slow account or disk reads.
    const keyOfChange = (source: string) => `${event.progress.accountKey}/${source}`
    for (const { sourceKey } of resets) this.pendingAccessVersions.set(keyOfChange(sourceKey), event.revision)
    try {
      const session = await this.runtime.accountScopedSession()
      if (!session || event.progress.accountKey !== `${this.runtime.config.environment}:${session.userId}`) return
      await this.activate()
      if (session.userId !== this.userId || this.disposed) return
      let removed = false
      const redactedRows: ArkmeSourceItem[] = []
      let rejoined = false
      for (const { sourceKey, reset } of resets) {
        if (this.pendingAccessVersions.get(keyOfChange(sourceKey)) !== event.revision) continue
        if (reset === 'restricted') {
          this.pendingRecheckSources.delete(sourceKey)
          this.restrictedSources.add(sourceKey)
          if (!this.sourceRemovals.has(sourceKey)) {
            this.removeSource(sourceKey, this.sources.get(sourceKey)?.sourceRef)
            removed = true
          }
        } else if (reset === 'recheck') {
          this.pendingRecheckSources.add(sourceKey)
          const existing = this.sources.get(sourceKey)
          if (existing) {
            const stripped = stripUnverifiedPreviewFields(existing)
            if (JSON.stringify(existing) !== JSON.stringify(stripped)) {
              this.sources.set(sourceKey, stripped)
              redactedRows.push(stripped)
            }
          }
        } else if (reset === 'accessible' && (this.restrictedSources.delete(sourceKey) || this.pendingRecheckSources.delete(sourceKey) || this.sourceRemovals.has(sourceKey))) rejoined = true
      }
      if (removed || redactedRows.length) this.publish(redactedRows)
      if (rejoined) {
        if (this.scan) this.rescanRequested = true
        else this.startScan()
      }
    } finally {
      for (const { sourceKey } of resets) {
        const key = keyOfChange(sourceKey)
        if (this.pendingAccessVersions.get(key) === event.revision) this.pendingAccessVersions.delete(key)
      }
    }
  }

  async accept(event: ArkmeChatClientEvent): Promise<void> {
    if (event.type === 'message-sync-progress') return this.acceptAccess(event)
    const generation = this.generation
    const atRevision = this.revision
    if (this.userId === undefined || (await this.runtime.accountScopedSession())?.userId !== this.userId || generation !== this.generation) return
    if (event.type === 'sessions-delta') {
      if (event.updates.some(item => this.sourceRemovals.has(keyOf(item.source)))) {
        if (this.scan === undefined) this.startScan()
        else this.rescanRequested = true
      }
      const sources = event.updates.filter(item => !this.sourceRemovals.has(keyOf(item.source))).map(item => mergeDirectorySource(this.sources.get(keyOf(item.source)), item.source))
      try {
        // New activity cannot hide an already visible row. Preference hints and
        // reconnect scans own that change; hidden/unknown or unsettled rows must
        // still query so dismissal recovery and concurrent preference CAS win.
        const unsettled = this.recoveryScan || this.pendingChanges.size > 0
        const retained: ArkmeConversationDirectoryVisibilityItem[] = []
        const refs = sources.filter(item => {
          const previous = this.sources.get(keyOf(item))
          if (previous !== undefined && previous.sourceRef !== item.sourceRef
            && this.pendingVisibilitySourceRefs.delete(previous.sourceRef)) {
            this.enqueuePendingVisibilityRefs([item.sourceRef])
          }
          if (unsettled || previous === undefined || !this.visibilityMutations.has(`source:${previous.sourceRef}`)
            || this.visibility.get(`source:${previous.sourceRef}`)?.hidden !== false) return true
          // Fence a slow directory page's dismissal against this newer activity,
          // including ref rotation. A conflicting response still forces recovery.
          retained.push({ entryKind: 'source', entryRef: item.sourceRef, hidden: false })
          return false
        }).map(item => item.sourceRef)
        const visibility = refs.length === 0 ? { items: [] } : await this.preferences.query(refs, [], this.controller.signal)
        if (generation !== this.generation) return
        this.apply(sources, [...retained, ...visibility.items], atRevision)
      } catch (error) {
        if (generation !== this.generation || this.controller.signal.aborted) return
        // Keep confirmed row facts and visibility; enqueue only affected refs for targeted background recovery.
        this.phase = 'failed'
        this.error = error instanceof Error ? error.message : '会话可见性刷新失败'
        this.refreshError = this.error
        this.degradedStages.add('source-visibility')
        this.lastRefreshErrorRetryable = error instanceof ArkmePluginError && error.retryable
        this.enqueuePendingVisibilityRefs(sources.map(item => item.sourceRef))
        this.apply(sources, [], atRevision)
        if (this.scan === undefined && this.changeWork === undefined) this.scheduleChanges(1_000)
      }
    } else if (event.type === 'read-ack') {
      const source = [...this.sources.values()].find(item => item.sourceKey === event.sourceKey || (event.delegated !== true && item.sourceRef === event.sourceRef))
      if (source !== undefined) this.apply([projectReadAck(source, event)])
      else {
        const key = event.delegated === true ? event.sourceKey : (event.sourceKey ?? event.sourceRef)
        if (key) {
          const previous = this.pendingReadAcks.get(key)
          const shouldReplace = previous === undefined
            || previous.effectiveReadSequence < event.effectiveReadSequence
            || (previous.effectiveReadSequence === event.effectiveReadSequence && previous.delegated === true && event.delegated !== true)
          if (shouldReplace) this.pendingReadAcks.set(key, event)
          if (this.pendingReadAcks.size > MAX_ROWS) this.pendingReadAcks.delete(this.pendingReadAcks.keys().next().value!)
        }
      }
    } else if (event.type === 'chat-pins-reconciled') {
      let privacyChanged = false
      const updated = [...this.sources.values()].flatMap(source => {
        const pin = event.pins.find(item => item.sourceKey === source.sourceKey)
        if (pin === undefined) return []
        const next: ArkmeSourceItem = {
          ...source,
          isPinned: pin.pinned,
          ...(pin.privacyLocked === undefined ? {} : { privacyLocked: pin.privacyLocked }),
          chatPolicyUpdatedAtMillis: pin.policyUpdatedAtMillis,
        }
        const projected = retainNewerArkmeChatPolicy(source, next)
        if (source.privacyLocked !== projected.privacyLocked) privacyChanged = true
        return [projected]
      })
      if (privacyChanged) {
        this.source.invalidateSourceListCache?.(this.userId, 'root')
        this.source.pruneChatSourceCache?.(this.userId)
      }
      this.apply(updated)
    } else if ((event.type === 'conversation-list-preference-invalidated' || event.type === 'chat-policy-invalidated') && event.refresh !== 'none') {
      if (event.type === 'chat-policy-invalidated') {
        this.source.invalidateSourceListCache?.(this.userId, 'root')
        this.source.pruneChatSourceCache?.(this.userId)
      }
      if (this.refreshTimer !== undefined) {
        clearTimeout(this.refreshTimer)
        this.refreshTimer = undefined
      }
      this.refreshRetries = 0
      if (this.scan === undefined) this.startScan()
      else this.rescanRequested = true
    }
  }
}
