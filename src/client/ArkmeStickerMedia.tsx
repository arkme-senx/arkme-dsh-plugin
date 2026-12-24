import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react'
import { tr, useArkmeLocale } from './locale.js'
import { renderAdmittedMediaImage } from './admitted-media-image.js'

export type StickerMediaPlaybackState = 'static' | 'playing' | 'paused'

export interface ResolveStickerMediaStateInput {
  isAnimated: boolean
  previewUrl?: string | undefined
  thumbUrl?: string | undefined
  pausedFrameUrl?: string | undefined
  playAnimation: boolean
  animateOnHover: boolean
  inViewport: boolean
  pageVisible: boolean
  hoveredOrFocused: boolean
}

export interface ResolvedStickerMediaState {
  src: string | undefined
  playback: StickerMediaPlaybackState
  shouldPlay: boolean
  /** True when an animated preview exists but playback is paused and no static thumb/frame is available. */
  pausedWithoutStaticFrame: boolean
}

export function safeStickerMediaUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (
    /^https?:\/\//iu.test(value)
    || value.startsWith('/arkme-self/')
    || value.startsWith('data:image/')
    || value.startsWith('blob:')
  ) {
    return value
  }
  return undefined
}

export function resolveStickerMediaState(
  input: ResolveStickerMediaStateInput,
): ResolvedStickerMediaState {
  const safePreview = safeStickerMediaUrl(input.previewUrl)
  const safeThumb = safeStickerMediaUrl(input.thumbUrl)
  const safePausedFrame = safeStickerMediaUrl(input.pausedFrameUrl)

  if (!input.isAnimated) {
    const src = input.playAnimation
      ? (safePreview ?? safeThumb)
      : (safeThumb ?? safePreview)
    return { src, playback: 'static', shouldPlay: false, pausedWithoutStaticFrame: false }
  }

  const canAnimateNow = input.inViewport
    && input.pageVisible
    && (input.playAnimation || (input.animateOnHover && input.hoveredOrFocused))

  if (canAnimateNow) {
    const src = safePreview ?? safeThumb
    const playing = safePreview !== undefined
    return {
      src,
      playback: playing ? 'playing' : 'paused',
      shouldPlay: playing,
      pausedWithoutStaticFrame: false,
    }
  }

  // Never fall back to loading an animated preview URL while paused; when no static
  // thumb or captured first frame exists, signal a fixed-size paused placeholder.
  const staticSrc = safeThumb ?? safePausedFrame
  return {
    src: staticSrc,
    playback: 'paused',
    shouldPlay: false,
    pausedWithoutStaticFrame: staticSrc === undefined && safePreview !== undefined,
  }
}

const pageVisibilityListeners = new Set<() => void>()
let visibilitySubscribed = false

function handleDocumentVisibilityChange(): void {
  for (const listener of pageVisibilityListeners) listener()
}

function subscribeDocumentPageVisible(listener: () => void): () => void {
  pageVisibilityListeners.add(listener)
  if (!visibilitySubscribed && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleDocumentVisibilityChange)
    visibilitySubscribed = true
  }
  return () => {
    pageVisibilityListeners.delete(listener)
    if (pageVisibilityListeners.size === 0 && visibilitySubscribed && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleDocumentVisibilityChange)
      visibilitySubscribed = false
    }
  }
}

function getDocumentPageVisible(): boolean {
  if (typeof document === 'undefined') return true
  return document.visibilityState !== 'hidden'
}

function useDocumentPageVisible(): boolean {
  return useSyncExternalStore(
    subscribeDocumentPageVisible,
    getDocumentPageVisible,
    () => true,
  )
}

type ViewportCallback = (isIntersecting: boolean) => void
let sharedViewportObserver: IntersectionObserver | undefined
let sharedViewportObserverCtor: typeof IntersectionObserver | undefined
const viewportCallbacks = new Map<Element, ViewportCallback>()

function observeStickerViewport(element: Element, callback: ViewportCallback): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    callback(true)
    return () => {}
  }
  if (sharedViewportObserver === undefined || sharedViewportObserverCtor !== IntersectionObserver) {
    sharedViewportObserver?.disconnect()
    viewportCallbacks.clear()
    sharedViewportObserverCtor = IntersectionObserver
    sharedViewportObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        viewportCallbacks.get(entry.target)?.(entry.isIntersecting)
      }
    }, { rootMargin: '48px' })
  }
  viewportCallbacks.set(element, callback)
  sharedViewportObserver.observe(element)
  return () => {
    viewportCallbacks.delete(element)
    sharedViewportObserver?.unobserve(element)
    if (viewportCallbacks.size === 0) {
      sharedViewportObserver?.disconnect()
      sharedViewportObserver = undefined
      sharedViewportObserverCtor = undefined
    }
  }
}

function capturePausedFirstFrame(img: HTMLImageElement): string | undefined {
  if (typeof document === 'undefined') return undefined
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return undefined
  try {
    const maxEdge = 160
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight))
    const width = Math.max(1, Math.round(img.naturalWidth * scale))
    const height = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (ctx === null) return undefined
    ctx.drawImage(img, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/png')
    return dataUrl.startsWith('data:image/') ? dataUrl : undefined
  } catch {
    // Cross-origin stickers or non-canvas environments cleanly skip frame capture.
    return undefined
  }
}

const badgeStyle: CSSProperties = {
  position: 'absolute',
  right: 3,
  bottom: 3,
  padding: '1px 4px',
  borderRadius: 5,
  background: 'rgba(20, 24, 31, .76)',
  color: '#fff',
  fontSize: 10,
  lineHeight: '14px',
  fontWeight: 600,
  letterSpacing: '0.01em',
  pointerEvents: 'none',
  userSelect: 'none',
}

const wrapperBaseStyle: CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 'none',
}

const pausedPlaceholderBaseStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 8,
  background: 'rgba(128, 128, 128, .12)',
  color: 'rgba(128, 128, 128, .85)',
  fontSize: 11,
  lineHeight: '14px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  userSelect: 'none',
}

export interface ArkmeStickerMediaProps {
  isAnimated: boolean
  previewUrl?: string | undefined
  thumbUrl?: string | undefined
  alt: string
  title?: string | undefined
  /** Auto-play animation when visible in viewport & active tab (hero & chat bubbles). */
  playAnimation?: boolean
  /** Animate dense-grid thumbnail only while hovered/focused and visible. */
  animateOnHover?: boolean
  /** Controlled hover/focus state from an outer interactive tile or button. */
  hovered?: boolean
  /** Render crisp "动" corner badge overlay when the sticker is animated. */
  showAnimatedBadge?: boolean
  /** Optional wrapper style (applied when rendering the badge overlay wrapper). */
  style?: CSSProperties | undefined
  /** Style applied to the rendered <img>. */
  imgStyle?: CSSProperties | undefined
  /** Fallback node rendered when neither previewUrl nor thumbUrl is usable. */
  fallback?: ReactNode
  /** Extra data-* attributes forwarded to the rendered <img>. */
  imgDataAttrs?: Readonly<Record<string, string | undefined>>
  onClick?: ((event: ReactMouseEvent<HTMLImageElement>) => void) | undefined
  onError?: ((event: ReactSyntheticEvent<HTMLImageElement>) => void) | undefined
}

export function ArkmeStickerMedia({
  isAnimated,
  previewUrl,
  thumbUrl,
  alt,
  title,
  playAnimation = false,
  animateOnHover = false,
  hovered,
  showAnimatedBadge = false,
  style,
  imgStyle,
  fallback = null,
  imgDataAttrs,
  onClick,
  onError,
}: ArkmeStickerMediaProps) {
  useArkmeLocale()
  const pageVisible = useDocumentPageVisible()
  const [inViewport, setInViewport] = useState(true)
  const [internalHovered, setInternalHovered] = useState(false)
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set())
  const [pausedFrameUrl, setPausedFrameUrl] = useState<string | undefined>()
  const hostRef = useRef<HTMLSpanElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const lastObservedImgRef = useRef<HTMLImageElement | null>(null)
  const [imgNodeVersion, setImgNodeVersion] = useState(0)
  const pausedNodeRef = useRef<HTMLSpanElement>(null)
  const attachImg = useCallback((node: HTMLImageElement | null) => {
    imgRef.current = node
    if (node !== null && lastObservedImgRef.current !== null && lastObservedImgRef.current !== node) {
      setImgNodeVersion(version => version + 1)
    }
    if (node !== null) lastObservedImgRef.current = node
  }, [])

  const safePreview = safeStickerMediaUrl(previewUrl)
  const safeThumb = safeStickerMediaUrl(thumbUrl)

  useEffect(() => {
    setFailedUrls(new Set())
    setPausedFrameUrl(undefined)
    setInternalHovered(false)
  }, [safePreview, safeThumb])

  const shouldObserveViewport = isAnimated && (playAnimation || animateOnHover)
  const usesWrapper = showAnimatedBadge && isAnimated

  const availablePreview = safePreview !== undefined && !failedUrls.has(safePreview) ? safePreview : undefined
  const availableThumb = safeThumb !== undefined && !failedUrls.has(safeThumb) ? safeThumb : undefined
  const availablePausedFrame = availablePreview !== undefined && pausedFrameUrl !== undefined && !failedUrls.has(pausedFrameUrl)
    ? pausedFrameUrl
    : undefined
  const effectiveHovered = hovered !== undefined ? hovered : internalHovered

  const resolved = resolveStickerMediaState({
    isAnimated,
    previewUrl: availablePreview,
    thumbUrl: availableThumb,
    pausedFrameUrl: availablePausedFrame,
    playAnimation,
    animateOnHover,
    inViewport,
    pageVisible,
    hoveredOrFocused: effectiveHovered,
  })
  const hasRenderableNode = resolved.src !== undefined || resolved.pausedWithoutStaticFrame

  useEffect(() => {
    if (!shouldObserveViewport || !hasRenderableNode) {
      setInViewport(true)
      return
    }
    const target: Element | null = usesWrapper
      ? hostRef.current
      : resolved.pausedWithoutStaticFrame
        ? pausedNodeRef.current
        : imgRef.current
    if (target === null) {
      setInViewport(true)
      return
    }
    return observeStickerViewport(target, nextIntersecting => {
      setInViewport(nextIntersecting)
    })
  }, [shouldObserveViewport, usesWrapper, hasRenderableNode, resolved.pausedWithoutStaticFrame, safePreview, safeThumb, imgNodeVersion])

  if (!hasRenderableNode) {
    return <>{fallback}</>
  }

  const extraAttrs: Record<string, string> = {}
  if (imgDataAttrs !== undefined) {
    for (const [key, value] of Object.entries(imgDataAttrs)) {
      if (value !== undefined) extraAttrs[key] = value
    }
  }

  const handleLoad = (event: ReactSyntheticEvent<HTMLImageElement>) => {
    if (
      isAnimated
      && availableThumb === undefined
      && availablePreview !== undefined
      && resolved.src === availablePreview
      && pausedFrameUrl === undefined
    ) {
      const captured = capturePausedFirstFrame(event.currentTarget)
      if (captured !== undefined) setPausedFrameUrl(captured)
    }
  }

  const handleError = (event: ReactSyntheticEvent<HTMLImageElement>) => {
    const failedSrc = resolved.src
    if (failedSrc !== undefined) {
      if (failedSrc === pausedFrameUrl) {
        setPausedFrameUrl(undefined)
      }
      setFailedUrls(current => {
        if (current.has(failedSrc)) return current
        const next = new Set(current)
        next.add(failedSrc)
        return next
      })
      const alternateAvailable =
        (failedSrc === availableThumb && availablePreview !== undefined && availablePreview !== failedSrc)
        || (failedSrc === availablePreview && availableThumb !== undefined && availableThumb !== failedSrc)
      if (alternateAvailable) return
    }
    onError?.(event)
  }

  const interactiveHoverHandlers = animateOnHover && hovered === undefined
    ? {
      onMouseEnter: () => { setInternalHovered(true) },
      onMouseLeave: () => { setInternalHovered(false) },
      onFocus: () => { setInternalHovered(true) },
      onBlur: () => { setInternalHovered(false) },
    }
    : {}

  const mediaNode = resolved.pausedWithoutStaticFrame
    ? <span
      ref={usesWrapper ? undefined : pausedNodeRef}
      role="img"
      aria-label={alt}
      {...(title === undefined ? {} : { title })}
      style={{ ...pausedPlaceholderBaseStyle, ...imgStyle }}
      data-arkme-sticker-playback="paused"
      data-arkme-sticker-paused-placeholder="true"
      {...extraAttrs}
      {...(usesWrapper ? {} : interactiveHoverHandlers)}
      {...(onClick === undefined ? {} : {
        onClick: event => { onClick(event as unknown as ReactMouseEvent<HTMLImageElement>) },
      })}
    >{!usesWrapper ? tr('动') : null}</span>
    : renderAdmittedMediaImage({
      ref: usesWrapper ? undefined : attachImg,
      src: resolved.src,
      alt,
      ...(title === undefined ? {} : { title }),
      draggable: false,
      loading: playAnimation ? undefined : 'lazy',
      decoding: 'async',
      style: imgStyle,
      ...({ 'data-arkme-sticker-playback': resolved.playback } as Record<string, unknown>),
      ...extraAttrs,
      ...(usesWrapper ? {} : interactiveHoverHandlers),
      ...(onClick === undefined ? {} : { onClick }),
      onLoad: handleLoad,
      onError: handleError,
    })

  if (!usesWrapper) {
    return mediaNode
  }

  return <span
    ref={hostRef}
    style={{ ...wrapperBaseStyle, ...style }}
    data-arkme-sticker-media="true"
    data-arkme-sticker-playback={resolved.playback}
    {...interactiveHoverHandlers}
  >
    {mediaNode}
    <span aria-hidden style={badgeStyle} data-arkme-sticker-animated-badge="true">{tr('动')}</span>
  </span>
}
