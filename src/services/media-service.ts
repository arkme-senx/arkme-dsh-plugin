// PARITY_SPEC: docs/feature-parity/desktop-restart-instant-restore.md | docs/feature-parity/historical-sender-avatar.md | docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { OriginalFileStore, originalFileKey } from './original-file-store.js'
import { inspectImageBytes, loadOptionalSharp, requestDesktopImageBridge } from './sharp-loader.js'
import { recordingPlaybackPath, recordingPlaybackRef, recordingPlaybackLocator, sameRecordingPlaybackLocation, type RecordingPlaybackLocator, type RecordingPlaybackRef } from '../recording-playback-ref.js'
import { parseOptionalRecordingOriginKind, type ArkmeRecordingOriginKind } from '../recording-origin-shared.js'
import { createHash, randomUUID } from 'node:crypto'
import { avatarReferenceDiagnostic, logArkmeAvatarDiagnostic } from '../avatar-diagnostics.js'
import { createReadStream } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import type OssDefault from 'ali-oss'
import { Readable } from 'node:stream'

type OssConstructor = typeof OssDefault
let ossConstructorPromise: Promise<OssConstructor> | undefined
async function loadOssConstructor(): Promise<OssConstructor> {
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
import { arkmeMediaKind, arkmeNormalizedFileMimeType, type ArkmeFileProgress } from '../file-transfer-contract.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeContentBlock,
  ArkmeFileAssetDisplayItem,
  ArkmeImageBytes,
  ArkmeImageMediaType,
  ArkmeTimelineItem,
  ArkmeTimelinePage,
  ArkmeUploadedAsset,
} from '../types.js'
import { ProfileService } from './profile-service.js'
import { trustedAvatarImageUrl } from './avatar-url-policy.js'
import { SelfRoleAvatarStore, MAX_SELF_ROLE_AVATAR_BYTES } from '../self-role-avatar-store.js'
import { isRecordDynamicPhotoMotion, recordDynamicPhotoGroups } from './dynamic-photo.js'
import { normalizeStickerMeta } from '../sticker-pack-contract.js'
import { ArkmePluginError, ServiceRuntime, fetchWithRuntimePool, objectValue, stringValue, waitForSharedRequest, type PersistedMediaRefRecovery } from './service.js'
import { DINGTALK_ARCHIVE_CHUNK_BYTES, DINGTALK_IMAGE_PREVIEW_MAX_BYTES, sniffDingTalkImageMimeType } from '../dingtalk-archive-contract.js'
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'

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
  sourceBound?:boolean
  purpose?: 'original' | 'thumbnail'
  viewerUserId: number
  mimeType: string
  fileName: string
  size: number
  expiresAtMillis: number
  stableKey?: string
}

export interface ArkmeChatMediaSource {accessRef:string;chatSessionUid:string;relationUid:string;recordOwnerUserId:RecordOwnerId;recordUid:string;version:number;audienceKey:string}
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
type VideoVariantTag = 'h264' | 'hevc' | 'poster'
type MediaRefreshTarget = ArkmeMediaRefreshContext & { fileAssetUid: string; preferPreview: boolean; videoVariant?: VideoVariantTag }
type WechatImportMediaSource = { kind: 'oss'; ossKey: string } | { kind: 'avatar_url'; url: string }
type DingTalkArchiveMediaSource = { sha256: string; size: number }
export interface ArkmeDingTalkArchiveChunkReader {
  downloadChunk(sha256: string, offset: number, signal?: AbortSignal): Promise<{ offset: number; data: string }>
}
type MediaSource =
  | { chatRecordingPath: string; remoteUrl?: never; worldSound?: never; recordingClip?: never; chatSource?: never; wechatImport?: never; dingtalkArchive?: never }
  | { remoteUrl: string; worldSound?: true; recordingClip?: never; chatSource?: never; wechatImport?: never; dingtalkArchive?: never }
  | { recordingClip: RecordingPlaybackRef; remoteUrl?: never; worldSound?: never; chatSource?: never; wechatImport?: never; dingtalkArchive?: never }
  | { chatSource: Record<string, unknown>; remoteUrl?: never; worldSound?: never; recordingClip?: never; wechatImport?: never; dingtalkArchive?: never }
  | { wechatImport: WechatImportMediaSource; remoteUrl?: never; worldSound?: never; recordingClip?: never; chatSource?: never; chatRecordingPath?: never; dingtalkArchive?: never }
  | { dingtalkArchive: DingTalkArchiveMediaSource; remoteUrl?: never; worldSound?: never; recordingClip?: never; chatSource?: never; chatRecordingPath?: never; wechatImport?: never }

type StoredMediaDescriptor = ArkmeMediaDescriptor & MediaSource & { chatRecordingPath?: string; refreshTarget?: MediaRefreshTarget }
type IssuableMediaDescriptor = Omit<ArkmeMediaDescriptor, 'viewerUserId' | 'expiresAtMillis' | 'stableKey'> & MediaSource & { refreshTarget?: MediaRefreshTarget }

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

interface ArkmePreparedUpload {
  upload_session_uid?: unknown
  upload_url?: unknown
  upload_headers?: unknown
  upload_mode?: unknown
  allow_until?: unknown
  multipart_part_size?: unknown
  multipart_part_count?: unknown
  multipart_parts?: unknown
}

interface ArkmeOssCredentials {
  accessKeyId: string
  accessKeySecret: string
  stsToken: string
  expiration: string
}

interface CacheEntry<T> { value: T; expiresAtMillis: number }

interface PendingAvatarAsset {
  generation: number
  session: ArkmeSessionCredentials
  uid: string
  started: boolean
  promise: Promise<ArkmeFileAssetDisplayItem | undefined>
  resolve: (asset: ArkmeFileAssetDisplayItem | undefined) => void
  reject: (error: unknown) => void
}

export const MAX_ARKME_IMAGE_BYTES = 2 * 1024 * 1024
export const AVATAR_CACHE_BATCH_MAX_REFS = 64
export const AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES = 2 * 1024 * 1024
const MAX_ARKME_PROFILE_IMAGE_BYTES = 8 * 1024 * 1024
const AVATAR_THUMBNAIL_PREFIX = 'thumb128:'
const AVATAR_THUMBNAIL_MAX_SIDE = 128
const AVATAR_THUMBNAIL_QUALITY = 80
const AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES = 24 * 1024
const AVATAR_THUMBNAIL_MAX_BYTES = 48 * 1024
const IMAGE_CACHE_TTL_MS = 5 * 60_000
const IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024
const IMAGE_CACHE_MAX_ENTRIES = 64
const IMAGE_DOWNLOAD_CONCURRENCY = 4
const DINGTALK_IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024
const DINGTALK_IMAGE_CACHE_MAX_ENTRIES = 48
const DINGTALK_IMAGE_DOWNLOAD_CONCURRENCY = 2
const DINGTALK_BUSY_RETRY_DELAYS_MS = [400, 900, 1800] as const
const HEX_SHA256_RE = /^[0-9a-f]{64}$/
const RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND = 4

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

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function jsonObjectValue(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return objectValue(value)
  try { return objectValue(JSON.parse(value)) } catch { return {} }
}

function safeHttpsUrl(value: unknown): string | undefined {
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

function stripPrivateMediaDescriptor(descriptor: StoredMediaDescriptor): ArkmeMediaDescriptor {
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

function wechatImportBucketName(environment: 'test' | 'prod'): string {
  return environment === 'prod' ? 'jotmo-import' : 'jotmo-import-test'
}

function allowedWechatImportBucketHost(environment: 'test' | 'prod', hostname: string): boolean {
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

function md5Text(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

function allowedCdnMediaHost(environment: 'test' | 'prod', hostname: string): boolean {
  const allowed = environment === 'prod' ? ['media.jotmo.cc'] : ['jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

function allowedSignedImageHost(environment: 'test' | 'prod', hostname: string): boolean {
  const allowed = environment === 'prod'
    ? ['jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com', 'userfiles.jotmo.cc', 'media.jotmo.cc']
    : ['jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-userfiles.senguo.me', 'jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

function allowedSignedAudioHost(environment: 'test' | 'prod', hostname: string): boolean {
  const allowed = environment === 'prod'
    ? ['jotmo-useraudio.oss-cn-hangzhou.aliyuncs.com', 'media.jotmo.cc']
    : ['jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

/** Call transcript clips use a separate COS bucket, not the user-audio OSS bucket. */
function allowedSignedCallAudioHost(environment: 'test' | 'prod', hostname: string): boolean {
  return environment === 'prod'
    && hostname.toLowerCase() === 'webrtc-record-prod-1403070603.cos.ap-shanghai.myqcloud.com'
}

/** Record audio can originate from the dedicated audio or generic file bucket. */
function allowedSignedRecordAudioHost(environment: 'test' | 'prod', hostname: string): boolean {
  return allowedSignedAudioHost(environment, hostname) || allowedSignedImageHost(environment, hostname)
}

function trustedWorldVoiceprintAudioUrl(environment: 'test' | 'prod', raw: string): URL {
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

function worldVoiceprintFileName(mimeType: string): string {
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

function unmarkedSpeakerAudioType(audioFileName: string): { mimeType: string; fileName: string } {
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

function audioObjectPathPart(value: string): string | undefined {
  const normalized = value.trim()
  return normalized !== '' && normalized.length <= 512 && normalized !== '.' && normalized !== '..'
    && !/[\\/\u0000-\u001f\u007f]/.test(normalized)
    ? normalized
    : undefined
}

function trustedSignedImageUrl(environment: 'test' | 'prod', raw: string): URL {
  return trustedAvatarImageUrl(environment, raw, { requireStorageSignature: true })
}

function trustedCdnRedirectTarget(environment: 'test' | 'prod', rawLocation: string, baseUrl: URL): URL {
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

function isContentBlobDisabledError(error: unknown): boolean {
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

function isUnknownAllowProcessingError(error: unknown): boolean {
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

function isTransientPollError(error: unknown): boolean {
  if (error instanceof ArkmePluginError) {
    const status = error.upstreamStatus ?? error.httpStatus
    return error.retryable || status >= 500 || status === 429 || status === 408
  }
  return error instanceof Error
}

async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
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

function stripSensitiveRedirectHeaders(headers?: Record<string, string>): Record<string, string> {
  if (headers === undefined) return {}
  const cleaned: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (lower === 'authorization' || lower === 'cookie') continue
    cleaned[key] = value
  }
  return cleaned
}

function trustedWorldImageUrl(environment: 'test' | 'prod', raw: string): URL {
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

function imageFileIdFromRef(imageRef: string, userId: number): string {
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

function imageMediaType(data: Uint8Array): ArkmeImageMediaType | undefined {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  const prefix = Buffer.from(data.subarray(0, 6)).toString('ascii')
  if (prefix === 'GIF87a' || prefix === 'GIF89a') return 'image/gif'
  if (data.length >= 12 && Buffer.from(data.subarray(0, 4)).toString('ascii') === 'RIFF'
    && Buffer.from(data.subarray(8, 12)).toString('ascii') === 'WEBP') return 'image/webp'
  return undefined
}

function cloneImageBytes(value: ArkmeImageBytes): ArkmeImageBytes {
  return { ...value, data: value.data.slice() }
}

const MAX_MEDIA_REFS = 4_000
const MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD = 500
const MEDIA_REF_RECOVERY_FLUSH_DELAY_MS = 25
const MAX_PENDING_MEDIA_REF_RECOVERY = 16_000

function extractArkmeMediaRefFromRouteUrl(rawUrl: string | undefined): string | undefined {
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

function isRetryableMediaRefreshError(error: unknown): boolean {
  if (error instanceof ArkmePluginError) {
    if (error.retryable) return true
    return error.upstreamStatus !== undefined && [408, 429, 500, 502, 503, 504].includes(error.upstreamStatus)
  }
  return error instanceof Error
}

function isPositiveOwnerId(value: unknown): value is RecordOwnerId {
  return recordOwnerId(value) !== 0
}

export class MediaService {
  private readonly originalFiles: OriginalFileStore
  private readonly mediaRefs = new Map<string, StoredMediaDescriptor>()
  private readonly stableMediaRefs = new Map<string, string>()
  private readonly pendingMediaRefRecovery = new Map<string, { readonly userId: number; readonly entry: PersistedMediaRefRecovery }>()
  private readonly flushingMediaRefRecovery = new Map<string, { readonly userId: number; readonly entry: PersistedMediaRefRecovery }>()
  private mediaRefRecoveryTimer: ReturnType<typeof setTimeout> | undefined
  private mediaRefRecoveryFlushing = false
  private readonly mediaRefreshInFlight = new Map<string, Promise<Map<string, Record<string, unknown>>>>()
  private readonly cdnRedirectCache = new Map<string, { target: URL; expiresAtMillis: number }>()
  private readonly ossCredentialCache = new Map<string, { credentials: ArkmeOssCredentials; expiresAtMillis: number; client?: OssDefault; wechatImportClient?: OssDefault }>()
  private readonly ossCredentialInFlight = new Map<string, Promise<ArkmeOssCredentials>>()
  private readonly imageCache = new Map<string, CacheEntry<ArkmeImageBytes>>()
  private readonly imageInFlight = new Map<string, Promise<ArkmeImageBytes>>()
  private imageCacheBytes = 0
  private activeImageDownloads = 0
  private readonly imageDownloadWaiters: Array<() => void> = []
  private readonly avatarAssets = new Map<string, PendingAvatarAsset>()
  private avatarAssetTimer: ReturnType<typeof setTimeout> | undefined
  private imageGeneration = 0
  private lastMediaRefSweepAtMillis = 0
  private readonly localAvatarReads = new Map<string, Promise<ArkmeImageBytes | undefined>>()
  private readonly fileAssetAvatarUrlHints = new Map<string, { url: string; expiresAtMillis: number }>()
  private readonly dingtalkImageCache = new Map<string, { bytes: Uint8Array; mimeType: string }>()
  private dingtalkImageCacheBytes = 0
  private readonly dingtalkImageInFlight = new Map<string, { promise: Promise<{ bytes: Uint8Array; mimeType: string }>; controller: AbortController; waiters: number }>()
  private activeDingtalkDownloads = 0
  private readonly dingtalkDownloadWaiters: Array<() => void> = []

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly profile: ProfileService,
    private readonly worldImages: ArkmeWorldImageReader,
    private readonly recordIdentity: ArkmeRecordIdentity,
    private readonly botImages?: ArkmeBotImageReader,
    private readonly selfRoleAvatars?: SelfRoleAvatarStore,
    private readonly dingtalkArchiveReader?: ArkmeDingTalkArchiveChunkReader,
  ) { this.originalFiles = new OriginalFileStore(runtime) }

  dispose(): void {
    this.imageGeneration += 1
    clearTimeout(this.avatarAssetTimer)
    this.avatarAssetTimer = undefined
    for (const pending of this.avatarAssets.values()) pending.reject(new Error('Avatar image scope changed'))
    this.avatarAssets.clear()
    this.mediaRefs.clear()
    this.stableMediaRefs.clear()
    clearTimeout(this.mediaRefRecoveryTimer)
    this.mediaRefRecoveryTimer = undefined
    this.pendingMediaRefRecovery.clear()
    this.flushingMediaRefRecovery.clear()
    this.mediaRefRecoveryFlushing = false
    this.mediaRefreshInFlight.clear()
    this.cdnRedirectCache.clear()
    for (const entry of this.ossCredentialCache.values()) {
      const agent = (entry.wechatImportClient as unknown as { agent?: { destroy?: () => void } } | undefined)?.agent
      agent?.destroy?.()
    }
    this.ossCredentialCache.clear()
    this.ossCredentialInFlight.clear()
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
    this.lastMediaRefSweepAtMillis = 0
    this.imageDownloadWaiters.splice(0).forEach(resolve => { resolve() })
  }

  async queryFileAssets(fileAssetUids: readonly string[], signal?: AbortSignal): Promise<ArkmeFileAssetDisplayItem[]> {
    return await this.queryFileAssetsForSession(await this.runtime.requireSession(), fileAssetUids, signal)
  }

  private async queryFileAssetsForSession(session: ArkmeSessionCredentials, fileAssetUids: readonly string[], signal?: AbortSignal): Promise<ArkmeFileAssetDisplayItem[]> {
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
    if (this.runtime.config.richMediaSendEnabled === false) {
      throw new ArkmePluginError('rich-content-disabled', '文件上传已被插件配置关闭', false, 403)
    }
    const maxBytes = this.runtime.config.maxUploadBytes ?? 500 * 1024 * 1024
    const isImage = metadata.fileKind === 1 || metadata.mimeType.trim().toLowerCase().startsWith('image/')
    const effectiveMaxBytes = isImage ? Math.min(maxBytes, 50 * 1024 * 1024) : maxBytes
    if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > effectiveMaxBytes
      || !/^[a-f0-9]{64}$/.test(metadata.sha256) || metadata.fileName.trim() === '') {
      throw new ArkmePluginError('upload-metadata-invalid', '文件为空、过大或元数据无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    if (options.expectedUserId !== undefined && session.userId !== options.expectedUserId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    options.signal?.throwIfAborted()
    const progress = (phase: ArkmeFileProgress['phase'], sentBytes: number) => options.onProgress?.({ phase, sentBytes, totalBytes: metadata.size })
    progress('preparing', 0)
    const uploadMode = metadata.size > 16 * 1024 * 1024 ? 2 : 1
    const pendingCompletion = options.completionRecovery?.read()
    let completionPersisted = pendingCompletion !== undefined
    const basePrepareBody = {
      ...(options.progressiveTarget === undefined ? {} : { progressive_media: options.progressiveTarget }),
      planned_size: metadata.size,
      file_hash: metadata.sha256,
      mime_type: metadata.mimeType || 'application/octet-stream',
      file_kind: metadata.fileKind,
      upload_mode: uploadMode,
      display_name: metadata.fileName,
    }
    let prepared: ArkmePreparedUpload | undefined
    let usedContentBlob = false
    if (pendingCompletion === undefined) {
      try {
        prepared = await this.runtime.authenticatedPost<ArkmePreparedUpload>(
          '/api/v1/files/prepare-upload',
          { ...basePrepareBody, storage_scheme: 'c_blob_v1' },
          session,
          options.signal,
        )
        usedContentBlob = true
      } catch (error) {
        if (!isContentBlobDisabledError(error)) throw error
        // Fallback once without storage_scheme when jotmo-files content-blob is disabled in this environment.
        usedContentBlob = false
        prepared = await this.runtime.authenticatedPost<ArkmePreparedUpload>(
          '/api/v1/files/prepare-upload',
          basePrepareBody,
          session,
          options.signal,
        )
      }
    }
    const uploadSessionUid = pendingCompletion?.upload_session_uid ?? stringValue(prepared?.upload_session_uid).trim()
    if (uploadSessionUid === '') throw new ArkmePluginError('upload-prepare-invalid', '上传准备响应无效', true, 502)
    const uploadStartedAt = Date.now()
    let uploadPhase = pendingCompletion === undefined ? 'storage' : 'completing'
    let enteredProcessing = false
    try {
      let storageETag = pendingCompletion?.storage_etag ?? ''
      const completedParts: Array<{ part_number: number; etag: string }> = pendingCompletion?.multipart_parts ?? []
      if (pendingCompletion === undefined) {
        if (uploadMode === 1) {
          const uploadUrl = stringValue(prepared!.upload_url).trim()
          if (uploadUrl === '') throw new ArkmePluginError('upload-url-missing', '对象存储上传地址缺失', true, 502)
          const signal = options.signal
          const body = options.onProgress === undefined ? createReadStream(filePath) : Readable.from((async function* () {
            let sent = 0
            for await (const chunk of createReadStream(filePath)) {
              signal?.throwIfAborted(); sent += (chunk as Buffer).length; progress('uploading', sent); yield chunk
            }
          })())
          const response = await this.runtime.fetchImpl(uploadUrl, {
            method: 'PUT',
            headers: Object.fromEntries(Object.entries(objectValue(prepared!.upload_headers)).map(([key, value]) => [key, stringValue(value)])),
            body: body as never,
            duplex: 'half',
            redirect: 'error',
            ...(signal === undefined ? {} : { signal }),
          } as RequestInit)
          await response.body?.cancel().catch(() => undefined)
          if (!response.ok) throw new ArkmePluginError('upload-storage-failed', `对象存储上传失败（${String(response.status)}）`, true, 502)
          storageETag = response.headers.get('etag') ?? ''
        } else {
          const partSize = Math.trunc(numberValue(prepared!.multipart_part_size))
          const expectedPartCount = partSize > 0 ? Math.ceil(metadata.size / partSize) : 0
          const declaredPartCount = Math.trunc(numberValue(prepared!.multipart_part_count))
          if (partSize <= 0 || partSize > 64 * 1024 * 1024 || expectedPartCount <= 0 || expectedPartCount > 10_000
            || (declaredPartCount !== 0 && declaredPartCount !== expectedPartCount)) {
            throw new ArkmePluginError('upload-parts-missing', '分片上传参数缺失', true, 502)
          }
          type SignedPart = { uploadUrl: string; headers: Record<string, string>; allowUntil: number }
          const nowFn = options.now ?? Date.now
          const sessionAllowUntil = Math.trunc(numberValue(prepared!.allow_until))
          const partIdleTimeoutMs = options.partIdleTimeoutMs ?? Math.max(this.runtime.config.requestTimeoutMs ?? 30_000, 120_000)
          const signedParts = new Map<number, SignedPart>()
          const recordSignedParts = (rawParts: unknown): Set<number> => {
            const recorded = new Set<number>()
            for (const raw of listValue(rawParts)) {
              const part = objectValue(raw)
              const partNumber = Math.trunc(numberValue(part.part_number))
              const uploadUrl = stringValue(part.upload_url).trim()
              if (partNumber <= 0 || partNumber > expectedPartCount || uploadUrl === '') {
                throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
              }
              const headers = Object.fromEntries(Object.entries(objectValue(part.upload_headers)).map(([key, value]) => [key, stringValue(value)]))
              const allowUntil = Math.trunc(numberValue(part.allow_until))
              signedParts.set(partNumber, { uploadUrl, headers, allowUntil })
              recorded.add(partNumber)
            }
            return recorded
          }
          recordSignedParts(prepared!.multipart_parts)
          const assertSessionNotExpired = () => {
            if (sessionAllowUntil > 0 && nowFn() >= sessionAllowUntil) {
              throw new ArkmePluginError('upload-session-expired', '上传会话已过期，请重试', true, 410)
            }
          }
          const signParts = async (partNumbers: number[], activeSignal?: AbortSignal): Promise<void> => {
            if (partNumbers.length === 0) return
            assertSessionNotExpired()
            const activeSession = await this.runtime.requireSession()
            if (options.expectedUserId !== undefined && activeSession.userId !== options.expectedUserId) {
              throw new ArkmePluginError('file-account-changed', '账号已切换，本次上传已取消', false, 409)
            }
            for (let index = 0; index < partNumbers.length; index += 200) {
              activeSignal?.throwIfAborted()
              assertSessionNotExpired()
              const batch = partNumbers.slice(index, index + 200)
              const signed = await this.runtime.authenticatedPost<Record<string, unknown>>(
                '/api/v1/files/multipart/parts/sign',
                { upload_session_uid: uploadSessionUid, part_numbers: batch },
                activeSession,
                activeSignal,
              )
              const refreshed = recordSignedParts(signed.parts)
              if (batch.some(partNumber => !refreshed.has(partNumber))) {
                throw new ArkmePluginError('upload-parts-missing', '分片上传签名缺失', true, 502)
              }
            }
          }
          const initialMissing: number[] = []
          for (let n = 1; n <= expectedPartCount; n++) {
            if (!signedParts.has(n)) initialMissing.push(n)
          }
          if (initialMissing.length > 0) {
            await signParts(initialMissing, options.signal)
          }
          if (signedParts.size !== expectedPartCount) {
            throw new ArkmePluginError('upload-parts-missing', '分片上传参数缺失', true, 502)
          }
          const partResults: Array<{ part_number: number; etag: string } | undefined> = new Array(expectedPartCount)
          let nextPartNumber = 1
          let uploadedBytes = 0
          const partAbort = new AbortController()
          const onOuterAbort = () => partAbort.abort(options.signal?.reason)
          if (options.signal?.aborted) partAbort.abort(options.signal.reason)
          else options.signal?.addEventListener('abort', onOuterAbort, { once: true })
          const handle = await openFile(filePath, 'r')
          try {
            const uploadOnePart = async (partNumber: number): Promise<void> => {
              const offset = (partNumber - 1) * partSize
              const length = Math.min(partSize, metadata.size - offset)
              if (length <= 0) throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
              const buffer = Buffer.allocUnsafe(length)
              let bytesReadTotal = 0
              while (bytesReadTotal < length) {
                partAbort.signal.throwIfAborted()
                const read = await handle.read(buffer, bytesReadTotal, length - bytesReadTotal, offset + bytesReadTotal)
                if (read.bytesRead <= 0) throw new ArkmePluginError('upload-part-read-failed', '读取上传分片失败', true, 500)
                bytesReadTotal += read.bytesRead
              }
              let proactiveResigned = false
              let reactiveResigned = false
              while (true) {
                partAbort.signal.throwIfAborted()
                assertSessionNotExpired()
                let signed = signedParts.get(partNumber)
                if (signed === undefined) throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
                if (!proactiveResigned && signed.allowUntil > 0 && nowFn() + 30_000 >= signed.allowUntil) {
                  proactiveResigned = true
                  await signParts([partNumber], partAbort.signal)
                  signed = signedParts.get(partNumber)
                  if (signed === undefined) throw new ArkmePluginError('upload-part-invalid', '分片上传参数无效', true, 502)
                }
                const attemptAbort = new AbortController()
                const onPartAbort = () => attemptAbort.abort(partAbort.signal.reason)
                if (partAbort.signal.aborted) attemptAbort.abort(partAbort.signal.reason)
                else partAbort.signal.addEventListener('abort', onPartAbort, { once: true })
                let timedOut = false
                let idleTimer: ReturnType<typeof setTimeout> | undefined
                const resetIdleTimer = () => {
                  if (idleTimer !== undefined) clearTimeout(idleTimer)
                  idleTimer = setTimeout(() => {
                    timedOut = true
                    attemptAbort.abort(new ArkmePluginError('upload-part-timeout', '对象存储分片上传停滞超时，请重试', true, 504))
                  }, partIdleTimeoutMs)
                  idleTimer.unref?.()
                }
                resetIdleTimer()
                const chunkSize = 64 * 1024
                const partBody = Readable.from((async function* () {
                  for (let pos = 0; pos < length; pos += chunkSize) {
                    attemptAbort.signal.throwIfAborted()
                    resetIdleTimer()
                    yield buffer.subarray(pos, Math.min(length, pos + chunkSize))
                  }
                  resetIdleTimer()
                })())
                const hasContentLength = Object.keys(signed.headers).some(k => k.toLowerCase() === 'content-length')
                const putHeaders = hasContentLength ? signed.headers : { ...signed.headers, 'content-length': String(length) }
                let response: Response
                try {
                  response = await this.runtime.fetchImpl(signed.uploadUrl, {
                    method: 'PUT',
                    headers: putHeaders,
                    body: partBody as never,
                    duplex: 'half',
                    redirect: 'error',
                    signal: attemptAbort.signal,
                  } as RequestInit)
                  await response.body?.cancel().catch(() => undefined)
                } catch (error) {
                  partBody.destroy()
                  if (timedOut) {
                    throw new ArkmePluginError('upload-part-timeout', '对象存储分片上传停滞超时，请重试', true, 504)
                  }
                  throw error
                } finally {
                  if (idleTimer !== undefined) clearTimeout(idleTimer)
                  partAbort.signal.removeEventListener('abort', onPartAbort)
                }
                if (response.ok) {
                  partResults[partNumber - 1] = { part_number: partNumber, etag: response.headers.get('etag') ?? '' }
                  uploadedBytes += length
                  progress('uploading', Math.min(metadata.size, uploadedBytes))
                  return
                }
                if (response.status === 403 && !reactiveResigned) {
                  assertSessionNotExpired()
                  reactiveResigned = true
                  await signParts([partNumber], partAbort.signal)
                  continue
                }
                throw new ArkmePluginError('upload-storage-failed', `对象存储分片上传失败（${String(response.status)}）`, true, 502)
              }
            }
            const workerCount = Math.min(3, expectedPartCount)
            let hasFirstError = false
            let firstError: unknown
            const workers = Array.from({ length: workerCount }, async () => {
              try {
                while (true) {
                  partAbort.signal.throwIfAborted()
                  const current = nextPartNumber
                  if (current > expectedPartCount) return
                  nextPartNumber = current + 1
                  await uploadOnePart(current)
                }
              } catch (error) {
                if (!hasFirstError) {
                  hasFirstError = true
                  firstError = error
                }
                if (!partAbort.signal.aborted) partAbort.abort(error)
                throw error
              }
            })
            const settled = await Promise.allSettled(workers)
            options.signal?.throwIfAborted()
            if (hasFirstError) throw firstError
            const rejected = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected')
            if (rejected !== undefined) {
              partAbort.abort(rejected.reason)
              throw rejected.reason
            }
          } finally {
            options.signal?.removeEventListener('abort', onOuterAbort)
            await handle.close()
          }
          for (const item of partResults) {
            if (item === undefined) throw new ArkmePluginError('upload-parts-missing', '分片上传结果不完整', true, 502)
            completedParts.push(item)
          }
        }
      }
      uploadPhase = 'completing'
      const completionSession = await this.runtime.requireSession()
      if (options.expectedUserId !== undefined && completionSession.userId !== options.expectedUserId) {
        throw new ArkmePluginError('file-account-changed', '账号已切换，本次上传已取消', false, 409)
      }
      progress('completing', metadata.size)
      const completion: ArkmeUploadCompletion = {
        upload_session_uid: uploadSessionUid, uploaded_size: metadata.size,
        storage_etag: storageETag, multipart_parts: completedParts,
      }
      if (options.completionRecovery !== undefined && !completionPersisted) {
        await options.completionRecovery.save(completion)
        completionPersisted = true
      }
      const completeDeadline = Date.now() + (metadata.size > 100 * 1024 * 1024 ? 180_000 : 90_000)
      let sendAllowProcessing = usedContentBlob
      let consecutiveTransientErrors = 0
      let completed: Record<string, unknown>
      while (true) {
        options.signal?.throwIfAborted()
        try {
          completed = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/files/complete-upload',
            sendAllowProcessing ? { ...completion, allow_processing: true } : { ...completion },
            completionSession,
            options.signal,
          )
          consecutiveTransientErrors = 0
        } catch (error) {
          options.signal?.throwIfAborted()
          if (sendAllowProcessing && isUnknownAllowProcessingError(error)) {
            sendAllowProcessing = false
            continue
          }
          if (enteredProcessing && isTransientPollError(error) && consecutiveTransientErrors < 3) {
            const remainingMs = completeDeadline - Date.now()
            if (remainingMs > 0) {
              consecutiveTransientErrors += 1
              await waitWithAbort(Math.min(remainingMs, 1_000 * consecutiveTransientErrors), options.signal)
              continue
            }
          }
          throw error
        }
        const completionStatus = stringValue(completed.completion_status).trim().toLowerCase()
        if (completionStatus !== 'processing') break
        enteredProcessing = true
        const remainingMs = completeDeadline - Date.now()
        if (remainingMs <= 0) {
          throw new ArkmePluginError('upload-complete-timeout', '文件校验超时，请重试', true, 504)
        }
        const rawRetryMs = Math.trunc(numberValue(completed.retry_after_ms))
        const retryMs = Math.min(remainingMs, Math.max(250, Math.min(5_000, rawRetryMs > 0 ? rawRetryMs : 1_000)))
        await waitWithAbort(retryMs, options.signal)
      }
      const fileAssetUid = stringValue(completed.file_asset_uid).trim()
      if (fileAssetUid === '') throw new ArkmePluginError('upload-complete-invalid', '上传完成响应无效', true, 502)
      if (options.expectedUserId !== undefined
        && (await this.runtime.requireSession()).userId !== options.expectedUserId) {
        throw new ArkmePluginError('file-account-changed', '账号已切换，本次上传结果已丢弃', false, 409)
      }
      progress('ready', metadata.size)
      return {
        fileAssetUid,
        fileName: metadata.fileName,
        mimeType: stringValue(completed.mime_type).trim() || metadata.mimeType,
        size: numberValue(completed.size) || metadata.size,
        fileKind: metadata.fileKind,
      }
    } catch (error) {
      // Raw fetch errors can contain signed URLs; retain only known transport/file codes.
      const safeCodes = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ENOENT', 'EACCES', 'EPERM', 'ABORT_ERR'])
      const causeCodes: string[] = []
      let cause: unknown = error
      for (let depth = 0; cause !== undefined && depth < 3; depth++) {
        const value = objectValue(cause)
        if (typeof value.code === 'string' && safeCodes.has(value.code)) causeCodes.push(value.code)
        cause = value.cause
      }
      console.warn('dsh-arkme: file_upload_failed', JSON.stringify({
        phase: uploadPhase, elapsedMillis: Date.now() - uploadStartedAt,
        cancelled: options.signal?.aborted === true, causeCodes, completionPersisted, enteredProcessing,
      }))
      if (!completionPersisted && !enteredProcessing) await this.runtime.authenticatedPost('/api/v1/files/abort-upload', { upload_session_uid: uploadSessionUid }, session).catch(() => undefined)
      throw error
    }
  }

  /**
   * Authoritative server-side CAS check via `POST /api/v1/files/abort-upload`: returns `{ released: true }`
   * ONLY when jotmo-record confirms the session was NOT accepted for completion and is terminally released
   * (status=3 aborted / status=4 expired with release ledger) or does not exist (`upload session is not found`).
   * Accepted/completed sessions or transient/conflict errors return `{ released: false }` so callers preserve recovery evidence.
   */
  async releaseUploadSession(
    uploadSessionUid: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ released: boolean }> {
    const normalizedUid = uploadSessionUid.trim()
    if (normalizedUid === '') return { released: false }
    try {
      const raw = await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/files/abort-upload',
        { upload_session_uid: normalizedUid },
        session,
        signal,
      )
      const status = Number(raw.status)
      return { released: status === 3 || status === 4 }
    } catch (error) {
      if (error instanceof ArkmePluginError
        && (error.code === 'login-required' || error.code === 'login-expired' || error.httpStatus === 401)) {
        throw error
      }
      if (error instanceof ArkmePluginError
        && (error.code === 'arkme-code-40001' || error.httpStatus === 404)
        && /upload session is not found/iu.test(error.message)) {
        return { released: true }
      }
      return { released: false }
    }
  }

  private sourceThumbnailResponse(descriptor: StoredMediaDescriptor, image: ArkmeImageBytes) {
    const { chatSource: _private, ...presentation } = descriptor
    return {
      response: new Response(Buffer.from(image.data), { headers: {
        'content-type': image.mediaType, 'content-length': String(image.bytes), 'cache-control': 'private, no-store',
      } }),
      descriptor: presentation,
    }
  }

  private async fetchWithSafeCdnRedirect(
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

  private validateTrustedRemoteMediaUrl(raw: string, worldSound?: true): URL {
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

  private mediaRefreshGroupKey(viewerUserId: number, target: MediaRefreshTarget): string {
    if (target.kind === 'chat') {
      return `chat\0${String(viewerUserId)}\0${target.chatSessionUid}\0${target.relationUid}\0${target.recordUid}\0${String(target.recordOwnerUserId)}`
    }
    return `record\0${String(viewerUserId)}\0${target.recordUid}`
  }

  private pickRefreshedItemUrl(
    item: Record<string, unknown>,
    preferPreview: boolean,
    videoVariant?: VideoVariantTag,
  ): string | undefined {
    const rawVariants = objectValue(item.video_variants ?? item.videoVariants)
    const candidates = videoVariant === 'h264'
      ? [rawVariants.h264_url, rawVariants.h264Url, item.download_url]
      : videoVariant === 'hevc'
        ? [rawVariants.hevc_url, rawVariants.hevcUrl, rawVariants.h264_url, rawVariants.h264Url, item.download_url]
        : videoVariant === 'poster'
          ? [rawVariants.poster_url, rawVariants.posterUrl, item.preview_url]
          : preferPreview
            ? [item.preview_url, item.download_url]
            : [item.download_url, item.preview_url]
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

  private async refreshRemoteMediaUrl(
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
        candidate.expiresAtMillis = Math.max(candidate.expiresAtMillis, Date.now() + 24 * 60 * 60_000)
      }
    }
    const matched = itemsByUid.get(target.fileAssetUid)
    if (matched === undefined) return undefined
    const nextUrl = this.pickRefreshedItemUrl(matched, target.preferPreview, target.videoVariant)
    if (nextUrl !== undefined && descriptor.remoteUrl !== undefined) {
      descriptor.remoteUrl = nextUrl
    }
    return nextUrl
  }

  private pendingMediaRefRecoveryKey(userId: number, mediaRef: string): string {
    return `${String(userId)}\0${mediaRef}`
  }

  private enqueueMediaRefRecovery(userId: number, entry: PersistedMediaRefRecovery): void {
    if (this.runtime.stateStore?.saveMediaRefRecoveries === undefined) return
    const key = this.pendingMediaRefRecoveryKey(userId, entry.mediaRef)
    this.pendingMediaRefRecovery.delete(key)
    this.pendingMediaRefRecovery.set(key, { userId, entry })
    if (this.pendingMediaRefRecovery.size >= MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD && !this.mediaRefRecoveryFlushing) {
      if (this.mediaRefRecoveryTimer !== undefined) {
        clearTimeout(this.mediaRefRecoveryTimer)
        this.mediaRefRecoveryTimer = undefined
      }
      void this.flushPendingMediaRefRecovery()
      return
    }
    while (this.pendingMediaRefRecovery.size > MAX_PENDING_MEDIA_REF_RECOVERY) {
      const oldest = this.pendingMediaRefRecovery.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.pendingMediaRefRecovery.delete(oldest)
    }
    if (this.mediaRefRecoveryTimer === undefined && !this.mediaRefRecoveryFlushing) {
      this.mediaRefRecoveryTimer = setTimeout(() => {
        this.mediaRefRecoveryTimer = undefined
        void this.flushPendingMediaRefRecovery()
      }, MEDIA_REF_RECOVERY_FLUSH_DELAY_MS)
      this.mediaRefRecoveryTimer.unref?.()
    }
  }

  async flushPendingMediaRefRecovery(): Promise<void> {
    if (this.mediaRefRecoveryTimer !== undefined) {
      clearTimeout(this.mediaRefRecoveryTimer)
      this.mediaRefRecoveryTimer = undefined
    }
    const save = this.runtime.stateStore?.saveMediaRefRecoveries
    if (save === undefined || this.pendingMediaRefRecovery.size === 0 || this.mediaRefRecoveryFlushing) return
    this.mediaRefRecoveryFlushing = true
    const generation = this.imageGeneration
    const drained = [...this.pendingMediaRefRecovery.entries()]
    this.pendingMediaRefRecovery.clear()
    const byUser = new Map<number, PersistedMediaRefRecovery[]>()
    for (const [key, item] of drained) {
      this.flushingMediaRefRecovery.set(key, item)
      const list = byUser.get(item.userId)
      if (list !== undefined) list.push(item.entry)
      else byUser.set(item.userId, [item.entry])
    }
    try {
      for (const [userId, entries] of byUser) {
        if (this.imageGeneration !== generation) break
        await save.call(this.runtime.stateStore, this.runtime.config.environment, userId, entries).catch(() => undefined)
      }
    } finally {
      this.mediaRefRecoveryFlushing = false
      for (const [key, item] of drained) {
        if (this.flushingMediaRefRecovery.get(key) === item) {
          this.flushingMediaRefRecovery.delete(key)
        }
      }
      if (this.pendingMediaRefRecovery.size > 0 && this.imageGeneration === generation) {
        if (this.pendingMediaRefRecovery.size >= MEDIA_REF_RECOVERY_BATCH_FLUSH_THRESHOLD) {
          void this.flushPendingMediaRefRecovery()
        } else if (this.mediaRefRecoveryTimer === undefined) {
          this.mediaRefRecoveryTimer = setTimeout(() => {
            this.mediaRefRecoveryTimer = undefined
            void this.flushPendingMediaRefRecovery()
          }, MEDIA_REF_RECOVERY_FLUSH_DELAY_MS)
          this.mediaRefRecoveryTimer.unref?.()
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

  private async restorePersistedMediaDescriptor(
    mediaRef: string,
    userId: number,
    signal?: AbortSignal,
  ): Promise<StoredMediaDescriptor | undefined> {
    if (!mediaRef.startsWith('arkme-media-v1.') || mediaRef.length > 100) return undefined
    const generation = this.imageGeneration
    const key = this.pendingMediaRefRecoveryKey(userId, mediaRef)
    const buffered = this.pendingMediaRefRecovery.get(key)?.entry ?? this.flushingMediaRefRecovery.get(key)?.entry
    const recovered = buffered ?? await this.runtime.stateStore?.readMediaRefRecovery?.(
      this.runtime.config.environment,
      userId,
      mediaRef,
    ).catch(() => undefined)
    signal?.throwIfAborted()
    if (this.imageGeneration !== generation || recovered === undefined) return undefined
    const current = await this.runtime.requireSession()
    if (this.imageGeneration !== generation || current.userId !== userId) return undefined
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
    const generation = this.imageGeneration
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
    if (this.imageGeneration !== generation) return { page, hasUnrecoverable: false }

    const recoverable = new Set<string>()
    for (const ref of allRefs) {
      if (isInMemoryOrPending(ref) || persistedSet.has(ref)) recoverable.add(ref)
    }
    if (recoverable.size === allRefs.size) return { page, hasUnrecoverable: false }

    // Legacy SQLite cache self-healing: synthesize missing refreshTargets from persisted item metadata
    // for non-delegation chats and self-feed so cached images recover without 404 flashes.
    const resolveLegacyRefreshContext = (item: ArkmeTimelineItem): ArkmeMediaRefreshContext | undefined => {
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
      refreshTarget: MediaRefreshTarget,
      meta: { purpose?: 'original' | 'thumbnail'; mimeType: string; fileName: string; size: number },
    ) => {
      if (recoverable.has(ref) || this.imageGeneration !== generation) return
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
    const synthesizeForBlocks = (blocks: readonly ArkmeContentBlock[] | undefined, refreshContext: ArkmeMediaRefreshContext) => {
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

  async fetchMedia(
    mediaRef: string,
    range?: string,
    signal?: AbortSignal,
    originalOnly = false,
    method: 'GET' | 'HEAD' = 'GET',
  ): Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }> {
    const session = await this.runtime.requireSession()
    let descriptor = this.mediaRefs.get(mediaRef)
    if (descriptor !== undefined && descriptor.viewerUserId === session.userId) {
      // Promote active reads to MRU so viewed media is not evicted by FIFO churn.
      this.mediaRefs.delete(mediaRef)
      this.mediaRefs.set(mediaRef, descriptor)
    } else if (descriptor === undefined) {
      descriptor = await this.restorePersistedMediaDescriptor(mediaRef, session.userId, signal)
    }
    if (descriptor === undefined || descriptor.viewerUserId !== session.userId) {
      if (descriptor !== undefined && this.mediaRefs.get(mediaRef) === descriptor) {
        this.mediaRefs.delete(mediaRef)
        if (descriptor.stableKey !== undefined && this.stableMediaRefs.get(descriptor.stableKey) === mediaRef) {
          this.stableMediaRefs.delete(descriptor.stableKey)
        }
      }
      throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
    }
    let refreshedOnExpiry = false
    if (descriptor.expiresAtMillis <= Date.now()) {
      let refreshedUrl: string | undefined
      let refreshError: unknown
      if (descriptor.refreshTarget !== undefined) {
        try {
          refreshedUrl = await this.refreshRemoteMediaUrl(descriptor, session, signal)
        } catch (error) {
          if (signal?.aborted) throw error
          refreshError = error
        }
      }
      if (refreshedUrl !== undefined) {
        descriptor.remoteUrl = refreshedUrl
        descriptor.expiresAtMillis = Date.now() + (descriptor.stableKey === undefined ? 30 * 60_000 : 24 * 60 * 60_000)
        refreshedOnExpiry = true
      } else if (refreshError !== undefined && isRetryableMediaRefreshError(refreshError) && descriptor.refreshTarget !== undefined) {
        if (this.mediaRefs.get(mediaRef) === descriptor && descriptor.remoteUrl === '') {
          this.mediaRefs.delete(mediaRef)
          if (descriptor.stableKey !== undefined && this.stableMediaRefs.get(descriptor.stableKey) === mediaRef) {
            this.stableMediaRefs.delete(descriptor.stableKey)
          }
        }
        throw new ArkmePluginError('media-fetch-failed', '媒体读取失败，请重试', true, 502, { cause: refreshError })
      } else {
        if (this.mediaRefs.get(mediaRef) === descriptor) {
          this.mediaRefs.delete(mediaRef)
          if (descriptor.stableKey !== undefined && this.stableMediaRefs.get(descriptor.stableKey) === mediaRef) {
            this.stableMediaRefs.delete(descriptor.stableKey)
          }
        }
        throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
      }
    }
    if (originalOnly && descriptor.purpose !== 'original') {
      throw new ArkmePluginError('original-unavailable', '原文件不可用，请刷新后重试；不会用预览图代替原文件', false, 404)
    }
    if (descriptor.chatRecordingPath !== undefined) {
      const response = await this.runtime.authenticatedChatRecordingStream(descriptor.chatRecordingPath, {
        expectedUserId: session.userId, method, ...(range === undefined ? {} : { range }), ...(signal ? { signal } : {}),
      })
      response.headers.set('Cache-Control', 'private, no-store')
      return { response, descriptor: stripPrivateMediaDescriptor(descriptor) }
    }
    if(descriptor.chatSource!==undefined) {
      if (descriptor.purpose === 'thumbnail' && method === 'GET' && range === undefined && descriptor.stableKey) {
        const key = `source-thumbnail:${descriptor.stableKey}`
        const cached = this.cachedImage(key)
        try {
          const value = await this.runtime.authenticatedRecordSourceThumbnail(descriptor.chatSource, session.userId, key, cached?.etag, signal)
          const bytes = value.data
          if (bytes && imageMediaType(bytes) === 'image/webp') {
            const image = { data: bytes, bytes: bytes.byteLength, mediaType: 'image/webp' as const, etag: value.etag }
            this.cacheImage(key, image)
            return this.sourceThumbnailResponse(descriptor, image)
          }
          if (!bytes && cached) return this.sourceThumbnailResponse(descriptor, cached)
        } catch (error) {
          signal?.throwIfAborted()
          if (!(error instanceof ArkmePluginError && [404, 415, 502].includes(error.upstreamStatus ?? error.httpStatus))) throw error
        }
      }

      const response=await this.runtime.authenticatedRecordSourceStream(descriptor.chatSource,{expectedUserId:session.userId,method,...(range===undefined?{}:{range}),...(signal?{signal}:{})})
      return {response,descriptor:stripPrivateMediaDescriptor(descriptor)}
    }
    if (descriptor.recordingClip !== undefined) {
      const response = await this.runtime.authenticatedAudioStream(recordingPlaybackPath(descriptor.recordingClip), {
        expectedUserId: session.userId, method, ...(range === undefined ? {} : { range }),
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
      const credentials = await this.ossCredentials(session, signal)
      const bucket = wechatImportBucketName(this.runtime.config.environment)
      const credCacheKey = `${String(session.userId)}:${session.refreshToken}`
      let signedUrlText: string
      try {
        const cachedEntry = this.ossCredentialCache.get(credCacheKey)
        let client = cachedEntry?.wechatImportClient
        let ephemeralClient = false
        if (client === undefined) {
          const OSS = await loadOssConstructor()
          const latestEntry = this.ossCredentialCache.get(credCacheKey)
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
          // @types/ali-oss narrows HTTPMethods without 'HEAD', though ali-oss runtime signs any HTTP verb.
          signedUrlText = client.signatureUrl(objectKey, { method: method as unknown as 'GET', expires: 120 })
        } finally {
          if (ephemeralClient) {
            const agent = (client as unknown as { agent?: { destroy?: () => void } }).agent
            agent?.destroy?.()
          }
        }
      } catch (error) {
        throw new ArkmePluginError('wechat-media-sign-failed', '微信导入媒体授权失败', true, 502, { cause: error })
      }
      let signedUrl: URL
      try {
        signedUrl = new URL(signedUrlText)
      } catch (error) {
        throw new ArkmePluginError('wechat-media-sign-invalid', '微信导入媒体授权响应无效', true, 502, { cause: error })
      }
      let signedPath: string
      try {
        signedPath = decodeURIComponent(signedUrl.pathname).replace(/^\/+/, '')
      } catch (error) {
        throw new ArkmePluginError('wechat-media-sign-invalid', '微信导入媒体授权路径无效', true, 502, { cause: error })
      }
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
      const entry = await this.readDingTalkArchiveImage(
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
    let url = this.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
    const key = this.runtime.config.fileStateDirectory && descriptor.purpose === 'original' ? originalFileKey(this.runtime.config.environment,session.userId,url) : undefined
    if (key && range === undefined && method === 'GET') {
      const cached=await this.originalFiles.read(session.userId,key,descriptor.size)
      if(cached)return {response:this.originalFiles.response(cached,descriptor.mimeType),descriptor:presentation}
    }
    let refreshedBeforeFetch = refreshedOnExpiry
    const signedExpiry = ossSignedUrlExpiresAtMillis(activeRemoteUrl)
    if (!refreshedBeforeFetch && descriptor.refreshTarget !== undefined && signedExpiry !== undefined && signedExpiry <= Date.now() + 30_000) {
      refreshedBeforeFetch = true
      try {
        const refreshedUrl = await this.refreshRemoteMediaUrl(descriptor, session, signal)
        if (refreshedUrl !== undefined) {
          activeRemoteUrl = refreshedUrl
          url = this.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
        }
      } catch (error) {
        if (signal?.aborted) throw error
      }
    }
    let response = await this.fetchWithSafeCdnRedirect(url, {
      ...(method === 'GET' ? {} : { method }),
      headers: range === undefined ? {} : { Range: range },
      ...(signal === undefined ? {} : { signal }),
    })
    if ((response.status === 401 || response.status === 403) && descriptor.refreshTarget !== undefined && !refreshedBeforeFetch) {
      await response.body?.cancel().catch(() => undefined)
      try {
        const refreshedUrl = await this.refreshRemoteMediaUrl(descriptor, session, signal)
        if (refreshedUrl !== undefined) {
          activeRemoteUrl = refreshedUrl
          url = this.validateTrustedRemoteMediaUrl(activeRemoteUrl, descriptor.worldSound)
          response = await this.fetchWithSafeCdnRedirect(url, {
            ...(method === 'GET' ? {} : { method }),
            headers: range === undefined ? {} : { Range: range },
            ...(signal === undefined ? {} : { signal }),
          })
        }
      } catch (error) {
        if (signal?.aborted) throw error
      }
    }
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('media-fetch-failed', `媒体读取失败（${String(response.status)}）`, true, 502)
    }
    if(key && range===undefined && method==='GET' && response.status===200) {
      const captured=await this.originalFiles.capture(session.userId,key,response,descriptor.size,signal).catch(()=>response)
      return {response:captured,descriptor:presentation}
    }
    return { response, descriptor: presentation }
  }

  issueChatRecordingMediaRef(viewerUserId: number, path: string): string {
    if (!/^\/api\/(?:v1\/chats\/recording-favorites\/[a-f0-9]{64}|public\/v1\/chats\/messages\/copy-link\/[A-Za-z0-9]{16})\/audio(?:\/(?:0|[1-9][0-9]{0,2}))?$/.test(path)) {
      throw new ArkmePluginError('recording-media-path-invalid', '录音播放引用无效', false, 400)
    }
    return this.issueMediaRef(viewerUserId, { chatRecordingPath: path, mimeType: 'audio/ogg', fileName: '收藏录音', size: 0 }, `chat-recording:${path}`)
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
    return this.issueMediaRef(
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
    return this.issueMediaRef(
      viewerUserId,
      { dingtalkArchive: { sha256, size }, purpose: 'original', mimeType, fileName, size },
      `dingtalk-archive-image:${String(viewerUserId)}:${sha256}`,
    )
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
      if (this.imageGeneration !== generation) {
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
    if (this.imageGeneration !== generation) {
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

  private async readDingTalkArchiveImage(
    userId: number,
    sha256: string,
    expectedSize: number,
    signal?: AbortSignal,
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const reader = this.dingtalkArchiveReader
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
    const generation = this.imageGeneration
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
          if (this.imageGeneration !== generation) {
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
              if (!busy || delay === undefined || this.imageGeneration !== generation) {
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
        if (this.imageGeneration !== generation) {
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

  issueWorldVoiceprintMediaRef(viewerUserId: number, input: { remoteUrl: string; mimeType: string }): string {
    const remoteUrl = trustedWorldVoiceprintAudioUrl(this.runtime.config.environment, input.remoteUrl).toString()
    const mimeType = input.mimeType.trim() || 'audio/wav'
    if (!mimeType.startsWith('audio/')) {
      throw new ArkmePluginError('world-voiceprint-mime-invalid', '世界声纹音频格式无效', true, 502)
    }
    return this.issueMediaRef(viewerUserId, {
      remoteUrl,
      mimeType,
      fileName: worldVoiceprintFileName(mimeType),
      size: 0,
    })
  }

  private worldSoundMediaURL(raw: string): URL | undefined {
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

  issueWorldSoundMediaRef(viewerUserId: number, raw: string, expected: { recordUID: string; index: number }): string {
    const url = this.worldSoundMediaURL(raw)
    const isCdnDirect = url !== undefined && allowedCdnMediaHost(this.runtime.config.environment, url.hostname)
    if (!url || (!isCdnDirect && (url.searchParams.get('record_uid') !== expected.recordUID || url.searchParams.get('index') !== String(expected.index)))) {
      throw new ArkmePluginError('world-sound-media-invalid', '声音摘录地址无效', false, 502)
    }
    // The World proxy or CDN supplies the actual audio MIME, including call formats.
    return this.issueMediaRef(viewerUserId, { remoteUrl: url.toString(), worldSound: true, mimeType: 'application/octet-stream', fileName: '声音摘录', size: 0 })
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
    const credentials = await this.audioOssCredentials(session, signal)
    const bucket = this.runtime.config.environment === 'prod' ? 'jotmo-useraudio' : 'jotmo-useraudio-test'
    let signedUrlText: string
    try {
      const OSS = await loadOssConstructor()
      const client = new OSS({
        region: 'oss-cn-hangzhou',
        bucket,
        secure: true,
        accessKeyId: credentials.accessKeyId,
        accessKeySecret: credentials.accessKeySecret,
        stsToken: credentials.stsToken,
        refreshSTSTokenInterval: 10 * 60 * 1000,
        refreshSTSToken: async () => {
          const refreshed = await this.audioOssCredentials(await this.runtime.requireSession(), signal)
          return {
            accessKeyId: refreshed.accessKeyId,
            accessKeySecret: refreshed.accessKeySecret,
            stsToken: refreshed.stsToken,
          }
        },
      })
      signedUrlText = client.signatureUrl(objectPath, { method: 'GET', expires: 120 })
    } catch (error) {
      throw new ArkmePluginError('unmarked-audio-sign-failed', '说话片段音频授权失败', true, 502, { cause: error })
    }
    let signedUrl: URL
    try {
      signedUrl = new URL(signedUrlText)
    } catch (error) {
      throw new ArkmePluginError('unmarked-audio-sign-contract-invalid', '说话片段音频授权响应无效', true, 502, { cause: error })
    }
    let signedPath: string
    try {
      signedPath = decodeURIComponent(signedUrl.pathname).replace(/^\/+/, '')
    } catch (error) {
      throw new ArkmePluginError('unmarked-audio-sign-contract-invalid', '说话片段音频授权路径无效', true, 502, { cause: error })
    }
    const hasSignature = (signedUrl.searchParams.get('Signature') ?? signedUrl.searchParams.get('x-oss-signature') ?? '').trim() !== ''
    if (signedUrl.protocol !== 'https:' || signedUrl.username !== '' || signedUrl.password !== ''
      || signedUrl.port !== '' || signedUrl.hash !== '' || !hasSignature
      || !allowedSignedAudioHost(this.runtime.config.environment, signedUrl.hostname) || signedPath !== objectPath) {
      throw new ArkmePluginError('unmarked-audio-sign-target-rejected', '说话片段音频授权目标不受信任', false, 502)
    }
    const display = unmarkedSpeakerAudioType(audioFileName)
    return this.issueMediaRef(session.userId, {
      remoteUrl: signedUrl.toString(),
      mimeType: display.mimeType,
      fileName: display.fileName,
      size: 0,
    }, undefined, 110_000)
  }

  /** Context selection authorizes immutable clips; the normal playback owner
   * rechecks access when streaming historical files or current packed media. */
  async issueContextPlayback(body: Record<string, unknown>, signal?: AbortSignal): Promise<import('../offline-context-contract.js').OfflineContextPlayback> {
    const session = await this.runtime.requireSession()
    const data = objectValue(await this.runtime.authenticatedAudioPost('/api/v1/audio/context/playback', body, session, signal, { lane: 'interactive-read', bypassCache: true }))
    if (!Array.isArray(data.clips) || !data.clips.length || data.clips.length > 32) throw new ArkmePluginError('offline-context-audio-invalid', '音频来源暂不可用', false, 502)
    const clips: import('../types.js').ArkmeRecordingPlayback[] = []
    for (const raw of data.clips) {
      const clip = objectValue(raw), ref = recordingPlaybackRef(clip.clip_ref)
      if (ref === undefined || ref.child_id !== body.child_id || ref.source !== 'primary'
        || !['audio/ogg', 'audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/wav'].includes(String(clip.mime_type))
        || !Number.isSafeInteger(clip.start_offset_ms) || !Number.isSafeInteger(clip.end_offset_ms) || Number(clip.start_offset_ms) < 0 || Number(clip.end_offset_ms) <= Number(clip.start_offset_ms)) throw new ArkmePluginError('offline-context-audio-invalid', '音频来源暂不可用', false, 502)
      if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('offline-context-account-changed', '账号已变化', false, 409)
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
    return this.issueMediaRef(userId, {
      recordingClip: clip, mimeType: 'application/octet-stream', fileName: 'recording-audio', size: 0,
    }, `recording:${recordingPlaybackPath(clip)}`)
  }

  /**
   * Cache a short-lived signed avatar URL hint in memory only (never persisted to disk)
   * so the subsequent `readImage("file_asset://<uid>")` avoids an extra `/api/v1/files/assets/query` RPC.
   */
  seedFileAssetAvatarUrl(userId: number, fileAssetUid: string, rawUrl: string): void {
    if (!Number.isSafeInteger(userId) || userId <= 0) return
    const uid = fileAssetUid.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(uid)) return
    const safe = safeHttpsUrl(rawUrl)
    if (!safe || !allowedSignedImageHost(this.runtime.config.environment, new URL(safe).hostname)) return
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
    this.fileAssetAvatarUrlHints.set(key, { url: safe, expiresAtMillis: now + 55_000 })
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
    options.signal?.throwIfAborted()
    const generation = this.imageGeneration
    const session = await this.runtime.requireSession()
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
    const profileRef = isProfileImage ? await this.profile.openProfileImageRef(trimmedRef, session.userId) : undefined
    // Versioned profile refs embed an HMAC of the presentation URL identity, so bytes stay valid until the version changes.
    // Legacy versionless profile refs keep the 24h TTL to bound staleness.
    const avatarMaxAgeMillis = isProfileImage && profileRef?.imageVersion === undefined ? 24 * 60 * 60_000 : undefined
    if (wantThumbnail && options.refresh !== true) {
      const memThumb = this.cachedImage(thumbCacheKey!)
      if (memThumb !== undefined) return memThumb
      const diskThumbKey = avatarThumbnailStorageKey(trimmedRef)
      const persistedThumb = await this.runtime.stateStore.readAvatarCache?.(session.userId, diskThumbKey, avatarMaxAgeMillis).catch(() => undefined)
      if (persistedThumb !== undefined && persistedThumb.bytes <= byteLimit) {
        await this.assertImageAccount(session, generation)
        this.cacheImage(thumbCacheKey!, persistedThumb)
        return cloneImageBytes(persistedThumb)
      }
    }
    const persisted = isAvatar ? await this.runtime.stateStore.readAvatarCache?.(session.userId, trimmedRef, avatarMaxAgeMillis).catch(() => undefined) : undefined
    if (persisted !== undefined && options.refresh !== true) {
      if (wantThumbnail && persisted.bytes <= maximumBytes && persisted.bytes > AVATAR_THUMBNAIL_SOURCE_THRESHOLD_BYTES) {
        await this.assertImageAccount(session, generation)
        const thumb = await createAvatarThumbnail(persisted)
        options.signal?.throwIfAborted()
        await this.assertImageAccount(session, generation)
        if (thumb !== undefined && thumb.bytes <= byteLimit) {
          this.cacheImage(thumbCacheKey!, thumb)
          void this.runtime.stateStore.writeAvatarCache?.(session.userId, avatarThumbnailStorageKey(trimmedRef), thumb).catch(() => undefined)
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
        if (this.botImages === undefined) throw new ArkmePluginError('bot-image-ref-invalid', 'Bot 头像引用不可用', false, 403)
        await this.botImages.openBotImageRef(trimmedRef, session.userId)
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
      ? await this.runtime.stateStore.readAvatarCache?.(session.userId, trimmedRef, Infinity).catch(() => undefined)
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
        await this.runtime.stateStore.writeAvatarCache?.(session.userId, trimmedRef, value).catch(() => { console.warn('dsh-arkme: avatar_cache_write_failed') })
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
            void this.runtime.stateStore.writeAvatarCache?.(session.userId, diskThumbKey, thumb).catch(() => undefined)
            if (wantThumbnail && thumb.bytes <= byteLimit) return cloneImageBytes(thumb)
          } else {
            void this.runtime.stateStore.deleteAvatarCache?.(session.userId, diskThumbKey).catch(() => undefined)
          }
        } else {
          void this.runtime.stateStore.deleteAvatarCache?.(session.userId, diskThumbKey).catch(() => undefined)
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
        await this.runtime.stateStore.deleteAvatarCache?.(session.userId, trimmedRef).catch(() => undefined)
        throw error
      }
      if (isProfileImage) await this.assertImageAccount(session, generation)
      const fallback = persisted ?? expiredProfile
      const transient = !(error instanceof ArkmePluginError) || error.httpStatus >= 500 || error.httpStatus === 429
      if (fallback !== undefined && fallback.bytes <= byteLimit && (!isProfileImage || transient)) return cloneImageBytes(fallback)
      if (isProfileImage) logArkmeAvatarDiagnostic('image_read_failed', {
        environment: this.runtime.config.environment, viewerUserId: session.userId,
        ...avatarReferenceDiagnostic(trimmedRef), durationMillis: Math.max(0, Date.now() - startedAtMillis),
      }, error)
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
    const generation = this.imageGeneration
    const session = await this.runtime.requireSession()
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
    const diskKey = `asset:${this.runtime.config.environment}:${uid}`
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
    const current = await this.runtime.requireSession()
    if (generation !== this.imageGeneration || current.userId !== session.userId) {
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

  private async readLocalFileAssetImage(session: ArkmeSessionCredentials, uid: string, diskKey: string, byteLimit: number, generation: number): Promise<ArkmeImageBytes | undefined> {
    const key = `${generation}:${session.userId}:${byteLimit}:${diskKey}`
    let pending = this.localAvatarReads.get(key)
    if (pending === undefined) {
      pending = (async () => {
        const persisted = await this.runtime.stateStore.readAvatarCache?.(session.userId, diskKey).catch(() => undefined)
        if (persisted !== undefined && await this.validAvatar(persisted, byteLimit)) return persisted
        await this.assertImageAccount(session, generation)
        const localRef = await this.runtime.stateStore.selfRoleAvatarLocalRef?.(session.userId, uid).catch(() => undefined)
        const original = localRef === undefined ? undefined
          : await this.selfRoleAvatars?.read(session.userId, localRef, byteLimit).catch(() => undefined)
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

  private async loadFileAssetImage(session: ArkmeSessionCredentials, uid: string, diskKey: string, byteLimit: number, generation: number): Promise<ArkmeImageBytes> {
    let value = await this.readLocalFileAssetImage(session, uid, diskKey, byteLimit, generation)
    if (value === undefined) {
      await this.assertImageAccount(session, generation)
      const hintUrl = this.peekFileAssetAvatarUrlHint(session.userId, uid)
      if (hintUrl !== undefined) {
        try {
          const hinted = await this.withImageDownloadPermit(async () => {
            await this.assertImageAccount(session, generation)
            return await this.downloadSignedImage(
              trustedSignedImageUrl(this.runtime.config.environment, hintUrl), byteLimit, undefined, this.runtime.requestScope(session.userId),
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
        return await this.downloadSignedImage(
          trustedSignedImageUrl(this.runtime.config.environment, url), byteLimit, undefined, this.runtime.requestScope(session.userId),
        )
      })
      if (!await this.validAvatar(value, byteLimit)) {
        throw new ArkmePluginError('image-bytes-invalid', '头像数据损坏，请重试', true, 502)
      }
    }
    await this.assertImageAccount(session, generation)
    await this.runtime.stateStore.writeAvatarCache?.(session.userId, diskKey, value).catch(() => {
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
          const items = await this.queryFileAssetsForSession(batch[0]![1].session, batch.map(([, pending]) => pending.uid))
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

  private cachedImage(cacheKey: string): ArkmeImageBytes | undefined {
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

  private cacheImage(cacheKey: string, value: ArkmeImageBytes): void {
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
    if (imageRef.trim().startsWith('arkme-self-role-image-v1.')) {
      if (this.selfRoleAvatars === undefined) throw new ArkmePluginError('self-role-avatar-missing', '本地角色头像不可用', false, 404)
      return await this.selfRoleAvatars.read(session.userId, imageRef.trim(), byteLimit)
    }
    if (imageRef.trim().startsWith('arkme-bot-image-v1.')) {
      if (this.botImages === undefined) throw new ArkmePluginError('bot-image-ref-invalid', 'Bot 头像引用不可用', false, 403)
      const reference = await this.botImages.openBotImageRef(imageRef, session.userId)
      return await this.downloadSignedImage(
        trustedSignedImageUrl(this.runtime.config.environment, reference.sourceUrl),
        byteLimit,
        signal,
        this.runtime.requestScope(session.userId),
      )
    }
    if (imageRef.trim().startsWith('arkme-media-v1.')) {
      const { response, descriptor } = await this.fetchMedia(imageRef.trim(), undefined, signal)
      if (!descriptor.mimeType.trim().toLowerCase().startsWith('image/')) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('image-type-unsupported', '该媒体引用不是图片', false, 415)
      }
      return await this.imageBytesFromResponse(response, byteLimit)
    }
    if (imageRef.trim().startsWith('arkme-avatar-snapshot-v1.')) {
      const reference = await this.profile.openHistoricalAvatarRef(imageRef, session.userId)
      const signedUrl = await this.profile.resolveHistoricalAvatarUrl(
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
        return await this.downloadSignedImage(
          trustedSignedImageUrl(this.runtime.config.environment, signedUrl),
          byteLimit,
          signal,
          this.runtime.requestScope(session.userId),
        )
      } catch (error) {
        signal?.throwIfAborted()
        if (refreshProfile || !(error instanceof ArkmePluginError) || error.code !== 'image-download-failed') {
          throw error
        }
        const refreshedUrl = await this.profile.resolveHistoricalAvatarUrl(
          reference.ownerUserId,
          reference.avatarRef,
          session,
          signal,
          true,
        )
        if (refreshedUrl === undefined || refreshedUrl === '') {
          throw new ArkmePluginError('image-ref-unavailable', '历史头像快照当前不可用', false, 404)
        }
        return await this.downloadSignedImage(
          trustedSignedImageUrl(this.runtime.config.environment, refreshedUrl),
          byteLimit,
          signal,
          this.runtime.requestScope(session.userId),
        )
      }
    }
    if (imageRef.trim().startsWith('arkme-profile-image-v1.')) {
      const reference = await this.profile.openProfileImageRef(imageRef, session.userId)
      const matchesVersion = async (candidate: string): Promise<boolean> => (
        typeof this.profile.matchesProfileImageVersion === 'function'
          ? await this.profile.matchesProfileImageVersion(reference, candidate)
          : reference.imageVersion === undefined
      )
      if (reference.targetUserId === session.userId) {
        let snapshot = await this.runtime.stateStore.cachedProfile(session.userId)
        if (refreshProfile || (snapshot.profile?.avatarRef.trim() ?? '') === '') {
          try {
            snapshot = await this.profile.refreshProfileForSession(session)
          } catch (error) {
            if (refreshProfile) throw error
            // A missing current-user profile may still fall back to the public profile below.
          }
        }
        const ownAvatarUrl = snapshot.profile?.avatarUrl
        if (ownAvatarUrl !== undefined && ownAvatarUrl !== '' && await matchesVersion(ownAvatarUrl)) {
          try {
            return await this.downloadSignedImage(
              trustedSignedImageUrl(this.runtime.config.environment, ownAvatarUrl), byteLimit, signal, this.runtime.requestScope(session.userId),
            )
          } catch (error) {
            signal?.throwIfAborted()
            if (refreshProfile || !(error instanceof ArkmePluginError) || error.code !== 'image-download-failed') {
              throw error
            }
            const refreshedSnapshot = await this.profile.refreshProfileForSession(session)
            const refreshedOwnAvatarUrl = refreshedSnapshot.profile?.avatarUrl
            if (refreshedOwnAvatarUrl === undefined || refreshedOwnAvatarUrl === ''
              || !(await matchesVersion(refreshedOwnAvatarUrl))) throw error
            return await this.downloadSignedImage(
              trustedSignedImageUrl(this.runtime.config.environment, refreshedOwnAvatarUrl), byteLimit, signal, this.runtime.requestScope(session.userId),
            )
          }
        }
        const ownAvatarAssetRef = snapshot.profile?.avatarAssetRef?.trim() ?? ''
        const assetMatch = /^file_asset:\/\/([A-Za-z0-9_-]{8,128})$/.exec(ownAvatarAssetRef)
        if (assetMatch !== null && await matchesVersion(ownAvatarAssetRef)) {
          const asset = (await this.queryFileAssets([assetMatch[1]!], signal))
            .find(item => item.fileAssetUid === assetMatch[1])
          const assetUrl = asset?.previewUrl ?? asset?.downloadUrl
          if (assetUrl !== undefined) {
            return await this.downloadSignedImage(
              trustedSignedImageUrl(this.runtime.config.environment, assetUrl), byteLimit, signal, this.runtime.requestScope(session.userId),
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
      if (!refreshProfile && this.profile.cachedPublicProfileAvatar(session.userId, reference.targetUserId) === undefined) {
        await this.profile.waitForTimelineAvatar(session.userId, reference.targetUserId, signal)
        signal?.throwIfAborted()
      }
      const cachedAvatarUrl = refreshProfile ? undefined : this.profile.cachedPublicProfileAvatar(session.userId, reference.targetUserId)
      let avatarUrl = cachedAvatarUrl
      if (avatarUrl === undefined) {
        avatarUrl = (await (refreshProfile
          ? this.profile.publicProfileSummariesByUserIds([reference.targetUserId], session, signal, 0)
          : this.profile.publicProfilesByUserIds([reference.targetUserId], session, signal)))
          .get(reference.targetUserId)?.avatarUrl
      }
      if (avatarUrl === undefined) throw new ArkmePluginError('image-ref-unavailable', 'Arkme头像当前不可用', true, 404)
      await this.profile.assertProfileImageVersion(reference, avatarUrl)
      try {
        return await this.downloadSignedImage(
          trustedSignedImageUrl(this.runtime.config.environment, avatarUrl), byteLimit, signal, this.runtime.requestScope(session.userId),
        )
      } catch (error) {
        signal?.throwIfAborted()
        if (refreshProfile || !(error instanceof ArkmePluginError) || error.code !== 'image-download-failed') throw error
        await this.profile.invalidatePublicProfile(session.userId, reference.targetUserId)
        const refreshedUrl = (await this.profile.publicProfileSummariesByUserIds([reference.targetUserId], session, signal, 0))
          .get(reference.targetUserId)?.avatarUrl
        if (refreshedUrl === undefined) throw new ArkmePluginError('image-ref-unavailable', 'Arkme头像当前不可用', false, 404)
        await this.profile.assertProfileImageVersion(reference, refreshedUrl)
        return await this.downloadSignedImage(
          trustedSignedImageUrl(this.runtime.config.environment, refreshedUrl), byteLimit, signal, this.runtime.requestScope(session.userId),
        )
      }
    }
    const fileId = imageFileIdFromRef(imageRef, session.userId)
    const objectPath = `${md5Text(String(session.userId))}/${String(session.userId)}/${fileId}`
    let signedUrlText: string
    try {
      const client = await this.ossClient(session, signal)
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
      || !allowedSignedImageHost(this.runtime.config.environment, signedUrl.hostname) || signedPath !== objectPath) {
      throw new ArkmePluginError('image-sign-target-rejected', 'Arkme 图片授权目标不受信任', false, 502)
    }
    return await this.downloadSignedImage(signedUrl, byteLimit, signal, this.runtime.requestScope(session.userId))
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

  /**
   * Older quick-record projections carry their voice outside media_refs.  The
   * Flutter clients accept these payload forms, so normalize them before the
   * shared display-item hydration and rich-content renderer see the record.
   */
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

  private recordMediaRefs(raw: unknown): Record<string, unknown>[] {
    const contentPayload = this.recordContentPayload(raw)
    const voiceRef = this.recordVoiceMediaRef(raw)
    const refs = [
      ...listValue(contentPayload.media_refs ?? contentPayload.mediaRefs).map(objectValue),
      ...(voiceRef === undefined ? [] : [voiceRef]),
    ].filter(item => Math.trunc(numberValue(item.content_file_role)) !== RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND
      && stringValue(item.file_asset_uid).trim() !== '')
    return [...new Map(refs.map(item => [stringValue(item.file_asset_uid).trim(), item])).values()]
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
    // The deployed Record owner names the per-record projection array `items`.
    // Accept the older `results` draft as a read-only compatibility fallback.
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
      const rawItem = (displayItemsByRecordUid.get(request.recordUid) ?? []).find(raw => {
        return stringValue(objectValue(raw).file_asset_uid).trim() === request.fileAssetUid
      })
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
        mediaRef: this.issueMediaRef(session.userId, {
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

  /**
   * Snapshot-scoped background audio lookup: always bypasses the 1s batch cache and
   * rejects with a non-retryable access error when the record is privacy-locked or omitted.
   */
  async issueSnapshotAudioMedia(
    requests: Array<{ recordUid: string; fileAssetUid: string }>,
    signal?: AbortSignal,
    options?: { cacheKeySuffix?: string },
  ): Promise<Map<string, ArkmeIssuedAudioMedia>> {
    return this.issueSearchAudioMedia(requests, signal, {
      ...options,
      bypassCache: true,
      rejectOnProtected: true,
    })
  }

  async issueSearchAudioMediaRefs(
    requests: Array<{ recordUid: string; fileAssetUid: string }>,
    signal?: AbortSignal,
  ): Promise<Map<string, string>> {
    const media = await this.issueSearchAudioMedia(requests, signal)
    return new Map([...media].map(([key, value]) => [key, value.mediaRef]))
  }

  async issueSearchFileMediaRefs(requests: Array<{ recordUid: string; fileAssetUid: string }>, signal?: AbortSignal): Promise<Map<string, string>> {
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
      refs.set(key, this.issueMediaRef(session.userId, {
        remoteUrl, purpose: 'original', mimeType: stringValue(item.mime_type) || 'application/octet-stream',
        fileName: stringValue(item.file_name) || '文件', size: Math.max(0, numberValue(item.size)),
      }, `search-file\0${key}`))
    }
    return refs
  }

  /** Snapshot membership comes only from its refs; current media is an access-address source. */
  async hydrateRecordSnapshotMediaPage(
    snapshots: Record<string, unknown>[],
    session: ArkmeSessionCredentials,
    chat?: { chatAccessRef?: string; chatSessionUid: string; recordUid: string; recordOwnerUserId: number | string; relationUid: string },
    signal?: AbortSignal,
  ): Promise<unknown[][]> {
    // Team history uses source-bound descriptors. A personal member or file
    // lookup cannot grant historical media, including the author's own files.
    if(chat?.chatAccessRef)return snapshots.map(()=>[])
    const refsBySnapshot = snapshots.map(snapshot => this.recordMediaRefs(snapshot))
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
          chat_session_uid: chat.chatSessionUid, record_uid: chat.recordUid,
          record_owner_user_id: chat.recordOwnerUserId, rel_uid: chat.relationUid,
        }, session, signal))
        if (result.record_uid === chat.recordUid && result.chat_session_uid === chat.chatSessionUid) accept(listValue(result.media_display_items))
      } catch (error) {
        if (signal?.aborted) throw error
      }
      await check()
    }
    // An owner's file lookup is not a substitute for another user's chat authorization.
    if (chat === undefined || String(chat.recordOwnerUserId) === String(session.userId)) {
      const native = refs.filter(ref => ref.legacy_file_ref !== true && !displays.has(stringValue(ref.file_asset_uid)))
      for (let start = 0; start < native.length; start += 50) {
        await check()
        try {
          const assets = await this.queryFileAssets(native.slice(start, start + 50).map(ref => stringValue(ref.file_asset_uid)), signal)
          accept(assets.map(asset => ({ file_asset_uid: asset.fileAssetUid, file_name: asset.fileName,
            mime_type: asset.mimeType, file_kind: asset.fileKind, size: asset.size,
            download_url: asset.downloadUrl, preview_url: asset.previewUrl })))
        } catch (error) {
          if (signal?.aborted) throw error
        }
      }
      const legacy = refs.filter(ref => ref.legacy_file_ref === true && ref.legacy_remote_available === true
        && !displays.has(stringValue(ref.file_asset_uid)))
      if (legacy.length > 0) {
        await check()
        try {
          const client = await this.ossClient(session, signal)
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
  ): Promise<{
      displayItemsByRecordUid: Map<string, unknown[]>
      unavailableRecordUids: Set<string>
    }> {
    const displayItemsByRecordUid = new Map<string, unknown[]>()
    const expectedRecordUids = [...new Set(rawItems.flatMap(raw => {
      const recordUid = this.recordIdentity.recordUid(raw)
      return recordUid !== '' && this.recordMediaRefs(raw).length > 0 ? [recordUid] : []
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

  /** Only the already-authorized received snapshot is used; never hydrate its source IDs. */
  forwardContentBlocks(files: unknown[], viewerUserId: number, options: { longArticle?: boolean; source?: ArkmeChatMediaSource | undefined } = {}): ArkmeContentBlock[] {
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
        // Only item-local aliases are exposed, never source asset IDs.
        ...(options.longArticle ? { inline_alias: /^arkme-asset:media-\d+$/.test(stringValue(file.inline_ref)) ? stringValue(file.inline_ref).slice('arkme-asset:'.length) : `media-${index}` } : {}),
        ...(options.source ? { source_attachment_ref: stringValue(file.source_attachment_ref) } : {}),
        file_name: stringValue(file.name ?? file.file_name ?? file.fileName),
        file_kind: numberValue(file.type ?? file.file_kind ?? file.fileKind),
        mime_type: stringValue(file.mime_type ?? file.mimeType),
        size: numberValue(file.size), sort_order: options.longArticle ? index : numberValue(file.order ?? file.sort_order ?? index),
        duration_sec: numberValue(file.duration_sec ?? file.durationSec) || (numberValue(file.duration_millis ?? file.durationMillis ?? file.duration_ms) / 1_000),
        ...(downloadUrl === undefined ? {} : { download_url: downloadUrl }),
        ...(previewUrl === undefined ? {} : { preview_url: previewUrl }),
      }]
    })
    const blocks = this.richContentBlocks({}, viewerUserId, displayItems, options.source)
    // Aliases only join this snapshot's Markdown to its authorized media. They
    // must not be used as global cache identities across unrelated snapshots.
    return options.longArticle ? blocks.map(block => {
      const alias = displayItems.find(item => item.sort_order === block.sortOrder)?.inline_alias
      return alias === undefined ? block : { ...block, fileAssetUid: alias }
    }) : blocks
  }

  issueImageMediaRef(
    viewerUserId: number,
    descriptor: IssuableMediaDescriptor,
    stableIdentity: string,
  ): string {
    return this.issueMediaRef(viewerUserId, descriptor, stableIdentity)
  }

  favoriteStickerMediaRef(raw: unknown, viewerUserId: number): string | undefined {
    const item = objectValue(raw)
    const remoteUrl = (stringValue(item.preview_url).trim() || stringValue(item.download_url).trim())
    if (remoteUrl === '') return undefined
    const fileAssetUid = stringValue(item.file_asset_uid).trim()
    const fileName = stringValue(item.file_name).trim() || '收藏表情'
    const mimeType = stringValue(item.mime_type).trim() || 'image/*'
    return this.issueMediaRef(viewerUserId, {
      remoteUrl,
      mimeType,
      fileName,
      size: Math.max(0, Math.trunc(numberValue(item.file_size ?? item.size))),
    }, fileAssetUid === '' ? undefined : `favorite-sticker:${fileAssetUid}`)
  }

  private issueMediaRef(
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
      && this.runtime.stateStore?.saveMediaRefRecoveries !== undefined
    if (canPersistRecovery && descriptor.refreshTarget !== undefined) {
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
      if (existingExp !== undefined && existingExp > now + 30_000 && incomingExp !== undefined && incomingExp < existingExp) {
        nextDescriptor = { ...descriptor, remoteUrl: existing.remoteUrl }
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

  /** A current Record version does not imply that every media URL was resolved. */
  recordMediaUnavailable(raw: unknown, blocks: readonly ArkmeContentBlock[], requireComplete = false): boolean {
    // Export must report omitted originals even when visual rich-media rendering is disabled.
    if (!requireComplete && this.runtime.config.richMediaRenderEnabled === false) return false
    const displayed = new Set(blocks.flatMap(block => [block.fileAssetUid, block.dynamicPhoto?.motion?.fileAssetUid]))
    return this.recordMediaRefs(raw).some(ref => !displayed.has(stringValue(ref.file_asset_uid).trim()))
  }

  recordBackgroundSoundRefs(raw: unknown): Record<string, unknown>[] {
    const payload = this.recordContentPayload(raw)
    return listValue(payload.media_refs ?? payload.mediaRefs).map(objectValue)
      .filter(ref => numberValue(ref.content_file_role) === RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND)
  }

  private inferMediaRefreshContext(raw: unknown, viewerUserId: number): ArkmeMediaRefreshContext | undefined {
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
    ).trim() || (typeof this.recordIdentity?.recordUid === 'function' ? this.recordIdentity.recordUid(raw).trim() : '')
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
    source: ArkmeChatMediaSource | undefined, viewerUserId: number, item: Record<string, unknown> | undefined,
    attachmentUid: string, fileName: string, refresh?: ArkmeMediaRefreshContext, options?: { readonly background?: boolean },
  ): string | undefined {
    if (!item || !attachmentUid || item.preview_for_attachment_uid !== attachmentUid || item.mime_type !== 'image/webp') return undefined
    const size = numberValue(item.size)
    if (!Number.isSafeInteger(size) || size <= 0 || size > 512 * 1024) return undefined
    const mimeType = 'image/webp'
    if (!source) {
      const remoteUrl = stringValue(item.download_url ?? item.preview_url).trim()
      if (!remoteUrl) return undefined
      const previewAssetUid = stringValue(item.file_asset_uid).trim()
      return this.issueMediaRef(viewerUserId, {
        remoteUrl, mimeType, fileName, size,
        ...(refresh !== undefined && previewAssetUid !== '' ? { refreshTarget: { ...refresh, fileAssetUid: previewAssetUid, preferPreview: false } } : {}),
      }, `photo-thumbnail:${previewAssetUid}`, undefined, options)
    }
    const attachment = stringValue(item.source_attachment_ref)
    if (!attachment || !source.accessRef || !source.chatSessionUid || !source.relationUid || !source.recordUid
      || !source.recordOwnerUserId || !source.audienceKey || !Number.isSafeInteger(source.version) || source.version < 1) return undefined
    const chatSource = {
      access_ref: source.accessRef, chat_session_uid: source.chatSessionUid, relation_uid: source.relationUid,
      record_owner_user_id: source.recordOwnerUserId, record_uid: source.recordUid, version: source.version, attachment,
    }
    const identity = JSON.stringify(['source-thumbnail', source.audienceKey, source.relationUid, source.recordUid, source.version, attachment])
    return this.issueMediaRef(viewerUserId, { chatSource, sourceBound: true, purpose: 'thumbnail', mimeType, fileName, size }, identity, undefined, options)
  }

  richContentBlocks(raw: unknown, viewerUserId: number, hydratedDisplayItems: unknown[] = [], source?: ArkmeChatMediaSource, refresh?: ArkmeMediaRefreshContext, options?: { readonly background?: boolean }): ArkmeContentBlock[] {
    if (this.runtime.config.richMediaRenderEnabled === false) return []
    const refreshContext = source !== undefined ? undefined : (refresh ?? this.inferMediaRefreshContext(raw, viewerUserId))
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
    // Pending slots are metadata, never a download grant or an asset-query key.
    candidates.push(...listValue(contentPayload.media_refs).map(objectValue).filter(ref =>
      ['pending', 'failed'].includes(stringValue(objectValue(ref.upload).state)) && !stringValue(ref.file_asset_uid)))
    const projected = candidates.filter(item => {
      // content_file_role=4 is ambient background sound captured while writing a record.
      // It is author-only record metadata, not an attachment that belongs in a chat bubble.
      return Math.trunc(numberValue(item.content_file_role)) !== RECORD_CONTENT_FILE_ROLE_BACKGROUND_SOUND
    }).flatMap((item, index): ArkmeContentBlock[] => {
      const fileAssetUid = stringValue(item.file_asset_uid).trim()
      const fileName = stringValue(item.file_name).trim() || `附件-${String(index + 1)}`
      const upload = objectValue(item.upload)
      const width = numberValue(upload.width), height = numberValue(upload.height)
      const inlinePhotoPreview = stringValue(upload.inline_preview)
      const photoPresentation = [width, height].every(value => Number.isInteger(value) && value > 0 && value <= 65535)
        ? { imageDimensions: { width, height }, ...(inlinePhotoPreview.length <= 2048 && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(inlinePhotoPreview) ? { inlinePhotoPreview } : {}) }
        : {}
      if (['pending', 'failed'].includes(stringValue(upload.state)) && stringValue(upload.attachment_uid)) {
        return [{ kind: this.mediaKind(numberValue(upload.kind), arkmeNormalizedFileMimeType(stringValue(item.mime_type), fileName), fileName),
          ...photoPresentation, mediaRef: '', attachmentUid: stringValue(upload.attachment_uid), attachmentState: upload.state as 'pending' | 'failed',
          fileName, mimeType: arkmeNormalizedFileMimeType(stringValue(item.mime_type), fileName), size: Math.max(0, numberValue(upload.size)), sortOrder: numberValue(item.sort_order ?? index) }]
      }
      const fileKind = Math.trunc(numberValue(item.file_kind))
      const declaredMimeType = stringValue(item.mime_type).trim().toLowerCase()
      const mimeType = arkmeNormalizedFileMimeType(declaredMimeType, fileName)
      const kind = this.mediaKind(fileKind, mimeType, fileName)
      const thumbnailRef = kind === 'image'
        ? this.issuePhotoThumbnail(source, viewerUserId, displayByAsset.get(stringValue(upload.preview_asset_uid)), stringValue(upload.attachment_uid), fileName, refreshContext, options)
        : undefined
      const parsedRenderRole = [1, 3].includes(Math.trunc(numberValue(item.render_role)))
        ? Math.trunc(numberValue(item.render_role)) as 1 | 3
        : undefined
      const stickerMeta = parsedRenderRole === 3 ? normalizeStickerMeta(item.sticker_meta ?? item.stickerMeta) : undefined
      const resolvedDurationSec = numberValue(item.duration_sec ?? item.durationSec)
        || (numberValue(item.duration_millis ?? item.durationMillis ?? item.duration_ms) / 1_000)
      if(source) {
        const attachment=stringValue(item.source_attachment_ref)
        if(!attachment||!source.accessRef||!source.chatSessionUid||!source.relationUid||!source.recordUid||!source.recordOwnerUserId||source.version<1||!Number.isSafeInteger(source.version)||!source.audienceKey)return []
        const chatSource={access_ref:source.accessRef,chat_session_uid:source.chatSessionUid,relation_uid:source.relationUid,record_owner_user_id:source.recordOwnerUserId,record_uid:source.recordUid,version:source.version,attachment}
        const stableIdentity=JSON.stringify(['source-media',source.audienceKey,source.relationUid,source.recordUid,source.version,attachment])
        const ref=this.issueMediaRef(viewerUserId,{chatSource,sourceBound:true,purpose:'original',mimeType,fileName,size:Math.max(0,Math.trunc(numberValue(item.size)))},stableIdentity)
        return [{kind,...(kind === 'image' ? photoPresentation : {}),...(thumbnailRef ? { thumbnailRef } : {}),mediaRef:ref,originalRef:ref,...(stringValue(upload.attachment_uid)===''?{}:{attachmentUid:stringValue(upload.attachment_uid)}),...(fileAssetUid?{fileAssetUid}:{}),fileName,mimeType,size:Math.max(0,Math.trunc(numberValue(item.size))),sortOrder:Math.trunc(numberValue(item.sort_order??index)),...(resolvedDurationSec>0?{durationSec:resolvedDurationSec}:{}),...(parsedRenderRole === undefined ? {} : { renderRole: parsedRenderRole }),...(stickerMeta === undefined ? {} : { stickerMeta })}]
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
      const originalRef = originalUrl === '' ? undefined : this.issueMediaRef(viewerUserId, {
        remoteUrl: originalUrl, purpose: 'original', mimeType, fileName, size: Math.max(0, Math.trunc(numberValue(item.size))),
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
            const ref = this.issueMediaRef(viewerUserId, {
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
        const posterUrl = trustedVariantRef(rawVariants.poster_url ?? rawVariants.posterUrl, 'poster', 'image/jpeg')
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
        mediaRef: this.issueMediaRef(viewerUserId, {
          remoteUrl, mimeType, fileName, size: Math.max(0, Math.trunc(numberValue(item.size))),
          ...(displayRefreshTarget === undefined ? {} : { refreshTarget: displayRefreshTarget }),
        }, fileAssetUid === '' ? undefined : kind === 'image' ? fileAssetUid : kind === 'video' ? `video\0${fileAssetUid}` : undefined,
        // Refresh the grant in place so timeline refreshes do not restart video decoding.
        // Preserve the existing video lifetime despite now having a stable identity.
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
      cover.dynamicPhoto = { logicalUid: group.logicalUid,
        ...(group.motion === undefined ? {} : { motionFileAssetUid: stringValue(group.motion.file_asset_uid) }),
        ...(motion?.kind === 'video' ? { motion: { ...motion, kind: 'video' } } : {}) }
    }
    const motionAssets = new Set(candidates.filter(isRecordDynamicPhotoMotion).map(item => stringValue(item.file_asset_uid)))
    return projected.filter(block => !motionAssets.has(block.fileAssetUid ?? '')).sort((left, right) => left.sortOrder - right.sortOrder)
  }

  private async ossClient(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<OssDefault> {
    const cacheKey = `${String(session.userId)}:${session.refreshToken}`
    const now = Date.now()
    const cached = this.ossCredentialCache.get(cacheKey)
    if (cached !== undefined && cached.expiresAtMillis > now && cached.client !== undefined) {
      return cached.client
    }
    const generation = this.imageGeneration
    const [credentials, OSS] = await Promise.all([
      this.ossCredentials(session, signal),
      loadOssConstructor(),
    ])
    signal?.throwIfAborted()
    const refreshedEntry = this.ossCredentialCache.get(cacheKey)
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
    if (generation === this.imageGeneration && refreshedEntry !== undefined && refreshedEntry.credentials === credentials) {
      refreshedEntry.client = client
    }
    return client
  }

  private async ossCredentials(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeOssCredentials> {
    const cacheKey = `${String(session.userId)}:${session.refreshToken}`
    const now = Date.now()
    const cached = this.ossCredentialCache.get(cacheKey)
    if (cached !== undefined && cached.expiresAtMillis > now) return cached.credentials
    let pending = this.ossCredentialInFlight.get(cacheKey)
    if (pending === undefined) {
      const generation = this.imageGeneration
      pending = (async () => {
        const credentials = await this.runtime.authenticatedAuthGet<Record<string, unknown>>(
          `/api/v1/synch/get/sts-credentials?md_5_user_id=${encodeURIComponent(md5Text(String(session.userId)))}`,
          session,
          undefined,
        )
        const normalized = {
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
        if (generation === this.imageGeneration && remaining > safetyMargin) {
          this.ossCredentialCache.set(cacheKey, {
            credentials: normalized,
            expiresAtMillis: parsedExpiry - safetyMargin,
          })
          while (this.ossCredentialCache.size > 16) {
            const oldest = this.ossCredentialCache.keys().next().value as string | undefined
            if (oldest === undefined) break
            this.ossCredentialCache.delete(oldest)
          }
        }
        return normalized
      })().finally(() => {
        if (this.ossCredentialInFlight.get(cacheKey) === pending) {
          this.ossCredentialInFlight.delete(cacheKey)
        }
      })
      this.ossCredentialInFlight.set(cacheKey, pending)
    }
    return await waitForSharedRequest(pending, signal)
  }

  private async audioOssCredentials(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeOssCredentials> {
    const credentials = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/get-sts-token', {}, session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    const normalized = {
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

  async downloadSignedImage(
    signedUrl: URL,
    byteLimit: number,
    signal?: AbortSignal,
    scope = 'public',
  ): Promise<ArkmeImageBytes> {
    return await this.runtime.requestCoordinator.run({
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
    const timeoutMs = Math.min(this.runtime.config.requestTimeoutMs, 15_000)
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await this.fetchWithSafeCdnRedirect(signedUrl, {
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
