import { arkmeEmojiTokenSafePrefix } from './arkme-emoji-text.js'
import { stripPrivacyLockedChatPreview } from './chat-policy-projection.js'
import {
  ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW,
  ARKME_RECALLED_MESSAGE_PREVIEW,
  ARKME_SELF_RECALLED_MESSAGE_PREVIEW,
  ARKME_UNRECOGNIZED_MESSAGE_PREVIEW,
  compactVisiblePreviewText,
  formatRecallPolicyUpdatedPreview,
  formatWorldAlertPreviewText,
  isPrivacyLockedChatBundle,
  normalizePreviewDisplayText,
} from './message-preview.js'
import type { ArkmeSourceItem } from './types.js'

const RECALL_POLICY_PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000
const UNSAFE_SNAPSHOT_NAMES = new Set(['用户', '即我', 'jotmoer', 'arkmer'])

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
const positive = (value: unknown): number => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9][0-9]*$/u.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
  }
  return 0
}

function safeDisplayNameSnapshot(value: unknown, id: number): string {
  const snapshot = compactVisiblePreviewText(text(value))
  if (snapshot === '' || snapshot === String(id) || UNSAFE_SNAPSHOT_NAMES.has(snapshot.toLowerCase())) {
    return ''
  }
  return snapshot
}

export interface ArkmeWorldSubscriptionAlertProjection {
  previewText: string
  publishedAtMillis: number
  unreadCount: number
}

/** Projects `bundle.world_subscription_alert` for public direct chats. */
export function arkmeWorldSubscriptionAlertPreview(
  bundle: Record<string, unknown>,
): ArkmeWorldSubscriptionAlertProjection | undefined {
  if (isPrivacyLockedChatBundle(bundle)) return undefined
  const session = object(bundle.session)
  const sessionKind = positive(session.session_kind ?? session.sessionKind)
  if (sessionKind !== 0 && sessionKind !== 1) return undefined
  const alert = object(bundle.world_subscription_alert ?? bundle.worldSubscriptionAlert)
  if (Object.keys(alert).length === 0) return undefined
  const rawPreviewText = text(alert.preview_text ?? alert.previewText)
  const unreadCount = Math.max(0, positive(alert.unread_count ?? alert.unreadCount))
  const recordUid = text(alert.record_uid ?? alert.recordUid)
  const publishedAtMillis = positive(alert.published_at ?? alert.publishedAt)
  if (rawPreviewText === '' && unreadCount <= 0 && recordUid === '') return undefined
  return {
    previewText: formatWorldAlertPreviewText(rawPreviewText),
    publishedAtMillis,
    unreadCount,
  }
}

export interface ArkmeChatActivityPreviewResult
  extends Pick<ArkmeSourceItem, 'latestPreview' | 'latestActivityAtMillis' | 'latestActivityKind'> {
  /** Raw numeric kind from server (`1..4` or forward-compatible `>=5`), never leaked to UI directly. */
  rawKind?: number
}

/**
 * Chat selects the latest activity for both direct and group chats (`kind` 1..4 and forward-compat >=5).
 * Privacy-locked bundles fail closed and emit no activity preview.
 */
export function arkmeChatActivityPreview(
  bundle: Record<string, unknown>,
  viewerUserId: number,
  nowMillis = Date.now(),
): Pick<ArkmeSourceItem, 'latestPreview' | 'latestActivityAtMillis' | 'latestActivityKind'> {
  if (isPrivacyLockedChatBundle(bundle)) return {}
  const activity = object(bundle.latest_activity ?? bundle.latestActivity)
  const at = positive(activity.activity_at ?? activity.activityAt)
  const kind = positive(activity.kind)
  if (!at || !kind) return {}

  if (kind === 2) {
    if (!text(activity.activity_uid ?? activity.activityUid)) return {}
    return { latestActivityAtMillis: at, latestActivityKind: 'record' }
  }

  if (kind === 1) {
    if (!text(activity.activity_uid ?? activity.activityUid)) return {}
    const joined = object(activity.member_joined ?? activity.memberJoined)
    const actorId = positive(joined.actor_user_id ?? joined.actorUserId)
    const memberId = positive(joined.member_user_id ?? joined.memberUserId)
    const source = text(joined.join_source ?? joined.joinSource).toLowerCase()
    const isPublicDirectoryJoin = source === 'public_directory' || source === 'public_directory_qualified'
    if (!memberId || (!isPublicDirectoryJoin && !actorId)) return {}
    const selfJoin = isPublicDirectoryJoin
      || (actorId === memberId && ['membership_page', 'official_community', 'dsh_beta_community'].includes(source))
    const keepNickname = selfJoin && ['official_community', 'dsh_beta_community'].includes(source)
    const resolveName = (value: unknown, id: number, useYou: boolean): string => {
      if (useYou && viewerUserId > 0 && viewerUserId === id) return '你'
      return safeDisplayNameSnapshot(value, id)
    }
    const actor = resolveName(joined.actor_display_name_snapshot ?? joined.actorDisplayNameSnapshot, actorId, true)
    const member = resolveName(joined.member_display_name_snapshot ?? joined.memberDisplayNameSnapshot, memberId, !keepNickname)
    const preview = selfJoin
      ? (member ? `${member} 加入了群聊` : '')
      : (actor && member ? `${actor} ${source === 'direct_add' ? '添加' : '邀请'} ${member} 加入群聊` : '')
    return {
      latestActivityAtMillis: at,
      latestActivityKind: 'member_joined',
      ...(preview ? { latestPreview: arkmeEmojiTokenSafePrefix(preview, 300) } : {}),
    }
  }

  if (kind === 3) {
    const rawRecalled = activity.message_recalled ?? activity.messageRecalled
    const recalled = object(rawRecalled)
    const explicitText = normalizePreviewDisplayText(
      text(activity.preview_text ?? activity.previewText),
      { maxLength: 300 },
    )
    const activityUid = text(activity.activity_uid ?? activity.activityUid)
    const hasStructuredRecalled = rawRecalled !== undefined && rawRecalled !== null && typeof rawRecalled === 'object' && !Array.isArray(rawRecalled)
    if (!hasStructuredRecalled && explicitText === '' && !activityUid.startsWith('recall:')) {
      return {}
    }
    const senderId = positive(recalled.sender_user_id ?? recalled.senderUserId)
    const recalledByRole = text(
      recalled.recalled_by_role ?? recalled.recalledByRole
      ?? activity.recalled_by_role ?? activity.recalledByRole,
    ).toLowerCase()
    const session = object(bundle.session)
    const sessionKind = positive(session.session_kind ?? session.sessionKind)
    const isGroup = sessionKind === 2
    let preview: string
    if (recalledByRole === 'owner') {
      preview = '消息已被群主撤回'
    } else if (viewerUserId > 0 && senderId === viewerUserId) {
      preview = ARKME_SELF_RECALLED_MESSAGE_PREVIEW
    } else if (!isGroup && (sessionKind === 1 || sessionKind === 3 || senderId > 0)) {
      preview = ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW
    } else if (isGroup) {
      const snapshot = safeDisplayNameSnapshot(
        recalled.sender_display_name_snapshot ?? recalled.senderDisplayNameSnapshot,
        senderId,
      )
      preview = snapshot !== ''
        ? arkmeEmojiTokenSafePrefix(`${snapshot}撤回了一条消息`, 300)
        : senderId > 0 ? ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW : ARKME_RECALLED_MESSAGE_PREVIEW
    } else {
      preview = explicitText || ARKME_RECALLED_MESSAGE_PREVIEW
    }
    return {
      latestActivityAtMillis: at,
      latestActivityKind: 'message_recalled',
      latestPreview: preview,
    }
  }

  if (kind === 4) {
    const policy = object(activity.recall_policy ?? activity.recallPolicy)
    const hasPolicy = Object.keys(policy).length > 0
    if (hasPolicy) {
      const status = text(policy.status).toLowerCase()
      const mode = text(policy.mode)
      const actorId = positive(policy.actor_user_id ?? policy.actorUserId)
      const decidedBy = positive(policy.decided_by ?? policy.decidedBy)
      const createdAt = positive(policy.created_at ?? policy.createdAt) || at
      if (status === 'pending') {
        // Shield stale unclosed proposals older than 7 days from legacy servers.
        if (nowMillis > 0 && createdAt > 0 && nowMillis - createdAt >= RECALL_POLICY_PROPOSAL_TTL_MS) {
          return {}
        }
        return {
          latestActivityAtMillis: at,
          latestActivityKind: 'recall_policy',
          latestPreview: viewerUserId > 0 && actorId === viewerUserId
            ? '你发起了撤回规则修改'
            : '对方请求修改撤回规则',
        }
      }
      if (status === 'rejected') {
        return {
          latestActivityAtMillis: at,
          latestActivityKind: 'recall_policy',
          latestPreview: viewerUserId > 0 && decidedBy === viewerUserId
            ? '你拒绝了撤回规则修改'
            : '对方拒绝了撤回规则修改',
        }
      }
      if (status === 'accepted' || status === 'set' || (status === '' && mode !== '')) {
        return {
          latestActivityAtMillis: at,
          latestActivityKind: 'recall_policy',
          latestPreview: formatRecallPolicyUpdatedPreview(mode),
        }
      }
    }
    for (const key of ['preview_text', 'previewText', 'summary', 'text', 'title']) {
      const candidate = normalizePreviewDisplayText(text(activity[key]), { maxLength: 300 })
      if (candidate !== '') {
        return {
          latestActivityAtMillis: at,
          latestActivityKind: 'recall_policy',
          latestPreview: candidate,
        }
      }
    }
    return {
      latestActivityAtMillis: at,
      latestActivityKind: 'recall_policy',
      latestPreview: ARKME_UNRECOGNIZED_MESSAGE_PREVIEW,
    }
  }

  if (kind >= 5) {
    for (const key of ['preview_text', 'previewText', 'summary', 'text', 'title']) {
      const candidate = normalizePreviewDisplayText(text(activity[key]), { maxLength: 300 })
      if (candidate !== '') {
        return {
          latestActivityAtMillis: at,
          latestPreview: candidate,
        }
      }
    }
    return {
      latestActivityAtMillis: at,
      latestPreview: ARKME_UNRECOGNIZED_MESSAGE_PREVIEW,
    }
  }

  return {}
}

/**
 * Decides whether a non-record activity preview beats a regular message preview at `previewAtMillis`.
 * Matches iOS/backend tie-breaking: only `message_recalled` (`kind === 3`) wins on equal timestamp;
 * other activities require strictly newer timestamp (`activityAt > previewAt`).
 */
export function arkmeActivityPreviewWins(
  activity: Pick<ArkmeSourceItem, 'latestPreview' | 'latestActivityAtMillis' | 'latestActivityKind'>,
  regularPreviewText: string,
  regularPreviewAtMillis: number,
): boolean {
  if (activity.latestPreview === undefined || activity.latestPreview === '') return false
  if (regularPreviewText.trim() === '') return true
  const activityAt = activity.latestActivityAtMillis ?? 0
  if (activityAt <= 0) return false
  if (activity.latestActivityKind === 'message_recalled') {
    return activityAt >= regularPreviewAtMillis
  }
  return activityAt > regularPreviewAtMillis
}

/**
 * Authoritatively strip unverified preview/activity/world-alert material when a drifted
 * conversation cannot be re-verified, marking it explicitly as unverified-cleared rather
 * than `confirmed_empty` so downstream Host/Client merges never resurrect stale plaintext.
 */
export function stripUnverifiedClearedChatPreview(source: ArkmeSourceItem): ArkmeSourceItem {
  const next: ArkmeSourceItem = { ...source, previewClearedUnverified: true }
  delete next.latestPreview
  delete next.latestPreviewUnavailable
  delete next.latestPreviewState
  delete next.latestActivityAtMillis
  delete next.latestActivityKind
  delete next.latestPreviewUpdatedAtMillis
  delete next.worldSubscriptionAlertAtMillis
  delete next.worldSubscriptionAlertUnreadCount
  return next
}

/** Member/policy/recall activities do not advance message sequence. Keep their freshness separate. */
export function retainNewerArkmeChatActivity(
  previous: ArkmeSourceItem | undefined,
  incoming: ArkmeSourceItem,
): ArkmeSourceItem {
  // Authoritative privacy lock strips all preview/activity/alert material and never resurrects cache.
  if (incoming.privacyLocked === true) return stripPrivacyLockedChatPreview(incoming)
  // Authoritative unverified-preview clear strips stale preview/activity/alert without claiming confirmed_empty.
  if (incoming.previewClearedUnverified === true) return stripUnverifiedClearedChatPreview(incoming)
  // Authoritative confirmed_empty clears stale preview and activity without resurrecting cache.
  if (incoming.latestPreviewState === 'confirmed_empty') return incoming
  if (!previous?.latestActivityAtMillis) return incoming
  // Authoritative full bundle that explicitly cleared a previously displayed activity
  // (e.g., expired pending recall proposal or cleared recall/join notice).
  if (
    incoming.latestPreviewState === 'has_preview'
    && incoming.latestActivityAtMillis === undefined
    && (incoming.latestSequence ?? 0) >= (previous.latestSequence ?? 0)
    && (incoming.latestPreviewUpdatedAtMillis ?? 0) >= (previous.latestPreviewUpdatedAtMillis ?? 0)
  ) {
    return incoming
  }
  // Record lifecycle snapshots may intentionally select an earlier surviving message.
  if (previous.latestActivityKind === 'record' && incoming.latestActivityKind === 'record') return incoming
  const before = Math.max(previous.latestPreviewUpdatedAtMillis ?? 0, previous.latestActivityAtMillis)
  const after = Math.max(incoming.latestPreviewUpdatedAtMillis ?? 0, incoming.latestActivityAtMillis ?? 0)
  // Authoritative refresh that cleared an expired/withdrawn activity (e.g., expired recall proposal or revoked alert).
  if (
    incoming.latestPreviewUpdatedAtMillis !== undefined
    && incoming.latestPreviewUpdatedAtMillis > before
  ) {
    return incoming
  }
  const sameTimeRecallBeatsRecord = after === before
    && previous.latestActivityKind === 'record'
    && incoming.latestActivityKind === 'message_recalled'
  if (sameTimeRecallBeatsRecord) return incoming
  const sameTimeRecordBeatsJoin = after === before
    && previous.latestActivityKind === 'record'
    && incoming.latestActivityKind === 'member_joined'
  const stale = after > 0
    ? after < before || sameTimeRecordBeatsJoin
    : (incoming.latestSequence ?? 0) <= (previous.latestSequence ?? 0)
  if (!stale) return incoming
  const result: ArkmeSourceItem = {
    ...incoming,
    latestActivityAtMillis: previous.latestActivityAtMillis,
    ...(previous.latestPreviewUpdatedAtMillis === undefined
      ? {}
      : { latestPreviewUpdatedAtMillis: previous.latestPreviewUpdatedAtMillis }),
    ...(previous.latestActivityKind === undefined
      ? {}
      : { latestActivityKind: previous.latestActivityKind }),
    activeAtMillis: Math.max(previous.activeAtMillis, incoming.activeAtMillis),
  }
  if (previous.latestPreview === undefined) delete result.latestPreview
  else result.latestPreview = previous.latestPreview
  return result
}
