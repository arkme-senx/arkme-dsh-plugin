// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { ChatCircleText } from '@phosphor-icons/react/dist/icons/ChatCircleText'
import { GlobeHemisphereEast } from '@phosphor-icons/react/dist/icons/GlobeHemisphereEast'
import { MusicNote } from '@phosphor-icons/react/dist/icons/MusicNote'
import { Palette } from '@phosphor-icons/react/dist/icons/Palette'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { Smiley } from '@phosphor-icons/react/dist/icons/Smiley'
import { Waveform } from '@phosphor-icons/react/dist/icons/Waveform'
import type { ArkmeWorldFeedItem } from '../types.js'
import { createArkmeSdk } from '../sdk/index.js'
import { ArkmeUserAvatar, phoneDefaultAvatarBackground } from './ArkmeAvatar.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { isWorldStickerPackPublication, WorldCard } from './ArkmeWorldSurface.js'
import {
  isWorldMiniAppPublication,
  worldMiniAppCategoryLabel,
  worldMiniAppEffectiveHook,
  WorldMiniAppPreviewCard,
} from './WorldMiniAppPreviewCard.js'
import { arkmeUi } from './ui-controller.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeConversationMessageLayout } from './conversation-message-presentation.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from './locale.js'
import {
  isWorldRecordUnavailableError,
  timelineWorldCardStore,
  type TimelineWorldCardStore,
} from './timeline-world-card-store.js'
import {
  cachedWorldImageDataUrl,
  loadWorldImageDataUrl,
  subscribeWorldImageInvalidation,
} from './world-image-cache.js'

const sdk = createArkmeSdk()
const DEFAULT_PERSON_NAME = '即我用户'
const LEGACY_FORBIDDEN_NAME = 'Arkme用户'
export const WORLD_REPLY_HOT_THRESHOLD = 10
const TRAILING_THEME_SHARE_URL_RE = /\s*(https?:\/\/[^\s]+\/s\/[A-Za-z0-9_-]+(?:#theme)?)\s*$/i
const TRAILING_WORLD_SHARE_URL_RE = /\s*(?:点击链接(?:观看完整视频|试听完整音乐|收听完整音乐(?:与歌词)?|查看完整内容)[：:]\s*)?(https?:\/\/[^\s]+\/(?:app\/)?(?:sticker-pack|extension|plugin|music|share\/(?:sticker-pack|extension|music|video|theme))\/[^\s]+)\s*$/i

export interface WorldTimelineCardLinkChip {
  kind: 'music' | 'sticker' | 'plugin' | 'theme' | 'sound' | 'video'
  label: string
}

export interface WorldTimelineCardMediaItem {
  previewRef?: string
  isVideo: boolean
  durationSeconds: number
}

export interface ArkmeTimelinePublicNoteProps {
  recordRef: string
  authorName: string
  occurredAtMillis?: number
  isGroup?: boolean
  isOwn?: boolean
  memberName?: string
  avatarRef?: string
  showAvatar?: boolean
  accountKey?: string
  selected?: boolean
  store?: TimelineWorldCardStore
  fallbackPreviewText?: string
  onOpenAuthor?: () => void
  renderAvatar?: ((
    defaultAvatarNode: JSX.Element,
    context: {
      effectiveIsOwn: boolean
      resolvedAuthorName: string
      nearViewport: boolean
      loadedItem?: ArkmeWorldFeedItem | undefined
    },
  ) => ReactNode) | undefined
  onOpenDetail?: (item: ArkmeWorldFeedItem, timelineRecordRef: string) => void
}

function sanitizeDisplayName(value: string | undefined): string {
  const trimmed = (value ?? '').trim()
  if (trimmed === '' || trimmed === LEGACY_FORBIDDEN_NAME) return ''
  return trimmed
}

export function formatWorldReplyCount(count: number): string {
  const safe = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return safe > 999 ? '999+' : String(safe)
}

export function formatWorldMediaClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.trunc(seconds) : 0
  const minutes = Math.floor(safe / 60)
  const remainder = safe % 60
  return `${String(minutes)}:${String(remainder).padStart(2, '0')}`
}

export function worldPostRelativeTime(timestampMillis: number, nowMillis = Date.now()): string {
  if (!Number.isFinite(timestampMillis) || timestampMillis <= 0) return ''
  const diffSeconds = Math.max(0, Math.floor((nowMillis - timestampMillis) / 1000))
  if (diffSeconds < 60) return tr('刚刚')
  if (diffSeconds < 3600) return tr('{v0}分钟前', { v0: String(Math.floor(diffSeconds / 60)) })
  if (diffSeconds < 86400) return tr('{v0}小时前', { v0: String(Math.floor(diffSeconds / 3600)) })
  if (diffSeconds < 604800) return tr('{v0}天前', { v0: String(Math.floor(diffSeconds / 86400)) })
  return formatArkmeDateTime(timestampMillis, arkmeIntlLocale(), { month: 'short', day: 'numeric' })
}

function stripTrailingShareUrl(raw: string, explicitUrl?: string): string {
  let next = raw.trim()
  if (explicitUrl && explicitUrl.trim() !== '') {
    const escaped = explicitUrl.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    next = next.replace(new RegExp(`\\s*${escaped}\\s*$`), '').trim()
  }
  next = next.replace(TRAILING_THEME_SHARE_URL_RE, '').trim()
  next = next.replace(TRAILING_WORLD_SHARE_URL_RE, '').trim()
  return next
}

function hasTrailingThemeShareLink(raw: string): boolean {
  const match = raw.trim().match(TRAILING_THEME_SHARE_URL_RE)
  return Boolean(match?.[1] && match[1].toLowerCase().includes('#theme'))
}

export function worldTimelineCardVisibleText(item: ArkmeWorldFeedItem): string {
  if (item.musicPublication) {
    if (item.musicPublication.description.trim() !== '') return item.musicPublication.description.trim()
    if (item.musicPublication.lyricPreview.trim() !== '') return `「${item.musicPublication.lyricPreview.trim()}」`
    return stripTrailingShareUrl(item.textContent)
  }
  if (item.soundExcerpt) {
    const joined = item.soundExcerpt.segments.map(segment => segment.text.trim()).filter(Boolean).join(' ')
    if (joined !== '') return joined
    return item.textContent.trim()
  }
  if (item.extensionPublication) {
    if (isWorldMiniAppPublication(item.extensionPublication)) {
      return worldMiniAppEffectiveHook(item.extensionPublication)
    }
    return stripTrailingShareUrl(item.textContent, item.extensionPublication.share?.url)
  }
  if (item.themePublication || hasTrailingThemeShareLink(item.textContent)) {
    return stripTrailingShareUrl(item.textContent, item.themePublication?.shareUrl)
  }
  if (item.videoPublication) {
    const cleaned = stripTrailingShareUrl(item.textContent)
    if (cleaned !== '') return cleaned
    return item.videoPublication.description.trim()
  }
  return item.textContent.trim()
}

export function worldTimelineCardLinkChip(item: ArkmeWorldFeedItem): WorldTimelineCardLinkChip | undefined {
  if (item.musicPublication) {
    const title = item.musicPublication.title.trim()
    return {
      kind: 'music',
      label: title === '' ? tr('AI 音乐') : tr('AI 音乐「{v0}」', { v0: title }),
    }
  }
  if (item.extensionPublication) {
    const name = item.extensionPublication.name.trim()
    if (isWorldStickerPackPublication(item.extensionPublication)) {
      return { kind: 'sticker', label: name || tr('表情包') }
    }
    if (isWorldMiniAppPublication(item.extensionPublication)) {
      const cat = worldMiniAppCategoryLabel(item.extensionPublication)
      return { kind: 'plugin', label: name ? `${cat}「${name}」` : cat }
    }
    return { kind: 'plugin', label: name || tr('插件') }
  }
  if (item.themePublication || hasTrailingThemeShareLink(item.textContent)) {
    const name = item.themePublication?.name.trim() ?? ''
    return {
      kind: 'theme',
      label: name === '' ? tr('聊天主题') : tr('聊天主题「{v0}」', { v0: name }),
    }
  }
  if (item.soundExcerpt) {
    const seconds = item.soundExcerpt.durationMillis > 0 ? Math.round(item.soundExcerpt.durationMillis / 1000) : 0
    return {
      kind: 'sound',
      label: seconds > 0 ? `${tr('声音摘录')} ${formatWorldMediaClock(seconds)}` : tr('声音摘录'),
    }
  }
  if (item.videoPublication?.aigcLabeled) {
    const title = item.videoPublication.title.trim()
    return {
      kind: 'video',
      label: title === '' ? tr('AI 视频') : tr('AI 视频「{v0}」', { v0: title }),
    }
  }
  return undefined
}

export function worldTimelineCardMediaItems(item: ArkmeWorldFeedItem): WorldTimelineCardMediaItem[] {
  const media: WorldTimelineCardMediaItem[] = item.imageRefs.map(previewRef => ({
    previewRef,
    isVideo: false,
    durationSeconds: 0,
  }))
  const previews = item.videoPreviews ?? []
  for (const video of previews) {
    media.push({
      ...(video.previewRef === undefined ? {} : { previewRef: video.previewRef }),
      isVideo: true,
      durationSeconds: video.durationSeconds,
    })
  }
  const missingVideoSlots = Math.max(0, item.videoCount - previews.length)
  for (let i = 0; i < missingVideoSlots; i++) {
    media.push({ isVideo: true, durationSeconds: 0 })
  }
  return media
}

function detailCard(item: ArkmeWorldFeedItem): ArkmeWorldFeedItem {
  const { authorRef: _authorRef, ...card } = item
  return card
}

/**
 * Fallback body rendered inside detail drawers/dialogs for pure structured publications
 * (AI music / chat theme / AI video) that carry empty `headline` and `textContent`,
 * since `WorldCard` itself only renders `soundExcerpt`, `extensionPublication`, text, and `imageRefs`.
 */
export function WorldStructuredDetailFallback({ item, style }: {
  item: ArkmeWorldFeedItem
  style?: CSSProperties
}) {
  useArkmeLocale()
  if (item.soundExcerpt || item.extensionPublication) return null
  if (item.headline.trim() !== '' || item.textContent.trim() !== '') return null
  if (!item.musicPublication && !item.themePublication && !item.videoPublication) return null
  const chip = worldTimelineCardLinkChip(item)
  const summary = worldTimelineCardVisibleText(item)
  const coverRef = item.imageRefs.length === 0
    ? (item.musicPublication?.coverRef ?? item.videoPublication?.coverRef)
    : undefined
  if (!chip && summary === '' && !coverRef) return null
  return (
    <div data-arkme-world-structured-detail-fallback="true" style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14, ...style }}>
      {chip !== undefined && (
        <div style={styles.chipRow}>
          <span style={styles.linkChip}>
            <WorldTimelineChipIcon kind={chip.kind} />
            <span style={styles.linkChipText}>{chip.label}</span>
          </span>
        </div>
      )}
      {summary !== '' && (
        <div style={{ color: arkmeTheme.text, fontSize: 14, lineHeight: '22px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {summary}
        </div>
      )}
      {coverRef !== undefined && (
        <div style={styles.singleMediaWrap}>
          <div style={styles.singleMediaTile}>
            <TimelineWorldImage imageRef={coverRef} alt="" style={styles.mediaImage} />
          </div>
        </div>
      )}
    </div>
  )
}

function TimelineWorldImage({ imageRef, alt, style, avatar = false }: {
  imageRef: string
  alt: string
  style: CSSProperties
  avatar?: boolean
}) {
  const [source, setSource] = useState(() => cachedWorldImageDataUrl(imageRef) ?? '')
  const [failed, setFailed] = useState(false)
  const [readyToLoad, setReadyToLoad] = useState(() => cachedWorldImageDataUrl(imageRef) !== undefined || typeof IntersectionObserver === 'undefined')
  const placeholderRef = useRef<HTMLSpanElement>(null)
  const revokedRef = useRef(false)

  useEffect(() => {
    revokedRef.current = false
    return subscribeWorldImageInvalidation(imageRef, () => {
      revokedRef.current = true
      setSource('')
      setFailed(true)
    })
  }, [imageRef])

  useEffect(() => {
    const cached = cachedWorldImageDataUrl(imageRef, { thumbnail: true })
    setSource(cached ?? '')
    setFailed(false)
    if (cached !== undefined) {
      setReadyToLoad(true)
      return
    }
    setReadyToLoad(false)
    const target = placeholderRef.current
    if (target === null || typeof IntersectionObserver === 'undefined') {
      setReadyToLoad(true)
      return
    }
    const scrollRoot = target.closest('.arkme-conversation-body')
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      setReadyToLoad(true)
      observer.disconnect()
    }, { root: scrollRoot, rootMargin: '240px 0px' })
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [imageRef])

  useEffect(() => {
    if (!readyToLoad || source !== '' || failed) return
    let active = true
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const attemptLoad = (remainingRetries: number) => {
      void loadWorldImageDataUrl(imageRef, undefined, { thumbnail: true })
        .then(dataUrl => { if (active && !revokedRef.current) setSource(dataUrl) })
        .catch(() => {
          if (!active || revokedRef.current) return
          if (remainingRetries > 0) {
            retryTimer = setTimeout(() => { if (active && !revokedRef.current) attemptLoad(remainingRetries - 1) }, 1500)
          } else {
            setFailed(true)
          }
        })
    }
    attemptLoad(1)
    return () => {
      active = false
      if (retryTimer !== undefined) clearTimeout(retryTimer)
    }
  }, [failed, imageRef, readyToLoad, source])

  if (failed || source === '') {
    return <span ref={placeholderRef} className={!failed ? 'arkme-media-shimmer' : undefined} data-world-image-loading={!failed ? 'true' : undefined} style={{ ...style, display: 'block', ...(failed ? { background: arkmeTheme.subtle } : {}) }} aria-hidden />
  }
  return <img src={source} alt={avatar ? alt : ''} loading={avatar ? 'eager' : 'lazy'} draggable={false} style={style} />
}

function WorldTimelineChipIcon({ kind }: { kind: WorldTimelineCardLinkChip['kind'] }) {
  switch (kind) {
    case 'music': return <MusicNote size={12} weight="bold" aria-hidden />
    case 'sticker': return <Smiley size={12} weight="bold" aria-hidden />
    case 'plugin': return <PuzzlePiece size={12} weight="bold" aria-hidden />
    case 'theme': return <Palette size={12} weight="bold" aria-hidden />
    case 'sound': return <Waveform size={12} weight="bold" aria-hidden />
    case 'video': return <Play size={11} weight="fill" aria-hidden />
  }
}

function WorldTimelineAvatar({ item, fallbackAvatarRef, label, allowAvatarLoad }: {
  item: ArkmeWorldFeedItem | undefined
  fallbackAvatarRef: string | undefined
  label: string
  allowAvatarLoad: boolean
}) {
  if (item?.avatarRef) {
    return <span data-arkme-avatar style={styles.avatarCircle}>
      <TimelineWorldImage imageRef={item.avatarRef} alt={tr('{v0}的头像', { v0: label })} style={styles.avatarImage} avatar />
    </span>
  }
  if (item?.avatarFallback?.kind === 'phone_default') {
    return <span data-arkme-avatar style={{
      ...styles.avatarCircle,
      background: phoneDefaultAvatarBackground(item.avatarFallback.colorIndex),
      color: '#fff',
      fontWeight: 700,
    }}>{item.avatarFallback.label}</span>
  }
  const effectiveFallbackRef = allowAvatarLoad ? fallbackAvatarRef : undefined
  return <ArkmeUserAvatar {...(effectiveFallbackRef === undefined ? {} : { avatarRef: effectiveFallbackRef })} lazy size={34} label={label} />
}

/**
 * Chat timeline World update card matching mobile (iOS NativeChatWorldPostCard):
 * - Message-aligned left (others) / right (self) with avatar and group sender name.
 * - Lazy, bounded-concurrency, account-scoped hydration via TimelineWorldCardStore.
 * - Immediately reflects authoritative 404/10004 withdrawal without retaining stale text/media.
 */
export function ArkmeTimelinePublicNote({
  recordRef,
  authorName,
  occurredAtMillis = 0,
  isGroup = false,
  isOwn = false,
  memberName,
  avatarRef,
  showAvatar = true,
  accountKey,
  selected = false,
  store = timelineWorldCardStore,
  fallbackPreviewText,
  onOpenAuthor,
  renderAvatar,
  onOpenDetail,
}: ArkmeTimelinePublicNoteProps) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const resolvedAccountKey = accountKey !== undefined
    ? accountKey
    : auth?.status === 'authenticated'
      ? `${auth.environment}:${auth.userId}`
      : auth === undefined
        ? '__standalone__'
        : ''

  const [fallbackOpen, setFallbackOpen] = useState(false)
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined')
  const containerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLElement>(null)

  const subscribeStore = useCallback(
    (listener: () => void) => store.subscribe(resolvedAccountKey, recordRef, listener),
    [store, resolvedAccountKey, recordRef],
  )
  const getStoreSnapshot = useCallback(
    () => store.getSnapshot(resolvedAccountKey, recordRef),
    [store, resolvedAccountKey, recordRef],
  )
  const entry = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot)

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true)
      return
    }
    const target = containerRef.current
    if (!target) return
    const scrollRoot = target.closest('.arkme-conversation-body')
    const observer = new IntersectionObserver(entries => {
      const intersecting = entries.some(item => item.isIntersecting)
      setNearViewport(intersecting)
    }, { root: scrollRoot, rootMargin: '400px 0px' })
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [recordRef])

  useEffect(() => {
    if (!nearViewport || !resolvedAccountKey || !recordRef) return
    return store.retain(resolvedAccountKey, recordRef, {
      priority: () => {
        const rect = containerRef.current?.getBoundingClientRect()
        if (!rect || (rect.width === 0 && rect.height === 0)) return 0
        const scrollRoot = containerRef.current?.closest('.arkme-conversation-body')
        const rootRect = scrollRoot?.getBoundingClientRect()
        const centerY = rootRect && rootRect.height > 0
          ? (rootRect.top + rootRect.bottom) / 2
          : (typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight / 2 : 400)
        return Math.abs((rect.top + rect.bottom) / 2 - centerY)
      },
    })
  }, [nearViewport, store, resolvedAccountKey, recordRef])

  useLayoutEffect(() => {
    if (entry.status !== 'loaded' || !resolvedAccountKey) return
    const height = cardRef.current?.offsetHeight ?? 0
    if (height >= 40) store.recordMeasuredHeight(resolvedAccountKey, recordRef, height)
  }, [store, resolvedAccountKey, recordRef, entry.status, entry.item])

  const loadedItem = entry.status === 'loaded' ? entry.item : undefined
  const effectiveIsOwn = isOwn || loadedItem?.isSelf === true
  const resolvedAuthorName = (isGroup ? sanitizeDisplayName(memberName) : '')
    || (loadedItem?.authorName && sanitizeDisplayName(loadedItem.authorName) !== DEFAULT_PERSON_NAME
      ? sanitizeDisplayName(loadedItem.authorName) : '')
    || sanitizeDisplayName(authorName)
    || (effectiveIsOwn ? tr('我') : tr(DEFAULT_PERSON_NAME))
  const showSenderName = isGroup && !effectiveIsOwn
  const publishedAtMillis = loadedItem?.publishedAtMillis || loadedItem?.createdAtMillis || occurredAtMillis
  const relativeTime = worldPostRelativeTime(publishedAtMillis)
  const cachedHeight = entry.status === 'loading' || entry.status === 'idle'
    ? store.getMeasuredHeight(resolvedAccountKey, recordRef)
    : undefined

  const openDetail = () => {
    if (!loadedItem) return
    const seededItem = loadedItem.teamAuthor ? loadedItem : { ...loadedItem, authorName: resolvedAuthorName }
    if (onOpenDetail) onOpenDetail(seededItem, recordRef)
    else setFallbackOpen(true)
  }

  const cardSurfaceStyle: CSSProperties = {
    ...styles.card,
    borderColor: selected ? arkmeTheme.accent : arkmeTheme.borderSoft,
    ...(cachedHeight !== undefined ? { minHeight: cachedHeight } : entry.status === 'loading' || entry.status === 'idle' ? { minHeight: 102 } : {}),
  }

  const header = (
    <div style={styles.cardHeader}>
      <GlobeHemisphereEast size={12} weight="fill" style={{ color: arkmeTheme.accent, flex: 'none' }} aria-hidden />
      <span style={styles.headerLabel}>{tr('发到了世界')}</span>
      {relativeTime !== '' && <span style={styles.headerTime}>· {relativeTime}</span>}
    </div>
  )

  let cardNode: JSX.Element
  if (loadedItem) {
    const headline = loadedItem.headline.trim()
    const visibleText = worldTimelineCardVisibleText(loadedItem)
    const linkChip = worldTimelineCardLinkChip(loadedItem)
    const mediaItems = worldTimelineCardMediaItems(loadedItem)
    const hasVoicePill = loadedItem.voiceCount > 0 && !loadedItem.soundExcerpt
    const firstVoiceDuration = loadedItem.voiceDurations?.[0] ?? 0
    const isEmptyContent = headline === '' && visibleText === '' && linkChip === undefined && mediaItems.length === 0 && !hasVoicePill
    const accessibilityLead = tr('{v0}发到了世界', { v0: resolvedAuthorName })
    const accessibilitySummary = headline || visibleText || linkChip?.label || ''
    const replyCount = Math.max(0, Math.trunc(loadedItem.extendCount))
    const replyDisplayCount = replyCount > 0 ? formatWorldReplyCount(replyCount) : ''
    const replyAriaSuffix = replyCount > 0 ? `，${tr('{v0} 条回应', { v0: String(replyCount) })}` : ''
    const ariaLabel = `${accessibilitySummary ? `${accessibilityLead}：${accessibilitySummary}` : accessibilityLead}${replyAriaSuffix}`
    const isHotReply = replyCount >= WORLD_REPLY_HOT_THRESHOLD

    const miniAppPublication = isWorldMiniAppPublication(loadedItem.extensionPublication)
      ? loadedItem.extensionPublication
      : undefined
    const replyBadgeNode = replyCount > 0
      ? (
        <span
          data-arkme-world-reply-count={String(replyCount)}
          data-arkme-world-reply-heat={isHotReply ? 'hot' : 'normal'}
          style={isHotReply ? styles.footerCountHot : styles.footerCount}
        >
          <ChatCircleText size={13} weight={isHotReply ? 'fill' : 'regular'} aria-hidden />
          <span>{replyDisplayCount}</span>
        </span>
      )
      : <span />

    cardNode = miniAppPublication !== undefined ? (
      <div
        ref={cardRef as React.RefObject<HTMLDivElement>}
        role="group"
        data-world-record-ref={loadedItem.recordRef}
        data-arkme-world-timeline-card="loaded"
        aria-label={ariaLabel}
        style={cardSurfaceStyle}
      >
        <WorldMiniAppPreviewCard
          publication={miniAppPublication}
          variant="chat"
          headerSlot={header}
          footerLeftSlot={replyBadgeNode}
          onOpenDetail={openDetail}
          {...(resolvedAccountKey ? { accountKey: resolvedAccountKey } : {})}
        />
      </div>
    ) : (
      <button
        ref={cardRef as React.RefObject<HTMLButtonElement>}
        type="button"
        data-world-record-ref={loadedItem.recordRef}
        data-arkme-world-timeline-card="loaded"
        aria-label={ariaLabel}
        onClick={openDetail}
        style={{ ...cardSurfaceStyle, ...styles.cardInteractive }}
      >
        {header}
        {headline !== '' && <div style={styles.headline}>{headline}</div>}
        {visibleText !== '' && (
          <div style={{ ...styles.bodyText, WebkitLineClamp: mediaItems.length > 0 ? 3 : 6 }}>
            {visibleText}
          </div>
        )}
        {linkChip !== undefined && (
          <div style={styles.chipRow}>
            <span style={styles.linkChip}>
              <WorldTimelineChipIcon kind={linkChip.kind} />
              <span style={styles.linkChipText}>{linkChip.label}</span>
            </span>
          </div>
        )}
        {mediaItems.length > 0 && <WorldTimelineMediaGrid items={mediaItems} />}
        {hasVoicePill && (
          <div style={styles.chipRow}>
            <span style={styles.voicePill}>
              <Waveform size={12} weight="bold" aria-hidden />
              <span>{firstVoiceDuration > 0 ? tr('语音 {v0}', { v0: formatWorldMediaClock(firstVoiceDuration) }) : tr('语音')}</span>
            </span>
          </div>
        )}
        {isEmptyContent && <div style={styles.fallbackText}>{tr('发布了一条内容')}</div>}
        <div style={styles.footer}>
          {replyBadgeNode}
          <span style={styles.footerAction}>
            <span>{tr('查看')}</span>
            <CaretRight size={11} weight="bold" aria-hidden />
          </span>
        </div>
      </button>
    )
  } else if (entry.status === 'unavailable') {
    cardNode = (
      <div
        ref={cardRef as React.RefObject<HTMLDivElement>}
        data-world-record-ref={recordRef}
        data-arkme-world-timeline-card="unavailable"
        style={cardSurfaceStyle}
      >
        {header}
        <div style={styles.unavailableText}>{tr('这条内容已不可查看')}</div>
      </div>
    )
  } else if (entry.status === 'error') {
    const fallbackBody = (fallbackPreviewText ?? '').replace(/^\[世界动态\]\s*/u, '').trim()
    cardNode = (
      <div
        ref={cardRef as React.RefObject<HTMLDivElement>}
        data-world-record-ref={recordRef}
        data-arkme-world-timeline-card="error"
        role="alert"
        style={cardSurfaceStyle}
      >
        {header}
        {fallbackBody !== '' && <div style={{ ...styles.bodyText, WebkitLineClamp: 4 }}>{fallbackBody}</div>}
        <div style={styles.errorRow}>
          <span style={styles.unavailableText}>{entry.errorMessage || tr('公开快记暂不可用')}</span>
          <button
            type="button"
            style={styles.retryButton}
            onClick={() => store.retry(resolvedAccountKey, recordRef)}
          >
            {tr('重试')}
          </button>
        </div>
      </div>
    )
  } else {
    cardNode = (
      <div
        ref={cardRef as React.RefObject<HTMLDivElement>}
        data-world-record-ref={recordRef}
        data-arkme-world-timeline-card="loading"
        aria-busy="true"
        style={cardSurfaceStyle}
      >
        {header}
        <div style={styles.skeletonGroup} aria-hidden>
          <span style={{ ...styles.skeletonBar, width: '100%' }} />
          <span style={{ ...styles.skeletonBar, width: '62%' }} />
        </div>
      </div>
    )
  }

  return <>
    <div
      ref={containerRef}
      style={{
        ...arkmeConversationMessageLayout.row,
        ...(effectiveIsOwn ? arkmeConversationMessageLayout.rowMe : arkmeConversationMessageLayout.rowOther),
      }}
    >
      <div style={{
        ...arkmeConversationMessageLayout.messageLine,
        ...(effectiveIsOwn ? arkmeConversationMessageLayout.messageLineMe : {}),
        width: 'min(100%, 400px)',
      }}>
        {showAvatar && (() => {
          const defaultAvatarNode = (
            <WorldTimelineAvatar item={loadedItem} fallbackAvatarRef={avatarRef} label={resolvedAuthorName} allowAvatarLoad={nearViewport} />
          )
          if (renderAvatar) {
            return renderAvatar(defaultAvatarNode, {
              effectiveIsOwn,
              resolvedAuthorName,
              nearViewport,
              loadedItem,
            })
          }
          return (
            <div style={arkmeConversationMessageLayout.messageAvatar}>
              {onOpenAuthor ? (
                <button
                  type="button"
                  aria-label={tr('进入 {v0} 的世界', { v0: resolvedAuthorName })}
                  title={tr('进入 {v0} 的世界', { v0: resolvedAuthorName })}
                  onClick={event => { event.stopPropagation(); onOpenAuthor() }}
                  style={{ padding: 0, border: 0, background: 'transparent', borderRadius: 999, cursor: 'pointer', display: 'inline-flex' }}
                >
                  {defaultAvatarNode}
                </button>
              ) : defaultAvatarNode}
            </div>
          )
        })()}
        <div style={{
          ...arkmeConversationMessageLayout.messageBody,
          ...(effectiveIsOwn ? arkmeConversationMessageLayout.messageBodyMe : {}),
        }}>
          {showSenderName && (
            <div style={styles.senderName}>{resolvedAuthorName}</div>
          )}
          {cardNode}
        </div>
      </div>
    </div>
    {fallbackOpen && (
      <PublicNoteDialog
        key={recordRef}
        recordRef={recordRef}
        {...(loadedItem === undefined ? {} : { initialItem: loadedItem })}
        {...(onOpenAuthor ? { onOpenAuthor: () => { setFallbackOpen(false); onOpenAuthor() } } : {})}
        onUnavailable={() => {
          if (resolvedAccountKey) store.markUnavailable(resolvedAccountKey, recordRef)
          setFallbackOpen(false)
        }}
        onRevalidated={item => {
          if (resolvedAccountKey) store.recordLoaded(resolvedAccountKey, recordRef, item)
        }}
        onClose={() => {
          setFallbackOpen(false)
          if (resolvedAccountKey) store.revalidate(resolvedAccountKey, recordRef)
        }}
      />
    )}
  </>
}

function WorldTimelineMediaGrid({ items }: { items: readonly WorldTimelineCardMediaItem[] }) {
  if (items.length === 1) {
    const first = items[0]!
    return (
      <div style={styles.singleMediaWrap}>
        <WorldTimelineMediaTile item={first} single overflowCount={0} />
      </div>
    )
  }
  const shown = items.slice(0, 3)
  const overflow = Math.max(0, items.length - shown.length)
  return (
    <div style={styles.multiMediaGrid}>
      {shown.map((media, index) => (
        <WorldTimelineMediaTile
          key={`${media.previewRef ?? 'video'}-${String(index)}`}
          item={media}
          single={false}
          overflowCount={index === shown.length - 1 ? overflow : 0}
        />
      ))}
    </div>
  )
}

function WorldTimelineMediaTile({ item, single, overflowCount }: {
  item: WorldTimelineCardMediaItem
  single: boolean
  overflowCount: number
}) {
  const tileStyle = single ? styles.singleMediaTile : styles.gridMediaTile
  return (
    <div style={tileStyle}>
      {item.previewRef ? (
        <TimelineWorldImage imageRef={item.previewRef} alt="" style={styles.mediaImage} />
      ) : (
        <div style={styles.videoPlaceholder} aria-hidden>
          <Play size={single ? 24 : 18} weight="fill" />
        </div>
      )}
      {overflowCount > 0 && (
        <div style={styles.overflowMask} aria-hidden>+{String(overflowCount)}</div>
      )}
      {item.isVideo && overflowCount === 0 && (item.previewRef !== undefined || item.durationSeconds > 0) && (
        <span style={styles.videoBadge} aria-hidden>
          <Play size={10} weight="fill" />
          {item.durationSeconds > 0 && <span>{formatWorldMediaClock(item.durationSeconds)}</span>}
        </span>
      )}
    </div>
  )
}

function PublicNoteDialog({ recordRef, initialItem, onOpenAuthor, onUnavailable, onRevalidated, onInteractionCreated, onClose }: {
  recordRef: string
  initialItem?: ArkmeWorldFeedItem
  onOpenAuthor?: () => void
  onUnavailable?: () => void
  onRevalidated?: (item: ArkmeWorldFeedItem) => void
  onInteractionCreated?: () => void
  onClose(): void
}) {
  const [item, setItem] = useState<ArkmeWorldFeedItem | undefined>(initialItem)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [comments, setComments] = useState(true)
  const dialog = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null)
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const onRevalidatedRef = useRef(onRevalidated)
  onRevalidatedRef.current = onRevalidated

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void sdk.readWorldRecord(recordRef, controller.signal).then(value => {
      if (controller.signal.aborted) return
      setItem(value)
      onRevalidatedRef.current?.(value)
    }).catch(caught => {
      if (controller.signal.aborted) return
      if (isWorldRecordUnavailableError(caught)) {
        setItem(undefined)
        setError(caught instanceof Error ? caught.message : tr('这条内容已不可查看'))
        onUnavailableRef.current?.()
        return
      }
      if (initialItem === undefined) {
        setError(caught instanceof Error ? caught.message : tr('公开快记暂不可用'))
      }
    })
    return () => controller.abort()
  }, [recordRef, revision])

  useEffect(() => {
    const previous = previousFocusRef.current
    dialog.current?.focus({ preventScroll: true })
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }) }
  }, [])

  return createPortal(<div style={{ position: 'fixed', inset: 0, zIndex: 950, background: 'rgba(0,0,0,.3)', display: 'grid', placeItems: 'center', padding: 24 }}
    onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={tr('公开快记详情')} tabIndex={-1}
      style={{ background: arkmeTheme.base, color: arkmeTheme.text, width: 680, maxWidth: '100%', maxHeight: 'calc(100dvh - 48px)', overflowY: 'auto', borderRadius: 16, boxShadow: arkmeTheme.shadow }}
      onKeyDown={event => {
        if (event.target instanceof Element && event.target.closest('[aria-modal="true"]') !== dialog.current) return
        event.stopPropagation()
        if (dialog.current?.querySelector('[data-world-image-preview-zoomed]')) return
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); onClose() }
        if (event.key === 'Tab') {
          const controls = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],textarea,input,[tabindex="0"]')
          const first = controls?.[0], last = controls?.[controls.length - 1]
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first?.focus() }
        }
      }}>
      <header style={{ display: 'flex', alignItems: 'center', padding: '12px 20px', borderBottom: `1px solid ${arkmeTheme.borderSoft}` }}>
        <strong>{tr('公开快记')}</strong><ArkmeCloseButton type="button" aria-label={tr('关闭公开快记详情')} onClick={onClose} style={{ marginLeft: 'auto', border: 0, background: 'transparent', color: arkmeTheme.text, padding: 6, cursor: 'pointer' }} />
      </header>
      {error ? <div role="alert" style={{ padding: 24, display: 'flex', alignItems: 'center', gap: 12 }}><span>{error}</span><button type="button" onClick={() => setRevision(value => value + 1)}>{tr('重试')}</button></div>
        : item === undefined ? <div role="status" style={{ padding: 24 }}>{tr('正在加载公开快记…')}</div>
          : <>
            <WorldStructuredDetailFallback item={item} style={{ padding: '16px 24px 0', marginBottom: 0 }} />
            <WorldCard item={detailCard(item)} playable={false} voiceprintActive={false} voiceprintLoading={false} interactionsOpen={comments}
              {...(onOpenAuthor
                ? { onOpenAuthor: () => { onOpenAuthor() } }
                : item.teamAuthor
                  ? { onOpenAuthor: () => { onClose(); arkmeUi.showTeamWorld({ jotmoId: item.teamAuthor!.jotmoId, name: item.teamAuthor!.name }) } }
                  : {})}
              onOpenInteractions={() => setComments(value => !value)}
              onInteractionCreated={() => {
                setRevision(value => value + 1)
                onInteractionCreated?.()
              }}
              onToggleVoiceprint={() => {}} />
          </>}
    </div>
  </div>, document.body)
}

const styles = {
  avatarCircle: {
    width: 34,
    height: 34,
    borderRadius: 999,
    overflow: 'hidden',
    display: 'grid',
    placeItems: 'center',
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontSize: 12,
    fontWeight: 600,
    flex: 'none',
  },
  avatarImage: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  senderName: {
    color: arkmeTheme.secondary,
    fontSize: 11,
    lineHeight: '15px',
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  card: {
    width: 'min(340px, 100%)',
    minWidth: 0,
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
    padding: '11px 13px',
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.messageOther,
    color: arkmeTheme.text,
    textAlign: 'left',
    font: 'inherit',
    overflow: 'hidden',
  },
  cardInteractive: {
    cursor: 'pointer',
    transition: 'opacity .15s ease, border-color .15s ease',
  },
  cardHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 12,
    lineHeight: '16px',
    minWidth: 0,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
  },
  headerLabel: {
    color: arkmeTheme.accent,
    fontWeight: 500,
    flex: 'none',
  },
  headerTime: {
    color: arkmeTheme.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    minWidth: 0,
  },
  headline: {
    fontSize: 15,
    lineHeight: '21px',
    fontWeight: 600,
    color: 'inherit',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
  },
  bodyText: {
    fontSize: 13.5,
    lineHeight: '20px',
    color: 'inherit',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
  chipRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    minWidth: 0,
  },
  linkChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    padding: '3px 8px',
    borderRadius: 999,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontSize: 12,
    lineHeight: '16px',
    fontWeight: 500,
  },
  linkChipText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  voicePill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '4px 10px',
    borderRadius: 999,
    background: arkmeTheme.subtle,
    color: 'inherit',
    fontSize: 12,
    lineHeight: '16px',
  },
  singleMediaWrap: {
    width: '100%',
    minWidth: 0,
  },
  singleMediaTile: {
    position: 'relative',
    width: '100%',
    aspectRatio: '16 / 10',
    maxHeight: 180,
    borderRadius: 'var(--arkme-theme-world-card-media-radius, 10px)',
    overflow: 'hidden',
    background: arkmeTheme.subtle,
  },
  multiMediaGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: 4,
    width: '100%',
  },
  gridMediaTile: {
    position: 'relative',
    width: '100%',
    aspectRatio: '1',
    borderRadius: 'var(--arkme-theme-world-card-media-radius, 8px)',
    overflow: 'hidden',
    background: arkmeTheme.subtle,
  },
  mediaImage: {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    display: 'block',
  },
  videoPlaceholder: {
    width: '100%',
    height: '100%',
    display: 'grid',
    placeItems: 'center',
    background: 'rgba(20, 22, 28, .72)',
    color: '#fff',
  },
  overflowMask: {
    position: 'absolute',
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    background: 'rgba(0, 0, 0, .42)',
    color: '#fff',
    fontSize: 15,
    fontWeight: 600,
  },
  videoBadge: {
    position: 'absolute',
    right: 5,
    bottom: 5,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: '2px 6px',
    borderRadius: 999,
    background: 'rgba(0, 0, 0, .52)',
    color: '#fff',
    fontSize: 10,
    lineHeight: '14px',
  },
  fallbackText: {
    fontSize: 13,
    lineHeight: '19px',
    color: arkmeTheme.secondary,
  },
  unavailableText: {
    fontSize: 13,
    lineHeight: '19px',
    color: arkmeTheme.secondary,
  },
  errorRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  retryButton: {
    flex: 'none',
    padding: '3px 9px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.accent,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  skeletonGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: 7,
    padding: '3px 0',
  },
  skeletonBar: {
    display: 'block',
    height: 12,
    borderRadius: 4,
    background: arkmeTheme.borderSoft,
    opacity: 0.75,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 2,
    fontSize: 12,
    lineHeight: '16px',
    color: arkmeTheme.secondary,
  },
  footerCount: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    whiteSpace: 'nowrap',
    color: arkmeTheme.secondary,
    fontVariantNumeric: 'tabular-nums',
  },
  footerCountHot: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    whiteSpace: 'nowrap',
    padding: '2px 7px',
    borderRadius: 999,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontWeight: 500,
    fontVariantNumeric: 'tabular-nums',
  },
  footerAction: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    flex: 'none',
    whiteSpace: 'nowrap',
    color: arkmeTheme.secondary,
  },
} satisfies Record<string, CSSProperties>
