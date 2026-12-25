import { createHash } from 'node:crypto'
import type OssDefault from 'ali-oss'
import { loadOptionalSharp, requestDesktopImageBridge } from '../sharp-loader.js'
import type { RecordingPlaybackRef } from '../../recording-playback-ref.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeImageBytes, ArkmeImageMediaType } from '../../types.js'
import { trustedAvatarImageUrl } from '../avatar-url-policy.js'
import { ArkmePluginError, objectValue, stringValue, waitForSharedRequest, type ServiceRuntime } from '../service.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'

export type OssConstructor = typeof OssDefault
let ossConstructorPromise: Promise<OssConstructor> | undefined
export async function loadOssConstructor(): Promise<OssConstructor> {
  if (ossConstructorPromise === undefined) {
    ossConstructorPromise = import('ali-oss')
      .then(mod => (mod.default ?? mod) as OssConstructor)
      .catch(error => {
        ossConstructorPromise = undefined
        throw error
      })
  }
  return await ossConstructorPromise
}

export interface ArkmeWorldImageEntry {
  viewerUserId: number
  sourceUrl: string
  expiresAtMillis: number
}

export interface ArkmeWorldImageReader {
  openWorldImageRef(imageRef: string, viewerUserId: number): Promise<ArkmeWorldImageEntry>
}

export interface ArkmeBotImageReader {
  openBotImageRef(imageRef: string, viewerUserId: number): Promise<ArkmeWorldImageEntry>
}

export interface ArkmeRecordIdentity {
  recordUid(raw: unknown): string
}

export interface ArkmeUnmarkedSpeakerMediaTuple {
  viewerUserId: number
  candidateId: string
  segmentId: string
  sessionId: string
  childId: string
  audioFileName: string
  playbackRef?: RecordingPlaybackRef
}

export interface ArkmeUnmarkedSpeakerSegmentResolver {
  resolveSegmentForMedia(segmentRef: string, candidateRef: string): Promise<ArkmeUnmarkedSpeakerMediaTuple>
}

export interface ArkmeMediaDescriptor {
  sourceBound?: boolean
  purpose?: 'original' | 'thumbnail'
  viewerUserId: number
  mimeType: string
  fileName: string
  size: number
  expiresAtMillis: number
  stableKey?: string
}

export interface ArkmeChatMediaSource {
  accessRef: string
  chatSessionUid: string
  relationUid: string
  recordOwnerUserId: RecordOwnerId
  recordUid: string
  version: number
  audienceKey: string
}

export type ArkmeMediaRefreshContext =
  | {
      kind: 'chat'
      chatSessionUid: string
      recordUid: string
      recordOwnerUserId: RecordOwnerId
      relationUid: string
    }
  | {
      kind: 'record'
      recordUid: string
    }

export type VideoVariantTag = 'h264' | 'hevc' | 'poster'
export type MediaRefreshTarget = ArkmeMediaRefreshContext & { fileAssetUid: string; preferPreview: boolean; videoVariant?: VideoVariantTag }
export type WechatImportMediaSource = { kind: 'oss'; ossKey: string } | { kind: 'avatar_url'; url: string }
export type DingTalkArchiveMediaSource = { sha256: string; size: number }

export interface ArkmeDingTalkArchiveChunkReader {
  downloadChunk(sha256: string, offset: number, signal?: AbortSignal): Promise<{ offset: number; data: string }>
}

export type MediaSource =
  | { chatRecordingPath: string; remoteUrl?: never; worldSound?: never; recordingClip?: never; chatSource?: never; wechatImport?: never; dingtalkArchive?: never }
  | { remoteUrl: string; worldSound?: true; recordingClip?: never; chatSource?: never; wechatImport?: never; dingtalkArchive?: never }
  | { recordingClip: RecordingPlaybackRef; remoteUrl?: never; worldSound?: never; chatSource?: never; wechatImport?: never; dingtalkArchive?: never }
  | { chatSource: Record<string, unknown>; remoteUrl?: never; worldSound?: never; recordingClip?: never; wechatImport?: never; dingtalkArchive?: never }
  | { wechatImport: WechatImportMediaSource; remoteUrl?: never; worldSound?: never; recordingClip?: never; chatSource?: never; chatRecordingPath?: never; dingtalkArchive?: never }
  | { dingtalkArchive: DingTalkArchiveMediaSource; remoteUrl?: never; worldSound?: never; recordingClip?: never; chatSource?: never; chatRecordingPath?: never; wechatImport?: never }

export type StoredMediaDescriptor = ArkmeMediaDescriptor & MediaSource & { chatRecordingPath?: string; refreshTarget?: MediaRefreshTarget }
export type IssuableMediaDescriptor = Omit<ArkmeMediaDescriptor, 'viewerUserId' | 'expiresAtMillis' | 'stableKey'> & MediaSource & { refreshTarget?: MediaRefreshTarget }

/** Safe browser playback data issued from one verified record audio asset. */
export interface ArkmeIssuedAudioMedia {
  mediaRef: string
  durationSeconds?: number
}

/** Persist only the confirmation payload, never signed storage URLs. */
export interface ArkmeUploadCompletion {
  upload_session_uid: string
  uploaded_size: number
  storage_etag: string
  multipart_parts: Array<{ part_number: number; etag: string }>
}

export interface ArkmeUploadCompletionRecovery {
  read(): ArkmeUploadCompletion | undefined
  save(completion: ArkmeUploadCompletion): void | Promise<void>
}

export interface ArkmePreparedUpload {
  upload_session_uid?: unknown
  upload_url?: unknown
  upload_headers?: unknown
  upload_mode?: unknown
  allow_until?: unknown
  multipart_part_size?: unknown
  multipart_part_count?: unknown
  multipart_parts?: unknown
}

export interface ArkmeOssCredentials {
  accessKeyId: string
  accessKeySecret: string
  stsToken: string
  expiration: string
}

export interface OssClientCacheEntry {
  credentials: ArkmeOssCredentials
  expiresAtMillis: number
  client?: OssDefault
  wechatImportClient?: OssDefault
}

export interface CacheEntry<T> { value: T; expiresAtMillis: number }

export const MAX_ARKME_IMAGE_BYTES = 2 * 1024 * 1024
export const AVATAR_CACHE_BATCH_MAX_REFS = 64
export const AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES = 2 * 1024 * 1024
export const MAX_ARKME_PROFILE_IMAGE_BYTES = 8 * 1024 * 1024
export const AVATAR_THUMBNAIL_PREFIX = 'thumb128:'
export const AVATAR_THUMBNAIL_MAX_SIDE = 128
export const AVATAR_THUMBNAIL_QUALITY = 80
export const AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES = 24 * 1024
export const AVATAR_THUMBNAIL_MAX_BYTES = 48 * 1024
export const IMAGE_CACHE_TTL_MS = 5 * 60_000
export const IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024
export const IMAGE_CACHE_MAX_ENTRIES = 64
export const IMAGE_DOWNLOAD_CONCURRENCY = 4
export const DINGTALK_IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024
export const DINGTALK_IMAGE_CACHE_MAX_ENTRIES = 48
export const DINGTALK_IMAGE_DOWNLOAD_CONCURRENCY = 2
export const DINGTALK_BUSY_RETRY_DELAYS_MS = [400, 900, 1800] as const
export const HEX_SHA256_RE = /^[0-9a-f]{64}$/
export const RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND = 4
export const MAX_MEDIA_REFS = 4_000
export const MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD = 500
export const MEDIA_REF_RECOVERY_FLUSH_DELAY_MS = 25
export const MEDIA_REF_RECOVERY_RETRY_BASE_MS = 500
export const MEDIA_REF_RECOVERY_RETRY_MAX_MS = 30_000
export const MAX_PENDING_MEDIA_REF_RECOVERY = 16_000
export const OSS_CREDENTIAL_CACHE_MAX_ENTRIES = 16

export function avatarThumbnailStorageKey(imageRef: string): string {
  return `${AVATAR_THUMBNAIL_PREFIX}${imageRef}`
}

export async function createAvatarThumbnail(image: ArkmeImageBytes): Promise<ArkmeImageBytes | undefined> {
  if (image.bytes <= AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES || image.mediaType === 'image/gif') return undefined
  try {
    const sharp = await loadOptionalSharp()
    if (sharp !== undefined) {
      const output = await sharp(image.data, { limitInputPixels: 40_000_000, animated: false, failOn: 'none' })
        .rotate()
        .resize(AVATAR_THUMBNAIL_MAX_SIDE, AVATAR_THUMBNAIL_MAX_SIDE, { fit: 'cover', withoutEnlargement: true })
        .webp({ quality: AVATAR_THUMBNAIL_QUALITY })
        .toBuffer()
      if (output.byteLength > 0 && output.byteLength < image.bytes && output.byteLength <= AVATAR_THUMBNAIL_MAX_BYTES) {
        return { mediaType: 'image/webp', bytes: output.byteLength, data: Uint8Array.from(output) }
      }
      return undefined
    }
    if (image.mediaType === 'image/png' || image.mediaType === 'image/jpeg') {
      const raw = Buffer.isBuffer(image.data)
        ? image.data
        : Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength)
      const bridged = await requestDesktopImageBridge('image.thumbnail', {
        contentBase64: raw.toString('base64'),
        maxSide: AVATAR_THUMBNAIL_MAX_SIDE,
        quality: AVATAR_THUMBNAIL_QUALITY,
        maxBytes: AVATAR_THUMBNAIL_MAX_BYTES,
      }, 5_000).catch(() => undefined)
      if (typeof bridged?.thumbnailBase64 === 'string' && bridged.thumbnailBase64 !== '') {
        const output = Buffer.from(bridged.thumbnailBase64, 'base64')
        const mediaType = imageMediaType(output) ?? 'image/jpeg'
        if (output.byteLength > 0 && output.byteLength < image.bytes && output.byteLength <= AVATAR_THUMBNAIL_MAX_BYTES) {
          return { mediaType, bytes: output.byteLength, data: Uint8Array.from(output) }
        }
      }
    }
  } catch { /* Thumbnail generation is purely a local acceleration; callers retain original bytes. */ }
  return undefined
}

export function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function jsonObjectValue(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return objectValue(value)
  try { return objectValue(JSON.parse(value)) } catch { return {} }
}

export function safeHttpsUrl(value: unknown): string | undefined {
  const raw = stringValue(value).trim()
  if (raw === '') return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

export function ossSignedUrlExpiresAtMillis(raw: string): number | undefined {
  try {
    const url = new URL(raw)
    const ossDate = url.searchParams.get('x-oss-date')?.trim() ?? ''
    const ossExpires = url.searchParams.get('x-oss-expires')?.trim() ?? ''
    if (ossDate !== '' && ossExpires !== '') {
      const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(ossDate)
      const expiresSec = Number(ossExpires)
      if (match !== null && Number.isFinite(expiresSec) && expiresSec > 0) {
        const signedAt = Date.UTC(
          Number(match[1]),
          Number(match[2]) - 1,
          Number(match[3]),
          Number(match[4]),
          Number(match[5]),
          Number(match[6]),
        )
        return signedAt + expiresSec * 1_000
      }
    }
    const legacyExpires = url.searchParams.get('Expires')?.trim() ?? ''
    if (legacyExpires !== '') {
      const expiresUnixSec = Number(legacyExpires)
      if (Number.isFinite(expiresUnixSec) && expiresUnixSec > 0) {
        return expiresUnixSec * 1_000
      }
    }
    // Alibaba CDN Type-A auth_key format: <unix_timestamp_sec>-<rand>-<uid>-<md5>
    const authKey = url.searchParams.get('auth_key')?.trim() ?? ''
    if (authKey !== '') {
      const match = /^(\d{9,13})-/.exec(authKey)
      if (match !== null) {
        const expiresUnixSec = Number(match[1])
        if (Number.isFinite(expiresUnixSec) && expiresUnixSec > 0) {
          return expiresUnixSec * 1_000
        }
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

export function stripPrivateMediaDescriptor(descriptor: StoredMediaDescriptor): ArkmeMediaDescriptor {
  const {
    refreshTarget: _refreshTarget,
    chatSource: _chatSource,
    chatRecordingPath: _chatRecordingPath,
    remoteUrl: _remoteUrl,
    worldSound: _worldSound,
    recordingClip: _recordingClip,
    wechatImport: _wechatImport,
    dingtalkArchive: _dingtalkArchive,
    ...presentation
  } = descriptor
  return presentation
}

const WECHAT_AVATAR_CDN_HOSTS: ReadonlySet<string> = new Set([
  'wx.qlogo.cn',
  'thirdwx.qlogo.cn',
  'mmsns.qpic.cn',
  'mmbiz.qpic.cn',
])

export function wechatImportBucketName(environment: 'test' | 'prod'): string {
  return environment === 'prod' ? 'jotmo-import' : 'jotmo-import-test'
}

export function allowedWechatImportBucketHost(environment: 'test' | 'prod', hostname: string): boolean {
  return hostname.toLowerCase() === `${wechatImportBucketName(environment)}.oss-cn-hangzhou.aliyuncs.com`
}

function allowedWechatAvatarHost(hostname: string): boolean {
  return WECHAT_AVATAR_CDN_HOSTS.has(hostname.toLowerCase())
}

export function normalizeWechatAvatarUrl(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  let parsed: URL
  try { parsed = new URL(candidate) } catch { return undefined }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.username !== '' || parsed.password !== '' || parsed.port !== '' || parsed.hash !== ''
    || !allowedWechatAvatarHost(parsed.hostname) || parsed.pathname.replace(/^\/+/, '') === '') {
    return undefined
  }
  parsed.protocol = 'https:'
  return parsed.toString()
}

export function normalizeWechatImportOssKey(
  viewerUserId: number,
  raw: string,
  environment: 'test' | 'prod',
): string | undefined {
  if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0) return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 1024 || /[\u0000-\u001f\u007f\\]/.test(trimmed)) return undefined
  if (/%(?:2e|2f|5c|00)/i.test(trimmed)) return undefined
  let objectKey = trimmed
  if (objectKey.startsWith('//')) objectKey = `https:${objectKey}`
  if (/^https?:\/\//i.test(objectKey)) {
    let parsed: URL
    try { parsed = new URL(objectKey) } catch { return undefined }
    if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '' || parsed.hash !== ''
      || !allowedWechatImportBucketHost(environment, parsed.hostname)) {
      return undefined
    }
    try {
      objectKey = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
    } catch {
      return undefined
    }
  } else {
    if (objectKey.includes('://')) return undefined
    objectKey = objectKey.replace(/^\/+/, '')
  }
  const userPrefix = `${String(viewerUserId)}/`
  if (!objectKey.startsWith(userPrefix) || objectKey.length <= userPrefix.length) return undefined
  if (/[\u0000-\u001f\u007f\\]/.test(objectKey)) return undefined
  const segments = objectKey.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  return objectKey
}

export function md5Text(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

export function allowedCdnMediaHost(environment: 'test' | 'prod', hostname: string): boolean {
  const allowed = environment === 'prod' ? ['media.jotmo.cc'] : ['jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

export function allowedSignedImageHost(environment: 'test' | 'prod', hostname: string): boolean {
  const allowed = environment === 'prod'
    ? ['jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com', 'userfiles.jotmo.cc', 'media.jotmo.cc']
    : ['jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-userfiles.senguo.me', 'jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

export function allowedSignedAudioHost(environment: 'test' | 'prod', hostname: string): boolean {
  const allowed = environment === 'prod'
    ? ['jotmo-useraudio.oss-cn-hangzhou.aliyuncs.com', 'media.jotmo.cc']
    : ['jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

/** Call transcript clips use a separate COS bucket, not the user-audio OSS bucket. */
export function allowedSignedCallAudioHost(environment: 'test' | 'prod', hostname: string): boolean {
  return environment === 'prod'
    && hostname.toLowerCase() === 'webrtc-record-prod-1403070603.cos.ap-shanghai.myqcloud.com'
}

/** Record audio can originate from the dedicated audio or generic file bucket. */
export function allowedSignedRecordAudioHost(environment: 'test' | 'prod', hostname: string): boolean {
  return allowedSignedAudioHost(environment, hostname) || allowedSignedImageHost(environment, hostname)
}

export function trustedWorldVoiceprintAudioUrl(environment: 'test' | 'prod', raw: string): URL {
  let parsed: URL
  try { parsed = new URL(raw.trim()) }
  catch (error) {
    throw new ArkmePluginError('world-voiceprint-audio-invalid', '世界声纹音频地址无效', true, 502, { cause: error })
  }
  const signature = parsed.searchParams.get('x-oss-signature')?.trim() ?? ''
  const cdnAuthKey = allowedCdnMediaHost(environment, parsed.hostname) ? (parsed.searchParams.get('auth_key')?.trim() ?? '') : ''
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.hash !== ''
    || !allowedSignedAudioHost(environment, parsed.hostname) || parsed.pathname.replace(/^\/+/, '') === ''
    || (signature === '' && cdnAuthKey === '')) {
    throw new ArkmePluginError('world-voiceprint-audio-rejected', '世界声纹音频来源不受信任', false, 502)
  }
  return parsed
}

export function worldVoiceprintFileName(mimeType: string): string {
  const subtype = mimeType.split(';', 1)[0]!.trim().toLowerCase().replace(/^audio\//, '')
  const extension = ({
    wav: 'wav',
    'x-wav': 'wav',
    mpeg: 'mp3',
    mp4: 'm4a',
    aac: 'aac',
    ogg: 'ogg',
    webm: 'webm',
    flac: 'flac',
  } as Record<string, string>)[subtype]
  return extension === undefined ? '世界声纹' : `世界声纹.${extension}`
}

export function unmarkedSpeakerAudioType(audioFileName: string): { mimeType: string; fileName: string } {
  const extension = /\.([A-Za-z0-9]{1,10})$/.exec(audioFileName)?.[1]?.toLowerCase() ?? ''
  const mimeType = ({
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    webm: 'audio/webm',
    flac: 'audio/flac',
    pcm: 'audio/L16',
  } as Record<string, string>)[extension] ?? 'audio/wav'
  return { mimeType, fileName: extension === '' ? '说话片段' : `说话片段.${extension}` }
}

export function audioObjectPathPart(value: string): string | undefined {
  const normalized = value.trim()
  return normalized !== '' && normalized.length <= 512 && normalized !== '.' && normalized !== '..'
    && !/[\\/\u0000-\u001f\u007f]/.test(normalized)
    ? normalized
    : undefined
}

export function trustedSignedImageUrl(environment: 'test' | 'prod', raw: string): URL {
  return trustedAvatarImageUrl(environment, raw, { requireStorageSignature: true })
}

export function trustedCdnRedirectTarget(environment: 'test' | 'prod', rawLocation: string, baseUrl: URL): URL {
  let target: URL
  try { target = new URL(rawLocation.trim(), baseUrl) }
  catch (error) {
    throw new ArkmePluginError('media-redirect-rejected', '媒体重定向目标无效', false, 502, { cause: error })
  }
  if (target.protocol !== 'https:' || target.username !== '' || target.password !== ''
    || target.port !== '' || target.hash !== '' || target.pathname.replace(/^\/+/, '') === ''
    || !allowedCdnMediaHost(environment, target.hostname)) {
    throw new ArkmePluginError('media-redirect-rejected', '媒体重定向目标不受信任', false, 502)
  }
  return target
}

export function isContentBlobDisabledError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const text = [
    error instanceof ArkmePluginError ? error.code : '',
    error.message,
  ].join(' ').toLowerCase()
  return text.includes('errcontentblobdisabled')
    || text.includes('content_blob_disabled')
    || text.includes('content blob disabled')
    || text.includes('content blob uploads are not enabled')
    || (text.includes('content blob') && text.includes('not enabled'))
    || text.includes('content-blob')
    || text.includes('c_blob_v1')
    || text.includes('storage_scheme')
}

export function isUnknownAllowProcessingError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const text = [
    error instanceof ArkmePluginError ? error.code : '',
    error.message,
  ].join(' ').toLowerCase()
  return text.includes('allow_processing')
    && (text.includes('unknown field')
      || text.includes('not allowed')
      || text.includes('unexpected')
      || text.includes('invalid'))
}

export function isTransientPollError(error: unknown): boolean {
  if (error instanceof ArkmePluginError) {
    const status = error.upstreamStatus ?? error.httpStatus
    return error.retryable || status >= 500 || status === 429 || status === 408
  }
  return error instanceof Error
}

export async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function stripSensitiveRedirectHeaders(headers?: Record<string, string>): Record<string, string> {
  if (headers === undefined) return {}
  const cleaned: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (lower === 'authorization' || lower === 'cookie') continue
    cleaned[key] = value
  }
  return cleaned
}

export function trustedWorldImageUrl(environment: 'test' | 'prod', raw: string): URL {
  let parsed: URL
  try { parsed = new URL(raw.trim()) }
  catch (error) {
    throw new ArkmePluginError('world-image-ref-invalid', '世界图片地址无效', false, 400, { cause: error })
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.hash !== ''
    || !allowedSignedImageHost(environment, parsed.hostname) || parsed.pathname.replace(/^\/+/, '') === '') {
    throw new ArkmePluginError('world-image-target-rejected', '世界图片目标不受信任', false, 502)
  }
  return parsed
}

export function imageFileIdFromRef(imageRef: string, userId: number): string {
  const normalized = imageRef.trim()
  if (normalized === '' || normalized.startsWith('phone_avatar://')) {
    throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false)
  }
  let candidate = normalized
  if (/^https?:\/\//i.test(candidate)) {
    let parsed: URL
    try { parsed = new URL(candidate) }
    catch (error) { throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false, 400, { cause: error }) }
    if (parsed.protocol !== 'https:') throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用必须使用安全连接', false)
    candidate = parsed.pathname
  }
  let decoded: string
  try { decoded = decodeURIComponent(candidate) }
  catch (error) { throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false, 400, { cause: error }) }
  const pathMatch = decoded.match(/(?:^|\/)([a-f0-9]{32})\/(\d+)\/([^/]+)$/i)
  const fileId = (pathMatch?.[3] ?? decoded).trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(fileId) || fileId.includes('..')) {
    throw new ArkmePluginError('image-ref-invalid', 'Arkme头像引用无效', false)
  }
  const ownerMatch = /^(\d+)(?:_|$)/.exec(fileId)
  const ownerId = ownerMatch === null ? 0 : Number(ownerMatch[1])
  if (!Number.isSafeInteger(ownerId) || ownerId !== userId) {
    throw new ArkmePluginError('image-owner-mismatch', '头像不属于当前登录的Arkme 账号', false, 403)
  }
  if (pathMatch !== null && (Number(pathMatch[2]) !== userId || pathMatch[1]?.toLowerCase() !== md5Text(String(userId)))) {
    throw new ArkmePluginError('image-owner-mismatch', '头像路径与当前Arkme 账号不匹配', false, 403)
  }
  return fileId
}

export function imageMediaType(data: Uint8Array): ArkmeImageMediaType | undefined {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  const prefix = Buffer.from(data.subarray(0, 6)).toString('ascii')
  if (prefix === 'GIF87a' || prefix === 'GIF89a') return 'image/gif'
  if (data.length >= 12 && Buffer.from(data.subarray(0, 4)).toString('ascii') === 'RIFF'
    && Buffer.from(data.subarray(8, 12)).toString('ascii') === 'WEBP') return 'image/webp'
  return undefined
}

export function cloneImageBytes(value: ArkmeImageBytes): ArkmeImageBytes {
  return { ...value, data: value.data.slice() }
}

export function extractArkmeMediaRefFromRouteUrl(rawUrl: string | undefined): string | undefined {
  if (typeof rawUrl !== 'string') return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed.startsWith('/arkme-self/api/media?')) return undefined
  try {
    const ref = new URL(trimmed, 'http://127.0.0.1').searchParams.get('ref')?.trim() ?? ''
    return ref.startsWith('arkme-media-v1.') && ref.length <= 100 ? ref : undefined
  } catch {
    return undefined
  }
}

export function isRetryableMediaRefreshError(error: unknown): boolean {
  if (error instanceof ArkmePluginError) {
    if (error.retryable) return true
    return error.upstreamStatus !== undefined && [408, 429, 500, 502, 503, 504].includes(error.upstreamStatus)
  }
  return error instanceof Error
}

export function isPositiveOwnerId(value: unknown): value is RecordOwnerId {
  return recordOwnerId(value) !== 0
}

interface DestroyableAgent {
  destroy?: () => void
}

interface OssClientWithAgents {
  agent?: DestroyableAgent
  httpsAgent?: DestroyableAgent
}

function collectClientAgents(client: OssDefault | undefined, target: Set<DestroyableAgent>): void {
  if (client === undefined) return
  const candidate = client as unknown as OssClientWithAgents
  if (candidate.agent !== undefined && typeof candidate.agent.destroy === 'function') {
    target.add(candidate.agent)
  }
  if (candidate.httpsAgent !== undefined && typeof candidate.httpsAgent.destroy === 'function') {
    target.add(candidate.httpsAgent)
  }
}

/** Destroy unique HTTP/HTTPS agents owned by one or more OSS clients without throwing. */
export function destroyOssAgents(agents: Iterable<DestroyableAgent>): void {
  for (const agent of agents) {
    try { agent.destroy?.() } catch { /* Best-effort socket pool teardown. */ }
  }
}

/**
 * Single owner for STS credential caching and ali-oss client/agent lifecycle.
 * Ensures every cached, replaced, evicted, or ephemeral OSS client releases its agents cleanly.
 */
export class OssClientManager {
  readonly credentialCache = new Map<string, OssClientCacheEntry>()
  private readonly credentialInFlight = new Map<string, Promise<ArkmeOssCredentials>>()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly getGeneration: () => number,
  ) {}

  dispose(): void {
    const agentsToDestroy = new Set<DestroyableAgent>()
    for (const entry of this.credentialCache.values()) {
      collectClientAgents(entry.client, agentsToDestroy)
      collectClientAgents(entry.wechatImportClient, agentsToDestroy)
    }
    this.credentialCache.clear()
    this.credentialInFlight.clear()
    destroyOssAgents(agentsToDestroy)
  }

  private destroyClientsIfUnreferenced(clients: ReadonlyArray<OssDefault | undefined>): void {
    const candidateAgents = new Set<DestroyableAgent>()
    for (const client of clients) collectClientAgents(client, candidateAgents)
    if (candidateAgents.size === 0) return
    const liveAgents = new Set<DestroyableAgent>()
    for (const entry of this.credentialCache.values()) {
      collectClientAgents(entry.client, liveAgents)
      collectClientAgents(entry.wechatImportClient, liveAgents)
    }
    const unreferenced: DestroyableAgent[] = []
    for (const agent of candidateAgents) {
      if (!liveAgents.has(agent)) unreferenced.push(agent)
    }
    destroyOssAgents(unreferenced)
  }

  async getCredentials(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeOssCredentials> {
    const cacheKey = `${String(session.userId)}:${session.refreshToken}`
    const now = Date.now()
    const cached = this.credentialCache.get(cacheKey)
    if (cached !== undefined && cached.expiresAtMillis > now) return cached.credentials
    let pending = this.credentialInFlight.get(cacheKey)
    if (pending === undefined) {
      const generation = this.getGeneration()
      pending = (async () => {
        const credentials = await this.runtime.authenticatedAuthGet<Record<string, unknown>>(
          `/api/v1/synch/get/sts-credentials?md_5_user_id=${encodeURIComponent(md5Text(String(session.userId)))}`,
          session,
          undefined,
        )
        const normalized: ArkmeOssCredentials = {
          accessKeyId: stringValue(credentials.access_key_id).trim(),
          accessKeySecret: stringValue(credentials.access_key_secret).trim(),
          stsToken: stringValue(credentials.security_token).trim(),
          expiration: stringValue(credentials.expiration).trim(),
        }
        const parsedExpiry = Date.parse(normalized.expiration)
        const fetchedAt = Date.now()
        if (normalized.accessKeyId === '' || normalized.accessKeySecret === '' || normalized.stsToken === ''
          || normalized.expiration === '' || !Number.isFinite(parsedExpiry)
          || parsedExpiry <= fetchedAt) {
          throw new ArkmePluginError('image-sts-contract-invalid', 'Arkme 图片授权凭据无效或已过期', true, 502)
        }
        const remaining = parsedExpiry - fetchedAt
        const safetyMargin = Math.min(60_000, Math.max(1_000, Math.floor(remaining / 4)))
        if (generation === this.getGeneration() && remaining > safetyMargin) {
          const evictedClients: Array<OssDefault | undefined> = []
          const replaced = this.credentialCache.get(cacheKey)
          if (replaced !== undefined) {
            evictedClients.push(replaced.client, replaced.wechatImportClient)
            this.credentialCache.delete(cacheKey)
          }
          this.credentialCache.set(cacheKey, {
            credentials: normalized,
            expiresAtMillis: parsedExpiry - safetyMargin,
          })
          while (this.credentialCache.size > OSS_CREDENTIAL_CACHE_MAX_ENTRIES) {
            const oldestKey = this.credentialCache.keys().next().value as string | undefined
            if (oldestKey === undefined) break
            const oldest = this.credentialCache.get(oldestKey)
            this.credentialCache.delete(oldestKey)
            if (oldest !== undefined) {
              evictedClients.push(oldest.client, oldest.wechatImportClient)
            }
          }
          this.destroyClientsIfUnreferenced(evictedClients)
        }
        return normalized
      })().finally(() => {
        if (this.credentialInFlight.get(cacheKey) === pending) {
          this.credentialInFlight.delete(cacheKey)
        }
      })
      this.credentialInFlight.set(cacheKey, pending)
    }
    return await waitForSharedRequest(pending, signal)
  }

  async getUserFilesClient(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<OssDefault> {
    const cacheKey = `${String(session.userId)}:${session.refreshToken}`
    const now = Date.now()
    const cached = this.credentialCache.get(cacheKey)
    if (cached !== undefined && cached.expiresAtMillis > now && cached.client !== undefined) {
      return cached.client
    }
    const generation = this.getGeneration()
    const [credentials, OSS] = await Promise.all([
      this.getCredentials(session, signal),
      loadOssConstructor(),
    ])
    signal?.throwIfAborted()
    const refreshedEntry = this.credentialCache.get(cacheKey)
    if (refreshedEntry !== undefined && refreshedEntry.credentials === credentials && refreshedEntry.client !== undefined) {
      return refreshedEntry.client
    }
    const bucket = this.runtime.config.environment === 'prod' ? 'jotmo-userfiles' : 'jotmo-userfiles-test'
    const client = new OSS({
      region: 'oss-cn-hangzhou',
      bucket,
      secure: true,
      accessKeyId: credentials.accessKeyId,
      accessKeySecret: credentials.accessKeySecret,
      stsToken: credentials.stsToken,
      refreshSTSTokenInterval: 10 * 60 * 1000,
    })
    if (generation === this.getGeneration() && refreshedEntry !== undefined && refreshedEntry.credentials === credentials) {
      refreshedEntry.client = client
    } else {
      this.destroyClientsIfUnreferenced([client])
    }
    return client
  }

  async withWechatImportClient<T>(
    session: ArkmeSessionCredentials,
    credentials: ArkmeOssCredentials,
    bucket: string,
    use: (client: OssDefault) => T,
  ): Promise<T> {
    const credCacheKey = `${String(session.userId)}:${session.refreshToken}`
    const cachedEntry = this.credentialCache.get(credCacheKey)
    let client = cachedEntry?.wechatImportClient
    let ephemeralClient = false
    if (client === undefined) {
      const OSS = await loadOssConstructor()
      const latestEntry = this.credentialCache.get(credCacheKey)
      if (latestEntry?.wechatImportClient !== undefined) {
        client = latestEntry.wechatImportClient
      } else {
        client = new OSS({
          region: 'oss-cn-hangzhou',
          bucket,
          secure: true,
          accessKeyId: credentials.accessKeyId,
          accessKeySecret: credentials.accessKeySecret,
          stsToken: credentials.stsToken,
        })
        if (latestEntry !== undefined && latestEntry.wechatImportClient === undefined) {
          latestEntry.wechatImportClient = client
        } else {
          ephemeralClient = true
        }
      }
    }
    try {
      return use(client)
    } finally {
      if (ephemeralClient) {
        this.destroyClientsIfUnreferenced([client])
      }
    }
  }

  /** Run a synchronous signing operation with a short-lived client and release any client-owned agent immediately. */
  async withEphemeralClient<T>(
    config: {
      bucket: string
      credentials: ArkmeOssCredentials
    },
    use: (client: OssDefault) => T,
  ): Promise<T> {
    const OSS = await loadOssConstructor()
    const client = new OSS({
      region: 'oss-cn-hangzhou',
      bucket: config.bucket,
      secure: true,
      accessKeyId: config.credentials.accessKeyId,
      accessKeySecret: config.credentials.accessKeySecret,
      stsToken: config.credentials.stsToken,
    })
    try {
      return use(client)
    } finally {
      this.destroyClientsIfUnreferenced([client])
    }
  }

  async getAudioOssCredentials(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeOssCredentials> {
    const credentials = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-sts-token', {}, session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    const normalized: ArkmeOssCredentials = {
      accessKeyId: stringValue(credentials.access_key_id).trim(),
      accessKeySecret: stringValue(credentials.access_key_secret).trim(),
      stsToken: stringValue(credentials.security_token).trim(),
      expiration: stringValue(credentials.expiration).trim(),
    }
    if (normalized.accessKeyId === '' || normalized.accessKeySecret === '' || normalized.stsToken === ''
      || normalized.expiration === '' || !Number.isFinite(Date.parse(normalized.expiration))
      || Date.parse(normalized.expiration) <= Date.now()) {
      throw new ArkmePluginError('unmarked-audio-sts-contract-invalid', '说话片段音频授权凭据无效或已过期', true, 502)
    }
    return normalized
  }
}
