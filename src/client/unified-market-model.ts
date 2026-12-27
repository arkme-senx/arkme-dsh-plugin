// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import {
  DEFAULT_APPEARANCE_THEME,
  validateAppearanceTheme,
  validateMessageCardLayout,
  type AppearanceTheme,
  type MessageCardLayout,
} from '../appearance-theme.js'
import type { ArkmeExtensionCatalogItem } from '../extensions/types.js'
import type { ArkmeMyExtensionItem } from '../extensions/owned-types.js'
import type { MusicWorkSummaryView } from '../music-work-contract.js'
import type { StickerPackSummary } from '../sticker-pack-contract.js'
import type { ArkmeAppearanceThemeMarketItem } from '../types.js'
import type { StoredArkoThemePreview } from './appearance-theme-store.js'

export type UnifiedMarketSection = 'published' | 'mine'
export type UnifiedMarketCategory = 'all' | 'theme' | 'sticker' | 'miniapp' | 'music'
export type UnifiedMarketMiniAppKind = 'all' | 'app' | 'game'
export type UnifiedMarketConcreteCategory = Exclude<UnifiedMarketCategory, 'all'> | 'game'

export function isMiniAppGameCatalog(item: { miniapp_kind?: string; room_summary?: unknown } | undefined): boolean {
  if (!item) return false
  if (item.miniapp_kind === 'game') return true
  if (item.miniapp_kind === 'app') return false
  return item.room_summary != null
}

export function isMyExtensionGame(item: ArkmeMyExtensionItem): boolean {
  if (item.published?.miniappKind === 'game') return true
  if (item.published?.miniappKind === 'app') return false
  return item.published?.roomSummary != null
}

export function formatMiniAppRoomBadge(
  room: { min_seats: number; max_seats: number; allow_spectators?: boolean; realtime?: boolean } | undefined,
  options?: { isGame?: boolean; chatKind?: 'direct' | 'group' },
): string {
  if (!room) return options?.isGame ? '单人小游戏' : ''
  const rangeLabel = room.min_seats === room.max_seats
    ? (room.min_seats === 2 ? '2人对战' : `${room.min_seats}人同局`)
    : `${room.min_seats}-${room.max_seats}人同局`
  if (options?.chatKind === 'direct') {
    const fitsDirect = room.min_seats <= 2 && room.max_seats >= 2
    const seatText = fitsDirect ? '2人对战' : rangeLabel
    return room.realtime ? `${seatText} · 实时` : `${seatText} · 回合制`
  }
  const parts = [rangeLabel]
  if (room.realtime) parts.push('实时')
  if (room.allow_spectators) {
    parts.push(options?.chatKind === 'group' ? '群友可观战' : '可观战')
  }
  return parts.join(' · ')
}

export interface UnifiedMarketHighlightTarget {
  category: UnifiedMarketConcreteCategory
  id: string
  title?: string
}

export function isMiniAppCatalogOrOwned(item: { artifact_kind?: string; extension_id?: string } | undefined): boolean {
  if (!item) return false
  return item.artifact_kind === 'arkme-miniapp'
    || (typeof item.extension_id === 'string' && item.extension_id.startsWith('mp-'))
}

/**
 * Legacy DSH desktop plugin predicate (`dsh-bundle-tgz` / `dsh-native-package-tgz`).
 * Strictly isolated from `arkme-miniapp` so DSH plugins can be removed cleanly in one stroke later.
 */
export function isLegacyDshPlugin(item: { artifact_kind?: string; extension_id?: string } | undefined): boolean {
  if (!item) return false
  return !isMiniAppCatalogOrOwned(item)
}

export function isMyExtensionMiniApp(item: ArkmeMyExtensionItem): boolean {
  const artifactKind = item.published?.artifactKind
  const extensionId = item.published?.extensionId
  return isMiniAppCatalogOrOwned({
    ...(artifactKind === undefined ? {} : { artifact_kind: artifactKind }),
    ...(extensionId === undefined ? {} : { extension_id: extensionId }),
  })
}

export function normalizeEpochMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value)
}

export function effectiveMiniAppPublishedAtMs(item: Pick<ArkmeExtensionCatalogItem, 'public_published_at' | 'created_at' | 'updated_at'>): number {
  const candidates = [item.public_published_at, item.created_at, item.updated_at]
  for (const val of candidates) {
    const ms = normalizeEpochMs(val)
    if (ms > 0) return ms
  }
  return 0
}

export function effectiveStickerPublishedAtMs(pack: Pick<StickerPackSummary, 'public_published_at' | 'created_at'>): number {
  return normalizeEpochMs(pack.public_published_at) || normalizeEpochMs(pack.created_at)
}

export function effectiveMusicPublishedAtMs(work: Pick<MusicWorkSummaryView, 'published_at' | 'created_at'>): number {
  return normalizeEpochMs(work.published_at) || normalizeEpochMs(work.created_at)
}

export function effectiveMusicUpdatedAtMs(work: Pick<MusicWorkSummaryView, 'updated_at' | 'published_at' | 'created_at'>): number {
  return Math.max(
    normalizeEpochMs(work.updated_at),
    normalizeEpochMs(work.published_at),
    normalizeEpochMs(work.created_at),
  )
}

export function effectiveMyExtensionUpdatedAtMs(item: ArkmeMyExtensionItem): number {
  const pub = item.published
  return Math.max(
    normalizeEpochMs(pub?.updatedAt),
    normalizeEpochMs(pub?.createdAt),
  )
}

// MARK: - Local Theme Library (Per-Account + Tombstones + SHA-like Canonical Signature Dedup)

export interface LocalThemeWorkRecord {
  id: string
  signature: string
  theme: AppearanceTheme
  cardLayout?: MessageCardLayout
  note?: string
  source: 'arko' | 'editor' | 'unlisted'
  updatedAtMillis: number
}

export interface MyThemeWorkItem {
  id: string
  signature: string
  displayName: string
  theme: AppearanceTheme
  cardLayout?: MessageCardLayout
  note?: string
  updatedAtMillis: number
  isPublished: boolean
  publishedItem?: ArkmeAppearanceThemeMarketItem
  localRecord?: LocalThemeWorkRecord
}

interface StoredThemeLibraryEnvelopeV2 {
  version: 2
  items: LocalThemeWorkRecord[]
  deletedSignatures: string[]
}

function stableCanonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableCanonicalStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalStringify(v)}`).join(',')}}`
}

export function computeThemeSignature(theme: AppearanceTheme, cardLayout?: MessageCardLayout): string {
  const normalizedTheme = validateAppearanceTheme(theme).theme
  const normalizedLayout = cardLayout ? validateMessageCardLayout(cardLayout) : undefined
  const payload = stableCanonicalStringify({
    theme: normalizedTheme,
    ...(normalizedLayout ? { cardLayout: normalizedLayout } : {}),
  })
  // Fast deterministic 64-bit FNV-1a hex pair (pure JS, synchronous, zero crypto runtime dependency)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + ((i & 0xff) << 8)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `thm_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${payload.length}`
}

function themeLibraryStorageKey(accountKey: string): string {
  return `arkme.my_theme_library.v2.${accountKey || 'guest'}`
}

function isDefaultTheme(theme: AppearanceTheme): boolean {
  return computeThemeSignature(theme) === computeThemeSignature(DEFAULT_APPEARANCE_THEME)
}

export function loadLocalThemeLibraryEnvelope(accountKey: string, storage?: Storage): StoredThemeLibraryEnvelopeV2 {
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
  if (!target) return { version: 2, items: [], deletedSignatures: [] }
  try {
    const raw = target.getItem(themeLibraryStorageKey(accountKey))
    if (!raw) return { version: 2, items: [], deletedSignatures: [] }
    const parsed = JSON.parse(raw) as Partial<StoredThemeLibraryEnvelopeV2>
    const items = Array.isArray(parsed.items)
      ? parsed.items.filter((row): row is LocalThemeWorkRecord =>
        Boolean(row && typeof row.id === 'string' && typeof row.signature === 'string' && row.theme))
      : []
    const deletedSignatures = Array.isArray(parsed.deletedSignatures)
      ? parsed.deletedSignatures.filter((sig): sig is string => typeof sig === 'string' && sig.length > 0)
      : []
    return { version: 2, items, deletedSignatures }
  } catch {
    return { version: 2, items: [], deletedSignatures: [] }
  }
}

export function saveLocalThemeLibraryEnvelope(
  accountKey: string,
  envelope: StoredThemeLibraryEnvelopeV2,
  storage?: Storage,
): void {
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
  if (!target) return
  try {
    const trimmed: StoredThemeLibraryEnvelopeV2 = {
      version: 2,
      items: envelope.items.slice(0, 120),
      deletedSignatures: Array.from(new Set(envelope.deletedSignatures)).slice(-200),
    }
    target.setItem(themeLibraryStorageKey(accountKey), JSON.stringify(trimmed))
  } catch { /* ignore storage quota errors */ }
}

/**
 * Synchronizes Arko previews and the currently applied custom theme into the per-account
 * local theme library, honoring v2 deletion tombstones so deleted items never resurrect.
 */
export function syncLocalThemeLibrary(input: {
  accountKey: string
  arkoPreviews: readonly StoredArkoThemePreview[]
  activeTheme?: AppearanceTheme
  activeCardLayout?: MessageCardLayout
  storage?: Storage
}): StoredThemeLibraryEnvelopeV2 {
  const env = loadLocalThemeLibraryEnvelope(input.accountKey, input.storage)
  const deleted = new Set(env.deletedSignatures)
  const bySignature = new Map<string, LocalThemeWorkRecord>()
  for (const item of env.items) {
    if (!deleted.has(item.signature)) {
      bySignature.set(item.signature, item)
    }
  }
  let changed = false
  for (const preview of input.arkoPreviews) {
    const validated = validateAppearanceTheme(preview.theme).theme
    const sig = computeThemeSignature(validated, preview.cardLayout)
    if (deleted.has(sig)) continue
    const existing = bySignature.get(sig)
    if (!existing || preview.createdAtMillis > existing.updatedAtMillis) {
      bySignature.set(sig, {
        id: existing?.id ?? `arko_${preview.actionUid || sig}`,
        signature: sig,
        theme: validated,
        ...(preview.cardLayout ? { cardLayout: preview.cardLayout } : {}),
        ...(preview.note ? { note: preview.note } : existing?.note ? { note: existing.note } : {}),
        source: existing?.source ?? 'arko',
        updatedAtMillis: Math.max(preview.createdAtMillis || Date.now(), existing?.updatedAtMillis ?? 0),
      })
      changed = true
    }
  }
  if (input.activeTheme && !isDefaultTheme(input.activeTheme)) {
    const validated = validateAppearanceTheme(input.activeTheme).theme
    const sig = computeThemeSignature(validated, input.activeCardLayout)
    if (!deleted.has(sig) && !bySignature.has(sig)) {
      bySignature.set(sig, {
        id: `editor_${sig}`,
        signature: sig,
        theme: validated,
        ...(input.activeCardLayout ? { cardLayout: input.activeCardLayout } : {}),
        source: 'editor',
        updatedAtMillis: Date.now(),
      })
      changed = true
    }
  }
  const next: StoredThemeLibraryEnvelopeV2 = {
    version: 2,
    items: [...bySignature.values()].sort((a, b) => b.updatedAtMillis - a.updatedAtMillis),
    deletedSignatures: [...deleted],
  }
  if (changed) saveLocalThemeLibraryEnvelope(input.accountKey, next, input.storage)
  return next
}

export function upsertLocalThemeSnapshot(input: {
  accountKey: string
  theme: AppearanceTheme
  cardLayout?: MessageCardLayout
  note?: string
  source: 'arko' | 'editor' | 'unlisted'
  storage?: Storage
}): StoredThemeLibraryEnvelopeV2 {
  const env = loadLocalThemeLibraryEnvelope(input.accountKey, input.storage)
  const validated = validateAppearanceTheme(input.theme).theme
  const sig = computeThemeSignature(validated, input.cardLayout)
  const deleted = env.deletedSignatures.filter(s => s !== sig)
  const existing = env.items.find(row => row.signature === sig)
  const record: LocalThemeWorkRecord = {
    id: existing?.id ?? `${input.source}_${sig}`,
    signature: sig,
    theme: validated,
    ...(input.cardLayout ? { cardLayout: input.cardLayout } : {}),
    ...(input.note ? { note: input.note } : existing?.note ? { note: existing.note } : {}),
    source: input.source,
    updatedAtMillis: Date.now(),
  }
  const next: StoredThemeLibraryEnvelopeV2 = {
    version: 2,
    items: [record, ...env.items.filter(row => row.signature !== sig)],
    deletedSignatures: deleted,
  }
  saveLocalThemeLibraryEnvelope(input.accountKey, next, input.storage)
  return next
}

export function deleteLocalThemeRecord(accountKey: string, signature: string, storage?: Storage): StoredThemeLibraryEnvelopeV2 {
  const env = loadLocalThemeLibraryEnvelope(accountKey, storage)
  const next: StoredThemeLibraryEnvelopeV2 = {
    version: 2,
    items: env.items.filter(row => row.signature !== signature),
    deletedSignatures: env.deletedSignatures.includes(signature)
      ? env.deletedSignatures
      : [...env.deletedSignatures, signature],
  }
  saveLocalThemeLibraryEnvelope(accountKey, next, storage)
  return next
}

export function mergeMyThemeWorks(
  localItems: readonly LocalThemeWorkRecord[],
  publishedItems: readonly ArkmeAppearanceThemeMarketItem[],
): MyThemeWorkItem[] {
  const localBySig = new Map<string, LocalThemeWorkRecord>()
  for (const row of localItems) {
    localBySig.set(row.signature, row)
  }
  const matchedSigs = new Set<string>()
  const merged: MyThemeWorkItem[] = []

  for (const pub of publishedItems) {
    const validated = validateAppearanceTheme(pub.theme).theme
    const layout = pub.cardLayout ? validateMessageCardLayout(pub.cardLayout) : undefined
    const sig = computeThemeSignature(validated, layout)
    const localMatch = localBySig.get(sig)
    if (localMatch) matchedSigs.add(sig)
    merged.push({
      id: `pub:${pub.recordUid || pub.shareSid || sig}`,
      signature: sig,
      displayName: pub.name || validated.name || '自定义主题',
      theme: validated,
      ...(layout ? { cardLayout: layout } : {}),
      ...(pub.caption ? { note: pub.caption } : localMatch?.note ? { note: localMatch.note } : {}),
      updatedAtMillis: Math.max(pub.publishedAtMillis || 0, localMatch?.updatedAtMillis ?? 0),
      isPublished: true,
      publishedItem: pub,
      ...(localMatch ? { localRecord: localMatch } : {}),
    })
  }

  for (const local of localItems) {
    if (matchedSigs.has(local.signature)) continue
    merged.push({
      id: `local:${local.id}`,
      signature: local.signature,
      displayName: local.theme.name || '自定义主题',
      theme: local.theme,
      ...(local.cardLayout ? { cardLayout: local.cardLayout } : {}),
      ...(local.note ? { note: local.note } : {}),
      updatedAtMillis: local.updatedAtMillis,
      isPublished: false,
      localRecord: local,
    })
  }

  return merged.sort((a, b) => (b.updatedAtMillis - a.updatedAtMillis) || b.id.localeCompare(a.id))
}

// MARK: - Safe Chronological K-Way Watermark Merge (Published & My Works "全部")

export type UnifiedPublishedEntry =
  | { kind: 'theme'; key: string; timestampMs: number; item: ArkmeAppearanceThemeMarketItem }
  | { kind: 'sticker'; key: string; timestampMs: number; item: StickerPackSummary }
  | { kind: 'miniapp'; key: string; timestampMs: number; item: ArkmeExtensionCatalogItem }
  | { kind: 'music'; key: string; timestampMs: number; item: MusicWorkSummaryView }

export type UnifiedMyWorkEntry =
  | { kind: 'theme'; key: string; timestampMs: number; item: MyThemeWorkItem }
  | { kind: 'sticker'; key: string; timestampMs: number; item: StickerPackSummary }
  | { kind: 'miniapp'; key: string; timestampMs: number; item: ArkmeMyExtensionItem }
  | { kind: 'music'; key: string; timestampMs: number; item: MusicWorkSummaryView }

export interface SafeMergedPage<T> {
  entries: T[]
  hasMore: boolean
  sourcesToAdvance: UnifiedMarketConcreteCategory[]
}

export function matchesHighlight(
  entry: { kind: UnifiedMarketConcreteCategory; key: string; item?: unknown },
  highlight?: UnifiedMarketHighlightTarget,
): boolean {
  if (!highlight || entry.kind !== highlight.category) return false
  if (entry.key === `${highlight.category}:${highlight.id}`) return true
  if (entry.kind === 'theme' && entry.item && typeof entry.item === 'object') {
    const shareSid = (entry.item as { shareSid?: unknown }).shareSid
    if (typeof shareSid === 'string' && shareSid === highlight.id) return true
  }
  return false
}

function mergeSafePrefixCore<T extends { kind: UnifiedMarketConcreteCategory; key: string; timestampMs: number }>(
  buckets: ReadonlyArray<{ source: UnifiedMarketConcreteCategory; items: readonly T[]; hasMore: boolean }>,
  highlight?: UnifiedMarketHighlightTarget,
): SafeMergedPage<T> {
  const all: T[] = []
  let watermark = -Infinity
  const nonExhaustedOldest = new Map<UnifiedMarketConcreteCategory, number>()

  for (const bucket of buckets) {
    all.push(...bucket.items)
    if (bucket.hasMore) {
      let oldest = Infinity
      for (const item of bucket.items) {
        if (item.timestampMs < oldest) oldest = item.timestampMs
      }
      if (oldest < Infinity) {
        nonExhaustedOldest.set(bucket.source, oldest)
        if (oldest > watermark) watermark = oldest
      } else {
        // Non-exhausted empty bucket: do not block already loaded items, but allow advancing it
        nonExhaustedOldest.set(bucket.source, -Infinity)
      }
    }
  }

  all.sort((a, b) => {
    const ah = matchesHighlight(a, highlight) ? 1 : 0
    const bh = matchesHighlight(b, highlight) ? 1 : 0
    if (ah !== bh) return bh - ah
    if (a.timestampMs !== b.timestampMs) return b.timestampMs - a.timestampMs
    return b.key.localeCompare(a.key)
  })

  if (nonExhaustedOldest.size === 0) {
    return { entries: all, hasMore: false, sourcesToAdvance: [] }
  }

  const safeEntries = watermark === -Infinity
    ? all
    : all.filter(entry => matchesHighlight(entry, highlight) || entry.timestampMs >= watermark)

  const sourcesToAdvance: UnifiedMarketConcreteCategory[] = []
  for (const [source, oldest] of nonExhaustedOldest.entries()) {
    if (watermark === -Infinity || oldest >= watermark || oldest === -Infinity) {
      sourcesToAdvance.push(source)
    }
  }
  const hasMore = sourcesToAdvance.length > 0 || safeEntries.length < all.length
  return {
    entries: safeEntries.length > 0 ? safeEntries : all,
    hasMore,
    sourcesToAdvance: sourcesToAdvance.length > 0 ? sourcesToAdvance : [...nonExhaustedOldest.keys()],
  }
}

export function mergePublishedEntriesSafePrefix(input: {
  themes: readonly ArkmeAppearanceThemeMarketItem[]
  themesHasMore: boolean
  stickers: readonly StickerPackSummary[]
  stickersHasMore: boolean
  miniApps: readonly ArkmeExtensionCatalogItem[]
  miniAppsHasMore: boolean
  music: readonly MusicWorkSummaryView[]
  musicHasMore: boolean
  highlight?: UnifiedMarketHighlightTarget
}): SafeMergedPage<UnifiedPublishedEntry> {
  return mergeSafePrefixCore<UnifiedPublishedEntry>(
    [
      {
        source: 'theme',
        hasMore: input.themesHasMore,
        items: input.themes.map(item => ({
          kind: 'theme',
          key: `theme:${item.recordUid || item.shareSid}`,
          timestampMs: item.publishedAtMillis || 0,
          item,
        })),
      },
      {
        source: 'sticker',
        hasMore: input.stickersHasMore,
        items: input.stickers.map(item => ({
          kind: 'sticker',
          key: `sticker:${item.pack_id}`,
          timestampMs: effectiveStickerPublishedAtMs(item),
          item,
        })),
      },
      {
        source: 'miniapp',
        hasMore: input.miniAppsHasMore,
        items: input.miniApps.filter(isMiniAppCatalogOrOwned).map(item => ({
          kind: 'miniapp',
          key: `miniapp:${item.extension_id}`,
          timestampMs: effectiveMiniAppPublishedAtMs(item),
          item,
        })),
      },
      {
        source: 'music',
        hasMore: input.musicHasMore,
        items: input.music.map(item => ({
          kind: 'music',
          key: `music:${item.work_id}`,
          timestampMs: effectiveMusicPublishedAtMs(item),
          item,
        })),
      },
    ],
    input.highlight,
  )
}

export function mergeMyWorksEntriesSafePrefix(input: {
  themes: readonly MyThemeWorkItem[]
  stickers: readonly StickerPackSummary[]
  stickersHasMore: boolean
  miniApps: readonly ArkmeMyExtensionItem[]
  music: readonly MusicWorkSummaryView[]
  musicHasMore: boolean
}): SafeMergedPage<UnifiedMyWorkEntry> {
  return mergeSafePrefixCore<UnifiedMyWorkEntry>([
    {
      source: 'theme',
      hasMore: false,
      items: input.themes.map(item => ({
        kind: 'theme',
        key: `theme:${item.id}`,
        timestampMs: item.updatedAtMillis,
        item,
      })),
    },
    {
      source: 'sticker',
      hasMore: input.stickersHasMore,
      items: input.stickers.map(item => ({
        kind: 'sticker',
        key: `sticker:${item.pack_id}`,
        timestampMs: effectiveStickerPublishedAtMs(item),
        item,
      })),
    },
    {
      source: 'miniapp',
      hasMore: false,
      items: input.miniApps.filter(isMyExtensionMiniApp).map(item => ({
        kind: 'miniapp',
        key: `miniapp:${item.published?.extensionId ?? item.ownedRef}`,
        timestampMs: effectiveMyExtensionUpdatedAtMs(item),
        item,
      })),
    },
    {
      source: 'music',
      hasMore: input.musicHasMore,
      items: input.music.map(item => ({
        kind: 'music',
        key: `music:${item.work_id}`,
        timestampMs: effectiveMusicUpdatedAtMs(item),
        item,
      })),
    },
  ])
}

export function formatRelativeMarketTime(timestampMs: number, nowMs = Date.now()): string {
  const normalizedMs = normalizeEpochMs(timestampMs)
  if (normalizedMs <= 0) return ''
  const diffSec = Math.floor((nowMs - normalizedMs) / 1000)
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`
  const date = new Date(normalizedMs)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}
