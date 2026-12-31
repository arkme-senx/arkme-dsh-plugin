// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端 EXIF 校正有界 WebP 缩略图派生与安全回退契约)
import type { ArkmeImageBytes, ArkmeImageMediaType } from '../types.js'
import { loadOptionalSharp, requestDesktopImageBridge } from './sharp-loader.js'
import { imageMediaType } from './media-service/shared.js'

export const GALLERY_THUMBNAIL_MAX_SIDE = 512
export const GALLERY_THUMBNAIL_QUALITY = 80
export const GALLERY_THUMBNAIL_MAX_BYTES = 192 * 1024
export const GALLERY_THUMBNAIL_MAX_INPUT_BYTES = 20 * 1024 * 1024
const MAX_DERIVE_CONCURRENCY = 4

export interface DerivedGalleryThumbnail {
  readonly data: Uint8Array
  readonly mediaType: ArkmeImageMediaType
  readonly bytes: number
  readonly width: number
  readonly height: number
}

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

let activeDerives = 0
const deriveQueue: Array<{ start: () => void; cancel: () => void }> = []

function drainDeriveQueue(): void {
  while (activeDerives < MAX_DERIVE_CONCURRENCY && deriveQueue.length > 0) {
    deriveQueue.shift()!.start()
  }
}

function runInDeriveSlot<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const entry = {
      cancel: () => {
        if (settled) return
        settled = true
        const idx = deriveQueue.indexOf(entry)
        if (idx >= 0) deriveQueue.splice(idx, 1)
        reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
      },
      start: () => {
        signal?.removeEventListener('abort', entry.cancel)
        if (settled) return
        if (signal?.aborted) {
          settled = true
          reject(signal.reason)
          return
        }
        activeDerives += 1
        void work().then(
          value => { settled = true; resolve(value) },
          error => { settled = true; reject(error) },
        ).finally(() => {
          activeDerives -= 1
          drainDeriveQueue()
        })
      },
    }
    signal?.addEventListener('abort', entry.cancel, { once: true })
    deriveQueue.push(entry)
    drainDeriveQueue()
  })
}

function validDimension(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= 65_535
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)) >>> 0
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16) | ((bytes[offset + 3] ?? 0) << 24)) >>> 0
}

function parseExifOrientation(bytes: Uint8Array, segmentStart: number, segmentEnd: number): number {
  // APP1 payload begins with "Exif\0\0" followed by TIFF header ("II" or "MM").
  if (segmentEnd - segmentStart < 14) return 1
  if (
    bytes[segmentStart] !== 0x45 || bytes[segmentStart + 1] !== 0x78
    || bytes[segmentStart + 2] !== 0x69 || bytes[segmentStart + 3] !== 0x66
    || bytes[segmentStart + 4] !== 0x00 || bytes[segmentStart + 5] !== 0x00
  ) {
    return 1
  }
  const tiff = segmentStart + 6
  const littleEndian = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49
  const bigEndian = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d
  if (!littleEndian && !bigEndian) return 1
  const r16 = littleEndian ? readUint16LE : readUint16BE
  const r32 = littleEndian ? readUint32LE : readUint32BE
  if (r16(bytes, tiff + 2) !== 42) return 1
  const ifdOffset = r32(bytes, tiff + 4)
  const ifd = tiff + ifdOffset
  if (ifd < tiff || ifd + 2 > segmentEnd) return 1
  const count = Math.min(128, r16(bytes, ifd))
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12
    if (entry + 12 > segmentEnd) break
    if (r16(bytes, entry) === 0x0112) {
      const value = r16(bytes, entry + 8)
      return value >= 1 && value <= 8 ? value : 1
    }
  }
  return 1
}

/** Pure-TypeScript image dimension parser for PNG, GIF, WebP and EXIF-oriented JPEG. */
export function parseImageDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.byteLength < 10) return undefined
  // PNG
  if (
    bytes.byteLength >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    const width = readUint32BE(bytes, 16)
    const height = readUint32BE(bytes, 20)
    return validDimension(width) && validDimension(height) ? { width, height } : undefined
  }
  // GIF
  if (
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
    && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const width = readUint16LE(bytes, 6)
    const height = readUint16LE(bytes, 8)
    return validDimension(width) && validDimension(height) ? { width, height } : undefined
  }
  // WebP
  if (
    bytes.byteLength >= 30
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const tag = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (tag === 'VP8X' && bytes.byteLength >= 30) {
      const width = 1 + ((bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) >>> 0)
      const height = 1 + ((bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) >>> 0)
      return validDimension(width) && validDimension(height) ? { width, height } : undefined
    }
    if (tag === 'VP8L' && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
      const bits = readUint32LE(bytes, 21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >>> 14) & 0x3fff) + 1
      return validDimension(width) && validDimension(height) ? { width, height } : undefined
    }
    if (tag === 'VP8 ' && bytes.byteLength >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readUint16LE(bytes, 26) & 0x3fff
      const height = readUint16LE(bytes, 28) & 0x3fff
      return validDimension(width) && validDimension(height) ? { width, height } : undefined
    }
    return undefined
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    let orientation = 1
    let segments = 0
    while (offset + 4 <= bytes.byteLength && segments < 256) {
      segments += 1
      while (offset < bytes.byteLength && bytes[offset] !== 0xff) offset += 1
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1
      if (offset >= bytes.byteLength) break
      const marker = bytes[offset]!
      offset += 1
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > bytes.byteLength) break
      const length = readUint16BE(bytes, offset)
      if (length < 2 || offset + length > bytes.byteLength) break
      if (marker === 0xe1 && orientation === 1) {
        orientation = parseExifOrientation(bytes, offset + 2, offset + length)
      }
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof && length >= 7) {
        const rawHeight = readUint16BE(bytes, offset + 3)
        const rawWidth = readUint16BE(bytes, offset + 5)
        const swapped = orientation >= 5 && orientation <= 8
        const width = swapped ? rawHeight : rawWidth
        const height = swapped ? rawWidth : rawHeight
        return validDimension(width) && validDimension(height) ? { width, height } : undefined
      }
      offset += length
    }
  }
  return undefined
}

/**
 * Derive an EXIF-oriented, aspect-preserving WebP gallery thumbnail (longest side <= maxSide)
 * suitable for message lists and cards. Falls back gracefully to desktop native bridge or
 * bounded original bytes when sharp is unavailable.
 */
export async function deriveGalleryThumbnail(
  image: ArkmeImageBytes,
  options: {
    maxSide?: number
    quality?: number
    maxBytes?: number
    signal?: AbortSignal
  } = {},
): Promise<DerivedGalleryThumbnail | undefined> {
  if (image.bytes <= 0 || image.bytes > GALLERY_THUMBNAIL_MAX_INPUT_BYTES) return undefined
  const detectedType = imageMediaType(image.data) ?? image.mediaType
  if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(detectedType)) return undefined

  const maxSide = Math.max(64, Math.min(1024, Math.trunc(options.maxSide ?? GALLERY_THUMBNAIL_MAX_SIDE)))
  const quality = Math.max(50, Math.min(92, Math.trunc(options.quality ?? GALLERY_THUMBNAIL_QUALITY)))
  const maxBytes = Math.max(16 * 1024, Math.min(512 * 1024, Math.trunc(options.maxBytes ?? GALLERY_THUMBNAIL_MAX_BYTES)))
  const originalDimensions = parseImageDimensions(image.data)

  return await runInDeriveSlot(options.signal, async () => {
    options.signal?.throwIfAborted()
    try {
      const sharp = await loadOptionalSharp()
      if (sharp !== undefined) {
        const pipeline = sharp(image.data, { limitInputPixels: 40_000_000, animated: false, failOn: 'none' }).rotate()
        let naturalWidth = originalDimensions?.width ?? 0
        let naturalHeight = originalDimensions?.height ?? 0
        if (naturalWidth <= 0 || naturalHeight <= 0) {
          const meta = await pipeline.clone().metadata().catch(() => undefined)
          if (meta && typeof meta.width === 'number' && typeof meta.height === 'number') {
            const swapped = typeof meta.orientation === 'number' && meta.orientation >= 5 && meta.orientation <= 8
            naturalWidth = swapped ? meta.height : meta.width
            naturalHeight = swapped ? meta.width : meta.height
          }
        }
        const output = await pipeline
          .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality })
          .toBuffer()
        options.signal?.throwIfAborted()
        if (output.byteLength > 0 && output.byteLength <= maxBytes) {
          const thumbDims = parseImageDimensions(output)
          const width = naturalWidth > 0 ? naturalWidth : (thumbDims?.width ?? 0)
          const height = naturalHeight > 0 ? naturalHeight : (thumbDims?.height ?? 0)
          // Keep original only if it is already smaller, non-GIF, and within dimensions.
          if (
            detectedType !== 'image/gif'
            && image.bytes <= output.byteLength
            && image.bytes <= maxBytes
            && width > 0 && width <= maxSide && height > 0 && height <= maxSide
          ) {
            return { data: Uint8Array.from(image.data), mediaType: detectedType, bytes: image.bytes, width, height }
          }
          return { data: Uint8Array.from(output), mediaType: 'image/webp', bytes: output.byteLength, width, height }
        }
      }
    } catch (error) {
      if (options.signal?.aborted) throw error
    }

    // Desktop native bridge fallback when sharp is unavailable (PNG/JPEG).
    if ((detectedType === 'image/png' || detectedType === 'image/jpeg') && image.bytes > 24 * 1024) {
      try {
        const raw = Buffer.isBuffer(image.data)
          ? image.data
          : Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength)
        const bridged = await requestDesktopImageBridge('image.thumbnail', {
          contentBase64: raw.toString('base64'),
          maxSide,
          quality,
          maxBytes,
        }, 5_000).catch(() => undefined)
        options.signal?.throwIfAborted()
        if (typeof bridged?.thumbnailBase64 === 'string' && bridged.thumbnailBase64 !== '') {
          const output = Buffer.from(bridged.thumbnailBase64, 'base64')
          const outType = imageMediaType(output) ?? 'image/jpeg'
          if (output.byteLength > 0 && output.byteLength <= maxBytes) {
            const thumbDims = parseImageDimensions(output)
            return {
              data: Uint8Array.from(output),
              mediaType: outType,
              bytes: output.byteLength,
              width: originalDimensions?.width ?? thumbDims?.width ?? 0,
              height: originalDimensions?.height ?? thumbDims?.height ?? 0,
            }
          }
        }
      } catch (error) {
        if (options.signal?.aborted) throw error
      }
    }

    // Small valid image fallback only when intrinsic dimensions are verified and already within maxSide.
    if (
      detectedType !== 'image/gif'
      && image.bytes <= maxBytes
      && originalDimensions !== undefined
      && originalDimensions.width <= maxSide
      && originalDimensions.height <= maxSide
    ) {
      return {
        data: Uint8Array.from(image.data),
        mediaType: detectedType,
        bytes: image.bytes,
        width: originalDimensions.width,
        height: originalDimensions.height,
      }
    }
    return undefined
  })
}
