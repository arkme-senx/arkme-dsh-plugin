export interface GalleryImageDimensions { width: number; height: number }

// Keys may be stable viewer-scoped asset identities or authorized media URLs.
// Keep only a bounded in-memory size cache; clear on account switch.
const sizes = new Map<string, GalleryImageDimensions>()
const maxCachedSizes = 1024

export function galleryImageDimensions(key: string): GalleryImageDimensions | undefined {
  return sizes.get(key)
}

export function rememberGalleryImageDimensions(key: string, width: number, height: number): GalleryImageDimensions | undefined {
  if (!key || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined
  const dimensions = { width, height }
  sizes.delete(key)
  sizes.set(key, dimensions)
  if (sizes.size > maxCachedSizes) sizes.delete(sizes.keys().next().value!)
  return dimensions
}

export function clearGalleryImageDimensions(): void {
  sizes.clear()
}

export function isLongGalleryImage(dimensions: GalleryImageDimensions): boolean {
  const ratio = dimensions.width / dimensions.height
  return ratio >= 2.4 || ratio <= 1 / 2.4
}

export function singleGalleryImageSize(dimensions: GalleryImageDimensions): GalleryImageDimensions {
  const scale = Math.min(1, 360 / dimensions.width, 280 / dimensions.height)
  // Preserve the image itself even for extreme strips, with a usable hit area.
  return { width: Math.max(48, dimensions.width * scale), height: Math.max(48, dimensions.height * scale) }
}
