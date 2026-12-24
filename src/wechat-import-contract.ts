// PARITY_SPEC: docs/feature-parity/miniapp-chat-import-privacy.md (侧边栏原生入口已下线；保留官方微信导入小程序宿主桥 DTO 契约)
import type {
  ArkmeSourceItem,
  ArkmeWechatCallFilter,
  ArkmeWechatMessageFilter,
  ArkmeWechatPhonePage,
} from './types.js'

export interface ArkmeWechatUiConversation {
  conversationRef: string
  name: string
  remark?: string
  nickname?: string
  avatarRef?: string
  isGroup: boolean
  messageCount: number
  lastSendAtMillis: number
  isBound: boolean
  hasBoundChat: boolean
}

export interface ArkmeWechatUiConversationPage {
  conversations: ArkmeWechatUiConversation[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatUiMessage {
  recordId: string
  content: string
  senderName: string
  senderAvatarRef?: string
  isMe: boolean
  sentAtMillis: number
  messageType: string
  msgTypeCode: number
  hasMedia: boolean
  imageRef?: string
  mediaRef?: string
  mediaDuration?: number
  mediaSize?: number
  mimeType?: string
}

export interface ArkmeWechatUiMessagePage {
  conversationRef: string
  messages: ArkmeWechatUiMessage[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatUiConversationDetail {
  conversationRef: string
  name: string
  remark?: string
  nickname?: string
  avatarRef?: string
  isGroup: boolean
  wechatAlias?: string
  wechatId?: string
  messageCount: number
  voiceCount: number
  imageCount: number
  emojiCount: number
  videoCount: number
  firstSendAtMillis?: number
  lastSendAtMillis?: number
  importedAtMillis?: number
  commonGroupCount?: number
  groupOwnerName?: string
  groupMemberCount?: number
  groupCommonFriendCount?: number
  isBound: boolean
  hasBoundChat: boolean
}

export interface ArkmeWechatUiGroupMember {
  name: string
  avatarRef?: string
  messageCount: number
  lastSendAtMillis?: number
  isOwner: boolean
  isFriend: boolean
  isMe: boolean
  isInGroup: boolean
}

export interface ArkmeWechatUiGroupMemberPage {
  conversationRef: string
  members: ArkmeWechatUiGroupMember[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatUiCommonGroupFriend {
  name: string
  avatarRef?: string
  commonGroupCount: number
  lastSendAtMillis?: number
  sampleGroupNames: string[]
  sampleConversationRefs: string[]
}

export interface ArkmeWechatUiCommonGroupPage {
  friends: ArkmeWechatUiCommonGroupFriend[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatUiConversationPhoneEvidence {
  why?: string
  content?: string
  sentAtMillis?: number
}

export interface ArkmeWechatUiConversationPhoneItem {
  phone: string
  likelyOwner?: string
  confidence?: number
  reason?: string
  taskStatus?: string
  location?: string
  isRegistered?: boolean
  registeredNickname?: string
  occurrenceCount: number
  lastSeenAtMillis: number
  evidence: ArkmeWechatUiConversationPhoneEvidence[]
}

export interface ArkmeWechatUiConversationPhonePage {
  conversationRef: string
  phones: ArkmeWechatUiConversationPhoneItem[]
  truncated: boolean
}

export interface ArkmeWechatUiConversationCommonGroup {
  name: string
  conversationRef?: string
  lastSendAtMillis?: number
  isImported: boolean
}

export interface ArkmeWechatUiConversationCommonGroups {
  conversationRef: string
  totalCount: number
  groups: ArkmeWechatUiConversationCommonGroup[]
  isPartial: boolean
}

export type ArkmeWechatOpenBoundChatResult =
  | { available: true; source: ArkmeSourceItem }
  | { available: false; reason: string }

export type ArkmeWechatQueryInput =
  | { op: 'conversations'; limit?: number; cursor?: string; includeBound?: boolean }
  | { op: 'messages'; conversationRef: string; limit?: number; cursor?: string; messageType?: ArkmeWechatMessageFilter; callType?: ArkmeWechatCallFilter }
  | { op: 'detail'; conversationRef: string }
  | { op: 'groupMembers'; conversationRef: string; limit?: number; cursor?: string }
  | { op: 'phones'; limit?: number; cursor?: string }
  | { op: 'commonGroups'; limit?: number; cursor?: string }
  | { op: 'conversationPhones'; conversationRef: string }
  | { op: 'conversationCommonGroups'; conversationRef: string }
  | { op: 'openBoundChat'; conversationRef: string }

export type ArkmeWechatQueryResult =
  | ArkmeWechatUiConversationPage
  | ArkmeWechatUiMessagePage
  | ArkmeWechatUiConversationDetail
  | ArkmeWechatUiGroupMemberPage
  | ArkmeWechatPhonePage
  | ArkmeWechatUiCommonGroupPage
  | ArkmeWechatUiConversationPhonePage
  | ArkmeWechatUiConversationCommonGroups
  | ArkmeWechatOpenBoundChatResult
