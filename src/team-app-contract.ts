import type { ArkmeMessageQuote } from './message-quote.js'
import type { TeamNotificationPolicy } from './team-notification-contract.js'
import type { ArkmeTeam, ArkmeTeamMember } from './types.js'
import type { ArkmeTeamAvatar } from './team-profile-contract.js'

/** Built-in App transport. SDK and Tools expose the typed TeamMessagePort. */
export type TeamAppOperation = `team.app.${
  'external.list' | 'external.mine' | 'external.share' | 'external.unshare' | 'external.page' | 'directory' | 'teams' | 'members' | 'member.remove' | 'member.set-role' | 'member.self-nickname.set' | 'leave' | 'create' | 'create.check' | 'join'
  | 'source' | 'channel' | 'channel.configure' | 'official' | 'open' | 'conversations' | 'timeline'
  | 'snapshot.capabilities' | 'snapshot.seal' | 'snapshot.read' | 'snapshot.receipt'
  | 'history' | 'history.chunk' | 'extensions' | 'copy-link' | 'report' | 'preflight' | 'locate' | 'send.enqueue' | 'send.tasks' | 'send.retry-task' | 'send.cancel-task' | 'send' | 'send.status' | 'edit' | 'delete' | 'recall' | 'cancel' | 'home.visibility' | 'read' | 'receipts' | 'receipt-summaries' | 'receipt-summaries.local-cache' | 'read-states' | 'block'
  | 'profile.get' | 'profile.update' | 'profile.status' | 'profile.avatar.upload' | 'profile.avatar.abort'
  | 'feature-links.get' | 'feature-links.save'
  | 'templates.list' | 'recommended-entries.get' | 'recommended-entries.save'
  | 'shortcut-pins.get' | 'shortcut-pins.save'
  | 'recall-policy.query' | 'recall-policy.change' | 'recall-snapshot'
  | 'notification-policy.get' | 'notification-policy.set' | 'notification.open'
  | 'entries.cached' | 'entries.query' | 'entries.list' | 'entries.change'
  | 'attention' | 'join.status' | 'applications' | 'application.decide' | 'image' | 'image-cache.batch' | 'image-manifest' | 'media-thumb.batch'
  | 'mark.capabilities' | 'mark.list' | 'mark.change' | 'official.membership'
  | 'visitor.private.open' | 'person.private.open' | 'visitor.world-target' | 'person.world-target' | 'people.remarks' | 'outbound.open'
  | 'group.context' | 'group.join' | 'group.directory' | 'group.invites' | 'group.request' | 'group.join-context' | 'group.command' | 'group.status' | 'group.participants' | 'group.approvals'
  | 'workspace' | 'workspace.folders' | 'workspace.request' | 'sources.cards' | 'sources.occurrences' | 'sources.locate'
  | 'internal-group.prepare'
  | 'internal-group-policy.get'
  | 'internal-group-policy.update'
  | 'public-card' | 'member-candidates' | 'members.add' | 'members.add-recover' | 'members.add-retry' | 'members.add-ack'
  | 'invite.get' | 'invite.manage'
  | 'hardware.self-status' | 'hardware.door-open' | 'hardware.door-job' | 'hardware.door-policy'
  | 'world.view'
  | 'presence'
  | 'local-mark.capabilities' | 'local-mark.list' | 'local-mark.change'
}`
export type TeamSide = 'team' | 'external'
export const TEAM_AVATAR_CACHE_BATCH_SIZE = 32
export const TEAM_AVATAR_MANIFEST_LIMIT = 48
export const TEAM_MEDIA_THUMB_BATCH_SIZE = 12
export const TEAM_MEDIA_THUMB_BATCH_MAX_BYTES = 512 * 1024
export interface TeamAvatarCacheHit { base64: string; mimeType: string; imageKey: string }
export interface TeamMediaThumbCacheHit { base64: string; mimeType: string; mediaKey: string; width?: number; height?: number }
export interface TeamAvatarDescriptor { ref: string; key: string }
/** Presentation-only status; current membership is resolved against the official target by the Host. */
export interface TeamOfficialMembership { jotmoId: string; isMember: boolean }
export interface TeamIdentity {
  nickname: string; imageRef?: string; imageKey?: string
  avatarFallback?: import('./types.js').ArkmeGroupAvatarFallback
  /** Viewer-scoped identity; never a display-name match or a public account id. */
  personKey?: string; personRef?: string; isMe?: boolean; presenceEligible?: boolean
  publicNickname?: string
  /** Viewer-owned personal remark; only ever populated for side === 'team' active human persons. */
  remark?: string
  /** Current entitlement from the identity's member_type, never inferred from missing data. */
  memberType?: 'free' | 'vip' | 'svip' | 'unknown'
}
export interface TeamChannel {
  entryKey?: string
  teamKey?: string
  avatar?: ArkmeTeamAvatar
  teamRef: string; name: string; jotmoId: string; imageRef?: string; imageKey?: string; publicRef: string
  link: string; enabled: boolean; revision: number; canManage: boolean
  /** Older Host responses and retained snapshots use canManage when absent. */
  canPause?: boolean
}
export interface TeamConversationPreview {
  text: string
  summary?: string
  status: string
  retryable?: boolean
  hasMedia: boolean
  templateKind?: number
  eventKind?: string
  recallPolicyMode?: string
  recallOwn?: boolean
  recallSenderName?: string
}
export interface TeamPeerTeam {
  teamId: string
  name: string
  jotmoId?: string
  avatarUrl?: string
  imageRef?: string
  imageKey?: string
}
export interface TeamWorldPost {
  recordRef: string
  authorKind: 'person' | 'team'
  authorName: string
  publishedAt: number
  previewText: string
  alertSeq: number
}
export interface TeamConversation {
  sourceOnly?:boolean
  hasGroupSources?:boolean
	/** Backend-confirmed member contact, independent of first publication. */
	memberInitiated?: boolean
  channelKind?: string
  peerTeam?: TeamPeerTeam
  externalEmail?: string
  externalName?: string
  isExternalEmail?: boolean
  canSendTeamMail?: boolean
  entryKey?: string
  ref: string; key: string; channel: TeamChannel; visitor?: TeamIdentity; side: TeamSide
  lastSeq: number; latestTeamReplySeq: number; myReadSeq: number; unread: number; needsReply: boolean
  notificationPolicy?: TeamNotificationPolicy; attentionUnread?: number
  blocked: boolean; revision: number; updatedAt: number
  preview?: TeamConversationPreview
  recalledPreview?: TeamConversationPreview
  latestPreviewState?: 'has_preview' | 'confirmed_empty' | 'scan_exhausted'
  worldAlertPreview?: string
  worldAlertAt?: number
  worldAlertUnread?: number
}
export function hasTeamDirectEntry(conversation: TeamConversation): boolean {
  return conversation.lastSeq > 0
    || conversation.side === 'team' && conversation.memberInitiated === true
    || (conversation.worldAlertAt ?? 0) > 0
    || Boolean(conversation.worldAlertPreview)
    || conversation.channelKind === 'team_subscription'
}
export interface TeamMention { personRef: string; displayName: string; startIndex: number; length: number }
export interface TeamContent { mentions?: TeamMention[]; text_content: string; title?: string; template_kind: number; display_kind?: number; content_payload?: Record<string, unknown> }
export interface TeamMedia { inlineRef?: string; ref: string; key: string; url: string; name: string; mimeType: string; size: number; kind: number; width?: number; height?: number }
export interface TeamMessage {
  /** Verified author-only send acknowledgement; absent is unknown. */
  metadataSaved?: boolean
  /** Bounded history excerpt: use locate before any content action. */
  historyPreview?: boolean
  historyMedia?: { name: string; kind: string }[]
 forwardRecords?: import('./types.js').ArkmeForwardRecordsPreview
  ref: string; key: string; seq: number; revision: number; side: TeamSide; sender: TeamIdentity
  canRecall?: boolean; recalledAt?: number
  own: boolean; state: string; createdAt: number; canEdit: boolean; canDelete: boolean
  content?: TeamContent; version: number; contentStatus: string; media: TeamMedia[]
  mailCard?: import('./types.js').ArkmeMailCardMetadata
  reply?: TeamReplyPreview | undefined
  mediaComplete?: boolean
  recipientRead?: boolean
  /** Sealed, viewer-scoped snapshot for private local annotations, not Chat actions. */
  localMarkRef?: string
}
export interface TeamPage<T> { items: T[]; hasMore: boolean; nextCursor?: string }
export interface TeamTimelineCacheMetadata {
  origin: 'local' | 'network'
  stale?: boolean
}
export interface TeamLocalReceiptCache {
  teamSeenSeq: number
  visitorReadSeq: number
  revision: number
  items: TeamMessageReceiptSummary[]
}
export interface TeamTimeline { conversation: TeamConversation; messages: TeamMessage[]; worldPosts?: TeamWorldPost[]; readOnly?: boolean; hasMore: boolean; beforeSeq: number; cache?: TeamTimelineCacheMetadata; localReceiptSummaries?: TeamLocalReceiptCache }
export interface TeamOpen { channel: TeamChannel; openInbox: boolean; conversation?: TeamConversation }
export interface TeamSendResult { message?: TeamMessage; reason?: string }
export interface TeamReceiptMember extends TeamIdentity { key?: string; isMe?: boolean; read?: boolean; readAt?: number }
export interface TeamReceiptCounts { read: number; unread: number; total: number }
export interface TeamMessageReceiptSummary { unavailableReason?: string; key: string; summary?: TeamReceiptCounts; teamRead?: boolean; visitorRead?: boolean }
export interface TeamReceiptSummaryBatch { items: TeamMessageReceiptSummary[]; lastSeq: number; myReadSeq: number; unread: number; revision?: number }
export interface TeamReceipts {
  summary?: TeamReceiptCounts
  hasMore?: boolean; nextCursor?: string; teamRead?: boolean; visitorRead?: boolean
  /** Whether the sender is reliably excluded from the recipient population. */
  senderExcluded?: boolean
  members: TeamReceiptMember[]
}
export const TEAM_MEMBER_NICKNAME_MAX_RUNES = 20

// Matches Go unicode.IsSpace (used by strings.TrimSpace in jotmo-team SanitizeRunes):
// U+0085, U+2028, U+2029 are trimmed while U+FEFF is preserved, unlike JS String.prototype.trim().
const GO_SPACE_PREFIX = /^\p{White_Space}+/u
const GO_SPACE_SUFFIX = /\p{White_Space}+$/u

function trimGoSpace(raw: string): string {
  return raw.replace(GO_SPACE_PREFIX, '').replace(GO_SPACE_SUFFIX, '')
}

export function isBlankTeamNicknameInput(raw: string): boolean {
  return trimGoSpace(raw) === ''
}

/** Mirrors jotmo-team internal/teamagent.SanitizeRunes without truncating length. */
export function sanitizeTeamMemberNickname(raw: string): string {
  const trimmed = trimGoSpace(raw)
  let cleaned = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = trimmed.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        cleaned += trimmed[i]! + trimmed[i + 1]!
        i += 1
      }
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ' '
      continue
    }
    if (code < 0x20 || code === 0x7f) continue
    cleaned += trimmed[i]!
  }
  return trimGoSpace(cleaned)
}

export function countTeamNicknameRunes(raw: string): number {
  return Array.from(sanitizeTeamMemberNickname(raw)).length
}

export interface TeamMemberNicknameUpdate {
  teamNickname: string
  arkmeNickname: string
  displayName: string
  updatedAtMillis: number
}

export interface TeamMemberNicknameUpdateResult extends TeamMemberNicknameUpdate {
  teamRef: string
  userRef?: string
}

export interface TeamMembers {
  /** Present only for an authorized Team-side conversation-scoped read. */
  visitor?: TeamIdentity
  membershipRevision: number; canAddMembers: boolean
  team: ArkmeTeam; items: Array<ArkmeTeamMember & { key: string; canRemove: boolean; canSetRole?: boolean; personKey?: string; personRef?: string; isMe?: boolean; teamImage?: { ref: string; key: string } }>; totalCount: number; hasMore: boolean; nextPageCursor?: string
  /** Optional presentation has its own lifecycle; unavailable is not an empty avatar. */
  avatarState?: 'pending' | 'ready' | 'unavailable'
}
export interface TeamApplication { ref: string; name: string; state: string; revision: number; requestedAt: number }

export interface TeamAttention { external: boolean; team: boolean; applications?: boolean }

export interface TeamHomeVisibility { showInHome: boolean; version: number }

export interface TeamJotmoIdAvailability { available: boolean; reason: string }

export interface TeamRecordSource { name: string; conversationRef: string }

/** Immutable reply selection retained by the existing durable send owner. */
export interface TeamReplyTarget {
  messageRef: string; messageKey: string; version: number; text: string; senderName: string; title?: string; media?: TeamMedia[]
  quote?: ArkmeMessageQuote
}
export interface TeamReplyPreview {
  ref: string; key: string; seq: number; version: number; state: 'available' | 'edited' | 'unavailable'
  text: string; sender: TeamIdentity; title?: string; media?: TeamMedia[]; quote?: ArkmeMessageQuote
}
export type TeamConversationReadState = {key: string; accessible: false}
  | {key: string; accessible: true; notificationPolicy?: TeamNotificationPolicy; lastSeq: number; myReadSeq: number; unread: number}

export interface TeamExtensionPage { message: TeamMessage; items: TeamMessage[]; totalCount: number; hasMore: boolean; nextSeq: number; throughSeq: number }

/** A scoped invalidation hint, never a read grant or raw backend locator. */
export interface TeamMessageChangeHint {
  canonicalChatSourceKey?:string
  kind: string
  teamKey?: string
  messageRevision?: number
  conversationRevision?: number
  sequence?: number
  messageKey?: string
  messageKeys?: readonly string[]
  conversationKeys?: string[]
}

export interface TeamExternalInviteView {
  inviteId: string
  code: string
  shareUrl: string
  status: string
  effectiveStatus: string
  inviterName: string
  expiresAt: number
  maxUses: number
  usedCount: number
  createdAt: number
  updatedAt: number
}

export interface TeamExternalInviteResponse {
  invite: TeamExternalInviteView | null
}

export type TeamHardwareDoorOpenPolicy = 'admin_only' | 'whitelist' | 'all_members'

export interface TeamHardwareSelfDeviceStatus {
  deviceId: string
  name: string
  location: string
  online: boolean
  bindingEpoch: number
  capabilitiesVersion: string
  supportsSelfEnroll: boolean
  supportsSelfDelete: boolean
  supportsDoorOpen: boolean
  doorOpenRequiresDoorNo: boolean
  canOpenDoor: boolean
  doorOpenPolicy: TeamHardwareDoorOpenPolicy | string
  doorOpenAllowedUserIds?: number[]
  faceStatus: 'not_enrolled' | 'pending' | 'deleting' | 'active' | 'uncertain' | string
  displayName: string
  enrolledAt: number
  lastErrorCode: string
  lastErrorMessage: string
}

export interface TeamHardwareSelfStatusResult {
  isAdmin: boolean
  webFaceEnrollUrl: string
  devices: TeamHardwareSelfDeviceStatus[]
}

export interface TeamHardwareJobView {
  jobId: string
  deviceId: string
  action: string
  status: string
  errorCode: string
  errorMessage: string
  deadlineAt: number
  createdAt: number
  updatedAt: number
}
