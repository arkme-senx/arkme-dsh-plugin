// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端统一图片 L1 呈现存储、撤权围栏与缩略图批量水合契约)
import type { TeamMediaThumbCacheHit, TeamMessage, TeamMessageChangeHint } from '../team-app-contract.js'
import { TEAM_MEDIA_THUMB_BATCH_SIZE } from '../team-app-contract.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { clearGalleryImageDimensions, rememberGalleryImageDimensions } from './media-gallery-layout.js'
import { subscribeTeamMessageChanges } from './team-messaging-events.js'

export const MEDIA_PRESENTATION_MAX_ENTRIES_PER_ACCOUNT = 160
export const MEDIA_PRESENTATION_MAX_COMPRESSED_BYTES = 24 * 1024 * 1024
export const MEDIA_PRESENTATION_MAX_DECODED_BYTES = 64 * 1024 * 1024
const CAPTURE_MAX_SIDE = 512
const CAPTURE_MAX_BLOB_BYTES = 256 * 1024

const NON_CONTENT_TEAM_CHANGES = new Set<string>([
  'team.directory.changed',
  'team.entry-preference.changed',
  'team.notification-policy.changed',
  'team.receipt.changed',
  'team.reaction.changed',
  'team.annotation.changed',
  'team.profile.changed',
  'team.member.nickname.changed',
  'team.channel.changed',
  'team.message.published',
])

export interface MediaPresentationEntry {
  readonly key: string
  readonly src: string
  readonly mediaType: string
  readonly width?: number
  readonly height?: number
  readonly variant: 'thumb' | 'full'
  readonly bytes: number
  readonly generation: number
}

export interface MediaPresentationFence {
  readonly accountScope: string
  readonly accountGeneration: number
  readonly scopeGenerations: ReadonlyMap<string, number>
}

interface StoredEntry {
  readonly entry: MediaPresentationEntry
  readonly scopes: ReadonlySet<string>
  readonly decodedBytes: number
  readonly revocableBlob: boolean
  refCount: number
  evicted: boolean
}

interface AccountBucket {
  generation: number
  readonly scopeGenerations: Map<string, number>
  readonly entries: Map<string, StoredEntry>
  readonly listeners: Map<string, Set<() => void>>
  compressedBytes: number
  decodedBytes: number
}

function currentAuthScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' && typeof auth.environment === 'string' && typeof auth.userId === 'number'
    ? `${auth.environment}:${String(auth.userId)}`
    : undefined
}

function revokeUrlSafely(url: string): void {
  if (!url.startsWith('blob:')) return
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url)
    }
  } catch { /* ignore */ }
}

function estimateDecodedBytes(width: number | undefined, height: number | undefined, compressedBytes: number): number {
  if (width && height && width > 0 && height > 0) {
    return Math.min(16 * 1024 * 1024, Math.max(4_096, Math.round(width * height * 4)))
  }
  return Math.min(4 * 1024 * 1024, Math.max(64 * 1024, compressedBytes * 6))
}

function normalizeScopeKeys(scopeKeys: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const key of scopeKeys) {
    const clean = key.trim()
    if (clean !== '') unique.add(clean)
  }
  return [...unique]
}

/**
 * Append `&variant=thumb` strictly for real same-origin Host `/api/team/media` URLs.
 * Synthetic test URLs, blob:/data: URLs, and non-team routes pass through unchanged.
 */
export function teamGalleryThumbnailUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (trimmed === '' || /^(?:blob:|data:|file:)/i.test(trimmed)) return rawUrl
  if (!trimmed.includes('/team/media')) return rawUrl
  try {
    const base = typeof window !== 'undefined' && window.location?.href ? window.location.href : 'http://127.0.0.1/'
    const parsed = new URL(trimmed, base)
    if (!parsed.pathname.endsWith('/team/media') || !parsed.searchParams.has('ref')) return rawUrl
    if (parsed.searchParams.get('variant') === 'thumb') return rawUrl
    parsed.searchParams.set('variant', 'thumb')
    // Preserve relative form when input was relative.
    if (trimmed.startsWith('/')) return `${parsed.pathname}${parsed.search}${parsed.hash}`
    return parsed.toString()
  } catch {
    return rawUrl
  }
}

class MediaPresentationStoreImpl {
  private readonly buckets = new Map<string, AccountBucket>()
  private readonly inFlightBatchKeys = new Set<string>()
  private nextBucketGeneration = 1
  private subscribed = false
  private observedAuthScope: string | undefined

  private ensureSubscriptions(): void {
    if (this.subscribed) return
    this.subscribed = true
    this.observedAuthScope = currentAuthScope()
    try {
      arkmeAuthStore.subscribe(() => {
        const nextScope = currentAuthScope()
        if (nextScope !== this.observedAuthScope) {
          this.observedAuthScope = nextScope
          this.resetAll()
        }
      })
    } catch { /* partial mocks */ }
    try {
      subscribeTeamMessageChanges((account, receiptOnly, change) => {
        if (receiptOnly) return
        this.handleTeamChange(account, change)
      })
    } catch { /* partial mocks */ }
  }

  private bucket(accountScope: string, create: true): AccountBucket
  private bucket(accountScope: string, create: false): AccountBucket | undefined
  private bucket(accountScope: string, create: boolean): AccountBucket | undefined {
    this.ensureSubscriptions()
    let found = this.buckets.get(accountScope)
    if (found === undefined && create) {
      found = {
        generation: ++this.nextBucketGeneration,
        scopeGenerations: new Map(),
        entries: new Map(),
        listeners: new Map(),
        compressedBytes: 0,
        decodedBytes: 0,
      }
      this.buckets.set(accountScope, found)
    }
    return found
  }

  private notifyKey(bucket: AccountBucket, key: string): void {
    const set = bucket.listeners.get(key)
    if (!set || set.size === 0) return
    for (const listener of [...set]) {
      try { listener() } catch { /* listener isolation */ }
    }
  }

  private bumpScope(bucket: AccountBucket, scopeKey: string): void {
    const next = (bucket.scopeGenerations.get(scopeKey) ?? 0) + 1
    bucket.scopeGenerations.set(scopeKey, next)
    if (bucket.scopeGenerations.size > 4_096) {
      // Advance bucket generation atomically before compacting scope entries so
      // no pre-compaction fence captured at default scope generation 0 can ever become valid again.
      bucket.generation = ++this.nextBucketGeneration
      bucket.scopeGenerations.clear()
      bucket.scopeGenerations.set(scopeKey, next)
    }
  }

  private removeEntry(bucket: AccountBucket, key: string, forceRevoke: boolean): void {
    const stored = bucket.entries.get(key)
    if (stored === undefined) return
    bucket.entries.delete(key)
    bucket.compressedBytes = Math.max(0, bucket.compressedBytes - stored.entry.bytes)
    bucket.decodedBytes = Math.max(0, bucket.decodedBytes - stored.decodedBytes)
    stored.evicted = true
    if (stored.revocableBlob && (forceRevoke || stored.refCount <= 0)) {
      revokeUrlSafely(stored.entry.src)
    }
    this.notifyKey(bucket, key)
  }

  private handleTeamChange(accountScope: string, change: TeamMessageChangeHint | undefined): void {
    if (change && NON_CONTENT_TEAM_CHANGES.has(change.kind)) return
    const bucket = this.bucket(accountScope, false)
    if (bucket === undefined) return

    if (!change) {
      this.invalidatePrefix(accountScope, 'team:')
      return
    }
    const messageKeys = [
      ...(change.messageKey ? [change.messageKey] : []),
      ...(change.messageKeys ?? []),
    ]
    if (messageKeys.length > 0) {
      for (const msgKey of messageKeys) {
        this.invalidateScope(accountScope, `team-msg:${msgKey}`)
      }
      return
    }
    if (change.conversationKeys?.length) {
      for (const convKey of change.conversationKeys) {
        this.invalidateScope(accountScope, `team-conv:${convKey}`)
      }
      return
    }
    this.invalidatePrefix(accountScope, 'team:')
  }

  captureFence(accountScope: string, scopeKeys: readonly string[], cacheKey?: string): MediaPresentationFence {
    const bucket = this.bucket(accountScope, true)
    const map = new Map<string, number>()
    const allScopes = cacheKey ? [...scopeKeys, `item:${cacheKey}`] : scopeKeys
    for (const scope of normalizeScopeKeys(allScopes)) {
      map.set(scope, bucket.scopeGenerations.get(scope) ?? 0)
    }
    return {
      accountScope,
      accountGeneration: bucket.generation,
      scopeGenerations: map,
    }
  }

  isFenceValid(fence: MediaPresentationFence): boolean {
    const activeAuth = currentAuthScope()
    if (activeAuth !== undefined && activeAuth !== fence.accountScope) return false
    const bucket = this.bucket(fence.accountScope, false)
    if (bucket === undefined || bucket.generation !== fence.accountGeneration) return false
    for (const [scope, generation] of fence.scopeGenerations) {
      if ((bucket.scopeGenerations.get(scope) ?? 0) !== generation) return false
    }
    return true
  }

  current(accountScope: string | undefined, cacheKey: string | undefined): MediaPresentationEntry | undefined {
    if (!accountScope || !cacheKey) return undefined
    const activeAuth = currentAuthScope()
    if (activeAuth !== undefined && activeAuth !== accountScope) return undefined
    const bucket = this.bucket(accountScope, false)
    const stored = bucket?.entries.get(cacheKey)
    if (stored === undefined || stored.evicted) return undefined
    // Touch LRU order without mutating snapshot object reference.
    bucket!.entries.delete(cacheKey)
    bucket!.entries.set(cacheKey, stored)
    return stored.entry
  }

  subscribe(accountScope: string | undefined, cacheKey: string | undefined, listener: () => void): () => void {
    if (!accountScope || !cacheKey) return () => undefined
    const bucket = this.bucket(accountScope, true)
    let set = bucket.listeners.get(cacheKey)
    if (set === undefined) {
      set = new Set()
      bucket.listeners.set(cacheKey, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) bucket.listeners.delete(cacheKey)
    }
  }

  retain(accountScope: string | undefined, cacheKey: string | undefined): () => void {
    if (!accountScope || !cacheKey) return () => undefined
    const bucket = this.bucket(accountScope, false)
    const stored = bucket?.entries.get(cacheKey)
    if (stored === undefined) return () => undefined
    stored.refCount += 1
    let released = false
    return () => {
      if (released) return
      released = true
      stored.refCount = Math.max(0, stored.refCount - 1)
      if (stored.evicted && stored.revocableBlob && stored.refCount === 0) {
        revokeUrlSafely(stored.entry.src)
      }
    }
  }

  putBlob(
    accountScope: string,
    cacheKey: string,
    scopeKeys: readonly string[],
    blob: Blob,
    meta: { mediaType?: string; width?: number; height?: number; variant: 'thumb' | 'full' },
    fence?: MediaPresentationFence,
  ): MediaPresentationEntry | undefined {
    if (!accountScope || !cacheKey || blob.size <= 0 || blob.size > MEDIA_PRESENTATION_MAX_COMPRESSED_BYTES) return undefined
    const activeAuth = currentAuthScope()
    if (activeAuth !== undefined && activeAuth !== accountScope) return undefined
    const scopes = normalizeScopeKeys(scopeKeys)
    const activeFence = fence ?? this.captureFence(accountScope, scopes, cacheKey)
    if (!this.isFenceValid(activeFence)) return undefined
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined

    const bucket = this.bucket(accountScope, true)
    const existing = bucket.entries.get(cacheKey)
    // Do not downgrade an already-ready full entry with a thumbnail.
    if (existing !== undefined && !existing.evicted && existing.entry.variant === 'full' && meta.variant === 'thumb') {
      return existing.entry
    }
    const blobUrl = URL.createObjectURL(blob)
    if (!this.isFenceValid(activeFence)) {
      revokeUrlSafely(blobUrl)
      return undefined
    }
    if (existing !== undefined) {
      this.removeEntry(bucket, cacheKey, false)
    }
    const mediaType = (meta.mediaType || blob.type || 'image/webp').trim()
    const width = meta.width && meta.width > 0 ? Math.round(meta.width) : undefined
    const height = meta.height && meta.height > 0 ? Math.round(meta.height) : undefined
    const decodedBytes = estimateDecodedBytes(width, height, blob.size)
    const entry: MediaPresentationEntry = {
      key: cacheKey,
      src: blobUrl,
      mediaType,
      ...(width !== undefined && height !== undefined ? { width, height } : {}),
      variant: meta.variant,
      bytes: blob.size,
      generation: bucket.generation,
    }
    const stored: StoredEntry = {
      entry,
      scopes: new Set(scopes),
      decodedBytes,
      revocableBlob: true,
      refCount: 0,
      evicted: false,
    }
    bucket.entries.set(cacheKey, stored)
    bucket.compressedBytes += blob.size
    bucket.decodedBytes += decodedBytes
    if (width !== undefined && height !== undefined) {
      rememberGalleryImageDimensions(cacheKey, width, height)
    }
    this.evictOverBudget(bucket, cacheKey)
    this.notifyKey(bucket, cacheKey)
    return entry
  }

  putBase64(
    accountScope: string,
    cacheKey: string,
    scopeKeys: readonly string[],
    base64: string,
    meta: { mediaType: string; width?: number; height?: number; variant: 'thumb' | 'full' },
    fence?: MediaPresentationFence,
  ): MediaPresentationEntry | undefined {
    if (!base64 || typeof atob !== 'function' || typeof Blob !== 'function') return undefined
    try {
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const blob = new Blob([bytes], { type: meta.mediaType })
      return this.putBlob(accountScope, cacheKey, scopeKeys, blob, meta, fence)
    } catch {
      return undefined
    }
  }

  captureImageElement(
    accountScope: string,
    cacheKey: string,
    scopeKeys: readonly string[],
    image: HTMLImageElement,
    options?: { mimeType?: string; fence?: MediaPresentationFence },
  ): void {
    if (!accountScope || !cacheKey) return
    if (options?.mimeType === 'image/gif') return
    if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) return
    // Already backed by a cached blob URL or already present in L1.
    if (image.src.startsWith('blob:') || this.current(accountScope, cacheKey) !== undefined) return
    if (typeof document === 'undefined' || typeof HTMLCanvasElement === 'undefined') return
    const scopes = normalizeScopeKeys(scopeKeys)
    const fence = options?.fence ?? this.captureFence(accountScope, scopes, cacheKey)
    if (!this.isFenceValid(fence)) return

    const naturalWidth = image.naturalWidth
    const naturalHeight = image.naturalHeight
    rememberGalleryImageDimensions(cacheKey, naturalWidth, naturalHeight)

    const longest = Math.max(naturalWidth, naturalHeight)
    const scale = longest > CAPTURE_MAX_SIDE ? CAPTURE_MAX_SIDE / longest : 1
    const targetWidth = Math.max(1, Math.round(naturalWidth * scale))
    const targetHeight = Math.max(1, Math.round(naturalHeight * scale))
    try {
      const canvas = document.createElement('canvas')
      canvas.width = targetWidth
      canvas.height = targetHeight
      if (typeof canvas.toBlob !== 'function') return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(image, 0, 0, targetWidth, targetHeight)
      const commit = (blob: Blob | null) => {
        canvas.width = 0
        canvas.height = 0
        if (!blob || blob.size <= 0 || blob.size > CAPTURE_MAX_BLOB_BYTES) return
        if (!this.isFenceValid(fence)) return
        this.putBlob(accountScope, cacheKey, scopes, blob, {
          mediaType: blob.type || 'image/webp',
          width: naturalWidth,
          height: naturalHeight,
          variant: 'thumb',
        }, fence)
      }
      canvas.toBlob(blob => {
        if (blob && blob.size > 0) {
          commit(blob)
        } else {
          try {
            canvas.toBlob(commit, 'image/jpeg', 0.82)
          } catch {
            canvas.width = 0
            canvas.height = 0
          }
        }
      }, 'image/webp', 0.82)
    } catch {
      // Cross-origin tainted canvas or unsupported test DOM: degrade silently.
    }
  }

  invalidateScope(accountScope: string, scopeKey: string): void {
    const clean = scopeKey.trim()
    if (!accountScope || clean === '') return
    const bucket = this.bucket(accountScope, false)
    if (bucket === undefined) return
    this.bumpScope(bucket, clean)
    const keys: string[] = []
    for (const [key, stored] of bucket.entries) {
      if (stored.scopes.has(clean)) keys.push(key)
    }
    for (const key of keys) {
      this.removeEntry(bucket, key, true)
    }
  }

  invalidateItem(accountScope: string, cacheKey: string): void {
    if (!accountScope || !cacheKey) return
    const bucket = this.bucket(accountScope, false)
    if (bucket === undefined) return
    this.bumpScope(bucket, `item:${cacheKey}`)
    this.removeEntry(bucket, cacheKey, true)
  }

  invalidatePrefix(accountScope: string, prefix: string): void {
    if (!accountScope || !prefix) return
    const bucket = this.bucket(accountScope, false)
    if (bucket === undefined) return
    bucket.generation = ++this.nextBucketGeneration
    const keys: string[] = []
    for (const key of bucket.entries.keys()) {
      if (key.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) {
      this.removeEntry(bucket, key, true)
    }
  }

  resetAll(): void {
    clearGalleryImageDimensions()
    this.inFlightBatchKeys.clear()
    this.nextBucketGeneration += 1
    for (const bucket of this.buckets.values()) {
      bucket.generation = ++this.nextBucketGeneration
      bucket.scopeGenerations.clear()
      const keys = [...bucket.entries.keys()]
      for (const key of keys) {
        this.removeEntry(bucket, key, true)
      }
    }
    this.buckets.clear()
  }

  private evictOverBudget(bucket: AccountBucket, protectedKey: string): void {
    const overBudget = () =>
      bucket.entries.size > MEDIA_PRESENTATION_MAX_ENTRIES_PER_ACCOUNT
      || bucket.compressedBytes > MEDIA_PRESENTATION_MAX_COMPRESSED_BYTES
      || bucket.decodedBytes > MEDIA_PRESENTATION_MAX_DECODED_BYTES

    if (!overBudget()) return
    // First pass: evict unmounted entries in LRU order.
    for (const [key, stored] of [...bucket.entries]) {
      if (!overBudget()) return
      if (key === protectedKey || stored.refCount > 0) continue
      this.removeEntry(bucket, key, true)
    }
    // Second pass: if still over budget, mark oldest mounted entries evicted (revoked on unmount).
    for (const [key] of [...bucket.entries]) {
      if (!overBudget()) return
      if (key === protectedKey) continue
      this.removeEntry(bucket, key, false)
    }
  }

  /**
   * Batch-hydrate Host-cached local thumbnails into L1 after an online Team timeline confirms
   * current authorization. Strictly local-only on Host (zero upstream requests on miss).
   */
  async hydrateTeamMessages(
    accountScope: string,
    conversationKey: string,
    messages: readonly TeamMessage[],
    signal?: AbortSignal,
  ): Promise<number> {
    if (!accountScope || !conversationKey || messages.length === 0) return 0
    if (currentAuthScope() !== accountScope) return 0
    const candidates: Array<{
      mediaRef: string
      mediaKey: string
      cacheKey: string
      scopes: string[]
      flightKey: string
    }> = []
    // Prioritize newest messages first (bottom of chat viewport).
    for (let index = messages.length - 1; index >= 0 && candidates.length < TEAM_MEDIA_THUMB_BATCH_SIZE; index -= 1) {
      const msg = messages[index]!
      if (msg.state !== 'published' || msg.contentStatus !== 'available' || msg.historyPreview) continue
      for (const media of msg.media) {
        if (candidates.length >= TEAM_MEDIA_THUMB_BATCH_SIZE) break
        if (!media.mimeType.startsWith('image/') || !media.ref.startsWith('team-app-media.')) continue
        if (media.width && media.height) {
          rememberGalleryImageDimensions(`team:${media.key}`, media.width, media.height)
        }
        const cacheKey = `team:${media.key}`
        if (this.current(accountScope, cacheKey) !== undefined) continue
        const flightKey = `${accountScope}:${cacheKey}`
        if (this.inFlightBatchKeys.has(flightKey)) continue
        candidates.push({
          mediaRef: media.ref,
          mediaKey: media.key,
          cacheKey,
          scopes: [`team-conv:${conversationKey}`, `team-msg:${msg.key}`],
          flightKey,
        })
      }
    }
    if (candidates.length === 0) return 0
    const itemFences = candidates.map(item => this.captureFence(accountScope, item.scopes, item.cacheKey))
    for (const item of candidates) this.inFlightBatchKeys.add(item.flightKey)
    try {
      const hits = await callArkme<Array<TeamMediaThumbCacheHit | null>>(
        'team.app.media-thumb.batch',
        { mediaRefs: candidates.map(item => item.mediaRef) },
        signal,
      )
      if (signal?.aborted || !Array.isArray(hits)) return 0
      let hydrated = 0
      for (let i = 0; i < candidates.length; i += 1) {
        const hit = hits[i]
        const item = candidates[i]!
        const itemFence = itemFences[i]!
        if (!hit || hit.mediaKey !== item.mediaKey || !hit.base64) continue
        if (!this.isFenceValid(itemFence)) continue
        const stored = this.putBase64(accountScope, item.cacheKey, item.scopes, hit.base64, {
          mediaType: hit.mimeType,
          ...(hit.width ? { width: hit.width } : {}),
          ...(hit.height ? { height: hit.height } : {}),
          variant: 'thumb',
        }, itemFence)
        if (stored !== undefined) hydrated += 1
      }
      return hydrated
    } catch {
      return 0
    } finally {
      for (const item of candidates) this.inFlightBatchKeys.delete(item.flightKey)
    }
  }
}

export const mediaPresentationStore = new MediaPresentationStoreImpl()

export function resetMediaPresentationStore(): void {
  mediaPresentationStore.resetAll()
}
