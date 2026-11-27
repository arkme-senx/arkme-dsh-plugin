/**
 * Stage 1 H.265 (HEVC) compatibility guard and automatic H.264 fallback helper.
 *
 * Defaults to H.264 unless hardware-accelerated HEVC decoding is explicitly confirmed
 * via `HTMLMediaElement.canPlayType` AND `navigator.mediaCapabilities.decodingInfo`.
 */

export interface ArkmeVideoVariants {
  h264Url?: string
  hevcUrl?: string
  posterUrl?: string
}

const HEVC_CODEC_MIME = 'video/mp4; codecs="hvc1.1.6.L93.B0"'

let cachedHevcCapability: boolean | undefined

export function getCachedHevcCapability(): boolean | undefined {
  return cachedHevcCapability
}

export function resetHevcCapabilityCacheForTesting(): void {
  cachedHevcCapability = undefined
}

/**
 * Synchronous codec check via `HTMLVideoElement.canPlayType`.
 * Returns true only when the browser reports `'probably'` for HEVC Main profile.
 */
export function canPlayHevcSync(): boolean {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return false
  }
  try {
    const video = document.createElement('video')
    if (typeof video?.canPlayType !== 'function') return false
    return video.canPlayType(HEVC_CODEC_MIME) === 'probably'
  } catch {
    return false
  }
}

/**
 * Confirms hardware-accelerated HEVC support using `canPlayType` + `MediaCapabilities.decodingInfo`.
 * Defaults to `false` (prefer H.264) whenever hardware HEVC cannot be confirmed.
 */
export async function canPlayHevc(): Promise<boolean> {
  if (cachedHevcCapability !== undefined) return cachedHevcCapability
  if (!canPlayHevcSync()) {
    cachedHevcCapability = false
    return false
  }
  const mediaCapabilities = typeof navigator !== 'undefined' ? navigator.mediaCapabilities : undefined
  if (typeof mediaCapabilities?.decodingInfo !== 'function') {
    // Cannot confirm hardware power-efficient HEVC decoding: default safely to H.264.
    cachedHevcCapability = false
    return false
  }
  try {
    const info = await mediaCapabilities.decodingInfo({
      type: 'file',
      video: {
        contentType: HEVC_CODEC_MIME,
        width: 1920,
        height: 1080,
        bitrate: 2_000_000,
        framerate: 30,
      },
    })
    cachedHevcCapability = Boolean(info?.supported && info?.powerEfficient)
    return cachedHevcCapability
  } catch {
    cachedHevcCapability = false
    return false
  }
}

/**
 * Selects the initial playback URL and ordered fallback chain (ending with `primaryUrl`
 * as terminal fallback when distinct from variant URLs).
 * Always defaults to H.264 unless `hardwareHevcSupported` is confirmed true.
 */
export function selectVideoVariantSource(
  primaryUrl: string,
  variants?: ArkmeVideoVariants,
  hardwareHevcSupported = false,
): { src: string; fallbackUrl?: string; fallbackUrls: string[] } {
  const original = primaryUrl.trim()
  const h264Url = variants?.h264Url?.trim()
  const hevcUrl = variants?.hevcUrl?.trim()
  const ordered: string[] = []
  const pushUnique = (candidate: string | undefined): void => {
    if (candidate && !ordered.includes(candidate)) ordered.push(candidate)
  }
  if (hardwareHevcSupported && hevcUrl) {
    pushUnique(hevcUrl)
    pushUnique(h264Url)
    pushUnique(original)
  } else {
    pushUnique(h264Url)
    pushUnique(original)
  }
  const src = ordered[0] ?? primaryUrl
  const fallbackUrls = ordered.slice(1)
  return {
    src,
    ...(fallbackUrls[0] === undefined ? {} : { fallbackUrl: fallbackUrls[0] }),
    fallbackUrls,
  }
}

/**
 * Creates a single-pass `onError` handler that steps through `fallbackUrls` (or `fallbackUrl`)
 * before invoking `onTerminalError`.
 */
export function createVideoFallbackErrorHandler(options: {
  fallbackUrl?: string | undefined
  fallbackUrls?: readonly string[] | undefined
  onFallback: (nextUrl: string) => void
  onTerminalError?: (() => void) | undefined
}): () => void {
  const queue = options.fallbackUrls !== undefined
    ? [...options.fallbackUrls]
    : options.fallbackUrl !== undefined ? [options.fallbackUrl] : []
  let index = 0
  return () => {
    const next = queue[index]
    if (next !== undefined) {
      index += 1
      options.onFallback(next)
      return
    }
    options.onTerminalError?.()
  }
}

export function parseVideoVariants(raw: unknown): ArkmeVideoVariants | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const trim = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  const h264Url = trim(record.h264_url ?? record.h264Url)
  const hevcUrl = trim(record.hevc_url ?? record.hevcUrl)
  const posterUrl = trim(record.poster_url ?? record.posterUrl)
  if (h264Url === undefined && hevcUrl === undefined && posterUrl === undefined) return undefined
  return {
    ...(h264Url === undefined ? {} : { h264Url }),
    ...(hevcUrl === undefined ? {} : { hevcUrl }),
    ...(posterUrl === undefined ? {} : { posterUrl }),
  }
}
