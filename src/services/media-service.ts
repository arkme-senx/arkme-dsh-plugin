// PARITY_SPEC: docs/feature-parity/desktop-restart-instant-restore.md | docs/feature-parity/historical-sender-avatar.md | docs/feature-parity/desktop-chat-instant-cache-open.md | docs/feature-parity/arko-asset-link-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import {
  fallbackArkmeAssetFileName,
  normalizeArkmeAssetLinkResolveInput,
  sanitizeArkmeAssetFileName,
  type ArkmeAssetLinkResolveInput,
  type ArkmeResolvedAssetLink,
} from '../arkme-asset-link.js'
import { arkmeNormalizedFileMimeType, type ArkmeFileProgress } from '../file-transfer-contract.js'
import { OriginalFileStore, originalFileKey } from './original-file-store.js'
import { recordingPlaybackPath, recordingPlaybackRef, recordingPlaybackLocator, sameRecordingPlaybackLocation, type RecordingPlaybackLocator, type RecordingPlaybackRef } from '../recording-playback-ref.js'
import { parseOptionalRecordingOriginKind, type ArkmeRecordingOriginKind } from '../recording-origin-shared.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeContentBlock,
  ArkmeFileAssetDisplayItem,
  ArkmeImageBytes,
  ArkmeTimelinePage,
  ArkmeUploadedAsset,
} from '../types.js'
import { ProfileService } from './profile-service.js'
import { SelfRoleAvatarStore } from '../self-role-avatar-store.js'
import { ArkmePluginError, ServiceRuntime, fetchWithRuntimePool, objectValue, stringValue } from './service.js'
import { DINGTALK_IMAGE_PREVIEW_MAX_BYTES } from '../dingtalk-archive-contract.js'
import { AvatarAndExternalMedia } from './media-service/avatar-and-external-media.js'
import { MediaRefreshBroker } from './media-service/media-refresh-broker.js'
import { releaseUploadSession as releaseUploadSessionOp, uploadLocalFile as uploadLocalFileOp } from './media-service/media-upload.js'
import {
  AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES,
  AVATAR_CACHE_BATCH_MAX_REFS,
  HEX_SHA256_RE,
  MAX_ARKME_IMAGE_BYTES,
  OssClientManager,
  RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND,
  allowedSignedAudioHost,
  allowedSignedImageHost,
  allowedSignedRecordAudioHost,
  allowedWechatImportBucketHost,
  audioObjectPathPart,
  avatarThumbnailStorageKey,
  createAvatarThumbnail,
  imageMediaType,
  listValue,
  md5Text,
  normalizeWechatAvatarUrl,
  normalizeWechatImportOssKey,
  numberValue,
  ossSignedUrlExpiresAtMillis,
  safeHttpsUrl,
  stripPrivateMediaDescriptor,
  trustedWorldVoiceprintAudioUrl,
  unmarkedSpeakerAudioType,
  wechatImportBucketName,
  worldVoiceprintFileName,
  type ArkmeBotImageReader,
  type ArkmeChatMediaSource,
  type ArkmeDingTalkArchiveChunkReader,
  type ArkmeForwardAssetContext,
  type ArkmeIssuedAudioMedia,
  type ArkmeMediaDescriptor,
  type ArkmeMediaRefreshContext,
  type ArkmeRecordIdentity,
  type ArkmeUnmarkedSpeakerMediaTuple,
  type ArkmeUnmarkedSpeakerSegmentResolver,
  type ArkmeUploadCompletion,
  type ArkmeUploadCompletionRecovery,
  type ArkmeWorldImageEntry,
  type ArkmeWorldImageReader,
  type IssuableMediaDescriptor,
  type StoredMediaDescriptor,
} from './media-service/shared.js'

export {
  AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES,
  AVATAR_CACHE_BATCH_MAX_REFS,
  MAX_ARKME_IMAGE_BYTES,
  avatarThumbnailStorageKey,
  createAvatarThumbnail,
  normalizeWechatAvatarUrl,
  normalizeWechatImportOssKey,
  ossSignedUrlExpiresAtMillis,
  type ArkmeBotImageReader,
  type ArkmeChatMediaSource,
  type ArkmeDingTalkArchiveChunkReader,
  type ArkmeForwardAssetContext,
  type ArkmeIssuedAudioMedia,
  type ArkmeMediaDescriptor,
  type ArkmeMediaRefreshContext,
  type ArkmeRecordIdentity,
  type ArkmeUnmarkedSpeakerMediaTuple,
  type ArkmeUnmarkedSpeakerSegmentResolver,
  type ArkmeUploadCompletion,
  type ArkmeUploadCompletionRecovery,
  type ArkmeWorldImageEntry,
  type ArkmeWorldImageReader,
}

export class MediaService {
  private readonly originalFiles: OriginalFileStore
  private readonly oss: OssClientManager
  private readonly refBroker: MediaRefreshBroker
  private readonly avatarMedia: AvatarAndExternalMedia
  private imageGeneration = 0

  /** Exposed internally so existing account/client tests can inspect the single OSS credential cache owner. */
  private get ossCredentialCache() {
    return this.oss.credentialCache
  }

  constructor(
    private readonly runtime: ServiceRuntime,
    profile: ProfileService,
    private readonly worldImages: ArkmeWorldImageReader,
    private readonly recordIdentity: ArkmeRecordIdentity,
    botImages?: ArkmeBotImageReader,
    selfRoleAvatars?: SelfRoleAvatarStore,
    dingtalkArchiveReader?: ArkmeDingTalkArchiveChunkReader,
  ) {
    this.originalFiles = new OriginalFileStore(runtime)
    this.oss = new OssClientManager(runtime, () => this.imageGeneration)
    this.refBroker = new MediaRefreshBroker(runtime, () => this.imageGeneration)
    this.avatarMedia = new AvatarAndExternalMedia({
      runtime,
      profile,
      botImages,
      selfRoleAvatars,
      dingtalkArchiveReader,
      getGeneration: () => this.imageGeneration,
      fetchMedia: (mediaRef, range, signal) => this.fetchMedia(mediaRef, range, signal),
      fetchWithSafeCdnRedirect: (url, options) => this.refBroker.fetchWithSafeCdnRedirect(url, options),
      getOssClient: (session, signal) => this.oss.getUserFilesClient(session, signal),
      downloadSignedImage: (signedUrl, byteLimit, signal, scope) => this.downloadSignedImage(signedUrl, byteLimit, signal, scope),
      queryFileAssetsForSession: (session, uids, signal) => this.queryFileAssetsForSession(session, uids, signal),
      queryFileAssets: (uids, signal) => this.queryFileAssets(uids, signal),
    })
  }

  dispose(): void {
    this.imageGeneration += 1
    this.avatarMedia.dispose()
    this.refBroker.dispose()
    this.oss.dispose()
  }

  async queryFileAssets(fileAssetUids: readonly string[], signal?: AbortSignal): Promise<ArkmeFileAssetDisplayItem[]> {
    return await this.queryFileAssetsForSession(await this.runtime.requireSession(), fileAssetUids, signal)
  }

  issueForwardContextRef(viewerUserId: number, context: ArkmeForwardAssetContext): string {
    return this.refBroker.issueForwardContextRef(viewerUserId, context)
  }

  /**
   * Single fail-closed live Record authorization owner for controlled shared/forwarded media refs.
   * Never falls through to stale OSS URLs on retryable errors, empty refreshes, or account switches.
   */
  private async authorizeControlledDescriptor(
    mediaRef: string,
    descriptor: StoredMediaDescriptor,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string> {
    if (descriptor.viewerUserId !== session.userId) {
      this.refBroker.deleteIfSame(mediaRef, descriptor)
      throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
    }
    if (descriptor.refreshTarget === undefined) {
      this.refBroker.evictMediaRef(mediaRef)
      throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
    }
    let refreshedUrl: string | undefined
    try {
      refreshedUrl = descriptor.refreshTarget.kind === 'asset_link'
        ? await this.refBroker.authorizeControlledAssetLinkUrl(descriptor, session, signal)
        : await this.refBroker.refreshRemoteMediaUrl(descriptor, session, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof ArkmePluginError && !error.retryable) {
        this.refBroker.evictMediaRef(mediaRef)
        throw error
      }
      throw new ArkmePluginError('media-fetch-failed', '媒体授权校验失败，请重试', true, 502, { cause: error })
    }
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('asset-link-account-changed', '账号已切换，请重新打开文件', false, 409)
    }
    if (refreshedUrl === undefined || refreshedUrl.trim() === '') {
      this.refBroker.evictMediaRef(mediaRef)
      throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
    }
    const validatedUrl = this.refBroker.validateTrustedRemoteMediaUrl(refreshedUrl, descriptor.worldSound).toString()
    descriptor.remoteUrl = validatedUrl
    const defaultNextExpiry = Date.now() + (descriptor.stableKey === undefined ? 30 * 60_000 : 24 * 60 * 60_000)
    descriptor.expiresAtMillis = descriptor.grantExpiresAtMillis !== undefined
      ? Math.min(defaultNextExpiry, descriptor.grantExpiresAtMillis)
      : defaultNextExpiry
    return validatedUrl
  }

  /**
   * Re-verifies live Record authorization for controlled shared/forwarded media refs.
   * Returns `true` only when `mediaRef` is a controlled grant whose live Record verification succeeded
   * under the active account; returns `false` for ordinary non-controlled refs.
   */
  async verifyControlledMediaAccess(mediaRef: string, signal?: AbortSignal): Promise<boolean> {
    const session = await this.runtime.requireSession()
    const descriptor = this.refBroker.get(mediaRef)
    if (descriptor === undefined || !descriptor.controlledGrant) return false
    await this.authorizeControlledDescriptor(mediaRef, descriptor, session, signal)
    return true
  }

  /**
   * Single Host business owner for resolving `#arkme_asset=<uid>` and `/asset/v1.<token>` links.
   * Re-signs through `jotmo-record` under the active authenticated account and issues only opaque
   * local `mediaRef`/`originalRef` handles (never returning raw OSS URLs or grant tokens).
   */
  async resolveAssetLink(input: ArkmeAssetLinkResolveInput, signal?: AbortSignal): Promise<ArkmeResolvedAssetLink> {
    const normalized = normalizeArkmeAssetLinkResolveInput(input)
    if (!normalized.ok) {
      throw new ArkmePluginError('asset-link-invalid', normalized.message, false, 400)
    }
    const session = await this.runtime.requireSession()
    const forwardContext = normalized.value.forwardContextRef === undefined
      ? undefined
      : this.refBroker.resolveForwardContextRef(session.userId, normalized.value.forwardContextRef)
    const item = await this.refBroker.resolveAssetLinkPayload({
      ...(normalized.value.fileAssetUid === undefined ? {} : { fileAssetUid: normalized.value.fileAssetUid }),
      ...(normalized.value.grantToken === undefined ? {} : { grantToken: normalized.value.grantToken }),
      ...(forwardContext === undefined ? {} : { forwardContext }),
    }, session, signal)
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('asset-link-account-changed', '账号已切换，请重新打开文件', false, 409)
    }

    const rawDownloadUrl = safeHttpsUrl(item.download_url) ?? safeHttpsUrl(item.preview_url)
    if (rawDownloadUrl === undefined) {
      throw new ArkmePluginError('asset-link-not-found', '文件地址无效或暂不可用', false, 404)
    }
    const validatedDownloadUrl = this.refBroker.validateTrustedRemoteMediaUrl(rawDownloadUrl).toString()
    const rawPreviewUrl = safeHttpsUrl(item.preview_url)
    let validatedPreviewUrl: string | undefined
    if (rawPreviewUrl !== undefined) {
      try {
        validatedPreviewUrl = this.refBroker.validateTrustedRemoteMediaUrl(rawPreviewUrl).toString()
      } catch {
        validatedPreviewUrl = undefined
      }
    }

    const resolvedAssetUid = stringValue(item.file_asset_uid).trim() || normalized.value.fileAssetUid || ''
    if (resolvedAssetUid === '') {
      throw new ArkmePluginError('asset-link-invalid', '文件资产标识缺失', false, 502)
    }

    const rawMime = stringValue(item.mime_type).trim() || normalized.value.mimeHint || ''
    const rawFileName = sanitizeArkmeAssetFileName(stringValue(item.file_name))
      || sanitizeArkmeAssetFileName(normalized.value.fileNameHint)
    const provisionalMime = arkmeNormalizedFileMimeType(rawMime, rawFileName)
    const fileName = rawFileName !== '' ? rawFileName : fallbackArkmeAssetFileName(resolvedAssetUid, provisionalMime)
    const mimeType = arkmeNormalizedFileMimeType(rawMime, fileName)
    const fileKind = Math.trunc(numberValue(item.file_kind))
    const kind = this.refBroker.inferMediaKind(fileKind, mimeType, fileName)
    const size = Math.max(0, Math.trunc(numberValue(item.size)))
    const scopeKind = stringValue(item.scope_kind).trim()
    const downloadExpiresAtMillis = Math.trunc(numberValue(item.download_url_expires_at))
    const grantExpiresAtMillis = Math.trunc(numberValue(item.grant_expires_at))
    const isControlledGrant = normalized.value.grantToken !== undefined
      || forwardContext !== undefined
      || (scopeKind !== '' && scopeKind !== 'direct')
    const now = Date.now()
    if (isControlledGrant && grantExpiresAtMillis > 0 && grantExpiresAtMillis <= now) {
      throw new ArkmePluginError('asset-link-expired', '访问链接已过期', false, 410)
    }
    const expiresAtMillis = downloadExpiresAtMillis > 0 && grantExpiresAtMillis > 0
      ? Math.min(downloadExpiresAtMillis, grantExpiresAtMillis)
      : (grantExpiresAtMillis > 0 ? grantExpiresAtMillis : downloadExpiresAtMillis)
    const controlledLifetimeMillis = isControlledGrant && grantExpiresAtMillis > now
      ? Math.min(24 * 60 * 60_000, Math.max(1_000, grantExpiresAtMillis - now))
      : undefined
    const grantFields = isControlledGrant
      ? {
          controlledGrant: true as const,
          ...(grantExpiresAtMillis > 0 ? { grantExpiresAtMillis } : {}),
        }
      : {}

    const refreshBase = {
      kind: 'asset_link' as const,
      fileAssetUid: resolvedAssetUid,
      ...(normalized.value.grantToken === undefined ? {} : { grantToken: normalized.value.grantToken }),
      ...(forwardContext === undefined ? {} : { forwardContext }),
    }
    if (isControlledGrant) {
      // 受控分享/转发授权不签发可落盘缓存的 originalRef，统一经实时复权且 Cache-Control: private, no-store
      // 的 /api/media 流式提供在线预览与用户显式另存为，撤权或过期后立即失效且不在插件本地残留副本。
      const mediaRef = this.refBroker.issue(
        session.userId,
        {
          remoteUrl: validatedDownloadUrl,
          mimeType,
          fileName,
          size,
          ...grantFields,
          refreshTarget: { ...refreshBase, preferPreview: false },
        },
        undefined,
        controlledLifetimeMillis,
      )
      return {
        fileAssetUid: resolvedAssetUid,
        ...(scopeKind === '' ? {} : { scopeKind }),
        ...(expiresAtMillis > 0 ? { expiresAtMillis } : {}),
        block: {
          kind,
          mediaRef,
          fileAssetUid: resolvedAssetUid,
          fileName,
          mimeType,
          size,
          sortOrder: 0,
        },
      }
    }

    const originalRef = this.refBroker.issue(
      session.userId,
      {
        remoteUrl: validatedDownloadUrl,
        purpose: 'original',
        mimeType,
        fileName,
        size,
        refreshTarget: { ...refreshBase, preferPreview: false },
      },
      `asset-link-original\0${resolvedAssetUid}`,
    )

    const useDistinctPreview = kind === 'image'
      && validatedPreviewUrl !== undefined
      && validatedPreviewUrl !== validatedDownloadUrl
    const mediaRef = useDistinctPreview
      ? this.refBroker.issue(
          session.userId,
          {
            remoteUrl: validatedPreviewUrl!,
            mimeType,
            fileName,
            size,
            refreshTarget: { ...refreshBase, preferPreview: true },
          },
          `asset-link-preview\0${resolvedAssetUid}`,
        )
      : originalRef

    return {
      fileAssetUid: resolvedAssetUid,
      ...(scopeKind === '' ? {} : { scopeKind }),
      ...(expiresAtMillis > 0 ? { expiresAtMillis } : {}),
      block: {
        kind,
        mediaRef,
        originalRef,
        fileAssetUid: resolvedAssetUid,
        fileName,
        mimeType,
        size,
        sortOrder: 0,
      },
    }
  }

  private async queryFileAssetsForSession(
    session: ArkmeSessionCredentials,
    fileAssetUids: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeFileAssetDisplayItem[]> {
    const unique = [...new Set(fileAssetUids.map(uid => uid.trim()).filter(uid => uid !== ''))].slice(0, 50)
    if (unique.length === 0) return []
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/files/assets/query',
      { file_asset_uids: unique },
      session,
      signal,
      { lane: 'interactive-read' },
    )
    return listValue(data.items).map(raw => {
      const item = objectValue(raw)
      const previewUrl = safeHttpsUrl(item.preview_url)
      const downloadUrl = safeHttpsUrl(item.download_url)
      return {
        fileAssetUid: stringValue(item.file_asset_uid).trim(),
        status: stringValue(item.status).trim(),
        ...(typeof item.file_kind === 'number' ? { fileKind: item.file_kind } : {}),
        ...(typeof item.size === 'number' ? { size: item.size } : {}),
        ...(stringValue(item.file_name).trim() === '' ? {} : { fileName: stringValue(item.file_name).trim() }),
        ...(stringValue(item.mime_type).trim() === '' ? {} : { mimeType: stringValue(item.mime_type).trim() }),
        ...(previewUrl === undefined ? {} : { previewUrl }),
        ...(downloadUrl === undefined ? {} : { downloadUrl }),
      }
    }).filter(item => item.fileAssetUid !== '')
  }

  async uploadLocalFile(
    filePath: string,
    metadata: { size: number; sha256: string; mimeType: string; fileName: string; fileKind: 1 | 2 | 3 | 4 },
    options: {
      onProgress?: (progress: ArkmeFileProgress) => void
      expectedUserId?: number
      signal?: AbortSignal
      completionRecovery?: ArkmeUploadCompletionRecovery
      progressiveTarget?: import('./progressive-attachments.js').ProgressiveTarget
      now?: () => number
      partIdleTimeoutMs?: number
    } = {},
  ): Promise<ArkmeUploadedAsset> {
    return await uploadLocalFileOp(this.runtime, filePath, metadata, options)
  }

  async releaseUploadSession(
    uploadSessionUid: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ released: boolean }> {
    return await releaseUploadSessionOp(this.runtime, uploadSessionUid, session, signal)
  }

  async flushPendingMediaRefRecovery(): Promise<void> {
    await this.refBroker.flushPendingRecovery()
  }

  async ensureTimelinePageMediaRecoverable(
    viewerUserId: number,
    page: ArkmeTimelinePage,
    context?: { readonly chatSessionUid?: string; readonly isDelegation?: boolean; readonly isSelfFeed?: boolean },
  ): Promise<{ readonly page: ArkmeTimelinePage; readonly hasUnrecoverable: boolean }> {
    return await this.refBroker.ensureTimelinePageMediaRecoverable(viewerUserId, page, context)
  }

  async fetchMedia(
    mediaRef: string,
    range?: string,
    signal?: AbortSignal,
    originalOnly = false,
    method: 'GET' | 'HEAD' = 'GET',
  ): Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }> {
    const session = await this.runtime.requireSession()
    let descriptor = this.refBroker.get(mediaRef)
    if (descriptor !== undefined && descriptor.viewerUserId === session.userId) {
      this.refBroker.promote(mediaRef, descriptor)
    } else if (descriptor === undefined) {
      descriptor = await this.refBroker.restorePersisted(mediaRef, session.userId, signal)
    }
    if (descriptor === undefined || descriptor.viewerUserId !== session.userId) {
      if (descriptor !== undefined) this.refBroker.deleteIfSame(mediaRef, descriptor)
      throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
    }
    let refreshedOnExpiry = false
    if (!descriptor.controlledGrant && descriptor.expiresAtMillis <= Date.now()) {
      let refreshedUrl: string | undefined
      let refreshError: unknown
      if (descriptor.refreshTarget !== undefined) {
        try {
          refreshedUrl = await this.refBroker.refreshRemoteMediaUrl(descriptor, session, signal)
        } catch (error) {
          if (signal?.aborted) throw error
          refreshError = error
        }
      }
      if (refreshedUrl !== undefined) {
        descriptor.remoteUrl = refreshedUrl
        descriptor.expiresAtMillis = Date.now() + (descriptor.stableKey === undefined ? 30 * 60_000 : 24 * 60 * 60_000)
        refreshedOnExpiry = true
      } else if (refreshError !== undefined && this.refBroker.isRetryableRefreshError(refreshError) && descriptor.refreshTarget !== undefined) {
        if (descriptor.remoteUrl === '') this.refBroker.deleteIfSame(mediaRef, descriptor)
        throw new ArkmePluginError('media-fetch-failed', '媒体读取失败，请重试', true, 502, { cause: refreshError })
      } else {
        this.refBroker.deleteIfSame(mediaRef, descriptor)
        if (descriptor.refreshTarget?.kind === 'asset_link' && refreshError instanceof ArkmePluginError && !refreshError.retryable) {
          throw refreshError
        }
        throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
      }
    }
    if (originalOnly && descriptor.purpose !== 'original') {
      throw new ArkmePluginError('original-unavailable', '原文件不可用，请刷新后重试；不会用预览图代替原文件', false, 404)
    }
    if (descriptor.chatRecordingPath !== undefined) {
      const response = await this.runtime.authenticatedChatRecordingStream(descriptor.chatRecordingPath, {
        expectedUserId: session.userId,
        method,
        ...(range === undefined ? {} : { range }),
        ...(signal ? { signal } : {}),
      })
      response.headers.set('Cache-Control', 'private, no-store')
      return { response, descriptor: stripPrivateMediaDescriptor(descriptor) }
    }
    if (descriptor.chatSource !== undefined) {
      if (descriptor.purpose === 'thumbnail' && method === 'GET' && range === undefined && descriptor.stableKey) {
        const key = `source-thumbnail:${descriptor.stableKey}`
        const thumbStore = this.runtime.stateStore?.mediaThumbnails
        const env = this.runtime.config.environment
        const delegationScope = `delegation:${stringValue(descriptor.chatSource.chat_session_uid).trim()}`
        const thumbKey = `chat_source_thumb:${descriptor.stableKey}`
        const generation = this.imageGeneration
        const fence = thumbStore?.captureFence(env, session.userId, [delegationScope])
        const cached = this.avatarMedia.cachedImage(key)
        const persisted = cached === undefined && thumbStore
          ? await thumbStore.read(env, session.userId, thumbKey).catch(() => undefined)
          : undefined
        const validator = cached?.etag ?? persisted?.etag
        try {
          const value = await this.runtime.authenticatedRecordSourceThumbnail(descriptor.chatSource, session.userId, key, validator, signal)
          signal?.throwIfAborted()
          const current = await this.runtime.requireSession()
          const fenceStillValid = this.imageGeneration === generation
            && current.userId === session.userId
            && current.refreshToken === session.refreshToken
            && (fence === undefined || thumbStore!.isFenceValid(fence))
          if (!fenceStillValid) {
            this.avatarMedia.evictImage(key)
            throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 403)
          }
          const bytes = value.data
          const detectedType = bytes ? imageMediaType(bytes) : undefined
          if (bytes && (detectedType === 'image/webp' || detectedType === 'image/jpeg' || detectedType === 'image/png')) {
            const image = { data: bytes, bytes: bytes.byteLength, mediaType: detectedType, etag: value.etag }
            this.avatarMedia.cacheImage(key, image)
            if (thumbStore && fence && bytes.byteLength <= 192 * 1024) {
              void thumbStore.write(env, session.userId, thumbKey, [delegationScope], {
                data: bytes, mediaType: detectedType, bytes: bytes.byteLength, width: 0, height: 0,
                ...(value.etag ? { etag: value.etag } : {}),
              }, fence).catch(() => false)
            }
            return this.avatarMedia.sourceThumbnailResponse(descriptor, image)
          }
          if (!bytes && cached) return this.avatarMedia.sourceThumbnailResponse(descriptor, cached)
          if (!bytes && persisted) {
            const image = { data: persisted.data, bytes: persisted.bytes, mediaType: persisted.mediaType, ...(persisted.etag ? { etag: persisted.etag } : {}) }
            this.avatarMedia.cacheImage(key, image)
            return this.avatarMedia.sourceThumbnailResponse(descriptor, image)
          }
        } catch (error) {
          signal?.throwIfAborted()
          if (!(error instanceof ArkmePluginError && [404, 415, 502].includes(error.upstreamStatus ?? error.httpStatus))) {
            this.avatarMedia.evictImage(key)
            if (thumbStore) try { thumbStore.invalidateScope(env, session.userId, delegationScope) } catch {}
            throw error
          }
        }
      }
      const response = await this.runtime.authenticatedRecordSourceStream(descriptor.chatSource, {
        expectedUserId: session.userId,
        method,
        ...(range === undefined ? {} : { range }),
        ...(signal ? { signal } : {}),
      })
      return { response, descriptor: stripPrivateMediaDescriptor(descriptor) }
    }
    if (descriptor.recordingClip !== undefined) {
      const response = await this.runtime.authenticatedAudioStream(recordingPlaybackPath(descriptor.recordingClip), {
        expectedUserId: session.userId,
        method,
        ...(range === undefined ? {} : { range }),
        ...(signal === undefined ? {} : { signal }),
      })
      return { response, descriptor: stripPrivateMediaDescriptor(descriptor) }
    }
    if (descriptor.wechatImport !== undefined) {
      const presentation = stripPrivateMediaDescriptor(descriptor)
      if (descriptor.wechatImport.kind === 'avatar_url') {
        const safeAvatarUrl = normalizeWechatAvatarUrl(descriptor.wechatImport.url)
        if (safeAvatarUrl === undefined) {
          throw new ArkmePluginError('media-host-rejected', '微信头像来源不受信任', false, 403)
        }
        const response = await fetchWithRuntimePool(this.runtime, 'background', new URL(safeAvatarUrl), {
          ...(method === 'GET' ? {} : { method }),
          redirect: 'error',
          retryOnStaleSocket: true,
          backgroundPriority: 'short',
          ...(signal === undefined ? {} : { signal }),
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          throw new ArkmePluginError('media-fetch-failed', `微信头像读取失败（${String(response.status)}）`, true, 502)
        }
        return { response, descriptor: presentation }
      }
      const objectKey = normalizeWechatImportOssKey(session.userId, descriptor.wechatImport.ossKey, this.runtime.config.environment)
      if (objectKey === undefined) {
        throw new ArkmePluginError('media-host-rejected', '微信导入媒体路径不受信任', false, 403)
      }
      const credentials = await this.oss.getCredentials(session, signal)
      const bucket = wechatImportBucketName(this.runtime.config.environment)
      let signedUrlText: string
      try {
        signedUrlText = await this.oss.withWechatImportClient(
          session,
          credentials,
          bucket,
          // @types/ali-oss narrows HTTPMethods without 'HEAD', though ali-oss runtime signs any HTTP verb.
          client => client.signatureUrl(objectKey, { method: method as unknown as 'GET', expires: 120 }),
        )
      } catch (error) {
        throw new ArkmePluginError('wechat-media-sign-failed', '微信导入媒体授权失败', true, 502, { cause: error })
      }
      let signedUrl: URL
      try { signedUrl = new URL(signedUrlText) }
      catch (error) { throw new ArkmePluginError('wechat-media-sign-invalid', '微信导入媒体授权响应无效', true, 502, { cause: error }) }
      let signedPath: string
      try { signedPath = decodeURIComponent(signedUrl.pathname).replace(/^\/+/, '') }
      catch (error) { throw new ArkmePluginError('wechat-media-sign-invalid', '微信导入媒体授权路径无效', true, 502, { cause: error }) }
      const hasSignature = (signedUrl.searchParams.get('Signature') ?? signedUrl.searchParams.get('x-oss-signature') ?? '').trim() !== ''
      if (signedUrl.protocol !== 'https:' || signedUrl.username !== '' || signedUrl.password !== ''
        || signedUrl.port !== '' || signedUrl.hash !== '' || !hasSignature
        || !allowedWechatImportBucketHost(this.runtime.config.environment, signedUrl.hostname)
        || signedPath !== objectKey) {
        throw new ArkmePluginError('wechat-media-sign-rejected', '微信导入媒体授权目标不受信任', false, 502)
      }
      const response = await fetchWithRuntimePool(this.runtime, 'background', signedUrl, {
        ...(method === 'GET' ? {} : { method }),
        headers: range === undefined ? {} : { Range: range },
        redirect: 'error',
        retryOnStaleSocket: true,
        backgroundPriority: 'bulk',
        ...(signal === undefined ? {} : { signal }),
      })
      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('media-fetch-failed', `微信导入媒体读取失败（${String(response.status)}）`, true, 502)
      }
      return { response, descriptor: presentation }
    }
    if (descriptor.dingtalkArchive !== undefined) {
      const presentation = stripPrivateMediaDescriptor(descriptor)
      const entry = await this.avatarMedia.readDingTalkArchiveImage(
        session.userId,
        descriptor.dingtalkArchive.sha256,
        descriptor.dingtalkArchive.size,
        signal,
      )
      const body = method === 'HEAD' ? null : Buffer.from(entry.bytes)
      const response = new Response(body, {
        status: 200,
        headers: {
          'content-type': entry.mimeType,
          'content-length': String(entry.bytes.byteLength),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
      return { response, descriptor: { ...presentation, mimeType: entry.mimeType, size: entry.bytes.byteLength } }
    }
    if (!descriptor.remoteUrl) throw new ArkmePluginError('media-host-rejected', '媒体来源不受信任', false, 403)
    const presentation = stripPrivateMediaDescriptor(descriptor)
    let activeRemoteUrl = descriptor.remoteUrl
    let url = this.refBroker.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
    const key = this.runtime.config.fileStateDirectory && descriptor.purpose === 'original' && !descriptor.controlledGrant
      ? originalFileKey(this.runtime.config.environment, session.userId, url)
      : undefined
    if (key && range === undefined && method === 'GET') {
      const cached = await this.originalFiles.read(session.userId, key, descriptor.size)
      if (cached) return { response: this.originalFiles.response(cached, descriptor.mimeType), descriptor: presentation }
    }
    let refreshedBeforeFetch = refreshedOnExpiry
    if (descriptor.controlledGrant === true) {
      refreshedBeforeFetch = true
      activeRemoteUrl = await this.authorizeControlledDescriptor(mediaRef, descriptor, session, signal)
      url = this.refBroker.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
    } else {
      const signedExpiry = ossSignedUrlExpiresAtMillis(activeRemoteUrl)
      if (!refreshedBeforeFetch && descriptor.refreshTarget !== undefined && signedExpiry !== undefined && signedExpiry <= Date.now() + 30_000) {
        refreshedBeforeFetch = true
        try {
          const refreshedUrl = await this.refBroker.refreshRemoteMediaUrl(descriptor, session, signal)
          if (refreshedUrl !== undefined) {
            activeRemoteUrl = refreshedUrl
            url = this.refBroker.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
          }
        } catch (error) {
          if (signal?.aborted) throw error
          if (descriptor.refreshTarget?.kind === 'asset_link' && error instanceof ArkmePluginError && !error.retryable) {
            this.refBroker.evictMediaRef(mediaRef)
            throw error
          }
        }
      }
    }
    let response = await this.refBroker.fetchWithSafeCdnRedirect(url, {
      ...(method === 'GET' ? {} : { method }),
      headers: range === undefined ? {} : { Range: range },
      ...(signal === undefined ? {} : { signal }),
    })
    if ((response.status === 401 || response.status === 403) && descriptor.refreshTarget !== undefined && !refreshedBeforeFetch) {
      await response.body?.cancel().catch(() => undefined)
      try {
        const refreshedUrl = await this.refBroker.refreshRemoteMediaUrl(descriptor, session, signal)
        if (refreshedUrl !== undefined) {
          activeRemoteUrl = refreshedUrl
          url = this.refBroker.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
          response = await this.refBroker.fetchWithSafeCdnRedirect(url, {
            ...(method === 'GET' ? {} : { method }),
            headers: range === undefined ? {} : { Range: range },
            ...(signal === undefined ? {} : { signal }),
          })
        }
      } catch (error) {
        if (signal?.aborted) throw error
        if (descriptor.refreshTarget?.kind === 'asset_link' && error instanceof ArkmePluginError && !error.retryable) {
          this.refBroker.evictMediaRef(mediaRef)
          throw error
        }
      }
    }
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('media-fetch-failed', `媒体读取失败（${String(response.status)}）`, true, 502)
    }
    const responseMime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    if ((descriptor.refreshTarget?.videoVariant === 'poster' || descriptor.purpose === 'thumbnail') && responseMime.startsWith('video/')) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('media-fetch-failed', '视频封面响应类型无效', false, 502)
    }
    const resolvedPresentation = stripPrivateMediaDescriptor(descriptor)
    if (key && range === undefined && method === 'GET' && response.status === 200) {
      const captured = await this.originalFiles.capture(session.userId, key, response, descriptor.size, signal).catch(() => response)
      return { response: captured, descriptor: resolvedPresentation }
    }
    return { response, descriptor: resolvedPresentation }
  }

  issueChatRecordingMediaRef(viewerUserId: number, path: string): string {
    if (!/^\/api\/(?:v1\/chats\/recording-favorites\/[a-f0-9]{64}|public\/v1\/chats\/messages\/copy-link\/[A-Za-z0-9]{16})\/audio(?:\/(?:0|[1-9][0-9]{0,2}))?$/.test(path)) {
      throw new ArkmePluginError('recording-media-path-invalid', '录音播放引用无效', false, 400)
    }
    return this.refBroker.issue(viewerUserId, { chatRecordingPath: path, mimeType: 'audio/ogg', fileName: '收藏录音', size: 0 }, `chat-recording:${path}`)
  }

  issueAvatarMediaRef(viewerUserId: number, raw: string): string | undefined {
    const safe = safeHttpsUrl(raw)
    if (!safe || !allowedSignedImageHost(this.runtime.config.environment, new URL(safe).hostname)) return undefined
    return this.issueImageMediaRef(viewerUserId, { remoteUrl: safe, mimeType: 'image/jpeg', fileName: '头像', size: 0 }, `public-avatar:${safe}`)
  }

  issueWechatImportAvatarRef(viewerUserId: number, raw: string): string | undefined {
    const trimmed = raw.trim()
    if (trimmed === '') return undefined
    const safeUrl = normalizeWechatAvatarUrl(trimmed)
    if (safeUrl !== undefined) {
      return this.issueImageMediaRef(
        viewerUserId,
        { wechatImport: { kind: 'avatar_url', url: safeUrl }, mimeType: 'image/jpeg', fileName: '微信头像', size: 0 },
        `wechat-avatar-url:${safeUrl}`,
      )
    }
    const ossKey = normalizeWechatImportOssKey(viewerUserId, trimmed, this.runtime.config.environment)
    if (ossKey !== undefined) {
      return this.issueImageMediaRef(
        viewerUserId,
        { wechatImport: { kind: 'oss', ossKey }, mimeType: 'image/jpeg', fileName: '微信头像', size: 0 },
        `wechat-avatar-oss:${ossKey}`,
      )
    }
    return undefined
  }

  issueWechatImportMediaRef(
    viewerUserId: number,
    input: { ossKey: string; mimeType?: string; fileName?: string; size?: number },
  ): string | undefined {
    const ossKey = normalizeWechatImportOssKey(viewerUserId, input.ossKey, this.runtime.config.environment)
    if (ossKey === undefined) return undefined
    const mimeType = input.mimeType?.trim() || 'application/octet-stream'
    const fileName = input.fileName?.trim() || '微信导入媒体'
    const size = typeof input.size === 'number' && Number.isFinite(input.size) && input.size > 0 ? Math.trunc(input.size) : 0
    return this.refBroker.issue(
      viewerUserId,
      { wechatImport: { kind: 'oss', ossKey }, mimeType, fileName, size },
      `wechat-media-oss:${ossKey}`,
    )
  }

  issueDingTalkArchiveImageRef(
    viewerUserId: number,
    input: { sha256: string; size: number; fileName?: string; mimeType?: string },
  ): string | undefined {
    if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0) return undefined
    const sha256 = input.sha256.trim()
    const size = typeof input.size === 'number' && Number.isSafeInteger(input.size) ? input.size : 0
    if (!HEX_SHA256_RE.test(sha256) || size <= 0 || size > DINGTALK_IMAGE_PREVIEW_MAX_BYTES) {
      return undefined
    }
    const mimeType = input.mimeType?.trim() || 'image/jpeg'
    const rawName = (input.fileName ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').trim()
    const fileName = rawName.slice(0, 180) || '钉钉图片'
    return this.refBroker.issue(
      viewerUserId,
      { dingtalkArchive: { sha256, size }, purpose: 'original', mimeType, fileName, size },
      `dingtalk-archive-image:${String(viewerUserId)}:${sha256}`,
    )
  }

  issueWorldVoiceprintMediaRef(viewerUserId: number, input: { remoteUrl: string; mimeType: string }): string {
    const remoteUrl = trustedWorldVoiceprintAudioUrl(this.runtime.config.environment, input.remoteUrl).toString()
    const mimeType = input.mimeType.trim() || 'audio/wav'
    if (!mimeType.startsWith('audio/')) {
      throw new ArkmePluginError('world-voiceprint-mime-invalid', '世界声纹音频格式无效', true, 502)
    }
    return this.refBroker.issue(viewerUserId, {
      remoteUrl,
      mimeType,
      fileName: worldVoiceprintFileName(mimeType),
      size: 0,
    })
  }

  issueWorldSoundMediaRef(viewerUserId: number, raw: string, expected: { recordUID: string; index: number }): string {
    const url = this.refBroker.worldSoundMediaURL(raw)
    const isCdnDirect = url !== undefined && (url.hostname.toLowerCase() === (this.runtime.config.environment === 'prod' ? 'media.jotmo.cc' : 'jotmo-media.senguo.me'))
    if (!url || (!isCdnDirect && (url.searchParams.get('record_uid') !== expected.recordUID || url.searchParams.get('index') !== String(expected.index)))) {
      throw new ArkmePluginError('world-sound-media-invalid', '声音摘录地址无效', false, 502)
    }
    return this.refBroker.issue(viewerUserId, { remoteUrl: url.toString(), worldSound: true, mimeType: 'application/octet-stream', fileName: '声音摘录', size: 0 })
  }

  async issueUnmarkedSpeakerMediaRef(
    resolver: ArkmeUnmarkedSpeakerSegmentResolver,
    candidateRef: string,
    segmentRef: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const tuple = await resolver.resolveSegmentForMedia(segmentRef, candidateRef)
    const session = await this.runtime.requireSession()
    if (!Number.isSafeInteger(tuple.viewerUserId) || tuple.viewerUserId <= 0 || tuple.viewerUserId !== session.userId) {
      throw new ArkmePluginError('unmarked-audio-account-mismatch', '说话片段与当前账号不匹配', false, 403)
    }
    const clip = recordingPlaybackRef(tuple.playbackRef)
    if (clip !== undefined) return this.issueRecordingClip(session.userId, tuple.childId, clip)
    const sessionId = audioObjectPathPart(tuple.sessionId)
    const childId = audioObjectPathPart(tuple.childId)
    const audioFileName = audioObjectPathPart(tuple.audioFileName)
    if (sessionId === undefined || childId === undefined || audioFileName === undefined) {
      throw new ArkmePluginError('unmarked-audio-path-invalid', '说话片段音频路径无效', false, 502)
    }
    const objectPath = `${md5Text(String(session.userId))}/${String(session.userId)}/audio_output/${sessionId}/${childId}/${audioFileName}`
    const credentials = await this.oss.getAudioOssCredentials(session, signal)
    const bucket = this.runtime.config.environment === 'prod' ? 'jotmo-useraudio' : 'jotmo-useraudio-test'
    let signedUrlText: string
    try {
      signedUrlText = await this.oss.withEphemeralClient(
        { bucket, credentials },
        client => client.signatureUrl(objectPath, { method: 'GET', expires: 120 }),
      )
    } catch (error) {
      throw new ArkmePluginError('unmarked-audio-sign-failed', '说话片段音频授权失败', true, 502, { cause: error })
    }
    let signedUrl: URL
    try { signedUrl = new URL(signedUrlText) }
    catch (error) { throw new ArkmePluginError('unmarked-audio-sign-contract-invalid', '说话片段音频授权响应无效', true, 502, { cause: error }) }
    let signedPath: string
    try { signedPath = decodeURIComponent(signedUrl.pathname).replace(/^\/+/, '') }
    catch (error) { throw new ArkmePluginError('unmarked-audio-sign-contract-invalid', '说话片段音频授权路径无效', true, 502, { cause: error }) }
    const hasSignature = (signedUrl.searchParams.get('Signature') ?? signedUrl.searchParams.get('x-oss-signature') ?? '').trim() !== ''
    if (signedUrl.protocol !== 'https:' || signedUrl.username !== '' || signedUrl.password !== ''
      || signedUrl.port !== '' || signedUrl.hash !== '' || !hasSignature
      || !allowedSignedAudioHost(this.runtime.config.environment, signedUrl.hostname) || signedPath !== objectPath) {
      throw new ArkmePluginError('unmarked-audio-sign-target-rejected', '说话片段音频授权目标不受信任', false, 502)
    }
    const display = unmarkedSpeakerAudioType(audioFileName)
    return this.refBroker.issue(session.userId, {
      remoteUrl: signedUrl.toString(),
      mimeType: display.mimeType,
      fileName: display.fileName,
      size: 0,
    }, undefined, 110_000)
  }

  async issueContextPlayback(body: Record<string, unknown>, signal?: AbortSignal): Promise<import('../offline-context-contract.js').OfflineContextPlayback> {
    const session = await this.runtime.requireSession()
    const data = objectValue(await this.runtime.authenticatedAudioPost('/api/v1/audio/context/playback', body, session, signal, { lane: 'interactive-read', bypassCache: true }))
    if (!Array.isArray(data.clips) || !data.clips.length || data.clips.length > 32) {
      throw new ArkmePluginError('offline-context-audio-invalid', '音频来源暂不可用', false, 502)
    }
    const clips: import('../types.js').ArkmeRecordingPlayback[] = []
    for (const raw of data.clips) {
      const clip = objectValue(raw)
      const ref = recordingPlaybackRef(clip.clip_ref)
      if (ref === undefined || ref.child_id !== body.child_id || ref.source !== 'primary'
        || !['audio/ogg', 'audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/wav'].includes(String(clip.mime_type))
        || !Number.isSafeInteger(clip.start_offset_ms) || !Number.isSafeInteger(clip.end_offset_ms)
        || Number(clip.start_offset_ms) < 0 || Number(clip.end_offset_ms) <= Number(clip.start_offset_ms)) {
        throw new ArkmePluginError('offline-context-audio-invalid', '音频来源暂不可用', false, 502)
      }
      if ((await this.runtime.requireSession()).userId !== session.userId) {
        throw new ArkmePluginError('offline-context-account-changed', '账号已变化', false, 409)
      }
      const originKind = parseOptionalRecordingOriginKind(clip.origin_kind)
      clips.push({
        playbackRef: this.issueRecordingClip(session.userId, ref.child_id, ref),
        mimeType: String(clip.mime_type),
        startOffsetMillis: Number(clip.start_offset_ms),
        endOffsetMillis: Number(clip.end_offset_ms),
        ...(originKind === undefined ? {} : { originKind }),
      })
    }
    return { clips }
  }

  async issueRecordingPlaybackMedia(input: {
    viewerUserId: number
    locator: RecordingPlaybackLocator
  }, signal?: AbortSignal): Promise<{ playbackRef: string; originKind?: ArkmeRecordingOriginKind }> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    if (input.viewerUserId !== session.userId) {
      throw new ArkmePluginError('recording-playback-account-mismatch', '录音片段与当前账号不匹配', false, 403)
    }
    const locator = recordingPlaybackLocator(input.locator)
    if (locator === undefined) throw new ArkmePluginError('recording-media-invalid', '录音媒体定位无效，请刷新后重试', false, 502)
    const resolved = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/playback/resolve', { ...locator }, session, signal, { bypassCache: true },
    )
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('recording-playback-account-mismatch', '账号已切换，请重新选择录音', false, 403)
    }
    const current = recordingPlaybackRef(resolved.clip_ref)
    if (current === undefined || !sameRecordingPlaybackLocation(current, locator)
      || resolved.content_path !== recordingPlaybackPath(current)
      || !['audio/ogg', 'audio/flac', 'audio/mp4', 'audio/mpeg', 'audio/wav'].includes(stringValue(resolved.content_type))
      || !Number.isSafeInteger(resolved.duration_ms) || numberValue(resolved.duration_ms) <= 0) {
      throw new ArkmePluginError('recording-media-invalid', '录音媒体解析结果不匹配', false, 502)
    }
    const playbackRef = this.issueRecordingClip(session.userId, locator.child_id, current)
    const originKind = parseOptionalRecordingOriginKind(resolved.origin_kind)
    return originKind === undefined ? { playbackRef } : { playbackRef, originKind }
  }

  async issueRecordingPlaybackMediaRef(input: {
    viewerUserId: number
    locator: RecordingPlaybackLocator
  }, signal?: AbortSignal): Promise<string> {
    return (await this.issueRecordingPlaybackMedia(input, signal)).playbackRef
  }

  async verifyRecordingPlayback(input: { viewerUserId: number; locator: RecordingPlaybackLocator }, signal?: AbortSignal): Promise<void> {
    const mediaRef = await this.issueRecordingPlaybackMediaRef(input, signal)
    const { response } = await this.fetchMedia(mediaRef, undefined, signal, false, 'HEAD')
    try {
      if (!response.ok) throw new ArkmePluginError('recording-material-unavailable', '原音暂不可回听，请恢复原音后再预览纠错', true, response.status)
    } finally { await response.body?.cancel() }
  }

  private issueRecordingClip(userId: number, childId: string, clip: RecordingPlaybackRef): string {
    if (clip.child_id !== childId) {
      throw new ArkmePluginError('recording-media-invalid', '录音媒体不属于当前片段', false, 502)
    }
    return this.refBroker.issue(userId, {
      recordingClip: clip, mimeType: 'application/octet-stream', fileName: 'recording-audio', size: 0,
    }, `recording:${recordingPlaybackPath(clip)}`)
  }

  seedFileAssetAvatarUrl(userId: number, fileAssetUid: string, rawUrl: string): void {
    this.avatarMedia.seedFileAssetAvatarUrl(userId, fileAssetUid, rawUrl)
  }

  async readImage(
    imageRef: string,
    options: { maxBytes?: number; signal?: AbortSignal; refresh?: boolean; cacheOnly?: boolean; thumbnail?: boolean } = {},
  ): Promise<ArkmeImageBytes> {
    return await this.avatarMedia.readImage(imageRef, options)
  }

  async warmAvatarImage(imageRef: string, signal?: AbortSignal): Promise<'cached' | 'updated'> {
    return await this.avatarMedia.warmAvatarImage(imageRef, signal)
  }

  async readCachedImagesBatch(
    imageRefs: readonly string[],
    options: { thumbnail?: boolean; maxBytes?: number; signal?: AbortSignal } = {},
  ): Promise<Array<ArkmeImageBytes | null>> {
    return await this.avatarMedia.readCachedImagesBatch(imageRefs, options)
  }

  async withImageDownloadPermit<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return await this.avatarMedia.withImageDownloadPermit(operation, signal)
  }

  async downloadSignedImage(
    signedUrl: URL,
    byteLimit: number,
    signal?: AbortSignal,
    scope = 'public',
  ): Promise<ArkmeImageBytes> {
    return await this.avatarMedia.downloadSignedImage(signedUrl, byteLimit, signal, scope)
  }

  recordContentPayload(raw: unknown): Record<string, unknown> {
    return this.refBroker.recordContentPayload(raw)
  }

  private async queryRecordMediaDisplayItems(
    recordUids: string[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options?: { cacheKeySuffix?: string; bypassCache?: boolean; rejectOnProtected?: boolean },
  ): Promise<Map<string, unknown[]>> {
    const expectedRecordUids = [...new Set(recordUids.map(value => value.trim()).filter(value => value !== ''))]
    const displayItemsByRecordUid = new Map<string, unknown[]>()
    if (expectedRecordUids.length === 0) return displayItemsByRecordUid
    const suffix = options?.cacheKeySuffix?.trim() ? `:${options.cacheKeySuffix.trim()}` : ''
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/media/batch-list',
      { record_uids: expectedRecordUids },
      session,
      signal,
      {
        lane: 'interactive-read',
        scope: 'record-media-page',
        key: `record-media-batch:${expectedRecordUids.join(',')}${suffix}`,
        ...(options?.bypassCache === true ? {} : { cacheMs: 1_000 }),
      },
    )
    for (const rawResult of listValue(data.items ?? data.results)) {
      const result = objectValue(rawResult)
      const recordUid = stringValue(result.record_uid).trim()
      if (recordUid === '' || !expectedRecordUids.includes(recordUid)) continue
      const accessState = Math.trunc(numberValue(result.content_access_state ?? result.contentAccessState))
      if (accessState === 2) {
        if (options?.rejectOnProtected === true) {
          throw new ArkmePluginError('record-privacy-locked', '隐私锁快记不能在 Arkme 插件中查看', false, 403)
        }
        displayItemsByRecordUid.set(recordUid, [])
        continue
      }
      displayItemsByRecordUid.set(recordUid, listValue(result.items))
    }
    if (options?.rejectOnProtected === true) {
      for (const expectedUid of expectedRecordUids) {
        if (!displayItemsByRecordUid.has(expectedUid)) {
          throw new ArkmePluginError('record-unavailable', '当前快记不可访问', false, 404)
        }
      }
    }
    return displayItemsByRecordUid
  }

  async issueSearchAudioMedia(
    requests: Array<{ recordUid: string; fileAssetUid: string }>,
    signal?: AbortSignal,
    options?: { cacheKeySuffix?: string; bypassCache?: boolean; rejectOnProtected?: boolean },
  ): Promise<Map<string, ArkmeIssuedAudioMedia>> {
    const normalized = [...new Map(requests.map(request => {
      const recordUid = request.recordUid.trim()
      const fileAssetUid = request.fileAssetUid.trim()
      return [`${recordUid}\0${fileAssetUid}`, { recordUid, fileAssetUid }] as const
    }).filter(([, request]) => request.recordUid !== '' && request.fileAssetUid !== '')).values()].slice(0, 50)
    const media = new Map<string, ArkmeIssuedAudioMedia>()
    if (normalized.length === 0 || this.runtime.config.richMediaRenderEnabled === false) return media
    const session = await this.runtime.requireSession()
    const displayItemsByRecordUid = await this.queryRecordMediaDisplayItems(
      normalized.map(request => request.recordUid),
      session,
      signal,
      options,
    )
    for (const request of normalized) {
      const rawItem = (displayItemsByRecordUid.get(request.recordUid) ?? []).find(raw =>
        stringValue(objectValue(raw).file_asset_uid).trim() === request.fileAssetUid)
      const item = objectValue(rawItem)
      const remoteUrl = safeHttpsUrl(item.download_url ?? item.preview_url)
      if (remoteUrl === undefined) continue
      const parsedUrl = new URL(remoteUrl)
      const mimeType = stringValue(item.mime_type).trim() || 'audio/mpeg'
      if (!allowedSignedRecordAudioHost(this.runtime.config.environment, parsedUrl.hostname) || !mimeType.startsWith('audio/')) continue
      const key = `${request.recordUid}\0${request.fileAssetUid}`
      const durationSeconds = numberValue(item.duration_sec ?? item.durationSec ?? item.duration)
        || numberValue(item.duration_millis ?? item.durationMillis ?? item.duration_ms) / 1_000
      media.set(key, {
        mediaRef: this.refBroker.issue(session.userId, {
          remoteUrl,
          mimeType,
          fileName: stringValue(item.file_name).trim() || '语音',
          size: Math.max(0, numberValue(item.size)),
        }, `search-audio\0${key}`),
        ...(durationSeconds > 0 && Number.isFinite(durationSeconds) ? { durationSeconds } : {}),
      })
    }
    return media
  }

  async issueSnapshotAudioMedia(
    requests: Array<{ recordUid: string; fileAssetUid: string }>,
    signal?: AbortSignal,
    options?: { cacheKeySuffix?: string },
  ): Promise<Map<string, ArkmeIssuedAudioMedia>> {
    return this.issueSearchAudioMedia(requests, signal, { ...options, bypassCache: true, rejectOnProtected: true })
  }

  async issueSearchAudioMediaRefs(
    requests: Array<{ recordUid: string; fileAssetUid: string }>,
    signal?: AbortSignal,
  ): Promise<Map<string, string>> {
    const media = await this.issueSearchAudioMedia(requests, signal)
    return new Map([...media].map(([key, value]) => [key, value.mediaRef]))
  }

  async issueSearchFileMediaRefs(
    requests: Array<{ recordUid: string; fileAssetUid: string }>,
    signal?: AbortSignal,
  ): Promise<Map<string, string>> {
    const normalized = [...new Map(requests.filter(item => item.recordUid !== '' && item.fileAssetUid !== '')
      .map(item => [`${item.recordUid}\0${item.fileAssetUid}`, item])).values()].slice(0, 50)
    const refs = new Map<string, string>()
    if (normalized.length === 0 || this.runtime.config.richMediaRenderEnabled === false) return refs
    const session = await this.runtime.requireSession()
    const display = await this.queryRecordMediaDisplayItems(normalized.map(item => item.recordUid), session, signal)
    for (const request of normalized) {
      const item = objectValue((display.get(request.recordUid) ?? []).find(raw => stringValue(objectValue(raw).file_asset_uid) === request.fileAssetUid))
      const remoteUrl = safeHttpsUrl(item.download_url)
      if (remoteUrl === undefined) continue
      const host = new URL(remoteUrl).hostname
      if (!allowedSignedImageHost(this.runtime.config.environment, host) && !allowedSignedAudioHost(this.runtime.config.environment, host)) continue
      const key = `${request.recordUid}\0${request.fileAssetUid}`
      refs.set(key, this.refBroker.issue(session.userId, {
        remoteUrl,
        purpose: 'original',
        mimeType: stringValue(item.mime_type) || 'application/octet-stream',
        fileName: stringValue(item.file_name) || '文件',
        size: Math.max(0, numberValue(item.size)),
      }, `search-file\0${key}`))
    }
    return refs
  }

  async hydrateRecordSnapshotMediaPage(
    snapshots: Record<string, unknown>[],
    session: ArkmeSessionCredentials,
    chat?: { chatAccessRef?: string; chatSessionUid: string; recordUid: string; recordOwnerUserId: number | string; relationUid: string },
    signal?: AbortSignal,
  ): Promise<unknown[][]> {
    if (chat?.chatAccessRef) return snapshots.map(() => [])
    const refsBySnapshot = snapshots.map(snapshot => this.refBroker.recordMediaRefs(snapshot))
    if (this.runtime.config.richMediaRenderEnabled === false) return snapshots.map(() => [])
    const refs = [...new Map(refsBySnapshot.flat().map(ref => [stringValue(ref.file_asset_uid), ref])).values()]
    if (refs.length === 0) return snapshots.map(() => [])
    const displays = new Map<string, Record<string, unknown>>()
    const expected = new Set(refs.map(ref => stringValue(ref.file_asset_uid)))
    const accept = (items: unknown[]) => {
      for (const raw of items) {
        const item = objectValue(raw)
        const uid = stringValue(item.file_asset_uid)
        if (expected.has(uid) && (stringValue(item.preview_url).trim() || stringValue(item.download_url).trim()) !== '') displays.set(uid, item)
      }
    }
    for (const snapshot of snapshots) accept(listValue(snapshot.media_display_items))
    accept(refs)
    const check = async () => {
      signal?.throwIfAborted()
      if ((await this.runtime.requireSession()).userId !== session.userId) {
        throw new ArkmePluginError('media-account-changed', '账号已切换，请重新打开内容', true, 403)
      }
    }
    await check()
    if (chat !== undefined && refs.some(ref => !displays.has(stringValue(ref.file_asset_uid)))) {
      try {
        const result = objectValue(await this.runtime.authenticatedChatPost('/api/v1/chats/records/media-display', {
          chat_session_uid: chat.chatSessionUid,
          record_uid: chat.recordUid,
          record_owner_user_id: chat.recordOwnerUserId,
          rel_uid: chat.relationUid,
        }, session, signal))
        if (result.record_uid === chat.recordUid && result.chat_session_uid === chat.chatSessionUid) accept(listValue(result.media_display_items))
      } catch (error) {
        if (signal?.aborted) throw error
      }
      await check()
    }
    if (chat === undefined || String(chat.recordOwnerUserId) === String(session.userId)) {
      const native = refs.filter(ref => ref.legacy_file_ref !== true && !displays.has(stringValue(ref.file_asset_uid)))
      for (let start = 0; start < native.length; start += 50) {
        await check()
        try {
          const assets = await this.queryFileAssets(native.slice(start, start + 50).map(ref => stringValue(ref.file_asset_uid)), signal)
          accept(assets.map(asset => ({
            file_asset_uid: asset.fileAssetUid,
            file_name: asset.fileName,
            mime_type: asset.mimeType,
            file_kind: asset.fileKind,
            size: asset.size,
            download_url: asset.downloadUrl,
            preview_url: asset.previewUrl,
          })))
        } catch (error) {
          if (signal?.aborted) throw error
        }
      }
      const legacy = refs.filter(ref => ref.legacy_file_ref === true && ref.legacy_remote_available === true
        && !displays.has(stringValue(ref.file_asset_uid)))
      if (legacy.length > 0) {
        await check()
        try {
          const client = await this.oss.getUserFilesClient(session, signal)
          for (const ref of legacy) {
            const fileUid = stringValue(ref.file_uid).trim()
            if (fileUid === '' || fileUid === '.' || fileUid === '..' || /[\\/\x00-\x1f]/.test(fileUid)) continue
            const path = `${md5Text(String(session.userId))}/${String(session.userId)}/${fileUid}`
            accept([{ ...ref, download_url: client.signatureUrl(path, { method: 'GET', expires: 1800 }) }])
          }
        } catch (error) {
          if (signal?.aborted) throw error
        }
      }
    }
    await check()
    return refsBySnapshot.map(refs => refs.flatMap(ref => {
      const display = displays.get(stringValue(ref.file_asset_uid))
      return display === undefined ? [] : [display]
    }))
  }

  async hydrateRecordMediaPage(
    rawItems: unknown[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ displayItemsByRecordUid: Map<string, unknown[]>; unavailableRecordUids: Set<string> }> {
    const displayItemsByRecordUid = new Map<string, unknown[]>()
    const expectedRecordUids = [...new Set(rawItems.flatMap(raw => {
      const recordUid = this.recordIdentity.recordUid(raw)
      return recordUid !== '' && this.refBroker.recordMediaRefs(raw).length > 0 ? [recordUid] : []
    }))]
    const unavailableRecordUids = new Set<string>()
    if (this.runtime.config.richMediaRenderEnabled === false || expectedRecordUids.length === 0) {
      return { displayItemsByRecordUid, unavailableRecordUids }
    }
    try {
      const queriedItems = await this.queryRecordMediaDisplayItems(expectedRecordUids, session, signal)
      for (const [recordUid, items] of queriedItems) {
        displayItemsByRecordUid.set(recordUid, items)
        const hasDeliverableItem = items.some(rawItem => {
          const item = objectValue(rawItem)
          return (stringValue(item.preview_url).trim() || stringValue(item.download_url).trim()) !== ''
        })
        if (!hasDeliverableItem) unavailableRecordUids.add(recordUid)
      }
      for (const recordUid of expectedRecordUids) {
        if (!displayItemsByRecordUid.has(recordUid)) unavailableRecordUids.add(recordUid)
      }
    } catch (error) {
      if (signal?.aborted === true) throw error
      for (const recordUid of expectedRecordUids) unavailableRecordUids.add(recordUid)
    }
    return { displayItemsByRecordUid, unavailableRecordUids }
  }

  forwardContentBlocks(files: unknown[], viewerUserId: number, options: { longArticle?: boolean; source?: ArkmeChatMediaSource | undefined } = {}): ArkmeContentBlock[] {
    return this.refBroker.forwardContentBlocks(files, viewerUserId, options, this.recordIdentity)
  }

  issueImageMediaRef(viewerUserId: number, descriptor: IssuableMediaDescriptor, stableIdentity: string): string {
    return this.issueMediaRef(viewerUserId, descriptor, stableIdentity)
  }

  private issueMediaRef(
    viewerUserId: number,
    descriptor: IssuableMediaDescriptor,
    stableIdentity?: string,
    lifetimeMillis?: number,
    options?: { readonly background?: boolean },
  ): string {
    return this.refBroker.issue(viewerUserId, descriptor, stableIdentity, lifetimeMillis, options)
  }

  favoriteStickerMediaRef(raw: unknown, viewerUserId: number): string | undefined {
    const item = objectValue(raw)
    const remoteUrl = (stringValue(item.preview_url).trim() || stringValue(item.download_url).trim())
    if (remoteUrl === '') return undefined
    const fileAssetUid = stringValue(item.file_asset_uid).trim()
    const fileName = stringValue(item.file_name).trim() || '收藏表情'
    const mimeType = stringValue(item.mime_type).trim() || 'image/*'
    return this.refBroker.issue(viewerUserId, {
      remoteUrl,
      mimeType,
      fileName,
      size: Math.max(0, Math.trunc(numberValue(item.file_size ?? item.size))),
    }, fileAssetUid === '' ? undefined : `favorite-sticker:${fileAssetUid}`)
  }

  recordMediaUnavailable(raw: unknown, blocks: readonly ArkmeContentBlock[], requireComplete = false): boolean {
    if (!requireComplete && this.runtime.config.richMediaRenderEnabled === false) return false
    const displayed = new Set(blocks.flatMap(block => [block.fileAssetUid, block.dynamicPhoto?.motion?.fileAssetUid]))
    return this.refBroker.recordMediaRefs(raw).some(ref => !displayed.has(stringValue(ref.file_asset_uid).trim()))
  }

  recordBackgroundSoundRefs(raw: unknown): Record<string, unknown>[] {
    const payload = this.recordContentPayload(raw)
    return listValue(payload.media_refs ?? payload.mediaRefs).map(objectValue)
      .filter(ref => numberValue(ref.content_file_role) === RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND)
  }

  richContentBlocks(
    raw: unknown,
    viewerUserId: number,
    hydratedDisplayItems: unknown[] = [],
    source?: ArkmeChatMediaSource,
    refresh?: ArkmeMediaRefreshContext,
    options?: { readonly background?: boolean },
  ): ArkmeContentBlock[] {
    return this.refBroker.richContentBlocks(raw, viewerUserId, hydratedDisplayItems, source, refresh, options, this.recordIdentity)
  }
}
