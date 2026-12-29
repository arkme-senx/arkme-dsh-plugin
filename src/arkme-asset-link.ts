// PARITY_SPEC: docs/feature-parity/arko-asset-link-preview.md (跨端对齐必读：Arko 与聊天产物链接解析与按需续签)
import type { ArkmeContentBlock } from './types.js'

const SAFE_FILE_ASSET_UID_RE = /^[A-Za-z0-9._-]{1,200}$/
const SAFE_GRANT_TOKEN_RE = /^v1\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,512}$/
const SAFE_FORWARD_CONTEXT_REF_RE = /^arkme-fwdctx-v1\.[A-Za-z0-9_-]{1,128}$/
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g
const UNSAFE_FILENAME_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/g
const DISPLAY_TITLE_PREFIXES = ['📄 ', '📄', '🎬 ', '🎬', '🖼️ ', '🖼️', '🎵 ', '🎵'] as const

export interface ArkmeAssetLinkReference {
  readonly fileAssetUid?: string
  readonly grantToken?: string
  readonly title: string
  readonly mimeHint?: string
  readonly fileNameHint?: string
  readonly rawUrl: string
}

export interface ArkmeAssetLinkResolveInput {
  readonly url?: string
  readonly fileAssetUid?: string
  readonly grantToken?: string
  readonly forwardContextRef?: string
  readonly fileNameHint?: string
  readonly mimeHint?: string
}

export interface NormalizedArkmeAssetLinkResolveInput {
  readonly fileAssetUid?: string
  readonly grantToken?: string
  readonly forwardContextRef?: string
  readonly fileNameHint?: string
  readonly mimeHint?: string
}

/** Browser/Tool/SDK-safe resolved asset payload. Never exposes raw signed OSS URLs or grant tokens. */
export interface ArkmeResolvedAssetLink {
  readonly fileAssetUid: string
  readonly scopeKind?: string
  readonly expiresAtMillis?: number
  readonly block: ArkmeContentBlock
}

export function isValidArkmeAssetUid(value: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && SAFE_FILE_ASSET_UID_RE.test(trimmed) && !trimmed.includes('..')
}

export function isValidArkmeAssetGrantToken(value: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && SAFE_GRANT_TOKEN_RE.test(trimmed)
}

export function isValidArkmeForwardContextRef(value: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && SAFE_FORWARD_CONTEXT_REF_RE.test(trimmed)
}

export function cleanArkmeAssetDisplayTitle(raw?: string): string {
  let value = (raw ?? '').replace(CONTROL_CHARS_RE, '').trim()
  let stripped = true
  while (stripped && value !== '') {
    stripped = false
    for (const prefix of DISPLAY_TITLE_PREFIXES) {
      if (value.startsWith(prefix)) {
        value = value.slice(prefix.length).trim()
        stripped = true
        break
      }
    }
  }
  return value.slice(0, 256)
}

export function sanitizeArkmeAssetFileName(raw?: string): string {
  const cleaned = cleanArkmeAssetDisplayTitle(raw)
    .replace(UNSAFE_FILENAME_CHARS_RE, '_')
    .trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return ''
  return cleaned.slice(0, 200)
}

export function sanitizeArkmeAssetMimeHint(raw?: string): string | undefined {
  const cleaned = (raw ?? '').replace(CONTROL_CHARS_RE, '').trim().toLowerCase()
  if (cleaned === '' || cleaned.length > 256 || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:;.*)?$/i.test(cleaned)) {
    return undefined
  }
  return cleaned.split(';', 1)[0]!.trim()
}

function decodePercentOnce(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function decodeFragmentValue(raw: string, unwrapLegacyDoubleEncoding = false): string {
  const normalized = unwrapLegacyDoubleEncoding ? decodePercentOnce(raw) : raw
  const plusDecoded = normalized.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(plusDecoded)
  } catch {
    return plusDecoded
  }
}

/**
 * Legacy jotmo-sandbox versions assigned `url.QueryEscape(...)` to Go's `URL.Fragment`,
 * causing `URL.String()` to double-escape `%` into `%25` (notably turning MIME `/`
 * into `%252F`). Detect that signature on `mime` so historical links decode cleanly
 * without corrupting literal `%` in canonical single-encoded filenames.
 */
function isLegacyDoubleEncodedSandboxFragment(parts: ReadonlyArray<readonly [string, string]>): boolean {
  for (const [key, rawVal] of parts) {
    if (key !== 'mime' || !/%252f/i.test(rawVal)) continue
    const decoded = decodeFragmentValue(rawVal, true).trim()
    if (sanitizeArkmeAssetMimeHint(decoded) !== undefined) return true
  }
  return false
}

/**
 * Parse a permanent Arkme asset reference from a URL containing `#arkme_asset=<uid>`
 * (with optional `&mime=...&name=...`) and/or a controlled share path `/asset/v1.<payload>.<sig>`.
 * Aligned with iOS `ArkmeAssetLinkReference.parse(url:title:)`.
 */
export function parseArkmeAssetLink(rawUrl: string, label?: string): ArkmeAssetLinkReference | undefined {
  const trimmed = rawUrl.trim()
  if (trimmed === '' || trimmed.length > 8192 || CONTROL_CHARS_RE.test(trimmed)) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.username !== ''
    || parsed.password !== '') {
    return undefined
  }

  let fileAssetUid: string | undefined
  let mimeHint: string | undefined
  let fileNameHint: string | undefined

  const rawHash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash
  if (rawHash !== '') {
    const rawParts: Array<readonly [string, string]> = []
    for (const part of rawHash.split('&')) {
      const eqIndex = part.indexOf('=')
      if (eqIndex <= 0) continue
      rawParts.push([part.slice(0, eqIndex), part.slice(eqIndex + 1)])
    }
    const legacyDoubleEncoded = isLegacyDoubleEncodedSandboxFragment(rawParts)
    for (const [key, rawVal] of rawParts) {
      const val = decodeFragmentValue(rawVal, legacyDoubleEncoded && (key === 'mime' || key === 'name')).trim()
      if (val === '') continue
      if (key === 'arkme_asset' && isValidArkmeAssetUid(val)) {
        fileAssetUid = val
      } else if (key === 'mime') {
        const safeMime = sanitizeArkmeAssetMimeHint(val)
        if (safeMime !== undefined) mimeHint = safeMime
      } else if (key === 'name') {
        const safeName = sanitizeArkmeAssetFileName(val)
        if (safeName !== '') fileNameHint = safeName
      }
    }
  }

  let grantToken: string | undefined
  const pathSegments = parsed.pathname.split('/').filter(segment => segment !== '')
  if (pathSegments.length >= 2 && pathSegments[0] === 'asset') {
    const candidate = pathSegments[1]!.trim()
    if (isValidArkmeAssetGrantToken(candidate)) {
      grantToken = candidate
    }
  }

  if (fileAssetUid === undefined && grantToken === undefined) return undefined

  const cleanedLabel = cleanArkmeAssetDisplayTitle(label)
  const title = cleanedLabel !== '' && cleanedLabel !== trimmed
    ? cleanedLabel
    : (fileNameHint ?? fileAssetUid ?? '文件产物')

  return {
    ...(fileAssetUid === undefined ? {} : { fileAssetUid }),
    ...(grantToken === undefined ? {} : { grantToken }),
    title,
    ...(mimeHint === undefined ? {} : { mimeHint }),
    ...(fileNameHint === undefined ? {} : { fileNameHint }),
    rawUrl: trimmed,
  }
}

export function normalizeArkmeAssetLinkResolveInput(
  input: ArkmeAssetLinkResolveInput,
): { ok: true; value: NormalizedArkmeAssetLinkResolveInput } | { ok: false; message: string } {
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : ''
  let fromUrl: ArkmeAssetLinkReference | undefined
  if (rawUrl !== '') {
    fromUrl = parseArkmeAssetLink(rawUrl)
    if (fromUrl === undefined) {
      return { ok: false, message: '无法识别该文件产物链接' }
    }
  }

  const rawUid = typeof input.fileAssetUid === 'string' ? input.fileAssetUid.trim() : ''
  if (rawUid !== '' && !isValidArkmeAssetUid(rawUid)) {
    return { ok: false, message: '文件资产标识无效' }
  }
  const rawToken = typeof input.grantToken === 'string' ? input.grantToken.trim() : ''
  if (rawToken !== '' && !isValidArkmeAssetGrantToken(rawToken)) {
    return { ok: false, message: '文件访问令牌无效' }
  }
  const rawForwardContextRef = typeof input.forwardContextRef === 'string' ? input.forwardContextRef.trim() : ''
  if (rawForwardContextRef !== '' && !isValidArkmeForwardContextRef(rawForwardContextRef)) {
    return { ok: false, message: '转发来源引用无效' }
  }

  if (fromUrl?.fileAssetUid !== undefined && rawUid !== '' && fromUrl.fileAssetUid !== rawUid) {
    return { ok: false, message: '文件链接与资产标识不一致' }
  }
  if (fromUrl?.grantToken !== undefined && rawToken !== '' && fromUrl.grantToken !== rawToken) {
    return { ok: false, message: '文件链接与访问令牌不一致' }
  }

  const fileAssetUid = rawUid !== '' ? rawUid : fromUrl?.fileAssetUid
  const grantToken = rawToken !== '' ? rawToken : fromUrl?.grantToken
  if (fileAssetUid === undefined && grantToken === undefined) {
    return { ok: false, message: '请提供有效的文件产物链接或资产标识' }
  }

  const fileNameHint = sanitizeArkmeAssetFileName(
    typeof input.fileNameHint === 'string' && input.fileNameHint.trim() !== ''
      ? input.fileNameHint
      : fromUrl?.fileNameHint,
  )
  const mimeHint = sanitizeArkmeAssetMimeHint(
    typeof input.mimeHint === 'string' && input.mimeHint.trim() !== ''
      ? input.mimeHint
      : fromUrl?.mimeHint,
  )

  return {
    ok: true,
    value: {
      ...(fileAssetUid === undefined ? {} : { fileAssetUid }),
      ...(grantToken === undefined ? {} : { grantToken }),
      ...(rawForwardContextRef === '' ? {} : { forwardContextRef: rawForwardContextRef }),
      ...(fileNameHint === '' ? {} : { fileNameHint }),
      ...(mimeHint === undefined ? {} : { mimeHint }),
    },
  }
}

export function fallbackArkmeAssetFileName(fileAssetUid: string, mimeType: string): string {
  const cleanMime = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const extensionByMime: Readonly<Record<string, string>> = {
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/zip': 'zip',
    'text/csv': 'csv',
    'text/markdown': 'md',
    'text/plain': 'txt',
    'application/json': 'json',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/flac': 'flac',
  }
  const ext = extensionByMime[cleanMime]
  const base = sanitizeArkmeAssetFileName(fileAssetUid) || '文件产物'
  if (ext === undefined || base.toLowerCase().endsWith(`.${ext}`)) return base
  return `${base}.${ext}`
}
