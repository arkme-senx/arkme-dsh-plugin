const SAFE_RASTER_SAVE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/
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

export function decodeSafeMiniAppSaveImage(
  rawDataUrl: unknown,
  rawFilename?: unknown,
): SaveImageDecodeResult {
  if (typeof rawDataUrl !== 'string' || rawDataUrl.trim() === '') {
    return { ok: false, error: '图片数据无效，已拒绝保存' }
  }
  const match = SAFE_RASTER_SAVE_IMAGE_DATA_URL_RE.exec(rawDataUrl)
  if (match === null) {
    return { ok: false, error: '仅支持保存 PNG、JPEG、WebP 或 GIF 格式的 base64 图片' }
  }
  const subtype = match[1] as 'png' | 'jpeg' | 'webp' | 'gif'
  const base64 = match[2]!
  if (base64.length === 0 || base64.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    return { ok: false, error: '图片 base64 编码无效，已拒绝保存' }
  }
  const approxBytes = Math.floor((base64.length * 3) / 4)
  if (approxBytes > MAX_SAVE_IMAGE_BYTES) {
    return { ok: false, error: '图片体积过大，已拒绝保存' }
  }
  let binary: string
  try {
    binary = atob(base64)
  } catch {
    return { ok: false, error: '图片 base64 解码失败，已拒绝保存' }
  }
  if (binary.length === 0 || binary.length > MAX_SAVE_IMAGE_BYTES) {
    return { ok: false, error: '图片数据为空或超出限制，已拒绝保存' }
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  const mimeType: SafeSaveImageMimeType = `image/${subtype}`
  const blob = new Blob([bytes], { type: mimeType })
  return {
    ok: true,
    mimeType,
    bytes,
    blob,
    filename: sanitizeSaveImageFilename(rawFilename, mimeType),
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
