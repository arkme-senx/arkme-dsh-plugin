import type {
  StickerPackAvailabilityStatus,
  StickerPackItem,
  StickerPackSubscriptionItem,
  StickerPackSummary,
} from '../sticker-pack-contract.js'

export const STICKER_KEYWORD_SUGGEST_MAX_CHARS = 8
export const STICKER_KEYWORD_SUGGEST_LIMIT = 8

export interface SubscribedStickerPackInput
  extends Omit<StickerPackSubscriptionItem, 'availability_status'> {
  availability_status?: StickerPackAvailabilityStatus
  /** Explicit pack ordering (falls back to subscription array index when omitted). */
  sortOrder?: number
  sort_order?: number
  /** Optional explicit grayed-out flag (also derived from availability_status !== 'available'). */
  isGrayedOut?: boolean
  /** Optional explicit revoked flag (also derived from availability_status === 'revoked'). */
  isRevoked?: boolean
  /** Optional alias for pack sticker items when provided outside `stickers`. */
  items?: readonly StickerPackItem[]
}

export type StickerPackItemsLookup =
  | ReadonlyMap<string, readonly StickerPackItem[]>
  | Readonly<Record<string, readonly StickerPackItem[] | undefined>>

export interface StickerKeywordSuggestion {
  packId: string
  packVersion?: string
  packName: string
  packSortOrder: number
  stickerSortOrder: number
  sticker: StickerPackItem
  score: 1 | 2 | 3
}

/**
 * Normalizes a `sticker-packs.subscriptions.list` payload into valid subscription entries
 * while defensively stripping sticker arrays from revoked packs.
 */
export function normalizeSubscribedStickerPacks(raw: unknown): StickerPackSubscriptionItem[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return []
  const items = (raw as { items?: unknown }).items
  if (!Array.isArray(items)) return []
  const valid: StickerPackSubscriptionItem[] = []
  for (const entry of items) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const packId = typeof record.pack_id === 'string' ? record.pack_id.trim() : ''
    const status = record.availability_status
    if (packId === '' || (status !== 'available' && status !== 'author_unpublished' && status !== 'revoked')) {
      continue
    }
    const packVersion = typeof record.pack_version === 'string' ? record.pack_version.trim() : ''
    valid.push({
      pack_id: packId,
      ...(packVersion === '' ? {} : { pack_version: packVersion }),
      availability_status: status,
      ...(record.summary !== null && typeof record.summary === 'object' && !Array.isArray(record.summary)
        ? { summary: record.summary as StickerPackSummary }
        : {}),
      ...(status === 'revoked'
        ? {}
        : Array.isArray(record.stickers) ? { stickers: record.stickers as StickerPackItem[] } : {}),
    })
  }
  return valid
}

function isPackEligibleForSuggestions(pack: SubscribedStickerPackInput): boolean {
  const isRevoked = pack.isRevoked === true
    || pack.availability_status === 'revoked'
    || pack.summary?.status === 'revoked'
    || pack.summary?.status === 'deleted'
  const isGrayedOut = pack.isGrayedOut === true
    || pack.availability_status === 'author_unpublished'
    || (pack.availability_status !== undefined && pack.availability_status !== 'available')
  return !isRevoked && !isGrayedOut
}

function resolvePackItems(
  pack: SubscribedStickerPackInput,
  packId: string,
  packItemsById?: StickerPackItemsLookup,
): readonly StickerPackItem[] {
  if (Array.isArray(pack.stickers) && pack.stickers.length > 0) {
    return pack.stickers
  }
  if (Array.isArray(pack.items) && pack.items.length > 0) {
    return pack.items
  }
  if (packItemsById !== undefined) {
    const cached = packItemsById instanceof Map
      ? packItemsById.get(packId)
      : (packItemsById as Readonly<Record<string, readonly StickerPackItem[] | undefined>>)[packId]
    if (Array.isArray(cached) && cached.length > 0) {
      return cached
    }
  }
  return []
}

function scoreTermMatch(rawTerm: string | undefined, normalizedQuery: string): 0 | 1 | 2 | 3 {
  if (typeof rawTerm !== 'string') return 0
  const normalizedTerm = rawTerm.trim().toLowerCase()
  if (normalizedTerm === '') return 0
  if (normalizedTerm === normalizedQuery) return 3
  if (normalizedTerm.startsWith(normalizedQuery)) return 2
  if (normalizedTerm.includes(normalizedQuery)) return 1
  return 0
}

function scoreStickerMatch(sticker: StickerPackItem, normalizedQuery: string): 0 | 1 | 2 | 3 {
  let best: 0 | 1 | 2 | 3 = scoreTermMatch(sticker.caption, normalizedQuery)
  if (best === 3) return 3
  if (Array.isArray(sticker.keywords)) {
    for (const keyword of sticker.keywords) {
      const next = scoreTermMatch(keyword, normalizedQuery)
      if (next > best) {
        best = next
        if (best === 3) return 3
      }
    }
  }
  return best
}

/**
 * Matches a short chat composer query against subscribed, currently available sticker packs.
 *
 * Trigger gate:
 * - No CR/LF line breaks
 * - Trimmed Unicode character count in [1, 8] (measured via `Array.from(trimmed).length`)
 * - Does not start with `/` or `@`
 *
 * Safety & ranking:
 * - Excludes grayed-out (`author_unpublished` / `isGrayedOut`) and revoked (`revoked` / `isRevoked`) packs
 * - Exact caption/keyword match (case-insensitive) = 3, prefix = 2, substring = 1
 * - Sorted by score desc, pack sortOrder asc, sticker sortOrder asc
 * - Deduplicated by `(packId, stickerId)` and capped at 8 items
 */
export function matchSubscribedStickerSuggestions(
  rawQuery: string,
  subscriptions: readonly SubscribedStickerPackInput[],
  packItemsById?: StickerPackItemsLookup,
): StickerKeywordSuggestion[] {
  if (typeof rawQuery !== 'string' || subscriptions.length === 0) return []
  if (rawQuery.includes('\n') || rawQuery.includes('\r')) return []

  const trimmed = rawQuery.trim()
  const unicodeLength = Array.from(trimmed).length
  if (unicodeLength < 1 || unicodeLength > STICKER_KEYWORD_SUGGEST_MAX_CHARS) return []
  if (trimmed.startsWith('/') || trimmed.startsWith('@')) return []

  const normalizedQuery = trimmed.toLowerCase()
  const candidates: StickerKeywordSuggestion[] = []

  for (let packIndex = 0; packIndex < subscriptions.length; packIndex += 1) {
    const pack = subscriptions[packIndex]
    if (pack === undefined) continue
    const packId = typeof pack.pack_id === 'string' ? pack.pack_id.trim() : ''
    if (packId === '' || !isPackEligibleForSuggestions(pack)) continue

    const packItems = resolvePackItems(pack, packId, packItemsById)
    if (packItems.length === 0) continue

    const packSortOrder = typeof pack.sortOrder === 'number' && Number.isFinite(pack.sortOrder)
      ? pack.sortOrder
      : typeof pack.sort_order === 'number' && Number.isFinite(pack.sort_order)
        ? pack.sort_order
        : packIndex
    const packVersion = typeof pack.pack_version === 'string' && pack.pack_version.trim() !== ''
      ? pack.pack_version.trim()
      : typeof pack.summary?.version === 'string' && pack.summary.version.trim() !== ''
        ? pack.summary.version.trim()
        : undefined
    const packName = typeof pack.summary?.name === 'string' && pack.summary.name.trim() !== ''
      ? pack.summary.name.trim()
      : packId

    for (let itemIndex = 0; itemIndex < packItems.length; itemIndex += 1) {
      const sticker = packItems[itemIndex]
      if (sticker === undefined) continue
      const stickerId = typeof sticker.sticker_id === 'string' ? sticker.sticker_id.trim() : ''
      const fileAssetUid = typeof sticker.file_asset_uid === 'string' ? sticker.file_asset_uid.trim() : ''
      if (stickerId === '' || fileAssetUid === '') continue

      const score = scoreStickerMatch(sticker, normalizedQuery)
      if (score === 0) continue

      const stickerSortOrder = typeof sticker.sort_order === 'number' && Number.isFinite(sticker.sort_order)
        ? sticker.sort_order
        : itemIndex

      candidates.push({
        packId,
        ...(packVersion === undefined ? {} : { packVersion }),
        packName,
        packSortOrder,
        stickerSortOrder,
        sticker,
        score,
      })
    }
  }

  if (candidates.length === 0) return []

  candidates.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    if (left.packSortOrder !== right.packSortOrder) return left.packSortOrder - right.packSortOrder
    if (left.stickerSortOrder !== right.stickerSortOrder) return left.stickerSortOrder - right.stickerSortOrder
    const packCompare = left.packId.localeCompare(right.packId)
    if (packCompare !== 0) return packCompare
    return left.sticker.sticker_id.localeCompare(right.sticker.sticker_id)
  })

  const seen = new Set<string>()
  const result: StickerKeywordSuggestion[] = []
  for (const item of candidates) {
    const key = `${item.packId}\u0000${item.sticker.sticker_id.trim()}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
    if (result.length >= STICKER_KEYWORD_SUGGEST_LIMIT) break
  }

  return result
}
