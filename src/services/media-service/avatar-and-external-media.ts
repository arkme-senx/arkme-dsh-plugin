import { createHash } from 'node:crypto'
import type OssDefault from 'ali-oss'
import { avatarReferenceDiagnostic, logArkmeAvatarDiagnostic } from '../../avatar-diagnostics.js'
import { DINGTALK_ARCHIVE_CHUNK_BYTES, DINGTALK_IMAGE_PREVIEW_MAX_BYTES, sniffDingTalkImageMimeType } from '../../dingtalk-archive-contract.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import { MAX_SELF_ROLE_AVATAR_BYTES, SelfRoleAvatarStore } from '../../self-role-avatar-store.js'
import type { ArkmeFileAssetDisplayItem, ArkmeImageBytes } from '../../types.js'
import type { ProfileService } from '../profile-service.js'
import { ArkmePluginError, waitForSharedRequest, type ServiceRuntime } from '../service.js'
import { inspectImageBytes, loadOptionalSharp, requestDesktopImageBridge } from '../sharp-loader.js'
import {
  AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES,
  AVATAR_CACHE_BATCH_MAX_REFS,
  AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES,
  DINGTALK_BUSY_RETRY_DELAYS_MS,
  DINGTALK_IMAGE_CACHE_MAX_BYTES,
  DINGTALK_IMAGE_CACHE_MAX_ENTRIES,
  DINGTALK_IMAGE_DOWNLOAD_CONCURRENCY,
  HEX_SHA256_RE,
  IMAGE_CACHE_MAX_BYTES,
  IMAGE_CACHE_MAX_ENTRIES,
  IMAGE_CACHE_TTL_MS,
  IMAGE_DOWNLOAD_CONCURRENCY,
  MAX_ARKME_IMAGE_BYTES,
  MAX_ARKME_PROFILE_IMAGE_BYTES,
  allowedSignedImageHost,
  avatarThumbnailStorageKey,
  cloneImageBytes,
  createAvatarThumbnail,
  imageFileIdFromRef,
  imageMediaType,
  md5Text,
  trustedSignedImageUrl,
  waitWithAbort,
  type ArkmeBotImageReader,
  type ArkmeDingTalkArchiveChunkReader,
  type ArkmeMediaDescriptor,
  type CacheEntry,
  type StoredMediaDescriptor,
} from './shared.js'

interface PendingAvatarAsset {
  generation: number
  session: ArkmeSessionCredentials
  uid: string
  started: boolean
  promise: Promise<ArkmeFileAssetDisplayItem | undefined>
  resolve: (asset: ArkmeFileAssetDisplayItem | undefined) => void
  reject: (error: unknown) => void
}

export interface AvatarAndExternalMediaDeps {
  runtime: ServiceRuntime
  profile: ProfileService
  botImages: ArkmeBotImageReader | undefined
  selfRoleAvatars: SelfRoleAvatarStore | undefined
  dingtalkArchiveReader: ArkmeDingTalkArchiveChunkReader | undefined
  getGeneration: () => number
  fetchMedia: (mediaRef: string, range?: string, signal?: AbortSignal) => Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }>
  fetchWithSafeCdnRedirect: (
    url: URL,
    options: { method?: 'GET' | 'HEAD'; headers?: Record<string, string>; signal?: AbortSignal; backgroundPriority?: 'short' | 'bulk' },
  ) => Promise<Response>
  getOssClient: (session: ArkmeSessionCredentials, signal?: AbortSignal) => Promise<OssDefault>
  downloadSignedImage: (signedUrl: URL, byteLimit: number, signal?: AbortSignal, scope?: string) => Promise<ArkmeImageBytes>
  queryFileAssetsForSession: (session: ArkmeSessionCredentials, fileAssetUids: readonly string[], signal?: AbortSignal) => Promise<ArkmeFileAssetDisplayItem[]>
  queryFileAssets: (fileAssetUids: readonly string[], signal?: AbortSignal) => Promise<ArkmeFileAssetDisplayItem[]>
}

/**
 * Single owner for avatar/image LRU caching, download concurrency semaphores,
 * batched file-asset avatar lookups, and DingTalk archive image caching/fetching.
 */
export class AvatarAndExternalMedia {
  private readonly imageCache = new Map<string, CacheEntry<ArkmeImageBytes>>()
  private readonly imageInFlight = new Map<string, Promise<ArkmeImageBytes>>()
  private imageCacheBytes = 0
  private activeImageDownloads = 0
  private readonly imageDownloadWaiters: Array<() => void> = []
  private readonly avatarAssets = new Map<string, PendingAvatarAsset>()
  private avatarAssetTimer: ReturnType<typeof setTimeout> | undefined
  private readonly localAvatarReads = new Map<string, Promise<ArkmeImageBytes | undefined>>()
  private readonly fileAssetAvatarUrlHints = new Map<string, { url: string; expiresAtMillis: number }>()
  private readonly dingtalkImageCache = new Map<string, { bytes: Uint8Array; mimeType: string }>()
  private dingtalkImageCacheBytes = 0
  private readonly dingtalkImageInFlight = new Map<string, { promise: Promise<{ bytes: Uint8Array; mimeType: string }>; controller: AbortController; waiters: number }>()
  private activeDingtalkDownloads = 0
  private readonly dingtalkDownloadWaiters: Array<() => void> = []

  constructor(private readonly deps: AvatarAndExternalMediaDeps) {}

  dispose(): void {
    clearTimeout(this.avatarAssetTimer)
    this.avatarAssetTimer = undefined
    for (const pending of this.avatarAssets.values()) pending.reject(new Error('Avatar image scope changed'))
    this.avatarAssets.clear()
    this.imageCache.clear()
    this.imageInFlight.clear()
    this.localAvatarReads.clear()
    this.fileAssetAvatarUrlHints.clear()
    this.dingtalkImageCache.clear()
    this.dingtalkImageCacheBytes = 0
    for (const pending of this.dingtalkImageInFlight.values()) pending.controller.abort()
    this.dingtalkImageInFlight.clear()
    this.dingtalkDownloadWaiters.splice(0).forEach(resolve => { resolve() })
    this.imageCacheBytes = 0
    this.imageDownloadWaiters.splice(0).forEach(resolve => { resolve() })
  }

  sourceThumbnailResponse(descriptor: StoredMediaDescriptor, image: ArkmeImageBytes) {
    const { chatSource: _private, ...presentation } = descriptor
    return {
      response: new Response(Buffer.from(image.data), {
        headers: {
          'content-type': image.mediaType,
          'content-length': String(image.bytes),
          'cache-control': 'private, no-store',
        },
      }),
      descriptor: presentation,
    }
  }

  cachedImage(cacheKey: string): ArkmeImageBytes | undefined {
    const cached = this.imageCache.get(cacheKey)
    if (cached === undefined) return undefined
    if (cached.expiresAtMillis <= Date.now()) {
      this.imageCache.delete(cacheKey)
      this.imageCacheBytes = Math.max(0, this.imageCacheBytes - cached.value.bytes)
      return undefined
    }
    this.imageCache.delete(cacheKey)
    this.imageCache.set(cacheKey, cached)
    return cloneImageBytes(cached.value)
  }

  cacheImage(cacheKey: string, value: ArkmeImageBytes): void {
    const previous = this.imageCache.get(cacheKey)
    if (previous !== undefined) this.imageCacheBytes = Math.max(0, this.imageCacheBytes - previous.value.bytes)
    const cached = cloneImageBytes(value)
    this.imageCache.delete(cacheKey)
    this.imageCache.set(cacheKey, { value: cached, expiresAtMillis: Date.now() + IMAGE_CACHE_TTL_MS })
    this.imageCacheBytes += cached.bytes
    while (this.imageCache.size > IMAGE_CACHE_MAX_ENTRIES || this.imageCacheBytes > IMAGE_CACHE_MAX_BYTES) {
      const oldestKey = this.imageCache.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = this.imageCache.get(oldestKey)
      this.imageCache.delete(oldestKey)
      if (oldest !== undefined) this.imageCacheBytes = Math.max(0, this.imageCacheBytes - oldest.value.bytes)
    }
  }

  evictImage(cacheKey: string): void {
    const previous = this.imageCache.get(cacheKey)
    if (previous === undefined) return
    this.imageCache.delete(cacheKey)
    this.imageCacheBytes = Math.max(0, this.imageCacheBytes - previous.value.bytes)
  }

  private cacheDingTalkImage(cacheKey: string, entry: { bytes: Uint8Array; mimeType: string }): void {
    if (entry.bytes.byteLength > DINGTALK_IMAGE_CACHE_MAX_BYTES) return
    const existing = this.dingtalkImageCache.get(cacheKey)
    if (existing !== undefined) {
      this.dingtalkImageCacheBytes -= existing.bytes.byteLength
      this.dingtalkImageCache.delete(cacheKey)
    }
    while (
      this.dingtalkImageCache.size >= DINGTALK_IMAGE_CACHE_MAX_ENTRIES
      || (this.dingtalkImageCacheBytes + entry.bytes.byteLength > DINGTALK_IMAGE_CACHE_MAX_BYTES && this.dingtalkImageCache.size > 0)
    ) {
      const oldestKey = this.dingtalkImageCache.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = this.dingtalkImageCache.get(oldestKey)
      this.dingtalkImageCache.delete(oldestKey)
      if (oldest !== undefined) this.dingtalkImageCacheBytes -= oldest.bytes.byteLength
    }
    this.dingtalkImageCache.set(cacheKey, entry)
    this.dingtalkImageCacheBytes += entry.bytes.byteLength
  }

  private async withDingTalkDownloadSlot<T>(
    generation: number,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> {
    while (this.activeDingtalkDownloads >= DINGTALK_IMAGE_DOWNLOAD_CONCURRENCY) {
      signal.throwIfAborted()
      if (this.deps.getGeneration() !== generation) {
        throw new ArkmePluginError('read-account-changed', '账号已切换，请刷新后重试', false, 409)
      }
      await new Promise<void>((resolve, reject) => {
        const onWake = () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = () => {
          const idx = this.dingtalkDownloadWaiters.indexOf(onWake)
          if (idx >= 0) this.dingtalkDownloadWaiters.splice(idx, 1)
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        }
        this.dingtalkDownloadWaiters.push(onWake)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    signal.throwIfAborted()
    if (this.deps.getGeneration() !== generation) {
      throw new ArkmePluginError('read-account-changed', '账号已切换，请刷新后重试', false, 409)
    }
    this.activeDingtalkDownloads += 1
    try {
      return await work()
    } finally {
      this.activeDingtalkDownloads = Math.max(0, this.activeDingtalkDownloads - 1)
      const next = this.dingtalkDownloadWaiters.shift()
      if (next !== undefined) next()
    }
  }

  async readDingTalkArchiveImage(
    userId: number,
    sha256: string,
    expectedSize: number,
    signal?: AbortSignal,
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const reader = this.deps.dingtalkArchiveReader
    if (reader === undefined) {
      throw new ArkmePluginError('dingtalk-archive-unavailable', '当前客户端暂不支持读取钉钉图片', false, 501)
    }
    if (!HEX_SHA256_RE.test(sha256) || !Number.isSafeInteger(expectedSize) || expectedSize <= 0 || expectedSize > DINGTALK_IMAGE_PREVIEW_MAX_BYTES) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '钉钉图片元数据无效', false, 400)
    }
    const cacheKey = `${String(userId)}:${sha256}`
    const cached = this.dingtalkImageCache.get(cacheKey)
    if (cached !== undefined) {
      this.dingtalkImageCache.delete(cacheKey)
      this.dingtalkImageCache.set(cacheKey, cached)
      return cached
    }
    signal?.throwIfAborted()
    const generation = this.deps.getGeneration()
    let shared = this.dingtalkImageInFlight.get(cacheKey)
    if (shared === undefined) {
      const sharedController = new AbortController()
      const promise = this.withDingTalkDownloadSlot(generation, sharedController.signal, async () => {
        const chunks: Uint8Array[] = []
        let offset = 0
        // Enforce chunk alignment matching DingTalkArchiveService.downloadChunk (512 KiB steps except final chunk).
        const maxChunks = Math.max(8, Math.ceil(expectedSize / DINGTALK_ARCHIVE_CHUNK_BYTES) + 4)
        let guard = 0
        while (offset < expectedSize) {
          sharedController.signal.throwIfAborted()
          if (this.deps.getGeneration() !== generation) {
            throw new ArkmePluginError('read-account-changed', '账号已切换，请刷新后重试', false, 409)
          }
          guard += 1
          if (guard > maxChunks) {
            throw new ArkmePluginError('dingtalk-archive-download-invalid', '钉钉图片分块数异常，未显示', true, 502)
          }
          let chunk: { offset: number; data: string } | undefined
          for (let attempt = 0; ; attempt += 1) {
            sharedController.signal.throwIfAborted()
            try {
              chunk = await reader.downloadChunk(sha256, offset, sharedController.signal)
              break
            } catch (error) {
              if (sharedController.signal.aborted) throw error
              const busy = error instanceof ArkmePluginError && error.code === 'dingtalk-archive-busy'
              const delay = DINGTALK_BUSY_RETRY_DELAYS_MS[attempt]
              if (!busy || delay === undefined || this.deps.getGeneration() !== generation) {
                throw error
              }
              const jitter = Math.floor(Math.random() * 150)
              await waitWithAbort(delay + jitter, sharedController.signal)
            }
          }
          if (
            !Number.isSafeInteger(chunk.offset)
            || chunk.offset <= offset
            || chunk.offset > expectedSize
            || (chunk.offset < expectedSize && chunk.offset % DINGTALK_ARCHIVE_CHUNK_BYTES !== 0)
          ) {
            throw new ArkmePluginError('dingtalk-archive-download-invalid', '钉钉图片分块异常，未显示', true, 502)
          }
          const block = Buffer.from(chunk.data, 'base64')
          if (block.byteLength !== chunk.offset - offset) {
            throw new ArkmePluginError('dingtalk-archive-download-invalid', '钉钉图片字节长度不符，未显示', true, 502)
          }
          chunks.push(block)
          offset = chunk.offset
        }
        const merged = new Uint8Array(expectedSize)
        let pos = 0
        for (const chunk of chunks) {
          merged.set(chunk, pos)
          pos += chunk.byteLength
        }
        const actualHash = createHash('sha256').update(merged).digest('hex')
        if (actualHash !== sha256) {
          throw new ArkmePluginError('dingtalk-archive-checksum-failed', '钉钉图片完整性校验失败，未显示', false, 502)
        }
        const mimeType = sniffDingTalkImageMimeType(merged)
        if (mimeType === undefined) {
          throw new ArkmePluginError('dingtalk-archive-unsupported-image', '该附件暂不支持图片预览', false, 415)
        }
        const entry = { bytes: merged, mimeType }
        if (this.deps.getGeneration() !== generation) {
          throw new ArkmePluginError('read-account-changed', '账号已切换，请刷新后重试', false, 409)
        }
        this.cacheDingTalkImage(cacheKey, entry)
        return entry
      }).finally(() => {
        if (this.dingtalkImageInFlight.get(cacheKey)?.promise === promise) {
          this.dingtalkImageInFlight.delete(cacheKey)
        }
      })
      shared = { promise, controller: sharedController, waiters: 0 }
      this.dingtalkImageInFlight.set(cacheKey, shared)
    }
    shared.waiters += 1
    try {
      return await waitForSharedRequest(shared.promise, signal)
    } finally {
      shared.waiters = Math.max(0, shared.waiters - 1)
      if (shared.waiters === 0 && signal?.aborted === true) {
        shared.controller.abort()
      }
    }
  }

  /**
   * Cache a short-lived signed avatar URL hint in memory only (never persisted to disk)
   * so the subsequent `readImage("file_asset://<uid>")` avoids an extra `/api/v1/files/assets/query` RPC.
   */
  seedFileAssetAvatarUrl(userId: number, fileAssetUid: string, rawUrl: string): void {
    if (!Number.isSafeInteger(userId) || userId <= 0) return
    const uid = fileAssetUid.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(uid)) return
    let parsed: URL
    try {
      parsed = new URL(rawUrl.trim())
    } catch {
      return
    }
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return
    if (!allowedSignedImageHost(this.deps.runtime.config.environment, parsed.hostname)) return
    const now = Date.now()
    for (const [k, entry] of this.fileAssetAvatarUrlHints) {
      if (entry.expiresAtMillis <= now) this.fileAssetAvatarUrlHints.delete(k)
    }
    const key = `${String(userId)}:${uid}`
    this.fileAssetAvatarUrlHints.delete(key)
    while (this.fileAssetAvatarUrlHints.size >= 32) {
      const oldest = this.fileAssetAvatarUrlHints.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.fileAssetAvatarUrlHints.delete(oldest)
    }
    this.fileAssetAvatarUrlHints.set(key, { url: parsed.toString(), expiresAtMillis: now + 55_000 })
  }

  /**
   * Peek a cached signed avatar URL hint. Entries remain cached for reuse until
   * their 55s TTL expires or a download attempt fails (in which case the caller evicts them).
   */
  private peekFileAssetAvatarUrlHint(userId: number, uid: string): string | undefined {
    const key = `${String(userId)}:${uid}`
    const entry = this.fileAssetAvatarUrlHints.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAtMillis <= Date.now()) {
      this.fileAssetAvatarUrlHints.delete(key)
      return undefined
    }
    return entry.url
  }

  async readImage(
    imageRef: string,
    options: { maxBytes?: number; signal?: AbortSignal; refresh?: boolean; cacheOnly?: boolean; thumbnail?: boolean } = {},
  ): Promise<ArkmeImageBytes> {
    const { runtime, profile, botImages } = this.deps
    options.signal?.throwIfAborted()
    const generation = this.deps.getGeneration()
    const session = await runtime.requireSession()
    const trimmedRef = imageRef.trim()
    const assetMatch = /^file_asset:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(trimmedRef)
    if (assetMatch !== null) return await this.readFileAssetImage(session, assetMatch[1]!, options, generation)
    const isProfileImage = trimmedRef.startsWith('arkme-profile-image-v1.')
    const isBotImage = trimmedRef.startsWith('arkme-bot-image-v1.')
    const isHistoricalAvatar = trimmedRef.startsWith('arkme-avatar-snapshot-v1.')
    const isSelfRoleImage = trimmedRef.startsWith('arkme-self-role-image-v1.')
    const isAvatar = isProfileImage || isBotImage || isHistoricalAvatar
    if (options.cacheOnly && !isAvatar) throw new ArkmePluginError('image-cache-miss', '本地没有可用的头像', false, 404)
    const maximumBytes = isAvatar ? MAX_ARKME_PROFILE_IMAGE_BYTES
      : isSelfRoleImage ? MAX_SELF_ROLE_AVATAR_BYTES : MAX_ARKME_IMAGE_BYTES
    const byteLimit = Math.min(maximumBytes, Math.max(1, Math.trunc(options.maxBytes ?? maximumBytes)))
    const wantThumbnail = options.thumbnail === true && isAvatar
    const cacheKey = `${String(session.userId)}:${String(byteLimit)}:${trimmedRef}`
    const thumbCacheKey = wantThumbnail ? `${String(session.userId)}:thumb128:${String(byteLimit)}:${trimmedRef}` : undefined
    const profileRef = isProfileImage ? await profile.openProfileImageRef(trimmedRef, session.userId) : undefined
    // Versioned profile refs embed an HMAC of the presentation URL identity, so bytes stay valid until the version changes.
    // Legacy versionless profile refs keep the 24h TTL to bound staleness.
    const avatarMaxAgeMillis = isProfileImage && profileRef?.imageVersion === undefined ? 24 * 60 * 60_000 : undefined
    if (wantThumbnail && options.refresh !== true) {
      const memThumb = this.cachedImage(thumbCacheKey!)
      if (memThumb !== undefined) return memThumb
      const diskThumbKey = avatarThumbnailStorageKey(trimmedRef)
      const persistedThumb = await runtime.stateStore.readAvatarCache?.(session.userId, diskThumbKey, avatarMaxAgeMillis).catch(() => undefined)
      if (persistedThumb !== undefined && persistedThumb.bytes <= byteLimit) {
        await this.assertImageAccount(session, generation)
        this.cacheImage(thumbCacheKey!, persistedThumb)
        return cloneImageBytes(persistedThumb)
      }
    }
    const persisted = isAvatar ? await runtime.stateStore.readAvatarCache?.(session.userId, trimmedRef, avatarMaxAgeMillis).catch(() => undefined) : undefined
    if (persisted !== undefined && options.refresh !== true) {
      if (wantThumbnail && persisted.bytes <= maximumBytes && persisted.bytes > AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES) {
        await this.assertImageAccount(session, generation)
        const thumb = await createAvatarThumbnail(persisted)
        options.signal?.throwIfAborted()
        await this.assertImageAccount(session, generation)
        if (thumb !== undefined && thumb.bytes <= byteLimit) {
          this.cacheImage(thumbCacheKey!, thumb)
          void runtime.stateStore.writeAvatarCache?.(session.userId, avatarThumbnailStorageKey(trimmedRef), thumb).catch(() => undefined)
          return cloneImageBytes(thumb)
        }
      }
      if (persisted.bytes <= byteLimit) {
        await this.assertImageAccount(session, generation)
        if (!options.cacheOnly) this.cacheImage(cacheKey, persisted)
        return cloneImageBytes(persisted)
      }
    }
    if (options.cacheOnly) throw new ArkmePluginError('image-cache-miss', '本地没有可用的头像', false, 404)
    if (isBotImage) {
      try {
        if (botImages === undefined) throw new ArkmePluginError('bot-image-ref-invalid', 'Bot 头像引用不可用', false, 403)
        await botImages.openBotImageRef(trimmedRef, session.userId)
      } catch (error) {
        // The account-scoped DB row authorizes historical local bytes, never an expired upstream URL.
        if (persisted !== undefined && persisted.bytes <= byteLimit) return cloneImageBytes(persisted)
        throw error
      }
    }
    const cached = options.refresh === true ? undefined : this.cachedImage(cacheKey)
    if (cached !== undefined) return cached
    const existing = this.imageInFlight.get(cacheKey)
    if (existing !== undefined) return cloneImageBytes(await existing)
    const expiredProfile = isProfileImage && persisted === undefined && avatarMaxAgeMillis !== undefined
      ? await runtime.stateStore.readAvatarCache?.(session.userId, trimmedRef, Infinity).catch(() => undefined)
      : undefined
    const inFlight = this.imageInFlight.get(cacheKey)
    if (inFlight !== undefined) return cloneImageBytes(await inFlight)
    const startedAtMillis = Date.now()
    const pending = this.withImageDownloadPermit(
      async () => await this.readImageUncached(session, trimmedRef, byteLimit, options.signal, isProfileImage && (options.refresh === true || expiredProfile !== undefined)),
      options.signal,
    )
    this.imageInFlight.set(cacheKey, pending)
    try {
      const value = await pending
      if (isAvatar) await this.assertImageAccount(session, generation)
      this.cacheImage(cacheKey, value)
      if (isAvatar) {
        await runtime.stateStore.writeAvatarCache?.(session.userId, trimmedRef, value).catch(() => { console.warn('dsh-arkme: avatar_cache_write_failed') })
        const diskThumbKey = avatarThumbnailStorageKey(trimmedRef)
        const memThumbSuffix = `:${trimmedRef}`
        const memThumbPrefix = `${String(session.userId)}:thumb128:`
        for (const [existingKey, existingEntry] of this.imageCache) {
          if (existingKey.startsWith(memThumbPrefix) && existingKey.endsWith(memThumbSuffix)) {
            this.imageCache.delete(existingKey)
            this.imageCacheBytes -= existingEntry.value.bytes
          }
        }
        if (value.bytes > AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES) {
          const thumb = await createAvatarThumbnail(value)
          await this.assertImageAccount(session, generation)
          if (thumb !== undefined) {
            if (thumbCacheKey !== undefined) this.cacheImage(thumbCacheKey, thumb)
            void runtime.stateStore.writeAvatarCache?.(session.userId, diskThumbKey, thumb).catch(() => undefined)
            if (wantThumbnail && thumb.bytes <= byteLimit) return cloneImageBytes(thumb)
          } else {
            void runtime.stateStore.deleteAvatarCache?.(session.userId, diskThumbKey).catch(() => undefined)
          }
        } else {
          void runtime.stateStore.deleteAvatarCache?.(session.userId, diskThumbKey).catch(() => undefined)
        }
      }
      return cloneImageBytes(value)
    } catch (error) {
      options.signal?.throwIfAborted()
      if (isProfileImage && error instanceof ArkmePluginError && ['image-ref-unavailable', 'image-ref-invalid'].includes(error.code)) {
        const previous = this.imageCache.get(cacheKey)
        if (previous && this.imageCache.delete(cacheKey)) this.imageCacheBytes -= previous.value.bytes
        if (thumbCacheKey !== undefined) {
          const prevThumb = this.imageCache.get(thumbCacheKey)
          if (prevThumb && this.imageCache.delete(thumbCacheKey)) this.imageCacheBytes -= prevThumb.value.bytes
        }
        await runtime.stateStore.deleteAvatarCache?.(session.userId, trimmedRef).catch(() => undefined)
        throw error
      }
      if (isProfileImage) await this.assertImageAccount(session, generation)
      const fallback = persisted ?? expiredProfile
      const transient = !(error instanceof ArkmePluginError) || error.httpStatus >= 500 || error.httpStatus === 429
      if (fallback !== undefined && fallback.bytes <= byteLimit && (!isProfileImage || transient)) return cloneImageBytes(fallback)
      if (isProfileImage) {
        logArkmeAvatarDiagnostic('image_read_failed', {
          environment: runtime.config.environment,
          viewerUserId: session.userId,
          ...avatarReferenceDiagnostic(trimmedRef),
          durationMillis: Math.max(0, Date.now() - startedAtMillis),
        }, error)
      }
      throw error
    } finally {
      if (this.imageInFlight.get(cacheKey) === pending) this.imageInFlight.delete(cacheKey)
    }
  }

  /**
   * Cache-first background avatar warming for directory scans.
   * Never forces an upstream re-download when valid bytes are already persisted locally;
   * ensures a compact 128px thumbnail exists on disk for fast subsequent restarts.
   */
  async warmAvatarImage(imageRef: string, signal?: AbortSignal): Promise<'cached' | 'updated'> {
    signal?.throwIfAborted()
    const trimmedRef = imageRef.trim()
    if (trimmedRef === '') return 'cached'
    try {
      await this.readImage(trimmedRef, { cacheOnly: true, thumbnail: true, ...(signal ? { signal } : {}) })
      return 'cached'
    } catch (error) {
      if (signal?.aborted) throw error
      if (!(error instanceof ArkmePluginError) || error.code !== 'image-cache-miss') throw error
    }
    await this.readImage(trimmedRef, { ...(signal ? { signal } : {}) })
    return 'updated'
  }

  /** Bounded, account-scoped batch probe of locally cached avatars (0 upstream network calls). */
  async readCachedImagesBatch(
    imageRefs: readonly string[],
    options: { thumbnail?: boolean; maxBytes?: number; signal?: AbortSignal } = {},
  ): Promise<Array<ArkmeImageBytes | null>> {
    options.signal?.throwIfAborted()
    if (!Array.isArray(imageRefs) || imageRefs.length > AVATAR_CACHE_BATCH_MAX_REFS) {
      throw new ArkmePluginError('image-batch-invalid', '批量读取本地头像数量超出限制', false, 400)
    }
    if (imageRefs.length === 0) return []
    const generation = this.deps.getGeneration()
    const session = await this.deps.runtime.requireSession()
    let remainingBudget = Math.min(
      AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES,
      Math.max(1, Math.trunc(options.maxBytes ?? AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES)),
    )
    const thumbnail = options.thumbnail === true
    const resolvedByRef = new Map<string, ArkmeImageBytes | null>()
    const results: Array<ArkmeImageBytes | null> = []
    for (const rawRef of imageRefs) {
      options.signal?.throwIfAborted()
      const ref = typeof rawRef === 'string' ? rawRef.trim() : ''
      if (ref === '' || ref.length > 16_384) {
        results.push(null)
        continue
      }
      if (resolvedByRef.has(ref)) {
        const reused = resolvedByRef.get(ref) ?? null
        results.push(reused === null ? null : cloneImageBytes(reused))
        continue
      }
      if (remainingBudget <= 0) {
        results.push(null)
        continue
      }
      let hit: ArkmeImageBytes | null = null
      try {
        const candidate = await this.readImage(ref, {
          cacheOnly: true,
          thumbnail,
          maxBytes: Math.min(MAX_ARKME_PROFILE_IMAGE_BYTES, remainingBudget),
          ...(options.signal ? { signal: options.signal } : {}),
        })
        if (candidate.bytes <= remainingBudget) {
          hit = candidate
          remainingBudget -= candidate.bytes
        }
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (error instanceof ArkmePluginError && ['auth-required', 'image-account-changed'].includes(error.code)) {
          throw error
        }
        hit = null
      }
      resolvedByRef.set(ref, hit)
      results.push(hit === null ? null : cloneImageBytes(hit))
    }
    options.signal?.throwIfAborted()
    await this.assertImageAccount(session, generation)
    return results
  }

  /** Immutable asset bytes survive URL expiry and Host restarts in the existing avatar store. */
  private async readFileAssetImage(
    session: ArkmeSessionCredentials,
    uid: string,
    options: { maxBytes?: number; signal?: AbortSignal; refresh?: boolean; cacheOnly?: boolean },
    generation: number,
  ): Promise<ArkmeImageBytes> {
    await this.assertImageAccount(session, generation)
    options.signal?.throwIfAborted()
    const byteLimit = Math.min(MAX_SELF_ROLE_AVATAR_BYTES, Math.max(1, Math.trunc(options.maxBytes ?? MAX_SELF_ROLE_AVATAR_BYTES)))
    const diskKey = `asset:${this.deps.runtime.config.environment}:${uid}`
    const cacheKey = `${session.userId}:${byteLimit}:${diskKey}`
    const cached = this.cachedImage(cacheKey)
    if (cached !== undefined) return cached
    if (options.cacheOnly) {
      const value = await this.readLocalFileAssetImage(session, uid, diskKey, byteLimit, generation)
      options.signal?.throwIfAborted()
      await this.assertImageAccount(session, generation)
      if (value === undefined) throw new ArkmePluginError('image-cache-miss', '本地没有可用的资产头像', false, 404)
      this.cacheImage(cacheKey, value)
      return cloneImageBytes(value)
    }
    let pending = this.imageInFlight.get(cacheKey)
    if (pending === undefined) {
      pending = this.loadFileAssetImage(session, uid, diskKey, byteLimit, generation)
      this.imageInFlight.set(cacheKey, pending)
    }
    try {
      const value = await pending
      options.signal?.throwIfAborted()
      await this.assertImageAccount(session, generation)
      this.cacheImage(cacheKey, value)
      return cloneImageBytes(value)
    } finally {
      if (this.imageInFlight.get(cacheKey) === pending) this.imageInFlight.delete(cacheKey)
    }
  }

  private async assertImageAccount(session: ArkmeSessionCredentials, generation: number): Promise<void> {
    const current = await this.deps.runtime.requireSession()
    if (generation !== this.deps.getGeneration() || current.userId !== session.userId) {
      throw new ArkmePluginError('image-account-changed', '账号已切换，请重试', false, 409)
    }
  }

  private async validAvatar(image: ArkmeImageBytes, byteLimit: number): Promise<boolean> {
    if (image.bytes <= 0 || image.bytes !== image.data.byteLength || image.bytes > byteLimit
      || imageMediaType(image.data) !== image.mediaType) return false
    const maxPixels = 64 * 1024 * 1024
    try {
      const sharp = await loadOptionalSharp()
      if (sharp !== undefined) {
        // Decode one full frame, not just metadata or the magic bytes. Bound pixel memory.
        await sharp(image.data, { failOn: 'warning', limitInputPixels: maxPixels })
          .resize(1, 1).raw().toBuffer()
        return true
      }
      const bytes = Buffer.isBuffer(image.data)
        ? image.data
        : Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength)
      const inspected = inspectImageBytes(bytes)
      if (inspected === undefined || inspected.width * inspected.height > maxPixels) return false
      if (inspected.format === 'png' || inspected.format === 'jpeg') {
        const bridged = await requestDesktopImageBridge('image.validate', {
          contentBase64: bytes.toString('base64'),
          maxPixels,
        }).catch(() => undefined)
        if (bridged !== undefined && typeof bridged.valid === 'boolean') return bridged.valid
      }
      return true
    } catch { return false }
  }

  private async readLocalFileAssetImage(
    session: ArkmeSessionCredentials,
    uid: string,
    diskKey: string,
    byteLimit: number,
    generation: number,
  ): Promise<ArkmeImageBytes | undefined> {
    const { runtime, selfRoleAvatars } = this.deps
    const key = `${generation}:${session.userId}:${byteLimit}:${diskKey}`
    let pending = this.localAvatarReads.get(key)
    if (pending === undefined) {
      pending = (async () => {
        const persisted = await runtime.stateStore.readAvatarCache?.(session.userId, diskKey).catch(() => undefined)
        if (persisted !== undefined && await this.validAvatar(persisted, byteLimit)) return persisted
        await this.assertImageAccount(session, generation)
        const localRef = await runtime.stateStore.selfRoleAvatarLocalRef?.(session.userId, uid).catch(() => undefined)
        const original = localRef === undefined ? undefined
          : await selfRoleAvatars?.read(session.userId, localRef, byteLimit).catch(() => undefined)
        return original !== undefined && await this.validAvatar(original, byteLimit) ? original : undefined
      })()
      this.localAvatarReads.set(key, pending)
    }
    try {
      const value = await pending
      await this.assertImageAccount(session, generation)
      return value
    } finally {
      if (this.localAvatarReads.get(key) === pending) this.localAvatarReads.delete(key)
    }
  }

  private async loadFileAssetImage(
    session: ArkmeSessionCredentials,
    uid: string,
    diskKey: string,
    byteLimit: number,
    generation: number,
  ): Promise<ArkmeImageBytes> {
    const { runtime } = this.deps
    let value = await this.readLocalFileAssetImage(session, uid, diskKey, byteLimit, generation)
    if (value === undefined) {
      await this.assertImageAccount(session, generation)
      const hintUrl = this.peekFileAssetAvatarUrlHint(session.userId, uid)
      if (hintUrl !== undefined) {
        try {
          const hinted = await this.withImageDownloadPermit(async () => {
            await this.assertImageAccount(session, generation)
            return await this.deps.downloadSignedImage(
              trustedSignedImageUrl(runtime.config.environment, hintUrl), byteLimit, undefined, runtime.requestScope(session.userId),
            )
          })
          if (await this.validAvatar(hinted, byteLimit)) {
            value = hinted
          } else {
            this.fileAssetAvatarUrlHints.delete(`${String(session.userId)}:${uid}`)
          }
        } catch (error) {
          this.fileAssetAvatarUrlHints.delete(`${String(session.userId)}:${uid}`)
          if (error instanceof ArkmePluginError && error.code === 'image-account-changed') throw error
        }
      }
    }
    if (value === undefined) {
      await this.assertImageAccount(session, generation)
      const asset = await this.queueAvatarAsset(session, uid, generation)
      const url = asset?.previewUrl ?? asset?.downloadUrl
      if (url === undefined) throw new ArkmePluginError('image-ref-unavailable', '历史头像当前不可用', true, 404)
      await this.assertImageAccount(session, generation)
      value = await this.withImageDownloadPermit(async () => {
        await this.assertImageAccount(session, generation)
        return await this.deps.downloadSignedImage(
          trustedSignedImageUrl(runtime.config.environment, url), byteLimit, undefined, runtime.requestScope(session.userId),
        )
      })
      if (!await this.validAvatar(value, byteLimit)) {
        throw new ArkmePluginError('image-bytes-invalid', '头像数据损坏，请重试', true, 502)
      }
    }
    await this.assertImageAccount(session, generation)
    await runtime.stateStore.writeAvatarCache?.(session.userId, diskKey, value).catch(() => {
      console.warn('dsh-arkme: avatar_cache_write_failed')
    })
    return value
  }

  private queueAvatarAsset(session: ArkmeSessionCredentials, uid: string, generation: number): Promise<ArkmeFileAssetDisplayItem | undefined> {
    const key = `${session.userId}:${uid}`
    const existing = this.avatarAssets.get(key)
    if (existing !== undefined) return existing.promise
    let resolve!: PendingAvatarAsset['resolve']
    let reject!: PendingAvatarAsset['reject']
    const promise = new Promise<ArkmeFileAssetDisplayItem | undefined>((done, fail) => { resolve = done; reject = fail })
    this.avatarAssets.set(key, { session, uid, generation, started: false, promise, resolve, reject })
    // Host calls arrive through separate HTTP requests; allow one short window to collect them.
    this.avatarAssetTimer ??= setTimeout(() => { this.avatarAssetTimer = undefined; void this.flushAvatarAssets() }, 8)
    return promise
  }

  private async flushAvatarAssets(): Promise<void> {
    const groups = new Map<number, Array<[string, PendingAvatarAsset]>>()
    for (const entry of this.avatarAssets.entries()) {
      if (entry[1].started) continue
      entry[1].started = true
      const group = groups.get(entry[1].session.userId) ?? []
      group.push(entry)
      groups.set(entry[1].session.userId, group)
    }
    for (const group of groups.values()) {
      for (let start = 0; start < group.length; start += 50) {
        const batch = group.slice(start, start + 50)
        try {
          await this.assertImageAccount(batch[0]![1].session, batch[0]![1].generation)
          const items = await this.deps.queryFileAssetsForSession(batch[0]![1].session, batch.map(([, pending]) => pending.uid))
          const byUid = new Map(items.map(item => [item.fileAssetUid, item]))
          for (const [, pending] of batch) pending.resolve(byUid.get(pending.uid))
        } catch (error) {
          for (const [, pending] of batch) pending.reject(error)
        } finally {
          for (const [key, pending] of batch) if (this.avatarAssets.get(key) === pending) this.avatarAssets.delete(key)
        }
      }
    }
  }

  async withImageDownloadPermit<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    if (this.activeImageDownloads < IMAGE_DOWNLOAD_CONCURRENCY) {
      this.activeImageDownloads += 1
    } else {
      await new Promise<void>((resolve, reject) => {
        const wake = (): void => {
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) {
            if (this.activeImageDownloads < IMAGE_DOWNLOAD_CONCURRENCY) {
              this.imageDownloadWaiters.shift()?.()
            }
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
            return
          }
          this.activeImageDownloads += 1
          resolve()
        }
        const onAbort = (): void => {
          const index = this.imageDownloadWaiters.indexOf(wake)
          if (index >= 0) this.imageDownloadWaiters.splice(index, 1)
          reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
        }
        if (signal !== undefined) {
          if (signal.aborted) { onAbort(); return }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        this.imageDownloadWaiters.push(wake)
      })
    }
    try {
      signal?.throwIfAborted()
      return await operation()
    } finally {
      this.activeImageDownloads = Math.max(0, this.activeImageDownloads - 1)
      if (this.activeImageDownloads < IMAGE_DOWNLOAD_CONCURRENCY) {
        this.imageDownloadWaiters.shift()?.()
      }
    }
  }

  private async readImageUncached(
    session: ArkmeSessionCredentials,
    imageRef: string,
    byteLimit: number,
    signal?: AbortSignal,
    refreshProfile = false,
  ): Promise<ArkmeImageBytes> {
    const { runtime, profile, botImages, selfRoleAvatars } = this.deps
    if (imageRef.trim().startsWith('arkme-self-role-image-v1.')) {
      if (selfRoleAvatars === undefined) throw new ArkmePluginError('self-role-avatar-missing', '本地角色头像不可用', false, 404)
      return await selfRoleAvatars.read(session.userId, imageRef.trim(), byteLimit)
    }
    if (imageRef.trim().startsWith('arkme-bot-image-v1.')) {
      if (botImages === undefined) throw new ArkmePluginError('bot-image-ref-invalid', 'Bot 头像引用不可用', false, 403)
      const reference = await botImages.openBotImageRef(imageRef, session.userId)
      return await this.deps.downloadSignedImage(
        trustedSignedImageUrl(runtime.config.environment, reference.sourceUrl),
        byteLimit,
        signal,
        runtime.requestScope(session.userId),
      )
    }
    if (imageRef.trim().startsWith('arkme-media-v1.')) {
      const { response, descriptor } = await this.deps.fetchMedia(imageRef.trim(), undefined, signal)
      if (!descriptor.mimeType.trim().toLowerCase().startsWith('image/')) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('image-type-unsupported', '该媒体引用不是图片', false, 415)
      }
      return await this.imageBytesFromResponse(response, byteLimit)
    }
    if (imageRef.trim().startsWith('arkme-avatar-snapshot-v1.')) {
      const reference = await profile.openHistoricalAvatarRef(imageRef, session.userId)
      const signedUrl = await profile.resolveHistoricalAvatarUrl(
        reference.ownerUserId,
        reference.avatarRef,
        session,
        signal,
        refreshProfile,
      )
      if (signedUrl === undefined || signedUrl === '') {
        throw new ArkmePluginError('image-ref-unavailable', '历史头像快照当前不可用', false, 404)
      }
      try {
        return await this.deps.downloadSignedImage(
          trustedSignedImageUrl(runtime.config.environment, signedUrl),
          byteLimit,
          signal,
          runtime.requestScope(session.userId),
        )
      } catch (error) {
        signal?.throwIfAborted()
        if (refreshProfile || !(error instanceof ArkmePluginError) || error.code !== 'image-download-failed') {
          throw error
        }
        const refreshedUrl = await profile.resolveHistoricalAvatarUrl(
          reference.ownerUserId,
          reference.avatarRef,
          session,
          signal,
          true,
        )
        if (refreshedUrl === undefined || refreshedUrl === '') {
          throw new ArkmePluginError('image-ref-unavailable', '历史头像快照当前不可用', false, 404)
        }
        return await this.deps.downloadSignedImage(
          trustedSignedImageUrl(runtime.config.environment, refreshedUrl),
          byteLimit,
          signal,
          runtime.requestScope(session.userId),
        )
      }
    }
    if (imageRef.trim().startsWith('arkme-profile-image-v1.')) {
      const reference = await profile.openProfileImageRef(imageRef, session.userId)
      const matchesVersion = async (candidate: string): Promise<boolean> => (
        typeof profile.matchesProfileImageVersion === 'function'
          ? await profile.matchesProfileImageVersion(reference, candidate)
          : reference.imageVersion === undefined
      )
      if (reference.targetUserId === session.userId) {
        let snapshot = await runtime.stateStore.cachedProfile(session.userId)
        if (refreshProfile || (snapshot.profile?.avatarRef.trim() ?? '') === '') {
          try {
            snapshot = await profile.refreshProfileForSession(session)
          } catch (error) {
            if (refreshProfile) throw error
            // A missing current-user profile may still fall back to the public profile below.
          }
        }
        const ownAvatarUrl = snapshot.profile?.avatarUrl
        if (ownAvatarUrl !== undefined && ownAvatarUrl !== '' && await matchesVersion(ownAvatarUrl)) {
          try {
            return await this.deps.downloadSignedImage(
              trustedSignedImageUrl(runtime.config.environment, ownAvatarUrl), byteLimit, signal, runtime.requestScope(session.userId),
            )
          } catch (error) {
            signal?.throwIfAborted()
            if (refreshProfile || !(error instanceof ArkmePluginError) || error.code !== 'image-download-failed') {
              throw error
            }
            const refreshedSnapshot = await profile.refreshProfileForSession(session)
            const refreshedOwnAvatarUrl = refreshedSnapshot.profile?.avatarUrl
            if (refreshedOwnAvatarUrl === undefined || refreshedOwnAvatarUrl === ''
              || !(await matchesVersion(refreshedOwnAvatarUrl))) throw error
            return await this.deps.downloadSignedImage(
              trustedSignedImageUrl(runtime.config.environment, refreshedOwnAvatarUrl), byteLimit, signal, runtime.requestScope(session.userId),
            )
          }
        }
        const ownAvatarAssetRef = snapshot.profile?.avatarAssetRef?.trim() ?? ''
        const assetMatch = /^file_asset:\/\/([A-Za-z0-9_-]{8,128})$/.exec(ownAvatarAssetRef)
        if (assetMatch !== null && await matchesVersion(ownAvatarAssetRef)) {
          const asset = (await this.deps.queryFileAssets([assetMatch[1]!], signal))
            .find(item => item.fileAssetUid === assetMatch[1])
          const assetUrl = asset?.previewUrl ?? asset?.downloadUrl
          if (assetUrl !== undefined) {
            return await this.deps.downloadSignedImage(
              trustedSignedImageUrl(runtime.config.environment, assetUrl), byteLimit, signal, runtime.requestScope(session.userId),
            )
          }
        }
        const ownAvatarRef = snapshot.profile?.avatarRef.trim() ?? ''
        if (reference.imageVersion === undefined && ownAvatarRef !== '' && !ownAvatarRef.startsWith('arkme-profile-image-v1.')) {
          return await this.readImage(ownAvatarRef, {
            maxBytes: byteLimit,
            ...(signal === undefined ? {} : { signal }),
          })
        }
      }
      if (!refreshProfile && profile.cachedPublicProfileAvatar(session.userId, reference.targetUserId) === undefined) {
        await profile.waitForTimelineAvatar(session.userId, reference.targetUserId, signal)
        signal?.throwIfAborted()
      }
      const cachedAvatarUrl = refreshProfile ? undefined : profile.cachedPublicProfileAvatar(session.userId, reference.targetUserId)
      let avatarUrl = cachedAvatarUrl
      if (avatarUrl === undefined) {
        avatarUrl = (await (refreshProfile
          ? profile.publicProfileSummariesByUserIds([reference.targetUserId], session, signal, 0)
          : profile.publicProfilesByUserIds([reference.targetUserId], session, signal)))
          .get(reference.targetUserId)?.avatarUrl
      }
      if (avatarUrl === undefined) throw new ArkmePluginError('image-ref-unavailable', 'Arkme头像当前不可用', true, 404)
      await profile.assertProfileImageVersion(reference, avatarUrl)
      try {
        return await this.deps.downloadSignedImage(
          trustedSignedImageUrl(runtime.config.environment, avatarUrl), byteLimit, signal, runtime.requestScope(session.userId),
        )
      } catch (error) {
        signal?.throwIfAborted()
        if (refreshProfile || !(error instanceof ArkmePluginError) || error.code !== 'image-download-failed') throw error
        await profile.invalidatePublicProfile(session.userId, reference.targetUserId)
        const refreshedUrl = (await profile.publicProfileSummariesByUserIds([reference.targetUserId], session, signal, 0))
          .get(reference.targetUserId)?.avatarUrl
        if (refreshedUrl === undefined) throw new ArkmePluginError('image-ref-unavailable', 'Arkme头像当前不可用', false, 404)
        await profile.assertProfileImageVersion(reference, refreshedUrl)
        return await this.deps.downloadSignedImage(
          trustedSignedImageUrl(runtime.config.environment, refreshedUrl), byteLimit, signal, runtime.requestScope(session.userId),
        )
      }
    }
    const fileId = imageFileIdFromRef(imageRef, session.userId)
    const objectPath = `${md5Text(String(session.userId))}/${String(session.userId)}/${fileId}`
    let signedUrlText: string
    try {
      const client = await this.deps.getOssClient(session, signal)
      signedUrlText = client.signatureUrl(objectPath, {
        method: 'GET',
        expires: 120,
        process: 'image/resize,w_512',
      })
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      throw new ArkmePluginError('image-sign-failed', 'Arkme 图片授权签名失败', true, 502, { cause: error })
    }
    let signedUrl: URL
    try {
      signedUrl = new URL(signedUrlText)
    } catch (error) {
      throw new ArkmePluginError('image-sign-contract-invalid', 'Arkme 图片授权响应无效', true, 502, { cause: error })
    }
    let signedPath: string
    try {
      signedPath = decodeURIComponent(signedUrl.pathname).replace(/^\/+/, '')
    } catch (error) {
      throw new ArkmePluginError('image-sign-contract-invalid', 'Arkme 图片授权路径无效', true, 502, { cause: error })
    }
    if (signedUrl.protocol !== 'https:' || signedUrl.username !== '' || signedUrl.password !== ''
      || !allowedSignedImageHost(runtime.config.environment, signedUrl.hostname) || signedPath !== objectPath) {
      throw new ArkmePluginError('image-sign-target-rejected', 'Arkme 图片授权目标不受信任', false, 502)
    }
    return await this.deps.downloadSignedImage(signedUrl, byteLimit, signal, runtime.requestScope(session.userId))
  }

  async downloadSignedImage(
    signedUrl: URL,
    byteLimit: number,
    signal?: AbortSignal,
    scope = 'public',
  ): Promise<ArkmeImageBytes> {
    return await this.deps.runtime.requestCoordinator.run({
      scope,
      lane: 'image',
      service: 'oss',
      ...(signal === undefined ? {} : { signal }),
      operation: async coordinatedSignal => await this.downloadSignedImageDirect(
        signedUrl, byteLimit, coordinatedSignal,
      ),
    })
  }

  private async downloadSignedImageDirect(
    signedUrl: URL,
    byteLimit: number,
    signal: AbortSignal,
  ): Promise<ArkmeImageBytes> {
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeoutMs = Math.min(this.deps.runtime.config.requestTimeoutMs, 15_000)
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await this.deps.fetchWithSafeCdnRedirect(signedUrl, {
        method: 'GET',
        headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif' },
        signal: controller.signal,
        backgroundPriority: 'short',
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('image-download-failed', `Arkme 图片读取返回 HTTP ${response.status}`, true, 502)
      }
      return await this.imageBytesFromResponse(response, byteLimit)
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error)?.name === 'AbortError' || controller.signal.aborted) {
        throw new ArkmePluginError('image-download-timeout', 'Arkme 图片读取超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('image-download-failed', '无法读取 Arkme 图片', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  private async imageBytesFromResponse(response: Response, byteLimit: number): Promise<ArkmeImageBytes> {
    const declaredLength = Number(response.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > byteLimit) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('image-too-large', 'Arkme 图片超过读取大小限制', false, 413)
    }
    if (response.body === null) {
      throw new ArkmePluginError('image-response-empty', 'Arkme 图片响应为空', true, 502)
    }
    const chunks: Uint8Array[] = []
    let bytes = 0
    const reader = response.body.getReader()
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        bytes += next.value.byteLength
        if (bytes > byteLimit) {
          await reader.cancel().catch(() => undefined)
          throw new ArkmePluginError('image-too-large', 'Arkme 图片超过读取大小限制', false, 413)
        }
        chunks.push(next.value)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
    }
    if (bytes === 0) throw new ArkmePluginError('image-response-empty', 'Arkme 图片响应为空', true, 502)
    const data = new Uint8Array(bytes)
    let offset = 0
    for (const chunk of chunks) {
      data.set(chunk, offset)
      offset += chunk.byteLength
    }
    const mediaType = imageMediaType(data)
    if (mediaType === undefined) {
      throw new ArkmePluginError('image-type-unsupported', 'Arkme 图片不是受支持的 PNG、JPEG、WebP 或 GIF', false, 415)
    }
    return { mediaType, bytes, data }
  }
}
