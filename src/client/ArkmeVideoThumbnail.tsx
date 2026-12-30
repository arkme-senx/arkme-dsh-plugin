import { useContext, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createArkmeSdk } from '../sdk/index.js'
import type { ArkmeContentBlock } from '../types.js'
import { renderAdmittedMediaImage } from './admitted-media-image.js'
import { arkmeAuthStore } from './auth-store.js'
import { tr } from './locale.js'
import { ArkmeMediaAccessContext } from './media-access.js'
import { forgetVideoPreviewFrame, videoPreviewAccountKey, videoPreviewFrame } from './video-preview-frame.js'

const VIDEO_FALLBACK_BG = 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)'

/**
 * Passive video thumbnail for extension/reply previews and composer quote bars.
 * Never mounts <video> or <button>, never triggers video stream downloads, and
 * falls back cleanly across poster -> thumbnail -> cached frame -> dark placeholder.
 */
export function ArkmeVideoThumbnail({
  block,
  videoSrc,
  style,
  playBadgeSize = 16,
  alt,
}: {
  block: ArkmeContentBlock
  videoSrc?: string | undefined
  style?: CSSProperties | undefined
  playBadgeSize?: number | undefined
  alt?: string | undefined
}) {
  const access = useContext(ArkmeMediaAccessContext)
  const accountKey = useSyncExternalStore(arkmeAuthStore.subscribe, videoPreviewAccountKey, videoPreviewAccountKey)
  // Independent read-state scopes (e.g. Team) must never borrow cached frames across sources.
  const frameScope = access?.subscribeReadState ? undefined : accountKey
  const explicitPosterUrl = block.videoVariants?.posterUrl?.trim() || undefined
  const thumbnailUrl = access?.subscribeReadState === undefined
    && block.thumbnailRef !== undefined
    && block.thumbnailRef.trim() !== ''
    && !block.localFileRef
    ? createArkmeSdk().mediaUrl(block.thumbnailRef)
    : undefined
  const cachedFramePoster = frameScope !== undefined && videoSrc !== undefined && videoSrc !== ''
    ? videoPreviewFrame(frameScope, videoSrc)?.poster
    : undefined

  const candidates: string[] = []
  for (const candidate of [explicitPosterUrl, thumbnailUrl, cachedFramePoster]) {
    if (candidate !== undefined && candidate !== '' && !candidates.includes(candidate)) {
      candidates.push(candidate)
    }
  }
  const candidateKey = candidates.join('\0')
  const [failed, setFailed] = useState<{ readonly key: string; readonly urls: ReadonlySet<string> }>(() => ({
    key: candidateKey,
    urls: new Set(),
  }))
  const failedUrls = failed.key === candidateKey ? failed.urls : undefined
  const activePoster = candidates.find(candidate => !failedUrls?.has(candidate))
  const label = alt ?? (block.fileName || tr('视频'))
  const iconSize = Math.max(7, Math.round(playBadgeSize * 0.5))

  return (
    <span
      data-arkme-video-thumbnail="true"
      title={block.fileName || tr('视频')}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        overflow: 'hidden',
        borderRadius: 5,
        background: VIDEO_FALLBACK_BG,
        ...style,
      }}
    >
      {activePoster !== undefined ? (
        renderAdmittedMediaImage({
          src: activePoster,
          alt: label,
          draggable: false,
          style: { width: '100%', height: '100%', display: 'block', objectFit: 'cover' },
          onError: () => {
            if (activePoster === cachedFramePoster && videoSrc !== undefined && videoSrc !== '') {
              forgetVideoPreviewFrame(frameScope, videoSrc)
            }
            setFailed(current => {
              const base = current.key === candidateKey ? current.urls : new Set<string>()
              if (base.has(activePoster)) return current
              const next = new Set(base)
              next.add(activePoster)
              return { key: candidateKey, urls: next }
            })
          },
        })
      ) : (
        <span data-arkme-video-poster-fallback="true" aria-label={label} style={{ position: 'absolute', inset: 0 }} />
      )}
      <span
        data-arkme-video-play-badge="true"
        aria-hidden
        style={{
          position: 'absolute',
          width: playBadgeSize,
          height: playBadgeSize,
          borderRadius: '50%',
          background: 'rgba(15, 23, 42, 0.62)',
          border: '1px solid rgba(255, 255, 255, 0.28)',
          display: 'grid',
          placeItems: 'center',
          color: '#fff',
          pointerEvents: 'none',
        }}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 12 12" fill="none" style={{ transform: 'translateX(0.5px)' }}>
          <path d="M3.2 2.2L9.8 6L3.2 9.8V2.2Z" fill="currentColor" />
        </svg>
      </span>
    </span>
  )
}
