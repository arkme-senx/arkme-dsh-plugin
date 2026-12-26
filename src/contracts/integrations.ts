export type ArkmeWechatMessageFilter =
  | 'all'
  | 'image'
  | 'voice'
  | 'video'
  | 'emoji'
  | 'location'
  | 'location_share'
  | 'call'
  | 'chat_record'
  | 'reply'

export type ArkmeWechatCallFilter = 'all' | 'audio' | 'video'

export interface ArkmeWechatConversation {
  /** Account-bound opaque reference used by the other WeChat tools. */
  conversationRef: string
  name: string
  remark?: string
  nickname?: string
  isGroup: boolean
  messageCount: number
  lastSendAtMillis: number
  isBound: boolean
}

export interface ArkmeWechatConversationPage {
  conversations: ArkmeWechatConversation[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatMessage {
  content: string
  senderName: string
  isMe: boolean
  sentAtMillis: number
  messageType: string
  hasMedia: boolean
  mediaDuration?: number
  mimeType?: string
}

export interface ArkmeWechatMessagePage {
  conversationRef: string
  messages: ArkmeWechatMessage[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatConversationDetail {
  conversationRef: string
  name: string
  remark?: string
  nickname?: string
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
}

export interface ArkmeWechatGroupMember {
  name: string
  messageCount: number
  lastSendAtMillis?: number
  isOwner: boolean
  isFriend: boolean
  isMe: boolean
  isInGroup: boolean
}

export interface ArkmeWechatGroupMemberPage {
  conversationRef: string
  members: ArkmeWechatGroupMember[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatPhoneEvidence {
  why?: string
  content?: string
  sentAtMillis?: number
}

export interface ArkmeWechatPhone {
  phone: string
  likelyOwner?: string
  confidence?: number
  reason?: string
  occurrenceCount: number
  lastSeenAtMillis: number
  evidence: ArkmeWechatPhoneEvidence[]
  isRegistered: boolean
  registeredNickname?: string
  location?: string
  taskStatus?: string
}

export interface ArkmeWechatPhonePage {
  phones: ArkmeWechatPhone[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatCommonGroupFriend {
  name: string
  commonGroupCount: number
  lastSendAtMillis?: number
  sampleConversationRefs: string[]
}

export interface ArkmeWechatCommonGroupPage {
  friends: ArkmeWechatCommonGroupFriend[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatMoneyFlow {
  conversationRef?: string
  content: string
  senderName: string
  isMe: boolean
  sentAtMillis: number
}

export interface ArkmeWechatMoneyFlowPage {
  moneyFlows: ArkmeWechatMoneyFlow[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWechatLocation {
  conversationRef?: string
  conversationName: string
  entryType: string
  latitude: number
  longitude: number
  poiName?: string
  address?: string
  senderName?: string
  isMe: boolean
  sentAtMillis?: number
}

export interface ArkmeWechatLocationPage {
  locations: ArkmeWechatLocation[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeDingTalkBindNotice {
  kind: 'bound' | 'rejected'
  bindingId: string
  authVersion: number
  ownerUserId: number
  counterpartUserId: number
  messageCount: number
  earliestAt: number
  latestAt: number
  miniAppPath: string
  reason: string
}

export type ArkmeDingTalkPeerAction = 'hide' | 'unhide' | 'report_wrong_person'

export interface ArkmeDingTalkBoundStatusItem {
  bindingId: string
  targetKind: 'private_chat' | 'manual_speaker'
  status: string
  isActive: boolean
  peerHidden: boolean
  canView: boolean
  isOwner: boolean
  ownerUserId: number
  counterpartUserId: number
  targetDisplayName: string
  dingtalkChatName: string
  authVersion: number
  messageCount: number
  earliestAt: number
  latestAt: number
  noticeState: string
  upgradeReady: boolean
  upgradeCounterpartUserId: number
  upgradeCounterpartName: string
}

export interface ArkmeDingTalkBoundAttachment {
  sha256: string
  size: number
  name: string
  gap: string
  available: boolean
  pending: boolean
  reason?: string
}

export interface ArkmeDingTalkBoundMessageItem {
  mid: string
  sentAt: number
  typ: string
  sender: string
  senderSide: 'self' | 'peer' | 'neutral'
  text: string
  display: string
  replyTo?: string
  forwardCount: number
  filesAvailable: boolean
  filesPending: boolean
  attachments: ArkmeDingTalkBoundAttachment[]
}

export interface ArkmeDingTalkBoundMessagesPage {
  binding?: ArkmeDingTalkBoundStatusItem
  items: ArkmeDingTalkBoundMessageItem[]
  cursor?: string
}
