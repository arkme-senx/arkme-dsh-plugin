import type { ArkmeSourceItem } from './types.js'
import { projectArkmeChatAttentionFromMuted } from './chat-attention.js'

/** Strip all preview, activity, world-alert and mention material when chat privacy lock is active. */
export function stripPrivacyLockedChatPreview(source: ArkmeSourceItem): ArkmeSourceItem {
  if (source.privacyLocked !== true) return source
  const next: ArkmeSourceItem = { ...source, privacyLocked: true }
  delete next.latestPreview
  delete next.latestPreviewState
  delete next.previewClearedUnverified
  delete next.latestActivityAtMillis
  delete next.latestActivityKind
  delete next.latestPreviewUpdatedAtMillis
  delete next.worldSubscriptionAlertAtMillis
  delete next.worldSubscriptionAlertUnreadCount
  delete next.hasUnreadMention
  delete next.unreadMentionKind
  if (next.latestPreviewUnavailable !== undefined) next.latestPreviewUnavailable = false
  return next
}

/** A pin-only event does not provide notification evidence, even for the same policy row. */
export function retainNewerArkmeChatPolicy(
  current: ArkmeSourceItem | undefined,
  incoming: ArkmeSourceItem,
): ArkmeSourceItem {
  if ((incoming.kind !== 'private_chat' && incoming.kind !== 'group_chat')
    || current?.kind !== incoming.kind) {
    return incoming.privacyLocked === true ? stripPrivacyLockedChatPreview(incoming) : incoming
  }
  let projected = incoming
  const currentPolicyAt = current.chatPolicyUpdatedAtMillis
  const incomingPolicyAt = incoming.chatPolicyUpdatedAtMillis ?? 0
  const currentPolicyNewer = currentPolicyAt !== undefined && currentPolicyAt > incomingPolicyAt
  if (currentPolicyNewer && (current.isPinned !== undefined || current.privacyLocked !== undefined)) {
    projected = {
      ...projected,
      ...(current.isPinned === undefined ? {} : { isPinned: current.isPinned }),
      ...(current.privacyLocked === undefined ? {} : { privacyLocked: current.privacyLocked }),
      chatPolicyUpdatedAtMillis: currentPolicyAt,
    }
  } else if (incoming.privacyLocked === undefined && current.privacyLocked !== undefined) {
    // Sparse realtime/pin updates without an explicit privacy signal cannot unlock a known privacy lock.
    projected = { ...projected, privacyLocked: current.privacyLocked }
  }
  if (current.isMuted !== undefined && current.chatNotificationPolicyUpdatedAtMillis !== undefined
    && current.chatNotificationPolicyUpdatedAtMillis > (incoming.chatNotificationPolicyUpdatedAtMillis ?? 0)) {
    projected = {
      ...projected,
      ...projectArkmeChatAttentionFromMuted(incoming.unreadCount, current.isMuted),
      chatNotificationPolicyUpdatedAtMillis: current.chatNotificationPolicyUpdatedAtMillis,
    }
  }
  return projected.privacyLocked === true ? stripPrivacyLockedChatPreview(projected) : projected
}
