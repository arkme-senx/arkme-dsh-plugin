// PARITY_SPEC: docs/feature-parity/desktop-image-preview-window.md
export type ImagePreviewRotation = 0 | 90 | 180 | 270

export function rotateImagePreview(current: ImagePreviewRotation, delta: 90 | -90): ImagePreviewRotation {
  const next = ((current + delta) % 360 + 360) % 360
  return (next === 90 || next === 180 || next === 270 ? next : 0)
}

export function rotatedImageDimensions(
  width: number,
  height: number,
  rotation: ImagePreviewRotation,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 }
  return rotation === 90 || rotation === 270
    ? { width: height, height: width }
    : { width, height }
}

export function computeImageFitScale(
  viewportWidth: number,
  viewportHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  rotation: ImagePreviewRotation = 0,
  options?: { allowUpscale?: boolean },
): number {
  const { width, height } = rotatedImageDimensions(naturalWidth, naturalHeight, rotation)
  if (viewportWidth <= 0 || viewportHeight <= 0 || width <= 0 || height <= 0) return 1
  const fit = Math.min(viewportWidth / width, viewportHeight / height)
  if (!Number.isFinite(fit) || fit <= 0) return 1
  return options?.allowUpscale === false ? Math.min(1, fit) : fit
}

export function computeImageZoomBounds(fitScale: number): { minScale: number; maxScale: number } {
  const safeFit = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1
  const minScale = Math.min(safeFit, Math.max(0.001, Math.min(0.1, safeFit * 0.5)))
  const maxScale = Math.max(safeFit * 4, Math.max(5, Math.min(8, safeFit * 5)))
  return { minScale, maxScale }
}

export function clampImageZoomScale(scale: number, minScale: number, maxScale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return minScale
  return Math.min(maxScale, Math.max(minScale, scale))
}

export function sliderToZoomScale(sliderValue: number, minScale: number, maxScale: number, sliderMax = 1000): number {
  if (sliderMax <= 0 || minScale <= 0 || maxScale <= minScale) return minScale
  const t = Math.min(1, Math.max(0, sliderValue / sliderMax))
  return clampImageZoomScale(minScale * Math.pow(maxScale / minScale, t), minScale, maxScale)
}

export function zoomScaleToSlider(scale: number, minScale: number, maxScale: number, sliderMax = 1000): number {
  if (sliderMax <= 0 || minScale <= 0 || maxScale <= minScale) return 0
  const clamped = clampImageZoomScale(scale, minScale, maxScale)
  const ratio = Math.log(clamped / minScale) / Math.log(maxScale / minScale)
  return Math.round(Math.min(sliderMax, Math.max(0, ratio * sliderMax)))
}

export function normalizeWheelZoomFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1
  const normalized = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 320 : deltaY
  // Chromium synthesizes macOS trackpad two-finger pinch as ctrlKey + fine pixel wheel.
  const sensitivity = ctrlKey ? 0.01 : 0.0022
  const rawFactor = Math.exp(-normalized * sensitivity)
  return Math.min(1.28, Math.max(0.78, rawFactor))
}

export function clampImagePan(
  panX: number,
  panY: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  rotation: ImagePreviewRotation = 0,
): { panX: number; panY: number } {
  if (viewportWidth <= 0 || viewportHeight <= 0 || naturalWidth <= 0 || naturalHeight <= 0 || !Number.isFinite(scale) || scale <= 0) {
    return { panX: 0, panY: 0 }
  }
  const rotated = rotatedImageDimensions(naturalWidth, naturalHeight, rotation)
  const visualWidth = rotated.width * scale
  const visualHeight = rotated.height * scale
  const maxPanX = Math.max(0, (visualWidth - viewportWidth) / 2)
  const maxPanY = Math.max(0, (visualHeight - viewportHeight) / 2)
  return {
    panX: maxPanX <= 0.5 ? 0 : Math.min(maxPanX, Math.max(-maxPanX, Number.isFinite(panX) ? panX : 0)),
    panY: maxPanY <= 0.5 ? 0 : Math.min(maxPanY, Math.max(-maxPanY, Number.isFinite(panY) ? panY : 0)),
  }
}

export function zoomAroundViewportPoint(options: {
  scale: number
  nextScale: number
  panX: number
  panY: number
  anchorX: number
  anchorY: number
  viewportWidth: number
  viewportHeight: number
  naturalWidth: number
  naturalHeight: number
  rotation?: ImagePreviewRotation
}): { scale: number; panX: number; panY: number } {
  const {
    scale,
    nextScale,
    panX,
    panY,
    anchorX,
    anchorY,
    viewportWidth,
    viewportHeight,
    naturalWidth,
    naturalHeight,
    rotation = 0,
  } = options
  if (scale <= 0 || nextScale <= 0) return { scale: Math.max(0.01, nextScale), panX: 0, panY: 0 }
  const ratio = nextScale / scale
  const relX = anchorX - viewportWidth / 2
  const relY = anchorY - viewportHeight / 2
  const nextPanX = relX - (relX - panX) * ratio
  const nextPanY = relY - (relY - panY) * ratio
  const clamped = clampImagePan(nextPanX, nextPanY, nextScale, viewportWidth, viewportHeight, naturalWidth, naturalHeight, rotation)
  return { scale: nextScale, ...clamped }
}

export interface AdaptiveImageWindowSize {
  contentWidth: number
  contentHeight: number
  stageWidth: number
  stageHeight: number
}

const IMAGE_MIN_CONTENT_WIDTH = 320
const IMAGE_MIN_CONTENT_HEIGHT = 260
const IMAGE_NARROW_TOOLBAR_BREAKPOINT = 460
const IMAGE_HEADER_HEIGHT = 38
const IMAGE_CAPTION_HEIGHT = 54
const IMAGE_TOOLBAR_SINGLE_ROW_HEIGHT = 46
const IMAGE_TOOLBAR_WRAPPED_HEIGHT = 80
export const PREVIEW_NATIVE_TITLEBAR_HEIGHT = 28

export function computeAdaptiveImageContentSize(options: {
  naturalWidth: number
  naturalHeight: number
  rotation?: ImagePreviewRotation
  screenWidth: number
  screenHeight: number
  hasHeader?: boolean
  hasCaption?: boolean
}): AdaptiveImageWindowSize {
  const {
    naturalWidth,
    naturalHeight,
    rotation = 0,
    screenWidth,
    screenHeight,
    hasHeader = true,
    hasCaption = false,
  } = options
  const safeScreenW = Number.isFinite(screenWidth) && screenWidth > 0 ? screenWidth : 1440
  const safeScreenH = Number.isFinite(screenHeight) && screenHeight > 0 ? screenHeight : 900
  const rotated = rotatedImageDimensions(naturalWidth, naturalHeight, rotation)
  if (rotated.width <= 0 || rotated.height <= 0) {
    return { contentWidth: 640, contentHeight: 520, stageWidth: 640, stageHeight: 436 }
  }

  const maxContentW = Math.max(IMAGE_MIN_CONTENT_WIDTH, Math.floor(safeScreenW * 0.84))
  const maxContentH = Math.max(IMAGE_MIN_CONTENT_HEIGHT, Math.floor(safeScreenH * 0.84) - PREVIEW_NATIVE_TITLEBAR_HEIGHT)
  const headerH = hasHeader ? IMAGE_HEADER_HEIGHT : 0
  const captionH = hasCaption ? IMAGE_CAPTION_HEIGHT : 0

  const prelimMaxStageH = Math.max(120, maxContentH - headerH - captionH - IMAGE_TOOLBAR_SINGLE_ROW_HEIGHT)
  const prelimScale = Math.min(1, maxContentW / rotated.width, prelimMaxStageH / rotated.height)
  const prelimStageW = Math.round(rotated.width * prelimScale)
  const toolbarH = prelimStageW < IMAGE_NARROW_TOOLBAR_BREAKPOINT ? IMAGE_TOOLBAR_WRAPPED_HEIGHT : IMAGE_TOOLBAR_SINGLE_ROW_HEIGHT

  const maxStageH = Math.max(120, maxContentH - headerH - captionH - toolbarH)
  const finalScale = Math.min(1, maxContentW / rotated.width, maxStageH / rotated.height)
  const stageWidth = Math.max(1, Math.round(rotated.width * finalScale))
  const stageHeight = Math.max(1, Math.round(rotated.height * finalScale))
  const contentWidth = Math.max(IMAGE_MIN_CONTENT_WIDTH, Math.min(maxContentW, stageWidth))
  const contentHeight = Math.max(IMAGE_MIN_CONTENT_HEIGHT, Math.min(maxContentH, stageHeight + headerH + captionH + toolbarH))
  return { contentWidth, contentHeight, stageWidth, stageHeight }
}
