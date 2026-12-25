const SAFE_RASTER_SAVE_IMAGE_PREFIX_RE = /^data:image\/(png|jpeg|webp|gif);base64,/
const MAX_SAVE_IMAGE_BYTES = 20 * 1024 * 1024

export type SafeSaveImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const MIME_EXTENSIONS: Readonly<Record<SafeSaveImageMimeType, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export type SaveImageDecodeResult =
  | { ok: true; mimeType: SafeSaveImageMimeType; bytes: Uint8Array<ArrayBuffer>; blob: Blob; filename: string }
  | { ok: false; error: string }

function sanitizeSaveImageFilename(rawFilename: unknown, mimeType: SafeSaveImageMimeType): string {
  const ext = MIME_EXTENSIONS[mimeType]
  if (typeof rawFilename !== 'string') return `miniapp-image.${ext}`
  const cleaned = rawFilename
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 128)
  return cleaned === '' ? `miniapp-image.${ext}` : cleaned
}

function isBase64CharCode(code: number): boolean {
  return (code >= 65 && code <= 90)   // A-Z
    || (code >= 97 && code <= 122)    // a-z
    || (code >= 48 && code <= 57)     // 0-9
    || code === 43                    // +
    || code === 47                    // /
}

/** O(n), zero-backtracking validation shared conceptually with the iframe bridge validator. */
export function validateSafeRasterSaveImageDataUrl(
  rawDataUrl: unknown,
): { ok: true; mimeType: SafeSaveImageMimeType; base64: string; decodedBytes: number } | { ok: false; error: string } {
  if (typeof rawDataUrl !== 'string' || rawDataUrl === '') {
    return { ok: false, error: '图片数据无效，已拒绝保存' }
  }
  const match = SAFE_RASTER_SAVE_IMAGE_PREFIX_RE.exec(rawDataUrl)
  if (match === null) {
    return { ok: false, error: '仅支持保存 PNG、JPEG、WebP 或 GIF 格式的 base64 图片' }
  }
  const base64 = rawDataUrl.slice(match[0].length)
  const len = base64.length
  if (len === 0 || len % 4 !== 0) {
    return { ok: false, error: '图片 base64 编码无效，已拒绝保存' }
  }
  let padding = 0
  if (base64.charCodeAt(len - 1) === 61) padding += 1
  if (len >= 2 && base64.charCodeAt(len - 2) === 61) padding += 1
  if (padding > 2 || (padding === 2 && len < 4)) {
    return { ok: false, error: '图片 base64 编码无效，已拒绝保存' }
  }
  const decodedBytes = (len / 4) * 3 - padding
  if (decodedBytes <= 0 || decodedBytes > MAX_SAVE_IMAGE_BYTES) {
    return { ok: false, error: decodedBytes <= 0 ? '图片数据为空，已拒绝保存' : '图片体积过大，已拒绝保存' }
  }
  const dataEnd = len - padding
  for (let i = 0; i < dataEnd; i += 1) {
    if (!isBase64CharCode(base64.charCodeAt(i))) {
      return { ok: false, error: '图片 base64 编码无效，已拒绝保存' }
    }
  }
  return { ok: true, mimeType: `image/${match[1] as 'png' | 'jpeg' | 'webp' | 'gif'}`, base64, decodedBytes }
}

export function decodeSafeMiniAppSaveImage(
  rawDataUrl: unknown,
  rawFilename?: unknown,
): SaveImageDecodeResult {
  const checked = validateSafeRasterSaveImageDataUrl(rawDataUrl)
  if (!checked.ok) return checked
  try {
    const binary = atob(checked.base64)
    if (binary.length === 0 || binary.length > MAX_SAVE_IMAGE_BYTES) {
      return { ok: false, error: '图片数据为空或超出限制，已拒绝保存' }
    }
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    const blob = new Blob([bytes], { type: checked.mimeType })
    return {
      ok: true,
      mimeType: checked.mimeType,
      bytes,
      blob,
      filename: sanitizeSaveImageFilename(rawFilename, checked.mimeType),
    }
  } catch {
    return { ok: false, error: '图片 base64 解码失败，已拒绝保存' }
  }
}

export interface SaveImageDownloadDeps {
  createObjectURL?: (blob: Blob) => string
  revokeObjectURL?: (url: string) => void
  createAnchor?: () => HTMLAnchorElement
  scheduleRevoke?: (revoke: () => void) => void
}

export function triggerSafeMiniAppSaveImage(
  rawDataUrl: unknown,
  rawFilename?: unknown,
  deps: SaveImageDownloadDeps = {},
): { ok: true; filename: string; mimeType: SafeSaveImageMimeType } | { ok: false; error: string } {
  const decoded = decodeSafeMiniAppSaveImage(rawDataUrl, rawFilename)
  if (!decoded.ok) return decoded
  const createObjectURL = deps.createObjectURL ?? (blob => URL.createObjectURL(blob))
  const revokeObjectURL = deps.revokeObjectURL ?? (url => URL.revokeObjectURL(url))
  const createAnchor = deps.createAnchor ?? (() => document.createElement('a'))
  const scheduleRevoke = deps.scheduleRevoke ?? (revoke => { setTimeout(revoke, 1_000) })

  const objectUrl = createObjectURL(decoded.blob)
  let revoked = false
  const revokeOnce = () => {
    if (revoked) return
    revoked = true
    revokeObjectURL(objectUrl)
  }
  try {
    const anchor = createAnchor()
    anchor.href = objectUrl
    anchor.download = decoded.filename
    anchor.rel = 'noopener'
    anchor.click()
  } catch (error) {
    revokeOnce()
    return { ok: false, error: error instanceof Error ? error.message : '保存图片失败' }
  }
  scheduleRevoke(revokeOnce)
  return { ok: true, filename: decoded.filename, mimeType: decoded.mimeType }
}
