import { arkmeEmojiTokenSafePrefix, arkmeHasKnownEmojiToken } from './arkme-emoji-text.js'
import { callRecordConversationPreview } from './call-record-presentation.js'
import { arkmeMediaKind } from './file-transfer-contract.js'
import { arkmeArticleImageReference, arkmeMarkdownTree, arkmeRecordTextFormat } from './markdown.js'
import { isPublicRecordUid, isReservedTopLevelPathSegment } from './share-link-preview.js'
import { stripStickerWorkshopJobMarkers } from './sticker-pack-contract.js'
import type { TeamConversation } from './team-app-contract.js'
import type { ArkmeTimelineItem } from './types.js'

export const ARKME_PROTECTED_MESSAGE_PREVIEW = '已隐藏'
export const ARKME_UNAVAILABLE_MESSAGE_PREVIEW = '内容暂不可用'
export const ARKME_MISSING_MESSAGE_PREVIEW = '消息已删除'
export const ARKME_RECALLED_MESSAGE_PREVIEW = '此消息已撤回'
export const ARKME_SELF_RECALLED_MESSAGE_PREVIEW = '我撤回了一条消息'
export const ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW = '对方撤回了一条消息'
export const ARKME_REVALIDATING_MESSAGE_PREVIEW = '正在确认…'
export const ARKME_UNRECOGNIZED_MESSAGE_PREVIEW = '[消息类型未识别]'
export const ARKME_EMPTY_GROUP_PREVIEW = '已创建群聊'
export const ARKME_EMPTY_DIRECT_PREVIEW = '暂无消息'
export const ARKME_EMPTY_SELF_PREVIEW = '暂无快记'
export const ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS = 300

export type ArkmeLatestPreviewState = 'has_preview' | 'confirmed_empty' | 'scan_exhausted'

export interface ArkmeResolvedPreview {
  text: string
  isMuted: boolean
}

export interface ArkmeRecallPolicyPreviewInfo {
  mode: string
  title: string
}

const MUTED_FALLBACK_TEXTS = new Set([
  ARKME_UNRECOGNIZED_MESSAGE_PREVIEW,
  ARKME_PROTECTED_MESSAGE_PREVIEW,
  ARKME_UNAVAILABLE_MESSAGE_PREVIEW,
  ARKME_MISSING_MESSAGE_PREVIEW,
  ARKME_RECALLED_MESSAGE_PREVIEW,
  ARKME_SELF_RECALLED_MESSAGE_PREVIEW,
  ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW,
  ARKME_REVALIDATING_MESSAGE_PREVIEW,
  ARKME_EMPTY_GROUP_PREVIEW,
  ARKME_EMPTY_DIRECT_PREVIEW,
  ARKME_EMPTY_SELF_PREVIEW,
  '尚未发送消息',
  '你发起了撤回规则修改',
  '对方请求修改撤回规则',
  '你拒绝了撤回规则修改',
  '对方拒绝了撤回规则修改',
  '撤回规则已更新',
])

const BACKGROUND_AUDIO_ROLES = new Set([
  'backgroundsound',
  'background_sound',
  'background-sound',
  'background_audio',
  'background-audio',
  'backgroundaudio',
])

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'amr', 'wma', 'aiff', 'caf', 'oga', 'weba', 'silk',
])

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'mov', 'webm', 'ogv', 'mkv', 'avi', 'mpg', 'mpeg', '3gp', '3g2', 'flv', 'wmv',
])

const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'heic', 'heif', 'svg', 'tif', 'tiff', 'ico',
])

const ARKME_SHARE_HOSTS = new Set([
  'jiwo.cc', 'www.jiwo.cc', 'app.jiwo.cc',
  'jotmo.cc', 'www.jotmo.cc', 'app.jotmo.cc',
  'arkme.ai', 'www.arkme.ai', 'app.arkme.ai',
  'jotmo-app.senguo.me', 'app-test.arkme.ai',
])

const SHARE_BOILERPLATE_REGEXES = [
  /^分享了[^\s「『]{0,8}[「『]([^」』]+)[」』]$/u,
  /^加入[「『]([^」』]+)[」』](?:一起记录吧)?$/u,
  /^邀请你一起玩[「『]([^」』]+)[」』](?:（[^）]*）|\([^)]*\))?$/u,
] as const

const PLAIN_SHARE_BOILERPLATES = new Set([
  '分享了小程序', '分享了小程序房间', '分享了联机房间', '分享了扩展', '分享了插件',
  '分享了外观主题', '分享了聊天主题', '分享了主题', '分享了音乐', '分享了视频',
  '分享了表情包', '分享了通话详情', '分享了通话邀请', '分享了快记',
  '分享了群聊邀请', '分享了个人名片', '分享了个人世界',
  '邀请你加入群聊', '邀请你通话', '邀请你一起玩', '邀请你成为好友',
])

const OFFLINE_MINIAPP_TAG_REGEX = /(?:^|\s)#miniapp(?:\s+[「『]([^」』]+)[」』](?:\s*\([^)\n]+\))?|\s*\([^)\n]+\))/giu
const MARKDOWN_LINK_REGEX = /\[([^\]]*)\]\(((?:https?:\/\/|(?:arkme(?:-[A-Za-z0-9+.-]+)?|jotmo):\/\/)[^)\s]+)\)/giu
const BARE_URI_REGEX = /(?<![A-Za-z0-9+.-])(?:https?:\/\/|(?:arkme(?:-[A-Za-z0-9+.-]+)?|jotmo):\/\/)[^\s<>"'`()（）【】[\]，。！？；：、“”‘’]+/giu
const SHORT_SHARE_PATH_REGEX = /^\/s\/[A-Za-z0-9]{16}$/u
const PROFILE_HANDLE_REGEX = /^[A-Za-z0-9_-]{3,64}$/u
const WORLD_HANDLE_REGEX = /^[A-Za-z][A-Za-z0-9_-]{4,31}$/u

// Strips Unicode Format (Cf) and Control (Cc) chars plus blank fillers while preserving ZWJ (\u200D)
// and emoji/text variation selectors (\uFE0E, \uFE0F) as well as ordinary whitespace (which is compacted later).
const INVISIBLE_FORMAT_CHAR_REGEX = /(?:(?![\u200D\uFE0E\uFE0F])[\p{Cf}\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180E\u2800\u3164\uFFA0\uFFFC]|(?![\t\n\v\f\r])\p{Cc})/gu
const ONLY_BLANK_OR_JOINER_REGEX = /^[\s\u200D\uFE0E\uFE0F]*$/u

const RECALL_POLICY_MODE_TITLES: Readonly<Record<string, string>> = {
  unread_or_10m: '默认规则',
  '2m': '限时2分钟',
  disabled: '禁止撤回',
}

type PreviewSegment =
  | { kind: 'tag'; value: string }
  | { kind: 'literal'; value: string }

function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
      } catch {
        return {}
      }
    }
    return {}
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function rawString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function integer(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return undefined
}

function fileExtension(fileName: string): string {
  const match = /\.([A-Za-z0-9]+)$/u.exec(fileName.trim())
  return match?.[1]?.toLowerCase() ?? ''
}

export function isArkmeMutedPreviewText(rawText: string | undefined): boolean {
  const trimmed = rawText?.trim() ?? ''
  if (trimmed === '') return false
  if (MUTED_FALLBACK_TEXTS.has(trimmed)) return true
  if (trimmed.endsWith('撤回了一条消息') || trimmed.startsWith('撤回规则已更新')) return true
  return false
}

export function formatRecallPolicyModeTitle(mode: string | undefined): string {
  const normalized = mode?.trim().toLowerCase() ?? ''
  return RECALL_POLICY_MODE_TITLES[normalized] ?? ''
}

export function formatRecallPolicyUpdatedPreview(mode: string | undefined): string {
  const title = formatRecallPolicyModeTitle(mode)
  return title ? `撤回规则已更新为“${title}”` : '撤回规则已更新'
}

export function normalizeLatestPreviewState(value: unknown): ArkmeLatestPreviewState | undefined {
  const normalized = trimmedString(value).toLowerCase()
  if (normalized === 'has_preview' || normalized === 'confirmed_empty' || normalized === 'scan_exhausted') {
    return normalized
  }
  return undefined
}

export function stripInvisiblePreviewChars(raw: string): string {
  if (raw === '') return ''
  return raw.replace(INVISIBLE_FORMAT_CHAR_REGEX, '')
}

export function compactVisiblePreviewText(raw: string): string {
  if (raw === '') return ''
  const cleaned = stripInvisiblePreviewChars(raw)
  const compacted = cleaned.replace(/\s+/gu, ' ').trim()
  if (compacted === '' || ONLY_BLANK_OR_JOINER_REGEX.test(compacted)) return ''
  return compacted
}

export function combineMediaPreviewPrefix(marker: string, body: string): string {
  const cleanMarker = marker.trim()
  const cleanBody = body.trim()
  if (cleanMarker === '') return cleanBody
  if (cleanBody === '') return cleanMarker
  if (cleanBody.startsWith(cleanMarker)) return cleanBody
  return `${cleanMarker} ${cleanBody}`
}

export function isPrivacyLockedChatBundle(bundle: Record<string, unknown>): boolean {
  if (bundle.privacy_locked === true || bundle.is_privacy_locked === true) return true
  const policy = object(bundle.current_policy)
  const policyPrivacy = integer(policy.privacy_state ?? policy.privacyState)
  if (policyPrivacy !== undefined && policyPrivacy !== 1) return true
  const session = object(bundle.session)
  const sessionPrivacy = integer(session.privacy_state ?? session.privacyState)
  if (sessionPrivacy !== undefined && sessionPrivacy !== 1) return true
  return false
}

/**
 * Resolves explicit privacy lock state from a Chat bundle without guessing on sparse payloads:
 * - `true`: explicitly privacy-locked (`privacy_locked === true` or `privacy_state !== 1`)
 * - `false`: explicitly unlocked (`privacy_locked === false` or `privacy_state === 1`)
 * - `undefined`: bundle carries no explicit privacy signal
 */
export function resolveChatBundlePrivacyLocked(bundle: Record<string, unknown>): boolean | undefined {
  if (isPrivacyLockedChatBundle(bundle)) return true
  if (bundle.privacy_locked === false || bundle.is_privacy_locked === false) return false
  const policy = object(bundle.current_policy)
  const policyPrivacy = integer(policy.privacy_state ?? policy.privacyState)
  if (policyPrivacy === 1) return false
  const session = object(bundle.session)
  const sessionPrivacy = integer(session.privacy_state ?? session.privacyState)
  if (sessionPrivacy === 1) return false
  return undefined
}

export function collectPreviewLayers(raw: unknown): Record<string, unknown>[] {
  const root = object(raw)
  if (Object.keys(root).length === 0) return []
  const layers: Record<string, unknown>[] = []
  const seen = new Set<Record<string, unknown>>()
  const queue: Array<{ value: Record<string, unknown>; depth: number }> = [{ value: root, depth: 0 }]
  while (queue.length > 0) {
    const next = queue.shift()!
    if (seen.has(next.value)) continue
    seen.add(next.value)
    layers.push(next.value)
    if (next.depth >= 6) continue
    for (const key of [
      'record', 'payload', 'record_payload', 'recordPayload',
      'content_payload', 'contentPayload', 'render_content_payload', 'renderContentPayload',
      'record_core',
    ]) {
      const child = object(next.value[key])
      if (Object.keys(child).length > 0) queue.push({ value: child, depth: next.depth + 1 })
    }
  }
  return layers
}

export function isProtectedRecordContent(raw: unknown): boolean {
  const layers = collectPreviewLayers(raw)
  return layers.some(layer => {
    if (integer(layer.content_access_state ?? layer.contentAccessState) === 2) return true
    if (integer(layer.status) === 4) return true
    return trimmedString(layer.status).toLowerCase() === 'protected'
  })
}

function hasMeaningfulValue(value: unknown, depth = 0): boolean {
  if (depth > 4 || value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.some(item => hasMeaningfulValue(item, depth + 1))
  if (typeof value === 'object') {
    const entries = Object.values(value as Record<string, unknown>)
    return entries.length > 0 && entries.some(item => hasMeaningfulValue(item, depth + 1))
  }
  return false
}

export function isPresentVoiceValue(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.length > 0 && hasMeaningfulValue(value)
  return Object.keys(value).length > 0 && hasMeaningfulValue(value)
}

function isNonBodyMediaItem(item: Record<string, unknown>): boolean {
  if (item.is_delete === true || item.isDelete === true) return true
  const contentRole = integer(item.content_file_role ?? item.contentFileRole)
  const bindingType = integer(item.binding_type ?? item.bindingType)
  if (contentRole === 4 || bindingType === 4) return true
  const renderRole = integer(item.render_role ?? item.renderRole)
  if (renderRole === 4) return true
  const attachmentRole = trimmedString(item.attachment_role ?? item.attachmentRole).toLowerCase()
  if (BACKGROUND_AUDIO_ROLES.has(attachmentRole)) return true
  if (trimmedString(item.preview_for_attachment_uid ?? item.previewForAttachmentUid) !== '') return true
  const dynamicPhoto = object(item.dynamic_photo ?? item.dynamicPhoto)
  const dynamicRole = trimmedString(dynamicPhoto.role).toLowerCase()
  if (dynamicRole === 'motion') return true
  if (renderRole === 2 && dynamicRole !== 'cover') return true
  const fileType = integer(item.file_type ?? item.fileType ?? item.type)
  if ((contentRole === undefined || contentRole === 0) && (bindingType === undefined || bindingType === 0) && fileType === 5) {
    return true
  }
  const upload = object(item.upload)
  if (integer(upload.kind) === 5 || trimmedString(upload.kind).toLowerCase() === 'backgroundsound') return true
  return false
}

function isStickerMediaItem(item: Record<string, unknown>): boolean {
  return integer(item.render_role ?? item.renderRole) === 3
    || trimmedString(item.render_kind ?? item.renderKind).toLowerCase() === 'sticker'
}

function classifyMediaItem(
  item: Record<string, unknown>,
  templateKind: number | undefined,
  fromVoiceList: boolean,
): 'image' | 'video' | 'voice' | 'file' | 'unknown' {
  const dynamicPhoto = object(item.dynamic_photo ?? item.dynamicPhoto)
  const dynamicRole = trimmedString(dynamicPhoto.role).toLowerCase()
  if (dynamicRole === 'cover') return 'image'

  const fileType = integer(item.file_type ?? item.fileType ?? item.type)
  const fileKind = integer(item.file_kind ?? item.fileKind)
  const contentRole = integer(item.content_file_role ?? item.contentFileRole)
  const bindingType = integer(item.binding_type ?? item.bindingType)
  const attachmentRole = trimmedString(item.attachment_role ?? item.attachmentRole).toLowerCase()
  const mimeType = trimmedString(item.mime_type ?? item.mimeType).toLowerCase()
  const fileName = trimmedString(item.file_name ?? item.fileName ?? item.filename)
  const ext = fileExtension(fileName)

  const isAudioByMetadata = fileKind === 2
    || mimeType.startsWith('audio/')
    || AUDIO_EXTENSIONS.has(ext)

  const isExplicitOrdinaryAudio = isAudioByMetadata && (
    fileType === 6
    || contentRole === 1
    || bindingType === 1
    || fileKind === 4
    || (!fromVoiceList && (fileType === undefined || fileType === 0) && contentRole !== 3 && bindingType !== 3 && attachmentRole !== 'voice' && templateKind !== 3 && templateKind !== 4)
  )

  const isExplicitVoice = !isExplicitOrdinaryAudio && (
    fromVoiceList
    || fileType === 2
    || contentRole === 3
    || bindingType === 3
    || attachmentRole === 'voice'
  )

  if (isExplicitOrdinaryAudio) return 'file'
  if (isExplicitVoice) return 'voice'
  if (fileType === 6) return 'file'
  if (fileType === 3) return 'video'
  if (fileType === 1 || fileType === 4) return 'image'

  const detectedKind = arkmeMediaKind(mimeType, fileName)
  if (detectedKind === 'image') return 'image'
  if (detectedKind === 'video') return 'video'
  if (detectedKind === 'audio') {
    return (contentRole === 1 || bindingType === 1 || fileKind === 4 || (templateKind !== 3 && templateKind !== 4))
      ? 'file'
      : 'voice'
  }
  if (mimeType.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (mimeType.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) return 'video'

  if (fileKind === 4) return 'file'
  if (fileKind === 3) return 'video'
  if (fileKind === 1) return 'image'
  if (fileKind === 2) return 'voice'

  const upload = object(item.upload)
  const uploadKind = integer(upload.kind)
  if (uploadKind === 1) return 'image'
  if (uploadKind === 3) return 'video'
  if (uploadKind === 4) return 'file'

  const durationSec = integer(item.duration_sec ?? item.durationSec)
  if (durationSec !== undefined && durationSec > 0) return 'video'
  if (fileName !== '' || mimeType !== '') return 'file'
  return 'unknown'
}

function resolveMediaMarker(
  layers: readonly Record<string, unknown>[],
  templateKind: number | undefined,
  includeSticker: boolean,
): string {
  const displayItems = layers.flatMap(layer => [
    ...list(layer.media_display_items),
    ...list(layer.mediaDisplayItems),
  ]).map(object).filter(item => Object.keys(item).length > 0)

  const displayByAsset = new Map<string, Record<string, unknown>>()
  for (const item of displayItems) {
    const assetUid = trimmedString(item.file_asset_uid ?? item.fileAssetUid)
    if (assetUid !== '') displayByAsset.set(assetUid, item)
  }

  const refItems = layers.flatMap(layer => [
    ...list(layer.media_refs),
    ...list(layer.mediaRefs),
    ...list(layer.local_mirror_media_refs),
  ]).map(object).filter(item => Object.keys(item).length > 0)

  const extraItems = layers.flatMap(layer => [
    ...list(layer.attachments),
    ...list(layer.media_ls),
    ...list(layer.record_file_ls),
    ...list(layer.legacy_file_refs),
    ...list(layer.legacyFileRefs),
    ...list(layer.files),
  ]).map(object).filter(item => Object.keys(item).length > 0)

  const voiceListItems = layers.flatMap(layer => list(layer.voice_attachments))
    .map(object)
    .filter(item => Object.keys(item).length > 0)

  const mergedRefs: Record<string, unknown>[] = []
  const matchedDisplayAssets = new Set<string>()
  for (const ref of refItems) {
    const assetUid = trimmedString(ref.file_asset_uid ?? ref.fileAssetUid)
    const matched = assetUid !== '' ? displayByAsset.get(assetUid) : undefined
    if (matched !== undefined) {
      matchedDisplayAssets.add(assetUid)
      mergedRefs.push({ ...matched, ...ref })
    } else {
      mergedRefs.push(ref)
    }
  }
  const unmatchedDisplay = displayItems.filter(item => {
    const assetUid = trimmedString(item.file_asset_uid ?? item.fileAssetUid)
    return assetUid === '' || !matchedDisplayAssets.has(assetUid)
  })
  const allMedia = [...mergedRefs, ...unmatchedDisplay, ...extraItems]

  let hasFile = false
  let hasVideo = false
  let hasImage = false
  let hasVoice = false
  let hasSticker = false
  let hasUnknown = false

  if (includeSticker) {
    hasSticker = layers.some(layer =>
      trimmedString(layer.render_kind ?? layer.renderKind).toLowerCase() === 'sticker'
      || hasMeaningfulValue(layer.sticker),
    )
  }

  if (layers.some(layer => isPresentVoiceValue(layer.voice) || isPresentVoiceValue(layer.local_mirror_voice_ref))) {
    hasVoice = true
  }

  for (const item of allMedia) {
    if (isNonBodyMediaItem(item)) continue
    if (isStickerMediaItem(item)) {
      if (includeSticker) hasSticker = true
      continue
    }
    const kind = classifyMediaItem(item, templateKind, false)
    if (kind === 'file') hasFile = true
    else if (kind === 'video') hasVideo = true
    else if (kind === 'image') hasImage = true
    else if (kind === 'voice') hasVoice = true
    else hasUnknown = true
  }

  for (const item of voiceListItems) {
    if (isNonBodyMediaItem(item)) continue
    hasVoice = true
  }

  if (hasFile) return '[文件]'
  if (hasImage && hasVideo) return '[图片] [视频]'
  if (hasVideo) return '[视频]'
  if (hasImage) return '[图片]'
  if (hasVoice) return '[语音]'
  if (hasUnknown) return '[附件]'
  if (includeSticker && hasSticker) return '[表情]'
  return ''
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&apos;|&#39;|&#x27;/giu, '\'')
    .replace(/&#(\d+);/gu, (_, code: string) => {
      const value = Number(code)
      return Number.isSafeInteger(value) && value > 0 && value <= 0x10FFFF ? String.fromCodePoint(value) : _
    })
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => {
      const value = Number.parseInt(hex, 16)
      return Number.isSafeInteger(value) && value > 0 && value <= 0x10FFFF ? String.fromCodePoint(value) : _
    })
    .replace(/&amp;/giu, '&')
}

export function formatImportedWeChatAppMsg(raw: string): string | undefined {
  if (!/<appmsg\b/iu.test(raw)) return undefined
  const xmlValue = (tag: string): string => {
    const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'iu').exec(raw)
    if (!match?.[1]) return ''
    const inner = match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/giu, '$1')
    return compactVisiblePreviewText(decodeXmlEntities(inner))
  }
  const labeled = (tag: string, detail: string): string => (detail ? `${tag} ${detail}` : tag)
  const msgType = xmlValue('type')
  const title = xmlValue('title')
  switch (msgType) {
    case '33':
    case '36':
      return labeled('[小程序]', title)
    case '6':
      return labeled('[文件]', title || xmlValue('filename'))
    case '19':
      return labeled('[聊天记录]', title)
    case '5':
    case '49':
      return labeled('[链接]', title)
    case '57':
      return title || '[引用]'
    case '2000':
      return labeled('[转账]', title === '微信转账' ? '' : title)
    case '2001':
      return labeled('[红包]', title || xmlValue('sendertitle') || xmlValue('receivertitle'))
    case '51':
      return labeled('[视频号]', title || xmlValue('desc') || xmlValue('nickname'))
    case '3':
    case '76':
      return labeled('[音乐]', title)
    case '87':
      return labeled('[群公告]', xmlValue('textannouncement') || title)
    case '17':
      return labeled('[位置共享]', title)
    default:
      if (title) return title
      return xmlValue('url') ? '[链接]' : '[卡片]'
  }
}

function classifyJumpAction(actionType: string): string {
  switch (actionType.trim().toLowerCase()) {
    case 'openminiapproom': return '[小程序房间]'
    case 'openminiapp': return '[小程序]'
    case 'openvoiceprintinvite': return '[声纹邀请]'
    case 'openmusicwork': return '[音乐]'
    case 'openvideowork': return '[视频]'
    case 'openmessagecopylink':
    case 'jumptorecord': return '[快记]'
    case 'openstickerpack': return '[表情包]'
    case 'joinsharedtopic':
    case 'jumptotopic': return '[群聊邀请]'
    case 'startsharedcall': return '[通话邀请]'
    case 'opencalldetailshare': return '[通话分享]'
    case 'openautostickerinvite': return '[自动贴图邀请]'
    case 'jumptopersonalprofile': return '[个人名片]'
    case 'jumptolocationshare': return '[位置]'
    default: return '[卡片]'
  }
}

export function classifyInternalOrShareURL(rawURL: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(rawURL)
  } catch {
    return undefined
  }
  const scheme = parsed.protocol.replace(/:$/u, '').toLowerCase()
  const host = parsed.hostname.toLowerCase()
  let normalizedPath = parsed.pathname || '/'
  if (normalizedPath.startsWith('/app/')) normalizedPath = `/${normalizedPath.slice(5)}`
  else if (normalizedPath.startsWith('/jotmo/')) normalizedPath = `/${normalizedPath.slice(7)}`
  while (normalizedPath.length > 1 && normalizedPath.endsWith('/')) {
    normalizedPath = normalizedPath.slice(0, -1)
  }
  const fragment = parsed.hash.replace(/^#/u, '').toLowerCase()
  const queryValue = (key: string): string => {
    const target = key.toLowerCase()
    for (const [k, v] of parsed.searchParams.entries()) {
      if (k.toLowerCase() === target) return v
    }
    return ''
  }

  if (scheme === 'arkme') {
    if (host === 'sticker-workshop') return '[表情制作]'
    if (host === 'music-work') return '[音乐]'
    if (host === 'video-work') return '[视频]'
    if (host === 'video-storyboard') return '[AI创作]'
    if (host === 'model-hub') return '[AI创作]'
    if (host === 'extensions') return fragment === 'miniapp' ? '[小程序]' : '[扩展]'
    if (host === 'action') return classifyJumpAction(queryValue('type'))
    return '[卡片]'
  }
  if (scheme === 'arkme-miniapp') return '[小程序]'
  if (scheme === 'arkme-sticker-pack') return '[表情包]'
  if (scheme === 'arkme-theme') return '[主题]'
  if (scheme === 'arkme-music') return '[音乐]'
  if (scheme.startsWith('arkme-')) {
    if (host === 'extensions') return fragment === 'miniapp' ? '[小程序]' : '[扩展]'
    if (host === 'action') return classifyJumpAction(queryValue('type'))
    return '[卡片]'
  }
  if (scheme === 'jotmo') {
    if (host === 'personal-profile') return '[个人名片]'
    if (host === 'arrangement') return '[日程]'
    if (host === 'audio') return '[录音]'
    if (host === 'thought') return '[想法]'
    if (host === 'content-card') return '[卡片]'
    return classifyJumpAction(queryValue('type'))
  }

  if ((scheme !== 'https' && scheme !== 'http') || !ARKME_SHARE_HOSTS.has(host)) return undefined

  if (normalizedPath.startsWith('/share/miniapp-room/')) return '[小程序房间]'
  if (normalizedPath.startsWith('/share/extension/extshare_')) {
    return fragment === 'miniapp' ? '[小程序]' : '[扩展]'
  }
  if (
    normalizedPath.includes('/sticker-pack/')
    || normalizedPath.includes('/sticker-packs/')
    || queryValue('pack_id') !== ''
    || queryValue('packid') !== ''
  ) {
    return '[表情包]'
  }
  if (SHORT_SHARE_PATH_REGEX.test(normalizedPath)) {
    return fragment === 'theme' ? '[主题]' : '[快记]'
  }
  if (normalizedPath.startsWith('/share/music/')) return '[音乐]'
  if (normalizedPath.startsWith('/share/video/')) return '[视频]'
  if (normalizedPath.startsWith('/share/group/')) return '[群聊邀请]'
  if (normalizedPath.startsWith('/share/world/')) return '[个人世界]'
  if (normalizedPath.startsWith('/share/record/')) return '[公开快记]'
  if (normalizedPath === '/world' && fragment === '') return '[世界]'
  if (normalizedPath.startsWith('/p/') && parsed.search === '' && fragment === '') {
    const rawUid = normalizedPath.slice('/p/'.length)
    if (!rawUid.includes('/') && rawUid !== '') {
      try {
        if (isPublicRecordUid(decodeURIComponent(rawUid))) return '[公开快记]'
      } catch { /* Invalid path encoding is not a public Record identity. */ }
    }
  }
  if (normalizedPath === '/jump') return classifyJumpAction(queryValue('type'))
  const directAction = normalizedPath.slice(1).toLowerCase()
  if (directAction === 'openvideowork') return '[视频]'
  if (directAction === 'openmusicwork') return '[音乐]'
  if (directAction === 'openminiapproom') return '[小程序房间]'
  if (normalizedPath.startsWith('/share/topic/')) return '[群聊邀请]'
  if (normalizedPath.startsWith('/share/call/')) return '[通话分享]'
  if (normalizedPath === '/share-call') return '[通话邀请]'
  if (normalizedPath === '/v' || normalizedPath === '/voiceprint/invite') return '[声纹邀请]'
  if (normalizedPath.startsWith('/i/') && normalizedPath.length > 3) return '[好友邀请]'
  if (normalizedPath === '/auto-sticker/invite') return '[自动贴图邀请]'
  if (normalizedPath.startsWith('/forward/') || normalizedPath.startsWith('/share/chat/forward/')) return '[对话分享]'
  if (normalizedPath.startsWith('/events/') && normalizedPath.length > '/events/'.length) return '[活动]'
  if (normalizedPath.startsWith('/share/') && normalizedPath.length > '/share/'.length) return '[分享]'

  if (queryValue('scene').toLowerCase() === 'profile_share' && fragment === '') {
    const trimmed = normalizedPath.startsWith('/shijie/')
      ? normalizedPath.slice('/shijie/'.length)
      : normalizedPath.slice(1)
    const parts = trimmed.split('/')
    if (parts.length === 1 && PROFILE_HANDLE_REGEX.test(parts[0]!) && !isReservedTopLevelPathSegment(parts[0]!)) {
      return '[个人名片]'
    }
  }

  if (parsed.search === '' && fragment === '') {
    const trimmed = normalizedPath.startsWith('/shijie/')
      ? normalizedPath.slice('/shijie/'.length)
      : normalizedPath.slice(1)
    const parts = trimmed.split('/')
    const handle = parts[0] ?? ''
    if (WORLD_HANDLE_REGEX.test(handle) && !isReservedTopLevelPathSegment(handle)) {
      if (parts.length === 1) return '[个人世界]'
      if (parts.length === 3 && parts[1] === 'record' && parts[2] !== '') return '[公开快记]'
    }
  }

  return undefined
}

function replaceInLiteralSegments(
  segments: readonly PreviewSegment[],
  regex: RegExp,
  transform: (match: RegExpExecArray) => PreviewSegment[] | undefined,
): { segments: PreviewSegment[]; changed: boolean } {
  const output: PreviewSegment[] = []
  let changed = false
  for (const segment of segments) {
    if (segment.kind !== 'literal') {
      output.push(segment)
      continue
    }
    const source = segment.value
    const cloned = new RegExp(regex.source, regex.flags)
    let cursor = 0
    let match: RegExpExecArray | null
    while ((match = cloned.exec(source)) !== null) {
      if (match.index < cursor) continue
      const replacement = transform(match)
      if (replacement === undefined) continue
      if (match.index > cursor) output.push({ kind: 'literal', value: source.slice(cursor, match.index) })
      output.push(...replacement)
      cursor = match.index + match[0].length
      changed = true
    }
    if (cursor < source.length) output.push({ kind: 'literal', value: source.slice(cursor) })
  }
  return { segments: output, changed }
}

function normalizeSegments(segments: readonly PreviewSegment[]): PreviewSegment[] {
  const coalesced: PreviewSegment[] = []
  for (const segment of segments) {
    if (segment.kind === 'tag') {
      if (segment.value !== '') coalesced.push(segment)
      continue
    }
    const cleaned = stripInvisiblePreviewChars(segment.value).replace(/\s+/gu, ' ')
    if (cleaned === '') continue
    const last = coalesced.at(-1)
    if (last?.kind === 'literal') {
      last.value = `${last.value}${cleaned}`.replace(/\s+/gu, ' ')
    } else {
      coalesced.push({ kind: 'literal', value: cleaned })
    }
  }
  while (coalesced.length > 0 && coalesced[0]?.kind === 'literal') {
    const trimmed = coalesced[0].value.trimStart()
    if (trimmed === '') coalesced.shift()
    else { coalesced[0] = { kind: 'literal', value: trimmed }; break }
  }
  while (coalesced.length > 0 && coalesced.at(-1)?.kind === 'literal') {
    const trimmed = coalesced.at(-1)!.value.trimEnd()
    if (trimmed === '') coalesced.pop()
    else { coalesced[coalesced.length - 1] = { kind: 'literal', value: trimmed }; break }
  }
  return coalesced
}

function simplifyShareBoilerplate(segments: readonly PreviewSegment[], rawTag: string): PreviewSegment[] | undefined {
  const last = segments.at(-1)
  if (last?.kind !== 'tag' || last.value !== rawTag) return undefined
  let prefix = ''
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]!
    if (segment.kind !== 'literal') return undefined
    prefix += segment.value
  }
  prefix = prefix.trim()
  if (prefix === '') return [{ kind: 'tag', value: rawTag }]
  const resolvedTag = rawTag === '[扩展]' && prefix.startsWith('分享了小程序') ? '[小程序]' : rawTag
  for (const regex of SHARE_BOILERPLATE_REGEXES) {
    const match = regex.exec(prefix)
    const name = match?.[1] ? compactVisiblePreviewText(match[1]) : ''
    if (name !== '') return [{ kind: 'tag', value: resolvedTag }, { kind: 'literal', value: ` ${name}` }]
  }
  if (PLAIN_SHARE_BOILERPLATES.has(prefix)) return [{ kind: 'tag', value: resolvedTag }]
  return undefined
}

function formatShareLinksSegments(rawText: string): PreviewSegment[] | undefined {
  const trimmed = rawText.trim()
  if (trimmed === '') return undefined
  const wechat = formatImportedWeChatAppMsg(trimmed)
  if (wechat !== undefined) return [{ kind: 'literal', value: wechat }]
  if (trimmed.toLowerCase() === '#miniapp') return [{ kind: 'tag', value: '[小程序]' }]

  let segments: PreviewSegment[] = [{ kind: 'literal', value: rawText }]
  let replacedOfflineMiniApp = false
  if (rawText.toLowerCase().includes('#miniapp')) {
    const updated = replaceInLiteralSegments(segments, OFFLINE_MINIAPP_TAG_REGEX, match => {
      const full = match[0]
      const parts: PreviewSegment[] = []
      if (/^\s/u.test(full)) parts.push({ kind: 'literal', value: ' ' })
      const name = match[1] ? compactVisiblePreviewText(match[1]) : ''
      parts.push({ kind: 'tag', value: '[小程序]' })
      if (name !== '') parts.push({ kind: 'literal', value: ` ${name}` })
      return parts
    })
    segments = updated.segments
    replacedOfflineMiniApp = updated.changed
  }

  const hasScheme = segments.some(segment => segment.kind === 'literal' && segment.value.includes('://'))
  if (!hasScheme) return replacedOfflineMiniApp ? normalizeSegments(segments) : undefined

  const matchedTags: string[] = []
  const afterMarkdown = replaceInLiteralSegments(segments, MARKDOWN_LINK_REGEX, match => {
    const label = (match[1] ?? '').trim()
    const url = match[2] ?? ''
    const tag = classifyInternalOrShareURL(url)
    if (tag === undefined) return undefined
    const cleanLabel = label === '' || label === url || label.toLowerCase().includes('://') ? '' : label
    matchedTags.push(tag)
    return cleanLabel === ''
      ? [{ kind: 'tag', value: tag }]
      : [{ kind: 'tag', value: tag }, { kind: 'literal', value: ` ${cleanLabel}` }]
  })
  segments = afterMarkdown.segments

  const afterBare = replaceInLiteralSegments(segments, BARE_URI_REGEX, match => {
    let token = match[0]
    let trailing = ''
    while (token.length > 0 && '.,!?;:'.includes(token[token.length - 1]!)) {
      trailing = `${token[token.length - 1]!}${trailing}`
      token = token.slice(0, -1)
    }
    const tag = classifyInternalOrShareURL(token)
    if (tag === undefined) return undefined
    matchedTags.push(tag)
    return trailing === ''
      ? [{ kind: 'tag', value: tag }]
      : [{ kind: 'tag', value: tag }, { kind: 'literal', value: trailing }]
  })
  segments = afterBare.segments

  if (matchedTags.length === 0) return replacedOfflineMiniApp ? normalizeSegments(segments) : undefined
  const normalized = normalizeSegments(segments)
  if (matchedTags.length === 1) {
    const simplified = simplifyShareBoilerplate(normalized, matchedTags[0]!)
    if (simplified !== undefined) return simplified
  }
  return normalized.length > 0 ? normalized : [{ kind: 'tag', value: matchedTags[0]! }]
}

/** Markdown plain-text extractor for previews: preserves block separation and strips syntax cleanly. */
export function stripPreviewMarkdown(source: string): string {
  const visibleSource = stripStickerWorkshopJobMarkers(source)
  if (visibleSource.trim() === '') return ''
  const tree = arkmeMarkdownTree(visibleSource)
  type Node = ReturnType<typeof arkmeMarkdownTree>
  const read = (node: Node): string => {
    if (node.type === 'definition' || node.type === 'thematicBreak') return ''
    if (node.type === 'break') return ' '
    if (node.type === 'image') {
      if (arkmeArticleImageReference(node.url ?? '')) return '[图片]'
      const alt = compactVisiblePreviewText(node.alt ?? '')
      return alt || '[图片]'
    }
    if (node.type === 'imageReference') {
      const alt = compactVisiblePreviewText(node.alt ?? '')
      return alt || '[图片]'
    }
    if (node.type === 'html') {
      const raw = node.value ?? ''
      if (/^<!--[\s\S]*-->$/u.test(raw.trim())) return ''
      return raw
    }
    if (node.value !== undefined) return node.value
    const children = (node.children ?? []).map(read).filter(part => part !== '')
    if (['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'tableCell'].includes(node.type)) {
      return children.join(' ')
    }
    return children.join('')
  }
  return read(tree)
}

function stripMarkdownPreservingTags(segments: readonly PreviewSegment[]): string {
  if (segments.length === 0) return ''
  const combined = segments.map(segment => segment.value).join('')
  let tokenPrefix = '\uE200jmseg'
  while (combined.includes(tokenPrefix)) tokenPrefix += 'x'
  const protectedTags: string[] = []
  let assembled = ''
  for (const segment of segments) {
    if (segment.kind === 'literal') {
      assembled += segment.value
    } else {
      const index = protectedTags.length
      protectedTags.push(segment.value)
      assembled += `${tokenPrefix}${String(index)}\uE201`
    }
  }
  let cleaned = stripPreviewMarkdown(assembled)
  for (let index = 0; index < protectedTags.length; index += 1) {
    cleaned = cleaned.replaceAll(`${tokenPrefix}${String(index)}\uE201`, protectedTags[index]!)
  }
  return compactVisiblePreviewText(cleaned)
}

function renderSegments(segments: readonly PreviewSegment[]): string {
  return compactVisiblePreviewText(segments.map(segment => segment.value).join(''))
}

export function normalizePreviewDisplayText(
  rawText: string,
  options: { isMarkdown?: boolean; maxLength?: number } = {},
): string {
  const trimmed = rawText.trim()
  if (trimmed === '') return ''
  const shareSegments = formatShareLinksSegments(trimmed)
  let result: string
  if (shareSegments !== undefined) {
    result = options.isMarkdown === true
      ? stripMarkdownPreservingTags(shareSegments)
      : renderSegments(shareSegments)
  } else {
    const plain = options.isMarkdown === true ? stripPreviewMarkdown(trimmed) : trimmed
    result = compactVisiblePreviewText(plain)
  }
  if (result === '') return ''
  return options.maxLength !== undefined && options.maxLength > 0
    ? arkmeEmojiTokenSafePrefix(result, options.maxLength)
    : result
}

export function formatWorldAlertPreviewText(rawText: string, maxLength = ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS): string {
  const trimmed = rawText.trim()
  if (trimmed === '') return '[世界动态]'
  const normalized = compactVisiblePreviewText(trimmed)
  if (normalized === '' || normalized === '[世界动态]') return '[世界动态]'
  if (normalized.startsWith('[世界动态]')) {
    const tail = normalized.slice('[世界动态]'.length).trim()
    if (tail === '') return '[世界动态]'
    const formattedTail = normalizePreviewDisplayText(tail)
    return arkmeEmojiTokenSafePrefix(formattedTail ? `[世界动态] ${formattedTail}` : '[世界动态]', maxLength)
  }
  const formatted = normalizePreviewDisplayText(trimmed)
  return arkmeEmojiTokenSafePrefix(formatted ? `[世界动态] ${formatted}` : '[世界动态]', maxLength)
}

function extraCandidates(layers: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const candidates: Record<string, unknown>[] = []
  for (const layer of layers) {
    candidates.push(layer)
    for (const key of ['plain_text_extra', 'record_object_extra', 'extra', 'structured_content', 'structuredContent']) {
      const sub = object(layer[key])
      if (Object.keys(sub).length > 0) candidates.push(sub)
    }
  }
  return candidates
}

function extractLocationMentions(layers: readonly Record<string, unknown>[]): {
  mentions: Record<string, unknown>[]
  renderMode: string
} {
  let renderMode = ''
  const candidates = extraCandidates(layers)
  for (const candidate of candidates) {
    if (renderMode === '') {
      renderMode = trimmedString(
        candidate.location_render_mode ?? candidate.locationRenderMode
        ?? candidate.render_mode ?? candidate.renderMode
        ?? candidate.location_mode ?? candidate.locationMode,
      ).toLowerCase()
    }
    const rawMentions = list(candidate.location_mentions ?? candidate.locationMentions)
      .map(object)
      .filter(item => Object.keys(item).length > 0)
    if (rawMentions.length > 0) {
      return { mentions: rawMentions, renderMode }
    }
    for (const cardKey of ['single_location_card', 'singleLocationCard', 'location_card', 'locationCard']) {
      const card = object(candidate[cardKey])
      if (Object.keys(card).length > 0) {
        return { mentions: [card], renderMode: 'single_location_card' }
      }
    }
  }
  return { mentions: [], renderMode }
}

function locationName(loc: Record<string, unknown>): string {
  return compactVisiblePreviewText(
    trimmedString(loc.name ?? loc.poi_name ?? loc.poiName ?? loc.address),
  )
}

function locationSpanCoversEntireBody(rawBody: string, loc: Record<string, unknown>): boolean {
  const start = integer(loc.startAtPostion ?? loc.start_index ?? loc.startIndex ?? loc.start)
  if (start === undefined || start < 0 || start > rawBody.length) return false
  const explicitLen = integer(loc.length ?? loc.len ?? loc.nameLength)
  const end = integer(loc.end)
  const length = explicitLen ?? (end !== undefined && end > start ? end - start : 0)
  if (length <= 0 || start + length > rawBody.length) return false
  const remainder = `${rawBody.slice(0, start)}${rawBody.slice(start + length)}`
  return compactVisiblePreviewText(remainder) === ''
}

function resolveSingleLocationPreview(layers: readonly Record<string, unknown>[], rawBody: string): string | undefined {
  const { mentions, renderMode } = extractLocationMentions(layers)
  if (mentions.length === 0) return undefined
  const first = mentions[0]!
  const name = locationName(first)
  const label = name ? `[位置] ${name}` : '[位置]'
  if (renderMode === 'single_location_card') return label
  if (mentions.length !== 1) return undefined
  const compactedBody = compactVisiblePreviewText(rawBody)
  if (compactedBody === '') return label
  if (name !== '' && (compactedBody === name || compactedBody === `[位置] ${name}`)) return label
  if (locationSpanCoversEntireBody(rawBody, first)) return label
  return undefined
}

function expandInlineLocationMentions(rawBody: string, layers: readonly Record<string, unknown>[]): string {
  if (!rawBody.includes('\uFFFC')) return rawBody
  const { mentions } = extractLocationMentions(layers)
  if (mentions.length === 0) return rawBody

  // First try exact UTF-16 span replacements in reverse offset order when spans cover \uFFFC.
  const indexed = mentions
    .map(loc => {
      const start = integer(loc.startAtPostion ?? loc.start_index ?? loc.startIndex ?? loc.start)
      const explicitLen = integer(loc.length ?? loc.len ?? loc.nameLength)
      const end = integer(loc.end)
      const length = explicitLen ?? (start !== undefined && end !== undefined && end > start ? end - start : 1)
      return { start, length, name: locationName(loc) }
    })
    .filter((item): item is { start: number; length: number; name: string } =>
      item.start !== undefined && item.start >= 0 && item.length > 0
      && item.start + item.length <= rawBody.length
      && rawBody.slice(item.start, item.start + item.length).includes('\uFFFC'),
    )
    .sort((left, right) => right.start - left.start)

  if (indexed.length > 0) {
    let expanded = rawBody
    for (const item of indexed) {
      expanded = `${expanded.slice(0, item.start)}${item.name || '[位置]'}${expanded.slice(item.start + item.length)}`
    }
    return expanded
  }

  // Fallback: replace \uFFFC occurrences in order with each location mention's display name.
  let cursor = 0
  return rawBody.replace(/\uFFFC/gu, () => {
    const loc = mentions[cursor++]
    if (loc === undefined) return ''
    return locationName(loc) || '[位置]'
  })
}

function resolveAnyLocationPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  const { mentions } = extractLocationMentions(layers)
  if (mentions.length === 0) return undefined
  for (const loc of mentions) {
    const name = locationName(loc)
    if (name !== '') return `[位置] ${name}`
  }
  return '[位置]'
}

function resolveForwardPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  for (const layer of layers) {
    const directTitle = compactVisiblePreviewText(trimmedString(layer.forward_title ?? layer.forwardTitle))
    if (directTitle !== '') return arkmeForwardConversationPreview(directTitle)

    const rawForward = layer.forward_records ?? layer.forwardRecords
    const forwardArray = Array.isArray(rawForward) ? rawForward : []
    const envelope = object(rawForward)
    const isForwardRender = trimmedString(layer.render_kind ?? layer.renderKind) === 'forward_records'
      || ['team_message', 'quick_records'].includes(trimmedString(layer.source_type))
      || forwardArray.length > 0
    const forward = Object.keys(envelope).length > 0 ? envelope : (isForwardRender ? layer : {})
    if (Object.keys(forward).length === 0 && !isForwardRender) continue

    const title = compactVisiblePreviewText(
      trimmedString(forward.title ?? forward.display_title ?? layer.title),
    )
    if (title !== '') return arkmeForwardConversationPreview(title)
    const sourceUids = list(forward.source_record_uids ?? forward.sourceRecordUids)
    const count = Math.max(sourceUids.length, forwardArray.length)
    if (count > 1) return arkmeForwardConversationPreview(`${String(count)}条快记`)
    return arkmeForwardConversationPreview('转发快记')
  }
  return undefined
}

function resolveSharedRecordingPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  for (const layer of layers) {
    for (const key of [
      'shared_recording', 'sharedRecording',
      'local_mirror_long_recording_extra', 'long_recording_extra', 'longRecordingExtra',
    ]) {
      const candidate = object(layer[key])
      if (Object.keys(candidate).length === 0) continue
      const label = compactVisiblePreviewText(
        trimmedString(candidate.title ?? candidate.session_title ?? candidate.name ?? candidate.summary),
      )
      return label ? combineMediaPreviewPrefix('[录音]', label) : '[录音]'
    }
    if (trimmedString(layer.render_kind ?? layer.renderKind) === 'shared_recording_memory') {
      const label = compactVisiblePreviewText(trimmedString(layer.title ?? layer.summary))
      return label ? combineMediaPreviewPrefix('[录音]', label) : '[录音]'
    }
  }
  return undefined
}

function resolveWorkroomReportPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  for (const candidate of extraCandidates(layers)) {
    const report = object(candidate.workroom_report ?? candidate.workroomReport)
    const isWorkroomReport = Object.keys(report).length > 0
      || trimmedString(candidate.card_kind ?? candidate.cardKind) === 'workroom_report'
    if (!isWorkroomReport) continue
    const label = compactVisiblePreviewText(
      trimmedString(report.title ?? report.summary ?? candidate.title ?? candidate.summary),
    )
    return label ? combineMediaPreviewPrefix('[报告]', label) : '[报告]'
  }
  return undefined
}

function resolveDingTalkBindNoticePreview(payload: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined
  let candidate: unknown = payload
  if (typeof candidate === 'string') {
    try { candidate = JSON.parse(candidate) } catch { return undefined }
  }
  const row = object(candidate)
  if (Object.keys(row).length === 0) return undefined
  const renderKind = trimmedString(row.render_kind ?? row.renderKind)
  if (renderKind === 'dingtalk_chat_bound') return '[钉钉历史聊天记录]'
  if (renderKind === 'dingtalk_chat_bind_rejected') return '[钉钉记录关联已取消]'
  for (const key of ['record', 'payload', 'render_content_payload', 'content_payload', 'contentPayload', 'record_payload', 'extra']) {
    if (row[key] !== undefined) {
      const hit = resolveDingTalkBindNoticePreview(row[key], depth + 1)
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

function resolveVoiceprintPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  for (const layer of layers) {
    const candidates = [layer, object(layer.content_payload ?? layer.contentPayload)]
    for (const candidate of candidates) {
      const renderKind = trimmedString(candidate.render_kind ?? candidate.renderKind)
      if (renderKind === 'world_voiceprint_reminder') return '[声纹邀请]'
      if (renderKind === 'world_voiceprint_ready') return '[声纹提醒]'
    }
  }
  return undefined
}

function resolveStructuredAnchorPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  let hasOpaqueAnchor = false
  for (const layer of layers) {
    const nestedKeys = [
      'structured_anchor', 'structuredAnchor', 'structured_content', 'structuredContent',
      'anchor', 'extra', 'plain_text_extra', 'record_object_extra',
    ]
    const candidates = [layer, ...nestedKeys.map(key => object(layer[key]))]
    for (const candidate of candidates) {
      if (Object.keys(candidate).length === 0) continue
      const kind = integer(candidate.anchor_kind ?? candidate.anchorKind ?? candidate.ak ?? candidate.structured_kind ?? candidate.structuredKind)
      if (kind !== undefined && kind > 0) {
        if (kind === 1) return '[录音]'
        if (kind === 2) return '[通话]'
        return '[卡片]'
      }
    }
    if (Object.keys(object(layer.structured_anchor ?? layer.structuredAnchor)).length > 0) {
      hasOpaqueAnchor = true
    }
  }
  return hasOpaqueAnchor ? '[卡片]' : undefined
}

function resolveAnswerPreview(layers: readonly Record<string, unknown>[]): string | undefined {
  for (const candidate of extraCandidates(layers)) {
    for (const key of ['reasonText', 'reason_text', 'answerText', 'answer_text']) {
      const text = compactVisiblePreviewText(rawString(candidate[key]))
      if (text !== '') return text
    }
  }
  return undefined
}

function pickRawBodyText(layers: readonly Record<string, unknown>[]): string {
  for (const keys of [
    ['text_content', 'textContent', 'text', 'content'],
    ['previewText', 'summary', 'title', 'preview'],
  ]) {
    for (const layer of layers) {
      for (const key of keys) {
        const raw = rawString(layer[key])
        if (raw !== '' && (raw.includes('\uFFFC') || compactVisiblePreviewText(raw) !== '')) return raw
      }
    }
  }
  return ''
}

function extractFormattedBodyText(layers: readonly Record<string, unknown>[], isMarkdown: boolean): string {
  // Prioritize text containing known inline emoji tokens over plain fallback summaries.
  for (const layer of layers) {
    for (const key of ['text_content', 'textContent', 'text', 'content']) {
      const raw = rawString(layer[key])
      if (raw === '' || !arkmeHasKnownEmojiToken(raw)) continue
      const expanded = expandInlineLocationMentions(raw, layers)
      const formatted = normalizePreviewDisplayText(expanded, { isMarkdown })
      if (formatted !== '') return formatted
    }
  }
  for (const keys of [
    ['text_content', 'textContent', 'text', 'content'],
    ['previewText', 'summary', 'title', 'preview'],
  ]) {
    for (const layer of layers) {
      for (const key of keys) {
        const raw = rawString(layer[key])
        if (raw === '') continue
        const expanded = expandInlineLocationMentions(raw, layers)
        const formatted = normalizePreviewDisplayText(expanded, { isMarkdown })
        if (formatted !== '') return formatted
      }
    }
  }
  return ''
}

function resolveExplicitFallback(layers: readonly Record<string, unknown>[]): string | undefined {
  for (const layer of layers) {
    for (const key of ['preview_fallback', 'previewFallback', 'fallback_text', 'fallbackText']) {
      const raw = rawString(layer[key])
      if (raw === '') continue
      const formatted = normalizePreviewDisplayText(raw)
      if (formatted !== '') return formatted
    }
  }
  return undefined
}

function firstIntInLayers(layers: readonly Record<string, unknown>[], keys: readonly string[]): number | undefined {
  for (const layer of layers) {
    for (const key of keys) {
      const value = integer(layer[key])
      if (value !== undefined && value > 0) return value
    }
  }
  return undefined
}

function hasUnknownStructuredRecordIdentity(layers: readonly Record<string, unknown>[]): boolean {
  return layers.some(layer => {
    const templateKind = integer(layer.template_kind ?? layer.templateKind)
    const payloadKind = integer(layer.payload_kind ?? layer.payloadKind)
    const status = integer(layer.status)
    return (templateKind !== undefined && templateKind > 1)
      || (payloadKind !== undefined && payloadKind > 0)
      || trimmedString(layer.render_kind ?? layer.renderKind) !== ''
      || trimmedString(layer.card_kind ?? layer.cardKind) !== ''
      || (status === 1 && (trimmedString(layer.record_uid ?? layer.recordUid) !== '' || Object.keys(object(layer.payload)).length > 0))
  })
}

export function arkmeForwardConversationPreview(title: string): string {
  const clean = compactVisiblePreviewText(title) || '转发快记'
  const text = clean.startsWith('[转发]') ? clean : `[转发] ${clean}`
  return arkmeEmojiTokenSafePrefix(text, ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS)
}

/**
 * Canonical message preview resolver shared across Chat list/detail, Team conversations,
 * personal topics, calendar, interwoven directory, notifications, and Browser UI.
 */
export function resolveArkmeMessagePreview(
  raw: Record<string, unknown>,
  viewerUserId = 0,
  options: { maxLength?: number; unrecognizedFallback?: boolean } = {},
): ArkmeResolvedPreview {
  const maxLength = options.maxLength ?? ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS
  const layers = collectPreviewLayers(raw)
  if (layers.length === 0) return { text: '', isMuted: false }

  if (isProtectedRecordContent(raw)) {
    return { text: ARKME_PROTECTED_MESSAGE_PREVIEW, isMuted: true }
  }

  const dingTalkNotice = resolveDingTalkBindNoticePreview(raw)
  if (dingTalkNotice !== undefined) {
    return { text: dingTalkNotice, isMuted: false }
  }

  const forward = resolveForwardPreview(layers)
  if (forward !== undefined) {
    return { text: arkmeEmojiTokenSafePrefix(forward, maxLength), isMuted: false }
  }

  const sharedRecording = resolveSharedRecordingPreview(layers)
  if (sharedRecording !== undefined) {
    return { text: arkmeEmojiTokenSafePrefix(sharedRecording, maxLength), isMuted: false }
  }

  const workroomReport = resolveWorkroomReportPreview(layers)
  if (workroomReport !== undefined) {
    return { text: arkmeEmojiTokenSafePrefix(workroomReport, maxLength), isMuted: false }
  }

  const callPreview = callRecordConversationPreview(raw, viewerUserId)
  if (callPreview !== undefined) {
    return { text: arkmeEmojiTokenSafePrefix(callPreview, maxLength), isMuted: false }
  }

  const isMarkdown = arkmeRecordTextFormat(raw) === 'markdown'
  const displayKind = firstIntInLayers(layers, ['display_kind', 'displayKind'])
  const templateKind = firstIntInLayers(layers, ['template_kind', 'templateKind'])

  if (displayKind === 1 || templateKind === 8) {
    for (const layer of layers) {
      const rawTitle = rawString(layer.title)
      if (rawTitle !== '') {
        const cleanTitle = normalizePreviewDisplayText(rawTitle, { isMarkdown })
        if (cleanTitle !== '') return { text: arkmeEmojiTokenSafePrefix(cleanTitle, maxLength), isMuted: false }
      }
    }
    const body = extractFormattedBodyText(layers, isMarkdown)
    if (body !== '') return { text: arkmeEmojiTokenSafePrefix(body, maxLength), isMuted: false }
    return { text: '[长文]', isMuted: false }
  }

  const voiceprint = resolveVoiceprintPreview(layers)
  if (voiceprint !== undefined) {
    return { text: voiceprint, isMuted: false }
  }

  const bodyMediaMarker = resolveMediaMarker(layers, templateKind, false)
  const rawBody = pickRawBodyText(layers)
  const singleLocation = resolveSingleLocationPreview(layers, rawBody)
  if (singleLocation !== undefined) {
    return {
      text: arkmeEmojiTokenSafePrefix(combineMediaPreviewPrefix(bodyMediaMarker, singleLocation), maxLength),
      isMuted: false,
    }
  }

  const formattedBody = extractFormattedBodyText(layers, isMarkdown)
  if (formattedBody !== '') {
    let marker = bodyMediaMarker
    if (marker === '') {
      const stickerMarker = resolveMediaMarker(layers, templateKind, true)
      if (stickerMarker === '[表情]' && !arkmeHasKnownEmojiToken(formattedBody)) {
        marker = '[表情]'
      }
    }
    return {
      text: arkmeEmojiTokenSafePrefix(combineMediaPreviewPrefix(marker, formattedBody), maxLength),
      isMuted: false,
    }
  }

  const answer = resolveAnswerPreview(layers)
  if (answer !== undefined) {
    return {
      text: arkmeEmojiTokenSafePrefix(combineMediaPreviewPrefix(bodyMediaMarker, answer), maxLength),
      isMuted: false,
    }
  }

  const fullMediaMarker = resolveMediaMarker(layers, templateKind, true)
  if (fullMediaMarker !== '') {
    return { text: fullMediaMarker, isMuted: false }
  }

  const anyLocation = resolveAnyLocationPreview(layers)
  if (anyLocation !== undefined) {
    return { text: arkmeEmojiTokenSafePrefix(anyLocation, maxLength), isMuted: false }
  }

  const anchor = resolveStructuredAnchorPreview(layers)
  if (anchor !== undefined) {
    return { text: anchor, isMuted: false }
  }

  if (templateKind === 3 || templateKind === 4) return { text: '[语音]', isMuted: false }
  if (templateKind === 7) return { text: '[录音]', isMuted: false }
  if (templateKind === 9) return { text: '[通话]', isMuted: false }
  const payloadKind = firstIntInLayers(layers, ['payload_kind', 'payloadKind'])
  if (templateKind === 5 || payloadKind === 5) return { text: '[卡片]', isMuted: false }
  if (templateKind === 2 || templateKind === 6) return { text: '[附件]', isMuted: false }
  if (layers.some(layer => layer.has_media === true || layer.hasMedia === true)) return { text: '[附件]', isMuted: false }
  if (firstIntInLayers(layers, ['creation_source', 'creationSource']) === 6) return { text: '[入群问答]', isMuted: false }

  const explicitFallback = resolveExplicitFallback(layers)
  if (explicitFallback !== undefined) {
    return { text: arkmeEmojiTokenSafePrefix(explicitFallback, maxLength), isMuted: false }
  }

  if (options.unrecognizedFallback === true || hasUnknownStructuredRecordIdentity(layers)) {
    return { text: ARKME_UNRECOGNIZED_MESSAGE_PREVIEW, isMuted: true }
  }
  return { text: '', isMuted: false }
}

export function arkmeChatConversationPreview(raw: Record<string, unknown>, viewerUserId = 0): string {
  return resolveArkmeMessagePreview(raw, viewerUserId).text
}

export function arkmeTimelineConversationPreview(
  item: Pick<
    ArkmeTimelineItem,
    'conversationPreview' | 'contentBlocks' | 'forwardRecords' | 'textFormat' | 'textContent' | 'title' | 'templateKind' | 'callRecord'
  > & { displayKind?: number; status?: number },
  fallback = '非文本内容',
): string {
  if (item.status === 4) return ARKME_PROTECTED_MESSAGE_PREVIEW
  if (item.forwardRecords !== undefined) return arkmeForwardConversationPreview(item.forwardRecords.title)
  const projected = item.conversationPreview?.trim()
  if (projected !== undefined && projected !== '') return projected
  if (item.callRecord !== undefined) {
    const callLabel = compactVisiblePreviewText(item.callRecord.text ?? '')
    return callLabel || '[通话]'
  }

  const isMarkdown = item.textFormat === 'markdown'
  if (item.displayKind === 1 || item.templateKind === 8) {
    const cleanTitle = normalizePreviewDisplayText(item.title ?? '', { isMarkdown })
    if (cleanTitle !== '') return arkmeEmojiTokenSafePrefix(cleanTitle, ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS)
    const cleanBody = normalizePreviewDisplayText(item.textContent ?? '', { isMarkdown })
    if (cleanBody !== '') return arkmeEmojiTokenSafePrefix(cleanBody, ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS)
    return '[长文]'
  }

  const text = normalizePreviewDisplayText(item.textContent || item.title || '', { isMarkdown })
  const blocks = item.contentBlocks ?? []
  const bodyBlocks = blocks.filter(block => {
    const role: number | undefined = block.renderRole
    return role !== 3 && role !== 4
  })
  const kinds = new Set(bodyBlocks.map(block => block.kind))
  let marker = kinds.has('file') ? '[文件]'
    : kinds.has('image') && kinds.has('video') ? '[图片] [视频]'
      : kinds.has('video') ? '[视频]'
        : kinds.has('image') ? '[图片]'
          : kinds.has('audio') || item.templateKind === 3 || item.templateKind === 4 ? '[语音]'
            : blocks.some(block => block.renderRole === 3) ? '[表情]'
              : bodyBlocks.length > 0 ? '[附件]' : ''
  if (marker === '[表情]' && arkmeHasKnownEmojiToken(text)) marker = ''
  const preview = combineMediaPreviewPrefix(marker, text)
  const resolved = arkmeEmojiTokenSafePrefix(preview, ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS)
  if (resolved !== '') return resolved
  if (item.templateKind === 7) return '[录音]'
  if (item.templateKind === 9) return '[通话]'
  if (item.templateKind === 5) return '[卡片]'
  if (item.templateKind === 2 || item.templateKind === 6) return '[附件]'
  return fallback
}

export function formatArkoWorkroomReportPreview(
  report: { title?: string; summary?: string } | undefined,
  maxLength = ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS,
): string | undefined {
  if (report === undefined) return undefined
  const label = compactVisiblePreviewText(report.title || report.summary || '')
  return arkmeEmojiTokenSafePrefix(label ? combineMediaPreviewPrefix('[报告]', label) : '[报告]', maxLength)
}

export function formatContentBlocksMediaMarker(
  blocks: readonly { kind?: string; renderRole?: number }[] | undefined,
): string {
  if (!blocks || blocks.length === 0) return ''
  const bodyBlocks = blocks.filter(block => {
    const role: number | undefined = block.renderRole
    return role !== 3 && role !== 4
  })
  const kinds = new Set(bodyBlocks.map(block => block.kind))
  if (kinds.has('file')) return '[文件]'
  if (kinds.has('image') && kinds.has('video')) return '[图片] [视频]'
  if (kinds.has('video')) return '[视频]'
  if (kinds.has('image')) return '[图片]'
  if (kinds.has('audio')) return '[语音]'
  if (blocks.some(block => block.renderRole === 3)) return '[表情]'
  return bodyBlocks.length > 0 ? '[附件]' : ''
}

/**
 * Single canonical Team conversation row preview formatter shared by
 * TeamMessagingPanel, TeamConversationPreview, and unified-forward-targets.
 */
export function formatTeamConversationPreview(
  conversation: Pick<
    TeamConversation,
    'side' | 'lastSeq' | 'preview' | 'recalledPreview' | 'latestPreviewState' | 'worldAlertPreview' | 'worldAlertAt'
  > & { updatedAt?: number },
): ArkmeResolvedPreview {
  const worldAlertAt = conversation.worldAlertAt ?? 0
  const worldAlertWinsOverRegular = Boolean(
    conversation.worldAlertPreview
    && worldAlertAt > 0
    && (conversation.updatedAt === undefined || worldAlertAt >= conversation.updatedAt),
  )

  const recalled = conversation.recalledPreview
  if (recalled !== undefined && !worldAlertWinsOverRegular) {
    const recalledText = recalled.summary
      || (recalled.recallOwn
        ? ARKME_SELF_RECALLED_MESSAGE_PREVIEW
        : conversation.side === 'team' && recalled.recallSenderName
          ? arkmeEmojiTokenSafePrefix(`${compactVisiblePreviewText(recalled.recallSenderName)}撤回了一条消息`, ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS)
          : ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW)
    if (recalledText !== '') return { text: recalledText, isMuted: true }
  }

  if (worldAlertWinsOverRegular && conversation.worldAlertPreview) {
    return { text: formatWorldAlertPreviewText(conversation.worldAlertPreview), isMuted: false }
  }

  const p = conversation.preview
  const hasBody = Boolean(
    p && (p.summary || p.text || p.hasMedia || (p.templateKind ?? 0) > 0 || p.eventKind || p.recallPolicyMode),
  )

  if (!p) {
    if (conversation.worldAlertPreview) {
      return { text: formatWorldAlertPreviewText(conversation.worldAlertPreview), isMuted: false }
    }
    if (conversation.lastSeq === 0) {
      return { text: '尚未发送消息', isMuted: true }
    }
    if (conversation.latestPreviewState === 'confirmed_empty') {
      return { text: '', isMuted: true }
    }
    return { text: '', isMuted: true }
  }

  const status = p.status.trim().toLowerCase()
  if (
    conversation.lastSeq === 0
    && (status === 'unavailable' || status === 'deleted' || status === 'missing')
    && !hasBody
    && !conversation.worldAlertPreview
  ) {
    return { text: '尚未发送消息', isMuted: true }
  }
  if (
    conversation.latestPreviewState === 'confirmed_empty'
    && (status === 'unavailable' || status === 'deleted' || status === 'missing')
    && !conversation.worldAlertPreview
  ) {
    return { text: '', isMuted: true }
  }

  if (status === 'recalled') {
    const text = p.summary
      || (p.recallOwn
        ? ARKME_SELF_RECALLED_MESSAGE_PREVIEW
        : conversation.side === 'team' && p.recallSenderName
          ? arkmeEmojiTokenSafePrefix(`${compactVisiblePreviewText(p.recallSenderName)}撤回了一条消息`, ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS)
          : ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW)
    return { text, isMuted: true }
  }

  if (status === 'protected' || status === 'hidden') {
    return { text: ARKME_PROTECTED_MESSAGE_PREVIEW, isMuted: true }
  }

  if (status === 'revalidating') {
    return { text: ARKME_REVALIDATING_MESSAGE_PREVIEW, isMuted: true }
  }

  if (status === '' || status === 'available') {
    if (p.eventKind?.toLowerCase() === 'recall_policy' || p.recallPolicyMode) {
      return { text: p.summary || formatRecallPolicyUpdatedPreview(p.recallPolicyMode), isMuted: true }
    }
    if (p.summary !== undefined && p.summary !== '') {
      return { text: p.summary, isMuted: isArkmeMutedPreviewText(p.summary) }
    }
    if (p.text !== '') {
      const formatted = p.text.startsWith('[世界动态]')
        ? formatWorldAlertPreviewText(p.text)
        : normalizePreviewDisplayText(p.text, { maxLength: ARKME_DEFAULT_PREVIEW_MAX_CODE_POINTS })
      if (formatted !== '') {
        return { text: formatted, isMuted: isArkmeMutedPreviewText(formatted) }
      }
    }
    if (p.templateKind === 3) return { text: '[语音]', isMuted: false }
    if (p.templateKind === 7) return { text: '[录音]', isMuted: false }
    if (p.templateKind === 9) return { text: '[通话]', isMuted: false }
    if (p.hasMedia) return { text: '[附件]', isMuted: false }
    if (conversation.worldAlertPreview) {
      return { text: formatWorldAlertPreviewText(conversation.worldAlertPreview), isMuted: false }
    }
    return { text: '', isMuted: false }
  }

  if (conversation.worldAlertPreview) {
    return { text: formatWorldAlertPreviewText(conversation.worldAlertPreview), isMuted: false }
  }

  return { text: ARKME_UNAVAILABLE_MESSAGE_PREVIEW, isMuted: true }
}
