// PARITY_SPEC: docs/feature-parity/sticker-p1-ux-closure.md, docs/feature-parity/creation-context.md (跨端对齐必读：产品红线、已下线项与统一创作上下文隐私边界)
import type { CreationContext, CreationContextMessage } from './creation-context.js'
import type { TeamRepresentationSelection } from './team-group-contract.js'

export const STICKER_META_MAX_PACK_ID_BYTES = 64
export const STICKER_META_MAX_PACK_VERSION_BYTES = 32
export const STICKER_META_MAX_STICKER_ID_BYTES = 64
export const STICKER_META_MAX_CAPTION_RUNES = 24
export const STICKER_META_MAX_CAPTION_BYTES = 96
export const STICKER_PACK_PUBLIC_PROMPT_MAX_CHARS = 2000

export const STICKER_PACK_LAUNCH_SCHEME = 'arkme-sticker-pack:'
const STICKER_PACK_LAUNCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/u
const STICKER_PACK_LAUNCH_SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u
const STICKER_PACK_LAUNCH_CANDIDATE_PATTERN = /arkme-sticker-pack:\/\/open\/[^\s<>"'`()（）【】[\]，。！？；：、“”‘’]+/giu
const STICKER_PACK_LAUNCH_TRAILING_PUNCT_PATTERN = /[.,!?;:]+$/u

export function compareStickerPackSemver(left: string, right: string): number | undefined {
  const leftMatch = STICKER_PACK_LAUNCH_SEMVER_PATTERN.exec(left.trim())
  const rightMatch = STICKER_PACK_LAUNCH_SEMVER_PATTERN.exec(right.trim())
  if (leftMatch === null || rightMatch === null) return undefined

  for (let idx = 1; idx <= 3; idx += 1) {
    const a = Number.parseInt(leftMatch[idx]!, 10)
    const b = Number.parseInt(rightMatch[idx]!, 10)
    if (a !== b) return a < b ? -1 : 1
  }

  const leftPre = leftMatch[4]
  const rightPre = rightMatch[4]
  if (leftPre === undefined && rightPre === undefined) return 0
  if (leftPre === undefined) return 1
  if (rightPre === undefined) return -1

  const leftIds = leftPre.split('.')
  const rightIds = rightPre.split('.')
  const minLen = Math.min(leftIds.length, rightIds.length)
  for (let i = 0; i < minLen; i += 1) {
    const a = leftIds[i]!
    const b = rightIds[i]!
    if (a === b) continue
    const aNum = /^(?:0|[1-9]\d*)$/u.test(a)
    const bNum = /^(?:0|[1-9]\d*)$/u.test(b)
    if (aNum && bNum) {
      const av = Number.parseInt(a, 10)
      const bv = Number.parseInt(b, 10)
      return av < bv ? -1 : 1
    }
    if (aNum !== bNum) return aNum ? -1 : 1
    return a < b ? -1 : 1
  }
  if (leftIds.length === rightIds.length) return 0
  return leftIds.length < rightIds.length ? -1 : 1
}

export function pickNewerStickerPackVersion(
  currentVersion: string | undefined,
  candidateVersion: string | undefined,
): string | undefined {
  const current = typeof currentVersion === 'string' ? currentVersion.trim() : ''
  const candidate = typeof candidateVersion === 'string' ? candidateVersion.trim() : ''
  if (candidate === '') return current === '' ? undefined : current
  if (current === '') return candidate
  const cmp = compareStickerPackSemver(candidate, current)
  if (cmp !== undefined) return cmp > 0 ? candidate : current
  // If current is not valid SemVer but candidate is, upgrade to the valid SemVer; otherwise keep current.
  if (STICKER_PACK_LAUNCH_SEMVER_PATTERN.test(candidate) && !STICKER_PACK_LAUNCH_SEMVER_PATTERN.test(current)) {
    return candidate
  }
  return current
}

export interface StickerPackLaunchRef {
  packId: string
  packVersion?: string
  rawUrl: string
}

export function parseStickerPackLaunchUrl(rawUrl: string): StickerPackLaunchRef | undefined {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (trimmed === '' || !/^arkme-sticker-pack:\/\/open\//iu.test(trimmed)) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol.toLowerCase() !== STICKER_PACK_LAUNCH_SCHEME) return undefined
  if (parsed.hostname.toLowerCase() !== 'open') return undefined
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return undefined

  const rawPath = parsed.pathname.replace(/^\//u, '').replace(/\/$/u, '')
  if (rawPath === '' || rawPath.includes('/') || rawPath.includes('..')) return undefined
  if (!STICKER_PACK_LAUNCH_ID_PATTERN.test(rawPath)) return undefined

  let hasVersionParam = false
  let rawVersionValue: string | undefined
  if (parsed.search.length > 1) {
    let foundV: string | undefined
    let foundVersion: string | undefined
    for (const part of parsed.search.slice(1).split('&')) {
      if (part === '') continue
      const eqIdx = part.indexOf('=')
      const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx)
      const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1)
      let key: string
      let val: string
      try {
        key = decodeURIComponent(rawKey)
        val = decodeURIComponent(rawVal)
      } catch {
        return undefined
      }
      if (key === 'v' && foundV === undefined) foundV = val
      else if (key === 'version' && foundVersion === undefined) foundVersion = val
    }
    if (foundV !== undefined) {
      hasVersionParam = true
      rawVersionValue = foundV
    } else if (foundVersion !== undefined) {
      hasVersionParam = true
      rawVersionValue = foundVersion
    }
  }

  let packVersion: string | undefined
  if (hasVersionParam) {
    const versionParam = rawVersionValue?.trim() ?? ''
    if (versionParam === '' || utf8ByteLength(versionParam) > STICKER_META_MAX_PACK_VERSION_BYTES) return undefined
    if (!STICKER_PACK_LAUNCH_SEMVER_PATTERN.test(versionParam)) return undefined
    packVersion = versionParam
  }

  const canonicalUrl = `arkme-sticker-pack://open/${rawPath}${packVersion === undefined ? '' : `?v=${encodeURIComponent(packVersion)}`}`
  return {
    packId: rawPath,
    ...(packVersion === undefined ? {} : { packVersion }),
    rawUrl: canonicalUrl,
  }
}

export function extractStickerPackLaunchRefs(text: string, limit = 4): StickerPackLaunchRef[] {
  if (typeof text !== 'string' || text === '') return []
  const maxRefs = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 4
  if (maxRefs === 0) return []

  const results: StickerPackLaunchRef[] = []
  const indexByPackId = new Map<string, number>()

  for (const match of text.matchAll(STICKER_PACK_LAUNCH_CANDIDATE_PATTERN)) {
    const candidate = match[0].replace(STICKER_PACK_LAUNCH_TRAILING_PUNCT_PATTERN, '')
    const parsed = parseStickerPackLaunchUrl(candidate)
    if (parsed === undefined) continue
    const existingIndex = indexByPackId.get(parsed.packId)
    if (existingIndex !== undefined) {
      if (results[existingIndex]!.packVersion === undefined && parsed.packVersion !== undefined) {
        results[existingIndex] = parsed
      }
      continue
    }
    if (results.length >= maxRefs) continue
    indexByPackId.set(parsed.packId, results.length)
    results.push(parsed)
  }

  return results
}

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
export type UpgradeableStickerAnimationTier = Exclude<StickerAnimationTier, 'none'>

export interface StickerAnimationTierMeta {
  tier: UpgradeableStickerAnimationTier
  /** Concise tier badge shown on animated stickers / detail modal. */
  label: string
  /** Concise cost & latency hint for badges and tooltips. */
  costHint: string
  /** Full option title in the single-item upgrade-to-animated chooser. */
  upgradeTitle: string
  /** Detailed cost & recommendation hint in the chooser. */
  upgradeSummary: string
  recommended: boolean
}

export const STICKER_ANIMATION_TIERS: readonly StickerAnimationTierMeta[] = [
  {
    tier: 'light_motion',
    label: '轻量动效',
    costHint: '免点数 · 约2秒',
    upgradeTitle: '轻量微动效',
    upgradeSummary: '推荐 · 免点数 · 约 2 秒',
    recommended: true,
  },
  {
    tier: 'sprite_4frame',
    label: '4帧手绘',
    costHint: '1张生图点数',
    upgradeTitle: '4 帧手绘动画',
    upgradeSummary: '1 张生图点数',
    recommended: false,
  },
  {
    tier: 'i2v_loop',
    label: 'AI动态',
    costHint: '图生视频点数',
    upgradeTitle: 'AI 电影级循环',
    upgradeSummary: '图生视频点数',
    recommended: false,
  },
] as const

const STICKER_ANIMATION_TIER_MAP: Readonly<Record<UpgradeableStickerAnimationTier, StickerAnimationTierMeta>> = {
  light_motion: STICKER_ANIMATION_TIERS[0]!,
  sprite_4frame: STICKER_ANIMATION_TIERS[1]!,
  i2v_loop: STICKER_ANIMATION_TIERS[2]!,
}

export function isUpgradeableStickerAnimationTier(
  tier: string | undefined,
): tier is UpgradeableStickerAnimationTier {
  return tier === 'light_motion' || tier === 'sprite_4frame' || tier === 'i2v_loop'
}

export function getStickerAnimationTierMeta(
  tier: string | undefined,
): StickerAnimationTierMeta | undefined {
  const normalized = typeof tier === 'string' ? tier.trim() : ''
  if (!isUpgradeableStickerAnimationTier(normalized)) return undefined
  return STICKER_ANIMATION_TIER_MAP[normalized]
}

export function getStickerAnimationTierLabel(tier: string | undefined): string | undefined {
  return getStickerAnimationTierMeta(tier)?.label
}

export function getStickerAnimationTierCostHint(tier: string | undefined): string | undefined {
  return getStickerAnimationTierMeta(tier)?.costHint
}

export function getStickerPackDraftReviewStatusLabel(status: string | undefined): string {
  const normalized = typeof status === 'string' ? status.trim() : ''
  if (normalized === 'pending_review') return '审核中'
  if (normalized === 'rejected') return '审核未通过'
  if (normalized === 'approved') return '已过审'
  return '待提审'
}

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
  creation_context?: CreationContext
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
  live_public_version?: string
  draft_version?: string
  draft_review_status?: StickerPackReviewStatus | (string & {})
  visibility?: StickerPackVisibility
  status?: StickerPackStatus
  is_author: boolean
  is_subscribed: boolean
  subscriber_count?: number
  author?: StickerPackAuthorView
  manifest?: StickerPackManifest
  creation_provenance?: CreationProvenance
  creation_context?: CreationContext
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
  publisher_type?: 'person' | 'team' | string
  publisher_team_id?: number
  publisher_team_name?: string
  subscriber_count: number
  is_subscribed: boolean
  created_at?: number
  updated_at?: number
  public_published_at?: number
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
  show_creation_context?: boolean
  selected_context_message_ids?: string[]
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

export interface StickerPackDerivativesListRequest {
  parentPackId: string
  cursor?: string
  limit?: number
}

export interface StickerPackDerivativesListResponse {
  parentPackId: string
  items: StickerPackSummary[]
  nextCursor?: string
  hasMore: boolean
  totalCount: number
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
  speakAsPersonal?: boolean
}

export type StickerWorkshopAuthorEditChipId =
  | 'author_add_four_stickers'
  | 'author_upgrade_static_to_animated'
  | 'author_edit_caption_or_redraw'

export type StickerWorkshopStarterChipId =
  | 'same_style_my_character'
  | 'same_style_new_captions'
  | 'custom_from_scratch'
  | StickerWorkshopAuthorEditChipId

export interface StickerWorkshopUpgradeTarget {
  packId: string
  stickerId: string
  caption?: string
  animationTier: UpgradeableStickerAnimationTier
}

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
  /** Visibility of the pack being edited in author_edit mode, used for isolated-draft reassurance. */
  refPackVisibility?: StickerPackVisibility
  /** Structured single-item upgrade-to-animated target (author_edit mode only). */
  upgradeTarget?: StickerWorkshopUpgradeTarget
  /** Optional deterministic prefilled starter prompt for workshop composer. */
  initialPrompt?: string
}

export interface SanitizeWorkshopLaunchOptions {
  authorEdit?: boolean
  upgradeItem?: {
    stickerId: string
    caption?: string
    animationTier: UpgradeableStickerAnimationTier
  }
}

export function buildStickerUpgradeStarterPrompt(
  target: StickerWorkshopUpgradeTarget,
  packName?: string,
): string {
  const meta = getStickerAnimationTierMeta(target.animationTier)
  const packLabel = asTrimmedString(packName) !== ''
    ? `《${asTrimmedString(packName)}》`
    : `（pack_id=${target.packId}）`
  const captionText = asTrimmedString(target.caption)
  const stickerLabel = captionText !== ''
    ? `「${captionText}」（sticker_id=${target.stickerId}）`
    : `${target.stickerId}（sticker_id=${target.stickerId}）`
  const tierLabel = meta !== undefined
    ? `【${meta.upgradeTitle}】（animation_tier=${meta.tier}，${meta.costHint}）`
    : `（animation_tier=${target.animationTier}）`
  return `请把表情包${packLabel}里的静态表情${stickerLabel}升级为动态表情，动效档位选择${tierLabel}，保持原有角色、画风与配文不变。`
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
 * Projects CreationContext strictly according to viewer ownership.
 * Non-authors NEVER receive source_surface, conversation_id, message_id,
 * extraction_status, extracted_at_ms, or unselected/hidden messages.
 */
export function sanitizeCreationContextForViewer(
  raw: CreationContext | undefined,
  isAuthor: boolean,
): CreationContext | undefined {
  if (raw === undefined || raw === null || typeof raw !== 'object') return undefined
  const schemaVersion = typeof raw.schema_version === 'number' && Number.isFinite(raw.schema_version) && raw.schema_version > 0
    ? Math.trunc(raw.schema_version)
    : 1
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : []
  if (isAuthor) {
    const messages: CreationContextMessage[] = rawMessages
      .filter((m): m is CreationContextMessage => m !== null && typeof m === 'object' && typeof m.content === 'string' && m.content.trim() !== '')
      .map(m => ({
        ...(typeof m.message_id === 'string' && m.message_id.trim() !== '' ? { message_id: m.message_id.trim() } : {}),
        sent_at_ms: typeof m.sent_at_ms === 'number' && Number.isFinite(m.sent_at_ms) ? Math.trunc(m.sent_at_ms) : 0,
        content: m.content.trim(),
        ...(typeof m.intent_kind === 'string' && m.intent_kind.trim() !== '' ? { intent_kind: m.intent_kind.trim() } : {}),
        selected: m.selected === true,
      }))
    return {
      schema_version: schemaVersion,
      ...(typeof raw.extraction_status === 'string' && raw.extraction_status.trim() !== '' ? { extraction_status: raw.extraction_status.trim() } : {}),
      ...(typeof raw.source_surface === 'string' && raw.source_surface.trim() !== '' ? { source_surface: raw.source_surface.trim() } : {}),
      ...(typeof raw.conversation_id === 'string' && raw.conversation_id.trim() !== '' ? { conversation_id: raw.conversation_id.trim() } : {}),
      show_public: raw.show_public === true,
      messages,
      ...(typeof raw.extracted_at_ms === 'number' && Number.isFinite(raw.extracted_at_ms) && raw.extracted_at_ms > 0
        ? { extracted_at_ms: Math.trunc(raw.extracted_at_ms) }
        : {}),
    }
  }
  if (raw.show_public !== true) {
    return {
      schema_version: schemaVersion,
      show_public: false,
      messages: [],
    }
  }
  const publicMessages: CreationContextMessage[] = rawMessages
    .filter((m): m is CreationContextMessage => m !== null && typeof m === 'object' && m.selected === true && typeof m.content === 'string' && m.content.trim() !== '')
    .map(m => ({
      sent_at_ms: typeof m.sent_at_ms === 'number' && Number.isFinite(m.sent_at_ms) ? Math.trunc(m.sent_at_ms) : 0,
      content: m.content.trim(),
      ...(typeof m.intent_kind === 'string' && m.intent_kind.trim() !== '' ? { intent_kind: m.intent_kind.trim() } : {}),
      selected: true,
    }))
  if (publicMessages.length === 0) {
    return {
      schema_version: schemaVersion,
      show_public: false,
      messages: [],
    }
  }
  return {
    schema_version: schemaVersion,
    show_public: true,
    messages: publicMessages,
  }
}

/**
 * Enforces the frozen api-v1.yaml strict whitelist for non-author degraded responses
 * and strips origin_context / hidden prompts / private creation_context fields defensively on the client/bridge side.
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

  const rawCreationContext = raw.creation_context ?? raw.creation_provenance?.creation_context
  const sanitizedCreationContext = sanitizeCreationContextForViewer(rawCreationContext, raw.is_author === true)
  const hasStructuredCreationContext = sanitizedCreationContext !== undefined
  const creationContextHidesPrompt = hasStructuredCreationContext && sanitizedCreationContext.show_public === false
  const structuredPublicPrompt = hasStructuredCreationContext && sanitizedCreationContext.show_public
    ? sanitizedCreationContext.messages
      .filter(msg => msg.selected && msg.content.trim() !== '')
      .map(msg => msg.content.trim())
      .join('\n')
    : ''
  const recipeVisible = !creationContextHidesPrompt && raw.creation_provenance?.public_recipe?.visible !== false
  const sanitizedProvenance: CreationProvenance | undefined = raw.creation_provenance === undefined
    ? undefined
    : (() => {
        const {
          origin_context: _originContext,
          public_recipe: rawRecipe,
          creation_context: _rawProvCreationContext,
          ...restProvenance
        } = raw.creation_provenance
        const sanitizedRecipe: CreationProvenancePublicRecipe | undefined = rawRecipe === undefined
          ? undefined
          : !recipeVisible
            ? (() => {
                const { prompt: _hiddenPrompt, ...recipeWithoutPrompt } = rawRecipe
                return { ...recipeWithoutPrompt, visible: false }
              })()
            : hasStructuredCreationContext
              ? (() => {
                  const { prompt: _legacyPrompt, ...recipeWithoutPrompt } = rawRecipe
                  return {
                    ...recipeWithoutPrompt,
                    ...(structuredPublicPrompt === '' ? {} : { prompt: structuredPublicPrompt }),
                  }
                })()
              : { ...rawRecipe }
        return {
          ...restProvenance,
          ...(sanitizedRecipe === undefined ? {} : { public_recipe: sanitizedRecipe }),
          ...(sanitizedCreationContext === undefined ? {} : { creation_context: sanitizedCreationContext }),
          ...(raw.is_author && _originContext !== undefined ? { origin_context: _originContext } : {}),
        }
      })()

  const sanitizedWorkshop: StickerWorkshopLaunchPayload | undefined = raw.workshop_launch_payload === undefined
    ? undefined
    : (() => {
        const { public_prompt: rawPublicPrompt, ...restPayload } = raw.workshop_launch_payload
        const publicPrompt = !recipeVisible
          ? ''
          : hasStructuredCreationContext
            ? structuredPublicPrompt
            : asTrimmedString(rawPublicPrompt)
        return {
          ...restPayload,
          ...(publicPrompt === '' ? {} : { public_prompt: publicPrompt }),
        }
      })()

  const rawWithAliases = raw as StickerPackDetailResponse & {
    draftVersion?: unknown
    draftReviewStatus?: unknown
    livePublicVersion?: unknown
  }
  const {
    draft_version: rawDraftVersion,
    draft_review_status: rawDraftReviewStatus,
    live_public_version: rawLivePublicVersion,
    draftVersion: rawDraftVersionCamel,
    draftReviewStatus: rawDraftReviewStatusCamel,
    livePublicVersion: rawLivePublicVersionCamel,
    creation_context: _droppedRawCreationContext,
    ...restRaw
  } = rawWithAliases

  const draftVersion = asTrimmedString(rawDraftVersion ?? rawDraftVersionCamel)
  const draftReviewStatus = asTrimmedString(rawDraftReviewStatus ?? rawDraftReviewStatusCamel)
  const livePublicVersion = asTrimmedString(rawLivePublicVersion ?? rawLivePublicVersionCamel)

  return {
    ...restRaw,
    ...(livePublicVersion === '' ? {} : { live_public_version: livePublicVersion }),
    // Draft metadata is strictly author-only; strip defensively for non-authors.
    ...(raw.is_author && draftVersion !== '' ? { draft_version: draftVersion } : {}),
    ...(raw.is_author && draftReviewStatus !== ''
      ? { draft_review_status: draftReviewStatus as StickerPackReviewStatus }
      : {}),
    ...(sanitizedProvenance === undefined ? {} : { creation_provenance: sanitizedProvenance }),
    ...(sanitizedCreationContext === undefined ? {} : { creation_context: sanitizedCreationContext }),
    ...(sanitizedWorkshop === undefined ? {} : { workshop_launch_payload: sanitizedWorkshop }),
  }
}

/**
 * Builds a strictly sanitized independent-thread workshop context from a sticker pack detail response.
 * Never carries origin_context, ref_image_asset_uids, or hidden/private pack metadata.
 */
export function sanitizeWorkshopLaunchPayload(
  detail?: StickerPackDetailResponse,
  options?: SanitizeWorkshopLaunchOptions,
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
  const creationContext = clean.creation_context ?? clean.creation_provenance?.creation_context
  const hasStructuredContext = creationContext !== undefined
  const creationContextHidden = hasStructuredContext && creationContext.show_public === false
  const recipeVisible = !creationContextHidden && recipe?.visible !== false
  const contextPromptJoined = hasStructuredContext && creationContext.show_public
    ? creationContext.messages
      .filter(msg => msg.selected && msg.content.trim() !== '')
      .map(msg => msg.content.trim())
      .join('\n')
    : ''
  const promptCandidate = !recipeVisible
    ? ''
    : hasStructuredContext
      ? contextPromptJoined
      : (asTrimmedString(payload?.public_prompt) || asTrimmedString(recipe?.prompt))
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
  const isAuthorEdit = options?.authorEdit === true && clean.is_author === true

  let upgradeTarget: StickerWorkshopUpgradeTarget | undefined
  let initialPrompt: string | undefined
  if (isAuthorEdit && options?.upgradeItem !== undefined && refPackId !== '') {
    const stickerId = asTrimmedString(options.upgradeItem.stickerId)
    const animationTier = options.upgradeItem.animationTier
    if (stickerId !== '' && isUpgradeableStickerAnimationTier(animationTier)) {
      const caption = asTrimmedString(options.upgradeItem.caption)
      upgradeTarget = {
        packId: refPackId,
        stickerId,
        ...(caption === '' ? {} : { caption }),
        animationTier,
      }
      initialPrompt = buildStickerUpgradeStarterPrompt(upgradeTarget, refPackName)
    }
  }

  return {
    mode: isAuthorEdit ? 'author_edit' : 'reference',
    lane: 'thread',
    ...(refPackId === '' ? {} : { refPackId }),
    ...(refPackName === '' ? {} : { refPackName }),
    ...(coverUrl === '' ? {} : { coverUrl }),
    styleTags,
    ...(promptCandidate === '' ? {} : { publicPrompt: promptCandidate.slice(0, STICKER_PACK_PUBLIC_PROMPT_MAX_CHARS) }),
    suggestedModels: [...new Set(suggestedModels)],
    ...(recipeVisible ? {} : { promptHiddenByAuthor: true }),
    ...(isAuthorEdit && clean.visibility !== undefined ? { refPackVisibility: clean.visibility } : {}),
    ...(upgradeTarget === undefined ? {} : { upgradeTarget }),
    ...(initialPrompt === undefined ? {} : { initialPrompt }),
  }
}

export const STICKER_WORKSHOP_JOB_SCHEME = 'arkme:'
export const STICKER_WORKSHOP_JOB_DEFAULT_VISIBLE_LIMIT = 4
export const STICKER_WORKSHOP_JOB_MAX_UNIQUE_REFS = 50
const STICKER_WORKSHOP_JOB_HOST = 'sticker-workshop'
const STICKER_WORKSHOP_JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/u
const STICKER_WORKSHOP_JOB_COUNT_PATTERN = /^[1-9]\d{0,2}$/u
const STICKER_WORKSHOP_JOB_MAX_EXPECTED_COUNT = 100
const STICKER_WORKSHOP_JOB_TRAILING_PUNCT_PATTERN = /[.,!?;:]+$/u
const STICKER_WORKSHOP_JOB_TOKEN_PATTERN = /\[([^\]\r\n]*)\]\(\s*(arkme:\/\/sticker-workshop\/job\/[^\s<>"'`()（）【】[\]，。！？；：、“”‘’]+)\s*\)|<\s*(arkme:\/\/sticker-workshop\/job\/[^\s<>"'`()（）【】[\]，。！？；：、“”‘’]+)\s*>|(arkme:\/\/sticker-workshop\/job\/[^\s<>"'`()（）【】[\]，。！？；：、“”‘’]+)/giu

export interface StickerWorkshopJobReference {
  jobId: string
  label?: string
  expectedCount?: number
  rawUrl: string
}

export type StickerWorkshopJobStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'generating'
  | 'processing'
  | 'ready'
  | 'partial_ready'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'cancelled'
  | (string & {})

export type StickerWorkshopPublishStatus =
  | 'none'
  | 'pending'
  | 'publishing'
  | 'succeeded'
  | 'failed'
  | (string & {})

export interface StickerWorkshopJobItem {
  sticker_id?: string
  item_id?: string
  index?: number
  sort_order?: number
  caption?: string
  status?: string
  is_animated?: boolean
  animation_tier?: StickerAnimationTier | (string & {})
  thumb_url?: string
  preview_url?: string
  image_url?: string
  file_asset_uid?: string
  error_message?: string
}

export interface StickerWorkshopJobQueryRequest {
  job_uid: string
}

export interface StickerWorkshopJobQueryResponse {
  job_uid: string
  pack_name?: string
  status: StickerWorkshopJobStatus
  pack_mode?: StickerPackMode | (string & {})
  pack_id?: string
  published_version?: string
  publish_status?: StickerWorkshopPublishStatus
  has_pending_regenerations?: boolean
  is_preview_draft?: boolean
  total_count?: number
  completed_count?: number
  ready_count?: number
  failed_count?: number
  base_item_count?: number
  base_items?: StickerWorkshopJobItem[]
  items?: StickerWorkshopJobItem[]
  error_message?: string
}

export function isValidStickerWorkshopJobId(value: string): boolean {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed !== '' && !trimmed.includes('..') && STICKER_WORKSHOP_JOB_ID_PATTERN.test(trimmed)
}

export function parseStickerWorkshopJobUrl(rawUrl: string): StickerWorkshopJobReference | undefined {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (trimmed === '' || !/^arkme:\/\/sticker-workshop\/job\//iu.test(trimmed)) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol.toLowerCase() !== STICKER_WORKSHOP_JOB_SCHEME) return undefined
  if (parsed.hostname.toLowerCase() !== STICKER_WORKSHOP_JOB_HOST) return undefined
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return undefined

  const pathMatch = /^\/job\/([^/]+)\/?$/iu.exec(parsed.pathname)
  if (pathMatch === null) return undefined
  const rawJobId = pathMatch[1] ?? ''
  if (!isValidStickerWorkshopJobId(rawJobId)) return undefined

  let expectedCount: number | undefined
  if (parsed.search.length > 1) {
    let foundCount: string | undefined
    for (const part of parsed.search.slice(1).split('&')) {
      if (part === '') continue
      const eqIdx = part.indexOf('=')
      const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx)
      const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1)
      let key: string
      let val: string
      try {
        key = decodeURIComponent(rawKey)
        val = decodeURIComponent(rawVal)
      } catch {
        return undefined
      }
      if (key === 'count' && foundCount === undefined) foundCount = val
    }
    if (foundCount !== undefined) {
      const cleanCount = foundCount.trim()
      if (STICKER_WORKSHOP_JOB_COUNT_PATTERN.test(cleanCount)) {
        const parsedCount = Number.parseInt(cleanCount, 10)
        if (parsedCount >= 1 && parsedCount <= STICKER_WORKSHOP_JOB_MAX_EXPECTED_COUNT) {
          expectedCount = parsedCount
        }
      }
    }
  }

  const canonicalUrl = `arkme://sticker-workshop/job/${rawJobId}${expectedCount === undefined ? '' : `?count=${String(expectedCount)}`}`
  return {
    jobId: rawJobId,
    ...(expectedCount === undefined ? {} : { expectedCount }),
    rawUrl: canonicalUrl,
  }
}

export function extractStickerWorkshopJobRefs(
  text: string,
  limit = STICKER_WORKSHOP_JOB_MAX_UNIQUE_REFS,
): StickerWorkshopJobReference[] {
  if (typeof text !== 'string' || text === '') return []
  if (!text.toLowerCase().includes('arkme://sticker-workshop/job/')) return []
  const maxRefs = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : STICKER_WORKSHOP_JOB_MAX_UNIQUE_REFS
  if (maxRefs === 0) return []

  const results: StickerWorkshopJobReference[] = []
  const indexByJobId = new Map<string, number>()

  for (const match of text.matchAll(STICKER_WORKSHOP_JOB_TOKEN_PATTERN)) {
    const rawLabel = match[1]
    const mdUrl = match[2]
    const angleUrl = match[3]
    const bareUrl = match[4]
    const rawCandidate = mdUrl ?? angleUrl ?? bareUrl ?? ''
    const candidate = bareUrl !== undefined
      ? rawCandidate.replace(STICKER_WORKSHOP_JOB_TRAILING_PUNCT_PATTERN, '')
      : rawCandidate
    const parsed = parseStickerWorkshopJobUrl(candidate)
    if (parsed === undefined) continue
    const cleanLabel = typeof rawLabel === 'string' ? rawLabel.trim() : ''
    const ref: StickerWorkshopJobReference = {
      ...parsed,
      ...(cleanLabel === '' ? {} : { label: cleanLabel }),
    }
    const existingIndex = indexByJobId.get(ref.jobId)
    if (existingIndex !== undefined) {
      const existing = results[existingIndex]!
      const mergedLabel = existing.label ?? ref.label
      const mergedExpectedCount = existing.expectedCount ?? ref.expectedCount
      const mergedRawUrl = existing.expectedCount === undefined && ref.expectedCount !== undefined
        ? ref.rawUrl
        : existing.rawUrl
      results[existingIndex] = {
        jobId: existing.jobId,
        ...(mergedLabel === undefined ? {} : { label: mergedLabel }),
        ...(mergedExpectedCount === undefined ? {} : { expectedCount: mergedExpectedCount }),
        rawUrl: mergedRawUrl,
      }
      continue
    }
    if (results.length >= maxRefs) continue
    indexByJobId.set(ref.jobId, results.length)
    results.push(ref)
  }

  return results
}

export function stripStickerWorkshopJobMarkers(
  text: string,
  maxUniqueJobs = STICKER_WORKSHOP_JOB_MAX_UNIQUE_REFS,
): string {
  if (typeof text !== 'string' || text === '') return ''
  if (!text.toLowerCase().includes('arkme://sticker-workshop/job/')) return text
  const maxJobs = Number.isFinite(maxUniqueJobs) ? Math.max(0, Math.trunc(maxUniqueJobs)) : STICKER_WORKSHOP_JOB_MAX_UNIQUE_REFS
  if (maxJobs === 0) return text

  const lines = text.split('\n')
  const outLines: string[] = []
  const strippedJobIds = new Set<string>()
  let strippedAny = false

  for (const line of lines) {
    if (!line.toLowerCase().includes('arkme://sticker-workshop/job/')) {
      outLines.push(line)
      continue
    }
    let strippedOnLine = false
    const replaced = line.replace(
      STICKER_WORKSHOP_JOB_TOKEN_PATTERN,
      (fullMatch, _mdLabel: string | undefined, mdUrl: string | undefined, angleUrl: string | undefined, bareUrl: string | undefined) => {
        const rawCandidate = mdUrl ?? angleUrl ?? bareUrl ?? ''
        const trailingMatch = bareUrl !== undefined ? STICKER_WORKSHOP_JOB_TRAILING_PUNCT_PATTERN.exec(rawCandidate) : null
        const trailingPunct = trailingMatch?.[0] ?? ''
        const candidate = trailingPunct !== '' ? rawCandidate.slice(0, -trailingPunct.length) : rawCandidate
        const parsed = parseStickerWorkshopJobUrl(candidate)
        if (parsed === undefined) return fullMatch
        if (!strippedJobIds.has(parsed.jobId)) {
          if (strippedJobIds.size >= maxJobs) return fullMatch
          strippedJobIds.add(parsed.jobId)
        }
        strippedOnLine = true
        strippedAny = true
        return trailingPunct
      },
    )
    if (!strippedOnLine) {
      outLines.push(line)
      continue
    }
    const normalized = replaced
      .replace(/[ \t]{2,}/gu, ' ')
      .replace(/[ \t]+([.,!?;:，。！？；：])/gu, '$1')
      .trim()
    if (normalized !== '' && !/^[-*+]$/u.test(normalized)) {
      outLines.push(normalized)
    }
  }

  if (!strippedAny) return text
  return outLines.join('\n').replace(/\n{3,}/gu, '\n\n').trim()
}

function normalizeStickerWorkshopJobItems(rawList: unknown): StickerWorkshopJobItem[] {
  if (!Array.isArray(rawList)) return []
  const items: StickerWorkshopJobItem[] = []
  for (const entry of rawList) {
    const row = asRecord(entry)
    if (row === undefined) continue
    const stickerId = asTrimmedString(row.sticker_id ?? row.stickerId)
    const itemId = asTrimmedString(row.item_id ?? row.itemId)
    const caption = asTrimmedString(row.caption)
    const itemStatus = asTrimmedString(row.status).toLowerCase()
    const animationTier = asTrimmedString(row.animation_tier ?? row.animationTier)
    const thumbUrl = asTrimmedString(row.thumb_url ?? row.thumbUrl)
    const previewUrl = asTrimmedString(row.preview_url ?? row.previewUrl)
    const imageUrl = asTrimmedString(row.image_url ?? row.imageUrl)
    const fileAssetUid = asTrimmedString(row.file_asset_uid ?? row.fileAssetUid)
    const itemError = asTrimmedString(row.error_message ?? row.errorMessage)
    const indexVal = typeof row.index === 'number' && Number.isFinite(row.index) ? Math.trunc(row.index) : undefined
    const sortOrderVal = typeof row.sort_order === 'number' && Number.isFinite(row.sort_order)
      ? Math.trunc(row.sort_order)
      : typeof row.sortOrder === 'number' && Number.isFinite(row.sortOrder)
        ? Math.trunc(row.sortOrder)
        : undefined
    const isAnimated = typeof row.is_animated === 'boolean'
      ? row.is_animated
      : typeof row.isAnimated === 'boolean'
        ? row.isAnimated
        : undefined
    items.push({
      ...(stickerId === '' ? {} : { sticker_id: stickerId }),
      ...(itemId === '' ? {} : { item_id: itemId }),
      ...(indexVal === undefined ? {} : { index: indexVal }),
      ...(sortOrderVal === undefined ? {} : { sort_order: sortOrderVal }),
      ...(caption === '' ? {} : { caption }),
      ...(itemStatus === '' ? {} : { status: itemStatus }),
      ...(isAnimated === undefined ? {} : { is_animated: isAnimated }),
      ...(animationTier === '' ? {} : { animation_tier: animationTier }),
      ...(thumbUrl === '' ? {} : { thumb_url: thumbUrl }),
      ...(previewUrl === '' ? {} : { preview_url: previewUrl }),
      ...(imageUrl === '' ? {} : { image_url: imageUrl }),
      ...(fileAssetUid === '' ? {} : { file_asset_uid: fileAssetUid }),
      ...(itemError === '' ? {} : { error_message: itemError }),
    })
  }
  return items
}

function readNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined
}

export function sanitizeStickerWorkshopJobQueryResponse(
  raw: unknown,
  fallbackJobUid = '',
): StickerWorkshopJobQueryResponse {
  const root = asRecord(raw)
  const nestedJob = root !== undefined && typeof root.job_uid !== 'string' ? asRecord(root.job) : undefined
  const src = nestedJob ?? root ?? {}

  const jobUid = asTrimmedString(src.job_uid ?? src.jobId) || fallbackJobUid.trim()
  const packName = asTrimmedString(src.pack_name ?? src.packName)
  const status = (asTrimmedString(src.status) || 'running').toLowerCase()
  const packMode = asTrimmedString(src.pack_mode ?? src.packMode)
  const packId = asTrimmedString(src.pack_id ?? src.packId)
  const publishedVersion = asTrimmedString(src.published_version ?? src.publishedVersion)
  const publishStatus = asTrimmedString(src.publish_status ?? src.publishStatus).toLowerCase()
  const errorMessage = asTrimmedString(src.error_message ?? src.errorMessage)
  const hasPendingRegenerations = src.has_pending_regenerations === true || src.hasPendingRegenerations === true
  const isPreviewDraft = src.is_preview_draft === true || src.isPreviewDraft === true

  const totalCount = readNonNegativeInt(src.total_count ?? src.totalCount)
  const completedCount = readNonNegativeInt(src.completed_count ?? src.completedCount)
  const readyCount = readNonNegativeInt(src.ready_count ?? src.readyCount)
  const failedCount = readNonNegativeInt(src.failed_count ?? src.failedCount)
  const baseItemCount = readNonNegativeInt(src.base_item_count ?? src.baseItemCount)
  const hasBaseItems = Array.isArray(src.base_items) || Array.isArray(src.baseItems)
  const baseItems = hasBaseItems ? normalizeStickerWorkshopJobItems(src.base_items ?? src.baseItems) : undefined
  const items = normalizeStickerWorkshopJobItems(src.items)

  return {
    job_uid: jobUid,
    ...(packName === '' ? {} : { pack_name: packName }),
    status,
    ...(packMode === '' ? {} : { pack_mode: packMode }),
    ...(packId === '' ? {} : { pack_id: packId }),
    ...(publishedVersion === '' ? {} : { published_version: publishedVersion }),
    ...(publishStatus === '' ? {} : { publish_status: publishStatus }),
    has_pending_regenerations: hasPendingRegenerations,
    is_preview_draft: isPreviewDraft,
    ...(totalCount === undefined ? {} : { total_count: totalCount }),
    ...(completedCount === undefined ? {} : { completed_count: completedCount }),
    ...(readyCount === undefined ? {} : { ready_count: readyCount }),
    ...(failedCount === undefined ? {} : { failed_count: failedCount }),
    ...(baseItemCount === undefined ? {} : { base_item_count: baseItemCount }),
    ...(baseItems === undefined ? {} : { base_items: baseItems }),
    items,
    ...(errorMessage === '' ? {} : { error_message: errorMessage }),
  }
}
