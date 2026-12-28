import type { ArkmeSourceItem } from './chat-records.js'

export type ArkmeContactIdentifierKind = 'phone' | 'arkme_id' | 'email'

/** Browser/model-safe projection returned by contact lookup. */
export interface ArkmeContactTeamSearchResult {
  name: string
  jotmoId: string
  avatar: import('../team-profile-contract.js').ArkmeTeamAvatar
  state: string
  requiresApproval: boolean
}

export interface ArkmeContactSearchResult {
  team?: ArkmeContactTeamSearchResult
  contactRef: string
  identifierKind: ArkmeContactIdentifierKind
  displayName: string
  arkmeId?: string
  avatarRef?: string
  registered: boolean
  inviteBySms: boolean
  canAdd: boolean
  isSelf: boolean
}

export interface ArkmeContactAddResult {
  state: 'ready' | 'pending'
  source: ArkmeSourceItem
}

export interface ArkmeWorldRecordItem {
  authorName: string
  headline: string
  textContent: string
  textFormat?: 'plain' | 'markdown'
  tags: string[]
  templateKind: number
  createdAtMillis: number
  publishedAtMillis: number
  imageCount: number
  videoCount: number
  voiceCount: number
  extendCount: number
}

export interface ArkmeWorldRecordList {
  items: ArkmeWorldRecordItem[]
  total: number
  hasMore: boolean
  nextOffset?: number
}

/** Browser-safe public World card. Stable IDs and signed media URLs stay inside the Provider. */
export interface ArkmeWorldAvatarFallback {
  kind: 'phone_default'
  colorIndex: number
  label: string
}

export interface ArkmeWorldExtensionShare {
  ref: string
  url: string
}

export interface ArkmeWorldMiniAppPreviewDataSource {
  scope: string
  label: string
  required: boolean
  defaultRange?: string
}

export interface ArkmeWorldMiniAppPreviewBundle {
  state: string
  kind: string
  source: string
  dominantColor: string
  hookTagline: string
  badges: string[]
  posterRef?: string
  /** Viewer-scoped signed `world.image.read` ref when poster media is sealed via WorldService. */
  posterImageRef?: string
  videoRef?: string
  clipRef?: string
  isSyntheticPreview: boolean
  liveEligible: boolean
  moderationState: string
  dataSources: ArkmeWorldMiniAppPreviewDataSource[]
}

/** Immutable display snapshot emitted after one extension version becomes public. */
export interface ArkmeWorldExtensionPublication {
  extensionId: string
  version: string
  name: string
  description: string
  artifactKind?: string
  packMode?: 'static' | 'animated' | 'mixed'
  itemCount?: number
  share?: ArkmeWorldExtensionShare
  iconRef?: string
  previewRefs: string[]
  ageRating?: string
  previewBundle?: ArkmeWorldMiniAppPreviewBundle
  visibility: 'public'
  runtimeDshRange?: string
  desktopRequired: boolean
  publishedAtMillis: number
}

export interface ArkmeWorldVideoPreview {
  previewRef?: string
  durationSeconds: number
}

export interface ArkmeWorldMusicPublication {
  title: string
  description: string
  lyricPreview: string
  coverRef?: string
  durationSeconds?: number
}

export interface ArkmeWorldThemePublication {
  name: string
  shareUrl?: string
}

export interface ArkmeWorldVideoPublication {
  title: string
  description: string
  coverRef?: string
  durationSeconds?: number
  aigcLabeled?: boolean
}

export interface ArkmeWorldFeedItem {
  teamAuthor?: { jotmoId: string; name: string }
  publisher?: { name: string; avatarRef?: string }
  memberType?: ArkmeSourceItem['peerMemberType']
  /** Account-bound private annotation target; never a public reaction/share capability. */
  localReactionTarget?: import('../reaction-contract.js').ReactionTargetRef
  recordRef: string
  /** True only for the current authenticated user's own personal World posts. */
  isSelf?: boolean
  /** Owner-only external search/AI indexing policy for this post. */
  externalIndexPolicy?: ArkmeWorldExternalIndexPolicy
  /** Owner-only current account-level external search/AI indexing default. */
  accountAllowExternalIndex?: boolean
  /** Opaque, viewer-bound reference for opening this non-self author's card. */
  authorRef?: string
  authorName: string
  avatarRef?: string
  avatarFallback?: ArkmeWorldAvatarFallback
  headline: string
  textContent: string
  textFormat?: 'plain' | 'markdown'
  tags: string[]
  templateKind: number
  createdAtMillis: number
  publishedAtMillis: number
  imageRefs: string[]
  imageCount: number
  videoCount: number
  videoPreviews?: ArkmeWorldVideoPreview[]
  voiceCount: number
  voiceDurations?: number[]
  extendCount: number
  /** True when backend explicitly returned `extend_count`; false when omitted (e.g. fail-open timeout or legacy Host). */
  extendCountKnown?: boolean
  recordType?: 'extension_publication' | 'sound_excerpt' | 'music_publication' | 'theme_publication' | 'video_publication'
  soundExcerpt?: import('../world-sound-contract.js').WorldSoundExcerpt
  soundStatus?: 'pending'|'published'|'rejected'|'withdrawn'
  extensionPublication?: ArkmeWorldExtensionPublication
  musicPublication?: ArkmeWorldMusicPublication
  themePublication?: ArkmeWorldThemePublication
  videoPublication?: ArkmeWorldVideoPublication
}

export type ArkmeWorldExternalIndexPolicy = 'inherit' | 'allow' | 'deny'

export interface ArkmeWorldExternalIndexSetting {
  allow_external_index: boolean
}

export interface ArkmeWorldRecordExternalIndexPolicyResult {
  record_uid: string
  policy: ArkmeWorldExternalIndexPolicy
  allow_external_index: boolean
}

export interface ArkmeWorldRecordExternalIndexPolicyRefResult {
  recordRef: string
  policy: ArkmeWorldExternalIndexPolicy
  allow_external_index: boolean
}

export interface ArkmeWorldRecordExternalIndexPoliciesResult {
  allow_external_index: boolean
  policies: Record<string, ArkmeWorldExternalIndexPolicy>
}

export interface ArkmeWorldShareResult {
  url: string
  title: string
  previewText: string
}

export interface ArkmeWorldFeedPage {
  nextCursor?: string
  items: ArkmeWorldFeedItem[]
  /** Present only when the query provides an exact total. */
  total?: number
  hasMore: boolean
  nextOffset?: number
}

/** Viewer-specific display label for one opaque World author reference. */
export interface ArkmeWorldAuthorLabel {
  authorRef: string
  authorName: string
  memberType?: ArkmeSourceItem['peerMemberType']
}

export interface ArkmeWorldVoiceprintAvailabilityItem {
  recordRef: string
  playable: boolean
}

export interface ArkmeWorldVoiceprintAvailability {
  items: ArkmeWorldVoiceprintAvailabilityItem[]
}

export type ArkmeWorldVoiceprintSocialRelationType =
  | 'reciprocal_expectation'
  | 'call'
  | 'world_interaction'
  | 'group_interaction'
  | 'private_chat'

/** Browser-safe relationship evidence used by the World voiceprint reminder dialog. */
export interface ArkmeWorldVoiceprintSocialRelation {
  type: ArkmeWorldVoiceprintSocialRelationType
  displayLine: string
  reasonCode: string
  reasonLabel: string
}

export interface ArkmeWorldVoiceprintSocialContext {
  relations: ArkmeWorldVoiceprintSocialRelation[]
}

/** Browser-safe generated World voice chunk. The signed Audio URL stays inside the Provider. */
export interface ArkmeWorldVoiceprintPlaybackChunk {
  mediaRef: string
  mimeType: string
  durationMillis: number
  cacheHit: boolean
  chunkIndex: number
  chunkCount: number
  chunkStartRune: number
  chunkEndRune: number
}

export interface ArkmeWorldVoiceprintInviteResult {
  sent: true
  peerDisplayName: string
  messageItemUid?: string
  expiresAtMillis: number
}

/** Browser-safe World comment or reply. Stable record IDs stay inside the Provider. */
export interface ArkmeWorldInteractionItem {
  teamAuthor?: ArkmeWorldFeedItem['teamAuthor']
  publisher?: ArkmeWorldFeedItem['publisher']
  memberType?: ArkmeSourceItem['peerMemberType']
  isSelf?: boolean
  interactionRef: string
  parentRef: string
  /** Opaque, viewer-bound reference for opening this non-self author's card. */
  authorRef?: string
  authorName: string
  avatarRef?: string
  avatarFallback?: ArkmeWorldAvatarFallback
  textContent: string
  textFormat?: 'plain' | 'markdown'
  createdAtMillis: number
  publishedAtMillis: number
  /** Public, viewer-bound media capabilities; never private original attachments. */
  imageRefs?: string[]
  imageCount: number
  videoCount: number
  voiceCount: number
  /** Known direct public reply count when reported by the backend; undefined means unknown. */
  extendCount?: number
}

export interface ArkmeWorldInteractionPage {
  items: ArkmeWorldInteractionItem[]
  total: number
  hasMore: boolean
  nextOffset?: number
}

/** One level of public replies; each parent's continuation is independently scoped. */
export interface ArkmeWorldRepliesPage {
  items: ArkmeWorldInteractionItem[]
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeWorldCommentNotificationPage {
  items: Array<ArkmeWorldInteractionItem & { unavailable: boolean; replyToComment?: boolean }>
  hasMore: boolean
  nextCursor?: string
}

/** Existing World owner records, including comments made in another person's World. */
export interface ArkmeWorldNotificationSourcePage {
  items: Array<{ recordRef: string; isComment: boolean }>
  hasMore: boolean
  nextOffset?: number
}

export interface ArkmeWorldNotificationTarget {
  root: ArkmeWorldFeedItem
  interactionRef: string
  path: ArkmeWorldInteractionItem[]
}

/** Server-owned aggregate read state for the current account's World interactions. */
export interface ArkmeWorldInteractionSummary {
  unreadCount: number
  seenThroughSequence: number
  authoritative: boolean
}

export interface ArkmeWorldInteractionCreateResult {
  interaction: ArkmeWorldInteractionItem
}

export type ArkmeWorldVisibility = 'visible' | 'pending_review' | 'rejected' | 'unknown' | 'not_published'

export const ARKME_WORLD_PUBLISH_MAX_IMAGES = 27

export const ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES = 20 * 1024 * 1024

export interface ArkmeWorldPublishResult {
  recordSaved: boolean
  recordState: 'synced' | 'pending' | 'not_saved'
  worldPublished: boolean
  visibility: ArkmeWorldVisibility
  checkStatus: number
  retryable: boolean
  error?: string
}

/** Media upload output accepted by the World image-publish boundary. */
export interface ArkmeWorldPublishFileAsset {
  fileAssetUid: string
  fileName: string
  mimeType: string
  size: number
  fileKind: 1
}

export interface ArkmeWorldPublishTextInput {
  clientMutationId: string
  textContent: string
  textFormat?: 'plain' | 'markdown'
}

export interface ArkmeWorldPublishFileAssetsInput extends ArkmeWorldPublishTextInput {
  fileAssets: ArkmeWorldPublishFileAsset[]
}

export interface ArkmeOfficialAuthorProfile {
  userId: number
  displayName: string
  avatarRef?: string
}
