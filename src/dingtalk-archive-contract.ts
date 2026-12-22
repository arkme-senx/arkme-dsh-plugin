// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

export type ArkmeDingTalkArchiveState = 'disabled' | 'empty' | 'importing' | 'ready'

export type ArkmeDingTalkChatKind = 'direct' | 'group' | 'unknown'

export interface ArkmeDingTalkArchiveBatch {
  batchId: string
  status: 'uploading' | 'completed' | 'deleting'
  digest: string
  scope: string
  cutoff: string
  gaps: number
  includeFiles: boolean
  total: number
  partCount: number
  createdAt: number
  updatedAt?: number
  received: number
  added: number
  existing: number
  placeholders: number
  files: number
  bytes: number
  verified?: number
  verifiedFiles?: number
}

export interface ArkmeDingTalkArchiveSummary {
  state: ArkmeDingTalkArchiveState
  hasArchive: boolean
  serverTime: number
  activeBatches: ArkmeDingTalkArchiveBatch[]
  completedBatches: number
  deletingBatches: number
  latestCompletedAt?: number
  latestCutoff?: string
  completedMessages: number
  completedMessagesExact: boolean
  uploadingReceived: number
  uploadingTotal: number
  uploadingAdded: number
  canReadProgressive: boolean
}

export interface ArkmeDingTalkArchiveChat {
  scope: string
  cid: string
  kind: ArkmeDingTalkChatKind
  chat: string
  count: number
  lastAt: number
  lastSender?: string
  lastSenderKey?: string
  lastText?: string
  lastTyp?: string
  lastDisplay?: 'text' | 'placeholder' | 'media'
}

export interface ArkmeDingTalkArchiveAttachment {
  sha256: string
  size: number
  name: string
  gap: string
  available: boolean
  pending: boolean
  reason?: string
}

export interface ArkmeDingTalkArchiveMessage {
  scope: string
  cid: string
  mid: string
  chat: string
  kind: ArkmeDingTalkChatKind
  sentAt: number
  typ: string
  sender: string
  senderKey?: string
  text: string
  display: 'text' | 'placeholder' | 'media'
  replyTo?: string
  thread?: string
  forwardCount?: number
  filesAvailable: boolean
  filesPending: boolean
  attachments: ArkmeDingTalkArchiveAttachment[]
}

export interface ArkmeDingTalkArchivePage<T> {
  items: T[]
  cursor?: string
  selfSenderByScope?: Record<string, string>
}

export interface ArkmeDingTalkArchiveChatsParams {
  q?: string
  kind?: ArkmeDingTalkChatKind
  includeUploading?: boolean
  cursor?: string
}

export interface ArkmeDingTalkArchiveMessagesParams {
  scope?: string
  cid?: string
  q?: string
  sender?: string
  from?: number
  to?: number
  hideNotifications?: boolean
  includeUploading?: boolean
  cursor?: string
}

export interface ArkmeDingTalkArchiveContextParams {
  scope: string
  cid: string
  around: string
  includeUploading?: boolean
}

export interface ArkmeDingTalkArchiveDownloadChunkResult {
  offset: number
  data: string
}
