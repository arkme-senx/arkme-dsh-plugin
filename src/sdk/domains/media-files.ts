import { ArkmeSdkArkoAi } from './arko-ai.js'
import { ArkmeClientError, ArkmeSdkCore, expectedUserIdHeaders, getSdkInternals } from '../core.js'
import type { ArkmeSubscribeOptions } from '../core.js'
import type { ArkmeAssetLinkResolveInput, ArkmeImagePayload, ArkmePluginResponse, ArkmeRecordSearchResult, ArkmeResolvedAssetLink, ArkmeUploadedAsset } from '../../types.js'
import type { ArkmeFilePolicy, ArkmeLocalFile, ArkmeFileSendInput, ArkmeFileSendTask, ArkmeFileReception } from '../../file-transfer-contract.js'

export class ArkmeSdkMediaFiles extends ArkmeSdkArkoAi {
  /** Read one current-user Arkme image through the authenticated Provider without exposing a signed OSS URL. */
  async readImage(imageRef: string, signal?: AbortSignal): Promise<ArkmeImagePayload> {
    if (imageRef.trim() === '') throw new TypeError('Arkme image reference must not be empty')
    return await this.call<ArkmeImagePayload>('image.read', { imageRef }, signal)
  }

  /** Probe immutable image bytes without starting an upstream request. */
  async readCachedImage(imageRef: string, signal?: AbortSignal): Promise<ArkmeImagePayload | undefined> {
    if (imageRef.trim() === '') throw new TypeError('Arkme image reference must not be empty')
    if ((await this.capabilities(signal)).features.imageCacheRead !== true) throw new Error('当前 Arkme Provider 不支持本地头像探测，请升级')
    try { return await this.call<ArkmeImagePayload>('image.read', { imageRef, cacheOnly: true }, signal) }
    catch (error) {
      if (error instanceof ArkmeClientError && error.body.code === 'image-cache-miss') return undefined
      throw error
    }
  }

  /** Batch-probe locally cached avatars without starting upstream requests. */
  async readCachedImages(
    imageRefs: readonly string[],
    options: { thumbnail?: boolean; maxBytes?: number; signal?: AbortSignal } = {},
  ): Promise<Array<ArkmeImagePayload | undefined>> {
    if (!Array.isArray(imageRefs)) throw new TypeError('Arkme image references must be an array')
    if (imageRefs.length === 0) return []
    if ((await this.capabilities(options.signal)).features.imageCacheBatch !== true) {
      throw new Error('当前 Arkme Provider 不支持批量本地头像探测，请升级')
    }
    const items = await this.call<Array<ArkmeImagePayload | null>>('image.cache.batch', {
      imageRefs: [...imageRefs],
      ...(options.thumbnail === true ? { thumbnail: true } : {}),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    }, options.signal)
    return Array.isArray(items) ? items.map(item => item ?? undefined) : imageRefs.map(() => undefined)
  }

  /** Convert a Provider image payload into a browser-renderable data URL. */
  imageDataUrl(image: ArkmeImagePayload): string {
    return `data:${image.mediaType};base64,${image.dataBase64}`
  }

  async fileCapabilities(signal?: AbortSignal): Promise<ArkmeFilePolicy> {
    const policy = await this.call<ArkmeFilePolicy>('files.capabilities', undefined, signal)
    if (policy.version !== 1) throw new Error(`Unsupported Arkme file contract version ${String(policy.version)}`)
    return policy
  }

  async searchFiles(options: { query?: string; limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeRecordSearchResult> {
    const { signal, ...params } = options
    return this.call('files.search', params, signal)
  }

  async localFiles(signal?: AbortSignal): Promise<ArkmeLocalFile[]> { return this.call('files.local.list', undefined, signal) }

  async openLocalFileFolder(fileRef: string, signal?: AbortSignal): Promise<{ folderOpened: true }> { return this.call('files.local.open-folder', { fileRef }, signal) }

  async openLocalFile(fileRef: string, signal?: AbortSignal): Promise<import('../../file-transfer-contract.js').ArkmeFileOpenResult> { return this.call('files.local.open', { fileRef }, signal) }

  async removeLocalFile(fileRef: string): Promise<void> { return this.call('files.local.remove', { fileRef }) }

  /** With textMessagesVersion=1, fileRefs may be empty for a nonempty message. The returned task is local acceptance, not a delivery receipt. */
  async sendFiles(input: ArkmeFileSendInput): Promise<ArkmeFileSendTask> { return this.call('files.send', { ...input.content, ...input }) }

  async fileSendTasks(sourceRef?: string, signal?: AbortSignal): Promise<ArkmeFileSendTask[]> { return this.call('files.send.tasks', sourceRef === undefined ? {} : { sourceRef }, signal) }

  async retryFileSend(taskRef: string): Promise<ArkmeFileSendTask> { return this.call('files.send.retry', { taskRef }) }

  async discardFileSend(taskRef: string): Promise<void> { return this.call('files.send.discard', { taskRef }) }

  async reconcileFileSend(taskRef: string): Promise<ArkmeFileSendTask> { return this.call('files.send.reconcile', { taskRef }) }

  async stageFileBytes(contentBase64: string, metadata: Pick<ArkmeLocalFile, 'fileName' | 'mimeType'>): Promise<ArkmeLocalFile> { return this.call('files.stage-bytes', { contentBase64, ...metadata }) }

  async receiveFile(mediaRef: string, start = false, signal?: AbortSignal): Promise<ArkmeFileReception> { return this.call('files.receive', { mediaRef, start }, signal) }

  /** Resolve an `#arkme_asset=<uid>` or `/asset/v1.<token>` link into opaque local media/original refs without exposing signed OSS URLs. */
  async resolveAssetLink(input: string | ArkmeAssetLinkResolveInput, signal?: AbortSignal): Promise<ArkmeResolvedAssetLink> {
    const normalized: ArkmeAssetLinkResolveInput = typeof input === 'string' ? { url: input } : input
    if (normalized === null || typeof normalized !== 'object') {
      throw new TypeError('Arkme asset link input must be a URL string or descriptor object')
    }
    if ((await this.capabilities(signal)).features.assetLinkResolve !== true) {
      throw new Error('当前 Arkme Provider 不支持文件资产链接解析，请升级')
    }
    return await this.call<ArkmeResolvedAssetLink>('files.asset.resolve', {
      ...(normalized.url === undefined ? {} : { url: normalized.url }),
      ...(normalized.fileAssetUid === undefined ? {} : { fileAssetUid: normalized.fileAssetUid }),
      ...(normalized.grantToken === undefined ? {} : { grantToken: normalized.grantToken }),
      ...(normalized.forwardContextRef === undefined ? {} : { forwardContextRef: normalized.forwardContextRef }),
      ...(normalized.fileNameHint === undefined ? {} : { fileNameHint: normalized.fileNameHint }),
      ...(normalized.mimeHint === undefined ? {} : { mimeHint: normalized.mimeHint }),
    }, signal)
  }

  subscribeFileSends(sourceRef: string, listener: (tasks: ArkmeFileSendTask[]) => void, options: ArkmeSubscribeOptions = {}): () => void {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try { const tasks = await this.fileSendTasks(sourceRef, controller.signal); if (!controller.signal.aborted) listener(tasks) }
      catch (error) { if (!controller.signal.aborted) options.onError?.(error) }
      finally { if (!controller.signal.aborted) { timer = setTimeout(() => { void poll() }, Math.max(250, options.intervalMs ?? 750)); (timer as { unref?: () => void }).unref?.() } }
    }
    if (options.immediate !== false) void poll()
    else { timer = setTimeout(() => { void poll() }, Math.max(250, options.intervalMs ?? 750)); (timer as { unref?: () => void }).unref?.() }
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }

  localFileUrl(fileRef: string, download = false): string {
    if (!/^arkme-file-v1\.[0-9a-f-]{36}$/.test(fileRef) && !/^arkme-(?:generated|record-export)-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(fileRef)) throw new TypeError('Invalid local file reference')
    return `${getSdkInternals(this).route}/files/local?ref=${encodeURIComponent(fileRef)}${download ? '&download=1' : ''}`
  }

  /** Stage locally. Reference-managed files require a Host-persisted draft or task to retain them beyond seven days. */
  async stageLongArticleImage(file: Blob & { name?: string }, options: { fileName?: string; expectedUserId?: number; signal?: AbortSignal; retention?: 'references' } = {}): Promise<ArkmeLocalFile> {
    const response = await getSdkInternals(this).fetchImpl(`${getSdkInternals(this).route}/files/long-article-stage`, {
      method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Arkme-File-Name': encodeURIComponent(options.fileName ?? file.name ?? 'image'), ...expectedUserIdHeaders(options.expectedUserId) },
      body: file, ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const payload = await response.json() as ArkmePluginResponse<ArkmeLocalFile>
    if (!payload.ok) throw new ArkmeClientError(payload.error)
    return payload.value
  }

  async stageFile(file: Blob & { name?: string }, options: { fileName?: string; expectedUserId?: number; signal?: AbortSignal; retention?: 'references' } = {}): Promise<ArkmeLocalFile> {
    const response = await getSdkInternals(this).fetchImpl(`${getSdkInternals(this).route}/files/stage`, {
      method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Arkme-File-Name': encodeURIComponent(options.fileName ?? file.name ?? 'attachment'), ...expectedUserIdHeaders(options.expectedUserId), ...(options.retention ? { 'X-Arkme-File-Retention': options.retention } : {}) },
      body: file, ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const payload = await response.json() as ArkmePluginResponse<ArkmeLocalFile>
    if (!payload.ok) throw new ArkmeClientError(payload.error)
    return payload.value
  }

  async upload(
    file: Blob & { name?: string },
    options: { fileName?: string; expectedUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeUploadedAsset> {
    const fileName = (options.fileName ?? file.name ?? 'attachment').trim()
    const response = await getSdkInternals(this).fetchImpl(`${getSdkInternals(this).route}/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Arkme-File-Name': encodeURIComponent(fileName),
        ...expectedUserIdHeaders(options.expectedUserId),
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const payload = await response.json() as ArkmePluginResponse<ArkmeUploadedAsset>
    if (!payload.ok) throw new ArkmeClientError(payload.error)
    return payload.value
  }

  mediaUrl(mediaRef: string): string {
    if (mediaRef.trim() === '') throw new TypeError('Arkme media reference must not be empty')
    return `${getSdkInternals(this).route}/media?ref=${encodeURIComponent(mediaRef)}`
  }
}
