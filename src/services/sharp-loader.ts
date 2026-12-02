import { createRequire } from 'node:module'
import { join } from 'node:path'
import type SharpModule from 'sharp'
import { arkmeDesktopBridgeConfigFromEnv } from './desktop-attention-bridge.js'

export type SharpFn = typeof SharpModule

let cachedSharp: SharpFn | undefined
let configuredHarnessNodeModules: string | undefined

function isModuleNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as { code?: unknown }).code
  return code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND'
}

export function setHarnessNodeModulesPath(directory: string | undefined): void {
  const normalized = directory?.trim()
  configuredHarnessNodeModules = normalized && normalized !== '' ? normalized : undefined
}

export function getHarnessNodeModulesPath(): string | undefined {
  const envDir = process.env.ARKME_HARNESS_NODE_MODULES?.trim()
  return configuredHarnessNodeModules ?? (envDir && envDir !== '' ? envDir : undefined)
}

/**
 * Resolve `sharp` from either the current module graph (dev / Web BFF / Harness)
 * or the sibling Harness `node_modules` tree when Standalone Core runs out of
 * the isolated `releases/<id>/plugin` copy. Never caches a negative miss so
 * installing Harness on demand immediately upgrades image processing live.
 */
export async function loadOptionalSharp(): Promise<SharpFn | undefined> {
  if (cachedSharp !== undefined) return cachedSharp
  try {
    const mod = await import('sharp')
    const resolved = ((mod as { default?: SharpFn }).default ?? mod) as SharpFn
    cachedSharp = resolved
    return resolved
  } catch (error) {
    if (!isModuleNotFound(error)) throw error
  }
  const harnessNodeModules = getHarnessNodeModulesPath()
  if (harnessNodeModules !== undefined) {
    try {
      const requireFromHarness = createRequire(join(harnessNodeModules, 'sharp', 'package.json'))
      const loaded = requireFromHarness('sharp') as SharpFn | { default?: SharpFn }
      const resolved = ((loaded as { default?: SharpFn }).default ?? loaded) as SharpFn
      if (typeof resolved === 'function') {
        cachedSharp = resolved
        return resolved
      }
    } catch (error) {
      if (!isModuleNotFound(error)) throw error
    }
  }
  return undefined
}

export interface InspectedImageBytes {
  readonly format: 'png' | 'jpeg' | 'webp' | 'gif'
  readonly width: number
  readonly height: number
  readonly orientedWidth: number
  readonly orientedHeight: number
}

function readJpegExifOrientation(bytes: Buffer, segmentStart: number, segmentEnd: number): number {
  if (segmentEnd - segmentStart < 14) return 1
  if (bytes.subarray(segmentStart, segmentStart + 6).toString('ascii') !== 'Exif\0\0') return 1
  const tiff = segmentStart + 6
  if (tiff + 8 > segmentEnd) return 1
  const endian = bytes.subarray(tiff, tiff + 2).toString('ascii')
  const le = endian === 'II'
  if (!le && endian !== 'MM') return 1
  const read16 = (off: number) => le ? bytes.readUInt16LE(off) : bytes.readUInt16BE(off)
  const read32 = (off: number) => le ? bytes.readUInt32LE(off) : bytes.readUInt32BE(off)
  if (read16(tiff + 2) !== 42) return 1
  const ifd0Offset = read32(tiff + 4)
  const ifd0 = tiff + ifd0Offset
  if (ifd0 < tiff || ifd0 + 2 > segmentEnd) return 1
  const count = read16(ifd0)
  for (let index = 0; index < count; index += 1) {
    const entry = ifd0 + 2 + index * 12
    if (entry + 12 > segmentEnd) break
    if (read16(entry) === 0x0112 && read16(entry + 2) === 3 && read32(entry + 4) >= 1) {
      const orientation = read16(entry + 8)
      return orientation >= 1 && orientation <= 8 ? orientation : 1
    }
  }
  return 1
}

/**
 * Pure-JS structural & dimension inspection for PNG, JPEG (including EXIF
 * orientation), WebP, and GIF when native `sharp` is unavailable.
 */
export function inspectImageBytes(bytes: Buffer): InspectedImageBytes | undefined {
  if (bytes.length >= 33 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    let offset = 8
    let width = 0
    let height = 0
    let sawIdat = false
    let sawIend = false
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset)
      const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
      const dataStart = offset + 8
      const next = dataStart + length + 4
      if (next > bytes.length || length > 0x7fffffff) return undefined
      if (type === 'IHDR' && length === 13) {
        width = bytes.readUInt32BE(dataStart)
        height = bytes.readUInt32BE(dataStart + 4)
      } else if (type === 'IDAT') {
        sawIdat = true
      } else if (type === 'IEND') {
        sawIend = true
        break
      }
      offset = next
    }
    if (width > 0 && height > 0 && sawIdat && sawIend) {
      return { format: 'png', width, height, orientedWidth: width, orientedHeight: height }
    }
    return undefined
  }
  if (bytes.length >= 14 && (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0 && bytes[bytes.length - 1] === 0x3b) {
      return { format: 'gif', width, height, orientedWidth: width, orientedHeight: height }
    }
    return undefined
  }
  if (bytes.length >= 30 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    const declaredSize = bytes.readUInt32LE(4) + 8
    if (declaredSize > bytes.length) return undefined
    const chunk = bytes.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      return width > 0 && height > 0 ? { format: 'webp', width, height, orientedWidth: width, orientedHeight: height } : undefined
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = bytes.readUInt16LE(26) & 0x3fff
      const height = bytes.readUInt16LE(28) & 0x3fff
      return width > 0 && height > 0 ? { format: 'webp', width, height, orientedWidth: width, orientedHeight: height } : undefined
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { format: 'webp', width, height, orientedWidth: width, orientedHeight: height } : undefined
    }
    return undefined
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    let width = 0
    let height = 0
    let orientation = 1
    let sawSos = false
    while (offset + 2 <= bytes.length) {
      if (bytes[offset] !== 0xff) break
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
      if (offset >= bytes.length) break
      const marker = bytes[offset]!
      offset += 1
      if (marker === 0xd9) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > bytes.length) break
      const segmentLength = bytes.readUInt16BE(offset)
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break
      if (marker === 0xe1) {
        orientation = readJpegExifOrientation(bytes, offset + 2, offset + segmentLength)
      } else if (marker === 0xda) {
        sawSos = true
        break
      } else {
        const isSof = (marker >= 0xc0 && marker <= 0xc3)
          || (marker >= 0xc5 && marker <= 0xc7)
          || (marker >= 0xc9 && marker <= 0xcb)
          || (marker >= 0xcd && marker <= 0xcf)
        if (isSof && segmentLength >= 7) {
          height = bytes.readUInt16BE(offset + 3)
          width = bytes.readUInt16BE(offset + 5)
        }
      }
      offset += segmentLength
    }
    const hasEoi = bytes.length >= 2 && bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) >= Math.max(2, offset)
    if (width > 0 && height > 0 && sawSos && hasEoi) {
      const swap = orientation >= 5 && orientation <= 8
      return {
        format: 'jpeg',
        width,
        height,
        orientedWidth: swap ? height : width,
        orientedHeight: swap ? width : height,
      }
    }
  }
  return undefined
}

export async function requestDesktopImageBridge(
  action: 'image.squareProfile' | 'image.validate' | 'image.thumbnail',
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<Record<string, unknown> | undefined> {
  const config = arkmeDesktopBridgeConfigFromEnv(process.env)
  if (config === undefined) return undefined
  const imageEndpoint = new URL('/v1/image', config.endpoint).toString()
  const response = await fetch(imageEndpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      schemaVersion: 1,
      sessionId: config.sessionId,
      action,
      payload,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === 404 || response.status === 501) return undefined
  if (!response.ok) {
    throw new Error(`desktop image bridge returned HTTP ${String(response.status)}`)
  }
  const body = await response.json() as { ok?: unknown; value?: unknown }
  if (body?.ok !== true || typeof body.value !== 'object' || body.value === null || Array.isArray(body.value)) {
    throw new Error('desktop image bridge returned an invalid response')
  }
  return body.value as Record<string, unknown>
}
