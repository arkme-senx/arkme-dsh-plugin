import type { TeamRepresentationSelection } from './team-group-contract.js'

export const STICKER_META_MAX_PACK_ID_BYTES = 64
export const STICKER_META_MAX_PACK_VERSION_BYTES = 32
export const STICKER_META_MAX_STICKER_ID_BYTES = 64
export const STICKER_META_MAX_CAPTION_RUNES = 24
export const STICKER_META_MAX_CAPTION_BYTES = 96
export const STICKER_PACK_PUBLIC_PROMPT_MAX_CHARS = 2000

const utf8Encoder = new TextEncoder()

export function countUnicodeRunes(value: string): number {
  let count = 0
  for (const _ of value) count += 1
  return count
}

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length
}

export function isValidStickerCaption(value: string): boolean {
  const trimmed = value.trim()
  return countUnicodeRunes(trimmed) <= STICKER_META_MAX_CAPTION_RUNES
    && utf8ByteLength(trimmed) <= STICKER_META_MAX_CAPTION_BYTES
}

export interface ArkmeStickerMeta {
  packId: string
  packVersion?: string
  stickerId: string
  caption?: string
  isAnimated?: boolean
}

export interface StickerMetaWire {
  pack_id: string
  pack_version?: string
  sticker_id: string
  caption?: string
  is_animated: boolean
}

export interface FavoriteStickerProvenanceFields {
  stickerPackId?: string
  stickerPackVersion?: string
  stickerId?: string
  stickerCaption?: string
}

export interface FavoriteStickerProvenanceWire {
  sticker_pack_id?: string
  sticker_pack_version?: string
  sticker_id?: string
  sticker_caption?: string
}

export type CreationProvenanceModelRole =
  | 'text_plan'
  | 'image_gen'
  | 'video_gen'
  | 'music_gen'
  | 'speech'
  | (string & {})

export type CreationProvenanceBillingSource =
  | 'official_points'
  | 'user_platform_key'
  | 'user_custom_key'
  | (string & {})

export interface CreationProvenanceModelUsed {
  role: CreationProvenanceModelRole
  canonical_id: string
  display_name: string
  platform: string
  billing_source: CreationProvenanceBillingSource
}

export type StickerPackMode = 'static' | 'animated' | 'mixed'
export type StickerAnimationTier = 'none' | 'light_motion' | 'sprite_4frame' | 'i2v_loop'
export type StickerPackVisibility = 'private' | 'unlisted' | 'public'
export type StickerPackStatus =
  | 'active'
  | 'pending_review'
  | 'audit_rejected'
  | 'suspended'
  | 'revoked'
  | 'deleted'
export type StickerPackVisibilityOutcome =
  | 'full'
  | 'degraded_private'
  | 'degraded_revoked'
  | 'degraded_missing'
export type StickerPackAvailabilityStatus = 'available' | 'author_unpublished' | 'revoked'
export type StickerPackReviewStatus = 'pending_review' | 'approved' | 'rejected' | 'none'

export interface CreationProvenancePublicRecipe {
  visible: boolean
  prompt?: string
  style_tags?: string[]
  pack_mode?: StickerPackMode | (string & {})
  sticker_captions?: string[]
}

export interface CreationProvenanceDerivedFrom {
  parent_id: string
  parent_version: string
  parent_author_id: number
  parent_name_snapshot: string
  parent_icon_snapshot?: string
  root_id: string
}

/** Author-only private creation context. Must NEVER be exposed to non-authors or public UI surfaces. */
export interface CreationProvenanceOriginContext {
  source_surface?: 'mobile_arko' | 'desktop_arko' | 'desktop_dsh' | (string & {})
  conversation_id?: string
  anchor_message_id?: string
  job_uid?: string
  ref_image_asset_uids?: string[]
}

export interface CreationProvenance {
  schema_version: number
  artifact_kind: 'arkme-sticker-pack' | 'arkme-music' | 'arkme-miniapp' | (string & {})
  creator_user_id: number
  created_at: number
  models_used?: CreationProvenanceModelUsed[]
  public_recipe?: CreationProvenancePublicRecipe
  derived_from?: CreationProvenanceDerivedFrom
  origin_context?: CreationProvenanceOriginContext
}

export interface StickerPackItem {
  sticker_id: string
  item_revision: number
  sort_order: number
  caption: string
  keywords?: string[]
  is_animated: boolean
  animation_tier: StickerAnimationTier | (string & {})
  mime_type: string
  width: number
  height: number
  file_size: number
  file_asset_uid: string
  file_sha256: string
  preview_url?: string
  thumb_url?: string
  raw_no_text_asset_uid?: string
}

export interface StickerPackManifest {
  format: 'arkme-sticker-pack' | (string & {})
  format_version: number
  name: string
  description?: string
  pack_mode: StickerPackMode | (string & {})
  cover_sticker_id: string
  cover_file_asset_uid: string
  white_stroke_enabled: boolean
  caption_style_id?: string
  items: StickerPackItem[]
}

export interface StickerPackAuthorView {
  user_id: number
  nickname: string
  avatar_url?: string
}

export interface StickerWorkshopLaunchPayload {
  kind: 'sticker_pack' | (string & {})
  lane: 'thread' | (string & {})
  ref_pack_id: string
  ref_pack_name: string
  style_tags?: string[]
  public_prompt?: string
  suggested_models?: string[]
}

export interface StickerPackDetailRequest {
  pack_id: string
  pack_version?: string
}

export interface StickerPackDetailResponse {
  visibility_outcome: StickerPackVisibilityOutcome
  pack_id: string
  version?: string
  visibility?: StickerPackVisibility
  status?: StickerPackStatus
  is_author: boolean
  is_subscribed: boolean
  subscriber_count?: number
  author?: StickerPackAuthorView
  manifest?: StickerPackManifest
  creation_provenance?: CreationProvenance
  workshop_launch_payload?: StickerWorkshopLaunchPayload
}

export interface StickerPackPreviewThumb {
  sticker_id: string
  caption?: string
  is_animated: boolean
  thumb_url?: string
  preview_url?: string
  file_asset_uid: string
}

export interface StickerPackSummary {
  pack_id: string
  version?: string
  name: string
  description?: string
  visibility: StickerPackVisibility | (string & {})
  status: StickerPackStatus | (string & {})
  draft_version?: string
  draft_review_status?: StickerPackReviewStatus | (string & {})
  pack_mode?: StickerPackMode | (string & {})
  style_tags?: string[]
  sticker_count: number
  cover_sticker_id?: string
  cover_file_asset_uid?: string
  cover_thumb_url?: string
  cover_preview_url?: string
  preview_thumbs: StickerPackPreviewThumb[]
  author?: StickerPackAuthorView
  subscriber_count: number
  is_subscribed: boolean
  created_at?: number
  updated_at?: number
}

export interface StickerPackMarketListRequest {
  style_tag?: string
  pack_mode?: 'all' | 'static' | 'animated'
  sort?: 'popular' | 'latest'
  query?: string
  cursor?: string
  limit?: number
}

export interface StickerPackMarketListResponse {
  items: StickerPackSummary[]
  next_cursor?: string
  has_more: boolean
}

export interface StickerPackVisibilityUpdateRequest {
  pack_id: string
  target_version: string
  target_visibility: 'public' | 'private'
  name?: string
  description?: string
  public_recipe_visible?: boolean
  public_recipe_prompt?: string
  portrait_rights_confirmed?: boolean
}

export interface StickerPackVisibilityUpdateResponse {
  pack_id: string
  live_public_version?: string
  draft_version?: string
  visibility: 'private' | 'public' | (string & {})
  review_status: StickerPackReviewStatus | (string & {})
  review_attempt_id?: string
  rejected_sticker_ids?: string[]
  reject_reason?: string
}

export interface StickerPackSubscriptionItem {
  pack_id: string
  pack_version?: string
  availability_status: StickerPackAvailabilityStatus
  summary?: StickerPackSummary
  stickers?: StickerPackItem[]
}

export interface StickerPackSubscriptionsListResponse {
  revision: number
  items: StickerPackSubscriptionItem[]
}

export type StickerPackSubscriptionAction = 'add' | 'remove' | 'reorder'

export interface StickerPackSubscriptionMutateRequest {
  action: StickerPackSubscriptionAction
  pack_id?: string
  ordered_pack_ids?: string[]
}

export interface StickerPackSubscriptionMutateResponse {
  revision: number
  is_subscribed: boolean
  subscriber_count: number
}

export interface StickerPackAuthorListRequest {
  author_user_id: number
  cursor?: string
  limit?: number
}

export interface StickerPackAuthorListResponse {
  items: StickerPackSummary[]
  next_cursor?: string
  has_more: boolean
}

export interface StickerPackSendInput {
  sourceRef: string
  fileAssetUid: string
  fileName?: string
  mimeType?: string
  stickerMeta?: ArkmeStickerMeta
  recordUid?: string
  relationUid?: string
  sendAtMillis?: number
  representation?: TeamRepresentationSelection
}

export type StickerWorkshopStarterChipId =
  | 'same_style_my_character'
  | 'same_style_new_captions'
  | 'custom_from_scratch'

export interface StickerWorkshopStarterContext {
  mode: 'reference' | 'scratch' | 'author_edit'
  lane: 'thread'
  refPackId?: string
  refPackName?: string
  coverUrl?: string
  styleTags: string[]
  publicPrompt?: string
  suggestedModels: string[]
  promptHiddenByAuthor?: boolean
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function validateStickerProvenanceWire(
  input: FavoriteStickerProvenanceWire,
): { ok: true; value: FavoriteStickerProvenanceWire } | { ok: false; reason: string } {
  const packId = asTrimmedString(input.sticker_pack_id)
  const packVersion = asTrimmedString(input.sticker_pack_version)
  const stickerId = asTrimmedString(input.sticker_id)
  const caption = asTrimmedString(input.sticker_caption)

  if (utf8ByteLength(packId) > STICKER_META_MAX_PACK_ID_BYTES) {
    return { ok: false, reason: '贴纸套包 ID 超过 64 字节限制' }
  }
  if (utf8ByteLength(packVersion) > STICKER_META_MAX_PACK_VERSION_BYTES) {
    return { ok: false, reason: '贴纸套包版本超过 32 字节限制' }
  }
  if (utf8ByteLength(stickerId) > STICKER_META_MAX_STICKER_ID_BYTES) {
    return { ok: false, reason: '贴纸 ID 超过 64 字节限制' }
  }
  if (countUnicodeRunes(caption) > STICKER_META_MAX_CAPTION_RUNES || utf8ByteLength(caption) > STICKER_META_MAX_CAPTION_BYTES) {
    return { ok: false, reason: '贴纸配文不能超过 24 个字符且不超过 96 字节' }
  }

  return {
    ok: true,
    value: {
      ...(packId === '' ? {} : { sticker_pack_id: packId }),
      ...(packVersion === '' ? {} : { sticker_pack_version: packVersion }),
      ...(stickerId === '' ? {} : { sticker_id: stickerId }),
      ...(caption === '' ? {} : { sticker_caption: caption }),
    },
  }
}

export function normalizeStickerMeta(raw: unknown): ArkmeStickerMeta | undefined {
  const obj = asRecord(raw)
  if (obj === undefined) return undefined
  const packId = asTrimmedString(obj.pack_id ?? obj.packId)
  const packVersion = asTrimmedString(obj.pack_version ?? obj.packVersion)
  const stickerId = asTrimmedString(obj.sticker_id ?? obj.stickerId)
  const caption = asTrimmedString(obj.caption)
  const isAnimated = obj.is_animated === true || obj.isAnimated === true
  if (packId === '' && stickerId === '') return undefined
  const checked = validateStickerProvenanceWire({
    sticker_pack_id: packId,
    sticker_pack_version: packVersion,
    sticker_id: stickerId,
    sticker_caption: caption,
  })
  if (!checked.ok) return undefined
  return {
    packId: checked.value.sticker_pack_id ?? '',
    ...(checked.value.sticker_pack_version === undefined ? {} : { packVersion: checked.value.sticker_pack_version }),
    stickerId: checked.value.sticker_id ?? '',
    ...(checked.value.sticker_caption === undefined ? {} : { caption: checked.value.sticker_caption }),
    isAnimated,
  }
}

export function buildStickerMetaWire(meta: ArkmeStickerMeta | undefined): StickerMetaWire | undefined {
  if (meta === undefined) return undefined
  const packId = meta.packId.trim()
  const packVersion = meta.packVersion?.trim() ?? ''
  const stickerId = meta.stickerId.trim()
  const caption = meta.caption?.trim() ?? ''
  if (packId === '' && stickerId === '') return undefined
  const checked = validateStickerProvenanceWire({
    sticker_pack_id: packId,
    sticker_pack_version: packVersion,
    sticker_id: stickerId,
    sticker_caption: caption,
  })
  if (!checked.ok) {
    throw new Error(checked.reason)
  }
  return {
    pack_id: checked.value.sticker_pack_id ?? '',
    ...(checked.value.sticker_pack_version === undefined ? {} : { pack_version: checked.value.sticker_pack_version }),
    sticker_id: checked.value.sticker_id ?? '',
    ...(checked.value.sticker_caption === undefined ? {} : { caption: checked.value.sticker_caption }),
    is_animated: meta.isAnimated === true,
  }
}

/**
 * Enforces the frozen api-v1.yaml strict whitelist for non-author degraded responses
 * and strips origin_context / hidden prompts defensively on the client/bridge side.
 */
export function sanitizeStickerPackDetailResponse(raw: StickerPackDetailResponse): StickerPackDetailResponse {
  if (raw.visibility_outcome !== 'full') {
    return {
      visibility_outcome: raw.visibility_outcome,
      pack_id: asTrimmedString(raw.pack_id),
      is_author: false,
      is_subscribed: false,
    }
  }

  const recipeVisible = raw.creation_provenance?.public_recipe?.visible !== false
  const sanitizedProvenance: CreationProvenance | undefined = raw.creation_provenance === undefined
    ? undefined
    : (() => {
        const { origin_context: _originContext, public_recipe: rawRecipe, ...restProvenance } = raw.creation_provenance
        const sanitizedRecipe: CreationProvenancePublicRecipe | undefined = rawRecipe === undefined
          ? undefined
          : recipeVisible
            ? { ...rawRecipe }
            : (() => {
                const { prompt: _hiddenPrompt, ...recipeWithoutPrompt } = rawRecipe
                return { ...recipeWithoutPrompt, visible: false }
              })()
        return {
          ...restProvenance,
          ...(sanitizedRecipe === undefined ? {} : { public_recipe: sanitizedRecipe }),
          ...(raw.is_author && _originContext !== undefined ? { origin_context: _originContext } : {}),
        }
      })()

  const sanitizedWorkshop: StickerWorkshopLaunchPayload | undefined = raw.workshop_launch_payload === undefined
    ? undefined
    : (() => {
        const { public_prompt: rawPublicPrompt, ...restPayload } = raw.workshop_launch_payload
        const publicPrompt = recipeVisible ? asTrimmedString(rawPublicPrompt) : ''
        return {
          ...restPayload,
          ...(publicPrompt === '' ? {} : { public_prompt: publicPrompt }),
        }
      })()

  return {
    ...raw,
    ...(sanitizedProvenance === undefined ? {} : { creation_provenance: sanitizedProvenance }),
    ...(sanitizedWorkshop === undefined ? {} : { workshop_launch_payload: sanitizedWorkshop }),
  }
}

/**
 * Builds a strictly sanitized independent-thread workshop context from a sticker pack detail response.
 * Never carries origin_context, ref_image_asset_uids, or hidden/private pack metadata.
 */
export function sanitizeWorkshopLaunchPayload(
  detail?: StickerPackDetailResponse,
  options?: { authorEdit?: boolean },
): StickerWorkshopStarterContext {
  if (detail === undefined || detail.visibility_outcome !== 'full') {
    return {
      mode: 'scratch',
      lane: 'thread',
      styleTags: [],
      suggestedModels: [],
    }
  }

  const clean = sanitizeStickerPackDetailResponse(detail)
  const payload = clean.workshop_launch_payload
  const recipe = clean.creation_provenance?.public_recipe
  const recipeVisible = recipe?.visible !== false
  const promptCandidate = recipeVisible
    ? (asTrimmedString(payload?.public_prompt) || asTrimmedString(recipe?.prompt))
    : ''
  const styleTags = Array.isArray(payload?.style_tags) && payload.style_tags.length > 0
    ? payload.style_tags.map(tag => tag.trim()).filter(Boolean).slice(0, 8)
    : Array.isArray(recipe?.style_tags)
      ? recipe.style_tags.map(tag => tag.trim()).filter(Boolean).slice(0, 8)
      : []
  const suggestedModels = Array.isArray(payload?.suggested_models) && payload.suggested_models.length > 0
    ? payload.suggested_models.map(model => model.trim()).filter(Boolean)
    : (clean.creation_provenance?.models_used ?? [])
      .map(model => model.display_name?.trim() || model.canonical_id?.trim())
      .filter((value): value is string => Boolean(value))
  const coverItem = clean.manifest?.items.find(item => item.sticker_id === clean.manifest?.cover_sticker_id)
    ?? clean.manifest?.items[0]
  const coverUrl = asTrimmedString(coverItem?.thumb_url) || asTrimmedString(coverItem?.preview_url)
  const refPackId = asTrimmedString(payload?.ref_pack_id) || asTrimmedString(clean.pack_id)
  const refPackName = asTrimmedString(payload?.ref_pack_name) || asTrimmedString(clean.manifest?.name)

  return {
    mode: options?.authorEdit && clean.is_author ? 'author_edit' : 'reference',
    lane: 'thread',
    ...(refPackId === '' ? {} : { refPackId }),
    ...(refPackName === '' ? {} : { refPackName }),
    ...(coverUrl === '' ? {} : { coverUrl }),
    styleTags,
    ...(promptCandidate === '' ? {} : { publicPrompt: promptCandidate.slice(0, STICKER_PACK_PUBLIC_PROMPT_MAX_CHARS) }),
    suggestedModels: [...new Set(suggestedModels)],
    ...(recipeVisible ? {} : { promptHiddenByAuthor: true }),
  }
}
