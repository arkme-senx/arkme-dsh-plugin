export type { ArkmeLinkMetadata } from '../link-metadata.js'
export type {
  ArkmeAssetLinkReference,
  ArkmeAssetLinkResolveInput,
  ArkmeResolvedAssetLink,
} from '../arkme-asset-link.js'

export type {
  ArkmeDingTalkArchiveAttachment,
  ArkmeDingTalkArchiveBatch,
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveChatsParams,
  ArkmeDingTalkArchiveContextParams,
  ArkmeDingTalkArchiveDownloadChunkResult,
  ArkmeDingTalkArchiveMessage,
  ArkmeDingTalkArchiveMessagesParams,
  ArkmeDingTalkArchivePage,
  ArkmeDingTalkArchiveState,
  ArkmeDingTalkArchiveSummary,
  ArkmeDingTalkChatKind,
} from '../dingtalk-archive-contract.js'

export type {
  ArkmeDocsLinkPreview,
  ArkmeDocsLinkTarget,
  ArkmeDocsNotification,
  ArkmeDocsNotificationPage,
  ArkmeDocsNotificationSummary,
  ArkmeDocsOpenInput,
  ArkmeDocsOpenResult,
} from '../docs-contract.js'

export type {
  ArkmeRecordingOriginKind,
  ArkmeRecordingOriginProvenance,
  ArkmeRecordingOriginSummary,
  ArkmeRecordingUploadChannel,
} from '../recording-origin-shared.js'

export type ArkmeEnvironment = 'test' | 'prod'

export const ARKME_PROVIDER_CONTRACT_VERSION = 1 as const

export const ARKME_DEFAULT_SHARE_WEBSITE = 'https://app.arkme.ai'

export interface ArkmeMessageActionCapabilities {
  copyLink: boolean
  forward: boolean
}

export interface ArkmeDshInputOrigin {
  sessionId: string
  eventSeq: number
}

export type ArkmeImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface ArkmeImageBytes {
  etag?: string
  mediaType: ArkmeImageMediaType
  bytes: number
  data: Uint8Array
}

/** Browser-safe image payload. Signed OSS URLs and credentials never cross the Provider boundary. */
export interface ArkmeImagePayload {
  mediaType: ArkmeImageMediaType
  bytes: number
  dataBase64: string
}

export type ArkmeGroupAvatarFallback =
  | { kind: 'phone_default'; colorIndex: number; label: string }
  | { kind: 'default' }

export interface ArkmeGroupAvatarSlot {
  /** Opaque Provider image reference. Missing images keep their slot and use fallback instead. */
  avatarRef?: string
  fallback?: ArkmeGroupAvatarFallback
}

/** Additive presentation data for the desktop-compatible, ordered group avatar. */
export interface ArkmeGroupAvatarPresentation {
  memberCount: number
  strategy: string
  computedAtMillis: number
  /** Server-selected member order, capped at five slots. */
  slots: ArkmeGroupAvatarSlot[]
}

export type ArkmePresenceTier = 'online' | 'push_reachable' | 'uncertain'

export type ArkmePresenceActivityBucket = 'now' | 'today' | 'recent_3d' | 'recent_15d' | 'none'

export interface ArkmeCounterpartPresence {
  tier: ArkmePresenceTier
  activityBucket: ArkmePresenceActivityBucket
}

export interface ArkmeGroupMemberPresenceBatch {
  displayMode: string
  scopeRevoked?: boolean
  items: Record<string, ArkmeCounterpartPresence>
  failedMemberRefs: string[]
}

/** Static environment data captured when a user creates a chat record. */
export interface ArkmeRecordCaptureContext {
  clientName?: string
  networkName?: string
  electric?: number
  charge?: number
}

/** Browser-safe device location saved for one record after an explicit user grant. */
export interface ArkmeRecordLocationCapture {
  latitude: number
  longitude: number
  /** Horizontal accuracy reported by the browser, in metres. */
  accuracyMeters?: number
  altitudeMeters?: number
  speedMetersPerSecond?: number
  capturedAtMillis: number
}

/** Historical read model: missing capture time must remain unknown. */
export interface ArkmeRecordLocationObservation {
  source: 'device'
  latitude: number
  longitude: number
  label?: string
  capturedAtMillis?: number
  deviceLabel?: string
  accuracyMeters?: number
}

export interface ArkmeCalendarRecordLocation {
  recordUid: string
  access: 'available' | 'restricted'
  location?: ArkmeRecordLocationObservation
}

export type ArkmeContentKind = 'image' | 'video' | 'audio' | 'file'

/** Browser-safe media metadata. `mediaRef` is opaque and resolves only through the local Provider route. */
export interface ArkmeContentBlock {
  kind: ArkmeContentKind
  mediaRef: string
  fileAssetUid?: string
  fileName: string
  mimeType: string
  size: number
  durationSec?: number
  sortOrder: number
  /** Backend media render role. 3 means a standalone chat sticker. */
  renderRole?: 1 | 3
  /** Optional lightweight sticker pack provenance attached to renderRole=3 stickers. */
  stickerMeta?: import('../sticker-pack-contract.js').ArkmeStickerMeta
  /** Original bytes, distinct from an image preview. */
  originalRef?: string
  localFileRef?: string
  imageDimensions?: { width: number; height: number }
  inlinePhotoPreview?: string
  thumbnailRef?: string
  videoVariants?: { h264Url?: string; hevcUrl?: string; posterUrl?: string }
  attachmentUid?: string
  attachmentState?: 'pending' | 'failed'
  uploadProgress?: import('../file-transfer-contract.js').ArkmeFileProgress
  /** One logical photo; the companion is not a second visible attachment. */
  dynamicPhoto?: { logicalUid: string; motionFileAssetUid?: string; motion?: Omit<ArkmeContentBlock, 'dynamicPhoto' | 'renderRole'> & { kind: 'video' } }
}

export interface ArkmeUploadedAsset {
  fileAssetUid: string
  fileName: string
  mimeType: string
  size: number
  fileKind: 1 | 2 | 3 | 4
  durationSec?: number
}

/** Explicit background-audio role. Ordinary `audio/*` assets never acquire this role implicitly. */
export interface ArkmeRichBackgroundSoundInput {
  assets: ArkmeUploadedAsset[]
  amplitudes: number[]
}

export type ArkmeBackgroundSoundEligibilityReason = 'eligible' | 'membership-required' | 'membership-unavailable'

/** Current-account server projection for the text background-sound switch. */
export interface ArkmeBackgroundSoundPreference {
  userId: number
  found: boolean
  enabled: boolean
  eligible: boolean
  memberType?: number
  eligibilityReason: ArkmeBackgroundSoundEligibilityReason
  sourceVersion?: number
  updatedAtMillis?: number
}

export interface ArkmeFileAssetDisplayItem {
  fileAssetUid: string
  fileKind?: number
  size?: number
  fileName?: string
  mimeType?: string
  previewUrl?: string
  downloadUrl?: string
  status: string
}
