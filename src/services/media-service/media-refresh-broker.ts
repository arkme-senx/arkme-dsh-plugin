import { createHash, randomUUID } from 'node:crypto'
import { arkmeMediaKind, arkmeNormalizedFileMimeType } from '../../file-transfer-contract.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import { normalizeStickerMeta } from '../../sticker-pack-contract.js'
import type { ArkmeContentBlock, ArkmeTimelineItem, ArkmeTimelinePage } from '../../types.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { isRecordDynamicPhotoMotion, recordDynamicPhotoGroups } from '../dynamic-photo.js'
import {
  ArkmePluginError,
  fetchWithRuntimePool,
  objectValue,
  stringValue,
  type PersistedMediaRefRecovery,
  type ServiceRuntime,
} from '../service.js'
import {
  MAX_MEDIA_REFS,
  MAX_PENDING_MEDIA_REF_RECOVERY,
  MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD,
  MEDIA_REF_RECOVERY_BATCH_SIZE,
  MEDIA_REF_RECOVERY_FAILED_RETRY_CAP,
  MEDIA_REF_RECOVERY_FLUSH_DELAY_MS,
  RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND,
  allowedCdnMediaHost,
  allowedSignedAudioHost,
  allowedSignedCallAudioHost,
  allowedSignedImageHost,
  extractArkmeMediaRefFromRouteUrl,
  isPositiveOwnerId,
  isRetryableMediaRefreshError,
  jsonObjectValue,
  listValue,
  numberValue,
  ossSignedUrlExpiresAtMillis,
  safeHttpsUrl,
  stripSensitiveRedirectHeaders,
  trustedCdnRedirectTarget,
  type ArkmeChatMediaSource,
  type ArkmeForwardAssetContext,
  type ArkmeMediaRefreshContext,
  type ArkmeRecordIdentity,
  type IssuableMediaDescriptor,
  type MediaRefreshTarget,
  type StoredMediaDescriptor,
  type VideoVariantTag,
} from './shared.js'

const VIDEO_POSTER_EXCLUDED_EXT_RE = /\.(?:mp4|mov|m4v|webm|avi|mkv|flv|wmv|3gp|mpeg|mpg|ogv)$/i
const MAX_VIDEO_THUMBNAIL_BYTES = 1024 * 1024
const MAX_WEBP_SOURCE_THUMBNAIL_BYTES = 512 * 1024

function isOssVideoSnapshotUrl(url: URL): boolean {
  const processParam = url.searchParams.get('x-oss-process')?.toLowerCase() ?? ''
  return processParam.includes('video/snapshot')
}

function isSafeVideoPosterCandidate(candidate: string, originalUrl: string): boolean {
  if (candidate === '' || candidate === originalUrl) return false
  try {
    const parsed = new URL(candidate)
    if (isOssVideoSnapshotUrl(parsed)) return true
    return !VIDEO_POSTER_EXCLUDED_EXT_RE.test(parsed.pathname)
  } catch {
    return false
  }
}

function sameRemoteMediaResource(left: string, right: string): boolean {
  try {
    const a = new URL(left)
    const b = new URL(right)
    return a.origin === b.origin
      && a.pathname === b.pathname
      && (a.searchParams.get('x-oss-process') ?? '') === (b.searchParams.get('x-oss-process') ?? '')
  } catch {
    return false
  }
}

function videoPosterMimeType(candidate: string): string {
  try {
    const parsed = new URL(candidate)
    if (isOssVideoSnapshotUrl(parsed)) {
      const processParam = parsed.searchParams.get('x-oss-process')?.toLowerCase() ?? ''
      if (processParam.includes(',f_png') || processParam.includes('/f_png')) return 'image/png'
      if (processParam.includes(',f_webp') || processParam.includes('/f_webp')) return 'image/webp'
      return 'image/jpeg'
    }
    const pathname = parsed.pathname.toLowerCase()
    if (pathname.endsWith('.webp')) return 'image/webp'
    if (pathname.endsWith('.png')) return 'image/png'
    if (pathname.endsWith('.gif')) return 'image/gif'
  } catch {
    // Fall back to image/jpeg; safeHttpsUrl filters invalid URLs before issuing.
  }
  return 'image/jpeg'
}

function videoPosterCandidates(item: Record<string, unknown>, originalUrl: string): string[] {
  const rawVariants = objectValue(item.video_variants ?? item.videoVariants)
  const result: string[] = []
  const add = (raw: unknown, checkSafePreview: boolean) => {
    const candidate = stringValue(raw).trim()
    if (candidate === '' || result.includes(candidate)) return
    if (checkSafePreview && !isSafeVideoPosterCandidate(candidate, originalUrl)) return
    result.push(candidate)
  }
  add(rawVariants.poster_url, false)
  add(rawVariants.posterUrl, false)
  add(item.preview_url, true)
  add(item.previewUrl, true)
  return result
}

interface PendingRecoveryItem {
  readonly userId: number
  readonly entry: PersistedMediaRefRecovery
}

/**
 * Single owner for in-memory mediaRef descriptors, stable ref mapping,
 * batched SQLite media-ref recovery (with bounded failure requeue + backoff),
 * coalesced remote URL refresh, and CDN redirect caching.
 */
export class MediaRefreshBroker {
  private readonly mediaRefs = new Map<string, StoredMediaDescriptor>()
  private readonly stableMediaRefs = new Map<string, string>()
  private readonly forwardContextRefs = new Map<string, { readonly viewerUserId: number; readonly context: ArkmeForwardAssetContext }>()
  private readonly pendingMediaRefRecovery = new Map<string, PendingRecoveryItem>()
  private readonly flushingMediaRefRecovery = new Map<string, PendingRecoveryItem>()
  private mediaRefRecoveryTimer: ReturnType<typeof setTimeout> | undefined
  private mediaRefRecoveryFlushing = false
  private hasFailedRecoveryBacklog = false
  private readonly mediaRefreshInFlight = new Map<string, Promise<Map<string, Record<string, unknown>>>>()
  private readonly cdnRedirectCache = new Map<string, { target: URL; expiresAtMillis: number }>()
  private lastMediaRefSweepAtMillis = 0

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly getGeneration: () => number,
  ) {}

  dispose(): void {
    this.mediaRefs.clear()
    this.stableMediaRefs.clear()
    this.forwardContextRefs.clear()
    clearTimeout(this.mediaRefRecoveryTimer)
    this.mediaRefRecoveryTimer = undefined
    this.pendingMediaRefRecovery.clear()
    this.flushingMediaRefRecovery.clear()
    this.mediaRefRecoveryFlushing = false
    this.hasFailedRecoveryBacklog = false
    this.mediaRefreshInFlight.clear()
    this.cdnRedirectCache.clear()
    this.lastMediaRefSweepAtMillis = 0
  }

  get(mediaRef: string): StoredMediaDescriptor | undefined {
    return this.mediaRefs.get(mediaRef)
  }

  evictMediaRef(mediaRef: string): void {
    const existing = this.mediaRefs.get(mediaRef)
    this.mediaRefs.delete(mediaRef)
    if (existing?.stableKey !== undefined && this.stableMediaRefs.get(existing.stableKey) === mediaRef) {
      this.stableMediaRefs.delete(existing.stableKey)
    }
  }

  issueForwardContextRef(viewerUserId: number, context: ArkmeForwardAssetContext): string {
    const ownerUserId = recordOwnerId(context.ownerUserId)
    const normalized: ArkmeForwardAssetContext = {
      chatSessionUid: context.chatSessionUid.trim(),
      relationUid: context.relationUid.trim(),
      forwardId: context.forwardId.trim(),
      ownerUserId,
    }
    const digest = createHash('sha256')
      .update(`${String(viewerUserId)}\0${normalized.chatSessionUid}\0${normalized.relationUid}\0${normalized.forwardId}\0${String(normalized.ownerUserId)}`)
      .digest('base64url')
      .slice(0, 32)
    const ref = `arkme-fwdctx-v1.${digest}`
    this.forwardContextRefs.delete(ref)
    this.forwardContextRefs.set(ref, { viewerUserId, context: normalized })
    while (this.forwardContextRefs.size > 2_048) {
      const oldest = this.forwardContextRefs.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.forwardContextRefs.delete(oldest)
    }
    return ref
  }

  resolveForwardContextRef(viewerUserId: number, ref: string): ArkmeForwardAssetContext | undefined {
    const entry = this.forwardContextRefs.get(ref.trim())
    if (entry === undefined || entry.viewerUserId !== viewerUserId) return undefined
    return entry.context
  }

  promote(mediaRef: string, descriptor: StoredMediaDescriptor): void {
    this.mediaRefs.delete(mediaRef)
    this.mediaRefs.set(mediaRef, descriptor)
  }

  deleteIfSame(mediaRef: string, descriptor: StoredMediaDescriptor): void {
    if (this.mediaRefs.get(mediaRef) === descriptor) {
      this.mediaRefs.delete(mediaRef)
      if (descriptor.stableKey !== undefined && this.stableMediaRefs.get(descriptor.stableKey) === mediaRef) {
        this.stableMediaRefs.delete(descriptor.stableKey)
      }
    }
  }

  worldSoundMediaURL(raw: string): URL | undefined {
    try {
      const url = new URL(raw)
      if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return undefined
      if (allowedCdnMediaHost(this.runtime.config.environment, url.hostname) && url.pathname.replace(/^\/+/, '') !== '') {
        return url
      }
      const origin = new URL(this.runtime.config.worldBaseUrl)
      if (url.origin !== origin.origin
        || url.pathname !== '/api/public/v1/public-record/media' || url.searchParams.get('kind') !== 'sound'
        || !/^[a-f0-9]{64}$/.test(url.searchParams.get('version') ?? '')
        || !/^world-sound-[a-f0-9]{64}$/.test(url.searchParams.get('record_uid') ?? '')
        || !/^\d{1,3}$/.test(url.searchParams.get('index') ?? '') || Number(url.searchParams.get('index')) >= 150
        || [...url.searchParams.keys()].length !== 4) return undefined
      return url
    } catch { return undefined }
  }

  validateTrustedRemoteMediaUrl(raw: string, worldSound?: true): URL {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== ''
      || url.port !== '' || url.hash !== ''
      || !(allowedSignedImageHost(this.runtime.config.environment, url.hostname)
        || allowedSignedAudioHost(this.runtime.config.environment, url.hostname)
        || allowedSignedCallAudioHost(this.runtime.config.environment, url.hostname)
        || worldSound === true && this.worldSoundMediaURL(url.toString()) !== undefined)) {
      throw new ArkmePluginError('media-host-rejected', '媒体来源不受信任', false, 403)
    }
    return url
  }

  async fetchWithSafeCdnRedirect(
    url: URL,
    options: { method?: 'GET' | 'HEAD'; headers?: Record<string, string>; signal?: AbortSignal; backgroundPriority?: 'short' | 'bulk' },
  ): Promise<Response> {
    const initialHeaders = options.headers ?? {}
    const safeHeaders = stripSensitiveRedirectHeaders(initialHeaders)
    const priority = options.backgroundPriority ?? 'bulk'
    const redirectCacheKey = `${this.runtime.config.environment}\0${url.toString()}`
    const cachedRedirect = this.cdnRedirectCache.get(redirectCacheKey)
    if (cachedRedirect !== undefined) {
      if (cachedRedirect.expiresAtMillis > Date.now()) {
        this.cdnRedirectCache.delete(redirectCacheKey)
        this.cdnRedirectCache.set(redirectCacheKey, cachedRedirect)
        try {
          const cachedResponse = await fetchWithRuntimePool(this.runtime, 'background', cachedRedirect.target, {
            ...(options.method === undefined ? {} : { method: options.method }),
            headers: safeHeaders,
            redirect: 'error',
            retryOnStaleSocket: true,
            backgroundPriority: priority,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          })
          if (![401, 403, 404].includes(cachedResponse.status)) return cachedResponse
          await cachedResponse.body?.cancel().catch(() => undefined)
        } catch (error) {
          if (options.signal?.aborted) throw error
        }
      }
      this.cdnRedirectCache.delete(redirectCacheKey)
    }
    const response = await fetchWithRuntimePool(this.runtime, 'background', url, {
      ...(options.method === undefined ? {} : { method: options.method }),
      headers: initialHeaders,
      redirect: 'manual',
      retryOnStaleSocket: true,
      backgroundPriority: priority,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (response.status === 302) {
      const location = response.headers.get('location') ?? ''
      await response.body?.cancel().catch(() => undefined)
      if (location.trim() === '') {
        throw new ArkmePluginError('media-redirect-rejected', '媒体重定向目标无效', false, 502)
      }
      const target = trustedCdnRedirectTarget(this.runtime.config.environment, location, url)
      const now = Date.now()
      const signedExpiry = ossSignedUrlExpiresAtMillis(target.toString())
      const expiresAtMillis = Math.min(now + 5 * 60_000, signedExpiry === undefined ? now + 5 * 60_000 : signedExpiry - 30_000)
      if (expiresAtMillis > now) {
        this.cdnRedirectCache.delete(redirectCacheKey)
        this.cdnRedirectCache.set(redirectCacheKey, { target, expiresAtMillis })
        while (this.cdnRedirectCache.size > 512) {
          const oldest = this.cdnRedirectCache.keys().next().value as string | undefined
          if (oldest === undefined) break
          this.cdnRedirectCache.delete(oldest)
        }
      }
      return await fetchWithRuntimePool(this.runtime, 'background', target, {
        ...(options.method === undefined ? {} : { method: options.method }),
        headers: safeHeaders,
        redirect: 'error',
        retryOnStaleSocket: true,
        backgroundPriority: priority,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('media-redirect-rejected', '媒体重定向目标不受信任', false, 502)
    }
    return response
  }

  private mediaRefreshGroupKey(viewerUserId: number, target: MediaRefreshTarget): string {
    if (target.kind === 'chat') {
      return `chat\0${String(viewerUserId)}\0${target.chatSessionUid}\0${target.relationUid}\0${target.recordUid}\0${String(target.recordOwnerUserId)}`
    }
    if (target.kind === 'asset_link') {
      const tokenHash = target.grantToken === undefined || target.grantToken === ''
        ? ''
        : createHash('sha256').update(target.grantToken).digest('base64url').slice(0, 16)
      const fwdHash = target.forwardContext === undefined
        ? ''
        : createHash('sha256')
            .update(`${target.forwardContext.chatSessionUid}\0${target.forwardContext.relationUid}\0${target.forwardContext.forwardId}\0${String(target.forwardContext.ownerUserId)}`)
            .digest('base64url')
            .slice(0, 16)
      return `asset-link\0${String(viewerUserId)}\0${target.fileAssetUid}\0${tokenHash}\0${fwdHash}`
    }
    if (target.kind === 'file_asset') {
      return `file-asset\0${String(viewerUserId)}\0${target.fileAssetUid}`
    }
    return `record\0${String(viewerUserId)}\0${target.recordUid}`
  }

  /**
   * Single transport owner for resolving `#arkme_asset=` / `/asset/v1.` links via
   * `POST /api/v1/files/assets/context-resolve` (with legacy route-404 fallback to
   * `/api/v1/files/assets/query` when `fileAssetUid` is present).
   */
  async resolveAssetLinkPayload(
    input: { readonly fileAssetUid?: string; readonly grantToken?: string; readonly forwardContext?: ArkmeForwardAssetContext },
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const fileAssetUid = input.fileAssetUid?.trim() ?? ''
    const grantToken = input.grantToken?.trim() ?? ''
    const forwardContext = input.forwardContext
    if (fileAssetUid === '' && grantToken === '') {
      throw new ArkmePluginError('asset-link-invalid', '访问链接无效', false, 400)
    }
    const serializedForwardContext = forwardContext === undefined
      ? undefined
      : {
          chat_session_uid: forwardContext.chatSessionUid,
          relation_uid: forwardContext.relationUid,
          forward_id: forwardContext.forwardId,
          owner_user_id: forwardContext.ownerUserId,
        }
    const postContextResolve = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const data = objectValue(await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/files/assets/context-resolve',
        body,
        session,
        signal,
        {
          lane: 'interactive-read',
          bypassCache: true,
          preserveHttpError: true,
          preserveForbiddenError: true,
        },
      ))
      if (stringValue(data.download_url).trim() === '' && stringValue(data.preview_url).trim() === '') {
        throw new ArkmePluginError('asset-link-not-found', '文件不存在或已被删除', false, 404)
      }
      return data
    }
    const mapContextResolveError = async (error: unknown, allowExpiredForwardRetry: boolean): Promise<Record<string, unknown>> => {
      if (signal?.aborted) throw error
      if (error instanceof ArkmePluginError) {
        if (['auth-http-401', 'auth-http-403', 'auth-required', 'asset-link-invalid', 'asset-link-not-found'].includes(error.code)) {
          throw error
        }
        if (error.httpStatus === 409 || error.code.includes('account-changed')) {
          throw new ArkmePluginError('asset-link-account-changed', '账号已切换，请重新打开文件', false, 409, { cause: error })
        }
        const reason = (error.reason ?? '').trim()
        const status = error.upstreamStatus ?? error.httpStatus
        if (reason === 'shared_asset_expired') {
          if (allowExpiredForwardRetry && fileAssetUid !== '' && serializedForwardContext !== undefined) {
            try {
              return await postContextResolve({
                file_asset_uid: fileAssetUid,
                forward_context: serializedForwardContext,
              })
            } catch (retryError) {
              return await mapContextResolveError(retryError, false)
            }
          }
          throw new ArkmePluginError('asset-link-expired', '访问链接已过期', false, 410, { cause: error, upstreamStatus: 410 })
        }
        if (reason === 'shared_asset_revoked') {
          throw new ArkmePluginError('asset-link-revoked', '该转发或分享已失效', false, 410, { cause: error, upstreamStatus: 410 })
        }
        if (reason === 'shared_asset_not_found') {
          throw new ArkmePluginError('asset-link-not-found', '文件不存在或已被删除', false, 404, { cause: error, upstreamStatus: 404 })
        }
        if (reason === 'shared_asset_unauthorized' || status === 403 || error.code === 'arkme-code-40003') {
          throw new ArkmePluginError('asset-link-unauthorized', '暂无权限访问该文件', false, 403, { cause: error, upstreamStatus: 403 })
        }
        if (error.code === 'arkme-code-40001') {
          throw new ArkmePluginError('asset-link-invalid', error.message || '访问链接无效', false, 400, { cause: error, upstreamStatus: 400 })
        }
        if (error.code === 'arkme-code-40004') {
          throw new ArkmePluginError('asset-link-not-found', error.message || '文件不存在或已被删除', false, 404, { cause: error, upstreamStatus: 404 })
        }
        if (status === 410) {
          throw new ArkmePluginError('asset-link-expired', error.message || '访问链接已过期或已失效', false, 410, { cause: error, upstreamStatus: 410 })
        }
        // Only a missing route (404/405 with no shared_asset_* reason) falls back to legacy /api/v1/files/assets/query.
        if ((status === 404 || status === 405) && reason === '' && fileAssetUid !== '') {
          const fallbackData = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/files/assets/query',
            { file_asset_uids: [fileAssetUid] },
            session,
            signal,
            { lane: 'interactive-read', bypassCache: true },
          )
          const matched = listValue(fallbackData.items)
            .map(objectValue)
            .find(item => stringValue(item.file_asset_uid).trim() === fileAssetUid)
          if (matched !== undefined && (stringValue(matched.download_url).trim() !== '' || stringValue(matched.preview_url).trim() !== '')) {
            return matched
          }
          throw new ArkmePluginError(
            grantToken !== '' || serializedForwardContext !== undefined ? 'asset-link-unauthorized' : 'asset-link-not-found',
            grantToken !== '' || serializedForwardContext !== undefined ? '当前服务暂不支持该转发链接或暂无权限访问' : '文件不存在或已被删除',
            false,
            grantToken !== '' || serializedForwardContext !== undefined ? 403 : 404,
          )
        }
        if (status === 400 || (!error.retryable && error.code.startsWith('arkme-code-'))) {
          throw new ArkmePluginError('asset-link-invalid', error.message || '访问链接无效', false, 400, { cause: error, upstreamStatus: status })
        }
        if (error.retryable || status >= 500 || status === 408 || status === 429) {
          throw new ArkmePluginError('asset-link-resolve-failed', '文件链接解析失败，请稍后重试', true, 502, { cause: error, upstreamStatus: status })
        }
      }
      throw new ArkmePluginError('asset-link-resolve-failed', '文件链接解析失败，请稍后重试', true, 502, { cause: error })
    }
    const primaryBody: Record<string, unknown> = {
      ...(fileAssetUid === '' ? {} : { file_asset_uid: fileAssetUid }),
      ...(grantToken === '' ? {} : { grant_token: grantToken }),
      ...(serializedForwardContext === undefined ? {} : { forward_context: serializedForwardContext }),
    }
    try {
      return await postContextResolve(primaryBody)
    } catch (error) {
      return await mapContextResolveError(error, grantToken !== '')
    }
  }

  private pickTrustedMediaUrl(candidates: readonly unknown[]): string | undefined {
    for (const candidate of candidates) {
      const safe = safeHttpsUrl(candidate)
      if (safe === undefined) continue
      try {
        return this.validateTrustedRemoteMediaUrl(safe).toString()
      } catch {
        continue
      }
    }
    return undefined
  }

  private pickRefreshedItemUrl(
    item: Record<string, unknown>,
    preferPreview: boolean,
    videoVariant?: VideoVariantTag,
  ): string | undefined {
    const rawVariants = objectValue(item.video_variants ?? item.videoVariants)
    const originalUrl = stringValue(item.download_url ?? item.downloadUrl).trim()
    const candidates = videoVariant === 'h264'
      ? [rawVariants.h264_url, rawVariants.h264Url, item.download_url]
      : videoVariant === 'hevc'
        ? [rawVariants.hevc_url, rawVariants.hevcUrl, rawVariants.h264_url, rawVariants.h264Url, item.download_url]
        : videoVariant === 'poster'
          ? videoPosterCandidates(item, originalUrl)
          : preferPreview
            ? [item.preview_url, item.download_url]
            : [item.download_url, item.preview_url]
    return this.pickTrustedMediaUrl(candidates)
  }

  private async fetchRefreshedDisplayItems(
    target: MediaRefreshTarget,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Map<string, Record<string, unknown>>> {
    signal?.throwIfAborted()
    const groupKey = this.mediaRefreshGroupKey(session.userId, target)
    let inFlight = this.mediaRefreshInFlight.get(groupKey)
    if (inFlight === undefined) {
      inFlight = (async () => {
        const itemsByUid = new Map<string, Record<string, unknown>>()
        if (target.kind === 'chat') {
          const result = objectValue(await this.runtime.authenticatedChatPost('/api/v1/chats/records/media-display', {
            chat_session_uid: target.chatSessionUid,
            record_uid: target.recordUid,
            record_owner_user_id: target.recordOwnerUserId,
            rel_uid: target.relationUid,
          }, session, undefined, { lane: 'interactive-read', bypassCache: true }))
          if (stringValue(result.record_uid) !== target.recordUid || stringValue(result.chat_session_uid) !== target.chatSessionUid) {
            return itemsByUid
          }
          for (const rawItem of listValue(result.media_display_items)) {
            const item = objectValue(rawItem)
            const uid = stringValue(item.file_asset_uid).trim()
            if (uid !== '') itemsByUid.set(uid, item)
          }
          return itemsByUid
        }
        if (target.kind === 'asset_link') {
          const resolved = await this.resolveAssetLinkPayload({
            fileAssetUid: target.fileAssetUid,
            ...(target.grantToken === undefined ? {} : { grantToken: target.grantToken }),
            ...(target.forwardContext === undefined ? {} : { forwardContext: target.forwardContext }),
          }, session)
          const resolvedUid = stringValue(resolved.file_asset_uid).trim() || target.fileAssetUid
          if (resolvedUid !== '') itemsByUid.set(resolvedUid, resolved)
          if (target.fileAssetUid !== '') itemsByUid.set(target.fileAssetUid, resolved)
          return itemsByUid
        }
        if (target.kind === 'file_asset') {
          const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/files/assets/query',
            { file_asset_uids: [target.fileAssetUid] },
            session,
            undefined,
            { lane: 'interactive-read', bypassCache: true },
          )
          for (const rawItem of listValue(data.items)) {
            const item = objectValue(rawItem)
            const uid = stringValue(item.file_asset_uid).trim()
            if (uid !== '') itemsByUid.set(uid, item)
          }
          return itemsByUid
        }
        const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/records/media/batch-list',
          { record_uids: [target.recordUid] },
          session,
          undefined,
          { lane: 'interactive-read', bypassCache: true },
        )
        for (const rawResult of listValue(data.items ?? data.results)) {
          const result = objectValue(rawResult)
          if (stringValue(result.record_uid).trim() !== target.recordUid) continue
          if (Math.trunc(numberValue(result.content_access_state ?? result.contentAccessState)) === 2) continue
          for (const rawItem of listValue(result.items)) {
            const item = objectValue(rawItem)
            const uid = stringValue(item.file_asset_uid).trim()
            if (uid !== '') itemsByUid.set(uid, item)
          }
        }
        return itemsByUid
      })().finally(() => {
        if (this.mediaRefreshInFlight.get(groupKey) === inFlight) {
          this.mediaRefreshInFlight.delete(groupKey)
        }
      })
      this.mediaRefreshInFlight.set(groupKey, inFlight)
    }
    const itemsByUid = signal === undefined
      ? await inFlight
      : await new Promise<Map<string, Record<string, unknown>>>((resolve, reject) => {
          const onAbort = () => { reject(signal.reason ?? new DOMException('Aborted', 'AbortError')) }
          if (signal.aborted) { onAbort(); return }
          signal.addEventListener('abort', onAbort, { once: true })
          inFlight!.then(
            value => { signal.removeEventListener('abort', onAbort); resolve(value) },
            error => { signal.removeEventListener('abort', onAbort); reject(error) },
          )
        })
    signal?.throwIfAborted()
    return itemsByUid
  }

  /**
   * Uncoalesced live Record re-authorization for controlled shared/forwarded asset links.
   * Never shares an in-flight refresh promise across concurrent callers so a revocation
   * between an earlier Save As / preview request and a later Copy / Save As always rejects.
   */
  async authorizeControlledAssetLinkUrl(
    descriptor: StoredMediaDescriptor,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const target = descriptor.refreshTarget
    if (target === undefined || target.kind !== 'asset_link' || descriptor.viewerUserId !== session.userId) {
      return undefined
    }
    signal?.throwIfAborted()
    const resolved = await this.resolveAssetLinkPayload({
      fileAssetUid: target.fileAssetUid,
      ...(target.grantToken === undefined ? {} : { grantToken: target.grantToken }),
      ...(target.forwardContext === undefined ? {} : { forwardContext: target.forwardContext }),
    }, session, signal)
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) return undefined
    const nextGrantExp = Math.trunc(numberValue(resolved.grant_expires_at))
    if (nextGrantExp > 0) {
      if (nextGrantExp <= Date.now()) {
        throw new ArkmePluginError('asset-link-expired', '访问链接已过期', false, 410)
      }
      descriptor.grantExpiresAtMillis = nextGrantExp
    }
    const nextUrl = this.pickRefreshedItemUrl(resolved, target.preferPreview, target.videoVariant)
    if (nextUrl !== undefined && descriptor.remoteUrl !== undefined) {
      descriptor.remoteUrl = nextUrl
      if (target.videoVariant === 'poster') {
        descriptor.mimeType = videoPosterMimeType(nextUrl)
      }
    }
    return nextUrl
  }

  async refreshRemoteMediaUrl(
    descriptor: StoredMediaDescriptor,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const target = descriptor.refreshTarget
    if (target === undefined || descriptor.viewerUserId !== session.userId) return undefined
    const itemsByUid = await this.fetchRefreshedDisplayItems(target, session, signal)
    if ((await this.runtime.requireSession()).userId !== session.userId) return undefined
    const groupKey = this.mediaRefreshGroupKey(session.userId, target)
    // Refresh sibling descriptors (e.g., thumbnail + original or multi-photo messages) in one pass.
    for (const candidate of this.mediaRefs.values()) {
      if (candidate.viewerUserId !== session.userId || candidate.refreshTarget === undefined || candidate.remoteUrl === undefined) continue
      if (this.mediaRefreshGroupKey(session.userId, candidate.refreshTarget) !== groupKey) continue
      const siblingItem = itemsByUid.get(candidate.refreshTarget.fileAssetUid)
      if (siblingItem === undefined) continue
      const siblingUrl = this.pickRefreshedItemUrl(siblingItem, candidate.refreshTarget.preferPreview, candidate.refreshTarget.videoVariant)
      if (siblingUrl !== undefined) {
        candidate.remoteUrl = siblingUrl
        if (candidate.refreshTarget.videoVariant === 'poster') {
          candidate.mimeType = videoPosterMimeType(siblingUrl)
        }
        const nextGrantExp = Math.trunc(numberValue(siblingItem.grant_expires_at))
        if (candidate.controlledGrant && nextGrantExp > 0) {
          candidate.grantExpiresAtMillis = nextGrantExp
          candidate.expiresAtMillis = Math.min(Date.now() + 24 * 60 * 60_000, nextGrantExp)
        } else if (candidate.controlledGrant && candidate.grantExpiresAtMillis !== undefined) {
          candidate.expiresAtMillis = Math.min(Date.now() + 24 * 60 * 60_000, candidate.grantExpiresAtMillis)
        } else {
          candidate.expiresAtMillis = Math.max(candidate.expiresAtMillis, Date.now() + 24 * 60 * 60_000)
        }
      }
    }
    const matched = itemsByUid.get(target.fileAssetUid)
    if (matched === undefined) return undefined
    const nextUrl = this.pickRefreshedItemUrl(matched, target.preferPreview, target.videoVariant)
    if (nextUrl !== undefined && descriptor.remoteUrl !== undefined) {
      descriptor.remoteUrl = nextUrl
      if (target.videoVariant === 'poster') {
        descriptor.mimeType = videoPosterMimeType(nextUrl)
      }
    }
    return nextUrl
  }

  private pendingMediaRefRecoveryKey(userId: number, mediaRef: string): string {
    return `${String(userId)}\0${mediaRef}`
  }

  private scheduleRecoveryFlush(delayMs: number): void {
    if (this.mediaRefRecoveryTimer !== undefined || this.mediaRefRecoveryFlushing) return
    this.mediaRefRecoveryTimer = setTimeout(() => {
      this.mediaRefRecoveryTimer = undefined
      void this.flushPendingRecovery()
    }, delayMs)
    this.mediaRefRecoveryTimer.unref?.()
  }

  private trimPendingRecovery(limit = MAX_PENDING_MEDIA_REF_RECOVERY): void {
    while (this.pendingMediaRefRecovery.size > limit) {
      const oldest = this.pendingMediaRefRecovery.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.pendingMediaRefRecovery.delete(oldest)
    }
  }

  private requeueFailedRecoveryItems(items: ReadonlyArray<readonly [string, PendingRecoveryItem]>): void {
    if (items.length === 0) return
    const newlyQueued = [...this.pendingMediaRefRecovery.entries()]
    this.pendingMediaRefRecovery.clear()
    for (const [key, item] of items) {
      this.pendingMediaRefRecovery.set(key, item)
    }
    for (const [key, item] of newlyQueued) {
      // Newer writes for the same key always win and move to the MRU tail.
      this.pendingMediaRefRecovery.delete(key)
      this.pendingMediaRefRecovery.set(key, item)
    }
    // Bound retained failed entries so persistent SQLite write contention never builds huge main-thread transactions.
    this.trimPendingRecovery(MEDIA_REF_RECOVERY_FAILED_RETRY_CAP)
  }

  private enqueueMediaRefRecovery(userId: number, entry: PersistedMediaRefRecovery): void {
    if (this.runtime.stateStore?.saveMediaRefRecoveries === undefined) return
    const key = this.pendingMediaRefRecoveryKey(userId, entry.mediaRef)
    this.pendingMediaRefRecovery.delete(key)
    this.pendingMediaRefRecovery.set(key, { userId, entry })
    if (this.pendingMediaRefRecovery.size >= MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD
      && !this.mediaRefRecoveryFlushing
      && !this.hasFailedRecoveryBacklog) {
      if (this.mediaRefRecoveryTimer !== undefined) {
        clearTimeout(this.mediaRefRecoveryTimer)
        this.mediaRefRecoveryTimer = undefined
      }
      void this.flushPendingRecovery()
      return
    }
    this.trimPendingRecovery(this.hasFailedRecoveryBacklog ? MEDIA_REF_RECOVERY_FAILED_RETRY_CAP : MAX_PENDING_MEDIA_REF_RECOVERY)
    this.scheduleRecoveryFlush(MEDIA_REF_RECOVERY_FLUSH_DELAY_MS)
  }

  async flushPendingRecovery(): Promise<void> {
    if (this.mediaRefRecoveryTimer !== undefined) {
      clearTimeout(this.mediaRefRecoveryTimer)
      this.mediaRefRecoveryTimer = undefined
    }
    const save = this.runtime.stateStore?.saveMediaRefRecoveries
    if (save === undefined || this.pendingMediaRefRecovery.size === 0 || this.mediaRefRecoveryFlushing) return
    this.mediaRefRecoveryFlushing = true
    const generation = this.getGeneration()
    const batchLimit = this.hasFailedRecoveryBacklog ? MEDIA_REF_RECOVERY_BATCH_SIZE : this.pendingMediaRefRecovery.size
    const drained: Array<readonly [string, PendingRecoveryItem]> = []
    for (const pair of this.pendingMediaRefRecovery.entries()) {
      if (drained.length >= batchLimit) break
      drained.push(pair)
    }
    for (const [key] of drained) this.pendingMediaRefRecovery.delete(key)
    const byUser = new Map<number, Array<readonly [string, PendingRecoveryItem]>>()
    for (const pair of drained) {
      const [key, item] = pair
      this.flushingMediaRefRecovery.set(key, item)
      const list = byUser.get(item.userId)
      if (list !== undefined) list.push(pair)
      else byUser.set(item.userId, [pair])
    }
    const failedToRequeue: Array<readonly [string, PendingRecoveryItem]> = []
    let hadFailure = false
    try {
      for (const [userId, pairs] of byUser) {
        if (this.getGeneration() !== generation) break
        try {
          await save.call(
            this.runtime.stateStore,
            this.runtime.config.environment,
            userId,
            pairs.map(([, item]) => item.entry),
          )
        } catch (error) {
          if (this.getGeneration() === generation) {
            hadFailure = true
            failedToRequeue.push(...pairs)
            const code = (error as { code?: unknown } | undefined)?.code
            console.warn('dsh-arkme: media_ref_recovery_flush_failed', JSON.stringify({
              count: pairs.length,
              code: typeof code === 'string' ? code : 'unknown',
            }))
          }
        }
      }
      if (this.getGeneration() === generation) {
        if (hadFailure) {
          this.hasFailedRecoveryBacklog = true
          this.requeueFailedRecoveryItems(failedToRequeue)
        } else {
          this.hasFailedRecoveryBacklog = false
        }
      }
    } finally {
      this.mediaRefRecoveryFlushing = false
      for (const [key, item] of drained) {
        if (this.flushingMediaRefRecovery.get(key) === item) {
          this.flushingMediaRefRecovery.delete(key)
        }
      }
      // On failure, do NOT arm an idle retry timer; wait for the next media-ref enqueue or explicit flush.
      if (!hadFailure && this.pendingMediaRefRecovery.size > 0 && this.getGeneration() === generation) {
        if (this.pendingMediaRefRecovery.size >= MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD) {
          void this.flushPendingRecovery()
        } else {
          this.scheduleRecoveryFlush(MEDIA_REF_RECOVERY_FLUSH_DELAY_MS)
        }
      }
    }
  }

  private putMediaRefInMemory(
    mediaRef: string,
    descriptor: StoredMediaDescriptor,
    preserveExistingStableRef = false,
  ): void {
    this.mediaRefs.delete(mediaRef)
    while (this.mediaRefs.size >= MAX_MEDIA_REFS) {
      const oldest = this.mediaRefs.keys().next().value as string | undefined
      if (oldest === undefined) break
      const oldestDescriptor = this.mediaRefs.get(oldest)
      this.mediaRefs.delete(oldest)
      if (oldestDescriptor?.stableKey !== undefined && this.stableMediaRefs.get(oldestDescriptor.stableKey) === oldest) {
        this.stableMediaRefs.delete(oldestDescriptor.stableKey)
      }
    }
    this.mediaRefs.set(mediaRef, descriptor)
    if (descriptor.stableKey !== undefined) {
      if (preserveExistingStableRef) {
        const currentStableRef = this.stableMediaRefs.get(descriptor.stableKey)
        const currentStableDesc = currentStableRef === undefined ? undefined : this.mediaRefs.get(currentStableRef)
        const hasLiveReplacement = currentStableDesc !== undefined
          && currentStableDesc.viewerUserId === descriptor.viewerUserId
          && currentStableDesc.expiresAtMillis > Date.now()
          && (currentStableDesc.remoteUrl ?? '') !== ''
        if (!hasLiveReplacement) {
          this.stableMediaRefs.set(descriptor.stableKey, mediaRef)
        }
      } else {
        this.stableMediaRefs.set(descriptor.stableKey, mediaRef)
      }
    }
  }

  async restorePersisted(
    mediaRef: string,
    userId: number,
    signal?: AbortSignal,
  ): Promise<StoredMediaDescriptor | undefined> {
    if (!mediaRef.startsWith('arkme-media-v1.') || mediaRef.length > 100) return undefined
    const generation = this.getGeneration()
    const key = this.pendingMediaRefRecoveryKey(userId, mediaRef)
    const buffered = this.pendingMediaRefRecovery.get(key)?.entry ?? this.flushingMediaRefRecovery.get(key)?.entry
    const recovered = buffered ?? await this.runtime.stateStore?.readMediaRefRecovery?.(
      this.runtime.config.environment,
      userId,
      mediaRef,
    ).catch(() => undefined)
    signal?.throwIfAborted()
    if (this.getGeneration() !== generation || recovered === undefined) return undefined
    const current = await this.runtime.requireSession()
    if (this.getGeneration() !== generation || current.userId !== userId) return undefined
    const concurrent = this.mediaRefs.get(mediaRef)
    if (concurrent !== undefined && concurrent.viewerUserId === userId) return concurrent
    const restored: StoredMediaDescriptor = {
      viewerUserId: userId,
      remoteUrl: '',
      mimeType: recovered.mimeType,
      fileName: recovered.fileName,
      size: recovered.size,
      expiresAtMillis: 0,
      ...(recovered.purpose === undefined ? {} : { purpose: recovered.purpose }),
      ...(recovered.stableKey === undefined ? {} : { stableKey: recovered.stableKey }),
      refreshTarget: recovered.refreshTarget,
    }
    this.putMediaRefInMemory(mediaRef, restored, true)
    return restored
  }

  async ensureTimelinePageMediaRecoverable(
    viewerUserId: number,
    page: ArkmeTimelinePage,
    context?: { readonly chatSessionUid?: string; readonly isDelegation?: boolean; readonly isSelfFeed?: boolean },
  ): Promise<{ readonly page: ArkmeTimelinePage; readonly hasUnrecoverable: boolean }> {
    const generation = this.getGeneration()
    const collectBlocks = (blocks: readonly ArkmeContentBlock[] | undefined): ArkmeContentBlock[] => {
      if (!blocks?.length) return []
      const collected: ArkmeContentBlock[] = []
      for (const block of blocks) {
        collected.push(block)
        if (block.dynamicPhoto?.motion !== undefined) {
          collected.push(block.dynamicPhoto.motion as ArkmeContentBlock)
        }
      }
      return collected
    }
    const collectRefsFromBlocks = (blocks: readonly ArkmeContentBlock[] | undefined, out: Set<string>) => {
      for (const block of collectBlocks(blocks)) {
        for (const candidate of [
          block.mediaRef,
          block.thumbnailRef,
          block.originalRef,
          extractArkmeMediaRefFromRouteUrl(block.videoVariants?.h264Url),
          extractArkmeMediaRefFromRouteUrl(block.videoVariants?.hevcUrl),
          extractArkmeMediaRefFromRouteUrl(block.videoVariants?.posterUrl),
        ]) {
          if (typeof candidate === 'string' && candidate.startsWith('arkme-media-v1.') && candidate.length <= 100) {
            out.add(candidate)
          }
        }
      }
    }
    const collectForwardMediaRefs = (
      forward: ArkmeTimelineItem['forwardRecords'] | undefined,
      out: Set<string>,
      depth = 0,
    ) => {
      if (!forward?.items?.length || depth > 4) return
      for (const entry of forward.items) {
        collectRefsFromBlocks(entry.contentBlocks, out)
        if (entry.segments?.length) {
          for (const segment of entry.segments) {
            collectRefsFromBlocks(segment.contentBlocks, out)
          }
        }
        if (entry.forwardRecords !== undefined) {
          collectForwardMediaRefs(entry.forwardRecords, out, depth + 1)
        }
      }
    }

    const itemsToInspect: ArkmeTimelineItem[] = []
    if (page.unified?.events) {
      for (const event of page.unified.events) {
        if (event.kind === 'message') itemsToInspect.push(event.item)
      }
    }
    for (const item of page.items) itemsToInspect.push(item)

    const allRefs = new Set<string>()
    for (const item of itemsToInspect) {
      collectRefsFromBlocks(item.contentBlocks, allRefs)
      collectRefsFromBlocks(item.extensionParent?.contentBlocks, allRefs)
      collectForwardMediaRefs(item.forwardRecords, allRefs)
    }
    if (allRefs.size === 0) return { page, hasUnrecoverable: false }

    const isInMemoryOrPending = (ref: string): boolean => {
      const existing = this.mediaRefs.get(ref)
      if (existing !== undefined && existing.viewerUserId === viewerUserId) return true
      const key = this.pendingMediaRefRecoveryKey(viewerUserId, ref)
      return this.pendingMediaRefRecovery.has(key) || this.flushingMediaRefRecovery.has(key)
    }

    const missingFromRam = [...allRefs].filter(ref => !isInMemoryOrPending(ref))
    if (missingFromRam.length === 0) return { page, hasUnrecoverable: false }

    const persistedSet = await this.runtime.stateStore?.hasMediaRefRecoveries?.(
      this.runtime.config.environment,
      viewerUserId,
      missingFromRam,
    ).catch(() => new Set<string>()) ?? new Set<string>()
    if (this.getGeneration() !== generation) return { page, hasUnrecoverable: false }

    const recoverable = new Set<string>()
    for (const ref of allRefs) {
      if (isInMemoryOrPending(ref) || persistedSet.has(ref)) recoverable.add(ref)
    }
    if (recoverable.size === allRefs.size) return { page, hasUnrecoverable: false }

    // Legacy SQLite cache self-healing: synthesize missing refreshTargets from persisted item metadata
    // for non-delegation chats and self-feed so cached images recover without 404 flashes.
    const resolveLegacyRefreshContext = (item: ArkmeTimelineItem): Exclude<ArkmeMediaRefreshContext, { kind: 'asset_link' }> | undefined => {
      if (context?.isSelfFeed === true) {
        const recordUid = item.itemUid.trim()
        return recordUid === '' ? undefined : { kind: 'record', recordUid }
      }
      if (context?.isDelegation === true) return undefined
      const recordExcerpt = item.excerptSource?.kind === 'record' ? item.excerptSource : undefined
      const chatSessionUid = (recordExcerpt?.chat_session_uid ?? context?.chatSessionUid ?? '').trim()
      const relationUid = (recordExcerpt?.relation_uid ?? item.timelineOrderTie ?? '').trim()
      const recordUid = (recordExcerpt?.record_uid ?? item.itemUid ?? '').trim()
      const ownerCandidate = recordExcerpt?.owner_user_id ?? item.recordOwnerUserId
      if (chatSessionUid === '' || relationUid === '' || recordUid === '' || !isPositiveOwnerId(ownerCandidate)) {
        return undefined
      }
      return { kind: 'chat', chatSessionUid, recordUid, recordOwnerUserId: recordOwnerId(ownerCandidate), relationUid }
    }

    const registerSynthesizedRef = (
      ref: string,
      refreshTarget: PersistedMediaRefRecovery['refreshTarget'],
      meta: { purpose?: 'original' | 'thumbnail'; mimeType: string; fileName: string; size: number },
    ) => {
      if (recoverable.has(ref) || this.getGeneration() !== generation) return
      const persisted: PersistedMediaRefRecovery = {
        mediaRef: ref,
        ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
        mimeType: meta.mimeType.trim() || 'application/octet-stream',
        fileName: meta.fileName.trim() || '附件',
        size: Number.isSafeInteger(meta.size) && meta.size >= 0 ? meta.size : 0,
        refreshTarget,
      }
      this.putMediaRefInMemory(ref, {
        viewerUserId,
        remoteUrl: '',
        mimeType: persisted.mimeType,
        fileName: persisted.fileName,
        size: persisted.size,
        expiresAtMillis: 0,
        ...(persisted.purpose === undefined ? {} : { purpose: persisted.purpose }),
        refreshTarget,
      }, true)
      this.enqueueMediaRefRecovery(viewerUserId, persisted)
      recoverable.add(ref)
    }

    const deadThumbnailRefsToStrip = new Set<string>()
    const synthesizeForBlocks = (blocks: readonly ArkmeContentBlock[] | undefined, refreshContext: Exclude<ArkmeMediaRefreshContext, { kind: 'asset_link' }>) => {
      for (const block of collectBlocks(blocks)) {
        const fileAssetUid = block.fileAssetUid?.trim() ?? ''
        if (fileAssetUid === '') continue
        if (block.mediaRef.startsWith('arkme-media-v1.') && block.mediaRef.length <= 100 && !recoverable.has(block.mediaRef)) {
          registerSynthesizedRef(
            block.mediaRef,
            { ...refreshContext, fileAssetUid, preferPreview: block.kind === 'image' },
            { mimeType: block.mimeType, fileName: block.fileName, size: block.size },
          )
        }
        if (block.originalRef && block.originalRef.startsWith('arkme-media-v1.') && block.originalRef.length <= 100 && !recoverable.has(block.originalRef)) {
          registerSynthesizedRef(
            block.originalRef,
            { ...refreshContext, fileAssetUid, preferPreview: false },
            { purpose: 'original', mimeType: block.mimeType, fileName: block.fileName, size: block.size },
          )
        }
        if (block.videoVariants !== undefined) {
          const variantEntries: ReadonlyArray<readonly [string | undefined, VideoVariantTag, string]> = [
            [block.videoVariants.h264Url, 'h264', 'video/mp4'],
            [block.videoVariants.hevcUrl, 'hevc', 'video/mp4'],
            [block.videoVariants.posterUrl, 'poster', 'image/jpeg'],
          ]
          for (const [variantUrl, tag, variantMime] of variantEntries) {
            const variantRef = extractArkmeMediaRefFromRouteUrl(variantUrl)
            if (variantRef !== undefined && !recoverable.has(variantRef)) {
              registerSynthesizedRef(
                variantRef,
                { ...refreshContext, fileAssetUid, preferPreview: tag === 'poster', videoVariant: tag },
                { mimeType: variantMime, fileName: block.fileName, size: 0 },
              )
            }
          }
        }
        // Legacy thumbnailRef lacks its separate preview_asset_uid on ArkmeContentBlock; omit it on the
        // returned copy when mediaRef is recoverable so the browser renders mediaRef without a 404 flash.
        if (block.thumbnailRef && block.thumbnailRef.startsWith('arkme-media-v1.') && !recoverable.has(block.thumbnailRef) && recoverable.has(block.mediaRef)) {
          deadThumbnailRefsToStrip.add(block.thumbnailRef)
        }
      }
    }

    for (const item of itemsToInspect) {
      const legacyContext = resolveLegacyRefreshContext(item)
      if (legacyContext !== undefined) {
        synthesizeForBlocks(item.contentBlocks, legacyContext)
      }
      if (context?.isSelfFeed === true && item.extensionParent?.contentBlocks?.length) {
        const parentRecordUid = item.extensionParent.itemUid.trim()
        if (parentRecordUid !== '') {
          synthesizeForBlocks(item.extensionParent.contentBlocks, { kind: 'record', recordUid: parentRecordUid })
        }
      }
    }

    const hasUnrecoverable = [...allRefs].some(ref => !recoverable.has(ref))
    if (deadThumbnailRefsToStrip.size === 0) {
      return { page, hasUnrecoverable }
    }

    const stripDeadThumbnailsFromBlocks = (blocks: readonly ArkmeContentBlock[] | undefined): ArkmeContentBlock[] | undefined => {
      if (!blocks?.length) return undefined
      let changed = false
      const next = blocks.map(block => {
        if (block.thumbnailRef !== undefined && deadThumbnailRefsToStrip.has(block.thumbnailRef)) {
          changed = true
          const { thumbnailRef: _dropped, ...rest } = block
          return rest
        }
        return block
      })
      return changed ? next : undefined
    }
    const stripDeadThumbnailsFromItem = (item: ArkmeTimelineItem): ArkmeTimelineItem => {
      const nextBlocks = stripDeadThumbnailsFromBlocks(item.contentBlocks)
      const nextParentBlocks = item.extensionParent ? stripDeadThumbnailsFromBlocks(item.extensionParent.contentBlocks) : undefined
      if (nextBlocks === undefined && nextParentBlocks === undefined) return item
      return {
        ...item,
        ...(nextBlocks === undefined ? {} : { contentBlocks: nextBlocks }),
        ...(nextParentBlocks === undefined || item.extensionParent === undefined
          ? {}
          : { extensionParent: { ...item.extensionParent, contentBlocks: nextParentBlocks } }),
      }
    }

    let itemsChanged = false
    const nextItems = page.items.map(item => {
      const updated = stripDeadThumbnailsFromItem(item)
      if (updated !== item) itemsChanged = true
      return updated
    })
    let eventsChanged = false
    const nextUnified = page.unified === undefined ? undefined : (() => {
      const nextEvents = page.unified.events.map(event => {
        if (event.kind !== 'message') return event
        const updated = stripDeadThumbnailsFromItem(event.item)
        if (updated === event.item) return event
        eventsChanged = true
        return { ...event, item: updated }
      })
      return eventsChanged ? { ...page.unified, events: nextEvents } : page.unified
    })()

    if (!itemsChanged && !eventsChanged) {
      return { page, hasUnrecoverable }
    }
    return {
      page: {
        ...page,
        ...(itemsChanged ? { items: nextItems } : {}),
        ...(nextUnified !== undefined && eventsChanged ? { unified: nextUnified } : {}),
      },
      hasUnrecoverable,
    }
  }

  issue(
    viewerUserId: number,
    descriptor: IssuableMediaDescriptor,
    stableIdentity?: string,
    lifetimeMillis?: number,
    options?: { readonly background?: boolean },
  ): string {
    const now = Date.now()
    if (now - this.lastMediaRefSweepAtMillis >= 10_000) {
      this.lastMediaRefSweepAtMillis = now
      for (const [key, value] of this.mediaRefs) {
        if (value.expiresAtMillis <= now) {
          this.mediaRefs.delete(key)
          if (value.stableKey !== undefined && this.stableMediaRefs.get(value.stableKey) === key) {
            this.stableMediaRefs.delete(value.stableKey)
          }
        }
      }
    }
    const scopedStableIdentity = stableIdentity === undefined
      ? undefined
      : descriptor.refreshTarget === undefined
        ? stableIdentity
        : `${this.mediaRefreshGroupKey(viewerUserId, descriptor.refreshTarget)}\0${stableIdentity}`
    const stableKey = scopedStableIdentity === undefined
      ? undefined
      : createHash('sha256').update(`${String(viewerUserId)}\0${scopedStableIdentity}`).digest('base64url')
    const cachedRef = stableKey === undefined ? undefined : this.stableMediaRefs.get(stableKey)
    const existing = cachedRef === undefined ? undefined : this.mediaRefs.get(cachedRef)
    const ref = cachedRef ?? `arkme-media-v1.${randomUUID()}`
    const canPersistRecovery = descriptor.refreshTarget !== undefined
      && descriptor.refreshTarget.kind !== 'asset_link'
      && this.runtime.stateStore?.saveMediaRefRecoveries !== undefined
    if (canPersistRecovery && descriptor.refreshTarget !== undefined && descriptor.refreshTarget.kind !== 'asset_link') {
      this.enqueueMediaRefRecovery(viewerUserId, {
        mediaRef: ref,
        ...(stableKey === undefined ? {} : { stableKey }),
        ...(descriptor.purpose === undefined ? {} : { purpose: descriptor.purpose }),
        mimeType: descriptor.mimeType,
        fileName: descriptor.fileName,
        size: descriptor.size,
        refreshTarget: descriptor.refreshTarget,
      })
    }
    // Background sync persists recoverable handles without evicting active foreground entries.
    if (options?.background === true && canPersistRecovery && existing === undefined && this.mediaRefs.size >= MAX_MEDIA_REFS) {
      return ref
    }
    let nextDescriptor: IssuableMediaDescriptor = descriptor
    if (
      existing !== undefined
      && existing.viewerUserId === viewerUserId
      && existing.remoteUrl !== undefined
      && descriptor.remoteUrl !== undefined
      && existing.refreshTarget !== undefined
      && descriptor.refreshTarget !== undefined
      && existing.refreshTarget.fileAssetUid === descriptor.refreshTarget.fileAssetUid
      && existing.refreshTarget.preferPreview === descriptor.refreshTarget.preferPreview
      && this.mediaRefreshGroupKey(viewerUserId, existing.refreshTarget) === this.mediaRefreshGroupKey(viewerUserId, descriptor.refreshTarget)
    ) {
      const existingExp = ossSignedUrlExpiresAtMillis(existing.remoteUrl)
      const incomingExp = ossSignedUrlExpiresAtMillis(descriptor.remoteUrl)
      const allowDifferentPosterOverride = descriptor.refreshTarget.videoVariant === 'poster'
        && incomingExp !== undefined
        && incomingExp > now + 30_000
      if (
        (!allowDifferentPosterOverride || sameRemoteMediaResource(existing.remoteUrl, descriptor.remoteUrl))
        && existingExp !== undefined
        && existingExp > now + 30_000
        && incomingExp !== undefined
        && incomingExp < existingExp
      ) {
        nextDescriptor = {
          ...descriptor,
          remoteUrl: existing.remoteUrl,
          ...(descriptor.refreshTarget.videoVariant === 'poster' ? { mimeType: existing.mimeType } : {}),
        }
      }
    }
    const resolvedLifetimeMillis = lifetimeMillis ?? (stableKey === undefined ? 30 * 60_000 : 24 * 60 * 60_000)
    this.putMediaRefInMemory(ref, {
      ...nextDescriptor,
      viewerUserId,
      expiresAtMillis: now + resolvedLifetimeMillis,
      ...(stableKey === undefined ? {} : { stableKey }),
    })
    return ref
  }

  /** Helper exposed for MediaService expiry handling without leaking internal map mutation. */
  isRetryableRefreshError(error: unknown): boolean {
    return isRetryableMediaRefreshError(error)
  }

  inferMediaKind(fileKind: number, mimeType: string, fileName: string): ArkmeContentBlock['kind'] {
    return this.mediaKind(fileKind, mimeType, fileName)
  }

  private mediaKind(fileKind: number, mimeType: string, fileName: string): ArkmeContentBlock['kind'] {
    const detectedKind = arkmeMediaKind(mimeType, fileName)
    if (detectedKind !== undefined) return detectedKind
    if (fileKind === 2) return 'audio'
    if (!/\.[A-Za-z0-9]+$/u.test(fileName.trim())) {
      if (fileKind === 1) return 'image'
      if (fileKind === 3) return 'video'
    }
    return 'file'
  }

  recordContentPayload(raw: unknown): Record<string, unknown> {
    const root = objectValue(raw)
    const record = objectValue(root.record)
    const payload = jsonObjectValue(record.payload)
    const core = objectValue(root.record_core)
    return jsonObjectValue(
      root.content_payload ?? root.contentPayload
        ?? payload.content_payload ?? payload.contentPayload
        ?? record.content_payload ?? record.contentPayload
        ?? core.content_payload ?? core.contentPayload,
    )
  }

  private recordVoiceMediaRef(raw: unknown): Record<string, unknown> | undefined {
    const root = objectValue(raw)
    const record = objectValue(root.record)
    const payload = jsonObjectValue(record.payload)
    const core = objectValue(root.record_core)
    const contentPayload = this.recordContentPayload(raw)
    const candidates = [
      contentPayload.voice, contentPayload.voice_media, contentPayload.voiceMedia,
      payload.voice, payload.voice_media, payload.voiceMedia,
      record.voice, record.voice_media, record.voiceMedia,
      core.voice, core.voice_media, core.voiceMedia,
      root.voice, root.voice_media, root.voiceMedia,
    ]
    for (const candidate of candidates) {
      const voice = jsonObjectValue(candidate)
      const fileAssetUid = [
        voice.source_file_asset_uid, voice.sourceFileAssetUid,
        voice.file_asset_uid, voice.fileAssetUid,
        voice.file_id, voice.fileId, voice.uid,
      ].map(value => stringValue(value).trim()).find(value => value !== '')
      if (fileAssetUid === undefined) continue
      const durationSeconds = numberValue(voice.duration_sec ?? voice.durationSec ?? voice.duration)
      const durationMillis = numberValue(voice.duration_millis ?? voice.durationMillis ?? voice.duration_ms)
      return {
        ...voice,
        file_asset_uid: fileAssetUid,
        file_kind: 2,
        ...(stringValue(voice.mime_type ?? voice.mimeType).trim() === '' ? {} : {
          mime_type: stringValue(voice.mime_type ?? voice.mimeType).trim(),
        }),
        ...(durationSeconds > 0 ? { duration_sec: durationSeconds }
          : durationMillis > 0 ? { duration_sec: Math.ceil(durationMillis / 1000) }
            : {}),
      }
    }
    return undefined
  }

  recordMediaRefs(raw: unknown): Record<string, unknown>[] {
    const contentPayload = this.recordContentPayload(raw)
    const voiceRef = this.recordVoiceMediaRef(raw)
    const refs = [
      ...listValue(contentPayload.media_refs ?? contentPayload.mediaRefs).map(objectValue),
      ...(voiceRef === undefined ? [] : [voiceRef]),
    ].filter(item => Math.trunc(numberValue(item.content_file_role)) !== RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND
      && stringValue(item.file_asset_uid).trim() !== '')
    return [...new Map(refs.map(item => [stringValue(item.file_asset_uid).trim(), item])).values()]
  }

  private inferMediaRefreshContext(raw: unknown, viewerUserId: number, recordIdentity?: ArkmeRecordIdentity): ArkmeMediaRefreshContext | undefined {
    const root = objectValue(raw)
    const relation = objectValue(root.relation)
    const chatCore = objectValue(root.chat_core)
    const record = objectValue(root.record)
    const payload = jsonObjectValue(record.payload)
    const core = objectValue(root.record_core)
    const chatSessionUid = stringValue(
      relation.chat_session_uid ?? relation.chatSessionUid
      ?? chatCore.chat_session_uid ?? chatCore.chatSessionUid
      ?? root.chat_session_uid ?? root.chatSessionUid,
    ).trim()
    const relationUid = stringValue(relation.rel_uid ?? relation.relUid ?? root.rel_uid ?? root.relUid).trim()
    const recordUid = stringValue(
      relation.record_uid ?? relation.recordUid
      ?? payload.record_uid ?? core.record_uid ?? record.record_uid ?? root.record_uid,
    ).trim() || (typeof recordIdentity?.recordUid === 'function' ? recordIdentity.recordUid(raw).trim() : '')
    if (chatSessionUid !== '' && relationUid !== '' && recordUid !== '') {
      const ownerCandidate = relation.record_owner_user_id ?? relation.recordOwnerUserId
        ?? payload.owner_user_id ?? core.owner_user_id ?? relation.sender_user_id
      const ownerText = typeof ownerCandidate === 'string'
        ? ownerCandidate.trim()
        : typeof ownerCandidate === 'number' && Number.isSafeInteger(ownerCandidate) && ownerCandidate > 0
          ? String(ownerCandidate)
          : ''
      if (ownerText !== '' && /^\d+$/.test(ownerText)) {
        const ownerValue: RecordOwnerId = Number.isSafeInteger(Number(ownerText)) ? Number(ownerText) : ownerText
        return { kind: 'chat', chatSessionUid, recordUid, recordOwnerUserId: ownerValue, relationUid }
      }
    }
    if (chatSessionUid === '' && relationUid === '' && recordUid !== '') {
      const ownerCandidate = core.owner_user_id ?? payload.owner_user_id ?? record.owner_user_id ?? root.owner_user_id
      const ownerNumber = typeof ownerCandidate === 'number' ? ownerCandidate : typeof ownerCandidate === 'string' && /^\d+$/.test(ownerCandidate) ? Number(ownerCandidate) : 0
      if (ownerNumber === 0 || ownerNumber === viewerUserId) {
        return { kind: 'record', recordUid }
      }
    }
    return undefined
  }

  private issuePhotoThumbnail(
    source: ArkmeChatMediaSource | undefined,
    viewerUserId: number,
    item: Record<string, unknown> | undefined,
    attachmentUid: string,
    fileName: string,
    refresh?: ArkmeMediaRefreshContext,
    options?: { readonly background?: boolean },
  ): string | undefined {
    if (!item || !attachmentUid || item.preview_for_attachment_uid !== attachmentUid || item.mime_type !== 'image/webp') return undefined
    const size = numberValue(item.size)
    if (!Number.isSafeInteger(size) || size <= 0 || size > 512 * 1024) return undefined
    const mimeType = 'image/webp'
    if (!source) {
      const remoteUrl = stringValue(item.download_url ?? item.preview_url).trim()
      if (!remoteUrl) return undefined
      const previewAssetUid = stringValue(item.file_asset_uid).trim()
      return this.issue(viewerUserId, {
        remoteUrl,
        mimeType,
        fileName,
        size,
        ...(refresh !== undefined && previewAssetUid !== '' ? { refreshTarget: { ...refresh, fileAssetUid: previewAssetUid, preferPreview: false } } : {}),
      }, `photo-thumbnail:${previewAssetUid}`, undefined, options)
    }
    const attachment = stringValue(item.source_attachment_ref)
    if (!attachment || !source.accessRef || !source.chatSessionUid || !source.relationUid || !source.recordUid
      || !source.recordOwnerUserId || !source.audienceKey || !Number.isSafeInteger(source.version) || source.version < 1) return undefined
    const chatSource = {
      access_ref: source.accessRef,
      chat_session_uid: source.chatSessionUid,
      relation_uid: source.relationUid,
      record_owner_user_id: source.recordOwnerUserId,
      record_uid: source.recordUid,
      version: source.version,
      attachment,
    }
    const identity = JSON.stringify(['source-thumbnail', source.audienceKey, source.relationUid, source.recordUid, source.version, attachment])
    return this.issue(viewerUserId, { chatSource, sourceBound: true, purpose: 'thumbnail', mimeType, fileName, size }, identity, undefined, options)
  }

  private issueVideoThumbnail(
    source: ArkmeChatMediaSource | undefined,
    viewerUserId: number,
    item: Record<string, unknown> | undefined,
    attachmentUid: string,
    fileName: string,
    refresh?: ArkmeMediaRefreshContext,
    options?: { readonly background?: boolean },
  ): string | undefined {
    if (!item || !attachmentUid || item.preview_for_attachment_uid !== attachmentUid) return undefined
    const mimeType = stringValue(item.mime_type).trim().toLowerCase()
    if (mimeType !== 'image/webp' && mimeType !== 'image/jpeg') return undefined
    const size = numberValue(item.size)
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_VIDEO_THUMBNAIL_BYTES) return undefined
    if (!source) {
      const remoteUrl = stringValue(item.download_url ?? item.preview_url).trim()
      if (!remoteUrl) return undefined
      const previewAssetUid = stringValue(item.file_asset_uid).trim()
      return this.issue(viewerUserId, {
        remoteUrl,
        mimeType,
        fileName,
        size,
        ...(refresh !== undefined && previewAssetUid !== '' ? { refreshTarget: { ...refresh, fileAssetUid: previewAssetUid, preferPreview: false } } : {}),
      }, `video-thumbnail:${previewAssetUid}`, undefined, options)
    }
    const attachment = stringValue(item.source_attachment_ref)
    if (!attachment || !source.accessRef || !source.chatSessionUid || !source.relationUid || !source.recordUid
      || !source.recordOwnerUserId || !source.audienceKey || !Number.isSafeInteger(source.version) || source.version < 1) return undefined
    const chatSource = {
      access_ref: source.accessRef,
      chat_session_uid: source.chatSessionUid,
      relation_uid: source.relationUid,
      record_owner_user_id: source.recordOwnerUserId,
      record_uid: source.recordUid,
      version: source.version,
      attachment,
    }
    // Keep the dedicated WebP fast path for <=512 KiB; route iOS JPEG (or larger WebP)
    // companion covers through the existing per-read authorized source stream.
    const purpose = mimeType === 'image/webp' && size <= MAX_WEBP_SOURCE_THUMBNAIL_BYTES ? 'thumbnail' as const : 'original' as const
    const identity = JSON.stringify(['source-video-thumbnail', source.audienceKey, source.relationUid, source.recordUid, source.version, attachment])
    return this.issue(viewerUserId, { chatSource, sourceBound: true, purpose, mimeType, fileName, size }, identity, undefined, options)
  }

  forwardContentBlocks(files: unknown[], viewerUserId: number, options: { longArticle?: boolean; source?: ArkmeChatMediaSource | undefined } = {}, recordIdentity?: ArkmeRecordIdentity): ArkmeContentBlock[] {
    if (this.runtime.config.richMediaRenderEnabled === false) return []
    const displayItems = (options.longArticle ? files : files.slice(0, 32)).map(objectValue).flatMap((file, index) => {
      if (numberValue(file.content_file_role) === RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND) return []
      const trustedUrl = (raw: unknown): string | undefined => {
        const value = safeHttpsUrl(raw)
        if (value === undefined) return undefined
        const url = new URL(value)
        return url.port === '' && url.hash === '' && (allowedSignedImageHost(this.runtime.config.environment, url.hostname)
          || allowedSignedAudioHost(this.runtime.config.environment, url.hostname)
          || allowedSignedCallAudioHost(this.runtime.config.environment, url.hostname)) ? value : undefined
      }
      const downloadUrl = trustedUrl(file.download_url ?? file.downloadUrl)
      const previewUrl = trustedUrl(file.preview_url ?? file.previewUrl)
      return [{
        ...(options.longArticle ? { inline_alias: /^arkme-asset:media-\d+$/.test(stringValue(file.inline_ref)) ? stringValue(file.inline_ref).slice('arkme-asset:'.length) : `media-${index}` } : {}),
        ...(options.source ? { source_attachment_ref: stringValue(file.source_attachment_ref) } : {}),
        file_name: stringValue(file.name ?? file.file_name ?? file.fileName),
        file_kind: numberValue(file.type ?? file.file_kind ?? file.fileKind),
        mime_type: stringValue(file.mime_type ?? file.mimeType),
        size: numberValue(file.size),
        sort_order: options.longArticle ? index : numberValue(file.order ?? file.sort_order ?? index),
        duration_sec: numberValue(file.duration_sec ?? file.durationSec) || (numberValue(file.duration_millis ?? file.durationMillis ?? file.duration_ms) / 1_000),
        ...(downloadUrl === undefined ? {} : { download_url: downloadUrl }),
        ...(previewUrl === undefined ? {} : { preview_url: previewUrl }),
      }]
    })
    const blocks = this.richContentBlocks({}, viewerUserId, displayItems, options.source, undefined, undefined, recordIdentity)
    return options.longArticle ? blocks.map(block => {
      const alias = displayItems.find(item => item.sort_order === block.sortOrder)?.inline_alias
      return alias === undefined ? block : { ...block, fileAssetUid: alias }
    }) : blocks
  }

  richContentBlocks(
    raw: unknown,
    viewerUserId: number,
    hydratedDisplayItems: unknown[] = [],
    source?: ArkmeChatMediaSource,
    refresh?: ArkmeMediaRefreshContext,
    options?: { readonly background?: boolean },
    recordIdentity?: ArkmeRecordIdentity,
  ): ArkmeContentBlock[] {
    if (this.runtime.config.richMediaRenderEnabled === false) return []
    const refreshContext = source !== undefined ? undefined : (refresh ?? this.inferMediaRefreshContext(raw, viewerUserId, recordIdentity))
    const root = objectValue(raw)
    const record = objectValue(root.record)
    const payload = jsonObjectValue(record.payload)
    const core = objectValue(root.record_core)
    const contentPayload = this.recordContentPayload(raw)
    const displayItems = [
      ...listValue(root.media_display_items),
      ...listValue(record.media_display_items),
      ...listValue(payload.media_display_items),
      ...listValue(core.media_display_items),
      ...hydratedDisplayItems,
    ].map(objectValue)
    const displayByAsset = new Map<string, Record<string, unknown>>()
    for (const item of displayItems) {
      const uid = stringValue(item.file_asset_uid).trim()
      if (uid !== '') displayByAsset.set(uid, item)
    }
    const mediaRefs = this.recordMediaRefs(raw)
    const candidates = mediaRefs.length > 0
      ? mediaRefs.map(ref => ({ ...(displayByAsset.get(stringValue(ref.file_asset_uid).trim()) ?? {}), ...ref }))
      : displayItems.filter(item => !item.preview_for_attachment_uid)
    candidates.push(...listValue(contentPayload.media_refs).map(objectValue).filter(ref =>
      ['pending', 'failed'].includes(stringValue(objectValue(ref.upload).state)) && !stringValue(ref.file_asset_uid)))
    const projected = candidates.filter(item =>
      Math.trunc(numberValue(item.content_file_role)) !== RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND,
    ).flatMap((item, index): ArkmeContentBlock[] => {
      const fileAssetUid = stringValue(item.file_asset_uid).trim()
      const fileName = stringValue(item.file_name).trim() || `附件-${String(index + 1)}`
      const upload = objectValue(item.upload)
      const width = numberValue(upload.width), height = numberValue(upload.height)
      const inlinePhotoPreview = stringValue(upload.inline_preview)
      const photoPresentation = [width, height].every(value => Number.isInteger(value) && value > 0 && value <= 65535)
        ? { imageDimensions: { width, height }, ...(inlinePhotoPreview.length <= 2048 && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(inlinePhotoPreview) ? { inlinePhotoPreview } : {}) }
        : {}
      if (['pending', 'failed'].includes(stringValue(upload.state)) && stringValue(upload.attachment_uid)) {
        return [{
          kind: this.mediaKind(numberValue(upload.kind), arkmeNormalizedFileMimeType(stringValue(item.mime_type), fileName), fileName),
          ...photoPresentation,
          mediaRef: '',
          attachmentUid: stringValue(upload.attachment_uid),
          attachmentState: upload.state as 'pending' | 'failed',
          fileName,
          mimeType: arkmeNormalizedFileMimeType(stringValue(item.mime_type), fileName),
          size: Math.max(0, numberValue(upload.size)),
          sortOrder: numberValue(item.sort_order ?? index),
        }]
      }
      const fileKind = Math.trunc(numberValue(item.file_kind))
      const declaredMimeType = stringValue(item.mime_type).trim().toLowerCase()
      const mimeType = arkmeNormalizedFileMimeType(declaredMimeType, fileName)
      const kind = this.mediaKind(fileKind, mimeType, fileName)
      const thumbnailRef = kind === 'image'
        ? this.issuePhotoThumbnail(source, viewerUserId, displayByAsset.get(stringValue(upload.preview_asset_uid)), stringValue(upload.attachment_uid), fileName, refreshContext, options)
        : kind === 'video'
          ? this.issueVideoThumbnail(source, viewerUserId, displayByAsset.get(stringValue(upload.preview_asset_uid)), stringValue(upload.attachment_uid), fileName, refreshContext, options)
          : undefined
      const parsedRenderRole = [1, 3].includes(Math.trunc(numberValue(item.render_role)))
        ? Math.trunc(numberValue(item.render_role)) as 1 | 3
        : undefined
      const stickerMeta = parsedRenderRole === 3 ? normalizeStickerMeta(item.sticker_meta ?? item.stickerMeta) : undefined
      const resolvedDurationSec = numberValue(item.duration_sec ?? item.durationSec)
        || (numberValue(item.duration_millis ?? item.durationMillis ?? item.duration_ms) / 1_000)
      if (source) {
        const attachment = stringValue(item.source_attachment_ref)
        if (!attachment || !source.accessRef || !source.chatSessionUid || !source.relationUid || !source.recordUid || !source.recordOwnerUserId || source.version < 1 || !Number.isSafeInteger(source.version) || !source.audienceKey) return []
        const chatSource = {
          access_ref: source.accessRef,
          chat_session_uid: source.chatSessionUid,
          relation_uid: source.relationUid,
          record_owner_user_id: source.recordOwnerUserId,
          record_uid: source.recordUid,
          version: source.version,
          attachment,
        }
        const stableIdentity = JSON.stringify(['source-media', source.audienceKey, source.relationUid, source.recordUid, source.version, attachment])
        const ref = this.issue(viewerUserId, { chatSource, sourceBound: true, purpose: 'original', mimeType, fileName, size: Math.max(0, Math.trunc(numberValue(item.size))) }, stableIdentity)
        return [{
          kind,
          ...(kind === 'image' ? photoPresentation : {}),
          ...(thumbnailRef ? { thumbnailRef } : {}),
          mediaRef: ref,
          originalRef: ref,
          ...(stringValue(upload.attachment_uid) === '' ? {} : { attachmentUid: stringValue(upload.attachment_uid) }),
          ...(fileAssetUid ? { fileAssetUid } : {}),
          fileName,
          mimeType,
          size: Math.max(0, Math.trunc(numberValue(item.size))),
          sortOrder: Math.trunc(numberValue(item.sort_order ?? index)),
          ...(resolvedDurationSec > 0 ? { durationSec: resolvedDurationSec } : {}),
          ...(parsedRenderRole === undefined ? {} : { renderRole: parsedRenderRole }),
          ...(stickerMeta === undefined ? {} : { stickerMeta }),
        }]
      }
      const remoteUrl = (kind === 'image' ? stringValue(item.preview_url).trim() : '') || stringValue(item.download_url).trim()
      if (remoteUrl === '') return []
      const originalUrl = stringValue(item.download_url).trim()
      const originalRefreshTarget = refreshContext !== undefined && fileAssetUid !== ''
        ? { ...refreshContext, fileAssetUid, preferPreview: false }
        : undefined
      const displayRefreshTarget = refreshContext !== undefined && fileAssetUid !== ''
        ? { ...refreshContext, fileAssetUid, preferPreview: kind === 'image' }
        : undefined
      const originalRef = originalUrl === '' ? undefined : this.issue(viewerUserId, {
        remoteUrl: originalUrl,
        purpose: 'original',
        mimeType,
        fileName,
        size: Math.max(0, Math.trunc(numberValue(item.size))),
        ...(originalRefreshTarget === undefined ? {} : { refreshTarget: originalRefreshTarget }),
      }, fileAssetUid === '' ? undefined : `original\0${fileAssetUid}`, undefined, options)
      let videoVariants: ArkmeContentBlock['videoVariants']
      if (kind === 'video') {
        const rawVariants = objectValue(item.video_variants ?? item.videoVariants)
        const trustedVariantRef = (rawUrl: unknown, variantTag: VideoVariantTag, variantMime: string): string | undefined => {
          const safe = safeHttpsUrl(rawUrl)
          if (safe === undefined) return undefined
          try {
            const validated = this.validateTrustedRemoteMediaUrl(safe).toString()
            const variantRefreshTarget = refreshContext !== undefined && fileAssetUid !== ''
              ? { ...refreshContext, fileAssetUid, preferPreview: variantTag === 'poster', videoVariant: variantTag }
              : undefined
            const ref = this.issue(viewerUserId, {
              remoteUrl: validated,
              mimeType: variantMime,
              fileName,
              size: 0,
              ...(variantRefreshTarget === undefined ? {} : { refreshTarget: variantRefreshTarget }),
            }, fileAssetUid === '' ? undefined : `video-${variantTag}\0${fileAssetUid}`, undefined, options)
            return `/arkme-self/api/media?ref=${encodeURIComponent(ref)}`
          } catch {
            return undefined
          }
        }
        const h264Url = trustedVariantRef(rawVariants.h264_url ?? rawVariants.h264Url, 'h264', 'video/mp4')
        const hevcUrl = trustedVariantRef(rawVariants.hevc_url ?? rawVariants.hevcUrl, 'hevc', 'video/mp4')
        const selectedPoster = this.pickTrustedMediaUrl(videoPosterCandidates(item, originalUrl))
        const posterUrl = selectedPoster === undefined
          ? undefined
          : trustedVariantRef(selectedPoster, 'poster', videoPosterMimeType(selectedPoster))
        if (h264Url !== undefined || hevcUrl !== undefined || posterUrl !== undefined) {
          videoVariants = {
            ...(h264Url === undefined ? {} : { h264Url }),
            ...(hevcUrl === undefined ? {} : { hevcUrl }),
            ...(posterUrl === undefined ? {} : { posterUrl }),
          }
        }
      }
      return [{
        kind,
        ...(kind === 'image' ? photoPresentation : {}),
        ...(thumbnailRef ? { thumbnailRef } : {}),
        ...(videoVariants === undefined ? {} : { videoVariants }),
        ...(stringValue(upload.attachment_uid) === '' ? {} : { attachmentUid: stringValue(upload.attachment_uid) }),
        ...(originalRef === undefined ? {} : { originalRef }),
        mediaRef: this.issue(viewerUserId, {
          remoteUrl,
          mimeType,
          fileName,
          size: Math.max(0, Math.trunc(numberValue(item.size))),
          ...(displayRefreshTarget === undefined ? {} : { refreshTarget: displayRefreshTarget }),
        }, fileAssetUid === '' ? undefined : kind === 'image' ? fileAssetUid : kind === 'video' ? `video\0${fileAssetUid}` : undefined,
        kind === 'video' ? 30 * 60_000 : undefined, options),
        ...(fileAssetUid === '' ? {} : { fileAssetUid }),
        fileName,
        mimeType,
        size: Math.max(0, Math.trunc(numberValue(item.size))),
        ...(resolvedDurationSec > 0 ? { durationSec: resolvedDurationSec } : {}),
        sortOrder: Math.trunc(numberValue(item.sort_order ?? index)),
        ...(parsedRenderRole === undefined ? {} : { renderRole: parsedRenderRole }),
        ...(stickerMeta === undefined ? {} : { stickerMeta }),
      }]
    })
    const byAsset = new Map(projected.map(block => [block.fileAssetUid, block]))
    for (const group of recordDynamicPhotoGroups(candidates)) {
      const cover = byAsset.get(stringValue(group.cover.file_asset_uid))
      if (cover?.kind !== 'image') continue
      const motion = group.motion === undefined ? undefined : byAsset.get(stringValue(group.motion.file_asset_uid))
      cover.dynamicPhoto = {
        logicalUid: group.logicalUid,
        ...(group.motion === undefined ? {} : { motionFileAssetUid: stringValue(group.motion.file_asset_uid) }),
        ...(motion?.kind === 'video' ? { motion: { ...motion, kind: 'video' } } : {}),
      }
    }
    const motionAssets = new Set(candidates.filter(isRecordDynamicPhotoMotion).map(item => stringValue(item.file_asset_uid)))
    return projected.filter(block => !motionAssets.has(block.fileAssetUid ?? '')).sort((left, right) => left.sortOrder - right.sortOrder)
  }
}
