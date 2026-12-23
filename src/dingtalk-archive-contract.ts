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
  /** Opaque Host MediaService ref for inline/fullscreen image preview when verified eligible. */
  previewMediaRef?: string
}

export type ArkmeDingTalkArchiveTarget =
  | { kind: 'chat'; chat: ArkmeDingTalkArchiveChat; contextAround?: string }
  | { kind: 'global-search'; query: string }

export const DINGTALK_IMAGE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024
export const DINGTALK_ARCHIVE_CHUNK_BYTES = 512 * 1024

const DINGTALK_IMAGE_EXT_MIME: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
}

const HEX_SHA256_RE = /^[0-9a-f]{64}$/

function fileExtensionLower(name: string): string {
  const trimmed = name.trim()
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot >= base.length - 1) return ''
  return base.slice(dot).toLowerCase()
}

export function dingTalkImageMimeTypeForName(name: string): string | undefined {
  const ext = fileExtensionLower(name)
  return ext === '' ? undefined : DINGTALK_IMAGE_EXT_MIME[ext]
}

/**
 * Determine whether a DingTalk archive attachment is eligible for inline/fullscreen image preview
 * on Chromium/Electron desktop (strictly excludes SVG/HTML/HEIC and oversized blobs).
 */
export function isDingTalkImageAttachmentCandidate(
  attachment: Pick<ArkmeDingTalkArchiveAttachment, 'sha256' | 'size' | 'name' | 'gap' | 'available'>,
  messageType?: string,
): boolean {
  if (!attachment.available || attachment.gap !== '' || !HEX_SHA256_RE.test(attachment.sha256)) {
    return false
  }
  if (!Number.isSafeInteger(attachment.size) || attachment.size <= 0 || attachment.size > DINGTALK_IMAGE_PREVIEW_MAX_BYTES) {
    return false
  }
  const ext = fileExtensionLower(attachment.name)
  if (ext !== '') {
    return DINGTALK_IMAGE_EXT_MIME[ext] !== undefined
  }
  return messageType === 'image'
}

/**
 * Sniff real raster image MIME type from verified bytes. Strictly rejects SVG, HTML, scripts, and unknown bytes.
 */
export function sniffDingTalkImageMimeType(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif'
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  if (bytes.length >= 12
    && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
    && bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69
    && (bytes[11] === 0x66 || bytes[11] === 0x73)) {
    return 'image/avif'
  }
  return undefined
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
